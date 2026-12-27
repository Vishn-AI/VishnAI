"""AST policy and resource-limited subprocess execution for research candidates."""
from __future__ import annotations
import ast, json, os, subprocess, sys, tempfile
from pathlib import Path
from typing import Any

BLOCKED_IMPORTS={"os","subprocess","socket","shutil","pathlib","requests","urllib","ctypes","multiprocessing","sys","importlib","builtins","io","tempfile","fileinput","zipfile","tarfile","pickle","shelve","sqlite3","http","httpx","aiohttp","ftplib","telnetlib","ssl","websocket","paramiko","pty","signal","threading","runpy","pkgutil","inspect","code"}
BLOCKED_CALLS={"eval","exec","compile","__import__","open","input","getattr","setattr","delattr","globals","locals","vars","breakpoint"}
BLOCKED_ATTRS={"system","popen","open","remove","unlink","rmdir","rmtree","write_text","write_bytes","write","mkdir","touch","replace","rename","connect","send","sendall","urlopen","request"}

class CandidateRejected(ValueError): pass

def validate_source(source: str) -> None:
    try: tree=ast.parse(source)
    except SyntaxError as exc: raise CandidateRejected(f"syntax error: {exc}") from exc
    for node in ast.walk(tree):
        if isinstance(node,(ast.Import,ast.ImportFrom)):
            names=[a.name.split(".")[0] for a in node.names] if isinstance(node,ast.Import) else [(node.module or "").split(".")[0]]
            if any(name != "math" for name in names):
                raise CandidateRejected("only the standard-library math module may be imported")
        if isinstance(node,ast.Call):
            if isinstance(node.func,ast.Name) and node.func.id in BLOCKED_CALLS:
                raise CandidateRejected("blocked call: "+node.func.id)
            if isinstance(node.func,ast.Attribute) and node.func.attr in BLOCKED_ATTRS:
                raise CandidateRejected("blocked attribute call: "+node.func.attr)
        if isinstance(node,ast.Name) and node.id.startswith("__"):
            raise CandidateRejected("dunder identifiers are forbidden")
        if isinstance(node,ast.Attribute) and node.attr.startswith("__"):
            raise CandidateRejected("dunder attribute access is forbidden")

def run_candidate(source: str, payload: dict[str,Any], timeout_s: int=5, memory_mb: int=256) -> dict[str,Any]:
    validate_source(source)
    with tempfile.TemporaryDirectory(prefix="vishn-sandbox-") as tmp:
        root=Path(tmp); candidate=root/"candidate.py"; result=root/"result.json"
        candidate.write_text(source,encoding="utf-8")
        runner=root/"runner.py"
        runner.write_text(
          "import json,sys\n"
          "from pathlib import Path\n"
          "src=Path(sys.argv[1]).read_text()\n"
          "ns={}\n"
          "exec(compile(src,'candidate.py','exec'),ns,ns)\n"
          "out=ns['solve'](json.loads(sys.argv[2]))\n"
          "Path(sys.argv[3]).write_text(json.dumps(out,sort_keys=True))\n",encoding="utf-8")
        env={"PATH":os.environ.get("PATH",""),"PYTHONIOENCODING":"utf-8"}
        preexec=None
        try:
            import resource
            def limits():
                cap=memory_mb*1024*1024
                resource.setrlimit(resource.RLIMIT_AS,(cap,cap))
                resource.setrlimit(resource.RLIMIT_CPU,(timeout_s,timeout_s+1))
            preexec=limits
        except ImportError: pass
        completed=subprocess.run([sys.executable,"-I",str(runner),str(candidate),json.dumps(payload),str(result)],
            cwd=tmp,env=env,capture_output=True,text=True,timeout=timeout_s+2,check=False,preexec_fn=preexec)
        if completed.returncode or not result.exists():
            raise CandidateRejected((completed.stderr or completed.stdout or "candidate execution failed")[-1500:])
        return json.loads(result.read_text(encoding="utf-8"))
