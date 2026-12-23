from dataclasses import dataclass
from datetime import date

from core.engine.ledger import EXPIRING_SOON_DAYS, LedgerEntry

PASS, KNOWN, NEW, GROWN, EXPIRED, RETRIAGED, STALE, ERROR = "PASS", "KNOWN", "NEW", "GROWN", "EXPIRED", "RETRIAGED", "STALE", "ERROR"
BREAKING = frozenset({NEW, GROWN, EXPIRED, RETRIAGED})


@dataclass(frozen=True)
class Judgement:
    status: str
    count: int
    entry: LedgerEntry | None = None
    days_left: int | None = None

    @property
    def outcome(self) -> str:
        if self.status in (PASS, STALE):
            return "passed"
        if self.status == KNOWN:
            return "known"
        return "violation"


def judge(count: int, fingerprint: str, entry: LedgerEntry | None, today: date) -> Judgement:
    if count == 0:
        return Judgement(STALE if entry else PASS, 0, entry)
    if entry is None:
        return Judgement(NEW, count)
    days_left = (entry.expires - today).days
    if entry.fingerprint != fingerprint:
        return Judgement(RETRIAGED, count, entry, days_left)
    if days_left < 0:
        return Judgement(EXPIRED, count, entry, days_left)
    if count > entry.accepted:
        return Judgement(GROWN, count, entry, days_left)
    return Judgement(KNOWN, count, entry, days_left)


def expiring_soon(judgement: Judgement) -> bool:
    return judgement.status == KNOWN and judgement.days_left is not None and judgement.days_left <= EXPIRING_SOON_DAYS


def suite_verdict(statuses: list[str], errored: bool) -> str:
    if errored:
        return ERROR
    if any(status in BREAKING for status in statuses):
        return "FAIL"
    if any(status == KNOWN for status in statuses):
        return KNOWN
    return PASS


EXIT_CODES = {"PASS": 0, "KNOWN": 0, "FAIL": 1, "ERROR": 2}


def worst_exit(verdicts: list[str]) -> int:
    return max((EXIT_CODES[verdict] for verdict in verdicts), default=0)
