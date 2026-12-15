import { AccessIcon } from "./AccessIcon";
import { useCallback, useEffect, useRef, useState } from "react";
import { sanitizeErrorMessage } from "../lib/security";
import { formatLoadMessages } from "../lib/popupModel";
import { markRequestOperationResultsSeen, requestOperationMatchesIdentity, sanitizeRequestOperations, REQUEST_OPERATIONS_LOCAL_KEY } from "../lib/requestOperations";
import { loadTrackedRequests, REQUEST_TRACKING_KEY, sanitizeTrackedRequestStore } from "../lib/requestTracking";
import {
  getRequestActivitySummary, getRequestResultVisibleUntil, getRequestItemProgress, isMovingRequest,
  isRequestOperationFinished, nextRequestDisplayChange, shouldShowPopupRequest
} from "../lib/requestActivity";
import { formatExtensionDuration } from "../lib/requestExtension";
import { formatLocalDateTime } from "../lib/dateFormat";
import type { RequestProgressResolver } from "../lib/requestActivity";
import { sendRuntimeMessage } from "../lib/runtimeMessaging";
import type { RequestOperationRecord, TrackedPimRequest } from "../lib/types";
import "./RequestActivity.css";

export function useRequestActivity() {
  const [operations, setOperations] = useState<RequestOperationRecord[]>([]);
  const [tracked, setTracked] = useState<TrackedPimRequest[]>([]);
  const [error, setError] = useState("");
  const [clock, setClock] = useState(Date.now);
  const readRef = useRef<(recover: boolean) => Promise<void>>(async () => undefined);
  const reload = useCallback(() => readRef.current(false), []);
  const retry = useCallback(() => readRef.current(true), []);

  useEffect(() => {
    let disposed = false, journalRevision = 0, trackingRevision = 0;
    let reading: Promise<void> | undefined;
    const unavailable = "Request status is temporarily unavailable. Your submitted work continues in the background.";
    const read = (recover: boolean): Promise<void> => {
      if (reading) return reading;
      const journalAtStart = journalRevision;
      const trackingAtStart = trackingRevision;
      // The worker recovers interrupted work and migrates legacy journals on
      // open. Reuse its response instead of performing a second migration.
      const journal = () => chrome.storage.local.get(REQUEST_OPERATIONS_LOCAL_KEY)
        .then((data) => data[REQUEST_OPERATIONS_LOCAL_KEY]);
      let recoveryFailed = false;
      const operationsRead = recover
        ? sendRuntimeMessage<RequestOperationRecord[]>({ action: "getRequestOperations" }, { timeoutMs: 4_000 })
          .catch(() => { recoveryFailed = true; return journal(); })
        : journal();
      reading = Promise.allSettled([operationsRead, loadTrackedRequests()]).then(([next, store]) => {
        if (disposed) return;
        // An event that arrived during either read is newer than its snapshot.
        if (next.status === "fulfilled" && journalRevision === journalAtStart) setOperations(sanitizeRequestOperations(next.value));
        if (store.status === "fulfilled" && trackingRevision === trackingAtStart) setTracked(store.value.requests);
        setError(recoveryFailed || next.status === "rejected" || store.status === "rejected" ? unavailable : "");
      }).catch(() => { if (!disposed) setError(unavailable); }).finally(() => { reading = undefined; });
      return reading;
    };
    readRef.current = read;
    const changed = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
      if (area !== "local" || disposed) return;
      if (changes[REQUEST_OPERATIONS_LOCAL_KEY]) {
        journalRevision++;
        setOperations(sanitizeRequestOperations(changes[REQUEST_OPERATIONS_LOCAL_KEY].newValue));
      }
      if (changes[REQUEST_TRACKING_KEY]) {
        trackingRevision++;
        setTracked(sanitizeTrackedRequestStore(changes[REQUEST_TRACKING_KEY].newValue).requests);
      }
    };
    chrome.storage.onChanged?.addListener(changed);
    void read(true);
    return () => {
      disposed = true;
      chrome.storage.onChanged?.removeListener(changed);
      readRef.current = async () => undefined;
    };
  }, []);

  useEffect(() => {
    if (!error && !operations.some((operation) => operation.state === "running")) return;
    // Storage events deliver normal progress immediately. A quiet, interrupted
    // worker has a recovery path without polling during approval or idle time.
    const timer = setInterval(() => void retry(), 30_000);
    return () => clearInterval(timer);
  }, [operations, error, retry]);

  useEffect(() => {
    const now = Date.now();
    const next = nextRequestDisplayChange(operations, tracked, now);
    if (!next) return;
    const timer = setTimeout(() => setClock(Date.now()), Math.min(next - now, 2_147_000_000));
    return () => clearTimeout(timer);
  }, [operations, tracked, clock]);

  return { operations, tracked, error, reload, retry, clock };
}

