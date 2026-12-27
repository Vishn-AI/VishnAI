"""Export verified experiment artefacts and HDC memory for edge consumers."""
from __future__ import annotations

import argparse
import hashlib
import json
from pathlib import Path

from memory_hdc import AssociativeMemory


def export_bundle(output: Path, memory_path: Path, artifacts_path: Path) -> dict:
    memory = AssociativeMemory(memory_path)
    modules = []
    report_path = artifacts_path / "latest-report.json"
    verified_names = set(json.loads(report_path.read_text(encoding="utf-8")).get("winners", [])) if report_path.exists() else set()
    for source in sorted(artifacts_path.glob("*.py")):
        if source.stem not in verified_names:
            continue
        code = source.read_text(encoding="utf-8")
        modules.append({"name": source.stem, "sha256": hashlib.sha256(code.encode()).hexdigest(), "source": code})
    bundle = {
        "format": "vishn-edge-bundle-v1",
        "dimensions": memory.dimensions,
        "memory": [
            {"id": r.record_id, "kind": r.kind, "content": r.content,
             "hypervector": ((r.vector > 0).astype("uint8").tolist())}
            for r in memory.records
        ],
        "verified_modules": modules,
    }
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text(json.dumps(bundle, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    return {"output": str(output), "modules": len(modules), "memory_records": len(memory.records),
            "sha256": hashlib.sha256(output.read_bytes()).hexdigest()}


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--output", default="artifacts/edge-bundle.json")
    parser.add_argument("--memory", default="data/hdc_memory.json")
    parser.add_argument("--artifacts", default="artifacts")
    args = parser.parse_args()
    print(json.dumps(export_bundle(Path(args.output), Path(args.memory), Path(args.artifacts)), indent=2))
