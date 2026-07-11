import { RenameModal } from "@/src/scaffold/ModalSystem/variants";
import { useAtom, useAtomValue, useSetAtom } from "jotai";
import { ChevronLeft, Cloud, Laptop, Search } from "lucide-react";
import React, { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { useLocation, useNavigate } from "react-router-dom";

import { type ProjectOrg, projectApi } from "@src/api/http/project";
import type { WorkspaceRecord } from "@src/api/tauri/workspace";
import type { SelectOption } from "@src/components/Select";
import CloudSessionHoverCard from "@src/components/SessionHoverCard/CloudSessionHoverCard";
import { ROUTES } from "@src/config/routes";
import CloudSessionShareDialog from "@src/features/Org2Cloud/CloudSessionShareDialog";
import { useCloudSessionShareDialog } from "@src/features/Org2Cloud/CloudSessionShareDialog/useCloudSessionShareDialog";
import CloudShareImportDialog from "@src/features/Org2Cloud/CloudShareImportDialog";
import CloudSyncLevelDialog from "@src/features/Org2Cloud/CloudSyncLevelDialog";
import { useCloudSyncLevelDialog } from "@src/features/Org2Cloud/CloudSyncLevelDialog/useCloudSyncLevelDialog";
import JoinCloudOrgDialog from "@src/features/Org2Cloud/JoinCloudOrgDialog";
import {
  buildCloudOrgSelectorValue,
  org2CloudOrgsAtom,
  org2CloudOrgsLoadedAtom,
  parseCloudOrgSelectorValue,
  sidebarActiveCloudOrgIdAtom,
} from "@src/features/Org2Cloud/org2CloudOrgsAtom";
import ForkCheckoutPickerDialog from "@src/features/TeamCollaboration/components/ForkCheckoutPickerDialog";
import MoveToOrgDialog from "@src/features/TeamCollaboration/components/MoveToOrgDialog";
import { useMoveToOrgDialog } from "@src/features/TeamCollaboration/components/MoveToOrgDialog/useMoveToOrgDialog";
import {
  cloudOrgIdsForSession,
  sessionOrgTagsAtom,
} from "@src/features/TeamCollaboration/sessionOrgTagsAtom";
import { useRepoSelection } from "@src/hooks/git/useRepoSelection";
import { useKeyVault } from "@src/hooks/keyVault";
import { createLogger } from "@src/hooks/logger";
import { useAppNavigation } from "@src/hooks/navigation/useAppNavigation";
import { useProjectDataChanged } from "@src/hooks/project";
import { useSessionView } from "@src/hooks/ui/tabs/useSessionView";
import { useAgentOrgs } from "@src/modules/MainApp/AgentOrgs/hooks/useAgentOrgs";
import { useLaunchpadAgentCatalog } from "@src/modules/shared/launchpad/hooks";
import { openWorkspaceSpotlight } from "@src/scaffold/GlobalSpotlight/openSpotlight";
import type { NavigationMenuItem } from "@src/scaffold/NavigationSidebar/components/NavigationMenu/config";
import { benchmarkAgentBatchStatusAtom } from "@src/store/benchmark";
import {
  activateChatPanelTabAtom,
  activeChatPanelTabAtom,
  closeAndDestroyChatPanelTabAtom,
  openSessionInNewChatTabAtom,
} from "@src/store/chatPanel/chatPanelTabsAtom";
import type { Repo } from "@src/store/repo";
import { repoMapAtom, reposAtom } from "@src/store/repo";
import {
  DEFAULT_SESSION_ORG_ID,
  activeSessionCreatorDraftIdAtom,
  deleteSessionCreatorDraftAtom,
  loadSidebarSessions,
  markAllSessionsVisited,
  promoteActiveSessionCreatorDraftAtom,
  sessionCreatorDraftListAtom,
  sessionLoadingAtom,
  sessionsAtom,
  visitedSessionsAtom,
  workstationActiveSessionIdAtom,
} from "@src/store/session";
import {
  CHAT_PANEL_SURFACE_KIND,
  activeStationChatVisibleAtom,
  chatPanelContentModeAtom,
  chatPanelCreateTargetAtom,
  chatPanelExploreOpenAtom,
  chatPanelNavigateAtom,
  chatPanelSelectedProjectAtom,
  chatPanelSelectedWorkItemAtom,
  chatPanelSelectedWorkspaceAtom,
  chatPanelWorkspaceDashboardOpenAtom,
} from "@src/store/ui/chatPanelAtom";
import { type StationMode, stationModeAtom } from "@src/store/ui/simulatorAtom";
import { spotlightOpenAtom } from "@src/store/ui/uiAtom";
import {
  activeWorkspaceIdAtom,
  activeWorkspaceNameAtom,
  savedWorkspacesAtom,
  setWorkspaceFoldersAtom,
} from "@src/store/workspace";
import {
  opsControlFocusedTabAtom,
  opsControlPeekHostAtom,
} from "@src/store/workstation";
import {
  getChatPanelTabIdFromTuiSessionId,
  isChatPanelTuiSessionId,
  toChatPanelTuiSessionId,
} from "@src/util/ui/terminal/chatPanelTuiSessionId";

import { SidebarBottomBar, SidebarHeaderNavButton } from "../../blocks";
import SidebarSettingsMenuButton from "../../blocks/SidebarSettingsMenuButton";
import NavigationSidebar from "../../variants/NavigationSidebar";
import SidebarOrgSelector from "../SidebarOrgSelector";
import {
  COLLAB_ADD_ORG_MENU_ITEM_ID,
  WORKSPACES_SIDEBAR_MENU_ITEM_ID,
  WORK_ITEMS_SIDEBAR_MENU_ITEM_ID,
} from "../sidebarConnectorUtils";
import {
  sidebarGroupByAtom,
  sidebarIncludeExternalAtom,
} from "../sidebarGroupByAtom";
import { useProjectsWorkItemMenuItems } from "../useProjectsWorkItemMenuItems";
import { useRenameSessionModal } from "../useRenameSessionModal";
import { useSessionMenuItems } from "../useSessionMenuItems";
import { buildSessionOrgFilterIds } from "../useSessionMenuItems/orgFilter";
import { useWorkstationSidebarContextMenu } from "../useWorkstationSidebarContextMenu";
import { useWorkstationSidebarHandlers } from "../useWorkstationSidebarHandlers";
import {
  DEFAULT_COLLAPSED_SECTION_IDS,
  buildRepoPathToName,
  getAllSectionIds,
  sortSessionsByActivity,
} from "../workstationSidebarData";
import { useSidebarBottomRightActions } from "./bottomActions";
import {
  CLOUD_REMOTE_ITEM_PREFIX,
  useCloudSessionsSection,
} from "./cloudSessionsSection";
import {
  FOLDERS_MY_AGENTS_COLLAPSE_SECTION_ID,
  FOLDERS_MY_AGENT_ORGS_COLLAPSE_SECTION_ID,
  FOLDERS_REPO_ITEM_PREFIX,
  FOLDERS_WORKSPACE_ITEM_PREFIX,
  buildWorkspaceRepoNameResolver,
} from "./foldersSidebarMenuItems";
import {
  useRenderProjectsMenuItemWrapper,
  useRenderSessionMenuItemWrapper,
} from "./menuItemWrappers";
import { resolveSelectedMenuItemIds } from "./menuSelection";
import { useSessionEntryActions } from "./sessionEntryActions";
import { useDecorateSessionRowActions } from "./sessionRowActions";
import { useWorkstationSidebarMemory } from "./sidebarMemory";
import {
  getChatTerminalTabId,
  isChatTerminalSidebarItem,
  useChatPanelTuiSidebarSessions,
  useFoldersSidebarMenuItems,
  usePinnedMenuItems,
  useSessionSidebarMenuItems,
} from "./sidebarMenuCollections";
import { useSidebarSessionRefreshEffects } from "./sidebarSessionRefresh";
import { SidebarSearchShortcutTooltip } from "./sidebarTabs";
import type { WorkstationSidebarKey } from "./types";
import {
  openRepoTarget,
  openWorkspaceTarget,
  useFoldersMenuItemClick,
} from "./useFoldersMenuItemClick";
import { useFoldersSidebarContextMenu } from "./useFoldersSidebarContextMenu";
import { useProjectsMenuItemClick } from "./useProjectsMenuItemClick";

const logger = createLogger("WorkstationSidebar");

export const WorkstationSidebarConnector: React.FC = () => {
  const { t } = useTranslation("navigation");
  const { t: tProjects } = useTranslation("projects");
  const { t: tCommonRaw } = useTranslation();
  const tCommon = useCallback(
    (key: string, defaultValue?: string) => tCommonRaw(key, { defaultValue }),
    [tCommonRaw]
  );
  const location = useLocation();
  const navigate = useNavigate();
  const sessions = useAtomValue(sessionsAtom);
  const sessionsLoading = useAtomValue(sessionLoadingAtom);
  // Managed ORG2 Cloud orgs (the only team backend).
  const cloudOrgs = useAtomValue(org2CloudOrgsAtom);
  const cloudOrgsLoaded = useAtomValue(org2CloudOrgsLoadedAtom);
  const visitedSessions = useAtomValue(visitedSessionsAtom);
  const sessionCreatorDrafts = useAtomValue(sessionCreatorDraftListAtom);
  const activeSessionCreatorDraftId = useAtomValue(
    activeSessionCreatorDraftIdAtom
  );
  const promoteActiveSessionCreatorDraft = useSetAtom(
    promoteActiveSessionCreatorDraftAtom
  );
  const deleteSessionCreatorDraft = useSetAtom(deleteSessionCreatorDraftAtom);
  const setSpotlightOpen = useSetAtom(spotlightOpenAtom);
  const chatPanelContentMode = useAtomValue(chatPanelContentModeAtom);
  const chatPanelCreateTarget = useAtomValue(chatPanelCreateTargetAtom);
  const chatPanelSelectedWorkItem = useAtomValue(chatPanelSelectedWorkItemAtom);
  const chatPanelSelectedProject = useAtomValue(chatPanelSelectedProjectAtom);
  const chatPanelSelectedWorkspace = useAtomValue(
    chatPanelSelectedWorkspaceAtom
  );
  const chatPanelWorkspaceDashboardOpen = useAtomValue(
    chatPanelWorkspaceDashboardOpenAtom
  );
  const chatPanelExploreOpen = useAtomValue(chatPanelExploreOpenAtom);
  const setChatPanelCreateTarget = useSetAtom(chatPanelCreateTargetAtom);
  const navigateChatPanel = useSetAtom(chatPanelNavigateAtom);
  const setStationChatVisible = useSetAtom(activeStationChatVisibleAtom);
  const setStationMode = useSetAtom(stationModeAtom);
  const setOpsControlPeekHost = useSetAtom(opsControlPeekHostAtom);
  const setOpsControlFocusedTab = useSetAtom(opsControlFocusedTabAtom);
  const openSessionInNewChatTab = useSetAtom(openSessionInNewChatTabAtom);
  const activateChatPanelTab = useSetAtom(activateChatPanelTabAtom);
  const closeAndDestroyChatPanelTab = useSetAtom(
    closeAndDestroyChatPanelTabAtom
  );
  const { openSession } = useSessionView();
  const activeSessionId = useAtomValue(workstationActiveSessionIdAtom) ?? "";
  const { goToNewSession, navigateTo } = useAppNavigation();
  const [activeSidebarKey, setActiveSidebarKey] =
    useState<WorkstationSidebarKey>("workstation");
  const [activeSessionMoreMenuId, setActiveSessionMoreMenuId] = useState("");
  const [activeFolderMoreMenuId, setActiveFolderMoreMenuId] = useState("");
  const [projectsSelectedMenuItemId, setProjectsSelectedMenuItemId] =
    useState("");
  const [selectedOrgId, setSelectedOrgId] = useState(DEFAULT_SESSION_ORG_ID);
  const [projectOrgs, setProjectOrgs] = useState<ProjectOrg[]>([]);
  const [sidebarSearchQueries, setSidebarSearchQueries] = useState<
    Record<WorkstationSidebarKey, string>
  >({ folders: "", workstation: "", projects: "" });
  const [, setFoldersDashboardSelected] = useState(false);
  const [, setFoldersExploreSelected] = useState(false);
  const handleSidebarLayerChange = useCallback((key: WorkstationSidebarKey) => {
    if (key !== "folders") {
      setFoldersDashboardSelected(false);
      setFoldersExploreSelected(false);
    }
    setActiveSidebarKey(key);
  }, []);

  const fetchProjectOrgs = useCallback(async (): Promise<ProjectOrg[]> => {
    try {
      return await projectApi.readOrgs();
    } catch (error) {
      logger.error("Failed to load sidebar org selector options:", error);
      return [];
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    void fetchProjectOrgs().then((orgs) => {
      if (!cancelled) {
        setProjectOrgs(orgs);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [fetchProjectOrgs]);

  useProjectDataChanged(
    useCallback(() => {
      void fetchProjectOrgs().then(setProjectOrgs);
    }, [fetchProjectOrgs])
  );

  const handleSidebarSearchChange = useCallback(
    (value: string) => {
      setSidebarSearchQueries((currentQueries) => ({
        ...currentQueries,
        [activeSidebarKey]: value,
      }));
      if (activeSidebarKey === "workstation") {
        void loadSidebarSessions();
      }
    },
    [activeSidebarKey]
  );

  useSidebarSessionRefreshEffects();

  const chatPanelTuiSessions = useChatPanelTuiSidebarSessions();
  const sortedSessions = useMemo(
    () => sortSessionsByActivity([...chatPanelTuiSessions, ...sessions]),
    [chatPanelTuiSessions, sessions]
  );
  const repoMap = useAtomValue(repoMapAtom);
  const repos = useAtomValue(reposAtom);
  const [savedWorkspaces, setSavedWorkspaces] = useAtom(savedWorkspacesAtom);
  const activeWorkspaceId = useAtomValue(activeWorkspaceIdAtom);
  const dispatchSetWorkspaceFolders = useSetAtom(setWorkspaceFoldersAtom);
  const setActiveWorkspaceName = useSetAtom(activeWorkspaceNameAtom);
  const { localAccounts } = useKeyVault({ autoLoad: true });
  const { installedCliAgents, builtInRustAgents, customRustAgents } =
    useLaunchpadAgentCatalog();
  const { orgs: agentOrgs } = useAgentOrgs();
  const { selectRepo, forceRefreshRepos } = useRepoSelection({
    autoLoad: false,
  });
  const repoPathToName = useMemo(() => buildRepoPathToName(repoMap), [repoMap]);
  const resolveWorkspaceRepoName = useMemo(
    () => buildWorkspaceRepoNameResolver(repos),
    [repos]
  );

  const [groupByMode, setGroupByMode] = useAtom(sidebarGroupByAtom);
  const [includeExternal, setIncludeExternal] = useAtom(
    sidebarIncludeExternalAtom
  );
  const [groupVisibleCounts, setGroupVisibleCounts] = useState<
    Map<string, number>
  >(new Map());
  const [expandedSubagentParentIds, setExpandedSubagentParentIds] = useState<
    Set<string>
  >(() => new Set());
  const [projectsGroupVisibleCounts, setProjectsGroupVisibleCounts] = useState<
    Map<string, number>
  >(new Map());
  const [collapsedSectionIds, setCollapsedSectionIds] = useState<Set<string>>(
    () => new Set(DEFAULT_COLLAPSED_SECTION_IDS)
  );
  const [foldersCollapsedSectionIds, setFoldersCollapsedSectionIds] = useState<
    Set<string>
  >(
    () =>
      new Set([
        FOLDERS_MY_AGENTS_COLLAPSE_SECTION_ID,
        FOLDERS_MY_AGENT_ORGS_COLLAPSE_SECTION_ID,
      ])
  );
  const [projectsCollapsedSectionIds, setProjectsCollapsedSectionIds] =
    useState<Set<string>>(() => new Set());

  const untitledSession = t("sidebar.defaults.untitledSession");
  const newSessionLabel = t("labels.newSession");
  const pinFolderLabel = tCommon("sessions:chat.pinSession", "Pin");
  const unpinFolderLabel = tCommon("sessions:chat.unpinSession", "Unpin");
  const createProjectLabel = tProjects("projects.createProject");
  const createWorkItemLabel = tProjects("workItems.createWorkItem");
  const workspacesLabel = t("launchpad.dashboardTitle");
  const workItemsLabel = t("labels.workItems");
  const importGithubIssuesLabel = tProjects("githubIssuesImport.menuLabel");
  const addOrgLabel = t("collaboration.addOrg");
  const manageOrgLabel = t("collaboration.manageOrg");
  const searchPlaceholder =
    activeSidebarKey === "projects"
      ? t("sidebar.search.projects")
      : activeSidebarKey === "folders"
        ? t("sidebar.search.folders")
        : t("sidebar.search.sessions");
  const noSearchResultsTitle = t("sidebar.empty.noSearchResults");
  const orgSelectorOptions = useMemo(() => {
    const options: SelectOption[] = [
      {
        value: DEFAULT_SESSION_ORG_ID,
        label: tProjects("orgs.personalOrg"),
        icon: <Laptop size={13} strokeWidth={2} />,
      },
    ];
    const seenOrgIds = new Set([DEFAULT_SESSION_ORG_ID]);
    // Cloud orgs render as their OWN `cloud:<orgId>` entries (with the badge)
    // below. A local project-org alias (external_org_id → cloud org, created
    // by ensureProjectOrgForCloudOrg) is an internal backing row for the
    // collab outbox, NOT a user-facing org — hide it when its cloud
    // counterpart is loaded, else it double-lists as a plain no-badge entry.
    // Once the roster HAS loaded successfully, an alias absent from it means
    // the cloud org no longer exists (deleted / backend reset) — hide it too,
    // or every dead org lingers forever as a plain local entry (there is no
    // other GC path for alias rows). Kept only while the roster is unknown
    // (signed out / offline / mid-fetch) so the org's local project data
    // stays reachable.
    const loadedCloudOrgIds = new Set(cloudOrgs.map((org) => org.orgId));
    for (const org of projectOrgs) {
      if (seenOrgIds.has(org.id)) continue;
      if (
        org.external_org_id &&
        (cloudOrgsLoaded || loadedCloudOrgIds.has(org.external_org_id))
      ) {
        continue;
      }
      seenOrgIds.add(org.id);
      options.push({
        value: org.id,
        label: org.name,
        icon: <Laptop size={13} strokeWidth={2} />,
      });
    }
    // Managed ORG2 Cloud orgs — a visually distinct group appended AFTER the
    // local entries. Values are namespaced `cloud:<orgId>` so they can never
    // collide with local project-org ids or the scope-filter machinery.
    for (const org of cloudOrgs) {
      options.push({
        value: buildCloudOrgSelectorValue(org.orgId),
        label: org.name,
        icon: <Cloud size={13} strokeWidth={2} />,
        dataTestId: `sidebar-cloud-org-option-${org.orgId}`,
      });
    }
    return options;
  }, [cloudOrgs, cloudOrgsLoaded, projectOrgs, tProjects]);

  const activeOrgId = useMemo(
    () =>
      orgSelectorOptions.some((option) => option.value === selectedOrgId)
        ? selectedOrgId
        : DEFAULT_SESSION_ORG_ID,
    [orgSelectorOptions, selectedOrgId]
  );

  // Cloud imports/forks are stamped with the BARE cloud org id while the
  // selector value is namespaced (`cloud:<id>`) — accept both. See
  // orgFilter.ts.
  const sessionFilterOrgIds = useMemo(
    () => buildSessionOrgFilterIds(activeOrgId),
    [activeOrgId]
  );

  const activeCloudOrg = useMemo(() => {
    const cloudOrgId = parseCloudOrgSelectorValue(activeOrgId);
    if (!cloudOrgId) return null;
    return cloudOrgs.find((org) => org.orgId === cloudOrgId) ?? null;
  }, [activeOrgId, cloudOrgs]);
  const activeCloudOrgId = activeCloudOrg?.orgId ?? null;

  const setSidebarActiveCloudOrgId = useSetAtom(sidebarActiveCloudOrgIdAtom);
  useEffect(() => {
    setSidebarActiveCloudOrgId(activeCloudOrgId);
    return () => setSidebarActiveCloudOrgId(null);
  }, [activeCloudOrgId, setSidebarActiveCloudOrgId]);

  // Sessions explicitly tagged into the active cloud org (MoveToOrgDialog)
  // match the cloud scope even without a stamped orgId.
  const sessionOrgTags = useAtomValue(sessionOrgTagsAtom);
  const cloudTaggedSessionIds = useMemo(() => {
    if (!activeCloudOrgId) return undefined;
    const ids = new Set<string>();
    for (const sessionId of Object.keys(sessionOrgTags)) {
      if (
        cloudOrgIdsForSession(sessionOrgTags, sessionId).includes(
          activeCloudOrgId
        )
      ) {
        ids.add(sessionId);
      }
    }
    return ids;
  }, [activeCloudOrgId, sessionOrgTags]);

  // Per-org member filter for the cloud "Team sessions" section.
  const [cloudMemberFilters, setCloudMemberFilters] = useState<
    Map<string, string | null>
  >(new Map());
  const cloudMemberFilter = activeCloudOrgId
    ? (cloudMemberFilters.get(activeCloudOrgId) ?? null)
    : null;
  const handleCloudMemberFilterChange = useCallback(
    (ownerUserId: string | null) => {
      if (!activeCloudOrgId) return;
      setCloudMemberFilters((previous) =>
        new Map(previous).set(activeCloudOrgId, ownerUserId)
      );
    },
    [activeCloudOrgId]
  );

  const {
    cloudMenuItems,
    cloudThreadedLocalSessionIds,
    selectedCloudMenuItemId,
    handleCloudRemoteItemClick,
    handleCloudRemoteItemRemove,
    cloudMemberFilterDropdown,
    cloudRemoteRowMap,
  } = useCloudSessionsSection({
    orgId: activeCloudOrgId,
    sessions,
    memberFilter: cloudMemberFilter,
    activeSessionId,
    onMemberFilterChange: handleCloudMemberFilterChange,
  });

  const {
    menuItems,
    sessionMap,
    subagentParentIds,
    isLoadMoreId,
    getLoadMoreGroupId,
  } = useSessionMenuItems({
    sortedSessions,
    visitedSessions,
    repoPathToName,
    groupByMode,
    untitledSession,
    searchQuery: sidebarSearchQueries.workstation,
    selectedOrgIds: sessionFilterOrgIds,
    extraSessionIds: cloudTaggedSessionIds,
    // Threaded position wins: mine-rows shown inside a fork thread leave
    // the flat local list (sessionMap keeps them for click routing).
    excludedSessionIds: cloudThreadedLocalSessionIds,
    includeExternal,
    groupVisibleCounts,
    expandedSubagentParentIds,
  });
  const {
    menuItems: projectsWorkItemMenuItems,
    projectMap: projectsProjectMap,
    workItemMap: projectsWorkItemMap,
    linearWorkItemMap: projectsLinearWorkItemMap,
    localOrgMap: projectsLocalOrgMap,
    linearOrgMap: projectsLinearOrgMap,
    loading: projectsWorkItemsLoading,
    getLoadMoreGroupId: getProjectsLoadMoreGroupId,
    loadLinearOrgWorkItems: loadProjectsLinearOrgWorkItems,
    toChatPanelProject,
    toChatPanelWorkItem,
    openLinearOrg: openProjectsLinearOrg,
    openLinearWorkItem: openProjectsLinearWorkItem,
  } = useProjectsWorkItemMenuItems({
    enabled: activeSidebarKey === "projects",
    groupVisibleCounts: projectsGroupVisibleCounts,
    searchQuery: sidebarSearchQueries.projects,
    selectedOrgId: activeOrgId,
  });

  const rename = useRenameSessionModal();
  const activeChatPanelTab = useAtomValue(activeChatPanelTabAtom);
  const benchmarkBatchStatus = useAtomValue(benchmarkAgentBatchStatusAtom);
  const activeChatPanelTuiSessionId =
    activeChatPanelTab?.type === "terminal"
      ? toChatPanelTuiSessionId(activeChatPanelTab.id)
      : "";
  const highlightedSessionId = activeChatPanelTuiSessionId
    ? activeChatPanelTuiSessionId
    : benchmarkBatchStatus?.items.some(
          (item) => item.sessionId === activeSessionId
        )
      ? benchmarkBatchStatus.masterSessionId
      : activeSessionId;

  const { pinnedMenuItems } = usePinnedMenuItems({
    activeSidebarKey,
    createProjectLabel,
    createWorkItemLabel,
    importGithubIssuesLabel,
    newSessionLabel,
    workspacesLabel,
    workItemsLabel,
    t,
  });
  const sessionSidebarMenuItems = useSessionSidebarMenuItems({
    menuItems,
    sessionCreatorDrafts,
    t,
  });
  const clearActiveWorkspace = useCallback(() => {
    dispatchSetWorkspaceFolders([], null);
    setActiveWorkspaceName(null);
  }, [dispatchSetWorkspaceFolders, setActiveWorkspaceName]);

  const resetOpsControlStateForProjectsContent = useCallback(() => {
    const stationMode: StationMode = "my-station";
    setStationMode(stationMode);
    setStationChatVisible(stationMode, true);
    setOpsControlPeekHost(null);
    setOpsControlFocusedTab(null);
  }, [
    setOpsControlFocusedTab,
    setOpsControlPeekHost,
    setStationChatVisible,
    setStationMode,
  ]);

  const handleAddWorkspaceFolder = useCallback(() => {
    openWorkspaceSpotlight("add");
  }, []);
  const handleCreateMultiRepoWorkspace = useCallback(() => {
    openWorkspaceSpotlight("create");
  }, []);

  const handleOpenWorkspace = useCallback(
    (workspace: WorkspaceRecord) => {
      openWorkspaceTarget({
        dispatchSetWorkspaceFolders,
        resetOpsControlStateForProjectsContent,
        resolveWorkspaceRepoName,
        setActiveWorkspaceName,
        workspace,
      });
      navigate(ROUTES.workStation.code.path);
    },
    [
      dispatchSetWorkspaceFolders,
      navigate,
      resetOpsControlStateForProjectsContent,
      resolveWorkspaceRepoName,
      setActiveWorkspaceName,
    ]
  );

  const handleOpenRepo = useCallback(
    (repo: Repo) => {
      openRepoTarget({
        dispatchSetWorkspaceFolders,
        resetOpsControlStateForProjectsContent,
        selectRepo,
        setActiveWorkspaceName,
        repoId: repo.id,
      });
      navigate(ROUTES.workStation.code.path);
    },
    [
      dispatchSetWorkspaceFolders,
      navigate,
      resetOpsControlStateForProjectsContent,
      selectRepo,
      setActiveWorkspaceName,
    ]
  );

  const { openWorkspaceMenu, openRepoMenu } = useFoldersSidebarContextMenu({
    activeWorkspaceId,
    clearActiveWorkspace,
    forceRefreshRepos,
    onOpenWorkspace: handleOpenWorkspace,
    onOpenRepo: handleOpenRepo,
    setSavedWorkspaces,
    tCommon,
  });

  const handleMoreActionsForWorkspace = useCallback(
    (
      _event: React.MouseEvent<HTMLButtonElement>,
      workspace: WorkspaceRecord
    ) => {
      const itemId = `${FOLDERS_WORKSPACE_ITEM_PREFIX}${workspace.workspaceId}`;
      setActiveFolderMoreMenuId(itemId);
      void openWorkspaceMenu(workspace).finally(() => {
        setActiveFolderMoreMenuId((current) =>
          current === itemId ? "" : current
        );
      });
    },
    [openWorkspaceMenu]
  );
  const handleMoreActionsForRepo = useCallback(
    (_event: React.MouseEvent<HTMLButtonElement>, repo: Repo) => {
      const itemId = `${FOLDERS_REPO_ITEM_PREFIX}${repo.id}`;
      setActiveFolderMoreMenuId(itemId);
      void openRepoMenu(repo).finally(() => {
        setActiveFolderMoreMenuId((current) =>
          current === itemId ? "" : current
        );
      });
    },
    [openRepoMenu]
  );

  const foldersSidebarMenuItems = useFoldersSidebarMenuItems({
    savedWorkspaces,
    repos,
    localAccounts,
    installedCliAgents,
    builtInRustAgents,
    customRustAgents,
    agentOrgs,
    t,
    tCommon,
    onAddWorkspaceFolder: handleAddWorkspaceFolder,
    onCreateMultiRepoWorkspace: handleCreateMultiRepoWorkspace,
    onOpenWorkspace: handleOpenWorkspace,
    onOpenRepo: handleOpenRepo,
    onMoreActionsForWorkspace: handleMoreActionsForWorkspace,
    onMoreActionsForRepo: handleMoreActionsForRepo,
    activeMoreMenuId: activeFolderMoreMenuId,
  });
  const projectsSidebarMenuItems = projectsWorkItemMenuItems;

  const { selectedMenuItemId, sessionSelectedMenuItemId } =
    resolveSelectedMenuItemIds({
      activeSessionCreatorDraftId,
      activeSessionId: highlightedSessionId,
      activeSidebarKey,
      chatPanelContentMode,
      chatPanelCreateTarget,
      chatPanelSelectedProject,
      chatPanelSelectedWorkItem,
      chatPanelSelectedWorkspace,
      chatPanelWorkspaceDashboardOpen,
      chatPanelExploreOpen,
      opsControlRoutePath: ROUTES.workStation.opsControl.path,
      pathname: location.pathname,
      projectsSelectedMenuItemId,
      sessionCreatorDrafts,
    });
  const resolvedCollapsedSectionIds =
    activeSidebarKey === "projects"
      ? projectsCollapsedSectionIds
      : activeSidebarKey === "folders"
        ? foldersCollapsedSectionIds
        : collapsedSectionIds;
  const resolvedSetCollapsedSectionIds =
    activeSidebarKey === "projects"
      ? setProjectsCollapsedSectionIds
      : activeSidebarKey === "folders"
        ? setFoldersCollapsedSectionIds
        : setCollapsedSectionIds;

  const activateMyStationRouteForProjectsContent = useCallback(() => {
    const targetRoute = ROUTES.workStation.code.path;
    resetOpsControlStateForProjectsContent();
    if (location.pathname !== targetRoute) navigate(targetRoute);
  }, [location.pathname, navigate, resetOpsControlStateForProjectsContent]);

  const activateMyStationRouteForProjectTabContent = useCallback(() => {
    const stationMode: StationMode = "my-station";
    const targetRoute = ROUTES.workStation.code.path;
    setStationMode(stationMode);
    setStationChatVisible(stationMode, true);
    setOpsControlPeekHost(null);
    setOpsControlFocusedTab(null);
    if (location.pathname !== targetRoute) navigate(targetRoute);
  }, [
    location.pathname,
    navigate,
    setOpsControlFocusedTab,
    setOpsControlPeekHost,
    setStationChatVisible,
    setStationMode,
  ]);

  const { handleGoToNewSession } = useSessionEntryActions({
    goToNewSession,
    navigateChatPanel,
    setChatPanelCreateTarget,
  });

  const {
    handleDeleteSession,
    handleExportMarkdown,
    handleMenuItemClick,
    handleTogglePin,
  } = useWorkstationSidebarHandlers({
    activeSessionId,
    selectedMenuItemId: sessionSelectedMenuItemId,
    sessionMap,
    isLoadMoreId,
    getLoadMoreGroupId,
    sessionRouteLabel: t("routes.session"),
    goToNewSession: handleGoToNewSession,
    navigateTo,
    openSession,
    promoteActiveSessionCreatorDraft,
    setGroupVisibleCounts,
    tCommon,
    onOpenChatPanelTab: activateChatPanelTab,
    onCloseChatPanelTab: closeAndDestroyChatPanelTab,
    onCloudRemoteItemClick: handleCloudRemoteItemClick,
  });
  const handleOpenInNewTab = useCallback(
    (sessionId: string) => {
      activateMyStationRouteForProjectTabContent();
      navigateChatPanel({ kind: CHAT_PANEL_SURFACE_KIND.SESSION });
      if (isChatPanelTuiSessionId(sessionId)) {
        const tabId = getChatPanelTabIdFromTuiSessionId(sessionId);
        if (tabId) activateChatPanelTab(tabId);
        return;
      }
      const session = sessionMap.get(sessionId);
      openSessionInNewChatTab({
        sessionId,
        sessionName: session?.name,
        repoPath: session?.repoPath,
      });
    },
    [
      activateChatPanelTab,
      activateMyStationRouteForProjectTabContent,
      navigateChatPanel,
      openSessionInNewChatTab,
      sessionMap,
    ]
  );

  const handleToggleSubagentExpansion = useCallback((sessionId: string) => {
    setExpandedSubagentParentIds((previousIds) => {
      const nextIds = new Set(previousIds);
      if (nextIds.has(sessionId)) {
        nextIds.delete(sessionId);
      } else {
        nextIds.add(sessionId);
      }
      return nextIds;
    });
  }, []);

  const moveToOrg = useMoveToOrgDialog();
  const cloudSyncLevel = useCloudSyncLevelDialog();
  const cloudShare = useCloudSessionShareDialog();
  const handleMenuItemContextMenu = useWorkstationSidebarContextMenu({
    sessionMap,
    rename,
    handleDeleteSession,
    handleDeleteDraft: deleteSessionCreatorDraft,
    handleExportMarkdown,
    handleOpenInNewTab,
    handleTogglePin,
    isMoveEligible: moveToOrg.isMoveEligible,
    handleOpenMoveToOrg: moveToOrg.openMoveToOrg,
    moveToOrgLabel: t("cloud.moveToOrg.menuItem"),
    isCloudSyncLevelEligible: cloudSyncLevel.isSyncLevelEligible,
    handleOpenCloudSyncLevel: cloudSyncLevel.openSyncLevel,
    cloudSyncLevelLabel: t("cloud.syncLevel.menuItem"),
    isCloudShareEligible: cloudShare.isCloudShareEligible,
    handleOpenCloudShare: cloudShare.openCloudShare,
    cloudShareLabel: t("cloud.share.menuItem"),
    handleCloudRemoteItemRemove,
    tCommon,
  });

  const decorateSessionRowActions = useDecorateSessionRowActions({
    activeSessionMoreMenuId,
    deleteSessionCreatorDraft,
    handleMenuItemContextMenu,
    handleTogglePin,
    handleToggleSubagentExpansion,
    expandedSubagentParentIds,
    pinLabel: pinFolderLabel,
    sessionMap,
    setActiveSessionMoreMenuId,
    subagentParentIds,
    tCommon,
    unpinLabel: unpinFolderLabel,
  });
  const decoratedSessionSidebarMenuItems = useMemo(
    () =>
      // Cloud scope: the fork-threaded "Team sessions" section trails the
      // (org-filtered) local list. Appended AFTER row-action decoration —
      // cloud rows carry their own Replay/Fork actions.
      cloudMenuItems.length > 0
        ? [
            ...decorateSessionRowActions(sessionSidebarMenuItems),
            ...cloudMenuItems,
          ]
        : decorateSessionRowActions(sessionSidebarMenuItems),
    [cloudMenuItems, decorateSessionRowActions, sessionSidebarMenuItems]
  );
  const sidebarMenuItems =
    activeSidebarKey === "projects"
      ? projectsSidebarMenuItems
      : activeSidebarKey === "folders"
        ? foldersSidebarMenuItems
        : decoratedSessionSidebarMenuItems;

  const handleFoldersMenuItemClick = useFoldersMenuItemClick({
    navigate,
    repos,
    resetOpsControlStateForProjectsContent,
    savedWorkspaces,
    navigateChatPanel,
    setFoldersDashboardSelected,
    setFoldersExploreSelected,
    setProjectsSelectedMenuItemId,
  });
  const handleProjectsMenuItemClick = useProjectsMenuItemClick({
    activateMyStationRouteForProjectTabContent,
    activateMyStationRouteForProjectsContent,
    getProjectsLoadMoreGroupId,
    loadProjectsLinearOrgWorkItems,
    navigateChatPanel,
    openProjectsLinearOrg,
    openProjectsLinearWorkItem: openProjectsLinearWorkItem,
    projectsLinearOrgMap,
    projectsLinearWorkItemMap,
    projectsLocalOrgMap,
    projectsProjectMap,
    projectsWorkItemMap,
    resetOpsControlStateForProjectsContent,
    setProjectsGroupVisibleCounts,
    setProjectsSelectedMenuItemId,
    toChatPanelProject,
    toChatPanelWorkItem,
  });
  const handleOpenSpotlight = useCallback(() => {
    setSpotlightOpen(true);
  }, [setSpotlightOpen]);
  const handleAddOrgFromSelector = useCallback(() => {
    resetOpsControlStateForProjectsContent();
    setProjectsSelectedMenuItemId(COLLAB_ADD_ORG_MENU_ITEM_ID);
    navigateChatPanel({ kind: CHAT_PANEL_SURFACE_KIND.NEW_COLLAB_ORG });
  }, [navigateChatPanel, resetOpsControlStateForProjectsContent]);
  // UX decision (scope vs. panel): picking an org in the selector ONLY
  // switches the sidebar scope — it never navigates the chat panel. The org
  // management panel opens via the dropdown's explicit manage action,
  // rendered only while a CLOUD org is the active scope.
  const handleOrgSelectorChange = useCallback((orgId: string) => {
    // Picking an org ONLY switches the sidebar scope. A cloud scope shows
    // the org's local sessions (stamped org id or explicit cloud tag) plus
    // the fork-threaded "Team sessions" section (useCloudSessionsSection).
    setSelectedOrgId(orgId);
  }, []);
  const handleManageActiveOrg = useCallback(() => {
    // Cloud orgs open the CLOUD_ORG management panel; Personal / local
    // project orgs have no management panel and therefore no button.
    if (!activeCloudOrg) return;
    resetOpsControlStateForProjectsContent();
    navigateChatPanel({
      kind: CHAT_PANEL_SURFACE_KIND.CLOUD_ORG,
      cloudOrg: { orgId: activeCloudOrg.orgId },
    });
  }, [
    activeCloudOrg,
    navigateChatPanel,
    resetOpsControlStateForProjectsContent,
  ]);
  const renderSessionMenuItemWrapper =
    useRenderSessionMenuItemWrapper(sessionMap);
  // Cloud teammate rows without published segments render disabled — the
  // native title tooltip explains why (the row primitive has no tooltip
  // slot of its own).
  const renderWorkstationMenuItemWrapper = useCallback(
    (item: NavigationMenuItem, node: React.ReactElement) => {
      if (item.id.startsWith(CLOUD_REMOTE_ITEM_PREFIX)) {
        if (item.disabled) {
          // Two distinct dead-ends: the owner never published segments vs
          // the owner shares metadata only (access ladder) — name the one
          // that actually applies.
          const metadataOnly =
            cloudRemoteRowMap.get(item.id)?.accessMode === "metadata_only";
          return (
            <div
              key={item.key}
              title={t(
                metadataOnly
                  ? "cloud.sidebar.metadataOnly"
                  : "cloud.sidebar.notPublished"
              )}
            >
              {node}
            </div>
          );
        }
        return (
          <CloudSessionHoverCard
            key={item.key}
            row={cloudRemoteRowMap.get(item.id)}
            position="right-start"
            mouseEnterDelay={1000}
            mouseLeaveDelay={100}
          >
            {node}
          </CloudSessionHoverCard>
        );
      }
      return renderSessionMenuItemWrapper(item, node);
    },
    [cloudRemoteRowMap, renderSessionMenuItemWrapper, t]
  );
  const renderProjectsMenuItemWrapper = useRenderProjectsMenuItemWrapper({
    projectsLinearWorkItemMap,
    projectsWorkItemMap,
  });

  const handleSessionMenuItemClick = useCallback(
    (key: string, item: NavigationMenuItem) => {
      if (item.id === WORKSPACES_SIDEBAR_MENU_ITEM_ID) {
        handleSidebarLayerChange("folders");
        return;
      }
      if (item.id === WORK_ITEMS_SIDEBAR_MENU_ITEM_ID) {
        handleSidebarLayerChange("projects");
        return;
      }
      if (isChatTerminalSidebarItem(item.id)) {
        activateChatPanelTab(getChatTerminalTabId(item.id));
        return;
      }
      handleMenuItemClick(key, item);
    },
    [activateChatPanelTab, handleMenuItemClick, handleSidebarLayerChange]
  );

  const handleBackToSessionSidebar = useCallback(() => {
    handleSidebarLayerChange("workstation");
  }, [handleSidebarLayerChange]);

  const sidebarLayerHeader =
    activeSidebarKey === "workstation" ? null : (
      <div className="shrink-0 px-3">
        <SidebarHeaderNavButton
          icon={ChevronLeft}
          label={
            activeSidebarKey === "folders" ? workspacesLabel : workItemsLabel
          }
          onClick={handleBackToSessionSidebar}
        />
      </div>
    );

  const resolvedMenuItemClick =
    activeSidebarKey === "projects"
      ? handleProjectsMenuItemClick
      : activeSidebarKey === "folders"
        ? handleFoldersMenuItemClick
        : handleSessionMenuItemClick;

  const handleFoldersMenuItemContextMenu = useCallback(
    (event: React.MouseEvent, _key: string, item: NavigationMenuItem) => {
      if (item.id.startsWith(FOLDERS_WORKSPACE_ITEM_PREFIX)) {
        const workspaceId = item.id.slice(FOLDERS_WORKSPACE_ITEM_PREFIX.length);
        const workspace = savedWorkspaces.find(
          (candidate) => candidate.workspaceId === workspaceId
        );
        if (!workspace) return;
        event.preventDefault();
        event.stopPropagation();
        void openWorkspaceMenu(workspace);
        return;
      }
      if (item.id.startsWith(FOLDERS_REPO_ITEM_PREFIX)) {
        const repoId = item.id.slice(FOLDERS_REPO_ITEM_PREFIX.length);
        const repo = repos.find((candidate) => candidate.id === repoId);
        if (!repo) return;
        event.preventDefault();
        event.stopPropagation();
        void openRepoMenu(repo);
      }
    },
    [openRepoMenu, openWorkspaceMenu, repos, savedWorkspaces]
  );

  const resolvedMenuItemContextMenu =
    activeSidebarKey === "workstation"
      ? handleMenuItemContextMenu
      : activeSidebarKey === "folders"
        ? handleFoldersMenuItemContextMenu
        : undefined;
  const resolvedRenderMenuItemWrapper =
    activeSidebarKey === "projects"
      ? renderProjectsMenuItemWrapper
      : activeSidebarKey === "folders"
        ? undefined
        : renderWorkstationMenuItemWrapper;
  const allSectionIds = useMemo(
    () => getAllSectionIds(sidebarMenuItems),
    [sidebarMenuItems]
  );
  const handleCollapseAll = useCallback(() => {
    setCollapsedSectionIds(new Set(allSectionIds));
  }, [allSectionIds]);
  const handleMarkAllRead = useCallback(() => {
    markAllSessionsVisited(sessions.map((session) => session.session_id));
  }, [sessions]);
  const handleRefreshSessions = useCallback(() => {
    void loadSidebarSessions({ forceRefresh: true });
  }, []);
  const handleCollapseAllActiveSections = useCallback(() => {
    resolvedSetCollapsedSectionIds(new Set(allSectionIds));
  }, [allSectionIds, resolvedSetCollapsedSectionIds]);
  const isLoading =
    activeSidebarKey === "workstation"
      ? sessionsLoading && sessions.length === 0
      : activeSidebarKey === "projects"
        ? projectsWorkItemsLoading && projectsSidebarMenuItems.length === 0
        : false;
  const sidebarBottomRightActions = useSidebarBottomRightActions({
    activeSidebarKey,
    groupByMode,
    includeExternal,
    handleCollapseAll,
    handleCollapseAllActiveSections,
    handleMarkAllRead,
    handleRefreshSessions,
    setGroupByMode,
    setIncludeExternal,
    t,
  });

  const resolvedSelectedMenuItemId =
    activeSidebarKey === "workstation" && selectedCloudMenuItemId
      ? selectedCloudMenuItemId
      : selectedMenuItemId;

  useWorkstationSidebarMemory({
    activeSessionId,
    activeSidebarKey,
    allSectionIds,
    collapsedSectionIds,
    groupByMode,
    pinnedMenuItems,
    selectedMenuItemId: resolvedSelectedMenuItemId,
    sidebarMenuItems,
    tabCount: 0,
  });

  return (
    <>
      <NavigationSidebar
        items={[]}
        activeKey={activeSidebarKey}
        onChange={() => undefined}
        menuItems={sidebarMenuItems}
        pinnedMenuItems={pinnedMenuItems}
        selectedKey={resolvedSelectedMenuItemId}
        onMenuItemClick={resolvedMenuItemClick}
        onMenuItemContextMenu={resolvedMenuItemContextMenu}
        renderMenuItemWrapper={resolvedRenderMenuItemWrapper}
        preListContent={sidebarLayerHeader}
        compactRows
        onAddNew={handleOpenSpotlight}
        addIcon={Search}
        addLabel={tCommon("actions.search")}
        addTooltipContent={
          <SidebarSearchShortcutTooltip
            searchLabel={tCommon("actions.search")}
          />
        }
        search={{
          value: sidebarSearchQueries[activeSidebarKey],
          filterValue:
            activeSidebarKey === "workstation"
              ? ""
              : sidebarSearchQueries[activeSidebarKey],
          onChange: handleSidebarSearchChange,
          placeholder: searchPlaceholder,
          noResultsTitle: noSearchResultsTitle,
        }}
        listTopPadding
        bottomContent={
          <SidebarBottomBar
            leftContent={
              <SidebarOrgSelector
                value={activeOrgId}
                options={orgSelectorOptions}
                addOrgLabel={addOrgLabel}
                manageLabel={manageOrgLabel}
                onChange={handleOrgSelectorChange}
                onAddOrg={handleAddOrgFromSelector}
                onManageOrg={activeCloudOrg ? handleManageActiveOrg : undefined}
              />
            }
            rightActions={sidebarBottomRightActions}
            settingsAction={<SidebarSettingsMenuButton />}
          />
        }
        isLoading={isLoading}
        collapsibleSections
        collapsedSectionIds={resolvedCollapsedSectionIds}
        onCollapsedSectionsChange={resolvedSetCollapsedSectionIds}
      />
      <RenameModal
        visible={rename.visible}
        currentName={rename.currentName}
        title={tCommon("actions.rename") + " " + t("routes.session")}
        placeholder={t("sidebar.defaults.enterSessionName")}
        loading={rename.loading}
        onCancel={rename.onCancel}
        onConfirm={(newName) => rename.onConfirm(newName, sessionMap)}
      />
      <MoveToOrgDialog
        session={moveToOrg.moveDialogSession}
        onClose={moveToOrg.closeMoveToOrg}
      />
      {/* Per-session cloud access ladder (§13.4): Off / Metadata only /
          Full replay + visibility, per cloud org. */}
      <CloudSyncLevelDialog
        session={cloudSyncLevel.syncLevelSession}
        onClose={cloudSyncLevel.closeSyncLevel}
      />
      {/* Cloud per-session shares (0012): directed grants + guest links. */}
      <CloudSessionShareDialog
        session={cloudShare.cloudShareSession}
        orgs={cloudShare.cloudShareOrgs}
        onClose={cloudShare.closeCloudShare}
      />
      {/* Consumes orgii://cloud/session share deep links (0012): resolve →
          confirm → read-only guest import. */}
      <CloudShareImportDialog />
      {/* Consumes orgii://cloud/join invite deep links (ORG2 Cloud):
          confirm → accept_invite → refresh org2CloudOrgsAtom. */}
      <JoinCloudOrgDialog />
      <ForkCheckoutPickerDialog />
      {/* Member-filter dropdown for the cloud "Team sessions" section,
          anchored to its section-header action button. */}
      {cloudMemberFilterDropdown}
    </>
  );
};
