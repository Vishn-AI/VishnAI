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
def add_directive(goal:str, kind:str="hypothesis", constraints:list[str]|None=None)->dict:
    if not goal.strip(): raise ValueError("goal must not be empty")
    data=load(); item={"id":datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%S%fZ"),
        "goal":goal.strip(),"kind":kind,"constraints":constraints or [],
        "created_at":datetime.now(timezone.utc).isoformat(),"status":"pending"}
    data.setdefault("directives",[]).append(item)
    DIRECTIVES.write_text(json.dumps(data,indent=2,ensure_ascii=False)+"\n",encoding="utf-8")
    return item
def main():
    parser=argparse.ArgumentParser(description="Steer Vishn's next autonomous research cycle")
    parser.add_argument("--goal",required=True); parser.add_argument("--kind",choices=["hypothesis","constraint","domain"],default="hypothesis")
    parser.add_argument("--constraint",action="append",default=[])
    args=parser.parse_args(); print(json.dumps(add_directive(args.goal,args.kind,args.constraint),indent=2))
if __name__=="__main__": main()
