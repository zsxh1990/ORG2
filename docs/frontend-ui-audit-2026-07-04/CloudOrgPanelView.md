# Frontend UI Audit — CloudOrgPanelView

**File:** `src/engines/ChatPanel/panels/CloudOrgPanelView/index.tsx` (449 LOC)
**Date:** 2026-07-04
**Auditor:** Claude Code (frontend-ui-audit routing; SKILL.md missing from `~/.orgii/skills/` — format follows the 2026-07-01 batch)
**Change audited:** shared-sessions list removed (moved to sidebar `cloudSessionsSection`); repo-scope quota UI, cooling rows, scope-cap hint remain.

## D1 — Raw HTML vs Design System

| Line    | Element                             | Verdict          | Reason                                                                                                                                                                                                                                          | Suggested change                                                       |
| ------- | ----------------------------------- | ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| 270–441 | `SectionContainer` / `SectionRow`   | keep with reason | Correct DS layout primitives for detail panels; same structure as `CollabOrgPanelView`                                                                                                                                                          | —                                                                      |
| 360–373 | `Button` (remove scope)             | keep with reason | DS `Button variant="secondary" size="small"` with visible label — correct for per-row destructive-ish action here                                                                                                                               | —                                                                      |
| 396–406 | `Button` (save scopes)              | keep with reason | DS primary small with `loading`/`disabled` wired to `savingScopes`/`scopesDirty`                                                                                                                                                                | —                                                                      |
| 251–257 | Plan badge `<span rounded-full …>`  | keep with reason | Micro plan/status pill; same shape as `GatewayAgentCard` badge and `CollabOrgPanelView/MetadataSections` pill. DS `Tag size="mini" pill` could host it but the primary-1/primary-6 soft fill is not a `Tag` preset — watch-list, not a lone fix | Fold into a shared `PlanBadge`/`Tag` preset if a 3rd plan pill appears |
| 308–323 | Raw `<ul>/<li>` members list        | keep with reason | Non-interactive read-only list; `m-0 list-none p-0` reset; no DS list primitive targets plain two-column text rows (`TeamMemberTable` is a full table, overkill for a read-only panel)                                                          | —                                                                      |
| 384–394 | Scope-cap hint `<div bg-warning-1>` | **abstract**     | Soft filled warning hint (`rounded-lg bg-warning-1 px-3 py-2 text-[12px]`) now appears ≥5× repo-wide — see D5 sweep candidate                                                                                                                   | Extract shared soft-hint primitive (see D5)                            |

## D2 — Arbitrary Tailwind Value vs Token

| Line | Value  | Verdict          | Reason                                                                                                                                                 | Suggested change |
| ---- | ------ | ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------- |
| —    | (none) | keep with reason | No `bg-[var(--…)]`, hex, or rgb arbitrary color values in this file; all colors are semantic tokens (`bg-warning-1`, `text-text-3`, `bg-primary-1`, …) | —                |

## D3 — Hardcoded Sizes / Colors

| Line             | Value                                                 | Verdict          | Reason                                                                                                                                | Suggested change                                                                 |
| ---------------- | ----------------------------------------------------- | ---------------- | ------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| 249              | `text-[14px]`                                         | keep with reason | Panel heading size; matches `CollabOrgPanelView` header band                                                                          | —                                                                                |
| 252              | `text-[11px]` (plan badge)                            | keep with reason | Micro badge typography band shared with `GatewayAgentCard` / `MetadataSections` pills                                                 | —                                                                                |
| 261, 275, 341, … | `text-[12px]` (body copy)                             | keep with reason | Detail-panel body band used consistently across `CollabOrgPanelView` sections; not a one-off                                          | —                                                                                |
| 346, 420         | `rounded-xl border … bg-bg-2` scope-list container ×2 | keep with reason | Duplicated verbatim between the admin editor branch and the read-only branch of the SAME section; both must render `coolingRowsBlock` | Optional in-file `ScopeListShell` wrapper to keep the two branches from drifting |
| 225              | `text-[12px] text-text-3` cooling row                 | keep with reason | Same list-row band as sibling scope rows                                                                                              | —                                                                                |

## D4 — Accessibility

| Line    | Element                       | Verdict          | Reason                                                                                                                                                                                                       | Suggested change                                                       |
| ------- | ----------------------------- | ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------- |
| 360–373 | Remove-scope `Button`         | keep with reason | Visible text label (`removeRepoScope`); no icon-only ambiguity                                                                                                                                               | —                                                                      |
| 357     | Truncated scope path          | keep with reason | `title={path}` exposes the full path on truncation                                                                                                                                                           | —                                                                      |
| 407–416 | Saved / error status `<span>` | keep with reason | Status is color + text (not color-only); rendered inline next to the button that produced it. `aria-live` would improve SR timing but matches the panel-wide convention (`CollabOrgPanelView` does the same) | Consider `role="status"` on the saved/error spans in a panel-wide pass |
| 384–394 | Scope-cap hint                | keep with reason | Text-bearing (not color-only); non-interactive                                                                                                                                                               | —                                                                      |

## D5 — Visual Patterns Observed

- **Soft filled warning hint** (`rounded-lg bg-warning-1 px-3 py-2 text-[12px] text-warning-6|7`) — also seen in: `SessionShareDialog` (L121, `text-warning-7`, `text-[11px]`), `CollabOrgPanelView/SessionsSection` (L85, L100, `text-warning-7`), `CollabOrgPanelView/SettingsSection` (L69, `text-warning-7`), this file (L386, `text-warning-6`). That is ≥5 sites → **abstract candidate**. Note: the second in-file occurrence flagged in the task brief (retention-upgrade banner) no longer exists here — the retention-expired path moved to a `Message.error` toast in `cloudSessionsSection.tsx`, so the in-file duplication resolved itself; the cross-file sweep still stands. Two extra findings the sweep should settle: (1) tone drift — `text-warning-6` vs `text-warning-7` across the five sites; (2) DS `InlineAlert` exists but is outline-only by design, so either add a `filled`/`soft` variant to `InlineAlert` or introduce a small `SoftHint` primitive. **Do not fix site-by-site** — config-level decision for the user.
- **Soft plan/status pill** (`rounded-full bg-primary-1 px-2 py-0.5 text-[11px] font-medium text-primary-6`) — also seen in `GatewayAgentCard` (warning tones) and `MetadataSections` (2–3 sites). Watch-list; below the ≥3-identical bar for a forced extraction.

## Verdict counts

fix 0 · keep with reason 13 · abstract 1 (warning-hint sweep, cross-file)
