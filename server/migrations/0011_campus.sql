-- Campus operations: transport, meals & kitchen, gate & visitors, sick bay and library.
-- Every table is a tenant table (institution_id, RLS via eduos_protect_tenant_tables()).

-- ───── Transport
create table transport_vehicles (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references institutions(id) on delete cascade,
  reg_no text not null,
  name text,
  capacity int not null check (capacity between 1 and 120),
  driver_staff_id uuid references staff(id) on delete set null,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  unique (institution_id, reg_no)
);

create table transport_routes (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references institutions(id) on delete cascade,
  name text not null,
  vehicle_id uuid references transport_vehicles(id) on delete set null,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  unique (institution_id, name)
);

create table transport_stops (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references institutions(id) on delete cascade,
  route_id uuid not null references transport_routes(id) on delete cascade,
  name text not null,
  sort_order int not null default 0,
  morning_at time,
  evening_at time
);
create index transport_stops_route_idx on transport_stops(route_id, sort_order);

create table transport_riders (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references institutions(id) on delete cascade,
  student_id uuid not null references students(id) on delete cascade,
  route_id uuid not null references transport_routes(id) on delete cascade,
  stop_id uuid references transport_stops(id) on delete set null,
  morning boolean not null default true,
  evening boolean not null default true,
  created_at timestamptz not null default now(),
  unique (student_id)
);
create index transport_riders_route_idx on transport_riders(route_id);

create table transport_trips (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references institutions(id) on delete cascade,
  route_id uuid not null references transport_routes(id) on delete cascade,
  date date not null,
  direction text not null check (direction in ('morning','evening')),
  vehicle_id uuid references transport_vehicles(id) on delete set null,
  driver_staff_id uuid references staff(id) on delete set null,
  status text not null default 'in_progress' check (status in ('in_progress','completed')),
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  unique (route_id, date, direction)
);
create index transport_trips_inst_date_idx on transport_trips(institution_id, date);

create table transport_trip_marks (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references institutions(id) on delete cascade,
  trip_id uuid not null references transport_trips(id) on delete cascade,
  student_id uuid not null references students(id) on delete cascade,
  boarded_at timestamptz,
  dropped_at timestamptz,
  absent boolean not null default false,
  updated_by uuid references users(id) on delete set null,
  updated_at timestamptz not null default now(),
  unique (trip_id, student_id)
);
create index transport_trip_marks_student_idx on transport_trip_marks(student_id);

-- ───── Learner health notes (shared by the nurse and the kitchen)
create table learner_health (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references institutions(id) on delete cascade,
  student_id uuid not null references students(id) on delete cascade,
  conditions text,
  allergies text[] not null default '{}',
  diet text not null default 'none' check (diet in ('none','vegetarian','vegan','halal','no_pork','gluten_free','lactose_free','other')),
  diet_notes text,
  severe boolean not null default false,
  updated_by uuid references users(id) on delete set null,
  updated_at timestamptz not null default now(),
  unique (student_id)
);

-- ───── Meals & kitchen
create table meal_menu (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references institutions(id) on delete cascade,
  weekday int not null check (weekday between 1 and 7),
  meal text not null check (meal in ('breakfast','tea','lunch','supper')),
  dish text not null,
  unique (institution_id, weekday, meal)
);

create table meals_served (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references institutions(id) on delete cascade,
  date date not null,
  meal text not null check (meal in ('breakfast','tea','lunch','supper')),
  served int not null check (served >= 0),
  note text,
  recorded_by uuid references users(id) on delete set null,
  recorded_at timestamptz not null default now(),
  unique (institution_id, date, meal)
);

create table kitchen_stock (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references institutions(id) on delete cascade,
  name text not null,
  unit text not null default 'kg',
  quantity numeric(10,2) not null default 0 check (quantity >= 0),
  reorder_level numeric(10,2) not null default 0 check (reorder_level >= 0),
  updated_by uuid references users(id) on delete set null,
  updated_at timestamptz not null default now(),
  unique (institution_id, name)
);

-- ───── Gate & visitors
create table gate_visitors (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references institutions(id) on delete cascade,
  full_name text not null,
  phone text,
  id_last4 text check (id_last4 ~ '^[0-9A-Za-z]{4}$'),
  purpose text not null,
  host_staff_id uuid references staff(id) on delete set null,
  host_name text,
  vehicle_reg text,
  signed_in_at timestamptz not null default now(),
  signed_out_at timestamptz,
  signed_in_by uuid references users(id) on delete set null
);
create index gate_visitors_inst_in_idx on gate_visitors(institution_id, signed_in_at desc);

create table gate_pickups (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references institutions(id) on delete cascade,
  student_id uuid not null references students(id) on delete cascade,
  guardian_id uuid references guardians(id) on delete set null,
  collector_name text not null,
  collector_phone text,
  id_last4 text check (id_last4 ~ '^[0-9A-Za-z]{4}$'),
  reason text,
  authorised boolean not null,
  released boolean not null,
  override_note text,
  recorded_by uuid references users(id) on delete set null,
  recorded_at timestamptz not null default now()
);
create index gate_pickups_inst_idx on gate_pickups(institution_id, recorded_at desc);

-- ───── Sick bay
create table sickbay_visits (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references institutions(id) on delete cascade,
  student_id uuid not null references students(id) on delete cascade,
  visited_at timestamptz not null default now(),
  complaint text not null,
  temperature numeric(4,1) check (temperature is null or temperature between 30 and 45),
  action text,
  outcome text not null default 'back_to_class' check (outcome in ('back_to_class','resting','sent_home','referred')),
  recorded_by uuid references users(id) on delete set null
);
create index sickbay_visits_student_idx on sickbay_visits(student_id, visited_at desc);
create index sickbay_visits_inst_idx on sickbay_visits(institution_id, visited_at desc);

-- ───── Library
create table library_books (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references institutions(id) on delete cascade,
  title text not null,
  author text,
  isbn text,
  category text,
  copies int not null default 1 check (copies between 0 and 1000),
  created_at timestamptz not null default now()
);
create index library_books_inst_idx on library_books(institution_id, title);

create table library_loans (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references institutions(id) on delete cascade,
  book_id uuid not null references library_books(id) on delete cascade,
  student_id uuid references students(id) on delete cascade,
  staff_id uuid references staff(id) on delete cascade,
  borrowed_on date not null,
  due_on date not null,
  returned_on date,
  recorded_by uuid references users(id) on delete set null,
  created_at timestamptz not null default now(),
  check ((student_id is null) <> (staff_id is null)),
  check (due_on >= borrowed_on)
);
create index library_loans_open_idx on library_loans(institution_id, due_on) where returned_on is null;
create index library_loans_student_idx on library_loans(student_id);

select eduos_protect_tenant_tables();
