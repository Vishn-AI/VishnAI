import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from cowork import complete_cycle

def test_one_shot_directive_closes_after_evaluation():
    data = {"directives": [{"id": "once", "status": "pending"}]}
    result = complete_cycle(data, "2026-12-28T00:00:00Z")
    assert result["directives"][0]["status"] == "evaluated"
    assert result["directives"][0]["evaluated_at"] == "2026-12-28T00:00:00Z"

def test_continuous_directive_remains_queued_and_counts_cycles():
    data = {"directives": [{"id": "continuous", "status": "pending", "recurrence": "continuous", "cycles_completed": 2}]}
    result = complete_cycle(data, "2026-12-28T00:00:00Z")
    item = result["directives"][0]
    assert item["status"] == "pending"
    assert item["cycles_completed"] == 3
    assert item["last_evaluated_at"] == "2026-12-28T00:00:00Z"

def test_non_pending_directives_are_untouched():
    data = {"directives": [{"id": "paused", "status": "paused", "recurrence": "continuous", "cycles_completed": 4}]}
    result = complete_cycle(data, "2026-12-28T00:00:00Z")
    assert result["directives"][0]["cycles_completed"] == 4
