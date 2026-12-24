from datetime import date

import pytest

from core.engine import ledger
from core.rule import fingerprint_of, normalise_sql
from core.tests.sample.registry import SUITES

GOOD = """
- rule: BOOKINGS-R3
  fingerprint: sha256:abc
  accepted: 12
  ticket: SAPPHIRE-245
  agreed_by: Alex Example
  agreed_on: 2026-12-23
  expires: 2027-03-20
  note: Legacy imports, fix planned
"""


def entries(text=GOOD):
    return ledger.parse_ledger(text)


def test_a_complete_entry_is_valid():
    assert ledger.validate_entries(entries(), {"BOOKINGS-R3": "sha256:abc"}) == []


def test_an_entry_for_a_removed_rule_is_a_problem():
    assert "no rule with this id" in ledger.validate_entries(entries(), {})[0]


def test_a_changed_rule_is_a_problem():
    assert "changed" in ledger.validate_entries(entries(), {"BOOKINGS-R3": "sha256:other"})[0]


@pytest.mark.parametrize("who", ["team", "TBD", "pending", "QA"])
def test_a_placeholder_is_not_a_person(who):
    assert any("agreed_by" in p for p in ledger.validate_entries(entries(GOOD.replace("Alex Example", who))))


def test_acceptance_lasts_ninety_days_at_most():
    assert any("90" in p for p in ledger.validate_entries(entries(GOOD.replace("2027-03-20", "2027-03-24"))))
    assert ledger.validate_entries(entries(GOOD.replace("2027-03-20", "2027-03-23"))) == []


def test_expiry_must_follow_agreement():
    assert any("after agreed_on" in p for p in ledger.validate_entries(entries(GOOD.replace("2027-03-20", "2026-12-23"))))


def test_a_missing_ticket_is_refused_at_parse():
    with pytest.raises(ValueError, match="ticket"):
        entries(GOOD.replace("  ticket: SAPPHIRE-245\n", ""))


def test_an_unknown_key_is_refused():
    with pytest.raises(ValueError, match="unknown key"):
        entries(GOOD + "  mute: true\n")


def test_duplicate_entries_are_a_problem():
    assert any("duplicate" in p for p in ledger.validate_entries(entries() + entries()))


def test_the_accepted_count_cannot_grow_without_a_new_agreement():
    base = entries()
    grown = entries(GOOD.replace("accepted: 12", "accepted: 20"))
    assert ledger.check_no_growth(grown, base)
    renewed = entries(GOOD.replace("accepted: 12", "accepted: 20").replace("agreed_on: 2026-12-23", "agreed_on: 2027-01-05").replace("2027-03-20", "2027-03-30"))
    assert ledger.check_no_growth(renewed, base) == []
    assert ledger.check_no_growth(entries(GOOD.replace("accepted: 12", "accepted: 8")), base) == []


def test_an_empty_ledger_is_valid(config):
    fingerprints = {rule.id: rule.fingerprint for suite in SUITES.values() for rule in suite().built_rules()}
    assert ledger.check_ledger(config.ledger_path, fingerprints) == []


def test_a_cosmetic_edit_keeps_the_fingerprint_and_a_real_one_changes_it():
    base = fingerprint_of("rows_violating", {"sql": "SELECT id FROM {batch} WHERE end_at <= start_at"}, "t", "")
    cosmetic = fingerprint_of("rows_violating", {"sql": "select  id\n FROM {batch}   -- note\n WHERE END_AT <= start_at"}, "t", "")
    real = fingerprint_of("rows_violating", {"sql": "SELECT id FROM {batch} WHERE end_at < start_at"}, "t", "")
    assert base == cosmetic
    assert base != real


def test_string_literals_are_not_normalised():
    assert normalise_sql("SELECT id FROM {batch} WHERE status = 'Open'") != normalise_sql("SELECT id FROM {batch} WHERE status = 'open'")


def test_a_changed_population_changes_the_fingerprint():
    assert fingerprint_of("not_null", {"column": "a"}, "t", "x = 1") != fingerprint_of("not_null", {"column": "a"}, "t", "x = 2")


def test_dates_parse_from_text_too():
    assert entries()[0].agreed_on == date(2026, 12, 23)
