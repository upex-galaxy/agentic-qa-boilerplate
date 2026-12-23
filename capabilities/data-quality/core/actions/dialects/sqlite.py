from datetime import datetime

from core.actions.dialects.base import Dialect


class Sqlite(Dialect):
    name = "sqlite"

    def add_source(self, gx_context, name: str, url: str):
        return gx_context.data_sources.add_sqlite(name, connection_string=url)

    def timestamp_literal(self, moment: datetime) -> str:
        return f"'{moment:%Y-%m-%d %H:%M:%S}'"
