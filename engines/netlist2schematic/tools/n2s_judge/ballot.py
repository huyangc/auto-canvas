"""Read blinded ballots. Controls, ties, disagreements and invalid items are explicit."""
from __future__ import annotations

from collections import Counter
from itertools import combinations
import json
import math
import re

from .evidence import check, digest, packed
from .judge import card, decide, policy, r21_projection
from .material import case
from .trial import cost


def interval(success, count):
    """Wilson 95% interval. Undefined when the sample has no decided votes."""
    if not count:
        return None
    check(0 <= success <= count, "bogus interval")
    z = 1.959963984540054
    p = success/count
    a = p + z*z/(2*count)
    d = z*math.sqrt(p*(1-p)/count+z*z/(4*count**2))
    return [(a-d)/(1+z*z/count), (a+d)/(1+z*z/count)]


def typed_answers(path, valid=("L", "R", "T", "U")):
    text = path.read_text(encoding="utf-8-sig")
    records = {}
    for raw in text.splitlines():
        if not raw.strip():
            continue
        num, vote, *message = raw.split(maxsplit=2)
        check(re.fullmatch("[A-Z][0-9]{3,4}", num) and num not in records, "unknown or duplicate trial")
        check(vote in valid, "bad vote: "+num)
        records[num] = (vote, message[0] if message else "")
    return records


def votes(folder, reader):
    indexes = folder/(reader+"-key.json")
    replies = folder/(reader+".txt")
    key = json.loads(indexes.read_bytes())
    answers = typed_answers(replies)
    check(set(answers) == set(key), "incomplete / extra blind ballots")
    unique, controls = {}, []
    record = {"reader": reader, "keys": digest(indexes.read_bytes()),
              "answers": digest(replies.read_bytes()), "total": len(key),
              "repeats": 0, "stable": 0, "identical": 0, "identical_tie": 0,
              "replica_calls": 0, "replica_same": 0}
    for num, row in sorted(key.items()):
        answer, reason = answers[num]
        j = row["ordinal"]
        if row.get("identical"):
            check(row["images"][0] == row["images"][1], "invalid sham")
            record["identical"] += 1
            record["identical_tie"] += int(answer == "T")
            continue
        check({row["a"], row["b"]} == {row["left"], row["right"]} and
              row["images"][0] != row["images"][1], "bad blind trial")
        vote = answer
        if answer in ("L", "R"):
            choice = row[{"L": "left", "R": "right"}[answer]]
            vote = "A" if choice == row["a"] else "B"
        value = dict(vote=vote, appearance=answer, number=num, reason=reason,
                     images=row["images"][::-1] if row["swap"] else row["images"])
        if row.get("repeat"):
            controls.append((j, value))
            continue
        check(j not in unique, "duplicate ordinal")
        unique[j] = {k:row[k] for k in ("id", "groups", "a", "b", "ordinal")}
        unique[j]["vote"] = value
    record["counts"] = dict(Counter(r["vote"]["appearance"] for r in unique.values()))
    for j, repeat in controls:
        original = unique[j]["vote"]
        check(original["images"] == repeat["images"], "nonidentical repeat")
        record["repeats"] += 1
        equal = original["vote"] == repeat["vote"]
        record["stable"] += equal
        if {original["vote"], repeat["vote"]} <= {"A", "B"}:
            record["replica_calls"] += 1
            record["replica_same"] += equal
    return unique, record


def agreement(a, b):
    check(len(a) == len(b) and a, "different panels")
    total = len(a)
    exact = sum(x == y for x, y in zip(a, b))
    clear = [(x, y) for x, y in zip(a, b) if {x, y} <= {"A", "B"}]
    first, second = Counter(a), Counter(b)
    chance = sum(first[k]*second[k] for k in first)/total**2
    return dict(n=total, same=exact, both_direction=len(clear),
                agree_direction=sum(x == y for x, y in clear),
                kappa=None if chance >= 1 else (exact/total-chance)/(1-chance))


