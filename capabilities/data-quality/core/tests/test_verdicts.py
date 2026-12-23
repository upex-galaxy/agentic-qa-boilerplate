from datetime import date

from core.engine import verdicts
from core.engine.ledger import LedgerEntry

TODAY = date(2026, 12, 23)


def entry(accepted=10, expires=date(2027, 1, 30), fingerprint="sha256:a"):
    return LedgerEntry("X-R1", fingerprint, accepted, "T-1", "Alex Example", date(2026, 12, 1), expires)


def test_judgement_table():
    cases = [
        (0, None, verdicts.PASS, "passed"),
        (0, entry(), verdicts.STALE, "passed"),
        (4, None, verdicts.NEW, "violation"),
        (10, entry(), verdicts.KNOWN, "known"),
        (11, entry(), verdicts.GROWN, "violation"),
        (3, entry(expires=date(2026, 12, 22)), verdicts.EXPIRED, "violation"),
        (3, entry(expires=date(2026, 12, 23)), verdicts.KNOWN, "known"),
        (3, entry(fingerprint="sha256:b"), verdicts.RETRIAGED, "violation"),
    ]
    for count, led, status, outcome in cases:
        result = verdicts.judge(count, "sha256:a", led, TODAY)
        assert (result.status, result.outcome) == (status, outcome)


def test_expired_wins_over_grown():
    assert verdicts.judge(99, "sha256:a", entry(expires=date(2026, 12, 1)), TODAY).status == verdicts.EXPIRED


def test_suite_verdict_and_worst_exit():
    assert verdicts.suite_verdict([verdicts.PASS], False) == "PASS"
    assert verdicts.suite_verdict([verdicts.PASS, verdicts.KNOWN], False) == "KNOWN"
    assert verdicts.suite_verdict([verdicts.KNOWN, verdicts.NEW], False) == "FAIL"
    assert verdicts.suite_verdict([], True) == "ERROR"
    assert verdicts.worst_exit(["PASS", "KNOWN"]) == 0
    assert verdicts.worst_exit(["PASS", "FAIL"]) == 1
    assert verdicts.worst_exit(["FAIL", "ERROR"]) == 2


def test_expiring_soon_flag():
    assert verdicts.expiring_soon(verdicts.judge(3, "sha256:a", entry(expires=date(2026, 12, 30)), TODAY))
    assert not verdicts.expiring_soon(verdicts.judge(3, "sha256:a", entry(), TODAY))
