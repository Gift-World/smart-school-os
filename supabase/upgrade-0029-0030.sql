-- Owlbrain update: migrations 0029 (per-school M-Pesa and the payment trail) and 0030 (deposit slips).
-- Safe to re-run: runs only once. Keeps all data.
set search_path = "eduos", public;
create table if not exists schema_migrations (name text primary key, applied_at timestamptz not null default now());

do $eduos_0029$
begin
  if not exists (select 1 from schema_migrations where name = '0029_mpesa_per_school.sql') then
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

    perform eduos_protect_tenant_tables();
    insert into schema_migrations (name) values ('0029_mpesa_per_school.sql');
  end if;
end
$eduos_0029$;

create table if not exists schema_migrations (name text primary key, applied_at timestamptz not null default now());

do $eduos_0030$
begin
  if not exists (select 1 from schema_migrations where name = '0030_deposit_slips.sql') then
    -- Deposit slips: a parent (or the bursar at the office) photographs a bank deposit slip, a
    -- bank-app transfer or an M-Pesa message; Owlbrain reads it (AI, optional), checks it and the
    -- bursar confirms it into a payment. Later bank statements confirm the money really arrived.
    -- Also the school's own bank accounts, used to check the account a slip was paid into.
    -- Safe to re-run.

    -- ───── The school's bank accounts (what parents should deposit into)
    create table if not exists school_bank_accounts (
      id uuid primary key default gen_random_uuid(),
      institution_id uuid not null references institutions(id) on delete cascade,
      bank_name text not null check (char_length(bank_name) between 1 and 80),
      branch text check (branch is null or char_length(branch) <= 80),
      account_number text not null check (char_length(account_number) between 3 and 40),
      account_name text check (account_name is null or char_length(account_name) <= 120),
      created_by uuid references users(id) on delete set null,
      created_at timestamptz not null default now()
    );
    create unique index if not exists school_bank_accounts_uq on school_bank_accounts(institution_id, account_number);

    -- ───── Deposit slips
    --   draft      : uploaded and read, not yet sent to the school (parent) / not yet saved (office)
    --   pending    : sent to the school, waiting for the bursar
    --   needs_info : the bursar asked the parent a question (staff_note)
    --   confirmed  : recorded as a payment (payment_id), receipt issued
    --   rejected   : not accepted (staff_note is the reason the parent sees)
    create table if not exists deposit_slips (
      id uuid primary key default gen_random_uuid(),
      institution_id uuid not null references institutions(id) on delete cascade,
      student_id uuid not null references students(id) on delete cascade,
      uploaded_by uuid references users(id) on delete set null,
      source text not null default 'parent' check (source in ('parent', 'office')),
      status text not null default 'draft' check (status in ('draft', 'pending', 'needs_info', 'confirmed', 'rejected')),
      image text not null check (char_length(image) <= 2100000), -- data URL, about 1.5 MB of JPEG at most
      ai_provider text,
      ai_read jsonb,           -- what the reader returned, as validated
      ai_confidence numeric(4,3),
      ai_warnings jsonb not null default '[]',
      bank_name text check (bank_name is null or char_length(bank_name) <= 80),
      branch text check (branch is null or char_length(branch) <= 80),
      deposit_date date,
      amount numeric(12,2),
      currency text check (currency is null or char_length(currency) <= 8),
      slip_no text check (slip_no is null or char_length(slip_no) <= 40),
      account_no text check (account_no is null or char_length(account_no) <= 40),
      account_name text check (account_name is null or char_length(account_name) <= 120),
      depositor_name text check (depositor_name is null or char_length(depositor_name) <= 120),
      narration text check (narration is null or char_length(narration) <= 200),
      parent_note text check (parent_note is null or char_length(parent_note) <= 300),
      staff_note text check (staff_note is null or char_length(staff_note) <= 300),
      flags jsonb not null default '[]',
      payment_id uuid references payments(id) on delete set null,
      decided_by uuid references users(id) on delete set null,
      decided_at timestamptz,
      submitted_at timestamptz,
      seen_in_bank_at timestamptz,
      bank_reference text,
      created_at timestamptz not null default now(),
      updated_at timestamptz not null default now()
    );
    -- A slip / transaction number is used once among live slips.
    create unique index if not exists deposit_slips_no_uq on deposit_slips(institution_id, upper(slip_no))
      where slip_no is not null and status in ('pending', 'needs_info', 'confirmed');
    create index if not exists deposit_slips_status_idx on deposit_slips(institution_id, status, created_at desc);
    create index if not exists deposit_slips_student_idx on deposit_slips(student_id, created_at desc);

    -- ───── Bank statements posted (which dates each import covered), for "confirmed but not seen in bank"
    create table if not exists bank_statement_imports (
      id uuid primary key default gen_random_uuid(),
      institution_id uuid not null references institutions(id) on delete cascade,
      from_date date not null,
      to_date date not null,
      rows int not null default 0,
      imported_by uuid references users(id) on delete set null,
      created_at timestamptz not null default now()
    );
    create index if not exists bank_statement_imports_idx on bank_statement_imports(institution_id, to_date);

    perform eduos_protect_tenant_tables();
    insert into schema_migrations (name) values ('0030_deposit_slips.sql');
  end if;
end
$eduos_0030$;
