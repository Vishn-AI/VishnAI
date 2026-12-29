"""Autonomous research cycle: literature -> human directives -> synthesis -> sandbox -> verification."""
from __future__ import annotations
import hashlib, json, os, subprocess
from datetime import datetime, timezone
from pathlib import Path
from memory_hdc import AssociativeMemory
from verifier import pareto_frontier, verify_candidate, dominates
from synthesizer import synthesize
from sandbox import validate_source, CandidateRejected, run_candidate
from cowork import load as load_directives
from literature import fetch_recent
from evolver import fast_evolve

ROOT=Path(__file__).resolve().parent
REPO=ROOT.parent
DATASET=ROOT/"evolution_dataset.jsonl"
ARTIFACTS=ROOT/"artifacts"
BASELINE='''import math
def solve(input_data):
    op = input_data.get("operation", "sort")
    if op == "sort":
        return {"values": sorted(input_data.get("values", []))}
    if op == "dot_product":
        return {"value": sum(a*b for a,b in zip(input_data["left"], input_data["right"]))}
    if op == "matrix_multiply":
        left,right=input_data["left"],input_data["right"]
        return {"matrix":[[sum(left[i][k]*right[k][j] for k in range(len(right))) for j in range(len(right[0]))] for i in range(len(left))]}
    if op == "poincare_distance":
        x,y=input_data["left"],input_data["right"]
        c=float(input_data.get("curvature",1.0))
        nx=sum(v*v for v in x); ny=sum(v*v for v in y)
        delta=sum((a-b)*(a-b) for a,b in zip(x,y))
        return {"distance":round(math.acosh(1.0+2.0*c*delta/((1.0-c*nx)*(1.0-c*ny)))/math.sqrt(c),12)}
    if op == "hdc_similarity":
        a,b=input_data["left"],input_data["right"]
        return {"similarity":sum(x==y for x,y in zip(a,b))/max(1,len(a))}
    raise ValueError("unsupported operation")
'''

def append_record(record):
    DATASET.parent.mkdir(parents=True,exist_ok=True)
    with DATASET.open("a",encoding="utf-8") as handle: handle.write(json.dumps(record,sort_keys=True,ensure_ascii=False)+"\n")

def git(*args,check=True):
    return subprocess.run(["git","-C",str(REPO),*args],check=check,capture_output=True,text=True)

def is_material_improvement(metrics, baseline):
    """Require correctness plus a repeatable 10% gain without a material regression."""
    if not metrics.get("passed") or not baseline.get("passed"):
        return False
    if metrics.get("accuracy", 0) < baseline.get("accuracy", 0):
        return False
    baseline_latency=max(float(baseline.get("latency_ms", 0)), 1e-9)
    baseline_ram=max(int(baseline.get("peak_ram_mb", 0)), 1)
    latency_ratio=float(metrics.get("latency_ms", float("inf"))) / baseline_latency
    ram_ratio=float(metrics.get("peak_ram_mb", float("inf"))) / baseline_ram
    return (latency_ratio <= 0.90 and ram_ratio <= 1.05) or (ram_ratio <= 0.90 and latency_ratio <= 1.05)


def update_frontier(report, failures, questions):
    lines=["# Vishn Research Frontier","",f"Last cycle: {report['timestamp']}","",
      "## Current Pareto frontier","",
      "| Candidate | Accuracy | RAM (MB) | Latency (ms) | Loss |",
      "|---|---:|---:|---:|---:|"]
    for item in report["frontier"]:
        lines.append(f"| {item.get('name','?')} | {item.get('accuracy',0):.4f} | {item.get('peak_ram_mb',0)} | {item.get('latency_ms',0):.3f} | {item.get('loss',1):.4f} |")
    lines += ["","## Verified discoveries",""] + ([f"- {x}" for x in report["winners"]] or ["- No new Pareto improvement this cycle."])
    lines += ["","## Failed hypotheses",""] + ([f"- {x}" for x in failures[-12:]] or ["- None recorded this cycle."])
    lines += ["","## Open questions",""] + ([f"- {x}" for x in questions] or ["- Which benchmark families should be added next?","- Can a new algorithm improve latency without increasing peak memory?"])
    (ROOT/"FRONTIER.md").write_text("\n".join(lines)+"\n",encoding="utf-8")

def git_commit_artifacts():
    if os.getenv("GITHUB_ACTIONS")!="true" or os.getenv("VISHN_ALLOW_GIT_COMMIT")!="1": return False
    git("config","user.name","vishn-research-bot"); git("config","user.email","vishn-research-bot@users.noreply.github.com")
    git("add","research-engine/DIRECTIVES.json","research-engine/evolution_dataset.jsonl","research-engine/artifacts","research-engine/data","research-engine/FRONTIER.md")
    if git("diff","--cached","--quiet",check=False).returncode==0: return False
    git("commit","-m","research: verified co-research cycle"); git("push"); return True

