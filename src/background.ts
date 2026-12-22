import { captureDecisionTrace, traceDecision, traceSubject, traceAccess, traceItem, traceAzureScopes, type DecisionTrace } from "./lib/troubleshootingNetwork";
import {
  TRACE_ALARM, expireTroubleshooting, handleTroubleshooting, initializeTroubleshooting, resetTroubleshooting
} from "./lib/troubleshootingLog";
import {
  applyActivationRequirements,
  buildActivationValidationRequest,
  buildDeactivationRequest,
  buildRolePolicyRequirementMap,
  buildPimGroupPolicyRequirementMap,
  buildActivationRequest,
  getActiveUntilFromScheduleInfo,
  getAssignmentStatus,
  getRoleDefinitionLookupKeys,
  normalizeActiveAssignmentType,
  normalizeAzureRole,
  normalizeDirectoryRole,
  normalizePimGroup
} from "./lib/pim";
import { azureManagementUrl, encodePathSegment, graphApiUrl } from "./lib/apiUrls";
import { MicrosoftApiError, readMicrosoftApiError } from "./lib/microsoftApiError";
import { runWithActivationPreflight } from "./lib/activationSubmission";
import { mapWithConcurrency, mapWithConcurrencySettled } from "./lib/concurrency";
import { collectPaginatedValues } from "./lib/pagination";
import { withAbortableTimeout } from "./lib/async";
import { runWithActivationItemLock } from "./lib/requestGate";
import {
  addRecentJustification,
  compareAndSetSettings,
  getEnabledRoleFeatures,
  loadSettings,
  loadSettingsSnapshot,
  mergeSettings,
  mutateSettings,
  recordOperationActivity,
  runWithSettingsMutationLock,
  SETTINGS_KEY,
  SETTINGS_REVISION_KEY
} from "./lib/settings";
import {
  loadReferenceData,
  learnReferenceDataFromItems,
  saveReferenceData
} from "./lib/referenceData";
import {
  DEFAULT_ACTIVE_CACHE_TTL_MS,
  invalidateActiveCacheTargets,
  isCacheEntryFresh,
  loadDataCache,
  saveApprovalOverlay,
  saveRefreshedPolicies,
  saveTargetRefresh
} from "./lib/cache";
import {
  buildNameLookupDiagnostic,
  buildTargetCacheKey,
  classifyAccessFailure,
  hasRequiredPortalToken
} from "./lib/access";
import {
  PRE_REFRESH_ALARM_NAME,
  getPreRefreshTargets,
  getTargetRefreshPlan,
  shouldSkipPreRefresh,
  syncPreRefreshAlarm
} from "./lib/preRefresh";
import {
  REQUEST_TRACKING_ALARM_NAME,
  REQUEST_TRACKING_AZURE_CONCURRENCY,
  REQUEST_TRACKING_GRAPH_CONCURRENCY,
  EXPIRY_REMINDER_RETRY_DELAY_MS,
  clearTrackedRequests,
  createTrackedPimRequest,
  findTrackedRequestActiveAssignment,
  getDueTrackedRequests,
  getPendingActivationRequest,
  getEffectiveTrackedRequestStatus,
  getPendingTrackedRequestCount,
  getRequestTrackingMaintenanceTime,
  getTrackedExpiryReminderDecision,
  getTrackedRequestActiveCacheInvalidationTargets,
  isTrackedRequestPending,
  isEndedActivationRequestStatus,
  loadTrackedRequests,
  markTrackedRequestCheckFailure,
  readGraphTrackingPayloads,
  reconcileTrackedRequestWithActiveAssignments,
  needsActiveAssignmentReconciliation,
  mergeTrackedRequestCheck,
  reconcileCompletedDeactivations,
  trackedRequestIsContinuationOf,
  mergeRestoredTrackedRequests,
  mutateTrackedRequests,
  runWithTrackedRequestMutationLock,
  reconcileTrackedExtensionSources,
  trackedRequestMatchesValidatedToken,
  trackedRequestMatchesActiveItem,
  trackedRequestMatchesItem,
  trackedRequestStatusLabel,
  updateTrackedRequestFromPayload,
  upsertTrackedRequests,
  REQUEST_TRACKING_KEY
} from "./lib/requestTracking";
import {
  getPortalTokenRecoveryTargets,
  getStaleCacheTargets,
  recordPortalTokenScanDiagnostic,
  scanOpenEntraTabs
} from "./lib/portalTokenRefresh";
import {
  PORTAL_RECOVERY_CLEANUP_ALARM_NAME,
  PORTAL_RECOVERY_SESSION_TTL_MS,
  PORTAL_RECOVERY_VERIFY_ALARM_NAME,
  closeExpiredPortalRecoveryTabs,
  closeOrphanedPortalRecoveryTabs,
  closePortalRecoveryTabsForTargets,
  focusPortalRecoveryTabs,
  getPortalRecoveryJourneyCreatedAt,
  getPortalRecoveryTokenSignature,
  getPortalRecoveryStatus,
  isPortalRecoveryManagedTabId,
  openPortalRecoveryTabsAndReconcile,
  type PortalRecoveryApis
} from "./lib/portalRecoveryTabs";
import { getApiVerifiedPortalRecoveryTargets } from "./lib/portalRecoveryVerification";
import {
  getRequiredGraphActivationScopes,
  getGraphTokenTargets,
  hasGraphActivationScope,
  type GraphTokenTarget
} from "./lib/graphTokenCapabilities";
import { isTrustedRuntimeSender, validateQuickPimMessage } from "./lib/messages";
import { fetchMicrosoftApi } from "./lib/microsoftFetch";
import { requestOperationMayHaveWritten } from "./lib/requestOperations";
import { resetExtensionData, resumePendingExtensionReset } from "./lib/extensionReset";
import { isPrivilegedAzureRoleDefinition } from "./lib/privilegedRoles";
import {
  assertAllowedApiUrl,
  getAllowedTokenKindForUrl,
  isAllowedPortalTokenSource,
  sanitizeErrorMessage,
  validateCapturedToken
} from "./lib/security";
import { clearSubmittedPopupDraft } from "./lib/popupDraft";
import { assertFreshToken, decodeToken, makeTokenStatus } from "./lib/token";
import { shouldAllowCapturedTokenIdentityChange } from "./lib/tokenCapture";
import {
  MICROSOFT_API_WRITE_TOKEN_MIN_VALIDITY_MS,
  compareGraphTokenClaims,
  selectBestStoredGraphTokenForTarget,
  selectPortalTokenCandidates
} from "./lib/tokenCandidates";
import {
  beginRequestOperation,
  completeRequestOperation,
  createRequestOperationItems,
  dismissRequestOperations,
  archiveLegacyPopupResults,
  failRequestOperation,
  getRequestOperationFingerprint,
  loadRequestOperations,
  trackedRequestMatchesOperation,
  touchRequestOperation,
  setRequestOperationAccessWait,
  updateRequestOperationItem
} from "./lib/requestOperations";
import {
  activationItemIdentitiesMatch,
  getActivationItemIdentity,
  getActivationRecordKey,
  normalizeActivationItemId
} from "./lib/activationIdentity";
import {
  NOTIFICATION_TEST_ID,
  NOTIFICATION_TEST_RESULT_ID,
  getNotificationTestButtonResult
} from "./lib/notificationTest";
import {
  getAccessRecoveryTargets,
  getClaimsChallengeRecoveryTargets,
  getPortalRecoveryFailureMessage,
  getFreshAccessRecoveryTargets,
  isFreshPortalTokenRequired,
  mergeRetriedActivationResponse,
  replaceAccessRecoveryErrors,
  shouldFocusPortalRecovery
} from "./lib/requestRecovery";
import {
  buildTrackedRequestExtensionPlan,
  formatExtensionDuration,
  getTrackedRequestExtensionSubmissionCopy,
  requireTrackedRequestExtensionRequestId,
  verifyTrackedExtensionSource
} from "./lib/requestExtension";
import {
  formatUnknownWriteOutcome,
  isAmbiguousMicrosoftWriteFailure
} from "./lib/requestOutcome";
import {
  DEACTIVATION_RETRY_ALARM, acceptDeactivationRetry, cancelDeactivationRetry,
  loadDeactivationRetries, offerDeactivationRetry, recoverInterruptedDeactivationRetries,
  runDueDeactivationRetries, isMinimumActiveDurationMessage, type DeactivationRetry
} from "./lib/deactivationRetry";
import { readBackoffMs, readWithBackoff, rememberReadBackoff, retryFailedRead } from "./lib/readRetry";
import {
  clearStoredTokens,
  getStoredTokensFromSession,
  removeStoredTokenGroupsIfMatching,
  TOKEN_STORAGE_KEYS,
  updateStoredTokensInSession,
  type StoredTokens
} from "./lib/tokenStorage";
import {
  applyDistributionActionIcon,
  getExtensionDistributionInfo,
  type ExtensionDistributionInfo
} from "./lib/distribution";
import {
  BROWSER_SYNC_ALARM_NAME,
  dismissBrowserSyncReminder,
  getBrowserSyncInstallationIdentity,
  getBrowserSyncStatus,
  initializeBrowserSyncAccess,
  isBrowserSyncDeviceStorageKey,
  isBrowserSyncPayloadStorageKey,
  markBrowserSyncReminderShown,
  purgeBrowserSyncData,
  renameBrowserSyncDevice,
  setBrowserSyncEnabled,
  synchronizeBrowserData,
  updateBrowserSyncDeviceName,
  type BrowserSyncApis,
  type BrowserSyncStatus
} from "./lib/browserSync";
import type {
  ActivationItem,
  ApprovalStatusResult,
  ActivationDataResult,
  ActivationRequest,
  ActivationResult,
  ActivationSnapshot,
  ActivationResponse,
  AccessDiagnostic,
  AccessSetupTarget,
  AzureRoleApi,
  DirectoryRoleDefinitionApi,
  DirectoryRoleApi,
  GroupInfo,
  PimGroupApi,
  PortalTokenRefreshResult,
  RequestOperationRecord,
  RoleManagementPolicyAssignmentApi,
  TicketInfo,
  TokenKind,
  TokenStatus,
  TrackedRequestExtensionResult,
  TrackedPimRequest,
  TrackedPimRequestStatus,
  TrackedPimRequestStore
} from "./lib/types";

type ActivationRequirements = NonNullable<ActivationItem["activationRequirements"]>;
interface ActivationSubmissionOptions {
  startDateTime?: string;
  continuationOfRequestId?: string;
  operationId?: string;
  suppressDeactivationRetryOffer?: boolean;
  revalidatePolicy?: boolean;
}
interface ActivationWriteResponse {
  payload: unknown;
  location?: string;
}
interface ActivationSnapshotFetchResult {
  eligibleItems: ActivationItem[];
  activeItems: ActivationItem[];
  eligibleError?: string;
  activeError?: string;
}
interface AzureRoleScope {
  scope: string;
  displayName: string;
  subscriptionId?: string;
}
interface AzureRoleScopeResult {
  scopes: AzureRoleScope[];
  warnings: string[];
}
interface AzureRoleLoadResult {
  items: ActivationItem[];
  warnings: string[];
}
interface AzureManagementGroupApi {
  id?: string;
  name?: string;
  properties?: { displayName?: string };
}

class PartialActivationDataError extends Error {
  constructor(message: string, readonly items: ActivationItem[]) {
    super(message);
    this.name = "PartialActivationDataError";
  }
}
interface AzureRoleDefinitionResponse {
  properties?: {
    roleName?: string;
    permissions?: Array<{
      actions?: string[];
      dataActions?: string[];
    }>;
  };
}

interface AzureRoleDefinitionInfo {
  displayName: string;
  isPrivileged?: boolean;
}

interface GraphBatchResponse<T> {
  responses?: Array<{
    id?: string;
    status?: number;
    headers?: Record<string, string>;
    body?: T;
  }>;
}

const REQUEST_HEADER_OPTIONS = ["requestHeaders", "extraHeaders"];
const MICROSOFT_API_READ_TIMEOUT_MS = 12_000;
const MICROSOFT_API_WRITE_TIMEOUT_MS = 45_000;
const REQUEST_PORTAL_RECOVERY_WAIT_TIMEOUT_MS = 90_000;
const REQUEST_PORTAL_RECOVERY_POLL_INTERVAL_MS = 750;
const TARGET_SNAPSHOT_TIMEOUT_MS = 22_000;
const GRAPH_BATCH_REQUEST_LIMIT = 20;
let portalTokenRefreshInFlight: Promise<PortalTokenRefreshResult> | undefined;
let requestTrackingMaintenanceInFlight: Promise<TrackedPimRequestStore> | undefined;
let requestTrackingMaintenanceFollowUp: Promise<TrackedPimRequestStore> | undefined;
const pendingForcedTrackedRequestIds = new Set<string>();
let forceAllTrackedRequestMaintenance = false;
let backgroundPreRefreshInFlight: Promise<void> | undefined;
let portalRecoveryVerificationInFlight: Promise<void> | undefined;
let portalRecoveryVerificationFollowUpRequested = false;
let portalRecoveryVerificationTimer: ReturnType<typeof setTimeout> | undefined;
let portalRecoveryVerificationDueAt = 0;
let browserSyncInFlight: Promise<BrowserSyncStatus> | undefined;
let browserSyncFollowUp: Promise<BrowserSyncStatus> | undefined;
let browserSyncChangeTimer: ReturnType<typeof setTimeout> | undefined;
let browserSyncChangeDueAt = 0;
let distributionInfoPromise: Promise<ExtensionDistributionInfo> | undefined;
let extensionResetInProgress = false;
let suppressBackgroundStorageEventsUntil = 0;
const bestEffortTasks = new Set<Promise<unknown>>();
const requestOperationTasks = new Map<string, { fingerprint: string; task: Promise<ActivationResponse> }>();
const requestRecoveryChecks = new Map<string, { repeat: boolean; task: Promise<void> }>();
let deactivationRetryTask: Promise<void> | undefined;
let deactivationRetryInitialization: Promise<void> | undefined;
let deactivationRetryAlarmUpdates: Promise<void> = Promise.resolve();
const requestExtensionTasks = new Map<string, Promise<TrackedRequestExtensionResult>>();
const REQUEST_TRACKING_NOTIFICATION_PREFIX = "quickpim-request:";
const BROWSER_SYNC_PERIOD_MINUTES = 30;
const BROWSER_SYNC_TRANSIENT_RETRY_MINUTES = 5;
// A changed snapshot needs two ordered cloud writes (chunks, then manifest).
// Waiting for a short quiet period keeps sustained edits below the browser's
// hourly write budget while remote delivery can still be consumed promptly.
const BROWSER_SYNC_LOCAL_CHANGE_DEBOUNCE_MS = 30_000;
const BROWSER_SYNC_REMOTE_CHANGE_DEBOUNCE_MS = 2_000;
const PORTAL_RECOVERY_VERIFY_DELAY_MS = 1_500;
const PORTAL_RECOVERY_VERIFY_RETRY_MS = 30_000;
const PORTAL_RECOVERY_CLEANUP_RETRY_MS = 60_000;

const ENDPOINT_LABELS: Record<AccessSetupTarget, { eligible: string; active: string }> = {
  directoryRole: {
    eligible: "Entra role eligibility",
    active: "Entra role active assignments"
  },
  pimGroup: {
    eligible: "PIM group eligibility",
    active: "PIM group active assignments"
  },
  azureRole: {
    eligible: "Azure role eligibility",
    active: "Azure role active assignments"
  }
};

chrome.webRequest.onSendHeaders.addListener(
  (details) => runBestEffort(runIfExtensionEnabled(() => captureToken(details))),
  { urls: ["https://graph.microsoft.com/*", "https://management.azure.com/*"] },
  REQUEST_HEADER_OPTIONS
);

const troubleshootingReady = initializeTroubleshooting().catch(() => undefined);
runBestEffort(initializeBackgroundRuntime());

chrome.runtime.onInstalled?.addListener((details) => {
  distributionInfoPromise = undefined;
  runBestEffort((async () => {
    if (details?.reason === "update") await archiveLegacyPopupResults(details.previousVersion).catch(() => undefined);
    await initializeBackgroundRuntime(true);
  })());
});

chrome.runtime.onStartup?.addListener(() => {
  distributionInfoPromise = undefined;
  runBestEffort(initializeBackgroundRuntime(true));
});

chrome.storage.onChanged?.addListener((changes, areaName) => {
  if (extensionResetInProgress || Date.now() < suppressBackgroundStorageEventsUntil) return;
  if (areaName === "local" && changes[SETTINGS_KEY]?.newValue) {
    runBestEffort(runIfExtensionEnabled(async () => {
      await Promise.all([
        initializeBackgroundRefresh(),
        initializeRequestTracking(),
        initializePortalRecoveryLifecycle()
      ]);
    }));
    scheduleBrowserSyncAfterStorageChange(BROWSER_SYNC_LOCAL_CHANGE_DEBOUNCE_MS);
  }
  if (areaName === "session" && Object.keys(changes).some((key) => /Token$/.test(key))) {
    runBestEffort(runIfExtensionEnabled(reconcilePendingRequestOperations));
  }
  if (areaName === "local" && changes[REQUEST_TRACKING_KEY]) {
    runBestEffort(runIfExtensionEnabled(initializeRequestTracking));
  }
  if (areaName === "sync" && Object.keys(changes).some((key) =>
    isBrowserSyncPayloadStorageKey(key) || isBrowserSyncDeviceStorageKey(key)
  )) {
    // Browser sync can deliver a manifest before its chunks. Queue one
    // follow-up pass even when a sync is already running so the completed
    // generation is consumed as soon as the remaining change events arrive.
    scheduleBrowserSyncAfterStorageChange(BROWSER_SYNC_REMOTE_CHANGE_DEBOUNCE_MS);
  }
});

function notificationPermissionRemoved(permissions: chrome.permissions.Permissions): void {
  if (permissions.permissions?.includes("notifications")) {
    runBestEffort(runIfExtensionEnabled(initializeRequestTracking));
  }
}

function notificationPermissionAdded(permissions: chrome.permissions.Permissions): void {
  if (!permissions.permissions?.includes("notifications")) return;
  registerNotificationListeners();
  runBestEffort(runIfExtensionEnabled(async () => {
    await mutateTrackedRequests((current) => ({
      version: 1,
      requests: current.requests.map((request) => request.expiryReminderSentAt
        ? request
        : { ...request, expiryReminderAttemptedAt: undefined })
    }));
    await initializeRequestTracking();
  }));
}

chrome.permissions?.onAdded?.addListener(notificationPermissionAdded);
chrome.permissions?.onRemoved?.addListener(notificationPermissionRemoved);

chrome.alarms?.onAlarm?.addListener((alarm) => {
  if (extensionResetInProgress) return;
  if (alarm.name === TRACE_ALARM) {
    runBestEffort(expireTroubleshooting());
  } else if (alarm.name === "quickpim-request-recovery") {
    runBestEffort(runIfExtensionEnabled(reconcilePendingRequestOperations));
  } else if (alarm.name === DEACTIVATION_RETRY_ALARM) {
    runBestEffort(runIfExtensionEnabled(runDeactivationRetryMaintenance));
  } else if (alarm.name === PRE_REFRESH_ALARM_NAME) {
    runBestEffort(runIfExtensionEnabled(runBackgroundPreRefresh));
  } else if (alarm.name === REQUEST_TRACKING_ALARM_NAME) {
    runBestEffort(runIfExtensionEnabled(runTrackedRequestMaintenance));
  } else if (alarm.name === PORTAL_RECOVERY_CLEANUP_ALARM_NAME) {
    runBestEffort(maintainPortalRecoveryCleanup());
  } else if (alarm.name === PORTAL_RECOVERY_VERIFY_ALARM_NAME) {
    runBestEffort(runIfExtensionEnabled(runPortalRecoveryVerification));
  } else if (alarm.name === BROWSER_SYNC_ALARM_NAME) {
    runBestEffort(runIfExtensionEnabled(runBrowserSync));
  }
});

let notificationListenersRegistered = false;

function trackedNotificationClicked(notificationId: string): void {
  if (!notificationId.startsWith(REQUEST_TRACKING_NOTIFICATION_PREFIX)) {
    return;
  }
  // Edge can surface both the body-click and button-click events for a single
  // action. Notifications with explicit actions are handled only by their
  // buttons so an Extend click cannot also open Activity behind the popup.
  if (trackedNotificationHasExplicitActions(notificationId)) {
    return;
  }
  runBestEffort(runIfExtensionEnabled(async () => {
    await openTrackedRequestDetails();
    await clearNotification(notificationId);
  }));
}

function trackedNotificationHasExplicitActions(notificationId: string): boolean {
  return notificationId.endsWith(":expiry-extend")
    || notificationId.endsWith(":expiry-details")
    || notificationId.endsWith(":expiry-missed");
}

function trackedNotificationButtonClicked(notificationId: string, buttonIndex: number): void {
  if (notificationId === NOTIFICATION_TEST_ID) {
    const result = getNotificationTestButtonResult(buttonIndex);
    if (!result) return;
    runBestEffort(runIfExtensionEnabled(async () => {
      await clearNotification(notificationId);
      await chrome.notifications.create(NOTIFICATION_TEST_RESULT_ID, {
        type: "basic",
        iconUrl: chrome.runtime.getURL("img/QuickPim128.png"),
        title: result.title,
        message: result.message
      });
    }));
    return;
  }
  if (!notificationId.startsWith(REQUEST_TRACKING_NOTIFICATION_PREFIX)) {
    return;
  }
  if (notificationId.endsWith(":expiry-extend") && buttonIndex === 0) {
    runBestEffort(runIfExtensionEnabled(() => runWithServiceWorkerKeepAlive(
      () => handleExtensionNotificationClick(notificationId)
    )));
    return;
  }
  runBestEffort(runIfExtensionEnabled(async () => {
    await openTrackedRequestDetails();
    await clearNotification(notificationId);
  }));
}

function registerNotificationListeners(): void {
  if (notificationListenersRegistered || !chrome.notifications) return;
  chrome.notifications.onClicked?.addListener(trackedNotificationClicked);
  chrome.notifications.onButtonClicked?.addListener(trackedNotificationButtonClicked);
  notificationListenersRegistered = true;
}

registerNotificationListeners();

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!isTrustedRuntimeSender(sender)) {
    sendResponse({ success: false, error: "Untrusted QuickPIM++ message sender." });
    return false;
  }

  if (message?.action === "troubleshooting") {
    runIfExtensionEnabled<unknown>(() => handleTroubleshooting(message, sender, async () => buildTokenStatus(await getStoredTokens())), true)
      .then(data => sendResponse({ success: true, data }))
      .catch(() => sendResponse({ success: false, error: "Troubleshooting operation unavailable." }));
    return true;
  }
  let validatedMessage: ReturnType<typeof validateQuickPimMessage>;
  try {
    validatedMessage = validateQuickPimMessage(message);
  } catch (error) {
    sendResponse({ success: false, error: sanitizeErrorMessage(error) });
    return false;
  }

  runIfExtensionEnabled(() => handleMessage(validatedMessage, sender), true)
    .then((data) => sendResponse({ success: true, data }))
    .catch((error: unknown) => {
      const message = sanitizeErrorMessage(error);
      sendResponse({ success: false, error: message });
    });
  return true;
});

async function getDistributionInfo(): Promise<ExtensionDistributionInfo> {
  distributionInfoPromise ||= getExtensionDistributionInfo();
  return distributionInfoPromise;
}

async function runIfExtensionEnabled<T>(operation: () => T | Promise<T>, rejectWhenBlocked = false): Promise<T | undefined> {
  const distribution = await getDistributionInfo();
  await troubleshootingReady;
  if (distribution.blockedInEdge) {
    if (rejectWhenBlocked) {
      throw new Error("This Chrome Web Store copy of QuickPIM++ is disabled in Microsoft Edge. Install the Microsoft Edge Add-ons edition.");
    }
    return undefined;
  }
  if (extensionResetInProgress) {
    if (rejectWhenBlocked) {
      throw new Error("QuickPIM++ is resetting its data. Wait for the reset to finish, then retry.");
    }
    return undefined;
  }
  return operation();
}

async function initializeEnabledBackgroundServices(runPreRefresh = false): Promise<void> {
  const distribution = await getDistributionInfo();
  if (distribution.blockedInEdge) {
    const recoveryApis = getPortalRecoveryApis();
    await Promise.allSettled([
      chrome.alarms?.clear?.(PRE_REFRESH_ALARM_NAME),
      chrome.alarms?.clear?.(REQUEST_TRACKING_ALARM_NAME),
      chrome.alarms?.clear?.(DEACTIVATION_RETRY_ALARM),
      chrome.alarms?.clear?.(BROWSER_SYNC_ALARM_NAME),
      chrome.alarms?.clear?.(PORTAL_RECOVERY_CLEANUP_ALARM_NAME),
      chrome.alarms?.clear?.(PORTAL_RECOVERY_VERIFY_ALARM_NAME),
      chrome.action?.setBadgeText?.({ text: "" }),
      closePortalRecoveryTabsForTargets(["directoryRole", "pimGroup", "azureRole"], recoveryApis)
    ]);
    await closeOrphanedPortalRecoveryTabs(recoveryApis).catch(() => undefined);
    await applyDistributionActionIcon(distribution);
    return;
  }
  // Edge can reject icon setup while restoring an extension. In particular,
  // access may already have returned before the reset check completed. Don't
  // let a cosmetic failure prevent the startup reconciliation pass.
  const report = captureDecisionTrace();
  void applyDistributionActionIcon(distribution).catch(() => {
    report(() => traceDecision({ operation: "toolbarIcon", outcome: "failed" }));
  });
  await Promise.all([
    initializeBackgroundRefresh(),
    initializeRequestTracking(),
    initializeDeactivationRetries(),
    initializeBrowserSync(),
    reconcilePendingRequestOperations(),
    initializePortalRecoveryLifecycle()
  ]);
  if (runPreRefresh) await runBackgroundPreRefresh();
}

async function initializeBackgroundRuntime(runPreRefresh = false): Promise<void> {
  if (extensionResetInProgress) return;
  extensionResetInProgress = true;
  let resumedReset = false;
  try {
    resumedReset = await resumePendingExtensionReset(chrome.storage.local, chrome.storage.session,
      () => resetTroubleshooting().catch(() => undefined));
  } finally {
    extensionResetInProgress = false;
  }
  if (resumedReset) {
    suppressBackgroundStorageEventsUntil = Date.now() + 2_000;
    await Promise.allSettled([
      chrome.alarms?.clearAll?.(),
      chrome.action?.setBadgeText?.({ text: "" })
    ]);
  }
  await troubleshootingReady;
  await initializeEnabledBackgroundServices(runPreRefresh);
}

function getBrowserSyncApis(distribution?: ExtensionDistributionInfo): BrowserSyncApis {
  return {
    local: chrome.storage.local,
    sync: chrome.storage.sync,
    distribution: distribution || classifyFallbackDistribution()
  };
}

function classifyFallbackDistribution(): ExtensionDistributionInfo {
  return {
    browser: "other",
    distribution: "unknown",
    extensionId: chrome.runtime.id,
    blockedInEdge: false
  };
}

async function initializeBrowserSync(): Promise<void> {
  const distribution = await getDistributionInfo();
  await initializeBrowserSyncAccess(chrome.storage.sync);
  const status = await getBrowserSyncStatus(getBrowserSyncApis(distribution));
  if (status.supported && status.enabled) {
    await runBrowserSync();
  } else {
    await updateBrowserSyncAlarm(status);
  }
}

async function updateBrowserSyncAlarm(status: BrowserSyncStatus): Promise<void> {
  if (!chrome.alarms) return;
  if (status.supported && (status.enabled || status.pendingResetPurge)) {
    const existing = await chrome.alarms.get(BROWSER_SYNC_ALARM_NAME);
    const retrySoon = isTransientBrowserSyncError(status.lastError);
    const retryDeadline = status.writeRetryAt && status.writeRetryAt > Date.now()
      ? status.writeRetryAt
      : Date.now() + BROWSER_SYNC_TRANSIENT_RETRY_MINUTES * 60_000;
    const retryDelayMinutes = Math.max(0.5, (retryDeadline - Date.now()) / 60_000);
    if (!existing || (retrySoon && (!existing.scheduledTime || existing.scheduledTime > retryDeadline + 5_000))) {
      chrome.alarms.create(BROWSER_SYNC_ALARM_NAME, {
        delayInMinutes: retrySoon ? retryDelayMinutes : 1,
        periodInMinutes: BROWSER_SYNC_PERIOD_MINUTES
      });
    }
  } else {
    await chrome.alarms.clear(BROWSER_SYNC_ALARM_NAME);
  }
}

function isTransientBrowserSyncError(error: string | undefined): boolean {
  return Boolean(error && /still arriving|temporar|unavailable|network|timed? out|rate limit|write operations|write quota|storage capacity/i.test(error));
}

