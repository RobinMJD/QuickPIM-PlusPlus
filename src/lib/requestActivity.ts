import { getEffectiveTrackedRequestStatus, SCHEDULE_START_CONFIRMATION_MS } from "./requestTracking";
import { activationItemIdentitiesMatch, getUnscopedActivationItemIdentity } from "./activationIdentity";
import type { ActivationItem, RequestOperationItemRecord, RequestOperationRecord, TrackedPimRequest, TrackedPimRequestStatus } from "./types";

export interface RequestItemProgress {
  label: string;
  pending: boolean;
  attention: boolean;
  waiting?: boolean;
  operationId?: string;
  trackedId?: string;
  status?: TrackedPimRequestStatus;
}
export type RequestProgressResolver = (operation: RequestOperationRecord, item: RequestOperationItemRecord, tracked: TrackedPimRequest[]) => RequestItemProgress;
export const POPUP_RESULT_NOTICE_MS = 10_000;
export const REQUEST_CONFIRMATION_MS = 60_000;

const labels: Record<TrackedPimRequestStatus, string> = {
  submitted: "Submitted to Microsoft", pendingApproval: "Awaiting approval", provisioning: "Microsoft is applying the request",
  scheduled: "Scheduled", active: "Active", completed: "Completed", denied: "Denied", failed: "Failed",
  canceled: "Canceled", expired: "Expired", unknown: "Outcome unknown", statusUnavailable: "Status unavailable"
};

export function isMovingRequest(progress: RequestItemProgress): boolean {
  return progress.pending && !progress.waiting;
}

function blocksItem(progress: RequestItemProgress): boolean {
  return progress.pending || progress.status === "unknown" || progress.status === "statusUnavailable";
}

function matchingRequest(operation: RequestOperationRecord, item: RequestOperationItemRecord, tracked: TrackedPimRequest[]) {
  return tracked.find((candidate) => candidate.operationId === operation.id
    && activationItemIdentitiesMatch(candidate.itemId, item.itemId)
    && candidate.tenantId?.toLowerCase() === (item.tenantId || operation.tenantId)?.toLowerCase()
    && candidate.principalId?.toLowerCase() === (item.principalId || operation.principalId)?.toLowerCase()
    && (!item.requestId || item.requestId.toLowerCase() === candidate.requestId?.toLowerCase()));
}

export function getRequestItemProgress(
  operation: RequestOperationRecord, item: RequestOperationItemRecord, tracked: TrackedPimRequest[], now = Date.now()
): RequestItemProgress {
  return progressFromRequest(operation, item, matchingRequest(operation, item, tracked), now);
}

function progressFromRequest(
  operation: RequestOperationRecord, item: RequestOperationItemRecord, request: TrackedPimRequest | undefined, now: number
): RequestItemProgress {
  if (!request && (item.result?.trackingUnavailable || item.pendingTrackedRequest)) {
    return { label: "Status unavailable", status: "statusUnavailable", pending: false, attention: true };
  }
  const uncertain = item.state === "uncertain" || item.result?.outcomeUnknown || (operation.state === "uncertain" && item.state !== "prepared" && !item.result);
  const status = request ? getEffectiveTrackedRequestStatus(request, now) : uncertain ? undefined : item.result?.requestStatus;
  if (operation.state === "running" && item.result?.accessRecoveryTarget) {
    return { label: "Waiting for Microsoft sign-in", pending: true, attention: true, waiting: true };
  }
  if (status) {
    const waiting = status === "pendingApproval" || status === "scheduled";
    const label = status === "completed" && operation.action === "deactivate" ? "Deactivated"
      : status === "provisioning" && request?.status === "scheduled" ? "Confirming activation"
        : labels[status];
    return {
      label, status, waiting, pending: waiting || status === "submitted" || status === "provisioning",
      attention: status === "denied" || status === "failed" || status === "unknown" || status === "statusUnavailable",
      ...(request ? { trackedId: request.id } : {})
    };
  }
  if (uncertain) return { label: "Outcome unknown — check Microsoft PIM", status: "unknown", pending: false, attention: true };
  if (operation.state === "error" || item.result?.success === false) return { label: "Failed", status: "failed", pending: false, attention: true };
  if (operation.waitingForAccess && item.state === "prepared") {
    return { label: "Waiting for Microsoft access to the original account", pending: true, attention: true, waiting: true };
  }
  if (operation.state === "running" || item.state === "prepared") return {
    label: item.state === "prepared" ? "Preparing request" : item.state === "sending" ? "Submitting to Microsoft" : "Saving Microsoft response",
    pending: true, attention: false
  };
  return { label: "Accepted by Microsoft", pending: false, attention: false };
}

