from core.component_base import DataComponent
from core.rule import Grounding
from core.suite import DataSuite

CHECKED_ON = "2026-12-23"


def grounded(source: str) -> Grounding:
    return Grounding(source=source, measured=0, on=CHECKED_ON)


class Bookings(DataComponent):
    name = "bookings"
    table = "bookings"
    columns = ("id", "user_id", "start_at", "end_at", "price_cents", "status", "updated_at")
    population = "status <> 'cancelled'"


class Users(DataComponent):
    name = "users"
    table = "users"
    columns = ("id", "created_at")


class BookingsSuite(DataSuite):
    name = "bookings"
    component = Bookings

    def rules(self, on: Bookings):
        return [
            on.has_rows("BOOKINGS-R1", at_least=1, protects="reports are not empty", grounding=grounded("example AC SAPPHIRE-1")),
            on.referential_holds(
                "BOOKINGS-R2", child="user_id", parent="users.id", protects="every booking has a guest", grounding=grounded("example AC SAPPHIRE-2")
            ),
            on.rows_violating(
                "BOOKINGS-R3",
                "SELECT id FROM {batch} WHERE end_at <= start_at",
                protects="a stay ends after it starts",
                grounding=grounded("example AC SAPPHIRE-3"),
            ),
            on.not_null("BOOKINGS-R4", "start_at", protects="every stay has a start", grounding=grounded("example AC SAPPHIRE-3")),
            on.between("BOOKINGS-R5", "price_cents", 0, 10_000_000, protects="prices stay in a sane range", grounding=grounded("example AC SAPPHIRE-4")),
            on.unique_pair("BOOKINGS-R6", "user_id", "start_at", protects="no double booking for a guest", grounding=grounded("example AC SAPPHIRE-5")),
            on.fresh_within("BOOKINGS-R7", "updated_at", days=7, protects="the nightly import still runs", grounding=grounded("example AC SAPPHIRE-6")),
        ]


class UsersSuite(DataSuite):
    name = "users"
    component = Users

    def rules(self, on: Users):
        return [
            on.has_rows("USERS-R1", at_least=1, protects="guests exist", grounding=grounded("example AC SAPPHIRE-7")),
            on.not_null("USERS-R2", "created_at", protects="every guest has a creation date", grounding=grounded("example AC SAPPHIRE-7")),
        ]


SUITES: dict[str, type[DataSuite]] = {suite.name: suite for suite in (BookingsSuite, UsersSuite)}