function scheduleBrowserSyncAfterStorageChange(delayMs: number): void {
  browserSyncChangeDueAt = Math.max(browserSyncChangeDueAt, Date.now() + delayMs);
  if (browserSyncChangeTimer) clearTimeout(browserSyncChangeTimer);
  browserSyncChangeTimer = setTimeout(() => {
    browserSyncChangeTimer = undefined;
    browserSyncChangeDueAt = 0;
    runBestEffort(runIfExtensionEnabled(() => runBrowserSync(true)));
  }, Math.max(0, browserSyncChangeDueAt - Date.now()));
}

async function runBrowserSync(queueFollowUpIfBusy = false): Promise<BrowserSyncStatus> {
  if (browserSyncChangeTimer) {
    clearTimeout(browserSyncChangeTimer);
    browserSyncChangeTimer = undefined;
    browserSyncChangeDueAt = 0;
  }
  if (browserSyncInFlight) {
    if (!queueFollowUpIfBusy) return browserSyncInFlight;
    if (!browserSyncFollowUp) {
      const predecessor = browserSyncInFlight;
      const followUp = predecessor.catch(() => undefined).then(() => {
        if (browserSyncFollowUp === followUp) browserSyncFollowUp = undefined;
        return startBrowserSync();
      });
      browserSyncFollowUp = followUp;
    }
    return browserSyncFollowUp;
  }

  return startBrowserSync();
}

function startBrowserSync(): Promise<BrowserSyncStatus> {
  const task = (async () => {
    const distribution = await getDistributionInfo();
    const status = await synchronizeBrowserData(getBrowserSyncApis(distribution));
    await updateBrowserSyncAlarm(status);
    return status;
  })();
  browserSyncInFlight = task;
  const clearInFlight = () => {
    if (browserSyncInFlight === task) browserSyncInFlight = undefined;
  };
  void task.then(clearInFlight, clearInFlight);
  return task;
}

async function initializeBackgroundRefresh(): Promise<void> {
  if (!chrome.alarms) {
    return;
  }
  try {
    const settings = await loadSettings();
    await syncPreRefreshAlarm(chrome.alarms, settings.preferences.backgroundPreRefreshEnabled);
  } catch {
    await syncPreRefreshAlarm(chrome.alarms, true);
  }
}

function runBestEffort(operation: Promise<unknown>): void {
  bestEffortTasks.add(operation);
  const releaseTimer = setTimeout(() => bestEffortTasks.delete(operation), 2 * 60_000);
  void operation.then(
    () => {
      clearTimeout(releaseTimer);
      bestEffortTasks.delete(operation);
    },
    () => {
      clearTimeout(releaseTimer);
      bestEffortTasks.delete(operation);
    }
  );
}

async function initializeRequestTracking(): Promise<void> {
  try {
    const [store, settings] = await Promise.all([loadTrackedRequests(), loadSettings()]);
    await Promise.all([
      updateTrackedRequestBadge(store),
      scheduleTrackedRequestMaintenance(store, settings)
    ]);
  } catch {
    // Tracking is optional and must never interfere with activation or browser startup.
  }
}

function runTrackedRequestMaintenance(
  requestIds?: string[],
  force = false
): Promise<TrackedPimRequestStore> {
  if (requestTrackingMaintenanceInFlight) {
    if (!force) return requestTrackingMaintenanceInFlight;

    queueForcedTrackedRequestMaintenance(requestIds);
    if (!requestTrackingMaintenanceFollowUp) {
      const predecessor = requestTrackingMaintenanceInFlight;
      const followUp = predecessor.catch(() => undefined).then(() => {
        if (requestTrackingMaintenanceFollowUp === followUp) {
          requestTrackingMaintenanceFollowUp = undefined;
        }
        const queuedRequestIds = forceAllTrackedRequestMaintenance
          ? undefined
          : [...pendingForcedTrackedRequestIds];
        forceAllTrackedRequestMaintenance = false;
        pendingForcedTrackedRequestIds.clear();
        return startTrackedRequestMaintenance(queuedRequestIds, true);
      });
      requestTrackingMaintenanceFollowUp = followUp;
    }
    return requestTrackingMaintenanceFollowUp;
  }

  return startTrackedRequestMaintenance(requestIds, force);
}

function queueForcedTrackedRequestMaintenance(requestIds?: string[]): void {
  if (!requestIds?.length) {
    forceAllTrackedRequestMaintenance = true;
    pendingForcedTrackedRequestIds.clear();
    return;
  }
  if (forceAllTrackedRequestMaintenance) return;
  requestIds.forEach((requestId) => pendingForcedTrackedRequestIds.add(requestId));
}

function startTrackedRequestMaintenance(
  requestIds: string[] | undefined,
  force: boolean
): Promise<TrackedPimRequestStore> {
  const task = performTrackedRequestMaintenance(requestIds, force);
  requestTrackingMaintenanceInFlight = task;
  const clearInFlight = () => {
    if (requestTrackingMaintenanceInFlight === task) {
      requestTrackingMaintenanceInFlight = undefined;
    }
  };
  void task.then(clearInFlight, clearInFlight);
  return task;
}

async function performTrackedRequestMaintenance(
  requestIds: string[] | undefined,
  force: boolean
): Promise<TrackedPimRequestStore> {
  const report = captureDecisionTrace();
  const now = Date.now();
  const [initialStore, settings] = await Promise.all([loadTrackedRequests(), loadSettings()]);
  const forcedIds = force
    ? requestIds?.length
      ? requestIds
      : initialStore.requests
        .filter((request) => isTrackedRequestPending(request) || request.status === "statusUnavailable")
        .map((request) => request.id)
    : requestIds;
  const dueRequests = getDueTrackedRequests(initialStore, now, forcedIds);
  const updates = new Map<string, TrackedPimRequest>();

  if (dueRequests.length) {
    const tokens = await getStoredTokens();
    const directoryRequests = dueRequests.filter((request) => request.itemType === "directoryRole");
    const pimGroupRequests = dueRequests.filter((request) => request.itemType === "pimGroup");
    const azureRequests = dueRequests.filter((request) => request.itemType === "azureRole");
    await Promise.all([
      pollDirectoryTrackedRequests(directoryRequests, tokens, updates, now),
      pollPimGroupTrackedRequests(pimGroupRequests, tokens, updates, now),
      pollAzureTrackedRequests(azureRequests, tokens, updates, now)
    ]);
  }

  // Keep the stored schedule until we observe a matching assignment. Its
  // effective status changes with the clock, even when no network is available.
  const hasEffectiveStatusChanges = initialStore.requests.some(
    (request) => request.status !== "scheduled" && getEffectiveTrackedRequestStatus(request, now) !== request.status
  );
  const hasRetryableExtension = reconcileTrackedExtensionSources(initialStore, now) !== initialStore;
  const updatedStore = updates.size || hasEffectiveStatusChanges || hasRetryableExtension
    ? await mutateTrackedRequests((current) => reconcileTrackedExtensionSources(reconcileCompletedDeactivations({
      version: 1,
      requests: current.requests.map((request) => {
        const update = updates.get(request.id);
        if (update) {
          return mergeTrackedRequestCheck(request, update);
        }
        if (request.status === "scheduled") return request;
        const effectiveStatus = getEffectiveTrackedRequestStatus(request, now);
        return effectiveStatus === request.status
          ? request
          : { ...request, status: effectiveStatus, updatedAt: new Date(now).toISOString(), nextCheckAt: undefined };
      })
    }, now), now))
    : initialStore;
  const notifiedStore = await notifyTrackedRequestChanges(initialStore, updatedStore, settings, now);
  if (updates.size) report(() => {
    for (const request of notifiedStore.requests) {
      if (updates.has(request.id)) traceItem(request, "tracking", request.status);
    }
  });
  const invalidationTargets = getTrackedRequestActiveCacheInvalidationTargets(initialStore, notifiedStore);
  await Promise.all([
    updateTrackedRequestBadge(notifiedStore),
    scheduleTrackedRequestMaintenance(notifiedStore, settings),
    ...(invalidationTargets.length ? [invalidateActiveCacheTargets(invalidationTargets, now)] : [])
  ]);
  return notifiedStore;
}

async function pollDirectoryTrackedRequests(
  requests: TrackedPimRequest[],
  tokens: StoredTokens,
  updates: Map<string, TrackedPimRequest>,
  now: number
): Promise<void> {
  if (!requests.length) return;
  const token = getGraphTokenForTarget(tokens, "directoryRole");
  const trackable = markRequestsWaitingForMatchingToken(requests, token, updates, now);
  if (!token || !trackable.length) return;

  try {
    const fetchOne = (request: TrackedPimRequest) => fetchJson<Record<string, unknown>>(
      graphApiUrl(`/v1.0/roleManagement/directory/roleAssignmentScheduleRequests/${encodePathSegment(request.requestId)}`), token, undefined, request
    );
    const payloads = await readGraphTrackingPayloads(trackable, fetchOne, () => fetchAllPages<Record<string, unknown>>(
      graphApiUrl("/v1.0/roleManagement/directory/roleAssignmentScheduleRequests/filterByCurrentUser(on='principal')"),
      token
    ));
    await updateRequestsFromPayloadCollection(trackable, payloads, updates, now, trackable.length > 1 ? fetchOne : undefined);
  } catch (error) {
    for (const request of trackable) {
      updates.set(request.id, markTrackedRequestCheckFailure(request, error, now));
    }
  }
  await reconcileRequestsWithActiveAssignments(trackable, updates, now, token, async () => {
    const instances = await fetchDirectoryActiveInstances(token);
    return getDirectoryRoleActiveInstanceItems(instances, {}, {});
  });
}

async function pollPimGroupTrackedRequests(
  requests: TrackedPimRequest[],
  tokens: StoredTokens,
  updates: Map<string, TrackedPimRequest>,
  now: number
): Promise<void> {
  if (!requests.length) return;
  const token = getGraphTokenForTarget(tokens, "pimGroup");
  const trackable = markRequestsWaitingForMatchingToken(requests, token, updates, now);
  if (!token || !trackable.length) return;

  const byPrincipal = new Map<string, TrackedPimRequest[]>();
  for (const request of trackable) {
    const group = byPrincipal.get(request.principalId) || [];
    group.push(request);
    byPrincipal.set(request.principalId, group);
  }
  await mapWithConcurrency([...byPrincipal.entries()], REQUEST_TRACKING_GRAPH_CONCURRENCY, async ([principalId, principalRequests]) => {
    try {
      const filter = new URLSearchParams({ "$filter": `principalId eq '${escapeODataString(principalId)}'` });
      const fetchOne = (request: TrackedPimRequest) => fetchJson<Record<string, unknown>>(
        graphApiUrl(`/v1.0/identityGovernance/privilegedAccess/group/assignmentScheduleRequests/${encodePathSegment(request.requestId)}`), token, undefined, request
      );
      const payloads = await readGraphTrackingPayloads(principalRequests, fetchOne, () => fetchAllPages<Record<string, unknown>>(
        graphApiUrl(`/v1.0/identityGovernance/privilegedAccess/group/assignmentScheduleRequests?${filter.toString()}`),
        token
      ));
      await updateRequestsFromPayloadCollection(principalRequests, payloads, updates, now, principalRequests.length > 1 ? fetchOne : undefined);
    } catch (error) {
      for (const request of principalRequests) {
        updates.set(request.id, markTrackedRequestCheckFailure(request, error, now));
      }
    }
  });
  await reconcileRequestsWithActiveAssignments(trackable, updates, now, token, async () => {
    const instances = await fetchPimGroupActiveInstances(token);
    return getActivePimGroupInstanceItems(instances, {}, {});
  });
}

async function pollAzureTrackedRequests(
  requests: TrackedPimRequest[],
  tokens: StoredTokens,
  updates: Map<string, TrackedPimRequest>,
  now: number
): Promise<void> {
  if (!requests.length) return;
  const token = tokens.azureManagementToken;
  const trackable = markRequestsWaitingForMatchingToken(requests, token, updates, now);
  if (!token || !trackable.length) return;

  await mapWithConcurrency(trackable, REQUEST_TRACKING_AZURE_CONCURRENCY, async (request) => {
    try {
      const scope = getSafeTrackedAzureScope(request.azureScope);
      const endpoint = azureManagementUrl(
        `${scope}/providers/Microsoft.Authorization/roleAssignmentScheduleRequests/${encodePathSegment(request.requestId)}?api-version=2020-10-01`
      );
      const payload = await fetchJson<Record<string, unknown>>(endpoint, token, undefined, request);
      updates.set(request.id, updateTrackedRequestFromPayload(request, payload, now));
    } catch (error) {
      updates.set(request.id, markTrackedRequestCheckFailure(request, error, now));
    }
  });
  const byScope = new Map<string, { scope: string; requests: TrackedPimRequest[] }>();
  for (const request of trackable) {
    if (!needsActiveAssignmentReconciliation(updates.get(request.id) || request, now)) continue;
    try {
      const scope = getSafeTrackedAzureScope(request.azureScope);
      const group = byScope.get(scope.toLowerCase()) ?? { scope, requests: [] };
      group.requests.push(request);
      byScope.set(scope.toLowerCase(), group);
    } catch {
      // The failed request read above already records the invalid scope.
    }
  }
  await mapWithConcurrency([...byScope.values()], REQUEST_TRACKING_AZURE_CONCURRENCY, async ({ scope, requests }) => {
    await reconcileRequestsWithActiveAssignments(requests, updates, now, token, async () => {
      const result = await getActiveAzureRolesForScopes(
        token, [{ scope, displayName: scope }], undefined, false, requests.length === 1 ? requests[0] : undefined
      );
      return returnOrThrowPartialAzureData(result, [], "active Azure roles");
    });
  });
}

async function reconcileRequestsWithActiveAssignments(
  requests: TrackedPimRequest[],
  updates: Map<string, TrackedPimRequest>,
  now: number,
  token: string,
  loadActiveItems: () => Promise<ActivationItem[]>
): Promise<void> {
  const candidates = requests
    .map((request) => updates.get(request.id) || request)
    .filter((request) => needsActiveAssignmentReconciliation(request, now));
  if (!candidates.length) return;

  try {
    const activeItems = attachTenantIdentity(await loadActiveItems(), token);
    for (const request of candidates) {
      updates.set(request.id, reconcileTrackedRequestWithActiveAssignments(request, activeItems, now));
    }
  } catch (error) {
    const partialItems = error instanceof PartialActivationDataError ? attachTenantIdentity(error.items, token) : [];
    for (const request of candidates) {
      const confirmed = reconcileTrackedRequestWithActiveAssignments(request, partialItems, now, false);
      updates.set(request.id, confirmed === request ? markTrackedRequestCheckFailure(request, error, now) : confirmed);
    }
  }
}

async function reconcileDiscoveredActiveAssignments(items: ActivationItem[], report: DecisionTrace): Promise<void> {
  if (!items.some((item) => item.status === "active" && item.activeAssignmentType === "activated")) return;
  const change = await runWithTrackedRequestMutationLock(async () => {
    const previous = await loadTrackedRequests();
    const now = Date.now();
    let changed = false;
    const requests = previous.requests.map((request) => {
      if (!items.some((item) => trackedRequestMatchesActiveItem(request, item))) return request;
      const next = reconcileTrackedRequestWithActiveAssignments(request, items, now, false);
      changed ||= next !== request;
      return next;
    });
    if (!changed) return;
    const next: TrackedPimRequestStore = { version: 1, requests };
    await chrome.storage.local.set({ [REQUEST_TRACKING_KEY]: next });
    return { previous, next, now };
  });
  if (!change) return;
  report(() => change.next.requests.forEach((request, index) => {
    if (request.status !== change.previous.requests[index].status) traceItem(request, "tracking", request.status);
  }));
  const settings = await loadSettings();
  const store = await notifyTrackedRequestChanges(change.previous, change.next, settings, change.now);
  await Promise.all([updateTrackedRequestBadge(store), scheduleTrackedRequestMaintenance(store, settings)]);
}

async function refreshApprovalStatus(item: ActivationItem, requestId: string): Promise<ApprovalStatusResult> {
  const startedAt = Date.now();
  const [tokens, store] = await Promise.all([getStoredTokens(), loadTrackedRequests()]);
  const tokenKind = item.type === "azureRole" ? "azureManagement" : "graph";
  const token = getTokenForActivation(tokens, item, tokenKind);
  const validation = token && validateCapturedToken(token, tokenKind);
  if (!token || !validation || !validation.ok
    || !item.tenantId || item.tenantId.toLowerCase() !== String(validation.decoded.tid).toLowerCase()
    || item.principalId.toLowerCase() !== String(validation.decoded.oid).toLowerCase()) {
    throw new Error("Open Role Access to reconnect the Microsoft account for this request.");
  }

  const tracked = store.requests.find((request) => request.action === "activate"
    && request.requestId.toLowerCase() === requestId.toLowerCase() && trackedRequestMatchesItem(request, item));
  const previous = tracked && getEffectiveTrackedRequestStatus(tracked);
  const approvalItem = { ...item, pendingApprovalRequestId: requestId };
  if (previous && isEndedActivationRequestStatus(previous)) {
    await saveApprovalOverlay(approvalItem, undefined, startedAt);
    return { status: previous };
  }
  // A click can race a background check that already resolved the request.
  if (!tracked && item.pendingApprovalRequestId !== requestId) {
    throw new Error("The approval request is no longer available.");
  }

  const requestRead = await fetchJson<Record<string, unknown>>(getApprovalRequestUrl(item, requestId), token, undefined, item)
    .then((payload) => ({ payload, error: undefined }), (error: unknown) => ({ payload: undefined, error }));
  const payload = requestRead.payload;
  const rawStatus = payload && (typeof payload.status === "string" ? payload.status
    : (payload.properties as { status?: unknown } | undefined)?.status);
  const usablePayload = typeof rawStatus === "string" && rawStatus.trim() ? payload : undefined;
  const original = tracked || (usablePayload && discoverApprovalRequest(item, requestId, usablePayload, startedAt));
  if (!original) {
    throw requestRead.error || new Error("Microsoft hasn’t returned the status of this approval request yet.");
  }

  const now = Date.now();
  const updated = usablePayload ? updateTrackedRequestFromPayload(original, usablePayload, now) : original;
  const status = getEffectiveTrackedRequestStatus(updated, now);
  const shouldCheckAssignment = ["active", "submitted", "pendingApproval", "provisioning", "unknown", "statusUnavailable"].includes(status);
  let activeItem: ActivationItem | undefined;
  let result = updated;
  if (shouldCheckAssignment) {
    // Approval and assignment visibility are separate. Use the actual schedule
    // instance before enabling the row's Disable action.
    const instances = await getApprovalAssignmentInstances(item, token).catch((error: unknown) => {
      if (!usablePayload && previous !== "active") throw requestRead.error || error;
      return [];
    });
    const pending = { ...updated, status: "provisioning" as const };
    const checkedAt = Date.now();
    const observed = findTrackedRequestActiveAssignment(pending, attachTenantIdentity(instances, token), checkedAt);
    if (observed) {
      activeItem = {
        ...item, status: "active", pendingApprovalRequestId: undefined,
        activeAssignmentType: observed.activeAssignmentType,
        activeFrom: observed.activeFrom, activeUntil: observed.activeUntil,
        assignmentScheduleId: observed.assignmentScheduleId,
        assignmentScheduleInstanceId: observed.assignmentScheduleInstanceId
      };
      result = reconcileTrackedRequestWithActiveAssignments(pending, [observed], checkedAt, false);
    } else if (status === "active" && previous !== "active") {
      result = { ...pending, nextCheckAt: new Date(checkedAt + 30_000).toISOString() };
    } else if (!usablePayload && previous !== "active") {
      throw requestRead.error || new Error("Microsoft hasn’t returned the status of this approval request yet.");
    }
  }

  const pending = usablePayload && item.type !== "azureRole"
    ? getPendingActivationRequest(usablePayload, now) : undefined;
  const scheduled = result.status === "scheduled" || pending?.status === "scheduled";
  let pendingItem: ActivationItem | undefined;
  if (!activeItem && scheduled && result.activeFrom) {
    pendingItem = { ...approvalItem, status: "scheduled", activeFrom: result.activeFrom, activeUntil: result.activeUntil };
  } else if (item.status === "scheduled" && result.status === "pendingApproval") {
    pendingItem = { ...approvalItem, status: "pendingApproval", activeFrom: undefined, activeUntil: undefined };
  }
  if (activeItem || pendingItem || isEndedActivationRequestStatus(result.status)) {
    await saveApprovalOverlay(approvalItem, activeItem || pendingItem, startedAt);
  }
  if (tracked) {
    const persisted = await mutateTrackedRequests((current) => ({
      version: 1,
      requests: current.requests.map((request) => request.id === tracked.id ? mergeTrackedRequestCheck(request, result) : request)
    }));
    const final = persisted.requests.find((request) => request.id === tracked.id);
    if (final && final.status !== tracked.status) {
      runBestEffort(loadSettings().then((settings) =>
        notifyTrackedRequestChanges({ version: 1, requests: [tracked] }, { version: 1, requests: [final] }, settings, now)));
    }
  }
  return { status: getEffectiveTrackedRequestStatus(result), activeItem, pendingItem };
}

function getApprovalRequestUrl(item: ActivationItem, requestId: string): string {
  const id = encodePathSegment(requestId.split("/").filter(Boolean).at(-1) || "");
  if (item.type === "pimGroup") {
    return graphApiUrl(`/v1.0/identityGovernance/privilegedAccess/group/assignmentScheduleRequests/${id}`);
  }
  if (item.type === "directoryRole") {
    return graphApiUrl(`/v1.0/roleManagement/directory/roleAssignmentScheduleRequests/${id}`);
  }
  return azureManagementUrl(`${getSafeTrackedAzureScope(item.scope)}/providers/Microsoft.Authorization/roleAssignmentScheduleRequests/${id}?api-version=2020-10-01`);
}

function discoverApprovalRequest(
  item: ActivationItem, requestId: string, payload: Record<string, unknown>, now: number
): TrackedPimRequest | undefined {
  if (item.type === "azureRole" || typeof payload.action !== "string"
    || payload.action.trim().toLowerCase() !== "selfactivate" || payload.isValidationOnly
    || getResponseIdentifier(payload)?.toLowerCase() !== requestId.toLowerCase()
    || typeof payload.createdDateTime !== "string") return undefined;
  const requestItem = item.type === "directoryRole" ? normalizeDirectoryRole(payload as DirectoryRoleApi)
    : normalizePimGroup(payload as PimGroupApi);
  const request = createTrackedPimRequest({
    item: requestItem, tenantId: item.tenantId, requestedAt: payload.createdDateTime,
    action: "activate", requestId, payload, now
  });
  return request && trackedRequestMatchesItem(request, item) ? request : undefined;
}

async function getApprovalAssignmentInstances(item: ActivationItem, token: string): Promise<ActivationItem[]> {
  if (item.type === "pimGroup") {
    const filter = new URLSearchParams({ "$filter": `groupId eq '${escapeODataString(item.groupId)}'` });
    return getActivePimGroupInstanceItems(await fetchAllPages<PimGroupApi>(
      graphApiUrl(`/v1.0/identityGovernance/privilegedAccess/group/assignmentScheduleInstances?${filter}`), token, undefined, item
    ), {}, {});
  }
  if (item.type === "directoryRole") {
    const filter = new URLSearchParams({
      "$filter": `principalId eq '${escapeODataString(item.principalId)}' and roleDefinitionId eq '${escapeODataString(item.roleDefinitionId)}' and directoryScopeId eq '${escapeODataString(item.directoryScopeId)}'`
    });
    return getDirectoryRoleActiveInstanceItems(await fetchAllPages<DirectoryRoleApi>(
      graphApiUrl(`/v1.0/roleManagement/directory/roleAssignmentScheduleInstances?${filter}`), token, undefined, item
    ), {}, {});
  }
  const scope = { scope: getSafeTrackedAzureScope(item.scope), displayName: item.scopeLabel };
  return (await getActiveAzureRolesForScopes(token, [scope], undefined, false, item)).items;
}

function markRequestsWaitingForMatchingToken(
  requests: TrackedPimRequest[],
  token: string | undefined,
  updates: Map<string, TrackedPimRequest>,
  now: number
): TrackedPimRequest[] {
  const trackable: TrackedPimRequest[] = [];
  for (const request of requests) {
    if (token && trackedRequestMatchesValidatedToken(request, token, now)) {
      trackable.push(request);
    } else {
      traceItem(request, "tracking", token ? "needsPortalRefresh" : "missingToken");
      updates.set(request.id, markTrackedRequestCheckFailure(
        request,
        "Waiting for matching Microsoft portal access.",
        now,
        { waitingForAccess: true }
      ));
    }
  }
  return trackable;
}

async function updateRequestsFromPayloadCollection(
  requests: TrackedPimRequest[],
  payloads: Record<string, unknown>[],
  updates: Map<string, TrackedPimRequest>,
  now: number,
  fetchMissing?: (request: TrackedPimRequest) => Promise<Record<string, unknown>>
): Promise<void> {
  const byId = new Map(payloads.flatMap((payload) => {
    const id = getResponseIdentifier(payload);
    return id ? [[id.toLowerCase(), payload] as const] : [];
  }));
  await mapWithConcurrency(requests, REQUEST_TRACKING_GRAPH_CONCURRENCY, async (request) => {
    const payload = byId.get(request.requestId.toLowerCase());
    if (payload) {
      updates.set(request.id, updateTrackedRequestFromPayload(request, payload, now));
      return;
    }
    if (fetchMissing) {
      try {
        const directPayload = await fetchMissing(request);
        updates.set(request.id, updateTrackedRequestFromPayload(request, directPayload, now));
        return;
      } catch {
        // Eventual consistency is expected immediately after submission. Do not
        // consume the long-running request's retry budget while it is invisible.
      }
    }
    updates.set(request.id, markTrackedRequestCheckFailure(
      request,
      "Microsoft has not exposed this request status yet.",
      now,
      { waitingForVisibility: true }
    ));
  });
}

async function notifyTrackedRequestChanges(
  previousStore: TrackedPimRequestStore,
  nextStore: TrackedPimRequestStore,
  settings: Awaited<ReturnType<typeof loadSettings>>,
  now: number
): Promise<TrackedPimRequestStore> {
  if (!settings.preferences.requestNotificationsEnabled || !(await hasNotificationPermission())) {
    return nextStore;
  }

  const previousById = new Map(previousStore.requests.map((request) => [request.id, request]));
  const continuations = nextStore.requests.filter((candidate) => candidate.continuationOfRequestId
    && !isTerminalExtensionRequestStatus(getEffectiveTrackedRequestStatus(candidate, now)));
  const patches = new Map<string, Partial<TrackedPimRequest>>();
  const reminderMinutes = settings.preferences.expiryReminderMinutes;
  await mapWithConcurrency(nextStore.requests, 3, async (request) => {
    const previous = previousById.get(request.id);
    const status = getEffectiveTrackedRequestStatus(request, now);
    const lastStatusAttempt = request.notificationLastAttemptAt
      ? Date.parse(request.notificationLastAttemptAt)
      : Number.NaN;
    const statusRetryReady = request.notifiedStatus === previous?.status
      || !Number.isFinite(lastStatusAttempt)
      || now >= lastStatusAttempt + EXPIRY_REMINDER_RETRY_DELAY_MS;
    if (
      previous
      && previous.status !== status
      && isNotifiableRequestStatus(status)
      && request.notifiedStatus !== status
      && statusRetryReady
    ) {
      const delivery = await showTrackedRequestNotification(request, status);
      patches.set(request.id, {
        notificationLastAttemptAt: new Date(now).toISOString(),
        ...(delivery.shown ? { notifiedStatus: status, notificationLastError: undefined } : { notificationLastError: delivery.error })
      });
    }

    const reminderDecision = getTrackedExpiryReminderDecision(request, reminderMinutes, now);
    if (reminderDecision) {
      const delivery = reminderDecision === "upcoming"
        ? await showExpiryReminderNotification(
            request,
            reminderMinutes,
            settings.preferences.defaultExtensionDurationHours,
            continuations.find((candidate) => trackedRequestIsContinuationOf(candidate, request))
          )
        : await showMissedExpiryReminderNotification(request);
      patches.set(request.id, {
        ...patches.get(request.id),
        expiryReminderAttemptedAt: new Date(now).toISOString(),
        notificationLastAttemptAt: new Date(now).toISOString(),
        ...(delivery.shown
          ? { expiryReminderSentAt: new Date(now).toISOString(), notificationLastError: undefined }
          : { notificationLastError: delivery.error })
      });
    }
  });

  if (!patches.size) {
    return nextStore;
  }
  return mutateTrackedRequests((current) => ({
    version: 1,
    requests: current.requests.map((request) => ({ ...request, ...patches.get(request.id) }))
  }));
}

interface NotificationDeliveryResult {
  shown: boolean;
  error?: string;
}

