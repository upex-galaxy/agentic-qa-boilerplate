import shutil
import sqlite3
from datetime import date

import pytest

from core.config import load_config
from core.context import DqContext
from core.engine.selftest import FIXTURES, build_good_db
from core.fixtures import DqSource


@pytest.fixture(scope="session")
def config():
    return load_config()


@pytest.fixture(scope="session")
def ctx(config):
    return DqContext(config, config.env("selftest"), date(2026, 12, 1), True)


@pytest.fixture(scope="session")
def good_db(tmp_path_factory):
    path = tmp_path_factory.mktemp("dq") / "good.db"
    build_good_db(path)
    return path


@pytest.fixture
def mutate(good_db, tmp_path):
    def make(sql: str):
        target = tmp_path / "mutated.db"
        shutil.copy(good_db, target)
        connection = sqlite3.connect(target)
        connection.executescript(sql)
        connection.commit()
        connection.close()
        return target

    return make


@pytest.fixture
def source_for(ctx):
    def make(path):
        return DqSource(ctx.env, f"sqlite:///{path}")

    return make


def bad_sql(rule_id: str) -> str:
    return (FIXTURES / "bad" / f"{rule_id}.sql").read_text()
