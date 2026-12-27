"""Local-only personal co-research cockpit and interactive REPL."""
from __future__ import annotations
import argparse, json, os
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlparse
from cowork import add_directive, load as load_directives
from memory_hdc import AssociativeMemory, DIMENSIONS
from synthesizer import synthesize

ROOT=Path(__file__).resolve().parent
MEMORY=ROOT/"data"/"hdc_memory.json"
FRONTIER=ROOT/"FRONTIER.md"
MISSIONS=ROOT/"DIRECTIVES.json"

def status():
    memory=AssociativeMemory(MEMORY)
    return {"name":"Vishn","memory_dimensions":DIMENSIONS,"memory_records":len(memory.records),
      "pending_missions":sum(d.get("status")=="pending" for d in load_directives().get("directives",[])),
      "frontier":FRONTIER.read_text(encoding="utf-8") if FRONTIER.exists() else "# No frontier yet"}

def respond(message: str):
    text=message.strip()
    if not text: return {"reply":"Enter a research question or mission."}
    lower=text.lower()
    if lower in {"/status","status","/memory","memory"}:
        s=status()
        return {"reply":json.dumps({k:v for k,v in s.items() if k!="frontier"},indent=2)}
    if lower in {"/frontier","frontier"}:
        return {"reply":status()["frontier"]}
    if lower.startswith("/mission "):
        item=add_directive(text[len("/mission "):].strip())
        return {"reply":"Mission queued for the next research cycle: "+item["goal"],"mission":item}
    if lower.startswith("/synthesize "):
        from benchmark_synthesizer import synthesize_problem
        proposal=synthesize_problem(text[len("/synthesize "):].strip(),ROOT/"artifacts"/"problems")
        return {"reply":json.dumps(proposal,indent=2)}
    try:
        candidates=synthesize(text,context=[{"kind":"frontier","content":status()["frontier"][:5000]}],count=1)
        return {"reply":candidates[0].get("hypothesis","No hypothesis returned.")+"\n\n"+candidates[0].get("rationale",""),
          "candidate":candidates[0].get("candidate_name")}
    except Exception as exc:
        return {"reply":f"Research synthesis unavailable: {exc}. You can still queue a mission with /mission."}

class Handler(BaseHTTPRequestHandler):
    def _send(self,code,body):
        data=json.dumps(body,ensure_ascii=False).encode()
        self.send_response(code); self.send_header("Content-Type","application/json; charset=utf-8")
        self.send_header("Content-Length",str(len(data))); self.send_header("Cache-Control","no-store")
        self.end_headers(); self.wfile.write(data)
    def do_GET(self):
        path=urlparse(self.path).path
        if path=="/api/status": self._send(200,status()); return
        if path=="/":
            page="""<!doctype html><meta charset=utf-8><meta name=viewport content='width=device-width,initial-scale=1'>
<title>Vishn — Co-research cockpit</title><style>
body{margin:0;background:#090b10;color:#e7ebf2;font:15px system-ui}main{max-width:900px;margin:5vh auto;padding:24px}
h1{font-weight:500}#log{height:55vh;overflow:auto;background:#111722;border:1px solid #293346;padding:16px;white-space:pre-wrap}
form{display:flex;gap:8px;margin-top:12px}input{flex:1;background:#111722;color:white;border:1px solid #39465b;padding:13px}
button{background:#d5a968;border:0;padding:0 18px}small{color:#9ba7b8}
</style><main><h1>Vishn / Co-research</h1><small>Local cockpit · commands: /status · /frontier · /mission ... · /synthesize ...</small>
<div id=log></div><form><input id=q placeholder='Ask a research question or assign a mission' autofocus><button>Send</button></form>
<script>const log=document.querySelector('#log');document.querySelector('form').onsubmit=async e=>{e.preventDefault();let q=document.querySelector('#q'),v=q.value;q.value='';log.textContent+='\nYou: '+v+'\n';let r=await fetch('/api/chat',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({message:v})});let d=await r.json();log.textContent+='Vishn: '+d.reply+'\n';log.scrollTop=log.scrollHeight}</script></main>"""
            data=page.encode(); self.send_response(200); self.send_header("Content-Type","text/html; charset=utf-8")
            self.send_header("Content-Length",str(len(data))); self.end_headers(); self.wfile.write(data); return
        self._send(404,{"error":"not found"})
    def do_POST(self):
        if urlparse(self.path).path!="/api/chat": self._send(404,{"error":"not found"}); return
        try:
            size=int(self.headers.get("Content-Length","0"))
            if size>20000: self._send(413,{"error":"request too large"}); return
            payload=json.loads(self.rfile.read(size) or b"{}")
            self._send(200,respond(str(payload.get("message",""))))
        except Exception as exc: self._send(400,{"error":str(exc)})
    def log_message(self,*args): pass

def main():
    parser=argparse.ArgumentParser()
    parser.add_argument("--host",default="127.0.0.1")
    parser.add_argument("--port",type=int,default=8765)
    parser.add_argument("--repl",action="store_true")
    args=parser.parse_args()
    if args.host not in {"127.0.0.1","localhost"}:
        raise SystemExit("Jarvis binds to localhost only; do not expose this unauthenticated cockpit to a network.")
    if args.repl:
        print("Vishn co-research REPL. Commands: /status, /frontier, /mission <goal>, /synthesize <goal>, /quit")
        while True:
            try: line=input("you> ")
            except (EOFError,KeyboardInterrupt): print(); break
            if line.strip()=="/quit": break
            print("vishn> "+respond(line)["reply"])
        return
    server=ThreadingHTTPServer((args.host,args.port),Handler)
    print(f"Vishn cockpit: http://{args.host}:{args.port}")
    try: server.serve_forever()
    except KeyboardInterrupt: pass
    finally: server.server_close()

if __name__=="__main__": main()