async function showMissedExpiryReminderNotification(request: TrackedPimRequest): Promise<NotificationDeliveryResult> {
  return createRequestNotification(
    request,
    "PIM access expired",
    `${request.itemName} expired while this browser was unavailable.`,
    "expired",
    "expiry-missed",
    [{ title: "View details" }]
  );
}

async function showTrackedRequestNotification(
  request: TrackedPimRequest,
  status: TrackedPimRequestStatus
): Promise<NotificationDeliveryResult> {
  const isExtension = Boolean(request.continuationOfRequestId);
  const action = isExtension ? "extension" : request.action === "activate" ? "activation" : "deactivation";
  const approvalScheduled = status === "scheduled" && request.activationRequirements?.isApprovalRequired === true;
  const message = approvalScheduled
    ? `${request.itemName} ${action} was approved and is scheduled.`
    : status === "active"
      ? `${request.itemName} ${isExtension ? "extension" : "access"} is now active.`
      : status === "completed"
        ? `${request.itemName} ${action} completed.`
        : `${request.itemName} ${action} was ${trackedRequestStatusLabel(status).toLowerCase()}.`;
  const title = approvalScheduled
    ? `${isExtension ? "Extension" : "Request"} approved`
    : `${isExtension ? "Extension" : "Request"} ${trackedRequestStatusLabel(status).toLowerCase()}`;
  return createRequestNotification(request, title, message, status);
}

async function showExpiryReminderNotification(
  request: TrackedPimRequest,
  reminderMinutes: number,
  preferredExtensionDurationHours: number,
  continuation?: TrackedPimRequest
): Promise<NotificationDeliveryResult> {
  const continuationStatus = continuation
    ? getEffectiveTrackedRequestStatus(continuation)
    : undefined;
  if (continuationStatus || request.extensionAttemptState === "queued") {
    const title = continuationStatus === "pendingApproval"
      ? "PIM extension approval pending"
      : continuationStatus === "scheduled"
        ? "PIM extension scheduled"
        : continuationStatus === "active"
          ? "PIM extension active"
          : "PIM extension requested";
    const state = continuationStatus === "pendingApproval"
      ? "Its continuation is awaiting approval."
      : continuationStatus === "scheduled"
        ? "Its continuation is already scheduled."
        : continuationStatus === "active"
          ? "Its continuation is already active."
          : "Its continuation request is being processed.";
    return createRequestNotification(
      request,
      title,
      `${request.itemName} expires in about ${reminderMinutes} minutes. ${state}`,
      "active",
      "expiry-details",
      [{ title: "View details" }]
    );
  }
  let extensionDurationHours: number | undefined;
  try {
    extensionDurationHours = buildTrackedRequestExtensionPlan(
      request,
      preferredExtensionDurationHours
    ).durationHours;
  } catch {
    // Existing legacy requests may not contain enough metadata for one-click continuation.
  }
  return createRequestNotification(
    request,
    "PIM access expiring soon",
    `${request.itemName} expires in about ${reminderMinutes} minutes.`,
    "active",
    extensionDurationHours ? "expiry-extend" : "expiry-details",
    extensionDurationHours
      ? [
          {
            title: request.activationRequirements?.isApprovalRequired
              ? `Request ${formatExtensionDuration(extensionDurationHours)}`
              : `Extend ${formatExtensionDuration(extensionDurationHours)}`
          },
          { title: "View details" }
        ]
      : [{ title: "View details" }]
  );
}

async function createRequestNotification(
  request: TrackedPimRequest,
  title: string,
  message: string,
  status: TrackedPimRequestStatus,
  suffix = "status",
  buttons?: chrome.notifications.ButtonOptions[]
): Promise<NotificationDeliveryResult> {
  try {
    await chrome.notifications.create(
      `${getTrackedNotificationPrefix(request)}${status}:${suffix}`,
      {
        type: "basic",
        iconUrl: chrome.runtime.getURL("img/QuickPim128.png"),
        title,
        message,
        contextMessage: buttons?.length ? "Choose an action below." : "Click to open request details.",
        ...(buttons?.length ? { buttons } : {})
      }
    );
    return { shown: true };
  } catch (error) {
    return { shown: false, error: sanitizeErrorMessage(error) };
  }
}

async function openTrackedRequestDetails(): Promise<void> {
  await chrome.tabs.create({ url: chrome.runtime.getURL("settings.html#activity") });
}

async function handleExtensionNotificationClick(notificationId: string): Promise<void> {
  const store = await loadTrackedRequests();
  const request = store.requests.find((candidate) =>
    notificationId.startsWith(getTrackedNotificationPrefix(candidate))
  );
  if (!request) {
    await clearNotification(notificationId);
    await createStandaloneRequestNotification(
      "Extension could not be prepared",
      "The tracked request is no longer available. Open Activity for current request details."
    );
    return;
  }

  const result = await extendTrackedRequest(request.id);
  await clearNotification(notificationId);
  if (result.success) {
    await invalidateActiveCacheTargets([request.itemType]);
  }
  await createStandaloneRequestNotification(
    result.success
      ? result.requiresApproval
        ? "PIM extension awaiting approval"
        : result.requestStatus === "scheduled"
          ? "PIM extension scheduled"
          : "PIM extension requested"
      : "PIM extension needs attention",
    result.message
  );
}

function getTrackedNotificationPrefix(request: TrackedPimRequest): string {
  return `${REQUEST_TRACKING_NOTIFICATION_PREFIX}${encodeURIComponent(request.id)}:${encodeURIComponent(request.requestId)}:`;
}

async function clearNotification(notificationId: string): Promise<void> {
  if (!chrome.notifications?.clear) return;
  await chrome.notifications.clear(notificationId);
}

async function clearTrackedRequestNotifications(): Promise<void> {
  if (!chrome.notifications?.getAll) return;
  const notifications = await new Promise<object>((resolve) => chrome.notifications.getAll(resolve));
  await Promise.allSettled(Object.keys(notifications)
    .filter((notificationId) => notificationId.startsWith(REQUEST_TRACKING_NOTIFICATION_PREFIX))
    .map((notificationId) => clearNotification(notificationId)));
}

async function createStandaloneRequestNotification(title: string, message: string): Promise<void> {
  try {
    await chrome.notifications.create(
      `${REQUEST_TRACKING_NOTIFICATION_PREFIX}result:${crypto.randomUUID()}`,
      {
        type: "basic",
        iconUrl: chrome.runtime.getURL("img/QuickPim128.png"),
        title,
        message,
        contextMessage: "Click to open request details."
      }
    );
  } catch {
    // Request status remains available in Settings > Activity.
  }
}

async function runWithServiceWorkerKeepAlive<T>(task: () => Promise<T>): Promise<T> {
  const keepAlive = setInterval(() => {
    void chrome.runtime.getPlatformInfo?.().catch(() => undefined);
  }, 20_000);
  try {
    return await task();
  } finally {
    clearInterval(keepAlive);
  }
}

async function hasNotificationPermission(): Promise<boolean> {
  if (!chrome.notifications || !chrome.permissions?.contains) {
    return false;
  }
  try {
    return await chrome.permissions.contains({ permissions: ["notifications"] });
  } catch {
    return false;
  }
}

async function updateTrackedRequestBadge(store: TrackedPimRequestStore): Promise<void> {
  if (!chrome.action?.setBadgeText) return;
  const count = getPendingTrackedRequestCount(store);
  const text = count > 99 ? "99+" : count ? String(count) : "";
  await chrome.action.setBadgeText({ text });
  if (text && chrome.action.setBadgeBackgroundColor) {
    await chrome.action.setBadgeBackgroundColor({ color: "#2563eb" });
  }
}

async function scheduleTrackedRequestMaintenance(
  store: TrackedPimRequestStore,
  settings: Awaited<ReturnType<typeof loadSettings>>
): Promise<void> {
  if (!chrome.alarms) return;
  const notificationsEnabled = settings.preferences.requestNotificationsEnabled && await hasNotificationPermission();
  const when = getRequestTrackingMaintenanceTime(store, {
    notificationsEnabled,
    expiryReminderMinutes: settings.preferences.expiryReminderMinutes
  });
  if (!when) {
    await chrome.alarms.clear(REQUEST_TRACKING_ALARM_NAME);
    return;
  }
  const existing = await chrome.alarms.get(REQUEST_TRACKING_ALARM_NAME);
  if (existing && Math.abs(existing.scheduledTime - when) < 1_000) {
    return;
  }
  await chrome.alarms.create(REQUEST_TRACKING_ALARM_NAME, { when });
}

function isNotifiableRequestStatus(status: TrackedPimRequestStatus): boolean {
  return status === "scheduled" || status === "active" || status === "completed"
    || status === "denied" || status === "failed" || status === "canceled";
}

function getSafeTrackedAzureScope(value: string | undefined): string {
  if (
    !value
    || !value.startsWith("/")
    || value.includes("?")
    || value.includes("#")
    || value.includes("\\")
    || value.split("/").includes("..")
    || !(/^\/subscriptions\/[^/]+(?:\/.*)?$/i.test(value) || /^\/providers\/Microsoft\.Management\/managementGroups\/[^/]+(?:\/.*)?$/i.test(value))
  ) {
    throw new Error("Tracked Azure request scope is invalid.");
  }
  return value.replace(/\/$/, "");
}

