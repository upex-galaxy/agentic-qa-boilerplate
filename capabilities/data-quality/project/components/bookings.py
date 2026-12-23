from core.component_base import DataComponent


class Bookings(DataComponent):
    name = "bookings"
    table = "bookings"
    columns = ("id", "user_id", "start_at", "end_at", "price_cents", "status", "updated_at")
    population = "status <> 'cancelled'"


class Users(DataComponent):
    name = "users"
    table = "users"
    columns = ("id", "created_at")
