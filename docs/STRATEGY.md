# Owlbrain strategy: from school software to a network of schools

> **Owlbrain: the intelligence behind better education.**

## 1. First principles

Strip school management down to what is physically true:

1. **A school is a promise to a parent:** "your child is safe, present and learning."
   Everything else (fees, timetables, reports) exists to keep that promise.
2. **The scarce resource is attention, not data.** A principal in Embakasi already *has*
   the registers. What they lack is someone who reads all of them at 8:15 every morning and
   says "these four learners have missed six of the last ten days."
3. **Information decays fast.** An absence noticed the same morning is a phone call.
   Noticed at the end of term, it is a dropout. Value is a function of latency.
4. **Schools trust schools.** A head teacher believes another head teacher long before
   believing a vendor. Adoption spreads through peers, county associations and church/school
   sponsors, not ads.
5. **The phone is the computer.** Teachers, parents and many bursars live on Android phones
   with patchy data. If it does not work one-handed on a 4G phone, it does not exist.

From these: **Owlbrain wins by reducing time-to-insight and spreading through trust.**
Software that only stores records is a commodity (there are dozens in Kenya).
Software that *notices* things, and gets better as more schools join, is not.

## 2. What we borrow from companies that built networks

| Company | What they actually did | What Owlbrain takes from it |
|---|---|---|
| **Airbnb** | Turned strangers into trusted counterparts with verified profiles, two-sided reviews and identity checks; trust was the product. | Verified school profiles, opt-in directory, contact details revealed **only after both sides accept**. Later: verified school and teacher badges. |
| **Uber** | Made a fragmented, idle supply (cars) instantly available to demand through matching, with real-time state on both sides. | The **relief-teacher marketplace** (roadmap): when a teacher is absent at 7:45, Owlbrain already knows; match qualified, nearby, vetted relief teachers. Today, the attendance engine already suggests internal cover. |
| **Stripe** | Won developers by making the hard thing (payments) a few lines of code, with excellent docs and honest status pages. | Integrations (M-Pesa, SMS, KEMIS exports) behind clean, provider-agnostic interfaces; never pretend an integration works when it does not. |
| **Shopify** | Gave small merchants enterprise-grade tools, then a platform others build on (apps, themes). | Small schools get the same intelligence as elite ones. Later: a module/plugin model for partners (transport, library, assessments). |
| **Waze / Glassdoor** | "Give to get": you see aggregate data only if you contribute. | **Peer benchmarks** are visible only to schools that share their own anonymised aggregates. |
| **LinkedIn** | The profile is the atomic unit of the network; every profile makes the network more valuable. | Each school's network profile (headline, highlights, open to visits, resource sharing, joint events, teacher exchange). |

## 3. The Owlbrain Network (built: first slice)

**Directory.** Schools choose to be listed. They publish a headline, highlights and what
they are open to. Learner counts are shown only as coarse bands.

**Connections.** A listed school can invite another for a peer visit, resource sharing, a
joint event or a teacher exchange. Only the two schools see the request (RLS policy on
`network_connections`). Contact details appear only after acceptance. Every step is audited.

**Benchmarks.** "Is our attendance normal for a school like ours?" Owlbrain compares a school
with similar opted-in schools (same county when there are enough peers, otherwise the
country) on learner attendance, register completion and staff punctuality.
- **k-anonymity:** no answer for groups smaller than **5** peers.
- Only quartiles and the median are returned. A school's rank is rounded to the nearest 10%.
- No other school's figures, names or IDs ever appear in a benchmark response (tested).
- Off by default. Turning it on is a deliberate, audited decision by the owner/principal.

Why this matters: a principal who sees "your attendance is 86%, the county median is 92%"
has a reason to act this week, and a reason to tell another principal about Owlbrain.

## 4. Network effects, honestly

| Loop | Mechanism | Strength today |
|---|---|---|
| **Data network effect** | More sharing schools → tighter, more local benchmarks → more reason to share. | Real but small until there are ~5+ schools per county. Seed county by county. |
| **Cross-side (parents)** | Parents with children in two schools want one app. Families move schools; their history can follow with consent. | Medium term. Requires portable learner records with consent (DPA). |
| **Peer referral** | Accepted connections are warm introductions; the inviting school is the referrer. | Built into connections. Add referral credits to billing later. |
| **Marketplace** | Relief teachers, transport, uniforms, exam printing; liquidity per county. | Future. Only after trust and density exist. Do not launch empty marketplaces. |

**The cold-start plan:** win one county at a time (Nairobi, then Kiambu, Nakuru, Kisumu,
Mombasa). Partner with county heads' associations (KEPSHA / KESSHA chapters) and school
sponsors (dioceses, foundations, school groups) who can bring 10–50 schools at once. A
sponsor dashboard across its schools (multi-school management) is the wedge.

## 5. Moats, in order of durability

1. **Trust and compliance:** tenant isolation enforced by the database, DPA-grade consent,
   audit everywhere. Hard to retrofit, easy to lose. We never trade it for a demo.
2. **Network data:** benchmarks and, later, predictive models trained on (consented,
   aggregated) outcomes across many schools. A single-school vendor cannot copy this.
3. **Workflow depth:** CBC/CBE assessment, M-Pesa reconciliation and KNEC/KEMIS exports done
   right. Boring, local and painful, so competitors from abroad will not bother.
4. **Distribution:** sponsor and association partnerships.

## 6. What we will not do

- **No decorative AI.** Every insight shows its evidence, an owner and a recommended action.
  Consequential actions need human approval. AI reads only what the asking user may read.
- **No dark patterns** for network growth: no auto-listing, no contact scraping, no
  "invite all your contacts."
- **No selling learner data.** Ever. Aggregates exist to serve schools, not advertisers.
- **No country hardcoding in the core.** Kenya is the first configuration, not the architecture.

## 7. Next bets (ranked)

1. **Fees + M-Pesa reconciliation**: the reason schools pay. Biggest revenue lever.
2. **Parent SMS for absences** (provider integration). Turns insights into same-day action.
3. **Sponsor / multi-school dashboard**: the distribution wedge for the network.
4. **CBE assessment engine** with portfolio evidence: the reason teachers open the app daily.
5. **Relief-teacher matching** inside a school group, then across the network.
6. **Natural-language analytics** ("which Grade 7 learners missed more than 3 days this
   month?"), permission-scoped and audited, via a provider-agnostic AI interface.
