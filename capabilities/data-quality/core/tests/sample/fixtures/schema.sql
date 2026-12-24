CREATE TABLE users (id INTEGER PRIMARY KEY, created_at TEXT);
CREATE TABLE bookings (
  id INTEGER PRIMARY KEY,
  user_id INTEGER,
  start_at TEXT,
  end_at TEXT,
  price_cents INTEGER,
  status TEXT,
  updated_at TEXT
);
