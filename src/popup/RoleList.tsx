import { AccessIcon } from "../components/AccessIcon";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { formatDateOnly, formatLocalDateTime } from "../lib/dateFormat";
import {
  formatActivationItemStatusLabel,
  formatRemainingActivationTime,
  getActivationStatusTitle,
  getEffectiveActiveAssignmentType,
  getRemainingActivationTimeUpdateDelay,
  getRowActionState,
  getRowPolicySummary,
  isHighPrivilegeItem,
  shouldShowRemainingActivationTime
} from "../lib/popupModel";
import { getDisplayName, getScopeLabel, getUsage } from "../lib/settings";
import {
  getActivationItemIdentity,
  getActivationItemIdentityCandidates,
  normalizeActivationItemId
} from "../lib/activationIdentity";
import type { ActivationItem, PopupRequestMode, QuickPimSettings, ReferenceDataCache } from "../lib/types";
import type { RequestItemProgress } from "../lib/requestActivity";
import { SCHEDULE_START_CONFIRMATION_MS } from "../lib/requestTracking";
import { RefreshIcon } from "../components/RefreshIcon";

const MAX_EXPIRY_TIMER_DELAY_MS = 2_147_000_000;

export interface ApprovalRefreshState {
  requestId: string;
  checking: boolean;
  message?: string;
  error?: boolean;
}

