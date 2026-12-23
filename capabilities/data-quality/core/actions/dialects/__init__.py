from core.actions.dialects.base import Dialect
from core.actions.dialects.postgres import Postgres
from core.actions.dialects.sqlite import Sqlite

DIALECTS: dict[str, Dialect] = {"postgres": Postgres(), "sqlite": Sqlite()}


def dialect_for(name: str) -> Dialect:
    if name not in DIALECTS:
        raise ValueError(f"unsupported dialect '{name}'; supported: {', '.join(DIALECTS)}")
    return DIALECTS[name]
