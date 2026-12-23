import os
import subprocess
from datetime import datetime, timezone

from core.context import DqContext
from core.contract import validate_record
from core.engine import verdicts
from core.engine.runner import SuiteResult

ENGINE = "great-expectations"


def now_iso() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def current_commit() -> str:
    sha = os.environ.get("GITHUB_SHA")
    if sha:
        return sha[:12]
    try:
        out = subprocess.run(["git", "rev-parse", "--short=12", "HEAD"], capture_output=True, text=True, timeout=10)
        return out.stdout.strip() or "local"
    except (OSError, subprocess.SubprocessError):
        return "local"


def engine_version() -> str:
    from importlib.metadata import version

    return version("great-expectations")


def build_record(ctx: DqContext, scope: str, suites: list[str], results: list[SuiteResult], started: str, ended: str) -> dict:
    cases = []
    evaluated = 0
    for suite in results:
        for rule in suite.rules:
            case = {"id": rule.id, "outcome": rule.outcome, "message": rule.message, "durationMs": rule.duration_ms}
            if rule.outcome not in ("passed", "known"):
                case["reason"] = rule.reason or "other"
            if rule.known:
                case["known"] = rule.known
            cases.append(case)
            if rule.outcome in ("passed", "known", "violation"):
                evaluated += 1
    limitations = []
    if ctx.fixed_reference_date:
        limitations.append(f"reference date fixed to {ctx.reference_date.isoformat()}; nothing is recorded as a baseline")
    record = {
        "schema": "capability-run/1",
        "capability": "data-quality",
        "engine": ENGINE,
        "engineVersion": engine_version(),
        "commit": current_commit(),
        "environment": ctx.env.name,
        "profile": scope,
        "scope": f"suites {', '.join(suites)} measured on {ctx.reference_date.isoformat()}",
        "startedAt": started,
        "endedAt": ended,
        "cases": cases,
        "coverage": {"evaluated": evaluated, "total": len(cases), "sampled": False},
        "supports": {"engines": [ENGINE], "testedVersions": [engine_version()]},
        "nativeResults": ["snapshot.json"],
    }
    if limitations:
        record["limitations"] = limitations
    problems = validate_record(record)
    if problems:
        raise ValueError("capability-run record is invalid: " + "; ".join(problems))
    return record


def build_snapshot(ctx: DqContext, scope: str, results: list[SuiteResult], ended: str) -> dict:
    suites = {}
    for suite in results:
        rules = {}
        for rule in suite.rules:
            entry = {"status": rule.status, "count": rule.count, "fingerprint": rule.fingerprint}
            if rule.known:
                entry.update(accepted=rule.accepted, ticket=rule.known["ticket"], expires=rule.known["expires"])
            elif rule.accepted is not None:
                entry["accepted"] = rule.accepted
            rules[rule.id] = entry
        suites[suite.name] = {"verdict": suite.verdict, "rules": rules}
    return {
        "schema": "dq-state/1",
        "env": ctx.env.name,
        "scope": scope,
        "referenceDate": ctx.reference_date.isoformat(),
        "fixedReferenceDate": ctx.fixed_reference_date,
        "commit": current_commit(),
        "endedAt": ended,
        "suites": suites,
    }


def overall_verdict(results: list[SuiteResult]) -> str:
    return max((suite.verdict for suite in results), key=lambda v: verdicts.EXIT_CODES[v], default="PASS")
