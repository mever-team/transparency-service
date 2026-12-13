NEW_MODELS_LIMIT = 50  # 0 disables Hugging Face discovery.
UPDATE_EXISTING = False
ADD_RELATIONS = True
REMOVE_FAMILIES = False  # Delete existing family cards before rebuilding.

import requests
import aicard as aic
import trafilatura

from collections import defaultdict
from tqdm import tqdm
from urllib.parse import urlparse
from aicard.card.fields import Field
from aicard.service.assistants import SemanticMatcher
from aicard.utils.import_addons import (
    huggingface_redirect,
    github_redirect,
    ollama_redirect,
)

BASE_URL = "http://127.0.0.1:5000"
API_URL = BASE_URL + "/transparency"
USERNAME = "admin"
PASSWORD = "admin"
FAMILY_VERSION = "family"
RELATION_MESSAGE = ""

logger = aic.service.logger.Logger()


def api(method, path, **kwargs):
    global session
    if session is None:
        session = requests.Session()
        login()
    response = session.request(method, API_URL + path, timeout=30, **kwargs)
    if response.status_code == 401:
        login()
        response = session.request(method, API_URL + path, timeout=30, **kwargs)
    response.raise_for_status()
    return response


def login():
    response = session.post(
        API_URL + "/login",
        json={"username": USERNAME, "password": PASSWORD},
        timeout=30,
    )
    response.raise_for_status()
    session.headers["Authorization"] = "Bearer " + response.json()["token"]


def fetch_top_hf_models(limit):
    response = requests.get(
        "https://huggingface.co/api/models",
        params={"sort": "downloads", "direction": -1, "limit": limit},
        timeout=30,
    )
    response.raise_for_status()
    return [model["id"] for model in response.json()][:limit]


def hf_model_id(url):
    parsed = urlparse(url or "")
    if parsed.hostname not in ("huggingface.co", "www.huggingface.co"):
        return None
    parts = parsed.path.strip("/").split("/")
    if len(parts) < 2 or parts[0] in ("datasets", "spaces", "collections", "api"):
        return None
    return "/".join(parts[:2])


def family_description(name):
    return f"This model card represents the {name} family of models."


def is_family(card):
    return card.data["overview"]["version"].get() in (FAMILY_VERSION, "model family")


def snapshot_fields(card):
    return {
        category: {
            key: field.get()
            for key, field in fields.items()
            if isinstance(field, Field)
        }
        for category, fields in card.data.items()
        if isinstance(fields, dict)
    }


def common_value(members, category, key):
    if len(members) < 2:
        return None
    values = [member.get(category, {}).get(key) for member in members]
    first = values[0]
    if not first or str(first).strip().lower() in ("", "unknown", "n/a"):
        return None
    return first if all(value == first for value in values) else None


def build_family_card(name, members):
    card = aic.ModelCard()
    description = family_description(name)
    # A single derivative is not sufficient to establish shared content.
    # Leave non-common fields at their empty/default schema values.
    if len(members) >= 2:
        for category, fields in card.data.items():
            if not isinstance(fields, dict):
                continue
            for key, field in fields.items():
                if not isinstance(field, Field):
                    continue
                if category == "overview" and key in ("name", "version", "description"):
                    continue
                value = common_value(members, category, key)
                if value is not None:
                    field.set(value)
        shared_description = common_value(members, "overview", "description")
        if shared_description:
            description += "\n\n" + shared_description
    card.data["overview"]["name"].set(name)
    card.data["overview"]["version"].set(FAMILY_VERSION)
    card.data["overview"]["description"].set(description)
    return card


def retrieve_model(home):
    local_card = aic.ModelCard()
    url = home
    timeout = matcher.external_get_timeout_sec

    url = ollama_redirect(
        local_card, url, external_get_timeout_sec=timeout, callback=None
    ) or url
    url = huggingface_redirect(
        local_card, url, external_get_timeout_sec=timeout
    ) or url
    url = github_redirect(
        local_card, url, external_get_timeout_sec=timeout
    ) or url

    parsed = urlparse(url)
    if parsed.scheme not in ("http", "https") or not parsed.netloc:
        raise ValueError(f"Invalid URL: {url}")

    response = requests.get(url, timeout=timeout)
    response.raise_for_status()
    url = response.url
    text = response.text

    if not urlparse(url).path.lower().endswith((".md", ".markdown")):
        text = trafilatura.extract(
            text, output_format="markdown", include_formatting=True,
            include_links=True,
        )
    if not text:
        raise ValueError("No model documentation retrieved.")

    completion = matcher.complete_from_markdown(local_card, url, text, ["", ""])
    local_card.data["overview"]["home"].set(home)
    model_id = hf_model_id(home)
    if model_id:
        local_card.data["overview"]["name"].set(model_id.split("/")[-1])
    return local_card, completion


def create_card(local_card):
    card_id = api("POST", "/card", json={}).json()
    try:
        card = conn.attach(card_id)
        card.assign(local_card)
        card.commit()
    except Exception:
        try:
            api("DELETE", f"/card/{card_id}")
        except Exception as e:
            logger.warn(f"Could not remove incomplete card {card_id}: {e}")
        raise
    return card_id


