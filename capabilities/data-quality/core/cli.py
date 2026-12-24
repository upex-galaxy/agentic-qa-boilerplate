import argparse
import json
import os
import sys
from pathlib import Path

from core.config import CAPABILITY_DIR, ConfigError, load_config, parse_reference_date
from core.contract import validate_record
from core.context import DqContext
from core.engine import alert as alert_gate
from core.engine import audit as audits
from core.engine import ledger as ledger_mod
from core import manifest as manifest_view
from core.engine.diff import diff
from core.engine.record import build_record, build_snapshot, now_iso
from core.engine.report import summary_markdown
from core.engine.runner import UnknownSuite, pick_suites, run_all
from core.engine.selftest import run_selftest
from core.engine.state import push_state, read_state, write_state
from core.engine.verdicts import worst_exit
from core.fixtures import BaselineStore, DqSource, MissingUrl, notifier_for
from project.registry import SUITES

ROOT = CAPABILITY_DIR
DEFAULT_OUT = CAPABILITY_DIR.parents[1] / "node_modules" / ".cache" / "data-quality" / "out"


def rule_fingerprints() -> dict[str, str]:
    return {rule.id: rule.fingerprint for suite in SUITES.values() for rule in suite().built_rules()}


def resolve_baseline(args, snapshot: dict, config) -> Path:
    if getattr(args, "baseline", None):
        return Path(args.baseline)
    return BaselineStore(Path(args.state_dir or config.state_dir)).path(snapshot["env"], snapshot["scope"])


def cmd_run(args, config) -> int:
    env = config.env(args.env)
    reference, fixed = parse_reference_date(args.reference_date)
    ctx = DqContext(config, env, reference, fixed)
    names = tuple(args.suite) if args.suite else config.scope(args.scope)
    suites = pick_suites(SUITES, names)
    entries = ledger_mod.parse_ledger(Path(config.ledger_path).read_text()) if Path(config.ledger_path).exists() else []
    structural = ledger_mod.validate_entries(entries)
    if structural:
        raise ValueError("ledger is invalid: " + "; ".join(structural))
    for warning in ledger_mod.validate_entries(entries, rule_fingerprints()):
        if warning not in structural:
            print(f"ledger warning: {warning}", file=sys.stderr)
    started = now_iso()
    results = run_all(ctx, suites, {entry.rule: entry for entry in entries})
    ended = now_iso()
    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    record = build_record(ctx, args.scope, list(names), results, started, ended)
    (out / "capability-run.json").write_text(json.dumps(record, indent=2) + "\n")
    (out / "snapshot.json").write_text(json.dumps(build_snapshot(ctx, args.scope, results, ended), indent=2, sort_keys=True) + "\n")
    for suite in results:
        print(f"{suite.verdict:<6} {suite.name} ({len(suite.rules)} rules){' - ' + suite.error if suite.error else ''}")
    return worst_exit([suite.verdict for suite in results])


def load_run(run_dir: Path) -> tuple[dict, dict]:
    snapshot, status = read_state(Path(run_dir) / "snapshot.json")
    if snapshot is None:
        raise ValueError(f"no readable snapshot.json in {run_dir} ({status})")
    record = json.loads((Path(run_dir) / "capability-run.json").read_text())
    return record, snapshot


def cmd_diff(args, config) -> int:
    _, snapshot = load_run(Path(args.run_dir))
    baseline, status = read_state(resolve_baseline(args, snapshot, config))
    if baseline is None:
        print(f"no comparison: baseline is {status}")
        return 0
    for change in diff(snapshot, baseline):
        print(f"{change.kind:<12} {change.suite} {change.rule} {change.detail}".rstrip())
    return 0


def decide(args, config):
    record, snapshot = load_run(Path(args.run_dir))
    baseline, status = read_state(resolve_baseline(args, snapshot, config))
    return record, snapshot, alert_gate.decide(snapshot, baseline, status)


