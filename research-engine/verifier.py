"""Deterministic verification for fixed and dynamically proposed research benchmarks.

Dynamic model-generated oracles are consistency checks, not independent ground truth.
Their results remain provisional until reviewed against an external specification.
"""
from __future__ import annotations

import json
import os
import subprocess
import sys
import tempfile
import time
from pathlib import Path
from typing import Any

try:
    from sandbox import validate_source, CandidateRejected
except ImportError:
    from .sandbox import validate_source, CandidateRejected

try:
    import resource
except ImportError:
    resource = None

ROOT = Path(__file__).resolve().parent
BENCHMARKS = [
    {"input": {"operation":"sort","values":[3,1,2,2,5]}, "expected":{"values":[1,2,2,3,5]}},
    {"input": {"operation":"sort","values":[]}, "expected":{"values":[]}},
    {"input": {"operation":"dot_product","left":[1,2,3],"right":[4,5,6]}, "expected":{"value":32}},
    {"input": {"operation":"matrix_multiply","left":[[1,2],[3,4]],"right":[[5,6],[7,8]]}, "expected":{"matrix":[[19,22],[43,50]]}},
    {"input": {"operation":"poincare_distance","left":[0.0,0.0],"right":[0.2,0.1],"curvature":1.0}, "expected":{"distance":0.454899072012}},
    {"input": {"operation":"hdc_similarity","left":[1,-1,1,-1],"right":[1,1,1,-1]}, "expected":{"similarity":0.75}},
]

def _child(candidate: Path, payload: dict[str, Any]) -> dict[str, Any]:
    namespace: dict[str, Any] = {}
    source = candidate.read_text(encoding="utf-8")
    exec(compile(source, str(candidate), "exec"), namespace, namespace)
    solve = namespace.get("solve")
    if not callable(solve):
        raise TypeError("candidate must define solve(input_data)")
    output = solve(payload)
    if not isinstance(output, dict):
        raise TypeError("solve must return a dict")
    # Enforce a bounded JSON data contract between isolated process and parent.
    encoded = json.dumps(output, allow_nan=False, separators=(",", ":"))
    if len(encoded) > 1_000_000:
        raise ValueError("candidate output exceeds 1 MB")
    return output

def _worker(candidate: str, payload: str, output: str, memory_limit_mb: int) -> None:
    if resource is not None:
        limit = memory_limit_mb * 1024 * 1024
        resource.setrlimit(resource.RLIMIT_AS, (limit, limit))
        resource.setrlimit(resource.RLIMIT_CPU, (3, 3))
    result = _child(Path(candidate), json.loads(payload))
    peak_rss_mb = 0
    if resource is not None:
        usage = resource.getrusage(resource.RUSAGE_SELF)
        peak_rss_mb = int(usage.ru_maxrss / (1024 if sys.platform != "darwin" else 1024 * 1024))
    Path(output).write_text(json.dumps({"result": result, "peak_rss_mb": peak_rss_mb}, sort_keys=True, allow_nan=False), encoding="utf-8")

def _run_one(candidate: Path, payload: dict[str, Any], timeout_s: float, memory_limit_mb: int) -> tuple[dict[str, Any], float, int]:
    with tempfile.TemporaryDirectory(prefix="vishn-verify-") as tmp:
        output = Path(tmp) / "result.json"
        script = "from verifier import _worker; import sys; _worker(sys.argv[1], sys.argv[2], sys.argv[3], int(sys.argv[4]))"
        start = time.perf_counter()
        proc = subprocess.run(
            [sys.executable, "-I", "-c", script, str(candidate.resolve()), json.dumps(payload, allow_nan=False), str(output), str(memory_limit_mb)],
            cwd=str(ROOT), env={"PATH": os.environ.get("PATH", ""), "PYTHONPATH": str(ROOT), "PYTHONIOENCODING": "utf-8"},
            capture_output=True, text=True, timeout=timeout_s, check=False
        )
        elapsed_ms = (time.perf_counter() - start) * 1000
        if proc.returncode != 0 or not output.exists():
            raise RuntimeError((proc.stderr or proc.stdout or "candidate process failed")[-2000:])
        measured = json.loads(output.read_text(encoding="utf-8"))
        return measured["result"], elapsed_ms, int(measured.get("peak_rss_mb", 0))

def _run_source(source: str, cases: list[dict[str, Any]], timeout_s: float, memory_limit_mb: int) -> tuple[list[dict[str, Any]], list[float], list[int]]:
    validate_source(source)
    with tempfile.TemporaryDirectory(prefix="vishn-dynamic-candidate-") as tmp:
        candidate = Path(tmp) / "candidate.py"
        candidate.write_text(source, encoding="utf-8")
        compile(source, str(candidate), "exec")
        outputs, timings, memory = [], [], []
        for case in cases:
            result, elapsed, rss = _run_one(candidate, case["input"], timeout_s, memory_limit_mb)
            outputs.append(result); timings.append(elapsed); memory.append(rss)
        return outputs, timings, memory

