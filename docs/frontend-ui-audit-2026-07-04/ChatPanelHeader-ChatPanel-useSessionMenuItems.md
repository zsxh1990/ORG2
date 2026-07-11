# Frontend UI Audit — ChatPanelHeader, ChatPanel (index), useSessionMenuItems

**Date:** 2026-07-04
**Auditor:** Claude Code (frontend-ui-audit routing)
Three files with trivial (≤ 20-line) UI-adjacent diffs, batched into one report; each diff is prop plumbing or list logic with essentially no new visual surface.

---

## ChatPanelHeader — `src/engines/ChatPanel/ChatPanelHeader.tsx` (+4)

| Line    | Element                                       | Verdict          | Reason                                                                                                             | Suggested change |
| ------- | --------------------------------------------- | ---------------- | ------------------------------------------------------------------------------------------------------------------ | ---------------- |
| 136–138 | `sessionHeaderExtras?: ReactNode` prop        | keep with reason | Single-ReactNode slot keeps header plumbing flat instead of threading fork-specific props through the header       | —                |
| 249     | `{showSessionContent && sessionHeaderExtras}` | keep with reason | Gated on session content like sibling toolbar items; leading position matches the "session-scoped extras" contract | —                |

D2/D3: no values added. D4: nothing interactive added here (a11y of the slot's content is audited in `SessionForkHeaderExtras.md`). D5: none.

**Verdict counts: fix 0 · keep with reason 2 · abstract 0**

---

## ChatPanel — `src/engines/ChatPanel/index.tsx` (+4)

| Line    | Element                                              | Verdict          | Reason                                                                           | Suggested change |
| ------- | ---------------------------------------------------- | ---------------- | -------------------------------------------------------------------------------- | ---------------- |
| 888–890 | `sessionHeaderExtras={<SessionForkHeaderExtras …/>}` | keep with reason | Passes the self-contained feature component into the slot; null-safe (`?? null`) | —                |

D2/D3/D4/D5: nothing to audit in a one-prop diff.

**Verdict counts: fix 0 · keep with reason 1 · abstract 0**

---

## useSessionMenuItems — `src/scaffold/NavigationSidebar/connectors/useSessionMenuItems/index.tsx` (+20)

Pure list logic (no JSX/markup in the diff): `extraSessionIds` widens the org filter for cloud-tagged sessions; `excludedSessionIds` hides threaded duplicates from the rendered list while keeping them in `sessionMap` for click routing (documented in-code).

| Line    | Element                    | Verdict          | Reason                                                                                                        | Suggested change |
| ------- | -------------------------- | ---------------- | ------------------------------------------------------------------------------------------------------------- | ---------------- |
| 118–147 | Filter/exclusion set logic | keep with reason | Out of frontend-ui-audit scope (no visual element); covered by `orgFilter.test.ts` updates in the same branch | —                |

**Verdict counts: fix 0 · keep with reason 1 · abstract 0**
