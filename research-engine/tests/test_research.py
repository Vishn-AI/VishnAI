import sys
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
import pytest
from sandbox import validate_source, CandidateRejected
from synthesizer import synthesize
from memory_hdc import encode, poincare_distance, mps_compress

def test_offline_synthesizer_returns_runnable_candidate():
    candidate=synthesize("test offline",count=1)[0]
    validate_source(candidate["code"])
    assert "def solve(" in candidate["code"]

def test_sandbox_rejects_imports():
    with pytest.raises(CandidateRejected):
        validate_source("import subprocess\ndef solve(x): return {}")

def test_hdc_dimensions_and_determinism():
    a=encode({"x":1}); b=encode({"x":1})
    assert a.shape==(10000,)
    assert (a==b).all()

def test_geometry_and_tensor_compression():
    x=encode("a").astype(float)/10000
    y=encode("b").astype(float)/10000
    assert poincare_distance(x,y)>=0
    result=mps_compress([1,2,3,4],max_bond_dimension=4)
    assert result["sites"]>=1
    assert result["relative_error_estimate"]<1e-8

def test_directive_roundtrip(tmp_path,monkeypatch):
    import cowork
    monkeypatch.setattr(cowork,"DIRECTIVES",tmp_path/"DIRECTIVES.json")
    item=cowork.add_directive("Explore spectral graph methods")
    assert item["status"]=="pending"
    assert cowork.load()["directives"][0]["goal"]=="Explore spectral graph methods"