export function RoleList({
  items,
  settings,
  referenceData,
  selectedIds,
  favoriteIds,
  requestMode,
  showActivationCounters,
  showEnablementDetails,
  showLastEnablementDate,
  showRemainingActivationTime,
  showActiveExpiryDetails = false,
  emptyText = "No eligible roles or groups found.",
  onToggle,
  onToggleFavorite,
  onActivationExpired,
  isRequestPending,
  getRequestProgress,
  getApprovalRequestId,
  getApprovalRefreshState,
  onRefreshApproval,
  unverifiedTargets = [],
  readonly = false
}: {
  items: ActivationItem[];
  settings: QuickPimSettings;
  referenceData?: ReferenceDataCache;
  selectedIds: Set<string>;
  favoriteIds: Set<string>;
  requestMode?: PopupRequestMode;
  showActivationCounters: boolean;
  showEnablementDetails: boolean;
  showLastEnablementDate: boolean;
  showRemainingActivationTime: boolean;
  showActiveExpiryDetails?: boolean;
  emptyText?: string;
  onToggle?: (itemId: string) => void;
  onToggleFavorite?: (itemId: string) => void;
  onActivationExpired?: (item: ActivationItem) => void;
  isRequestPending?: (item: ActivationItem) => boolean;
  getRequestProgress?: (item: ActivationItem) => RequestItemProgress | undefined;
  getApprovalRequestId?: (item: ActivationItem) => string | undefined;
  getApprovalRefreshState?: (item: ActivationItem) => ApprovalRefreshState | undefined;
  onRefreshApproval?: (item: ActivationItem, requestId: string) => Promise<void>;
  unverifiedTargets?: ActivationItem["type"][];
  readonly?: boolean;
}) {
  const [activeNow, setActiveNow] = useState(() => Date.now());
  const notifiedExpiries = useRef(new Map<string, string>());
  const onActivationExpiredRef = useRef(onActivationExpired);
  onActivationExpiredRef.current = onActivationExpired;

  useEffect(() => {
    const now = Date.now();
    const activeIdentities = new Set<string>();
    let nextExpiry: number | undefined;

    for (const item of items) {
      if (item.status === "scheduled" && item.activeFrom) {
        const startsAt = Date.parse(item.activeFrom);
        const checkAt = startsAt > now ? startsAt : startsAt + SCHEDULE_START_CONFIRMATION_MS;
        if (checkAt > now) nextExpiry = Math.min(nextExpiry ?? checkAt, checkAt);
      }
      if ((item.status !== "active" && item.status !== "scheduled") || !item.activeUntil) continue;
      const expiresAt = Date.parse(item.activeUntil);
      if (!Number.isFinite(expiresAt)) continue;
      const identity = getActivationItemIdentity(item);
      activeIdentities.add(identity);
      if (expiresAt <= now) {
        if (notifiedExpiries.current.get(identity) !== item.activeUntil) {
          notifiedExpiries.current.set(identity, item.activeUntil);
          onActivationExpiredRef.current?.(item);
        }
        continue;
      }
      if (notifiedExpiries.current.get(identity) !== item.activeUntil) {
        notifiedExpiries.current.delete(identity);
      }
      nextExpiry = nextExpiry === undefined ? expiresAt : Math.min(nextExpiry, expiresAt);
    }

    for (const identity of notifiedExpiries.current.keys()) {
      if (!activeIdentities.has(identity)) notifiedExpiries.current.delete(identity);
    }

    if (nextExpiry === undefined) return;
    const timeoutId = window.setTimeout(
      () => setActiveNow(Date.now()),
      Math.min(MAX_EXPIRY_TIMER_DELAY_MS, Math.max(50, nextExpiry - now + 20))
    );
    return () => window.clearTimeout(timeoutId);
  }, [activeNow, items]);

  const handleActivationExpired = useCallback(() => {
    setActiveNow(Date.now());
  }, []);
  const selectedKeys = useMemo(() => new Set([...selectedIds].map(normalizeActivationItemId)), [selectedIds]);
  const now = Date.now();
  const visibleItems = items.filter((item) => {
    if ((item.status !== "active" && item.status !== "scheduled") || !item.activeUntil) return true;
    const expiresAt = Date.parse(item.activeUntil);
    return !Number.isFinite(expiresAt) || expiresAt > now;
  });

  if (!visibleItems.length) {
    return <div className="empty-state">{emptyText}</div>;
  }

  return (
    <div className="item-list">
      {visibleItems.map((item) => {
        const usage = showActivationCounters || showLastEnablementDate ? getUsage(item, settings) : undefined;
        const actionState = getRowActionState(item);
        const itemMode = actionState.mode;
        const requestProgress = getRequestProgress?.(item);
        const approvalRequestId = !readonly ? getApprovalRequestId?.(item) : undefined;
        const approvalRefresh = getApprovalRefreshState?.(item);
        const approvalFeedback = approvalRefresh && (!approvalRequestId || approvalRequestId === approvalRefresh.requestId)
          ? approvalRefresh : undefined;
        const rowId = `role-row-${getActivationItemIdentity(item)}`;
        const requestPending = Boolean(requestProgress || isRequestPending?.(item));
        const unverified = unverifiedTargets.includes(item.type);
        const isActionable = !readonly && !requestPending && actionState.selectable && Boolean(itemMode);
        const identities = getActivationItemIdentityCandidates(item).map(normalizeActivationItemId);
        const selected = isActionable && selectedKeys.has(normalizeActivationItemId(item.id));
        const isSelectable = Boolean(isActionable && (selected || !unverified) && (!requestMode || requestMode === itemMode));
        const displayName = getDisplayName(item, settings, referenceData);
        const scope = getScopeLabel(item, referenceData);
        const isFavorite = identities.some((identity) => favoriteIds.has(identity));
        const statusTitle = getActivationStatusTitle(item);
        const scheduled = item.status === "scheduled";
        const startsAt = scheduled ? formatLocalDateTime(item.activeFrom) : "";
        const starting = scheduled && Date.parse(item.activeFrom || "") <= now;
        const overdue = starting && Date.parse(item.activeFrom || "") + SCHEDULE_START_CONFIRMATION_MS <= now;
        const statusLabel = overdue || requestProgress?.status === "statusUnavailable" ? "Status unavailable"
          : unverified && item.status === "eligible" && !requestProgress ? "Status unavailable" : scheduled ? (starting ? "Confirming activation" : formatActivationItemStatusLabel(item))
          : requestProgress?.label || (requestPending ? "request in progress" : approvalRequestId ? "Awaiting approval" : formatActivationItemStatusLabel(item));
        const refreshLabel = scheduled ? "Refresh activation status" : "Refresh approval status";
        const activeAssignmentType = getEffectiveActiveAssignmentType(item);
        const statusBadgeClass = activeAssignmentType === "assigned"
          ? "assigned"
          : activeAssignmentType === "activated"
            ? "pim-active"
            : item.status;
        const statusRowClass = item.status === "active"
          ? activeAssignmentType === "assigned" ? "assigned-row" : "active-row"
          : item.status === "pendingApproval" ? "pending-row" : "";
        const lastEnabledDate = showLastEnablementDate ? formatDateOnly(usage?.lastUsedAt) : "";
        const activeEndDateTime = showActiveExpiryDetails && activeAssignmentType === "activated"
          ? formatLocalDateTime(item.activeUntil)
          : "";
        const policySummary = showEnablementDetails ? getRowPolicySummary(item) : [];
        const rowTitle = unverified ? "Status unavailable. Retry this source to verify access." : requestPending ? "A request for this item and scope is in progress. You can request other items." : actionState.reason || (!isSelectable && requestMode && itemMode ? `Clear the current selection to ${itemMode === "activate" ? "activate" : "deactivate"} this item.` : undefined);
        const body = (
          <>
            <button
              type="button"
              className={`favorite-button ${isFavorite ? "active" : ""}`}
              onClick={(event) => {
                event.stopPropagation();
                onToggleFavorite?.(getActivationItemIdentity(item));
              }}
              title={isFavorite ? "Remove from favorites" : "Add to favorites"}
              aria-label={`${isFavorite ? "Remove" : "Add"} ${displayName} ${isFavorite ? "from" : "to"} favorites, ${scope}`}
            >
              <StarIcon filled={isFavorite} />
            </button>
            <div className="role-main">
              <p className="role-title">
                <span>{displayName}</span>
                {isHighPrivilegeItem(item) ? <CrownIcon /> : null}
              </p>
              <div className="role-meta">
                <span className={`badge ${item.type}`}><AccessIcon type={item.type} />{typeLabel(item.type)}</span>
                <span aria-hidden="true">·</span><span className="scope-label">{scope}</span>
                {lastEnabledDate ? <span>last enabled {lastEnabledDate}</span> : null}
              </div>
              {policySummary.length ? (
                <details className="role-details" onClick={(event) => event.stopPropagation()}>
                  <summary>Details</summary>
                  <ul>
                    {policySummary.map((detail) => <li key={detail}>{detail}</li>)}
                  </ul>
                </details>
              ) : null}
            </div>
            <div className={`role-status-stack ${scheduled ? "scheduled-status" : ""}`}>
              {showActivationCounters ? (
                <span className="activation-count" title={`${usage?.activationCount} activation${usage?.activationCount === 1 ? "" : "s"}`}>
                  {usage?.activationCount}
                </span>
              ) : null}
              <div className="role-status-actions">
                <span className={`badge status-badge ${requestPending && !scheduled && item.status !== "pendingApproval" ? "request-pending" : statusBadgeClass}`} title={scheduled ? statusTitle : requestProgress?.label || statusTitle}>
                  {statusLabel}
                </span>
                {approvalRequestId && onRefreshApproval ? (
                  <button
                    type="button"
                    className={`btn icon-btn approval-refresh-button ${approvalFeedback?.checking ? "spinning" : ""}`}
                    aria-label={`${refreshLabel} for ${displayName}, ${scope}`}
                    title={refreshLabel}
                    aria-disabled={approvalFeedback?.checking || undefined}
                    onClick={(event) => {
                      event.stopPropagation();
                      if (approvalFeedback?.checking) return;
                      const button = event.currentTarget;
                      const hadFocus = document.activeElement === button;
                      void onRefreshApproval(item, approvalRequestId).then(() => requestAnimationFrame(() => {
                        if (!hadFocus || button.isConnected || document.activeElement !== document.body) return;
                        const row = document.getElementById(rowId);
                        (row?.querySelector<HTMLElement>("input:not(:disabled)") || row
                          || document.querySelector<HTMLElement>('[aria-label="Filter roles"]'))?.focus();
                      }));
                    }}
                  >
                    <RefreshIcon />
                  </button>
                ) : null}
              </div>
              {startsAt && item.activeFrom && !starting ? (
                <time className="scheduled-start-time" dateTime={item.activeFrom} title="Scheduled start in your local time zone">
                  Starts {startsAt}
                </time>
              ) : null}
              {scheduled && !starting && item.activeFrom && showRemainingActivationTime ? (
                <RemainingActivationTime activeUntil={item.activeFrom} untilStart />
              ) : null}
              {approvalFeedback ? (
                <span className={`approval-refresh-feedback${approvalFeedback.error ? " error" : ""}`} role="status">
                  {approvalFeedback.checking ? (scheduled ? "Checking status…" : "Checking approval…") : approvalFeedback.message}
                </span>
              ) : null}
              {shouldShowRemainingActivationTime(item, showRemainingActivationTime) && item.activeUntil ? (
                <RemainingActivationTime activeUntil={item.activeUntil} onExpired={handleActivationExpired} />
              ) : null}
              {activeEndDateTime && item.activeUntil ? (
                <time className="active-end-time" dateTime={item.activeUntil} title="PIM activation end time in your local time zone">
                  until {activeEndDateTime}
                </time>
              ) : null}
            </div>
          </>
        );

        if (!isActionable) {
          return <div className={`role-row readonly ${statusRowClass}`} key={item.id} id={rowId} tabIndex={-1} title={rowTitle}>{body}</div>;
        }

        return (
          <div
            className={`role-row selectable ${selected ? "selected" : ""} ${!isSelectable ? "disabled" : ""} ${statusRowClass}`}
            key={item.id}
            id={rowId}
            onClick={() => isSelectable && onToggle?.(item.id)}
            title={rowTitle}
            role="group"
            aria-label={`${displayName}. ${requestPending ? "request in progress" : formatActivationItemStatusLabel(item)}.${rowTitle ? ` ${rowTitle}` : ""}`}
            aria-disabled={!isSelectable}
          >
            <input
              type="checkbox"
              aria-label={`${selected ? "Unselect" : "Select"} ${displayName}, ${typeLabel(item.type)}, ${scope}`}
              onKeyDown={(event) => {
                if (event.key === "Enter") { event.preventDefault(); onToggle?.(item.id); }
              }}
              checked={selected}
              disabled={!isSelectable}
              onClick={(event) => event.stopPropagation()}
              onChange={() => onToggle?.(item.id)}
            />
            {body}
          </div>
        );
      })}
    </div>
  );
}

