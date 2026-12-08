-- HR & payroll (employment records, statutory rates, monthly runs, payslips) and
-- higher-education registration (unit offerings, registration windows, registrations,
-- marks, grades, GPA settings).

-- ───── HR & payroll
-- One employment/pay record per staff member. Account numbers are never stored in full.
create table payroll_profiles (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references institutions(id) on delete cascade,
  staff_id uuid not null references staff(id) on delete cascade,
  on_payroll boolean not null default true,
  contract_type text not null default 'permanent' check (contract_type in ('tsc','permanent','contract','bom','casual','intern')),
  basic_salary numeric(12,2) not null default 0 check (basic_salary >= 0),
  pay_method text not null default 'bank' check (pay_method in ('bank','mpesa','cash','cheque')),
  bank_name text check (bank_name is null or char_length(bank_name) <= 80),
  account_last4 text check (account_last4 is null or account_last4 ~ '^[0-9]{4}$'),
  kra_pin text check (kra_pin is null or kra_pin ~ '^[A-Z][0-9]{9}[A-Z]$'),
  nssf_no text check (nssf_no is null or char_length(nssf_no) <= 30),
  sha_no text check (sha_no is null or char_length(sha_no) <= 30),
  contract_start date,
  contract_end date,
  probation_end date,
  next_of_kin_name text check (next_of_kin_name is null or char_length(next_of_kin_name) <= 120),
  next_of_kin_phone text check (next_of_kin_phone is null or char_length(next_of_kin_phone) <= 20),
  next_of_kin_relationship text check (next_of_kin_relationship is null or char_length(next_of_kin_relationship) <= 40),
  -- [{ key, label, url, done }]: contract, ID copy, KRA PIN certificate, academic certificates…
  documents jsonb not null default '[]',
  updated_at timestamptz not null default now(),
  unique (institution_id, staff_id)
);

-- Recurring allowances (house, commuter, responsibility…) and deductions (loans, SACCO, advances).
create table payroll_items (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references institutions(id) on delete cascade,
  staff_id uuid not null references staff(id) on delete cascade,
  kind text not null check (kind in ('allowance','deduction')),
  label text not null check (char_length(label) between 2 and 60),
  amount numeric(12,2) not null check (amount > 0),
  -- Optional: a loan or advance that stops after this month (YYYY-MM).
  ends_period text check (ends_period is null or ends_period ~ '^[0-9]{4}-[0-9]{2}$'),
  created_at timestamptz not null default now()
);
create index payroll_items_staff_idx on payroll_items(institution_id, staff_id);

-- Statutory rates per effective date (PAYE bands, NSSF tiers, SHIF, housing levy, NITA).
create table payroll_rates (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references institutions(id) on delete cascade,
  effective_from date not null,
  rates jsonb not null,
  note text check (note is null or char_length(note) <= 300),
  created_by uuid references users(id) on delete set null,
  created_at timestamptz not null default now(),
  unique (institution_id, effective_from)
);

create table payroll_runs (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references institutions(id) on delete cascade,
  period text not null check (period ~ '^[0-9]{4}-[0-9]{2}$'),
  status text not null default 'draft' check (status in ('draft','review','approved','paid')),
  rates_effective_from date,
  headcount int not null default 0,
  gross numeric(14,2) not null default 0,
  paye numeric(14,2) not null default 0,
  nssf numeric(14,2) not null default 0,
  shif numeric(14,2) not null default 0,
  housing_levy numeric(14,2) not null default 0,
  other_deductions numeric(14,2) not null default 0,
  net numeric(14,2) not null default 0,
  employer_cost numeric(14,2) not null default 0,
  cost numeric(14,2) not null default 0,
  prepared_by uuid references users(id) on delete set null,
  submitted_by uuid references users(id) on delete set null,
  submitted_at timestamptz,
  approved_by uuid references users(id) on delete set null,
  approved_at timestamptz,
  paid_at timestamptz,
  expense_id uuid references expenses(id) on delete set null,
  note text check (note is null or char_length(note) <= 500),
  created_at timestamptz not null default now(),
  unique (institution_id, period)
);

