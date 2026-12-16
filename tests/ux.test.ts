import { describe, expect, test } from "vitest";
import {
  DEFAULT_ACTIVE_CACHE_TTL_MS,
  DEFAULT_ELIGIBLE_CACHE_TTL_MS,
  STALE_ELIGIBLE_CACHE_TTL_MS,
  formatCacheAge,
  getActivationDataWithCache,
  getDataWithCache,
  getTargetCacheStatus,
  getTargetEntriesFromCache,
  isCacheEntryFresh,
  mergeDataCachesForSave,
  replaceApprovalOverlay,
  sanitizeDataCache,
  splitActivationResultByTarget,
  updateCacheFromTargetResults
} from "../src/lib/cache";
import {
  ENTRA_PORTAL_URLS,
  formatActivationStatusLabel,
  formatLoadMessages,
  getActivationStatusTitle,
  getActivationRequirements,
  coerceDurationForItems,
  getDurationOptions,
  getRemainingSelectedIdsAfterActivationResults,
  getRequestReconciliationTargets,
  getPortalUrlForTab,
  getActivatableItems,
  getDeactivatableItems,
  getActiveStatusTitle,
  getPopupAccessSourceStatuses,
  getPopupAccessStatusSummary,
  isHighPrivilegeItem,
  mergeEligibleWithActive,
  attachKnownTenantIdentities,
  tokenStatusText
} from "../src/lib/popupModel";
import { buildDirectoryRoleDefinitionNameMap, normalizeDirectoryRole, normalizePimGroup } from "../src/lib/pim";
import { isPrivilegedAzureRoleDefinition } from "../src/lib/privilegedRoles";
import { makeTokenStatus, refreshTokenStatusFreshness } from "../src/lib/token";
import type { ActivationItem } from "../src/lib/types";

const directoryRole: ActivationItem = {
  id: "directoryRole:reader:/",
  type: "directoryRole",
  sourceName: "Global Reader",
  displayName: "Global Reader",
  principalId: "user-1",
  roleDefinitionId: "reader",
  directoryScopeId: "/",
  scopeLabel: "Tenant",
  status: "eligible"
};

const azureRole: ActivationItem = {
  id: "azureRole:contributor:/subscriptions/sub-1",
  type: "azureRole",
  sourceName: "Contributor",
  displayName: "Contributor",
  principalId: "user-1",
  roleDefinitionId: "contributor",
  scope: "/subscriptions/sub-1",
  scopeLabel: "Production",
  status: "eligible"
};

