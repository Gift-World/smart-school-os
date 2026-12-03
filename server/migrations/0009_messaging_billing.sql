-- Messaging settings per school (SMS cost estimate shown in compose).
create table messaging_settings (
  institution_id uuid primary key references institutions(id) on delete cascade,
  cost_per_segment numeric(8,2) not null default 1 check (cost_per_segment >= 0 and cost_per_segment <= 100),
  updated_by uuid references users(id) on delete set null,
  updated_at timestamptz not null default now()
);

-- Absence alerts are de-duplicated by (entity, entity_id) = ('absence_alert', '<learner>:<date>').
create index notifications_entity_idx on notifications(institution_id, entity, entity_id);

select eduos_protect_tenant_tables();
