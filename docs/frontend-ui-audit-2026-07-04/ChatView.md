# Frontend UI Audit — ChatView

**File:** `src/engines/ChatPanel/ChatView.tsx`
**Date:** 2026-07-04
**Auditor:** Claude Code (frontend-ui-audit routing)
**Change audited:** imported-session intercept-send flow (fork & continue) — submit override, draft restore, `ForkConfirmDialog` mount, error toasts. No new markup beyond the dialog mount.

## D1 — Raw HTML vs Design System

| Line       | Element                      | Verdict          | Reason                                                                                                                            | Suggested change |
| ---------- | ---------------------------- | ---------------- | --------------------------------------------------------------------------------------------------------------------------------- | ---------------- |
| ~1044–1054 | `<ForkConfirmDialog …/>`     | keep with reason | Feature dialog mounted once at view level, controlled by `pendingForkSubmit`; matches how other session dialogs mount here        | —                |
| (various)  | `Message.error(t(…))` toasts | keep with reason | DS `Message` for transient failures; error keys mapped via `IMPORTED_FORK_ERROR_KEYS` so retention/gone/generic get distinct copy | —                |

## D2 — Arbitrary Tailwind Value vs Token

| Line | Value  | Verdict          | Reason                             | Suggested change |
| ---- | ------ | ---------------- | ---------------------------------- | ---------------- |
| —    | (none) | keep with reason | No class strings added in the diff | —                |

## D3 — Hardcoded Sizes / Colors

| Line | Value  | Verdict          | Reason                      | Suggested change |
| ---- | ------ | ---------------- | --------------------------- | ---------------- |
| —    | (none) | keep with reason | No sizes/colors in the diff | —                |

## D4 — Accessibility

| Line       | Element                                                                       | Verdict          | Reason                                                                                                                                                       | Suggested change |
| ---------- | ----------------------------------------------------------------------------- | ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------- |
| ~1046–1050 | `ownerDisplayName` fallback chain (`ownerDisplayName ?? ownerMemberId ?? ""`) | keep with reason | Dialog body interpolates a name; empty-string terminal fallback only fires if `importedFrom` vanished mid-flight, in which case the dialog is closing anyway | —                |
| (flow)     | Draft restore on cancel/error                                                 | keep with reason | UX-safety: the captured composer content is restored via `restoreToInputAtom` on every failure path — no silent message loss                                 | —                |

## D5 — Visual Patterns Observed

- `IMPORTED_FORK_ERROR_KEYS` map is duplicated verbatim as `FORK_ERROR_KEYS` in `SessionForkHeaderExtras` (same three keys). Not a visual pattern — flagged for the architecture pass, not this audit; 2 sites, trivial to co-locate next to `useForkImportedSession` when either is next touched.

## Verdict counts

fix 0 · keep with reason 6 · abstract 0
