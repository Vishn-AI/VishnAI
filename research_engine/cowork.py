"""Run the co-research CLI as: python -m research_engine.cowork"""
from pathlib import Path
import runpy
implementation=Path(__file__).resolve().parents[1]/"research-engine"/"cowork.py"
runpy.run_path(str(implementation),run_name="__main__")
