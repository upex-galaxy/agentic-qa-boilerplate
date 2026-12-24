from core.rule import Grounding, Rule, bind_batch_alias, ident
from core.privacy import refuse_select_star


class RuleActions:
    def has_rows(self, rule_id: str, *, at_least: int, protects: str, grounding: Grounding) -> Rule:
        import great_expectations.expectations as gxe

        return self.make_rule(
            id=rule_id,
            kind="has_rows",
            protects=protects,
            grounding=grounding,
            params={"at_least": at_least},
            build=lambda ctx: gxe.ExpectTableRowCountToBeBetween(min_value=at_least),
            table_level=True,
        )

    def not_null(self, rule_id: str, column: str, *, protects: str, grounding: Grounding) -> Rule:
        import great_expectations.expectations as gxe

        self.check_columns(rule_id, column)
        return self.make_rule(
            id=rule_id,
            kind="not_null",
            protects=protects,
            grounding=grounding,
            params={"column": column},
            build=lambda ctx: gxe.ExpectColumnValuesToNotBeNull(column=column),
        )

    def between(self, rule_id: str, column: str, minimum: float, maximum: float, *, protects: str, grounding: Grounding) -> Rule:
        import great_expectations.expectations as gxe

        self.check_columns(rule_id, column)
        return self.make_rule(
            id=rule_id,
            kind="between",
            protects=protects,
            grounding=grounding,
            params={"column": column, "min": minimum, "max": maximum},
            build=lambda ctx: gxe.ExpectColumnValuesToBeBetween(column=column, min_value=minimum, max_value=maximum),
        )

    def unique_pair(self, rule_id: str, first: str, second: str, *, protects: str, grounding: Grounding) -> Rule:
        import great_expectations.expectations as gxe

        self.check_columns(rule_id, first, second)
        return self.make_rule(
            id=rule_id,
            kind="unique_pair",
            protects=protects,
            grounding=grounding,
            params={"columns": [first, second]},
            build=lambda ctx: gxe.ExpectCompoundColumnsToBeUnique(column_list=[first, second]),
        )

    def referential_holds(self, rule_id: str, *, child: str, parent: str, protects: str, grounding: Grounding) -> Rule:
        import great_expectations.expectations as gxe

        self.check_columns(rule_id, child)
        table, _, column = parent.partition(".")
        sql = (
            f"SELECT c.{ident(child, rule_id)} FROM {{batch}} AS c "
            f"LEFT JOIN {ident(table, rule_id)} AS p ON c.{child} = p.{ident(column, rule_id)} "
            f"WHERE c.{child} IS NOT NULL AND p.{column} IS NULL"
        )
        return self.make_rule(
            id=rule_id,
            kind="referential_holds",
            protects=protects,
            grounding=grounding,
            params={"child": child, "parent": parent},
            build=lambda ctx: gxe.UnexpectedRowsExpectation(unexpected_rows_query=sql),
        )

    def fresh_within(self, rule_id: str, column: str, *, days: int, protects: str, grounding: Grounding) -> Rule:
        import great_expectations.expectations as gxe

        self.check_columns(rule_id, column)
        ident(column, rule_id)

        def build(ctx):
            literal = ctx.dialect.timestamp_literal(ctx.cutoff(days))
            sql = f"SELECT 1 FROM (SELECT MAX({column}) AS newest FROM {{batch}}) AS t WHERE newest IS NULL OR newest < {literal}"
            return gxe.UnexpectedRowsExpectation(unexpected_rows_query=sql)

        return self.make_rule(
            id=rule_id,
            kind="fresh_within",
            protects=protects,
            grounding=grounding,
            params={"column": column, "days": days},
            build=build,
            table_level=True,
        )

    def rows_violating(
        self,
        rule_id: str,
        sql: str,
        *,
        protects: str,
        grounding: Grounding,
        dialects: tuple[str, ...] = ("postgres", "sqlite"),
    ) -> Rule:
        import great_expectations.expectations as gxe

        if "{batch}" not in sql:
            raise ValueError(f"{rule_id}: the query must read FROM {{batch}} so the population filter applies")
        if not sql.lstrip().lower().startswith("select"):
            raise ValueError(f"{rule_id}: the query must be a SELECT")
        refuse_select_star(sql, rule_id)
        bound = bind_batch_alias(sql, self.columns)
        return self.make_rule(
            id=rule_id,
            kind="rows_violating",
            protects=protects,
            grounding=grounding,
            params={"sql": sql},
            build=lambda ctx: gxe.UnexpectedRowsExpectation(unexpected_rows_query=bound),
            supports=dialects,
        )
