# EduOS

**The intelligence behind better education.**

EduOS is a multi-tenant Intelligent Educational Institution Operating System. It starts
with Kenyan CBE primary, junior, senior and comprehensive schools and is built to
configure for TVET, colleges, universities and other countries.

**Status:** the foundation, SaaS core, people and attendance, timetable and cover, leave,
CBE assessments and report cards, fees with M-Pesa, SMS messaging, plan & billing, a roles
editor, rule-based insights and the first slice of the EduOS Network are built and tested. See [docs/ROADMAP.md](docs/ROADMAP.md).

## Run it

```bash
npm install
npm run dev          # API on :8787, web on http://localhost:5180
```

Without a `DATABASE_URL`, the API uses a built-in local Postgres (PGlite, stored in
`.data/eduos`) and loads the demo schools on first start. Reset it at any time:

```bash
npm run db:reset
```

Other scripts: `npm test` (tenant isolation, API, network and Postgres-driver tests),
`npm run typecheck`, `npm run build`.

## Use Supabase as the database

EduOS uses Supabase as managed Postgres. Tables live in an `eduos` schema that
Supabase's REST/GraphQL APIs do not expose; all access goes through the EduOS API,
where Row Level Security enforces the tenant boundary.

1. Copy `.env.example` to `.env`.
2. In Supabase, open **Connect** and copy the **Session pooler** connection string.
   Paste it as `DATABASE_URL`, with your database password filled in. Keep `.env`
   private; it is git-ignored.
3. Download the SSL certificate from **Database settings → SSL** and set
   `DATABASE_SSL_CA` to its path. (Only if that is not possible: `DATABASE_SSL=no-verify`.)
4. Create the schema and check the tenant boundary:
   ```bash
   npm run db:migrate
   ```
   It applies migrations and reports whether every tenant table has forced RLS and
   that `anon`/`authenticated` hold no grants.
5. Optional, for a demo project only: set `SEED_DEMO=true` before the first `npm run dev`
   to load the demo schools. EduOS never seeds a managed database automatically.
6. `npm run dev`.

## Demo mode: explore as anyone (local only)

With the local database, EduOS opens **without a sign-in**: you start as the demo
school's principal. To see the system as someone else:

- use the yellow **"viewing as"** menu at the top right of every screen: pick a school,
  then a person (leaders, teachers, office staff, parents, learners), or
- open **/login**, which in demo mode is a picker: choose a school and a person from the
  dropdowns, or click a role card to jump straight to that dashboard.

Demo mode is on automatically for the local PGlite database outside production and off
for Supabase/managed databases. Force it with `DEMO_LOGIN=true` or `DEMO_LOGIN=false`.

The demo accounts can also sign in normally with the development-only password
**`SchoolDemo2026`** (defined in `server/src/core/db/seed.ts`):

| Role | Email | What to look at |
|------|-------|-----------------|
| Principal / Owner | `principal@mwangaza.test` | Command center, insights, every module |
| Deputy principal | `deputy@mwangaza.test` | Operations, approvals, cover; no billing/roles |
| Teacher | `teacher@mwangaza.test` | My classes, registers, assessments, timetable |
| Bursar | `bursar@mwangaza.test` | Fees, invoices, M-Pesa, expenses |
| Parent (2 children) | `parent@mwangaza.test` | Mobile parent portal: attendance, fees, report cards |
| Learner, Grade 8 | `student@mwangaza.test` | Junior-school learner view |
| Learner, Grade 4 | `learner@mwangaza.test` | Simplified view for younger learners |
| Second tenant | `principal@lakeview.test` | Separate school, not in the network; proves isolation |
| Network peer | `head@elimubora.test` | A peer school that sent Mwangaza a visit request |
| Platform admin | `admin@eduos.test` | Platform console (no learner data) |

Try: open **EduOS Network** as the principal to see peer benchmarks, the school
directory and a pending visit request. Open **Gate kiosk** and scan the QR with a phone
on the same network (set `APP_URL` to your machine's LAN address) to clock in.

## Project layout

```
server/
  migrations/              SQL migrations (schema, RLS, plans, network)
  src/core/                EduOS Core: db drivers, identity, authz, tenancy, locale, platform
  src/operations/          EduOS Operations: academics, people, attendance
  src/intelligence/        EduOS Intelligence: insights engine, network benchmarks
  src/experience/          EduOS Experience: role dashboards API
  tests/                   node:test suites
web/
  src/components/          design system (ui.tsx, icons.tsx) and app shells
  src/pages/               landing/auth, dashboards, network, people, attendance, setup, admin
docs/                      strategy, architecture, database, permissions, design system, roadmap, market
```

## Docs
- [Strategy: from software to a network of schools](docs/STRATEGY.md)
- [Architecture & decisions](docs/ARCHITECTURE.md)
- [Database design](docs/DATABASE.md)
- [Roles & permissions](docs/PERMISSIONS.md)
- [Design system](docs/DESIGN-SYSTEM.md)
- [Roadmap & MVP priorities](docs/ROADMAP.md)
- [Competitive landscape](docs/competitive-landscape.md)
