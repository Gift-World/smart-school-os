# Roles & Permissions

Code checks **permission keys**, never role names. Roles are rows in `roles`
(per institution) holding a list of keys plus the dashboard they land on.
The catalog lives in `server/src/authz/permissions.ts`.

## Permission catalog

| Key | Meaning |
|-----|---------|
| `institution.manage` | Edit institution profile, branding, type |
| `roles.manage` | Create/edit roles and their permissions (Settings → Roles & permissions) |
| `users.invite` | Invite staff / guardians to sign in |
| `academics.manage` | Academic years, terms/semesters, levels, learning areas/subjects |
| `classes.view` / `classes.manage` | See / create classes, assign class & subject teachers |
| `staff.view` / `staff.manage` | Staff directory / create & edit staff |
| `students.view` | All learners in the institution |
| `students.view.assigned` | Only learners in classes the user teaches |
| `students.manage` | Register / edit learners and guardians |
| `attendance.policy.manage` | Attendance rules, methods, kiosk |
| `attendance.record` | Take registers for assigned classes |
| `attendance.record.any` | Take/correct registers for any class |
| `attendance.view` | Institution-wide attendance views |
| `attendance.staff.view` | Staff clock-in records |
| `attendance.clock` | Clock in/out personally |
| `attendance.kiosk` | Open the QR gate kiosk |
| `announcements.publish` / `announcements.view` | Publish / read |
| `insights.view` / `insights.manage` | See / acknowledge & resolve insights |
| `audit.view` | Read the audit log |
| `subscription.view` | Plan, entitlements, billing history |
| `network.view` | Owlbrain Network: directory and peer benchmarks (owner, principal, deputy) |
| `network.manage` | Opt in, edit the school profile, send and answer connection requests (owner, principal) |
| `children.view` | Guardian: linked learners only |
| `self.view` | Learner: own records only |

## System role templates (seeded per institution, editable)

| Role | Dashboard | Key permissions |
|------|-----------|-----------------|
| Owner / Proprietor | principal | everything incl. subscription, audit |
| Principal / Headteacher | principal | all operational permissions |
| Deputy Principal | principal | operations except institution/roles/subscription |
| Teacher / Lecturer | teacher | classes.view, students.view.assigned, attendance.record, attendance.clock, announcements.view |
| Finance / Bursar | staff | students.view, attendance.clock, subscription.view (finance perms arrive in Phase 4) |
| HR Officer | staff | staff.view, staff.manage, attendance.staff.view, attendance.clock |
| Registrar | staff | students.view, students.manage, classes.view |
| Parent / Guardian | parent | children.view, announcements.view |
| Learner | student | self.view, announcements.view |

Other roles in the brief (librarian, nurse, transport, security, boarding,
storekeeper, receptionist, HoD, exam officer…) are created as custom roles from the
same catalog as their modules land. **Platform super admin** is a flag on the global
user (`users.is_platform_admin`), not a tenant role, and does not grant access to
learner records.

## Scope rules
- Tenant scope is enforced by Postgres RLS (see ARCHITECTURE.md §4).
- Within a tenant, scope keys (`.assigned`, `children.view`, `self.view`) are enforced
  in service queries and covered by tests (`server/tests/api.test.ts`).