describe("popup cache helpers", () => {
  test("drops malformed cached data and strips unused raw API payloads", () => {
    const now = Date.parse("2026-05-18T12:00:00.000Z");
    const cache = sanitizeDataCache({
      eligible: {
        items: [
          { ...directoryRole, raw: { expandedProperties: { unnecessary: true } } },
          { id: "missing-required-fields", type: "directoryRole", status: "eligible" }
        ],
        errors: ["Graph warning", 42],
        fetchedAt: now,
        diagnostics: [
          { target: "directoryRole", success: true, checkedAt: new Date(now).toISOString(), endpointLabel: "Directory roles" },
          { target: "invalid", success: false, checkedAt: "not-a-date" }
        ]
      },
      active: { items: "not-an-array", fetchedAt: now },
      eligibleByTarget: {
        directoryRole: {
          items: [azureRole, directoryRole],
          errors: [],
          fetchedAt: now
        }
      }
    });

    expect(cache.eligible?.items).toEqual([directoryRole]);
    expect(cache.eligible?.items[0]).not.toHaveProperty("raw");
    expect(cache.eligible?.errors).toEqual(["Graph warning"]);
    expect(cache.eligible?.diagnostics).toEqual([
      expect.objectContaining({ target: "directoryRole", success: true })
    ]);
    expect(cache).not.toHaveProperty("active");
    expect(cache.eligibleByTarget?.directoryRole?.items).toEqual([directoryRole]);
  });

  test("rejects future-dated cache entries so a bad clock cannot pin stale role data", () => {
    const now = Date.parse("2026-05-18T12:00:00.000Z");
    expect(sanitizeDataCache({
      eligible: {
        items: [directoryRole],
        errors: [],
        fetchedAt: now + 10 * 60_000,
        cacheKey: "stale-account"
      }
    }, now)).toEqual({ version: 2 });
  });

  test("bounds malformed cache arrays before normalizing their contents", () => {
    const now = Date.parse("2026-05-18T12:00:00.000Z");
    const cache = sanitizeDataCache({
      eligible: {
        items: [...Array.from({ length: 4_000 }, () => null), directoryRole],
        errors: [...Array.from({ length: 80 }, () => null), "late error"],
        diagnostics: [
          { target: "directoryRole", success: true, checkedAt: new Date(now).toISOString() },
          ...Array.from({ length: 160 }, () => null),
          { target: "pimGroup", success: true, checkedAt: new Date(now).toISOString() }
        ],
        fetchedAt: now
      }
    }, now);

    expect(cache.eligible?.items).toEqual([]);
    expect(cache.eligible?.errors).toEqual([
      "Cached role data is incomplete: showing 0 of at least 4001 items."
    ]);
    expect(cache.eligible).toMatchObject({ truncated: true, totalItems: 4001 });
    expect(cache.eligible?.diagnostics).toEqual([
      expect.objectContaining({ target: "pimGroup", success: true })
    ]);
  });

  test("uses separate freshness windows for eligible and active data", () => {
    const now = Date.parse("2026-05-18T12:00:00.000Z");

    expect(
      isCacheEntryFresh({ items: [directoryRole], errors: [], fetchedAt: now - DEFAULT_ELIGIBLE_CACHE_TTL_MS + 1 }, DEFAULT_ELIGIBLE_CACHE_TTL_MS, now)
    ).toBe(true);
    expect(
      isCacheEntryFresh({ items: [directoryRole], errors: [], fetchedAt: now - DEFAULT_ELIGIBLE_CACHE_TTL_MS - 1 }, DEFAULT_ELIGIBLE_CACHE_TTL_MS, now)
    ).toBe(false);
    expect(
      isCacheEntryFresh({ items: [], errors: [], fetchedAt: now - DEFAULT_ACTIVE_CACHE_TTL_MS - 1 }, DEFAULT_ACTIVE_CACHE_TTL_MS, now)
    ).toBe(false);
    expect(DEFAULT_ACTIVE_CACHE_TTL_MS).toBeGreaterThanOrEqual(10 * 60 * 1000);
    expect(isCacheEntryFresh({ items: [], errors: [], fetchedAt: now + 10 * 60_000 }, DEFAULT_ACTIVE_CACHE_TTL_MS, now)).toBe(false);
  });

  test("preserves same-identity cached items when a forced target refresh fails", () => {
    const now = Date.parse("2026-05-18T12:10:00.000Z");
    const cache = updateCacheFromTargetResults(
      {
        eligibleByTarget: {
          directoryRole: { items: [directoryRole], errors: [], fetchedAt: now - 60_000, cacheKey: "tenant-a" }
        }
      },
      "eligible",
      ["directoryRole"],
      {
        directoryRole: {
          items: [],
          errors: ["Graph request failed"],
          diagnostics: [{ target: "directoryRole", success: false, checkedAt: new Date(now).toISOString(), error: "Graph request failed" }]
        }
      },
      now,
      { directoryRole: "tenant-a" }
    );
    expect(cache.eligibleByTarget?.directoryRole?.items).toEqual([directoryRole]);
    expect(cache.eligibleByTarget?.directoryRole?.fetchedAt).toBe(now - 60_000);
    expect(cache.eligibleByTarget?.directoryRole?.refreshStartedAt).toBe(now);
    expect(isCacheEntryFresh(cache.eligibleByTarget?.directoryRole, DEFAULT_ELIGIBLE_CACHE_TTL_MS, now, "tenant-a")).toBe(false);
  });

  test("restores missing tenant identity from a target cache key without overwriting known identity", () => {
    const now = Date.parse("2026-05-18T12:10:00.000Z");
    const cache = sanitizeDataCache({
      eligibleByTarget: {
        directoryRole: {
          items: [directoryRole, { ...directoryRole, id: "directoryRole:admin:/", tenantId: "tenant-known" }],
          errors: [],
          fetchedAt: now,
          cacheKey: "graphDirectory:tenant-cached:user-1:scope-signature"
        }
      }
    }, now);

    expect(cache.eligibleByTarget?.directoryRole?.items).toEqual([
      expect.objectContaining({ id: directoryRole.id, tenantId: "tenant-cached" }),
      expect.objectContaining({ id: "directoryRole:admin:/", tenantId: "tenant-known" })
    ]);

    const missingIdentityCache = sanitizeDataCache({
      eligible: {
        items: [directoryRole],
        errors: [],
        fetchedAt: now,
        cacheKey: "graph:missing|azure:missing"
      }
    }, now);
    expect(missingIdentityCache.eligible?.items[0].tenantId).toBeUndefined();

    const mismatchedPrincipalCache = sanitizeDataCache({
      eligible: {
        items: [directoryRole],
        errors: [],
        fetchedAt: now,
        cacheKey: "graphDirectory:tenant-cached:other-user:scope-signature"
      }
    }, now);
    expect(mismatchedPrincipalCache.eligible?.items[0].tenantId).toBeUndefined();
  });

  test("attaches only a matching target token tenant to request items", () => {
    const items = attachKnownTenantIdentities([directoryRole, { ...directoryRole, id: "directoryRole:other:/", principalId: "other-user" }], {
      graph: { hasToken: true, tenantId: "tenant-generic", principalId: "user-1" },
      graphTargets: {
        directoryRole: { hasToken: true, tenantId: "tenant-directory", principalId: "user-1" }
      },
      azureManagement: { hasToken: false }
    });

    expect(items[0]).toMatchObject({ tenantId: "tenant-directory" });
    expect(items[1].tenantId).toBeUndefined();
  });

  test("preserves disjoint target refreshes when cache writers save different feature areas", () => {
    const now = Date.parse("2026-05-18T12:10:00.000Z");
    const merged = mergeDataCachesForSave(
      {
        eligibleByTarget: {
          directoryRole: { items: [directoryRole], errors: [], fetchedAt: now, cacheKey: "tenant-a:user-a:directoryRole" }
        }
      },
      {
        eligibleByTarget: {
          azureRole: { items: [azureRole], errors: [], fetchedAt: now + 1, cacheKey: "tenant-a:user-a:azureRole" }
        }
      }
    );

    expect(merged.eligibleByTarget?.directoryRole?.items).toEqual([directoryRole]);
    expect(merged.eligibleByTarget?.azureRole?.items).toEqual([azureRole]);
  });

  test("replaces older cache entries when the captured identity changes", () => {
    const current = { items: [directoryRole], errors: [], fetchedAt: 200, cacheKey: "tenant-a:user-a" };
    const incoming = { items: [], errors: ["Missing token"], fetchedAt: 0, cacheKey: "tenant-b:user-b" };

    expect(mergeDataCachesForSave({ eligible: current }, { eligible: incoming }).eligible).toEqual(incoming);
  });

  test("does not let an older refresh overwrite a newer account cache after completing late", () => {
    const current = {
      items: [],
      errors: ["Missing token"],
      fetchedAt: 0,
      refreshStartedAt: 300,
      cacheKey: "tenant-b:user-b"
    };
    const incoming = {
      items: [directoryRole],
      errors: [],
      fetchedAt: 400,
      refreshStartedAt: 100,
      cacheKey: "tenant-a:user-a"
    };

    expect(mergeDataCachesForSave({ eligible: current }, { eligible: incoming }).eligible).toEqual(current);
  });

  test("lets a newer account refresh invalidate an older successful cache", () => {
    const current = {
      items: [directoryRole],
      errors: [],
      fetchedAt: 400,
      refreshStartedAt: 100,
      cacheKey: "tenant-a:user-a"
    };
    const incoming = {
      items: [],
      errors: ["Missing token"],
      fetchedAt: 0,
      refreshStartedAt: 300,
      cacheKey: "tenant-b:user-b"
    };

    expect(mergeDataCachesForSave({ eligible: current }, { eligible: incoming }).eligible).toEqual(incoming);
  });

  test("does not let a concurrent same-account failure discard successful cached data", () => {
    const successful = {
      items: [directoryRole],
      errors: [],
      fetchedAt: 400,
      refreshStartedAt: 100,
      cacheKey: "tenant-a:user-a"
    };
    const newerFailure = {
      items: [],
      errors: ["Graph request timed out"],
      fetchedAt: 0,
      refreshStartedAt: 300,
      cacheKey: "tenant-a:user-a"
    };

    expect(mergeDataCachesForSave({ eligible: successful }, { eligible: newerFailure }).eligible).toMatchObject({
      items: [directoryRole],
      errors: ["Graph request timed out"],
      fetchedAt: 400,
      refreshStartedAt: 300,
      cacheKey: "tenant-a:user-a"
    });
  });

  test("keeps a late same-account success even if a newer refresh already failed", () => {
    const newerFailure = {
      items: [],
      errors: ["Graph request timed out"],
      fetchedAt: 0,
      refreshStartedAt: 300,
      cacheKey: "tenant-a:user-a"
    };
    const lateSuccess = {
      items: [directoryRole],
      errors: [],
      fetchedAt: 400,
      refreshStartedAt: 100,
      cacheKey: "tenant-a:user-a"
    };

    expect(mergeDataCachesForSave({ eligible: newerFailure }, { eligible: lateSuccess }).eligible).toMatchObject({
      items: [directoryRole],
      errors: ["Graph request timed out"],
      fetchedAt: 400,
      refreshStartedAt: 300,
      cacheKey: "tenant-a:user-a"
    });
  });

  test("does not copy one feature failure into unrelated target results", () => {
    const split = splitActivationResultByTarget(
      {
        items: [directoryRole],
        errors: ["PIM Groups failed"],
        diagnostics: [
          { target: "directoryRole", success: true, checkedAt: "2026-05-18T12:00:00.000Z" },
          { target: "pimGroup", success: false, checkedAt: "2026-05-18T12:00:00.000Z", error: "PIM Groups failed" }
        ]
      },
      ["directoryRole", "pimGroup"]
    );
    expect(split.directoryRole?.errors).toEqual([]);
    expect(split.pimGroup?.errors).toEqual(["PIM Groups failed"]);
  });

  test("formats cache age in minutes for status copy", () => {
    const now = Date.parse("2026-05-18T12:10:00.000Z");
    expect(formatCacheAge(Date.parse("2026-05-18T12:09:20.000Z"), now)).toBe("less than 1 min ago");
    expect(formatCacheAge(Date.parse("2026-05-18T12:02:00.000Z"), now)).toBe("8 min ago");
  });

  test("does not replay stale errors when serving fresh cached data", async () => {
    const now = Date.parse("2026-05-18T12:10:00.000Z");
    const cached = {
      items: [directoryRole],
      errors: ["The access token expiry UTC time '5/18/2026 2:22:14 PM' is earlier than current UTC time."],
      fetchedAt: now - 60_000
    };

    const result = await getDataWithCache(
      "eligible",
      { eligible: cached },
      DEFAULT_ELIGIBLE_CACHE_TTL_MS,
      false,
      async () => {
        throw new Error("Should not fetch while cache is fresh");
      },
      now
    );

    expect(result.fromCache).toBe(true);
    expect(result.entry.errors).toEqual([]);
  });

  test("invalidates cached data when the captured token context changes", async () => {
    const now = Date.parse("2026-05-18T12:10:00.000Z");
    const cached = {
      items: [directoryRole],
      errors: [],
      fetchedAt: now - 60_000,
      cacheKey: "graph:old|azure:old"
    };

    const result = await getDataWithCache(
      "eligible",
      { eligible: cached },
      DEFAULT_ELIGIBLE_CACHE_TTL_MS,
      false,
      async () => ({ items: [azureRole], errors: [] }),
      now,
      "graph:new|azure:old"
    );

    expect(result.fromCache).toBe(false);
    expect(result.entry.items).toEqual([azureRole]);
    expect(result.entry.cacheKey).toBe("graph:new|azure:old");
  });

  test("refreshes eligible and active cache entries without serializing both API calls", async () => {
    const now = Date.parse("2026-05-18T12:10:00.000Z");
    const started: string[] = [];
    let releaseEligible: (() => void) | undefined;
    let activeStartedBeforeEligibleResolved = false;

    const resultPromise = getActivationDataWithCache({
      cache: {},
      force: true,
      now,
      tokenCacheKey: "graph:new|azure:new",
      fetchEligible: async () => {
        started.push("eligible");
        await new Promise<void>((resolve) => {
          releaseEligible = resolve;
        });
        return { items: [directoryRole], errors: [] };
      },
      fetchActive: async () => {
        started.push("active");
        activeStartedBeforeEligibleResolved = Boolean(releaseEligible);
        releaseEligible?.();
        return { items: [{ ...azureRole, status: "active" }], errors: [] };
      }
    });

    const result = await resultPromise;

    expect(started).toEqual(["eligible", "active"]);
    expect(activeStartedBeforeEligibleResolved).toBe(true);
    expect(result.eligible.entry.items).toEqual([directoryRole]);
    expect(result.active.entry.items).toEqual([{ ...azureRole, status: "active" }]);
    expect(result.cache.eligible?.cacheKey).toBe("graph:new|azure:new");
    expect(result.cache.active?.cacheKey).toBe("graph:new|azure:new");
  });

  test("uses stale eligible target cache for display while marking it refreshable", () => {
    const now = Date.parse("2026-05-18T12:45:00.000Z");
    const status = getTargetCacheStatus({
      cache: {
        eligibleByTarget: {
          directoryRole: {
            items: [directoryRole],
            errors: ["old transient error"],
            fetchedAt: now - DEFAULT_ELIGIBLE_CACHE_TTL_MS - 1,
            cacheKey: "graph:directory"
          }
        }
      },
      bucket: "eligible",
      target: "directoryRole",
      cacheKey: "graph:directory",
      now,
      freshTtlMs: DEFAULT_ELIGIBLE_CACHE_TTL_MS,
      usableTtlMs: STALE_ELIGIBLE_CACHE_TTL_MS
    });

    expect(status.isUsable).toBe(true);
    expect(status.isFresh).toBe(false);
    expect(status.entry?.items).toEqual([directoryRole]);
    expect(status.entry?.errors).toEqual([]);
  });

  test("does not reuse active target cache past the active freshness window", () => {
    const now = Date.parse("2026-05-18T12:45:00.000Z");
    const status = getTargetCacheStatus({
      cache: {
        activeByTarget: {
          directoryRole: {
            items: [{ ...directoryRole, status: "active" }],
            errors: [],
            fetchedAt: now - DEFAULT_ACTIVE_CACHE_TTL_MS - 1,
            cacheKey: "graph:directory"
          }
        }
      },
      bucket: "active",
      target: "directoryRole",
      cacheKey: "graph:directory",
      now,
      freshTtlMs: DEFAULT_ACTIVE_CACHE_TTL_MS
    });

    expect(status.isUsable).toBe(false);
    expect(status.entry).toBeUndefined();
  });

  test("keeps scheduled PIM group requests across cache reloads and rechecks them at the start boundary", () => {
    const fetchedAt = Date.now();
    const start = fetchedAt + 60_000;
    const end = start + 5 * 60_000;
    const scheduled: ActivationItem = {
      ...normalizePimGroup({ groupId: "group-1", principalId: "user-1", accessId: "member" }),
      tenantId: "tenant-1",
      status: "scheduled",
      activeFrom: new Date(start).toISOString(),
      activeUntil: new Date(end).toISOString(),
      pendingApprovalRequestId: "portal-request"
    };
    const cacheKey = "graphPimGroup:tenant-1:user-1:scope-signature";
    const updated = updateCacheFromTargetResults(
      {}, "active", ["pimGroup"], { pimGroup: { items: [scheduled], errors: [] } }, fetchedAt, { pimGroup: cacheKey }
    );
    const saved = mergeDataCachesForSave({}, updated);
    const cache = sanitizeDataCache(JSON.parse(JSON.stringify(saved)), fetchedAt);
    const statusAt = (now: number) => getTargetCacheStatus({
      cache, bucket: "active", target: "pimGroup", cacheKey, now, freshTtlMs: DEFAULT_ACTIVE_CACHE_TTL_MS
    });

    expect(statusAt(start - 1).isFresh).toBe(true);
    const due = statusAt(start);
    expect(due.isUsable).toBe(true);
    expect(due.isFresh).toBe(false);
    expect(due.entry?.items).toMatchObject([{
      status: "scheduled",
      activeFrom: scheduled.activeFrom,
      activeUntil: scheduled.activeUntil,
      pendingApprovalRequestId: "portal-request"
    }]);
    expect(statusAt(end).entry?.items).toEqual([]);
  });

  test("canceling a schedule removes its matching instance across ISO formats and preserves other requests", () => {
    const request = { ...directoryRole, status: "scheduled" as const, pendingApprovalRequestId: "request",
      activeFrom: "2026-07-14T12:00:00.000Z" };
    const instance = { ...request, pendingApprovalRequestId: undefined, activeFrom: "2026-07-14T14:00:00+02:00" };
    const others: ActivationItem[] = [
      { ...instance, activeFrom: "2026-07-14T16:00:00Z" },
      { ...request, pendingApprovalRequestId: "another" },
      { ...request, principalId: "other-user" },
      { ...directoryRole, status: "pendingApproval" }
    ];
    expect(replaceApprovalOverlay([request, instance, ...others], request)).toEqual(others);
  });

  test("corrects future active instances from older caches without showing scheduled administrative grants", () => {
    const now = Date.now();
    const future = { ...directoryRole, status: "active" as const, activeFrom: new Date(now + 60_000).toISOString() };
    const state = getTargetCacheStatus({
      cache: { activeByTarget: { directoryRole: { items: [
        { ...future, activeAssignmentType: "activated" },
        { ...future, activeAssignmentType: "assigned" },
        { ...future, activeAssignmentType: "unknown" }
      ], errors: [], fetchedAt: now } } },
      bucket: "active", target: "directoryRole", now, freshTtlMs: DEFAULT_ACTIVE_CACHE_TTL_MS
    });
    expect(state.isFresh).toBe(false);
    expect(state.entry?.items).toMatchObject([{ status: "scheduled", activeAssignmentType: "activated" }]);
  });

  test("expires active rows at their Microsoft end time before the cache TTL", () => {
    const now = Date.parse("2026-05-18T12:45:00.000Z");
    const status = getTargetCacheStatus({
      cache: {
        activeByTarget: {
          directoryRole: {
            items: [{
              ...directoryRole,
              status: "active",
              activeAssignmentType: "activated",
              activeUntil: new Date(now - 1).toISOString()
            }],
            errors: [],
            fetchedAt: now - 60_000,
            cacheKey: "graph:directory"
          }
        }
      },
      bucket: "active",
      target: "directoryRole",
      cacheKey: "graph:directory",
      now,
      freshTtlMs: DEFAULT_ACTIVE_CACHE_TTL_MS
    });

    expect(status.isUsable).toBe(true);
    expect(status.isFresh).toBe(false);
    expect(status.entry?.items).toEqual([]);
  });

  test("can seed per-target display from a legacy aggregate cache", () => {
    const now = Date.parse("2026-05-18T12:05:00.000Z");
    const entries = getTargetEntriesFromCache(
      {
        eligible: {
          items: [directoryRole, azureRole],
          errors: [],
          fetchedAt: now - 60_000,
          cacheKey: "legacy:key",
          diagnostics: [
            { target: "directoryRole", success: true, checkedAt: "2026-05-18T12:04:00.000Z" },
            { target: "azureRole", success: true, checkedAt: "2026-05-18T12:04:00.000Z" }
          ]
        }
      },
      "eligible",
      ["directoryRole", "azureRole"],
      {
        directoryRole: "graph:directory",
        azureRole: "azure"
      },
      {
        legacyCacheKey: "legacy:key",
        now,
        freshTtlMs: DEFAULT_ELIGIBLE_CACHE_TTL_MS,
        usableTtlMs: STALE_ELIGIBLE_CACHE_TTL_MS
      }
    );

    expect(entries.directoryRole?.entry?.items).toEqual([directoryRole]);
    expect(entries.azureRole?.entry?.items).toEqual([azureRole]);
    expect(entries.directoryRole?.entry?.diagnostics).toEqual([
      { target: "directoryRole", success: true, checkedAt: "2026-05-18T12:04:00.000Z", fromCache: true }
    ]);
  });
});

