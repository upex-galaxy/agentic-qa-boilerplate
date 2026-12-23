OUTCOMES = ("passed", "known", "violation", "tool-error", "incomplete", "unsupported")
REASONS = ("missing-data", "timeout", "cancelled", "not-applicable", "connection", "tool", "other")
TOP_KEYS = frozenset(
    {
        "schema",
        "capability",
        "engine",
        "engineVersion",
        "commit",
        "environment",
        "profile",
        "scope",
        "startedAt",
        "endedAt",
        "cases",
        "coverage",
        "supports",
        "authorisation",
        "nativeResults",
        "limitations",
    }
)
CASE_KEYS = frozenset({"id", "outcome", "message", "reason", "durationMs", "known", "triage"})


def validate_record(record: dict) -> list[str]:
    errors = [f"record: unknown key '{key}'" for key in record if key not in TOP_KEYS]
    if record.get("schema") != "capability-run/1":
        errors.append("schema: must be capability-run/1")
    if record.get("capability") != "data-quality":
        errors.append("capability: must be data-quality")
    for key in ("engine", "engineVersion", "commit", "environment", "profile", "scope", "startedAt", "endedAt"):
        if not isinstance(record.get(key), str) or not record[key]:
            errors.append(f"{key}: required non-empty string")
    seen: set[str] = set()
    for index, case in enumerate(record.get("cases", [])):
        where = f"cases[{index}]"
        errors += [f"{where}: unknown key '{key}'" for key in case if key not in CASE_KEYS]
        if case.get("id") in seen:
            errors.append(f"{where}: duplicate id")
        seen.add(case.get("id"))
        if case.get("outcome") not in OUTCOMES:
            errors.append(f"{where}: outcome is not one of the six")
        if case.get("outcome") not in ("passed", "known") and case.get("reason") not in REASONS:
            errors.append(f"{where}: a case that did not pass needs a reason")
        if len(case.get("message", "")) > 300:
            errors.append(f"{where}: message over 300 characters")
        if case.get("outcome") == "known" and "known" not in case:
            errors.append(f"{where}: known outcome needs the known block")
    return errors
