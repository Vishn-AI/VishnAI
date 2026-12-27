"""10k-dimensional associative memory plus geometric/tensor representations.

The HDC store is deterministic and local. Poincare and MPS routines are compact
research primitives, not claims of quantum speedup or production semantic learning.
"""
from __future__ import annotations

import hashlib
import json
import os
import tempfile
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import numpy as np

DIMENSIONS = 10_000
DEFAULT_PATH = Path(os.environ.get("VISHN_HDC_PATH", "data/hdc_memory.json"))


def _tokens(value: Any) -> list[str]:
    text = value if isinstance(value, str) else json.dumps(value, sort_keys=True, ensure_ascii=False, default=str)
    return [t for t in "".join(c.lower() if c.isalnum() else " " for c in text).split() if t]


def _seed(token: str) -> int:
    return int.from_bytes(hashlib.sha256(token.encode("utf-8")).digest()[:8], "big")


def encode(value: Any, dimensions: int = DIMENSIONS) -> np.ndarray:
    """Encode a record as a deterministic bipolar {-1,+1} hypervector."""
    if dimensions < 1024:
        raise ValueError("dimensions must be at least 1024")
    tokens = _tokens(value) or ["<empty>"]
    accum = np.zeros(dimensions, dtype=np.int32)
    for token in tokens:
        rng = np.random.default_rng(_seed(token))
        accum += rng.integers(0, 2, size=dimensions, dtype=np.int8) * 2 - 1
    return np.where(accum >= 0, 1, -1).astype(np.int8)


def similarity(left: np.ndarray, right: np.ndarray) -> float:
    if left.shape != right.shape:
        raise ValueError("hypervector dimensions differ")
    return float(np.mean(left == right))


def poincare_project(vector: np.ndarray, epsilon: float = 1e-5, curvature: float = 1.0) -> np.ndarray:
    """Project a Euclidean vector strictly inside the unit Poincare ball."""
    if not np.isfinite(curvature) or curvature <= 0:
        raise ValueError("curvature must be positive and finite")
    if not 0 < epsilon < 1:
        raise ValueError("epsilon must be between zero and one")
    value = np.asarray(vector, dtype=np.float64)
    norm = np.linalg.norm(value)
    if not np.isfinite(norm):
        raise ValueError("embedding must be finite")
    if norm == 0:
        return value
    radius = (1.0 - epsilon) / np.sqrt(curvature)
    return value * (min(norm, radius) / norm)


def poincare_distance(left: np.ndarray, right: np.ndarray, epsilon: float = 1e-12, curvature: float = 1.0) -> float:
    """Hyperbolic distance in the unit-curvature Poincare ball."""
    if not np.isfinite(curvature) or curvature <= 0:
        raise ValueError("curvature must be positive and finite")
    x, y = poincare_project(left, curvature=curvature), poincare_project(right, curvature=curvature)
    if x.shape != y.shape:
        raise ValueError("embedding dimensions differ")
    nx2, ny2 = float(x @ x), float(y @ y)
    delta2 = float((x - y) @ (x - y))
    denominator = max(epsilon, (1.0 - curvature * nx2) * (1.0 - curvature * ny2))
    argument = 1.0 + 2.0 * curvature * delta2 / denominator
    return float(np.arccosh(max(1.0, argument)) / np.sqrt(curvature))


def mps_compress(vector: np.ndarray, physical_dimension: int = 2, max_bond_dimension: int = 16) -> dict[str, Any]:
    """Compress a real vector as a matrix-product-state using sequential SVD.

    Returns tensor cores and relative reconstruction error. This is classical
    tensor-network compression; it is not quantum hardware or quantum advantage.
    """
    data = np.asarray(vector, dtype=np.float64).reshape(-1)
    if data.size == 0 or not np.all(np.isfinite(data)):
        raise ValueError("vector must be non-empty and finite")
    if physical_dimension < 2 or max_bond_dimension < 1:
        raise ValueError("invalid tensor dimensions")
    sites = 1
    padded_size = physical_dimension
    while padded_size < data.size:
        padded_size *= physical_dimension
        sites += 1
    padded = np.zeros(padded_size, dtype=np.float64)
    padded[:data.size] = data
    tensor = padded.reshape([physical_dimension] * sites)
    cores: list[list] = []
    discarded_energy = 0.0
    left_bond = 1
    remainder = tensor
    for _ in range(sites - 1):
        remainder = remainder.reshape(left_bond * physical_dimension, -1)
        u, singular, vh = np.linalg.svd(remainder, full_matrices=False)
        rank = min(max_bond_dimension, len(singular))
        discarded_energy += float(np.sum(np.square(singular[rank:])))
        u, singular, vh = u[:, :rank], singular[:rank], vh[:rank, :]
        cores.append(u.reshape(left_bond, physical_dimension, rank).tolist())
        remainder = singular[:, None] * vh
        left_bond = rank
    cores.append(remainder.reshape(left_bond, physical_dimension, 1).tolist())
    # Sum of squared singular values discarded at each TT-SVD split.
    total_energy = float(np.dot(padded, padded))
    relative_error = float(np.sqrt(discarded_energy / max(1e-24, total_energy)))
    return {"physical_dimension": physical_dimension, "sites": sites,
            "max_bond_dimension": max_bond_dimension, "cores": cores,
            "relative_error_estimate": relative_error, "original_size": int(data.size),
            "padded_size": int(padded_size)}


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
        ranked = sorted(((similarity(q, r.vector), r) for r in self.records),
                        key=lambda pair: pair[0], reverse=True)
        return [{"record_id": r.record_id, "kind": r.kind, "content": r.content, "similarity": score}
                for score, r in ranked[:max(0, limit)] if score >= min_similarity]

    def save(self) -> None:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        records = []
        for r in self.records:
            packed = np.packbits((r.vector > 0).astype(np.uint8)).tobytes().hex()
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
