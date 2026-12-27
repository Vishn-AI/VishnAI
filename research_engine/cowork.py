"""Run the co-research CLI as: python -m research_engine.cowork."""
from pathlib import Path
import runpy
import sys
implementation=Path(__file__).resolve().parents[1]/"research-engine"/"cowork.py"
sys.path.insert(0,str(implementation.parent))
runpy.run_path(str(implementation),run_name="__main__")
