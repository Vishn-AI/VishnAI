"""Scheduled, bounded research cycle. Never edits live runtime source.

The candidate search is deliberately deterministic and template-bounded. Winners
are stored as experiment artefacts and JSONL evidence; promotion to production code
requires a reviewed change. The workflow commits only those artefacts.
"""
from __future__ import annotations

import hashlib
import json
import os
import subprocess
import sys
from datetime import datetime, timezone
from pathlib import Path

from memory_hdc import AssociativeMemory
from verifier import pareto_frontier, verify_candidate

ROOT = Path(__file__).resolve().parent
DATASET = ROOT / "evolution_dataset.jsonl"
ARTIFACTS = ROOT / "artifacts"
BASELINE = """def solve(input_data):
    values = input_data.get("values", [])
    return {"values": sorted(values)}
"""
CANDIDATES = {
    "builtin_sorted": BASELINE,
    "stable_counting": """def solve(input_data):
    values = input_data.get("values", [])
    if not values:
        return {"values": []}
    if not all(isinstance(x, int) and -10000 <= x <= 10000 for x in values):
        return {"values": sorted(values)}
    counts = {}
    for value in values:
        counts[value] = counts.get(value, 0) + 1
    result = []
    for value in sorted(counts):
        result.extend([value] * counts[value])
    return {"values": result}
"""
}


def append_record(record: dict) -> None:
    DATASET.parent.mkdir(parents=True, exist_ok=True)
    with DATASET.open("a", encoding="utf-8") as handle:
        handle.write(json.dumps(record, sort_keys=True, ensure_ascii=False) + "\n")


def git_commit_artifacts(message: str) -> bool:
    if os.environ.get("GITHUB_ACTIONS") != "true" or os.environ.get("VISHN_ALLOW_GIT_COMMIT") != "1":
        return False
    subprocess.run(["git", "config", "user.name", "vishn-research-bot"], check=True)
    subprocess.run(["git", "config", "user.email", "vishn-research-bot@users.noreply.github.com"], check=True)
    subprocess.run(["git", "add", "research-engine/evolution_dataset.jsonl", "research-engine/artifacts", "research-engine/data"], check=True)
    staged = subprocess.run(["git", "diff", "--cached", "--quiet"])
    if staged.returncode == 0:
        return False
    subprocess.run(["git", "commit", "-m", message], check=True)
    subprocess.run(["git", "push"], check=True)
    return True


def run_cycle() -> dict:
    ARTIFACTS.mkdir(parents=True, exist_ok=True)
    memory = AssociativeMemory(ROOT / "data" / "hdc_memory.json")
    timestamp = datetime.now(timezone.utc).isoformat()
    baseline_metrics = verify_candidate(BASELINE)
    evaluated = []
    for name, source in CANDIDATES.items():
        digest = hashlib.sha256(source.encode()).hexdigest()
        remembered = memory.recall({"candidate": name, "sha256": digest}, limit=3)
        if any(item["content"].get("sha256") == digest for item in remembered):
            continue
        try:
            metrics = verify_candidate(source)
            result = {"name": name, "sha256": digest, "metrics": metrics, "source": source}
            if metrics["passed"] and (name == "builtin_sorted" or
               metrics["latency_ms"] < baseline_metrics["latency_ms"]):
                evaluated.append(result)
                memory.add("winner", {"candidate": name, "sha256": digest, "metrics": metrics})
            else:
                memory.add("failure", {"candidate": name, "sha256": digest, "metrics": metrics})
            append_record({
                "instruction": "research_experiment",
                "input": {"candidate": name, "hypothesis": "A bounded sorting implementation can preserve exact output while improving measured runtime."},
                "output": {"metrics": metrics, "accepted": result in evaluated},
                "reasoning": "Deterministic benchmark comparison; no model-generated rationale.",
                "timestamp": timestamp
            })
        except Exception as exc:
            memory.add("failure", {"candidate": name, "sha256": digest, "error": str(exc)})
            append_record({"instruction": "research_experiment", "input": {"candidate": name},
                           "output": {"accepted": False, "error": str(exc)[:1000]}, "timestamp": timestamp})
    frontier = pareto_frontier([{"name": "baseline", **baseline_metrics}] +
                               [{"name": item["name"], **item["metrics"]} for item in evaluated])
    winners = [item for item in evaluated if any(p["name"] == item["name"] for p in frontier)]
    for winner in winners:
        target = ARTIFACTS / (winner["name"] + ".py")
        target.write_text(winner["source"], encoding="utf-8")
    memory.save()
    report = {"timestamp": timestamp, "baseline": baseline_metrics,
              "evaluated": len(CANDIDATES), "winners": [w["name"] for w in winners],
              "frontier": frontier, "committed": False}
    (ARTIFACTS / "latest-report.json").write_text(json.dumps(report, indent=2), encoding="utf-8")
    report["committed"] = git_commit_artifacts("research: verified bounded experiment")
    return report


if __name__ == "__main__":
    print(json.dumps(run_cycle(), indent=2))
