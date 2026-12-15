import { afterEach, describe, expect, test, vi } from "vitest";
import { webcrypto } from "node:crypto";
import {
  DATA_CACHE_KEY, invalidateActiveCacheTargets, loadDataCache, saveApprovalOverlay,
  saveRefreshedPolicies, saveTargetRefresh, updateCacheFromTargetResults
} from "../src/lib/cache";
import { getTargetRefreshPlan } from "../src/lib/preRefresh";
import { MicrosoftApiError, readMicrosoftApiError } from "../src/lib/microsoftApiError";
import { getReadRetryDelay, readWithBackoff, retryFailedRead, retryRead } from "../src/lib/readRetry";
import type { ActivationItem, QuickPimDataCache } from "../src/lib/types";

const cacheKey = "graphPimGroup:tenant-a:user-a:scope:generation=1";
const group: ActivationItem = {
  id: "pimGroup:group-a:member", type: "pimGroup", groupId: "group-a", accessId: "member",
  tenantId: "tenant-a", principalId: "user-a", status: "eligible", scopeLabel: "Member",
  sourceName: "Support", displayName: "Support", activationPolicyState: "pending"
};
const upcoming = { ...group, status: "scheduled" as const, pendingApprovalRequestId: "request",
  activeFrom: new Date(Date.now() + 3_600_000).toISOString() };
const eligible = { items: [group], errors: [] };
const active = { items: [upcoming], errors: [] };

