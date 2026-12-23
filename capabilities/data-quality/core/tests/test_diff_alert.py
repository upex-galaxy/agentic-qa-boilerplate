from datetime import datetime, timezone

from core.engine import alert as gate
from core.engine.diff import diff


def state(**rules):
    return {
        "schema": "dq-state/1",
        "env": "staging",
        "scope": "full",
        "referenceDate": "2026-12-23",
        "fixedReferenceDate": False,
        "commit": "abc",
        "endedAt": "2026-12-23T03:00:00Z",
        "suites": {"bookings": {"verdict": "FAIL", "rules": {k: {"status": v[0], "count": v[1], "fingerprint": "sha256:a"} for k, v in rules.items()}}},
    }


def kinds(current, baseline):
    return {(c.kind, c.rule): c.alerting for c in diff(current, baseline)}


def test_new_defect_alerts():
    assert kinds(state(R1=("NEW", 4)), state(R1=("PASS", 0))) == {("NEW", "R1"): True}


def test_known_defect_appearing_does_not_alert():
    assert kinds(state(R1=("KNOWN", 4)), state(R1=("PASS", 0))) == {("NEW", "R1"): False}


def test_growth_alerts_and_shrinking_does_not():
    assert kinds(state(R1=("GROWN", 9)), state(R1=("KNOWN", 4))) == {("GROWN", "R1"): True}
    assert kinds(state(R1=("KNOWN", 2)), state(R1=("KNOWN", 4))) == {("SHRUNK", "R1"): False}


def test_an_unchanged_failure_is_quiet():
    assert kinds(state(R1=("NEW", 4)), state(R1=("NEW", 4))) == {}


def test_resolved_and_stale_are_reported_without_alerting():
    assert kinds(state(R1=("PASS", 0)), state(R1=("NEW", 4))) == {("RESOLVED", "R1"): False}
    assert kinds(state(R1=("STALE", 0)), state(R1=("KNOWN", 4))) == {("STALE", "R1"): False}


def test_expired_and_retriaged_always_alert():
    assert kinds(state(R1=("EXPIRED", 4)), state(R1=("EXPIRED", 4))) == {("EXPIRED", "R1"): True}
    assert kinds(state(R1=("RETRIAGED", 4)), state(R1=("KNOWN", 4))) == {("RETRIAGED", "R1"): True}


def test_added_and_removed_suites_are_listed():
    current, baseline = state(R1=("PASS", 0)), state(R1=("PASS", 0))
    current["suites"]["users"] = {"verdict": "PASS", "rules": {}}
    del baseline["suites"]["bookings"]
    baseline["suites"]["legacy"] = {"verdict": "PASS", "rules": {}}
    found = {(c.kind, c.suite) for c in diff(current, baseline)}
    assert ("SUITE_ADDED", "users") in found and ("SUITE_REMOVED", "legacy") in found


def test_gate_ran_and_nothing_new_is_quiet():
    assert gate.decide(state(R1=("PASS", 0)), state(R1=("PASS", 0)), "ok").level == "quiet"


def test_gate_new_grown_or_expired_is_an_alert():
    assert gate.decide(state(R1=("NEW", 3)), state(R1=("PASS", 0)), "ok").level == "alert"


def test_gate_first_run_is_a_notice():
    assert gate.decide(state(R1=("PASS", 0)), None, "missing").level == "notice"


def test_gate_unreadable_baseline_is_a_fault():
    assert gate.decide(state(R1=("PASS", 0)), None, "unreadable").level == "fault"


def test_gate_an_errored_suite_is_a_fault_even_with_a_clean_baseline():
    current = state(R1=("PASS", 0))
    current["suites"]["bookings"]["verdict"] = "ERROR"
    assert gate.decide(current, state(R1=("PASS", 0)), "ok").level == "fault"


def test_gate_writes_a_checked_marker_even_when_quiet(tmp_path):
    decision = gate.decide(state(R1=("PASS", 0)), state(R1=("PASS", 0)), "ok")
    gate.write_decision(tmp_path, decision, state(R1=("PASS", 0)))
    assert '"checked": true' in (tmp_path / "alert.json").read_text()
    assert not (tmp_path / "alert.md").exists()


def test_a_missing_run_is_raised_by_the_freshness_reader(tmp_path):
    now = datetime(2026, 12, 24, 12, 0, tzinfo=timezone.utc)
    assert gate.freshness(tmp_path / "none.json", 30, now).level == "fault"
    import json

    old = tmp_path / "staging-full.json"
    old.write_text(json.dumps(state(R1=("PASS", 0))))
    assert gate.freshness(old, 30, now).level == "fault"
    assert gate.freshness(old, 30, datetime(2026, 12, 23, 20, 0, tzinfo=timezone.utc)).level == "quiet"
