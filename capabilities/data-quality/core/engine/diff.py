from dataclasses import dataclass

from core.engine import verdicts

NEW, GROWN, SHRUNK, RESOLVED, STALE, EXPIRED, RETRIAGED = "NEW", "GROWN", "SHRUNK", "RESOLVED", "STALE", "EXPIRED", "RETRIAGED"
SUITE_ADDED, SUITE_REMOVED = "SUITE_ADDED", "SUITE_REMOVED"
FAILING = frozenset({verdicts.NEW, verdicts.GROWN, verdicts.KNOWN, verdicts.EXPIRED, verdicts.RETRIAGED})


@dataclass(frozen=True)
class Change:
    kind: str
    suite: str
    rule: str
    detail: str
    alerting: bool


def diff(current: dict, baseline: dict) -> list[Change]:
    changes: list[Change] = []
    before = baseline["suites"]
    now = current["suites"]
    for name in now:
        if name not in before:
            changes.append(Change(SUITE_ADDED, name, "", "suite added since the baseline", False))
    for name in before:
        if name not in now:
            changes.append(Change(SUITE_REMOVED, name, "", "suite removed since the baseline", False))
    for name, suite in now.items():
        base_rules = before.get(name, {}).get("rules", {})
        for rule_id, rule in suite["rules"].items():
            changes += _rule_changes(name, rule_id, rule, base_rules.get(rule_id))
    return changes


def _rule_changes(suite: str, rule_id: str, rule: dict, base: dict | None) -> list[Change]:
    status, count = rule["status"], rule["count"]
    base_failing = bool(base) and base["status"] in FAILING
    if status == verdicts.STALE:
        return [Change(STALE, suite, rule_id, "passes now but still has a ledger entry", False)]
    if status == verdicts.PASS:
        return [Change(RESOLVED, suite, rule_id, f"was {base['count']}, now 0", False)] if base_failing else []
    if status == verdicts.EXPIRED:
        return [Change(EXPIRED, suite, rule_id, f"acceptance expired, {count} row(s) still failing", True)]
    if status == verdicts.RETRIAGED:
        return [Change(RETRIAGED, suite, rule_id, "the rule changed since it was accepted", True)]
    if status not in FAILING:
        return []
    if not base_failing:
        return [Change(NEW, suite, rule_id, f"{count} row(s)", status != verdicts.KNOWN)]
    if count > base["count"]:
        return [Change(GROWN, suite, rule_id, f"{base['count']} to {count}", True)]
    if count < base["count"]:
        return [Change(SHRUNK, suite, rule_id, f"{base['count']} to {count}", False)]
    return []
