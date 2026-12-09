import subprocess
import time
from urllib.parse import quote, urlparse

import aicard as aic
import requests
import trafilatura
from bs4 import BeautifulSoup
from gpuest import Energy
from tqdm import tqdm
from aicard.service.assistants import SemanticMatcher
from aicard.utils.import_addons import huggingface_redirect, github_redirect, ollama_redirect

LOCAL_MODELS_ONLY = True  # True: installed models only; False: popular Ollama library models
DOCUMENTATION_TIMEOUT_SEC = 20  # Ollama HTML pages may take longer than the matcher redirect timeout.

logger = aic.service.logger.Logger()
matcher = SemanticMatcher("sentence-transformers/all-mpnet-base-v2", external_get_timeout_sec=3, matching_strictness=0, fuzzer_weight=0.25, promote_filling_simple_fields=0.1)
matcher.start(logger=logger)
energy = Energy("energy_profiles.toml")
base_model = "llama3.2:latest"
ollama_api = "http://localhost:11434"


def fetch_ollama_models(limit: int) -> list[str]:
    models = []
    for page in range(1, 21):
        if len(models) >= limit: break
        resp = requests.get("https://ollama.com/search", params={"o": "popular", "p": page}, timeout=15)
        resp.raise_for_status()
        soup = BeautifulSoup(resp.text, "html.parser")
        found = [urlparse(a["href"]).path.removeprefix("/library/").strip("/") for a in soup.select('a[href*="/library/"]')]
        new_models = [m for m in dict.fromkeys(found) if m and "/" not in m and m not in models]
        if not new_models: break
        models.extend(new_models)
    return models[:limit]


def get_installed_models():
    resp = requests.get(f"{ollama_api}/api/tags", timeout=15)
    resp.raise_for_status()
    return {m["name"] for m in resp.json()["models"]}


def ollama_model_url(model_name: str) -> str | None:
    """Build the Ollama website URL for a locally installed model and tag.

    Models pulled from Hugging Face, custom local model names, etc. may not
    have a matching page on ollama.com (a missing page is skipped downstream).
    """
    if not model_name or model_name.lower().endswith((":cloud", "-cloud")):
        return None

    repo = model_name.partition(":")[0]
    if repo.lower().startswith("hf.co/"):
        return None  # Hugging Face references have no Ollama library page.

    # Official library models: /library/model:tag
    # Community namespace models: /username/model:tag
    parts = repo.split("/")
    if len(parts) == 1:
        path = f"library/{model_name}"
    elif len(parts) == 2 and all(parts):
        path = model_name
    else:
        return None

    return f"https://ollama.com/{quote(path, safe='/:._-')}"


def resolve_documentation_url(card, ollama_url, assessment_callback):
    """Follow available metadata links without requiring a Hugging Face card.

    Models such as Clef have useful Ollama READMEs even when their Ollama
    page does not link to a Hugging Face model card. A missing or broken
    redirect must not prevent importing the model.
    """
    url = ollama_url
    for label, redirect in (
        ("Ollama", ollama_redirect),
        ("Hugging Face", huggingface_redirect),
        ("GitHub", github_redirect),
    ):
        try:
            kwargs = {"external_get_timeout_sec": matcher.external_get_timeout_sec}
            if label == "Ollama":
                kwargs["callback"] = assessment_callback
            candidate = redirect(card, url, **kwargs)
            if candidate:
                url = candidate
        except Exception as e:
            logger.warn(f"{label} redirect unavailable for {ollama_url}: {e}; continuing with {url}")
    return url