describe("popup model helpers", () => {
  test("shows readable token status instead of raw minute badges", () => {
    expect(tokenStatusText("Graph", { hasToken: true, tokenAge: 1, isExpired: false })).toBe("Graph ready (1 min ago)");
    expect(tokenStatusText("Azure", { hasToken: false })).toBe("Azure access needed");
    expect(tokenStatusText("Graph", { hasToken: true, isExpired: true })).toBe("Graph refresh needed");
  });

  test("summarizes role-source capability rather than token presence alone", () => {
    const tokenStatus = {
      graph: { hasToken: true, tokenAge: 3, isExpired: false },
      graphTargets: {
        pimGroup: { hasToken: true, tokenAge: 3, isExpired: false }
      },
      azureManagement: { hasToken: false }
    };
    const sources = getPopupAccessSourceStatuses(["pimGroup"], tokenStatus, [{
      target: "pimGroup",
      label: "PIM Groups",
      status: "ready",
      detail: "Last API check succeeded."
    }]);

    expect(sources).toMatchObject([
      { id: "directoryRole", label: "Entra Roles", needed: false, state: "notNeeded", value: "Not needed" },
      { id: "pimGroup", label: "PIM Groups", needed: true, state: "ready", value: "Ready (3 min ago)" },
      { id: "azureRole", label: "Azure Roles", needed: false, state: "notNeeded", value: "Not needed" }
    ]);
    expect(getPopupAccessStatusSummary(sources)).toEqual({ label: "Access ready", tone: "ok" });
    expect(getPopupAccessStatusSummary(getPopupAccessSourceStatuses([], tokenStatus, []))).toEqual({
      label: "Access not needed",
      tone: "idle"
    });
  });

  test("surfaces a limited PIM Groups capability even when its Graph token is valid", () => {
    const tokenStatus = {
      graph: { hasToken: true, tokenAge: 0, isExpired: false },
      graphTargets: {
        directoryRole: { hasToken: true, tokenAge: 0, isExpired: false },
        pimGroup: { hasToken: true, tokenAge: 0, isExpired: false }
      },
      azureManagement: { hasToken: false }
    };
    const sources = getPopupAccessSourceStatuses(["directoryRole", "pimGroup"], tokenStatus, [
      { target: "directoryRole", label: "Entra Roles", status: "ready", detail: "Last API check succeeded." },
      { target: "pimGroup", label: "PIM Groups", status: "limited", detail: "Activation scope is missing." }
    ]);

    expect(getPopupAccessStatusSummary(sources)).toEqual({ label: "Limited access", tone: "warn" });
    expect(sources.find((source) => source.id === "directoryRole")).toMatchObject({ state: "ready", tone: "ok" });
    expect(sources.find((source) => source.id === "pimGroup")).toMatchObject({
      state: "limited",
      value: "Limited",
      tone: "warn",
      detail: "Activation scope is missing."
    });
    expect(sources.find((source) => source.id === "azureRole")).toMatchObject({ state: "notNeeded", tone: "idle" });
  });

  test("prioritizes missing and expired access above capability limitations", () => {
    const capabilities = [
      { target: "directoryRole" as const, label: "Entra Roles", status: "limited" as const, detail: "Limited." },
      { target: "pimGroup" as const, label: "PIM Groups", status: "needsPortalRefresh" as const, detail: "Refresh." }
    ];
    const missingSources = getPopupAccessSourceStatuses(["directoryRole", "pimGroup"], {
      graph: { hasToken: true, isExpired: false },
      graphTargets: {
        directoryRole: { hasToken: true, isExpired: false },
        pimGroup: { hasToken: false }
      },
      azureManagement: { hasToken: false }
    }, capabilities);
    expect(getPopupAccessStatusSummary(missingSources)).toEqual({ label: "Access needed", tone: "warn" });

    const expiredSources = getPopupAccessSourceStatuses(["directoryRole", "pimGroup"], {
      graph: { hasToken: true, isExpired: false },
      graphTargets: {
        directoryRole: { hasToken: true, isExpired: false },
        pimGroup: { hasToken: true, isExpired: true }
      },
      azureManagement: { hasToken: false }
    }, capabilities);
    expect(getPopupAccessStatusSummary(expiredSources)).toEqual({ label: "Refresh needed", tone: "warn" });
  });

  test("explains Microsoft's five-minute deactivation minimum", () => {
    expect(formatLoadMessages([
      "The Active duration is too short. Miniumum Required is 5 minutes."
    ])).toEqual([
      "Microsoft requires an activation to remain active for at least 5 minutes before it can be disabled. Retry after the five-minute minimum."
    ]);
  });

  test("uses JWT expiry instead of capture age for token status", () => {
    const now = Date.parse("2026-05-18T14:23:42.000Z");
    const capturedAt = now - 4 * 60_000;
    const expiredToken = makeToken({ exp: Math.floor((now - 60_000) / 1000), oid: "user-1" });
    const freshToken = makeToken({ exp: Math.floor((now + 10 * 60_000) / 1000), oid: "user-1" });

    expect(makeTokenStatus(expiredToken, capturedAt, "portal", now)).toMatchObject({
      hasToken: true,
      tokenAge: 4,
      isExpired: true
    });
    expect(makeTokenStatus(freshToken, capturedAt, "portal", now)).toMatchObject({
      hasToken: true,
      tokenAge: 4,
      isExpired: false,
      expiresInMinutes: 10
    });
    expect(tokenStatusText("Graph", makeTokenStatus(expiredToken, capturedAt, "portal", now))).toBe(
      "Graph refresh needed"
    );
  });

  test("revalidates in-memory token status before using it as a timeout fallback", () => {
    const capturedAt = Date.parse("2026-05-18T14:00:00.000Z");
    const expiresAt = "2026-05-18T14:10:00.000Z";
    const refreshed = refreshTokenStatusFreshness({
      graph: { hasToken: true, capturedAt, expiresAt, isExpired: false, expiresInMinutes: 10 },
      graphTargets: {
        directoryRole: { hasToken: true, capturedAt, expiresAt, isExpired: false, expiresInMinutes: 10 }
      },
      azureManagement: { hasToken: false }
    }, Date.parse("2026-05-18T14:11:00.000Z"));

    expect(refreshed.graph).toMatchObject({ isExpired: true, expiresInMinutes: 0, tokenAge: 11 });
    expect(refreshed.graphTargets?.directoryRole).toMatchObject({ isExpired: true, expiresInMinutes: 0 });
    expect(refreshed.azureManagement).toEqual({ hasToken: false });
  });

  test("maps role tabs to matching Entra portal pages", () => {
    expect(getPortalUrlForTab("directoryRole")).toBe(ENTRA_PORTAL_URLS.directoryRole);
    expect(getPortalUrlForTab("pimGroup")).toBe(ENTRA_PORTAL_URLS.pimGroup);
    expect(getPortalUrlForTab("azureRole")).toBe(ENTRA_PORTAL_URLS.azureRole);
  });

  test("overlays active and pending approval state only onto matching eligible items", () => {
    const activeDirectoryRole: ActivationItem = {
      ...directoryRole,
      status: "active",
      activeUntil: "2026-05-18T14:00:00.000Z"
    };
    const pendingDirectoryRole: ActivationItem = {
      ...directoryRole,
      status: "pendingApproval",
      activationRequirements: {
        isApprovalRequired: true
      }
    };
    const activeOnlyRole: ActivationItem = {
      ...azureRole,
      status: "active",
      activeUntil: "2026-05-18T15:00:00.000Z"
    };

    expect(mergeEligibleWithActive([directoryRole], [activeDirectoryRole, activeOnlyRole])).toEqual([
      {
        ...directoryRole,
        status: "active",
        activeUntil: "2026-05-18T14:00:00.000Z"
      }
    ]);
    expect(mergeEligibleWithActive([directoryRole], [pendingDirectoryRole])).toEqual([
      {
        ...directoryRole,
        status: "pendingApproval",
        activationRequirements: {
          isApprovalRequired: true
        }
      }
    ]);
    expect(mergeEligibleWithActive([directoryRole], [pendingDirectoryRole, activeDirectoryRole])[0]).toMatchObject({
      status: "active"
    });
  });

  test("filters active and pending approval items out of activatable selections", () => {
    expect(getActivatableItems([directoryRole, { ...azureRole, status: "active" }, { ...directoryRole, status: "pendingApproval" }])).toEqual([directoryRole]);
  });

  test("can include active-only items for deactivation display", () => {
    const activeOnlyRole: ActivationItem = {
      ...azureRole,
      status: "active",
      activeUntil: "2026-05-18T15:00:00.000Z",
      assignmentScheduleId: "schedule-1"
    };
    const activeOnlyPimGroup: ActivationItem = {
      id: "pimGroup:group-1:member",
      type: "pimGroup",
      sourceName: "Privileged Group",
      displayName: "Privileged Group",
      principalId: "user-1",
      groupId: "group-1",
      accessId: "member",
      scopeLabel: "Member",
      status: "active",
      activeUntil: "2026-05-18T15:00:00.000Z",
      assignmentScheduleId: "group-schedule-1"
    };

    expect(mergeEligibleWithActive([directoryRole], [activeOnlyRole, activeOnlyPimGroup], { includeActiveOnly: true })).toEqual([
      directoryRole,
      activeOnlyRole,
      activeOnlyPimGroup
    ]);
    expect(getDeactivatableItems(
      [directoryRole, activeOnlyRole, { ...directoryRole, status: "pendingApproval" }],
      Date.parse("2026-05-18T12:00:00.000Z")
    )).toEqual([activeOnlyRole]);
  });

  test("identifies high privilege rows from Microsoft-provided role metadata", () => {
    expect(isHighPrivilegeItem({ ...directoryRole, displayName: "Global Administrator", isPrivileged: true })).toBe(true);
    expect(isHighPrivilegeItem({ ...directoryRole, displayName: "Global Administrator" })).toBe(false);
    expect(isHighPrivilegeItem({ ...azureRole, displayName: "Owner", isPrivileged: true })).toBe(true);
    expect(isHighPrivilegeItem({ ...azureRole, displayName: "Reader" })).toBe(false);
  });

  test("uses Microsoft Azure privileged administrator role-definition actions", () => {
    expect(
      isPrivilegedAzureRoleDefinition({
        properties: {
          permissions: [
            {
              actions: ["Microsoft.Authorization/roleAssignments/write"]
            }
          ]
        }
      })
    ).toBe(true);
    expect(
      isPrivilegedAzureRoleDefinition({
        properties: {
          permissions: [
            {
              actions: ["Microsoft.Resources/subscriptions/resourceGroups/read"]
            }
          ]
        }
      })
    ).toBe(false);
  });

  test("formats active status hover text when an end time is known", () => {
    expect(
      getActiveStatusTitle(
        { ...directoryRole, status: "active", activeUntil: "2026-05-18T14:00:00.000Z" },
        Date.parse("2026-05-18T12:30:00.000Z")
      )
    ).toBe("Active until 2026-05-18 14:00 (about 1 hour 30 minutes remaining)");
    expect(getActiveStatusTitle({ ...directoryRole, status: "active" })).toBeUndefined();
    expect(getActivationStatusTitle({ ...directoryRole, status: "pendingApproval", pendingApprovalRequestId: "approval-1" })).toBe(
      "Activation request is waiting for approval."
    );
    expect(formatActivationStatusLabel("pendingApproval")).toBe("Awaiting approval");
  });

  test("only requests activation metadata fields required by selected items", () => {
    expect(getActivationRequirements([])).toEqual({
      needsJustification: false,
      needsTicket: false
    });
    expect(getActivationRequirements([directoryRole, azureRole])).toEqual({
      needsJustification: true,
      needsTicket: false
    });
    expect(getActivationRequirements([{ ...directoryRole, activationRequirements: { justification: true, ticket: true } }])).toEqual({
      needsJustification: true,
      needsTicket: true
    });
  });

  test("formats raw Graph permission JSON into readable warnings", () => {
    const warning = formatLoadMessages([
      '{"errorCode":"PermissionScopeNotGranted","message":"Authorization failed due to missing permission scope PrivilegedAssignmentSchedule.Read.AzureADGroup,PrivilegedAssignmentSchedule.ReadWrite.AzureADGroup","localizedMessage":"[]"}',
      "Using cached data from 2 min ago."
    ]);

    expect(warning).toEqual([
      "PIM Groups access is limited in the captured portal token. Use Access Setup to refresh portal access.",
      "Using cached data from 2 min ago."
    ]);
  });

  test("formats Graph claims challenges into a retry action", () => {
    const claims = encodeURIComponent(JSON.stringify({ access_token: { acrs: { essential: true, value: "c1" } } }));

    expect(formatLoadMessages([`&claims=${claims}`])).toEqual([
      "Microsoft requires an additional sign-in or MFA challenge before this activation can continue. Open the matching Microsoft portal page, complete the prompt, then retry."
    ]);
  });

  test("keeps failed activation items selected after a partial activation", () => {
    const remaining = getRemainingSelectedIdsAfterActivationResults(["directoryRole:admin:/", "pimGroup:group-1:member"], [
      { itemId: "pimGroup:group-1:member", itemName: "Privileged group", success: true },
      { itemId: "directoryRole:admin:/", itemName: "User Administrator", success: false, error: "Claims challenge" }
    ]);

    expect([...remaining]).toEqual(["directoryRole:admin:/"]);
  });

  test("refreshes targets after successful or outcome-unknown writes", () => {
    const items = [
      normalizeDirectoryRole({ roleDefinitionId: "role-1", principalId: "user-1" }),
      normalizePimGroup({ groupId: "group-1", accessId: "member", principalId: "user-1" })
    ];

    expect(getRequestReconciliationTargets([
      { itemId: items[0].id, itemName: "Role", success: true },
      { itemId: items[1].id, itemName: "Group", success: false, outcomeUnknown: true },
      { itemId: "azureRole:failed:/", itemName: "Azure", success: false }
    ], items)).toEqual(["directoryRole", "pimGroup"]);
  });

  test("formats token expiry API errors into a short action", () => {
    expect(
      formatLoadMessages([
        "The access token expiry UTC time '5/18/2026 2:22:14 PM' is earlier than current UTC time '5/18/2026 2:23:42 PM'."
      ])
    ).toEqual(["Captured token expired. Refresh in portal."]);
  });

  test("uses expanded directory role names before falling back to role definition ids", () => {
    expect(
      normalizeDirectoryRole({
        roleDefinitionId: "968ca2cf-d644-4258-8311-65ba3a692b96",
        principalId: "user-1",
        roleDefinition: {
          displayName: "Agent ID Administrator"
        }
      }).displayName
    ).toBe("Agent ID Administrator");
  });

  test("maps directory role definitions by template id as well as definition id", () => {
    expect(
      buildDirectoryRoleDefinitionNameMap([
        {
          id: "definition-id",
          templateId: "968ca2cf-d644-4258-8311-65ba3a692b96",
          displayName: "Agent ID Administrator"
        }
      ])
    ).toMatchObject({
      "definition-id": "Agent ID Administrator",
      "968ca2cf-d644-4258-8311-65ba3a692b96": "Agent ID Administrator"
    });
  });

  test("uses duration labels instead of localized fractional numeric text", () => {
    expect(getDurationOptions([directoryRole])[0]).toEqual({ value: 0.5, label: "30 minutes" });
    expect(getDurationOptions([directoryRole]).find((option) => option.value === 1)?.label).toBe("1 hour");
    expect(getDurationOptions([directoryRole]).find((option) => option.value === 2)?.label).toBe("2 hours");
  });

  test("hides duration choices until at least one item is selected", () => {
    expect(getDurationOptions([])).toEqual([]);
  });

  test("caps duration choices to the strictest selected item maximum", () => {
    const cappedDirectoryRole: ActivationItem = {
      ...directoryRole,
      activationRequirements: {
        justification: true,
        ticket: false,
        maxDurationHours: 4
      }
    };
    const cappedAzureRole: ActivationItem = {
      ...azureRole,
      activationRequirements: {
        justification: true,
        ticket: false,
        maxDurationHours: 8
      }
    };

    expect(getDurationOptions([cappedDirectoryRole, cappedAzureRole]).map((option) => option.value)).toEqual([0.5, 1, 2, 4]);
    expect(coerceDurationForItems(8, [cappedDirectoryRole, cappedAzureRole])).toBe(4);
    expect(coerceDurationForItems(1, [cappedDirectoryRole, cappedAzureRole])).toBe(1);
  });

  test("duration choices ignore already active selected items", () => {
    const activeCappedRole: ActivationItem = {
      ...directoryRole,
      status: "active",
      activationRequirements: {
        justification: true,
        ticket: false,
        maxDurationHours: 1
      }
    };
    const eligibleCappedRole: ActivationItem = {
      ...azureRole,
      activationRequirements: {
        justification: true,
        ticket: false,
        maxDurationHours: 4
      }
    };

    expect(getDurationOptions([activeCappedRole, eligibleCappedRole]).map((option) => option.value)).toEqual([0.5, 1, 2, 4]);
  });

  test("includes exact nonstandard maximum duration as a selectable value", () => {
    const cappedRole: ActivationItem = {
      ...directoryRole,
      activationRequirements: {
        justification: true,
        ticket: false,
        maxDurationHours: 3
      }
    };

    expect(getDurationOptions([cappedRole]).map((option) => option.value)).toEqual([0.5, 1, 2, 3]);
  });
});

function makeToken(payload: Record<string, unknown>): string {
  const encodedPayload = btoa(JSON.stringify(payload)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
  return `header.${encodedPayload}.signature`;
}
