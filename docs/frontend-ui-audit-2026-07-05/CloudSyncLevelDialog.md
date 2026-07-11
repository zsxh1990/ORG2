# Frontend UI Audit — CloudSyncLevelDialog

**File:** `src/features/Org2Cloud/CloudSyncLevelDialog/index.tsx` (227 LOC, new)
**Date:** 2026-07-05
**Auditor:** Claude Code (frontend-ui-audit routing; `SKILL.md` absent — format from the 2026-07-04 batch)
**Change audited:** per-session cloud access-ladder editor (§13.4). One row per cloud org: a sync-level `Select` + a visibility `Select`; changes apply live to the persisted access-settings atom and kick a sync pass. Opened from the session context menu.

## D1 — Raw HTML vs Design System

| Line    | Element                                   | Verdict          | Reason                                                                                                                                                                                                                                                 | Suggested change |
| ------- | ----------------------------------------- | ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------- |
| 122–128 | `Modal` from `ModalSystem`                | keep with reason | Correct DS modal shell; ESC / focus-trap / backdrop delegated                                                                                                                                                                                          | —                |
| 127     | `footer={null}` (no footer buttons)       | keep with reason | Deliberately footer-less: this is a **live-apply settings dialog** (each `Select` change writes the atom + runs a sync pass; no OK/Cancel). Unlike `ForkConfirmDialog`/`JoinCloudOrgDialog`, there is no confirm shape to fold into the default footer | —                |
| 186–205 | two `Select`s (mode / visibility)         | keep with reason | DS `Select` with `options`/`size`/`onChange`/`dataTestId`; `panelZIndex={10_000}` correctly lifts the panel above the 9999 modal mask (documented) — a real DS knob, not a hack                                                                        | —                |
| 179–215 | per-org row (`rounded-lg border bg-bg-2`) | keep with reason | Read-only container framing the two selects; same row idiom as other cloud lists                                                                                                                                                                       | —                |
| 137–140 | empty / tagged-note text                  | keep with reason | Plain informational copy; reuses `cloud.moveToOrg.noOrgs` for the no-orgs case                                                                                                                                                                         | —                |

## D2 — Arbitrary Tailwind Value vs Token

| Line | Value  | Verdict          | Reason                                                                                            | Suggested change |
| ---- | ------ | ---------------- | ------------------------------------------------------------------------------------------------- | ---------------- |
| —    | (none) | keep with reason | Only `text-[11–13px]` bands; no arbitrary color/hex/rgb; `width={480}` is the DS Modal width prop | —                |

## D3 — Hardcoded Sizes / Colors

| Line               | Value                           | Verdict          | Reason                                                                                                           | Suggested change |
| ------------------ | ------------------------------- | ---------------- | ---------------------------------------------------------------------------------------------------------------- | ---------------- |
| 45                 | `MODAL_SELECT_Z_INDEX = 10_000` | keep with reason | Named constant with a comment (one above the 9999 modal mask); passed via the DS `panelZIndex` prop, not raw CSS | —                |
| 127                | `width={480}`                   | keep with reason | DS Modal width knob; two-column select rows need the extra width                                                 | —                |
| 131, 134, 184, 211 | `text-[11–13px]`                | keep with reason | Dialog body / row-label bands shared with sibling dialogs                                                        | —                |

## D4 — Accessibility

| Line    | Element                           | Verdict          | Reason                                                                                                                                                                                                                                                                                                                           | Suggested change                                                                        |
| ------- | --------------------------------- | ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| 122–128 | Modal Esc/focus/label             | keep with reason | Delegated to `ModalSystem`; `title` is a plain string so `aria-label` resolves                                                                                                                                                                                                                                                   | —                                                                                       |
| 186–205 | two unlabelled `Select`s in a row | keep with reason | The two selects (mode / visibility) sit side-by-side with **no per-control label** — only the org name above. Their purpose is discoverable from option text, but a screen-reader user hears two unnamed comboboxes. This is the DS-`Select` accessible-name gap (no `aria-label` prop), shared repo-wide — not fixable per-site | Config-level: add `aria-label` to DS `Select`, then pass mode/visibility names (see D5) |

## D5 — Visual Patterns Observed

- **Unlabelled paired `Select`s** — the mode+visibility row has no accessible name per control because DS `Select` accepts no `aria-label`. Same root cause as `ManagementSections` D4. Rolls into the single config-level fix: add `aria-label`/`id` to DS `Select`. Do **not** patch per-site.
- **Live-apply settings dialog (no footer)** — a legitimate second modal shape alongside the confirm-footer shape; recorded so a future footer sweep doesn't flag `footer={null}` here.

## Verdict counts

fix 0 · keep with reason 8 · abstract 0
