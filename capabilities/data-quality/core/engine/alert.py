import json
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path

from core.engine.diff import Change, diff
from core.engine.state import read_state

QUIET, NOTICE, ALERT, FAULT = "quiet", "notice", "alert", "fault"
RANK = {QUIET: 0, NOTICE: 1, ALERT: 2, FAULT: 3}


@dataclass(frozen=True)
class AlertDecision:
    level: str
    reasons: list[str]
    changes: list[Change]


def decide(current: dict, baseline: dict | None, baseline_status: str) -> AlertDecision:
    reasons: list[str] = []
    changes: list[Change] = []
    level = QUIET
    errored = [name for name, suite in current["suites"].items() if suite["verdict"] == "ERROR"]
    if baseline_status == "unreadable":
        level = FAULT
        reasons.append("the baseline could not be read, so nothing was compared")
    if errored:
        level = FAULT
        reasons.append(f"suite(s) did not run: {', '.join(errored)}")
    if baseline is not None:
        changes = diff(current, baseline)
        if any(change.alerting for change in changes) and RANK[level] < RANK[ALERT]:
            level = ALERT
            reasons.append("a defect is new, grown or expired")
    elif baseline_status == "missing" and RANK[level] < RANK[NOTICE]:
        level = NOTICE
        reasons.append("first run for this env and scope, no baseline to compare with")
    return AlertDecision(level, reasons, changes)


def render(decision: AlertDecision, current: dict) -> str:
    lines = [f"# Data quality {decision.level}: {current['env']} / {current['scope']}", ""]
    lines += [f"- {reason}" for reason in decision.reasons] or ["- checked against the baseline, nothing new"]
    alerting = [change for change in decision.changes if change.alerting]
    if alerting:
        lines += ["", "| Change | Suite | Rule | Detail |", "|---|---|---|---|"]
        lines += [f"| {c.kind} | {c.suite} | {c.rule} | {c.detail} |" for c in alerting]
    return "\n".join(lines) + "\n"


def write_decision(out_dir: Path, decision: AlertDecision, current: dict) -> None:
    Path(out_dir).mkdir(parents=True, exist_ok=True)
    payload = {"checked": True, "level": decision.level, "reasons": decision.reasons, "alerting": [c.__dict__ for c in decision.changes if c.alerting]}
    (Path(out_dir) / "alert.json").write_text(json.dumps(payload, indent=2) + "\n")
    if decision.level != QUIET:
        (Path(out_dir) / "alert.md").write_text(render(decision, current))


def freshness(state_file: Path, max_age_hours: int, now: datetime | None = None) -> AlertDecision:
    state, status = read_state(state_file)
    if state is None:
        return AlertDecision(FAULT, [f"no readable baseline at {Path(state_file).name} ({status}): no run arrived"], [])
    ended = datetime.strptime(state["endedAt"], "%Y-%m-%dT%H:%M:%SZ").replace(tzinfo=timezone.utc)
    age = ((now or datetime.now(timezone.utc)) - ended).total_seconds() / 3600
    if age > max_age_hours:
        return AlertDecision(FAULT, [f"the last run ended {age:.0f}h ago, more than {max_age_hours}h: no run arrived when one was due"], [])
    return AlertDecision(QUIET, [], [])
