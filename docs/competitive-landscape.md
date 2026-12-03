# Smart School OS - Competitive Landscape (Kenya, Africa, International)

Research date: 2026-12-03. Method: standard web searches plus vendor page reads. Vendor-claimed figures are marked "claimed". Anything not found is marked "unverified" or omitted. Pricing is almost never public in this market.

## 1. Summary

- Kenya's market is split: Zeraki (analytics-led, large claimed footprint) at one end, and many small vendors (Cloud School System, Elimu SMS, ShulePro, Bunifu, OpenEduCat) selling fees/academics suites at the other. No dominant all-segment (primary to university) multi-tenant platform was found.
- M-Pesa fee collection (Daraja STK Push, paybill/till reconciliation) is already a standard claim among mid-tier vendors (Cloud School System, Elimu SMS, OpenEduCat). "M-Pesa-native" alone is not a differentiator; depth (reconciliation, B2C refunds, bursar workflows, audit trail) must be.
- Zeraki's public pages show attendance only as phone-based tracking by teachers, not verified QR/RFID/biometric attendance. I found no vendor documenting offline, hardware-verified attendance as a core feature (absence of evidence, not proof of absence).
- Pricing is rarely published. Only Teachmint (about $5/user/yr "Basic" per one aggregator, contradicted by others) and OpenEduCat Community Edition ($0 licence, self-host) have any public figure found.
- Government systems are in flux: KEMIS is replacing NEMIS (stated go-live 9 Jan 2026), UPI is the learner key, KNEC's CBA portal (cba.knec.ac.ke) handles SBA registration/upload/verification, and ODPC has education-sector and children's-data guidance.
- University segment: Kenyan universities appear to use custom or unnamed ERPs (e.g. MKU is moving to a custom-built "UnIRP"). No evidence found of Kuali or ABNO/Dynamics-based systems at Kenyan universities (unverified). KUCCPS is developing a HEMIS.
- TVET: TVETA's TVET-MIS is being introduced; only about 25% of TVET institutions reportedly had information management systems (TVETA assessment, Feb 2025). Under-served, with little visible vendor competition.
- Data Protection Act compliance is mostly absent from vendor marketing. OpenEduCat's Kenya page claims in-country hosting and school-as-controller framing; I found no vendor publishing DPA 2019 compliance documentation.

## 2. Competitor table

| Name | Segment | Key features (as stated by sources) | Pricing (public) | Strengths | Weaknesses / gaps |
|---|---|---|---|---|---|
| Zeraki (Analytics, Finance, Learning; Timetables/Marketplace per third parties) | Primary and secondary, Kenya-led; site lists 10 countries | Analytics: phone exam-score upload, SMS report cards, bulk SMS, phone attendance tracking. Finance: cashflow summaries, receipting, pledges, expenses, reporting. Learning: digital learning (Safaricom M-Pesa/airtime billing partnership) | None found; "not public" per aggregators. A rival's sheet cites a per-student figure (unreliable, not used) | Brand and scale (claims vary: 4,000+ to 5,800 Kenyan schools; 2.5M+ students claimed), Acumen-backed ($1.8M seed 2022), Safaricom tie | M-Pesa collection inside Finance not confirmed (unverified); no verified-hardware attendance found; no TVET/university offering found; no DPA material found |
| Cloud School System | Mostly private primary and secondary | Admin/communication, Accounts/Finance, Academic modules; parent portal, transport, library, online learning, branded app; M-Pesa paybill/till auto-posting by admission number, Airtel Money, banks, cards; Xero/QuickBooks on Full Suite; CBC, 8-4-4, IGCSE | Two plans named (Finance Suite, Full Suite); prices not on page | Fees automation, accounting integration; claims 500+ Kenyan schools (self-reported) | Attendance not mentioned on page; no insights layer described; claims unverified |
| Elimu SMS | Schools, Kenya | Per Capterra listing: fees, M-Pesa (STK Push, Paybill, Till, payment links), report cards, payroll, 23 modules, runs on school server | Not stated in listing | Broad modules, M-Pesa depth | 0 reviews on Capterra; server-hosted rather than multi-tenant SaaS per listing; page not directly fetchable (403) |
| ShulePro (Ennovate, est. 2015 per directories) | Primary and secondary, bursar/accounts-led | School management plus accounting; payroll, ID card printing, multi-school | None found | Accounting focus, long-lived | Directory data only (unclaimed profile); no verified CBC/attendance/analytics claims; vendor site not read |
| OpenEduCat (Kenya pages) | Schools, colleges, universities | Claims: CBC rubrics, KCPE/KJSEA/KCSE tracking, NEMIS-format exports (no certification claimed), M-Pesa Daraja STK/C2B/B2C refunds, KUCCPS import (university page), hosting in Kenya or AWS af-south-1 | Community Edition $0 (LGPLv3), 15-day trial; paid tiers unpublished | Open source, multi-segment, transparent deployment | Global product localized via marketing pages; claims vendor-stated; implementation burden on school/partner |
| Bunifu ERP | Schools, Kenya | Student information and finance automation (2018 Techweez article) | None found | Early Kenyan ERP | Current status unverified |
| SchoolPay / SchoolPay ERP (Uganda) | Schools, Uganda | Payments plus ERP (finance, admissions, academics, attendance); nearly 11,000 schools and 20+ bank/telco partners (claimed) | None found | Payments-first distribution via banks/telcos | Uganda-focused; Kenya presence unverified |
| Edves, SchoolAdminPlus, Schulup (Nigeria; SchoolAdminPlus also Ghana) | K-12, West Africa | Admin, fees, academics, parent engagement; SchoolAdminPlus claims 1,000+ schools with attendance, fees, SMS/WhatsApp | None found | Mobile-first parent messaging | Not Kenya-ready (no M-Pesa/CBC/KEMIS evidence); details from rankings/press, unverified |
| Teachmint (India; reference) | K-12 and coaching, mainly India | School ERP, LMS, hardware (teaching boards) | Software Advice: Basic $5/user/yr annual; Capterra UK: contact vendor; G2 shows a hardware product at INR 150,000 (not ERP). Inconsistent | Very low per-user price signal; bundled hardware | No Africa adaptation found |
| PowerSchool (US; reference) | K-12 SIS, district scale | SIS, assessment, learning products | No public pricing (G2) | Enterprise depth | Not localized for Kenya; enterprise sales model |
| Classter (EU; reference) | K-12 through higher ed | Unified SIS/LMS/finance (not verified this session) | Upon request; no free plan (SaaSworthy) | Multi-segment in one platform | Africa presence unverified |
| Fedena (reference) | K-12 | Not researched this session | Unverified | n/a | Unverified; omitted from analysis |