export function RequestActivity({ operations, tracked, error, identity = {}, onOpenAccess, onOpenActivity, mode = "popup", onDismiss, onRetry, getProgress = getRequestItemProgress }: {
  operations: RequestOperationRecord[]; tracked: TrackedPimRequest[]; error?: string;
  identity?: { tenantId?: string; principalId?: string; mismatch?: boolean; label?: string };
  onOpenAccess?: () => void;
  onOpenActivity?: () => void;
  mode?: "popup" | "history";
  onDismiss?: (id: string) => Promise<void>;
  onRetry?: () => Promise<void>;
  getProgress?: RequestProgressResolver;
}) {
  const [expanded, setExpanded] = useState(false);
  const [actionError, setActionError] = useState("");
  const [retrying, setRetrying] = useState(false);
  const section = useRef<HTMLElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  const previousIdentity = useRef<{ tenantId?: string; principalId?: string }>({});
  const restoreFocusAfterRemoval = () => {
    const containedFocus = section.current?.contains(document.activeElement);
    const fallback = section.current?.closest(".app-shell")?.querySelector<HTMLElement>(".activation-settings-button")
      || section.current?.closest(".panel")?.querySelector<HTMLElement>(".panel-title-row h2");
    return () => { if (containedFocus) requestAnimationFrame(() => {
      if (document.activeElement && document.activeElement !== document.body && document.activeElement.isConnected) return;
      const target = dialog.current?.open ? dialog.current.querySelector<HTMLButtonElement>("button")
        : toggle.current || (fallback?.isConnected ? fallback : undefined);
      if (target) { if (!target.matches("button, [tabindex]")) target.tabIndex = -1; target.focus(); }
    }); };
  };
  const archived = useRef(new Set<string>());
  const [, updateClock] = useState(0);
  const [dismissed, setDismissed] = useState<string[]>([]);
  const verified = !!(identity.tenantId && identity.principalId && !identity.mismatch);
  // Session-only tokens disappear on restart. A pending status can still
  // reassure the user, but no names, scopes, IDs, notes or actions may leak.
  const matching = operations.filter((operation) => verified
    ? requestOperationMatchesIdentity(operation, identity)
    : mode === "popup" && !isRequestOperationFinished(operation, tracked));
  useEffect(() => {
    const next = { tenantId: identity.tenantId?.toLowerCase(), principalId: identity.principalId?.toLowerCase() };
    const previous = previousIdentity.current;
    const changed = (previous.tenantId && previous.tenantId !== next.tenantId)
      || (previous.principalId && previous.principalId !== next.principalId) || identity.mismatch;
    if (changed) {
      archived.current.clear(); setDismissed([]); setExpanded(false); setActionError("");
    }
    previousIdentity.current = changed ? next : { tenantId: next.tenantId || previous.tenantId, principalId: next.principalId || previous.principalId };
  }, [identity.tenantId, identity.principalId, identity.mismatch]);
  const now = Date.now();
  const isFinished = (operation: RequestOperationRecord) => isRequestOperationFinished(operation, tracked, getProgress);
  const visible = matching.filter((operation) => mode === "history" ||
    (!isRequestOperationFinished(operation, tracked) || (!operation.popupResultSeenAt && !dismissed.includes(operation.id)
      && (!isFinished(operation) || shouldShowPopupRequest(operation, tracked, now)))));
  useEffect(() => {
    if (mode !== "popup" || !verified) return;
    const final = matching.filter((operation) => isFinished(operation) && !operation.popupResultSeenAt && !archived.current.has(operation.id));
    if (!final.length) return;
    const deadline = Math.min(...final.map((operation) => getRequestResultVisibleUntil(operation, tracked)));
    const timer = setTimeout(() => {
      const restoreFocus = restoreFocusAfterRemoval();
      const expired = final.filter((operation) => getRequestResultVisibleUntil(operation, tracked) <= Date.now()).map((operation) => operation.id);
      for (const id of expired) archived.current.add(id);
      setDismissed((current) => [...new Set([...current, ...expired])]);
      updateClock((current) => current + 1);
      // This is presentation housekeeping. History and execution are retained;
      // the absolute timeout also applies if acknowledgement cannot be saved.
      if (expired.length) void markRequestOperationResultsSeen(expired).catch(() => undefined);
      restoreFocus();
    }, Math.max(0, Math.min(2_147_000_000, deadline - Date.now())));
    return () => clearTimeout(timer);
  }, [operations, tracked, mode, identity.tenantId, identity.principalId, verified, dismissed, getProgress]);
  useEffect(() => { if (!visible.length) setExpanded(false); }, [visible.length]);
  useEffect(() => {
    const element = dialog.current;
    if (expanded && element && !element.open) element.showModal();
    else if (!expanded && element?.open) element.close();
  }, [expanded]);
  const dismissResult = async (id: string) => {
    if (!verified || !matching.some((operation) => operation.id === id && isFinished(operation))) return;
    const restoreFocus = restoreFocusAfterRemoval();
    try {
      if (mode === "history") await onDismiss?.(id);
      else {
        const acknowledged = await markRequestOperationResultsSeen([id]);
        if (!acknowledged.includes(id)) return;
        setDismissed((current) => [...new Set([...current, id])]);
      }
      setActionError(""); restoreFocus();
    } catch { setActionError("Could not dismiss this result. Try again."); }
  };
  const retryStatus = async () => {
    if (!onRetry || retrying) return;
    const restoreFocus = restoreFocusAfterRemoval(); setRetrying(true);
    try { await onRetry(); setActionError(""); }
    catch { setActionError("Could not refresh request status. Try again."); }
    finally { setRetrying(false); restoreFocus(); }
  };
  if (!visible.length && !error && !actionError) return null;
  const summary = mode === "history" && visible.every((operation) => isRequestOperationFinished(operation, tracked))
    ? `${visible.length} recent request${visible.length === 1 ? "" : "s"}` : getRequestActivitySummary(visible, tracked, getProgress);
  const states = visible.flatMap((operation) => (operation.items || []).map((item) => getProgress(operation, item, tracked)));
  const moving = states.some(isMovingRequest);
  const completed = states.filter((state) => !state.pending && state.status !== "statusUnavailable" && state.status !== "unknown");
  const count = completed.length;
  const countLabel = completed.every((state) => state.status === "active" || state.status === "completed") ? "confirmed" : "finished";
  const progressText = `${count} of ${states.length} ${countLabel}`;
  const closeDetails = () => {
    const restoreFocus = restoreFocusAfterRemoval(); dialog.current?.close(); setExpanded(false); restoreFocus();
  };
  return <section className={`request-activity${expanded ? " is-expanded" : ""}${moving ? " has-pending" : ""}`} aria-label="Requests" ref={section}>
    <div className="request-activity-heading">
      <span role="status" aria-live="polite">{error ? "Request status temporarily unavailable" : !visible.length ? "Request notice" : summary}</span>
      {visible.length ? <button ref={toggle} className="btn subtle" aria-expanded={expanded} aria-haspopup="dialog" aria-controls={expanded ? "request-activity-dialog" : undefined} onClick={() => {
        const restoreFocus = restoreFocusAfterRemoval();
        setExpanded((current) => !current); restoreFocus();
      }}>View requests</button> : null}
      {error && onRetry ? <button className="btn subtle" aria-label="Retry request status" disabled={retrying} onClick={() => void retryStatus()}>{retrying ? "Checking…" : "Retry status"}</button> : null}
      {!visible.length && actionError && !error ? <button className="btn subtle" onClick={() => {
        const restoreFocus = restoreFocusAfterRemoval(); setActionError(""); restoreFocus();
      }}>Dismiss message</button> : null}
    </div>
    {!visible.length ? <p className="request-activity-empty" role="status">{actionError || error}</p> : null}
    {moving ? <RequestMeter count={count} total={states.length} summary={count ? progressText : summary} /> : null}
    {expanded && visible.length ? <dialog ref={dialog} className="request-activity-dialog" id="request-activity-dialog"
      aria-label="Request details" onClose={() => setExpanded(false)}>
      <header className="request-dialog-header">
        <button type="button" className="btn subtle" aria-label="Hide requests" title="Hide requests" onClick={closeDetails}>
          <svg aria-hidden="true" viewBox="0 0 24 24"><path d="M19 12H5m7 7-7-7 7-7" /></svg>
        </button>
        <div>
          <h2>{mode === "history" ? "Request history" : moving ? "Request progress" : "Request details"}</h2>
          {verified && identity.label ? <p title={identity.label}>{identity.label}</p> : null}
        </div>
        {verified && states.length > 1 ? <span className="request-result-label" role="status">{progressText}</span> : null}
      </header>
      <div className="request-activity-details" id="request-activity-details">
        {error || actionError ? <p className="request-attention" role="status">{actionError || error}</p> : null}
        {moving ? <div className="request-next-step">
          <strong>{states.some((progress) => progress.status === "provisioning" || progress.status === "submitted")
            ? "Confirming access with Microsoft" : "Sending your request"}</strong>
          <RequestMeter details count={count} total={states.length} summary={count ? progressText : summary} />
          <p>It’s safe to close this {mode === "history" ? "page" : "popup"}. Requests continue in the background.</p>
        </div> : null}
        {!verified ? <div className="request-identity-notice">
          <strong>Reconnect to view request details</strong>
          <p>Use the original Microsoft account and tenant to see names and parameters.</p>
          <p role="status">{[...new Set(states.map((state) => state.label))].join(" · ")}</p>
          {onOpenAccess ? <button className="btn subtle" onClick={onOpenAccess}>Access details</button> : null}
        </div> : visible.map((operation) => {
          const progress = (operation.items || []).map((item) => getProgress(operation, item, tracked));
          const verb = operation.kind === "extension" ? "Extend" : operation.action === "activate" ? "Activate" : "Deactivate";
          const submitted = new Date(operation.startedAt).toISOString();
          const submittedAt = formatLocalDateTime(submitted);
          return <article key={operation.id} className="request-activity-card" data-operation-id={operation.id}
            aria-label={`${verb} ${operation.bundleName || operation.items?.[0]?.itemName || "request"}`}>
            <div className="request-operation-heading">
              <strong>{verb}{operation.bundleName ? ` bundle ${operation.bundleName}` : ""}</strong>
              {operation.itemIds.length > 1 ? <span>{operation.itemIds.length} items</span> : null}
            </div>
            <ul>{operation.items?.map((item, index) => {
              const state = progress[index];
              const source = item.itemType === "directoryRole" ? "Entra" : item.itemType === "pimGroup" ? "PIM group" : "Azure";
              const scope = item.itemType === "directoryRole" && item.scopeId === "/" ? "Entire tenant" : item.scopeLabel || "Scope unavailable";
              const success = state.status === "active" || state.status === "completed";
              return <li key={item.itemId}>
                <AccessIcon type={item.itemType} tile />
                <span className="request-item-name"><strong>{item.itemName}</strong><small>{source} · {scope}</small></span>
                <span className={`request-result-label${state.attention ? " request-attention" : success ? " is-success" : ""}`}>{state.label}</span>
              </li>;
            })}</ul>
            <div className="request-parameters">
              <p>{operation.durationHours ? <><strong>{formatExtensionDuration(operation.durationHours)}</strong> · </> : null}
                Submitted <time dateTime={submitted} title={submittedAt}>
                  {mode === "history" ? submittedAt : submittedAt.slice(-5)}
                </time>
              </p>
              {operation.scheduledStartAt ? <p>Starts {formatLocalDateTime(operation.scheduledStartAt)}</p> : null}
              {operation.justification && mode === "popup" ? <p className="request-justification">{operation.justification}</p> : null}
              <details><summary>Parameters and result</summary><dl>
                <dt>Tenant</dt><dd>{operation.tenantId}</dd>
                <dt>Account ID</dt><dd>{operation.principalId}</dd>
                {operation.justification && mode === "history" ? <><dt>Justification</dt><dd>{operation.justification}</dd></> : null}
                {operation.ticketInfo?.ticketNumber ? <><dt>Ticket</dt><dd>{[operation.ticketInfo.ticketSystem, operation.ticketInfo.ticketNumber].filter(Boolean).join(" · ")}</dd></> : null}
                {operation.waitingForAccess ? <><dt>Resume before</dt><dd>{new Date(operation.startedAt + 15 * 60_000).toLocaleTimeString()}</dd></> : null}
                <dt>Operation ID</dt><dd>{operation.id}</dd>
              </dl>
              {operation.error ? <p>{sanitizeErrorMessage(operation.error)}</p> : null}
              {operation.items?.map((item) => <div key={item.itemId}>
                {item.requestId ? <p>{item.itemName}: Microsoft request {item.requestId}</p> : null}
                {item.scopeId ? <p>{item.itemName}: scope {item.scopeId}{item.accessId ? ` · ${item.accessId}` : ""}</p> : null}
                {item.error || item.result?.error ? <p className="request-attention">{item.itemName}: {formatLoadMessages([sanitizeErrorMessage(item.error || item.result?.error)])[0]}</p> : null}
              </div>)}
              </details>
            </div>
            {progress.some((item) => item.attention) && onOpenAccess ? <button className="btn subtle" onClick={onOpenAccess}>Access details</button> : null}
            {isFinished(operation) && (mode === "popup" || onDismiss) ? <button className="btn subtle" onClick={() => void dismissResult(operation.id)}>Dismiss result</button> : null}
          </article>;
        })}
      </div>
      <footer className="request-dialog-footer">
        {onOpenActivity ? <button className="btn subtle" onClick={onOpenActivity}>View activity</button> : null}
        <button className="btn primary" onClick={closeDetails}>{mode === "history" ? "Close" : "Back to roles"}</button>
      </footer>
    </dialog> : null}
  </section>;
}

function RequestMeter({ count, total, summary, details }: { count: number; total: number; summary: string; details?: boolean }) {
  // Before the first result there is no measured fraction to display.
  const determinate = count > 0 && total > 1;
  return <div className="request-activity-progress" role="progressbar"
    aria-label={details ? "Request details progress" : "Request progress"} aria-valuetext={summary}
    aria-valuemin={0} aria-valuemax={total} aria-valuenow={determinate ? count : undefined}>
    <span style={determinate ? { width: `${count / total * 100}%` } : undefined} />
  </div>;
}
