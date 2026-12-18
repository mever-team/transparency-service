import json
import html2text
import markdown2
import rich
import io

from typing import Union

from jinja2 import environment
from rich.markdown import Markdown
from pydantic import BaseModel, create_model
from pydantic import Field as pydantic_Field
from aicard.card.dot_dict import DotDict
from aicard.card.fields import ShortText, LongText, Options, Field, Pattern, Date, Unit


def truncate(text, size):
    text = text.strip().split(" ")[0].split("\n")[0].split("/")[-1].strip()
    if size<3:
        return ""
    text = str(text)
    size = int(size)
    if len(text)<=size:
        return text
    return text[:(size-3)]+"..."

class ModelCard:
    def __init__(self, connector=None):
        object.__setattr__(self, "data", DotDict(
            title=ShortText(),
            overview=DotDict(
                name=ShortText("Name of the model.", is_simple=True, ai_act_element=1),
                description=LongText("Model introduction, purpose, capabilities, novelty and caveats.", is_refinable=True, is_simple=True, ai_act_element=1),
                creator=ShortText("Person or organization that developed the model.", is_simple=True, ai_act_element=1),
                date=Date("Model development completion date."),
                version=ShortText("Version identifier of the model.", ai_act_element=1),
                type=Options(self._type_options,"Model architecture or algorithm type.", is_simple=True),
                geographic_markets=LongText("Geographic markets.", is_simple=True, is_refinable=True, ai_act_element=1),
                parameters=Unit("Number of parameters", is_simple=True, units_symbol=['K', 'M', 'B', 'T'], units_name=['Thousand (K)', 'Million (M)', 'Billion (B)', 'Trillion (T)'], format=r'^\d+(?:K|M|B|T)$'),
                task=Options(self._task_options, "Model task.", is_simple=True, ai_act_element=2),
                license=ShortText("Licence and intellectual property (IP) information."),
                home=ShortText("URL hosting the model.", is_simple=True),
                contact=ShortText("Author contact information, such as email or address.", ai_act_element=1, is_simple=True),
                incident_handler=ShortText("Contact point for reporting incidents.", ai_act_element=11, is_simple=True),
                citation=LongText("How should the model be cited? Typically includes title, author, year, and publisher. May be a formatted citation or bibtex entries like @article.", technical_nature=True),
                design=LongText("System architecture, data flow diagrams, key design decisions and their rationale.", is_refinable=True, ai_act_element=3),
                more=LongText("Additional model information not found above.")),
            use=DotDict(
                use_cases=LongText("Intended use of the model.", is_simple=True, is_refinable=True),
                oversight=Options(["self-learning/autonomous", "human-in-the-loop", "human-on-the-loop", "human-in-command", "unknown"], "Defines the level of human control over the system."),
                user_groups=LongText("Intended users, for example categorized by background, role, or expertise.", is_simple=True, is_refinable=True),
                out_of_scope_use=LongText("Unintended or improper use of the model, for example in scenarios that could degrade its quality.", is_refinable=True),
                software=LongText("Software requirements and dependencies.", ai_act_element=2),
                hardware=LongText("Hardware requirements, for example for training and inference. These may include processor requirements, memory consumption, and operational load examples.", ai_act_element=2),
                instructions=LongText("Use instructions.", technical_nature=True, ai_act_element=11),
                interfaces=LongText("APIs and integration points.", technical_nature=True, ai_act_element=13),
                maintenance=LongText("Maintenance and update requirements, logging obligations for deployers.", technical_nature=True, ai_act_element=11),
                inputs_outputs=LongText("Description of the model's inputs and outputs formats, and how outputs feed into downstream decisions.", technical_nature=True, ai_act_element=3),
                factors=LongText("Foreseeable salient factors for which model performance may vary, as well as known constraints.", is_refinable=True, ai_act_element=13),
                trade_offs=LongText("Trade-offs made, such as accuracy vs. explainability.", ai_act_element=3),
                more=LongText("Additional information about intended uses not found above.", technical_nature=True)),
            training=DotDict(
                methodology=LongText("Training methodology overview.", ai_act_element=2),
                datasets=LongText("Dataset(s) used during training.", ai_act_element=4),
                sources=LongText("Includes links and citation to data sources, or the data acquisition process and their governance.", technical_nature=True, ai_act_element=4),
                motivation=LongText("Why were training datasets chosen?", is_refinable=True, ai_act_element=3),
                properties=LongText("Statistical properties of datasets (size, distribution, coverage).", technical_nature=True, ai_act_element=4),
                preprocessing=LongText("Data pre-processing for training (tokenizer, data augmentation etc.).", technical_nature=True, ai_act_element=4),
                bias_mitigation=LongText("Measures taken to detect and address dataset biases."),
                standards=Options(["none", "ISO","IEEE", "unknown"], "Technical or ethical frameworks used that define best practices for safety, quality, transparency, or risk management."),
                update=Options(["no", "yes", "unknown"], "Is tge training set up-to-date, of high quality, complete and representative of the environment the system will be deployed in?"),
                integrity=LongText("Technical measures against model theft, data poisoning, adversarial attacks, prompt injection (for LLM-based systems).",is_simple=True, is_refinable=True, ai_act_element=9),
                more=LongText("Additional training set information not found above.", technical_nature=True)),
            evaluation=DotDict(
                datasets=LongText("Dataset(s) used during evaluation and testing.", ai_act_element=4),
                sources=LongText("Includes links and citation to data sources, or the data acquisition process and their governance.", technical_nature=True, ai_act_element=4),
                motivation=LongText("Why were evaluation datasets chosen?", is_refinable=True, ai_act_element=3),
                preprocessing=LongText("Data pre-processing for evaluation (tokenizer, data augmentation etc.).", technical_nature=True, ai_act_element=4),
                standards=Options(["none", "ISO","IEEE", "unknown"], "Technical or ethical frameworks used that define best practices for safety, quality, transparency, or risk management."),
                update=Options(["no", "yes", "unknown"], "Is the evaluation set up-to-date, of high quality, complete and representative of the environment the system will be deployed in?", ai_act_element=6), # evaluate in conjunction of whether there are versions
                compatibility=Options(["no", "yes", "this is the first version", "unknown"],"Compatibility with earlier versions.", ai_act_element=13),
                more=LongText("Additional evaluation set information not found above.", technical_nature=True)
            ),
            performance=DotDict(
                analysis=LongText("Contains evaluation results with respect to model performance. Also lists performance metrics used, such as accuracy, precision, recall, F1, AUC, or fairness metrics.", is_refinable=True, ai_act_element=8),
                metrics=LongText("Benchmark results for any performance metrics.", technical_nature=True),
                thresholds=LongText("If decision thresholds are used, what are they, and why were those parameters chosen?", ai_act_element=10),
                methodology=LongText("Explanation of how metrics are calculated and averaged, with uncertainty measures and evaluation method.", is_refinable=True, technical_nature=True),
                environt=LongText("Description of the test conditions and environment.", ai_act_element=8),
                energy_consumption=Unit("A summary of energy consumption. Unit measuring is a centi-llama, meaning that 100 corresponds to the energy needed per output token by Llama3.2 3B, with greater values indicating higher energy consumption per token. Determines eco friendliness.", is_simple=True, units_symbol=['cll'], units_name=['Centi-llama (cLl)'], format=r'^\d+(?:cll)$'),
                environmental_impact=LongText("Report of energy consumption, CO2 emissions or any other environmental impact.", technical_nature=True),
                bias=LongText("Performance and bias across different groups (e.g. ethnicity, gender)", is_refinable=True, technical_nature=True, ai_act_element=8),
                robustness=LongText("Robustness and stress testing, and out-of-distribution performance", technical_nature=True, ai_act_element=8),
                limitations=LongText("Performance characteristics and limitations.", is_refinable=True, ai_act_element=11),
            ),
            safety=DotDict(
                ethics=LongText("Ethical considerations regarding datasets and usage of model, including harmful bias and discrimination concerns. Recommended mitigation measures.", is_simple=True, is_refinable=True),
                fairness=LongText("Bias or fairness assessments of the model, for example that indicate discrimination against demographic groups.", is_simple=True, is_refinable=True),
                monitoring=LongText("Ongoing monitoring procedures post-deployment, accuracy thresholds below which the system triggers a review, performance benchmarks disaggregated by demographic groups where relevant, procedures for acting on detected drift or bias.", is_refinable=True, ai_act_element=10),
                data_collection=LongText("Data collected from deployers.", is_refinable=True),
                review=LongText("Frequency of monitoring cycles, thresholds triggering a review or update, serious incident reporting procedure, procedure for feeding monitoring data back into risk management.", is_refinable=True, ai_act_element=12),
                risks=LongText("Possible threats to the model's validity (design and technical faults) and consequences. Includes identified risks to health, safety, and fundamental rights; risk estimation and evaluation; risk mitigation measures adopted; residual risks accepted; basis for accepting residual risks.", is_simple=True, is_refinable=True, ai_act_element=5),
                security=LongText("Access controls, encryption in transit and at rest, vulnerability management procedures.", is_simple=True, is_refinable=True, ai_act_element=9),
                caveats=LongText("Additional concerns that were not covered in the previous sections.", is_refinable=True),
                human_oversight=LongText("Override and stop mechanisms, interfaces enabling human operators to monitor outputs, training or qualification requirements for operators, documented procedures for human intervention.", ai_act_element=7),
                standards=LongText("List of harmonised standards applied (e.g. ISO/IEC 42001:2023, EN standards under the AI Act standardisation programme), common specifications, the extent to which each standard was applied, any deviations and their justification", ai_act_element=14)
            ),
        ))
        self.connector = connector # used by the client - the server does something else and model cards stored there
        # should never set this field
        #VersionControl.__init__(self)
        self.simple_fields = self.__get_simple_fields() # TODO: consider making this a fixed declaration to save on compute
        self.ai_act_fields = self.__get_ai_act_fields()

    def __enter__(self):
        assert self.connector, "You need a model card connector to use it as a context"
        return self

    def __exit__(self, exc_type, exc_value, traceback):
        self.commit()
        return False

    # def __del__(self):
    #     if self.connector:
    #         assert json.dumps(self.connector.prototype.tojson()) == json.dumps(self.data.tojson()), \
    #             "There are uncommitted changes to a model card with a connector. Do one of these:\n * Commit the changes\n * Detach the connector\n * Use the card as a context to auto-commit"

    def detach(self):
        self.connector = None
        return self

    def __getattr__(self, key):
        if key in ["data", "connector", "simple_fields"]: return object.__getattribute__(self, key)
        if key in self.data:
            ret = self.data[key]
            return ret.get() if isinstance(ret, Field) else ret
        raise AttributeError

    def __setattr__(self, key, value):
        if key in ["data", "connector", "simple_fields"]: return object.__setattr__(self, key, value)
        if key in self.data: self.data[key].set(value)
        return object.__setattr__(self, key, value)

    _task_options = [
                    "#Multimodal",
                    "Audio-Text-to-Text",
                    "Image-Text-to-Text",
                    "Image-Text-to-Image",
                    "Image-Text-to-Video",
                    "Visual Question Answering",
                    "Document Question Answering",
                    "Video-Text-to-Text",
                    "Visual Document Retrieval",
                    "Any-to-Any",

                    "#Computer Vision",
                    "Depth Estimation",
                    "Image Classification",
                    "Object Detection",
                    "Image Segmentation",
                    "Text-to-Image",
                    "Image-to-Text",
                    "Image-to-Image",
                    "Image-to-Video",
                    "Unconditional Image Generation",
                    "Video Classification",
                    "Text-to-Video",
                    "Zero-Shot Image Classification",
                    "Mask Generation",
                    "Zero-Shot Object Detection",
                    "Text-to-3D",
                    "Image-to-3D",
                    "Image Feature Extraction",
                    "Keypoint Detection",
                    "Video-to-Video",

                    "#Natural Language Processing",
                    "Text Classification",
                    "Token Classification",
                    "Table Question Answering",
                    "Question Answering",
                    "Zero-Shot Classification",
                    "Translation",
                    "Summarization",
                    "Feature Extraction",
                    "Text Generation",
                    "Fill-Mask",
                    "Sentence Similarity",
                    "Text Ranking",

                    "#Audio",
                    "Text-to-Speech",
                    "Text-to-Audio",
                    "Automatic Speech Recognition",
                    "Audio-to-Audio",
                    "Audio Classification",
                    "Voice Activity Detection",

                    "#Tabular",
                    "Tabular Classification",
                    "Tabular Regression",
                    "Time Series Forecasting",

                    "#Reinforcement Learning",
                    "Reinforcement Learning",
                    "Robotics",

                    "#Other",
                    "Other",
                    "unknown"
                    ]
    _type_options = [
                    "#Neural Networks",
                    "Convolutional Neural Network",
                    "Recurrent Neural Network",
                    "Multilayer Perceptron",
                    "Transformer",
                    "Graph Neural Network",
                    "Autoencoder",
                    "Generative Adversarial Network",


                    "#Classical Machine Learning",
                    "Linear Regression",
                    "Logistic Regression",
                    "K-Nearest Neighbors",
                    "Naive Bayes",
                    "Support Vector Machine",
                    "Decision Tree",


                    "#Ensemble Methods",
                    "Random Forest",
                    "Gradient Boosting",
                    "Ensemble Model",


                    "#Unsupervised / Representation Learning",
                    "Clustering Model",
                    "Dimensionality Reduction Model",


                    "#Reinforcement Learning",
                    "Reinforcement Learning Agent",


                    "#Other",
                    "Other",
                    "unknown"
                    ]

    def __get_simple_fields(self):
        # used internally in the constructor, as simple fields do not change
        simple_fields = dict()
        for k, v in self.data.items():
            if isinstance(v, dict):
                for field_k, field_v in v.items():
                    if hasattr(field_v, "is_simple") and field_v.is_simple:
                        assert field_k not in simple_fields, "Duplicate simple field names in card definition (they must be unique across categories)"
                        simple_fields[field_k] = field_v
            elif hasattr(v, "is_simple") and v.is_simple:
                assert k not in simple_fields, "Duplicate simple field names in card definition (they must be unique across categories)"
                simple_fields[k] = v
        if 'contact' in simple_fields:
            simple_fields['contact'] = simple_fields.pop('contact')
        return simple_fields

    def __get_ai_act_fields(self):
        # used internally in the constructor, as ai act fields do not change
        ai_act_fields = dict()
        for k, v in self.data.items():
            if isinstance(v, dict):
                for field_k, field_v in v.items():
                    adjusted_field_name = k+"_"+field_k
                    assert k not in ai_act_fields, "Duplicate ai act field names in card definition (they must be unique across categories)"
                    ai_act_fields[adjusted_field_name] = field_v
            elif hasattr(v, "is_simple") and v.ai_act_element:
                assert k not in ai_act_fields, "Duplicate ai act field names in card definition (they must be unique across categories)"
                ai_act_fields[k] = v
        return ai_act_fields

    def get_simple_fields(self):
        return self.simple_fields

    def get_ai_act_fields(self):
        return self.ai_act_fields

    def set_simple_fields(self, simple_field_values: dict[str,str]):
        for k, v in simple_field_values.items():
            assert k in self.simple_fields, "Not found simple field in card definition: "+str(k)
            self.simple_fields[k].set(v)

    def is_stable(self):
        return (not self.connector) or json.dumps(self.connector.prototype.data) == json.dumps(self.data)

    def gist(self, assistant):
        assert self.is_stable(), "Cannot obtain a gist while there are uncommited changes"
        if not self.connector:
            card = ModelCard()
            card.data.assign(self.data)
            assistant.refine(card)
        else:
            card = self.connector.create(self)
            assistant.refine(card)
        return card

    def complete(self, assistant, url: str):
        assert self.is_stable(), "Cannot obtain a gist while there are uncommited changes"
        assistant.complete(self, url)
        return self

    def merge(self, data: Union["ModelCard",dict], message: str|None=None):
        if isinstance(data, ModelCard): data = data.data
        assert isinstance(data, dict), "Can only merge with another model card or dct"
        self.data.append(data, message=message)

    def commit(self):
        from aicard.service import converters
        assert self.connector, "The current model card does not have any connector to commit to (either it was not obtained from a connection or it was detached)."
        if json.dumps(converters.dict2dynamic(self.connector.prototype.data)) == json.dumps(converters.dict2dynamic(self.data)):
            self.connector.client.logger.info(f"Nothing to commit")
            return
        result = self.connector.client.put(f"/transparency/card/{self.connector.id}", json=converters.dict2dynamic(self.data))
        assert result.status_code == 200, "Failed to commit"
        self.connector.prototype.data.assign(self.data)
        self.connector.client.logger.info(f"Committed card")

    def assign(self, other: "ModelCard"):
        self.data.assign(other.data)

    def summary(self):
        summary = ""
        #if self.data.overview.name:
        #    summary += " "+truncate(self.data.overview.name.split(" ")[0].split("\n")[0], 50)
        if self.data.overview.version:
            summary += " "+truncate(self.data.overview.version, 50)
        return summary[1:].replace("#","").replace("**","").strip() if summary else ""

    def energy(self):
        return self.data.performance.energy_consumption

    def quality(self) -> float:
        nom = 0
        denom = 0
        for key, dotdict in self.data.items():
            if isinstance(dotdict, DotDict):
                for field, value in dotdict.items():
                    denom += 1
                    if value: nom += 1
            else:
                denom += 1
                if dotdict: nom += 1
        return nom/denom

    def aiact(self) -> float:
        nom = 0
        denom = 0
        for field in self.ai_act_fields.values():
            denom += 1
            if field: nom += 1
        return nom/denom

    def to_markdown_card(self):
        card = ModelCard()
        card.title = self.title
        for key, dotdict in self.data.items():
            if isinstance(dotdict, DotDict):
                for field, value in dotdict.items():
                    if isinstance(value, Field): value = value.get()
                    assert isinstance(value, str)
                    card.data[key][field].set(html2text.html2text(value))
        return card

    def to_html_card(self):
        card = ModelCard()
        card.title = self.title
        for key, dotdict in self.data.items():
            if isinstance(dotdict, DotDict):
                for field, value in dotdict.items():
                    if isinstance(value, Field): value = value.get()
                    if not value: value = ""
                    assert isinstance(value, str), f"Field {key} {field} stores type {type(value)} and not a string"
                    # the following line is a trick so that simple strings remain simple strings without <p>
                    value = markdown2.markdown(value, extras=["markdown-in-html", "code-friendly"])
                    if value.startswith("<p>") and value.count("</p>")==1: value = value.strip()[3:-4]
                    card.data[key][field].set(value)
        return card

    def to_markdown(self):
        ret = ""
        card = self.to_markdown_card()
        for key, dotdict in card.data.items():
            if not isinstance(dotdict, DotDict):
                ret += f"# {dotdict.get()}\n"

        # Compute 5-star rating
        quality = self.quality()
        ret += "*"+str(int(round(quality*100)))+"% information completed*"
        ret += "\n"

        # Add fields
        for key, dotdict in card.data.items():
            if isinstance(dotdict, DotDict):
                segment = ""
                for field, value in dotdict.items():
                    val = value.get()
                    if val and val != "unknown":
                        val = val.strip()
                        segment += f"{('*' + field.replace('_', ' ') + '*').ljust(20)} {val}\n\n"

                if segment:
                    ret += f"\n## {key.replace('_', ' ')}\n" + segment
        return ret

    def to_html(self):
        ret = ""
        card = self.to_html_card()
        for key, dotdict in card.data.items():
            if not isinstance(dotdict, DotDict):
                ret += f"<h1>{dotdict.get()}</h1>\n"

        # Compute 5-star rating
        quality = self.quality()
        aiact = self.aiact()
        ret += "<div><i>"+str(int(round(quality*100)))+"% information completed</i></div>\n"
        ret += "<div><i>&le;"+str(int(round(aiact*100)))+"% AI act completed</i></div>\n"
        ret += "<h2>— Summary —</h2>\n"
        for field_name, field_value in self.get_simple_fields().items():
            ret += f"<p><b>{field_name}</b>: {field_value.get()}</p>\n"
        ret += "<h2>— Full Model Card —</h2>\n"
        for key, dotdict in card.data.items():
            if isinstance(dotdict, DotDict):
                segment = ""
                for field, value in dotdict.items():
                    v = value.get()
                    val = v.strip() if v else ""
                    if val and str(val) != "unknown":
                        field_label = field.replace("_", " ")
                        segment += f"<p><b>{field_label}</b>: {val}</p>\n"

                if segment:
                    section_title = key.replace("_", " ")
                    ret += f"<h2>{section_title}</h2>\n<div>{segment}</div>\n"

        return f"<div class='card'>{ret}</div>"

    def to_pydantic(self) -> type[BaseModel]:
        fields = {}
        sub_models = {}
        for category, values in self.data.items():
            if not isinstance(values, dict): continue
            sub_model_fields = {}
            for field, value in values.items():
                field_args = {'default': value.get(),'description': value.description}
                if isinstance(value, Options): field_args['enum'] = value.options()
                if isinstance(value, Pattern): field_args['pattern'] = value.pattern()
                sub_model_fields[field] = (str, pydantic_Field(**field_args))
            sub_model = create_model(category, **sub_model_fields)
            sub_models[category] = sub_model
            fields[category] = (sub_model, ...)
        pydantic_model = create_model('card', **fields)
        return pydantic_model

    def json_schema(self):
        schema = self.to_pydantic().model_json_schema()
        return schema

    def to_pydantic_per_category(self) -> dict[str, BaseModel]:
        models = {}
        for category, values in self.data.items():
            if not isinstance(values, dict): continue
            model_fields = {}
            for field, value in values.items():
                field_args = {'default': value.get(),'description': value.description}
                if isinstance(value, Options): field_args['enum'] = value.options()
                if isinstance(value, Pattern): field_args['pattern'] = value.pattern()
                model_fields[field] = (str, pydantic_Field(**field_args))
            model = create_model(category, **model_fields)()
            models[category] = model
        return models

    def json_schema_per_category(self):
        schemas = {category: model.model_json_schema() for category, model in self.to_pydantic_per_category().items()}
        return schemas

    def __str__(self):
        buffer = io.StringIO()
        console = rich.console.Console(file=buffer, force_terminal=True, color_system="truecolor")
        console.print(Markdown(self.to_markdown()))
        return buffer.getvalue().replace("\n\n", "\n")

    def json_dumps(self):
        return json.dumps(self.data)

    def save_json(self, filename: str):
        with open(filename, "w") as f:
            f.write(json.dumps(self.data))

    def load_json(self, filename: str):
        with open(filename, "r") as f:
            self.data.assign(json.loads(f.readline()))

    def save_html(self, filename: str):
        with open(filename, "w", encoding="utf-8") as f:
            f.write(self.to_html())
