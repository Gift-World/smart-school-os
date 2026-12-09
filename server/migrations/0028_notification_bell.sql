-- In-app notification bell: everything before this moment counts as read.
alter table users add column if not exists notifications_seen_at timestamptz;
