import re

RESULT_FORMAT = {"result_format": "SUMMARY", "partial_unexpected_count": 0}

SAFE_RESULT_KEYS = frozenset(
    {
        "observed_value",
        "element_count",
        "unexpected_count",
        "unexpected_percent",
        "missing_count",
        "missing_percent",
        "unexpected_percent_total",
        "unexpected_percent_nonmissing",
    }
)

DEFAULT_PRIVACY_WORDS = (
    "email",
    "phone",
    "name",
    "address",
    "passport",
    "birth",
    "ssn",
    "card",
    "iban",
    "token",
    "password",
    "secret",
)

_STAR = re.compile(r"\bselect\s+(?:distinct\s+)?(?:[\w.]+\.)?\*|,\s*(?:[\w]+\.)?\*\s*(?:from|,)", re.IGNORECASE)
_WORD = re.compile(r"[a-z0-9]+")
MAX_MESSAGE = 300


def allowlist_result(result: dict | None) -> dict[str, float]:
    kept: dict[str, float] = {}
    for key, value in (result or {}).items():
        if key in SAFE_RESULT_KEYS and isinstance(value, (int, float)) and not isinstance(value, bool):
            kept[key] = value
    return kept


def refuse_select_star(sql: str, where: str) -> None:
    if _STAR.search(sql):
        raise ValueError(f"{where}: the query uses SELECT *; name the columns")


def privacy_hits(columns: list[str] | tuple[str, ...], words: tuple[str, ...] | list[str]) -> list[str]:
    banned = {word.lower() for word in words}
    hits = []
    for column in columns:
        tokens = _WORD.findall(column.lower())
        if any(token in banned or any(token.endswith(word) or token.startswith(word) for word in banned) for token in tokens):
            hits.append(column)
    return hits


def refuse_privacy_columns(columns: list[str] | tuple[str, ...], words: tuple[str, ...] | list[str], where: str) -> None:
    hits = privacy_hits(columns, words)
    if hits:
        raise ValueError(f"{where}: column(s) {', '.join(hits)} match the privacy word list")


def short(text: str) -> str:
    one_line = " ".join(text.split())
    return one_line if len(one_line) <= MAX_MESSAGE else one_line[: MAX_MESSAGE - 3] + "..."
