# Frontend UI Audit — CreateCollabOrgView

**File:** `src/features/TeamCollaboration/components/CreateCollabOrgView/index.tsx` (1006 LOC)
**Date:** 2026-07-05
**Auditor:** Claude Code (frontend-ui-audit routing; `SKILL.md` absent — format from the 2026-07-04 batch)
**Change audited:** create/join form gained a third source (`cloud` — managed ORG2 Cloud `create_org`/`accept_invite`), a signed-out sign-in hint, and a `handleCloudSubmit` branch. Existing local/Supabase flow, banner, `missingRequiredFields` gating, and repo-scope picker unchanged.

## D1 — Raw HTML vs Design System

| Line                                                 | Element                                                            | Verdict          | Reason                                                                                                                                                                                                               | Suggested change |
| ---------------------------------------------------- | ------------------------------------------------------------------ | ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------- |
| 681–967                                              | `SectionContainer` / `SectionRow`                                  | keep with reason | Correct DS form primitives with `layout="vertical"` / `required`                                                                                                                                                     | —                |
| 687–694, 704–711, 903–910, 922–929                   | `SelectionGrid` (source / mode / identity / access)                | keep with reason | DS wizard primitive for card-choice; the cloud source was added as a 3rd option in the existing grid — no hand-rolled radio                                                                                          | —                |
| 740–748, 756–764, 774–782, 796–803, 810–816, 954–958 | `Input` fields                                                     | keep with reason | DS `Input` with controlled `value`/`onChange`/`placeholder`/`data-testid`/`style`                                                                                                                                    | —                |
| 669–678, 725–727, 820–848, 959–963                   | `Button`s (banner / sign-in hint / verify-copy-open / copy-invite) | keep with reason | DS `Button` with `size`/`variant`/`loading`/`disabled`                                                                                                                                                               | —                |
| 716–730                                              | Cloud sign-in hint (`rounded-md border bg-fill-2`, new)            | keep with reason | Reuses the SAME banner shape as the existing `create-org-cloud-banner` (L662) — neutral info card with an action button; deliberately mirrors the sibling so the two banners read as one family                      | —                |
| 973–1000                                             | `PANEL_FOOTER_TOKENS.container` footer                             | keep with reason | Uses the DS footer token wrapper (not a `footer={null}` modal — this is a full-view surface, not a dialog); cancel/submit are DS `Button`s; the missing-fields hint is the good "never silently disabled" affordance | —                |
| 859–874                                              | `CollapsibleSection` + `Markdown`                                  | keep with reason | DS collapsible + DS Markdown for the Supabase setup steps; unchanged                                                                                                                                                 | —                |
| 507, 518                                             | `Message.success` toasts (cloud create/join)                       | keep with reason | DS toast; same as sibling flows                                                                                                                                                                                      | —                |

## D2 — Arbitrary Tailwind Value vs Token

| Line | Value           | Verdict          | Reason                                                                                                  | Suggested change |
| ---- | --------------- | ---------------- | ------------------------------------------------------------------------------------------------------- | ---------------- |
| 658  | `max-w-[932px]` | keep with reason | Pre-existing form content-width cap (layout arbitrary value, not color); unchanged by this change       | —                |
| —    | (color values)  | keep with reason | No arbitrary color/hex/rgb; `text-warning-6`, `text-success-6`, `text-danger-6`, `bg-fill-2` all tokens | —                |

## D3 — Hardcoded Sizes / Colors

| Line                              | Value                                                             | Verdict          | Reason                                                            | Suggested change |
| --------------------------------- | ----------------------------------------------------------------- | ---------------- | ----------------------------------------------------------------- | ---------------- |
| 89–92                             | `COLLAB_FORM_CONTROL_STYLE = { width: "100%", maxWidth: "100%" }` | keep with reason | Hoisted inline style shared by every field; DS `Input` width knob | —                |
| 666, 722, 850, 889, 930, 937, 976 | `text-[12px]` bands                                               | keep with reason | Form body / hint bands consistent across the view                 | —                |

## D4 — Accessibility

| Line    | Element                                          | Verdict          | Reason                                                                                                                                                                               | Suggested change |
| ------- | ------------------------------------------------ | ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------- |
| 716–730 | Signed-out cloud sign-in hint                    | keep with reason | Text-bearing card with an actionable `Button`; not color-only; renders instead of a silently-disabled submit (`canSubmit` returns false when signed out, and this hint explains why) | —                |
| 973–984 | Missing-fields hint span                         | keep with reason | Text + `title` (full list on truncation); the intended "why is submit disabled" affordance                                                                                           | —                |
| 843–845 | `window.open(SUPABASE_SQL_EDITOR_URL, "_blank")` | keep with reason | Pre-existing external-link button (opens Supabase dashboard); label is visible text; unchanged                                                                                       | —                |
| 733–784 | `Input` fields                                   | keep with reason | Each `Input` sits under a `SectionRow label` (DS pattern renders an associated `<label>` for `Input`, a real labelable control — unlike `Select`)                                    | —                |

## D5 — Visual Patterns Observed

- **Info-banner card** (`flex flex-wrap items-center gap-2 rounded-md border border-border-1 bg-fill-2 px-3 py-2` + copy + action `Button`) — now used twice in this file (existing cloud-recommendation banner L662, new signed-out cloud hint L718) with identical structure. 2 in-file + the `Org2CloudSection` RECOMMENDED card is a near-cousin. Below the ≥3-identical forced-extraction bar; watch-list — if a 3rd identical banner appears, extract an `InfoBanner`/`CalloutCard` primitive.
- No new arbitrary-color or hand-rolled-control patterns introduced by the cloud-source change; it reused the existing `SelectionGrid` / `Input` / `Button` / banner vocabulary.

## Verdict counts

fix 0 · keep with reason 12 · abstract 0
