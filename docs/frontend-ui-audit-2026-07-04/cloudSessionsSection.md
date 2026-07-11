# Frontend UI Audit — cloudSessionsSection (useCloudSessionsSection)

**File:** `src/scaffold/NavigationSidebar/connectors/WorkstationSidebarConnector/cloudSessionsSection.tsx` (373 LOC, new)
**Date:** 2026-07-04
**Auditor:** Claude Code (frontend-ui-audit routing)

## D1 — Raw HTML vs Design System

| Line    | Element                                      | Verdict          | Reason                                                                                                                                                                                                                                                                                                                          | Suggested change                                                                                           |
| ------- | -------------------------------------------- | ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| 193–225 | `NavigationMenuItem` rows via builders       | keep with reason | Correct approach: rows go through the shared sidebar row primitive (`NavigationMenuParentRow`/leaf), reusing `separator()` from `menuItemBuilders`; no bespoke row markup                                                                                                                                                       | —                                                                                                          |
| 319–365 | Hand-rolled portal dropdown (member filter)  | keep with reason | The trigger lives inside a section-header `rowAction` rendered by `NavigationSidebar`, so no local `triggerRef` exists — same coordinates-anchored pattern as `SessionFilterButton`; panel chrome comes from `DROPDOWN_PANEL`/`DROPDOWN_CLASSES`/`DROPDOWN_WIDTHS` tokens, not ad-hoc styles                                    | Fold into a shared "anchored droplist" helper if a 3rd coordinates-anchored dropdown appears (currently 2) |
| 344–358 | Raw `<button>` option rows                   | **fix**          | DS `DropdownItem` (`src/components/Dropdown/DropdownItem.tsx`) already renders label + `selected` check + hover/selected classes (`DROPDOWN_CLASSES.item*`); this re-composes those exact classes by hand plus a manual `DropdownSelectedCheck` — same finding the 2026-07-01 audit fixed in `SourceControlScopeToolbar` Pass 2 | Replace the mapped `<button>` with `<DropdownItem selected={active} onClick={…}>` inside the portal panel  |
| 323–326 | `<div className="fixed inset-0">` click-away | keep with reason | Standard portal backdrop for outside-click dismiss, z-indexed off the `DROPDOWN_PANEL.zIndex` token                                                                                                                                                                                                                             | —                                                                                                          |
| 196     | `⑂` unicode prefix in row label              | keep with reason | Row `icon` slot already shows `GitFork`, but the label prefix survives in contexts the icon does not (searchText matching, narrow truncation, plain-string reuse); mirrors the `⑂ @owner` chip language from the fork header                                                                                                    | —                                                                                                          |

## D2 — Arbitrary Tailwind Value vs Token

| Line | Value                                           | Verdict          | Reason                                                                                                       | Suggested change |
| ---- | ----------------------------------------------- | ---------------- | ------------------------------------------------------------------------------------------------------------ | ---------------- |
| 324  | `style={{ zIndex: DROPDOWN_PANEL.zIndex - 1 }}` | keep with reason | Derived from the DS token, not a magic number; backdrop must sit exactly one layer under the panel           | —                |
| 329  | `style={{ top, left }}` fixed positioning       | keep with reason | Coordinates come from the click target's `getBoundingClientRect()` — inherent to the anchored-portal pattern | —                |

## D3 — Hardcoded Sizes / Colors

| Line | Value                          | Verdict          | Reason                                                                             | Suggested change |
| ---- | ------------------------------ | ---------------- | ---------------------------------------------------------------------------------- | ---------------- |
| 249  | `rect.bottom + 4` offset       | keep with reason | 4px anchor gap matches the DS dropdown panel offset used by `SessionFilterButton`  | —                |
| —    | (no arbitrary Tailwind values) | keep with reason | Panel width/typography all come from `DROPDOWN_WIDTHS` / `DROPDOWN_CLASSES` tokens | —                |

## D4 — Accessibility

| Line     | Element                                  | Verdict          | Reason                                                                                                                                                                                                                                                   | Suggested change                                                                                                                               |
| -------- | ---------------------------------------- | ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| 319–365  | Member-filter portal                     | **fix**          | No Escape-to-close and no `role="listbox"`/`aria-selected` on the panel; keyboard users can Tab to the option buttons but cannot dismiss without picking. `DropdownItem` migration (D1) brings `role`/`aria-selected`; Esc needs a small keydown handler | Add `onKeyDown` Escape → `closeMemberMenu`, `role="listbox"` on the items column (or land the DropdownItem fix which carries option semantics) |
| 345–349  | Option `<button type="button">`          | keep with reason | Real buttons (focusable, Enter/Space work); visible text labels; selected state has a check glyph, not color-only                                                                                                                                        | —                                                                                                                                              |
| 183, 207 | `disabled` rows for unpublished sessions | keep with reason | Disabled semantics handled by the row primitive; the "why" tooltip is provided by the connector's `title` wrapper (see WorkstationSidebarConnector report)                                                                                               | —                                                                                                                                              |
| 202–206  | Orphan `subtitle` attribution            | keep with reason | Text-based provenance ("forked from @x") rather than icon-only                                                                                                                                                                                           | —                                                                                                                                              |

## D5 — Visual Patterns Observed

- **Coordinates-anchored portal droplist** — also seen in: `SessionFilterButton` (per in-file comment). 2 sites → watch-list, below the ≥3 abstraction bar. If a third section-header-anchored dropdown lands, extract an `AnchoredDroplist` wrapper (backdrop + panel + Esc handling in one place — would also retire the D4 fix class).
- **Hand-assembled `DROPDOWN_CLASSES.item` rows instead of `DropdownItem`** — recurring finding: fixed in `SourceControlScopeToolbar` (2026-07-01 Pass 2/4); this file reintroduces the pattern. **Sweep candidate:** grep for `DROPDOWN_CLASSES.item` composed onto raw `<button>`/`<div>` outside the Dropdown component folder and migrate to `DropdownItem` in one pass rather than site-by-site.

## Verdict counts

fix 2 · keep with reason 10 · abstract 0 (1 sweep candidate logged in D5)