def fetch_documentation(url):
    """Fetch documentation and turn HTML (including Ollama model pages) into text.

    Always call this with the original Ollama model URL first, even if a
    Hugging Face or GitHub redirect is available. This preserves the Ollama
    description and README when no external model card exists.
    """
    response = requests.get(url, timeout=DOCUMENTATION_TIMEOUT_SEC)
    response.raise_for_status()
    final_url = response.url
    html_or_markdown = response.text

    if urlparse(final_url).path.lower().endswith((".md", ".markdown")):
        text = html_or_markdown
    else:
        # Prefer structured Markdown extraction so README headings, links and
        # tables survive. When that fails or misses most of the Ollama page,
        # parse its visible HTML directly into plain text.
        try:
            markdown = trafilatura.extract(
                html_or_markdown, output_format="markdown", include_formatting=True,
                include_links=True,
            ) or ""
        except Exception as e:
            logger.warn(f"Markdown extraction failed for {final_url}: {e}; trying HTML text")
            markdown = ""
        if urlparse(final_url).hostname in {"ollama.com", "www.ollama.com"}:
            soup = BeautifulSoup(html_or_markdown, "html.parser")
            content = soup.find("main") or soup.find("article") or soup.body or soup
            for element in content.select(
                "script, style, nav, footer, button, svg, noscript, template"
            ):
                element.decompose()
            plain_text = content.get_text("\n", strip=True)
            # Some Ollama pages are not well handled by article extractors.
            # Use their rendered main-content text when it is significantly
            # more complete than the extracted Markdown.
            text = plain_text if len(plain_text) > len(markdown) * 1.5 else markdown
        else:
            text = markdown

    if not text or not text.strip():
        raise ValueError(f"No documentation extracted from {final_url}")
    return final_url, text


def ensure_model(name):
    if name.lower().endswith((":cloud", "-cloud")): return ""
    if name in installed_models: return name

    repo, sep, tag = name.partition(":")
    if sep and tag != "latest": return ""

    latest = f"{repo}:latest"
    if latest in installed_models: return latest

    matches = sorted(m for m in installed_models if m.partition(":")[0] == repo and not m.lower().endswith((":cloud", "-cloud")))
    if matches: return matches[0]

    # logger.info(f"Pulling {name}")
    # subprocess.run(["ollama", "pull", name], check=True, timeout=3600)

    return ""


