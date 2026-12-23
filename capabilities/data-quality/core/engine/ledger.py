from dataclasses import dataclass
from datetime import date, timedelta
from pathlib import Path

import yaml

MAX_DEFERRAL_DAYS = 90
EXPIRING_SOON_DAYS = 14
NOT_A_PERSON = frozenset({"", "team", "qa", "n/a", "na", "none", "unknown", "tbd", "pending", "-", "null"})
REQUIRED = ("rule", "fingerprint", "accepted", "ticket", "agreed_by", "agreed_on", "expires")


@dataclass(frozen=True)
class LedgerEntry:
    rule: str
    fingerprint: str
    accepted: int
    ticket: str
    agreed_by: str
    agreed_on: date
    expires: date
    note: str = ""


def _as_date(value, where: str) -> date:
    if isinstance(value, date):
        return value
    try:
        return date.fromisoformat(str(value))
    except ValueError as error:
        raise ValueError(f"{where}: '{value}' is not a YYYY-MM-DD date") from error


def parse_ledger(text: str) -> list[LedgerEntry]:
    raw = yaml.safe_load(text) or []
    if not isinstance(raw, list):
        raise ValueError("ledger: the file must be a YAML list of entries")
    entries = []
    for index, item in enumerate(raw):
        where = f"ledger[{index}]"
        if not isinstance(item, dict):
            raise ValueError(f"{where}: not a mapping")
        missing = [key for key in REQUIRED if item.get(key) in (None, "")]
        if missing:
            raise ValueError(f"{where} ({item.get('rule', '?')}): missing {', '.join(missing)}")
        unknown = set(item) - set(REQUIRED) - {"note"}
        if unknown:
            raise ValueError(f"{where}: unknown key(s) {', '.join(sorted(unknown))}")
        entries.append(
            LedgerEntry(
                rule=str(item["rule"]),
                fingerprint=str(item["fingerprint"]),
                accepted=int(item["accepted"]),
                ticket=str(item["ticket"]),
                agreed_by=str(item["agreed_by"]),
                agreed_on=_as_date(item["agreed_on"], where),
                expires=_as_date(item["expires"], where),
                note=str(item.get("note", "")),
            )
        )
    return entries


def load_ledger(path: Path) -> dict[str, LedgerEntry]:
    if not Path(path).exists():
        return {}
    entries = parse_ledger(Path(path).read_text())
    return {entry.rule: entry for entry in entries}


def validate_entries(entries: list[LedgerEntry], rule_fingerprints: dict[str, str] | None = None) -> list[str]:
    problems = []
    seen: set[str] = set()
    for entry in entries:
        who = entry.rule
        if who in seen:
            problems.append(f"{who}: duplicate entry")
        seen.add(who)
        if rule_fingerprints is not None and who not in rule_fingerprints:
            problems.append(f"{who}: no rule with this id exists any more; remove the entry")
        elif rule_fingerprints is not None and rule_fingerprints[who] != entry.fingerprint:
            problems.append(f"{who}: the rule changed since it was accepted; triage it again")
        if not entry.ticket.strip():
            problems.append(f"{who}: a ticket is required")
        if entry.accepted < 0:
            problems.append(f"{who}: accepted cannot be negative")
        if entry.agreed_by.strip().lower() in NOT_A_PERSON:
            problems.append(f"{who}: agreed_by must name a person; an agent never fills it")
        if entry.expires <= entry.agreed_on:
            problems.append(f"{who}: expires must be after agreed_on")
        elif entry.expires - entry.agreed_on > timedelta(days=MAX_DEFERRAL_DAYS):
            problems.append(f"{who}: acceptance lasts {MAX_DEFERRAL_DAYS} days at most from agreed_on")
        if len(entry.note) > 200:
            problems.append(f"{who}: note is longer than 200 characters")
    return problems


def check_no_growth(entries: list[LedgerEntry], base: list[LedgerEntry]) -> list[str]:
    before = {entry.rule: entry for entry in base}
    problems = []
    for entry in entries:
        old = before.get(entry.rule)
        if old and entry.accepted > old.accepted and entry.agreed_on <= old.agreed_on:
            problems.append(f"{entry.rule}: accepted grew from {old.accepted} to {entry.accepted} without a new agreed_on")
    return problems


def check_ledger(path: Path, rule_fingerprints: dict[str, str], base_path: Path | None = None) -> list[str]:
    try:
        entries = parse_ledger(Path(path).read_text()) if Path(path).exists() else []
    except ValueError as error:
        return [str(error)]
    problems = validate_entries(entries, rule_fingerprints)
    if base_path and Path(base_path).exists():
        problems += check_no_growth(entries, parse_ledger(Path(base_path).read_text()))
    return problems
