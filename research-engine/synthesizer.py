"""OpenAI-compatible hypothesis and code synthesizer with deterministic offline fallback."""
from __future__ import annotations
import json, os, re, urllib.request, urllib.error
from typing import Any

SYSTEM = """You are a computational research assistant. Return strict JSON with hypothesis, rationale, candidate_name, and code.
The code must define solve(input_data: dict) -> dict for exact integer sorting:
return {"values": sorted(input_data.get("values", []))}.
Do not import modules, access files, network, processes, environment, or use reflection.
Keep the algorithm deterministic and self-contained."""

def fallback_hypotheses(goal: str = "") -> list[dict[str, str]]:
    return [{
        "hypothesis": "A stable bottom-up merge sort provides exact ordering with O(n log n) comparison complexity.",
        "rationale": "Deterministic local candidate used when no model endpoint is configured.",
        "candidate_name": "bottom_up_merge",
        "code": '''def solve(input_data):
    values = list(input_data.get("values", []))
    width = 1
    n = len(values)
    while width < n:
        merged = []
        for start in range(0, n, 2 * width):
            left = values[start:start + width]
            right = values[start + width:start + 2 * width]
            i = j = 0
            while i < len(left) and j < len(right):
                if left[i] <= right[j]:
                    merged.append(left[i])
                    i += 1
                else:
                    merged.append(right[j])
                    j += 1
            merged.extend(left[i:])
            merged.extend(right[j:])
        values = merged
        width *= 2
    return {"values": values}
'''
    }]

def _endpoint() -> str:
    base = os.getenv("LLM_BASE_URL", "https://api.openai.com/v1").rstrip("/")
    return base if base.endswith("/chat/completions") else base + "/chat/completions"

def synthesize(goal: str, context: list[dict[str, Any]] | None = None, count: int = 2) -> list[dict[str, str]]:
    if os.getenv("VISHN_OFFLINE") == "1":
        return fallback_hypotheses(goal)[:count]
    api_key = os.getenv("LLM_API_KEY", "").strip()
    model = os.getenv("LLM_MODEL", "").strip()
    base = os.getenv("LLM_BASE_URL", "https://api.openai.com/v1")
    local_ollama = "localhost:11434" in base or "127.0.0.1:11434" in base
    if not model or (not api_key and not local_ollama):
        return fallback_hypotheses(goal)[:count]
    payload = {
        "model": model, "temperature": 0.2,
        "messages": [
            {"role": "system", "content": SYSTEM},
            {"role": "user", "content": json.dumps({
                "goal": goal, "knowledge": context or [],
                "instruction": "Propose one testable candidate. Return strict JSON only."
            })}
        ],
        "response_format": {"type": "json_object"}
    }
    headers = {"Content-Type": "application/json"}
    if api_key:
        headers["Authorization"] = "Bearer " + api_key
    request = urllib.request.Request(_endpoint(), data=json.dumps(payload).encode(), headers=headers, method="POST")
    try:
        with urllib.request.urlopen(request, timeout=45) as response:
            result = json.loads(response.read().decode())
        parsed = json.loads(result["choices"][0]["message"]["content"])
        code = parsed.get("code", "")
        if not isinstance(code, str) or "def solve(" not in code:
            raise ValueError("model response lacks solve(input_data)")
        name = re.sub(r"[^a-z0-9_]+", "_", str(parsed.get("candidate_name", "llm_candidate")).lower()).strip("_")[:48]
        return [{
            "hypothesis": str(parsed.get("hypothesis", "")),
            "rationale": str(parsed.get("rationale", "")),
            "candidate_name": name or "llm_candidate",
            "code": code
        }]
    except (OSError, ValueError, KeyError, IndexError, TypeError, urllib.error.URLError):
        return fallback_hypotheses(goal)[:count]
