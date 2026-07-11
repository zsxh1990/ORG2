# Frontend UI Audit — CloudOrgPanelView (index)

**File:** `src/engines/ChatPanel/panels/CloudOrgPanelView/index.tsx` (580 LOC)
**Date:** 2026-07-05
**Auditor:** Claude Code (frontend-ui-audit routing; `SKILL.md` absent — format from the 2026-07-04 batch)
**Change audited:** panel gained a per-org DEFAULT sync-level `Select` (§13.4) and now composes the new `CloudInvitesCard` / `CloudMembersSection` / `CloudOrgSettingsSection`; the inline read-only members `<ul>` (07-04 keep) was replaced by `CloudMembersSection`. Repo-scope quota / cooling UI unchanged.

## D1 — Raw HTML vs Design System

| Line                      | Element                                                                | Verdict          | Reason                                                                                                                                              | Suggested change                                                     |
| ------------------------- | ---------------------------------------------------------------------- | ---------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| 369–422                   | `SectionContainer` / `SectionRow`                                      | keep with reason | Correct DS layout primitives; same structure as sibling `CollabOrgPanelView`                                                                        | —                                                                    |
| 412–419                   | Default-access `Select` (new)                                          | keep with reason | DS `Select` with `options`/`size`/`onChange`/`dataTestId`; per-option `dataTestId`s on the mode options; correct choice over a hand-rolled dropdown | —                                                                    |
| 424–426, 439–446, 563–571 | `CloudInvitesCard` / `CloudMembersSection` / `CloudOrgSettingsSection` | keep with reason | Extracted management sections composed here; audited separately in `ManagementSections.md`                                                          | —                                                                    |
| 349–356                   | Plan badge `<span rounded-full bg-primary-1>`                          | keep with reason | Micro plan pill; unchanged from the 07-04 audit (same watch-list soft plan-pill pattern, below the forced-extraction bar)                           | Fold into a shared `Tag`/`PlanBadge` preset if a 3rd plan pill lands |
| 466–498, 540–557          | Repo-scope list containers ×2 (admin editor + read-only)               | keep with reason | Unchanged from 07-04; duplicated verbatim between the two branches of the same section — optional in-file `ScopeListShell` wrapper                  | —                                                                    |
| 480–493                   | Remove-scope `Button`                                                  | keep with reason | DS `Button variant="secondary" size="small"` with visible label                                                                                     | —                                                                    |
| 504–514                   | Scope-cap hint (`rounded-lg bg-warning-1`)                             | **abstract**     | The cross-file soft-warning-hint sweep from 07-04 (still ≥5 sites); unchanged                                                                       | Extract shared soft-hint primitive (see D5)                          |

## D2 — Arbitrary Tailwind Value vs Token

| Line | Value                                   | Verdict          | Reason                                                                                                                                  | Suggested change |
| ---- | --------------------------------------- | ---------------- | --------------------------------------------------------------------------------------------------------------------------------------- | ---------------- |
| 417  | `max-w-[240px]` (default-access select) | keep with reason | Caps the new select width; layout arbitrary value (not color); consistent with the `max-w-[280px]` field caps elsewhere in this feature | —                |
| —    | (color values)                          | keep with reason | No `bg-[var(--…)]`/hex/rgb; all colors semantic tokens (`bg-warning-1`, `text-primary-6`, `text-success-6`, …)                          | —                |

## D3 — Hardcoded Sizes / Colors

| Line             | Value                    | Verdict          | Reason                                                    | Suggested change |
| ---------------- | ------------------------ | ---------------- | --------------------------------------------------------- | ---------------- |
| 348              | `text-[14px]` heading    | keep with reason | Panel heading band; matches `CollabOrgPanelView`          | —                |
| 351              | `text-[11px]` plan badge | keep with reason | Micro badge band                                          | —                |
| 360, 374, 409, … | `text-[12px]` body copy  | keep with reason | Detail-panel body band used consistently across the panel | —                |

## D4 — Accessibility

| Line    | Element                                   | Verdict          | Reason                                                                                                                                                                                                                    | Suggested change                                                         |
| ------- | ----------------------------------------- | ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| 400–421 | Default-access `Select` in a `SectionRow` | keep with reason | Labelled by the `SectionRow label` + a help `<p>` above it; but the label/help are not programmatically tied (DS `Select` has no `aria-labelledby`/`aria-label`) — the cross-cutting DS-`Select` gap, not introduced here | Config-level: add `aria-label`/`aria-labelledby` to DS `Select` (see D5) |
| 527–536 | Saved / error status `<span>`             | keep with reason | Text + color (not color-only); inline next to the save button                                                                                                                                                             | Consider `role="status"` in a panel-wide pass                            |
| 504–514 | Scope-cap hint                            | keep with reason | Text-bearing; non-interactive                                                                                                                                                                                             | —                                                                        |

## D5 — Visual Patterns Observed

- **Soft-filled warning hint** (`rounded-lg bg-warning-1 px-3 py-2 text-[12px] text-warning-6`) — the same cross-file sweep the 07-04 batch tracked (≥5 sites); the scope-cap hint here is unchanged. Config-level `InlineAlert soft` / `SoftHint` decision, now with a `danger` sibling in `JoinCloudOrgDialog`.
- **Unlabelled DS `Select`** — the new default-access select inherits the repo-wide `Select` accessible-name gap. Single config-level fix (add `aria-label`/`aria-labelledby` to DS `Select`) settles this, `ManagementSections`, and `CloudSyncLevelDialog` at once. Do **not** patch per-site.
- **Soft plan/status pill** — unchanged watch-list from 07-04.

## Verdict counts

fix 0 · keep with reason 12 · abstract 1 (warning-hint sweep, cross-file — same instance as 07-04)
