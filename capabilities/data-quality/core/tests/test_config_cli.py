import json

import pytest

from core.config import ConfigError, load_config, parse_reference_date
from core.engine import audit as audits
from core.manifest import build_manifest, check_manifest, manifest_problems
from core.tests.conftest import SAMPLE
from core.tests.sample.registry import SUITES


def test_schedules_map_to_scopes_and_an_unknown_one_fails(config):
    assert config.scope_for_schedule("0 3 * * *") == "nightly"
    with pytest.raises(ConfigError, match="known schedules"):
        config.scope_for_schedule("5 5 * * *")


def test_an_unknown_scope_lists_the_real_ones(config):
    with pytest.raises(ConfigError, match="full, nightly"):
        config.scope("weekly")


def test_every_scope_names_real_suites(config):
    for suites in config.scopes.values():
        assert set(suites) <= set(SUITES)


def test_a_url_in_url_env_is_refused(tmp_path):
    bad = tmp_path / "c.yaml"
    bad.write_text("envs:\n  x:\n    url_env: postgres://u:p@h/db\n    dialect: postgres\nscopes:\n  full:\n    suites: [a]\n")
    with pytest.raises(ConfigError, match="variable name"):
        load_config(bad)


def test_the_reference_date_is_fixed_only_when_given():
    assert parse_reference_date("2026-12-01")[1] is True
    assert parse_reference_date(None)[1] is False
    with pytest.raises(ConfigError):
        parse_reference_date("yesterday")


def test_the_manifest_is_in_sync_and_complete():
    assert check_manifest(SUITES, SAMPLE / "manifest.json", SAMPLE) == []
    assert all(rule["protects"] and rule["grounding"]["source"] for rule in build_manifest(SUITES)["rules"])


def test_a_rule_without_a_bad_fixture_fails_the_manifest():
    manifest = build_manifest(SUITES)
    manifest["rules"][0]["badFixture"] = "fixtures/bad/NOPE-R1.sql"
    assert any("no bad fixture" in problem for problem in manifest_problems(manifest, SAMPLE))


def test_the_audit_contract(config, tmp_path):
    audit = audits.load_audit(config, "bookings-status-counts")
    assert audit.columns == ["status", "total"]
    with pytest.raises(ValueError, match="real audits"):
        audits.load_audit(config, "nope")


@pytest.mark.parametrize(
    ("body", "message"),
    [
        ("-- purpose: p\n-- columns: id\n-- limit: 5\nDELETE FROM bookings", "single SELECT"),
        ("-- purpose: p\n-- columns: id\n-- limit: 5\nSELECT id FROM bookings; DROP TABLE bookings", "one statement"),
        ("-- purpose: p\n-- columns: id\n-- limit: 5\nSELECT id FROM (UPDATE x SET y = 1) t", "not read-only"),
        ("-- purpose: p\n-- columns: guest_email\n-- limit: 5\nSELECT guest_email FROM bookings", "privacy"),
        ("-- purpose: p\n-- columns: id\n-- limit: 5000\nSELECT id FROM bookings", "limit"),
        ("-- purpose: p\n-- columns: id\n-- limit: 5\nSELECT * FROM bookings", "SELECT"),
        ("SELECT id FROM bookings", "header"),
    ],
)
def test_unsafe_audits_are_refused(config, tmp_path, body, message):
    from dataclasses import replace

    (tmp_path / "bad.sql").write_text(body)
    with pytest.raises(ValueError, match=message):
        audits.load_audit(replace(config, audits_dir=tmp_path), "bad")


def test_the_audit_runs_and_matches_its_header(config, good_db, source_for):
    audit = audits.load_audit(config, "bookings-status-counts")
    rows = audits.run_audit(config, audit, source_for(good_db))
    assert ("confirmed", 2) in rows


def test_the_selftest_command_passes_and_writes_a_record(dq, tmp_path):
    assert dq(["selftest", "--out", str(tmp_path)]) == 0
    record = json.loads((tmp_path / "capability-run.json").read_text())
    ids = {case["id"] for case in record["cases"]}
    assert "selftest:BOOKINGS-R3:bad" in ids and "selftest:dead-connection" in ids


def test_run_exit_codes_follow_the_worst_verdict(dq, good_db, mutate, monkeypatch, tmp_path):
    monkeypatch.setenv("DQ_SELFTEST_DATABASE_URL", f"sqlite:///{good_db}")
    out = tmp_path / "ok"
    assert dq(["run", "--env", "selftest", "--scope", "nightly", "--reference-date", "2026-12-01", "--out", str(out)]) == 0
    record = json.loads((out / "capability-run.json").read_text())
    assert record["capability"] == "data-quality" and len(record["cases"]) == 7
    monkeypatch.setenv("DQ_SELFTEST_DATABASE_URL", f"sqlite:///{mutate('DELETE FROM bookings;')}")
    assert dq(["run", "--env", "selftest", "--scope", "nightly", "--reference-date", "2026-12-01", "--out", str(tmp_path / "bad")]) == 1
    monkeypatch.setenv("DQ_SELFTEST_DATABASE_URL", f"sqlite:///{tmp_path}/none/x.db")
    assert dq(["run", "--env", "selftest", "--scope", "nightly", "--out", str(tmp_path / "dead")]) == 2


def test_an_unknown_suite_or_scope_is_exit_two(dq, capsys):
    assert dq(["run", "--env", "selftest", "--suite", "nope"]) == 2
    assert "bookings" in capsys.readouterr().err
    assert dq(["run", "--env", "selftest", "--scope", "weekly"]) == 2


def test_diff_summary_and_alert_read_files_only(dq, good_db, monkeypatch, tmp_path):
    monkeypatch.setenv("DQ_SELFTEST_DATABASE_URL", f"sqlite:///{good_db}")
    out = tmp_path / "run"
    dq(["run", "--env", "selftest", "--scope", "nightly", "--out", str(out)])
    monkeypatch.setenv("DQ_SELFTEST_DATABASE_URL", "sqlite:////nowhere/none.db")
    assert dq(["alert", "--run-dir", str(out), "--state-dir", str(tmp_path / "state")]) == 0
    assert json.loads((out / "alert.json").read_text())["level"] == "notice"
    assert dq(["summary", "--run-dir", str(out), "--state-dir", str(tmp_path / "state")]) == 0
    assert "Data quality" in (out / "summary.md").read_text()
    assert dq(["diff", "--run-dir", str(out), "--state-dir", str(tmp_path / "state")]) == 0


def test_plan_maps_a_schedule(dq, capsys):
    assert dq(["plan", "--schedule", "0 4 * * 1"]) == 0
    assert capsys.readouterr().out.strip() == "full"
    assert dq(["plan", "--schedule", "9 9 * * *"]) == 2
