import csv
import shutil
import sqlite3
import tempfile
from dataclasses import dataclass
from datetime import date
from pathlib import Path

from core.config import CAPABILITY_DIR, Config
from core.context import DqContext
from core.engine.runner import run_suite
from core.fixtures import DqSource
from core.rule import ident
from core.suite import DataSuite

FIXTURES = CAPABILITY_DIR / "fixtures"
SELFTEST_DATE = date(2026, 12, 1)


@dataclass
class SelftestReport:
    cases: list[dict]

    @property
    def problems(self) -> list[str]:
        return [case["message"] for case in self.cases if case["outcome"] != "passed"]

    @property
    def checked(self) -> int:
        return len(self.cases)


def case(case_id: str, ok: bool, expected: str, got: str = "") -> dict:
    if ok:
        return {"id": case_id, "outcome": "passed", "message": f"{case_id}: {expected}"}
    return {"id": case_id, "outcome": "violation", "reason": "other", "message": f"{case_id}: expected {expected}{', got ' + got if got else ''}"}


def fixture_tables(registry: dict[str, type[DataSuite]], fixtures: Path) -> list[str]:
    checked = list(dict.fromkeys(suite.component.table for suite in registry.values()))
    missing = [table for table in checked if not (fixtures / "good" / f"{table}.csv").exists()]
    if missing:
        raise ValueError(f"no good fixture for table(s) {', '.join(missing)}; add fixtures/good/<table>.csv")
    parents = sorted(path.stem for path in (fixtures / "good").glob("*.csv") if path.stem not in checked)
    return [ident(table, "fixtures/good") for table in checked + parents]


def build_good_db(target: Path, registry: dict[str, type[DataSuite]], fixtures: Path = FIXTURES) -> None:
    tables = fixture_tables(registry, fixtures)
    connection = sqlite3.connect(target)
    try:
        connection.executescript((fixtures / "schema.sql").read_text())
        for table in tables:
            with open(fixtures / "good" / f"{table}.csv", newline="") as handle:
                rows = list(csv.reader(handle))
            if not rows:
                raise ValueError(f"fixtures/good/{table}.csv is empty; it needs at least a header row")
            marks = ",".join("?" * len(rows[0]))
            connection.executemany(f"INSERT INTO {table} VALUES ({marks})", [[None if cell == "" else cell for cell in row] for row in rows[1:]])
        connection.commit()
    finally:
        connection.close()


def selftest_context(config: Config) -> DqContext:
    return DqContext(config, config.env("selftest"), SELFTEST_DATE, True)


def run_selftest(config: Config, registry: dict[str, type[DataSuite]], fixtures: Path = FIXTURES) -> SelftestReport:
    cases: list[dict] = []
    ctx = selftest_context(config)
    scratch = Path(tempfile.mkdtemp(prefix="dq-selftest-"))
    try:
        good = scratch / "good.db"
        build_good_db(good, registry, fixtures)
        for suite_cls in registry.values():
            result = run_suite(ctx, DqSource(ctx.env, f"sqlite:///{good}"), suite_cls(), {})
            for rule in result.rules:
                cases.append(case(f"selftest:{rule.id}:good", rule.status == "PASS", "PASS on the good fixture", rule.status))
        for suite_cls in registry.values():
            for rule in suite_cls().built_rules():
                mutation = fixtures / "bad" / f"{rule.id}.sql"
                case_id = f"selftest:{rule.id}:bad"
                if not mutation.exists():
                    cases.append(case(case_id, False, f"a fixtures/bad/{rule.id}.sql that proves the rule can fail"))
                    continue
                bad = scratch / f"{rule.id}.db"
                shutil.copy(good, bad)
                connection = sqlite3.connect(bad)
                connection.executescript(mutation.read_text())
                connection.commit()
                connection.close()
                outcome = run_suite(ctx, DqSource(ctx.env, f"sqlite:///{bad}"), suite_cls(), {})
                hit = next(item for item in outcome.rules if item.id == rule.id)
                cases.append(case(case_id, hit.outcome == "violation", "a violation on the bad fixture", hit.status))
        dead = run_suite(ctx, DqSource(ctx.env, f"sqlite:///{scratch / 'missing' / 'none.db'}"), next(iter(registry.values()))(), {})
        dead_ok = dead.verdict == "ERROR" and all(item.outcome == "tool-error" for item in dead.rules)
        cases.append(case("selftest:dead-connection", dead_ok, "tool-error for every rule on a dead connection", dead.verdict))
    finally:
        shutil.rmtree(scratch, ignore_errors=True)
    return SelftestReport(cases)
