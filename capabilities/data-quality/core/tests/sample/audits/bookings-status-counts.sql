-- purpose: how many bookings sit in each status, to size a rule before writing it
-- columns: status, total
-- limit: 50
SELECT status, COUNT(id) AS total FROM bookings GROUP BY status