def panel(root, name, reviewers):
    rows, receipt = {}, {}
    for letter in reviewers:
        rows[letter], receipt[letter] = votes(root/"reading"/name, letter)
    first = rows[reviewers[0]]
    check(all(set(c) == set(first) for c in rows.values()), "reader panels differ")
    paired = []
    for i in sorted(first):
        entry = {k:v for k,v in first[i].items() if k != "vote"}
        check(all({k:v for k,v in c[i].items() if k != "vote"} == entry for c in rows.values()),
              "different layout pair across readers")
        vote = {k:unit[i]["vote"] for k,unit in rows.items()}
        check(len({tuple(t["images"]) for t in vote.values()}) == 1, "reader image drift")
        labels = {t["vote"] for t in vote.values()}
        outcome = next(iter(labels)) if len(labels) == 1 else "split"
        paired.append(dict(entry, readers=vote, human=False, target=outcome))
    receipt["agreement"] = {a+b: agreement(*[[t["readers"][k]["vote"] for t in paired]
                                              for k in (a, b)])
                            for a, b in combinations(reviewers, 2)}
    receipt["opinions"] = dict(Counter(t["target"] for t in paired))
    receipt["pair_hash"] = digest(packed(paired))
    return paired, receipt


def preference(x, y):
    """Prefer larger values. Numeric noise and unobserved calls are excluded."""
    if x is None or y is None:
        return "unknown"
    return "A" if x-y > 1.e-7 else "B" if y-x > 1.e-7 else "tie"


def observations(root, panel):
    cache = {}
    for item in panel:
        k = item["id"]
        if k not in cache:
            cache[k] = case(root, k)
        row = cache[k]
        a, b = (row["candidates"][item[s]] for s in ("a","b"))
        for t in item["readers"].values():
            check([a["svg"], b["svg"]] == t["images"], "changed alternatives")
        yield item, a, b


def score(items, cfg):
    for t, a, b in items:
        row = {**t, "order": preference(-a["rank"], -b["rank"]),
               "geometry": preference(-cost(a["ink"]), -cost(b["ink"])),
               "geometry_final": preference(-cost(a["metrics"]), -cost(b["metrics"])),
               "r21": preference(r21_projection(a["sketch"]), r21_projection(b["sketch"])),
               "r21_final": preference(a["finished"]["r21"], b["finished"]["r21"])}
        for stage, col in (("sketch", "draft"), ("finished", "index")):
            left, right = [card(x[stage], cfg) for x in (a, b)]
            result = decide(left, right, cfg)
            row[col] = result["direction"]
            row[col+"_call"] = result["decision"]
            row[col+"_strong"] = result.get("strong")
            row[col+"_delta"] = result["delta"]
            row[col+"_reason"] = result["reasons"]
            row[col+"_terms"] = result["contributions"]
        yield row


def summary(evaluations, field, target="target"):
    count = Counter(total=0, clear=0, hit=0, miss=0, abstain=0, both=0, close=0, forced=0)
    for r in evaluations:
        count["total"] += 1
        actual, prediction = r[target], r.get(field)
        called = prediction in ("A","B")
        if actual in ("A", "B"):
            count["clear"] += 1
            count["both"] += int(called)
            count["hit" if prediction == actual else "miss" if called else "abstain"] += 1
        elif actual == "T":
            count["close"] += 1
            count["forced"] += int(called)
    return dict(count, interval=interval(count["hit"], count["both"]))


if __name__ == "__main__":
    from argparse import ArgumentParser
    from pathlib import Path
    p = ArgumentParser()
    p.add_argument("root", type=Path)
    p.add_argument("name", choices=("validation", "development", "test"))
    p.add_argument("--readers", default="A")
    p.add_argument("--policies", nargs="+", default=["p0","p1","p2"])
    a = p.parse_args()
    if a.name == "test":
        from .trial import frozen
        frozen(a.root, policy())
    pairs, records = panel(a.root, a.name, a.readers)
    print(records)
    data = list(observations(a.root, pairs))
    for v in a.policies:
        pred = list(score(data, policy(v)))
        if a.name == "test":
            pred = [r for r in pred if "random" in r["groups"]]
        stats = {}
        for key in ("order","geometry","r21","r21_final","draft","draft_call","index","index_call"):
            x = summary(pred, key)
            stats[key] = "%d/%d [of %d]" % (x["hit"], x["both"], x["clear"])
        print(v, stats)
