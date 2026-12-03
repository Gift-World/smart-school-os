-- EduOS Finance: fee structures, invoices, payments (cash, bank, cheque, M-Pesa STK and
-- Paybill), reconciliation of unmatched Paybill payments, and expenses.
-- Every table is a tenant table protected by eduos_protect_tenant_tables() at the end.

-- Per-institution document counters (INV-2026-00001, RCT-2026-00001).
create table finance_counters (
  institution_id uuid not null references institutions(id) on delete cascade,
  kind text not null check (kind in ('invoice','receipt')),
  year int not null,
  last int not null default 0,
  primary key (institution_id, kind, year)
);

-- A fee structure applies to one level (or the whole school when level_id is null) for one term.
create table fee_structures (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references institutions(id) on delete cascade,
  academic_period_id uuid not null references academic_periods(id) on delete restrict,
  level_id uuid references levels(id) on delete restrict,
  name text not null,
  due_date date,
  notes text,
  created_by uuid references users(id) on delete set null,
  created_at timestamptz not null default now()
);
create index fee_structures_inst_idx on fee_structures(institution_id, academic_period_id);

create table fee_structure_items (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references institutions(id) on delete cascade,
  fee_structure_id uuid not null references fee_structures(id) on delete cascade,
  name text not null,
  amount numeric(12,2) not null check (amount >= 0),
  sort_order int not null default 0
);
create index fee_structure_items_structure_idx on fee_structure_items(fee_structure_id);

create table invoices (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references institutions(id) on delete cascade,
  student_id uuid not null references students(id) on delete cascade,
  fee_structure_id uuid references fee_structures(id) on delete restrict,
  invoice_no text not null,
  description text not null,
  amount numeric(12,2) not null check (amount >= 0),
  issued_on date not null,
  due_date date,
  status text not null default 'open' check (status in ('open','void')),
  created_by uuid references users(id) on delete set null,
  created_at timestamptz not null default now(),
  unique (institution_id, invoice_no),
  -- One invoice per learner per fee structure: bulk invoicing is idempotent.
  unique (student_id, fee_structure_id)
);
create index invoices_student_idx on invoices(student_id);
create index invoices_inst_idx on invoices(institution_id, issued_on);

create table invoice_lines (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references institutions(id) on delete cascade,
  invoice_id uuid not null references invoices(id) on delete cascade,
  name text not null,
  amount numeric(12,2) not null,
  sort_order int not null default 0
);
create index invoice_lines_invoice_idx on invoice_lines(invoice_id);

-- Payments. Only status = 'confirmed' rows with a student count towards balances.
--   pending   : M-Pesa STK request sent, waiting for the callback
--   confirmed : money received (receipt issued)
--   failed    : STK cancelled / timed out / insufficient funds (failure_reason)
--   unmatched : Paybill payment whose account reference matched no learner
create table payments (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references institutions(id) on delete cascade,
  student_id uuid references students(id) on delete set null,
  method text not null check (method in ('mpesa','bank','cash','cheque')),
  channel text not null default 'manual' check (channel in ('manual','stk','paybill')),
  status text not null check (status in ('pending','confirmed','failed','unmatched')),
  amount numeric(12,2) not null check (amount > 0),
  reference text,
  receipt_no text,
  phone text,
  payer_name text,
  account_ref text,
  checkout_request_id text,
  merchant_request_id text,
  failure_reason text,
  note text,
  paid_at timestamptz,
  recorded_by uuid references users(id) on delete set null,
  matched_by uuid references users(id) on delete set null,
  matched_at timestamptz,
  created_at timestamptz not null default now(),
  check (status in ('pending','failed','unmatched') or student_id is not null)
);
create unique index payments_reference_uq on payments(institution_id, upper(reference)) where reference is not null;
create unique index payments_receipt_uq on payments(institution_id, receipt_no) where receipt_no is not null;
create unique index payments_checkout_uq on payments(checkout_request_id) where checkout_request_id is not null;
create index payments_student_idx on payments(student_id);
create index payments_inst_paid_idx on payments(institution_id, paid_at);

create table expenses (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references institutions(id) on delete cascade,
  category text not null,
  payee text not null,
  amount numeric(12,2) not null check (amount > 0),
  spent_on date not null,
  method text not null default 'bank' check (method in ('mpesa','bank','cash','cheque')),
  reference text,
  note text,
  recorded_by uuid references users(id) on delete set null,
  created_at timestamptz not null default now()
);
create index expenses_inst_idx on expenses(institution_id, spent_on);

select eduos_protect_tenant_tables();