function seed() {
  const values: Record<string, unknown> = {};
  const set = vi.fn(async (next: Record<string, unknown>) => Object.assign(values, structuredClone(next)));
  vi.stubGlobal("chrome", { storage: { local: { get: async () => structuredClone(values), set } } });
  return { values, set };
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("independent source data", () => {
  test("a legacy aggregate without a matched account never supplies worker results", () => {
    const now = Date.now();
    const legacy = { ...active, cacheKey: "another-account", fetchedAt: now };
    const plan = getTargetRefreshPlan({ eligible: legacy, active: legacy }, "pimGroup", cacheKey, now);
    expect(plan).toMatchObject({
      eligible: true, active: true, cachedEligible: undefined, cachedActive: undefined, knownNames: []
    });
  });

  test("a warm status check reuses names but not old status or another token's metadata", () => {
    const now = Date.now();
    const cache: QuickPimDataCache = {
      eligibleByTarget: { pimGroup: { ...eligible, fetchedAt: now - 11 * 60_000, cacheKey } },
      activeByTarget: { pimGroup: { ...active, fetchedAt: now - 11 * 60_000, cacheKey } }
    };
    expect(getTargetRefreshPlan(cache, "pimGroup", cacheKey, now)).toMatchObject({
      eligible: false, active: true, knownNames: [upcoming, group]
    });
    expect(getTargetRefreshPlan(cache, "pimGroup", cacheKey, now, true)).toMatchObject({
      eligible: true, active: true, knownNames: []
    });
    expect(getTargetRefreshPlan(cache, "pimGroup", cacheKey + "-2", now)).toMatchObject({
      eligible: true, active: true, knownNames: []
    });
    cache.eligibleByTarget!.pimGroup!.fetchedAt -= 30 * 60_000;
    cache.activeByTarget!.pimGroup!.fetchedAt = now;
    expect(getTargetRefreshPlan(cache, "pimGroup", cacheKey, now)).toMatchObject({ eligible: true, active: false });
  });

  test("a successful name lookup cannot turn a failed request list into a complete status refresh", () => {
    const cache = updateCacheFromTargetResults({ activeByTarget: { pimGroup: { ...active, fetchedAt: 1, cacheKey } } },
      "active", ["pimGroup"], { pimGroup: {
        items: [], errors: ["Forbidden"], diagnostics: [
          { target: "pimGroup", checkedAt: new Date().toISOString(), success: true, operation: "nameLookup" },
          { target: "pimGroup", checkedAt: new Date().toISOString(), success: false, operation: "active" }
        ]
      } }, 3, { pimGroup: cacheKey }, 2);
    expect(cache.activeByTarget?.pimGroup).toMatchObject({ ...active, fetchedAt: 1, errors: ["Forbidden"], refreshStartedAt: 2 });
  });

  test("invalidating assignment status preserves names without extending their age", async () => {
    seed();
    const now = Date.now();
    const learned = now - 29 * 60_000;
    await saveTargetRefresh("pimGroup", cacheKey, now - 60_000, { active }, learned);
    await invalidateActiveCacheTargets(["pimGroup"], now);
    const cache = await loadDataCache();
    expect(getTargetRefreshPlan(cache, "pimGroup", cacheKey, now)).toMatchObject({
      active: true, knownNames: [upcoming], reusedNamesAt: learned
    });
    expect(getTargetRefreshPlan(cache, "pimGroup", cacheKey, now + 60_000).knownNames).toEqual([]);
  });

  test("a newer single-row cancellation survives a slow list followed by a late policy response", async () => {
    const { values, set } = seed();
    const now = Date.now() - 10_000;
    await saveTargetRefresh("pimGroup", cacheKey, now, { eligible, active });
    expect(set).toHaveBeenCalledTimes(1);
    expect(values[DATA_CACHE_KEY]).toBeDefined();
    const sibling = { ...upcoming, pendingApprovalRequestId: "other" };
    await saveTargetRefresh("pimGroup", cacheKey, now + 1, { active: { items: [upcoming, sibling], errors: [] } });
    await saveApprovalOverlay(upcoming, undefined, now + 3);
    await saveTargetRefresh("pimGroup", cacheKey, now + 2, { eligible, active: { items: [upcoming, sibling], errors: [] } });
    await saveRefreshedPolicies("pimGroup", cacheKey, now + 2, [{ ...group, activationPolicyState: "ready" }], {
      target: "pimGroup", checkedAt: new Date().toISOString(), success: true, operation: "policy"
    });
    const data = await loadDataCache();
    expect(data.activeByTarget?.pimGroup?.items.map((item) => item.pendingApprovalRequestId)).toEqual(["other"]);
    expect(data.eligibleByTarget?.pimGroup?.items[0].activationPolicyState).toBe("ready");
    await saveTargetRefresh("pimGroup", cacheKey, now + 4, { active });
    expect((await loadDataCache()).activeByTarget?.pimGroup?.rowCheckedAt).toBeUndefined();
  });

  test("a slow check cannot undo invalidation or overwrite a newer account", async () => {
    seed();
    const now = Date.now() - 10_000;
    await saveTargetRefresh("pimGroup", cacheKey, now, { eligible, active });
    await invalidateActiveCacheTargets(["pimGroup"], now + 2);
    await saveTargetRefresh("pimGroup", cacheKey, now + 1, { active });
    expect((await loadDataCache()).activeByTarget?.pimGroup?.fetchedAt).toBe(0);
    const changed = cacheKey.replace("user-a", "user-b");
    await saveTargetRefresh("pimGroup", changed, now + 3, { active: { items: [], errors: [] } });
    await saveApprovalOverlay(upcoming, upcoming, now + 4);
    await saveTargetRefresh("pimGroup", cacheKey, now + 1, { active });
    expect((await loadDataCache()).activeByTarget?.pimGroup).toMatchObject({ cacheKey: changed, items: [] });
  });
});

describe("read retry budget", () => {
  test("a second popup respects the same read's deadline without blocking other scopes or tokens", async () => {
    vi.stubGlobal("crypto", webcrypto);
    vi.useFakeTimers();
    const source = { token: "account-a", url: "https://graph.microsoft.com/test/a" };
    const operation = vi.fn().mockRejectedValueOnce(new MicrosoftApiError("Throttled", 429, undefined, "30")).mockResolvedValue("ok");
    await expect(readWithBackoff(source, operation)).rejects.toThrow("Throttled");
    await expect(readWithBackoff(source, operation)).rejects.toThrow(/wait/);
    expect(operation).toHaveBeenCalledTimes(1);
    await expect(readWithBackoff({ ...source, token: "account-b" }, operation)).resolves.toBe("ok");
    await expect(readWithBackoff({ ...source, url: source.url + "/other" }, operation)).resolves.toBe("ok");
    await vi.advanceTimersByTimeAsync(30_000);
    await expect(readWithBackoff(source, operation)).resolves.toBe("ok");
  });

  test("uses server delays and declines waits beyond the inline budget", async () => {
    const now = Date.parse("2026-01-01T10:00:00Z");
    expect(getReadRetryDelay("2", now)).toBe(2000);
    expect(getReadRetryDelay(new Date(now + 4_000).toUTCString(), now)).toBe(4000);
    expect(getReadRetryDelay("120", now)).toBeUndefined();
    const error = await readMicrosoftApiError(new Response("Slow down", { status: 429, headers: { "Retry-After": "9" } }));
    const operation = vi.fn().mockRejectedValue(error);
    await expect(retryRead(operation)).rejects.toBe(error);
    expect(operation).toHaveBeenCalledTimes(1);
    const forbidden = vi.fn().mockRejectedValue(new MicrosoftApiError("Forbidden", 403));
    await expect(retryRead(forbidden)).rejects.toThrow("Forbidden");
    expect(forbidden).toHaveBeenCalledTimes(1);
  });

  test("shares one bounded retry budget across batches and stops on abort", async () => {
    vi.useFakeTimers();
    const throttled = new MicrosoftApiError("Too many requests", 429, undefined, "1");
    let running = 0, maximum = 0;
    const operation = vi.fn(async () => {
      maximum = Math.max(maximum, ++running);
      await new Promise((resolve) => setTimeout(resolve, 5));
      running--;
    });
    const waiting = Promise.all(Array.from({ length: 60 }, () => retryFailedRead(throttled, operation)));
    await vi.advanceTimersByTimeAsync(999);
    expect(operation).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(500);
    await waiting;
    expect(maximum).toBe(3);
    expect(operation).toHaveBeenCalledTimes(60);
    const controller = new AbortController();
    const cancelled = expect(retryFailedRead(throttled, operation, controller.signal)).rejects.toBe(throttled);
    controller.abort();
    await vi.advanceTimersByTimeAsync(1_000);
    await cancelled;
    expect(operation).toHaveBeenCalledTimes(60);
  });
});
