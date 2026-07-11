# Frontend UI Audit — 2026-07-05 batch

**Scope:** the new/changed `.tsx` in `git diff HEAD -- "*.tsx"` on `feat/org2-cloud-auth` — the cloud org-management UI (invites/members/settings), the join-invite and per-session sync-level dialogs, the settings Session-Sync section, and the create/join-org view's new managed-cloud source.
**Note:** `frontend-ui-audit/SKILL.md` was missing from both `~/.orgii/skills/` and `.orgii/skills/` at audit time; format replicated from the 2026-07-04 batch (D1–D5 tables, fix / keep with reason / abstract).

| Component            | fix   | keep with reason | abstract |
| -------------------- | ----- | ---------------- | -------- |
| ManagementSections   | 0     | 13               | 1        |
| JoinCloudOrgDialog   | 0     | 10               | 1        |
| CloudSyncLevelDialog | 0     | 8                | 0        |
| CloudOrgPanelView    | 0     | 12               | 1        |
| CreateCollabOrgView  | 0     | 12               | 0        |
| Org2CloudSection     | 0     | 11               | 1        |
| **Total**            | **0** | **66**           | **4**    |

## Headline: zero forced fixes

Every dialog uses `ModalSystem` (ESC + focus-trap + `role="dialog"`/`aria-modal`/`aria-label` built in); every control is DS `Select`/`Button`/`Input` — no hand-rolled dropdowns or modals. Arbitrary Tailwind values are the sanctioned `text-[NNpx]` typography bands + a couple of `max-w-[Npx]` layout caps; no arbitrary color/hex/rgb anywhere. `window.confirm` for destructive actions is verbatim parity with the self-hosted `CollabOrgPanelView/MembersSection` sibling.

The one dialog that would have tripped the 07-04 `footer={null}`-fix (`JoinCloudOrgDialog`) legitimately keeps its custom footer: its primary action swaps (Join vs Open-Settings) on sign-in state, which the default footer's single `onOk` cannot express, and its two `data-testid`s are load-bearing (`PanelFooterAction` exposes none). `CloudSyncLevelDialog`'s `footer={null}` is correct too — it is a live-apply settings dialog with no confirm shape.

## Sweep candidates (config-level decisions, do NOT fix site-by-site)

1. **DS `Select` has no accessible-name prop.** The trigger is a `tabIndex=0 <div>` with no `role="combobox"`/`aria-label`/`id`, so the visible `<label>`/`SectionRow` labels wrapping selects in `ManagementSections`, `CloudSyncLevelDialog` (paired mode+visibility), and `CloudOrgPanelView` (default-access) are presentational only. **One fix** — add `aria-label`/`aria-labelledby` to DS `Select` and thread names through — settles all three. Pre-existing repo-wide gap (self-hosted `MembersSection` has it too), not introduced here.
2. **Hand-rolled badge pills.** `CloudBadge` (`ManagementSections`) is a verbatim copy of `MembersSection`'s `MemberBadge`/`InviteRoleBadge` (`bg-fill-2` family); the RECOMMENDED badge (`Org2CloudSection`) and the plan badge (`CloudOrgPanelView`) are the `bg-primary-1` soft-pill family shared with `CollabOrgPanelView/MetadataSections`. ≥3 identical each. DS `Tag`/`StatusBadge` exist. Extract a shared `MemberBadge` + a soft-`Tag` preset.
3. **Soft-filled inline hint (warning + danger tones).** The 07-04 cross-file warning-hint sweep (`bg-warning-1`, ≥5 sites incl. `CloudOrgPanelView` scope-cap) now has a `bg-danger-1` sibling in `JoinCloudOrgDialog`. Decide: `InlineAlert` `soft` variant with `warning`|`danger` tones, or a `SoftHint` primitive. Also settles the `text-warning-6`/`-7` tone drift.
4. **Info-banner / callout card** (`rounded-md border border-border-1 bg-fill-2` + copy + action `Button`) — 2 in `CreateCollabOrgView` + the `Org2CloudSection` RECOMMENDED card. Watch-list; extract `InfoBanner` if a 3rd identical instance lands.

## Fix list

None. (4 abstract sweep candidates above are config-level decisions for the user, not per-site fixes.)
