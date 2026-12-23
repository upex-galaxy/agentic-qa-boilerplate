from core.suite import DataSuite
from project.suites.bookings_suite import BookingsSuite, UsersSuite

SUITES: dict[str, type[DataSuite]] = {suite.name: suite for suite in (BookingsSuite, UsersSuite)}
