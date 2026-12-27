"""Run the local Vishn co-research cockpit: python -m research_engine.jarvis."""
from pathlib import Path
import runpy
implementation=Path(__file__).resolve().parents[1]/"research-engine"/"jarvis.py"
runpy.run_path(str(implementation),run_name="__main__")