export function requestBlocksItem(operation: RequestOperationRecord, item: ActivationItem, tracked: TrackedPimRequest[] = []): boolean {
  if (operation.tenantId && item.tenantId && operation.tenantId.toLowerCase() !== item.tenantId.toLowerCase()) return false;
  if (operation.principalId && operation.principalId.toLowerCase() !== item.principalId.toLowerCase()) return false;
  return !!operation.items?.some((entry) => activationItemIdentitiesMatch(entry.itemId, item.id)
    && blocksItem(getRequestItemProgress(operation, entry, tracked)));
}

export function isRequestOperationFinished(
  operation: RequestOperationRecord, tracked: TrackedPimRequest[], resolve: RequestProgressResolver = getRequestItemProgress
): boolean {
  return (operation.state === "complete" || operation.state === "error")
    && !operation.items?.some((item) => blocksItem(resolve(operation, item, tracked)));
}

function resultTime(request: TrackedPimRequest): number {
  // A canceled start in the future must not resurrect the notice on that day.
  const timestamp = request.completedAt || request.activeAssignmentMissingSince
    || (request.status === "active" ? request.activeFrom : undefined) || request.updatedAt;
  return Date.parse(timestamp);
}

export function getRequestResultVisibleUntil(operation: RequestOperationRecord, tracked: TrackedPimRequest[]): number {
  let completedAt = operation.terminalAt || operation.updatedAt;
  for (const request of tracked) {
    if (request.operationId !== operation.id || request.tenantId?.toLowerCase() !== operation.tenantId?.toLowerCase()
      || request.principalId?.toLowerCase() !== operation.principalId?.toLowerCase()) continue;
    const timestamp = resultTime(request);
    if (Number.isFinite(timestamp)) completedAt = Math.max(completedAt, timestamp);
  }
  return completedAt + POPUP_RESULT_NOTICE_MS;
}

export function shouldShowPopupRequest(operation: RequestOperationRecord, tracked: TrackedPimRequest[], now = Date.now()): boolean {
  const deadline = getRequestResultVisibleUntil(operation, tracked);
  return !isRequestOperationFinished(operation, tracked, (op, item) => getRequestItemProgress(op, item, tracked, now))
    || (!operation.popupResultSeenAt && now >= deadline - POPUP_RESULT_NOTICE_MS && now < deadline);
}

type ItemIdentity = { tenantId?: string; principalId?: string; mismatch?: boolean };

function rowKey(identity: ItemIdentity, id: string): string {
  return JSON.stringify([identity.tenantId?.toLowerCase(), identity.principalId?.toLowerCase(), getUnscopedActivationItemIdentity(id)]);
}

interface IndexedProgress {
  operation: RequestOperationRecord;
  entry: RequestOperationItemRecord;
  progress: RequestItemProgress;
  confirmationStartedAt: number;
}

function resolveRow(item: ActivationItem, candidate: IndexedProgress | undefined, now: number): RequestItemProgress | undefined {
  if (!candidate || !activationItemIdentitiesMatch(candidate.entry.itemId, item.id)) return;
  const { operation, progress, confirmationStartedAt } = candidate;
  if (blocksItem(progress)) return { ...progress, operationId: operation.id };
  // An accepted write can precede assignment discovery. Guard only this
  // account and scope during the bounded confirmation interval.
  if ((operation.state === "running" || operation.state === "complete")
    && now >= confirmationStartedAt && now < confirmationStartedAt + REQUEST_CONFIRMATION_MS) {
    const activating = operation.action === "activate" && progress.status === "active" && item.status !== "active";
    const deactivating = operation.action === "deactivate" && progress.status === "completed" && item.status === "active";
    if (activating || deactivating) return {
      label: activating ? "Confirming activation" : "Confirming deactivation",
      pending: true, attention: false, operationId: operation.id, status: "provisioning", trackedId: progress.trackedId
    };
  }
}

