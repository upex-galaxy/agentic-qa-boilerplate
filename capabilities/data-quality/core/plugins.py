from dataclasses import dataclass
from typing import Protocol


@dataclass(frozen=True)
class Measurement:
    id: str
    count: int
    message: str


class Plugin(Protocol):
    name: str

    def measure(self, source_url: str, dialect: str) -> list[Measurement]: ...