function RemainingActivationTime({ activeUntil, onExpired, untilStart }: { activeUntil: string; onExpired?: () => void; untilStart?: boolean }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    let timeoutId: number | undefined;
    const scheduleNextUpdate = () => {
      const currentTime = Date.now();
      setNow(currentTime);
      const delay = getRemainingActivationTimeUpdateDelay(activeUntil, currentTime);
      if (delay !== undefined) timeoutId = window.setTimeout(scheduleNextUpdate, delay);
      else if (Date.parse(activeUntil) <= currentTime) onExpired?.();
    };
    scheduleNextUpdate();
    return () => {
      if (timeoutId !== undefined) window.clearTimeout(timeoutId);
    };
  }, [activeUntil, onExpired]);

  const remaining = formatRemainingActivationTime(activeUntil, now);
  if (!remaining) return null;
  if (untilStart) return <time className="scheduled-countdown" dateTime={activeUntil}>in {remaining}</time>;
  return <time className="remaining-activation-time" dateTime={activeUntil} title="Remaining PIM activation time" aria-label={`${remaining} remaining on PIM activation`}>{remaining}</time>;
}

function StarIcon({ filled }: { filled: boolean }) {
  return <svg viewBox="0 0 24 24" aria-hidden="true" className="star-icon"><path d="m12 3.7 2.5 5.1 5.6.8-4 3.9.9 5.5-5-2.6-5 2.6.9-5.5-4-3.9 5.6-.8L12 3.7Z" fill={filled ? "currentColor" : "none"} /></svg>;
}

function CrownIcon() {
  return <svg viewBox="0 0 24 24" aria-hidden="true" className="crown-icon"><path d="m3 7 5 4 4-7 4 7 5-4-2 12H5L3 7Z" /><path d="M5 19h14" /></svg>;
}

function typeLabel(type: ActivationItem["type"]): string {
  if (type === "directoryRole") return "Entra";
  if (type === "azureRole") return "Azure";
  return "PIM group";
}