-- Payslips are snapshots: later changes to salaries or rates never rewrite history.
create table payslips (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references institutions(id) on delete cascade,
  run_id uuid not null references payroll_runs(id) on delete cascade,
  staff_id uuid not null references staff(id) on delete cascade,
  staff_name text not null,
  staff_no text not null,
  job_title text,
  kra_pin text,
  nssf_no text,
  sha_no text,
  pay_method text not null,
  bank_name text,
  account_last4 text,
  basic numeric(12,2) not null,
  allowances jsonb not null default '[]',
  gross numeric(12,2) not null,
  nssf numeric(12,2) not null,
  shif numeric(12,2) not null,
  housing_levy numeric(12,2) not null,
  taxable numeric(12,2) not null,
  tax_before_relief numeric(12,2) not null,
  personal_relief numeric(12,2) not null,
  paye numeric(12,2) not null,
  other_deductions jsonb not null default '[]',
  total_deductions numeric(12,2) not null,
  net numeric(12,2) not null,
  employer_nssf numeric(12,2) not null,
  employer_housing_levy numeric(12,2) not null,
  nita numeric(12,2) not null default 0,
  warnings jsonb not null default '[]',
  unique (run_id, staff_id)
);
create index payslips_staff_idx on payslips(institution_id, staff_id);

-- ───── Higher education registration, grades and transcripts
create table registration_settings (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references institutions(id) on delete cascade unique,
  cat_weight numeric(5,2) not null default 30 check (cat_weight between 0 and 100),
  exam_weight numeric(5,2) not null default 70 check (exam_weight between 0 and 100),
  min_credits numeric(5,1) not null default 12,
  max_credits numeric(5,1) not null default 24,
  probation_below numeric(3,2) not null default 2.0,
  -- [{ letter, label, min, points, pass }], highest first
  grade_scale jsonb not null,
  check (cat_weight + exam_weight = 100),
  check (max_credits >= min_credits)
);

create table registration_windows (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references institutions(id) on delete cascade,
  period_id uuid not null references academic_periods(id) on delete cascade,
  opens_on date not null,
  closes_on date not null,
  unique (institution_id, period_id),
  check (closes_on >= opens_on)
);

create table unit_offerings (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references institutions(id) on delete cascade,
  period_id uuid not null references academic_periods(id) on delete cascade,
  subject_id uuid not null references subjects(id) on delete cascade,
  class_id uuid references classes(id) on delete set null, -- cohort / programme
  lecturer_id uuid references staff(id) on delete set null,
  credit_hours numeric(4,1) not null default 3 check (credit_hours > 0 and credit_hours <= 20),
  capacity int not null default 60 check (capacity > 0),
  prerequisite_ids uuid[] not null default '{}', -- subject ids
  results_published boolean not null default false,
  created_at timestamptz not null default now(),
  unique (period_id, subject_id, class_id)
);
create index unit_offerings_period_idx on unit_offerings(institution_id, period_id);

create table unit_registrations (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references institutions(id) on delete cascade,
  offering_id uuid not null references unit_offerings(id) on delete cascade,
  student_id uuid not null references students(id) on delete cascade,
  status text not null default 'pending' check (status in ('pending','approved','rejected','dropped')),
  override boolean not null default false,
  registered_by uuid references users(id) on delete set null,
  registered_at timestamptz not null default now(),
  decided_by uuid references users(id) on delete set null,
  decided_at timestamptz,
  cat_mark numeric(5,2) check (cat_mark is null or cat_mark between 0 and 100),
  exam_mark numeric(5,2) check (exam_mark is null or exam_mark between 0 and 100),
  final_mark numeric(5,2),
  grade text,
  grade_points numeric(3,1),
  unique (offering_id, student_id)
);
create index unit_registrations_student_idx on unit_registrations(institution_id, student_id);

select eduos_protect_tenant_tables();