function escapeODataString(value: string): string {
  return value.replace(/'/g, "''");
}

async function runBackgroundPreRefresh(): Promise<void> {
  if (backgroundPreRefreshInFlight) {
    return backgroundPreRefreshInFlight;
  }
  const refresh = performBackgroundPreRefresh();
  const refreshWithCleanup = refresh.finally(() => {
    backgroundPreRefreshInFlight = undefined;
  });
  backgroundPreRefreshInFlight = refreshWithCleanup;
  return refreshWithCleanup;
}

async function performBackgroundPreRefresh(): Promise<void> {
  const recoveryJourneyCreatedAt = await getPortalRecoveryJourneyCreatedAt(getPortalRecoveryApis());
  const settings = await loadSettings();
  if (!settings.preferences.backgroundPreRefreshEnabled) {
    await syncPreRefreshAlarm(chrome.alarms, false);
    return;
  }

  const enabledRoleFeatures = getEnabledRoleFeatures(settings);
  const [dataCache, initialTokenStatus] = await Promise.all([loadDataCache(), getTokenStatus()]);
  const staleBeforeTokenRecovery = getStaleCacheTargets({
    cache: dataCache,
    enabledTargets: enabledRoleFeatures,
    tokenStatus: initialTokenStatus
  });
  const tokenRecoveryTargets = getPortalTokenRecoveryTargets({
    cache: dataCache,
    enabledTargets: enabledRoleFeatures,
    staleTargets: staleBeforeTokenRecovery,
    tokenStatus: initialTokenStatus
  });
  const tokenStatus = tokenRecoveryTargets.length
    ? (await refreshPortalTokensFromOpenTabs()).tokenStatus
    : initialTokenStatus;
  if (shouldSkipPreRefresh(tokenStatus)) {
    return;
  }

  const targets = getPreRefreshTargets({
    cache: dataCache,
    enabledTargets: enabledRoleFeatures,
    tokenStatus
  });
  if (!targets.length) {
    return;
  }

  const snapshot = await getActivationSnapshot(targets, "core", "stale");
  await Promise.allSettled(targets.map((target) => {
    const revision = snapshot.refreshed?.[target];
    return revision && policyReads.get(policyReadKey(target, buildTargetCacheKey(snapshot.tokenStatus, target), revision.startedAt));
  }));
  const referenceData = learnReferenceDataFromItems(await loadReferenceData(), [...snapshot.eligible.items, ...snapshot.active.items]);
  await saveReferenceData(referenceData);
  if (recoveryJourneyCreatedAt !== undefined) {
    await closeVerifiedRecoveryTabs(
      await getTokenStatus(),
      await loadDataCache(),
      targets,
      recoveryJourneyCreatedAt
    );
  }
}

async function handleMessage(message: ReturnType<typeof validateQuickPimMessage>, sender: chrome.runtime.MessageSender, onRequestAccepted?: (id: string) => void): Promise<unknown> {
  switch (message.action) {
    case "getTokenStatus":
      return getTokenStatus();
    case "getSettingsSnapshot":
      return loadSettingsSnapshot();
    case "initializeNotificationDelivery":
      // Optional permissions can become available after an MV3 worker has
      // already started. Re-run registration from an explicit page handshake;
      // the top-level registration still handles later worker restarts.
      registerNotificationListeners();
      await initializeRequestTracking();
      return {
        apiAvailable: Boolean(chrome.notifications),
        listenersRegistered: notificationListenersRegistered
      };
    case "compareAndSetSettings":
      return compareAndSetSettings(message.expectedRevision, message.settings);
    case "getBrowserSyncStatus":
      return getBrowserSyncStatus(getBrowserSyncApis(await getDistributionInfo()));
    case "getBrowserSyncPopupStatus": {
      const apis = getBrowserSyncApis(await getDistributionInfo());
      const status = await getBrowserSyncStatus(apis);
      if (status.reminderDue) await markBrowserSyncReminderShown(apis);
      return status;
    }
    case "syncBrowserData":
      // A user-triggered sync must not be satisfied only by an alarm run that
      // was already in progress when they clicked. Queue one fresh pass so
      // edits made during that run are included before the response resolves.
      return runBrowserSync(true);
    case "setBrowserSyncEnabled": {
      const status = await setBrowserSyncEnabled(
        getBrowserSyncApis(await getDistributionInfo()),
        message.enabled
      );
      await updateBrowserSyncAlarm(status);
      return status;
    }
    case "updateBrowserSyncDeviceName":
      return updateBrowserSyncDeviceName(
        getBrowserSyncApis(await getDistributionInfo()),
        message.name
      );
    case "renameBrowserSyncDevice":
      return renameBrowserSyncDevice(
        getBrowserSyncApis(await getDistributionInfo()),
        message.installationId,
        message.name
      );
    case "dismissBrowserSyncReminder":
      return dismissBrowserSyncReminder(
        getBrowserSyncApis(await getDistributionInfo()),
        message.mode
      );
    case "purgeBrowserSyncData": {
      const status = await purgeBrowserSyncData(getBrowserSyncApis(await getDistributionInfo()));
      await updateBrowserSyncAlarm(status);
      return status;
    }
    case "refreshPortalTokens":
      return refreshPortalTokensFromOpenTabs();
    case "getPortalRecoveryStatus":
      return getPortalRecoveryStatus(getPortalRecoveryApis(), Date.now(), await getTokenStatus());
    case "focusPortalRecoveryTabs":
      return focusPortalRecoveryTabs(getPortalRecoveryApis(), Date.now(), await getTokenStatus());
    case "openPortalRecoveryTabs":
      return openManagedPortalRecoveryTabs(message.targets);
    case "closePortalRecoveryTabs":
      return closeVerifiedRecoveryTabs(
        await getTokenStatus(),
        undefined,
        message.targets,
        message.expectedJourneyCreatedAt
      );
    case "clearToken":
      await clearTokens();
      return true;
    case "resetExtensionData":
      await resetAllExtensionData();
      return true;
    case "getActivationItems":
      return getActivationItems(message.targets);
    case "getActiveItems":
      return getActiveItems(message.targets);
    case "getActivationSnapshot":
      return getActivationSnapshot(message.targets, message.detail, message.refresh);
    case "enrichActivationPolicies":
      return message.refreshStartedAt
        ? readRefreshedPolicies(message.items, message.refreshStartedAt)
        : enrichActivationPolicies(message.items);
    case "refreshTrackedRequests":
      return runTrackedRequestMaintenance(message.requestIds, true);
    case "refreshApprovalStatus": {
      const report = captureDecisionTrace();
      traceItem(message.item, "approval", "started");
      const check = refreshApprovalStatus(message.item, message.requestId);
      void check.then(
        (result) => report(() => traceItem(message.item, "approval", result.status)),
        () => report(() => traceItem(message.item, "approval", "statusUnavailable"))
      );
      runBestEffort(check);
      return check;
    }
    case "clearTrackedRequests": {
      const store = await clearTrackedRequests();
      await clearTrackedRequestNotifications();
      await updateTrackedRequestBadge(store);
      await scheduleTrackedRequestMaintenance(store, await loadSettings());
      return store;
    }
    case "restoreTrackedRequests": {
      const store = await mutateTrackedRequests((current) => mergeRestoredTrackedRequests(current, message.store));
      const settings = await loadSettings();
      await Promise.all([
        updateTrackedRequestBadge(store),
        scheduleTrackedRequestMaintenance(store, settings)
      ]);
      return store;
    }
    case "restoreSettingsBackup": {
      const restored = await runWithSettingsMutationLock(() => runWithTrackedRequestMutationLock(async () => {
        const snapshot = await loadSettingsSnapshot();
        const settings = mergeSettings(message.settings);
        const store = mergeRestoredTrackedRequests(await loadTrackedRequests(), message.store);
        await chrome.storage.local.set({
          [SETTINGS_KEY]: settings,
          [SETTINGS_REVISION_KEY]: snapshot.revision + 1,
          [REQUEST_TRACKING_KEY]: store
        });
        return { settings, trackedRequests: store };
      }));
      await Promise.all([
        updateTrackedRequestBadge(restored.trackedRequests),
        scheduleTrackedRequestMaintenance(restored.trackedRequests, restored.settings)
      ]);
      return restored;
    }
    case "startRequestOperation":
      return new Promise<{ operationId: string }>((resolve, reject) => {
        let accepted = false;
        void handleMessage(message.request, sender, (operationId) => {
          accepted = true;
          resolve({ operationId });
        }).then((result) => {
          if (!accepted) reject(new Error(result && typeof result === "object" && "message" in result && typeof result.message === "string"
            ? sanitizeErrorMessage(result.message) : "The request could not be started. Check Activity for an existing request."));
        }, (error) => { if (!accepted) reject(error); });
      });
    case "extendTrackedRequest":
      return extendTrackedRequest(message.requestId, onRequestAccepted);
    case "getRequestOperations":
      return loadRequestOperationsForPopup();
    case "dismissRequestOperations":
      await dismissRequestOperations(message.operationIds);
      return true;
    case "capturePortalTokens":
      return capturePortalTokens(message.tokens, message.source, sender);
    case "activateItems":
      return runDurableRequestOperation(
        {
          id: message.operationId,
          action: "activate",
          itemIds: message.items.map((item) => item.id),
          targets: uniqueAccessTargets(message.items.map((item) => item.type)),
          tenantId: getSharedTenantId(message.items),
          items: createRequestOperationItems(message.items),
          startedAt: Date.now(),
          durationHours: message.durationHours,
          justification: message.justification,
          ticketInfo: message.ticketInfo,
          bundleName: message.bundleName,
          resumePayload: { items: message.items, durationHours: message.durationHours, justification: message.justification, ticketInfo: message.ticketInfo, bundleName: message.bundleName }
        },
        () => activateItemsWithPortalRecovery(
          message.items,
          message.durationHours,
          message.justification,
          message.ticketInfo || {},
          message.bundleName,
          { operationId: message.operationId }
        ),
        message.items,
        onRequestAccepted
      );
    case "acceptDeactivationRetry":
      if (!chrome.alarms?.create) throw new Error("Background alarms are unavailable in this browser.");
      await acceptDeactivationRetry(message.retryId);
      try { await scheduleDeactivationRetryAlarm(); } catch (error) {
        await cancelDeactivationRetry(message.retryId);
        throw error;
      }
      return true;
    case "cancelDeactivationRetry":
      await cancelDeactivationRetry(message.retryId);
      await scheduleDeactivationRetryAlarm();
      return true;
    case "deactivateItems":
      return runDurableRequestOperation(
        {
          id: message.operationId,
          action: "deactivate",
          itemIds: message.items.map((item) => item.id),
          targets: uniqueAccessTargets(message.items.map((item) => item.type)),
          tenantId: getSharedTenantId(message.items),
          items: createRequestOperationItems(message.items),
          startedAt: Date.now(),
          justification: message.justification,
          ticketInfo: message.ticketInfo,
          resumePayload: { items: message.items, justification: message.justification, ticketInfo: message.ticketInfo }
        },
        () => deactivateItemsWithPortalRecovery(
          message.items,
          message.justification || "",
          message.ticketInfo || {},
          { operationId: message.operationId }
        ),
        message.items,
        onRequestAccepted
      );
    default:
      throw new Error("Unsupported QuickPIM++ message");
  }
}

async function resetAllExtensionData(): Promise<void> {
  if (extensionResetInProgress) {
    throw new Error("QuickPIM++ data reset is already in progress.");
  }
  extensionResetInProgress = true;
  let resetCompleted = false;
  try {
    await resetExtensionData({
      resetTroubleshooting,
      loadRequestOperations,
      hasInFlightTasks: () => Boolean(
        bestEffortTasks.size
        || sourceReads.size
        || policyReads.size
        || requestOperationTasks.size
        || requestRecoveryChecks.size
        || requestExtensionTasks.size
        || deactivationRetryTask
        || portalTokenRefreshInFlight
        || requestTrackingMaintenanceInFlight
        || requestTrackingMaintenanceFollowUp
        || backgroundPreRefreshInFlight
        || portalRecoveryVerificationInFlight
        || browserSyncInFlight
        || browserSyncFollowUp
      ),
      closePortalRecoveryTabs: () => closePortalRecoveryTabsForTargets(
        ["directoryRole", "pimGroup", "azureRole"],
        getPortalRecoveryApis()
      ),
      clearNotifications: async () => {
        if (!chrome.notifications?.getAll) return;
        const notifications = await new Promise<object>((resolve) => chrome.notifications.getAll(resolve));
        await Promise.all(Object.keys(notifications).map((notificationId) => new Promise<void>((resolve) => {
          chrome.notifications.clear(notificationId, () => resolve());
        })));
      },
      removeNotificationPermission: () => chrome.permissions?.remove
        ? chrome.permissions.remove({ permissions: ["notifications"] })
        : Promise.resolve(false),
      purgeSyncedData: async () => purgeBrowserSyncData(getBrowserSyncApis(await getDistributionInfo())),
      local: chrome.storage.local,
      session: chrome.storage.session,
      clearAlarms: () => chrome.alarms?.clearAll ? chrome.alarms.clearAll() : Promise.resolve(false),
      clearActionBadge: () => chrome.action?.setBadgeText ? chrome.action.setBadgeText({ text: "" }) : Promise.resolve()
    });
    // Recreate only default runtime services after the destructive clear. The
    // browser-sync purge marker keeps sync paused, while background refresh and
    // request-tracking alarms return to their default state without requiring a
    // browser restart.
    await initializeEnabledBackgroundServices().catch(() => undefined);
    resetCompleted = true;
  } finally {
    // Storage events generated by the reset may be delivered after clear()
    // resolves. Ignore that short tail so default services cannot recreate
    // alarms or synced state immediately after an explicit purge.
    if (resetCompleted) suppressBackgroundStorageEventsUntil = Date.now() + 2_000;
    extensionResetInProgress = false;
  }
}

async function loadRequestOperationsForPopup(): Promise<RequestOperationRecord[]> {
  const operations = await loadRequestOperations();
  const orphaned = operations.filter((operation) =>
    (operation.state === "running" || operation.state === "uncertain") && !requestOperationTasks.has(operation.id)
  );
  if (!orphaned.length) {
    return operations;
  }

  runBestEffort(Promise.allSettled(orphaned.map((operation) => reconcileOrphanedRequestOperation(operation))));
  return loadRequestOperations();
}

// Startup, credential capture and popup reads can all observe the same orphan.
// Coalesce overlapping checks but always recheck after a credential change.
// A stale pre-send snapshot must never displace a live task or replay its write.
async function reconcileOrphanedRequestOperation({ id }: RequestOperationRecord): Promise<void> {
  if (requestOperationTasks.has(id)) return;
  const pending = requestRecoveryChecks.get(id);
  if (pending) {
    pending.repeat = true;
    return pending.task;
  }
  const check = { repeat: false, task: Promise.resolve() };
  requestRecoveryChecks.set(id, check);
  check.task = (async () => {
    try {
      do {
        check.repeat = false;
        const current = (await loadRequestOperations()).find((record) => record.id === id);
        if (!current || (current.state !== "running" && current.state !== "uncertain") || requestOperationTasks.has(id)) return;
        await recoverSavedRequestOperation(current);
      } while (check.repeat && !requestOperationTasks.has(id));
    } finally {
      requestRecoveryChecks.delete(id);
    }
  })();
  return check.task;
}

async function recoverSavedRequestOperation(operation: RequestOperationRecord): Promise<void> {
  const resumable = operation.resumePayload && (operation.state === "running" || operation.state === "uncertain")
    && Date.now() - operation.startedAt < 15 * 60_000
    && operation.items?.some((item) => item.state === "prepared");
  if (resumable) {
    const payload = operation.resumePayload!;
    const unsent = payload.items.filter((item) => operation.items?.some((entry) => entry.state === "prepared" && activationItemIdentitiesMatch(entry.itemId, item.id)));
    const tokens = await getStoredTokens();
    const ready = unsent.every((item) => {
      try {
        const kind = item.type === "azureRole" ? "azureManagement" : "graph";
        const token = getTokenForActivation(tokens, item, kind);
        if (!token) return false;
        assertRequestTokenReady(item, token, kind, operation.action === "activate" ? "activation" : "deactivation");
        assertTokenCanActivate(item, token, kind, "request recovery");
        return true;
      } catch { return false; }
    });
    if (!ready) {
      if (!operation.waitingForAccess) await setRequestOperationAccessWait(operation.id, true);
      await chrome.alarms?.create("quickpim-request-recovery", { delayInMinutes: 1 });
      return;
    }
    if (operation.waitingForAccess) await setRequestOperationAccessWait(operation.id, false);
    if (requestOperationTasks.has(operation.id)) return;
    // Register synchronously before awaiting source metadata; concurrent readers
    // must not reconcile a resuming operation as an abandoned write.
    const task = runWithServiceWorkerKeepAlive(async () => {
      if (operation.kind === "extension") {
        const store = await loadTrackedRequests();
        const source = store.requests.find((request) => request.requestId === operation.sourceRequestId);
        if (!source || !unsent[0]) throw new Error("The original activation is unavailable. No extension was sent.");
        await verifyLiveTrackedExtensionSource(source, unsent[0]);
      }
      const response = operation.action === "activate"
        ? await activateItems(unsent, payload.durationHours!, payload.justification || "", payload.ticketInfo || {}, payload.bundleName, { operationId: operation.id, startDateTime: operation.scheduledStartAt, continuationOfRequestId: operation.sourceRequestId, revalidatePolicy: true })
        : await deactivateItems(unsent, payload.justification || "", payload.ticketInfo || {}, { operationId: operation.id });
      const previous = (operation.items || []).filter((item) => item.state !== "prepared").map((item): ActivationResult => item.result || {
        itemId: item.itemId, itemName: item.itemName, success: Boolean(item.requestId),
        ...(item.requestId ? { requestId: item.requestId, requestStatus: "submitted" as const } : { outcomeUnknown: true, error: "The previous submission outcome is unknown. Check Microsoft PIM before retrying." })
      });
      const results = [...previous, ...response.results];
      const combined = { success: results.every((item) => item.success), results, errors: results.filter((item) => !item.success) };
      await completeRequestOperation(operation.id, combined);
      await invalidateActiveCacheTargets(operation.targets).catch(() => undefined);
      await mutateSettings((settings) => recordOperationActivity(settings, {
        operationId: operation.id, action: operation.action, items: payload.items, response: combined,
        requestedAt: new Date(operation.startedAt).toISOString(), completedAt: new Date().toISOString(),
        durationHours: operation.durationHours, justification: operation.justification, bundleName: operation.bundleName
      })).catch(() => undefined);
      if (operation.kind === "extension" && operation.sourceRequestId && combined.results[0]?.requestId) {
        const store = await loadTrackedRequests();
        const source = store.requests.find((request) => request.requestId === operation.sourceRequestId);
        if (source) await patchTrackedExtensionSource(source.id, { extensionAttemptState: "queued", extensionRequestId: combined.results[0].requestId, extensionLastError: undefined });
      }
      return combined;
    });
    requestOperationTasks.set(operation.id, { fingerprint: getRequestOperationFingerprint(operation), task });
    void task.catch(async (error) => {
      const latest = (await loadRequestOperations()).find((record) => record.id === operation.id);
      await failRequestOperation(operation.id, sanitizeErrorMessage(error), { uncertain: requestOperationMayHaveWritten(latest) });
    }).finally(() => requestOperationTasks.delete(operation.id)).catch(() => undefined);
    return;
  }
  await retryPendingTrackedRequests(operation);
  const refreshedOperation = (await loadRequestOperations()).find((candidate) => candidate.id === operation.id) || operation;
  const store = await loadTrackedRequests().catch(() => undefined);
  const matching = (store?.requests || []).filter((request) => trackedRequestMatchesOperation(request, refreshedOperation));
  const operationItems = refreshedOperation.items?.length
    ? refreshedOperation.items
    : createRequestOperationItems(refreshedOperation.itemIds.map((itemId) => ({
        id: itemId,
        type: inferOperationItemType(itemId),
        sourceName: itemId,
        displayName: itemId,
        principalId: "unknown",
        scopeLabel: "Unknown scope",
        status: refreshedOperation.action === "activate" ? "eligible" as const : "active" as const,
        ...(refreshedOperation.tenantId ? { tenantId: refreshedOperation.tenantId } : {}),
        ...(inferOperationItemType(itemId) === "directoryRole"
          ? { roleDefinitionId: "unknown", directoryScopeId: "/" }
          : inferOperationItemType(itemId) === "pimGroup"
            ? { groupId: "unknown", accessId: "member" as const }
            : { roleDefinitionId: "unknown", scope: "/" })
      } as ActivationItem)), refreshedOperation.startedAt);
  const results: ActivationResult[] = operationItems.map((operationItem) => {
    const itemId = operationItem.itemId;
    const tracked = matching
      .filter((request) => activationItemIdentitiesMatch(itemId, request.itemId))
      .sort((left, right) => right.requestedAt.localeCompare(left.requestedAt))[0];
    if (tracked) return buildTrackedReconciliationResult(itemId, tracked);
    if (operationItem.result) return operationItem.result;
    if ((operationItem.state === "accepted" || operationItem.state === "tracking") && operationItem.requestId) {
      return {
        itemId,
        itemName: operationItem.itemName,
        success: true,
        requestId: operationItem.requestId,
        requestStatus: "submitted",
        trackingUnavailable: true
      };
    }
    const outcomeUnknown = operationItem.state === "sending" || operationItem.state === "uncertain";
    return {
      itemId,
      itemName: operationItem.itemName,
      success: false,
      error: outcomeUnknown
        ? "QuickPIM++ restarted while Microsoft may have been processing this item. Check Microsoft PIM before retrying to avoid a duplicate request."
        : refreshedOperation.resumePayload && Date.now() - refreshedOperation.startedAt >= 15 * 60_000
          ? "This unsent request's 15-minute recovery window expired. It was not sent; start a new request if still needed."
          : "QuickPIM++ restarted before this item was sent. It is safe to start a new request.",
      ...(outcomeUnknown ? { outcomeUnknown: true } : {})
    };
  });
  const errors = results.filter((result) => !result.success);
  await completeRequestOperation(refreshedOperation.id, {
    success: errors.length === 0,
    results,
    errors,
    ...(refreshedOperation.sourceInstallationId ? { sourceInstallationId: refreshedOperation.sourceInstallationId } : {}),
    ...(refreshedOperation.sourceDeviceName ? { sourceDeviceName: refreshedOperation.sourceDeviceName } : {})
  });
}

async function reconcilePendingRequestOperations(): Promise<void> {
  const operations = await loadRequestOperations();
  const orphaned = operations.filter((operation) =>
    (operation.state === "running" || operation.state === "uncertain") && !requestOperationTasks.has(operation.id)
  );
  await Promise.allSettled(orphaned.map(async (operation) => {
    try {
      await reconcileOrphanedRequestOperation(operation);
    } catch (error) {
      await failRequestOperation(
        operation.id,
        `Request recovery could not finish: ${sanitizeErrorMessage(error)}`,
        { uncertain: true }
      ).catch(() => undefined);
    }
  }));
}

async function retryPendingTrackedRequests(operation: RequestOperationRecord): Promise<void> {
  const pendingItems = (operation.items || []).filter((item) => item.pendingTrackedRequest);
  if (!pendingItems.length) return;
  const requests = pendingItems.flatMap((item) => item.pendingTrackedRequest ? [item.pendingTrackedRequest] : []);
  if (!await persistTrackedSubmissionsBestEffort(requests)) return;
  await Promise.allSettled(pendingItems.map((item) => updateRequestOperationItem(operation.id, item.itemId, {
    state: "tracking",
    itemName: item.itemName,
    itemType: item.itemType,
    ...(item.tenantId ? { tenantId: item.tenantId } : {}),
    ...(item.requestId ? { requestId: item.requestId } : {}),
    trackedRequestId: item.pendingTrackedRequest?.id,
    pendingTrackedRequest: undefined
  })));
}

function buildTrackedReconciliationResult(itemId: string, request: TrackedPimRequest): ActivationResult {
  const requestStatus = getEffectiveTrackedRequestStatus(request);
  if (requestStatus === "denied" || requestStatus === "failed" || requestStatus === "canceled" || requestStatus === "expired") {
    return {
      itemId,
      itemName: request.itemName,
      success: false,
      requestId: request.requestId,
      requestStatus,
      error: request.lastError || `Microsoft marked this request as ${requestStatus}.`
    };
  }
  if (requestStatus === "unknown" || requestStatus === "statusUnavailable") {
    return {
      itemId,
      itemName: request.itemName,
      success: false,
      requestId: request.requestId,
      requestStatus,
      error: request.lastError || "Microsoft returned an unrecognized or unavailable request status.",
      outcomeUnknown: true
    };
  }
  return {
    itemId,
    itemName: request.itemName,
    success: true,
    requestId: request.requestId,
    requestStatus
  };
}

function inferOperationItemType(itemId: string): ActivationItem["type"] {
  const normalized = normalizeActivationItemId(itemId).replace(/^tenant:[^:]+:/u, "");
  if (normalized.startsWith("pimGroup:")) return "pimGroup";
  if (normalized.startsWith("azureRole:")) return "azureRole";
  return "directoryRole";
}

async function runDurableRequestOperation(
  operation: Pick<RequestOperationRecord, "id" | "action" | "itemIds" | "targets" | "startedAt"> &
    Partial<Pick<RequestOperationRecord, "tenantId" | "principalId" | "items" | "durationHours" | "justification" | "ticketInfo" | "bundleName" | "sourceInstallationId" | "sourceDeviceName" | "kind" | "scheduledStartAt" | "sourceRequestId" | "resumePayload">>,
  execute: () => Promise<ActivationResponse>,
  activityItems: ActivationItem[],
  onAccepted?: (id: string) => void
): Promise<ActivationResponse> {
  const source = await getBrowserSyncInstallationIdentity(
    getBrowserSyncApis(await getDistributionInfo())
  ).catch(() => undefined);
  const operationTenantId = operation.tenantId
    || getSharedTenantId(activityItems)
    || await getTenantIdForOperationTargets(operation.targets);
  const operationPrincipalId = operation.principalId || getSharedPrincipalId(activityItems);
  const sourcedOperation = {
    ...operation,
    ...(operationTenantId ? { tenantId: operationTenantId } : {}),
    ...(operationPrincipalId ? { principalId: operationPrincipalId } : {}),
    ...(operation.items?.length ? {} : { items: createRequestOperationItems(activityItems) }),
    ...(source ? {
      sourceInstallationId: source.installationId,
      sourceDeviceName: source.deviceName
    } : {})
  };
  const fingerprint = getRequestOperationFingerprint(sourcedOperation);
  const existingOperation = requestOperationTasks.get(operation.id);
  if (existingOperation) {
    if (existingOperation.fingerprint !== fingerprint) {
      throw new Error("This request operation ID is already being used for different role work.");
    }
    const saved = (await loadRequestOperations()).find((operation) => operation.id === sourcedOperation.id);
    if (saved) onAccepted?.(saved.id);
    return existingOperation.task;
  }

  const task = runWithServiceWorkerKeepAlive(async () => {
    const stored = (await loadRequestOperations()).find((item) => item.id === operation.id);
    if (stored && getRequestOperationFingerprint(stored) !== fingerprint) {
      throw new Error("This request operation ID was already used for different role work.");
    }
    if (stored?.state === "complete" && stored.response) {
      onAccepted?.(stored.id);
      return stored.response;
    }
    if (stored?.state === "error") {
      const definitelyUnsent = stored.items?.every((item) => item.state === "prepared") === true;
      if (!definitelyUnsent) {
        throw new Error(stored.error || "The previous QuickPIM++ request failed.");
      }
      await dismissRequestOperations([stored.id]);
    }
    if (stored?.state === "running" || stored?.state === "uncertain") {
      await reconcileOrphanedRequestOperation(stored);
      const reconciled = (await loadRequestOperations()).find((item) => item.id === operation.id);
      if (reconciled?.state === "complete" && reconciled.response) return reconciled.response;
      if (reconciled?.response) return reconciled.response;
      throw new Error(reconciled?.error || "The previous QuickPIM++ request outcome is unknown. Check Microsoft PIM before retrying.");
    }

    const claimed = await beginRequestOperation(sourcedOperation);
    if (!claimed) {
      const claimedOperation = (await loadRequestOperations()).find((item) => item.id === operation.id);
      if (claimedOperation?.state === "complete" && claimedOperation.response) return claimedOperation.response;
      if (claimedOperation?.state === "error") throw new Error(claimedOperation.error || "The previous QuickPIM++ request failed.");
      if (claimedOperation) {
        await reconcileOrphanedRequestOperation(claimedOperation);
        const reconciled = (await loadRequestOperations()).find((item) => item.id === operation.id);
        if (reconciled?.response) return reconciled.response;
      }
      throw new Error("The existing QuickPIM++ request is still being reconciled. Check Microsoft PIM before retrying.");
    }
    onAccepted?.(operation.id);
    // A submitted form is distinct from a new draft. Clean only a matching old
    // draft, including when the originating popup disappeared before the ACK.
    await clearSubmittedPopupDraft(sourcedOperation).catch(() => undefined);
    const heartbeat = setInterval(() => {
      void touchRequestOperation(operation.id).catch(() => undefined);
    }, 60_000);
    let result: ActivationResponse;
    try {
      result = await execute();
    } catch (error) {
      const detail = sanitizeErrorMessage(error);
      const latestOperation = (await loadRequestOperations()).find((item) => item.id === operation.id);
      const outcomeUnknown = requestOperationMayHaveWritten(latestOperation);
      const failedResults = activityItems.map((item) => ({
        itemId: item.id,
        itemName: item.displayName,
        success: false as const,
        error: detail
      }));
      const failedResponse: ActivationResponse = {
        success: false,
        results: failedResults,
        errors: failedResults,
        ...(source?.installationId ? { sourceInstallationId: source.installationId } : {}),
        ...(source?.deviceName ? { sourceDeviceName: source.deviceName } : {})
      };
      await failRequestOperation(operation.id, detail, { uncertain: outcomeUnknown }).catch(() => undefined);
      await mutateSettings((settings) => recordOperationActivity(
        operation.justification?.trim() ? addRecentJustification(settings, operation.justification) : settings,
        {
          operationId: operation.id,
          action: operation.action,
          items: activityItems,
          response: failedResponse,
          requestedAt: new Date(operation.startedAt).toISOString(),
          completedAt: new Date().toISOString(),
          durationHours: operation.durationHours,
          justification: operation.justification,
          bundleName: operation.bundleName,
          source
        }
      )).catch(() => undefined);
      throw error;
    } finally {
      clearInterval(heartbeat);
    }

    if (source) await annotateTrackedRequestSources(operation.id, result, source).catch(() => undefined);
    const response: ActivationResponse = {
      ...result,
      ...(source?.installationId ? { sourceInstallationId: source.installationId } : {}),
      ...(source?.deviceName ? { sourceDeviceName: source.deviceName } : {})
    };
    await completeRequestOperation(operation.id, response);
    await invalidateActiveCacheTargets(operation.targets).catch(() => undefined);
    await mutateSettings((settings) => recordOperationActivity(
      operation.justification?.trim() ? addRecentJustification(settings, operation.justification) : settings,
      {
      operationId: operation.id,
      action: operation.action,
      items: activityItems,
      response,
      requestedAt: new Date(operation.startedAt).toISOString(),
      completedAt: new Date().toISOString(),
      durationHours: operation.durationHours,
      justification: operation.justification,
      bundleName: operation.bundleName,
      source
      }
    )).catch(() => undefined);
    return response;
  });

  requestOperationTasks.set(operation.id, { fingerprint, task });
  void task.then(
    () => requestOperationTasks.delete(operation.id),
    () => requestOperationTasks.delete(operation.id)
  );
  return task;
}

function getSharedPrincipalId(items: ActivationItem[]): string | undefined {
  const principalIds = [...new Set(items.map((item) => item.principalId.trim().toLowerCase()).filter(Boolean))];
  return principalIds.length === 1 ? principalIds[0] : undefined;
}

async function annotateTrackedRequestSources(
  operationId: string,
  response: ActivationResponse,
  source: { installationId: string; deviceName: string }
): Promise<void> {
  const requestIds = new Set(
    response.results.flatMap((result) => result.success && result.requestId ? [result.requestId] : [])
  );
  if (!requestIds.size) return;
  await mutateTrackedRequests((current) => ({
    ...current,
    requests: current.requests.map((request) => request.operationId === operationId && requestIds.has(request.requestId)
      ? {
          ...request,
          sourceInstallationId: source.installationId,
          sourceDeviceName: source.deviceName
        }
      : request)
  }));
}

async function activateItemsWithPortalRecovery(
  items: ActivationItem[],
  durationHours: number,
  justification: string,
  ticketInfo: TicketInfo,
  bundleName?: string,
  options: ActivationSubmissionOptions = {}
): Promise<ActivationResponse> {
  return executeWithPortalAccessRecovery(
    items,
    "activation",
    (retryItems) => activateItems(retryItems, durationHours, justification, ticketInfo, bundleName, options)
  );
}

async function deactivateItemsWithPortalRecovery(
  items: ActivationItem[],
  justification: string,
  ticketInfo: TicketInfo,
  options: ActivationSubmissionOptions = {}
): Promise<ActivationResponse> {
  return executeWithPortalAccessRecovery(
    items,
    "deactivation",
    (retryItems) => deactivateItems(retryItems, justification, ticketInfo, options)
  );
}

async function initializeDeactivationRetries(): Promise<void> {
  deactivationRetryInitialization ||= recoverInterruptedDeactivationRetries();
  await deactivationRetryInitialization;
  await scheduleDeactivationRetryAlarm();
}

async function scheduleDeactivationRetryAlarm(notBefore = 0): Promise<void> {
  // An older clear must not race a newly accepted retry's alarm creation.
  const update = deactivationRetryAlarmUpdates.catch(() => undefined).then(async () => {
    if (!chrome.alarms) return;
    const queued = (await loadDeactivationRetries()).filter((entry) => entry.state === "queued");
    if (!queued.length) {
      await chrome.alarms.clear(DEACTIVATION_RETRY_ALARM);
      return;
    }
    await chrome.alarms.create(DEACTIVATION_RETRY_ALARM, {
      when: Math.max(Date.now() + 100, notBefore, Math.min(...queued.map((entry) => entry.retryAt)))
    });
  });
  deactivationRetryAlarmUpdates = update;
  await update;
}

async function runDeactivationRetryMaintenance(): Promise<void> {
  if (deactivationRetryTask) return deactivationRetryTask;
  const task = runWithServiceWorkerKeepAlive(async () => {
    await initializeDeactivationRetries();
    await runDueDeactivationRetries({
      readActiveItems: async (entry) => {
        const settings = await loadSettings();
        if (!settings.preferences.enabledFeatures.includes(entry.item.type)) {
          throw new Error("This role source was disabled. No automatic disable request was sent.");
        }
        const tokens = await getStoredTokens();
        const kind = entry.item.type === "azureRole" ? "azureManagement" : "graph";
        const token = getTokenForActivation(tokens, entry.item, kind);
        if (!token) throw new Error("The original account needs Microsoft sign-in. Refresh access, then disable manually.");
        assertRequestTokenReady(entry.item, token, kind, "deactivation");
        const result = await getActiveItems([entry.item.type]);
        if (result.errors.length) throw new Error(result.errors.join(" "));
        return result.items;
      },
      submit: (entry: DeactivationRetry, current) => runDurableRequestOperation({
        id: `deactivation-retry-${entry.id}`,
        action: "deactivate",
        itemIds: [current.id], targets: [current.type],
        tenantId: current.tenantId, principalId: current.principalId,
        items: createRequestOperationItems([current]),
        startedAt: Date.now(), justification: entry.justification, ticketInfo: entry.ticketInfo
      }, () => deactivateItems([current], entry.justification, entry.ticketInfo, {
        operationId: `deactivation-retry-${entry.id}`, suppressDeactivationRetryOffer: true
      }), [current])
    });
  });
  deactivationRetryTask = task;
  let notBefore = 0;
  try { await task; } catch (error) {
    // A local storage failure before claiming must not create a hot alarm loop.
    notBefore = Date.now() + 60_000;
    throw error;
  } finally {
    deactivationRetryTask = undefined;
    await scheduleDeactivationRetryAlarm(notBefore);
  }
}

async function extendTrackedRequest(requestId: string, onAccepted?: (id: string) => void): Promise<TrackedRequestExtensionResult> {
  const existing = requestExtensionTasks.get(requestId);
  if (existing) {
    return existing;
  }
  const task = runWithServiceWorkerKeepAlive(() => performTrackedRequestExtension(requestId, onAccepted)).finally(() => {
    requestExtensionTasks.delete(requestId);
  });
  requestExtensionTasks.set(requestId, task);
  return task;
}

async function performTrackedRequestExtension(requestId: string, onAccepted?: (id: string) => void): Promise<TrackedRequestExtensionResult> {
  const [initialStore, settings] = await Promise.all([loadTrackedRequests(), loadSettings()]);
  const { requests } = reconcileTrackedExtensionSources(initialStore);
  const exactSource = requests.find((request) => request.id === requestId);
  const legacyCandidates = exactSource ? [] : requests.filter((request) => request.requestId === requestId);
  const source = exactSource || (legacyCandidates.length === 1 ? legacyCandidates[0] : undefined);
  if (!source) {
    return extensionFailure(requestId, "The tracked activation is no longer available. Refresh Activity before trying again.");
  }

  const continuation = requests.find((request) =>
    trackedRequestIsContinuationOf(request, source)
    && !isTerminalExtensionRequestStatus(getEffectiveTrackedRequestStatus(request))
  );
  if (continuation) {
    const continuationStatus = getEffectiveTrackedRequestStatus(continuation);
    if (continuationStatus === "unknown" || continuationStatus === "statusUnavailable") {
      return extensionFailure(
        source.requestId,
        "An extension request already exists, but Microsoft has not exposed its current status. Check Microsoft PIM before retrying."
      );
    }
    return extensionSuccess(
      source,
      continuation.requestId,
      continuation.durationHours || settings.preferences.defaultExtensionDurationHours,
      continuationStatus,
      continuation.activeFrom,
      continuation.activeUntil
    );
  }

  let plan;
  try {
    plan = buildTrackedRequestExtensionPlan(
      source,
      settings.preferences.defaultExtensionDurationHours
    );
  } catch (error) {
    return extensionFailure(source.requestId, sanitizeErrorMessage(error));
  }

  let writePrepared = false;
  let operationId: string | undefined;

  try {
    operationId = `extension-${crypto.randomUUID()}`;
    const response = await runDurableRequestOperation({
      id: operationId, action: "activate", kind: "extension", sourceRequestId: source.requestId,
      scheduledStartAt: plan.startDateTime, itemIds: [plan.item.id], targets: [plan.item.type],
      tenantId: source.tenantId, principalId: source.principalId, startedAt: Date.now(),
      items: createRequestOperationItems([plan.item]), durationHours: plan.durationHours,
      justification: plan.justification, ticketInfo: plan.ticketInfo,
      resumePayload: { items: [plan.item], durationHours: plan.durationHours, justification: plan.justification, ticketInfo: plan.ticketInfo }
    }, async () => {
      // This read belongs to the durable operation: the popup may disappear
      // while it verifies that historical/imported expiry still describes a
      // live activation. Never turn stale history into a new future grant.
      await verifyLiveTrackedExtensionSource(source, plan.item);
      await patchTrackedExtensionSource(source.id, {
        extensionAttemptState: "submitting", extensionRequestedAt: new Date().toISOString(),
        extensionRequestId: undefined, extensionLastError: undefined
      });
      writePrepared = true;
      return activateItemsWithPortalRecovery(
      [plan.item],
      plan.durationHours,
      plan.justification,
      plan.ticketInfo,
      undefined,
      {
        startDateTime: plan.startDateTime,
        continuationOfRequestId: source.requestId,
        operationId
      }
    ); }, [plan.item], onAccepted);
    const result = response.results[0];
    if (!result?.success) {
      const detail = result?.error || "Microsoft did not accept the extension request.";
      const ambiguous = result?.outcomeUnknown === true;
      await patchTrackedExtensionSource(source.id, {
        extensionAttemptState: ambiguous ? "uncertain" : undefined,
        extensionRequestId: undefined,
        extensionLastError: detail
      });
      return extensionFailure(
        source.requestId,
        ambiguous
          ? `${detail} The result may be unknown; check Microsoft PIM before retrying.`
          : detail
      );
    }

    const extensionRequestId = requireTrackedRequestExtensionRequestId(result);
    const requestStatus = result.requestStatus || "submitted";

    await patchTrackedExtensionSource(source.id, {
      extensionAttemptState: "queued",
      extensionRequestId,
      extensionLastError: undefined
    });
    return extensionSuccess(
      source,
      extensionRequestId,
      plan.durationHours,
      requestStatus,
      plan.startDateTime,
      plan.endDateTime
    );
  } catch (error) {
    const detail = sanitizeErrorMessage(error);
    if (!writePrepared) return extensionFailure(source.requestId, detail);
    const latest = await loadRequestOperations().then((records) => records.find((record) => record.id === operationId)).catch(() => undefined);
    const uncertain = requestOperationMayHaveWritten(latest);
    await patchTrackedExtensionSource(source.id, {
      extensionAttemptState: uncertain ? "uncertain" : undefined,
      extensionRequestId: undefined,
      extensionLastError: detail
    });
    return extensionFailure(
      source.requestId,
      uncertain ? `${detail} The result may be unknown; check Microsoft PIM before retrying.` : detail
    );
  }
}

async function verifyLiveTrackedExtensionSource(source: TrackedPimRequest, item: ActivationItem): Promise<void> {
  const settings = await loadSettings();
  if (!settings.preferences.enabledFeatures.includes(source.itemType)) throw new Error("This role source is disabled. No extension was sent.");
  const tokens = await getStoredTokens();
  const kind = source.itemType === "azureRole" ? "azureManagement" : "graph";
  const token = getTokenForActivation(tokens, item, kind);
  if (!token) throw createPortalAccessRequiredError(item, kind, "activation");
  assertRequestTokenReady(item, token, kind, "activation");
  const active = await getActiveItems([source.itemType]);
  if (active.errors.length) throw new Error(active.errors.join(" "));
  verifyTrackedExtensionSource(source, active.items);
}

function extensionSuccess(
  source: TrackedPimRequest,
  requestId: string,
  durationHours: number,
  requestStatus: TrackedPimRequestStatus,
  scheduledStartAt?: string,
  scheduledEndAt?: string
): TrackedRequestExtensionResult {
  const copy = getTrackedRequestExtensionSubmissionCopy(source, durationHours, requestStatus);
  return {
    success: true,
    message: copy.message,
    sourceRequestId: source.requestId,
    requestId,
    requestStatus,
    requiresApproval: copy.requiresApproval,
    ...(scheduledStartAt ? { scheduledStartAt } : {}),
    ...(scheduledEndAt ? { scheduledEndAt } : {}),
    durationHours
  };
}

async function patchTrackedExtensionSource(
  requestId: string,
  patch: Partial<Pick<TrackedPimRequest, "extensionAttemptState" | "extensionRequestedAt" | "extensionRequestId" | "extensionLastError">>
): Promise<void> {
  await mutateTrackedRequests((store) => ({
    version: 1,
    requests: store.requests.map((request) => request.id === requestId ? { ...request, ...patch } : request)
  }));
}

function extensionFailure(sourceRequestId: string, message: string): TrackedRequestExtensionResult {
  return {
    success: false,
    sourceRequestId,
    message: sanitizeErrorMessage(message)
  };
}

function isTerminalExtensionRequestStatus(status: TrackedPimRequestStatus): boolean {
  return status === "denied" || status === "failed" || status === "canceled" || status === "expired";
}

async function executeWithPortalAccessRecovery(
  items: ActivationItem[],
  operation: "activation" | "deactivation",
  execute: (items: ActivationItem[]) => Promise<ActivationResponse>
): Promise<ActivationResponse> {
  const report = captureDecisionTrace();
  const initialResponse = await execute(items);
  const recoveryTargets = getAccessRecoveryTargets(initialResponse);
  if (!recoveryTargets.length) {
    return initialResponse;
  }

  const retryIds = new Set(
    initialResponse.errors
      .filter((result) => result.accessRecoveryTarget)
      .map((result) => result.itemId)
  );
  const retryItems = items.filter((item) => [...retryIds]
    .some((itemId) => activationItemIdentitiesMatch(itemId, getActivationItemIdentity(item))));
  if (!retryItems.length) {
    return initialResponse;
  }

  report(() => {
    for (const item of retryItems) traceItem(item, "recovery", "started");
  });
  const recovery = await recoverPortalAccessForRequest(
    recoveryTargets,
    getFreshAccessRecoveryTargets(initialResponse),
    getClaimsChallengeRecoveryTargets(initialResponse)
  );
  report(() => {
    for (const item of retryItems) traceItem(item, "recovery", recovery.ready ? "retry" : "failed");
  });
  if (!recovery.ready) {
    return replaceAccessRecoveryErrors(
      initialResponse,
      recovery.error || `Microsoft portal access required for ${operation} could not be refreshed automatically.`
    );
  }

  const retryResponse = await execute(retryItems);
  const successfulTargets = recoveryTargets.filter((target) => retryItems.some((item) =>
    item.type === target
    && retryResponse.results.some((result) => result.success
      && activationItemIdentitiesMatch(result.itemId, getActivationItemIdentity(item)))
  ));
  if (successfulTargets.length && recovery.journeyCreatedAt !== undefined) {
    await closePortalRecoveryTabsForTargets(
      successfulTargets,
      getPortalRecoveryApis(),
      recovery.journeyCreatedAt
    ).catch(() => undefined);
  }
  return mergeRetriedActivationResponse(initialResponse, retryResponse);
}

async function recoverPortalAccessForRequest(
  targets: AccessSetupTarget[],
  freshTokenTargets: AccessSetupTarget[] = [],
  claimsChallengeTargets: AccessSetupTarget[] = []
): Promise<{ ready: boolean; error?: string; journeyCreatedAt?: number }> {
  const initialTokenStatus = await getTokenStatus();
  const freshTokenBaselines = Object.fromEntries(
    freshTokenTargets.map((target) => [target, getPortalRecoveryTokenSignature(initialTokenStatus, target)])
  ) as Partial<Record<AccessSetupTarget, string>>;

  try {
    await refreshPortalTokensFromOpenTabs();
  } catch {
    // Dedicated background tabs remain available if passive tab scanning fails.
  }

  let tokenStatus = await getTokenStatus();
  let remainingTargets = getRequestMissingAccessTargets(targets, tokenStatus, freshTokenBaselines);
  if (!remainingTargets.length) {
    return {
      ready: true,
      journeyCreatedAt: await getPortalRecoveryJourneyCreatedAt(getPortalRecoveryApis())
    };
  }

  const managedFreshTargets = remainingTargets.filter((target) => freshTokenTargets.includes(target));
  if (managedFreshTargets.length) {
    try {
      const existingJourneyCreatedAt = await getPortalRecoveryJourneyCreatedAt(getPortalRecoveryApis());
      if (existingJourneyCreatedAt !== undefined) {
        await closePortalRecoveryTabsForTargets(
          managedFreshTargets,
          getPortalRecoveryApis(),
          existingJourneyCreatedAt
        );
      }
    } catch {
      // A stale managed-tab record must not block opening a fresh recovery page.
    }
  }
  const opened = await openManagedPortalRecoveryTabs(remainingTargets);
  if (!opened.managedCount) {
    return {
      ready: false,
      error: "QuickPIM++ could not open the Microsoft portal page needed for this request. Your selection and inputs remain saved."
    };
  }
  const journeyCreatedAt = await getPortalRecoveryJourneyCreatedAt(getPortalRecoveryApis());

  const deadline = Date.now() + REQUEST_PORTAL_RECOVERY_WAIT_TIMEOUT_MS;
  const recoveryStartedAt = Date.now();
  let passiveScanAt = 0;
  let focusAttempts = 0;
  while (Date.now() < deadline) {
    await delay(REQUEST_PORTAL_RECOVERY_POLL_INTERVAL_MS);
    if (Date.now() - passiveScanAt >= 3_000) {
      passiveScanAt = Date.now();
      try {
        tokenStatus = (await refreshPortalTokensFromOpenTabs()).tokenStatus;
      } catch {
        tokenStatus = await getTokenStatus();
      }
    } else {
      tokenStatus = await getTokenStatus();
    }
    remainingTargets = getRequestMissingAccessTargets(targets, tokenStatus, freshTokenBaselines);
    if (!remainingTargets.length) {
      return { ready: true, journeyCreatedAt };
    }
    const recoveryStatus = await getPortalRecoveryStatus(getPortalRecoveryApis(), Date.now(), tokenStatus);
    if (shouldFocusPortalRecovery({
      elapsedMs: Date.now() - recoveryStartedAt,
      interactionRequired: recoveryStatus.state === "interactionRequired",
      requiresFreshToken: remainingTargets.some((target) => claimsChallengeTargets.includes(target)),
      focusAttempts
    })) {
      focusAttempts += 1;
      const focusResult = await focusPortalRecoveryTabs(getPortalRecoveryApis(), Date.now(), tokenStatus);
      if (focusResult.focused) {
        focusAttempts = 2;
      }
    }
  }

  const recoveryStatus = await getPortalRecoveryStatus(getPortalRecoveryApis(), Date.now(), tokenStatus);
  const interactionRequired = recoveryStatus.state === "interactionRequired";
  return {
    ready: false,
    error: getPortalRecoveryFailureMessage({
      remainingTargets,
      claimsChallengeTargets,
      interactionRequired,
      targetLabel: accessTargetLabel
    })
  };
}

function getRequestMissingAccessTargets(
  targets: AccessSetupTarget[],
  tokenStatus: TokenStatus,
  freshTokenBaselines: Partial<Record<AccessSetupTarget, string>> = {}
): AccessSetupTarget[] {
  const now = Date.now();
  return targets.filter((target) => {
    if (!hasRequiredPortalToken(target, tokenStatus)) {
      return true;
    }
    const token = target === "azureRole"
      ? tokenStatus.azureManagement
      : tokenStatus.graphTargets?.[target] || tokenStatus.graph;
    const expiresAt = token.expiresAt ? Date.parse(token.expiresAt) : Number.NaN;
    if (Number.isFinite(expiresAt) && expiresAt <= now + MICROSOFT_API_WRITE_TOKEN_MIN_VALIDITY_MS) {
      return true;
    }
    const baseline = freshTokenBaselines[target];
    return baseline !== undefined && getPortalRecoveryTokenSignature(tokenStatus, target) === baseline;
  });
}

function uniqueAccessTargets(targets: AccessSetupTarget[]): AccessSetupTarget[] {
  const requested = new Set(targets);
  return (["directoryRole", "pimGroup", "azureRole"] as AccessSetupTarget[])
    .filter((target) => requested.has(target));
}

function getSharedTenantId(items: ActivationItem[]): string | undefined {
  const tenantIds = [...new Set(items
    .map((item) => item.tenantId?.trim().toLowerCase())
    .filter((tenantId): tenantId is string => Boolean(tenantId)))];
  return tenantIds.length === 1 ? tenantIds[0] : undefined;
}

async function getTenantIdForOperationTargets(targets: AccessSetupTarget[]): Promise<string | undefined> {
  const tokens = await getStoredTokens();
  const tenantIds = new Set<string>();
  for (const target of uniqueAccessTargets(targets)) {
    const token = target === "azureRole"
      ? tokens.azureManagementToken
      : getGraphTokenForTarget(tokens, target);
    const tenantId = token ? getTokenTenantId(token)?.trim().toLowerCase() : undefined;
    if (tenantId) tenantIds.add(tenantId);
  }
  return tenantIds.size === 1 ? [...tenantIds][0] : undefined;
}

function accessTargetLabel(target: AccessSetupTarget): string {
  return target === "directoryRole" ? "Entra role" : target === "pimGroup" ? "PIM group" : "Azure role";
}

function delay(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

function refreshPortalTokensFromOpenTabs(
  options: { scheduleVerification?: boolean } = {}
): Promise<PortalTokenRefreshResult> {
  if (portalTokenRefreshInFlight) {
    traceDecision({ operation: "portalScan", outcome: "joined" });
    return portalTokenRefreshInFlight;
  }

  const refresh = (async (): Promise<PortalTokenRefreshResult> => {
    const report = captureDecisionTrace();
    traceDecision({ operation: "portalScan", outcome: "started" });
    const scanResult = await scanOpenEntraTabs(chrome.tabs);
    report(() => traceDecision({
      operation: "portalScan", count: scanResult.tabsScanned, failed: scanResult.failedTabs,
      outcome: scanResult.captured.length ? "changed" : scanResult.failedTabs ? "failed" : "unchanged"
    }));
    await recordPortalTokenScanDiagnostic(scanResult).catch(() => undefined);
    const tokenStatus = await getTokenStatus();
    if (options.scheduleVerification !== false) {
      const journeyCreatedAt = await getPortalRecoveryJourneyCreatedAt(getPortalRecoveryApis());
      if (journeyCreatedAt !== undefined) {
        await schedulePortalRecoveryVerification();
      }
    }
    return {
      tokenStatus,
      ...scanResult
    };
  })();
  portalTokenRefreshInFlight = refresh.finally(() => {
    portalTokenRefreshInFlight = undefined;
  });
  return portalTokenRefreshInFlight;
}

async function captureToken(details: chrome.webRequest.WebRequestHeadersDetails): Promise<void> {
  const tokenKind = getAllowedTokenKindForUrl(details.url);
  if (!tokenKind) {
    return;
  }

  const portalSource = details.initiator;
  if (!isAllowedPortalTokenSource(portalSource)) {
    return;
  }

  const authHeader = details.requestHeaders?.find((header) => header.name.toLowerCase() === "authorization");
  const bearerMatch = authHeader?.value?.match(/^Bearer\s+(.+)$/i);
  if (!bearerMatch) {
    return;
  }

  const token = bearerMatch[1];
  const validation = validateCapturedToken(token, tokenKind);
  if (!validation.ok) {
    return;
  }

  const allowIdentityChange = await shouldAllowCapturedTokenIdentityChange(details.tabId, chrome.tabs)
    || await isPortalRecoveryManagedTabId(details.tabId, getPortalRecoveryApis());
  const stored = await storeCapturedToken(
    tokenKind,
    token,
    "Microsoft Entra portal request",
    Date.now(),
    { allowIdentityChange }
  );
  if (stored) {
    await schedulePortalRecoveryVerification();
  }
}

async function capturePortalTokens(
  tokens: string[],
  _source: string | undefined,
  sender: chrome.runtime.MessageSender
): Promise<{ captured: TokenKind[] }> {
  const sourceUrl = sender.url || sender.tab?.url || sender.origin;
  if (!isAllowedPortalTokenSource(sourceUrl)) {
    throw new Error("Portal token capture is only allowed from Microsoft Entra pages.");
  }
  const [storedTokens, settings] = await Promise.all([getStoredTokens(), loadSettings()]);
  const candidates = selectPortalTokenCandidates(tokens, {
    requiredTargets: getEnabledRoleFeatures(settings),
    preferredIdentity: sender.tab?.active === true
      ? undefined
      : getFirstValidStoredTokenIdentity(storedTokens)
  });
  const captured = new Set<TokenKind>();
  for (const candidate of candidates) {
    const stored = await storeCapturedToken(
      candidate.tokenKind,
      candidate.token,
      "Microsoft Entra portal storage",
      Date.now(),
      { allowIdentityChange: sender.tab?.active === true }
    );
    if (stored) {
      captured.add(candidate.tokenKind);
    }
  }
  if (captured.size) {
    await schedulePortalRecoveryVerification();
  }
  return { captured: [...captured] };
}

function getFirstValidStoredTokenIdentity(tokens: StoredTokens, now = Date.now()): string | undefined {
  const candidates: Array<[string | undefined, TokenKind]> = [
    [tokens.graphToken, "graph"],
    [tokens.graphDirectoryRoleToken, "graph"],
    [tokens.graphPimGroupToken, "graph"],
    [tokens.azureManagementToken, "azureManagement"]
  ];
  for (const [token, tokenKind] of candidates) {
    if (!token) continue;
    const validation = validateCapturedToken(token, tokenKind, now);
    if (!validation.ok) continue;
    const identity = getTokenIdentity(validation.decoded);
    if (identity) return identity;
  }
  return undefined;
}

function getPortalRecoveryApis(): PortalRecoveryApis {
  return {
    tabs: chrome.tabs,
    tabGroups: chrome.tabGroups,
    // Recovery ownership is non-secret and must survive a browser restart.
    // Access tokens themselves remain exclusively in storage.session.
    storage: chrome.storage.local,
    sessionStorage: chrome.storage.session,
    windows: chrome.windows
  };
}

async function openManagedPortalRecoveryTabs(targets: AccessSetupTarget[]) {
  const apis = getPortalRecoveryApis();
  for (const target of targets) traceDecision({ operation: "recovery", outcome: "started", target });
  try {
    return await openPortalRecoveryTabsAndReconcile(targets, getTokenStatus, apis);
  } finally {
    // The manager persists each created tab before grouping. Schedule the
    // durable lifecycle from a finally block so a grouping/storage failure or
    // popup closure cannot strand a partially opened recovery journey.
    // Schedule unconditionally. If storage failed after a tab was created, the
    // verifier can still find its exact URL marker and close it as an orphan.
    // With no recovery journey these one-shot alarms simply reconcile to idle.
    await Promise.allSettled([
      schedulePortalRecoveryCleanup(),
      schedulePortalRecoveryVerification()
    ]);
  }
}

async function maintainPortalRecoveryCleanup(): Promise<void> {
  const apis = getPortalRecoveryApis();
  try {
    await Promise.all([
      closeExpiredPortalRecoveryTabs(apis),
      closeOrphanedPortalRecoveryTabs(apis)
    ]);
    const status = await getPortalRecoveryStatus(apis, Date.now(), await getTokenStatus());
    if (status.state === "idle") {
      await clearPortalRecoveryAlarms();
      return;
    }
    await schedulePortalRecoveryCleanup();
    if (status.state === "waiting") {
      await schedulePortalRecoveryVerification();
    }
  } catch {
    // A one-shot alarm is consumed before this handler runs. Leave another
    // durable attempt behind when tabs/storage are temporarily unavailable.
    await Promise.allSettled([
      schedulePortalRecoveryCleanup(PORTAL_RECOVERY_CLEANUP_RETRY_MS),
      schedulePortalRecoveryVerification(PORTAL_RECOVERY_VERIFY_RETRY_MS)
    ]);
  }
}

async function initializePortalRecoveryLifecycle(): Promise<void> {
  const apis = getPortalRecoveryApis();
  try {
    await closeExpiredPortalRecoveryTabs(apis);
    await closeOrphanedPortalRecoveryTabs(apis);

    const [settings, tokenStatus] = await Promise.all([loadSettings(), getTokenStatus()]);
    let status = await getPortalRecoveryStatus(apis, Date.now(), tokenStatus);
    if (status.state === "idle") {
      await clearPortalRecoveryAlarms();
      return;
    }

    const journeyCreatedAt = await getPortalRecoveryJourneyCreatedAt(apis);
    const enabledTargets = new Set(getEnabledRoleFeatures(settings));
    const disabledTargets = status.managedTargets.filter((target) => !enabledTargets.has(target));
    if (disabledTargets.length && journeyCreatedAt !== undefined) {
      await closePortalRecoveryTabsForTargets(disabledTargets, apis, journeyCreatedAt);
      status = await getPortalRecoveryStatus(apis, Date.now(), tokenStatus);
    }

    if (status.state === "idle") {
      await clearPortalRecoveryAlarms();
      return;
    }
    await Promise.all([
      schedulePortalRecoveryCleanup(),
      schedulePortalRecoveryVerification()
    ]);
  } catch {
    // Startup may race browser session restoration. Retry instead of letting a
    // transient tabs/storage failure strand a restored QuickPIM++ group.
    await Promise.allSettled([
      schedulePortalRecoveryCleanup(PORTAL_RECOVERY_CLEANUP_RETRY_MS),
      schedulePortalRecoveryVerification(PORTAL_RECOVERY_VERIFY_RETRY_MS)
    ]);
  }
}

async function closeVerifiedRecoveryTabs(
  tokenStatus: TokenStatus,
  cache?: Awaited<ReturnType<typeof loadDataCache>>,
  requestedTargets?: AccessSetupTarget[],
  expectedJourneyCreatedAt?: number
): Promise<AccessSetupTarget[]> {
  const report = captureDecisionTrace();
  const apis = getPortalRecoveryApis();
  const journeyCreatedAt = expectedJourneyCreatedAt
    ?? await getPortalRecoveryJourneyCreatedAt(apis);
  if (journeyCreatedAt === undefined) return [];

  const currentCache = cache || await loadDataCache();
  const targets = requestedTargets || (await getPortalRecoveryStatus(apis, Date.now(), tokenStatus)).managedTargets;
  const verifiedTargets = getApiVerifiedPortalRecoveryTargets({
    tokenStatus,
    cache: currentCache,
    targets,
    journeyCreatedAt
  });
  for (const target of targets) {
    report(() => traceDecision({ operation: "recovery", outcome: verifiedTargets.includes(target) ? "verified" : "waiting", target }));
  }
  if (!verifiedTargets.length) return [];
  return closePortalRecoveryTabsForTargets(verifiedTargets, apis, journeyCreatedAt);
}

async function runPortalRecoveryVerification(): Promise<void> {
  if (portalRecoveryVerificationInFlight) {
    portalRecoveryVerificationFollowUpRequested = true;
    return portalRecoveryVerificationInFlight;
  }

  clearPortalRecoveryVerificationTimer();

  const verification = (async () => {
    // Leave a durable retry behind before network work starts. If MV3 suspends
    // the worker mid-check, the recovery journey resumes without the popup.
    await schedulePortalRecoveryAlarm(
      PORTAL_RECOVERY_VERIFY_ALARM_NAME,
      PORTAL_RECOVERY_VERIFY_RETRY_MS
    );
    schedulePortalRecoveryVerificationTimer(PORTAL_RECOVERY_VERIFY_RETRY_MS);
    await performPortalRecoveryVerification();
  })();
  const trackedVerification = verification.finally(async () => {
    portalRecoveryVerificationInFlight = undefined;
    if (portalRecoveryVerificationFollowUpRequested) {
      portalRecoveryVerificationFollowUpRequested = false;
      await schedulePortalRecoveryVerification();
    }
  });
  portalRecoveryVerificationInFlight = trackedVerification;
  return trackedVerification;
}

async function performPortalRecoveryVerification(): Promise<void> {
  const report = captureDecisionTrace();
  const apis = getPortalRecoveryApis();
  let journeyCreatedAt = await getPortalRecoveryJourneyCreatedAt(apis);
  if (journeyCreatedAt === undefined) {
    await closeOrphanedPortalRecoveryTabs(apis);
    await clearPortalRecoveryAlarms();
    return;
  }

  const scannedTokens = (await refreshPortalTokensFromOpenTabs({ scheduleVerification: false })).tokenStatus;
  let status = await getPortalRecoveryStatus(apis, Date.now(), scannedTokens);
  const currentJourneyCreatedAt = await getPortalRecoveryJourneyCreatedAt(apis);
  if (currentJourneyCreatedAt !== journeyCreatedAt) {
    if (currentJourneyCreatedAt !== undefined) await schedulePortalRecoveryVerification();
    return;
  }

  const settings = await loadSettings();
  const enabledTargets = new Set(getEnabledRoleFeatures(settings));
  const disabledTargets = status.managedTargets.filter((target) => !enabledTargets.has(target));
  if (disabledTargets.length) {
    await closePortalRecoveryTabsForTargets(disabledTargets, apis, journeyCreatedAt);
    status = await getPortalRecoveryStatus(apis, Date.now(), scannedTokens);
  }
  if (status.state === "idle") {
    await closeOrphanedPortalRecoveryTabs(apis);
    await clearPortalRecoveryAlarms();
    return;
  }

  journeyCreatedAt = await getPortalRecoveryJourneyCreatedAt(apis);
  if (journeyCreatedAt === undefined) {
    await clearPortalRecoveryAlarms();
    return;
  }
  const verificationTargets = status.managedTargets.filter((target) =>
    enabledTargets.has(target) && hasRequiredPortalToken(target, scannedTokens)
  );
  for (const target of status.managedTargets) {
    if (status.interactionTargets.includes(target)) {
      report(() => traceDecision({ operation: "recovery", outcome: "interactionRequired", target }));
    } else if (!verificationTargets.includes(target)) {
      report(() => traceDecision({ operation: "recovery", outcome: "missingToken", target }));
    }
  }
  if (verificationTargets.length) {
    // A changed Graph session or a slow Azure read must not hold back a
    // different source that has already verified both of its endpoints.
    const journey = journeyCreatedAt;
    const results = await Promise.allSettled(verificationTargets.map(async (target) => {
      const snapshot = await getActivationSnapshot([target], "core", "all");
      if ((snapshot.refreshed?.[target]?.startedAt ?? journey) < journey) {
        // A shared read started before this journey. Verify again once it has drained.
        await schedulePortalRecoveryVerification();
        return;
      }
      await closeVerifiedRecoveryTabs(await getTokenStatus(), undefined, [target], journey);
      return { target, snapshot };
    }));
    const [currentTokens, references] = await Promise.all([getTokenStatus(), loadReferenceData()]);
    const items = results.flatMap((result) => {
      if (result.status !== "fulfilled" || !result.value) return [];
      const { target, snapshot } = result.value;
      if (buildTargetCacheKey(currentTokens, target) !== buildTargetCacheKey(snapshot.tokenStatus, target)) return [];
      return [...snapshot.eligible.items, ...snapshot.active.items];
    });
    if (items.length) await saveReferenceData(learnReferenceDataFromItems(references, items));
  }

  status = await getPortalRecoveryStatus(apis, Date.now(), await getTokenStatus());
  if (status.state === "idle") {
    await closeOrphanedPortalRecoveryTabs(apis);
    await clearPortalRecoveryAlarms();
    return;
  }
  await schedulePortalRecoveryCleanup();
  if (status.state === "waiting") {
    await schedulePortalRecoveryAlarm(
      PORTAL_RECOVERY_VERIFY_ALARM_NAME,
      PORTAL_RECOVERY_VERIFY_RETRY_MS
    );
    schedulePortalRecoveryVerificationTimer(PORTAL_RECOVERY_VERIFY_RETRY_MS);
  }
}

async function schedulePortalRecoveryVerification(delayMs = PORTAL_RECOVERY_VERIFY_DELAY_MS): Promise<void> {
  if (portalRecoveryVerificationInFlight) {
    portalRecoveryVerificationFollowUpRequested = true;
    return;
  }
  schedulePortalRecoveryVerificationTimer(delayMs);
  await schedulePortalRecoveryAlarm(PORTAL_RECOVERY_VERIFY_ALARM_NAME, delayMs);
}

function schedulePortalRecoveryVerificationTimer(delayMs: number): void {
  const dueAt = Date.now() + Math.max(0, delayMs);
  if (portalRecoveryVerificationTimer && portalRecoveryVerificationDueAt <= dueAt + 50) {
    return;
  }
  clearPortalRecoveryVerificationTimer();
  portalRecoveryVerificationDueAt = dueAt;
  portalRecoveryVerificationTimer = setTimeout(() => {
    portalRecoveryVerificationTimer = undefined;
    portalRecoveryVerificationDueAt = 0;
    runBestEffort(runIfExtensionEnabled(runPortalRecoveryVerification));
  }, Math.max(0, dueAt - Date.now()));
}

function clearPortalRecoveryVerificationTimer(): void {
  if (portalRecoveryVerificationTimer) {
    clearTimeout(portalRecoveryVerificationTimer);
    portalRecoveryVerificationTimer = undefined;
  }
  portalRecoveryVerificationDueAt = 0;
}

async function schedulePortalRecoveryCleanup(delayMs = PORTAL_RECOVERY_SESSION_TTL_MS): Promise<void> {
  await schedulePortalRecoveryAlarm(
    PORTAL_RECOVERY_CLEANUP_ALARM_NAME,
    delayMs
  );
}

async function schedulePortalRecoveryAlarm(name: string, delayMs: number): Promise<void> {
  const when = Date.now() + Math.max(0, delayMs);
  let existing: chrome.alarms.Alarm | undefined;
  try {
    existing = chrome.alarms?.get ? await chrome.alarms.get(name) : undefined;
  } catch {
    existing = undefined;
  }
  // Never postpone an earlier reconciliation. Repeated token headers and
  // popup openings therefore coalesce into one bounded verification pass.
  if (existing && existing.scheduledTime <= when + 250) return;
  await chrome.alarms.create(name, { when });
}

async function clearPortalRecoveryAlarms(): Promise<void> {
  clearPortalRecoveryVerificationTimer();
  await Promise.allSettled([
    chrome.alarms?.clear?.(PORTAL_RECOVERY_CLEANUP_ALARM_NAME),
    chrome.alarms?.clear?.(PORTAL_RECOVERY_VERIFY_ALARM_NAME)
  ]);
}

async function storeCapturedToken(
  tokenKind: TokenKind,
  token: string,
  source: string,
  timestamp = Date.now(),
  options: { allowIdentityChange?: boolean } = { allowIdentityChange: true }
): Promise<boolean> {
  const report = captureDecisionTrace();
  const validation = validateCapturedToken(token, tokenKind, timestamp);
  if (!validation.ok) {
    return false;
  }
  await getStoredTokens();
  let switchedAccount = false;
  const updated = await updateStoredTokensInSession((storedTokens) => {
    const identityChanged = hasStoredTokenForAnotherIdentity(storedTokens, validation.decoded, timestamp);
    if (identityChanged && options.allowIdentityChange === false) {
      return { result: false };
    }
    switchedAccount = identityChanged;
    const tokens = identityChanged ? {} : storedTokens;
    const remove = identityChanged ? TOKEN_STORAGE_KEYS : undefined;

    if (tokenKind === "graph") {
      const updates = getCapturedGraphTokenUpdate(tokens, token, source, timestamp, validation.decoded);
      return {
        set: updates,
        remove,
        result: Object.keys(updates).length > 0
      };
    }

    const currentToken = tokens.azureManagementToken;
    if (currentToken) {
      const currentValidation = validateCapturedToken(currentToken, tokenKind, timestamp);
      if (currentValidation.ok && Number(currentValidation.decoded.exp) >= Number(validation.decoded.exp)) {
        return { remove, result: false };
      }
    }

    return {
      set: {
        azureManagementToken: token,
        azureManagementTokenTimestamp: timestamp,
        azureManagementTokenSource: source
      },
      remove,
      result: true
    };
  });
  if (updated) report(() => {
    traceDecision({
      operation: tokenKind === "graph" ? "graphSession" : "azureSession",
      outcome: switchedAccount ? "accountChanged" : "changed"
    }, traceSubject(() => getTokenIdentity(validation.decoded)));
  });
  return updated;
}

function hasStoredTokenForAnotherIdentity(
  tokens: StoredTokens,
  incoming: Record<string, unknown>,
  now: number
): boolean {
  const incomingIdentity = getTokenIdentity(incoming);
  if (!incomingIdentity) {
    return false;
  }
  const existingTokens: Array<[string | undefined, TokenKind]> = [
    [tokens.graphToken, "graph"],
    [tokens.graphDirectoryRoleToken, "graph"],
    [tokens.graphPimGroupToken, "graph"],
    [tokens.azureManagementToken, "azureManagement"]
  ];
  return existingTokens.some(([storedToken, kind]) => {
    if (!storedToken) return false;
    const storedValidation = validateCapturedToken(storedToken, kind, now);
    const storedIdentity = storedValidation.ok ? getTokenIdentity(storedValidation.decoded) : undefined;
    return Boolean(storedIdentity && storedIdentity !== incomingIdentity);
  });
}

function getTokenIdentity(decoded: Record<string, unknown>): string | undefined {
  return typeof decoded.tid === "string" && typeof decoded.oid === "string"
    ? `${decoded.tid.toLowerCase()}:${decoded.oid.toLowerCase()}`
    : undefined;
}

function getCapturedGraphTokenUpdate(
  tokens: StoredTokens,
  token: string,
  source: string,
  timestamp: number,
  decoded: Record<string, unknown>
): Partial<StoredTokens> {
  const updates: Partial<StoredTokens> = {};

  if (shouldStoreGraphToken(tokens.graphToken, token, decoded, timestamp)) {
    updates.graphToken = token;
    updates.tokenTimestamp = timestamp;
    updates.tokenSource = source;
  }

  for (const target of getGraphTokenTargets(decoded)) {
    if (shouldStoreGraphToken(getStoredGraphTokenForTarget(tokens, target), token, decoded, timestamp, target)) {
      Object.assign(updates, getGraphTokenStorageUpdate(target, token, source, timestamp));
    }
  }

  return updates;
}

function shouldStoreGraphToken(
  currentToken: string | undefined,
  incomingToken: string,
  incoming: Record<string, unknown>,
  timestamp: number,
  target?: GraphTokenTarget
): boolean {
  if (!currentToken) {
    return true;
  }
  if (currentToken === incomingToken) {
    return false;
  }

  const currentValidation = validateCapturedToken(currentToken, "graph", timestamp);
  return !currentValidation.ok || compareGraphTokenClaims(currentValidation.decoded, incoming, target, timestamp) > 0;
}

function getGraphTokenStorageUpdate(
  target: GraphTokenTarget,
  token: string,
  source: string,
  timestamp: number
): Partial<StoredTokens> {
  if (target === "directoryRole") {
    return {
      graphDirectoryRoleToken: token,
      graphDirectoryRoleTokenTimestamp: timestamp,
      graphDirectoryRoleTokenSource: source
    };
  }
  return {
    graphPimGroupToken: token,
    graphPimGroupTokenTimestamp: timestamp,
    graphPimGroupTokenSource: source
  };
}

async function getStoredTokens(): Promise<StoredTokens> {
  return getStoredTokensFromSession();
}

async function clearTokens(): Promise<void> {
  await clearStoredTokens();
}

async function getTokenStatus(): Promise<TokenStatus> {
  const tokens = await getStoredTokens();
  const status = buildTokenStatus(tokens);
  await removeInvalidStoredTokens(tokens);
  return status;
}

function buildTokenStatus(tokens: StoredTokens): TokenStatus {
  const graphStatusToken = selectGraphTokenForStatus(tokens);
  const directoryRoleStatusToken = selectGraphTokenForTargetStatus(tokens, "directoryRole");
  const pimGroupStatusToken = selectGraphTokenForTargetStatus(tokens, "pimGroup");
  const azureValidation = tokens.azureManagementToken
    ? validateCapturedToken(tokens.azureManagementToken, "azureManagement")
    : undefined;

  return {
    graph: graphStatusToken?.token ? makeTokenStatus(graphStatusToken.token, graphStatusToken.timestamp, graphStatusToken.source) : { hasToken: false },
    graphTargets: {
      directoryRole: directoryRoleStatusToken?.token
        ? makeTokenStatus(directoryRoleStatusToken.token, directoryRoleStatusToken.timestamp, directoryRoleStatusToken.source)
        : { hasToken: false },
      pimGroup: pimGroupStatusToken?.token
        ? makeTokenStatus(pimGroupStatusToken.token, pimGroupStatusToken.timestamp, pimGroupStatusToken.source)
        : { hasToken: false }
    },
    azureManagement: azureValidation?.ok
      ? makeTokenStatus(
          tokens.azureManagementToken,
          tokens.azureManagementTokenTimestamp,
          tokens.azureManagementTokenSource
        )
      : { hasToken: false }
  };
}

async function removeInvalidStoredTokens(tokens: StoredTokens): Promise<void> {
  const groups: Array<{ tokenKey: keyof StoredTokens; expectedToken: string; keys: string[] }> = [];
  for (const group of getInvalidGraphTokenGroups(tokens)) {
    groups.push(group);
  }
  if (tokens.azureManagementToken && !validateCapturedToken(tokens.azureManagementToken, "azureManagement").ok) {
    groups.push({
      tokenKey: "azureManagementToken",
      expectedToken: tokens.azureManagementToken,
      keys: ["azureManagementToken", "azureManagementTokenTimestamp", "azureManagementTokenSource"]
    });
  }
  if (groups.length) {
    await removeStoredTokenGroupsIfMatching(groups);
  }
}

function selectGraphTokenForTargetStatus(tokens: StoredTokens, target: GraphTokenTarget): { token?: string; timestamp?: number; source?: string } | undefined {
  const targetCandidate = target === "directoryRole" && tokens.graphDirectoryRoleToken
    ? {
      token: tokens.graphDirectoryRoleToken,
      timestamp: tokens.graphDirectoryRoleTokenTimestamp,
      source: tokens.graphDirectoryRoleTokenSource
    }
    : target === "pimGroup" && tokens.graphPimGroupToken
      ? {
      token: tokens.graphPimGroupToken,
      timestamp: tokens.graphPimGroupTokenTimestamp,
      source: tokens.graphPimGroupTokenSource
      }
      : undefined;
  const genericCandidate = { token: tokens.graphToken, timestamp: tokens.tokenTimestamp, source: tokens.tokenSource };
  return selectBestStoredGraphTokenForTarget(
    [targetCandidate || {}, genericCandidate],
    target
  );
}

function selectGraphTokenForStatus(tokens: StoredTokens): { token?: string; timestamp?: number; source?: string } | undefined {
  const candidates = [
    { token: tokens.graphToken, timestamp: tokens.tokenTimestamp, source: tokens.tokenSource },
    {
      token: tokens.graphDirectoryRoleToken,
      timestamp: tokens.graphDirectoryRoleTokenTimestamp,
      source: tokens.graphDirectoryRoleTokenSource
    },
    {
      token: tokens.graphPimGroupToken,
      timestamp: tokens.graphPimGroupTokenTimestamp,
      source: tokens.graphPimGroupTokenSource
    }
  ];

  return selectBestStoredGraphTokenForTarget(candidates, undefined);
}

function getInvalidGraphTokenGroups(tokens: StoredTokens): Array<{ tokenKey: keyof StoredTokens; expectedToken: string; keys: string[] }> {
  const groups: Array<{ tokenKey: keyof StoredTokens; token?: string; keys: string[] }> = [
    { tokenKey: "graphToken", token: tokens.graphToken, keys: ["graphToken", "tokenTimestamp", "tokenSource"] },
    { tokenKey: "graphDirectoryRoleToken", token: tokens.graphDirectoryRoleToken, keys: ["graphDirectoryRoleToken", "graphDirectoryRoleTokenTimestamp", "graphDirectoryRoleTokenSource"] },
    { tokenKey: "graphPimGroupToken", token: tokens.graphPimGroupToken, keys: ["graphPimGroupToken", "graphPimGroupTokenTimestamp", "graphPimGroupTokenSource"] }
  ];
  return groups.flatMap((group) => group.token && !validateCapturedToken(group.token, "graph").ok
    ? [{ tokenKey: group.tokenKey, expectedToken: group.token, keys: group.keys }]
    : []);
}

async function getActivationItems(targets: AccessSetupTarget[] = ["directoryRole", "azureRole", "pimGroup"]): Promise<{ items: ActivationItem[]; errors: string[]; diagnostics: AccessDiagnostic[] }> {
  const tokens = await getStoredTokens();
  const fetchers: Record<AccessSetupTarget, () => Promise<{ items: ActivationItem[]; error?: string; diagnostic: AccessDiagnostic }>> = {
    directoryRole: () => fetchItemGroup("directoryRole", "graph", getGraphTokenForTarget(tokens, "directoryRole"), getDirectoryRoles, "eligible"),
    azureRole: () => fetchItemGroup("azureRole", "azureManagement", tokens.azureManagementToken, getAzureRoles, "eligible"),
    pimGroup: () => fetchItemGroup("pimGroup", "graph", getGraphTokenForTarget(tokens, "pimGroup"), getPimGroups, "eligible")
  };
  const results = await Promise.all(targets.map((target) => fetchers[target]()));

  return {
    items: dedupeItems(results.flatMap((result) => result.items)),
    errors: results.flatMap((result) => result.error ? [result.error] : []),
    diagnostics: results.flatMap((result) => {
      const nameDiagnostic = buildNameLookupDiagnostic(
        result.diagnostic.target,
        result.items,
        "eligible",
        result.diagnostic.checkedAt
      );
      return [result.diagnostic, ...(nameDiagnostic ? [nameDiagnostic] : [])];
    })
  };
}

async function getActiveItems(targets: AccessSetupTarget[] = ["directoryRole", "azureRole", "pimGroup"]): Promise<{ items: ActivationItem[]; errors: string[]; diagnostics: AccessDiagnostic[] }> {
  const report = captureDecisionTrace();
  const tokens = await getStoredTokens();
  const fetchers: Record<AccessSetupTarget, () => Promise<{ items: ActivationItem[]; error?: string; diagnostic: AccessDiagnostic }>> = {
    directoryRole: () => fetchItemGroup("directoryRole", "graph", getGraphTokenForTarget(tokens, "directoryRole"), getActiveDirectoryRoles, "active"),
    azureRole: () => fetchItemGroup("azureRole", "azureManagement", tokens.azureManagementToken, getActiveAzureRoles, "active"),
    pimGroup: () => fetchItemGroup("pimGroup", "graph", getGraphTokenForTarget(tokens, "pimGroup"), getActivePimGroups, "active")
  };
  const results = await Promise.all(targets.map((target) => fetchers[target]()));
  await reconcileDiscoveredActiveAssignments(results.flatMap((result) => result.items), report).catch(() => undefined);

  return {
    items: dedupeItems(results.flatMap((result) => result.items)),
    errors: results.flatMap((result) => result.error ? [result.error] : []),
    diagnostics: results.flatMap((result) => {
      const nameDiagnostic = buildNameLookupDiagnostic(
        result.diagnostic.target,
        result.items,
        "active",
        result.diagnostic.checkedAt
      );
      return [result.diagnostic, ...(nameDiagnostic ? [nameDiagnostic] : [])];
    })
  };
}

function makeFailedTargetSnapshot(target: AccessSetupTarget, error: unknown): TargetSnapshotResult {
  const message = sanitizeErrorMessage(error);
  return {
    target,
    eligible: makeSnapshotData(target, [], message, "eligible"),
    active: makeSnapshotData(target, [], message, "active")
  };
}

interface TargetSnapshotResult {
  target: AccessSetupTarget;
  eligible: ActivationDataResult;
  active: ActivationDataResult;
}

type RefreshPlan = ReturnType<typeof getTargetRefreshPlan>;
type SourceRefresh = TargetSnapshotResult & { revision: { startedAt: number; eligible: boolean; active: boolean } };

// Keys contain the exact credential and source revision and live only for the
// promise lifetime. A new token, permission set or invalidation gets a new read.
const sourceReads = new Map<string, Promise<SourceRefresh>>();
const policyReads = new Map<string, Promise<void>>();

async function getActivationSnapshot(
  targets: AccessSetupTarget[] = ["directoryRole", "azureRole", "pimGroup"],
  detail: "core" | "full" = "full",
  refresh?: "all" | "stale" | "status"
): Promise<ActivationSnapshot> {
  const [tokens, cache] = await Promise.all([getStoredTokens(), refresh ? loadDataCache() : undefined]);
  const tokenStatus = buildTokenStatus(tokens);
  const results = await Promise.all(targets.map((target) => {
    const token = target === "azureRole" ? tokens.azureManagementToken : getGraphTokenForTarget(tokens, target);
    const key = buildTargetCacheKey(tokenStatus, target);
    const plan = getTargetRefreshPlan(cache || {}, target, key, Date.now(), detail === "full" || !refresh || refresh === "all");
    if (refresh === "status") plan.active = true;
    const id = JSON.stringify([target, token, key, detail, refresh, plan.eligible, plan.active,
      cache?.eligibleByTarget?.[target]?.refreshStartedAt, cache?.activeByTarget?.[target]?.refreshStartedAt]);
    const existing = sourceReads.get(id);
    if (existing) {
      traceDecision({ operation: "refresh", outcome: "joined", target });
      return existing;
    }
    const reading = refreshSource(target, tokens, key, plan, detail, Boolean(refresh)).finally(() => sourceReads.delete(id));
    sourceReads.set(id, reading);
    return reading;
  }));
  return {
    eligible: combineSnapshotResults(results, "eligible"),
    active: combineSnapshotResults(results, "active"),
    eligibleByTarget: Object.fromEntries(results.map((result) => [result.target, result.eligible])),
    activeByTarget: Object.fromEntries(results.map((result) => [result.target, result.active])),
    ...(refresh ? { refreshed: Object.fromEntries(results.map((result) => [result.target, result.revision])) } : {}),
    tokenStatus
  };
}

async function refreshSource(
  target: AccessSetupTarget,
  tokens: StoredTokens,
  cacheKey: string,
  plan: RefreshPlan,
  detail: "core" | "full",
  persist: boolean
): Promise<SourceRefresh> {
  const report = captureDecisionTrace();
  const startedAt = Date.now();
  const revision = { startedAt, eligible: plan.eligible, active: plan.active };
  const token = target === "azureRole" ? tokens.azureManagementToken : getGraphTokenForTarget(tokens, target);
  const subject = token ? accountSubject(token) : undefined;
  let result: TargetSnapshotResult;
  if (!plan.eligible && !plan.active) {
    traceDecision({ operation: "refresh", outcome: "cached", target }, subject);
    return { target, revision, eligible: plan.cachedEligible!, active: plan.cachedActive! };
  }
  traceDecision({ operation: "refresh", outcome: "started", target }, subject);
  try {
    if (!token) throw new Error(target === "azureRole" ? "Azure Management token is missing." : "Graph token is missing.");
    const fetcher = {
      directoryRole: getDirectoryRoleSnapshot,
      azureRole: getAzureRoleSnapshot,
      pimGroup: getPimGroupSnapshot
    }[target];
    const data = await withAbortableTimeout(
      (signal) => fetcher(token, signal, plan, detail === "full"),
      TARGET_SNAPSHOT_TIMEOUT_MS,
      `${ENDPOINT_LABELS[target].eligible} refresh timed out. Cached data remains available.`
    );
    result = {
      target,
      eligible: makeSnapshotData(target, attachTenantIdentity(data.eligibleItems, token), data.eligibleError, "eligible"),
      active: makeSnapshotData(target, attachTenantIdentity(data.activeItems, token), data.activeError, "active")
    };
  } catch (error) {
    result = makeFailedTargetSnapshot(target, error);
  }
  if (!plan.eligible) result.eligible = plan.cachedEligible!;
  if (!plan.active) result.active = plan.cachedActive!;
  else if (!plan.eligible || detail === "full") {
    // A status-only row has no new policy. Its defaults must not override a
    // validated approval, ticket or justification requirement for this identity.
    const policies = new Map(result.eligible.items.map((item) => [getActivationItemIdentity(item), item]));
    result.active.items = result.active.items.map((item) => {
      const known = policies.get(getActivationItemIdentity(item));
      if (!known || known.principalId !== item.principalId) return item;
      return { ...item, activationPolicyState: known.activationPolicyState, activationRequirements: known.activationRequirements };
    });
  }
  report(() => {
    traceAccess(target, "eligible", result.eligible, !plan.eligible, subject);
    traceAccess(target, "active", result.active, !plan.active, subject);
  });
  if (persist) {
    // Don't recreate another user's cache if they switched or signed out during a read.
    if (buildTargetCacheKey(await getTokenStatus(), target) !== cacheKey) {
      report(() => traceDecision({ operation: "refresh", outcome: "stale", target }, subject));
      throw new Error("Access changed during refresh. Refresh again with the current account.");
    }
    await saveTargetRefresh(target, cacheKey, startedAt, {
      ...(plan.eligible ? { eligible: result.eligible } : {}),
      ...(plan.active ? { active: result.active } : {})
    }, plan.reusedNamesAt);
    // Launch from the worker before returning the list. Closing the popup
    // between those two phases must not strand every row in "pending".
    if (detail === "core" && plan.eligible && !result.eligible.errors.length && !result.active.errors.length) {
      const items = uniquePendingPolicies(result.eligible.items);
      if (items.length) {
        const id = policyReadKey(target, cacheKey, startedAt);
        const reading = refreshPolicies(items, tokens, startedAt, cacheKey).finally(() => policyReads.delete(id));
        policyReads.set(id, reading);
        runBestEffort(reading);
      }
    }
  }
  if (plan.active) await reconcileDiscoveredActiveAssignments(result.active.items, report).catch(() => undefined);
  return { ...result, revision };
}

function uniquePendingPolicies(items: ActivationItem[]): ActivationItem[] {
  return [...new Map(items.filter((item) => item.activationPolicyState === "pending")
    .map((item) => [getActivationItemIdentity(item), item])).values()];
}

function policyReadKey(target: AccessSetupTarget, cacheKey: string, startedAt: number): string {
  return JSON.stringify([target, cacheKey, startedAt]);
}

async function readRefreshedPolicies(items: ActivationItem[], startedAt: number): Promise<ActivationItem[]> {
  const target = items[0].type;
  if (items.some((item) => item.type !== target)) throw new Error("Refresh one source at a time.");
  const cacheKey = buildTargetCacheKey(await getTokenStatus(), target);
  await policyReads.get(policyReadKey(target, cacheKey, startedAt));
  const entry = (await loadDataCache()).eligibleByTarget?.[target];
  if (!entry || entry.cacheKey !== cacheKey || entry.refreshStartedAt !== startedAt) {
    throw new Error("A newer refresh replaced this policy check.");
  }
  const byIdentity = new Map(entry.items.map((item) => [getActivationItemIdentity(item), item]));
  return items.map((item) => {
    const policy = byIdentity.get(getActivationItemIdentity(item));
    if (!policy || policy.principalId !== item.principalId) throw new Error("Policy item does not match the current account.");
    return policy;
  });
}

async function refreshPolicies(
  items: ActivationItem[], tokens: StoredTokens, startedAt: number, cacheKey: string
): Promise<void> {
  const report = captureDecisionTrace();
  const target = items[0].type;
  let enriched: ActivationItem[] = [];
  let error = "";
  try {
    enriched = await enrichActivationPolicies(items, tokens);
    const unresolved = enriched.filter((item) => item.activationPolicyState !== "ready").length;
    if (unresolved) error = `Microsoft did not return activation policy details for ${unresolved} item${unresolved === 1 ? "" : "s"}.`;
  } catch (cause) {
    error = sanitizeErrorMessage(cause);
  }
  report(() => traceDecision({
    operation: "policy", target, count: items.length,
    outcome: error ? enriched.length ? "partial" : classifyAccessFailure(error) : "success"
  }, items.length === 1 ? traceSubject(items[0]) : undefined));
  await saveRefreshedPolicies(target, cacheKey, startedAt, enriched, {
    target,
    operation: "policy",
    endpointLabel: `${ENDPOINT_LABELS[target].eligible} activation policy`,
    success: !error,
    checkedAt: new Date().toISOString(),
    ...(error ? { error, failureKind: classifyAccessFailure(error) } : {})
  });
}

async function enrichActivationPolicies(items: ActivationItem[], knownTokens?: StoredTokens): Promise<ActivationItem[]> {
  const tokens = knownTokens ?? await getStoredTokens();
  const targets = uniqueAccessTargets(items.map((item) => item.type));
  const enrichedGroups = await Promise.all(
    targets.map(async (target) => {
      const targetItems = items.filter((item) => item.type === target);
      const tokenKind: TokenKind = target === "azureRole" ? "azureManagement" : "graph";
      const token = target === "azureRole" ? tokens.azureManagementToken : getGraphTokenForTarget(tokens, target);
      if (!token) throw new Error(target === "azureRole" ? "Azure Management token is missing." : "Graph token is missing.");
      assertFreshToken(token, tokenKind);
      const identity = decodeToken(token);
      if (targetItems.some((item) => !item.tenantId || item.tenantId.toLowerCase() !== String(identity?.tid || "").toLowerCase()
        || item.principalId.toLowerCase() !== String(identity?.oid || "").toLowerCase())) {
        throw new Error("The selected role belongs to another signed-in account or tenant. Refresh role data before checking its policy.");
      }
      if (target === "directoryRole") {
        const requirements = await getDirectoryRolePolicyRequirementsBestEffort(token);
        return targetItems.map((item) => {
          if (item.type !== "directoryRole") return markActivationPolicyReady(item);
          const itemRequirements = getRoleDefinitionLookupKeys(item.roleDefinitionId)
            .map((key) => requirements[key])
            .find(Boolean);
          return withKnownPolicy(item, itemRequirements);
        });
      }
      if (target === "pimGroup") {
        const groupIds = [...new Set(targetItems.map((item) => item.type === "pimGroup" ? item.groupId : "").filter(Boolean))];
        const requirements = await getPimGroupPolicyRequirementsBestEffort(token, groupIds);
        return targetItems.map((item) => {
          if (item.type !== "pimGroup") return markActivationPolicyReady(item);
          const groupPolicy = requirements[item.groupId];
          const itemRequirements = groupPolicy?.[item.accessId] || groupPolicy?.default;
          return withKnownPolicy(item, itemRequirements);
        });
      }
      return applyAzureRolePolicyRequirements(targetItems, token);
    })
  );
  const enrichedById = new Map(enrichedGroups.flat().map((item) => [item.id, item]));
  return items.map((item) => enrichedById.get(item.id) || item);
}

function markActivationPolicyPending<T extends ActivationItem>(item: T): T {
  return { ...item, activationPolicyState: "pending" };
}

function markActivationPolicyReady<T extends ActivationItem>(item: T): T {
  return { ...item, activationPolicyState: "ready" };
}

function withKnownPolicy<T extends ActivationItem>(item: T, requirements?: Partial<ActivationRequirements>): T {
  return requirements
    ? markActivationPolicyReady(applyActivationRequirements(item, requirements))
    : markActivationPolicyPending(item);
}

function makeSnapshotData(target: AccessSetupTarget, items: ActivationItem[], error?: string, operation: "eligible" | "active" = "eligible"): ActivationDataResult {
  const checkedAt = new Date().toISOString();
  const nameDiagnostic = buildNameLookupDiagnostic(target, items, operation, checkedAt);
  return {
    items,
    errors: error ? [error] : [],
    diagnostics: [{
      target,
      success: !error,
      checkedAt,
      operation,
      endpointLabel: ENDPOINT_LABELS[target][operation],
      ...(error ? { error, failureKind: classifyAccessFailure(error) } : {})
    }, ...(nameDiagnostic ? [nameDiagnostic] : [])]
  };
}

function combineSnapshotResults(results: TargetSnapshotResult[], bucket: "eligible" | "active"): ActivationDataResult {
  return {
    items: dedupeItems(results.flatMap((result) => result[bucket].items)),
    errors: results.flatMap((result) => result[bucket].errors),
    diagnostics: results.flatMap((result) => result[bucket].diagnostics || [])
  };
}

function getGraphTokenForTarget(tokens: StoredTokens, target: GraphTokenTarget): string | undefined {
  return selectGraphTokenForTargetStatus(tokens, target)?.token;
}

function getStoredGraphTokenForTarget(tokens: StoredTokens, target: GraphTokenTarget): string | undefined {
  return target === "directoryRole" ? tokens.graphDirectoryRoleToken : tokens.graphPimGroupToken;
}

async function fetchItemGroup(
  target: AccessSetupTarget,
  tokenKind: TokenKind,
  token: string | undefined,
  fetcher: (token: string, signal?: AbortSignal) => Promise<ActivationItem[]>,
  operation: "eligible" | "active",
  signal?: AbortSignal
): Promise<{ items: ActivationItem[]; error?: string; diagnostic: AccessDiagnostic }> {
  const report = captureDecisionTrace();
  const checkedAt = new Date().toISOString();
  if (!token) {
    traceDecision({ operation, target, outcome: "missingToken" });
    return {
      items: [],
      error: tokenKind === "graph" ? "Graph token is missing." : "Azure Management token is missing.",
      diagnostic: {
        target,
        success: false,
        checkedAt,
        error: tokenKind === "graph" ? "Graph token is missing." : "Azure Management token is missing.",
        operation,
        endpointLabel: ENDPOINT_LABELS[target][operation],
        failureKind: "missingToken"
      }
    };
  }

  try {
    const items = attachTenantIdentity(await fetcher(token, signal), token);
    report(() => traceDecision({ operation, target, outcome: "success", count: items.length }, accountSubject(token)));
    return {
      items,
      diagnostic: {
        target,
        success: true,
        checkedAt,
        operation,
        endpointLabel: ENDPOINT_LABELS[target][operation]
      }
    };
  } catch (error) {
    const sanitized = sanitizeErrorMessage(error);
    const partialItems = error instanceof PartialActivationDataError
      ? attachTenantIdentity(error.items, token)
      : [];
    report(() => traceDecision({ operation, target, outcome: classifyAccessFailure(sanitized), count: partialItems.length }, accountSubject(token)));
    return {
      items: partialItems,
      error: sanitized,
      diagnostic: {
        target,
        success: false,
        checkedAt,
        error: sanitized,
        operation,
        endpointLabel: ENDPOINT_LABELS[target][operation],
        failureKind: classifyAccessFailure(sanitized)
      }
    };
  }
}

function attachTenantIdentity(items: ActivationItem[], token: string): ActivationItem[] {
  const tenantId = getTokenTenantId(token);
  return tenantId ? items.map((item) => ({ ...item, tenantId })) : items;
}

async function getDirectoryRoles(graphToken: string, signal?: AbortSignal): Promise<ActivationItem[]> {
  assertFreshToken(graphToken, "graph");
  const roles = await fetchAllPages<DirectoryRoleApi>(
    graphApiUrl(`/v1.0/roleManagement/directory/roleEligibilityScheduleInstances/filterByCurrentUser(on='principal')?${new URLSearchParams({ "$expand": "roleDefinition" }).toString()}`),
    graphToken,
    signal
  );
  const [definitions, scopeNames, policyRequirements] = await Promise.all([
    getDirectoryRoleDefinitionsBestEffort(graphToken, signal),
    getDirectoryScopeNamesBestEffort(graphToken, roles, signal),
    getDirectoryRolePolicyRequirementsBestEffort(graphToken, signal)
  ]);

  return roles.map((role) => {
    const namedRole = withDirectoryRoleScopeName(withDirectoryRoleDefinitionName(role, definitions), scopeNames);
    const item = normalizeDirectoryRole(namedRole);
    return withKnownPolicy(
      item,
      policyRequirements[item.roleDefinitionId.toLowerCase()] ||
        policyRequirements[(namedRole.roleDefinition?.id || "").toLowerCase()] ||
        policyRequirements[(namedRole.roleDefinition?.templateId || "").toLowerCase()]
    );
  });
}

async function getDirectoryRoleSnapshot(graphToken: string, signal: AbortSignal, plan: RefreshPlan, includePolicies: boolean): Promise<ActivationSnapshotFetchResult> {
  assertFreshToken(graphToken, "graph");
  const [eligibleResult, instancesResult, requestsResult] = await Promise.allSettled([
    !plan.eligible ? [] : fetchAllPages<DirectoryRoleApi>(
      graphApiUrl(`/v1.0/roleManagement/directory/roleEligibilityScheduleInstances/filterByCurrentUser(on='principal')?${new URLSearchParams({ "$expand": "roleDefinition" }).toString()}`),
      graphToken,
      signal
    ),
    !plan.active ? [] : fetchAllPages<DirectoryRoleApi>(
      graphApiUrl("/v1.0/roleManagement/directory/roleAssignmentScheduleInstances/filterByCurrentUser(on='principal')?$expand=roleDefinition"),
      graphToken,
      signal
    ),
    !plan.active ? [] : fetchAllPages<DirectoryRoleApi>(
      graphApiUrl("/v1.0/roleManagement/directory/roleAssignmentScheduleRequests/filterByCurrentUser(on='principal')"),
      graphToken,
      signal
    )
  ]);
  if (eligibleResult.status === "rejected" && instancesResult.status === "rejected" && requestsResult.status === "rejected") {
    throw eligibleResult.reason;
  }
  const eligibleRoles = eligibleResult.status === "fulfilled" ? eligibleResult.value : [];
  const assignmentInstances = instancesResult.status === "fulfilled" ? instancesResult.value : [];
  const assignmentRequests = requestsResult.status === "fulfilled"
    ? requestsResult.value.filter((request) => getPendingActivationRequest(request)) : [];
  const roles = [...eligibleRoles, ...assignmentInstances, ...assignmentRequests];
  const knownDefinitions = new Map<string, DirectoryRoleDefinitionInfo>();
  const knownScopes = new Map<string, string>();
  for (const item of plan.knownNames) {
    if (item.type !== "directoryRole") continue;
    if (item.sourceName !== item.roleDefinitionId) {
      knownDefinitions.set(item.roleDefinitionId.toLowerCase(), { displayName: item.sourceName, isPrivileged: item.isPrivileged });
    }
    if (item.directoryScopeId !== "/" && item.scopeLabel !== item.directoryScopeId) {
      knownScopes.set(item.directoryScopeId, item.scopeLabel);
    }
  }
  const [definitions, scopeNames, policies] = await Promise.all([
    roles.some((role) => !knownDefinitions.has((role.roleDefinitionId || "").toLowerCase()))
      ? getDirectoryRoleDefinitionsBestEffort(graphToken, signal)
      : {},
    getDirectoryScopeNamesBestEffort(graphToken, roles.filter((role) => !knownScopes.has(role.directoryScopeId || "/")), signal),
    includePolicies && eligibleRoles.length ? getDirectoryRolePolicyRequirementsBestEffort(graphToken, signal) : undefined
  ]);
  Object.assign(definitions, Object.fromEntries(knownDefinitions));
  Object.assign(scopeNames, Object.fromEntries(knownScopes));
  const eligible = eligibleRoles.map((role) => {
    const namedRole = withDirectoryRoleScopeName(withDirectoryRoleDefinitionName(role, definitions), scopeNames);
    const item = normalizeDirectoryRole(namedRole);
    return withKnownPolicy(item, policies?.[item.roleDefinitionId.toLowerCase()]
      || policies?.[(namedRole.roleDefinition?.id || "").toLowerCase()]
      || policies?.[(namedRole.roleDefinition?.templateId || "").toLowerCase()]);
  });
  const active = getDirectoryRoleActiveInstanceItems(assignmentInstances, definitions, scopeNames).map(markActivationPolicyPending);
  const pending = getDirectoryRolePendingRequestItems(assignmentRequests, definitions, scopeNames).map(markActivationPolicyPending);
  return {
    eligibleItems: eligible,
    activeItems: [...pending, ...active],
    ...(eligibleResult.status === "rejected" ? { eligibleError: sanitizeErrorMessage(eligibleResult.reason) } : {}),
    activeError: instancesResult.status === "rejected" ? sanitizeErrorMessage(instancesResult.reason)
      : requestsResult.status === "rejected" ? sanitizeErrorMessage(requestsResult.reason) : undefined
  };
}

function getDirectoryRoleActiveInstanceItems(
  instances: DirectoryRoleApi[],
  definitions: Record<string, DirectoryRoleDefinitionInfo>,
  scopeNames: Record<string, string>,
  policyRequirements: Record<string, Partial<ActivationRequirements>> = {}
): ActivationItem[] {
  const now = Date.now();
  return instances
    .map((role) => ({
      role,
      activeUntil: getActiveUntilFromScheduleInfo({ expiration: { endDateTime: role.endDateTime } })
    }))
    .filter(({ activeUntil }) => !activeUntil || Date.parse(activeUntil) > now)
    .flatMap<ActivationItem>(({ role, activeUntil }) => {
      const namedRole = withDirectoryRoleScopeName(withDirectoryRoleDefinitionName(role, definitions), scopeNames);
      const item = normalizeDirectoryRole(namedRole);
      const activeAssignmentType = normalizeActiveAssignmentType(role.assignmentType);
      const status = getAssignmentStatus(role.startDateTime, activeAssignmentType, now);
      if (!status) return [];
      const isSelfActivated = activeAssignmentType === "activated";
      return {
        ...applyActivationRequirements(
          item,
          policyRequirements[item.roleDefinitionId.toLowerCase()] ||
            policyRequirements[(namedRole.roleDefinition?.id || "").toLowerCase()] ||
            policyRequirements[(namedRole.roleDefinition?.templateId || "").toLowerCase()]
        ),
        status,
        activeAssignmentType,
        ...(role.startDateTime ? { activeFrom: role.startDateTime } : {}),
        ...(activeUntil ? { activeUntil } : {}),
        ...(isSelfActivated && role.roleAssignmentScheduleId ? { assignmentScheduleId: role.roleAssignmentScheduleId } : {}),
        ...(isSelfActivated && role.id ? { assignmentScheduleInstanceId: role.id } : {})
      };
    });
}

function getDirectoryRolePendingRequestItems(
  requests: DirectoryRoleApi[],
  definitions: Record<string, DirectoryRoleDefinitionInfo>,
  scopeNames: Record<string, string>,
  policyRequirements: Record<string, Partial<ActivationRequirements>> = {}
): ActivationItem[] {
  const now = Date.now();
  return requests.flatMap((role) => {
    const pending = getPendingActivationRequest(role, now);
    if (!pending) return [];
    const namedRole = withDirectoryRoleScopeName(withDirectoryRoleDefinitionName(role, definitions), scopeNames);
    const item = normalizeDirectoryRole(namedRole);
    return {
      ...applyActivationRequirements(
        item,
        policyRequirements[item.roleDefinitionId.toLowerCase()] ||
          policyRequirements[(namedRole.roleDefinition?.id || "").toLowerCase()] ||
          policyRequirements[(namedRole.roleDefinition?.templateId || "").toLowerCase()]
      ),
      ...pending
    };
  });
}

interface DirectoryRoleDefinitionInfo {
  displayName?: string;
  isPrivileged?: boolean;
}

async function getDirectoryRoleDefinitions(graphToken: string, signal?: AbortSignal): Promise<Record<string, DirectoryRoleDefinitionInfo>> {
  const roles = await fetchAllPages<DirectoryRoleDefinitionApi>(
    graphApiUrl("/v1.0/roleManagement/directory/roleDefinitions"),
    graphToken,
    signal
  );
  return buildDirectoryRoleDefinitionInfoMap(roles);
}

async function getDirectoryRoleDefinitionsBestEffort(graphToken: string, signal?: AbortSignal): Promise<Record<string, DirectoryRoleDefinitionInfo>> {
  try {
    return await getDirectoryRoleDefinitions(graphToken, signal);
  } catch {
    return {};
  }
}

async function getDirectoryRolePolicyRequirementsBestEffort(
  graphToken: string,
  signal?: AbortSignal
): Promise<Record<string, Partial<ActivationRequirements>>> {
  const scopeTypes = ["DirectoryRole", "Directory"];
  const results = await Promise.allSettled(
    scopeTypes.map((scopeType) => {
      const query = new URLSearchParams({
        "$filter": `scopeId eq '/' and scopeType eq '${scopeType}'`,
        "$expand": "policy($expand=rules)"
      });
      return fetchAllPages<RoleManagementPolicyAssignmentApi>(
        graphApiUrl(`/beta/policies/roleManagementPolicyAssignments?${query.toString()}`),
        graphToken,
        signal
      );
    })
  );

  return buildRolePolicyRequirementMap(
    results.flatMap((result) => (result.status === "fulfilled" ? result.value : []))
  );
}

function buildDirectoryRoleDefinitionInfoMap(roles: DirectoryRoleDefinitionApi[]): Record<string, DirectoryRoleDefinitionInfo> {
  const result: Record<string, DirectoryRoleDefinitionInfo> = {};
  for (const role of roles) {
    const info: DirectoryRoleDefinitionInfo = {
      ...(role.displayName ? { displayName: role.displayName } : {}),
      ...(typeof role.isPrivileged === "boolean" ? { isPrivileged: role.isPrivileged } : {})
    };
    if (role.id) {
      result[role.id.toLowerCase()] = info;
    }
    if (role.templateId) {
      result[role.templateId.toLowerCase()] = info;
    }
  }
  return result;
}

function withDirectoryRoleDefinitionName(role: DirectoryRoleApi, definitions: Record<string, DirectoryRoleDefinitionInfo>): DirectoryRoleApi {
  const roleDefinitionId = role.roleDefinitionId || role.roleDefinition?.id || role.roleDefinition?.templateId || role.id || "";
  const definition =
    definitions[roleDefinitionId.toLowerCase()] ||
    definitions[(role.roleDefinition?.id || "").toLowerCase()] ||
    definitions[(role.roleDefinition?.templateId || "").toLowerCase()];
  return {
    ...role,
    roleName:
      role.roleName ||
      role.roleDefinition?.displayName ||
      definition?.displayName,
    isPrivileged: role.isPrivileged ?? role.roleDefinition?.isPrivileged ?? definition?.isPrivileged
  };
}

async function getDirectoryScopeNamesBestEffort(
  graphToken: string,
  roles: Array<Pick<DirectoryRoleApi, "directoryScopeId">>,
  signal?: AbortSignal
): Promise<Record<string, string>> {
  const scopeIds = [
    ...new Set(
      roles
        .map((role) => role.directoryScopeId || "/")
        .filter((scopeId) => scopeId && scopeId !== "/")
    )
  ];
  if (!scopeIds.length) {
    return {};
  }

  const entries = await mapWithConcurrency(scopeIds, 6, async (scopeId) => {
    const displayName = await fetchDirectoryScopeDisplayName(graphToken, scopeId, signal);
    return displayName ? ([scopeId, displayName] as const) : undefined;
  });
  return Object.fromEntries(entries.filter((entry): entry is readonly [string, string] => Boolean(entry)));
}

async function fetchDirectoryScopeDisplayName(graphToken: string, directoryScopeId: string, signal?: AbortSignal): Promise<string | undefined> {
  const objectId = extractDirectoryScopeObjectId(directoryScopeId);
  if (!objectId) {
    return undefined;
  }

  for (const url of getDirectoryScopeLookupUrls(directoryScopeId, objectId)) {
    try {
      const data = await fetchJson<{ displayName?: string; userPrincipalName?: string }>(url, graphToken, signal);
      const displayName = data.displayName || data.userPrincipalName;
      if (displayName) {
        return displayName;
      }
    } catch {
      // Keep trying narrower fallback endpoints because scope IDs can be typed or raw object paths.
    }
  }
  return undefined;
}

function getDirectoryScopeLookupUrls(directoryScopeId: string, objectId: string): string[] {
  const normalized = directoryScopeId.toLowerCase();
  const encodedId = encodePathSegment(objectId);

  if (normalized.startsWith("/administrativeunits/")) {
    return [graphApiUrl(`/v1.0/directory/administrativeUnits/${encodedId}?$select=id,displayName`)];
  }

  if (normalized.startsWith("/devices/")) {
    return [graphApiUrl(`/v1.0/devices/${encodedId}?$select=id,displayName`)];
  }

  if (normalized.startsWith("/groups/")) {
    return [graphApiUrl(`/v1.0/groups/${encodedId}?$select=id,displayName`)];
  }

  if (normalized.startsWith("/users/")) {
    return [graphApiUrl(`/v1.0/users/${encodedId}?$select=id,displayName,userPrincipalName`)];
  }

  return [
    graphApiUrl(`/v1.0/directoryObjects/${encodedId}?$select=id,displayName`),
    graphApiUrl(`/v1.0/directory/administrativeUnits/${encodedId}?$select=id,displayName`),
    graphApiUrl(`/v1.0/devices/${encodedId}?$select=id,displayName`),
    graphApiUrl(`/v1.0/groups/${encodedId}?$select=id,displayName`),
    graphApiUrl(`/v1.0/users/${encodedId}?$select=id,displayName,userPrincipalName`)
  ];
}

function extractDirectoryScopeObjectId(directoryScopeId: string): string | undefined {
  const parts = directoryScopeId.split("/").filter(Boolean);
  return parts.at(-1);
}

function withDirectoryRoleScopeName(role: DirectoryRoleApi, scopeNames: Record<string, string>): DirectoryRoleApi {
  const directoryScopeId = role.directoryScopeId || "/";
  const scopeName = role.directoryScope?.displayName || scopeNames[directoryScopeId];
  return scopeName ? { ...role, directoryScopeDisplayName: scopeName } : role;
}

async function getPimGroups(graphToken: string, signal?: AbortSignal): Promise<ActivationItem[]> {
  assertFreshToken(graphToken, "graph");
  const schedules = await fetchAllPages<PimGroupApi>(
    graphApiUrl("/v1.0/identityGovernance/privilegedAccess/group/eligibilityScheduleInstances/filterByCurrentUser(on='principal')"),
    graphToken,
    signal
  );
  const groupIds = [...new Set(schedules.map((schedule) => schedule.groupId).filter(Boolean) as string[])];
  const groupInfos = await getGroupInfos(
    graphToken,
    groupIds,
    signal
  );
  const policyRequirements = await getPimGroupPolicyRequirementsBestEffort(graphToken, groupIds, signal);

  return schedules.map((schedule) => {
    const item = normalizePimGroup(schedule, groupInfos[schedule.groupId || ""]);
    const groupPolicy = policyRequirements[item.groupId];
    return withKnownPolicy(item, groupPolicy?.[item.accessId] || groupPolicy?.default);
  });
}

async function getPimGroupSnapshot(graphToken: string, signal: AbortSignal, plan: RefreshPlan, includePolicies: boolean): Promise<ActivationSnapshotFetchResult> {
  assertFreshToken(graphToken, "graph");
  const [eligibleResult, instancesResult, requestsResult] = await Promise.allSettled([
    !plan.eligible ? [] : fetchAllPages<PimGroupApi>(
      graphApiUrl("/v1.0/identityGovernance/privilegedAccess/group/eligibilityScheduleInstances/filterByCurrentUser(on='principal')"),
      graphToken,
      signal
    ),
    !plan.active ? [] : fetchAllPages<PimGroupApi>(
      graphApiUrl("/v1.0/identityGovernance/privilegedAccess/group/assignmentScheduleInstances/filterByCurrentUser(on='principal')"),
      graphToken,
      signal
    ),
    !plan.active ? [] : fetchAllPages<PimGroupApi>(
      graphApiUrl("/v1.0/identityGovernance/privilegedAccess/group/assignmentScheduleRequests/filterByCurrentUser(on='principal')"),
      graphToken,
      signal
    )
  ]);
  if (eligibleResult.status === "rejected" && instancesResult.status === "rejected" && requestsResult.status === "rejected") {
    throw eligibleResult.reason;
  }
  const eligibleSchedules = eligibleResult.status === "fulfilled" ? eligibleResult.value : [];
  const activeSchedules = instancesResult.status === "fulfilled" ? instancesResult.value : [];
  const assignmentRequests = requestsResult.status === "fulfilled"
    ? requestsResult.value.filter((request) => getPendingActivationRequest(request)) : [];
  const groupIds = [
    ...new Set(
      [...eligibleSchedules, ...activeSchedules, ...assignmentRequests]
        .map((schedule) => schedule.groupId)
        .filter(Boolean) as string[]
    )
  ];
  const known = new Map<string, GroupInfo>();
  for (const item of plan.knownNames) {
    if (item.type === "pimGroup" && item.sourceName !== item.groupId) {
      known.set(item.groupId, { id: item.groupId, displayName: item.sourceName });
    }
  }
  const [newNames, policies] = await Promise.all([
    getGroupInfos(graphToken, groupIds.filter((id) => !known.has(id)), signal),
    includePolicies ? getPimGroupPolicyRequirementsBestEffort(
      graphToken,
      [...new Set(eligibleSchedules.map((item) => item.groupId).filter((id): id is string => Boolean(id)))],
      signal
    ) : undefined
  ]);
  const groupInfos = { ...Object.fromEntries(known), ...newNames };
  const eligible = eligibleSchedules.map((schedule) => {
    const item = normalizePimGroup(schedule, groupInfos[schedule.groupId || ""]);
    const policy = policies?.[item.groupId];
    return withKnownPolicy(item, policy?.[item.accessId] || policy?.default);
  });
  const active = getActivePimGroupInstanceItems(activeSchedules, groupInfos, {}).map(markActivationPolicyPending);
  const pending = getPimGroupPendingRequestItems(assignmentRequests, groupInfos, {}).map(markActivationPolicyPending);
  return {
    eligibleItems: eligible,
    activeItems: [...pending, ...active],
    ...(eligibleResult.status === "rejected" ? { eligibleError: sanitizeErrorMessage(eligibleResult.reason) } : {}),
    activeError: instancesResult.status === "rejected" ? sanitizeErrorMessage(instancesResult.reason)
      : requestsResult.status === "rejected" ? sanitizeErrorMessage(requestsResult.reason) : undefined
  };
}

function getActivePimGroupInstanceItems(
  instances: PimGroupApi[],
  groupInfos: Record<string, GroupInfo>,
  policyRequirements: Record<string, Record<string, Partial<ActivationRequirements>>>
): ActivationItem[] {
  const now = Date.now();
  return instances
    .map((schedule) => ({
      schedule,
      activeUntil: getActiveUntilFromScheduleInfo({ expiration: { endDateTime: schedule.endDateTime } })
        || getActiveUntilFromScheduleInfo(schedule.scheduleInfo)
    }))
    .filter(({ activeUntil }) => !activeUntil || Date.parse(activeUntil) > now)
    .flatMap<ActivationItem>(({ schedule, activeUntil }) => {
      const normalized = normalizePimGroup(schedule, groupInfos[schedule.groupId || ""]);
      const groupPolicy = policyRequirements[normalized.groupId];
      const item = applyActivationRequirements(normalized, groupPolicy?.[normalized.accessId] || groupPolicy?.default);
      const activeAssignmentType = normalizeActiveAssignmentType(schedule.assignmentType);
      const activeFrom = schedule.startDateTime || schedule.scheduleInfo?.startDateTime;
      const status = getAssignmentStatus(activeFrom, activeAssignmentType, now);
      if (!status) return [];
      const isSelfActivated = activeAssignmentType === "activated";
      return {
        ...item,
        status,
        activeAssignmentType,
        ...(activeFrom ? { activeFrom } : {}),
        assignmentScheduleId: isSelfActivated ? schedule.assignmentScheduleId : undefined,
        assignmentScheduleInstanceId: isSelfActivated ? schedule.id : undefined,
        ...(activeUntil ? { activeUntil } : {})
      };
    });
}

function getPimGroupPendingRequestItems(
  requests: PimGroupApi[],
  groupInfos: Record<string, GroupInfo>,
  policyRequirements: Record<string, Record<string, Partial<ActivationRequirements>>>
): ActivationItem[] {
  const now = Date.now();
  return requests.flatMap((request) => {
    const pending = getPendingActivationRequest(request, now);
    if (!pending) return [];
    const item = normalizePimGroup(request, groupInfos[request.groupId || ""]);
    const groupPolicy = policyRequirements[item.groupId];
    return {
      ...applyActivationRequirements(item, groupPolicy?.[item.accessId] || groupPolicy?.default),
      ...pending
    };
  });
}

async function getPimGroupPolicyRequirementsBestEffort(
  graphToken: string,
  groupIds: string[],
  signal?: AbortSignal
): Promise<Record<string, Record<string, Partial<ActivationRequirements>>>> {
  const entries = await mapWithConcurrency(
    groupIds,
    4,
    async (groupId) => {
      try {
        const query = new URLSearchParams({
          "$filter": `scopeId eq '${escapeODataString(groupId)}' and scopeType eq 'Group'`,
          "$expand": "policy($expand=rules)"
        });
        const assignments = await fetchAllPages<RoleManagementPolicyAssignmentApi>(
          graphApiUrl(`/beta/policies/roleManagementPolicyAssignments?${query.toString()}`),
          graphToken,
          signal
        );
        return [groupId, buildPimGroupPolicyRequirementMap(assignments)] as const;
      } catch {
        return [groupId, {}] as const;
      }
    }
  );
  return Object.fromEntries(entries);
}

async function getGroupInfos(graphToken: string, groupIds: string[], signal?: AbortSignal): Promise<Record<string, GroupInfo>> {
  const report = captureDecisionTrace();
  const groupUrl = (id: string) => `/groups/${encodePathSegment(id)}?$select=id,displayName,description,mail`;
  const scope = (id: string) => ({ token: graphToken, url: graphApiUrl(`/v1.0${groupUrl(id)}`) });
  const ids = [...new Set(groupIds.filter(Boolean))];
  const delayed = await mapWithConcurrency(ids, GRAPH_BATCH_REQUEST_LIMIT, (id) => readBackoffMs(scope(id)));
  const uniqueIds = ids.filter((_, index) => !delayed[index]);
  if (ids.length > uniqueIds.length) {
    report(() => traceDecision({ operation: "groups", target: "pimGroup", outcome: "cooldown", count: ids.length - uniqueIds.length }));
  }
  const entries = await mapWithConcurrency(
    chunkItems(uniqueIds, GRAPH_BATCH_REQUEST_LIMIT),
    3,
    async (batchIds) => {
      const fallbackEntries = batchIds.map((groupId) => [groupId, { id: groupId, displayName: groupId }] as const);
      try {
        const response = await fetchGraphBatch<GroupInfo>(
          batchIds.map((groupId, index) => ({
            id: String(index),
            method: "GET",
            url: groupUrl(groupId)
          })),
          graphToken,
          signal
        );
        const responsesById = new Map((response.responses || []).map((item) => [item.id, item]));
        return await Promise.all(batchIds.map(async (groupId, index) => {
          const item = responsesById.get(String(index));
          const group = item?.status && item.status >= 200 && item.status < 300 ? item.body : undefined;
          if (group?.id) return [groupId, group] as const;
          if (item?.status === 429 || (item?.status !== undefined && item.status >= 500)) {
            const retryAfter = Object.entries(item.headers || {}).find(([key]) => key.toLowerCase() === "retry-after")?.[1];
            try {
              const error = new MicrosoftApiError("Group metadata temporarily unavailable.", item.status, undefined, retryAfter);
              await rememberReadBackoff(error, scope(groupId));
              const subject = accountSubject(graphToken);
              const retried = await retryFailedRead(
                error,
                () => fetchJsonOnce<GroupInfo>(
                  scope(groupId).url,
                  graphToken,
                  signal,
                  subject
                ),
                signal,
                scope(groupId).url,
                subject,
                report
              );
              if (retried.id) return [groupId, retried] as const;
            } catch {
              // Keep the stable local ID fallback below.
            }
          }
          return [groupId, { id: groupId, displayName: groupId }] as const;
        }));
      } catch {
        return fallbackEntries;
      }
    }
  );
  return Object.fromEntries(entries.flat());
}

async function getAzureRoles(azureManagementToken: string, signal?: AbortSignal): Promise<ActivationItem[]> {
  assertFreshToken(azureManagementToken, "azureManagement");
  const scopeResult = await getAzureRoleScopes(azureManagementToken, signal);
  const result = await getAzureRolesForScopes(azureManagementToken, scopeResult.scopes, true, signal);
  return returnOrThrowPartialAzureData(result, scopeResult.warnings, "eligible Azure roles");
}

async function getAzureRoleSnapshot(azureManagementToken: string, signal: AbortSignal, plan: RefreshPlan, includePolicies: boolean): Promise<ActivationSnapshotFetchResult> {
  assertFreshToken(azureManagementToken, "azureManagement");
  const scopeResult = await getAzureRoleScopes(azureManagementToken, signal);
  const [eligibleResult, activeResult] = await Promise.allSettled([
    !plan.eligible ? { items: [], warnings: [] } : getAzureRolesForScopes(azureManagementToken, scopeResult.scopes, includePolicies, signal),
    !plan.active ? { items: [], warnings: [] } : getActiveAzureRolesForScopes(azureManagementToken, scopeResult.scopes, signal)
  ]);
  if (eligibleResult.status === "rejected" && activeResult.status === "rejected") {
    throw eligibleResult.reason;
  }
  const eligible = eligibleResult.status === "fulfilled" ? eligibleResult.value : { items: [], warnings: [] };
  const active = activeResult.status === "fulfilled" ? activeResult.value : { items: [], warnings: [] };
  return {
    eligibleItems: includePolicies ? eligible.items : eligible.items.map(markActivationPolicyPending),
    activeItems: active.items.map(markActivationPolicyPending),
    eligibleError: eligibleResult.status === "rejected"
      ? sanitizeErrorMessage(eligibleResult.reason)
      : formatAzurePartialWarning([...scopeResult.warnings, ...eligible.warnings], "eligible Azure roles"),
    activeError: activeResult.status === "rejected"
      ? sanitizeErrorMessage(activeResult.reason)
      : formatAzurePartialWarning([...scopeResult.warnings, ...active.warnings], "active Azure roles")
  };
}

async function getAzureRolesForScopes(
  azureManagementToken: string,
  scopes: AzureRoleScope[],
  includePolicies = true,
  signal?: AbortSignal
): Promise<AzureRoleLoadResult> {
  const report = captureDecisionTrace();
  const roleGroups = await mapWithConcurrencySettled(
    scopes,
    4,
    async (scope) => {
      const roles = await fetchAllPages<AzureRoleApi>(
        azureManagementUrl(
          `${scope.scope}/providers/Microsoft.Authorization/roleEligibilityScheduleInstances?api-version=2020-10-01&$filter=asTarget()`
        ),
        azureManagementToken,
        signal
      );
      return roles.map((role) => normalizeAzureRole(withAzureScopeContext(role, scope)));
    }
  );

  report(() => traceAzureScopes("eligibleScopes", roleGroups));
  assertAtLeastOneAzureScopeSucceeded(roleGroups, "eligible Azure roles");
  const items = dedupeItems(roleGroups.flatMap((group) => (group.status === "fulfilled" ? group.value : [])));
  const itemsWithPolicies = includePolicies ? await applyAzureRolePolicyRequirements(items, azureManagementToken, signal) : items;
  return {
    items: await applyAzureRoleDefinitionMetadata(itemsWithPolicies, azureManagementToken, signal),
    warnings: getAzureScopeWarnings(roleGroups, scopes)
  };
}

async function applyAzureRolePolicyRequirements(items: ActivationItem[], token: string, signal?: AbortSignal): Promise<ActivationItem[]> {
  const azureItems = items.filter((item): item is Extract<ActivationItem, { type: "azureRole" }> => item.type === "azureRole");
  const uniqueScopes = [...new Set(azureItems.map((item) => item.scope))];
  const policyEntries = await mapWithConcurrency(
    uniqueScopes,
    4,
    async (scope) => {
      try {
        const assignments = await fetchAllPages<RoleManagementPolicyAssignmentApi>(
          azureManagementUrl(`${scope}/providers/Microsoft.Authorization/roleManagementPolicyAssignments?api-version=2020-10-01`),
          token,
          signal
        );
        return [scope, buildRolePolicyRequirementMap(assignments)] as const;
      } catch {
        return [scope, {}] as const;
      }
    }
  );
  const requirementsByScope = Object.fromEntries(policyEntries);

  return items.map((item) => {
    if (item.type !== "azureRole") {
      return item;
    }

    const scopeRequirements = requirementsByScope[item.scope] || {};
    const requirements = getRoleDefinitionLookupKeys(item.roleDefinitionId)
      .map((key) => scopeRequirements[key])
      .find(Boolean);
    return withKnownPolicy(item, requirements);
  });
}

async function getSubscriptions(token: string, signal?: AbortSignal): Promise<Array<{ subscriptionId: string; displayName: string }>> {
  return fetchAllPages<Array<{ subscriptionId: string; displayName: string }>[number]>(
    azureManagementUrl("/subscriptions?api-version=2020-01-01"),
    token,
    signal
  );
}

async function getAzureRoleScopes(token: string, signal?: AbortSignal): Promise<AzureRoleScopeResult> {
  const report = captureDecisionTrace();
  const [subscriptions, managementGroups] = await Promise.allSettled([
    getSubscriptions(token, signal),
    fetchAllPages<AzureManagementGroupApi>(
      azureManagementUrl("/providers/Microsoft.Management/managementGroups?api-version=2020-05-01"),
      token,
      signal
    )
  ]);
  report(() => traceAzureScopes("discovery", [subscriptions, managementGroups]));
  if (subscriptions.status === "rejected" && managementGroups.status === "rejected") {
    throw new Error(`Unable to enumerate Azure scopes. ${sanitizeErrorMessage(subscriptions.reason)}`.trim());
  }
  const scopes: AzureRoleScope[] = [
    ...(subscriptions.status === "fulfilled" ? subscriptions.value.map((subscription) => ({
      scope: `/subscriptions/${subscription.subscriptionId}`,
      displayName: subscription.displayName || subscription.subscriptionId,
      subscriptionId: subscription.subscriptionId
    })) : []),
    ...(managementGroups.status === "fulfilled" ? managementGroups.value.flatMap((group) => {
      const name = group.name || group.id?.split("/").filter(Boolean).at(-1);
      return name ? [{
        scope: `/providers/Microsoft.Management/managementGroups/${name}`,
        displayName: group.properties?.displayName || name
      }] : [];
    }) : [])
  ];
  const warnings = [
    ...(subscriptions.status === "rejected"
      ? [`Azure subscriptions could not be enumerated: ${sanitizeErrorMessage(subscriptions.reason)}`]
      : []),
    ...(managementGroups.status === "rejected"
      ? [`Azure management groups could not be enumerated: ${sanitizeErrorMessage(managementGroups.reason)}`]
      : [])
  ];
  const dedupedScopes = dedupeAzureScopes(scopes);
  if (!dedupedScopes.length) {
    throw new Error("Azure returned no accessible subscriptions or management groups for the captured portal token.");
  }
  return { scopes: dedupedScopes, warnings };
}

async function getActiveDirectoryRoles(graphToken: string, signal?: AbortSignal): Promise<ActivationItem[]> {
  assertFreshToken(graphToken, "graph");
  const [instancesResult, requestsResult] = await Promise.allSettled([
    fetchDirectoryActiveInstances(graphToken, signal),
    fetchAllPages<DirectoryRoleApi>(
      graphApiUrl("/v1.0/roleManagement/directory/roleAssignmentScheduleRequests/filterByCurrentUser(on='principal')"),
      graphToken,
      signal
    )
  ]);
  if (instancesResult.status === "rejected") throw instancesResult.reason;
  const instances = instancesResult.value;
  const requests = requestsResult.status === "fulfilled"
    ? requestsResult.value.filter((request) => getPendingActivationRequest(request)) : [];
  const [definitions, scopeNames] = await Promise.all([
    getDirectoryRoleDefinitionsBestEffort(graphToken, signal),
    getDirectoryScopeNamesBestEffort(graphToken, [...instances, ...requests], signal)
  ]);
  const items = [
    ...getDirectoryRolePendingRequestItems(requests, definitions, scopeNames),
    ...getDirectoryRoleActiveInstanceItems(instances, definitions, scopeNames)
  ];
  if (requestsResult.status === "rejected") throw new PartialActivationDataError(sanitizeErrorMessage(requestsResult.reason), items);
  return items;
}

function fetchDirectoryActiveInstances(graphToken: string, signal?: AbortSignal): Promise<DirectoryRoleApi[]> {
  return fetchAllPages<DirectoryRoleApi>(
    graphApiUrl("/v1.0/roleManagement/directory/roleAssignmentScheduleInstances/filterByCurrentUser(on='principal')?$expand=roleDefinition"),
    graphToken,
    signal
  );
}

async function getActiveAzureRoles(azureManagementToken: string, signal?: AbortSignal): Promise<ActivationItem[]> {
  assertFreshToken(azureManagementToken, "azureManagement");
  const scopeResult = await getAzureRoleScopes(azureManagementToken, signal);
  const result = await getActiveAzureRolesForScopes(azureManagementToken, scopeResult.scopes, signal);
  return returnOrThrowPartialAzureData(result, scopeResult.warnings, "active Azure roles");
}

async function getActiveAzureRolesForScopes(
  azureManagementToken: string,
  scopes: AzureRoleScope[],
  signal?: AbortSignal,
  enrichRoleDefinitions = true,
  checking?: ActivationItem | TrackedPimRequest
): Promise<AzureRoleLoadResult> {
  const report = captureDecisionTrace();
  const now = Date.now();
  const roleGroups = await mapWithConcurrencySettled(
    scopes,
    4,
    async (scope) => {
      const roles = await fetchAllPages<AzureRoleApi>(
        azureManagementUrl(
          `${scope.scope}/providers/Microsoft.Authorization/roleAssignmentScheduleInstances?api-version=2020-10-01&$filter=asTarget()`
        ),
        azureManagementToken,
        signal,
        checking
      );
      return roles
        .map((role) => ({
          role,
          activeUntil: getActiveUntilFromScheduleInfo({ expiration: { endDateTime: role.properties?.endDateTime } })
        }))
        .filter(({ activeUntil }) => !activeUntil || Date.parse(activeUntil) > now)
        .flatMap<ActivationItem>(({ role, activeUntil }) => {
          const item = normalizeAzureRole(withAzureScopeContext(role, scope));
          const activeAssignmentType = normalizeActiveAssignmentType(role.properties?.assignmentType);
          const status = getAssignmentStatus(role.properties?.startDateTime, activeAssignmentType, now);
          if (!status) return [];
          const isSelfActivated = activeAssignmentType === "activated";
          return {
            ...item,
            status,
            activeAssignmentType,
            ...(role.properties?.startDateTime ? { activeFrom: role.properties.startDateTime } : {}),
            assignmentScheduleId: isSelfActivated ? item.assignmentScheduleId : undefined,
            assignmentScheduleInstanceId: isSelfActivated ? item.assignmentScheduleInstanceId : undefined,
            ...(activeUntil ? { activeUntil } : {})
          };
        });
    }
  );

  report(() => traceAzureScopes("activeScopes", roleGroups));
  assertAtLeastOneAzureScopeSucceeded(roleGroups, "active Azure roles");
  const items = roleGroups.flatMap((group) => group.status === "fulfilled" ? group.value : []);
  return {
    items: enrichRoleDefinitions ? await applyAzureRoleDefinitionMetadata(dedupeItems(items), azureManagementToken, signal) : items,
    warnings: getAzureScopeWarnings(roleGroups, scopes)
  };
}

function assertAtLeastOneAzureScopeSucceeded<T>(
  results: Array<PromiseSettledResult<T>>,
  operation: string
): void {
  if (results.length && results.every((result) => result.status === "rejected")) {
    const firstError = results.find((result): result is PromiseRejectedResult => result.status === "rejected")?.reason;
    throw new Error(`Unable to load ${operation} data from any subscription. ${sanitizeErrorMessage(firstError)}`.trim());
  }
}

function withAzureScopeContext(role: AzureRoleApi, scope: AzureRoleScope): AzureRoleApi {
  const expandedProperties = role.properties?.expandedProperties || {};
  return {
    ...role,
    ...(scope.subscriptionId ? { subscriptionId: scope.subscriptionId, subscriptionName: scope.displayName } : {}),
    properties: {
      ...role.properties,
      scope: role.properties?.scope || scope.scope,
      expandedProperties: {
        ...expandedProperties,
        scope: expandedProperties.scope || {
          id: scope.scope,
          displayName: scope.displayName,
          type: scope.subscriptionId ? "subscription" : "managementGroup"
        }
      }
    }
  };
}

function dedupeAzureScopes(scopes: AzureRoleScope[]): AzureRoleScope[] {
  return [...new Map(scopes.map((scope) => [scope.scope.toLowerCase(), scope])).values()];
}

function getAzureScopeWarnings<T>(results: Array<PromiseSettledResult<T>>, scopes: AzureRoleScope[]): string[] {
  return results.flatMap((result, index) => result.status === "rejected"
    ? [`${scopes[index]?.displayName || scopes[index]?.scope || "Azure scope"}: ${sanitizeErrorMessage(result.reason)}`]
    : []);
}

function formatAzurePartialWarning(warnings: string[], operation: string): string | undefined {
  const unique = [...new Set(warnings.filter(Boolean))];
  return unique.length
    ? `Some ${operation} data could not be loaded (${unique.length} scope issue${unique.length === 1 ? "" : "s"}). ${unique.slice(0, 3).join(" ")}`
    : undefined;
}

function returnOrThrowPartialAzureData(
  result: AzureRoleLoadResult,
  discoveryWarnings: string[],
  operation: string
): ActivationItem[] {
  const warning = formatAzurePartialWarning([...discoveryWarnings, ...result.warnings], operation);
  if (warning) throw new PartialActivationDataError(warning, result.items);
  return result.items;
}

async function applyAzureRoleDefinitionMetadata(items: ActivationItem[], token: string, signal?: AbortSignal): Promise<ActivationItem[]> {
  const azureItems = items.filter((item): item is Extract<ActivationItem, { type: "azureRole" }> => item.type === "azureRole");
  const definitionIds = [...new Set(azureItems.map((item) => item.roleDefinitionId))];

  if (!definitionIds.length) {
    return items;
  }

  const definitions: Record<string, AzureRoleDefinitionInfo> = Object.fromEntries(
    await mapWithConcurrency(
      definitionIds,
      6,
      async (roleDefinitionId) => {
        try {
          const definition = await fetchJson<AzureRoleDefinitionResponse>(
            azureManagementUrl(`${roleDefinitionId}?api-version=2022-04-01`),
            token,
            signal
          );
          return [
            roleDefinitionId,
            {
              displayName: definition.properties?.roleName || roleDefinitionId.split("/").at(-1) || roleDefinitionId,
              isPrivileged: isPrivilegedAzureRoleDefinition(definition)
            }
          ] as const;
        } catch {
          return [
            roleDefinitionId,
            {
              displayName: roleDefinitionId.split("/").at(-1) || roleDefinitionId
            }
          ] as const;
        }
      }
    )
  );

  return items.map((item) => {
    if (item.type !== "azureRole") {
      return item;
    }
    const definition = definitions[item.roleDefinitionId];
    if (!definition) {
      return item;
    }
    const displayName = item.displayName === item.roleDefinitionId.split("/").at(-1) ? definition.displayName : item.displayName;
    return {
      ...item,
      ...(displayName ? { sourceName: displayName, displayName } : {}),
      ...(typeof definition.isPrivileged === "boolean" ? { isPrivileged: definition.isPrivileged } : {})
    };
  });
}

async function getActivePimGroups(graphToken: string, signal?: AbortSignal): Promise<ActivationItem[]> {
  assertFreshToken(graphToken, "graph");
  const [schedulesResult, requestsResult] = await Promise.allSettled([
    fetchPimGroupActiveInstances(graphToken, signal),
    fetchAllPages<PimGroupApi>(
      graphApiUrl("/v1.0/identityGovernance/privilegedAccess/group/assignmentScheduleRequests/filterByCurrentUser(on='principal')"),
      graphToken,
      signal
    )
  ]);
  if (schedulesResult.status === "rejected") throw schedulesResult.reason;
  const schedules = schedulesResult.value;
  const assignmentRequests = requestsResult.status === "fulfilled"
    ? requestsResult.value.filter((request) => getPendingActivationRequest(request)) : [];
  const groupIds = [
    ...new Set(
      [...schedules, ...assignmentRequests]
        .map((schedule) => schedule.groupId)
        .filter(Boolean) as string[]
    )
  ];
  const [groupInfos, policyRequirements] = await Promise.all([
    getGroupInfos(graphToken, groupIds, signal),
    getPimGroupPolicyRequirementsBestEffort(graphToken, groupIds, signal)
  ]);
  const active = getActivePimGroupInstanceItems(schedules, groupInfos, policyRequirements);
  const items = [...getPimGroupPendingRequestItems(assignmentRequests, groupInfos, policyRequirements), ...active];
  if (requestsResult.status === "rejected") throw new PartialActivationDataError(sanitizeErrorMessage(requestsResult.reason), items);
  return items;
}

function fetchPimGroupActiveInstances(graphToken: string, signal?: AbortSignal): Promise<PimGroupApi[]> {
  return fetchAllPages<PimGroupApi>(
    graphApiUrl("/v1.0/identityGovernance/privilegedAccess/group/assignmentScheduleInstances/filterByCurrentUser(on='principal')"),
    graphToken,
    signal
  );
}

async function activateItems(
  items: ActivationItem[],
  durationHours: number,
  justification: string,
  ticketInfo: TicketInfo,
  bundleName?: string,
  options: ActivationSubmissionOptions = {}
): Promise<ActivationResponse> {
  const report = captureDecisionTrace();
  if (!items.length) {
    throw new Error("Select at least one item to activate.");
  }
  const requiresJustification = items.some((item) => item.activationRequirements?.justification !== false);
  if (requiresJustification && !justification.trim()) {
    throw new Error("A justification is required.");
  }
  if (durationHours <= 0) {
    throw new Error("Duration must be greater than 0.");
  }

  // Eligibility can remain cached for longer than the policy we trust at submission.
  // Refresh only the selected stale items. The write and its validation are never retried here.
  const [tokens, cache] = await Promise.all([getStoredTokens(), loadDataCache()]);
  const tokenStatus = buildTokenStatus(tokens);
  const toVerify = items.filter((item) => {
    // A prepared item restored after worker restart predates any concurrent cache refresh.
    if (options.revalidatePolicy) return true;
    // Let the normal portal-recovery path handle a missing or expired credential.
    if (!hasRequiredPortalToken(item.type, tokenStatus)) return false;
    const source = cache.eligibleByTarget?.[item.type];
    return item.activationPolicyState === "pending" || (source && !isCacheEntryFresh(
      source, DEFAULT_ACTIVE_CACHE_TTL_MS, Date.now(), buildTargetCacheKey(tokenStatus, item.type)
    ));
  });
  if (toVerify.length) {
    const checked = await enrichActivationPolicies(toVerify, tokens);
    if (checked.some((item) => item.activationPolicyState !== "ready")) {
      throw new Error("QuickPIM++ could not verify the selected activation policy. Refresh access and retry.");
    }
    const byIdentity = new Map(checked.map((item) => [getActivationItemIdentity(item), item]));
    items = items.map((item) => byIdentity.get(getActivationItemIdentity(item)) ?? item);
    validateQuickPimMessage({ action: "activateItems", items, durationHours, justification, ticketInfo, operationId: options.operationId || "policy-check" });
  }
  const submittedAt = new Date().toISOString();
  const startDateTime = options.startDateTime || submittedAt;
  const executions = await mapWithConcurrency(
    items,
    4,
    async (item) => {
      let microsoftAccepted = false;
      let actualWriteStarted = false;
      let acceptedRequestId: string | undefined;
      try {
        return await runWithActivationItemLock(item, async () => {
          const request = buildActivationRequest(item, durationHours, justification.trim(), ticketInfo, startDateTime);
          assertAllowedApiUrl(request.endpoint, request.tokenKind);
          const token = getTokenForActivation(tokens, item, request.tokenKind);
          if (!token) {
            throw createPortalAccessRequiredError(item, request.tokenKind, "activation");
          }
          assertRequestTokenReady(item, token, request.tokenKind, "activation", report);
          assertTokenCanActivate(item, token, request.tokenKind);

          const validationRequest = buildActivationValidationRequest(item, durationHours, justification.trim(), ticketInfo, startDateTime);
          if (validationRequest) {
            assertAllowedApiUrl(validationRequest.endpoint, validationRequest.tokenKind);
          }

          const data = await runWithActivationPreflight(
            item,
            validationRequest ? () => sendActivationRequest(validationRequest, token, item, "validation") : undefined,
            async () => {
              if (options.operationId) {
                await updateRequestOperationItem(options.operationId, item.id, {
                  state: "sending", itemName: item.displayName, itemType: item.type,
                  ...(item.tenantId ? { tenantId: item.tenantId } : {})
                });
              }
              actualWriteStarted = true;
              return sendActivationRequest(request, token, item, "activate");
            }
          );
          const requestId = getResponseIdentifier(data.payload, request, data.location);
          microsoftAccepted = true;
          acceptedRequestId = requestId;
          const trackedRequest = requestId
            ? createTrackedPimRequest({
              item,
              action: "activate",
              requestId,
              operationId: options.operationId,
              payload: data.payload,
              requestedAt: submittedAt,
              scheduledStartAt: startDateTime,
              durationHours,
              justification: justification.trim(),
              ticketInfo,
              bundleName,
              continuationOfRequestId: options.continuationOfRequestId,
              tenantId: getTokenTenantId(token)
            })
            : undefined;
          if (options.operationId) {
            await updateRequestOperationItem(options.operationId, item.id, {
              state: "accepted",
              itemName: item.displayName,
              itemType: item.type,
              ...(getTokenTenantId(token) ? { tenantId: getTokenTenantId(token) } : {}),
              ...(requestId ? { requestId } : {}),
              ...(trackedRequest ? { pendingTrackedRequest: trackedRequest } : {}),
              result: {
                itemId: item.id,
                itemName: item.displayName,
                success: true,
                ...(requestId ? { requestId } : {}),
                requestStatus: trackedRequest?.status || "submitted"
              }
            });
          }
          const trackingStored = trackedRequest
            ? await persistTrackedSubmissionsBestEffort([trackedRequest])
            : false;
          report(() => traceItem(item, "activate", trackedRequest?.status ?? "submitted"));
          if (options.operationId) {
            await updateRequestOperationItem(options.operationId, item.id, {
              state: trackingStored ? "tracking" : "accepted",
              itemName: item.displayName,
              itemType: item.type,
              ...(getTokenTenantId(token) ? { tenantId: getTokenTenantId(token) } : {}),
              ...(requestId ? { requestId } : {}),
              ...(trackedRequest && trackingStored ? { trackedRequestId: trackedRequest.id } : {}),
              pendingTrackedRequest: trackingStored ? undefined : trackedRequest
            });
          }
          return {
            result: {
              itemId: item.id,
              itemName: item.displayName,
              success: true,
              requestId,
              requestStatus: trackedRequest?.status || "submitted",
              ...(!requestId || !trackingStored ? { trackingUnavailable: true } : {})
            },
            trackedRequest
          };
        });
      } catch (error) {
        const accessRecoveryTarget = getPortalAccessRecoveryTarget(error, item);
        const detail = sanitizeErrorMessage(error);
        const outcomeUnknown = microsoftAccepted || (actualWriteStarted && isAmbiguousMicrosoftWriteFailure(detail, Boolean(accessRecoveryTarget)));
        report(() => traceItem(item, "activate", outcomeUnknown ? "uncertain"
          : error instanceof PortalAccessRequiredError ? "needsPortalRefresh" : classifyAccessFailure(detail)));
        const result: ActivationResult = {
          itemId: item.id,
          itemName: item.displayName,
          success: false,
          ...(acceptedRequestId ? { requestId: acceptedRequestId } : {}),
          error: outcomeUnknown ? formatUnknownWriteOutcome(detail) : detail,
          ...(accessRecoveryTarget ? { accessRecoveryTarget } : {}),
          ...(outcomeUnknown ? { outcomeUnknown: true } : {})
        };
        if (options.operationId) {
          await updateRequestOperationItem(options.operationId, item.id, {
            state: outcomeUnknown ? "uncertain" : "terminal",
            itemName: item.displayName,
            itemType: item.type,
            ...(item.tenantId ? { tenantId: item.tenantId } : {}),
            ...(acceptedRequestId ? { requestId: acceptedRequestId } : {}),
            result,
            error: result.error
          }).catch(() => undefined);
        }
        return {
          result,
          trackedRequest: undefined
        };
      }
    }
  );
  const results = executions.map((execution) => execution.result);
  const errors = results.filter((result) => !result.success);
  return {
    success: errors.length === 0,
    results,
    errors
  };
}

async function sendActivationRequest(
  request: ActivationRequest, token: string, item: ActivationItem, write: "activate" | "deactivate" | "validation"
): Promise<ActivationWriteResponse> {
  return fetchMicrosoftApi(request.endpoint, {
    method: request.method,
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json"
    },
    body: JSON.stringify(request.body)
  }, MICROSOFT_API_WRITE_TIMEOUT_MS, async (response) => {
    if (!response.ok) throw await readMicrosoftApiError(response);
    return { payload: await safeJson(response), location: getAllowedResponseLocation(response) };
  }, undefined, fetch, { subject: traceSubject(item), write });
}

async function deactivateItems(
  items: ActivationItem[],
  justification: string,
  ticketInfo: TicketInfo,
  options: ActivationSubmissionOptions = {}
): Promise<ActivationResponse> {
  const report = captureDecisionTrace();
  if (!items.length) {
    throw new Error("Select at least one active item to deactivate.");
  }

  const tokens = await getStoredTokens();
  const startDateTime = new Date().toISOString();
  const executions = await mapWithConcurrency(
    items,
    4,
    async (item) => {
      let microsoftAccepted = false;
      let actualWriteStarted = false;
      let acceptedRequestId: string | undefined;
      try {
        return await runWithActivationItemLock(item, async () => {
          const request = buildDeactivationRequest(item, justification.trim(), ticketInfo, startDateTime);
          assertAllowedApiUrl(request.endpoint, request.tokenKind);
          const token = getTokenForActivation(tokens, item, request.tokenKind);
          if (!token) {
            throw createPortalAccessRequiredError(item, request.tokenKind, "deactivation");
          }
          assertRequestTokenReady(item, token, request.tokenKind, "deactivation", report);
          assertTokenCanActivate(item, token, request.tokenKind, "deactivation");
          if (options.operationId) {
            await updateRequestOperationItem(options.operationId, item.id, {
              state: "sending", itemName: item.displayName, itemType: item.type,
              ...(item.tenantId ? { tenantId: item.tenantId } : {})
            });
          }
          actualWriteStarted = true;
          const data = await sendActivationRequest(request, token, item, "deactivate");
          const requestId = getResponseIdentifier(data.payload, request, data.location);
          microsoftAccepted = true;
          acceptedRequestId = requestId;
          const trackedRequest = requestId
            ? createTrackedPimRequest({
              item,
              action: "deactivate",
              requestId,
              operationId: options.operationId,
              payload: data.payload,
              requestedAt: startDateTime,
              justification: justification.trim(),
              ticketInfo,
              tenantId: getTokenTenantId(token)
            })
            : undefined;
          if (options.operationId) {
            await updateRequestOperationItem(options.operationId, item.id, {
              state: "accepted",
              itemName: item.displayName,
              itemType: item.type,
              ...(getTokenTenantId(token) ? { tenantId: getTokenTenantId(token) } : {}),
              ...(requestId ? { requestId } : {}),
              ...(trackedRequest ? { pendingTrackedRequest: trackedRequest } : {}),
              result: {
                itemId: item.id,
                itemName: item.displayName,
                success: true,
                ...(requestId ? { requestId } : {}),
                requestStatus: trackedRequest?.status || "submitted"
              }
            });
          }
          const trackingStored = trackedRequest
            ? await persistTrackedSubmissionsBestEffort([trackedRequest])
            : false;
          report(() => traceItem(item, "deactivate", trackedRequest?.status ?? "submitted"));
          if (options.operationId) {
            await updateRequestOperationItem(options.operationId, item.id, {
              state: trackingStored ? "tracking" : "accepted",
              itemName: item.displayName,
              itemType: item.type,
              ...(getTokenTenantId(token) ? { tenantId: getTokenTenantId(token) } : {}),
              ...(requestId ? { requestId } : {}),
              ...(trackedRequest && trackingStored ? { trackedRequestId: trackedRequest.id } : {}),
              pendingTrackedRequest: trackingStored ? undefined : trackedRequest
            });
          }
          return {
            result: {
              itemId: item.id,
              itemName: item.displayName,
              success: true,
              requestId,
              requestStatus: trackedRequest?.status || "submitted",
              ...(!requestId || !trackingStored ? { trackingUnavailable: true } : {})
            },
            trackedRequest
          };
        });
      } catch (error) {
        const accessRecoveryTarget = getPortalAccessRecoveryTarget(error, item);
        const detail = sanitizeErrorMessage(error);
        if (!microsoftAccepted && !options.suppressDeactivationRetryOffer
          && error instanceof MicrosoftApiError && [400, 409].includes(error.status)
          && isMinimumActiveDurationMessage(error.message)) {
          report(() => traceItem(item, "deactivate", "minimumDuration"));
          const request = buildDeactivationRequest(item, justification.trim(), ticketInfo);
          const token = getTokenForActivation(tokens, item, request.tokenKind);
          const tenantId = token ? getTokenTenantId(token) : undefined;
          if (tenantId) await offerDeactivationRetry({ ...item, tenantId }, justification.trim(), ticketInfo).catch(() => undefined);
        }
        const outcomeUnknown = microsoftAccepted || (actualWriteStarted && isAmbiguousMicrosoftWriteFailure(detail, Boolean(accessRecoveryTarget)));
        report(() => traceItem(item, "deactivate", outcomeUnknown ? "uncertain"
          : error instanceof PortalAccessRequiredError ? "needsPortalRefresh" : classifyAccessFailure(detail)));
        const result: ActivationResult = {
          itemId: item.id,
          itemName: item.displayName,
          success: false,
          ...(acceptedRequestId ? { requestId: acceptedRequestId } : {}),
          error: outcomeUnknown ? formatUnknownWriteOutcome(detail) : detail,
          ...(accessRecoveryTarget ? { accessRecoveryTarget } : {}),
          ...(outcomeUnknown ? { outcomeUnknown: true } : {})
        };
        if (options.operationId) {
          await updateRequestOperationItem(options.operationId, item.id, {
            state: outcomeUnknown ? "uncertain" : "terminal",
            itemName: item.displayName,
            itemType: item.type,
            ...(item.tenantId ? { tenantId: item.tenantId } : {}),
            ...(acceptedRequestId ? { requestId: acceptedRequestId } : {}),
            result,
            error: result.error
          }).catch(() => undefined);
        }
        return {
          result,
          trackedRequest: undefined
        };
      }
    }
  );
  const results = executions.map((execution) => execution.result);
  const errors = results.filter((result) => !result.success);
  return {
    success: errors.length === 0,
    results,
    errors
  };
}

function assertTokenCanActivate(item: ActivationItem, token: string, tokenKind: TokenKind, operation = "activation"): void {
  if (tokenKind !== "graph" || item.type === "azureRole") {
    return;
  }

  const target: GraphTokenTarget = item.type === "pimGroup" ? "pimGroup" : "directoryRole";
  const decoded = decodeToken(token);
  if (!decoded || hasGraphActivationScope(decoded, target)) {
    return;
  }

  const label = target === "pimGroup" ? "PIM group" : "Entra role";
  const requiredScopes = getRequiredGraphActivationScopes(target).join(" or ");
  throw new PortalAccessRequiredError(
    target,
    `${label} ${operation} needs a stronger Microsoft Graph portal token with ${requiredScopes}.`
  );
}

function assertRequestTokenReady(
  item: ActivationItem,
  token: string,
  tokenKind: TokenKind,
  operation: "activation" | "deactivation",
  report = captureDecisionTrace()
): void {
  const validation = validateCapturedToken(
    token,
    tokenKind,
    Date.now() + MICROSOFT_API_WRITE_TOKEN_MIN_VALIDITY_MS
  );
  if (!validation.ok) {
    throw createPortalAccessRequiredError(item, tokenKind, operation);
  }

  const principalId = validation.decoded.oid;
  if (typeof principalId !== "string" || principalId.toLowerCase() !== item.principalId.toLowerCase()) {
    report(() => traceItem(item, "recovery", "accountMismatch"));
    throw new Error("The selected role belongs to another signed-in account. Refresh role data before retrying.");
  }
  const tenantId = validation.decoded.tid;
  if (!item.tenantId || typeof tenantId !== "string" || tenantId.toLowerCase() !== item.tenantId.toLowerCase()) {
    report(() => traceItem(item, "recovery", "accountMismatch"));
    throw new Error("The selected role belongs to another Microsoft tenant. Refresh role data before retrying.");
  }
}

class PortalAccessRequiredError extends Error {
  constructor(
    readonly target: AccessSetupTarget,
    message: string
  ) {
    super(message);
    this.name = "PortalAccessRequiredError";
  }
}

function createPortalAccessRequiredError(
  item: ActivationItem,
  tokenKind: TokenKind,
  operation: "activation" | "deactivation"
): PortalAccessRequiredError {
  const target: AccessSetupTarget = tokenKind === "azureManagement"
    ? "azureRole"
    : item.type === "pimGroup"
      ? "pimGroup"
      : "directoryRole";
  const label = target === "azureRole" ? "Azure role" : target === "pimGroup" ? "PIM group" : "Entra role";
  const tokenLabel = target === "azureRole" ? "Azure Management" : "Microsoft Graph";
  return new PortalAccessRequiredError(target, `${label} ${operation} needs a fresh ${tokenLabel} portal token.`);
}

function getPortalAccessRecoveryTarget(
  error: unknown,
  item: ActivationItem
): AccessSetupTarget | undefined {
  if (error instanceof PortalAccessRequiredError) {
    return error.target;
  }
  if (!isFreshPortalTokenRequired(sanitizeErrorMessage(error))) {
    return undefined;
  }
  return item.type;
}

function getTokenForActivation(tokens: StoredTokens, item: ActivationItem, tokenKind: TokenKind): string | undefined {
  if (tokenKind === "azureManagement") {
    return tokens.azureManagementToken;
  }
  if (item.type === "pimGroup") {
    return getGraphTokenForTarget(tokens, "pimGroup");
  }
  return getGraphTokenForTarget(tokens, "directoryRole");
}

function accountSubject(token: string) {
  // Decode only with consent. Do not retain tokens or build a lookup table.
  return traceSubject(() => getTokenIdentity(decodeToken(token) ?? {}));
}

async function fetchAllPages<T>(
  url: string, token: string, signal?: AbortSignal, item?: ActivationItem | TrackedPimRequest
): Promise<T[]> {
  const tokenKind = getAllowedTokenKindForUrl(url);
  if (!tokenKind) {
    throw new Error("API URL is not allowed.");
  }
  return collectPaginatedValues(url, async (nextUrl) => {
    assertAllowedApiUrl(nextUrl, tokenKind);
    return fetchJson(nextUrl, token, signal, item);
  });
}

async function fetchJson<T>(
  url: string, token: string, signal?: AbortSignal, item?: ActivationItem | TrackedPimRequest
): Promise<T> {
  const subject = item ? traceSubject(item) : accountSubject(token);
  return readWithBackoff({ url, token, subject }, () => fetchJsonOnce<T>(url, token, signal, subject), signal);
}

async function fetchJsonOnce<T>(
  url: string, token: string, signal?: AbortSignal, subject?: ReturnType<typeof traceSubject>
): Promise<T> {
  assertAllowedApiUrl(url);
  return fetchMicrosoftApi(url, {
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json"
    }
  }, MICROSOFT_API_READ_TIMEOUT_MS, async (response) => {
    if (!response.ok) {
      const error = await readMicrosoftApiError(response);
      if (error.status === 401 && !/\bHTTP 401\b/i.test(error.message)) error.message = `HTTP 401 · ${error.message}`;
      if (error.status === 403 && !/403|forbidden/i.test(error.message)) error.message = `HTTP 403 · ${error.message}`;
      throw error;
    }
    return (await response.json()) as T;
  }, signal, fetch, { subject });
}