def verify_candidate(source: str, timeout_s: float = 5.0, memory_limit_mb: int = 256,
                     benchmarks: list[dict[str, Any]] | None = None) -> dict[str, Any]:
    validate_source(source)
    cases = benchmarks if benchmarks is not None else BENCHMARKS
    if not cases:
        raise ValueError("at least one benchmark case is required")
    if len(cases) > 256:
        raise ValueError("benchmark suite exceeds 256 cases")
    first, latencies, memory = _run_source(source, cases, timeout_s, memory_limit_mb)
    second, _, _ = _run_source(source, cases, timeout_s, memory_limit_mb)
    deterministic = first == second
    correct = sum(a == case["expected"] for a, case in zip(first, cases))
    accuracy = correct / len(cases)
    return {
        "accuracy": accuracy, "loss": 1.0 - accuracy,
        "peak_ram_mb": max(memory, default=0),
        "latency_ms": sum(latencies) / max(1, len(latencies)),
        "deterministic": deterministic, "passed": deterministic and accuracy == 1.0,
        "cases": len(cases), "oracle_trust": "fixed_reference" if benchmarks is None else "external_or_caller_supplied"
    }

def verify_dynamic_proposal(proposal: dict[str, Any], timeout_s: float = 5.0,
                            memory_limit_mb: int = 256) -> dict[str, Any]:
    """Check generated oracle/candidate agreement and repeatability.

    Model-generated oracle and candidate share a provenance source. Passing means
    reproducible agreement only; never promote this result as independently verified.
    """
    problem = proposal.get("problem", proposal)
    oracle = problem.get("oracle_code")
    candidate = problem.get("candidate_code")
    raw_cases = problem.get("cases")
    if not isinstance(oracle, str) or not isinstance(candidate, str):
        raise ValueError("dynamic proposal must contain oracle_code and candidate_code")
    if not isinstance(raw_cases, list) or not 1 <= len(raw_cases) <= 256:
        raise ValueError("dynamic proposal must contain 1..256 cases")
    cases = []
    total_bytes = 0
    for item in raw_cases:
        if not isinstance(item, dict) or "input" not in item or "expected" not in item:
            raise ValueError("each dynamic case requires input and expected")
        payload = item["input"]
        expected = item["expected"]
        if not isinstance(payload, dict) or not isinstance(expected, dict):
            raise ValueError("dynamic input and expected output must be JSON objects")
        total_bytes += len(json.dumps(item, allow_nan=False))
        cases.append({"input": payload, "expected": expected})
    if total_bytes > 2_000_000:
        raise ValueError("dynamic benchmark suite exceeds 2 MB")
    validate_source(oracle)
    validate_source(candidate)
    oracle_first, oracle_times, oracle_memory = _run_source(oracle, cases, timeout_s, memory_limit_mb)
    oracle_second, _, _ = _run_source(oracle, cases, timeout_s, memory_limit_mb)
    candidate_first, candidate_times, candidate_memory = _run_source(candidate, cases, timeout_s, memory_limit_mb)
    candidate_second, _, _ = _run_source(candidate, cases, timeout_s, memory_limit_mb)
    oracle_deterministic = oracle_first == oracle_second
    candidate_deterministic = candidate_first == candidate_second
    oracle_matches_declared = all(actual == case["expected"] for actual, case in zip(oracle_first, cases))
    candidate_matches_oracle = candidate_first == oracle_first
    return {
        "status": "provisional_consistency_pass" if oracle_deterministic and candidate_deterministic and oracle_matches_declared and candidate_matches_oracle else "rejected",
        "passed": bool(oracle_deterministic and candidate_deterministic and oracle_matches_declared and candidate_matches_oracle),
        "oracle_deterministic": oracle_deterministic,
        "candidate_deterministic": candidate_deterministic,
        "oracle_matches_declared_cases": oracle_matches_declared,
        "candidate_matches_oracle": candidate_matches_oracle,
        "cases": len(cases),
        "latency_ms": sum(candidate_times) / max(1, len(candidate_times)),
        "peak_ram_mb": max(candidate_memory, default=0),
        "oracle_peak_ram_mb": max(oracle_memory, default=0),
        "oracle_trust": "untrusted_model_generated",
        "independently_verified": False,
        "promotion_allowed": False,
        "verification_note": "Agreement with a model-generated oracle is not independent correctness evidence."
    }

def dominates(a: dict[str, Any], b: dict[str, Any]) -> bool:
    av = (a["loss"], a["peak_ram_mb"], a["latency_ms"])
    bv = (b["loss"], b["peak_ram_mb"], b["latency_ms"])
    return all(x <= y for x, y in zip(av, bv)) and any(x < y for x, y in zip(av, bv))

def pareto_frontier(candidates: list[dict[str, Any]]) -> list[dict[str, Any]]:
    return [c for c in candidates if not any(dominates(other, c) for other in candidates if other is not c)]

if __name__ == "__main__":
    import argparse
    parser = argparse.ArgumentParser()
    parser.add_argument("candidate")
    args = parser.parse_args()
    print(json.dumps(verify_candidate(Path(args.candidate).read_text(encoding="utf-8")), indent=2))
