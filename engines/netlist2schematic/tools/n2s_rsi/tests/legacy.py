"""Recreate the pinned Max fixtures for replay tests only."""

from n2s_judge.release import read
from n2s_rsi import model, protocol


def policy32():
    data = read(model.CONFIG)
    data["visual"].pop("reasoning_effort")
    assert model.fingerprint(data) == protocol.POLICY32
    return data


def policy31():
    data = policy32()
    data.pop("comparison")
    data["version"] = "dual-3.1"
    alg = data["algorithm"]
    alg.pop("timing")
    alg.pop("web")
    alg.update(min_decided_visual=12, max_visual_loss_fraction=0.25, timing_sample=10,
               visual_admission=dict(repeat_questions=10, identity_questions=4,
                                     confirmation_limit=1, pilot_min_share=0.6))
    data["visual"].pop("controls")
    data["visual"].update(min_repeat_rate=0.8, max_disagreement=0.3, min_reader_agreement=0.7)
    assert model.fingerprint(data) == protocol.POLICY31
    return data