async function fetchGraphBatch<T>(
  requests: Array<{ id: string; method: "GET"; url: string }>,
  token: string,
  signal?: AbortSignal
): Promise<GraphBatchResponse<T>> {
  if (!requests.length || requests.length > GRAPH_BATCH_REQUEST_LIMIT) {
    throw new Error("Microsoft Graph batch size is invalid.");
  }
  const url = graphApiUrl("/v1.0/$batch");
  assertAllowedApiUrl(url, "graph");
  // This Graph batch contains GET subrequests only.
  const subject = accountSubject(token);
  return readWithBackoff({ url, token, subject }, () => fetchMicrosoftApi(url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({ requests })
  }, MICROSOFT_API_READ_TIMEOUT_MS, async (response) => {
    if (!response.ok) throw await readMicrosoftApiError(response);
    return (await response.json()) as GraphBatchResponse<T>;
  }, signal, fetch, { subject, batchSize: requests.length }), signal);
}

function chunkItems<T>(items: T[], chunkSize: number): T[][] {
  const safeChunkSize = Math.max(1, Math.trunc(chunkSize));
  const chunks: T[][] = [];
  for (let index = 0; index < items.length; index += safeChunkSize) {
    chunks.push(items.slice(index, index + safeChunkSize));
  }
  return chunks;
}