// Build once per journal/assignment change. A popup render used to search the
// complete journal and tracked collection for each visible role, twice.
export function createRequestProgressIndex(
  operations: RequestOperationRecord[], tracked: TrackedPimRequest[], displayItems: ActivationItem[], now = Date.now()
) {
  const byOperation = new Map<string, TrackedPimRequest[]>();
  for (const request of tracked) {
    if (!request.operationId) continue;
    const group = byOperation.get(request.operationId);
    if (group) group.push(request);
    else byOperation.set(request.operationId, [request]);
  }
  const candidates = new Map<string, IndexedProgress>();
  const entries = new Map<RequestOperationItemRecord, RequestItemProgress>();
  const busy = new Set<RequestOperationRecord>();
  for (const operation of operations) {
    const requests = byOperation.get(operation.id) || [];
    for (const entry of operation.items || []) {
      const request = matchingRequest(operation, entry, requests);
      const progress = progressFromRequest(operation, entry, request, now);
      entries.set(entry, progress);
      if (isMovingRequest(progress)) busy.add(operation);
      const key = rowKey(operation, entry.itemId);
      const previous = candidates.get(key);
      // A newer failure must not make an older uncertain write actionable.
      if (previous && (blocksItem(previous.progress) !== blocksItem(progress)
        ? blocksItem(previous.progress) : previous.operation.startedAt >= operation.startedAt)) continue;
      // Another bundle member may complete much later. Never reopen an
      // already confirmed member's guard when its sibling changes state.
      const confirmationStartedAt = Math.max(operation.terminalAt || operation.updatedAt, request ? resultTime(request) || 0 : 0);
      candidates.set(key, { operation, entry, progress, confirmationStartedAt });
    }
  }
  const rows = new Map<ActivationItem, RequestItemProgress | undefined>();
  for (const item of displayItems) {
    const candidate = candidates.get(rowKey(item, item.id));
    const progress = resolveRow(item, candidate, now);
    rows.set(item, progress);
    if (progress && candidate) {
      entries.set(candidate.entry, progress);
      if (isMovingRequest(progress)) busy.add(candidate.operation);
    }
  }
  const resolve: RequestProgressResolver = (operation, entry, current) =>
    entries.get(entry) || getRequestItemProgress(operation, entry, current, now);
  const forItem = (item: ActivationItem) => rows.has(item) ? rows.get(item) : resolveRow(item, candidates.get(rowKey(item, item.id)), now);
  const isBusy = (identity: ItemIdentity) => {
    if (identity.mismatch || !identity.tenantId || !identity.principalId) return false;
    for (const operation of busy) {
      if (identity.tenantId.toLowerCase() === operation.tenantId?.toLowerCase()
        && identity.principalId.toLowerCase() === operation.principalId?.toLowerCase()) return true;
    }
    return false;
  };
  return { forItem, resolve, isBusy };
}

export function getRequestRowProgress(operations: RequestOperationRecord[], item: ActivationItem, tracked: TrackedPimRequest[], now = Date.now()) {
  return createRequestProgressIndex(operations, tracked, [item], now).forItem(item);
}

// Drive time-based changes without reading storage or waking the service worker.
export function nextRequestDisplayChange(operations: RequestOperationRecord[], tracked: TrackedPimRequest[], now = Date.now()): number | undefined {
  let deadline = Infinity;
  const include = (time: number) => { if (time > now && time < deadline) deadline = time; };
  for (const request of tracked) {
    if (request.operationId) include(resultTime(request) + REQUEST_CONFIRMATION_MS);
    if (request.status !== "scheduled" && request.status !== "active") continue;
    const start = Date.parse(request.activeFrom || "");
    include(start);
    if (request.status === "scheduled") include(start + SCHEDULE_START_CONFIRMATION_MS);
    include(Date.parse(request.activeUntil || ""));
  }
  for (const operation of operations) {
    const confirmationStart = operation.terminalAt || operation.updatedAt;
    include(confirmationStart);
    include(confirmationStart + REQUEST_CONFIRMATION_MS);
  }
  return Number.isFinite(deadline) ? deadline : undefined;
}

export function getRequestActivitySummary(
  operations: RequestOperationRecord[], tracked: TrackedPimRequest[], resolve: RequestProgressResolver = getRequestItemProgress
): string {
  let pending = 0, moving = false, attention = 0;
  for (const operation of operations) {
    const states = operation.items?.map((item) => resolve(operation, item, tracked)) || [];
    if (states.some((progress) => progress.pending)) pending++;
    if (states.some(isMovingRequest)) moving = true;
    if (states.some((progress) => progress.attention)) attention++;
  }
  const suffix = attention ? ` · ${attention} ${attention === 1 ? "needs" : "need"} attention` : "";
  if (pending) {
    const plural = pending === 1 ? "" : "s";
    return (moving ? `${pending} request${plural} in progress` : `${pending} pending request${plural}`) + suffix;
  }
  if (attention) return `${attention} request${attention === 1 ? "" : "s"} need${attention === 1 ? "s" : ""} attention`;
  return `${operations.length} new result${operations.length === 1 ? "" : "s"}`;
}
