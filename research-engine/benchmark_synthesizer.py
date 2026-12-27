"""Goal-driven benchmark proposal generator.

Generated reference implementations are provisional: a model must never be
allowed to certify its own oracle. Every proposal carries provenance and must
be independently reviewed before its metrics can enter the verified frontier.
"""
from __future__ import annotations
import json, os, re, urllib.request
from pathlib import Path
from typing import Any

try:
    from memory_hdc import encode, poincare_project, mps_compress
except ImportError:
    from .memory_hdc import encode, poincare_project, mps_compress

def represent_goal(goal: str) -> dict[str, Any]:
    vector=encode(goal)
    projected=poincare_project(vector.astype(float) / 10000.0)
    tensor=mps_compress(vector.astype(float), max_bond_dimension=16)
    return {
        "goal": goal,
        "hdc_dimensions": int(vector.shape[0]),
        "hdc_nonzero": int((vector != 0).sum()),
        "poincare_norm": float((projected @ projected) ** 0.5),
        "mps_sites": tensor["sites"],
        "mps_bond_dimension": tensor["max_bond_dimension"],
        "mps_relative_error_estimate": tensor["relative_error_estimate"],
    }

def _chat(goal: str, representation: dict[str, Any]) -> dict[str, Any]:
    base=os.getenv("LLM_BASE_URL","https://api.openai.com/v1").rstrip("/")
    model=os.getenv("LLM_MODEL","").strip()
    key=os.getenv("LLM_API_KEY","").strip()
    local="localhost:11434" in base or "127.0.0.1:11434" in base
    if not model or (not key and not local) or os.getenv("VISHN_OFFLINE")=="1":
        raise RuntimeError("Dynamic benchmark synthesis requires a configured OpenAI-compatible model; offline mode cannot invent a trustworthy oracle.")
    url=base if base.endswith("/chat/completions") else base+"/chat/completions"
    system=("Return strict JSON with problem_name, problem_statement, input_description, "
      "output_description, cases, oracle_code, candidate_code, assumptions. Both code fields "
      "must define solve(input_data). Cases is a list of {input, expected}. Oracle and candidate "
      "must be pure Python using only math. Include edge cases. Do not claim scientific proof. "
      "The oracle is provisional and MUST NOT be treated as trusted ground truth.")
    payload={"model":model,"temperature":0.1,"response_format":{"type":"json_object"},
      "messages":[{"role":"system","content":system},
      {"role":"user","content":json.dumps({"goal":goal,"representation":representation})}]}
    headers={"Content-Type":"application/json"}
    if key: headers["Authorization"]="Bearer "+key
    req=urllib.request.Request(url,data=json.dumps(payload).encode(),headers=headers)
    with urllib.request.urlopen(req,timeout=90) as response: raw=json.loads(response.read())
    item=json.loads(raw["choices"][0]["message"]["content"])
    for name in ("oracle_code","candidate_code"):
        source=item.get(name)
        if not isinstance(source,str) or "def solve(" not in source:
            raise ValueError(f"Generated proposal lacks {name}")
        compile(source,name,"exec")
    cases=item.get("cases")
    if not isinstance(cases,list) or not cases:
        raise ValueError("Generated proposal must include non-empty test cases")
    if any(not isinstance(c,dict) or "input" not in c or "expected" not in c for c in cases):
        raise ValueError("Each case must contain input and expected")
    return item

def synthesize_problem(goal: str, output_dir: str | Path | None = None) -> dict[str, Any]:
    if not goal.strip(): raise ValueError("goal must not be empty")
    representation=represent_goal(goal)
    proposal=_chat(goal,representation)
    result={"status":"provisional_unverified","representation":representation,
      "problem":proposal,"oracle_trust":"untrusted_model_generated",
      "verification_policy":"Independent human or external oracle review required before frontier promotion."}
    if output_dir is not None:
        path=Path(output_dir); path.mkdir(parents=True,exist_ok=True)
        safe=re.sub(r"[^a-z0-9]+","-",proposal.get("problem_name","problem").lower()).strip("-")[:48] or "problem"
        target=path/(safe+".json")
        target.write_text(json.dumps(result,indent=2,ensure_ascii=False)+"\n",encoding="utf-8")
        result["artifact_path"]=str(target)
    return result
