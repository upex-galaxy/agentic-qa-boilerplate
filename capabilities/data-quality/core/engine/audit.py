import re
from dataclasses import dataclass
from pathlib import Path

from sqlalchemy import create_engine, text

from core.actions.dialects import dialect_for
from core.config import Config
from core.fixtures import DqSource
from core.privacy import refuse_privacy_columns, refuse_select_star

NAME = re.compile(r"^[a-z][a-z0-9-]{1,40}$")
BLOCKED = re.compile(r"\b(insert|update|delete|drop|alter|create|truncate|grant|revoke|merge|copy|call|execute|pragma|attach)\b", re.IGNORECASE)
HEADER = re.compile(r"^--\s*(purpose|columns|limit):\s*(.+)$", re.IGNORECASE | re.MULTILINE)
MAX_LIMIT = 500


@dataclass(frozen=True)
class Audit:
    name: str
    purpose: str
    columns: list[str]
    limit: int
    sql: str


def load_audit(config: Config, name: str) -> Audit:
    if not NAME.match(name):
        raise ValueError(f"audit name '{name}' must be lowercase words joined by hyphens")
    path = Path(config.audits_dir) / f"{name}.sql"
    if not path.exists():
        known = sorted(item.stem for item in Path(config.audits_dir).glob("*.sql"))
        raise ValueError(f"unknown audit '{name}'; real audits: {', '.join(known) or 'none'}")
    raw = path.read_text()
    header = {key.lower(): value.strip() for key, value in HEADER.findall(raw)}
    for key in ("purpose", "columns", "limit"):
        if key not in header:
            raise ValueError(f"{name}: the header needs '-- {key}:'")
    columns = [column.strip() for column in header["columns"].split(",") if column.strip()]
    limit = int(header["limit"])
    if limit < 1 or limit > MAX_LIMIT:
        raise ValueError(f"{name}: limit must be between 1 and {MAX_LIMIT}")
    body = "\n".join(line for line in raw.splitlines() if not line.strip().startswith("--")).strip().rstrip(";")
    if ";" in body:
        raise ValueError(f"{name}: one statement only")
    if not body.lower().startswith("select"):
        raise ValueError(f"{name}: an audit is a single SELECT")
    if BLOCKED.search(body):
        raise ValueError(f"{name}: the query contains a statement that is not read-only")
    refuse_select_star(body, name)
    refuse_privacy_columns(columns, config.privacy_words, name)
    return Audit(name, header["purpose"], columns, limit, body)


def run_audit(config: Config, audit: Audit, source: DqSource) -> list[tuple]:
    engine = create_engine(dialect_for(source.env.dialect).connection_url(source.url))
    try:
        with engine.connect() as connection:
            result = connection.execute(text(f"SELECT * FROM ({audit.sql}) AS audited LIMIT {audit.limit}"))
            keys = list(result.keys())
            if keys != audit.columns:
                raise ValueError(f"{audit.name}: the query returns {keys}, the header declares {audit.columns}")
            return [tuple(row) for row in result.fetchall()]
    finally:
        engine.dispose()