def cmd_summary(args, config) -> int:
    record, snapshot, decision = decide(args, config)
    text = summary_markdown(record, snapshot, decision)
    (Path(args.run_dir) / "summary.md").write_text(text)
    print(text)
    return 0


def cmd_alert(args, config) -> int:
    _, snapshot, decision = decide(args, config)
    alert_gate.write_decision(Path(args.run_dir), decision, snapshot)
    notifier_for(config).send(decision.level, alert_gate.render(decision, snapshot))
    print(f"alert gate: {decision.level}" + "".join(f"; {reason}" for reason in decision.reasons))
    return 0


def cmd_freshness(args, config) -> int:
    path = BaselineStore(Path(args.state_dir or config.state_dir)).path(args.env, args.scope)
    decision = alert_gate.freshness(path, args.max_age_hours or config.max_age_hours)
    print(f"freshness: {decision.level}" + "".join(f"; {reason}" for reason in decision.reasons))
    return 0 if decision.level == alert_gate.QUIET else 2


def cmd_state(args, config) -> int:
    if args.action == "write":
        written = write_state(Path(args.run_dir), BaselineStore(Path(args.state_dir or config.state_dir)))
        print("not recorded: the run used a fixed reference date" if written is None else f"recorded {written}")
        return 0
    print(push_state(Path(args.run_dir), args.remote, config.state_branch, config.state_dir, args.allow_local))
    return 0


def cmd_ledger(args, config) -> int:
    problems = ledger_mod.check_ledger(config.ledger_path, rule_fingerprints(), Path(args.base) if args.base else None)
    for problem in problems:
        print(f"ledger: {problem}")
    print("ledger ok" if not problems else f"ledger: {len(problems)} problem(s)")
    return 1 if problems else 0


def cmd_manifest(args, config) -> int:
    if args.check:
        problems = manifest_view.check_manifest(SUITES, ROOT / "manifest.json", ROOT)
        for problem in problems:
            print(f"manifest: {problem}")
        print("manifest ok" if not problems else f"manifest: {len(problems)} problem(s)")
        return 1 if problems else 0
    manifest = manifest_view.build_manifest(SUITES)
    problems = manifest_view.manifest_problems(manifest, ROOT)
    if problems:
        print("\n".join(problems))
        return 1
    (ROOT / "manifest.json").write_text(manifest_view.render(manifest))
    print(f"wrote manifest.json with {len(manifest['rules'])} rules")
    return 0


def cmd_audit(args, config) -> int:
    audit = audits.load_audit(config, args.name)
    source = DqSource.from_env(config.env(args.env))
    print(f"audit {audit.name}: {audit.purpose}")
    print(" | ".join(audit.columns))
    for row in audits.run_audit(config, audit, source):
        print(" | ".join(str(cell) for cell in row))
    return 0


def cmd_plan(args, config) -> int:
    scope = config.scope_for_schedule(args.schedule) if args.schedule else args.scope
    config.scope(scope)
    print(scope)
    return 0


def cmd_selftest(args, config) -> int:
    from core.engine.record import current_commit, engine_version
    from core.engine.selftest import case

    report = run_selftest(config, SUITES, ROOT / "fixtures")
    cases = report.cases
    manifest_problems = manifest_view.check_manifest(SUITES, ROOT / "manifest.json", ROOT)
    ledger_problems = ledger_mod.check_ledger(config.ledger_path, rule_fingerprints())
    cases.append(case("selftest:manifest", not manifest_problems, "a manifest in sync with the rules", "; ".join(manifest_problems)[:200]))
    cases.append(case("selftest:ledger", not ledger_problems, "a valid ledger", "; ".join(ledger_problems)[:200]))
    stamp = now_iso()
    record = {
        "schema": "capability-run/1",
        "capability": "data-quality",
        "engine": "great-expectations",
        "engineVersion": engine_version(),
        "commit": current_commit(),
        "environment": "selftest",
        "profile": "selftest",
        "scope": "fixture data: one good set and one bad fixture per rule",
        "startedAt": stamp,
        "endedAt": stamp,
        "cases": cases,
    }
    problems = validate_record(record)
    if problems:
        raise ValueError("selftest record is invalid: " + "; ".join(problems))
    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    (out / "capability-run.json").write_text(json.dumps(record, indent=2) + "\n")
    failed = [item["message"] for item in cases if item["outcome"] != "passed"]
    for message in failed:
        print(f"selftest: {message}")
    print(f"selftest: {len(cases)} checks, {len(failed)} problem(s)")
    return 1 if failed else 0


