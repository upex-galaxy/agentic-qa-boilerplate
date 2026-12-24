from datetime import datetime
from pathlib import Path
from urllib.parse import unquote, urlsplit

from sqlalchemy.engine import make_url

from core.actions.dialects.base import Dialect


class Sqlite(Dialect):
    name = "sqlite"

    def missing_file(self, url: str) -> bool:
        parsed = make_url(url)
        database = parsed.database or ""
        if database in ("", ":memory:"):
            return False
        if str(parsed.query.get("uri", "")).lower() in ("true", "1", "yes", "on"):
            database = unquote(urlsplit(database).path)
            if parsed.query.get("mode") == "memory" or database in ("", ":memory:"):
                return False
        return not Path(database).exists()

    def add_source(self, gx_context, name: str, url: str):
        return gx_context.data_sources.add_sqlite(name, connection_string=url)

    def timestamp_literal(self, moment: datetime) -> str:
        return f"'{moment:%Y-%m-%d %H:%M:%S}'"
