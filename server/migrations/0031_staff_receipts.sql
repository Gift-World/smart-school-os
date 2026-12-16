-- Staff receipts: anyone on the staff (driver, cook, nurse, teacher…) photographs a receipt for
-- something bought for the school (fuel, food, repairs). Owlbrain reads it (AI, optional), the person
-- checks it and sends it, and someone who manages money approves it into an expense. The photo stays
-- attached to the expense. Safe to re-run.
--   draft      : photographed and read, not sent yet
--   pending    : sent, waiting for the bursar
--   needs_info : the bursar asked a question (staff_note)
--   approved   : recorded as an expense (expense_id)
--   rejected   : not accepted (staff_note is the reason)
create table if not exists expense_claims (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references institutions(id) on delete cascade,
  claimed_by uuid not null references users(id) on delete cascade,
  status text not null default 'draft' check (status in ('draft', 'pending', 'needs_info', 'approved', 'rejected')),
  image text not null check (char_length(image) <= 2100000), -- data URL, about 1.5 MB of JPEG at most
  image_hash text not null,  -- the same photo cannot be sent twice
  ai_provider text,
  ai_read jsonb,             -- what the reader returned, as validated
  ai_confidence numeric(4,3),
  ai_warnings jsonb not null default '[]',
  category text check (category is null or char_length(category) <= 60),
  payee text check (payee is null or char_length(payee) <= 120),
  amount numeric(12,2) check (amount is null or amount > 0),
  spent_on date,
  receipt_no text check (receipt_no is null or char_length(receipt_no) <= 60),
  -- 'own' = the person used their own money and the school owes it back
  paid_from text not null default 'school' check (paid_from in ('own', 'school')),
  method text check (method is null or method in ('mpesa', 'bank', 'cash', 'cheque')),
  vehicle_reg text check (vehicle_reg is null or char_length(vehicle_reg) <= 20),
  litres numeric(8,2) check (litres is null or litres > 0),
  odometer int check (odometer is null or odometer >= 0),
  note text check (note is null or char_length(note) <= 300),
  staff_note text check (staff_note is null or char_length(staff_note) <= 300),
  expense_id uuid references expenses(id) on delete set null,
  decided_by uuid references users(id) on delete set null,
  decided_at timestamptz,
  repaid_at timestamptz,
  repaid_by uuid references users(id) on delete set null,
  repaid_reference text check (repaid_reference is null or char_length(repaid_reference) <= 60),
  submitted_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index if not exists expense_claims_photo_uq on expense_claims(institution_id, image_hash)
  where status in ('pending', 'needs_info', 'approved');
create index if not exists expense_claims_status_idx on expense_claims(institution_id, status, created_at desc);
create index if not exists expense_claims_person_idx on expense_claims(claimed_by, created_at desc);
create index if not exists expense_claims_expense_idx on expense_claims(expense_id) where expense_id is not null;

select eduos_protect_tenant_tables();
