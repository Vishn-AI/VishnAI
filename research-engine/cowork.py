"""Human steering interface for the Vishn research daemon."""
from __future__ import annotations
import argparse, json
from datetime import datetime, timezone
from pathlib import Path
ROOT=Path(__file__).resolve().parent
DIRECTIVES=ROOT/"DIRECTIVES.json"
def load()->dict:
    if not DIRECTIVES.exists(): return {"version":1,"directives":[]}
    return json.loads(DIRECTIVES.read_text(encoding="utf-8"))
def complete_cycle(data:dict, timestamp:str)->dict:
    """Close one-shot work and retain explicitly recurring research directives."""
    for item in data.get("directives", []):
        if item.get("status") != "pending":
            continue
        if item.get("recurrence") == "continuous":
            item["cycles_completed"] = int(item.get("cycles_completed", 0)) + 1
            item["last_evaluated_at"] = timestamp
            item["last_cycle_status"] = "evaluated"
        else:
            item["status"] = "evaluated"
            item["evaluated_at"] = timestamp
    return data

def add_directive(goal:str, kind:str="hypothesis", constraints:list[str]|None=None, recurrence:str="once")->dict:
    if not goal.strip(): raise ValueError("goal must not be empty")
    if recurrence not in ("once", "continuous"):
        raise ValueError("recurrence must be 'once' or 'continuous'")
    data=load(); item={"id":datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%S%fZ"),
        "goal":goal.strip(),"kind":kind,"constraints":constraints or [],
        "recurrence":recurrence,"cycles_completed":0,
        "created_at":datetime.now(timezone.utc).isoformat(),"status":"pending"}
    data.setdefault("directives",[]).append(item)
    DIRECTIVES.write_text(json.dumps(data,indent=2,ensure_ascii=False)+"\n",encoding="utf-8")
    return item
def main():
    parser=argparse.ArgumentParser(description="Steer Vishn's next autonomous research cycle")
    parser.add_argument("--goal",required=True); parser.add_argument("--kind",choices=["hypothesis","constraint","domain"],default="hypothesis")
    parser.add_argument("--constraint",action="append",default=[])
    parser.add_argument("--recurrence",choices=["once","continuous"],default="once")
    args=parser.parse_args(); print(json.dumps(add_directive(args.goal,args.kind,args.constraint,args.recurrence),indent=2))
if __name__=="__main__": main()
