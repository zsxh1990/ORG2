# Frontend UI Audit — SessionForkHeaderExtras

**File:** `src/features/TeamCollaboration/components/SessionForkHeaderExtras/index.tsx` (106 LOC, new)
**Date:** 2026-07-04
**Auditor:** Claude Code (frontend-ui-audit routing)

## D1 — Raw HTML vs Design System

| Line   | Element                                                | Verdict          | Reason                                                                                                                                                                                                                         | Suggested change                                                                                                                                                                                                     |
| ------ | ------------------------------------------------------ | ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 71–77  | Custom provenance chip `<span rounded-full border …>`  | **fix**          | DS `Tag` supports `pill`, `size="mini"`, and an `icon` slot — this hand-rolled chip re-specifies border/radius/typography that `Tag` owns. Header height budget (20px) must be verified against `tag-size-mini` before landing | Try `<Tag size="mini" pill icon={<GitFork size={10}/>}>@owner</Tag>` + `max-w`/truncate via `className`; if mini exceeds the 20px header band, downgrade this row to keep-with-reason and record the measured height |
| 88–98  | Fork `Button` iconOnly                                 | keep with reason | Correct DS component for icon-only header action; `variant="tertiary" size="small"` matches other `ChatPanelHeader` toolbar buttons                                                                                            | —                                                                                                                                                                                                                    |
| 63–100 | `Tooltip` (framedPanel, bottom-end)                    | keep with reason | DS tooltip with the header's standard position/delay knobs                                                                                                                                                                     | —                                                                                                                                                                                                                    |
| 87     | `<span className="inline-flex">` wrapper around Button | keep with reason | Standard Tooltip-around-possibly-loading-Button anchor pattern (Tooltip needs a plain hoverable child while the button swaps to a spinner)                                                                                     | —                                                                                                                                                                                                                    |

## D2 — Arbitrary Tailwind Value vs Token

| Line | Value  | Verdict          | Reason                                                                                        | Suggested change |
| ---- | ------ | ---------------- | --------------------------------------------------------------------------------------------- | ---------------- |
| —    | (none) | keep with reason | No arbitrary color values; semantic tokens only (`border-border-2`, `bg-bg-2`, `text-text-2`) | —                |

## D3 — Hardcoded Sizes / Colors

| Line   | Value                             | Verdict          | Reason                                                                                                  | Suggested change                          |
| ------ | --------------------------------- | ---------------- | ------------------------------------------------------------------------------------------------------- | ----------------------------------------- |
| 73     | `h-[20px]`                        | keep with reason | Chip must fit the fixed `h-9` header row with breathing room; 20px is the header micro-chip band        | Dissolves if the Tag migration (D1) lands |
| 73     | `max-w-[140px]`                   | keep with reason | Caps long owner display names in the space-constrained header; truncate + tooltip carries the full name | —                                         |
| 73     | `text-[11px]`                     | keep with reason | Header micro-chip typography band (same band as plan badges)                                            | —                                         |
| 75, 97 | `GitFork size={10}` / `size={14}` | keep with reason | 10px pairs optically with 11px chip text; 14 is the standard header toolbar icon size                   | —                                         |

## D4 — Accessibility

| Line  | Element                                     | Verdict          | Reason                                                                                                 | Suggested change |
| ----- | ------------------------------------------- | ---------------- | ------------------------------------------------------------------------------------------------------ | ---------------- |
| 95    | `aria-label={forkLabel}` on iconOnly Button | keep with reason | Icon-only action correctly labeled; tooltip is supplementary, not the only name                        | —                |
| 62–78 | Provenance chip                             | keep with reason | Non-interactive; text content (`@owner`) is readable, tooltip adds context; not color-only information | —                |
| 93    | `loading` state                             | keep with reason | Double-submit guarded both by `loading` visual and the `state === "forking"` early return              | —                |

## D5 — Visual Patterns Observed

- **Rounded-full bordered micro chip with icon + truncated text** — related to the plan badge in `CloudOrgPanelView` and pills in `GatewayAgentCard`/`MetadataSections`, but those are soft-filled tone pills, not bordered neutral chips. Only ~1–2 exact matches (`text-[11px]` + `rounded-full` + `border`) repo-wide → below sweep bar. The D1 Tag migration is the per-site resolution.

## Verdict counts

fix 1 · keep with reason 10 · abstract 0