async function safeJson(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return undefined;
  }
}

function dedupeItems(items: ActivationItem[]): ActivationItem[] {
  return [...new Map(items.map((item) => [getActivationRecordKey(item, normalizeActivationItemId(getActivationItemIdentity(item))), item])).values()];
}

async function persistTrackedSubmissionsBestEffort(requests: TrackedPimRequest[]): Promise<boolean> {
  if (!requests.length) {
    return true;
  }
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const store = await mutateTrackedRequests((current) => reconcileCompletedDeactivations(upsertTrackedRequests(current, requests)));
      const settings = await loadSettings();
      await Promise.all([
        updateTrackedRequestBadge(store),
        scheduleTrackedRequestMaintenance(store, settings)
      ]);
      return true;
    } catch {
      if (attempt < 2) {
        await new Promise((resolve) => setTimeout(resolve, 150 * (attempt + 1)));
      }
    }
  }

  // Microsoft already accepted the request. The durable operation item keeps
  // the complete non-secret tracking record so startup reconciliation can
  // retry this write without ever resubmitting the Microsoft request.
  try {
    const requestIds = new Set(requests.map((request) => request.id));
    const stored = await loadTrackedRequests();
    return requests.every((request) => requestIds.has(request.id)
      && stored.requests.some((candidate) => candidate.id === request.id));
  } catch {
    return false;
  }
}

