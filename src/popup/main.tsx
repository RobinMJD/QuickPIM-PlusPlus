import { AccessIcon } from "../components/AccessIcon";
import { Fragment, useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import "../styles.css";
import "./popup.css";
import {
  DEFAULT_ACTIVE_CACHE_TTL_MS,
  DEFAULT_ELIGIBLE_CACHE_TTL_MS,
  STALE_ELIGIBLE_CACHE_TTL_MS,
  getTargetEntriesFromCache,
  loadDataCache,
  replaceApprovalOverlay,
  mergeTargetEntries,
  saveDataCache,
  splitActivationResultByTarget,
  updateCacheFromTargetResults
} from "../lib/cache";
import { DEACTIVATION_RETRY_KEY, DEACTIVATION_RETRY_NOTICE_MS, loadDeactivationRetries, visibleDeactivationRetries, type DeactivationRetry } from "../lib/deactivationRetry";

import {
  buildAccessCapabilityItems,
  buildTokenCacheKey,
  buildTargetCacheKey,
  buildTargetCacheKeys,
  classifyAccessFailure,
  getAccessSetupTargets,
  hasRequiredPortalToken,
  isTargetCacheKeyForCurrentIdentity,
  type AccessCapabilityItem
} from "../lib/access";
import { filterLoadErrorsForAccessState } from "../lib/accessMessages";
import {
  coerceDurationForItems,
  attachKnownTenantIdentities,
  buildActivationItemLookup,
  filterAssignedActiveItems,
  formatActivationItemStatusLabel,
  formatLoadMessages,
  getActivationRequirements,
  getActivatableItems,
  applyQuickFilters,
  getDeactivatableItems,
  getBundlePreflight,
  getDurationOptions,
  getRowActionState,
  requiresActivationApproval,
  mergeEligibleWithActive,
  getPortalUrlForTab,
  getPopupAccessSourceStatuses,
  getPopupAccessStatusSummary,
  tabLabel,
  type PopupAccessSourceStatus,
  type PopupAccessStatusSummary,
  type QuickFilter,
  type PopupTab,
  type RoleTab
} from "../lib/popupModel";
import {
  DEFAULT_SETTINGS,
  SETTINGS_KEY,
  SETTINGS_REVISION_KEY,
  addSavedJustification,
  buildFeatureCacheKey,
  MAX_FAVORITES,
  MAX_SAVED_JUSTIFICATIONS,
  getAutoEnabledFeatures,
  getDisplayName,
  getEnabledRoleFeatures,
  getDefaultSortDirection,
  getScopeLabel,
  loadSettingsSnapshot,
  mergeSettings,
  migrateLegacyItemSettingsForItems,
  mutateSettingsViaBackground,
  sortItems
} from "../lib/settings";
import type { SettingsSnapshot } from "../lib/settings";
import {
  learnReferenceDataFromItems,
  loadReferenceData,
  saveReferenceData
} from "../lib/referenceData";
import { MAX_USER_JUSTIFICATION_LENGTH, getGenericJustificationWarning } from "../lib/justifications";
import { getPortalTokenRecoveryTargets, needsPortalSignInCheck } from "../lib/portalTokenRefresh";
import {
  getPortalRecoveryTokenSignature,
  hasPortalRecoveryTokenChanged,
  sanitizePortalRecoveryStatus
} from "../lib/portalRecoveryTabs";
import { isOperationTimeoutError } from "../lib/async";
import { isTokenStatus, refreshTokenStatusFreshness } from "../lib/token";
import { sendRuntimeMessage } from "../lib/runtimeMessaging";
import { reportSourceState } from "../lib/troubleshootingClient";
import { sourceActionLabel, sourceWarningState, TroubleshootingShortcut, usePopupTroubleshooting } from "./Troubleshooting";
import { sanitizeErrorMessage } from "../lib/security";
import {
  activationItemIdentitiesMatch,
  getActivationItemTypeFromIdentity,
  getActivationItemIdentity,
  normalizeActivationItemId
} from "../lib/activationIdentity";
import { getIdentityContext, type IdentityContext } from "../lib/identityContext";
import {
  EDGE_ADDONS_URL,
  getExtensionDistributionInfo,
  type ExtensionDistributionInfo
} from "../lib/distribution";
import {
  sanitizeBrowserSyncStatus,
  type BrowserSyncReminderMode,
  type BrowserSyncStatus
} from "../lib/browserSync";
import {
  buildSettingsExportFileName,
  hasMigrationData,
  exportMigrationBackup
} from "../lib/settingsBackup";
import { RequestActivity, useRequestActivity } from "../components/RequestActivity";
import { getRequestItemProgress, getRequestResultVisibleUntil, createRequestProgressIndex, POPUP_RESULT_NOTICE_MS } from "../lib/requestActivity";
import { requestOperationMatchesIdentity } from "../lib/requestOperations";
import {
  isEndedActivationRequestStatus,
  activationScopeKey,
  getTrackedActivationRowState,
  SCHEDULE_START_CONFIRMATION_MS,
  trackedRequestMatchesItem,
  trackedRequestStatusLabel
} from "../lib/requestTracking";
import { TOKEN_STORAGE_KEYS } from "../lib/tokenStorage";
import type { QuickPimMessage } from "../lib/messages";
import { RoleList, type ApprovalRefreshState } from "./RoleList";
import { RefreshIcon } from "../components/RefreshIcon";
import { SmartProgressPanel } from "../components/SmartProgressPanel";
import {
  advanceOperationProgress,
  completeOperationProgress,
  createOperationProgress,
  failOperationProgress,
  type OperationProgress,
  type ProgressStepDefinition
} from "../lib/progress";
import {
  MAX_SELECTED_IDS,
  MAX_SEARCH_LENGTH,
  clearPopupDraft,
  hasPopupDraftContent,
  loadPopupDraft,
  savePopupDraft,
  type PopupDraftInput
} from "../lib/popupDraft";
import type {
  AccessDiagnostic,
  AccessSetupTarget,
  ActivationSnapshot,
  ActivationItem,
  ApprovalStatusResult,
  QuickPimBundle,
  QuickPimFeature,
  QuickPimDataCache,
  ReferenceDataCache,
  QuickPimSettings,
  PopupRequestMode,
  PortalRecoveryFocusResult,
  PortalRecoveryOpenResult,
  PortalRecoveryStatus,
  PortalTokenRefreshResult,
  SortDirection,
  SortMode,
  TokenStatus,
  TrackedPimRequestStatus
} from "../lib/types";

interface ActivationFailureNotice {
  errors: string[];
  recoveryTargets: RoleTab[];
}

const REFRESH_LOCAL_STEP: ProgressStepDefinition = {
  id: "local",
  label: "Reading local state",
  weight: 1.2,
  expectedDurationMs: 1_200
};
const REFRESH_ACCESS_STEP: ProgressStepDefinition = {
  id: "access",
  label: "Checking cache and portal access",
  weight: 1.8,
  expectedDurationMs: 1_800
};
const REFRESH_PORTAL_STEP: ProgressStepDefinition = {
  id: "portal",
  label: "Recovering Microsoft portal access",
  weight: 15,
  expectedDurationMs: 15_000
};
const REFRESH_SOURCES_STEP: ProgressStepDefinition = {
  id: "sources",
  label: "Refreshing role sources in parallel",
  weight: 12,
  expectedDurationMs: 12_000
};
const REFRESH_SAVE_STEP: ProgressStepDefinition = {
  id: "save",
  label: "Saving refreshed data",
  weight: 1.5,
  expectedDurationMs: 1_500
};
const TOKEN_STATUS_TIMEOUT_MS = 8_000;
const TOKEN_STATUS_ATTEMPT_TIMEOUT_MS = TOKEN_STATUS_TIMEOUT_MS / 2;
const PORTAL_TOKEN_REFRESH_TIMEOUT_MS = 17_000;
const MANUAL_PORTAL_SCAN_TIMEOUT_MS = 1_500;
const PORTAL_RECOVERY_BACKGROUND_POLL_INTERVAL_MS = 1_000;
const ACTIVATION_SNAPSHOT_TIMEOUT_MS = 25_000;

function createRequestOperationId(): string {
  if (typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  if (typeof crypto.getRandomValues !== "function") {
    throw new Error("Secure request identifiers are unavailable in this browser context.");
  }
  const entropy = new Uint32Array(3);
  crypto.getRandomValues(entropy);
  return `request_${Date.now().toString(36)}_${[...entropy].map((value) => value.toString(36)).join("")}`;
}

function buildRefreshProgressSteps(includePortalRecovery: boolean): readonly ProgressStepDefinition[] {
  return includePortalRecovery
    ? [REFRESH_LOCAL_STEP, REFRESH_ACCESS_STEP, REFRESH_PORTAL_STEP, REFRESH_SOURCES_STEP, REFRESH_SAVE_STEP]
    : [REFRESH_LOCAL_STEP, REFRESH_ACCESS_STEP, REFRESH_SOURCES_STEP, REFRESH_SAVE_STEP];
}

function emptyPortalRecoveryStatus(): PortalRecoveryStatus {
  return sanitizePortalRecoveryStatus(undefined);
}

async function readPortalRecoveryStatus(
  fallback: PortalRecoveryStatus = emptyPortalRecoveryStatus()
): Promise<PortalRecoveryStatus> {
  try {
    return sanitizePortalRecoveryStatus(
      await sendMessage<PortalRecoveryStatus>(
        { action: "getPortalRecoveryStatus" },
        { timeoutMs: 2_500, timeoutMessage: "Microsoft sign-in status check timed out." }
      )
    );
  } catch {
    return fallback;
  }
}

async function readTokenStatusWithRetry(fallback?: TokenStatus | null): Promise<TokenStatus> {
  let lastError: unknown;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const status = await sendMessage<TokenStatus>(
        { action: "getTokenStatus" },
        {
          timeoutMs: TOKEN_STATUS_ATTEMPT_TIMEOUT_MS,
          timeoutMessage: "Token status check timed out. Cached role data remains available."
        }
      );
      if (!isTokenStatus(status)) throw new Error("Microsoft access status was unavailable.");
      return status;
    } catch (error) {
      lastError = error;
      if (attempt === 0) {
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    }
  }
  if (fallback) {
    return refreshTokenStatusFreshness(fallback);
  }
  throw lastError;
}

function PopupApp() {
  const [tab, setTab] = useState<PopupTab>("all");
  const [lastVerifiedAt, setLastVerifiedAt] = useState<Partial<Record<AccessSetupTarget, number>>>({});
  const [unverifiedTargets, setUnverifiedTargets] = useState<AccessSetupTarget[]>([]);
  const [replaceBundleId, setReplaceBundleId] = useState<string>();
  const lastSource = useRef<PopupTab>("all");
  const searchRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const focusSearch = (event: KeyboardEvent) => {
      if (event.key !== "/" || event.metaKey || event.ctrlKey || event.altKey || !searchRef.current
          || (event.target instanceof HTMLElement && event.target.closest("input,textarea,select,[contenteditable]"))) return;
      event.preventDefault();
      searchRef.current.focus();
      searchRef.current.select();
    };
    document.addEventListener("keydown", focusSearch);
    return () => document.removeEventListener("keydown", focusSearch);
  }, []);
  const [settings, setSettings] = useState<QuickPimSettings>(DEFAULT_SETTINGS);
  const [eligibleItems, setEligibleItems] = useState<ActivationItem[]>([]);
  const [activeItems, setActiveItems] = useState<ActivationItem[]>([]);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [tokenStatus, setTokenStatus] = useState<TokenStatus | null>(null);
  const [referenceData, setReferenceData] = useState<ReferenceDataCache | undefined>();
  const [accessCapabilities, setAccessCapabilities] = useState<AccessCapabilityItem[]>([]);
  const [portalRecoveryStatus, setPortalRecoveryStatus] = useState<PortalRecoveryStatus>(() => emptyPortalRecoveryStatus());
  const troubleshootingEnabled = usePopupTroubleshooting(unverifiedTargets, portalRecoveryStatus);
  const [search, setSearch] = useState("");
  const [sortMode, setSortMode] = useState<SortMode>("name");
  const [sortDirection, setSortDirection] = useState<SortDirection>("ascending");
  const [quickFilters, setQuickFilters] = useState<Set<QuickFilter>>(new Set());
  const [durationHours, setDurationHours] = useState(DEFAULT_SETTINGS.preferences.defaultDurationHours);
  const [justification, setJustification] = useState("");
  const [ticketSystem, setTicketSystem] = useState("");
  const [ticketNumber, setTicketNumber] = useState("");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [isLoading, setIsLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [isManualRefreshing, setIsManualRefreshing] = useState(false);
  const [refreshProgress, setRefreshProgress] = useState<OperationProgress | null>(null);
  const [refreshSuccessKey, setRefreshSuccessKey] = useState(0);
  const [isActivationReviewOpen, setIsActivationReviewOpen] = useState(false);
  const [activationFailureNotice, setActivationFailureNotice] = useState<ActivationFailureNotice | null>(null);
  const [deactivationRetries, setDeactivationRetries] = useState<DeactivationRetry[]>([]);
  const [retryActionId, setRetryActionId] = useState<string>();
  const shownDeactivationRetries = visibleDeactivationRetries(deactivationRetries, getIdentityContext(tokenStatus));
  const visibleFailureErrors = activationFailureNotice?.errors.filter((text) =>
    !text.includes("at least 5 minutes before it can be disabled")
    || !shownDeactivationRetries.some((entry) => ["offered", "queued"].includes(entry.state)
      && text.startsWith(`${entry.item.displayName}:`)));
  const visibleActivationFailureNotice = activationFailureNotice && visibleFailureErrors?.length
    ? { ...activationFailureNotice, errors: visibleFailureErrors } : null;


  const [dismissedIdentityMismatchDetail, setDismissedIdentityMismatchDetail] = useState<string | undefined>();
  const [isActivating, setIsActivating] = useState(false);
  const [requestMode, setRequestMode] = useState<PopupRequestMode | undefined>();
  const [selectionIdentity, setSelectionIdentity] = useState<{ tenantId?: string; principalId?: string }>({});
  const [isPopupDraftReady, setIsPopupDraftReady] = useState(false);
  const [draftStorageError, setDraftStorageError] = useState("");
  const [hasRestoredPopupDraft, setHasRestoredPopupDraft] = useState(false);
  const [hasActivationDataLoaded, setHasActivationDataLoaded] = useState(false);
  const [resolvedActivationTargets, setResolvedActivationTargets] = useState<Set<AccessSetupTarget>>(new Set());
  const [distributionInfo, setDistributionInfo] = useState<ExtensionDistributionInfo | null>(null);
  const [portableDataAvailable, setPortableDataAvailable] = useState(false);
  const [browserSyncStatus, setBrowserSyncStatus] = useState<BrowserSyncStatus | null>(null);
  const draftSaveTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const refreshSuccessTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const refreshProgressClearTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const expiredActivationRefreshTimers = useRef<Partial<Record<AccessSetupTarget, number>>>({});
  const refreshRunId = useRef(0);
  const pendingAccessRechecks = useRef(new Set<AccessSetupTarget>());
  const refreshIssue = useRef<{ targets: AccessSetupTarget[]; detail: string } | undefined>(undefined);
  const activeRefreshRunId = useRef<number | undefined>(undefined);
  const manualRefreshRunId = useRef<number | undefined>(undefined);
  const activationRequestInFlight = useRef(false);
  const submissionIdRef = useRef<string | undefined>(undefined);
  const requestActivity = useRequestActivity();
  const waitingByScope = useMemo(() => {
    const now = Date.now();
    const waiting = new Map<string, NonNullable<ReturnType<typeof getTrackedActivationRowState>>>();
    for (const request of requestActivity.tracked) {
      const state = getTrackedActivationRowState(request, now);
      if (!state || !request.tenantId || !request.principalId) continue;
      const key = activationScopeKey(request);
      const previous = waiting.get(key);
      if (!previous || (state.activeFrom && (!previous.activeFrom || state.activeFrom < previous.activeFrom))) {
        waiting.set(key, state);
      }
    }
    return waiting;
  }, [requestActivity.tracked, requestActivity.clock]);
  const refreshedOperations = useRef(new Set<string>());
  const refreshedApprovals = useRef(new Map<string, TrackedPimRequestStatus | "checking">());
  const [approvalRefreshes, setApprovalRefreshes] = useState<Record<string, ApprovalRefreshState>>({});
  const approvalChecksInFlight = useRef(new Set<string>());
  const selectedIdsRef = useRef(selectedIds);
  const requestModeRef = useRef(requestMode);
  const selectionIdentityRef = useRef(selectionIdentity);
  const latestPopupDraft = useRef<PopupDraftInput | undefined>(undefined);
  const settingsMutationQueue = useRef<Promise<void>>(Promise.resolve());
  const settingsRef = useRef(settings);
  const settingsRevision = useRef(-1);
  const settingsEventGeneration = useRef(0);
  const tokenStatusRef = useRef<TokenStatus | null>(tokenStatus);
  const portalRecoveryStatusRef = useRef<PortalRecoveryStatus>(portalRecoveryStatus);
  const resolvedActivationIdentityKey = useRef<string | undefined>(undefined);
  const itemSettingsMigrationFingerprint = useRef("");

  useEffect(() => {
    let disposed = false;
    const reload = () => void loadDeactivationRetries().then((entries) => {
      if (!disposed) setDeactivationRetries(entries);
    }).catch(() => undefined);
    const changed = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
      if (area === "local" && changes[DEACTIVATION_RETRY_KEY]) reload();
    };
    reload();
    chrome.storage.onChanged?.addListener(changed);
    return () => { disposed = true; chrome.storage.onChanged?.removeListener(changed); };
  }, []);

  useEffect(() => {
    const now = Date.now();
    const deadlines = deactivationRetries.filter((entry) => ["submitted", "failed"].includes(entry.state))
      .map((entry) => entry.updatedAt + DEACTIVATION_RETRY_NOTICE_MS).filter((deadline) => deadline > now);
    if (!deadlines.length) return;
    const timer = setTimeout(() => {
      const focusedId = document.activeElement?.closest<HTMLElement>("[data-retry-id]")?.dataset.retryId;
      const expired = (entry: DeactivationRetry) => ["submitted", "failed"].includes(entry.state)
        && Date.now() >= entry.updatedAt + DEACTIVATION_RETRY_NOTICE_MS;
      const restoreFocus = deactivationRetries.some((entry) => entry.id === focusedId && expired(entry));
      setDeactivationRetries((current) => current.filter((entry) => !expired(entry)));
      if (restoreFocus) requestAnimationFrame(() => {
        if (!document.activeElement || document.activeElement === document.body) {
          document.querySelector<HTMLButtonElement>(".activation-settings-button")?.focus();
        }
      });
    }, Math.min(...deadlines) - now);
    return () => clearTimeout(timer);
  }, [deactivationRetries]);

  async function changeDeactivationRetry(entry: DeactivationRetry, accept: boolean): Promise<void> {
    setRetryActionId(entry.id);
    try {
      await sendMessage({ action: accept ? "acceptDeactivationRetry" : "cancelDeactivationRetry", retryId: entry.id });
      setDeactivationRetries(await loadDeactivationRetries());
      if (accept) {
        setActivationFailureNotice((notice) => {
          if (!notice) return notice;
          const errors = notice.errors.filter((text) => !text.includes("at least 5 minutes before it can be disabled"));
          return errors.length ? { ...notice, errors } : null;
        });
        const remaining = new Set([...selectedIds].filter((id) => !activationItemIdentitiesMatch(id, getActivationItemIdentity(entry.item))));
        setSelectedIds(remaining);
        if (!remaining.size) {
          setJustification(""); setTicketSystem(""); setTicketNumber("");
          setRequestMode(undefined);
          setIsActivationReviewOpen(false);
          selectionIdentityRef.current = {};
          setSelectionIdentity({});
          latestPopupDraft.current = undefined;
          await clearPopupDraft();
        }
      }
    } catch (error) {
      setError(sanitizeErrorMessage(error));
    } finally { setRetryActionId(undefined); }
  }

  tokenStatusRef.current = tokenStatus;
  portalRecoveryStatusRef.current = portalRecoveryStatus;
  selectedIdsRef.current = selectedIds;
  requestModeRef.current = requestMode;
  selectionIdentityRef.current = selectionIdentity;

  // Coalesce overlapping token events and completed portal checks. Never cancel
  // a manual refresh or repeat a write to reconcile a changed session.
  function requestAccessRecheck(targets: AccessSetupTarget[] = []): void {
    targets.forEach((target) => pendingAccessRechecks.current.add(target));
    if (activeRefreshRunId.current !== undefined || !pendingAccessRechecks.current.size) return;
    const queued = [...pendingAccessRechecks.current];
    pendingAccessRechecks.current.clear();
    void refresh({ force: false, showLoading: false, suppressMessage: true, targets: queued, recheckOnly: true });
  }

  function publishPortalRecoveryStatus(nextStatus: PortalRecoveryStatus): void {
    const completed = portalRecoveryStatusRef.current.managedTargets.filter((target) => !nextStatus.managedTargets.includes(target));
    portalRecoveryStatusRef.current = nextStatus;
    setPortalRecoveryStatus(nextStatus);
    if (completed.length) requestAccessRecheck(completed);
  }

  function publishTokenStatus(nextStatus: TokenStatus): void {
    tokenStatusRef.current = nextStatus;
    setTokenStatus(nextStatus);
  }

  function publishSettingsSnapshot(snapshot: SettingsSnapshot): void {
    if (snapshot.revision < settingsRevision.current) return;
    settingsRevision.current = snapshot.revision;
    settingsRef.current = snapshot.settings;
    setSettings(snapshot.settings);
  }

  async function reloadSettingsSnapshot(): Promise<QuickPimSettings> {
    const generation = settingsEventGeneration.current;
    const snapshot = await loadSettingsSnapshot();
    if (generation === settingsEventGeneration.current) publishSettingsSnapshot(snapshot);
    return settingsRef.current;
  }

  useEffect(() => {
    const changed = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
      if (area !== "local" || !changes[SETTINGS_KEY]) return;
      settingsEventGeneration.current++;
      const removed = changes[SETTINGS_KEY].newValue === undefined;
      if (removed) settingsRevision.current = -1;
      const revision = changes[SETTINGS_REVISION_KEY]?.newValue;
      publishSettingsSnapshot({ settings: mergeSettings(changes[SETTINGS_KEY].newValue as Partial<QuickPimSettings> | undefined),
        revision: Number.isSafeInteger(revision) && revision >= 0 ? revision : Math.max(0, settingsRevision.current) });
    };
    chrome.storage.onChanged?.addListener(changed);
    return () => chrome.storage.onChanged?.removeListener(changed);
  }, []);

  function markActivationTargetsResolved(identityKey: string, targets: Iterable<AccessSetupTarget>): void {
    const nextTargets = [...targets];
    if (resolvedActivationIdentityKey.current !== identityKey) {
      resolvedActivationIdentityKey.current = identityKey;
      setResolvedActivationTargets(new Set(nextTargets));
      return;
    }
    if (!nextTargets.length) {
      return;
    }
    setResolvedActivationTargets((current) => {
      const next = new Set(current);
      nextTargets.forEach((target) => next.add(target));
      return setsEqual(current, next) ? current : next;
    });
  }

  useEffect(() => {
    void initializePopupForDistribution().catch((initializationError) => {
      setError(initializationError instanceof Error ? initializationError.message : String(initializationError));
      setIsLoading(false);
      setIsRefreshing(false);
      setIsPopupDraftReady(true);
    });
  }, []);

  useEffect(() => {
    if (!isPopupDraftReady || hasRestoredPopupDraft) {
      return;
    }
    setSortMode(settings.preferences.defaultSort);
    setSortDirection(settings.preferences.defaultSortDirection);
    setDurationHours(settings.preferences.defaultDurationHours);
  }, [
    hasRestoredPopupDraft,
    isPopupDraftReady,
    settings.preferences.defaultDurationHours,
    settings.preferences.defaultSort,
    settings.preferences.defaultSortDirection
  ]);

  useEffect(() => {
    document.body.classList.toggle("dark-mode", settings.preferences.darkMode);
  }, [settings.preferences.darkMode]);

  useEffect(() => () => {
    if (refreshSuccessTimer.current) {
      clearTimeout(refreshSuccessTimer.current);
    }
    if (refreshProgressClearTimer.current) {
      clearTimeout(refreshProgressClearTimer.current);
    }
    for (const timer of Object.values(expiredActivationRefreshTimers.current)) {
      if (timer !== undefined) window.clearTimeout(timer);
    }
    expiredActivationRefreshTimers.current = {};
  }, []);

  const displayItems = useMemo(() => {
    const rows = filterAssignedActiveItems(
      mergeEligibleWithActive(eligibleItems, activeItems, { includeActiveOnly: true }),
      settings.preferences.showAssignedRoles
    );
    // A locally tracked continuation can arrive before the Graph list refresh.
    if (!waitingByScope.size) return rows;
    return rows.map((item): ActivationItem => {
      if (item.status !== "eligible" || !item.tenantId || !item.principalId) return item;
      const state = waitingByScope.get(activationScopeKey(item));
      return state ? { ...item, ...state } : item;
    });
  }, [activeItems, eligibleItems, settings.preferences.showAssignedRoles, waitingByScope]);
  const eligibleCount = useMemo(() => getActivatableItems(displayItems).length, [displayItems]);
  const itemsById = useMemo(() => buildActivationItemLookup(displayItems), [displayItems]);
  const enabledFeatures = useMemo(() => new Set<QuickPimFeature>(settings.preferences.enabledFeatures || []), [settings.preferences.enabledFeatures]);
  const enabledRoleFeatures = useMemo(() => getEnabledRoleFeatures(settings), [settings.preferences.enabledFeatures]);
  const visibleTabs = useMemo<PopupTab[]>(() => {
    const tabs: PopupTab[] = enabledRoleFeatures.length ? ["all", ...enabledRoleFeatures] : [];
    if (enabledFeatures.has("bundles")) tabs.push("bundles");
    return tabs;
  }, [enabledFeatures, enabledRoleFeatures]);
  const favoriteIds = useMemo(
    () => new Set((settings.favoriteItemIds || []).map(normalizeActivationItemId)),
    [settings.favoriteItemIds]
  );
  const selectedItems = useMemo(
    () => {
      const items = [...selectedIds].map((id) => getItemByPersistedId(itemsById, id)).filter((item): item is ActivationItem => Boolean(item));
      return requestMode === "deactivate" ? getDeactivatableItems(items) : getActivatableItems(items);
    },
    [itemsById, requestMode, selectedIds]
  );
  const selectedDirectoryRoleCount = useMemo(
    () => requestMode === "activate" ? selectedItems.filter((item) => item.type === "directoryRole").length : 0,
    [requestMode, selectedItems]
  );
  const requirements = useMemo(() => getActivationRequirements(requestMode === "activate" ? selectedItems : []), [requestMode, selectedItems]);
  const durationOptions = useMemo(() => getDurationOptions(requestMode === "activate" ? selectedItems : []), [requestMode, selectedItems]);
  const accessSetupTargets = useMemo(() => getAccessSetupTargets(accessCapabilities), [accessCapabilities]);
  const identityContext = useMemo(() => getIdentityContext(tokenStatus), [tokenStatus]);
  useEffect(() => {
    let disposed = false, revision = 0;
    let baseline: TokenStatus | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const changed = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
      if (area !== "session" || !TOKEN_STORAGE_KEYS.some((key) => changes[key])) return;
      baseline ??= tokenStatusRef.current;
      const currentRevision = ++revision;
      clearTimeout(timer);
      timer = setTimeout(() => {
        void readTokenStatusWithRetry(tokenStatusRef.current).then((next) => {
          if (disposed || currentRevision !== revision) return;
          const before = baseline ?? tokenStatusRef.current;
          baseline = null;
          const previous = getIdentityContext(before);
          const current = getIdentityContext(next);
          const changedAccount = previous.tenantId !== current.tenantId || previous.principalId !== current.principalId || previous.mismatch !== current.mismatch;
          if (changedAccount) {
            pendingAccessRechecks.current.clear();
            publishTokenStatus(next);
            setEligibleItems([]); setActiveItems([]);
            void refresh({ force: false, showLoading: false, suppressMessage: true, targets: enabledRoleFeatures,
              recoverMissingPortalAccess: false });
            return;
          }
          const previousKeys = buildTargetCacheKeys(before, enabledRoleFeatures);
          const nextKeys = buildTargetCacheKeys(next, enabledRoleFeatures);
          if (activeRefreshRunId.current === undefined) publishTokenStatus(next);
          requestAccessRecheck(enabledRoleFeatures.filter((target) => previousKeys[target] !== nextKeys[target]));
        }).catch(() => undefined);
      }, 100);
    };
    chrome.storage.onChanged?.addListener(changed);
    return () => { disposed = true; revision++; clearTimeout(timer); chrome.storage.onChanged?.removeListener(changed); };
  }, [enabledRoleFeatures.join("|")]);
  const requestIndex = useMemo(() => createRequestProgressIndex(requestActivity.operations, requestActivity.tracked, displayItems),
    [displayItems, requestActivity.operations, requestActivity.tracked, requestActivity.clock]);
  const requestProgressForItem = requestIndex.forItem;
  const activityProgress = requestIndex.resolve;
  const isRequestBusy = isActivating || requestIndex.isBusy(identityContext);
  const accessSourceStatuses = useMemo(
    () => getPopupAccessSourceStatuses(enabledRoleFeatures, tokenStatus, accessCapabilities),
    [accessCapabilities, enabledRoleFeatures.join("|"), tokenStatus]
  );
  const accessStatusSummary = useMemo(
    () => getPopupAccessStatusSummary(accessSourceStatuses),
    [accessSourceStatuses]
  );
  const showInitialAccessState = hasActivationDataLoaded
    && !isLoading
    && !isRefreshing
    && displayItems.length === 0
    && enabledRoleFeatures.length > 0
    && accessSetupTargets.length > 0;
  const showPermissionWarning = useMemo(
    () => hasActivationDataLoaded
      && tokenStatus !== null
      && !settings.preferences.permissionWarningIgnored
      && accessSetupTargets.length > 0
      && !showInitialAccessState,
    [accessSetupTargets.length, hasActivationDataLoaded, settings, showInitialAccessState, tokenStatus]
  );

  useEffect(() => {
    if (
      portalRecoveryStatus.state === "idle"
      || isLoading
      || isRefreshing
      || !enabledRoleFeatures.length
    ) {
      return;
    }

    let active = true;
    let timer: number | undefined;
    const pollRecovery = async () => {
      if (activeRefreshRunId.current !== undefined) {
        timer = window.setTimeout(() => void pollRecovery(), PORTAL_RECOVERY_BACKGROUND_POLL_INTERVAL_MS);
        return;
      }
      const nextStatus = await readPortalRecoveryStatus(portalRecoveryStatusRef.current);
      if (!active) return;
      if (activeRefreshRunId.current === undefined) publishPortalRecoveryStatus(nextStatus);
      if (portalRecoveryStatusRef.current.state !== "idle") {
        timer = window.setTimeout(() => void pollRecovery(), PORTAL_RECOVERY_BACKGROUND_POLL_INTERVAL_MS);
      }
    };
    timer = window.setTimeout(() => void pollRecovery(), PORTAL_RECOVERY_BACKGROUND_POLL_INTERVAL_MS);
    return () => {
      active = false;
      if (timer !== undefined) {
        window.clearTimeout(timer);
      }
    };
  }, [enabledRoleFeatures.join("|"), isLoading, isRefreshing, portalRecoveryStatus.state]);

  useEffect(() => {
    if (!hasActivationDataLoaded) {
      return;
    }
    if (durationOptions.length) {
      setDurationHours((current) => coerceDurationForItems(current, selectedItems));
    }
  }, [durationOptions, hasActivationDataLoaded, selectedItems]);

  useEffect(() => {
    if (!hasActivationDataLoaded) {
      return;
    }
    setSelectedIds((current) => {
      const mode = requestMode || getRequestModeForItem(
        [...current].map((id) => getItemByPersistedId(itemsById, id)).find(Boolean)
      );
      const next = new Set<string>();
      for (const id of current) {
        const item = getItemByPersistedId(itemsById, id);
        if (!item) {
          const target = getActivationItemTypeFromIdentity(id);
          if (target && !resolvedActivationTargets.has(target)) {
            next.add(id);
          }
          continue;
        }
        if (item && (mode ? getRequestModeForItem(item) === mode : Boolean(getRequestModeForItem(item)))) {
          next.add(item.id);
        }
      }
      if (!next.size && current.size) {
        if (draftSaveTimer.current) {
          clearTimeout(draftSaveTimer.current);
          draftSaveTimer.current = undefined;
        }
        setRequestMode(undefined);
        setJustification(""); setTicketSystem(""); setTicketNumber("");
        setIsActivationReviewOpen(false);
        selectionIdentityRef.current = {};
        setSelectionIdentity({});
      }
      if (next.size && !requestMode && mode) {
        setRequestMode(mode);
      }
      return setsEqual(current, next) ? current : next;
    });
  }, [hasActivationDataLoaded, itemsById, requestMode, resolvedActivationTargets]);

  useEffect(() => {
    if (!hasActivationDataLoaded || !selectedIds.size || (!identityContext.tenantId && !identityContext.principalId)) {
      return;
    }
    const storedIdentity = selectionIdentityRef.current;
    const tenantMismatch = Boolean(
      storedIdentity.tenantId
      && identityContext.tenantId
      && storedIdentity.tenantId.toLowerCase() !== identityContext.tenantId.toLowerCase()
    );
    const principalMismatch = Boolean(
      storedIdentity.principalId
      && identityContext.principalId
      && storedIdentity.principalId.toLowerCase() !== identityContext.principalId.toLowerCase()
    );
    if (!tenantMismatch && !principalMismatch) return;

    selectedIdsRef.current = new Set();
    requestModeRef.current = undefined;
    selectionIdentityRef.current = {};
    setSelectedIds(new Set());
    setRequestMode(undefined);
    setSelectionIdentity({});
    setIsActivationReviewOpen(false);
    setJustification("");
    setTicketSystem("");
    setTicketNumber("");
    setActivationFailureNotice(null);
    setMessage("A saved request selection was cleared because it belonged to another or an unknown Microsoft account context.");
    void flushPopupDraft({
      selectedIds: [],
      isActivationReviewOpen: false,
      requestMode: undefined,
      tenantId: undefined,
      principalId: undefined,
      justification: "",
      ticketSystem: "",
      ticketNumber: ""
    });
  }, [
    hasActivationDataLoaded,
    identityContext.principalId,
    identityContext.tenantId,
    itemsById,
    selectedIds,
    selectedIds.size
  ]);

  useEffect(() => {
    if (hasActivationDataLoaded && visibleTabs.length && !visibleTabs.includes(tab)) {
      setTab(visibleTabs[0]);
    }
  }, [tab, visibleTabs, hasActivationDataLoaded]);

  useEffect(() => {
    if (hasActivationDataLoaded && !selectedIds.size) {
      setIsActivationReviewOpen(false);
    }
  }, [hasActivationDataLoaded, selectedIds.size]);

  useEffect(() => {
    if (!isPopupDraftReady) {
      return;
    }

    const draft = buildCurrentPopupDraft();
    latestPopupDraft.current = draft;
    if (!hasPopupDraftContent(draft)) {
      void clearPopupDraft().catch(() => setDraftStorageError("Your draft could not be saved. Keep this popup open to avoid losing changes."));
      return;
    }

    if (draftSaveTimer.current) {
      clearTimeout(draftSaveTimer.current);
    }
    draftSaveTimer.current = setTimeout(() => {
      void savePopupDraft(draft).catch(() => setDraftStorageError("Your draft could not be saved. Keep this popup open to avoid losing changes."));
    }, 50);

    return () => {
      if (draftSaveTimer.current) {
        clearTimeout(draftSaveTimer.current);
      }
    };
  }, [
    durationHours,
    isActivationReviewOpen,
    isPopupDraftReady,
    justification,
    quickFilters,
    search,
    selectionIdentity,
    selectedIds,
    sortDirection,
    sortMode,
    tab,
    ticketNumber,
    ticketSystem,
    requestMode
  ]);

  useEffect(() => {
    if (!isPopupDraftReady) {
      return;
    }

    const saveLatestDraft = () => {
      const draft = latestPopupDraft.current;
      if (draft && hasPopupDraftContent(draft)) {
        void savePopupDraft(draft).catch(() => undefined);
      } else {
        void clearPopupDraft().catch(() => undefined);
      }
    };

    window.addEventListener("pagehide", saveLatestDraft);
    window.addEventListener("beforeunload", saveLatestDraft);
    return () => {
      window.removeEventListener("pagehide", saveLatestDraft);
      window.removeEventListener("beforeunload", saveLatestDraft);
    };
  }, [isPopupDraftReady]);

  useEffect(() => {
    if (!hasActivationDataLoaded) return;
    const completed = requestActivity.operations.filter((operation) => {
      if (!operation.response || !requestOperationMatchesIdentity(operation, identityContext)
        || getRequestResultVisibleUntil(operation, requestActivity.tracked) - POPUP_RESULT_NOTICE_MS < Date.now() - 60_000) return false;
      const needsRefresh = (operation.items || []).map((item) => {
        const progress = getRequestItemProgress(operation, item, requestActivity.tracked);
        const key = `${operation.id}:${item.itemId}:${progress.label}`;
        if (refreshedOperations.current.has(key)) return false;
        refreshedOperations.current.add(key);
        const scopedStatus = progress.trackedId && refreshedApprovals.current.get(progress.trackedId);
        return scopedStatus !== "checking" && (!scopedStatus || scopedStatus !== progress.status);
      });
      return needsRefresh.some(Boolean);
    });
    if (!completed.length) return;
    const targets = [...new Set(completed.flatMap((operation) => operation.targets))];
    void refresh({ force: true, showLoading: false, suppressMessage: true, targets }).catch(() => undefined);
  }, [requestActivity.operations, requestActivity.tracked, hasActivationDataLoaded, identityContext.tenantId, identityContext.principalId]);

  function getApprovalRequestId(item: ActivationItem): string | undefined {
    if (item.status !== "scheduled" && item.status !== "pendingApproval") return undefined;
    if (item.pendingApprovalRequestId) return item.pendingApprovalRequestId;
    const tracked = waitingByScope.get(activationScopeKey(item));
    return tracked?.status === item.status ? tracked.pendingApprovalRequestId : undefined;
  }

  function approvalRefreshKey(item: ActivationItem): string {
    return JSON.stringify([getActivationItemIdentity(item), item.principalId.toLowerCase()]);
  }

  const checkScheduledStart = useEffectEvent((item: ActivationItem, deadline: number) => {
    if (item.pendingApprovalRequestId && Date.now() < deadline) {
      void checkApprovalStatus(item, item.pendingApprovalRequestId);
    } else {
      queueExpiredActivationRefresh(item);
    }
  });

  useEffect(() => {
    // Use absolute deadlines so re-renders never restart the wait or cause
    // continuous polling. Hidden tabs and filtered rows share this check.
    const timers: number[] = [];
    for (const item of displayItems) {
      if (item.status !== "scheduled" || !item.activeFrom) continue;
      const start = Date.parse(item.activeFrom);
      if (!Number.isFinite(start)) continue;
      const deadline = start + SCHEDULE_START_CONFIRMATION_MS;
      const checks = item.pendingApprovalRequestId
        ? [start + 500, start + 15_000, start + 45_000, deadline]
        : [start + 500, deadline];
      const scheduleCheck = () => {
        const now = Date.now();
        const due = checks.find((time) => time > now);
        if (!due) return;
        const delay = Math.min(due - now, 2_147_000_000);
        timers.push(window.setTimeout(() => {
          if (Date.now() >= due) checkScheduledStart(item, deadline);
          scheduleCheck();
        }, delay));
      };
      scheduleCheck();
    }
    return () => timers.forEach((timer) => window.clearTimeout(timer));
  }, [displayItems]);

  async function checkApprovalStatus(item: ActivationItem, requestId: string): Promise<void> {
    const key = approvalRefreshKey(item);
    if (approvalChecksInFlight.current.has(key)) return;
    approvalChecksInFlight.current.add(key);
    const tracked = requestActivity.tracked.find((request) => request.requestId === requestId && trackedRequestMatchesItem(request, item));
    if (tracked) refreshedApprovals.current.set(tracked.id, "checking");
    const identityAtStart = getIdentityContext(tokenStatusRef.current);
    const isSameAccount = () => {
      const current = getIdentityContext(tokenStatusRef.current);
      return current.tenantId === identityAtStart.tenantId && current.principalId === identityAtStart.principalId && !current.mismatch;
    };
    setApprovalRefreshes((current) => ({ ...current, [key]: { requestId, checking: true } }));
    try {
      const result = await sendMessage<ApprovalStatusResult>({
        action: "refreshApprovalStatus", requestId,
        item: { ...item, status: item.status === "scheduled" ? "scheduled" : "pendingApproval", raw: undefined }
      }, { timeoutMs: 30_000, timeoutMessage: "This status check timed out. Try again." });
      if (tracked) refreshedApprovals.current.set(tracked.id, result.status);
      if (!isSameAccount()) return;
      const replacement = result.activeItem || result.pendingItem;
      if (replacement || isEndedActivationRequestStatus(result.status)) {
        setActiveItems((current) => replaceApprovalOverlay(current, { ...item, pendingApprovalRequestId: requestId }, replacement));
      }
      setApprovalRefreshes((current) => ({ ...current, [key]: {
        requestId, checking: false,
        message: replacement ? undefined : result.status === "pendingApproval" ? "Still awaiting approval."
          : result.status === "active" ? "Approved. Waiting for the active assignment."
            : `Request status: ${trackedRequestStatusLabel(result.status)}.`
      } }));
      await requestActivity.reload();
    } catch (error) {
      if (tracked) refreshedApprovals.current.delete(tracked.id);
      if (isSameAccount()) setApprovalRefreshes((current) => ({ ...current, [key]: {
        requestId, checking: false, message: sanitizeErrorMessage(error) || "Couldn’t check approval status.", error: true
      } }));
    } finally {
      approvalChecksInFlight.current.delete(key);
      setApprovalRefreshes((current) => current[key]?.checking ? {
        ...current, [key]: { requestId, checking: false }
      } : current);
    }
  }

  // Search and filter preserve ordering. Resolve sort keys once for this data snapshot.
  const sortedItems = useMemo(() => sortItems(displayItems, settings, sortMode, referenceData, sortDirection),
    [displayItems, settings, sortMode, referenceData, sortDirection]);
  const searchableItems = useMemo(() => sortedItems.map((item) => ({
    item,
    text: [getDisplayName(item, settings, referenceData), item.sourceName, item.displayName,
      getScopeLabel(item, referenceData), item.scopeLabel, item.sourceScopeLabel,
      item.type === "directoryRole" ? item.directoryScopeId : item.type === "azureRole" ? item.scope : item.groupId]
      .join("\n").toLowerCase()
  })), [sortedItems, settings, referenceData]);
  const { visibleEligibleItems, pendingCount } = useMemo(() => {
    const term = search.trim().toLowerCase();
    const matching = searchableItems.filter(({ item, text }) =>
      (tab === "all" || item.type === tab) && (!term || text.includes(term))).map(({ item }) => item);
    const pending = new Set(matching.filter((item) => item.status === "scheduled" || item.status === "pendingApproval"
      || requestProgressForItem(item)?.pending));
    const filtered = applyQuickFilters(matching, [...quickFilters], (item) => pending.has(item));
    return {
      visibleEligibleItems: filtered,
      pendingCount: pending.size
    };
  }, [searchableItems, quickFilters, search, tab, requestProgressForItem]);

  const accessListRef = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    if (accessListRef.current) accessListRef.current.scrollTop = 0;
  }, [tab, search, quickFilters, sortMode, sortDirection]);

  function toggleQuickFilter(filter: QuickFilter) {
    setQuickFilters((current) => {
      const next = new Set(current);
      if (next.has(filter)) {
        next.delete(filter);
      } else {
        next.add(filter);
      }
      return next;
    });
  }

  function selectSortMode(nextMode: SortMode) {
    const nextDirection = nextMode === sortMode
      ? sortDirection === "ascending" ? "descending" : "ascending"
      : getDefaultSortDirection(nextMode);
    setSortMode(nextMode);
    setSortDirection(nextDirection);
    void mutatePopupSettings((latest) => ({
      ...latest,
      preferences: {
        ...latest.preferences,
        defaultSort: nextMode,
        defaultSortDirection: nextDirection
      }
    })).catch((saveError) => {
      setError(saveError instanceof Error ? saveError.message : String(saveError));
    });
  }

  async function initializePopup() {
    try {
      const draft = await loadPopupDraft();
      if (draft) {
        setTab(draft.tab);
        setSearch(draft.search);
        setSortMode(draft.sortMode);
        setSortDirection(draft.sortDirection);
        setQuickFilters(new Set(draft.quickFilters));
        // An identical role or group can be eligible for multiple accounts.
        // Never infer the original owner from today's matching access rows.
        if (draft.selectedIds.length && !(draft.tenantId && draft.principalId)) {
          setDraftStorageError("The saved request was cleared because its Microsoft account could not be verified. Select your access again.");
        } else {
          setSelectedIds(new Set(draft.selectedIds));
          setJustification(draft.justification);
          setTicketSystem(draft.ticketSystem);
          setTicketNumber(draft.ticketNumber);
          setIsActivationReviewOpen(draft.isActivationReviewOpen);
          setRequestMode(draft.requestMode);
          const restoredIdentity = { tenantId: draft.tenantId, principalId: draft.principalId };
          selectionIdentityRef.current = restoredIdentity;
          setSelectionIdentity(restoredIdentity);
        }
        setDurationHours(draft.durationHours);
        setHasRestoredPopupDraft(true);
      }
      setIsPopupDraftReady(true);
    } catch {
      // A failed read must not authorize autosaving an empty replacement over
      // a draft we could not inspect. Request execution remains available.
      setDraftStorageError("Your saved draft could not be read. Reopen this popup to retry; new draft changes will not be saved until then.");
    } finally {
      void refresh({
        force: false,
        quietWhenCached: true,
        startPortalRecoveryInBackground: true
      });
    }
  }

  async function initializePopupForDistribution() {
    const distribution = await getExtensionDistributionInfo();
    setDistributionInfo(distribution);
    if (distribution.blockedInEdge) {
      const loadedSettings = await reloadSettingsSnapshot();
      setPortableDataAvailable(await hasMigrationData(loadedSettings));
      setIsLoading(false);
      setIsPopupDraftReady(true);
      return;
    }
    void sendMessage<BrowserSyncStatus>(
        { action: "getBrowserSyncPopupStatus" },
        { timeoutMs: 2_500, timeoutMessage: "Browser sync status check timed out." }
      )
      .then((value) => {
        const syncStatus = sanitizeBrowserSyncStatus(value);
        setBrowserSyncStatus(syncStatus);
      })
      .catch(() => undefined);
    await initializePopup();
  }

  async function dismissSyncReminder(mode: BrowserSyncReminderMode) {
    try {
      const status = sanitizeBrowserSyncStatus(await sendMessage<BrowserSyncStatus>(
        { action: "dismissBrowserSyncReminder", mode },
        { timeoutMs: 2_500, timeoutMessage: "Browser sync reminder could not be updated." }
      ));
      setBrowserSyncStatus(status);
    } catch {
      setBrowserSyncStatus((current) => current ? { ...current, reminderDue: false } : current);
    }
  }

  function buildCurrentPopupDraft(overrides: Partial<PopupDraftInput> = {}): PopupDraftInput {
    return {
      submittedOperationId: submissionIdRef.current,
      tab,
      search,
      sortMode,
      sortDirection,
      quickFilters: [...quickFilters],
      selectedIds: [...selectedIds],
      durationHours,
      justification,
      ticketSystem,
      ticketNumber,
      isActivationReviewOpen,
      requestMode,
      tenantId: selectedIds.size ? selectionIdentity.tenantId : undefined,
      principalId: selectedIds.size ? selectionIdentity.principalId : undefined,
      ...overrides
    };
  }

  async function flushPopupDraft(overrides: Partial<PopupDraftInput> = {}): Promise<boolean> {
    if (!isPopupDraftReady) {
      if (!selectedIds.size) return true;
      setDraftStorageError("This request is unsaved. Keep the popup open or clear your selection before leaving.");
      return false;
    }
    if (draftSaveTimer.current) {
      clearTimeout(draftSaveTimer.current);
      draftSaveTimer.current = undefined;
    }
    const draft = buildCurrentPopupDraft(overrides);
    try {
      if (hasPopupDraftContent(draft)) {
        latestPopupDraft.current = draft;
        await savePopupDraft(draft);
      } else {
        latestPopupDraft.current = undefined;
        await clearPopupDraft();
      }
      setDraftStorageError("");
      return true;
    } catch {
      setDraftStorageError("Your draft could not be saved. Keep this popup open to avoid losing changes.");
      return false;
    }
  }

  async function clearSelectionAndDraft() {
    if (draftSaveTimer.current) {
      clearTimeout(draftSaveTimer.current);
      draftSaveTimer.current = undefined;
    }
    setSelectedIds(new Set());
    setIsActivationReviewOpen(false);
    setJustification("");
    setTicketSystem("");
    setTicketNumber("");
    setRequestMode(undefined);
    selectionIdentityRef.current = {};
    setSelectionIdentity({});
    setActivationFailureNotice(null);
    setError("");
    latestPopupDraft.current = undefined;
    await clearPopupDraft().catch(() => setDraftStorageError("The saved draft could not be cleared. Reopen this popup to check it before submitting."));
  }

  async function refresh(options: {
    force: boolean;
    showLoading?: boolean;
    suppressMessage?: boolean;
    targets?: AccessSetupTarget[];
    recoverMissingPortalAccess?: boolean;
    startPortalRecoveryInBackground?: boolean;
    quietWhenCached?: boolean;
    recheckOnly?: boolean;
    userInitiated?: boolean;
  }) {
    const refreshStartedAt = Date.now();
    const runId = ++refreshRunId.current;
    activeRefreshRunId.current = runId;
    if (manualRefreshRunId.current !== undefined) {
      manualRefreshRunId.current = undefined;
      setIsManualRefreshing(false);
    }
    if (options.userInitiated) {
      manualRefreshRunId.current = runId;
      setIsManualRefreshing(true);
    }
    const isCurrentRun = () => refreshRunId.current === runId;
    const showBlockingLoading = options.showLoading !== false;
    const shouldShowProgress = !options.suppressMessage;
    const preferQuietCachedRefresh = options.quietWhenCached === true && !options.force;
    let refreshSteps = buildRefreshProgressSteps(false);
    let liveProgress: OperationProgress | null = null;
    let refreshCompleted = false;
    let progressVisible = false;
    let surfaceRefreshErrors = !preferQuietCachedRefresh && !options.suppressMessage;
    let cacheDecisionMade = false;
    let canShowCachedData = false;
    let portalRecoveryJourneyCreatedAt: number | undefined;

    if (!options.suppressMessage && !isActivationReviewOpen) {
      setError("");
    }

    const revealProgress = () => {
      if (!shouldShowProgress || progressVisible || !liveProgress) {
        return;
      }
      progressVisible = true;
      setError("");
      setActivationFailureNotice(null);
        setRefreshSuccessKey(0);
      if (refreshProgressClearTimer.current) {
        clearTimeout(refreshProgressClearTimer.current);
        refreshProgressClearTimer.current = undefined;
      }
      if (refreshSuccessTimer.current) {
        clearTimeout(refreshSuccessTimer.current);
        refreshSuccessTimer.current = undefined;
      }
      setRefreshProgress(liveProgress);
    };

    const showProgressStep = (
      current: number,
      label: string,
      steps: readonly ProgressStepDefinition[] = refreshSteps
    ) => {
      if (!shouldShowProgress || !liveProgress) {
        return;
      }
      refreshSteps = steps;
      liveProgress = advanceOperationProgress(liveProgress, current, { label, steps });
      if (progressVisible) {
        setRefreshProgress(liveProgress);
      }
    };
    const showProgressError = (detail: string, label?: string) => {
      if (surfaceRefreshErrors) {
        revealProgress();
        refreshIssue.current = { targets: options.targets || enabledRoleFeatures, detail };
        setError(detail);
        setMessage("");
      }
      if (shouldShowProgress && liveProgress && progressVisible) {
        liveProgress = failOperationProgress(liveProgress, detail, label);
        setRefreshProgress(liveProgress);
      }
    };
    const showProgressComplete = (label: string) => {
      refreshCompleted = true;
      if (shouldShowProgress && liveProgress) {
        liveProgress = completeOperationProgress(liveProgress, label);
        if (progressVisible) {
          setRefreshProgress(liveProgress);
        }
      }
    };

    if (shouldShowProgress) {
      liveProgress = createOperationProgress(`refresh-${runId}`, refreshSteps, {
        label: showBlockingLoading ? "Reading local state" : "Checking local data"
      });
      if (!preferQuietCachedRefresh) {
        revealProgress();
      }
    }
    try {
      const settingsGenerationAtRead = settingsEventGeneration.current;
      const [
        loadedSettingsSnapshot,
        currentCache,
        loadedReferenceData,
        loadedTokens,
        loadedRecoveryStatus
      ] = await Promise.all([
        loadSettingsSnapshot(),
        loadDataCache(),
        loadReferenceData(),
        readTokenStatusWithRetry(tokenStatusRef.current),
        readPortalRecoveryStatus(portalRecoveryStatusRef.current)
      ]);
      if (!isCurrentRun()) {
        return;
      }

      const now = Date.now();
      if (settingsGenerationAtRead === settingsEventGeneration.current) publishSettingsSnapshot(loadedSettingsSnapshot);
      const loadedSettings = settingsRef.current;
      const enabledRoleFeatures = getEnabledRoleFeatures(loadedSettings);
      const refreshTargets = normalizeRefreshTargets(options.targets || enabledRoleFeatures, enabledRoleFeatures);
      publishTokenStatus(loadedTokens);
      publishPortalRecoveryStatus(loadedRecoveryStatus);
      setReferenceData(loadedReferenceData);
      setAccessCapabilities(buildAccessCapabilityItems(loadedTokens, currentCache, enabledRoleFeatures));
      const initialCacheView = getActivationCacheView(currentCache, loadedTokens, enabledRoleFeatures, now);
      const publishVerifiedTimes = (cache: QuickPimDataCache, keys: Partial<Record<AccessSetupTarget, string>>) => {
        setLastVerifiedAt(Object.fromEntries(enabledRoleFeatures.flatMap((target) => {
          const entry = cache.activeByTarget?.[target];
          return entry?.fetchedAt && entry.cacheKey === keys[target] ? [[target, entry.fetchedAt]] : [];
        })));
      };
      const currentKeys = buildTargetCacheKeys(loadedTokens, enabledRoleFeatures);
      publishVerifiedTimes(currentCache, currentKeys);
      setUnverifiedTargets((previous) => enabledRoleFeatures.filter((target) => {
        if (!refreshTargets.includes(target)) return previous.includes(target);
        if (currentKeys[target]?.endsWith(":missing")) return false;
        if (previous.includes(target) && (!initialCacheView.eligibleCache[target]?.isFresh || !initialCacheView.activeCache[target]?.isFresh)) return true;
        return [currentCache.eligibleByTarget?.[target], currentCache.activeByTarget?.[target]].some((entry) =>
          entry && entry.cacheKey === currentKeys[target] && entry.errors.length
          && (entry.truncated || (entry.refreshStartedAt ?? 0) >= entry.fetchedAt)
        );
      }));
      markActivationTargetsResolved(
        buildTokenCacheKey(loadedTokens),
        (["directoryRole", "pimGroup", "azureRole"] as AccessSetupTarget[]).filter((target) =>
          !enabledRoleFeatures.includes(target)
          || Boolean(initialCacheView.eligibleCache[target]?.isFresh && initialCacheView.activeCache[target]?.isFresh)
        )
      );
      let currentCacheView = initialCacheView;
      let progressiveCache = currentCache;
      let progressiveTokens = loadedTokens;
      let progressiveRecoveryStatus = loadedRecoveryStatus;
      let progressiveReferenceData = learnReferenceDataFromItems(
        loadedReferenceData,
        [...initialCacheView.eligible.items, ...initialCacheView.active.items]
      );
      canShowCachedData = !options.force && enabledRoleFeatures.some((target) =>
        initialCacheView.eligibleCache[target]?.isUsable
        || initialCacheView.activeCache[target]?.isUsable
      );
      cacheDecisionMade = true;
      if (!canShowCachedData) {
        surfaceRefreshErrors = true;
        revealProgress();
      }

      if (canShowCachedData) {
        renderLoadedActivationData(
          loadedTokens,
          currentCache,
          progressiveReferenceData,
          initialCacheView.eligible,
          initialCacheView.active
        );
        setIsLoading(false);
      } else if (showBlockingLoading) {
        setIsLoading(true);
      } else {
        setIsRefreshing(true);
      }

      let staleTargets = refreshTargets.filter(
        (target) => options.force
          || !initialCacheView.eligibleCache[target]?.isFresh
          || !initialCacheView.activeCache[target]?.isFresh
      );
      const portalTokenRecoveryTargets = options.recheckOnly ? [] : getPortalTokenRecoveryTargets({
        cache: currentCache,
        enabledTargets: refreshTargets,
        staleTargets,
        tokenStatus: loadedTokens,
        force: options.force,
        now
      });
      refreshSteps = buildRefreshProgressSteps(portalTokenRecoveryTargets.length > 0);
      showProgressStep(
        2,
        portalTokenRecoveryTargets.length
          ? "Checking cache and Microsoft portal access"
          : "Checking cache and token status",
        refreshSteps
      );
      const portalProgressStep = portalTokenRecoveryTargets.length ? 3 : undefined;
      const sourceProgressStep = portalTokenRecoveryTargets.length ? 4 : 3;
      const saveProgressStep = refreshSteps.length;
      const pendingPortalRecoveryTargets = new Set(loadedRecoveryStatus.managedTargets);
      const candidates = buildAccessCapabilityItems(loadedTokens, currentCache, portalTokenRecoveryTargets)
        .filter((source) => !pendingPortalRecoveryTargets.has(source.target)
          && (needsPortalSignInCheck(source, loadedTokens) || !source.failureKind))
        .map((source) => source.target);
      const mode = !options.force ? "stale" : options.suppressMessage ? "status" : "all";
      const parallelReads = new Map<AccessSetupTarget, Promise<ActivationSnapshot>>();
      let recoveryError = "";
      let scannedOpenTabs = false;
      const syncAccess = (tokens: TokenStatus) => {
        progressiveTokens = tokens;
        publishTokenStatus(tokens);
        setAccessCapabilities(buildAccessCapabilityItems(tokens, currentCache, enabledRoleFeatures));
        currentCacheView = getActivationCacheView(currentCache, tokens, enabledRoleFeatures, Date.now());
      };
      const needsRecovery = (targets: AccessSetupTarget[]) => buildAccessCapabilityItems(progressiveTokens, currentCache, targets)
        .filter((capability) => needsPortalSignInCheck(capability, progressiveTokens))
        .map((capability) => capability.target);

      if (candidates.length) {
        // Start independent reads while Microsoft checks other sources. The
        // worker also coalesces overlapping reads from newly opened popups.
        for (const target of staleTargets) {
          if (candidates.includes(target) || pendingPortalRecoveryTargets.has(target)) continue;
          const read = fetchActivationSnapshot([target], mode);
          parallelReads.set(target, read);
          void read.catch(() => undefined); // Observed below unless this run is superseded.
        }
        const manual = Boolean(options.recoverMissingPortalAccess);
        const background = options.startPortalRecoveryInBackground && hasSuccessfulActivationCache(currentCache, refreshTargets);
        const initialRecovery = needsRecovery(candidates);
        if (manual || !background || !initialRecovery.length || initialRecovery.some((target) => hasRequiredPortalToken(target, loadedTokens))) {
          setIsRefreshing(true);
          showProgressStep(portalProgressStep!, "Checking existing Microsoft portal tabs");
          try {
            scannedOpenTabs = true;
            const scan = await sendMessage<PortalTokenRefreshResult>(
              { action: "refreshPortalTokens" },
              { timeoutMs: manual || background ? MANUAL_PORTAL_SCAN_TIMEOUT_MS : PORTAL_TOKEN_REFRESH_TIMEOUT_MS,
                timeoutMessage: "Microsoft portal scan timed out." }
            );
            if (!isCurrentRun()) return;
            if (isTokenStatus(scan?.tokenStatus)) syncAccess(scan.tokenStatus);
          } catch {
            // A sleeping tab must not prevent a manual recovery or block usable access.
            if (!isCurrentRun()) return;
          }
        }
        const targetsToStart = manual || background ? needsRecovery(candidates) : [];
        if (targetsToStart.length) {
          setIsRefreshing(true);
          showProgressStep(portalProgressStep!, `Preparing Microsoft portal access for ${targetsToStart.map(tabLabel).join(", ")}`);
          let recovery: PortalRecoveryOpenResult | undefined;
          try {
            recovery = await (manual ? openPortalPagesForTargets(targetsToStart) : startPortalRecoveryInBackground(targetsToStart));
            portalRecoveryJourneyCreatedAt = recovery.journeyCreatedAt;
            if (manual && !recovery.managedCount) recoveryError = "Microsoft portal pages could not be opened. Use Access Setup for details.";
          } catch (error) {
            if (manual && !isOperationTimeoutError(error)) recoveryError = sanitizeErrorMessage(error);
          }
          if (!isCurrentRun()) return;
          // The worker owns sign-in, MFA and durable verification. Never wait
          // for every portal to complete before returning other role data.
          const [tokens, status] = await Promise.all([
            readTokenStatusWithRetry(progressiveTokens), readPortalRecoveryStatus(progressiveRecoveryStatus)
          ]);
          if (!isCurrentRun()) return;
          syncAccess(tokens);
          progressiveRecoveryStatus = status;
          const waiting = targetsToStart.filter((target) =>
            !hasPortalRecoveryTokenChanged(target, getPortalRecoveryTokenSignature(loadedTokens, target), tokens)
          );
          if (status.state === "idle" && recovery?.managedCount && waiting.length) {
            // Startup can precede the durable session becoming visible.
            progressiveRecoveryStatus = sanitizePortalRecoveryStatus({
              state: "waiting", managedTargets: waiting, interactionTargets: [], grouped: recovery.grouped
            });
          }
          publishPortalRecoveryStatus(progressiveRecoveryStatus);
          pendingPortalRecoveryTargets.clear();
          progressiveRecoveryStatus.managedTargets.forEach((target) => pendingPortalRecoveryTargets.add(target));
        }
      }

      staleTargets = refreshTargets.filter((target) => !pendingPortalRecoveryTargets.has(target)
        && (options.force || !currentCacheView.eligibleCache[target]?.isFresh || !currentCacheView.activeCache[target]?.isFresh));
      const clearResolvedIssue = () => {
        const issue = refreshIssue.current;
        if (!issue || !options.recheckOnly || !issue.targets.some((target) => refreshTargets.includes(target))) return;
        const view = getActivationCacheView(progressiveCache, progressiveTokens, enabledRoleFeatures, Date.now());
        if (!issue.targets.every((target) => view.eligibleCache[target]?.isFresh && view.activeCache[target]?.isFresh)) return;
        setError((message) => message === issue.detail ? "" : message);
        setRefreshProgress((progress) => progress?.error === issue.detail ? null : progress);
        refreshIssue.current = undefined;
      };
      showProgressStep(
        sourceProgressStep,
        staleTargets.length
          ? `Fetching latest data from ${staleTargets.length} role source${staleTargets.length === 1 ? "" : "s"} in parallel`
          : pendingPortalRecoveryTargets.size ? "Waiting for Microsoft access" : "Role data is already current"
      );
      if (!staleTargets.length) {
        if (!canShowCachedData || progressiveTokens !== loadedTokens) {
          renderLoadedActivationData(
            progressiveTokens,
            currentCache,
            progressiveReferenceData,
            currentCacheView.eligible,
            currentCacheView.active
          );
        }
        setHasActivationDataLoaded(true);
        if (!options.suppressMessage && surfaceRefreshErrors) {
          setMessage("");
        }
        showProgressStep(saveProgressStep, "Finalizing current data");
        if (recoveryError) showProgressError(recoveryError, "Microsoft access needs attention");
        else showProgressComplete(pendingPortalRecoveryTargets.size ? "Microsoft access is being checked" : "Access data is current");
        clearResolvedIssue();
        return;
      }

      setIsRefreshing(true);
      if (!options.suppressMessage && surfaceRefreshErrors) {
        setMessage("");
      }

      const preferredTarget = staleTargets[0];
      const eligibleResultsByTarget: Partial<Record<AccessSetupTarget, ActivationSnapshot["eligible"]>> = {};
      const activeResultsByTarget: Partial<Record<AccessSetupTarget, ActivationSnapshot["active"]>> = {};
      const successfulRefreshTargets = new Set<AccessSetupTarget>();
      const transportErrors: string[] = recoveryError ? [recoveryError] : [];
      const markVerification = (target: AccessSetupTarget, verified: boolean) => {
        setUnverifiedTargets((previous) => verified
          ? previous.filter((entry) => entry !== target)
          : previous.includes(target) ? previous : [...previous, target]);
      };
      let completedTargets = 0;

      await Promise.all(staleTargets.map(async (target) => {
        let targetSucceeded = false;
        try {
          const early = parallelReads.get(target);
          const snapshot = await (early && buildTargetCacheKey(loadedTokens, target) === buildTargetCacheKey(progressiveTokens, target)
            ? early : fetchActivationSnapshot([target], mode));
          if (!isCurrentRun()) {
            return;
          }

          const fetchedAt = Date.now();
          // A concurrent Azure response cannot replace a newer Graph status (or vice versa).
          if (isTokenStatus(snapshot.tokenStatus)
            && buildTargetCacheKey(snapshot.tokenStatus, target) !== buildTargetCacheKey(progressiveTokens, target)) {
            if (!options.recheckOnly) requestAccessRecheck([target]);
            markVerification(target, false);
            return;
          }
          const targetCacheKeys = buildTargetCacheKeys(progressiveTokens, enabledRoleFeatures);
          const eligibleResult = snapshot.eligibleByTarget?.[target]
            || splitActivationResultByTarget(snapshot.eligible, [target])[target]
            || { items: [], errors: [] };
          const activeResult = snapshot.activeByTarget?.[target]
            || splitActivationResultByTarget(snapshot.active, [target])[target]
            || { items: [], errors: [] };
          eligibleResultsByTarget[target] = eligibleResult;
          activeResultsByTarget[target] = activeResult;
          const revision = snapshot.refreshed?.[target];
          const readCommittedSource = async () => {
            if (revision) {
              // Include any newer row checks that landed during list or policy reads.
              progressiveCache = await loadDataCache();
              for (const [entry, result] of [
                [progressiveCache.eligibleByTarget?.[target], eligibleResult],
                [progressiveCache.activeByTarget?.[target], activeResult]
              ] as const) {
                if (entry?.cacheKey === targetCacheKeys[target] && entry?.errors.length
                  && (entry.truncated || (entry.refreshStartedAt ?? 0) > revision.startedAt)) {
                  result.errors = entry.errors;
                }
              }
              return;
            }
            // Compatibility with a worker still running the previous release.
            progressiveCache = updateCacheFromTargetResults(
              progressiveCache, "eligible", [target], { [target]: eligibleResult }, fetchedAt, targetCacheKeys, refreshStartedAt
            );
            progressiveCache = updateCacheFromTargetResults(
              progressiveCache, "active", [target], { [target]: activeResult }, fetchedAt, targetCacheKeys, refreshStartedAt
            );
            await saveDataCache(progressiveCache);
          };
          await readCommittedSource();
          if (!isCurrentRun()) return;
          publishVerifiedTimes(progressiveCache, targetCacheKeys);
          progressiveReferenceData = learnReferenceDataFromItems(
            progressiveReferenceData,
            [...eligibleResult.items, ...activeResult.items]
          );

          const progressiveView = getActivationCacheView(
            progressiveCache,
            progressiveTokens,
            enabledRoleFeatures,
            fetchedAt
          );
          renderLoadedActivationData(
            progressiveTokens,
            progressiveCache,
            progressiveReferenceData,
            progressiveView.eligible,
            progressiveView.active
          );
          targetSucceeded = !eligibleResult.errors.length && !activeResult.errors.length;
          markVerification(target, targetSucceeded || Boolean(targetCacheKeys[target]?.endsWith(":missing")));
          if (!targetSucceeded && !options.recheckOnly && !scannedOpenTabs
            && [...eligibleResult.errors, ...activeResult.errors].some((error) => {
              const kind = classifyAccessFailure(error);
              return kind === "rejectedToken" || kind === "expiredToken";
            })) {
            // Access may have been revoked before its advertised expiry. Check
            // existing tabs once across sources. Only a changed session causes
            // a new read through the storage listener or on the next popup open.
            scannedOpenTabs = true;
            void sendMessage<PortalTokenRefreshResult>({ action: "refreshPortalTokens" },
              { timeoutMs: PORTAL_TOKEN_REFRESH_TIMEOUT_MS, timeoutMessage: "Microsoft portal scan timed out." }
            ).catch(() => undefined);
          }
          if (targetSucceeded) {
            successfulRefreshTargets.add(target);
            markActivationTargetsResolved(buildTokenCacheKey(progressiveTokens), [target]);
          }
          if (showBlockingLoading && target === preferredTarget) {
            setIsLoading(false);
          }

          const policyCandidates = getUniquePolicyCandidates(eligibleResult.items.filter((item) => item.activationPolicyState === "pending"));
          if (targetSucceeded && revision?.eligible !== false && policyCandidates.length) {
            showProgressStep(sourceProgressStep, `${tabLabel(target)} ready; checking activation policy`);
            const persistPolicyResult = async () => {
              await readCommittedSource();
              if (!isCurrentRun()) return;
              const enrichedView = getActivationCacheView(progressiveCache, progressiveTokens, enabledRoleFeatures, Date.now());
              renderLoadedActivationData(
                progressiveTokens,
                progressiveCache,
                progressiveReferenceData,
                enrichedView.eligible,
                enrichedView.active
              );
            };
            try {
              const enriched = await enrichActivationPolicies(policyCandidates, revision?.startedAt);
              if (!isCurrentRun()) return;
              eligibleResult.items = applyPolicyEnrichment(eligibleResult.items, enriched);
              activeResult.items = applyPolicyEnrichment(activeResult.items, enriched);
              const unresolvedPolicyCount = enriched.filter((item) => item.activationPolicyState !== "ready").length;
              const diagnostic = unresolvedPolicyCount
                ? createPolicyDiagnostic(
                    target,
                    false,
                    `Microsoft did not return activation policy details for ${unresolvedPolicyCount} item${unresolvedPolicyCount === 1 ? "" : "s"}.`
                  )
                : createPolicyDiagnostic(target, true);
              appendAccessDiagnostic(eligibleResult, diagnostic);
              appendAccessDiagnostic(activeResult, diagnostic);
            } catch (policyError) {
              if (!isCurrentRun()) return;
              const diagnostic = createPolicyDiagnostic(target, false, sanitizeErrorMessage(policyError));
              appendAccessDiagnostic(eligibleResult, diagnostic);
              appendAccessDiagnostic(activeResult, diagnostic);
              // Core role data remains usable for browsing. Selected items are revalidated before activation.
            }
            await persistPolicyResult();
            if (isCurrentRun() && (eligibleResult.errors.length || activeResult.errors.length)) {
              targetSucceeded = false;
              successfulRefreshTargets.delete(target);
              markVerification(target, false);
            }
          }
        } catch (targetError) {
          if (isCurrentRun()) {
            targetSucceeded = false;
            successfulRefreshTargets.delete(target);
            markVerification(target, false);
            const detail = targetError instanceof Error ? targetError.message : String(targetError);
            if (!options.recheckOnly && detail.includes("Access changed during refresh")) {
              requestAccessRecheck([target]);
            } else {
              transportErrors.push(`${tabLabel(target)}: ${detail}`);
            }
          }
        } finally {
          if (!isCurrentRun()) {
            return;
          }
          completedTargets += 1;
          if (showBlockingLoading && completedTargets === staleTargets.length) {
            setIsLoading(false);
          }
          showProgressStep(
            sourceProgressStep,
            `${tabLabel(target)} ${targetSucceeded ? "ready" : "checked with an issue"} (${completedTargets}/${staleTargets.length})`
          );
        }
      }));

      if (!isCurrentRun()) {
        return;
      }

      const settingsBeforeAutoDetection = settingsRef.current;
      let nextSettings = settingsBeforeAutoDetection;
      const allFeatureResultsResolved = enabledRoleFeatures.every((target) => {
        const eligibleResult = eligibleResultsByTarget[target];
        const activeResult = activeResultsByTarget[target];
        const eligibleResolved = eligibleResult ? !eligibleResult.errors.length : initialCacheView.eligibleCache[target]?.isFresh;
        const activeResolved = activeResult ? !activeResult.errors.length : initialCacheView.activeCache[target]?.isFresh;
        return Boolean(eligibleResolved && activeResolved);
      });
      if (!settingsBeforeAutoDetection.preferences.autoEnabledFeaturesInitialized && allFeatureResultsResolved) {
        const resolvedItems = enabledRoleFeatures.flatMap((target) => [
          ...(progressiveCache.eligibleByTarget?.[target]?.items || []),
          ...(progressiveCache.activeByTarget?.[target]?.items || [])
        ]);
        nextSettings = {
          ...settingsBeforeAutoDetection,
          preferences: {
            ...settingsBeforeAutoDetection.preferences,
            enabledFeatures: getAutoEnabledFeatures(
              resolvedItems,
              settingsBeforeAutoDetection.preferences.enabledFeatures?.includes("bundles") !== false
            ),
            autoEnabledFeaturesInitialized: true
          }
        };
      }

      const finalEnabledRoleFeatures = getEnabledRoleFeatures(nextSettings);
      settingsRef.current = nextSettings;
      const finalView = getActivationCacheView(progressiveCache, progressiveTokens, finalEnabledRoleFeatures, Date.now());
      renderLoadedActivationData(
        progressiveTokens,
        progressiveCache,
        progressiveReferenceData,
        finalView.eligible,
        finalView.active
      );
      setHasActivationDataLoaded(true);
      showProgressStep(saveProgressStep, "Saving refreshed data");
      await Promise.all([
        saveReferenceData(progressiveReferenceData),
        ...(nextSettings === settingsBeforeAutoDetection ? [] : [
          mutateSettingsViaBackground((latest) => latest.preferences.autoEnabledFeaturesInitialized ? latest : ({
            ...latest,
            preferences: {
              ...latest.preferences,
              enabledFeatures: [...nextSettings.preferences.enabledFeatures],
              autoEnabledFeaturesInitialized: true
            }
          })).then(() => reloadSettingsSnapshot())
        ])
      ]);
      const nextAccessCapabilities = buildAccessCapabilityItems(progressiveTokens, progressiveCache, finalEnabledRoleFeatures);
      const completedRecoveryTargets = portalTokenRecoveryTargets.filter((target) => successfulRefreshTargets.has(target));
      if (completedRecoveryTargets.length && portalRecoveryJourneyCreatedAt !== undefined) {
        try {
          await sendMessage<AccessSetupTarget[]>({
            action: "closePortalRecoveryTabs",
            targets: completedRecoveryTargets,
            expectedJourneyCreatedAt: portalRecoveryJourneyCreatedAt
          });
        } catch {
          // Role data is ready even if the browser rejects optional temporary-tab cleanup.
        }
      }
      progressiveRecoveryStatus = await readPortalRecoveryStatus(progressiveRecoveryStatus);
      if (!isCurrentRun()) return;
      publishPortalRecoveryStatus(progressiveRecoveryStatus);
      const loadErrors = filterLoadErrorsForAccessState([
        ...Object.values(eligibleResultsByTarget).flatMap((result) => result.errors || []),
        ...Object.values(activeResultsByTarget).flatMap((result) => result.errors || []),
        ...transportErrors
      ], nextAccessCapabilities);
      const formattedLoadErrors = formatLoadMessages(loadErrors);
      const remainingAccessTargets = getAccessSetupTargets(nextAccessCapabilities);
      const isInitialAccessRequired = !finalView.eligible.items.length
        && !finalView.active.items.length
        && remainingAccessTargets.length > 0
        && !options.force;
      if (formattedLoadErrors.length && !isInitialAccessRequired) {
        showProgressError(formattedLoadErrors.join("\n"), "Refresh completed with an issue");
      } else {
        if (surfaceRefreshErrors) {
          setError("");
        }
        if (!options.suppressMessage && surfaceRefreshErrors) {
          setMessage("");
        }
        clearResolvedIssue();
        showProgressComplete(remainingAccessTargets.length ? "Available role data loaded" : "Refresh complete");
        if (options.force && !loadErrors.length && !remainingAccessTargets.length && successfulRefreshTargets.size === staleTargets.length) {
          setRefreshSuccessKey(Date.now());
          refreshSuccessTimer.current = setTimeout(() => {
            setRefreshSuccessKey(0);
            refreshSuccessTimer.current = undefined;
          }, 4_000);
        }
      }
    } catch (loadError) {
      if (!cacheDecisionMade || !canShowCachedData) {
        surfaceRefreshErrors = true;
        revealProgress();
        setActivationFailureNotice(null);
      }
      showProgressError(
        loadError instanceof Error ? loadError.message : String(loadError),
        "Refresh stopped at this step"
      );
    } finally {
      if (activeRefreshRunId.current === runId) {
        activeRefreshRunId.current = undefined;
      }
      if (manualRefreshRunId.current === runId) {
        manualRefreshRunId.current = undefined;
        setIsManualRefreshing(false);
      }
      if (isCurrentRun()) {
        setIsLoading(false);
        setIsRefreshing(false);
        if (progressVisible && refreshCompleted) {
          refreshProgressClearTimer.current = setTimeout(() => {
            setRefreshProgress((progress) => progress?.operationId === `refresh-${runId}` ? null : progress);
            refreshProgressClearTimer.current = undefined;
          }, 350);
        } else if (progressVisible && liveProgress?.status !== "error") {
          setRefreshProgress(null);
        }
        requestAccessRecheck();
      }
    }
  }

  function queueExpiredActivationRefresh(item: ActivationItem): void {
    const target = item.type;
    if (expiredActivationRefreshTimers.current[target] !== undefined) return;

    const recheck = () => {
      if (activeRefreshRunId.current !== undefined) {
        expiredActivationRefreshTimers.current[target] = window.setTimeout(recheck, 1_000);
        return;
      }
      delete expiredActivationRefreshTimers.current[target];
      void refresh({
        force: false,
        showLoading: false,
        suppressMessage: true,
        targets: [target],
        recoverMissingPortalAccess: false,
        quietWhenCached: true
      });
    };

    // Microsoft continuations are scheduled one second after expiry. Recheck
    // shortly after that boundary so the old row disappears and the queued
    // extension can become the new active assignment without blocking the UI.
    expiredActivationRefreshTimers.current[target] = window.setTimeout(recheck, 1_500);
  }

  function renderLoadedActivationData(
    nextTokens: TokenStatus,
    nextCache: QuickPimDataCache,
    nextReferenceData: ReferenceDataCache,
    eligible: { items: ActivationItem[]; errors: string[] },
    active: { items: ActivationItem[]; errors: string[] }
  ) {
    const identifiedEligibleItems = attachKnownTenantIdentities(eligible.items, nextTokens);
    const identifiedActiveItems = attachKnownTenantIdentities(active.items, nextTokens);
    const identifiedItems = [...identifiedEligibleItems, ...identifiedActiveItems];
    const currentSettings = settingsRef.current;
    const displaySettings = migrateLegacyItemSettingsForItems(currentSettings, identifiedItems);
    if (displaySettings !== currentSettings) {
      const fingerprint = JSON.stringify([
        displaySettings.aliasesByItemId,
        displaySettings.favoriteItemIds,
        displaySettings.usageStatsByItemId,
        displaySettings.bundles,
        displaySettings.activityHistory,
        displaySettings.activationHistory
      ]);
      if (itemSettingsMigrationFingerprint.current !== fingerprint) {
        itemSettingsMigrationFingerprint.current = fingerprint;
        void mutateSettingsViaBackground((latest) => migrateLegacyItemSettingsForItems(latest, identifiedItems))
          .then(async () => {
            if (itemSettingsMigrationFingerprint.current === fingerprint) {
              await reloadSettingsSnapshot();
            }
          })
          .catch(() => {
            if (itemSettingsMigrationFingerprint.current === fingerprint) {
              itemSettingsMigrationFingerprint.current = "";
            }
          });
      }
    }
    setSettings(displaySettings);
    publishTokenStatus(nextTokens);
    setReferenceData(nextReferenceData);
    setAccessCapabilities(buildAccessCapabilityItems(nextTokens, nextCache, getEnabledRoleFeatures(displaySettings)));
    setEligibleItems(applyDisplayData(identifiedEligibleItems, displaySettings, nextReferenceData));
    setActiveItems(applyDisplayData(identifiedActiveItems, displaySettings, nextReferenceData));
  }

  function toggleSelected(itemId: string) {
    if (isActivating) {
      return;
    }
    dismissRequestErrors();
    const item = getItemByPersistedId(itemsById, itemId);
    const itemMode = getRequestModeForItem(item);
    const currentMode = requestModeRef.current;
    if (!item || (!selectedIdsRef.current.has(item.id) && isUnavailable(item)) || !itemMode || (currentMode && currentMode !== itemMode)) return;
    const next = new Set(selectedIdsRef.current);
    const selectedItemId = [...next].find((id) => activationItemIdentitiesMatch(id, item.id));
    if (selectedItemId) next.delete(selectedItemId);
    else {
      if (next.size >= MAX_SELECTED_IDS) {
        setError(`You can select up to ${MAX_SELECTED_IDS} items in one request.`);
        return;
      }
      const itemIdentity = {
        tenantId: item.tenantId || identityContext.tenantId,
        principalId: item.principalId || identityContext.principalId
      };
      const currentIdentity = selectionIdentityRef.current;
      if (
        (currentIdentity.tenantId && itemIdentity.tenantId
          && currentIdentity.tenantId.toLowerCase() !== itemIdentity.tenantId.toLowerCase())
        || (currentIdentity.principalId && itemIdentity.principalId
          && currentIdentity.principalId.toLowerCase() !== itemIdentity.principalId.toLowerCase())
      ) {
        setError("Selected roles must belong to the same Microsoft account and tenant.");
        return;
      }
      next.add(item.id);
      if (!selectedIdsRef.current.size) {
        selectionIdentityRef.current = itemIdentity;
        setSelectionIdentity(itemIdentity);
      }
    }
    const nextMode = next.size ? currentMode || itemMode : undefined;
    if (!next.size) {
      setJustification(""); setTicketSystem(""); setTicketNumber("");
      selectionIdentityRef.current = {};
      setSelectionIdentity({});
    }
    selectedIdsRef.current = next;
    requestModeRef.current = nextMode;
    setSelectedIds(next);
    setRequestMode(nextMode);
    if (!next.size) setIsActivationReviewOpen(false);
  }

  async function toggleFavorite(itemId: string) {
    const canonicalId = normalizeActivationItemId(itemId);
    try {
      await mutatePopupSettings((latest) => {
        if (latest.favoriteItemIds.length >= MAX_FAVORITES && !latest.favoriteItemIds.some((id) => normalizeActivationItemId(id) === canonicalId)) {
          throw new Error(`Remove a favorite before adding another. The limit is ${MAX_FAVORITES}.`);
        }
        return {
        ...latest,
        favoriteItemIds: latest.favoriteItemIds.some((id) => normalizeActivationItemId(id) === canonicalId)
          ? latest.favoriteItemIds.filter((id) => normalizeActivationItemId(id) !== canonicalId)
          : [canonicalId, ...latest.favoriteItemIds]
        };
      });
    } catch (saveError) {
      setActivationFailureNotice(null);
      setError(saveError instanceof Error ? saveError.message : String(saveError));
    }
  }

  function dismissRequestErrors() {
    setError("");
    setActivationFailureNotice(null);
  }

  function isUnavailable(item: ActivationItem) {
    return unverifiedTargets.includes(item.type) || identityContext.mismatch || Boolean(requestProgressForItem(item));
  }

  async function submitRequest(request: Extract<QuickPimMessage, { action: "activateItems" | "deactivateItems" }>) {
    if (activationRequestInFlight.current) return;
    if (identityContext.mismatch || request.items.some((item) => unverifiedTargets.includes(item.type))) {
      setError("Verify the affected source and account before submitting.");
      return;
    }
    if (request.items.some((item) => requestProgressForItem(item))) {
      setError("A request for this item and scope is already in progress. You can request other items.");
      return;
    }
    activationRequestInFlight.current = true;
    const directBundle = request.action === "activateItems" && Boolean(request.bundleName);
    if (!directBundle) {
      submissionIdRef.current = request.operationId;
      latestPopupDraft.current = { ...buildCurrentPopupDraft(), submittedOperationId: request.operationId };
    }
    setIsActivating(true);
    setError(""); setMessage(""); setActivationFailureNotice(null);
    try {
      await sendMessage<{ operationId: string }>({ action: "startRequestOperation", request }, {
        timeoutMs: 15_000,
        timeoutMessage: "The background handoff is taking longer than expected. Check Requests before retrying this item."
      });
      if (directBundle) {
        void requestActivity.reload();
        return;
      }
      // Only the submitted form is cleared. Background updates never edit a new draft.
      submissionIdRef.current = undefined;
      selectedIdsRef.current = new Set(); requestModeRef.current = undefined;
      setSelectedIds(new Set()); setIsActivationReviewOpen(false); setRequestMode(undefined);
      setJustification(""); setTicketSystem(""); setTicketNumber("");
      selectionIdentityRef.current = {}; setSelectionIdentity({});
      await flushPopupDraft({ selectedIds: [], isActivationReviewOpen: false, requestMode: undefined,
        justification: "", ticketSystem: "", ticketNumber: "", submittedOperationId: undefined });
      void requestActivity.reload();
    } catch (error) {
      submissionIdRef.current = undefined;
      setError(error instanceof Error ? error.message : String(error));
      void requestActivity.reload();
    } finally {
      activationRequestInFlight.current = false;
      setIsActivating(false);
    }
  }

  async function activate(items: ActivationItem[], bundle?: QuickPimBundle) {
    const selected = getActivatableItems(items);
    if (!selected.length) { setError("Select at least one eligible role or group."); return; }
    const requirements = getActivationRequirements(selected);
    const reason = requirements.needsJustification ? (bundle ? bundle.defaultJustification || "" : justification) : "";
    if (requirements.needsJustification && (!reason.trim() || getGenericJustificationWarning(reason))) {
      setError(getGenericJustificationWarning(reason) || "Enter a justification or choose a saved one."); return;
    }
    const ticketInfo = requirements.needsTicket && !bundle ? { ticketSystem: ticketSystem.trim(), ticketNumber: ticketNumber.trim() } : {};
    if (requirements.needsTicket && (!ticketInfo.ticketSystem || !ticketInfo.ticketNumber)) {
      setError("Enter both the ticket system and ticket number required by the selected policy."); return;
    }
    await submitRequest({ action: "activateItems", items: attachKnownTenantIdentities(selected, tokenStatus),
      durationHours: coerceDurationForItems(bundle?.defaultDurationHours || durationHours, selected),
      justification: reason, ticketInfo, bundleName: bundle?.name, operationId: createRequestOperationId() });
  }

  async function deactivate(items: ActivationItem[]) {
    const selected = getDeactivatableItems(items);
    if (!selected.length) { setError("Select at least one active role or group."); return; }
    await submitRequest({ action: "deactivateItems", items: attachKnownTenantIdentities(selected, tokenStatus),
      justification, ticketInfo: {}, operationId: createRequestOperationId() });
  }

  async function saveCurrentJustification() {
    const genericJustificationWarning = getGenericJustificationWarning(justification);
    if (genericJustificationWarning) {
      setActivationFailureNotice(null);
      setError(genericJustificationWarning);
      return;
    }
    try {
      await mutatePopupSettings((latest) => {
        if (latest.savedJustifications.length >= MAX_SAVED_JUSTIFICATIONS) throw new Error(`Remove a saved reason first. The limit is ${MAX_SAVED_JUSTIFICATIONS}.`);
        return addSavedJustification(latest, justification);
      });
    } catch (error) {
      setError(sanitizeErrorMessage(error));
    }
  }

  function useBundleDefaults(bundle: QuickPimBundle, ready: ActivationItem[], effectiveDuration?: number) {
    if (!ready.length) return;
    if (selectedIds.size && replaceBundleId !== bundle.id) {
      setReplaceBundleId(bundle.id);
      return;
    }
    setReplaceBundleId(undefined);
    dismissRequestErrors();
    requestModeRef.current = "activate";
    setRequestMode("activate");
    const selection = new Set(ready.map((item) => item.id));
    selectedIdsRef.current = selection;
    setSelectedIds(selection);
    const identity = {
      tenantId: ready[0].tenantId || identityContext.tenantId,
      principalId: ready[0].principalId || identityContext.principalId
    };
    selectionIdentityRef.current = identity;
    setSelectionIdentity(identity);
    setDurationHours(effectiveDuration ?? settings.preferences.defaultDurationHours);
    setJustification(bundle.defaultJustification || "");
    setTicketSystem("");
    setTicketNumber("");
    setIsActivationReviewOpen(true);
    setTab("all");
  }

  async function openPortalForTarget(target: PopupTab) {
    if (!await flushPopupDraft()) return;
    const url = getPortalUrlForTab(target);
    if (!url) return;
    await openPortalUrls([url]);
  }

  async function openPortalPagesForTargets(
    targets: AccessSetupTarget[]
  ): Promise<PortalRecoveryOpenResult> {
    if (!await flushPopupDraft()) throw new Error("Save or clear the request before opening Microsoft access.");
    return sendMessage<PortalRecoveryOpenResult>({ action: "openPortalRecoveryTabs", targets });
  }

  function startPortalRecoveryInBackground(targets: AccessSetupTarget[]): Promise<PortalRecoveryOpenResult> {
    return sendMessage<PortalRecoveryOpenResult>(
      { action: "openPortalRecoveryTabs", targets },
      { timeoutMs: 8_000, timeoutMessage: "Background Microsoft portal recovery is still starting." }
    );
  }

  async function continueMicrosoftSignIn() {
    if (!await flushPopupDraft()) return;
    try {
      const result = await sendMessage<PortalRecoveryFocusResult>({ action: "focusPortalRecoveryTabs" });
      publishPortalRecoveryStatus(sanitizePortalRecoveryStatus(result?.status));
      if (!result?.focused) {
        setError("The Microsoft sign-in tab is no longer available. Use Refresh to open it again.");
      }
    } catch (focusError) {
      setError(focusError instanceof Error ? focusError.message : String(focusError));
    }
  }

  async function openPortalUrls(urls: string[]): Promise<number> {
    const uniqueUrls = [...new Set(urls)];
    const results = await Promise.all(uniqueUrls.map(async (url) => {
      if (chrome.tabs?.create) {
        try {
          await chrome.tabs.create({ url, active: true });
          return true;
        } catch {
          // Fall through to extension-page navigation when tab creation is unavailable.
        }
      }
      return Boolean(window.open(url, "_blank", "noopener"));
    }));
    return results.filter(Boolean).length;
  }

  async function openSettingsSection(section: "role-access" | "appearance" | "bundles" | "activation" | "sync" | "activity" | "overview") {
    if (!await flushPopupDraft()) return;
    const url = chrome.runtime.getURL(`settings.html#${section}`);
    if (chrome.tabs?.create) {
      void chrome.tabs.create({ url });
    } else {
      window.open(url, "_blank", "noopener");
    }
  }

  async function ignorePermissionWarning() {
    await mutatePopupSettings((latest) => ({
      ...latest,
      preferences: {
        ...latest.preferences,
        permissionWarningIgnored: true,
        permissionWarningIgnoredAt: new Date().toISOString()
      }
    }));
  }

  async function downloadPortableData() {
    const blob = new Blob([await exportMigrationBackup(settings)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = buildSettingsExportFileName(new Date());
    document.body.append(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 0);
  }

  async function mutatePopupSettings(updater: (latest: QuickPimSettings) => QuickPimSettings): Promise<QuickPimSettings> {
    let result = settings;
    const operation = settingsMutationQueue.current.then(async () => {
      result = await mutateSettingsViaBackground(updater);
      await reloadSettingsSnapshot();
    });
    settingsMutationQueue.current = operation.catch(() => undefined);
    await operation;
    return result;
  }

  const activeTabIsVisible = visibleTabs.includes(tab);
  const currentRoleTab = activeTabIsVisible && tab !== "bundles" ? tab : undefined;
  const identityVerified = !identityContext.mismatch && Boolean(selectionIdentity.tenantId && selectionIdentity.principalId
    && selectionIdentity.tenantId.toLowerCase() === identityContext.tenantId?.toLowerCase()
    && selectionIdentity.principalId.toLowerCase() === identityContext.principalId?.toLowerCase());
  const reviewing = isActivationReviewOpen && selectedItems.length > 0 && identityVerified && Boolean(currentRoleTab);
  const reviewBlocked = !identityVerified || selectedItems.length !== selectedIds.size || selectedItems.some(isUnavailable);
  const loadRoles = () => {
    if (manualRefreshRunId.current !== undefined) return;
    if (troubleshootingEnabled) manualRefreshTargets.forEach(target => reportSourceState(target, "refresh-click"));
    if (isPortalInteractionRequired) { void continueMicrosoftSignIn(); return; }
    if (showInitialAccessState) setTab("all");
    void refresh({ force: true, showLoading: false, targets: manualRefreshTargets, recoverMissingPortalAccess: true, userInitiated: true });
  };
  const manualRefreshTargets: AccessSetupTarget[] = enabledRoleFeatures;
  const isPortalInteractionRequired = portalRecoveryStatus.state === "interactionRequired";
  const manualRefreshLabel = isPortalInteractionRequired
    ? "Continue Microsoft sign-in"
    : "Refresh all enabled data and recover missing portal access";
  const needsRefreshAttention = showInitialAccessState || showPermissionWarning;

  if (!distributionInfo) {
    return (
      <main className="app-shell distribution-check-shell" aria-busy="true">
        <div className="loading-spinner" aria-hidden="true" />
        <p>Checking installation...</p>
      </main>
    );
  }

  if (distributionInfo.blockedInEdge) {
    return (
      <main className="app-shell edge-store-blocked-shell">
        <header className="app-header blocked-install-header">
          <div className="brand">
            <img src="/img/QuickPim48.png" alt="" />
            <div>
              <h1>QuickPIM++</h1>
              <p>Move to the Microsoft Edge edition</p>
            </div>
          </div>
        </header>
        <section className="edge-store-migration" aria-labelledby="edge-store-migration-title">
          <h2 id="edge-store-migration-title">Use the Edge Add-ons edition</h2>
          <p>
            This copy came from the Chrome Web Store. QuickPIM++ disables it in Microsoft Edge so you do not keep two separate installations with different updates and local data.
          </p>
          {portableDataAvailable ? (
            <div className="migration-backup-step">
              <strong>1. Back up your existing data</strong>
              <p>Your settings, aliases, favorites, bundles, justifications, counters, and activity history can be imported into the Edge edition.</p>
              {error && <p role="alert">{error}</p>}
              <button className="btn" onClick={() => void downloadPortableData().catch(() => setError("Backup failed. Retry before removing this copy."))}>Download settings and history</button>
            </div>
          ) : null}
          <div className="migration-steps">
            <div>
              <strong>{portableDataAvailable ? "2" : "1"}. Install from Microsoft Edge Add-ons</strong>
              <p>This gives Edge the correct Store identity and update channel.</p>
            </div>
            <a className="btn primary" href={EDGE_ADDONS_URL} target="_blank" rel="noreferrer">Install Edge version</a>
            {portableDataAvailable ? (
              <div>
                <strong>3. Restore and verify</strong>
                <p>In the new extension, open Settings &gt; Data &amp; sync &gt; Backup &amp; Restore. Load the JSON file and review it before restoring.</p>
              </div>
            ) : null}
            <div>
              <strong>{portableDataAvailable ? "4" : "2"}. Remove this copy</strong>
              <p>After checking the Edge edition, open Edge menu &gt; Extensions &gt; Manage extensions, find this Chrome Web Store copy, and select Remove.</p>
            </div>
          </div>
        </section>
      </main>
    );
  }

  return (
    <main className={`app-shell workspace ${reviewing ? "activation-review-open" : ""}`}>
      {!reviewing && <header className="app-header">
        <div className="brand">
          {troubleshootingEnabled ? <TroubleshootingShortcut /> : <img src="/img/QuickPim48.png" alt="" />}
          <div>
            <h1>QuickPIM++</h1>
            {hasActivationDataLoaded && <span className="access-count" role="status">
              {currentRoleTab && (currentRoleTab !== "all" || search.trim() || quickFilters.size > 0)
                ? `${visibleEligibleItems.length} ${visibleEligibleItems.length === 1 ? "item" : "items"} shown`
                : `${eligibleCount} eligible ${eligibleCount === 1 ? "item" : "items"}`}
            </span>}
          </div>
        </div>
        <div className="header-actions" aria-label="Popup actions">
          <AccountMenu identity={identityContext} sources={accessSourceStatuses} summary={accessStatusSummary}
            openPortal={openPortalForTarget} onAccess={() => void openSettingsSection("role-access")}
            onActivity={() => void openSettingsSection("activity")}>
            {browserSyncStatus?.reminderDue && !showInitialAccessState ? (
              <BrowserSyncLimitationBanner
                status={browserSyncStatus}
                onDetails={() => void openSettingsSection("sync")}
                onDismiss={(mode) => void dismissSyncReminder(mode)}
              />
            ) : null}
          </AccountMenu>
          <button
            className={`btn icon-btn refresh-button ${isRefreshing || isRequestBusy ? "spinning" : ""} ${needsRefreshAttention && !isRefreshing && !isRequestBusy ? "needs-attention" : ""}`}
            aria-busy={isRefreshing || isRequestBusy}
            onClick={loadRoles}
            disabled={isManualRefreshing || manualRefreshTargets.length === 0}
            title={isManualRefreshing ? "Refresh in progress" : manualRefreshTargets.length ? manualRefreshLabel : "No enabled role source needs refreshing"}
            aria-label={manualRefreshTargets.length ? manualRefreshLabel : "No enabled role source needs refreshing"}
          >
            <RefreshIcon />
            {refreshSuccessKey && !isRefreshing && !isRequestBusy ? (
              <span className="refresh-success-indicator" key={refreshSuccessKey} aria-label="Refresh completed">
                <CheckIcon />
              </span>
            ) : null}
          </button>
          <button className="btn icon-btn activation-settings-button" title="Settings" aria-label="Settings"
            onClick={() => void openSettingsSection("overview")}><Glyph name="settings" /></button>
        </div>
      </header>}

      <div className="popup-notices">
      {identityContext.mismatch && identityContext.detail !== dismissedIdentityMismatchDetail ? (
        <DismissibleErrorMessage
          className="identity-mismatch"
          onDismiss={() => setDismissedIdentityMismatchDetail(identityContext.detail)}
        >
          Microsoft portal tokens use different accounts or tenants. Refresh from one signed-in account before submitting a request.
        </DismissibleErrorMessage>
      ) : null}

      {showPermissionWarning ? (
        <PermissionWarningBanner
          missingCount={accessSetupTargets.length}
          signInRequired={isPortalInteractionRequired}
          recoveryInProgress={portalRecoveryStatus.state === "waiting"}
          onContinueSignIn={() => void continueMicrosoftSignIn()}
          onDetails={() => openSettingsSection("role-access")}
          onDismiss={() => void ignorePermissionWarning()}
        />
      ) : null}

      <RequestActivity operations={requestActivity.operations} tracked={requestActivity.tracked} error={requestActivity.error} onRetry={requestActivity.retry}
        getProgress={activityProgress} onOpenActivity={() => void openSettingsSection("activity")}
        identity={identityContext} onOpenAccess={() => void openSettingsSection("role-access")} />

      {unverifiedTargets.map((target) => (
        <div key={target} className="verification-error" role="status">
          <span><strong>{tabLabel(target)}</strong> · {accessCapabilities.some((source) => source.target === target
            && source.status === "limited" && source.failureKind === "rejectedToken")
            ? "Microsoft rejected this session. Retry to refresh access."
            : `Status unavailable. ${lastVerifiedAt[target] ? "Last checked " + new Date(lastVerifiedAt[target]!).toLocaleString() + "." : "Check again before requesting access."}`}</span>
          <button className="btn" aria-label={`Retry ${tabLabel(target)}`}
            disabled={isManualRefreshing || sourceWarningState(target, portalRecoveryStatus) === "checking"}
            onClick={() => {
              if (manualRefreshRunId.current !== undefined) return;
              if (troubleshootingEnabled) reportSourceState(target, "retry-click");
              if (portalRecoveryStatus.interactionTargets.includes(target)) void continueMicrosoftSignIn();
              else void refresh({ force: true, targets: [target], showLoading: false, userInitiated: true, recoverMissingPortalAccess: true });
            }}>{sourceActionLabel[sourceWarningState(target, portalRecoveryStatus)]}</button>
        </div>
      ))}

      {visibleActivationFailureNotice ? (
        <ActivationFailureBanner
          notice={visibleActivationFailureNotice}
          onOpenPortal={(target) => void openPortalForTarget(target)}
          onOpenAccessSetup={() => void openSettingsSection("role-access")}
          onDismiss={() => setActivationFailureNotice(null)}
        />
      ) : error && refreshProgress?.status !== "error" ? (
        <DismissibleErrorMessage onDismiss={() => setError("")}>{error}</DismissibleErrorMessage>
      ) : null}
      {shownDeactivationRetries.length ? (
        <section className="deactivation-retries" aria-label="Disable retries" aria-live="polite">
          {shownDeactivationRetries.map((entry) => (
            <div className="deactivation-retry" key={entry.id} data-retry-id={entry.id}>
              <div>
                <strong>{entry.item.displayName}</strong><span className="muted"> · {entry.item.scopeLabel}</span>
                <p>{entry.state === "offered" ? "Retry once after Microsoft's five-minute minimum."
                  : entry.state === "queued" ? `Disable queued for ${new Date(entry.retryAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" })}. You can close this popup.`
                  : entry.state === "running" ? "Checking the original activation and retrying disable…"
                  : entry.detail}</p>
              </div>
              <div className="button-row">
                {entry.state === "offered" ? <button className="btn" disabled={Boolean(retryActionId) || isActivating}
                  onClick={() => void changeDeactivationRetry(entry, true)}>
                  Retry automatically at {new Date(entry.retryAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" })}
                </button> : null}
                <button className="btn subtle" disabled={Boolean(retryActionId) || entry.state === "running"}
                  onClick={() => void changeDeactivationRetry(entry, false)}>
                  {entry.state === "queued" ? "Cancel retry" : entry.state === "offered" ? "Not now" : "Dismiss"}
                </button>
              </div>
            </div>
          ))}
        </section>
      ) : null}
      {draftStorageError ? <DismissibleErrorMessage onDismiss={() => setDraftStorageError("")}>{draftStorageError}</DismissibleErrorMessage> : null}
      {message && !activationFailureNotice && !(showInitialAccessState && isMissingAccessSummary(message)) ? <p className="message">{message}</p> : null}
      {isLoading ? (
        refreshProgress ? (
          <SmartProgressPanel
            key={refreshProgress.operationId}
            title="Loading access data"
            progress={refreshProgress}
            helperText="Role types appear as soon as they are ready. This can take up to 15 seconds."
            onDismiss={refreshProgress.status === "error" ? () => {
              setRefreshProgress(null);
              setError("");
            } : undefined}
          />
        ) : <LoadingState />
      ) : null}
      {!isLoading && refreshProgress ? (
        <SmartProgressPanel
          key={refreshProgress.operationId}
          title="Refreshing access data"
          progress={refreshProgress}
          onDismiss={refreshProgress.status === "error" ? () => {
            setRefreshProgress(null);
            setError("");
          } : undefined}
        />
      ) : null}

      </div>
      {showInitialAccessState ? (
        <InitialAccessState onLoad={loadRoles}
          recoveryStatus={portalRecoveryStatus}
          onContinueSignIn={() => void continueMicrosoftSignIn()}
          onDetails={(section) => void openSettingsSection(section)}
        />
      ) : null}

      {!showInitialAccessState && currentRoleTab ? (
        <>
          {!reviewing && <>
          <section className="access-tools" aria-label="Find access">
            <div className="source-tabs" role="group" aria-label="Filter by source">
              {visibleTabs.map((source) => source === "bundles" ? (
                <button key={source} className="open-bundles" onClick={() => {
                  lastSource.current = tab; setTab("bundles"); setReplaceBundleId(undefined);
                }}><Glyph name="layers" />Bundles</button>
              ) : (
                <button key={source} value={source} aria-pressed={currentRoleTab === source}
                  aria-label={tabLabel(source)} onClick={() => setTab(source)}>
                  {source !== "all" && <AccessIcon type={source} />}
                  {source === "all" ? "All" : tabLabel(source)}
                </button>
              ))}
            </div>
            <div className="access-filters">
              <div className="access-search">
                <Glyph name="search" />
                <input ref={searchRef} value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Name or scope"
                  aria-label="Filter roles" aria-keyshortcuts="/" maxLength={MAX_SEARCH_LENGTH} onKeyDown={(event) => {
                    if (event.key === "Escape" && search) { setSearch(""); event.preventDefault(); }
                  }} />
                {search ? <button className="field-clear-button" onClick={() => { setSearch(""); searchRef.current?.focus(); }}
                  title="Clear search" aria-label="Clear search"><ClearIcon /></button> : <kbd>/</kbd>}
              </div>
              <SortMenu mode={sortMode} direction={sortDirection} onSelect={selectSortMode} />
              <label title="Show activated PIM access"><input type="checkbox" checked={quickFilters.has("active")}
                onChange={() => toggleQuickFilter("active")} />Active</label>
              <label title="Approvals, scheduled access and requests in progress"><input type="checkbox" checked={quickFilters.has("pending")}
                onChange={() => toggleQuickFilter("pending")} />Pending{pendingCount > 0 && <span className="pending-count">{pendingCount}</span>}</label>
            </div>
          </section>
          <section className="content access-list" aria-label={tabLabel(currentRoleTab)} ref={accessListRef}>
            <RoleList
              unverifiedTargets={unverifiedTargets}
              readonly={identityContext.mismatch}
              items={visibleEligibleItems}
              getRequestProgress={requestProgressForItem}
              getApprovalRequestId={getApprovalRequestId}
              getApprovalRefreshState={(item) => approvalRefreshes[approvalRefreshKey(item)]}
              onRefreshApproval={checkApprovalStatus}
              settings={settings}
              referenceData={referenceData}
              selectedIds={selectedIds}
              favoriteIds={favoriteIds}
              requestMode={requestMode}
              showActivationCounters={settings.preferences.showActivationCounters}
              showEnablementDetails={settings.preferences.showEnablementDetails}
              showLastEnablementDate={settings.preferences.showLastEnablementDate}
              showRemainingActivationTime={quickFilters.has("active") || settings.preferences.showRemainingActivationTime}
              showActiveExpiryDetails={quickFilters.has("active")}
              emptyText={isLoading || isRefreshing ? "Checking access…" : search ? "No access matches your search."
                : quickFilters.size > 1 ? "No active or pending access." : quickFilters.has("pending") ? "No pending requests."
                : quickFilters.has("active") ? "No active PIM roles or groups found." : undefined}
              onToggle={toggleSelected}
              onToggleFavorite={(itemId) => void toggleFavorite(itemId)}
              onActivationExpired={queueExpiredActivationRefresh}
            />
            {!visibleEligibleItems.length && (search || quickFilters.size > 0) ? (
              <button className="btn clear-filters" onClick={() => { setSearch(""); setQuickFilters(new Set()); searchRef.current?.focus(); }}>Clear filters</button>
            ) : null}
          </section>
          </>}
          <ActivationBar
            items={selectedItems}
            referenceData={referenceData}
            identity={identityContext}
            blocked={reviewBlocked}
            onRemove={toggleSelected}
            durationHours={durationHours}
            setDurationHours={setDurationHours}
            justification={justification}
            setJustification={(value) => {
              setJustification(value);
              dismissRequestErrors();
            }}
            ticketSystem={ticketSystem}
            setTicketSystem={(value) => {
              setTicketSystem(value);
              dismissRequestErrors();
            }}
            ticketNumber={ticketNumber}
            setTicketNumber={(value) => {
              setTicketNumber(value);
              dismissRequestErrors();
            }}
            settings={settings}
            requirements={requirements}
            durationOptions={durationOptions}
            selectedCount={selectedItems.length}
            selectedDirectoryRoleCount={selectedDirectoryRoleCount}
            requestMode={requestMode}
            isReviewOpen={reviewing}
            isActivating={isActivating}
            onContinue={() => setIsActivationReviewOpen(true)}
            onBack={() => {
              setIsActivationReviewOpen(false);
              dismissRequestErrors();
            }}
            onActivate={() => void activate(selectedItems)}
            onDeactivate={() => void deactivate(selectedItems)}
            onSaveJustification={() => void saveCurrentJustification()}
            onClearSelection={() => void clearSelectionAndDraft()}
          />
        </>
      ) : null}

      {!showInitialAccessState && activeTabIsVisible && tab === "bundles" ? (
        <section className="content bundle-tab" aria-label="Bundles">
          <div className="bundles-heading">
            {enabledRoleFeatures.length > 0 && <button className="btn icon-btn" aria-label="Back to access" onClick={() => {
              setReplaceBundleId(undefined); setTab(lastSource.current);
            }}><ArrowLeftIcon /></button>}
            <h2>Bundles</h2>
            <button className="btn bundle-settings-button" onClick={() => void openSettingsSection("bundles")}>Manage bundles</button>
          </div>
          <div className="bundle-list">
            {settings.bundles.length ? (
              settings.bundles.map((bundle) => {
                const preflight = getBundlePreflight(bundle, displayItems, "", itemsById, isUnavailable);
                const partial = preflight.readyCount !== bundle.itemIds.length;
                const confirmingReplace = replaceBundleId === bundle.id && selectedIds.size > 0;
                const immediate = !partial && !preflight.isBlocked && Boolean(bundle.defaultDurationHours)
                  && preflight.readyItems.every((item) => item.activationPolicyState !== "pending")
                  && !(preflight.needsJustification && getGenericJustificationWarning(bundle.defaultJustification || ""));
                return (
                  <article className="bundle-card" key={bundle.id}>
                    <div className="bundle-card-heading">
                      <h3>{bundle.name}</h3>
                      <span>{preflight.readyCount} of {bundle.itemIds.length} ready</span>
                    </div>
                    {bundle.itemIds.map((id) => {
                      const item = getItemByPersistedId(itemsById, id);
                      const skip = !item ? "Unavailable" : item.status === "active" ? "Already active" :
                        item.status === "scheduled" || item.status === "pendingApproval" ? formatActivationItemStatusLabel(item) :
                        requestProgressForItem(item)?.label || (isUnavailable(item) ? "Check status" : "");
                      return <div key={id} className="bundle-target">
                        <span>{item ? getDisplayName(item, settings, referenceData) : settings.aliasesByItemId[id] || id}
                          {item && <small><AccessIcon type={item.type} />{sourceLabel(item)} · {getScopeLabel(item, referenceData)}</small>}</span>
                        <strong>{skip ? `Skip · ${skip}` : "Ready"}</strong>
                      </div>;
                    })}
                    <div className="bundle-parameters">
                      <strong>{formatBundleDuration(preflight.durationHours)}{preflight.needsApproval && " · Approval required"}</strong>
                      <span>{preflight.needsJustification ? bundle.defaultJustification || "Reason required" : "No justification required"}</span>
                    </div>
                    {preflight.blockedReason && <p className="bundle-blocked-reason">{preflight.blockedReason}</p>}
                    {confirmingReplace && <p role="alert">Replace your selection and its request details with this bundle?</p>}
                    <div className="button-row bundle-actions">
                      {confirmingReplace && <button className="btn" onClick={() => setReplaceBundleId(undefined)}>Keep draft</button>}
                      <button className={`btn ${immediate && !confirmingReplace ? "secondary" : "primary"}`}
                        onClick={() => useBundleDefaults(bundle, preflight.readyItems, preflight.durationHours)}
                        disabled={!preflight.readyCount || isActivating}>
                        {confirmingReplace ? "Replace draft and review" : partial ? `Review ${preflight.readyCount} ready` : "Review bundle"}
                      </button>
                      {immediate && !confirmingReplace && <button className="btn primary" disabled={isActivating}
                        onClick={() => void activate(preflight.readyItems, bundle)}>
                        {isActivating ? "Starting…" : "Activate now"}
                      </button>}
                    </div>
                  </article>
                );
              })
            ) : (
              <EmptyState text="Create role bundles from Settings." />
            )}
          </div>
        </section>
      ) : null}

      {!isLoading && !showInitialAccessState && !visibleTabs.length ? (
        <section className="content item-list empty-state">
          <p>Enable a role source or bundles to get started.</p>
          <button className="btn" onClick={() => void openSettingsSection("appearance")}>
            Choose sources
          </button>
        </section>
      ) : null}
    </main>
  );
}

function BrowserSyncLimitationBanner({
  status,
  onDetails,
  onDismiss
}: {
  status: BrowserSyncStatus;
  onDetails: () => void;
  onDismiss: (mode: BrowserSyncReminderMode) => void;
}) {
  return (
    <section className="browser-sync-reminder" role="status">
      <div>
        <strong>Browser sync is limited in this installation.</strong>
        <p>{status.reason}</p>
        <p className="muted">Chrome and Edge use separate sync services. Backup &amp; Restore can move data between them.</p>
      </div>
      <div className="button-row browser-sync-reminder-actions">
        <button className="btn primary" onClick={onDetails}>Sync options</button>
        <button className="btn" onClick={() => onDismiss("daily")}>Remind me tomorrow</button>
        <button className="btn subtle" onClick={() => onDismiss("never")}>Do not remind me</button>
      </div>
    </section>
  );
}

function PermissionWarningBanner({
  missingCount,
  signInRequired,
  recoveryInProgress,
  onContinueSignIn,
  onDetails,
  onDismiss
}: {
  missingCount: number;
  signInRequired: boolean;
  recoveryInProgress: boolean;
  onContinueSignIn: () => void;
  onDetails: () => void;
  onDismiss: () => void;
}) {
  return (
    <section className="permission-banner" role="status">
      <div>
        <strong>
          {signInRequired
            ? "Microsoft sign-in is needed to finish refreshing access."
            : recoveryInProgress
              ? missingCount === 1 ? "Refreshing one role source in the background." : `Refreshing ${missingCount} role sources in the background.`
            : missingCount === 1 ? "One role source needs a refresh." : `${missingCount} role sources need a refresh.`}
        </strong>
        <p>
          {signInRequired
            ? "Finish signing in. Available roles remain usable."
            : recoveryInProgress
              ? "QuickPIM++ will update the affected source when Microsoft access is ready. Available roles remain usable."
              : "Use Refresh in the top-right. Available roles remain usable."}
        </p>
      </div>
      <div className="button-row permission-actions">
        {signInRequired ? (
          <button className="btn primary" onClick={onContinueSignIn}>
            Continue sign-in
          </button>
        ) : null}
        <button className="btn" onClick={onDetails}>
          Details
        </button>
        <button className="btn subtle" onClick={onDismiss}>
          Dismiss
        </button>
      </div>
    </section>
  );
}

function InitialAccessState({
  onLoad,
  recoveryStatus,
  onContinueSignIn,
  onDetails
}: {
  recoveryStatus: PortalRecoveryStatus;
  onLoad: () => void;
  onContinueSignIn: () => void;
  onDetails: (section: "role-access" | "appearance") => void;
}) {
  const needsInteraction = recoveryStatus.state === "interactionRequired";
  const isWaiting = recoveryStatus.state === "waiting";
  const needsSignIn = needsInteraction && recoveryStatus.interactionReason === "signIn";
  return (
    <section className="initial-access-state" role="status" aria-labelledby="initial-access-title">
      <div className={`initial-access-arrow ${needsInteraction ? "sign-in" : ""}`} aria-hidden="true">
        {needsInteraction ? <SignInIcon /> : isWaiting ? <span className="spinner large" /> : <Glyph name="shield-check" />}
      </div>
      <div className="initial-access-copy">
        <h2 id="initial-access-title">
          {needsInteraction
            ? needsSignIn ? "Microsoft sign-in needed" : "Microsoft needs your attention"
            : isWaiting ? "Preparing Microsoft access" : "Load your PIM roles"}
        </h2>
        <p>
          {needsInteraction
            ? needsSignIn
              ? "Choose an account or finish signing in from the QuickPIM++ access refresh tab."
              : "Complete the Microsoft prompt in the QuickPIM++ access refresh tab."
            : isWaiting ? "The temporary Microsoft pages are still loading in the background." : "Find your eligible roles and groups using your Microsoft account."}
        </p>
        <p className="muted">
          {needsInteraction
            ? "QuickPIM++ continues automatically after sign-in and closes its temporary tabs when access is ready."
            : "QuickPIM++ opens the Microsoft pages it needs in the background and closes them when access is ready."}
        </p>
      </div>
      <div className="button-row initial-access-actions">
        {needsInteraction ? <button className="btn primary" onClick={onContinueSignIn}>Continue sign-in</button> : null}
        {!needsInteraction && !isWaiting && <button className="btn primary" onClick={onLoad}>Load roles</button>}
        <button className="btn subtle" onClick={() => onDetails(needsInteraction || isWaiting ? "role-access" : "appearance")}>{needsInteraction || isWaiting ? "Access details" : "Choose sources"}</button>
      </div>
    </section>
  );
}

function sourceLabel(item: ActivationItem) {
  return item.type === "directoryRole" ? "Entra" : item.type === "azureRole" ? "Azure" : "PIM group";
}

function Glyph({ name }: { name: "settings" | "search" | "layers" | "arrow-right" | "shield-check" }) {
  return <span aria-hidden="true" className={`glyph glyph-${name}`} />;
}

function compactAccount(identity: IdentityContext) {
  if (identity.mismatch) return "Check account";
  const [user, domain] = identity.principalName?.split("@") || [];
  if (!user || !domain) return identity.principalName || (identity.principalId ? `Account …${identity.principalId.slice(-6)}` : "Account");
  const [first, last] = user.split(".");
  const title = (value: string) => value.charAt(0).toUpperCase() + value.slice(1);
  return `${title(first)}${last ? " " + title(last[0]) + "." : ""} · ${title(domain.split(".")[0])}`;
}

type AccountCopyField = "account" | "tenant" | "principal";

function AccountMenu({ identity, sources, summary, openPortal, onAccess, onActivity, children }: {
  children?: React.ReactNode;
  identity: IdentityContext;
  sources: PopupAccessSourceStatus[];
  summary: PopupAccessStatusSummary;
  openPortal: (source: RoleTab) => void;
  onAccess: () => void;
  onActivity: () => void;
}) {
  const account = identity.principalName || identity.principalId || "No account captured";
  const tenant = identity.tenantId || "Not available";
  const [copyState, setCopyState] = useState<{ field: AccountCopyField; success: boolean } | null>(null);
  const menuRef = useRef<HTMLDetailsElement>(null);
  const copyStateTimer = useRef<number | undefined>(undefined);

  useLayoutEffect(() => {
    function closeWhenClickingOutside(event: PointerEvent) {
      const menu = menuRef.current;
      if (menu?.open && event.target instanceof Node && !menu.contains(event.target)) {
        menu.open = false;
      }
    }

    function closeOnEscape(event: KeyboardEvent) {
      if (event.key === "Escape" && menuRef.current?.open) {
        menuRef.current.open = false;
        menuRef.current.querySelector<HTMLElement>("summary")?.focus();
      }
    }

    document.addEventListener("pointerdown", closeWhenClickingOutside);
    document.addEventListener("keydown", closeOnEscape);
    return () => {
      document.removeEventListener("pointerdown", closeWhenClickingOutside);
      document.removeEventListener("keydown", closeOnEscape);
      if (copyStateTimer.current !== undefined) {
        window.clearTimeout(copyStateTimer.current);
      }
    };
  }, []);

  async function copyAccountValue(field: AccountCopyField, value: string) {
    if (copyStateTimer.current !== undefined) {
      window.clearTimeout(copyStateTimer.current);
    }
    try {
      await navigator.clipboard.writeText(value);
      setCopyState({ field, success: true });
    } catch {
      setCopyState({ field, success: false });
    }
    copyStateTimer.current = window.setTimeout(() => {
      setCopyState(null);
      copyStateTimer.current = undefined;
    }, 1600);
  }

  return (
    <details ref={menuRef} className="header-popover account-popover" name="quickpim-header-popover">
      <summary
        className={`header-account-button token-status-summary ${identity.mismatch ? "warn" : summary.tone}`}
        title={`${identity.label || "Microsoft account"} · ${summary.label}`}
        aria-label={`Microsoft account and access. ${identity.label || "No account"}. ${summary.label}`}
      >
        <span className="account-dot" />
        <span className="account-short">{identity.identityCount ? compactAccount(identity) : summary.label}</span>
        <ChevronDownIcon />
      </summary>
      <div className="header-popover-panel account-popover-panel">
        <AccountDetailRow
          field="account"
          label="Account"
          value={account}
          copyState={copyState}
          onCopy={copyAccountValue}
        />
        <AccountDetailRow
          field="tenant"
          label="Tenant ID"
          value={tenant}
          copyState={copyState}
          onCopy={copyAccountValue}
        />
        {identity.principalId && <AccountDetailRow field="principal" label="Object ID" value={identity.principalId}
          copyState={copyState} onCopy={copyAccountValue} />}
        <div className="token-status-panel">
          <strong>{summary.label}</strong>
          {sources.map((source) => (
            <div className={`token-source-row ${source.needed ? source.tone : "not-needed"}`} key={source.id} title={source.detail}>
              <span className="token-source-label"><AccessIcon type={source.id} />{source.label}</span>
              <span className="token-source-value">{source.value}</span>
              {source.needed && <button className="btn icon-btn" onClick={() => openPortal(source.id)}
                title={`Open ${source.label} in Microsoft Entra`} aria-label={`Open ${source.label} in Microsoft Entra`}>
                <OpenExternalIcon /></button>}
            </div>
          ))}
        </div>
        <div className="button-row"><button className="btn" onClick={onAccess}>Manage access</button>
          <button className="btn" onClick={onActivity}>Activity</button></div>
        <span className="visually-hidden" role="status" aria-live="polite">
          {copyState ? `${copyState.success ? "Copied" : "Could not copy"} ${copyFieldLabel(copyState.field)}.` : ""}
        </span>
        {children}
        {identity.mismatch ? <span className="popover-warning">Multiple Microsoft identities detected.</span> : null}
      </div>
    </details>
  );
}

function AccountDetailRow({
  field,
  label,
  value,
  copyState,
  onCopy
}: {
  field: AccountCopyField;
  label: string;
  value: string;
  copyState: { field: AccountCopyField; success: boolean } | null;
  onCopy: (field: AccountCopyField, value: string) => Promise<void>;
}) {
  const isCopied = copyState?.field === field && copyState.success;
  const hasCopyError = copyState?.field === field && !copyState.success;
  const actionLabel = isCopied ? `${label} copied` : hasCopyError ? `Retry copying ${label}` : `Copy ${label}`;
  return (
    <div className="account-detail-row">
      <span className="popover-label">{label}</span>
      <span className="account-detail-value" title={value}>{value}</span>
      <button
        type="button"
        className={`account-copy-button ${isCopied ? "copied" : ""} ${hasCopyError ? "error" : ""}`}
        onClick={() => void onCopy(field, value)}
        title={actionLabel}
        aria-label={actionLabel}
      >
        {isCopied ? <SmallCheckIcon /> : <CopyIcon />}
      </button>
    </div>
  );
}

function copyFieldLabel(field: AccountCopyField): string {
  return field === "account" ? "account" : field === "principal" ? "object ID" : "tenant ID";
}

function LoadingState() {
  return (
    <section className="loading-panel" aria-live="polite">
      <span className="spinner large" aria-hidden="true" />
      <span>Loading access data (this can take up to 15 seconds)</span>
    </section>
  );
}

function SortMenu({
  mode,
  direction,
  onSelect
}: {
  mode: SortMode;
  direction: SortDirection;
  onSelect: (mode: SortMode) => void;
}) {
  const detailsRef = useRef<HTMLDetailsElement>(null);
  const options: Array<{ id: SortMode; label: string }> = [
    { id: "name", label: "Name" },
    { id: "lastUsed", label: "Last used" },
    { id: "activationCount", label: "Activation count" },
    { id: "scope", label: "Scope" }
  ];
  const selectedLabel = options.find((option) => option.id === mode)?.label || "Name";

  useLayoutEffect(() => {
    const closeOnOutsidePointer = (event: PointerEvent) => {
      if (detailsRef.current?.open && !detailsRef.current.contains(event.target as Node)) {
        detailsRef.current.removeAttribute("open");
      }
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape" && detailsRef.current?.open) {
        detailsRef.current.removeAttribute("open");
        detailsRef.current.querySelector<HTMLElement>("summary")?.focus();
      }
    };
    document.addEventListener("pointerdown", closeOnOutsidePointer);
    document.addEventListener("keydown", closeOnEscape);
    return () => {
      document.removeEventListener("pointerdown", closeOnOutsidePointer);
      document.removeEventListener("keydown", closeOnEscape);
    };
  }, []);

  return (
    <details className="sort-menu" ref={detailsRef}>
      <summary
        aria-label={`Sort roles by ${selectedLabel}, ${direction}`}
        title={`Sort by ${selectedLabel}. Select ${selectedLabel} again to reverse the order.`}
      >
        <span className="sort-menu-label">{mode === "activationCount" ? "Count" : selectedLabel}</span>
        <span className="sort-direction" aria-hidden="true">{direction === "ascending" ? "↑" : "↓"}</span>
      </summary>
      <div className="sort-menu-options" role="menu" aria-label="Sort roles" onKeyDown={(event) => {
        if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
        event.preventDefault();
        const choices = [...event.currentTarget.querySelectorAll("button")];
        const i = choices.indexOf(event.target as HTMLButtonElement);
        choices[event.key === "Home" ? 0 : event.key === "End" ? choices.length - 1 :
          (i + (event.key === "ArrowUp" ? -1 : 1) + choices.length) % choices.length]?.focus();
      }}>
        {options.map((option) => (
          <button
            type="button"
            role="menuitemradio"
            aria-checked={option.id === mode}
            className={option.id === mode ? "active" : ""}
            onClick={() => {
              onSelect(option.id);
              detailsRef.current?.removeAttribute("open");
              detailsRef.current?.querySelector("summary")?.focus();
            }}
            key={option.id}
            title={option.id === mode ? `Reverse ${option.label} order` : `Sort by ${option.label}`}
          >
            <span>{option.label}</span>
            {option.id === mode ? <span aria-hidden="true">{direction === "ascending" ? "↑" : "↓"}</span> : null}
          </button>
        ))}
      </div>
    </details>
  );
}

function ActivationFailureBanner({
  notice,
  onOpenPortal,
  onOpenAccessSetup,
  onDismiss
}: {
  notice: ActivationFailureNotice;
  onOpenPortal: (target: RoleTab) => void;
  onOpenAccessSetup: () => void;
  onDismiss: () => void;
}) {
  const panelRef = useRef<HTMLElement>(null);
  useEffect(() => panelRef.current?.focus(), []);
  const hasRecoveryAction = notice.recoveryTargets.length > 0;
  return (
    <section ref={panelRef} className="message error activation-error-panel" role="alert" aria-live="assertive" tabIndex={-1}>
      <button className="message-dismiss-button activation-error-dismiss" type="button" onClick={onDismiss} title="Dismiss error" aria-label="Dismiss error">
        <ClearIcon />
      </button>
      <div className="activation-error-list">
        {notice.errors.map((errorMessage, index) => (
          <p key={`${index}:${errorMessage}`}>{errorMessage}</p>
        ))}
      </div>
      {hasRecoveryAction ? (
        <>
          <p className="activation-error-help">
            QuickPIM++ already tried to refresh access in the background. Complete the Microsoft prompt, then retry the still-selected item.
          </p>
          <div className="button-row activation-error-actions">
            {notice.recoveryTargets.map((target) => (
              <button className="btn primary" type="button" key={target} onClick={() => onOpenPortal(target)}>
                Open {tabLabel(target)} portal
              </button>
            ))}
            <button className="btn" type="button" onClick={onOpenAccessSetup}>
              Access Setup
            </button>
          </div>
        </>
      ) : null}
    </section>
  );
}

function DismissibleErrorMessage({
  children,
  className = "",
  onDismiss
}: {
  children: string;
  className?: string;
  onDismiss: () => void;
}) {
  return (
    <div className={`message error dismissible-message ${className}`.trim()} role="alert">
      <span>{children}</span>
      <button className="message-dismiss-button" type="button" onClick={onDismiss} title="Dismiss error" aria-label="Dismiss error">
        <ClearIcon />
      </button>
    </div>
  );
}

function JustificationPicker({ settings, value, disabled, onChoose }: {
  settings: QuickPimSettings;
  value: string;
  disabled: boolean;
  onChoose: (reason: string) => void;
}) {
  const [preferred, setPreferred] = useState<"history" | "saved">("history");
  const saved = settings.savedJustifications;
  const savedKeys = new Set(saved.map((item) => item.toLowerCase()));
  const history = settings.recentJustifications.filter((item) => !savedKeys.has(item.toLowerCase()));
  if (!history.length && !saved.length) return null;
  const view = !history.length ? "saved" : !saved.length ? "history" : preferred;
  const reasons = view === "history" ? history : saved;

  return (
    <div className="justification-shortcuts">
      <div className="justification-view-switch" role="tablist" aria-label="Justification source">
        {(["history", "saved"] as const).map((source) => (
          <button key={source} type="button" role="tab" aria-selected={view === source}
            aria-controls="justification-picker-list" tabIndex={view === source ? 0 : -1}
            className={view === source ? "active" : ""}
            disabled={!(source === "history" ? history : saved).length}
            onClick={() => setPreferred(source)}
            onKeyDown={(event) => {
              if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
              event.preventDefault();
              if (!history.length || !saved.length) return;
              const next = event.key === "Home" ? "history" : event.key === "End" ? "saved"
                : source === "history" ? "saved" : "history";
              setPreferred(next);
              const tabs = event.currentTarget.parentElement?.querySelectorAll("button");
              tabs?.[next === "history" ? 0 : 1].focus();
            }}>
            {source === "history" ? "History" : "Saved"}
          </button>
        ))}
      </div>
      <div key={view} className="justification-picker-list" id="justification-picker-list" role="tabpanel"
        aria-label={view === "saved" ? "Saved justifications" : "Justification history"}>
        {reasons.map((item) => (
          <button key={item} type="button" className="justification-picker-option"
            aria-current={value === item || undefined} disabled={disabled} onClick={() => onChoose(item)}>
            {item}
          </button>
        ))}
      </div>
    </div>
  );
}

function ActivationBar(props: {
  durationHours: number;
  setDurationHours: (value: number) => void;
  justification: string;
  setJustification: (value: string) => void;
  ticketSystem: string;
  setTicketSystem: (value: string) => void;
  ticketNumber: string;
  setTicketNumber: (value: string) => void;
  settings: QuickPimSettings;
  requirements: ReturnType<typeof getActivationRequirements>;
  durationOptions: Array<{ value: number; label: string }>;
  selectedCount: number;
  selectedDirectoryRoleCount: number;
  requestMode?: PopupRequestMode;
  isReviewOpen: boolean;
  isActivating: boolean;
  onContinue: () => void;
  onBack: () => void;
  onActivate: () => void;
  onDeactivate: () => void;
  onSaveJustification: () => void;
  onClearSelection: () => void;
  items: ActivationItem[];
  referenceData?: ReferenceDataCache;
  identity: IdentityContext;
  blocked: boolean;
  onRemove: (id: string) => void;
}) {
  const hasSelection = props.selectedCount > 0;
  const isDeactivateMode = props.requestMode === "deactivate";
  const isActivateMode = props.requestMode !== "deactivate";
  const showJustificationField = isDeactivateMode || props.requirements.needsJustification;
  const justificationInput = useRef<HTMLTextAreaElement>(null);
  const selectedDuration = props.durationOptions.some((option) => option.value === props.durationHours)
    ? props.durationHours
    : props.durationOptions[0]?.value;

  const reviewTitle = useRef<HTMLHeadingElement>(null);
  const continueButton = useRef<HTMLButtonElement>(null);
  const wasOpen = useRef(false);
  useEffect(() => {
    if (props.isReviewOpen) reviewTitle.current?.focus();
    else if (wasOpen.current) (continueButton.current || document.querySelector<HTMLElement>('[aria-label="Filter roles"]'))?.focus();
    wasOpen.current = props.isReviewOpen;
  }, [props.isReviewOpen]);
  if (!hasSelection) return null;
  const durationLabel = props.durationOptions.find((option) => option.value === selectedDuration)?.label;
  const account = props.identity.principalName || props.identity.label || "Microsoft account";
  const verb = isDeactivateMode ? "Disable" : "Activate";
  const count = `${props.selectedCount} item${props.selectedCount === 1 ? "" : "s"}`;
  if (!props.isReviewOpen) return (
    <footer className="selection-footer">
      <div className="selection-info" role="status">
        <strong>{props.selectedCount} selected</strong>
        <small>{props.blocked ? "Refresh to verify access" : [...new Set(props.items.map(sourceLabel))].join(" + ")}</small>
      </div>
      <button className="btn icon-btn clear-selection" title="Unselect all" aria-label="Unselect all"
        onClick={props.onClearSelection} disabled={props.isActivating}><span className="visually-hidden">Unselect all</span><ClearIcon /></button>
      <button className="btn primary" ref={continueButton} onClick={props.onContinue} disabled={props.isActivating || props.blocked}>
        Review {isDeactivateMode ? "deactivation" : "activation"} <Glyph name="arrow-right" />
      </button>
    </footer>
  );

  return (
    <section className="activation-bar">
      <header className="review-heading">
        <button className="btn icon-btn activation-review-back-button" onClick={props.onBack} disabled={props.isActivating}
          title="Back to role selection" aria-label="Back to role selection"><ArrowLeftIcon /></button>
        <div>
          <h1 tabIndex={-1} ref={reviewTitle}>Review {isDeactivateMode ? "deactivation" : "activation"}</h1>
          <span title={props.identity.detail}>{account}{props.identity.tenantId && ` · Tenant …${props.identity.tenantId.slice(-6)}`}</span>
        </div>
      </header>
      <div className={props.selectedCount > 1 ? "activation-review-scroll multi-review" : "activation-review-scroll"}>
          <section className="review-targets" aria-label="Selected access">
            {props.selectedCount > 1 && (
              <div className="review-targets-heading">
                <h2>Selected access ({props.selectedCount})</h2>
                <span>{isDeactivateMode ? "One note for all items" : "One duration for all items. Individual policies apply."}</span>
              </div>
            )}
            <div className="review-items">
              {props.items.map((item) => {
                const name = getDisplayName(item, props.settings, props.referenceData);
                const scope = getScopeLabel(item, props.referenceData);
                return <div key={item.id} className="review-target">
                  <AccessIcon type={item.type} tile={props.selectedCount === 1} />
                  <div>
                    <strong>{name.split(/(?<=_)/).map((part, index) =>
                      index ? <Fragment key={index}><wbr />{part}</Fragment> : part
                    )}</strong>{" "}
                    {item.sourceName && name !== item.sourceName && <small>{item.sourceName}</small>}
                    <div className="review-meta">
                      <small>{sourceLabel(item)} · {scope}</small>{" "}
                      {isActivateMode && requiresActivationApproval(item) && <span className="badge pendingApproval">Approval required</span>}
                    </div>
                  </div>
                  <button className="btn icon-btn" aria-label={`Remove ${name}, ${scope}`} title="Remove from selection"
                    disabled={props.isActivating} onClick={() => props.onRemove(item.id)}><ClearIcon /></button>
                </div>;
              })}
            </div>
          </section>
          {isActivateMode && props.selectedDirectoryRoleCount > 4 ? (
            <div className="practice-warning" role="status">
              <strong>Select only what you need.</strong>
              <span>
                PIM works best when roles are activated only for a specific need. Selecting many Entra roles by default reduces the value of just-in-time access.
              </span>
            </div>
          ) : null}
          {isActivateMode && props.durationOptions.length ? (
            <div className="field">
              <div className="duration-heading">
                <label htmlFor="activation-duration">Duration</label>
                {props.items.some((item) => item.activationRequirements?.maxDurationHours) &&
                  <span>Maximum {props.durationOptions.at(-1)?.label}</span>}
              </div>
              <div className="duration-choices" role="group" aria-label="Activation duration">
                {props.durationOptions.filter((option) => [0.5, 1, 2].includes(option.value)).map((option) =>
                  <button type="button" key={option.value} disabled={props.isActivating} aria-pressed={option.value === selectedDuration}
                    onClick={() => props.setDurationHours(option.value)}>{option.value === 0.5 ? "30 min" : option.label}</button>)}
                <select id="activation-duration" disabled={props.isActivating} aria-label="All durations"
                  className={![0.5, 1, 2].includes(selectedDuration) ? "chosen" : ""}
                  value={[0.5, 1, 2].includes(selectedDuration) ? "" : String(selectedDuration)}
                  onChange={(event) => props.setDurationHours(Number(event.target.value))}>
                  <option value="" disabled>Other</option>
                  {props.durationOptions.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
                </select>
              </div>
            </div>
          ) : null}
          {props.blocked && <div className="verification-error" role="alert">Check the selected access before continuing. Some items are unavailable.</div>}
          {isActivateMode && props.requirements.needsTicket && (
            <div className="activation-grid">
              <div className="field">
                <label htmlFor="ticket-system">Ticket system <span className="required-marker" aria-hidden="true">*</span></label>
                <input id="ticket-system" className="input" required disabled={props.isActivating} maxLength={128}
                  value={props.ticketSystem} onChange={(event) => props.setTicketSystem(event.target.value)} />
              </div>
              <div className="field">
                <label htmlFor="ticket-number">Ticket number <span className="required-marker" aria-hidden="true">*</span></label>
                <input id="ticket-number" className="input" required disabled={props.isActivating} maxLength={128}
                  value={props.ticketNumber} onChange={(event) => props.setTicketNumber(event.target.value)} />
              </div>
            </div>
          )}
          {showJustificationField ? (
            <div className="field activation-form-field">
              <label htmlFor="activation-justification">
                {isDeactivateMode ? "Optional note" : "Justification"} {props.requirements.needsJustification ? <span className="required-marker" aria-label="required">*</span> : null}
              </label>
              <div className="justification-input-wrapper">
                <textarea
                  ref={justificationInput}
                  id="activation-justification"
                  aria-required={props.requirements.needsJustification}
                  disabled={props.isActivating}
                  className="textarea justification-textarea"
                  rows={2}
                  maxLength={MAX_USER_JUSTIFICATION_LENGTH}
                  value={props.justification}
                  onChange={(event) => props.setJustification(event.target.value)}
                  placeholder={isDeactivateMode ? "Why are you disabling this access early?" : "Why do you need this activation?"}
                />
                <button
                  className="btn icon-btn save-justification-button justification-save-overlay"
                  type="button"
                  onClick={props.onSaveJustification}
                  disabled={props.isActivating || !props.justification.trim()}
                  title="Save this justification for reuse"
                  aria-label="Save justification"
                >
                  <SaveIcon />
                </button>
              </div>
            </div>
          ) : null}
          {showJustificationField && (
            <JustificationPicker settings={props.settings} value={props.justification} disabled={props.isActivating}
              onChoose={(reason) => {
                props.setJustification(reason);
                justificationInput.current?.focus();
              }} />
          )}
      </div>
      <footer className="selection-footer activation-review-actions">
        <div className="selection-info">
          <strong>{isDeactivateMode ? count : durationLabel}</strong>
          <small>{isDeactivateMode ? "End access early" : "From activation"}</small>
        </div>
        <button className="btn subtle" onClick={props.onClearSelection} disabled={props.isActivating}>Unselect all</button>
        <button className="btn primary" onClick={isDeactivateMode ? props.onDeactivate : props.onActivate}
          disabled={props.isActivating || props.blocked}>
          {props.isActivating ? "Starting request…" : `${verb} ${count}`}
        </button>
      </footer>
    </section>
  );
}

function ArrowLeftIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" className="button-icon">
      <path d="M19 12H5" />
      <path d="m12 19-7-7 7-7" />
    </svg>
  );
}

function SignInIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" className="initial-access-arrow-icon">
      <path d="M14 8l4 4-4 4" />
      <path d="M18 12H8" />
      <path d="M11 5H6a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h5" />
    </svg>
  );
}

function CopyIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" className="account-copy-icon">
      <rect x="9" y="9" width="10" height="10" rx="2" />
      <path d="M15 9V7a2 2 0 0 0-2-2H7a2 2 0 0 0-2 2v6a2 2 0 0 0 2 2h2" />
    </svg>
  );
}

function SmallCheckIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" className="account-copy-icon">
      <path d="m5 12 4 4L19 6" />
    </svg>
  );
}

function ChevronDownIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" className="token-summary-chevron">
      <path d="m7 10 5 5 5-5" />
    </svg>
  );
}

function OpenExternalIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" className="tab-portal-icon">
      <path d="M5 19 19 5" />
      <path d="M9 5h10v10" />
    </svg>
  );
}

function CheckIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" className="refresh-success-icon">
      <path d="m5 12 4 4L19 6" />
    </svg>
  );
}

function SaveIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" className="button-icon save-icon">
      <path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2Z" />
      <path d="M17 21v-8H7v8" />
      <path d="M7 3v5h8" />
    </svg>
  );
}

function ClearIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" className="field-icon-svg">
      <path d="m7 7 10 10" />
      <path d="m17 7-10 10" />
    </svg>
  );
}

function EmptyState({ text }: { text: string }) {
  return <div className="empty-state">{text}</div>;
}

