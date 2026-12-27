"""Threshold-triggered evolution from newly verified Pareto-winning trajectories.

CPU runners update deterministic HDC/evolution priors. Optional LoRA training is
opt-in and requires an explicitly supplied local model path.
"""
from __future__ import annotations

import json
import os
from pathlib import Path
from typing import Any

from evolver import fast_evolve

ROOT = Path(__file__).resolve().parent
DATASET = ROOT / "evolution_dataset.jsonl"
CHECKPOINT = ROOT / "data" / "auto_evolution_state.json"
THRESHOLD = max(1, int(os.getenv("VISHN_AUTO_EVOLVE_THRESHOLD", "10")))

def _read_state() -> dict[str, Any]:
    if not CHECKPOINT.exists():
        return {"version": 1, "line_cursor": 0, "pending": [], "batches": 0}
    state = json.loads(CHECKPOINT.read_text(encoding="utf-8"))
    if not isinstance(state, dict) or state.get("version") != 1:
        raise ValueError("unsupported auto-evolution checkpoint")
    return state

def _atomic_write(path: Path, value: dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_suffix(path.suffix + ".tmp")
    temporary.write_text(json.dumps(value, indent=2, sort_keys=True) + "\n", encoding="utf-8")
    os.replace(temporary, path)

def _winning_trajectory(row: Any) -> dict[str, Any] | None:
    if not isinstance(row, dict):
        return None
    output = row.get("output", {})
    if not isinstance(output, dict) or output.get("accepted") is not True:
        return None
    metrics = output.get("metrics")
    if not isinstance(metrics, dict):
        return None
    try:
        latency = float(metrics["latency_ms"])
        ram = float(metrics["peak_ram_mb"])
        loss = float(metrics["loss"])
    except (KeyError, TypeError, ValueError):
        return None
    if not all(map(lambda x: x >= 0 and x < float("inf"), (latency, ram, loss))):
        return None
    return {
        "candidate_name": str(output.get("candidate_name", "verified_candidate"))[:96],
        "metrics": {"latency_ms": latency, "peak_ram_mb": ram, "loss": loss},
        "trajectory_id": str(row.get("timestamp", "")) + ":" + str(output.get("candidate_name", "")),
    }

def run_auto_evolution(dataset: Path | str = DATASET, threshold: int = THRESHOLD) -> dict[str, Any]:
    if threshold < 1:
        raise ValueError("threshold must be positive")
    dataset_path = Path(dataset)
    state = _read_state()
    lines = dataset_path.read_text(encoding="utf-8").splitlines() if dataset_path.exists() else []
    cursor = int(state.get("line_cursor", 0))
    # A replaced/truncated dataset starts a fresh cursor; pending verified rows remain.
    if cursor > len(lines):
        cursor = 0
        state["pending"] = []
    pending = list(state.get("pending", []))
    new_rows = 0
    for line in lines[cursor:]:
        new_rows += 1
        try:
            winner = _winning_trajectory(json.loads(line))
        except json.JSONDecodeError:
            winner = None
        if winner is not None:
            pending.append(winner)
    state["line_cursor"] = len(lines)
    state["pending"] = pending
    if len(pending) < threshold:
        _atomic_write(CHECKPOINT, state)
        return {"triggered": False, "new_rows": new_rows, "pending_winners": len(pending),
                "threshold": threshold, "line_cursor": len(lines)}
    batch = pending[:threshold]
    evolved = fast_evolve(batch)
    state["pending"] = pending[threshold:]
    state["batches"] = int(state.get("batches", 0)) + 1
    state["last_batch_size"] = len(batch)
    state["last_verified_trajectories"] = [item["trajectory_id"] for item in batch]
    state["last_evolved_at"] = __import__("datetime").datetime.now(__import__("datetime").timezone.utc).isoformat()
    _atomic_write(CHECKPOINT, state)

    lora_result = None
    base_model = os.getenv("VISHN_AUTO_LORA_BASE_MODEL", "").strip()
    if os.getenv("VISHN_AUTO_LORA", "0") == "1" and base_model:
        from evolver import train_lora
        lora_result = train_lora(base_model, epochs=1)
    return {"triggered": True, "batch_size": len(batch), "remaining_pending": len(state["pending"]),
            "batches": state["batches"], "evolution_state": evolved, "lora": lora_result}

if __name__ == "__main__":
    print(json.dumps(run_auto_evolution(), indent=2))
