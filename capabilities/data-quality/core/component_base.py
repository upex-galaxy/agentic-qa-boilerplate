from typing import ClassVar

from core.actions.rules import RuleActions
from core.privacy import refuse_select_star
from core.rule import RULE_ID, Rule, fingerprint_of, ident


class DataComponent(RuleActions):
    name: ClassVar[str]
    table: ClassVar[str]
    columns: ClassVar[tuple[str, ...]]
    population: ClassVar[str] = ""

    def batch_query(self) -> str:
        ident(self.table, f"{self.name}.table")
        for column in self.columns:
            ident(column, f"{self.name}.columns")
        query = f"SELECT {', '.join(self.columns)} FROM {self.table}"
        if self.population.strip():
            query += f" WHERE {self.population.strip()}"
        refuse_select_star(query, f"{self.name}.batch_query")
        return query

    def make_rule(self, **kwargs) -> Rule:
        rule_id = kwargs["id"]
        if not RULE_ID.match(rule_id):
            raise ValueError(f"rule id '{rule_id}' must look like BOOKINGS-R1")
        if not kwargs["protects"].strip():
            raise ValueError(f"{rule_id}: protects (the purpose) is required")
        kwargs["fingerprint"] = fingerprint_of(kwargs["kind"], kwargs["params"], self.table, self.population)
        return Rule(**kwargs)

    def check_columns(self, rule_id: str, *names: str) -> None:
        for name in names:
            if name not in self.columns:
                raise ValueError(f"{rule_id}: column '{name}' is not in {self.name}.columns")
