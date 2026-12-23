import os

os.environ["GX_ANALYTICS_ENABLED"] = "False"

from dataclasses import dataclass
from datetime import date, datetime, time, timedelta, timezone

from core.actions.dialects import Dialect, dialect_for
from core.config import Config, EnvSpec


@dataclass(frozen=True)
class DqContext:
    config: Config
    env: EnvSpec
    reference_date: date
    fixed_reference_date: bool

    @property
    def dialect(self) -> Dialect:
        return dialect_for(self.env.dialect)

    def reference_moment(self) -> datetime:
        return datetime.combine(self.reference_date, time.min, tzinfo=timezone.utc).replace(tzinfo=None)

    def cutoff(self, days: int) -> datetime:
        return self.reference_moment() - timedelta(days=days)

    def gx(self):
        import great_expectations as gx

        from great_expectations.data_context.types.base import ProgressBarsConfig

        context = gx.get_context(mode="ephemeral")
        context.variables.progress_bars = ProgressBarsConfig(globally=False, metric_calculations=False)
        return context
