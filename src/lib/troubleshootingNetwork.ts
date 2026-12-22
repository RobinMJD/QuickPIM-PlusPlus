import { getLegacyActivationItemIdentity, getUnscopedActivationItemIdentity } from "./activationIdentity";
import { traceEnabled, traceEvent, traceGeneration } from "./troubleshootingLog";
import type { AccessSetupTarget, ActivationDataResult, ActivationItem, TrackedPimRequest } from "./types";

import { boundedInteger, type NetworkEvent } from "./troubleshooting";
export { sanitizeNetworkEvent, type NetworkEvent } from "./troubleshooting";

// Identity inputs are passed separately to the local label generator. A scoped
// role can belong to different tenants. A member and owner are distinct roles.
export type TraceSubject = { account?: string; role?: string };

// Capture consent before asynchronous work. A result from before a clear or
// opt-in cannot be linked to the account or role in a later recording.
export type DecisionTrace = (record: () => void) => void;
const skipDecision: DecisionTrace = () => {};
export function captureDecisionTrace(): DecisionTrace {
  const generation = traceGeneration();
  if (!generation) return skipDecision;
  return record => {
    if (traceGeneration() !== generation) return;
    try { record(); } catch { /* Diagnostics cannot interrupt the operation. */ }
  };
}

export function traceSubject(source: ActivationItem | TrackedPimRequest | (() => string | undefined)): TraceSubject | undefined {
  if (!traceEnabled()) return;
  try {
    if (typeof source === "function") return { account: source() };
    const tenant = source.tenantId?.toLowerCase();
    const id = "itemId" in source
      ? getUnscopedActivationItemIdentity(source.itemId)
      : getLegacyActivationItemIdentity(source);
    return {
      account: tenant && source.principalId ? tenant + ":" + source.principalId.toLowerCase() : undefined,
      role: tenant && id ? tenant + ":" + id : undefined
    };
  } catch {
    // Missing context must never block a request.
    return;
  }
}

export function traceDecision(event: Omit<NetworkEvent, "kind">, subject?: TraceSubject): void {
  if (!traceEnabled()) return;
  try {
    traceEvent({ ...event, kind: "decision" }, subject);
  } catch { /* A diagnostic failure cannot turn an accepted write into an uncertain one. */ }
}

export function traceItem(
  item: ActivationItem | TrackedPimRequest, operation: "activate" | "deactivate" | "tracking" | "approval" | "recovery",
  outcome: NetworkEvent["outcome"]
): void {
  if (!traceEnabled()) return;
  traceDecision({ operation, outcome, target: "itemType" in item ? item.itemType : item.type }, traceSubject(item));
}

export function traceAccess(
  target: AccessSetupTarget, operation: "eligible" | "active", result: ActivationDataResult, cached: boolean,
  subject?: TraceSubject
): void {
  if (!traceEnabled()) return;
  const diagnostic = Array.isArray(result.diagnostics)
    ? result.diagnostics.find((item) => item?.operation === operation) : undefined;
  const outcome = result.errors?.length ? diagnostic?.failureKind ?? "unknown" : "success";
  traceDecision({ target, operation, outcome: cached ? "cached" : outcome, count: result.items?.length }, subject);
}

export function traceAzureScopes(
  operation: "discovery" | "eligibleScopes" | "activeScopes", results: readonly PromiseSettledResult<unknown>[]
): void {
  if (!traceEnabled()) return;
  const failed = results.filter((result) => result.status === "rejected").length;
  traceDecision({
    operation, target: "azureRole", count: results.length, failed,
    outcome: !failed ? "success" : failed === results.length ? "failed" : "partial"
  });
}

