from datetime import datetime

from core.actions.dialects.base import Dialect


class Postgres(Dialect):
    name = "postgres"

    def connection_url(self, url: str) -> str:
        for prefix in ("postgresql://", "postgres://"):
            if url.startswith(prefix):
                return "postgresql+psycopg://" + url[len(prefix) :]
        return url

    def add_source(self, gx_context, name: str, url: str):
        return gx_context.data_sources.add_postgres(name, connection_string=self.connection_url(url))

    def timestamp_literal(self, moment: datetime) -> str:
        return f"TIMESTAMP '{moment:%Y-%m-%d %H:%M:%S}'"