function applyDisplayData(
  items: ActivationItem[],
  settings: QuickPimSettings,
  referenceData: ReferenceDataCache
): ActivationItem[] {
  return items.map((item) => {
    const canonical = {
      ...item,
      displayName: item.sourceName,
      scopeLabel: item.sourceScopeLabel || item.scopeLabel,
      sourceScopeLabel: item.sourceScopeLabel || item.scopeLabel
    } as ActivationItem;
    return {
      ...canonical,
      displayName: getDisplayName(canonical, settings, referenceData),
      scopeLabel: getScopeLabel(canonical, referenceData)
    } as ActivationItem;
  });
}

function formatBundleDuration(durationHours: number | undefined): string {
  if (!durationHours || !Number.isFinite(durationHours)) return "Not set";
  if (durationHours < 1) return `${Math.round(durationHours * 60)} minutes`;
  return `${durationHours} hour${durationHours === 1 ? "" : "s"}`;
}

function normalizeRefreshTargets(targets: AccessSetupTarget[], enabledRoleFeatures: AccessSetupTarget[]): AccessSetupTarget[] {
  const enabled = new Set(enabledRoleFeatures);
  return targets.filter((target, index) => enabled.has(target) && targets.indexOf(target) === index);
}

function hasSuccessfulActivationCache(cache: QuickPimDataCache, targets: AccessSetupTarget[]): boolean {
  const entries = [
    cache.eligible,
    cache.active,
    ...targets.flatMap((target) => [cache.eligibleByTarget?.[target], cache.activeByTarget?.[target]])
  ];
  return entries.some((entry) => Boolean(
    entry
    && Number.isFinite(entry.fetchedAt)
    && entry.fetchedAt > 0
    && (
      !entry.errors.length
      || entry.diagnostics?.some((diagnostic) => diagnostic.success)
    )
  ));
}

