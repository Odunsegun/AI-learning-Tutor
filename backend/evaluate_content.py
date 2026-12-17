"""Repeatable, offline structure checks. Human assessment fields are read verbatim."""
import json
from pathlib import Path

from . import ai_service, evidence, storage
from .catalog import DEMO


def evaluate():
    bank = json.loads(Path(__file__).with_name("questions.json").read_bytes())[DEMO["topic"]]
    checks = []
    human = []
    for case in DEMO["cases"]:
        n = case["index"]
        q = bank[n]
        note = next((s for s in storage.STUDY_NOTES if s["original"] == q and s["topic"] == DEMO["topic"]), {})
        checks.append({
            "index": n, "shape": storage.valid_question(q),
            "distinct": len({ai_service.normalized(o) for o in q["options"]}) == 4,
            "fixture_key_matches": q["answer"] == case["expected"],
            "label_matches": note.get("concept") == case["concept"],
            "level_matches": q["difficulty"] == case["difficulty"],
            "has_rationale": bool(note.get("rationale")),
            "approved_source": evidence.approved_url(note.get("source"), ["learn.microsoft.com"]),
        })
        human.append({"index": n, **case["human"]})
    return {"structural_checks": checks, "human_assessment": human}


if __name__ == "__main__":
    report = evaluate()
    print(json.dumps(report, indent=2))
    raise SystemExit(int(any(value is False for row in report["structural_checks"] for value in row.values())))
