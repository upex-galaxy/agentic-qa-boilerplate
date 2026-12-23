import json
import subprocess

import pytest

from core.engine import state as state_mod
from core.fixtures import BaselineStore


def snapshot(verdict="PASS", fixed=False, ended="2026-12-23T03:00:00Z"):
    return {
        "schema": "dq-state/1",
        "env": "staging",
        "scope": "full",
        "referenceDate": "2026-12-23",
        "fixedReferenceDate": fixed,
        "commit": "abc",
        "endedAt": ended,
        "suites": {"bookings": {"verdict": verdict, "rules": {} if verdict == "ERROR" else {"R1": {"status": "PASS", "count": 0, "fingerprint": "sha256:a"}}}},
    }


def run_dir(tmp_path, snap):
    target = tmp_path / "run"
    target.mkdir()
    (target / "snapshot.json").write_text(json.dumps(snap))
    return target


def test_an_errored_suite_keeps_its_previous_state_marked_carried(tmp_path):
    store = BaselineStore(tmp_path / "state")
    state_mod.write_state(run_dir(tmp_path, snapshot()), store)
    broken = tmp_path / "run2"
    broken.mkdir()
    (broken / "snapshot.json").write_text(json.dumps(snapshot("ERROR", ended="2026-12-24T03:00:00Z")))
    state_mod.write_state(broken, store)
    kept = store.read("staging", "full")["suites"]["bookings"]
    assert kept["verdict"] == "PASS" and kept["carriedFrom"] == "2026-12-23T03:00:00Z"


def test_a_fixed_reference_date_records_nothing(tmp_path):
    store = BaselineStore(tmp_path / "state")
    assert state_mod.write_state(run_dir(tmp_path, snapshot(fixed=True)), store) is None
    assert store.read("staging", "full") is None


def test_an_unreadable_state_is_reported_not_guessed(tmp_path):
    bad = tmp_path / "x.json"
    bad.write_text("{not json")
    assert state_mod.read_state(bad) == (None, "unreadable")
    assert state_mod.read_state(tmp_path / "none.json") == (None, "missing")
    bad.write_text(json.dumps({"schema": "other"}))
    assert state_mod.read_state(bad) == (None, "unreadable")


def test_push_is_refused_outside_ci(tmp_path, monkeypatch):
    monkeypatch.delenv("GITHUB_ACTIONS", raising=False)
    with pytest.raises(PermissionError):
        state_mod.push_state(run_dir(tmp_path, snapshot()), str(tmp_path / "remote.git"), "dq-state", "state")


def test_push_creates_the_orphan_branch_and_then_updates_it(tmp_path):
    remote = tmp_path / "remote.git"
    subprocess.run(["git", "init", "--bare", "--quiet", str(remote)], check=True)
    first = state_mod.push_state(run_dir(tmp_path, snapshot()), str(remote), "dq-state", "state", allow_local=True)
    assert first == "recorded staging-full.json"
    again = state_mod.push_state(tmp_path / "run", str(remote), "dq-state", "state", allow_local=True)
    assert again == "unchanged"
    listed = subprocess.run(["git", "--git-dir", str(remote), "show", "dq-state:state/staging-full.json"], capture_output=True, text=True, check=True)
    assert json.loads(listed.stdout)["env"] == "staging"
    log = subprocess.run(["git", "--git-dir", str(remote), "log", "--format=%B", "dq-state"], capture_output=True, text=True, check=True).stdout
    assert "Worktree: ci" in log and "Session: dq-state" in log
