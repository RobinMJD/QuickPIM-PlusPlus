import type { AccessSetupTarget } from "./types";

export const TROUBLESHOOTING_KEY = "quickPimTroubleshooting.v1";
export const RETENTION_MS = 86_400_000;

export type TroubleshootingStatus = { enabled: boolean; count: number; limited: boolean };
export type ExportTrigger = "manual" | "shortcut";
export type SourceState = "checking" | "sign-in" | "retry" | "resolved" | "retry-click" | "refresh-click";
export type PageEvent =
  | { kind: "source"; target: AccessSetupTarget; state: SourceState }
  | { kind: "github"; operation: "releases" | "commits"; outcome: "started" | "success" | "network" | "timeout" | "error";
      status: number; durationMs: number; call: number };

// Reconstruct every field. Never forward a runtime message or arbitrary string.
export function pageEvent(input: unknown): PageEvent | undefined {
  if (!input || typeof input !== "object") return;
  const event = input as PageEvent;
  if (event.kind === "source") {
    const { target, state } = event;
    if (["directoryRole", "pimGroup", "azureRole"].includes(target)
      && ["checking", "sign-in", "retry", "resolved", "retry-click", "refresh-click"].includes(state)) {
      return { kind: "source", target, state };
    }
  } else if (event.kind === "github") {
    const { operation, status, durationMs, outcome, call } = event;
    if (["releases", "commits"].includes(operation) && ["started", "success", "network", "timeout", "error"].includes(outcome)
      && Number.isInteger(status) && (status === 0 || (status >= 100 && status < 600))
      && Number.isSafeInteger(call) && call >= 0
      && Number.isInteger(durationMs) && durationMs >= 0 && durationMs <= RETENTION_MS) {
      return { kind: "github", operation, status, durationMs, outcome, call };
    }
  }
}

export function validGeneration(value: unknown): value is string {
  return typeof value === "string" && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(value);
}

// These enums are the entire vocabulary of the Microsoft trace. In particular
// no server-provided error code, identifier, header or string is a log field.
const kinds = ["microsoft", "batch", "decision"] as const;
const operations = [
  "eligible", "active", "requests", "policy", "definitions", "subscriptions", "managementGroups",
  "groups", "scopeLookup", "batch", "graphOther", "azureOther", "validation", "activate", "deactivate",
  "tracking", "approval", "refresh", "portalScan", "recovery", "graphSession", "azureSession",
  "eligibleScopes", "activeScopes", "discovery", "toolbarIcon"
] as const;
const outcomes = [
  "started", "success", "partial", "httpError", "invalidResponse", "timeout", "canceled", "network",
  "retry", "cooldown", "cached", "joined", "stale", "unchanged", "changed", "accountChanged",
  "interactionRequired", "waiting", "verified", "missingToken", "expiredToken", "rejectedToken",
  "missingCapability", "forbidden", "claimsChallenge", "unknown", "submitted", "pendingApproval",
  "provisioning", "scheduled", "active", "completed", "denied", "failed", "expired", "statusUnavailable",
  "uncertain", "minimumDuration", "needsPortalRefresh", "accountMismatch"
] as const;
const targets = ["directoryRole", "pimGroup", "azureRole"] as const;
const methods = ["GET", "POST", "PUT"] as const;

export interface NetworkEvent {
  kind: typeof kinds[number];
  operation: typeof operations[number];
  outcome: typeof outcomes[number];
  target?: AccessSetupTarget;
  method?: typeof methods[number];
  status?: number;
  durationMs?: number;
  delayMs?: number;
  call?: number;
  count?: number;
  failed?: number;
}

function allowed<T extends string>(values: readonly T[], value: unknown): value is T {
  return typeof value === "string" && values.some((candidate) => candidate === value);
}

export function boundedInteger(value: unknown, min: number, max: number): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= min && value <= max;
}

export function sanitizeNetworkEvent(input: unknown): NetworkEvent | undefined {
  if (!input || typeof input !== "object") return;
  const { kind, operation, outcome, target, method, status, durationMs, delayMs, call, count, failed } = input as Record<string, unknown>;
  if (!allowed(kinds, kind) || !allowed(operations, operation) || !allowed(outcomes, outcome)) return;
  const event: NetworkEvent = { kind, operation, outcome };
  if (allowed(targets, target)) event.target = target;
  if (allowed(methods, method)) event.method = method;
  if (boundedInteger(status, 100, 599)) event.status = status;
  if (boundedInteger(durationMs, 0, 86_400_000)) event.durationMs = durationMs;
  if (boundedInteger(delayMs, 0, 86_400_000)) event.delayMs = delayMs;
  if (boundedInteger(call, 0, Number.MAX_SAFE_INTEGER)) event.call = call;
  if (boundedInteger(count, 0, 1_000_000)) event.count = count;
  if (boundedInteger(failed, 0, 1_000_000)) event.failed = failed;
  return event;
}
