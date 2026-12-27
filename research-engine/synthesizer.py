"""OpenAI-compatible hypothesis and candidate synthesizer with offline fallback."""
from __future__ import annotations
import json, os, re, urllib.request, urllib.error
from typing import Any

SYSTEM = """You are a computational research assistant. Return only JSON with keys:
hypothesis (string), rationale (string), candidate_name (snake_case), code (Python source).
The code must define solve(input_data: dict) -> dict and solve the supplied benchmark task.
Do not import modules, access files, network, processes, environment, or use eval/exec.
Keep the algorithm deterministic and self-contained. The benchmark task is exact integer
sorting: return {'values': sorted(input_data.get('values', []))}. Explore a mathematically
distinct implementation, but preserve exact behavior for all Python integer lists."""

def fallback_hypotheses(goal: str = "") -> list[dict[str, str]]:
    return [{
        "hypothesis":"A stable bottom-up merge sort can match the reference ordering while exposing predictable O(n log n) comparison structure.",
        "rationale":"Deterministic algorithmic baseline; no network model or external dependency required.",
        "candidate_name":"bottom_up_merge",
        "code":'''def solve(input_data):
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
                    merged.append(left[i]); i += 1
                else:
                    merged.append(right[j]); j += 1
            merged.extend(left[i:]); merged.extend(right[j:])
        values = merged
        width *= 2
    return {"values": values}
'''
    }]

def _endpoint() -> str:
    base=os.getenv("LLM_BASE_URL","https://api.openai.com/v1").rstrip("/")
    return base if base.endswith("/chat/completions") else base+"/chat/completions"

def synthesize(goal: str, context: list[dict[str, Any]] | None = None, count: int = 2) -> list[dict[str,str]]:
    if os.getenv("VISHN_OFFLINE")=="1":\n        return fallback_hypotheses(goal)[:count]\n    api_key=os.getenv("LLM_API_KEY","").strip()
    model=os.getenv("LLM_MODEL","").strip()
    if not api_key or not model:
        return fallback_hypotheses(goal)[:count]
    payload={"model":model,"temperature":0.2,"messages":[
        {"role":"system","content":SYSTEM},
        {"role":"user","content":json.dumps({"goal":goal,"knowledge":context or [],
          "instruction":"Propose one candidate. Return strict JSON only."})}
    ],"response_format":{"type":"json_object"}}
    request=urllib.request.Request(_endpoint(),data=json.dumps(payload).encode(),
        headers={"Authorization":"Bearer "+api_key,"Content-Type":"application/json"},method="POST")
    try:
        with urllib.request.urlopen(request,timeout=45) as response:
            result=json.loads(response.read().decode())
        content=result["choices"][0]["message"]["content"]
        parsed=json.loads(content)
        code=parsed.get("code","")
        if not isinstance(code,str) or "def solve(" not in code:
            raise ValueError("model response lacks solve(input_data)")
        return [{"hypothesis":str(parsed.get("hypothesis","")),
                 "rationale":str(parsed.get("rationale","")),
                 "candidate_name":re.sub(r"[^a-z0-9_]+","_",str(parsed.get("candidate_name","llm_candidate")).lower()).strip("_")[:48] or "llm_candidate",
                 "code":code}]
    except (OSError, ValueError, KeyError, IndexError, TypeError, urllib.error.URLError):
        return fallback_hypotheses(goal)[:count]
