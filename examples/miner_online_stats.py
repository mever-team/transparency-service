import aicard as aic
from tqdm import tqdm
from aicard.service.logger import Logger
from aicard.service.assistants import SemanticMatcher

conn = aic.connect("https://trai.mever.gr", username="admin", password="admin")
card_names = {card["name"] for card in conn.status()["cards"]}

logger = aic.service.logger.Logger()
matcher = SemanticMatcher(
    "sentence-transformers/all-mpnet-base-v2",
    external_get_timeout_sec=3,
    matching_strictness=0,
    fuzzer_weight=0.25,
    promote_filling_simple_fields=0.1)
matcher.start(logger=logger)

cards = conn.owned_cards()
qualities = []
print(len(cards))
for _card in tqdm(cards):
    card = conn.attach(_card["id"])
    #qualities.append(card.quality())
    qualities.append(1 if card.safety.ethics or card.safety.fairness or card.safety.risks or card.safety.security or card.safety.caveats else 0)
    print(f"avg quality f{sum(qualities)/len(qualities):.3f}")