function isMissingAccessSummary(message: string): boolean {
  const lines = message.split(/\n+/).map((line) => line.trim()).filter(Boolean);
  return lines.length > 0 && lines.every((line) =>
    /(?:graph|azure(?: management)?).*token.*(?:missing|expired)/i.test(line)
    || /(?:pim groups|microsoft graph) access is limited/i.test(line)
    || /captured token expired/i.test(line)
  );
}

function getItemByPersistedId(
  itemsById: ReadonlyMap<string, ActivationItem>,
  itemId: string
): ActivationItem | undefined {
  return itemsById.get(itemId) || itemsById.get(normalizeActivationItemId(itemId));
}


function setsEqual<T>(left: ReadonlySet<T>, right: ReadonlySet<T>): boolean {
  return left.size === right.size && [...left].every((value) => right.has(value));
}

function getActivationCacheView(
  cache: QuickPimDataCache,
  tokenStatus: TokenStatus,
  enabledRoleFeatures: AccessSetupTarget[],
  now: number
) {
  const tokenCacheKey = buildTokenCacheKey(tokenStatus);
  const targetCacheKeys = buildTargetCacheKeys(tokenStatus, enabledRoleFeatures);
  const legacyCacheKey = buildFeatureCacheKey(tokenCacheKey, enabledRoleFeatures);
  const eligibleCache = getTargetEntriesFromCache(cache, "eligible", enabledRoleFeatures, targetCacheKeys, {
    compatibleCacheKey: (target, cacheKey) => isTargetCacheKeyForCurrentIdentity(cacheKey, tokenStatus, target),
    legacyCacheKey,
    now,
    freshTtlMs: DEFAULT_ELIGIBLE_CACHE_TTL_MS,
    usableTtlMs: STALE_ELIGIBLE_CACHE_TTL_MS
  });
  const activeCache = getTargetEntriesFromCache(cache, "active", enabledRoleFeatures, targetCacheKeys, {
    compatibleCacheKey: (target, cacheKey) => isTargetCacheKeyForCurrentIdentity(cacheKey, tokenStatus, target),
    legacyCacheKey,
    now,
    freshTtlMs: DEFAULT_ACTIVE_CACHE_TTL_MS,
    usableTtlMs: STALE_ELIGIBLE_CACHE_TTL_MS
  });
  return {
    eligibleCache,
    activeCache,
    eligible: mergeTargetEntries(enabledRoleFeatures.map((target) => eligibleCache[target]?.entry), now, legacyCacheKey),
    active: mergeTargetEntries(enabledRoleFeatures.map((target) => activeCache[target]?.entry), now, legacyCacheKey)
  };
}

