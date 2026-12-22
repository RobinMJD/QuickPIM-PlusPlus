import { webcrypto } from "node:crypto";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { fetchMicrosoftApi } from "../src/lib/microsoftFetch";
import { MicrosoftApiError } from "../src/lib/microsoftApiError";
import { readWithBackoff } from "../src/lib/readRetry";
import {
  captureDecisionTrace, sanitizeNetworkEvent, traceAccess, traceAzureScopes, traceItem, traceSubject,
  type NetworkEvent, type TraceSubject
} from "../src/lib/troubleshootingNetwork";
import type { ActivationItem, TrackedPimRequest } from "../src/lib/types";

const log = vi.hoisted(() => ({
  generation: "first" as string | undefined,
  record: vi.fn<(event: NetworkEvent, subject?: TraceSubject, generation?: string) => void>()
}));
vi.mock("../src/lib/troubleshootingLog", () => ({
  traceEvent: log.record,
  traceEnabled: () => Boolean(log.generation),
  traceGeneration: () => log.generation
}));

const sentinel = "PRIVATE_AUTH_HEADER_OR_RESPONSE";
const root = "https://graph.microsoft.com/v1.0";
const scopes = "https://management.azure.com/subscriptions";
const url = root + "/identityGovernance/privilegedAccess/group/eligibilityScheduleInstances?$skiptoken=" + sentinel;
const parse = (r: Response) => r.json();
const events = () => log.record.mock.calls.map(([event]) => event);
const respond = (value: unknown, status = 200) =>
  async () => new Response(JSON.stringify(value), { status, headers: { "Set-Cookie": sentinel } });

