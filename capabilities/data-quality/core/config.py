from dataclasses import dataclass, field
from datetime import date, datetime, timezone
from pathlib import Path

import yaml

from core.privacy import DEFAULT_PRIVACY_WORDS

CAPABILITY_DIR = Path(__file__).resolve().parents[1]
DEFAULT_CONFIG = CAPABILITY_DIR / "project" / "dq.config.yaml"
SUPPORTED_DIALECTS = ("postgres", "sqlite")


class ConfigError(ValueError):
    pass


@dataclass(frozen=True)
class EnvSpec:
    name: str
    url_env: str
    dialect: str


@dataclass(frozen=True)
class Config:
    project: str
    envs: dict[str, EnvSpec]
    scopes: dict[str, tuple[str, ...]]
    schedules: dict[str, str]
    privacy_words: tuple[str, ...]
    notifier: str
    state_branch: str
    state_dir: str
    max_age_hours: int
    ledger_path: Path
    audits_dir: Path
    extra: dict = field(default_factory=dict)

    def env(self, name: str) -> EnvSpec:
        if name not in self.envs:
            raise ConfigError(f"unknown env '{name}'; known envs: {', '.join(sorted(self.envs))}")
        return self.envs[name]

    def scope(self, name: str) -> tuple[str, ...]:
        if name not in self.scopes:
            raise ConfigError(f"unknown scope '{name}'; known scopes: {', '.join(sorted(self.scopes))}")
        return self.scopes[name]

    def scope_for_schedule(self, schedule: str) -> str:
        if schedule not in self.schedules:
            known = ", ".join(f"'{cron}'" for cron in self.schedules)
            raise ConfigError(f"schedule '{schedule}' maps to no scope; known schedules: {known}")
        return self.schedules[schedule]


def parse_reference_date(value: str | None) -> tuple[date, bool]:
    if value in (None, "", "today"):
        return datetime.now(timezone.utc).date(), False
    try:
        return date.fromisoformat(value), True
    except ValueError as error:
        raise ConfigError(f"reference date '{value}' is not YYYY-MM-DD") from error


def load_config(path: Path | None = None) -> Config:
    source = Path(path) if path else DEFAULT_CONFIG
    raw = yaml.safe_load(source.read_text()) or {}
    base = source.parent
    envs = {}
    for name, spec in (raw.get("envs") or {}).items():
        dialect = spec.get("dialect")
        if dialect not in SUPPORTED_DIALECTS:
            raise ConfigError(f"env '{name}': dialect must be one of {', '.join(SUPPORTED_DIALECTS)}")
        url_env = spec.get("url_env") or ""
        if "://" in url_env or not url_env.replace("_", "").isalnum():
            raise ConfigError(f"env '{name}': url_env must be a variable name, never a URL or value")
        envs[name] = EnvSpec(name, url_env, dialect)
    scopes = {name: tuple(spec["suites"]) for name, spec in (raw.get("scopes") or {}).items()}
    if not scopes:
        raise ConfigError("config declares no scopes")
    state = raw.get("state") or {}
    return Config(
        project=raw.get("project", "project"),
        envs=envs,
        scopes=scopes,
        schedules=dict(raw.get("schedules") or {}),
        privacy_words=tuple((raw.get("privacy") or {}).get("words") or DEFAULT_PRIVACY_WORDS),
        notifier=(raw.get("notifier") or {}).get("provider", "none"),
        state_branch=state.get("branch", "dq-state"),
        state_dir=state.get("dir", "state"),
        max_age_hours=int(state.get("max_age_hours", 30)),
        ledger_path=base / raw.get("ledger", "ledger/known-defects.yaml"),
        audits_dir=base / raw.get("audits", "audits"),
    )
