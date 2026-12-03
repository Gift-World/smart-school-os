-- EduOS AI assistant: per-school settings.
-- The built-in assistant runs inside EduOS and needs no setting. Sending questions and the
-- data the assistant reads (which can include learner records) to an external AI provider
-- (Anthropic Claude) is OFF until a school leader with institution.manage turns it on.

create table assistant_settings (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null unique references institutions(id) on delete cascade,
  external_provider boolean not null default false,
  updated_by uuid references users(id) on delete set null,
  updated_at timestamptz not null default now()
);

select eduos_protect_tenant_tables();
