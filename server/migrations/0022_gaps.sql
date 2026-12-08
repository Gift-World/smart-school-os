-- Product gaps: payment reversals and refunds (finance), EduOS subscription invoices and
-- M-Pesa payments (platform billing).

-- ───── Finance: reversals
-- A reversed payment keeps its row (status 'reversed'), so statements show the payment and,
-- separately, the reversal entry. Every balance that counts only 'confirmed' payments updates.
alter table payments drop constraint if exists payments_status_check;
alter table payments add constraint payments_status_check check (status in ('pending','confirmed','failed','unmatched','reversed'));
-- A reversed payment's reference may be recorded again (re-presented cheque, reassigned payment).
drop index if exists payments_reference_uq;
create unique index payments_reference_uq on payments(institution_id, upper(reference)) where reference is not null and status <> 'reversed';

alter table finance_counters drop constraint if exists finance_counters_kind_check;
alter table finance_counters add constraint finance_counters_kind_check check (kind in ('invoice','receipt','reversal','refund'));

-- Per-school finance settings. A second approver is optional.
create table finance_settings (
  institution_id uuid primary key references institutions(id) on delete cascade,
  reversal_needs_approval boolean not null default false,
  updated_by uuid references users(id) on delete set null,
  updated_at timestamptz not null default now()
);

create table payment_reversals (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references institutions(id) on delete cascade,
  payment_id uuid not null references payments(id) on delete cascade,
  reversal_no text,
  reason_code text not null check (reason_code in ('bounced_cheque','wrong_learner','duplicate','data_entry','other')),
  reason text not null check (char_length(reason) between 3 and 500),
  status text not null default 'pending' check (status in ('pending','approved','rejected')),
  reassign_to_student_id uuid references students(id) on delete set null,
  new_payment_id uuid references payments(id) on delete set null,
  requested_by uuid references users(id) on delete set null,
  requested_at timestamptz not null default now(),
  decided_by uuid references users(id) on delete set null,
  decided_at timestamptz,
  decision_note text,
  unique (institution_id, reversal_no)
);
-- At most one live (pending or approved) reversal per payment.
create unique index payment_reversals_live_uq on payment_reversals(payment_id) where status <> 'rejected';
create index payment_reversals_inst_idx on payment_reversals(institution_id, status);

-- Refund of a learner's credit balance: money going out of the school.
create table finance_refunds (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references institutions(id) on delete cascade,
  student_id uuid not null references students(id) on delete cascade,
  refund_no text not null,
  amount numeric(12,2) not null check (amount > 0),
  method text not null check (method in ('mpesa','bank','cash','cheque')),
  reference text,
  paid_to text,
  reason text not null check (char_length(reason) between 3 and 500),
  refunded_at timestamptz not null default now(),
  recorded_by uuid references users(id) on delete set null,
  created_at timestamptz not null default now(),
  unique (institution_id, refund_no)
);
create index finance_refunds_student_idx on finance_refunds(student_id);

-- ───── Platform billing: EduOS subscription invoices and payments.
-- Money the school pays EduOS (never mixed with school fee tables). Tenants may read their own
-- rows; every write goes through the platform (system context) after a billing.manage check.
create sequence if not exists subscription_doc_seq;

create table subscription_invoices (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references institutions(id) on delete cascade,
  subscription_id uuid not null references subscriptions(id) on delete cascade,
  invoice_no text not null unique,
  plan_code text not null,
  billing_model text not null,
  period_label text not null,
  period_start date not null,
  period_end date not null,
  learners int,
  currency text not null,
  amount numeric(12,2) not null check (amount > 0),
  status text not null default 'open' check (status in ('open','paid','void')),
  due_on date not null,
  paid_at timestamptz,
  created_at timestamptz not null default now(),
  unique (subscription_id, period_start)
);
create index subscription_invoices_inst_idx on subscription_invoices(institution_id, status);

create table subscription_payments (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references institutions(id) on delete cascade,
  invoice_id uuid not null references subscription_invoices(id) on delete cascade,
  method text not null default 'mpesa' check (method in ('mpesa')),
  status text not null check (status in ('pending','confirmed','failed')),
  amount numeric(12,2) not null check (amount > 0),
  phone text,
  reference text,
  receipt_no text unique,
  checkout_request_id text unique,
  merchant_request_id text,
  failure_reason text,
  paid_at timestamptz,
  requested_by uuid references users(id) on delete set null,
  created_at timestamptz not null default now()
);
create index subscription_payments_invoice_idx on subscription_payments(invoice_id);

select eduos_protect_tenant_tables();

-- Subscription money is platform data: tenants read, never write.
revoke insert, update, delete on subscription_invoices, subscription_payments from app_user;