Kuali, ABNO/Dynamics-based university ERPs, and "eSchool"-branded Kenyan products were searched and not verified in Kenyan use; intentionally not listed as competitors.

## 3. Government and regulatory systems

| System | What it is | Implication for Smart School OS |
|---|---|---|
| KEMIS | Replacing NEMIS; consolidates ECDE-to-university data; parent mobile app; anti-capitation-fraud goal. Stated go-live 9 Jan 2026; ~5.06M primary learners reported as of 10 Nov 2026; failure to enter learners reportedly can affect capitation; ~13,000 schools flagged for flawed onboarding data (news) | Sync/export of learner and staff records. No public API docs found (unverified); plan file import/export and reconciliation reports first |
| NEMIS (legacy) | Issues and uses UPI as learner identifier (older guides, may be outdated) | Keep UPI as a first-class learner key |
| UPI / Maisha Namba | UPI meant to link to civil registration; Maisha Namba integration planned | Design learner identity to carry UPI and later Maisha Namba |
| KNEC CBA portal (cba.knec.ac.ke) | School-based assessment: heads register learners, teachers submit SBA scores, principals verify (2026 verification deadline 30 Jul 2026); school-specific reports on headteacher profile | High value: capture SBA in-app with KNEC-format export and completeness checks. Public API unverified; assume manual upload. SBA weighting reports conflict, confirm with KNEC |
| KUCCPS | Public university/college placement; developing HEMIS incl. biometrics | Admissions import for universities/TVET |
| TVETA / TVET-MIS | Annual returns (enrolment, graduation, dropout); TVET-MIS being introduced | TVET reporting pack |
| TVET CDACC | Competency assessment and certification council | Likely relevant to CBET records; integration unverified |
| ODPC guidance: Education Sector (Dec 2023); Processing Children's Data (2025) | Sector guidance under Data Protection Act 2019 covering schools and higher education | Treat institutions as controllers and Smart School OS as processor; expect DPIAs, DPO, registration, extra care for children's and biometric data. I could not read the PDF text, so exact obligations are unverified (commentary only) |
| Safaricom Daraja | M-Pesa STK Push, C2B, B2C APIs | Core payment rails |

## 4. Market gaps Smart School OS can exploit

1. Verified attendance: no competitor found documenting QR/RFID/biometric attendance with offline-first sync.
2. Principal insights command center: Zeraki is exam-analytics heavy; no cross-domain rule-based/AI alerts (attendance vs fees vs performance) found from any Kenyan vendor.
3. One platform across segments: vendors cluster in primary/secondary; TVET and universities rely on custom ERPs or generic open source.
4. TVET: low information-system adoption and an emerging TVET-MIS, little visible vendor focus.
5. Compliance as a feature: DPIA templates, consent records, retention rules, processor agreements, audit logs, Kenyan data residency are not visible in competitor marketing.
6. Government reporting readiness: KEMIS and KNEC export packs; KEMIS data-quality problems create demand for clean-data tooling.
7. M-Pesa depth, not presence: reconciliation exceptions, sibling/term splits, B2C refunds, bursar audit trail.
8. Role-specific dashboards (principal, bursar, deputy, class teacher, parent, board): not documented by competitors in sources read.

## 5. Positioning recommendation and pricing observations

