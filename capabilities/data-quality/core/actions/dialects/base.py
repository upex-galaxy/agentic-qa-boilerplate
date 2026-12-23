from datetime import datetime


class Dialect:
    name = ""

    def connection_url(self, url: str) -> str:
        return url

    def add_source(self, gx_context, name: str, url: str):
        raise NotImplementedError

    def timestamp_literal(self, moment: datetime) -> str:
        raise NotImplementedError
