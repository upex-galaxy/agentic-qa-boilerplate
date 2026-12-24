import pytest

from core.engine.runner import run_suite
from core.tests.conftest import bad_sql
from core.tests.sample.registry import SUITES

ALL_RULES = [(name, rule.id) for name, suite in SUITES.items() for rule in suite().built_rules()]


@pytest.mark.parametrize(("suite_name", "rule_id"), ALL_RULES)
def test_every_rule_passes_on_good_data(ctx, good_db, source_for, suite_name, rule_id):
    result = run_suite(ctx, source_for(good_db), SUITES[suite_name](), {})
    hit = next(item for item in result.rules if item.id == rule_id)
    assert hit.status == "PASS"


@pytest.mark.parametrize(("suite_name", "rule_id"), ALL_RULES)
def test_every_rule_can_fail_on_its_bad_fixture(ctx, mutate, source_for, suite_name, rule_id):
    result = run_suite(ctx, source_for(mutate(bad_sql(rule_id))), SUITES[suite_name](), {})
    hit = next(item for item in result.rules if item.id == rule_id)
    assert hit.outcome == "violation"
    assert hit.count >= 1


def test_population_filter_is_owned_by_the_component(ctx, mutate, source_for):
    sql = "UPDATE bookings SET end_at = '2026-01-01 00:00:00' WHERE status = 'cancelled';"
    result = run_suite(ctx, source_for(mutate(sql)), SUITES["bookings"](), {})
    assert next(item for item in result.rules if item.id == "BOOKINGS-R3").status == "PASS"


def test_a_rule_without_a_purpose_is_refused():
    from core.rule import Grounding
    from core.tests.sample.registry import Bookings

    with pytest.raises(ValueError, match="protects"):
        Bookings().has_rows("BOOKINGS-R9", at_least=1, protects=" ", grounding=Grounding("x", 0, "2026-12-23"))


def test_a_rule_id_must_look_like_an_id():
    from core.rule import Grounding
    from core.tests.sample.registry import Bookings

    with pytest.raises(ValueError, match="rule id"):
        Bookings().has_rows("rule one", at_least=1, protects="x", grounding=Grounding("x", 0, "2026-12-23"))


def test_rows_violating_must_read_from_the_batch():
    from core.rule import Grounding
    from core.tests.sample.registry import Bookings

    with pytest.raises(ValueError, match="batch"):
        Bookings().rows_violating("BOOKINGS-R9", "SELECT id FROM bookings", protects="x", grounding=Grounding("x", 0, "2026-12-23"))


def test_a_rule_on_an_unknown_column_is_refused():
    from core.rule import Grounding
    from core.tests.sample.registry import Bookings

    with pytest.raises(ValueError, match="not in"):
        Bookings().not_null("BOOKINGS-R9", "nope", protects="x", grounding=Grounding("x", 0, "2026-12-23"))


def test_a_rule_the_dialect_does_not_support_is_unsupported_never_passed(ctx, good_db, source_for):
    from core.component_base import DataComponent
    from core.rule import Grounding
    from core.suite import DataSuite

    class OnlyPg(DataSuite):
        name = "onlypg"
        component = type("C", (DataComponent,), {"name": "c", "table": "users", "columns": ("id",)})

        def rules(self, on):
            return [on.rows_violating("ONLYPG-R1", "SELECT id FROM {batch}", protects="x", grounding=Grounding("x", 0, "2026-12-23"), dialects=("postgres",))]

    result = run_suite(ctx, source_for(good_db), OnlyPg(), {})
    assert result.rules[0].outcome == "unsupported"
    assert result.rules[0].reason == "not-applicable"