function getRequestModeForItem(item: ActivationItem | undefined): PopupRequestMode | undefined {
  const actionState = getRowActionState(item);
  return actionState.selectable ? actionState.mode : undefined;
}

async function fetchActivationSnapshot(targets: AccessSetupTarget[], refresh: "all" | "stale" | "status"): Promise<ActivationSnapshot> {
  try {
    const snapshot = await sendMessage<ActivationSnapshot>(
      {
        action: "getActivationSnapshot",
        targets,
        detail: "core",
        refresh
      },
      { timeoutMs: ACTIVATION_SNAPSHOT_TIMEOUT_MS, timeoutMessage: `${targets.map(tabLabel).join(", ")} refresh timed out. Cached data remains available.` }
    );
    if (isActivationSnapshot(snapshot)) {
      return snapshot;
    }
  } catch (error) {
    if (isOperationTimeoutError(error) || !/unsupported|unknown (?:action|message)/i.test(String(error))) {
      throw error;
    }
    // Fall through to the legacy paired calls for compatibility with older/background test runtimes.
  }

  const [eligible, active] = await Promise.all([
    sendMessage<ActivationSnapshot["eligible"]>(
      { action: "getActivationItems", targets },
      { timeoutMs: ACTIVATION_SNAPSHOT_TIMEOUT_MS, timeoutMessage: "Eligible assignment refresh timed out. Cached data remains available." }
    ),
    sendMessage<ActivationSnapshot["active"]>(
      { action: "getActiveItems", targets },
      { timeoutMs: ACTIVATION_SNAPSHOT_TIMEOUT_MS, timeoutMessage: "Active assignment refresh timed out. Cached data remains available." }
    )
  ]);
  return {
    eligible,
    active,
    eligibleByTarget: splitActivationResultByTarget(eligible, targets),
    activeByTarget: splitActivationResultByTarget(active, targets)
  };
}

