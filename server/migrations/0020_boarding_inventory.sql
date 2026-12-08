-- Boarding (houses, beds, roll call, exeats, visiting days, house points, duty roster)
-- and Stores & inventory (items, stock by store, batches, movements, requisitions,
-- suppliers, purchase orders, asset register). Every table is a tenant table.

-- ═════════════════════════════ Boarding
create table boarding_houses (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references institutions(id) on delete cascade,
  name text not null,
  kind text not null default 'house' check (kind in ('house','dormitory','hostel')),
  gender text not null default 'mixed' check (gender in ('female','male','mixed')),
  capacity int not null default 0 check (capacity >= 0),
  house_parent_staff_id uuid references staff(id) on delete set null,
  assistant_staff_id uuid references staff(id) on delete set null,
  notes text,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  unique (institution_id, name)
);

create table boarding_beds (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references institutions(id) on delete cascade,
  house_id uuid not null references boarding_houses(id) on delete cascade,
  room text not null default '',
  label text not null,
  unique (house_id, label)
);
create index boarding_beds_house_idx on boarding_beds(house_id);

-- A learner with a row here is a boarder; everyone else is a day scholar.
create table boarding_allocations (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references institutions(id) on delete cascade,
  student_id uuid not null references students(id) on delete cascade,
  house_id uuid not null references boarding_houses(id) on delete cascade,
  bed_id uuid references boarding_beds(id) on delete set null,
  allocated_on date not null default current_date,
  allocated_by uuid references users(id) on delete set null,
  unique (institution_id, student_id),
  unique (bed_id)
);
create index boarding_allocations_house_idx on boarding_allocations(house_id);

create table boarding_roll_calls (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references institutions(id) on delete cascade,
  house_id uuid not null references boarding_houses(id) on delete cascade,
  date date not null,
  session text not null check (session in ('morning','evening','prep')),
  taken_by uuid references users(id) on delete set null,
  taken_at timestamptz not null default now(),
  unique (house_id, date, session)
);

create table boarding_roll_marks (
  institution_id uuid not null references institutions(id) on delete cascade,
  roll_call_id uuid not null references boarding_roll_calls(id) on delete cascade,
  student_id uuid not null references students(id) on delete cascade,
  status text not null check (status in ('present','absent','sick_bay','exeat')),
  note text,
  primary key (roll_call_id, student_id)
);
create index boarding_roll_marks_student_idx on boarding_roll_marks(student_id);

create table boarding_exeats (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references institutions(id) on delete cascade,
  student_id uuid not null references students(id) on delete cascade,
  kind text not null default 'exeat' check (kind in ('exeat','leave_out','medical','half_term','other')),
  reason text not null,
  depart_at timestamptz not null,
  return_due_at timestamptz not null,
  status text not null default 'requested' check (status in ('requested','approved','declined','out','returned','cancelled')),
  requested_via text not null default 'staff' check (requested_via in ('portal','staff')),
  requested_by uuid references users(id) on delete set null,
  decided_by uuid references users(id) on delete set null,
  decided_at timestamptz,
  decision_note text,
  collector_guardian_id uuid references guardians(id) on delete set null,
  collector_name text,
  signed_out_at timestamptz,
  signed_out_by uuid references users(id) on delete set null,
  signed_in_at timestamptz,
  signed_in_by uuid references users(id) on delete set null,
  return_note text,
  created_at timestamptz not null default now(),
  check (return_due_at > depart_at)
);
create index boarding_exeats_student_idx on boarding_exeats(student_id, created_at desc);
create index boarding_exeats_status_idx on boarding_exeats(institution_id, status);

create table boarding_visiting_days (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references institutions(id) on delete cascade,
  date date not null,
  starts_at time,
  ends_at time,
  title text not null default 'Visiting day',
  notes text,
  created_by uuid references users(id) on delete set null,
  unique (institution_id, date)
);

create table boarding_points (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references institutions(id) on delete cascade,
  house_id uuid not null references boarding_houses(id) on delete cascade,
  points int not null check (points between -100 and 100 and points <> 0),
  reason text not null,
  awarded_by uuid references users(id) on delete set null,
  awarded_at timestamptz not null default now()
);
create index boarding_points_house_idx on boarding_points(house_id);

create table boarding_duties (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references institutions(id) on delete cascade,
  house_id uuid references boarding_houses(id) on delete cascade,
  date date not null,
  shift text not null default 'evening' check (shift in ('morning','evening','night','weekend')),
  staff_id uuid not null references staff(id) on delete cascade,
  note text,
  unique (date, shift, staff_id)
);
create index boarding_duties_date_idx on boarding_duties(institution_id, date);

-- ═════════════════════════════ Stores & inventory
create table inv_stores (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references institutions(id) on delete cascade,
  name text not null,
  kind text not null default 'general' check (kind in ('general','lab','sports','exams','ict','cleaning','other')),
  keeper_staff_id uuid references staff(id) on delete set null,
  unique (institution_id, name)
);

create table inv_items (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references institutions(id) on delete cascade,
  name text not null,
  sku text,
  category text not null default 'other' check (category in ('stationery','lab','cleaning','exams','sports','food','ict','maintenance','medical','uniform','other')),
  unit text not null default 'pcs',
  reorder_level numeric(12,2) not null default 0 check (reorder_level >= 0),
  store_id uuid references inv_stores(id) on delete set null,
  tracks_batches boolean not null default false,
  last_cost numeric(12,2) not null default 0 check (last_cost >= 0),
  active boolean not null default true,
  created_at timestamptz not null default now(),
  unique (institution_id, name)
);