Positioning: "The verified, compliant operating system for Kenyan institutions, from CBC primary to university, with the principal's command center." Lead with trust (verified attendance plus DPA compliance), then clear money flow (M-Pesa reconciliation), then insight. Do not lead with "M-Pesa" or "CBC support" alone; both are table stakes.

Pricing observations:
- Public pricing is the exception; competitors use "contact us" or unpriced plan names. Transparent per-learner pricing could itself differentiate (assumption; test with schools).
- Low-end anchors: OpenEduCat Community ($0 self-host) and Teachmint's reported ~$5/user/yr. Per-user pricing at that level implies thin margins in Kenya; hardware and payments revenue likely matter.
- Plausible model (recommendation, not a verified benchmark): per-active-learner per-term subscription with modules (Finance, Attendance hardware, Insights, TVET/University); hardware sold or leased; optional small M-Pesa fee passed to the school. Validate against Daraja/Safaricom cost structure and willingness to pay.
- Cloud School System's Finance Suite vs Full Suite split suggests schools accept staged purchase starting from fees.
- Universities/TVET likely need annual institutional pricing plus implementation fees; no public benchmark found.

Validation to-dos: interview 10+ schools on Zeraki/Cloud School; request demos; confirm KEMIS and CBA data-exchange options with MoE/KNEC; read the ODPC notes in full with counsel; read Fedena, Classter, Elimu SMS, ShulePro vendor sites directly (not fully read here).

## 6. Sources

- Zeraki: https://zeraki.app/ ; https://www.zeraki.app/zeraki-analytics ; https://techcrunch.com/2022/12/08/zeraki-a-kenyan-edtech-providing-digital-solutions-for-school-admin-raises-1-8m/amp/ ; https://acumen.org/investment/zeraki-analytics ; https://safaricom.co.ke/media-center-landing/press-releases/safaricom-partners-with-zeraki-learning-for-digital-learning-platform
- Cloud School System: https://cloudschool.co.ke/?p=18800
- Elimu SMS: https://www.capterra.co.za/software/1109566/Elimu-SMS (via search snippet; direct fetch 403)
- ShulePro: https://softwarereview.com/s/shulepro ; https://www.sourceforge.net/software/compare/ShulePro-vs-eduWare
- OpenEduCat: https://openeducat.org/solutions/school-management-system-kenya/ ; https://openeducat.org/university-management-software-in-kenya/
- Bunifu ERP: https://techweez.com/2018/03/05/bunifu-erp-for-schools/
- Africa: https://schoolpay.co.ug ; https://sourceforge.net/software/school-management/africa/ ; https://www.legit.ng/education/1725610-top-10-school-management-systems-nigeria-what-schools-choosing-one/
- International: https://capterra.com/p/163105/Teachmint/ ; https://www.softwareadvice.com/student-engagement/teachmint-profile ; https://www.g2.com/products/teachmint-g2/pricing ; https://www.saasworthy.com/product/classter/pricing ; https://www.g2.com/compare/powerschool-sis-vs-teachmint-g2
- KEMIS/NEMIS: https://citizen.digital/article/govt-rolls-out-kemis-to-replace-nemis-in-push-for-data-driven-education-reform ; https://educationnews.co.ke/?p=495115 ; https://www.biometricupdate.com/202505/kenya-to-harmonize-education-sector-data-through-maisha-namba-id-integration ; https://nation.africa/kenya/news/education/kemis-under-scrutiny-over-capitation-messy-grade-10-selection-5593054
- KNEC CBA: https://peopledaily.digital/news/knec-kicks-off-grade-10-learner-registration-on-cba-portal-sets-july-30-deadline ; https://www.kenyans.co.ke/news/124607-knec-directs-principals-register-grade-10-learners-sba-portal-july-30 ; https://www.the-star.co.ke/news/2026-07-03-knec-verify-kpsea-kjsea-sba-scores-by-july-30
- Universities/KUCCPS: https://allafrica.com/stories/202505120402.html ; https://su-plus.strathmore.edu/items/cf8f8fe5-d53b-4d70-b016-193a33952985/full ; https://www.standardmedia.co.ke/business/amp/education/article/2001473491/kuccps-eyes-new-data-system-to-ease-student-placement
- TVET: https://www.tveta.go.ke/wp-content/uploads/2025/11/TVET_Annual_Returns_Report_2024.pdf ; https://www.tveta.go.ke/wp-content/uploads/2025/06/Information-Management-Practices_Final_0.04.25.pdf
- ODPC: https://www.odpc.go.ke/wp-content/uploads/2024/02/ODPC-Guidance-Note-for-the-Education-Sector.pdf ; https://www.odpc.go.ke/wp-content/uploads/2025/11/ODPC-–-Guidance-Note-for-Processing-Childrens-Data.pdf ; https://bowmanslaw.com/insights/kenya-office-of-the-data-protection-commissioner-recently-issued-new-guidance-notes-for-the-health-education-digital-credit-providers-and-communication-sectors/
