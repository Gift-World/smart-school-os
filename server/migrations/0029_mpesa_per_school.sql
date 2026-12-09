-- Per-school M-Pesa (Safaricom Daraja) and a checkable payment trail.
--
-- mpesa_settings: each school's own paybill or till. Keys, secret and passkey are encrypted by the
-- API (AES-256-GCM) before they reach the database; only their last 4 characters are kept in clear.
-- The callback token is stored twice: a SHA-256 hash to find the school when Safaricom calls, and an
-- encrypted copy so the API can rebuild the callback URLs it gives Daraja.
-- Schools without settings keep using the platform's MPESA_* environment (or the simulator).
create table if not exists mpesa_settings (
  institution_id uuid primary key references institutions(id) on delete cascade,
  shortcode text check (shortcode is null or shortcode ~ '^[0-9]{5,8}$'),
  shortcode_type text not null default 'paybill' check (shortcode_type in ('paybill','till')),
  -- Till numbers send STK pushes on behalf of a store number (the head office shortcode).
  store_number text check (store_number is null or store_number ~ '^[0-9]{5,8}$'),
  environment text not null default 'sandbox' check (environment in ('sandbox','production')),
  consumer_key_enc text,
  consumer_key_last4 text,
  consumer_secret_enc text,
  consumer_secret_last4 text,
  passkey_enc text,
  passkey_last4 text,
  -- 'admission' = the account number is the learner's admission number (the default);
  -- 'admission_or_name' = also match when the M-Pesa name is exactly one learner's or guardian's name.
  account_rule text not null default 'admission' check (account_rule in ('admission','admission_or_name')),
  reject_unknown_accounts boolean not null default false,
  whole_amounts boolean not null default true,
  callback_token_hash text,
  callback_token_enc text,
  -- Public address the callback URLs were built on (when the server has no APP_URL).
  callback_base text,
  tested_at timestamptz,
  test_ok boolean,
  test_message text,
  registered_at timestamptz,
  registered_by uuid references users(id) on delete set null,
  register_message text,
  updated_by uuid references users(id) on delete set null,
  updated_at timestamptz not null default now()
);
create unique index if not exists mpesa_settings_token_uq on mpesa_settings(callback_token_hash) where callback_token_hash is not null;

-- ───── Payments: 'not_ours' for money a bursar marks as not for this school.
alter table payments drop constraint if exists payments_status_check;
alter table payments add constraint payments_status_check check (status in ('pending','confirmed','failed','unmatched','reversed','not_ours'));
alter table payments drop constraint if exists payments_check;
alter table payments drop constraint if exists payments_student_check;
alter table payments add constraint payments_student_check check (status in ('pending','failed','unmatched','not_ours') or student_id is not null);

-- The trail: what Safaricom sent, how the payment was matched, and who checked it.
alter table payments add column if not exists raw jsonb;
alter table payments add column if not exists trans_time text;
alter table payments add column if not exists match_rule text;
alter table payments add column if not exists match_confidence text;
alter table payments add column if not exists checked_by uuid references users(id) on delete set null;
alter table payments add column if not exists checked_at timestamptz;
alter table payments add column if not exists dismissed_by uuid references users(id) on delete set null;
alter table payments add column if not exists dismissed_at timestamptz;
alter table payments add column if not exists dismiss_reason text;
-- Daily statement check: 'ok', 'amount_mismatch' or 'not_in_statement'.
alter table payments add column if not exists statement_status text;
alter table payments add column if not exists statement_amount numeric(12,2);
alter table payments add column if not exists statement_checked_at timestamptz;
-- Payments that existed before the trail are not flagged as "not yet checked": the column is
-- added with false (existing rows), then new rows default to true.
alter table payments add column if not exists needs_check boolean not null default false;
alter table payments alter column needs_check set default true;
create index if not exists payments_check_idx on payments(institution_id, needs_check, checked_at);

select eduos_protect_tenant_tables();