def load_registry():
    models = {}
    families = {}
    # This snapshot is taken before importing anything new.
    for entry in tqdm(conn.owned_cards(), desc="Loading registry"):
        card_id = entry["id"]
        card = conn.attach(card_id)
        overview = card.data["overview"]
        name = str(overview["name"].get() or "").strip()
        home = str(overview["home"].get() or "").strip()

        # Only explicit family versions are eligible for removal.
        if REMOVE_FAMILIES and is_family(card):
            api("DELETE", f"/card/{card_id}")
            logger.info(f"Removed model family {name} ({card_id})")
            continue

        if is_family(card):
            family_key = name.lower()
            if family_key in families:
                logger.warn(f"Duplicate family {name}: {families[family_key]} and {card_id}")
                continue
            families[family_key] = card_id
        else:
            models[card_id] = {"name": name, "home": home}

    logger.info(f"Registered {len(models)} models and {len(families)} families")
    return models, families


def update_existing_models(models):
    completions = []
    qualities = []
    for card_id, metadata in tqdm(list(models.items()), desc="Updating models"):
        home = metadata["home"]
        if not home or home.casefold() in ("n/a", "unknown"):
            continue
        try:
            card = conn.attach(card_id)
            local_card, completion = retrieve_model(home)

            # Retain a previously normalized specialization version even
            # when ADD_RELATIONS is disabled for this particular run.
            previous_name = card.data["overview"]["name"].get()
            previous_version = card.data["overview"]["version"].get()
            if previous_name and previous_version == previous_name and "-" in previous_name:
                local_card.data["overview"]["version"].set(local_card.data["overview"]["name"].get() or previous_name)

            card.assign(local_card)
            card.commit()
            models[card_id]["name"] = str(card.data["overview"]["name"].get() or "")

            completions.append(completion)
            qualities.append(int(any(
                card.data["safety"][key].get()
                for key in ("ethics", "fairness", "risks", "security", "caveats")
            )))
            logger.info(
                f"Updated {card.data['overview']['name'].get()} ({card_id})"
                f"\n * avg completion {sum(completions)/len(completions):.3f}"
                f"\n * avg safety coverage {sum(qualities)/len(qualities):.3f}"
            )
        except Exception as e:
            logger.warn(f"Could not update card {card_id}: {e}")


def discover_models(models):
    registered_ids = {
        model_id.casefold()
        for metadata in models.values()
        if (model_id := hf_model_id(metadata["home"]))
    }
    legacy_names = {
        metadata["name"].casefold()
        for metadata in models.values()
        if not hf_model_id(metadata["home"])
    }
    discovered = fetch_top_hf_models(NEW_MODELS_LIMIT)
    missing_models = [
        model_id for model_id in discovered
        if model_id.casefold() not in registered_ids
        and model_id.split("/")[-1].casefold() not in legacy_names
    ]
    logger.info(f"Found {len(missing_models)} new models")

    for model_id in tqdm(missing_models, desc="Importing models"):
        if model_id.casefold() in registered_ids:
            continue
        try:
            home = f"https://huggingface.co/{model_id}"
            local_card, _ = retrieve_model(home)
            quality = local_card.quality()
            if quality < 0.3 or not local_card.data["overview"]["name"].get():
                local_card.data["overview"]["version"].set("")
                logger.warn(f"Importing {model_id} as draft (quality {quality:.3f})")
            card_id = create_card(local_card)
            models[card_id] = {
                "name": str(local_card.data["overview"]["name"].get() or ""),
                "home": home,
            }
            registered_ids.add(model_id.casefold())
        except Exception as e:
            logger.warn(f"Could not import {model_id}: {e}")


def ensure_family(name, members, families, relation_cache, base_models):
    # Prefer an actual published model with the same name, without editing it.
    if name in base_models:
        card_id = base_models[name]
        logger.info(f"Using existing base model {name} ({card_id})")
        return card_id

    local_card = build_family_card(name, members)
    if name in families:
        card_id = families[name]
        card = conn.attach(card_id)
        # A family may have been promoted to a proper model since registry loading.
        if not is_family(card):
            if not card.data["overview"]["version"].get():
                raise ValueError(f"Existing base model {name} is not published.")
            logger.info(f"Using existing base model {name} ({card_id})")
            return card_id
        # Reset every schema field explicitly, including previously inherited values.
        # The server derives the title from the family name on commit.
        for category, fields in local_card.data.items():
            if not isinstance(fields, dict):
                continue
            for key, field in fields.items():
                if isinstance(field, Field):
                    card.data[category][key].set(field.get())
        card.commit()
        logger.info(f"Updated model family {name} ({card_id})")
        return card_id

    card_id = create_card(local_card)
    families[name] = card_id
    relation_cache[card_id] = set()
    logger.info(f"Created model family {name} ({card_id})")
    return card_id