async function enrichActivationPolicies(items: ActivationItem[], refreshStartedAt?: number): Promise<ActivationItem[]> {
  const enriched: ActivationItem[] = [];
  for (let offset = 0; offset < items.length; offset += 100) {
    const batch = await sendMessage<ActivationItem[]>(
      { action: "enrichActivationPolicies", items: items.slice(offset, offset + 100), ...(refreshStartedAt ? { refreshStartedAt } : {}) },
      { timeoutMs: ACTIVATION_SNAPSHOT_TIMEOUT_MS, timeoutMessage: "Activation policy verification timed out. Retry the request." }
    );
    enriched.push(...batch);
  }
  return enriched;
}

function getUniquePolicyCandidates(items: ActivationItem[]): ActivationItem[] {
  return [...new Map(items.map((item) => [getActivationItemIdentity(item), item])).values()];
}

function applyPolicyEnrichment(items: ActivationItem[], enriched: ActivationItem[]): ActivationItem[] {
  const byIdentity = new Map(enriched.map((item) => [getActivationItemIdentity(item), item]));
  return items.map((item) => {
    const policyItem = byIdentity.get(getActivationItemIdentity(item));
    if (!policyItem) return item;
    return {
      ...item,
      activationPolicyState: policyItem.activationPolicyState,
      activationRequirements: policyItem.activationRequirements
    };
  });
}

