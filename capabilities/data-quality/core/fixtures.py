import json
import os
from dataclasses import dataclass
from pathlib import Path

from sqlalchemy import Engine, create_engine, text

from core.config import Config, EnvSpec


class MissingUrl(RuntimeError):
    pass


class MissingDatabase(ValueError):
    pass


@dataclass(frozen=True)
class DqSource:
    env: EnvSpec
    url: str

    @classmethod
    def from_env(cls, env: EnvSpec) -> "DqSource":
        value = os.environ.get(env.url_env, "")
        if not value:
            raise MissingUrl(f"{env.url_env} is not set; export it in the shell or the secret manager")
        return cls(env, value)

    def engine(self) -> Engine:
        from core.actions.dialects import dialect_for

        dialect = dialect_for(self.env.dialect)
        # SQLite creates a missing file on connect, and an empty database would pass the ping.
        if dialect.missing_file(self.url):
            raise MissingDatabase(f"unable to open database file: the {self.env.dialect} file {self.env.url_env} names does not exist")
        return create_engine(dialect.connection_url(self.url))

    def ping(self) -> None:
        engine = self.engine()
        try:
            with engine.connect() as connection:
                connection.execute(text("SELECT 1"))
        finally:
            engine.dispose()


class BaselineStore:
    def __init__(self, root: Path):
        self.root = Path(root)

    def path(self, env: str, scope: str) -> Path:
        return self.root / f"{env}-{scope}.json"

    def read(self, env: str, scope: str) -> dict | None:
        target = self.path(env, scope)
        if not target.exists():
            return None
        return json.loads(target.read_text())

    def write(self, env: str, scope: str, state: dict) -> Path:
        target = self.path(env, scope)
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(json.dumps(state, indent=2, sort_keys=True) + "\n")
        return target


class Notifier:
    def send(self, level: str, text: str) -> None:
        raise NotImplementedError


class NullNotifier(Notifier):
    def send(self, level: str, text: str) -> None:
        return None


def notifier_for(config: Config) -> Notifier:
    if config.notifier == "none":
        return NullNotifier()
    raise ValueError(f"notifier '{config.notifier}' has no sender in this boilerplate yet; use 'none' and read alert.md")
