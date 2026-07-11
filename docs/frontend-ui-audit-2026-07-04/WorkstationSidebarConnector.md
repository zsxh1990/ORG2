# Frontend UI Audit — WorkstationSidebarConnector

**File:** `src/scaffold/NavigationSidebar/connectors/WorkstationSidebarConnector/index.tsx`
**Date:** 2026-07-04
**Auditor:** Claude Code (frontend-ui-audit routing)
**Change audited:** cloud "Team sessions" section wiring (tagged-session inclusion, threaded dedupe, member filter state, disabled-row tooltip wrapper, dropdown portal mount). Mostly logic; UI surface is small.

## D1 — Raw HTML vs Design System

| Line       | Element                                                | Verdict          | Reason                                                                                                                                                                                                                                                      | Suggested change                                                                         |
| ---------- | ------------------------------------------------------ | ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| ~872–880   | `<div title={…}>` wrapper for disabled cloud rows      | keep with reason | The sidebar row primitive has no tooltip slot for disabled rows; native `title` is the zero-dependency explanation channel and the in-code comment records the tradeoff. DS `Tooltip` around every row would add hover-state cost to a virtualized-ish list | If the row primitive grows a `disabledReason`/tooltip slot, migrate and drop the wrapper |
| ~1071–1074 | `{cloudMemberFilterDropdown}` portal mount             | keep with reason | Renders the portal node once next to the sync-engine mounts, mirroring `CollabShareImportDialog` placement                                                                                                                                                  | —                                                                                        |
| ~768–778   | Cloud items appended after `decorateSessionRowActions` | keep with reason | Deliberate: cloud rows carry their own Replay/Fork `rowActions` and must not receive local-session row decoration; comment documents the ordering                                                                                                           | —                                                                                        |

## D2 — Arbitrary Tailwind Value vs Token

| Line | Value  | Verdict          | Reason                                             | Suggested change |
| ---- | ------ | ---------------- | -------------------------------------------------- | ---------------- |
| —    | (none) | keep with reason | The diff adds no class strings at all in this file | —                |

## D3 — Hardcoded Sizes / Colors

| Line | Value  | Verdict          | Reason                        | Suggested change |
| ---- | ------ | ---------------- | ----------------------------- | ---------------- |
| —    | (none) | keep with reason | No sizes/colors in the change | —                |

## D4 — Accessibility

| Line     | Element                         | Verdict          | Reason                                                                                                                                                                                                                                  | Suggested change |
| -------- | ------------------------------- | ---------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------- |
| ~872–880 | `title` on disabled-row wrapper | keep with reason | `title` is mouse-only (invisible to keyboard/SR users), but the row is `disabled` and non-actionable either way — information is advisory, not required for operation. Acceptable minimum; noted for the primitive-slot follow-up above | —                |

## D5 — Visual Patterns Observed

- **`title`-wrapper around a menu row to explain disabled state** — first occurrence in the sidebar connectors; no sweep. If `renderProjectsMenuItemWrapper` or the folders wrapper grow the same need, that is the trigger to add a proper `disabledReason` slot to `NavigationMenuItem` instead of stacking wrappers.

## Verdict counts

fix 0 · keep with reason 6 · abstract 0
