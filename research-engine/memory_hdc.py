"""Deterministic, local hyperdimensional associative memory.

Stores compact binary hypervectors and JSON metadata. No network access or model
training is performed. Retrieval is approximate nearest-neighbour by Hamming
similarity; callers must retain the original evidence alongside each record.
"""
from __future__ import annotations

import hashlib
import json
import os
import tempfile
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Iterable

import numpy as np
import torch

DIMENSIONS = 10_000
DEFAULT_PATH = Path(os.environ.get("VISHN_HDC_PATH", "data/hdc_memory.json"))


def _tokens(value: Any) -> list[str]:
    if isinstance(value, str):
        text = value
    else:
        text = json.dumps(value, sort_keys=True, ensure_ascii=False, default=str)
    return [t for t in "".join(c.lower() if c.isalnum() else " " for c in text).split() if t]


def _seed(token: str) -> int:
    return int.from_bytes(hashlib.sha256(token.encode("utf-8")).digest()[:8], "big")


def encode(value: Any, dimensions: int = DIMENSIONS) -> np.ndarray:
    """Encode a record as a deterministic bipolar {-1,+1} hypervector."""
    if dimensions < 1024:
        raise ValueError("dimensions must be at least 1024")
    tokens = _tokens(value)
    if not tokens:
        tokens = ["<empty>"]
    accum = np.zeros(dimensions, dtype=np.int32)
    for token in tokens:
        rng = np.random.default_rng(_seed(token))
        accum += rng.integers(0, 2, size=dimensions, dtype=np.int8) * 2 - 1
    return np.where(accum >= 0, 1, -1).astype(np.int8)


def similarity(left: np.ndarray, right: np.ndarray) -> float:
    if left.shape != right.shape:
        raise ValueError("hypervector dimensions differ")
    return float(np.mean(left == right))


@dataclass
class MemoryRecord:
    record_id: str
    kind: str
    content: dict[str, Any]
    vector: np.ndarray


class AssociativeMemory:
    def __init__(self, path: Path | str = DEFAULT_PATH, dimensions: int = DIMENSIONS):
        self.path = Path(path)
        self.dimensions = dimensions
        self.records: list[MemoryRecord] = []
        self.load()

    def load(self) -> None:
        if not self.path.exists():
            return
        raw = json.loads(self.path.read_text(encoding="utf-8"))
        if raw.get("dimensions") != self.dimensions:
            raise ValueError("stored memory dimension does not match configured dimension")
        records = []
        for item in raw.get("records", []):
            vector = np.unpackbits(np.frombuffer(bytes.fromhex(item["vector"]), dtype=np.uint8))[:self.dimensions]
            vector = np.where(vector > 0, 1, -1).astype(np.int8)
            records.append(MemoryRecord(item["record_id"], item["kind"], item["content"], vector))
        self.records = records

    def add(self, kind: str, content: dict[str, Any]) -> str:
        if kind not in {"hypothesis", "failure", "winner", "observation"}:
            raise ValueError("unsupported memory kind")
        canonical = json.dumps({"kind": kind, "content": content}, sort_keys=True, ensure_ascii=False)
        record_id = hashlib.sha256(canonical.encode("utf-8")).hexdigest()
        if any(r.record_id == record_id for r in self.records):
            return record_id
        self.records.append(MemoryRecord(record_id, kind, content, encode(canonical, self.dimensions)))
        return record_id

    def recall(self, query: Any, limit: int = 5, min_similarity: float = 0.52) -> list[dict[str, Any]]:
        q = encode(query, self.dimensions)
        ranked = sorted(
            ((similarity(q, r.vector), r) for r in self.records),
            key=lambda pair: pair[0], reverse=True
        )
        return [
            {"record_id": r.record_id, "kind": r.kind, "content": r.content, "similarity": score}
            for score, r in ranked[:max(0, limit)] if score >= min_similarity
        ]

    def save(self) -> None:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        records = []
        for r in self.records:
            bits = (r.vector > 0).astype(np.uint8)
            packed = np.packbits(bits).tobytes().hex()
            records.append({"record_id": r.record_id, "kind": r.kind, "content": r.content, "vector": packed})
        payload = json.dumps({"version": 1, "dimensions": self.dimensions, "records": records},
                             sort_keys=True, ensure_ascii=False, indent=2)
        fd, temp_name = tempfile.mkstemp(prefix=".hdc-", dir=str(self.path.parent))
        try:
            with os.fdopen(fd, "w", encoding="utf-8") as handle:
                handle.write(payload)
                handle.flush()
                os.fsync(handle.fileno())
            os.replace(temp_name, self.path)
        finally:
            if os.path.exists(temp_name):
                os.unlink(temp_name)


if __name__ == "__main__":
    memory = AssociativeMemory()
    memory.add("observation", {"message": "Vishn research memory initialised", "dimensions": DIMENSIONS})
    memory.save()
    print(json.dumps({"records": len(memory.records), "dimensions": DIMENSIONS}))