function getTokenTenantId(token: string): string | undefined {
  const decoded = decodeToken(token);
  return typeof decoded?.tid === "string" ? decoded.tid : undefined;
}

function getResponseIdentifier(payload: unknown, request?: ActivationRequest, location?: string): string | undefined {
  if (payload && typeof payload === "object" && !Array.isArray(payload)) {
    const record = payload as Record<string, unknown>;
    const identifier = typeof record.id === "string" ? record.id : typeof record.name === "string" ? record.name : undefined;
    if (identifier) {
      return sanitizeResponseIdentifier(identifier);
    }
  }
  if (location) {
    try {
      return sanitizeResponseIdentifier(decodeURIComponent(new URL(location).pathname.split("/").filter(Boolean).at(-1) || ""));
    } catch {
      // Ignore malformed response metadata and use the request fallback below.
    }
  }
  if (request?.method === "PUT") {
    try {
      return sanitizeResponseIdentifier(decodeURIComponent(new URL(request.endpoint).pathname.split("/").filter(Boolean).at(-1) || ""));
    } catch {
      return undefined;
    }
  }
  return undefined;
}

function sanitizeResponseIdentifier(value: string): string | undefined {
  const sanitized = value.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 512);
  return sanitized || undefined;
}

function getAllowedResponseLocation(response: Response): string | undefined {
  for (const header of ["operation-location", "location"]) {
    const value = response.headers.get(header);
    if (!value) continue;
    try {
      const location = new URL(value, response.url);
      if (location.protocol === "https:"
        && (location.hostname === "graph.microsoft.com" || location.hostname === "management.azure.com")) {
        return location.toString().slice(0, 2_048);
      }
    } catch {
      // Ignore untrusted or malformed response metadata.
    }
  }
  return undefined;
}
