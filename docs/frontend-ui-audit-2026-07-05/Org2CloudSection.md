# Frontend UI Audit — Org2CloudSection

**File:** `src/features/Org2Cloud/Org2CloudSection.tsx` (208 LOC)
**Date:** 2026-07-05
**Auditor:** Claude Code (frontend-ui-audit routing; `SKILL.md` absent — format from the 2026-07-04 batch)
**Change audited:** "Session Sync" Settings section — status line, RECOMMENDED ORG2 Cloud card (sign-in/out), ADVANCED self-hosted collapsible. (Included in the audit scope per the task brief; the diff here is small — sign-in now opens an app-managed webview via the `org2_cloud_open_login` Tauri command.)

## D1 — Raw HTML vs Design System

| Line    | Element                                              | Verdict          | Reason                                                                                                                                                                                                                                                        | Suggested change                                                              |
| ------- | ---------------------------------------------------- | ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| 122–127 | `SectionContainer` / `SectionRow`                    | keep with reason | Correct DS settings primitives; `layout="vertical"` with status as `description`                                                                                                                                                                              | —                                                                             |
| 151–166 | Sign-in / sign-out `Button`                          | keep with reason | DS `Button` with `size`/`onClick`/`data-testid`; visible labels                                                                                                                                                                                               | —                                                                             |
| 178–200 | `CollapsibleSection` (ADVANCED self-hosted)          | keep with reason | DS collapsible with `compact`/`headerRowClassName`/`titleButtonClassName`/`chevronSize` knobs; the class overrides are the DS-sanctioned styling props, not arbitrary inline CSS                                                                              | —                                                                             |
| 130–133 | RECOMMENDED card (`rounded-md border bg-fill-2`)     | keep with reason | Same info-card shape as the `CreateCollabOrgView` banners (D5 family); groups the managed-cloud CTA                                                                                                                                                           | —                                                                             |
| 139–141 | RECOMMENDED badge `<span rounded-full bg-primary-1>` | **abstract**     | Hand-rolled plan/status pill (`rounded-full bg-primary-1 px-2 py-0.5 text-[11px] font-medium text-primary-6`) — identical to the `CloudOrgPanelView` plan badge and `CollabOrgPanelView/MetadataSections` pills. Same watch-list pill the 07-04 batch tracked | Fold into a shared `Tag`/`Badge` preset with the other soft pills; cross-file |

## D2 — Arbitrary Tailwind Value vs Token

| Line | Value  | Verdict          | Reason                                                                                            | Suggested change |
| ---- | ------ | ---------------- | ------------------------------------------------------------------------------------------------- | ---------------- |
| —    | (none) | keep with reason | Only `text-[11–13px]` + `leading-[18px]` bands; no arbitrary color/hex/rgb; all colors are tokens | —                |

## D3 — Hardcoded Sizes / Colors

| Line          | Value                                  | Verdict          | Reason                                                                                       | Suggested change |
| ------------- | -------------------------------------- | ---------------- | -------------------------------------------------------------------------------------------- | ---------------- |
| 169, 172, 188 | `text-[12px] leading-[18px]`           | keep with reason | Settings body-copy band; `leading-[18px]` pairs with the 12px band consistently in this file | —                |
| 136, 139      | `text-[13px]` / `text-[11px]`          | keep with reason | Card title / micro-badge bands                                                               | —                |
| 183           | `titleButtonClassName="text-[12px] …"` | keep with reason | Collapsible header type band passed through the DS styling prop                              | —                |

## D4 — Accessibility

| Line    | Element                     | Verdict          | Reason                                                                                           | Suggested change |
| ------- | --------------------------- | ---------------- | ------------------------------------------------------------------------------------------------ | ---------------- |
| 151–166 | Sign-in / sign-out `Button` | keep with reason | Visible text labels + `data-testid`; no icon-only ambiguity                                      | —                |
| 178–200 | Collapsible toggle          | keep with reason | DS `CollapsibleSection` handles the disclosure button semantics; `titleButtonTestId` for testing | —                |
| 145–150 | Signed-in profile `<span>`  | keep with reason | Plain text identity readout next to the sign-out button; `whitespace-nowrap` + `data-testid`     | —                |

## D5 — Visual Patterns Observed

- **Soft plan/status pill** (`rounded-full bg-primary-1 px-2 py-0.5 text-[11px] font-medium text-primary-6`) — this RECOMMENDED badge is byte-identical to the `CloudOrgPanelView` plan badge and the `CollabOrgPanelView/MetadataSections` pills. This is now the ≥3rd/4th identical soft-primary pill; combined with the `bg-fill-2` member-badge family (`ManagementSections` D5) the badge-pill sweep is worth a single config-level `Tag` preset. Do **not** fix site-by-site.
- **Info-card / banner family** (`rounded-md border border-border-1 bg-fill-2 p-3`) — the RECOMMENDED card shares this shape with the two `CreateCollabOrgView` banners; watch-list `InfoBanner`/`CalloutCard` extraction if a 3rd identical instance lands.

## Verdict counts

fix 0 · keep with reason 11 · abstract 1 (badge-pill sweep, cross-file — shared with ManagementSections/Org2CloudSection)
