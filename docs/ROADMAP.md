# Owlbrain roadmap & MVP priorities

## What the first demonstrable release does (built)
A school administrator can register an institution, choose its type, apply an
academic structure, add and invite staff, create classes, assign class and subject
teachers, register learners with guardians and consent, configure attendance, and run
a live command center. Teachers, parents and learners each get their own dashboard.

| Capability | Status |
|-----------|--------|
| Multi-tenant Postgres with forced RLS on every tenant table | ✅ tested |
| Auth (scrypt, httpOnly sessions), invitations, institution/role switching | ✅ |
| Granular permissions with editable role rows | ✅ (role-editor UI pending) |
| Institution onboarding wizard + setup checklist | ✅ |
| Presets: primary, comprehensive, junior, senior, secondary, TVET, college, university | ✅ starter data |
| Staff, classes, class/subject teacher allocation | ✅ |
| Learners, guardians, sibling linking, DPA consent records | ✅ |
| Class registers: phone-first, idempotent retries, offline draft | ✅ |
| Staff clock-in via rotating QR kiosk, lateness, early departure, duplicate scans | ✅ |
| Principal command center with 6 rule-based insights + status workflow | ✅ |
| Teacher, parent (mobile), learner (age-appropriate), staff dashboards | ✅ |
| Announcements by audience, audit log, platform console, plan catalog | ✅ |
| Four-layer architecture (Core, Operations, Intelligence, Experience) | ✅ |
| Country registry: currency, timezone, locale, region label, phone rules per country | ✅ KE, UG, TZ, RW, NG |
| Supabase-ready Postgres driver, `eduos` schema, `npm run db:migrate` health check | ✅ tested over the wire protocol |
| Owlbrain Network: opt-in directory, school connections, k-anonymous peer benchmarks | ✅ first slice |
| Owlbrain design system, landing page, route-level code splitting | ✅ |
| Demo mode: explore as any person/school without a password (local only) | ✅ tested |
| Staff profiles (teaching load, clock-in history, edit) | ✅ tested |
| Finance: fee structures, bulk invoicing, payments, receipts, statements, expenses | ✅ tested |
| M-Pesa STK Push (Daraja driver + simulator), Paybill matching, unmatched queue | ✅ simulator tested; live Daraja not yet run |
| CBE assessments: rubrics (4- and 8-level), strands, recording grid, portfolios | ✅ tested |
| Report cards with drafted remarks, KNEC SBA CSV export | ✅ tested |
| Timetable: bell schedule, auto-generate without clashes, lesson cover | ✅ tested |
| Staff leave with balances; attendance correction requests | ✅ tested |
| SMS outbox, compose by audience, absence alerts (Africa's Talking or simulated) | ✅ simulated; live provider not yet run |
| Plan & billing page, plan changes, module gating (402) | ✅ tested |
| Roles & permissions editor with lock-out protection | ✅ tested |
| Insights: uncovered lessons, approvals waiting, learners below expectation, fees overdue | ✅ |
| Sample institution per type (primary, comprehensive, CBE senior, 8-4-4, TVET, university), terminology per type | ✅ tested |
| Charles super admin across all sample schools; institution-type switcher in demo mode | ✅ tested |
| Campus: transport (driver trips, boarding SMS), meals & allergies, gate & pick-ups, sick bay, library | ✅ tested |
| Calendar (personal + school events, .ics), My profile for every role, complete learner/staff profiles | ✅ tested |
| Reports centre: attendance, punctuality, fees ageing, academics, enrolment (CSV + print) | ✅ tested |
| AI assistant: built-in engine + optional Claude, permission-scoped, confirm-before-write, daily brief | ✅ tested (Claude path mocked) |
| New landing page with product mock-ups and 3D hero; every app page fits a 375 px phone | ✅ |

## Highest-priority next work (recommended order)
1. **Go live with integrations**: Daraja production approval and C2B URL registration, Africa's Talking
   sender ID, then run both end to end against the real services.
2. **Deployment**: API hosting near the Supabase region, backups/PITR, shared rate-limit store, CI running `npm test`.
3. **Subscription collection**: take Owlbrain plan payments (M-Pesa) and enforce grace periods.
4. **Gaps in built modules**: payment reversals, bulk report-card printing, rubric editor UI,
   public holidays in leave, per-stage bell schedules.
5. **AI assistant, next steps**: streaming answers, a real Claude run with a school's consent, more write actions.
6. **Phase 6+**: boarding, inventory, HR/payroll, admissions; deeper higher education (registration, GPA/transcripts) (Phase 7);
   offline PWA and native apps (Phase 8).

## Phases
- **Phase 0, foundation**: ✅ architecture, schema, permissions, design system, roadmap, market scan.
- **Phase 1, SaaS foundation**: ✅ mostly done. Pending: billing collection, plan upgrades/downgrades UI, grace-period enforcement, entitlement gating per module.
- **Phase 2, core operations**: ✅ mostly done. Done: people, classes, attendance, announcements, timetable, cover, leave, corrections. Pending: per-lesson registers.
- **Phase 3, academic engine**: ✅ assessments, portfolios, report cards and parent/learner views done.
- **Phase 4, finance**: ✅ fees, M-Pesa (simulated until Daraja keys), expenses, reconciliation done. Pending: reversals, deeper reports.
- **Phase 5, intelligence**: AI assistant over permission-scoped data via a provider-agnostic interface; forecasts labelled as estimates; human approval for consequential actions; every AI call audited.
- **Phase 6, advanced operations**: transport, boarding, library, inventory, HR/payroll, events, admissions.
- **Phase 7, higher education**: programmes, credit hours, registration, transcripts, GPA/CGPA, graduation.
- **Phase 8, mobile & scale**: PWA with offline queue, native apps, device integrations, multi-campus analytics.

## Integrations needing credentials or approvals
M-Pesa Daraja (go-live approval), SMS sender ID, WhatsApp Business Platform (Meta
verification), email domain (SPF/DKIM), RFID/biometric vendors, AI provider, KEMIS / KNEC
CBA (no public API confirmed, so plan file export first).

## Compliance before launch
Register as a data controller/processor with the ODPC, complete a DPIA (especially for
biometrics and location), publish privacy notices written for parents, define retention
schedules and export/deletion tooling, and penetration-test tenant isolation.
