import {
  DEFAULT_ACTIVE_CACHE_TTL_MS,
  DEFAULT_ELIGIBLE_CACHE_TTL_MS,
  getTargetCacheStatus
} from "./cache";
import { buildTargetCacheKeys } from "./access";
import type { AccessSetupTarget, QuickPimDataCache, TokenStatus } from "./types";

export interface ChromeAlarmsLike {
  create(name: string, alarmInfo: chrome.alarms.AlarmCreateInfo): Promise<void> | void;
  clear(name: string): Promise<boolean> | boolean;
  get?(name: string): Promise<chrome.alarms.Alarm | undefined>;
}

export const PRE_REFRESH_ALARM_NAME = "quickPimPreRefresh";
export const PRE_REFRESH_PERIOD_MINUTES = 10;

export async function syncPreRefreshAlarm(alarms: ChromeAlarmsLike, enabled: boolean): Promise<void> {
  if (enabled) {
    const existing = await alarms.get?.(PRE_REFRESH_ALARM_NAME);
    if (existing?.periodInMinutes === PRE_REFRESH_PERIOD_MINUTES) {
      return;
    }
    await alarms.create(PRE_REFRESH_ALARM_NAME, { periodInMinutes: PRE_REFRESH_PERIOD_MINUTES });
    return;
  }
  await alarms.clear(PRE_REFRESH_ALARM_NAME);
}

export function shouldSkipPreRefresh(tokenStatus: TokenStatus | null | undefined): boolean {
  if (!tokenStatus) {
    return true;
  }
  const graphReady = tokenStatus.graph.hasToken && !tokenStatus.graph.isExpired;
  const directoryReady = tokenStatus.graphTargets?.directoryRole?.hasToken && !tokenStatus.graphTargets.directoryRole.isExpired;
  const pimReady = tokenStatus.graphTargets?.pimGroup?.hasToken && !tokenStatus.graphTargets.pimGroup.isExpired;
  const azureReady = tokenStatus.azureManagement.hasToken && !tokenStatus.azureManagement.isExpired;
  return !graphReady && !directoryReady && !pimReady && !azureReady;
}

export function getPreRefreshTargets(options: {
  cache: QuickPimDataCache;
  enabledTargets: AccessSetupTarget[];
  tokenStatus: TokenStatus;
  now?: number;
}): AccessSetupTarget[] {
  const now = options.now ?? Date.now();
  const targetCacheKeys = buildTargetCacheKeys(options.tokenStatus, options.enabledTargets);

  return options.enabledTargets.filter((target) => {
    if (!hasUsableTokenForTarget(options.tokenStatus, target)) return false;
    const plan = getTargetRefreshPlan(options.cache, target, targetCacheKeys[target]!, now);
    return plan.eligible || plan.active;
  });
}

export function getTargetRefreshPlan(
  cache: QuickPimDataCache,
  target: AccessSetupTarget,
  cacheKey: string,
  now: number,
  force = false
) {
  const options = { cache, target, cacheKey, now };
  const eligible = getTargetCacheStatus({ ...options, bucket: "eligible", freshTtlMs: DEFAULT_ELIGIBLE_CACHE_TTL_MS });
  const active = getTargetCacheStatus({ ...options, bucket: "active", freshTtlMs: DEFAULT_ACTIVE_CACHE_TTL_MS });
  const knownNames = [];
  let reusedNamesAt: number | undefined;
  if (!force && target !== "azureRole") {
    for (const entry of [cache.activeByTarget?.[target], cache.eligibleByTarget?.[target]]) {
      if (entry?.cacheKey !== cacheKey || !entry.items.length) continue;
      const fetchedAt = entry.namesFetchedAt ?? entry.fetchedAt;
      if (!fetchedAt || now - fetchedAt >= DEFAULT_ELIGIBLE_CACHE_TTL_MS) continue;
      knownNames.push(...entry.items);
      reusedNamesAt = Math.min(fetchedAt, reusedNamesAt ?? fetchedAt);
    }
  }
  return {
    eligible: force || !eligible.isFresh,
    active: force || !active.isFresh,
    cachedEligible: eligible.entry,
    cachedActive: active.entry,
    // A name can outlive an assignment status. Never reuse status or timestamps here.
    knownNames,
    reusedNamesAt
  };
}

function hasUsableTokenForTarget(tokenStatus: TokenStatus, target: AccessSetupTarget): boolean {
  if (target === "azureRole") {
    return Boolean(tokenStatus.azureManagement.hasToken && !tokenStatus.azureManagement.isExpired);
  }
  const targetStatus = tokenStatus.graphTargets?.[target] || tokenStatus.graph;
  return Boolean(targetStatus?.hasToken && !targetStatus.isExpired);
}
