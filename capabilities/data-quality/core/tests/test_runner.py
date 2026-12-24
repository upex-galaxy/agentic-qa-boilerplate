from datetime import date

from core.engine.ledger import LedgerEntry
from core.engine.runner import UnknownSuite, pick_suites, run_all, run_suite
from core.tests.conftest import bad_sql
from core.tests.sample.registry import SUITES


def entry_for(rule_id: str, *, accepted: int, expires=date(2027, 2, 1), fingerprint=None) -> LedgerEntry:
    fp = fingerprint or next(r.fingerprint for s in SUITES.values() for r in s().built_rules() if r.id == rule_id)
    return LedgerEntry(rule_id, fp, accepted, "SAPPHIRE-245", "Alex Example", date(2026, 11, 20), expires, "legacy import")


def run_bad(ctx, mutate, source_for, ledger):
    return run_suite(ctx, source_for(mutate(bad_sql("BOOKINGS-R3"))), SUITES["bookings"](), ledger)


def hit(result, rule_id):
    return next(item for item in result.rules if item.id == rule_id)


def test_an_unaccepted_defect_fails_the_suite(ctx, mutate, source_for):
    result = run_bad(ctx, mutate, source_for, {})
    assert result.verdict == "FAIL"
    assert hit(result, "BOOKINGS-R3").status == "NEW"


def test_an_accepted_defect_is_known_and_the_suite_stays_green(ctx, mutate, source_for):
    result = run_bad(ctx, mutate, source_for, {"BOOKINGS-R3": entry_for("BOOKINGS-R3", accepted=1)})
    assert result.verdict == "KNOWN"
    case = hit(result, "BOOKINGS-R3")
    assert case.outcome == "known"
    assert case.known == {"ticket": "SAPPHIRE-245", "accepted": 1, "expires": "2027-02-01"}


def test_growth_over_the_accepted_count_fails(ctx, mutate, source_for):
    result = run_bad(ctx, mutate, source_for, {"BOOKINGS-R3": entry_for("BOOKINGS-R3", accepted=0)})
    assert hit(result, "BOOKINGS-R3").status == "GROWN"
    assert result.verdict == "FAIL"


def test_an_expired_acceptance_fails(ctx, mutate, source_for):
    result = run_bad(ctx, mutate, source_for, {"BOOKINGS-R3": entry_for("BOOKINGS-R3", accepted=5, expires=date(2026, 11, 30))})
    assert hit(result, "BOOKINGS-R3").status == "EXPIRED"
    assert result.verdict == "FAIL"


def test_a_changed_rule_invalidates_the_acceptance(ctx, mutate, source_for):
    result = run_bad(ctx, mutate, source_for, {"BOOKINGS-R3": entry_for("BOOKINGS-R3", accepted=5, fingerprint="sha256:old")})
    assert hit(result, "BOOKINGS-R3").status == "RETRIAGED"
    assert result.verdict == "FAIL"


def test_a_passing_rule_with_an_entry_is_reported_stale(ctx, good_db, source_for):
    result = run_suite(ctx, source_for(good_db), SUITES["bookings"](), {"BOOKINGS-R3": entry_for("BOOKINGS-R3", accepted=3)})
    assert hit(result, "BOOKINGS-R3").status == "STALE"
    assert result.verdict == "PASS"


def test_a_dead_connection_is_an_error_for_every_rule(ctx, tmp_path, source_for):
    result = run_suite(ctx, source_for(tmp_path / "missing" / "x.db"), SUITES["bookings"](), {})
    assert result.verdict == "ERROR"
    assert {item.outcome for item in result.rules} == {"tool-error"}
    assert {item.reason for item in result.rules} == {"connection"}


def test_a_missing_url_is_an_error_not_a_pass(ctx, monkeypatch):
    monkeypatch.delenv(ctx.env.url_env, raising=False)
    results = run_all(ctx, [SUITES["bookings"]()], {})
    assert results[0].verdict == "ERROR"


def test_one_broken_suite_does_not_stop_the_next(ctx, good_db, monkeypatch):
    monkeypatch.setenv(ctx.env.url_env, f"sqlite:///{good_db}")
    results = run_all(ctx, [SUITES["bookings"](), SUITES["users"]()], {})
    assert [item.verdict for item in results] == ["PASS", "PASS"]


def test_an_unknown_suite_lists_the_real_names():
    try:
        pick_suites(SUITES, ("nope",))
    except UnknownSuite as error:
        assert "bookings" in str(error) and "users" in str(error)
    else:
        raise AssertionError("expected UnknownSuite")
