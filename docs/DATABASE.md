# Database design

PostgreSQL. Migrations live in `server/migrations` and run automatically on start
(`schema_migrations` tracks what has been applied). Every table lives in the schema
named by `DB_SCHEMA` (default **`eduos`**), on PGlite locally and on Supabase in production.

**Writing a migration:** never hardcode `public`; enable and force RLS on new tenant
tables; scope tenant policies `TO app_user`; add a `system_context` policy for the
owner role (`execute format('create policy system_context on t to %I using (true) with check (true)', current_user)`);
grant `app_user` only what it needs. `server/tests/isolation.test.ts` fails if a tenant table lacks a policy.

## Tenancy model

```
users (global person) ──< memberships >── institutions ──< every tenant table
                              │
                            roles (per institution, permission keys)
institution_groups ──< institutions        (multi-campus / school groups)
```

- A **user** is a person with one login; they may belong to several institutions
  (a teacher who is also a parent; a director of several campuses).
- Every tenant-owned table carries `institution_id` and has RLS **enabled and
  forced** with the policy `institution_id = app_institution_id()`.
  `server/tests/isolation.test.ts` fails if any such table is missing RLS.
- `app_institution_id()` / `app_user_id()` read transaction-local settings set by
  the API for every request.

## Tables (Phase 1–2)

| Area | Tables |
|------|--------|
| Platform | `users`, `sessions`, `plans`, `plan_prices`, `institution_groups` |
| Tenant core | `institutions`, `subscriptions`, `roles`, `memberships`, `invitations`, `audit_log` |
| Academic | `academic_years`, `academic_periods` (term/semester/trimester), `levels` (with stage), `subjects` (learning area/subject/unit/course), `departments` |
| People | `staff`, `students`, `guardians`, `student_guardians`, `consents` |
| Classes | `classes` (class teacher), `class_subjects` (subject teacher allocation) |
| Attendance | `attendance_policies`, `attendance_records` (learners), `staff_attendance` (clock events) |
| Operations | `announcements`, `insight_states` |
| Network | `network_profiles` (opt-in listing and benchmark sharing), `network_connections` (visible only to the two schools) |

### Notable constraints
- `attendance_records` unique on `(student_id, date, session)`, plus a partial
  unique `(institution_id, client_ref)` for idempotent offline sync.
- `staff_attendance` unique `(staff_id, date)`; repeat scans increment
  `duplicate_scans` instead of creating rows.
- `consents` is append-only history; the latest row per purpose is current.
- `audit_log`: tenants may insert and read, never update or delete.
- `subscriptions`: read-only for tenants; billing changes go through the platform.
- `institutions`: tenants may update only profile and branding columns.

## Planned extensions (designed, not yet migrated)
- **Assessment engine (Phase 3):** `strands`, `sub_strands`, `learning_outcomes`,
  `competencies`, `assessments`, `assessment_items`, `learner_evidence` (portfolio),
  `rubric_levels` (configurable, e.g. EE/ME/AE/BE), `report_cards`.
- **Finance (Phase 4):** `fee_structures`, `fee_items`, `invoices`, `invoice_lines`,
  `payments` (unique provider receipt for idempotency), `mpesa_callbacks` (raw, verified
  server-side), `allocations`, `expenses`, `budgets`.
- **Higher education (Phase 7):** `programmes`, `courses` with credit hours,
  `course_registrations`, `grade_scales`, `transcripts`, GPA/CGPA views.
- **Devices:** `attendance_devices` and signed device events for RFID/NFC/biometric.