def cmd_doctor(args, config) -> int:
    from importlib.metadata import version

    failures = 0
    print(f"python {sys.version.split()[0]}, great-expectations {version('great-expectations')}")
    for name, spec in config.envs.items():
        state = "set" if os.environ.get(spec.url_env) else "not set"
        print(f"env {name}: {spec.url_env} is {state} ({spec.dialect})")
    for label, problems in (
        ("ledger", ledger_mod.check_ledger(config.ledger_path, rule_fingerprints())),
        ("manifest", manifest_view.check_manifest(SUITES, ROOT / "manifest.json", ROOT)),
    ):
        print(f"{label}: {'ok' if not problems else '; '.join(problems)}")
        failures += bool(problems)
    return 1 if failures else 0


def parser() -> argparse.ArgumentParser:
    root = argparse.ArgumentParser(prog="dq")
    root.add_argument("--config")
    sub = root.add_subparsers(dest="command", required=True)

    run = sub.add_parser("run")
    run.set_defaults(handler=cmd_run)
    run.add_argument("--scope", default="full")
    run.add_argument("--env", default="staging")
    run.add_argument("--reference-date")
    run.add_argument("--out", default=str(DEFAULT_OUT))
    run.add_argument("--suite", action="append")
    for name, handler in (("diff", cmd_diff), ("summary", cmd_summary), ("alert", cmd_alert)):
        item = sub.add_parser(name)
        item.set_defaults(handler=handler)
        item.add_argument("--run-dir", default=str(DEFAULT_OUT))
        item.add_argument("--baseline")
        item.add_argument("--state-dir")
    fresh = sub.add_parser("freshness")
    fresh.set_defaults(handler=cmd_freshness)
    fresh.add_argument("--env", required=True)
    fresh.add_argument("--scope", required=True)
    fresh.add_argument("--state-dir")
    fresh.add_argument("--max-age-hours", type=int)
    state = sub.add_parser("state")
    state.set_defaults(handler=cmd_state)
    state.add_argument("action", choices=["write", "push"])
    state.add_argument("--run-dir", default=str(DEFAULT_OUT))
    state.add_argument("--state-dir")
    state.add_argument("--remote", default="origin")
    state.add_argument("--allow-local", action="store_true")
    led = sub.add_parser("ledger")
    led.set_defaults(handler=cmd_ledger)
    led.add_argument("action", choices=["check"])
    led.add_argument("--base")
    man = sub.add_parser("manifest")
    man.set_defaults(handler=cmd_manifest)
    man.add_argument("--check", action="store_true")
    aud = sub.add_parser("audit")
    aud.set_defaults(handler=cmd_audit)
    aud.add_argument("name")
    aud.add_argument("--env", default="staging")
    plan = sub.add_parser("plan")
    plan.set_defaults(handler=cmd_plan)
    plan.add_argument("--schedule")
    plan.add_argument("--scope", default="full")
    st = sub.add_parser("selftest")
    st.set_defaults(handler=cmd_selftest)
    st.add_argument("--out", default=str(DEFAULT_OUT))
    doc = sub.add_parser("doctor")
    doc.set_defaults(handler=cmd_doctor)
    return root


def main(argv: list[str] | None = None) -> int:
    args = parser().parse_args(argv)
    try:
        config = load_config(Path(args.config) if args.config else None)
        return args.handler(args, config)
    except (ConfigError, UnknownSuite, MissingUrl, PermissionError, ValueError) as error:
        print(f"error: {error}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    sys.exit(main())
