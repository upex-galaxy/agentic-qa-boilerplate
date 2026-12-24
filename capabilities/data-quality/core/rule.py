import hashlib
import json
import re
from dataclasses import dataclass, field
from typing import Any, Callable

from core.context import DqContext

RULE_ID = re.compile(r"^[A-Z][A-Z0-9]*-R\d+$")
IDENT = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*$")
_LINE_COMMENT = re.compile(r"--[^\n]*")
_BLOCK_COMMENT = re.compile(r"/\*.*?\*/", re.DOTALL)
_LITERAL = re.compile(r"'(?:[^']|'')*'")
_QUOTED_NAME = re.compile(r'"(?:[^"]|"")*"|`[^`]*`|\[[^\]]*\]')
_JOIN = re.compile(r"\bJOIN\b", re.IGNORECASE)
_NOT_AN_ALIAS = "where|group|having|order|limit|offset|fetch|window|union|intersect|except|for|on|using|cross|inner|left|right|full|natural|join"
_ALIASED_BATCH = re.compile(rf"\{{batch\}}(?=\s+(?:as\s+)?(?!(?:as|{_NOT_AN_ALIAS})\b)[A-Za-z_\"])", re.IGNORECASE)


@dataclass(frozen=True)
class Grounding:
    source: str
    measured: int | None
    on: str


@dataclass(frozen=True)
class Rule:
    id: str
    kind: str
    protects: str
    grounding: Grounding
    params: dict[str, Any]
    build: Callable[[DqContext], Any]
    supports: tuple[str, ...] = ("postgres", "sqlite")
    table_level: bool = False
    fingerprint: str = field(default="", compare=False)


def normalise_sql(sql: str) -> str:
    text = _BLOCK_COMMENT.sub(" ", _LINE_COMMENT.sub(" ", sql))
    parts = []
    last = 0
    for match in _LITERAL.finditer(text):
        parts.append(_squash(text[last : match.start()]))
        parts.append(match.group(0))
        last = match.end()
    parts.append(_squash(text[last:]))
    return "".join(parts).strip()


def bind_batch_alias(sql: str, columns: tuple[str, ...]) -> str:
    # Without a JOIN, Great Expectations renders {batch} as "(...) AS subselect", so an alias in the query would be a second one.
    bare = _QUOTED_NAME.sub(" ", _LITERAL.sub(" ", _BLOCK_COMMENT.sub(" ", _LINE_COMMENT.sub(" ", sql))))
    if _JOIN.search(bare):
        return sql
    return _ALIASED_BATCH.sub(f"(SELECT {', '.join(columns)} FROM {{batch}})", sql)


def _squash(chunk: str) -> str:
    return " ".join(chunk.lower().split()) if chunk.strip() else (" " if chunk else "")


def fingerprint_of(kind: str, params: dict[str, Any], table: str, population: str) -> str:
    cleaned = {
        key: normalise_sql(value) if isinstance(value, str) and key in ("sql", "population") else value
        for key, value in params.items()
    }
    payload = {"kind": kind, "params": cleaned, "table": table, "population": normalise_sql(population)}
    return "sha256:" + hashlib.sha256(json.dumps(payload, sort_keys=True, default=str).encode()).hexdigest()


def ident(value: str, where: str) -> str:
    if not IDENT.match(value):
        raise ValueError(f"{where}: '{value}' is not a plain identifier")
    return value
