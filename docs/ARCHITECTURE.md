# Owlbrain · Architecture

> **Owlbrain: the intelligence behind better education.** An Intelligent Educational
> Institution Operating System, Kenya first, built to configure for any country.

> Status: Phase 0 + Phase 1 foundation. This document is the source of truth for
> structural decisions. Update it when a decision changes.

## 1. What we found (Phase 0 discovery)

- The workspace the build was requested from (`D:\birthday`) is an unrelated
  static Vite/Three.js birthday site. Nothing reusable; it was left untouched.
- `D:\mindcampus` is an unrelated wellness app (TanStack Start + Supabase). Not reused.
- Smart School OS therefore starts as a new repository at `D:\smart-school-os`.
- Toolchain on the dev machine: Node 24, npm 11, Git. **No Docker, no local
  PostgreSQL, no Supabase CLI.** This drove the database decision below.

## 2. System shape

```
┌──────────────────────── web/ (React + TS + Tailwind, Vite) ────────────────────────┐
│  Role-specific dashboards · onboarding wizard · module pages · kiosk / clock pages  │
└───────────────────────────────▲─────────────────────────────────────────────────────┘
                                │ JSON over /api (httpOnly session cookie)
┌───────────────────────────────┴──── server/ (TypeScript, Hono on Node) ─────────────┐
│ auth  │ authz (permissions) │ institutions │ academics │ people (staff/students)   │
│ classes │ attendance engine │ insights │ dashboards │ announcements │ platform      │
│                       every request → withTenant(ctx, fn)                           │
└───────────────────────────────▲─────────────────────────────────────────────────────┘
                                │ BEGIN; SET LOCAL ROLE app_user;
                                │ set_config('app.institution_id', …, true); …
┌───────────────────────────────┴──── PostgreSQL ─────────────────────────────────────┐
│  RLS enabled + FORCED on every tenant table · audit_log insert-only for app_user     │
│  dev/test: PGlite (real Postgres compiled to WASM)  ·  prod: managed Postgres        │
└─────────────────────────────────────────────────────────────────────────────────────┘
```

### The four Owlbrain layers (`server/src/`)

| Layer | Folder | Holds | Rule |
|---|---|---|---|
| **Owlbrain Core** | `core/` | `db` (drivers, migrations runner, seed) · `identity` (sessions, login, invitations) · `authz` (permission catalog, role templates) · `tenancy` (institution bootstrap) · `locale` (country registry, per-request locale) · `platform` (console, audit, announcements API) · `lib` | Never imports from the layers above. No country, currency or curriculum is hardcoded here. |
| **Owlbrain Operations** | `operations/` | `academics` (structure presets), `people` (staff, classes, learners, guardians), `attendance` (registers, kiosk, clock-in) | Business workflows. Finance, HR, transport and communications land here. |
| **Owlbrain Intelligence** | `intelligence/` | `insights` (rule engine: chronic absence, missing registers, staff lateness, cover suggestions…) · `network` (peer benchmarks, directory, school connections) | Reads operations data, never writes it without a human action. Every insight carries evidence, an owner and a status. |
| **Owlbrain Experience** | `experience/` + `web/` | role dashboards API and the React app | Shapes data per role; no business rules. |

Modules talk to each other only through exported functions, so new engines
(finance, AI assistant, transport, higher education) can be added without touching
existing ones.

## 3. Key decisions