beforeEach(() => {
  vi.stubGlobal("crypto", webcrypto);
  log.generation = "first";
  log.record.mockReset();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("private Microsoft call summaries", () => {
  test("does no identity, trace or response inspection when disabled", async () => {
    log.generation = undefined;
    const account = vi.fn(() => sentinel);
    const inspect = vi.fn();
    traceSubject(account);
    const result = await fetchMicrosoftApi(url, {}, 500, async () => ({ get value() { return inspect(); } }), undefined, respond({}));
    expect(result).toBeDefined();
    expect(account).not.toHaveBeenCalled();
    expect(inspect).not.toHaveBeenCalled();
    expect(events()).toEqual([]);
  });

  test("pairs parallel attempts with counts while excluding URLs, cookies, headers and body fields", async () => {
    const init = { headers: { Authorization: "Bearer " + sentinel } };
    const payload = { value: [{ identity: sentinel }], "@odata.nextLink": sentinel };
    const results = await Promise.all([url, scopes + "?api-version=" + sentinel].map((endpoint) =>
      fetchMicrosoftApi(endpoint, init, 1000, parse, undefined, respond(payload))));
    expect(results).toEqual([payload, payload]);
    const records = events();
    expect(records).toHaveLength(4);
    expect(new Set(records.map((record) => record.call)).size).toBe(2);
    for (const target of ["pimGroup", "azureRole"]) {
      const [start, end] = records.filter((record) => record.target === target);
      expect(start).toMatchObject({ kind: "microsoft", method: "GET", outcome: "started" });
      expect(end).toMatchObject({ call: start.call, status: 200, outcome: "success", count: 1 });
    }
    expect(JSON.stringify(log.record.mock.calls)).not.toContain(sentinel);
  });

  test("summarizes inner Graph failures independently of a successful outer batch", async () => {
    const responses = [200, 429, 503, sentinel].map((status) => ({ status, body: sentinel, id: sentinel }));
    await fetchMicrosoftApi(root + "/$batch", { method: "POST", body: sentinel }, 500, parse, undefined, respond({ responses }),
      { batchSize: 5 });
    const [start, end, ...batch] = events();
    expect(start.count).toBe(5);
    expect(end).toMatchObject({ kind: "microsoft", method: "POST", outcome: "success", count: 4, failed: 4, status: 200 });
    expect(batch.every((record) => record.kind === "batch" && record.call === start.call)).toBe(true);
    expect(batch.map(({ outcome, status }) => [outcome, status])).toEqual([
      ["success", 200], ["httpError", 429], ["httpError", 503], ["invalidResponse", undefined]
    ]);
    expect(JSON.stringify(log.record.mock.calls)).not.toContain(sentinel);
  });

  test("keeps timeout and cancellation distinct after headers, with one terminal event each", async () => {
    vi.useFakeTimers();
    const abort = new AbortController();
    const stalled = () => new Promise<never>(() => undefined);
    const timedOut = expect(fetchMicrosoftApi(url, {}, 500, stalled, undefined, respond({}))).rejects.toThrow(/timed out/);
    const canceled = expect(fetchMicrosoftApi(url, {}, 500, stalled, abort.signal, respond({}))).rejects.toThrow(/canceled/);
    await vi.advanceTimersByTimeAsync(100);
    abort.abort();
    await vi.advanceTimersByTimeAsync(500);
    await Promise.all([timedOut, canceled]);
    expect(events().map((entry) => entry.outcome)).toEqual(["started", "started", "canceled", "timeout"]);
    expect(events()[2]).toMatchObject({ status: 200, durationMs: 100 });
    expect(events()[3]).toMatchObject({ status: 200, durationMs: 500 });
  });

  test("handles transport, HTTP and parsing failures without recording arbitrary strings", async () => {
    const failure = new Error(sentinel);
    const fail = async (): Promise<never> => { throw failure; };
    await expect(fetchMicrosoftApi(url, {}, 500, parse, undefined, fail)).rejects.toBe(failure);
    await expect(fetchMicrosoftApi(url, {}, 500, fail, undefined, respond(sentinel, 401))).rejects.toBe(failure);
    await expect(fetchMicrosoftApi(url, {}, 500, fail, undefined, respond(sentinel))).rejects.toBe(failure);
    expect(events().filter((entry) => entry.outcome !== "started").map(({ outcome }) => outcome))
      .toEqual(["network", "httpError", "invalidResponse"]);
    expect(JSON.stringify(log.record.mock.calls)).not.toContain(sentinel);
  });

  test("prevents a delayed result crossing a purge, disable or re-enable", async () => {
    await fetchMicrosoftApi(url, {}, 500, async () => {
      log.generation = "second";
      return { value: [sentinel] };
    }, undefined, respond({}));
    expect(events().map((entry) => entry.outcome)).toEqual(["started"]);
  });

  test.each([undefined, "first"])("keeps decisions from an earlier consent state (%s) out of a new report", async initial => {
    log.generation = initial;
    const report = captureDecisionTrace();
    const readIdentity = vi.fn(() => sentinel);
    const settled = Promise.resolve().then(() => report(() => {
      traceAccess("pimGroup", "active", { items: [], errors: [] }, false, traceSubject(readIdentity));
    }));
    log.generation = "second";
    await settled;
    expect(readIdentity).not.toHaveBeenCalled();
    expect(events()).toEqual([]);
    captureDecisionTrace()(() => traceAzureScopes("discovery", []));
    expect(events()).toHaveLength(1);
  });

  test("does not copy a previous recording's retry decision into a new one", async () => {
    const scope = { url: scopes, token: sentinel, subject: { account: "test-account" } };
    const throttled = new MicrosoftApiError(sentinel, 429, sentinel, "60");
    const operation = vi.fn(async () => {
      log.generation = "second";
      throw throttled;
    });
    await expect(readWithBackoff(scope, operation)).rejects.toBe(throttled);
    expect(operation).toHaveBeenCalledTimes(1);
    expect(events()).toEqual([]);
  });

  test("never replaces a Microsoft response if the recorder fails", async () => {
    log.record.mockImplementation(() => { throw new Error("storage"); });
    await expect(fetchMicrosoftApi(url, {}, 500, parse, undefined, respond({ value: [] }))).resolves.toEqual({ value: [] });
  });

  test("summarizes retry cooldowns, source diagnostics and partial results safely", async () => {
    const scope = { url, token: sentinel, subject: { account: "test-account" } };
    const operation = vi.fn().mockRejectedValue(new MicrosoftApiError(sentinel, 429, sentinel, "60"));
    await expect(readWithBackoff(scope, operation)).rejects.toThrow();
    await expect(readWithBackoff(scope, operation)).rejects.toThrow(/wait/);
    expect(operation).toHaveBeenCalledTimes(1);
    traceAzureScopes("discovery", [{ status: "fulfilled", value: sentinel }, { status: "rejected", reason: sentinel }]);
    traceAccess("pimGroup", "eligible", {
      items: [], errors: [sentinel],
      diagnostics: [{ target: "pimGroup", operation: "eligible", failureKind: "rejectedToken", checkedAt: "", success: false, error: sentinel }]
    }, false);
    expect(events().map(({ outcome }) => outcome)).toEqual(["cooldown", "cooldown", "partial", "rejectedToken"]);
    expect(log.record.mock.calls[1][1]).toEqual(scope.subject);
    expect(events()[2]).toMatchObject({ failed: 1, count: 2, target: "azureRole" });
    expect(JSON.stringify(log.record.mock.calls)).not.toContain(sentinel);
  });

  test("only accepts explicit scalar fields and finite in-range values", () => {
    const base = { kind: "microsoft", operation: "eligible", outcome: "started" };
    expect(sanitizeNetworkEvent({
      ...base, url: sentinel, target: sentinel, method: sentinel, code: sentinel, status: sentinel,
      delayMs: [123], count: -1, failed: 1.5, call: NaN, durationMs: Infinity
    })).toEqual(base);
    for (const field of Object.keys(base)) expect(sanitizeNetworkEvent({ ...base, [field]: sentinel })).toBeUndefined();
  });

  test("links repeat requests through the label generator and separates tenant, scope and membership", async () => {
    const item = {
      principalId: "principal-A", tenantId: "tenant-A", type: "pimGroup", id: "pimGroup:group-A:owner",
      sourceName: sentinel, displayName: sentinel, groupId: "group-A", accessId: "owner", status: "eligible", scopeLabel: sentinel
    } satisfies ActivationItem;
    traceItem(item, "activate", "started");
    const subject = traceSubject(item);
    expect(traceSubject({
      principalId: "principal-a", tenantId: "tenant-a", itemType: "pimGroup", itemId: "tenant:tenant-a:pimGroup:group-a:owner"
    } as TrackedPimRequest)).toEqual(subject);
    expect(traceSubject({ ...item, tenantId: "tenant-B" })?.account).not.toEqual(subject?.account);
    expect(traceSubject({ ...item, tenantId: "tenant-B" })?.role).not.toEqual(subject?.role);
    expect(traceSubject({ ...item, id: sentinel })?.role).toEqual(subject?.role);
    expect(traceSubject({ ...item, accessId: "member" })?.role).not.toEqual(subject?.role);
    const directory = { ...item, type: "directoryRole", roleDefinitionId: "role", directoryScopeId: "/" } satisfies ActivationItem;
    expect(traceSubject({ ...directory, directoryScopeId: "/administrativeUnits/unit" })?.role)
      .not.toEqual(traceSubject(directory)?.role);
    await fetchMicrosoftApi(root + "/identityGovernance/privilegedAccess/group/assignmentScheduleRequests",
      { method: "POST", body: sentinel }, 500, parse, undefined, respond({ status: sentinel }, 201), { subject, write: "activate" });
    expect(log.record.mock.calls.every(([, local]) => local?.role === subject?.role && local?.account === subject?.account)).toBe(true);
    expect(JSON.stringify(events())).not.toMatch(/principal|tenant-a|group-a|PRIVATE_AUTH/i);
    expect(events().at(-1)).toMatchObject({ operation: "activate", method: "POST", status: 201 });
  });
});
