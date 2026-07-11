# Frontend UI Audit — ForkConfirmDialog

**File:** `src/features/TeamCollaboration/components/ForkConfirmDialog/index.tsx` (73 LOC, new)
**Date:** 2026-07-04
**Auditor:** Claude Code (frontend-ui-audit routing)

## D1 — Raw HTML vs Design System

| Line      | Element                                  | Verdict          | Reason                                                                                                                                                                                                                                                                                                                                                        | Suggested change                                                                                                                                                                                                                                                                                                     |
| --------- | ---------------------------------------- | ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 33–39     | `Modal` from `ModalSystem`               | keep with reason | Correct DS modal shell                                                                                                                                                                                                                                                                                                                                        | —                                                                                                                                                                                                                                                                                                                    |
| 37, 46–67 | `footer={null}` + hand-rolled footer row | **fix**          | `ModalSystem` already ships a default footer covering this exact shape: `okText`/`cancelText`, `okButtonProps={{ loading, disabled }}`, `cancelButtonProps={{ disabled }}`, `secondaryButtonSize`/`primaryButtonSize="small"`, `onOk` (async-aware). Reimplementing it duplicates footer layout (`justify-end gap-2`) and diverges from other confirm dialogs | Drop `footer={null}` and the custom row; pass `onOk`, `okText`, `cancelText`, `okButtonProps={{ loading: confirming }}`, `cancelButtonProps={{ disabled: confirming }}`. Keep `data-testid` via a follow-up only if the default footer exposes test ids — otherwise keep custom footer and record that as the Reason |
| 47–66     | `Button` primary/secondary small         | keep with reason | Correct DS buttons _if_ the custom footer stays (see fix above); `loading`/`disabled` lock both actions during flight                                                                                                                                                                                                                                         | —                                                                                                                                                                                                                                                                                                                    |

## D2 — Arbitrary Tailwind Value vs Token

| Line | Value  | Verdict          | Reason                                       | Suggested change |
| ---- | ------ | ---------------- | -------------------------------------------- | ---------------- |
| —    | (none) | keep with reason | No arbitrary color values; tokens throughout | —                |

## D3 — Hardcoded Sizes / Colors

| Line | Value                                     | Verdict          | Reason                                                                                                                      | Suggested change |
| ---- | ----------------------------------------- | ---------------- | --------------------------------------------------------------------------------------------------------------------------- | ---------------- |
| 38   | `width={460}`                             | keep with reason | Modal width prop is the DS-sanctioned knob; 460 sits in the confirm-dialog range used elsewhere (`CollabShareImportDialog`) | —                |
| 41   | `text-[13px] leading-relaxed text-text-2` | keep with reason | Dialog body copy band; matches sibling collaboration dialogs                                                                | —                |

## D4 — Accessibility

| Line  | Element                                              | Verdict          | Reason                                                                                                     | Suggested change |
| ----- | ---------------------------------------------------- | ---------------- | ---------------------------------------------------------------------------------------------------------- | ---------------- |
| 36    | `onCancel={confirming ? () => undefined : onCancel}` | keep with reason | Deliberately locks dismissal (Esc/backdrop) while the fork RPC is in flight — prevents orphaned half-forks | —                |
| 47–66 | Footer buttons                                       | keep with reason | Visible text labels + `data-testid`s; `loading` on confirm gives visual busy state                         | —                |
| 33    | Modal focus handling                                 | keep with reason | Delegated to `ModalSystem` (shared focus/Esc behavior); nothing custom to audit here                       | —                |

## D5 — Visual Patterns Observed

- **Hand-rolled `justify-end gap-2` modal footer** — also seen in `CollabShareImportDialog` (L219) and ~8 other `footer={null}` call sites. Two sites in this feature folder alone; below a forced sweep, but the fix above removes this one for free. Watch-list: if `footer={null}` keeps accreting for plain confirm/cancel shapes, sweep them onto the default footer.

## Verdict counts

fix 1 · keep with reason 7 · abstract 0
