import sys, os
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
import pytest
from sandbox import validate_source, CandidateRejected
from synthesizer import synthesize
from verifier import verify_candidate
from memory_hdc import encode, poincare_distance, poincare_project, mps_compress
from daemon import is_material_improvement

def test_offline_synthesizer_returns_runnable_candidate(monkeypatch):
    monkeypatch.setenv("VISHN_OFFLINE","1")
    candidate=synthesize("test offline",count=1)[0]
    validate_source(candidate["code"])
    assert "def solve(" in candidate["code"]

def test_synthesized_fallback_passes_all_math_benchmarks(monkeypatch):
    monkeypatch.setenv("VISHN_OFFLINE","1")
    candidate=synthesize("multi-domain baseline",count=1)[0]
    metrics=verify_candidate(candidate["code"])
    assert metrics["passed"] is True
    assert metrics["accuracy"]==1.0
    assert metrics["deterministic"] is True
    assert metrics["peak_ram_mb"]>0

def test_sandbox_rejects_imports_and_reflection():
    with pytest.raises(CandidateRejected):
        validate_source("import subprocess\ndef solve(x): return {}")
    with pytest.raises(CandidateRejected):
        validate_source("x = ().__class__\ndef solve(x): return {}")
    with pytest.raises(CandidateRejected):
        validate_source("import importlib\ndef solve(x): return {}")

def test_hdc_dimensions_and_determinism():
    a=encode({"x":1}); b=encode({"x":1})
    assert a.shape==(10000,)
    assert (a==b).all()

def test_geometry_and_tensor_compression():
    x=encode("a").astype(float)/10000
    y=encode("b").astype(float)/10000
    assert poincare_distance(x,y)>=0
    assert poincare_distance(x,y,curvature=0.5)>=0
    with pytest.raises(ValueError):
        poincare_distance(x,y,curvature=0)
    with pytest.raises(ValueError):
        poincare_project(x,curvature=-1)
    result=mps_compress([1,2,3,4],max_bond_dimension=4)
    assert result["sites"]>=1
    assert result["relative_error_estimate"]<1e-8
    singleton=mps_compress([7.0])
    assert singleton["original_size"]==1

def test_directive_roundtrip(tmp_path,monkeypatch):
    import cowork
    monkeypatch.setattr(cowork,"DIRECTIVES",tmp_path/"DIRECTIVES.json")
    item=cowork.add_directive("Explore spectral graph methods",constraints=["keep deterministic"])
    assert item["status"]=="pending"
    assert cowork.load()["directives"][0]["constraints"]==["keep deterministic"]


def test_control_baseline_is_not_a_research_improvement():
    baseline={"passed":True,"accuracy":1.0,"latency_ms":100.0,"peak_ram_mb":100}
    assert not is_material_improvement(baseline,baseline)
    assert not is_material_improvement({**baseline,"latency_ms":95.0},baseline)
    assert is_material_improvement({**baseline,"latency_ms":89.0},baseline)
    assert is_material_improvement({**baseline,"peak_ram_mb":89},baseline)
    assert not is_material_improvement({**baseline,"latency_ms":89.0,"peak_ram_mb":120},baseline)