function endpoint(url: string): Pick<NetworkEvent, "operation" | "target"> {
  const parsed = new URL(url);
  const path = parsed.pathname.toLowerCase();
  const azure = parsed.hostname === "management.azure.com";
  const target = azure ? "azureRole" : path.includes("/privilegedaccess/group/") ? "pimGroup" : "directoryRole";
  if (path.endsWith("/$batch")) return { operation: "batch", target: "pimGroup" };
  if (path.includes("eligibilityscheduleinstances")) return { operation: "eligible", target };
  if (path.includes("assignmentscheduleinstances")) return { operation: "active", target };
  if (path.includes("assignmentschedulerequests")) return { operation: "requests", target };
  if (path.includes("/rolemanagementpolicyassignments")) {
    const group = !azure && parsed.searchParams.get("$filter")?.includes("scopeType eq 'Group'");
    return { operation: "policy", target: group ? "pimGroup" : target };
  }
  if (path.includes("/roledefinitions")) return { operation: "definitions", target };
  if (azure && path === "/subscriptions") return { operation: "subscriptions", target };
  if (azure && path.endsWith("/managementgroups")) return { operation: "managementGroups", target };
  if (!azure && path.includes("/groups/")) return { operation: "groups" };
  if (!azure && /\/(administrativeunits|devices|users|directoryobjects)\//.test(path)) return { operation: "scopeLookup", target };
  return azure ? { operation: "azureOther", target } : { operation: "graphOther" };
}

export function traceReadWait(url: string | undefined, outcome: "retry" | "cooldown", delayMs: number, subject?: TraceSubject): void {
  if (!traceEnabled() || !url) return;
  try {
    traceDecision({ ...endpoint(url), outcome, delayMs: Math.min(Math.ceil(delayMs), 86_400_000) }, subject);
  } catch { /* Diagnostics cannot affect retry behavior. */ }
}

export type RequestTrace = {
  subject?: TraceSubject;
  write?: "validation" | "activate" | "deactivate";
  batchSize?: number;
};

// A start survives an export while the request is still pending. Never read or
// clone the response stream here. Only derive counts from the normal parser.
export function startMicrosoftTrace(url: string, method?: string, context?: RequestTrace) {
  const generation = traceGeneration();
  if (!generation) return;
  try {
    const route = endpoint(url);
    const start = Date.now();
    const call = crypto.getRandomValues(new Uint32Array(2));
    const event: NetworkEvent = {
      ...route, operation: context?.write ?? route.operation, kind: "microsoft",
      method: (method === "POST" || method === "PUT") ? method : "GET",
      call: (call[0] >>> 12) * 2 ** 32 + call[1], outcome: "started"
    };
    if (route.operation === "batch" && boundedInteger(context?.batchSize, 1, 20)) event.count = context.batchSize;
    traceEvent(event, context?.subject, generation);
    return (outcome: NetworkEvent["outcome"], status?: number, parsed?: unknown) => {
      try {
        if (generation !== traceGeneration()) return;
        const data = parsed as { value?: unknown; responses?: unknown } | undefined;
        const replies = route.operation === "batch" && outcome === "success"
          ? (Array.isArray(data?.responses) ? data.responses.slice(0, 20) : []) : undefined;
        const count = replies?.length ?? (Array.isArray(data?.value) ? data.value.length : undefined);
        const failed = replies && Math.max(replies.length, event.count ?? 0)
          - replies.filter((reply) => boundedInteger(reply?.status, 200, 299)).length;
        traceEvent({ ...event, outcome, status, durationMs: Math.max(0, Date.now() - start), count, failed }, context?.subject, generation);
        for (const reply of replies ?? []) {
          const code = reply?.status;
          const result = !boundedInteger(code, 100, 599) ? "invalidResponse" : code >= 200 && code < 300 ? "success" : "httpError";
          traceEvent({
            kind: "batch", operation: "groups", target: "pimGroup", method: "GET", call: event.call,
            status: boundedInteger(code, 100, 599) ? code : undefined, outcome: result
          }, context?.subject, generation);
        }
      } catch { /* Keep malformed results and logging failures separate from API handling. */ }
    };
  } catch { return; }
}
