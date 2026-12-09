# Owlbrain design system

Premium enterprise SaaS meets friendly edtech. Calm, confident, fast. Every screen
answers a question, and nothing is decorative, including the AI.

## Brand
- **Name:** Owlbrain. **Tagline:** The intelligence behind better education.
- **Mark:** a navy tile with three light-blue timetable lines and one green dot: a
  learner noticed in time (`LogoMark`, `Logo` in `web/src/components/ui.tsx`; favicon in `index.html`).

## Colour (`web/tailwind.config.js`)
| Token | Value | Use |
|---|---|---|
| `navy` | #101B2D (+ 800/700/600/400 steps) | Sidebar, hero bands, text (`ink`) |
| `brand` | `rgb(var(--brand))`, default Electric Blue #2563EB | Primary actions and focus. A school may set its own colour. |
| `sky` | #60A5FA / `sky-soft` #EAF3FF | Accents on navy, highlights, empty-state chips |
| `growth` | #16A34A / `growth-soft` | Success, "good" status, consent on |
| `surface` | #FFFFFF / sunken #F8FAFC / line #E4E9F1 | Cards, page background, borders |
| `warn` / `bad` | amber / red | Status only, never decoration |

Backgrounds are flat. The only gradient is the hero heading text (`.hero-text`, white → #9B9B9B on navy).

## Type
One typeface: **Manrope** (400–700; never 900, never italic). Every text element uses a
named style from `web/src/index.css`, all on Tailwind's scale:

`heading-1…6` (60 → 20px, semibold) · `title-1…5` (20 → 12px, medium) ·
`body-3…6` (16/14px) · `caption-3…5` (12px) · `eyebrow` (12px uppercase labels).

Headings use `text-wrap: balance`, paragraphs `text-wrap: pretty`. Copy avoids hyphens
inside sentences, uses sentence case, and system messages say what happened and what to do next.

## Space, radius, elevation
- Spacing from the 4px scale (4, 8, 12, 16, 24, 32, 40, 48, 64, 80, 96).
- Radius: inputs and buttons `rounded-xl` (12px), cards 16px, hero bands and modals 24px.
  Nested shapes follow *inner = outer − gap*.
- Shadows: `card` (resting), `pop` (menus, hover lift), `lift` (primary button hover).

## Motion
Curve `ease-out` = `cubic-bezier(0.22,1,0.36,1)`; 300ms for colour/opacity, 500–700ms for
movement. Only `transform` and `opacity` animate. `animate-rise` (lift + fade),
`animate-fade`, `<Reveal>` (IntersectionObserver, once). Under `prefers-reduced-motion`
everything appears instantly.

## Icons
Phosphor (`@phosphor-icons/react`) through `web/src/components/icons.tsx`, so screens
import descriptive names and the family can change in one place.

## Components (`web/src/components/ui.tsx`)
Button (primary, secondary, ghost, danger, light; sm/md/lg; loading), Field, Input,
Select, Checkbox, **Toggle** (consent switches), Card, PageHeader (with eyebrow), Stat,
Badge, Progress, Avatar, Alert, Modal (bottom sheet on mobile), Toast, EmptyState,
ErrorState, Skeleton, Spinner (layout-shaped skeleton), CopyField, Logo, Reveal.

## Experiences by role
| Role | Shell | Feel |
|---|---|---|
| Principal / deputy | Navy sidebar workspace, ⌘K command bar, navy greeting band | Command center: "what needs me today?" |
| Teacher | Same workspace, fewer items | My classes, one-tap registers, learners to follow up |
| Bursar / HR / registrar | Workspace | Task lists for their module |
| Parent | Mobile-first portal, no admin chrome | One child per card, today's status first |
| Learner | Portal; larger, friendlier cards for younger learners | Encouraging, never punitive |
| Platform admin | Platform console | Tenants and plans, no learner data |

## Patterns
- **Every page has loading, empty, error and success states.**
- **Charts answer a management question**, used as the card title.
- **Insights** always show what happened, why it matters, the evidence, a recommended
  action, an owner and a status.
- **Unbuilt modules** are labelled with their phase. No fake buttons or numbers.
- **Consent UI** uses toggles with a plain explanation of exactly what is shared.
- **Phone-first registers:** large P/L/A/E targets, "mark rest present", sticky save bar.

## Pending
Dark mode, Swahili localisation, a formal accessibility audit (WCAG 2.2 AA target), and
restyling the remaining module pages (people, attendance, setup) with the named text styles.
