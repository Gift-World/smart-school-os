-- DANGER: deletes ALL EduOS data in this database (the "eduos" schema only; nothing else).
-- Use it to start fresh, then run eduos-schema.sql and the demo-data parts in order.
drop schema if exists "eduos" cascade;