def technical_assessment(card, model_name):
    local_model = ensure_model(model_name)
    if not local_model:
        logger.info(f"Skipping energy assessment for {model_name}: not installed locally")
        return ""

    try:
        vendor = energy.vendor.who()

        def has_profile(name):
            profile = energy.profiles.get(name, {}).get(vendor)
            return profile is not None and profile.get("count", 0) > 0

        def post(endpoint, payload, timeout=600):
            path = endpoint if endpoint.startswith("v1/") else f"api/{endpoint}"
            resp = requests.post(f"{ollama_api}/{path}", json=payload, timeout=timeout)
            if not resp.ok: raise ValueError(f"HTTP {resp.status_code} from /{path}: {resp.text}")
            return resp.json()

        def get_modes(name):
            try:
                info = post("show", {"model": name}, timeout=30)
                capabilities = set(info.get("capabilities") or [])
                logger.info(f"Capabilities for {name}: {', '.join(sorted(capabilities)) or 'unknown'}")
            except Exception as e:
                logger.warn(f"Could not determine capabilities for {name}: {e}")
                capabilities = set()

            if "decision" in capabilities: return ["decision"]

            if "completion" in capabilities:
                modes = ["generate", "chat"]
                if "embedding" in capabilities: modes.append("embed")
                return modes

            if "embedding" in capabilities: return ["embed"]

            return ["generate", "chat", "decision", "embed"]

        def run(name, mode):
            prompt = "Explain the differences between CPUs and GPUs in detail."

            if mode == "generate":
                result = post("generate", {"model": name, "prompt": prompt, "stream": False, "keep_alive": "5m", "options": {"temperature": 0, "seed": 42, "num_predict": 128}})
                tokens = result.get("prompt_eval_count", 0) + result.get("eval_count", 0)

            elif mode == "chat":
                result = post("chat", {"model": name, "messages": [{"role": "user", "content": prompt}], "stream": False, "keep_alive": "5m", "options": {"temperature": 0, "seed": 42, "num_predict": 128}})
                tokens = result.get("prompt_eval_count", 0) + result.get("eval_count", 0)

            elif mode == "embed":
                result = post("embed", {"model": name, "input": prompt, "keep_alive": "5m"})
                tokens = result.get("prompt_eval_count", 0)
                if not result.get("embeddings"): raise ValueError(f"No embeddings returned from {name}")

            elif mode == "decision":
                result = post("v1/systemone", {"model": name, "state": prompt, "questions": {"assessment": {"type": "noul", "instructions": "Does the state discuss differences between CPUs and GPUs?"}}, "keep_alive": "5m"})
                if not result.get("answers"): raise ValueError(f"No decisions returned from {name}")
                usage = result.get("usage") or {}
                tokens = usage.get("input_tokens", 0) + usage.get("output_tokens", 0)

            else:
                raise ValueError(f"Unsupported assessment mode: {mode}")

            if not tokens: raise ValueError(f"No evaluated tokens from {name} using {mode}")
            return tokens

        def unload(name, mode):
            if mode == "generate":
                post("generate", {"model": name, "prompt": "", "stream": False, "keep_alive": 0}, timeout=120)
            elif mode == "chat":
                post("chat", {"model": name, "messages": [], "stream": False, "keep_alive": 0}, timeout=120)
            elif mode == "embed":
                post("embed", {"model": name, "input": "", "keep_alive": 0}, timeout=120)
            elif mode == "decision":
                post("v1/systemone", {"model": name, "state": "Unload model.", "questions": {"assessment": {"type": "noul", "instructions": "Is this an unload request?"}}, "keep_alive": 0}, timeout=120)

        def safe_unload(name, mode):
            try: unload(name, mode)
            except Exception as e: logger.warn(f"Failed to unload {name}: {e}")

        def select_mode(name):
            errors = []

            for mode in get_modes(name):
                try:
                    tokens = run(name, mode)
                    logger.info(f"Selected {mode} for {name} ({tokens} tokens)")
                    return mode
                except Exception as e:
                    errors.append(f"{mode}: {e}")
                    logger.warn(f"Assessment mode {mode} failed for {name}: {e}")
                    safe_unload(name, mode)

            raise ValueError(f"No supported assessment mode for {name}: {'; '.join(errors)}")

        def measure(name, mode):
            try:
                run(name, mode)
                energy.record(name, lambda: run(name, mode), batches=3, repetitions_per_batch=3, reset=True)
            finally:
                safe_unload(name, mode)

        reference_model = base_model if has_profile(base_model) else ensure_model(base_model)
        if not reference_model: raise ValueError(f"Reference model {base_model} is not installed and has no energy profile")

        model_mode = select_mode(local_model)
        safe_unload(local_model, model_mode)

        reference_mode = None
        if not has_profile(reference_model) and local_model != reference_model:
            reference_mode = select_mode(reference_model)
            safe_unload(reference_model, reference_mode)

        time.sleep(2)
        energy.record_idle(intervals=2.0, batches=3, repetitions_per_batch=4, reset=True)

        if not has_profile(reference_model):
            logger.info(f"Recording base energy for {reference_model}")
            reference_mode = reference_mode or model_mode
            measure(reference_model, reference_mode)

        base_energy = energy.estimate(reference_model, 1.0)[1]
        if base_energy <= 0: raise ValueError("Invalid base energy")

        if local_model == reference_model:
            model_energy = base_energy
        else:
            logger.info(f"Recording energy for {local_model} using {model_mode}")
            measure(local_model, model_mode)
            model_energy = energy.estimate(local_model, 1.0)[1]

        if model_energy <= 0: raise ValueError("Invalid model energy")

        card.performance.energy_consumption = f"{round(100 * model_energy / base_energy)}cll"
        logger.info(f"Energy for {local_model} ({model_mode}): {card.performance.energy_consumption}")
        return card.performance.energy_consumption

    except Exception as e:
        logger.warn(f"Failed energy assessment for {model_name}: {e}")
        return ""


conn = aic.connect("http://127.0.0.1:5000", username="admin", password="admin")
card_names = {card["name"] for card in conn.status()["cards"]}
logger.info(f"bot has already registered {len(card_names)} cards")

try:
    installed_models = get_installed_models()
    logger.info(f"bot found {len(installed_models)} locally installed Ollama models")
except Exception as e:
    logger.warn(f"Could not retrieve locally installed Ollama models: {e}")
    installed_models = set()

if LOCAL_MODELS_ONLY:
    # Use every locally installed tag, not just model families found by web search.
    ollama_models = []
    for model in sorted(installed_models):
        if ollama_model_url(model):
            ollama_models.append(model)
        else:
            logger.warn(f"Skipping {model}: no corresponding ollama.com model URL")
    logger.info(f"bot found {len(ollama_models)} local models with candidate Ollama URLs")
