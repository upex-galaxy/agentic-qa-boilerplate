from core.engine.alert import AlertDecision


def summary_markdown(record: dict, snapshot: dict, decision: AlertDecision | None) -> str:
    lines = [f"## Data quality: {snapshot['env']} / {snapshot['scope']}", ""]
    lines += [f"Reference date {snapshot['referenceDate']}, commit {record['commit']}, great-expectations {record['engineVersion']}.", ""]
    lines += ["| Suite | Verdict | Rules | Failing rows |", "|---|---|---|---|"]
    for name, suite in snapshot["suites"].items():
        rules = suite["rules"]
        lines.append(f"| {name} | {suite['verdict']} | {len(rules)} | {sum(r['count'] for r in rules.values())} |")
    lines += ["", "| Rule | Status | Rows | Accepted | Ticket |", "|---|---|---|---|---|"]
    for suite in snapshot["suites"].values():
        for rule_id, rule in suite["rules"].items():
            if rule["status"] != "PASS":
                lines.append(f"| {rule_id} | {rule['status']} | {rule['count']} | {rule.get('accepted', '')} | {rule.get('ticket', '')} |")
    if decision is not None:
        lines += ["", f"Alert gate: **{decision.level}**"]
        lines += [f"- {reason}" for reason in decision.reasons]
    return "\n".join(lines) + "\n"
