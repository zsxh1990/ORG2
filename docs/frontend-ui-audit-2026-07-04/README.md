# Frontend UI Audit — 2026-07-04 batch

**Scope:** all `.tsx` files in `git diff 360a14c7..HEAD` on `feat/org2-cloud-auth` (cloud team-sessions sidebar section, fork relay header/dialog, CloudOrgPanelView slim-down).
**Note:** `frontend-ui-audit/SKILL.md` was missing from both `~/.orgii/skills/` and `.orgii/skills/` at audit time; format replicated verbatim from the 2026-07-01 batch (D1–D5 tables, fix / keep with reason / abstract).

| Component                                         | fix   | keep with reason | abstract |
| ------------------------------------------------- | ----- | ---------------- | -------- |
| CloudOrgPanelView                                 | 0     | 13               | 1        |
| ForkConfirmDialog                                 | 1     | 7                | 0        |
| SessionForkHeaderExtras                           | 1     | 10               | 0        |
| cloudSessionsSection                              | 2     | 10               | 0        |
| WorkstationSidebarConnector                       | 0     | 6                | 0        |
| ChatView                                          | 0     | 6                | 0        |
| ChatPanelHeader / ChatPanel / useSessionMenuItems | 0     | 4                | 0        |
| **Total**                                         | **4** | **56**           | **1**    |

## Sweep candidates (config-level decisions, do NOT fix site-by-site)

1. **Soft filled warning hint** `rounded-lg bg-warning-1 px-3 py-2 text-[12px]` — ≥5 sites (`SessionShareDialog`, `CollabOrgPanelView/SessionsSection` ×2, `CollabOrgPanelView/SettingsSection`, `CloudOrgPanelView` scope-cap). The task-brief's second in-file instance (retention-upgrade banner in CloudOrgPanelView) no longer exists — it became a `Message.error` toast in `cloudSessionsSection` — but the cross-file count still clears the ≥3 bar. Decide: add a `filled` variant to `InlineAlert` (currently outline-only by design) or introduce a `SoftHint` primitive; also settles the `text-warning-6` vs `text-warning-7` tone drift.
2. **Raw rows composed from `DROPDOWN_CLASSES.item` instead of `DropdownItem`** — reintroduced in `cloudSessionsSection` after being fixed in `SourceControlScopeToolbar` (2026-07-01 Pass 2/4). Grep-sweep outside `src/components/Dropdown/`.

## Fix list

- ForkConfirmDialog: use ModalSystem default footer (okText/cancelText/okButtonProps) instead of `footer={null}` + hand-rolled row.
- SessionForkHeaderExtras: migrate provenance chip to DS `Tag size="mini" pill` (verify 20px header fit first).
- cloudSessionsSection: member-filter option rows → `DropdownItem`; add Escape-to-close + listbox semantics to the portal.
