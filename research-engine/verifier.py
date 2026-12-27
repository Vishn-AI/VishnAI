"""Deterministic benchmark harness for candidate Python algorithms.

Candidates expose: solve(input_data: dict) -> dict.
This is a resource-limited subprocess, not a security boundary for hostile code.
Run untrusted candidates only inside an OS/container sandbox with no secrets/network.
"""
from __future__ import annotations

import json
import os
import subprocess
import sys
import tempfile
import time
import statistics
from pathlib import Path
from sandbox import validate_source
from typing import Any

try:
    import resource
except ImportError:  # Windows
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
    Path(output).write_text(json.dumps({"result": result, "peak_rss_mb": peak_rss_mb}, sort_keys=True), encoding="utf-8")


def _run_one(candidate: Path, payload: dict[str, Any], timeout_s: float, memory_limit_mb: int) -> tuple[dict[str, Any], float, int]:
    with tempfile.TemporaryDirectory(prefix="vishn-verify-") as tmp:
        output = Path(tmp) / "result.json"
        script = (
            "from verifier import _worker; import sys; "
            "_worker(sys.argv[1], sys.argv[2], sys.argv[3], int(sys.argv[4]))"
        )
        start = time.perf_counter()
        proc = subprocess.run(
            [sys.executable, "-c", script, str(candidate.resolve()),
             json.dumps(payload), str(output), str(memory_limit_mb)],
            cwd=str(ROOT), env={"PATH": os.environ.get("PATH", ""), "PYTHONPATH": str(ROOT)},
            capture_output=True, text=True, timeout=timeout_s, check=False
        )
        elapsed_ms = (time.perf_counter() - start) * 1000
        if proc.returncode != 0 or not output.exists():
            raise RuntimeError((proc.stderr or proc.stdout or "candidate process failed")[-2000:])
        measured = json.loads(output.read_text(encoding="utf-8"))
        return measured["result"], elapsed_ms, int(measured.get("peak_rss_mb", 0))


def verify_candidate(source: str, timeout_s: float = 5.0, memory_limit_mb: int = 256, repetitions: int = 3) -> dict[str, Any]:
    validate_source(source)
    if repetitions < 2 or repetitions > 7:
        raise ValueError("repetitions must be between 2 and 7")
    with tempfile.TemporaryDirectory(prefix="vishn-candidate-") as tmp:
        candidate = Path(tmp) / "candidate.py"
        candidate.write_text(source, encoding="utf-8")
        compile(source, str(candidate), "exec")
        outputs: list[list[dict[str, Any]]] = []
        latency_samples: list[list[float]] = [[] for _ in BENCHMARKS]
        memory: list[int] = []
        for _ in range(repetitions):
            iteration = []
            for index, case in enumerate(BENCHMARKS):
                out, ms, rss = _run_one(candidate, case["input"], timeout_s, memory_limit_mb)
                iteration.append(out)
                latency_samples[index].append(ms)
                memory.append(rss)
            outputs.append(iteration)
        deterministic = all(result == outputs[0] for result in outputs[1:])
        first = outputs[0]
        correct = sum(a == case["expected"] for a, case in zip(first, BENCHMARKS))
        accuracy = correct / len(BENCHMARKS)
        case_medians = [statistics.median(samples) for samples in latency_samples]
        return {
            "accuracy": accuracy,
            "loss": 1.0 - accuracy,
            "peak_ram_mb": max(memory, default=0),
            "latency_ms": statistics.median(case_medians),
            "deterministic": deterministic,
            "passed": deterministic and accuracy == 1.0,
            "cases": len(BENCHMARKS),
            "repetitions": repetitions
        }


def dominates(a: dict[str, Any], b: dict[str, Any]) -> bool:
    """True when a is no worse on all metrics and strictly better on one."""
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