else:
    ollama_models = fetch_ollama_models(5000)
    logger.info(f"bot found {len(ollama_models)} Ollama library models")

# Card identities mirror the model identifiers from Ollama. In local mode
# this includes each installed tag (e.g. clef:latest vs. clef:27b).
missing_models = [model for model in ollama_models if model not in card_names]
logger.info(f"bot found {len(missing_models)} new cards to import")

matcher._wait_until_ready()

for model_id in tqdm(missing_models):
    try:
        local_card = aic.ModelCard()
        # Names must not depend on semantic extraction finding a title.
        local_card.overview.name = model_id

        ollama_url = ollama_model_url(model_id) if LOCAL_MODELS_ONLY else f"https://ollama.com/library/{model_id}"
        if not ollama_url:
            logger.warn(f"No Ollama website URL for {model_id}; skipping")
            continue
        logger.info(f"Importing {model_id} from {ollama_url}")

        if LOCAL_MODELS_ONLY:
            # The website redirect helper may infer a different/default tag.
            # Always benchmark the exact tag reported by the local Ollama API.
            assessment_called = [False]

            def assess_installed(card, _website_model_name):
                if assessment_called[0]:
                    return card.performance.energy_consumption
                assessment_called[0] = True
                return technical_assessment(card, model_id)

            assessment_callback = assess_installed
        else:
            assessment_callback = technical_assessment

        # ALWAYS read the Ollama page itself first. The redirect helpers
        # sometimes point to HF/GitHub (or nowhere), which previously meant
        # the HTML + README for models like Clef was never processed.
        documents = []
        try:
            page_url, page_text = fetch_documentation(ollama_url)
            documents.append((page_url, page_text))
            logger.info(f"Parsed Ollama HTML for {model_id} ({len(page_text)} chars)")
        except Exception as e:
            logger.warn(f"Could not parse Ollama HTML for {model_id}: {e}")

        # Keep all existing redirects/metadata callbacks, but treat linked
        # documentation as supplementary, not as a replacement for the page.
        redirected_url = resolve_documentation_url(local_card, ollama_url, assessment_callback)
        if redirected_url != ollama_url:
            try:
                external_url, external_text = fetch_documentation(redirected_url)
                if all(existing_url != external_url for existing_url, _ in documents):
                    documents.append((external_url, external_text))
                    logger.info(f"Parsed linked documentation for {model_id} from {external_url}")
            except Exception as e:
                logger.warn(f"Linked documentation unavailable for {model_id}: {e}; using Ollama HTML")

        # Some community pages do not trigger ollama_redirect's callback.
        # Still run the same assessment once for each locally installed tag.
        if LOCAL_MODELS_ONLY and not assessment_called[0]:
            assessment_called[0] = True
            technical_assessment(local_card, model_id)

        if not documents:
            logger.warn(f"No usable model documentation for {model_id}; skipping")
            continue

        # Include the Ollama model's identity even when its README lacks a
        # title. Append external documentation if available for enrichment.
        text = f"# {model_id}\n\n" + "\n\n".join(
            f"Source: {source_url}\n\n{source_text}" for source_url, source_text in documents
        )
        source_url = documents[0][0]

        measured_energy = local_card.performance.energy_consumption
        matcher.complete_from_markdown(local_card, source_url, text, ["", ""])
        if measured_energy: local_card.performance.energy_consumption = measured_energy

        # Semantic matching may blank out or reinterpret the title. Preserve
        # the exact Ollama identifier after extraction, including local tags.
        local_card.overview.name = model_id
        quality = local_card.quality()

        if local_card.overview.name in card_names:
            logger.warn(f"{model_id} was already registered during import")
            continue

        # if quality < 0.3:
        #     logger.warn(f"Created but not submitted {model_id} due to low quality {quality:.3f}")
        #     local_card.overview.version = ""
        #     continue

        logger.info(local_card.overview.name)
        with conn.create() as card: card.merge(local_card)
        card_names.add(local_card.overview.name)

    except Exception as e:
        logger.warn(f"Failed to import {model_id}: {e}")
