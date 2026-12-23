import time
from dataclasses import dataclass, field
from datetime import date

from core.component_base import DataComponent
from core.context import DqContext
from core.engine import verdicts
from core.engine.ledger import LedgerEntry
from core.fixtures import DqSource, MissingUrl
from core.privacy import RESULT_FORMAT, allowlist_result, short
from core.rule import Rule
from core.suite import DataSuite

CONNECTION_MARKERS = ("could not connect", "connection", "unable to open database", "timeout expired", "no such host", "refused")


@dataclass
class RuleResult:
    id: str
    outcome: str
    status: str
    count: int
    fingerprint: str
    message: str
    reason: str | None = None
    duration_ms: int = 0
    known: dict | None = None
    accepted: int | None = None


@dataclass
class SuiteResult:
    name: str
    verdict: str
    rules: list[RuleResult] = field(default_factory=list)
    error: str | None = None


class UnknownSuite(ValueError):
    pass


def classify_error(error: BaseException) -> str:
    chain = []
    current: BaseException | None = error
    while current is not None and len(chain) < 6:
        chain.append(f"{type(current).__name__} {current}".lower())
        current = current.__cause__ or current.__context__
    blob = " ".join(chain)
    return "connection" if any(marker in blob for marker in CONNECTION_MARKERS) or "operationalerror" in blob else "tool"


def failure_count(result: dict) -> int:
    safe = allowlist_result(result)
    if "unexpected_count" in safe:
        return int(safe["unexpected_count"])
    if "observed_value" in safe:
        return int(safe["observed_value"])
    return 1


def rule_failure_count(rule: Rule, result: dict) -> int:
    return 1 if rule.table_level else failure_count(result)


def errored_rules(rules: list[Rule], reason: str, kind: str) -> list[RuleResult]:
    return [
        RuleResult(rule.id, "tool-error", verdicts.ERROR, 0, rule.fingerprint, f"{rule.id}: could not run ({kind})", reason)
        for rule in rules
    ]


def message_for(rule: Rule, judgement: verdicts.Judgement) -> str:
    base = f"{rule.id}: {judgement.status} {judgement.count} row(s)" if judgement.count else f"{rule.id}: {judgement.status}"
    if judgement.entry and judgement.status in (verdicts.KNOWN, verdicts.GROWN, verdicts.EXPIRED):
        base += f", accepted {judgement.entry.accepted} under {judgement.entry.ticket}"
    if judgement.status == verdicts.RETRIAGED:
        base += ", the rule changed since it was accepted"
    if judgement.status == verdicts.STALE:
        base += ", passes now; remove the ledger entry"
    return short(base)


def run_suite(ctx: DqContext, source: DqSource | None, suite: DataSuite, ledger: dict[str, LedgerEntry]) -> SuiteResult:
    rules = suite.built_rules()
    runnable = [rule for rule in rules if ctx.env.dialect in rule.supports]
    results: list[RuleResult] = [
        RuleResult(rule.id, "unsupported", "UNSUPPORTED", 0, rule.fingerprint, f"{rule.id}: not supported on {ctx.env.dialect}", "not-applicable")
        for rule in rules
        if rule not in runnable
    ]
    if source is None:
        results += errored_rules(runnable, "connection", "no database url")
        return SuiteResult(suite.name, verdicts.ERROR, order(rules, results), "no database url")
    started = time.monotonic()
    try:
        source.ping()
        outcomes = validate(ctx, source, suite, runnable)
    except Exception as error:
        kind = classify_error(error)
        results += errored_rules(runnable, kind, kind)
        return SuiteResult(suite.name, verdicts.ERROR, order(rules, results), f"{type(error).__name__}")
    elapsed = int((time.monotonic() - started) * 1000)
    errored = False
    for rule in runnable:
        raw = outcomes.get(rule.id)
        if raw is None or raw["error"]:
            errored = True
            results += errored_rules([rule], "tool", "tool")
            continue
        count = 0 if raw["success"] else rule_failure_count(rule, raw["result"])
        entry = ledger.get(rule.id)
        judgement = verdicts.judge(count, rule.fingerprint, entry, ctx.reference_date)
        known = None
        if judgement.outcome == "known" and entry:
            known = {"ticket": entry.ticket, "accepted": entry.accepted, "expires": entry.expires.isoformat()}
        results.append(
            RuleResult(
                rule.id,
                judgement.outcome,
                judgement.status,
                count,
                rule.fingerprint,
                message_for(rule, judgement),
                None if judgement.outcome in ("passed", "known") else "other",
                elapsed // max(len(runnable), 1),
                known,
                entry.accepted if entry else None,
            )
        )
    ordered = order(rules, results)
    statuses = [item.status for item in ordered if item.status not in (verdicts.ERROR, "UNSUPPORTED")]
    return SuiteResult(suite.name, verdicts.suite_verdict(statuses, errored), ordered)


def order(rules: list[Rule], results: list[RuleResult]) -> list[RuleResult]:
    position = {rule.id: index for index, rule in enumerate(rules)}
    return sorted(results, key=lambda item: position[item.id])


def validate(ctx: DqContext, source: DqSource, suite: DataSuite, rules: list[Rule]) -> dict[str, dict]:
    import great_expectations as gx

    component: DataComponent = suite.component()
    gx_context = ctx.gx()
    data_source = ctx.dialect.add_source(gx_context, f"{suite.name}_source", source.url)
    asset = data_source.add_query_asset(f"{suite.name}_asset", query=component.batch_query())
    batch = asset.add_batch_definition_whole_table("whole")
    expectation_suite = gx_context.suites.add(gx.ExpectationSuite(name=f"{suite.name}_suite"))
    for rule in rules:
        expectation = rule.build(ctx)
        expectation.meta = {"rule_id": rule.id}
        expectation_suite.add_expectation(expectation)
    definition = gx_context.validation_definitions.add(
        gx.ValidationDefinition(name=f"{suite.name}_validation", data=batch, suite=expectation_suite)
    )
    validation = definition.run(result_format=RESULT_FORMAT)
    found: dict[str, dict] = {}
    for item in validation.results:
        rule_id = (item.expectation_config.meta or {}).get("rule_id")
        info = item.exception_info or {}
        raised = any(entry.get("raised_exception") for entry in info.values()) if info and isinstance(next(iter(info.values()), None), dict) else bool(info.get("raised_exception"))
        found[rule_id] = {"success": bool(item.success), "result": allowlist_result(item.result), "error": raised}
    return found


def pick_suites(registry: dict[str, type[DataSuite]], names: tuple[str, ...]) -> list[DataSuite]:
    unknown = [name for name in names if name not in registry]
    if unknown:
        raise UnknownSuite(f"unknown suite '{unknown[0]}'; real suites: {', '.join(sorted(registry))}")
    return [registry[name]() for name in names]


def run_all(ctx: DqContext, suites: list[DataSuite], ledger: dict[str, LedgerEntry]) -> list[SuiteResult]:
    try:
        source: DqSource | None = DqSource.from_env(ctx.env)
    except MissingUrl:
        source = None
    return [run_suite(ctx, source, suite, ledger) for suite in suites]