def run_cycle(offline=False):
    ARTIFACTS.mkdir(parents=True,exist_ok=True)
    memory=AssociativeMemory(ROOT/"data"/"hdc_memory.json")
    timestamp=datetime.now(timezone.utc).isoformat()
    literature=[]
    if not offline and os.getenv("VISHN_DISABLE_LITERATURE")!="1":
        try:
            literature=fetch_recent(max_results=3)
            for paper in literature:
                memory.add("observation",{"source":"arxiv","title":paper["title"],"url":paper["url"],
                    "abstract":paper["abstract"],"topic":paper["topic"],"published":paper["published"]})
        except Exception as exc:
            append_record({"instruction":"literature_ingestion","output":{"status":"unavailable","error":str(exc)[:500]},"timestamp":timestamp})
    directives=load_directives().get("directives",[])
    pending=[d for d in directives if d.get("status")=="pending"]
    goals=[d.get("goal","") + (" Constraints: " + "; ".join(d.get("constraints",[])) if d.get("constraints") else "") for d in pending]
    goal="; ".join(goals) or "Investigate deterministic algorithmic improvements using current mathematical literature."
    knowledge=[{"kind":r["kind"],"content":r["content"]} for r in memory.recall({"topics":["HDC","hyperbolic geometry","tensor networks","algorithmic optimization"]},limit=8)]
    state_path=ROOT/"data"/"evolution_state.json"
    if state_path.exists():
        knowledge.append({"kind":"evolution_priors","content":json.loads(state_path.read_text(encoding="utf-8"))})
    candidates=synthesize(goal,knowledge,count=3)
    baseline=verify_candidate(BASELINE)
    evaluated=[]; failures=[]
    baseline_digest=hashlib.sha256(BASELINE.encode()).hexdigest()
    for candidate in candidates:
        name=candidate["candidate_name"]
        digest=hashlib.sha256(candidate["code"].encode()).hexdigest()
        if name == "baseline" or digest == baseline_digest:
            failures.append(f"{name}: rejected because the reference control is not a research candidate")
            continue
        if any(r["content"].get("sha256")==digest for r in memory.recall({"sha256":digest},limit=20)):
            continue
        try:
            validate_source(candidate["code"])
            # The same AST policy is enforced before the benchmark subprocess starts.
            metrics=verify_candidate(candidate["code"])
            candidate_vector={"loss":metrics["loss"],"peak_ram_mb":metrics["peak_ram_mb"],"latency_ms":metrics["latency_ms"]}
            baseline_vector={"loss":baseline["loss"],"peak_ram_mb":baseline["peak_ram_mb"],"latency_ms":baseline["latency_ms"]}
            accepted=is_material_improvement(metrics,baseline)
            result={"name":name,"sha256":digest,"metrics":metrics,"source":candidate["code"],
                    "hypothesis":candidate["hypothesis"],"rationale":candidate["rationale"]}
            if accepted:
                evaluated.append(result)
                memory.add("hypothesis",{"candidate":name,"sha256":digest,"metrics":metrics,"status":"baseline_improvement"})
            else:
                failures.append(f"{name}: no reproducible material improvement over the control baseline")
                memory.add("failure",{"candidate":name,"sha256":digest,"metrics":metrics})
            append_record({"instruction":"verified_research_trajectory","input":{"hypothesis":candidate["hypothesis"],"goal":goal,"literature":[p["title"] for p in literature]},
                "output":{"accepted":accepted,"metrics":metrics,"candidate_name":name,"code":candidate["code"]},
                "reasoning":candidate["rationale"],"timestamp":timestamp})
        except Exception as exc:
            failures.append(f"{name}: {str(exc)[:200]}")
            memory.add("failure",{"candidate":name,"sha256":digest,"error":str(exc)[:500]})
            append_record({"instruction":"verified_research_trajectory","input":{"hypothesis":candidate["hypothesis"]},
                "output":{"accepted":False,"error":str(exc)[:500]},"timestamp":timestamp})
    frontier=pareto_frontier([{"name":"baseline",**baseline}]+[{"name":x["name"],**x["metrics"]} for x in evaluated])
    winners=[x for x in evaluated if any(p["name"]==x["name"] for p in frontier)]
    for winner in winners:
        memory.add("winner",{"candidate":winner["name"],"sha256":winner["sha256"],"metrics":winner["metrics"]})
        safe_name="".join(c for c in winner["name"] if c.isalnum() or c in "_-")[:48] or "candidate"
        (ARTIFACTS/(safe_name+".py")).write_text(winner["source"],encoding="utf-8")
    fast_evolve([{"candidate_name":x["name"],"metrics":x["metrics"]} for x in winners])
    memory.save()
    configured_endpoint = bool(os.getenv("LLM_MODEL","").strip()) and (
        bool(os.getenv("LLM_API_KEY","").strip())
        or "localhost:11434" in os.getenv("LLM_BASE_URL","")
        or "127.0.0.1:11434" in os.getenv("LLM_BASE_URL","")
    )
    synthesis_mode = "configured_model_endpoint" if configured_endpoint and not offline else "deterministic_fallback"
    report={"timestamp":timestamp,"cycle_status":"completed","synthesis_mode":synthesis_mode,
      "literature_ingested":len(literature),"directives_prioritized":len(pending),
      "candidates_generated":len(candidates),"verified_improvement_count":len(winners),
      "control_baseline":baseline,"winners":[x["name"] for x in winners],"frontier":frontier,
      "capability_boundary":"Research artifacts and bounded benchmark state may evolve; production source code and model weights are not modified by this cycle."}
    (ARTIFACTS/"latest-report.json").write_text(json.dumps(report,indent=2),encoding="utf-8")
    update_frontier(report,failures,[d.get("goal","") for d in pending])
    # A directive is marked processed only after a complete cycle has evaluated it.
    if pending:
        data=load_directives()
        for d in data.get("directives",[]):
            if d.get("status")=="pending": d["status"]="evaluated"; d["evaluated_at"]=timestamp
        (ROOT/"DIRECTIVES.json").write_text(json.dumps(data,indent=2)+"\n",encoding="utf-8")
    report["committed"]=git_commit_artifacts()
    return report

if __name__=="__main__":
    import argparse
    parser=argparse.ArgumentParser(); parser.add_argument("--offline",action="store_true")
    args=parser.parse_args(); print(json.dumps(run_cycle(offline=args.offline),indent=2))
