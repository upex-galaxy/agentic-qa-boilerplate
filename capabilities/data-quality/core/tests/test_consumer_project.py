import re

import pytest

from core.component_base import DataComponent
from core.config import CAPABILITY_DIR
from core.engine.selftest import build_good_db, run_selftest
from core.rule import Grounding
from core.suite import DataSuite


class Invoices(DataComponent):
    name = "invoices"
    table = "invoices"
    columns = ("id", "customer_id", "total_cents")


class InvoicesSuite(DataSuite):
    name = "invoices"
    component = Invoices

    def rules(self, on):
        grounding = Grounding("test", 0, "2026-12-24")
        return [
            on.referential_holds("INVOICES-R1", child="customer_id", parent="customers.id", protects="every invoice has a customer", grounding=grounding),
            on.rows_violating("INVOICES-R2", "SELECT i.id FROM {batch} AS i WHERE i.total_cents < 0", protects="no negative totals", grounding=grounding),
        ]


REGISTRY = {"invoices": InvoicesSuite}


@pytest.fixture
def fixtures(tmp_path):
    root = tmp_path / "fixtures"
    (root / "good").mkdir(parents=True)
    (root / "bad").mkdir()
    (root / "schema.sql").write_text("CREATE TABLE customers (id INTEGER); CREATE TABLE invoices (id INTEGER, customer_id INTEGER, total_cents INTEGER);")
    (root / "good" / "customers.csv").write_text("id\n1\n")
    (root / "good" / "invoices.csv").write_text("id,customer_id,total_cents\n1,1,500\n")
    (root / "bad" / "INVOICES-R1.sql").write_text("UPDATE invoices SET customer_id = 9;")
    (root / "bad" / "INVOICES-R2.sql").write_text("UPDATE invoices SET total_cents = -1;")
    return root


def test_the_selftest_reads_its_tables_from_the_project(config, fixtures):
    report = run_selftest(config, REGISTRY, fixtures)
    assert report.problems == []
    assert report.checked == 5


def test_a_table_without_a_good_fixture_is_named(tmp_path, fixtures):
    (fixtures / "good" / "invoices.csv").unlink()
    with pytest.raises(ValueError, match="invoices"):
        build_good_db(tmp_path / "x.db", REGISTRY, fixtures)


def test_an_empty_good_fixture_is_named(tmp_path, fixtures):
    (fixtures / "good" / "customers.csv").write_text("")
    with pytest.raises(ValueError, match="customers.csv is empty"):
        build_good_db(tmp_path / "x.db", REGISTRY, fixtures)


def test_engine_tests_never_read_the_project_folder():
    reads_project = re.compile(r"^\s*(?:from|import) project\b", re.MULTILINE)
    offenders = [path.name for path in (CAPABILITY_DIR / "core" / "tests").rglob("*.py") if reads_project.search(path.read_text())]
    assert offenders == []
