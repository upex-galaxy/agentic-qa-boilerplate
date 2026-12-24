from types import SimpleNamespace

import pytest

from core.component_base import DataComponent
from core.engine.runner import run_suite
from core.rule import Grounding, bind_batch_alias
from core.suite import DataSuite

COLUMNS = ("id", "user_id", "start_at", "end_at")
QUERIES = {
    "as": "SELECT b.id FROM {batch} AS b WHERE b.end_at <= b.start_at",
    "no-as": "SELECT b.id FROM {batch} b WHERE b.end_at <= b.start_at",
    "newline": "SELECT b.id\nFROM {batch}\n  as b\nWHERE b.end_at <= b.start_at",
    "quoted": 'SELECT "b".id FROM {batch} AS "b" WHERE "b".end_at <= "b".start_at',
    "quoted-join-word": 'SELECT b.id AS "join" FROM {batch} AS b WHERE b.end_at <= b.start_at',
    "no-alias": "SELECT id FROM {batch} WHERE end_at <= start_at",
    "comma": "SELECT a.id FROM {batch} AS a, {batch} AS b WHERE a.id = b.id AND a.end_at <= b.start_at",
    "join": "SELECT b.id FROM {batch} AS b LEFT JOIN users AS u ON u.id = b.user_id WHERE b.end_at <= b.start_at",
}


def suite_for(sql: str) -> DataSuite:
    class Aliased(DataSuite):
        name = "aliased"
        component = type("C", (DataComponent,), {"name": "c", "table": "bookings", "columns": COLUMNS, "population": "status <> 'cancelled'"})

        def rules(self, on):
            return [on.rows_violating("ALIASED-R1", sql, protects="x", grounding=Grounding("x", 0, "2026-12-24"))]

    return Aliased()


@pytest.mark.parametrize("sql", QUERIES.values(), ids=QUERIES.keys())
def test_an_aliased_batch_runs_on_sqlite(ctx, good_db, mutate, source_for, sql):
    assert run_suite(ctx, source_for(good_db), suite_for(sql), {}).rules[0].status == "PASS"
    broken = mutate("UPDATE bookings SET end_at = start_at WHERE id IN (1, 4);")
    hit = run_suite(ctx, source_for(broken), suite_for(sql), {}).rules[0]
    assert (hit.outcome, hit.count) == ("violation", 1)


@pytest.mark.parametrize("sql", QUERIES.values(), ids=QUERIES.keys())
def test_the_postgres_text_never_has_two_aliases(sql):
    import sqlalchemy as sa
    from great_expectations.expectations.metrics.query_metric_provider import QueryMetricProvider
    from sqlalchemy.dialects import postgresql

    engine = SimpleNamespace(engine=SimpleNamespace(dialect=postgresql.dialect()), dialect_name="postgresql")
    batch = sa.select(sa.column("id")).select_from(sa.table("bookings"))
    text = QueryMetricProvider._get_substituted_batch_subquery_from_query_and_batch_selectable(bind_batch_alias(sql, COLUMNS), batch, engine)
    after = [part.split() for part in text.split("AS subselect")[1:]]
    assert all(not words or words[0].upper() == "WHERE" or words[0].startswith(")") for words in after)


def test_the_alias_fix_does_not_change_the_fingerprint():
    rule = suite_for(QUERIES["as"]).built_rules()[0]
    assert rule.params == {"sql": QUERIES["as"]}
