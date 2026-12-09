import threading
import re
import torch
import json
import requests
import numpy as np
from .assistant import Assistant
from aicard.card import ModelCard
from aicard.service.logger import Logger
from urllib.parse import urlparse, urljoin
from bs4 import BeautifulSoup, NavigableString, Comment
from ...card.fields import Field, LongText, Options
from datetime import date
from transformers import AutoTokenizer, AutoModel
from codecarbon import EmissionsTracker
from aicard.service.jobs_tracker import CardJobsTracker, Job
import trafilatura
from aicard.utils.import_addons import huggingface_redirect, github_redirect
import nltk

def ratio(s1, s2, stopwords):
    w1 = re.findall(r"\w+", s1.lower())
    w2 = re.findall(r"\w+", s2.lower())
    w1 = [s1 for s1 in w1 if s1 not in stopwords]
    w2 = [s2 for s2 in w2 if s2 not in stopwords]
    if not w1 or not w2: return 0

    a = sum(max(1 if x==y else 0 for y in w2) for x in w1) / len(w1)
    b = sum(max(1 if x==y else 0 for x in w1) for y in w2) / len(w2)
    return max(a, b)

class SemanticMatcher(Assistant):
    _loader_thread: threading.Thread | None = None
    _loader_lock = threading.Lock()
    _started = False
    stopwords = []
    field_embeddings = None
    average_field_embeddings = 0
    shared_tokenizer = None
    shared_model = None

    def get_embeddings(self, text: str):
        with SemanticMatcher._loader_lock:
            if SemanticMatcher.field_embeddings is None:
                raise Exception("Semantic Matcher is still starting")
            return self._get_embeddings(text) # within the lock so that we can compute one embedding at a time

    def _get_embeddings(self, text: str):
        def mean_pooling(model_output, attention_mask):
            token_embeddings = model_output.last_hidden_state
            mask = attention_mask.unsqueeze(-1).expand(token_embeddings.size()).float()
            return (token_embeddings * mask).sum(1) / mask.sum(1)
        encoded = self.tokenizer(text, padding=True, truncation=True, return_tensors="pt")
        with torch.no_grad():
            model_output = self.model(**encoded)
        token_embeddings = model_output.last_hidden_state
        input_mask_expanded = encoded["attention_mask"].unsqueeze(-1).expand(token_embeddings.size()).float()
        embeddings = torch.sum(token_embeddings * input_mask_expanded, 1) #/ torch.clamp(input_mask_expanded.sum(1), min=1e-9)
        embeddings = torch.nn.functional.normalize(embeddings, p=2, dim=1)
        return embeddings[0]

    def embedding_similarity(self, e1, e2) -> float:
        return float(np.dot(e1,e2))

    def __init__(self,
                 model_name: str="BAAI/bge-small-en-v1.5", #"BAAI/bge-m3",
                 external_get_timeout_sec: float=1,
                 matching_strictness: float=1,
                 max_special_character_density: float=0.05,
                 fuzzer_weight=0.25,
                 promote_filling_simple_fields=0.1,
                 title_importance=0.9,
                 intrusive_rearrange=False):
        super().__init__(
            alias="📚 Semantic organizer",
            description=(
                "<h1>📚 Semantic organizer</h1>"
                f"Fast and deterministic copy-paster powered by {model_name}. Re-organizes imported text by using semantic analysis of sentences, and refines text by adding explanatory tooltips."
            )
        )
        self.model_name = model_name
        self.tokenizer = None
        self.model = None
        self.max_noise_similarity = 0
        self.fuzzer_weight = fuzzer_weight
        self.promote_filling_simple_fields = promote_filling_simple_fields
        self.max_special_character_density = max_special_character_density
        self.external_get_timeout_sec = external_get_timeout_sec
        self.matching_strictness = matching_strictness
        self.title_importance = title_importance
        self.intrusive_rearrange = intrusive_rearrange
        self.prevent_start = False

    def nostart(self):
        self.prevent_start = True
        return self

    def start(self, logger: Logger):
        if self.prevent_start:
            self.logger = logger
            return self
        with SemanticMatcher._loader_lock:
            if SemanticMatcher._started: return self
            SemanticMatcher._started = True
        def _load():
            try:
                with SemanticMatcher._loader_lock:
                    logger.warn("preparing semantic matcher\n * will proceed asynchronously\n * may take a while the first time\n * agent tasks will wait on this", user="📚 Semantic Matcher")
                    device = "cpu"# "cuda" if torch.cuda.is_available() else "cpu"

                    nltk.download('stopwords', quiet=True)
                    from nltk.corpus import stopwords
                    SemanticMatcher.stopwords = set(stopwords.words("english"))

                    self.tokenizer = AutoTokenizer.from_pretrained(self.model_name)
                    self.model = AutoModel.from_pretrained(self.model_name).to(device)
                    SemanticMatcher.shared_tokenizer = self.tokenizer
                    SemanticMatcher.shared_model = self.model
                    logger.ok(f"Loaded {self.model_name} on torch device: {device}", user="📚 Semantic Matcher")
                    self.model.eval()
                    field_embeddings = dict()
                    for cat, values in ModelCard().data.items():
                        if not isinstance(values, dict): continue
                        field_embeddings[cat] = self._get_embeddings("AI model card "+cat)
                        for field, value in values.items():
                            if isinstance(value, Options):
                                for option in value.options():
                                    if option.startswith("#"): continue
                                    field_embeddings[cat+"__"+field+"__"+option] = self._get_embeddings("question: # AI model card "+cat+" "+field+" "+option+"\n"+value.description)
                            field_embeddings[cat+"__"+field] = self._get_embeddings("question: # AI model card "+cat+" "+field+"\n"+value.description)
                    keys = list(field_embeddings)
                    vals = list(field_embeddings.values())
                    sims = [(self.embedding_similarity(vals[i], vals[j])*(1-self.fuzzer_weight) + ratio(keys[i], keys[j], SemanticMatcher.stopwords)*self.fuzzer_weight)
                            for i in range(len(vals)) for j in range(i + 1, len(vals))]
                    max_noise_similarity = min(sims)
                    logger.ok(f"loading complete" 
                            f"\n * {len(field_embeddings)} card field semantic embeddings"
                            f"\n * {len(SemanticMatcher.stopwords)} stopwords"
                            f"\n * {max_noise_similarity:.3f} minimum matching (semantic similarity lesser than this is considered irrelevant)", user="📚 Semantic Matcher")

                    SemanticMatcher.field_embeddings = field_embeddings
                    SemanticMatcher.max_noise_similarity = max_noise_similarity
            except Exception as e:
                logger.error(f"failed to start: {e}", user="📚 Semantic Matcher")
                SemanticMatcher.field_embeddings = dict()

        SemanticMatcher._loader_thread = threading.Thread(target=_load, daemon=True)
        SemanticMatcher._loader_thread.start()
        return self

    def _wait_until_ready(self):
        with SemanticMatcher._loader_lock:
            if SemanticMatcher.field_embeddings is None:
                raise Exception("Semantic Matcher is still starting")
            self.model = SemanticMatcher.shared_model
            self.tokenizer = SemanticMatcher.shared_tokenizer

    def complete_from_markdown(self, card: ModelCard, url: str, text: str, user_messages=["dummy message list"], progress_partition=(0,1)):
        text = re.sub(r"<!--.*?-->", "", text, flags=re.DOTALL)
        sections = []
        current_heading, current_content = "", []
        in_code = False
        for line in text.splitlines():
            fences = line.count("```")
            if (in_code or fences) and current_heading:
                if current_heading: current_content.append(line.replace(" ```", "\n```"))
                if fences % 2: in_code = not in_code
                continue
            match = re.match(r"^\s{0,3}#{1,6}\s+(.+?)\s*#*\s*$", line)
            if match: match = match.group(1).strip().replace("#", " ").strip()
            if match:
                if current_heading: sections.append((current_heading, "\n".join(current_content).strip()))
                current_heading = match
                current_content = []
            elif current_heading:
                current_content.append(line.replace("#", " ").strip())
        if current_heading: sections.append((current_heading, "\n".join(current_content).strip()))

        title = sections[0][0] if sections else ""

        if self.intrusive_rearrange:
            sections = [
                (heading, part.strip())
                for heading, content in sections
                if "```" not in content and "---" not in content # code blocks and tables
                for part in re.split(r"(?<=\.)\s+(?=[A-Z])|\r?\n+", content) # split sentences
                if len(part.strip())>=5
            ]+[
                (heading, "\n\n"+content+"\n\n")
                for heading, content in sections
                if "```" in content or "---" in content
            ]
            sections = [
                (heading, re.sub(r'^\s*(?:[-*]|\d+\.)\s+', '', content, flags=re.MULTILINE))
                for heading, content in sections
                if content
            ]
            for heading, content in sections:
                if "All linear layers" in content:
                    print(content)
        else:
            # split long paragraphs into separate sections BUT in case of lists we split
            # them up only if all items are long
            LIST_ITEM = re.compile(r"^\s*(?:[-*+]|\d+[.)])\s+")
            def _needs_split(content, limit=300):
                items = re.split(r"\n(?=\s*(?:[-*+]|\d+[.)])\s+)", content.strip())
                if items and all(LIST_ITEM.match(i) for i in items): return any(len(i) > limit for i in items)
                return len(content) > limit
            sections = [
                (heading, part)
                for heading, content in sections
                for part in (
                    [p.strip() for p in re.split(r"(?<=\.)\n\s*", content) if p.strip()] # split on on '.\n'
                    if _needs_split(content)
                    else [content]
                )
            ]

        creator = ""
        if "/" in title:
            title = title.split("/", 1)
            creator = title[0].strip()
            title = title[1].strip()
        if " " in title and "-" in title:
            title_parts = title.split(" ")
            if title_parts[0].strip() and "-" in title_parts[0]: title = title_parts[0]

        not_used_fields = list()
        has_been_replaced = dict()
        best_option_matches = dict()
        existing = set(
            cat + "__" + field for cat, values in card.data.items()
            if isinstance(values, dict)
            for field, value in values.items() if value.get() and value.get().lower() != "unknown")
        count_sections = sum(1 for heading, content in sections if content.strip())
        sections_with_embeddings = list()

        progress = 0
        heading_embeddings = dict()
        for heading, content in sections:
            content = content.strip()
            if not content: continue
            progress_html = (
                f"<progress value='{int((progress_partition[0]+progress / count_sections)/progress_partition[1] * 70)}' max='100' "
                f"style='width: 300px; height: 20px; "
                f"accent-color: #79CFDC; border: 2px solid #1F1F1F;'></progress>"
            )
            user_messages[-1] = (
                f"<h2>{self.alias} import</h2>"
                f"{progress_html}<br>"
                f"<b>Semantic analysis.</b>"
            )
            progress += 1
            with SemanticMatcher._loader_lock:
                embedding1 = heading_embeddings.get(heading if heading else "")
                if embedding1 is None:
                    embedding1 = self._get_embeddings("passage: "+ (heading if heading else ""))
                    heading_embeddings[heading if heading else ""] = embedding1
                embedding2 = None if self.title_importance==1 else self._get_embeddings("passage: "+ (content if content else ""))
            sections_with_embeddings.append((heading, content, embedding1, embedding2))

        used_text = 0
        progress = 0
        for heading, content, embedding1, embedding2 in sections_with_embeddings:
            progress_html = (
                f"<progress value='{int((progress_partition[0]+progress / count_sections)/progress_partition[1] * 10+80)}' max='100' "
                f"style='width: 300px; height: 20px; "
                f"accent-color: #79CFDC; border: 2px solid #1F1F1F;'></progress>"
            )
            user_messages[-1] = (
                f"<h2>{self.alias} import</h2>"
                f"{progress_html}<br>"
                f"<b>Organizing information.</b>"
            )
            progress += 1
            #embedding = embedding-average_embedding*np.dot(embedding, average_embedding)/(0.00001+np.dot(embedding, embedding))

            best_path = []
            best_score = float("-inf")
            is_technical = bool(re.search(r"```|`[^`]+`|\$\$|^\s*\|.+\|\s*$|!\[[^\]]*\]\([^)]+\)", content, flags=re.MULTILINE))
            for cat, values in card.data.items():
                if not isinstance(values, dict): continue
                for field, value in values.items():
                    if isinstance(value, Options):
                        if cat + "__" + field in existing: continue
                        for option in value.options():
                            if option.startswith("#"): continue
                            normalized_option = cat + "__" + field + "__" + option
                            semantic1 = self.embedding_similarity(embedding1, SemanticMatcher.field_embeddings[normalized_option])
                            if embedding2 is None: semantic = semantic1
                            else:
                                semantic2 = self.embedding_similarity(embedding2, SemanticMatcher.field_embeddings[normalized_option])
                                semantic = semantic1*self.title_importance+semantic2*(1-self.title_importance)
                            #fuzzy = max(ratio(heading, option, SemanticMatcher.stopwords), ratio(content, option, SemanticMatcher.stopwords))# / 100
                            fuzzy = ratio(heading, option, SemanticMatcher.stopwords) * self.title_importance + ( 1 - self.title_importance) * ratio(content, option, SemanticMatcher.stopwords)

                            score = semantic*(1-self.fuzzer_weight) + fuzzy*self.fuzzer_weight
                            if score > best_option_matches.get(normalized_option, 0):
                                best_option_matches[normalized_option] = score
                                value.set(option)
                        continue

                    idx = cat + "__" + field
                    semantic1 = self.embedding_similarity(embedding1, SemanticMatcher.field_embeddings[idx])
                    if embedding2 is None: semantic = semantic1
                    else:
                        semantic2 = self.embedding_similarity(embedding2, SemanticMatcher.field_embeddings[idx])
                        semantic = semantic1*self.title_importance+semantic2*(1-self.title_importance)
                    fuzzy = ratio(heading, field, SemanticMatcher.stopwords)*self.title_importance + (1-self.title_importance)*ratio(content, value.description, SemanticMatcher.stopwords)
                    score = semantic*(1-self.fuzzer_weight) + fuzzy*self.fuzzer_weight

                    if not isinstance(value, LongText) and (len(content) > 120 or ' ' in content.strip()): score -= .25
                    if isinstance(value, LongText) and is_technical and not value.technical_nature: score -= .15
                    if not isinstance(value, LongText) and is_technical: score -= .25
                    if value.is_simple: score += self.promote_filling_simple_fields

                    if score > best_score:
                        best_score = score
                        best_path = (cat, field)

            if best_path:
                idx = best_path[0] + "__" + best_path[1]
                used_text += len(content)
                value = card.data[best_path[0]][best_path[1]]
                prev_content = has_been_replaced.get(idx, value.get())
                if content in prev_content: continue
                if self.intrusive_rearrange:
                    if prev_content: prev_content = prev_content+" "
                    if not content.endswith("."): content = content+"."
                else:
                    content_title =  f"<span id='agent-eval-mark'></span>\n\n#### {heading}"
                    if heading and isinstance(value, LongText) and heading not in prev_content:
                        content = content_title + f"\n{content}\n\n\n\n"
                if prev_content and (not prev_content.endswith(".") or not content.endswith(".")): prev_content = prev_content + "<br>"
                if prev_content: content = prev_content + "<span id='agent-eval-mark'></span> " + content
                has_been_replaced[idx] = content
                value.set(content)
            else:
                not_used_fields.append(heading)
        # print("Placed contents", str(int(used_text*100/len(text)))+"%")
        # print("Info", str(int(card.quality()*100))+"%")
        if not card.overview.name: card.overview.name = title
        if not card.overview.creator: card.overview.creator = creator
        if not card.overview.date: card.overview.date = date.today().strftime("%Y-%m-%d")
        if not card.overview.home: card.overview.home = url
        return used_text/len(text)

    def complete_from_text(self, card: ModelCard, url:str, text:str, user_messages=["dummy message list"], progress_partition=(0,1)):
        soup = BeautifulSoup(text, "html.parser")

        for comment in soup.findAll(string=lambda text: isinstance(text, Comment)): comment.extract() # remove comments
        first_header = soup.find(re.compile("^h[1-6]$"))
        creator = ""
        title = ""
        if first_header: title = next((child.strip() for child in first_header.children if isinstance(child, NavigableString) and child.strip()), "")
        if not title: title = first_header.get_text(separator=" ", strip=True) if first_header else ""
        if "/" in title:
            title = title.split("/")
            creator = title[0].strip()
            title = title[1].strip()
        if " " in title and "-" in title:
            title_parts = title.split(" ")
            if title_parts[0].strip() and "-" in title_parts[0]:
                title = title_parts[0]
        # sections = []
        # for header in soup.find_all(re.compile("^h[1-6]$")):
        #     content = []
        #     for sibling in header.find_next_siblings():
        #         if sibling.name and re.match("^h[1-6]$", sibling.name):
        #             break
        #         content.append(str(sibling))
        #     sections.append(content)
        sections = []
        last_header = ""
        for tag in soup.find_all(["h1", "h2", "h3", "h4", "h5", "h6", "table", "img", "pre"]):
            if tag.name.startswith("h"): last_header = tag.get_text(strip=True)
            else:
                # Preserve previous header + image
                context = last_header if last_header else ""
                full_info = (context + "\n" + str(tag)) if context else str(tag)
                sections.append((full_info, str(tag)))

        for tag in soup.find_all(["table", "pre", "img"]):
            tag.decompose() # remove from document
        # for img in soup.find_all("img"):
        #     if not img.get("src", "").startswith(("http://", "https://")):
        #         img.decompose()
        for a in soup.find_all("a", href=True):
            href = a["href"].strip()
            text = a.get_text(strip=True)
            # Combine text and URL
            replacement = f"[{text}]({href})" if text else href
            a.replace_with(replacement)
        for para in [p.strip() for p in soup.get_text(separator="\n").strip().split("\n\n") if p.strip()]:
            para = re.sub(r'\[([^\]]+)\]\((https?://[^\)]+)\)', r'<a href="\2" target="_blank">\1</a>', para) #
            para = re.sub(r'\[([^\]]+)\]\((mailto?://[^\)]+)\)', r'<a href="\2" target="_blank">\1</a>', para) # markdown link to link
            para = para.replace(" ,", ",").replace(" .", ".")
            if len(para)>20 and para.endswith("."):
                sections.append((para, para))
            elif para.startswith("https://"):
                para = f'<a href={para} target="_blank">{para}</a>'
                sections.append((para, para))

        sections = [
            (heading.replace("#", " ").strip(), part.replace("#", " ").strip())
            for heading, content in sections
            for part in (
                [p.strip() for p in re.split(r"\n\s*\n", content) if p.strip()]
                if len(re.findall(r"\b\w+\b", content)) > 300
                else [content]
            )
        ]

        not_used_fields = list()
        has_been_replaced = dict()
        best_option_matches = dict()
        existing = set(
            cat+"__"+field for cat, values in card.data.items()
           if isinstance(values, dict)
           for field, value in values.items() if value.get() and value.get().lower()!="unknown")
        count_sections = 0
        for heading, content in sections:
            content = content.strip()
            if not content: continue
            count_sections += 1
        progress = 0
        for heading, content in sections:
            content = content.strip()
            if not content: continue
            progress_html = (
                f"<progress value='{int((progress_partition[0]+progress / count_sections)/progress_partition[1] * 100)}' max='100' "
                f"style='width: 300px; height: 20px; "
                f"accent-color: #79CFDC; border: 2px solid #1F1F1F;'></progress>"
            )
            user_messages[-1] = (
                f"<h2>{self.alias} import</h2>"
                f"{progress_html}<br>"
                f"<b>Organizing information.</b>"
            )
            progress += 1
            with SemanticMatcher._loader_lock: # TODO: more advanced scheduling in the future
                embedding = self._get_embeddings("passage: #"+(heading if heading else "")+"\n"+(content if content else ""))
            best_path = []
            # find where to place new content:
            # - short-circuit option selection
            # - place short content in short fields only
            # - place technical content only when on LongText.technical_nature (also that content cannot have the textual-derived threshold)
            is_technical = "<pre>" in content or "<math" in content or "<table" in content or "<image" in content or "<li" in content
            special_character_density = sum(1 for c in content if c in "_{}.,+/*^%#$=-0123456789")/len(content)
            if ("_" in content or "{" in content) and not is_technical: continue
            if not is_technical and special_character_density>self.max_special_character_density: continue
            best_score = 0 if is_technical else self.max_noise_similarity*self.matching_strictness
            for cat, values in card.data.items():
                if not isinstance(values, dict): continue
                for field, value in values.items():
                    if isinstance(value, Options):
                        if cat+"__"+field in existing: continue
                        for option in value.options():
                            if option.startswith("#"): continue
                            normalized_option = cat+"__"+field+"__"+option
                            semantic = self.embedding_similarity(embedding, SemanticMatcher.field_embeddings[normalized_option])
                            fuzzy = max(ratio(heading, option), ratio(content, value.description, SemanticMatcher.stopwords))# / 100
                            score = semantic*(1-self.fuzzer_weight) + fuzzy*self.fuzzer_weight
                            if score > best_option_matches.get(normalized_option, 0):
                                best_option_matches[normalized_option] = score
                                value.set(option)
                        continue
                    if not isinstance(value, LongText) and (len(content)>120 or ' ' in content.strip()): continue
                    if isinstance(value, LongText) and is_technical and not value.technical_nature: continue
                    idx = cat+"__"+field
                    semantic = self.embedding_similarity(embedding, SemanticMatcher.field_embeddings[idx])
                    fuzzy = max(ratio(heading, field), ratio(content, value.description, SemanticMatcher.stopwords))# / 100
                    score = semantic*(1-self.fuzzer_weight) + fuzzy*self.fuzzer_weight

                    if not isinstance(value, LongText) and (len(content) > 120 or ' ' in content.strip()): score -= .25
                    if isinstance(value, LongText) and is_technical and not value.technical_nature: score -= .15
                    if not isinstance(value, LongText) and is_technical: score -= .25
                    if value.is_simple: score += self.promote_filling_simple_fields

                    if score > best_score:
                        best_score = score
                        best_path = (cat, field)
            # actually place the new content (some minor formatting for paragraphs too)
            if best_path:# and best_path[0]+"__"+best_path[1] not in existing:
                prev_content = has_been_replaced.get(best_path[0]+"__"+best_path[1], "")
                if prev_content and (not prev_content.endswith(".") or not content.endswith(".")): prev_content = prev_content+"<br>"
                if prev_content: content = prev_content +  "<span id='agent-eval-mark'></span> " + content
                has_been_replaced[best_path[0] + "__" + best_path[1]] = content
                card.data[best_path[0]][best_path[1]].set(content)
            else: not_used_fields.append(heading)
        if not card.overview.name: card.overview.name = title
        if not card.overview.creator: card.overview.creator = creator
        if not card.overview.date: card.overview.date = date.today().strftime("%Y-%m-%d")
        if not card.overview.home: card.overview.home = url

    def complete_old(self, card: ModelCard, card_id: int, data: dict, logger: Logger, user_messages: list[str], job_tracker: CardJobsTracker):
        # deprecated
        user_messages[-1] = (
            f"<h2>{self.alias} import</h2>"
            f"Retrieving document."
        )
        self._wait_until_ready()
        job = Job(
            worker = 'matcher',
            operation = 'complete',
            data={})
        job_tracker.set(card_id, job)
        job_id = job_tracker.get(card_id).id
        tracker = EmissionsTracker( project_name=job_id, save_to_file=False, log_level="WARNING", tracking_mode="process")
        tracker.start()
        
        url = data['url']
        logger.info("Submitted: " + str(url), user=self.alias)
        parsed = urlparse(url)
        if not parsed.scheme in ("http", "https") or not parsed.netloc: raise Exception("Invalid url format")
        response = requests.get(url, timeout=self.external_get_timeout_sec)
        self.complete_from_text(card, url, response.text)
        user_messages[-1] =  f"<h2>{self.alias} import</h2> Saving..."
        emissions = tracker.stop()
        emissions_data = json.loads(tracker.final_emissions_data.toJSON())
        job_tracker.delete(card_id, emissions_data)

    def complete(self, card: ModelCard, card_id: int, data: dict, logger: Logger, user_messages: list[str], job_tracker: CardJobsTracker|None):
        user_messages[-1] = f"<h2>{self.alias} import</h2>Preparing semantic matcher..."
        self._wait_until_ready()
        job = Job(worker="matcher", operation="complete", data={})
        if job_tracker is not None:
            job_tracker.set(card_id, job)
            tracker = EmissionsTracker(
                project_name=job_tracker.get(card_id).id,
                save_to_file=False,
                log_level="WARNING",
                tracking_mode="process"
            )
            tracker.start()
        try:
            url = data["url"]
            url = huggingface_redirect(card, url, external_get_timeout_sec=self.external_get_timeout_sec) or url
            url = github_redirect(card, url, external_get_timeout_sec=self.external_get_timeout_sec) or url
            p = urlparse(url)
            if p.scheme not in ("http", "https") or not p.netloc: raise Exception("Invalid url format")
            r = requests.get(url, timeout=self.external_get_timeout_sec)
            r.raise_for_status()
            url = r.url
            text = r.text
            if not urlparse(url).path.lower().endswith((".md", ".markdown")):
                text = trafilatura.extract(text, output_format="markdown", include_formatting=not self.intrusive_rearrange, include_links=True)
            self.complete_from_markdown(card, url, text, user_messages)
            user_messages[-1] = f"<h2>{self.alias} import</h2>Saving..."
        finally:
            if job_tracker is not None:
                tracker.stop()
                job_tracker.delete(card_id, json.loads(tracker.final_emissions_data.toJSON()))

    def refine(self, *args, **kwargs):
        raise Exception("Semantic matcher cannot perform refinement - consider combining it with an LLM")