def ensure_specialization(parent_id, child_id, relation_cache):
    if parent_id == child_id:
        return
    if parent_id not in relation_cache:
        history = api("GET", f"/card/history/{parent_id}").json()["history"]
        relation_cache[parent_id] = {
            (v, msg) for u, v, msg in history.get("edges", [])
            if u == parent_id
        }
    relation = (child_id, RELATION_MESSAGE)
    if relation in relation_cache[parent_id]:
        return
    api(
        "POST", f"/card/{parent_id}/relation/{child_id}",
        json={"message": RELATION_MESSAGE},
    )
    relation_cache[parent_id].add(relation)
    logger.info(f"Specialization: {parent_id} -> {child_id}")


def build_model_families(models, families):
    family_members = defaultdict(set)
    leaf_relations = []
    relation_cache = {}

    # Identify every required prefix before editing any model. A real model
    # may itself be a specialization of a shorter name and a base for others.
    model_names = {}
    for card_id, metadata in models.items():
        model_id = hf_model_id(metadata["home"])
        name = model_id.split("/")[-1] if model_id else metadata["name"]
        if not name:
            continue
        model_names[card_id] = name
        parts = name.lower().split("-")
        if len(parts) > 1 and all(parts):
            for i in range(1, len(parts)):
                family_members["-".join(parts[:i])].add(card_id)
    family_names = set(family_members)

    # A published proper model takes precedence over a synthetic family.
    # Select the lowest ID deterministically if multiple real models match.
    base_models = {}
    for card_id, name in sorted(model_names.items()):
        key = name.lower()
        if key not in family_names or key in base_models:
            continue
        try:
            card = conn.attach(card_id)
            if not is_family(card) and card.data["overview"]["version"].get():
                base_models[key] = card_id
        except Exception as e:
            logger.warn(f"Could not inspect base model {name}: {e}")

    member_snapshots = {}
    for card_id, name in tqdm(model_names.items(), desc="Processing specializations"):
        parts = name.lower().split("-")
        if len(parts) < 2 or not all(parts):
            continue

        try:
            # Preserve the metadata and version of proper base works, even
            # when they are also derivatives of a shorter model name.
            card = conn.attach(card_id)
            if name.lower() not in family_names:
                # A nonempty version publishes the card, including former drafts.
                card.data["overview"]["name"].set(name)
                card.data["overview"]["version"].set(name)
                card.commit()
                models[card_id]["name"] = name

            member_snapshots[card_id] = snapshot_fields(card)
            leaf_relations.append(("-".join(parts[:-1]), card_id))
        except Exception as e:
            logger.warn(f"Could not process specialization {name}: {e}")

    ready_families = {}
    for name in tqdm(
        sorted(family_names, key=lambda n: (n.count("-"), n)),
        desc="Updating model families",
    ):
        try:
            member_ids = family_members[name]
            # Never infer agreement from an incomplete subset of descendants.
            if name not in base_models and not member_ids.issubset(member_snapshots):
                logger.warn(f"Skipping common fields for {name}: some derivatives could not be read")
                # Preserve an existing family rather than erasing valid content
                # because of a temporary read failure.
                if name in families:
                    ready_families[name] = families[name]
                    continue
                members = []
            else:
                members = [member_snapshots[card_id] for card_id in sorted(member_ids)
                           if card_id in member_snapshots]
            ready_families[name] = ensure_family(
                name, members, families, relation_cache, base_models
            )
        except Exception as e:
            logger.warn(f"Could not update family {name}: {e}")

    for name, child_id in tqdm(ready_families.items(), desc="Linking model families"):
        parent_name = name.rpartition("-")[0]
        if parent_name in ready_families:
            try:
                ensure_specialization(ready_families[parent_name], child_id, relation_cache)
            except Exception as e:
                logger.warn(f"Could not link family {name}: {e}")

    for parent_name, child_id in tqdm(leaf_relations, desc="Linking specializations"):
        if parent_name in ready_families:
            try:
                ensure_specialization(ready_families[parent_name], child_id, relation_cache)
            except Exception as e:
                logger.warn(f"Could not link model {child_id}: {e}")


session = None
conn = None
matcher = None


def main():
    global conn, matcher
    if NEW_MODELS_LIMIT < 0:
        raise ValueError("NEW_MODELS_LIMIT must be nonnegative.")
    if not (NEW_MODELS_LIMIT or UPDATE_EXISTING or ADD_RELATIONS or REMOVE_FAMILIES):
        return

    conn = aic.connect(BASE_URL, username=USERNAME, password=PASSWORD)
    if NEW_MODELS_LIMIT or UPDATE_EXISTING:
        matcher = SemanticMatcher(
            "sentence-transformers/all-mpnet-base-v2",
            external_get_timeout_sec=3,
            matching_strictness=0,
            fuzzer_weight=0.25,
            promote_filling_simple_fields=0.1,
        )
        matcher.start(logger=logger)
        matcher._wait_until_ready()

    models, families = load_registry()
    if UPDATE_EXISTING:
        update_existing_models(models)
    if NEW_MODELS_LIMIT:
        try:
            discover_models(models)
        except requests.RequestException as e:
            logger.warn(f"Hugging Face discovery failed: {e}")
    if ADD_RELATIONS:
        build_model_families(models, families)

    logger.info(f"Finished with {len(models)} models and {len(families)} model families")


if __name__ == "__main__":
    main()
