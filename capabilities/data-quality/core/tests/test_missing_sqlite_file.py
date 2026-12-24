import json

import pytest

from core.actions.dialects import dialect_for
from core.engine import audit as audits
from core.fixtures import DqSource, MissingDatabase


def test_a_missing_file_is_a_connection_error_and_is_not_created(dq, monkeypatch, tmp_path):
    target = tmp_path / "typo.db"
    monkeypatch.setenv("DQ_SELFTEST_DATABASE_URL", f"sqlite:///{target}")
    out = tmp_path / "out"
    assert dq(["run", "--env", "selftest", "--scope", "full", "--out", str(out)]) == 2
    cases = json.loads((out / "capability-run.json").read_text())["cases"]
    assert {(case["outcome"], case["reason"]) for case in cases} == {("tool-error", "connection")}
    assert not target.exists()


def test_an_audit_does_not_create_the_file_either(dq, config, monkeypatch, tmp_path, capsys):
    target = tmp_path / "typo.db"
    with pytest.raises(MissingDatabase):
        audits.run_audit(config, audits.load_audit(config, "bookings-status-counts"), DqSource(config.env("selftest"), f"sqlite:///{target}"))
    monkeypatch.setenv("DQ_SELFTEST_DATABASE_URL", f"sqlite:///{target}")
    assert dq(["audit", "bookings-status-counts", "--env", "selftest"]) == 2
    assert str(tmp_path) not in capsys.readouterr().err
    assert not target.exists()


def test_only_a_real_missing_path_counts(good_db, tmp_path):
    sqlite = dialect_for("sqlite")
    spaced = tmp_path / "with space.db"
    spaced.write_bytes(b"")
    present = ["sqlite://", "sqlite:///:memory:", f"sqlite:///{good_db}", f"sqlite:///file:{good_db}?mode=ro&uri=true"]
    present += ["sqlite:///file:shared?mode=memory&cache=shared&uri=true", "sqlite:///file::memory:?uri=true", f"sqlite:///file:{tmp_path}/with%20space.db?uri=true"]
    assert [url for url in present if sqlite.missing_file(url)] == []
    absent = [f"sqlite:///{tmp_path}/no.db", f"sqlite:///file:{tmp_path}/no.db?mode=ro&uri=true"]
    assert all(sqlite.missing_file(url) for url in absent)
    assert not dialect_for("postgres").missing_file("postgresql://h/db")


def test_a_read_only_uri_still_connects(ctx, good_db):
    DqSource(ctx.env, f"sqlite:///file:{good_db}?mode=ro&uri=true").ping()