function createPolicyDiagnostic(
  target: AccessSetupTarget,
  success: boolean,
  error?: string
): AccessDiagnostic {
  const sanitizedError = error ? sanitizeErrorMessage(error) : "";
  return {
    target,
    success,
    checkedAt: new Date().toISOString(),
    operation: "policy",
    endpointLabel: `${tabLabel(target)} activation policy`,
    ...(sanitizedError ? {
      error: sanitizedError,
      failureKind: classifyAccessFailure(sanitizedError)
    } : {})
  };
}

function appendAccessDiagnostic(
  result: ActivationSnapshot["eligible"],
  diagnostic: AccessDiagnostic
): void {
  result.diagnostics = [...(result.diagnostics || []), diagnostic];
}

function isActivationSnapshot(value: unknown): value is ActivationSnapshot {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const record = value as Record<string, unknown>;
  return isActivationDataResult(record.eligible) && isActivationDataResult(record.active);
}

function isActivationDataResult(value: unknown): value is ActivationSnapshot["eligible"] {
  return Boolean(value && typeof value === "object" && !Array.isArray(value) && Array.isArray((value as Record<string, unknown>).items));
}

function sendMessage<T>(
  message: Record<string, unknown>,
  options?: { timeoutMs?: number; timeoutMessage?: string }
): Promise<T> {
  return sendRuntimeMessage<T>(message, options);
}

function isTestRuntime() {
  return typeof process !== "undefined" && process.env.NODE_ENV === "test";
}

const rootElement = document.getElementById("root");
if (rootElement) {
  const testWindow = window as Window & { __quickPimPopupUnmount?: () => void };
  if (isTestRuntime()) {
    testWindow.__quickPimPopupUnmount?.();
  }
  const root = createRoot(rootElement);
  root.render(<PopupApp />);
  if (isTestRuntime()) {
    testWindow.__quickPimPopupUnmount = () => root.unmount();
  }
}
