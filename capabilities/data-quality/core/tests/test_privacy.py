import json
import re
from pathlib import Path

import pytest

from core.component_base import DataComponent
from core.config import CAPABILITY_DIR
from core.engine.record import build_record, build_snapshot
from core.engine.report import summary_markdown
from core.engine.runner import run_suite
from core.privacy import RESULT_FORMAT, allowlist_result, privacy_hits, refuse_privacy_columns, refuse_select_star
from core.rule import Grounding
from core.suite import DataSuite
from core.tests.conftest import SAMPLE

CANARY = "CANARY-7731-GUEST"


class LeakyComponent(DataComponent):
    name = "leaky"
    table = "bookings"
    columns = ("id", "status", "start_at", "end_at")


class LeakySuite(DataSuite):
    name = "leaky"
    component = LeakyComponent

    def rules(self, on):
        return [
            on.rows_violating("LEAKY-R1", "SELECT id, status FROM {batch} WHERE end_at <= start_at", protects="canary", grounding=Grounding("test", 1, "2026-12-23")),
            on.not_null("LEAKY-R2", "status", protects="canary", grounding=Grounding("test", 0, "2026-12-23")),
        ]


@pytest.fixture
def leaky_db(mutate):
    return mutate(f"UPDATE bookings SET status = '{CANARY}', end_at = start_at WHERE id = 1; UPDATE bookings SET status = NULL WHERE id = 2;")


def test_gx_default_format_returns_no_row_values(ctx, leaky_db):
    import great_expectations as gx
    import great_expectations.expectations as gxe

    gx_context = ctx.gx()
    source = ctx.dialect.add_source(gx_context, "s", f"sqlite:///{leaky_db}")
    asset = source.add_query_asset("a", query="SELECT id, status, start_at, end_at FROM bookings")
    suite = gx_context.suites.add(gx.ExpectationSuite(name="x"))
    suite.add_expectation(gxe.UnexpectedRowsExpectation(unexpected_rows_query="SELECT id, status FROM {batch} WHERE end_at <= start_at"))
    suite.add_expectation(gxe.ExpectColumnValuesToNotBeNull(column="status"))
    definition = gx_context.validation_definitions.add(gx.ValidationDefinition(name="v", data=asset.add_batch_definition_whole_table("w"), suite=suite))
    raw = json.dumps([str(item.result) for item in definition.run(result_format=RESULT_FORMAT).results])
    assert CANARY not in raw


def test_the_default_format_is_summary_with_zero_samples():
    assert RESULT_FORMAT == {"result_format": "SUMMARY", "partial_unexpected_count": 0}


def test_no_output_file_carries_a_data_value(ctx, leaky_db, source_for, tmp_path):
    result = run_suite(ctx, source_for(leaky_db), LeakySuite(), {})
    assert any(item.count for item in result.rules)
    record = build_record(ctx, "full", ["leaky"], [result], "2026-12-23T03:00:00Z", "2026-12-23T03:00:05Z")
    snap = build_snapshot(ctx, "full", [result], "2026-12-23T03:00:05Z")
    blob = json.dumps(record) + json.dumps(snap) + summary_markdown(record, snap, None)
    assert CANARY not in blob


def test_the_adapter_keeps_counts_only():
    kept = allowlist_result({"unexpected_count": 3, "partial_unexpected_list": ["secret"], "observed_value": "text", "element_count": 9, "unexpected_index_list": [1]})
    assert kept == {"unexpected_count": 3, "element_count": 9}


def test_select_star_is_refused_everywhere_it_appears():
    for sql in ("SELECT * FROM t", "select distinct * from t", "SELECT t.* FROM t", "SELECT id, * FROM t"):
        with pytest.raises(ValueError, match=r"SELECT \*"):
            refuse_select_star(sql, "x")
    refuse_select_star("SELECT id, COUNT(*) AS n FROM t GROUP BY id", "x")


def test_sample_queries_name_their_columns():
    offenders = []
    for path in list(SAMPLE.rglob("*.py")) + list(SAMPLE.rglob("*.sql")):
        for match in re.finditer(r"""(?i)select\s+(?:distinct\s+)?(?:\w+\.)?\*""", path.read_text()):
            offenders.append(f"{path.name}: {match.group(0)}")
    assert offenders == []


def test_the_privacy_word_list_refuses_personal_columns(config):
    assert privacy_hits(["guest_email", "id", "phone_number", "first_name"], config.privacy_words) == ["guest_email", "phone_number", "first_name"]
    with pytest.raises(ValueError, match="privacy"):
        refuse_privacy_columns(["email"], config.privacy_words, "audit")


def test_sample_components_select_no_private_columns(config):
    from core.tests.sample.registry import SUITES

    for suite in SUITES.values():
        assert privacy_hits(list(suite.component.columns), config.privacy_words) == []


def test_error_messages_never_carry_the_database_url(ctx, tmp_path, source_for):
    result = run_suite(ctx, source_for(tmp_path / "secret-folder" / "x.db"), LeakySuite(), {})
    blob = json.dumps([item.message for item in result.rules]) + str(result.error)
    assert "secret-folder" not in blob and "sqlite:" not in blob


def test_the_run_record_is_checked_against_the_c0_keys():
    from core.contract import validate_record

    assert validate_record({"rows": [1]}) != []
    assert any("unknown key" in p for p in validate_record({"schema": "capability-run/1", "capability": "data-quality", "rows": []}))
    assert Path(CAPABILITY_DIR / "core" / "contract.py").exists()
