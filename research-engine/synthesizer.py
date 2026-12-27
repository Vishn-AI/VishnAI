"""OpenAI-compatible scientific hypothesis and code synthesizer."""
from __future__ import annotations
import json, os, re, urllib.request, urllib.error
from typing import Any

SYSTEM = """You are a computational mathematics research assistant. Return strict JSON with hypothesis, rationale, candidate_name, and code.
The code must define solve(input_data: dict) -> dict and correctly support all benchmark operations:
sort (return values sorted), dot_product (return scalar value), matrix_multiply (return matrix),
poincare_distance (unit-curvature Poincare ball distance, rounded to 12 decimals), and
hdc_similarity (fraction of matching bipolar/binary coordinates).
You may import only Python's math module. No file, network, process, environment, reflection, eval, or exec access.
A candidate must preserve exact semantics on every operation. Explore a testable algorithmic hypothesis."""

def fallback_hypotheses(goal: str = "") -> list[dict[str, str]]:
    return [{
        "hypothesis": "A dispatch-based numerical kernel can preserve reference semantics across sorting, linear algebra, hyperbolic distance and HDC similarity.",
        "rationale": "Deterministic multi-domain reference candidate; no model endpoint required.",
        "candidate_name": "multi_domain_reference",
        "code": '''import math
def solve(input_data):
    op = input_data.get("operation", "sort")
    if op == "sort":
        return {"values": sorted(input_data.get("values", []))}
    if op == "dot_product":
        return {"value": sum(a * b for a, b in zip(input_data["left"], input_data["right"]))}
    if op == "matrix_multiply":
        left, right = input_data["left"], input_data["right"]
        return {"matrix": [[sum(left[i][k] * right[k][j] for k in range(len(right)))
                            for j in range(len(right[0]))] for i in range(len(left))]}
    if op == "poincare_distance":
        x, y = input_data["left"], input_data["right"]
        c = float(input_data.get("curvature", 1.0))
        nx = sum(v*v for v in x); ny = sum(v*v for v in y)
        delta = sum((a-b)*(a-b) for a,b in zip(x,y))
        value = math.acosh(1.0 + 2.0*c*delta / ((1.0-c*nx)*(1.0-c*ny))) / math.sqrt(c)
        return {"distance": round(value, 12)}
    if op == "hdc_similarity":
        a, b = input_data["left"], input_data["right"]
        return {"similarity": sum(x == y for x,y in zip(a,b)) / max(1,len(a))}
    raise ValueError("unsupported operation")
'''
    }]

def _endpoint() -> str:
    base=os.getenv("LLM_BASE_URL","https://api.openai.com/v1").rstrip("/")
    return base if base.endswith("/chat/completions") else base+"/chat/completions"

def synthesize(goal: str, context: list[dict[str,Any]]|None=None, count: int=2) -> list[dict[str,str]]:
    if os.getenv("VISHN_OFFLINE")=="1":
        return fallback_hypotheses(goal)[:count]
    api_key=os.getenv("LLM_API_KEY","").strip()
    model=os.getenv("LLM_MODEL","").strip()
    base=os.getenv("LLM_BASE_URL","https://api.openai.com/v1")
    local_ollama="localhost:11434" in base or "127.0.0.1:11434" in base
    if not model or (not api_key and not local_ollama):
        return fallback_hypotheses(goal)[:count]
    payload={"model":model,"temperature":0.2,"messages":[
        {"role":"system","content":SYSTEM},
        {"role":"user","content":json.dumps({"goal":goal,"knowledge":context or [],
          "instruction":"State a falsifiable hypothesis and implement it as solve(input_data). Return strict JSON only."})}
    ],"response_format":{"type":"json_object"}}
    headers={"Content-Type":"application/json"}
    if api_key: headers["Authorization"]="Bearer "+api_key
    request=urllib.request.Request(_endpoint(),data=json.dumps(payload).encode(),headers=headers,method="POST")
    try:
        with urllib.request.urlopen(request,timeout=45) as response: result=json.loads(response.read().decode())
        parsed=json.loads(result["choices"][0]["message"]["content"])
        code=parsed.get("code","")
        if not isinstance(code,str) or "def solve(" not in code: raise ValueError("model response lacks solve(input_data)")
        name=re.sub(r"[^a-z0-9_]+","_",str(parsed.get("candidate_name","llm_candidate")).lower()).strip("_")[:48]
        return [{"hypothesis":str(parsed.get("hypothesis","")),"rationale":str(parsed.get("rationale","")),
                 "candidate_name":name or "llm_candidate","code":code}]
    except (OSError,ValueError,KeyError,IndexError,TypeError,urllib.error.URLError):
        return fallback_hypotheses(goal)[:count]
