-- Language preference: English or Kiswahili. Drives the app's words for the signed-in user and
-- the language of SMS and emails sent to them (attendance alerts, fee reminders, receipts,
-- sign-in codes, invitations). Before sign-in the browser remembers the choice instead.
alter table users add column if not exists language text not null default 'en';
alter table users drop constraint if exists users_language_check;
alter table users add constraint users_language_check check (language in ('en', 'sw'));

-- Tenant code reads it to pick the language of a message to a guardian or staff member.
grant select (language) on users to app_user;