| # | Decision | Why |
|---|----------|-----|
| D1 | **PostgreSQL with Row Level Security as the tenant boundary** | Isolation must hold even if an API handler forgets a `where institution_id = …`. RLS is enforced by the database itself. |
| D2 | **Tenant context via transaction-local settings** (`SET LOCAL ROLE app_user` + `app.institution_id`, `app.user_id`) | Portable: works identically on Supabase, Neon, RDS, Azure or self-hosted Postgres. No vendor lock-in for the most important security property. |
| D3 | **PGlite for local dev and tests** | No Docker/Postgres on the dev machine. PGlite is real Postgres, so the same SQL migrations, roles and RLS policies are exercised. Verified: non-superuser `app_user` is confined by RLS, cross-tenant inserts are rejected, missing context returns zero rows. |
| D4 | **Hono API (TypeScript) instead of client-side Supabase queries** | Business rules (attendance verification, payments later, AI permission checks) must run server-side. The browser never holds DB credentials. Hono runs on Node today and on edge/workers later. |
| D5 | **Own auth module (scrypt + opaque session tokens in httpOnly cookies)** | Small, auditable, no third-party dependency for the MVP. The module is isolated (`server/src/auth`) so Supabase Auth / an IdP can replace it; users are global and join institutions through memberships. |
| D6 | **Granular permissions, roles are data** | Roles are rows per institution holding permission keys. System role templates are seeded at onboarding and can be edited; code checks permissions, never role names. |
| D7 | **Configurable academic engine** | Institution type selects a *preset* (levels, learning areas/subjects, periods). Presets are starting data, not hardcoded rules, so curriculum changes (KICD rationalisations, university regulations) are configuration. |
| D8 | **Rule-based insights before AI** | The "three things requiring attention" panel uses deterministic, explainable rules over real data today. Phase 5 adds an AI layer behind a provider interface, respecting the same permission checks. |
| D9 | **Honest placeholders** | Modules not yet built (finance, timetable, AI…) show a clearly labelled "coming in Phase N" state. No fake numbers. |
| D10 | **Country is configuration** | `core/locale/countries.ts` holds currency, timezone, locale, region label (County/District/State), phone rules, curricula, calendar shape and payment providers per country (KE, UG, TZ, RW, NG today). Institutions store their own country/currency/locale/timezone; the auth middleware runs each request inside that locale, so "today", lateness and phone validation follow the school. |
| D11 | **Supabase as managed Postgres, not as the API** | Production uses Supabase through the `pg` driver (`DATABASE_URL`). All tables live in the `eduos` schema, which Supabase's auto-generated REST/GraphQL APIs do not expose, and grants to `anon`/`authenticated` are revoked. Tenant policies are scoped `TO app_user`; the owner role gets an explicit `system_context` policy so sign-in works without relying on BYPASSRLS. The same migrations run on PGlite and Supabase (tested over the wire protocol). |
| D12 | **Owlbrain Network is consent-first** | Directory listing and benchmark sharing default to off. Benchmarks need ≥5 contributing peers (k-anonymity), return only quartiles and a rank rounded to 10%, and are visible only to schools that contribute (give to get). Connection requests are visible only to the two schools (RLS), and contact details appear only after acceptance. See [STRATEGY.md](STRATEGY.md). |
| D13 | **Design system with named text styles** | Manrope, the Owlbrain palette (navy #101B2D, blue #2563EB, light blue #60A5FA, green #16A34A, neutral #F8FAFC), Phosphor icons, a weighted motion curve and reduced-motion support. See [DESIGN-SYSTEM.md](DESIGN-SYSTEM.md). |

## 4. Tenancy & request lifecycle

1. Session cookie → `sessions` row → `user`, active `institution_id`, active role.
2. Membership + role rows are loaded; permissions = union of the user's roles in
   that institution.
3. Route guard checks a permission key (e.g. `students.manage`).
4. Handler runs inside `withTenant`, which opens a transaction, switches to
   `app_user` and sets `app.institution_id` / `app.user_id`. RLS then filters
   every read and rejects every cross-tenant write.
5. Mutations write an `audit_log` row in the same transaction.

**System context** (`withSystem`) is used only for: authentication (users,
sessions), registration of a new institution, invitation acceptance and the
platform-admin console. Platform admins see institution metadata and aggregate
counts, **not** learner records. Support access to tenant data is a future,
audited, time-boxed grant (pending).

### Production database roles (to apply on managed Postgres)
- `app_owner` — owns schema, runs migrations. Not used by the API.
- `app_system` — used for the system context; `BYPASSRLS` is **not** granted;
  instead it has grants only on auth/platform tables.
- `app_user` — `NOLOGIN`, assumed via `SET LOCAL ROLE`; RLS forced on all tenant tables.
In PGlite the connection user is the superuser and plays `app_owner`/`app_system`.

## 5. Attendance verification design
- **QR kiosk**: a screen at the gate shows a QR code whose token is
  `HMAC(institution secret, 30-second window)`. Staff scan with their phone camera;
  the URL opens `/clock?t=…`, and the server verifies the token is from the current
  or previous window before recording `method = 'qr'`. A screenshot sent to someone
  off-site expires in under a minute.
- **Manual self clock-in** is only allowed if the institution enables it, and such
  records are marked `self_reported`.
- **Registers** are submitted with a per-entry `client_ref`; resubmission (e.g. offline
  sync retry) is idempotent.
- Duplicate scans are counted and flagged, never treated as accusations.
- RFID/NFC/biometric devices integrate later through a device-event endpoint
  (pending); biometric templates are never stored in this database.

## 6. Security baseline (implemented)
- Passwords: scrypt (N=16384) with per-user salt; constant-time compare.
- Sessions: 256-bit random tokens, only SHA-256 hashes stored, httpOnly + SameSite=Lax cookie, 7-day expiry.
- Invitations: random tokens, hashed at rest, 7-day expiry, single use.
- Input validation with zod on every write endpoint.
- Login rate limiting (in-memory per IP+email; move to Redis/DB in production).
- Audit log for every mutation; `app_user` can insert but not update/delete audit rows.
- Secrets only server-side (`.env`); nothing secret in the web bundle.

## 7. Known technical risks
| Risk | Mitigation |
|------|-----------|
| PGlite is single-connection; not for production load | Production uses a pooled Postgres driver behind the same `Db` interface (pending: `pg` adapter). |
| In-memory rate limiter resets on restart / doesn't span instances | Move to Postgres/Redis store before multi-instance deploy. |
| M-Pesa, SMS, WhatsApp need credentials and paperwork (Daraja go-live, sender IDs, Meta business verification) | Start approvals early; integration interfaces designed, not faked. |
| Curriculum changes (CBE rationalisation) | Presets are data; schools can edit; migration path for historical records. |
| Children's data (DPA 2019, ODPC guidance) | Consent records, data minimisation, DPIA before biometric/location features, retention tooling (pending). |
| Offline-first in low-connectivity schools | Idempotent client refs now; PWA + local queue in Phase 8. |
