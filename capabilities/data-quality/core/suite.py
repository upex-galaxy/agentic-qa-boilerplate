from typing import ClassVar

from core.component_base import DataComponent
from core.rule import Rule


class DataSuite:
    name: ClassVar[str]
    component: ClassVar[type[DataComponent]]

    def rules(self, on: DataComponent) -> list[Rule]:
        raise NotImplementedError

    def built_rules(self) -> list[Rule]:
        component = self.component()
        rules = self.rules(component)
        ids = [rule.id for rule in rules]
        if len(ids) != len(set(ids)):
            raise ValueError(f"suite {self.name}: duplicate rule ids")
        return rules