create table inv_stock (
  institution_id uuid not null references institutions(id) on delete cascade,
  item_id uuid not null references inv_items(id) on delete cascade,
  store_id uuid not null references inv_stores(id) on delete cascade,
  quantity numeric(12,2) not null default 0 check (quantity >= 0),
  updated_at timestamptz not null default now(),
  primary key (item_id, store_id)
);

create table inv_batches (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references institutions(id) on delete cascade,
  item_id uuid not null references inv_items(id) on delete cascade,
  store_id uuid not null references inv_stores(id) on delete cascade,
  batch_no text not null,
  expiry_date date,
  quantity numeric(12,2) not null default 0 check (quantity >= 0),
  received_at timestamptz not null default now()
);
create index inv_batches_item_idx on inv_batches(item_id, store_id, expiry_date);

create table inv_suppliers (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references institutions(id) on delete cascade,
  name text not null,
  contact_person text,
  phone text,
  email text,
  kra_pin text,
  supplies text,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  unique (institution_id, name)
);

create table inv_requisitions (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references institutions(id) on delete cascade,
  number text not null,
  requested_by uuid references users(id) on delete set null,
  requester_staff_id uuid references staff(id) on delete set null,
  department text,
  purpose text,
  needed_by date,
  status text not null default 'pending' check (status in ('pending','approved','declined','partly_issued','issued','cancelled')),
  decided_by uuid references users(id) on delete set null,
  decided_at timestamptz,
  decision_note text,
  created_at timestamptz not null default now(),
  unique (institution_id, number)
);

create table inv_requisition_lines (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references institutions(id) on delete cascade,
  requisition_id uuid not null references inv_requisitions(id) on delete cascade,
  item_id uuid not null references inv_items(id) on delete restrict,
  qty_requested numeric(12,2) not null check (qty_requested > 0),
  qty_approved numeric(12,2) check (qty_approved >= 0),
  qty_issued numeric(12,2) not null default 0 check (qty_issued >= 0)
);
create index inv_requisition_lines_req_idx on inv_requisition_lines(requisition_id);

create table inv_purchase_orders (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references institutions(id) on delete cascade,
  number text not null,
  supplier_id uuid not null references inv_suppliers(id) on delete restrict,
  store_id uuid references inv_stores(id) on delete set null,
  status text not null default 'draft' check (status in ('draft','sent','partly_received','received','cancelled')),
  expected_on date,
  notes text,
  created_by uuid references users(id) on delete set null,
  sent_at timestamptz,
  created_at timestamptz not null default now(),
  unique (institution_id, number)
);

create table inv_po_lines (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references institutions(id) on delete cascade,
  po_id uuid not null references inv_purchase_orders(id) on delete cascade,
  item_id uuid not null references inv_items(id) on delete restrict,
  qty_ordered numeric(12,2) not null check (qty_ordered > 0),
  unit_cost numeric(12,2) not null default 0 check (unit_cost >= 0),
  qty_received numeric(12,2) not null default 0 check (qty_received >= 0)
);
create index inv_po_lines_po_idx on inv_po_lines(po_id);

create table inv_movements (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references institutions(id) on delete cascade,
  item_id uuid not null references inv_items(id) on delete cascade,
  store_id uuid not null references inv_stores(id) on delete cascade,
  kind text not null check (kind in ('receive','issue','adjust','transfer_out','transfer_in')),
  quantity numeric(12,2) not null check (quantity <> 0),
  unit_cost numeric(12,2),
  batch_id uuid references inv_batches(id) on delete set null,
  requisition_id uuid references inv_requisitions(id) on delete set null,
  po_id uuid references inv_purchase_orders(id) on delete set null,
  issued_to_staff_id uuid references staff(id) on delete set null,
  department text,
  note text,
  recorded_by uuid references users(id) on delete set null,
  recorded_at timestamptz not null default now()
);
create index inv_movements_item_idx on inv_movements(item_id, recorded_at desc);
create index inv_movements_inst_idx on inv_movements(institution_id, recorded_at desc);

create table inv_assets (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references institutions(id) on delete cascade,
  tag text not null,
  name text not null,
  category text not null default 'other' check (category in ('ict','furniture','lab','sports','kitchen','vehicle','music','other')),
  serial_no text,
  location text,
  custodian_staff_id uuid references staff(id) on delete set null,
  condition text not null default 'good' check (condition in ('new','good','fair','poor','broken','disposed')),
  purchased_on date,
  cost numeric(12,2) check (cost >= 0),
  notes text,
  created_at timestamptz not null default now(),
  unique (institution_id, tag)
);

create table inv_asset_loans (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references institutions(id) on delete cascade,
  asset_id uuid not null references inv_assets(id) on delete cascade,
  staff_id uuid not null references staff(id) on delete cascade,
  issued_at timestamptz not null default now(),
  due_on date,
  returned_at timestamptz,
  condition_in text check (condition_in in ('new','good','fair','poor','broken')),
  issued_by uuid references users(id) on delete set null
);
create index inv_asset_loans_asset_idx on inv_asset_loans(asset_id, issued_at desc);
create unique index inv_asset_loans_open_idx on inv_asset_loans(asset_id) where returned_at is null;

select eduos_protect_tenant_tables();
