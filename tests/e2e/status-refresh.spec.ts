import { extensionChannel } from "./extensionChannel";
import { chromium, expect, test, type BrowserContext, type Page, type Worker } from "@playwright/test";
import path from "node:path";
import { buildTargetCacheKey } from "../../src/lib/access";
import { createTrackedPimRequest } from "../../src/lib/requestTracking";
import { makeTokenStatus } from "../../src/lib/token";
import type { ActivationItem, QuickPimDataCache } from "../../src/lib/types";

type Controls = {
  calls: string[];
  writes: number;
  denyRequests?: boolean;
  unauthorizedRequests?: boolean;
  rejectOnce?: boolean;
  holdRequests?: boolean;
  holdPolicies?: boolean;
  cancelRow?: boolean;
  longBackoff?: boolean;
  tighterPolicy?: boolean;
};
type OfflineWorker = typeof globalThis & { sourceProbe: Controls };
const tenant = "11111111-1111-4111-8111-111111111111";
const principal = "22222222-2222-4222-8222-222222222222";
let context: BrowserContext, worker: Worker, popupUrl: string;

function groupToken(lifetimeSeconds: number) {
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  return [encode({ alg: "none" }), encode({
    aud: "https://graph.microsoft.com", tid: tenant, oid: principal, preferred_username: "tester@example.invalid",
    exp: Math.floor(Date.now() / 1000) + lifetimeSeconds, scp: "PrivilegedAccess.ReadWrite.AzureADGroup"
  }), "signature"].join(".");
}

function azureToken(now: number) {
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  return [encode({ alg: "none" }), encode({
    aud: "https://management.azure.com/", tid: tenant, oid: principal, exp: Math.floor(now / 1000) + 3600
  }), "signature"].join(".");
}

test.beforeEach(async () => {
  const dist = path.resolve("dist");
  // Chromium creates a disposable profile for the empty path. No account or real network access.
  context = await chromium.launchPersistentContext("", {
    channel: extensionChannel, headless: true, offline: true, viewport: { width: 520, height: 600 },
    args: [`--disable-extensions-except=${dist}`, `--load-extension=${dist}`]
  });
  worker = context.serviceWorkers()[0] || await context.waitForEvent("serviceworker");
  await expect.poll(() => worker.evaluate(() => chrome.runtime.onMessage.hasListeners())).toBe(true);
  popupUrl = new URL("/popup.html", worker.url()).href;
  const token = groupToken(3600);
  await worker.evaluate(async ({ token, principal }) => {
    const probe: Controls = { calls: [], writes: 0 };
    (globalThis as OfflineWorker).sourceProbe = probe;
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area === "local" && changes["quickPimDataCache.v1"]) probe.writes++;
    });
    const row = (n: number) => ({ principalId: principal, groupId: `group-${n}`, id: `instance-${n}`, accessId: "member" });
    const pending = {
      ...row(1), id: "request-1", action: "selfActivate", status: "Provisioned",
      createdDateTime: new Date().toISOString(),
      scheduleInfo: { startDateTime: new Date(Date.now() + 3_600_000).toISOString(), expiration: { duration: "PT2H" } }
    };
    const json = (body: unknown, status = 200, headers = {}) =>
      new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", ...headers } });
    globalThis.fetch = async (input, init) => {
      const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
      const called = (name: string) => { probe.calls.push(name); };
      if (url.hostname === "management.azure.com" && url.pathname.startsWith("/subscriptions/sub-a/resourceGroups/work/providers/Microsoft.Authorization/")) {
        if (url.pathname.includes("/roleAssignmentScheduleRequests/")) {
          called("azure-request");
          return json({ properties: { status: "PendingApproval" } });
        }
        if (url.pathname.endsWith("/roleAssignmentScheduleInstances")) {
          called("azure-instances");
          return json({ value: [] });
        }
      }
      if (url.hostname === "graph.microsoft.com" && url.pathname === "/v1.0/$batch") {
        called("batch");
        const requests: { id: string; url: string }[] = JSON.parse(String(init?.body)).requests;
        return json({ responses: requests.map(({ id, url }) => {
          const groupId = url.split("?")[0].split("/").at(-1);
          return { id, status: 200, body: { id: groupId, displayName: "Support " + groupId } };
        }) });
      }
      if (url.hostname === "graph.microsoft.com" && (!init?.method || init.method === "GET")) {
        if (url.pathname.endsWith("/roleManagementPolicyAssignments")) {
          called("policy");
          while (probe.holdPolicies) await new Promise((resolve) => setTimeout(resolve, 10));
          return json({ value: [{ id: "policy-member", roleDefinitionId: "member", policy: { rules: [
            { id: "Expiration_EndUser_Assignment", maximumDuration: probe.tighterPolicy ? "PT1H" : "PT4H" }
          ] } }] });
        }
        if (url.pathname.includes("/eligibilityScheduleInstances/")) {
          called("eligible");
          return json({ value: Array.from({ length: 7 }, (_, index) => row(index + 1)) });
        }
        if (url.pathname.includes("/assignmentScheduleInstances/")) {
          called("instances");
          return json({ value: Array.from({ length: 15 }, (_, index) => ({
            ...row((index % 14) + 8), assignmentType: "Assigned", accessId: index === 14 ? "owner" : "member",
            startDateTime: new Date(Date.now() - 3_600_000).toISOString()
          })) });
        }
        if (url.pathname.endsWith("/assignmentScheduleRequests/request-1")) {
          called("row");
          return json({ ...pending, status: probe.cancelRow ? "Canceled" : pending.status });
        }
        if (url.pathname.includes("/assignmentScheduleRequests/")) {
          called("requests");
          while (probe.holdRequests) await new Promise((resolve) => setTimeout(resolve, 10));
          if (probe.unauthorizedRequests || probe.rejectOnce) {
            probe.rejectOnce = false;
            return json({ error: { message: "The request could not be completed." } }, 401);
          }
          if (probe.denyRequests) return json({ error: { message: "Insufficient privileges to complete the operation." } }, 403);
          if (probe.longBackoff) return json({ error: { message: "Throttled" } }, 429, { "Retry-After": "30" });
          // A historical request must not trigger lookups for its former group.
          return json({ value: [pending, { ...pending, ...row(99), status: "Canceled" }] });
        }
      }
      called("unexpected");
      return json({ error: { message: "Unexpected offline request" } }, 400);
    };
    await chrome.storage.local.set({ "quickPimSettings.v1": { preferences: {
      enabledFeatures: ["pimGroup"], autoEnabledFeaturesInitialized: true, backgroundPreRefreshEnabled: false,
      permissionWarningIgnored: true
    } } });
    await chrome.storage.session.set({ graphToken: token, tokenTimestamp: Date.now(), tokenSource: "portal" });
  }, { token, principal });
});

test.afterEach(async () => {
  try {
    expect((await probe()).calls).not.toContain("unexpected");
  } finally {
    await context.close();
  }
});

async function popup() {
  const page = await context.newPage();
  await page.goto(popupUrl);
  return page;
}

async function probe(update?: Partial<Controls>) {
  return worker.evaluate((patch) => Object.assign((globalThis as OfflineWorker).sourceProbe, patch), update || {});
}

async function cache() {
  return worker.evaluate(async () =>
    (await chrome.storage.local.get("quickPimDataCache.v1"))["quickPimDataCache.v1"] as QuickPimDataCache | undefined);
}

async function expireStatus() {
  await worker.evaluate(async () => {
    const data = (await chrome.storage.local.get("quickPimDataCache.v1"))["quickPimDataCache.v1"];
    const active = data.activeByTarget.pimGroup;
    active.fetchedAt = active.refreshStartedAt = Date.now() - 11 * 60_000;
    await chrome.storage.local.set({ "quickPimDataCache.v1": data });
  });
  await probe({ calls: [], writes: 0 });
}

async function coldStart() {
  const page = await popup();
  await expect.poll(async () => (await cache())?.eligibleByTarget?.pimGroup?.items.filter((item) =>
    item.activationPolicyState === "ready").length).toBe(7);
  const data = (await cache())!;
  const scheduled = data.activeByTarget!.pimGroup!.items.find((item) => item.status === "scheduled")!;
  expect(scheduled?.pendingApprovalRequestId).toBe("request-1");
  return { page, scheduled, fetchedAt: data.eligibleByTarget!.pimGroup!.fetchedAt };
}

async function checkRow(page: Page, item: ActivationItem) {
  return page.evaluate(async (item) => chrome.runtime.sendMessage({
    action: "refreshApprovalStatus", item, requestId: item.pendingApprovalRequestId
  }), item);
}

async function enableHealthyAzure() {
  const now = Date.now();
  const token = azureToken(now);
  const cacheKey = buildTargetCacheKey({ graph: { hasToken: false }, azureManagement: makeTokenStatus(token, now) }, "azureRole");
  const scope = "/subscriptions/sub-a/resourceGroups/work";
  const item: ActivationItem = {
    id: `azureRole:contributor:${scope}`, type: "azureRole", tenantId: tenant, principalId: principal,
    roleDefinitionId: `${scope}/providers/Microsoft.Authorization/roleDefinitions/contributor`,
    displayName: "Contributor", sourceName: "Contributor", status: "eligible", scope, scopeLabel: "Work",
    activationPolicyState: "ready", activationRequirements: { maxDurationHours: 4 }
  };
  await worker.evaluate(async ({ token, now, cacheKey, item }) => {
    const stored = await chrome.storage.local.get(["quickPimDataCache.v1", "quickPimSettings.v1"]);
    const data = stored["quickPimDataCache.v1"];
    stored["quickPimSettings.v1"].preferences.enabledFeatures = ["pimGroup", "azureRole"];
    data.eligibleByTarget.azureRole = { cacheKey, fetchedAt: now, items: [item], errors: [] };
    data.activeByTarget.azureRole = { cacheKey, fetchedAt: now, items: [], errors: [] };
    await chrome.storage.session.set({ azureManagementToken: token, azureManagementTokenTimestamp: now, azureManagementTokenSource: "portal" });
    await chrome.storage.local.set(stored);
  }, { token, now, cacheKey, item });
}

async function observeRetry(page: Page, renewal?: { graphToken: string; tokenTimestamp: number }) {
  return page.evaluateHandle((renewal) => {
    const calls = { scans: 0, opened: [] as string[][], reads: [] as string[][] };
    const send = chrome.runtime.sendMessage.bind(chrome.runtime);
    // Keep all source reads real. Simulate a portal capture or prompt without opening a tab.
    chrome.runtime.sendMessage = (async (message: { action: string; targets?: string[] }) => {
      if (message.action === "getActivationSnapshot") calls.reads.push(message.targets || []);
      if (message.action === "refreshPortalTokens") {
        calls.scans++;
        if (renewal) {
          await chrome.storage.session.set(renewal);
          const status = await send({ action: "getTokenStatus" });
          return { success: status.success, data: { tabsFound: 1, tabsScanned: 1, captured: ["graph"], tokenStatus: status.data } };
        }
      }
      if (message.action === "openPortalRecoveryTabs") {
        calls.opened.push(message.targets || []);
        return { success: true, data: { requestedCount: 1, openedCount: 1, reusedCount: 0, managedCount: 1, grouped: false } };
      }
      if (message.action === "getPortalRecoveryStatus" && calls.opened.length) {
        return { success: true, data: {
          state: "interactionRequired", managedTargets: calls.opened[0], interactionTargets: calls.opened[0], grouped: false
        } };
      }
      return send(message);
    }) as typeof chrome.runtime.sendMessage;
    return calls;
  }, renewal);
}

test("single-page group refresh reads only the expired bucket and one scheduled row", async () => {
  const { page, scheduled, fetchedAt } = await coldStart();
  const cold = await probe();
  expect(cold.calls.sort()).toEqual(["eligible", "instances", "requests", "batch", "batch", ...Array(7).fill("policy")].sort());
  expect(cold.writes).toBe(2);
  await page.close();
  await probe({ calls: [], writes: 0 });
  const fresh = await popup();
  await expect(fresh.locator("body")).toContainText("Support group-1");
  expect((await probe()).calls).toEqual([]);
  await fresh.close();
  await expireStatus();
  const warm = await popup();
  await expect.poll(async () => (await probe()).writes).toBe(1);
  expect((await probe()).calls.sort()).toEqual(["instances", "requests"]);
  expect((await cache())?.eligibleByTarget?.pimGroup?.fetchedAt).toBe(fetchedAt);
  expect((await cache())?.activeByTarget?.pimGroup?.items.find((item) => item.status === "scheduled")).toMatchObject({
    activationPolicyState: "ready", activationRequirements: { maxDurationHours: 4 }
  });
  await probe({ calls: [], writes: 0 });
  const checked = await checkRow(warm, scheduled);
  expect(checked.success, checked.error).toBe(true);
  expect(checked.data.status).toBe("scheduled");
  expect((await probe()).calls).toEqual(["row"]);
});

test("a first 401 on a healthy-looking session silently recovers once from an open portal", async () => {
  const { page } = await coldStart();
  const tokenTimestamp = Date.now();
  const attempts = await observeRetry(page, { graphToken: groupToken(7200), tokenTimestamp });
  await probe({ calls: [], rejectOnce: true });
  await page.locator(".refresh-button").click();
  await expect.poll(async () => (await cache())?.activeByTarget?.pimGroup?.cacheKey)
    .toContain(`generation=${tokenTimestamp}`);
  await expect(page.getByRole("checkbox", { name: /^Select Support group-2,/ })).toBeEnabled();
  await expect(page.locator(".verification-error")).toHaveCount(0);
  expect(await attempts.jsonValue()).toEqual({ scans: 1, opened: [], reads: [["pimGroup"], ["pimGroup"]] });
  expect((await probe()).calls.filter((name) => name === "requests")).toHaveLength(2);
});

test("401 with unexpired Graph access and no open portal starts managed sign-in only for PIM Groups on retry", async () => {
  const { page } = await coldStart();
  await page.close();
  await expireStatus();
  await enableHealthyAzure();
  await probe({ unauthorizedRequests: true });
  const denied = await popup();
  const retry = denied.getByRole("button", { name: "Retry PIM Groups" });
  await expect(retry).toBeVisible();
  await expect(denied.locator(".role-row").filter({ hasText: "Support group-" }).locator("input:enabled")).toHaveCount(0);
  await expect(denied.getByRole("checkbox", { name: /^Select Contributor,/ })).toBeEnabled();
  expect((await probe()).calls.sort()).toEqual(["instances", "requests"]);
  const scan = await denied.evaluate(() => chrome.runtime.sendMessage({ action: "refreshPortalTokens" }));
  expect(scan.data).toMatchObject({
    tabsFound: 0, captured: [], tokenStatus: { graph: { hasToken: true, isExpired: false } }
  });
  const attempts = await observeRetry(denied);
  await retry.click();
  await expect(denied.getByRole("button", { name: "Continue Microsoft sign-in", exact: true })).toBeEnabled();
  await expect(denied.getByRole("checkbox", { name: /^Select Contributor,/ })).toBeEnabled();
  expect(await attempts.jsonValue()).toEqual({ scans: 1, opened: [["pimGroup"]], reads: [] });
  expect((await probe()).calls.sort()).toEqual(["instances", "requests"]);
});

test("401 retry reuses an existing portal tab and rechecks only PIM Groups once after Graph renewal", async () => {
  const { page } = await coldStart();
  await page.close();
  await expireStatus();
  await enableHealthyAzure();
  await probe({ unauthorizedRequests: true });
  const denied = await popup();
  const retry = denied.getByRole("button", { name: "Retry PIM Groups" });
  await expect(retry).toBeVisible();
  const before = await cache();
  expect((await probe()).calls.sort()).toEqual(["instances", "requests"]);
  const tokenTimestamp = Date.now();
  const attempts = await observeRetry(denied, { graphToken: groupToken(7200), tokenTimestamp });
  await probe({ unauthorizedRequests: false });
  await retry.click();
  await expectGroupRecovery(denied, tokenTimestamp);
  await expect(denied.getByRole("checkbox", { name: /^Select Contributor,/ })).toBeEnabled();
  expect(await attempts.jsonValue()).toEqual({ scans: 1, opened: [], reads: [["pimGroup"]] });
  const after = await cache();
  expect(after?.eligibleByTarget?.azureRole).toEqual(before?.eligibleByTarget?.azureRole);
  expect(after?.activeByTarget?.azureRole).toEqual(before?.activeByTarget?.azureRole);
  expect((await probe()).calls.filter((name) => name !== "policy" && name !== "batch").sort())
    .toEqual(["eligible", "instances", "instances", "requests", "requests"]);
});

test("independent Azure reads start while the PIM portal is recovering and stay usable during sign-in", async () => {
  const { page } = await coldStart();
  await page.close();
  await expireStatus();
  await enableHealthyAzure();
  await probe({ unauthorizedRequests: true });
  const denied = await popup();
  await expect(denied.getByRole("button", { name: "Retry PIM Groups" })).toBeVisible();
  const attempts = await observeRetry(denied);
  const order = await denied.evaluateHandle(() => {
    const events: string[] = [];
    const send = chrome.runtime.sendMessage.bind(chrome.runtime);
    chrome.runtime.sendMessage = (async (message: { action: string; targets?: string[] }) => {
      if (message.action === "refreshPortalTokens") events.push("scan");
      if (message.action === "openPortalRecoveryTabs") events.push("sign-in");
      if (message.action === "getActivationSnapshot" && message.targets?.join() === "azureRole") {
        events.push("azure");
        const cache = (await chrome.storage.local.get("quickPimDataCache.v1"))["quickPimDataCache.v1"];
        return { success: true, data: {
          eligible: { ...cache.eligibleByTarget.azureRole, diagnostics: [] },
          active: { ...cache.activeByTarget.azureRole, diagnostics: [] },
          tokenStatus: (await send({ action: "getTokenStatus" })).data
        } };
      }
      return send(message);
    }) as typeof chrome.runtime.sendMessage;
    return events;
  });
  await denied.locator(".refresh-button").click();
  await expect(denied.getByRole("button", { name: "Continue Microsoft sign-in", exact: true })).toBeEnabled();
  expect(await order.jsonValue()).toEqual(["azure", "scan", "sign-in"]);
  expect(await attempts.jsonValue()).toEqual({ scans: 1, opened: [["pimGroup"]], reads: [] });
  await expect(denied.getByRole("checkbox", { name: /^Select Contributor,/ })).toBeEnabled();
  await expect(denied.locator(".role-row").filter({ hasText: "Support group-" }).locator("input:enabled")).toHaveCount(0);
  expect((await probe()).calls.sort()).toEqual(["instances", "requests"]);
});

test("403 preserves the last scheduled row, disables access and exposes a targeted retry", async () => {
  const { page } = await coldStart();
  await page.close();
  await expireStatus();
  await enableHealthyAzure();
  await probe({ denyRequests: true });
  const denied = await popup();
  const retry = denied.getByRole("button", { name: "Retry PIM Groups" });
  await expect(retry).toBeVisible();
  await expect(denied.locator(".verification-error")).toContainText("Last checked");
  expect((await probe()).calls.sort()).toEqual(["instances", "requests"]);
  const partial = (await cache())?.activeByTarget?.pimGroup;
  expect(partial?.errors[0]).toContain("403");
  expect(partial?.items.some((item) => item.status === "scheduled")).toBe(true);
  await expect(denied.locator(".refresh-success-indicator")).toHaveCount(0);
  await expect(denied.locator(".role-row").filter({ hasText: "Support group-2" })).toContainText("Status unavailable");
  await expect(denied.locator(".role-row").filter({ hasText: "Support group-" }).locator("input:enabled")).toHaveCount(0);
  await expect(denied.getByRole("checkbox", { name: /^Select Contributor,/ })).toBeEnabled();
  await probe({ denyRequests: false, calls: [] });
  const attempts = await observeRetry(denied);
  await retry.click();
  await expect(retry).toHaveCount(0);
  await expect.poll(async () => (await cache())?.activeByTarget?.pimGroup?.errors).toEqual([]);
  expect(await attempts.jsonValue()).toEqual({ scans: 0, opened: [], reads: [["pimGroup"]] });
  expect((await probe()).calls.filter((name) => name !== "policy" && name !== "batch").sort())
    .toEqual(["eligible", "instances", "requests"]);
});

test("a popup can close mid-refresh, rejoin one read and keep a newer cancellation", async () => {
  const { page, scheduled } = await coldStart();
  await page.close();
  await expireStatus();
  await probe({ holdRequests: true });
  const first = await popup();
  await expect.poll(async () => (await probe()).calls).toContain("requests");
  await first.close();
  const second = await popup();
  await expect(second.locator("body")).toContainText("Support group-1");
  await probe({ cancelRow: true });
  const cancelled = await checkRow(second, scheduled);
  expect(cancelled.success, cancelled.error).toBe(true);
  await probe({ holdRequests: false });
  await expect.poll(async () => (await probe()).writes).toBe(2);
  expect((await probe()).calls.sort()).toEqual(["instances", "requests", "row"]);
  expect((await cache())?.activeByTarget?.pimGroup?.items.some((item) => item.status === "scheduled")).toBe(false);
});

test("a long server backoff never starts a second request or a fallback refresh", async () => {
  const { page } = await coldStart();
  await page.close();
  await expireStatus();
  await probe({ longBackoff: true });
  const throttled = await popup();
  await expect(throttled.getByRole("button", { name: "Retry PIM Groups" })).toBeVisible();
  expect((await probe()).calls.sort()).toEqual(["instances", "requests"]);
  await throttled.close();
  await probe({ calls: [], writes: 0 });
  const second = await popup();
  await expect(second.getByRole("button", { name: "Retry PIM Groups" })).toBeVisible();
  await expect.poll(async () => (await probe()).writes).toBe(1);
  expect((await probe()).calls).toEqual(["instances"]);
});

test("the selected item gets a fresh policy check before a stale policy can authorize a write", async () => {
  const { page } = await coldStart();
  const item = (await cache())!.eligibleByTarget!.pimGroup!.items[1];
  await worker.evaluate(async () => {
    const data = (await chrome.storage.local.get("quickPimDataCache.v1"))["quickPimDataCache.v1"];
    const eligible = data.eligibleByTarget.pimGroup;
    eligible.fetchedAt = eligible.refreshStartedAt = Date.now() - 11 * 60_000;
    await chrome.storage.local.set({ "quickPimDataCache.v1": data });
  });
  await probe({ calls: [], tighterPolicy: true });
  const response = await page.evaluate((item) => chrome.runtime.sendMessage({
    action: "activateItems", operationId: crypto.randomUUID(), items: [item],
    durationHours: 3, justification: "Verify project support permissions"
  }), item);
  expect(response.success).toBe(false);
  expect(response.error).toContain("1-hour policy maximum");
  expect((await probe()).calls).toEqual(["policy"]);
});

test("policy completion after a popup closes keeps a newer row cancellation", async () => {
  await probe({ holdPolicies: true });
  const page = await popup();
  await expect.poll(async () => (await probe()).calls).toContain("policy");
  const scheduled = (await cache())!.activeByTarget!.pimGroup!.items.find((item) => item.status === "scheduled")!;
  await probe({ cancelRow: true });
  expect((await checkRow(page, scheduled)).success).toBe(true);
  await page.close();
  await probe({ holdPolicies: false });
  await expect.poll(async () => (await cache())?.eligibleByTarget?.pimGroup?.items[0].activationPolicyState).toBe("ready");
  expect((await cache())?.activeByTarget?.pimGroup?.items.some((item) => item.status === "scheduled")).toBe(false);
});

test("closing before the cold list returns still commits policy details in the worker", async () => {
  await probe({ holdRequests: true });
  const first = await popup();
  await expect.poll(async () => (await probe()).calls).toContain("requests");
  await first.close();
  await probe({ holdRequests: false });
  await expect.poll(async () => (await cache())?.eligibleByTarget?.pimGroup?.items.filter((item) =>
    item.activationPolicyState === "ready").length).toBe(7);
  expect((await probe()).calls.filter((name) => name === "policy")).toHaveLength(7);
  await probe({ calls: [], writes: 0 });
  const second = await popup();
  await expect(second.locator("body")).toContainText("Support group-1");
  expect((await probe()).calls).toEqual([]);
});

async function renewGroupToken() {
  return worker.evaluate(async (graphToken) => {
    const tokenTimestamp = Date.now();
    await chrome.storage.session.set({ graphToken, tokenTimestamp });
    return tokenTimestamp;
  }, groupToken(7200));
}

async function expectGroupRecovery(page: Page, generation: number) {
  await expect.poll(async () => (await cache())?.activeByTarget?.pimGroup?.cacheKey)
    .toContain(`generation=${generation}`);
  await expect.poll(async () => (await cache())?.eligibleByTarget?.pimGroup?.items.filter((item) =>
    item.activationPolicyState === "ready").length).toBe(7);
  const current = await cache();
  expect(current?.eligibleByTarget?.pimGroup?.cacheKey).toBe(current?.activeByTarget?.pimGroup?.cacheKey);
  expect(current?.activeByTarget?.pimGroup?.errors).toEqual([]);
  await expect(page.getByRole("checkbox", { name: /^Select Support group-2,/ })).toBeEnabled();
  await expect(page.getByRole("button", { name: "Retry PIM Groups" })).toHaveCount(0);
  await expect(page.locator("body")).not.toContainText("Access changed during refresh");
  const { calls } = await probe();
  expect(calls.filter((call) => call === "eligible")).toHaveLength(1);
  expect(calls.filter((call) => call === "requests")).toHaveLength(2);
}

test("same-account Graph renewal during a delayed read rechecks the source without manual refresh", async () => {
  const { page } = await coldStart();
  await page.close();
  await expireStatus();
  await probe({ holdRequests: true });
  const warm = await popup();
  await expect.poll(async () => (await probe()).calls).toContain("requests");
  const generation = await renewGroupToken();
  await probe({ holdRequests: false });
  await expectGroupRecovery(warm, generation);
  // Only the replacement snapshot and its policies should commit, never the superseded read.
  await expect.poll(async () => (await probe()).writes).toBe(2);
});

test("same-account Graph renewal after a failed read clears the warning without reopening the popup", async () => {
  const { page } = await coldStart();
  await page.close();
  await expireStatus();
  await probe({ denyRequests: true });
  const warm = await popup();
  await expect(warm.getByRole("button", { name: "Retry PIM Groups" })).toBeVisible();
  await expect(warm.locator(".role-row input[type=checkbox]:enabled")).toHaveCount(0);
  await probe({ denyRequests: false });
  const generation = await renewGroupToken();
  await expectGroupRecovery(warm, generation);
});

test("a permission change during a delayed read starts a new refresh and rejects the old result", async () => {
  const { page } = await coldStart();
  await expireStatus();
  await probe({ holdRequests: true });
  const refresh = () => page.evaluate(() => chrome.runtime.sendMessage({
    action: "getActivationSnapshot", detail: "core", targets: ["pimGroup"], refresh: "stale"
  }));
  const old = refresh();
  await expect.poll(async () => (await probe()).calls).toContain("requests");
  await worker.evaluate(async () => {
    const graph = (await chrome.storage.session.get("graphToken")).graphToken;
    const parts = graph.split(".");
    const claims = JSON.parse(atob(parts[1].replace(/-/g, "+").replace(/_/g, "/")));
    claims.scp += " Group.Read.All";
    parts[1] = btoa(JSON.stringify(claims)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    await chrome.storage.session.set({ graphToken: parts.join("."), tokenTimestamp: Date.now() });
  });
  const current = refresh();
  await expect.poll(async () => (await probe()).calls.filter((name) => name === "requests")).toHaveLength(2);
  await probe({ holdRequests: false });
  const [before, after] = await Promise.all([old, current]);
  expect(before.success).toBe(false);
  expect(before.error).toContain("Access changed");
  expect(after.success, after.error).toBe(true);
  await expect.poll(async () => (await cache())?.eligibleByTarget?.pimGroup?.cacheKey).toContain("Group.Read.All");
  expect((await probe()).calls.filter((name) => name === "eligible")).toHaveLength(1);
});

test("full Settings refresh preserves the manual full check and saves both buckets in one change", async () => {
  const { page } = await coldStart();
  await probe({ calls: [], writes: 0 });
  const reply = await page.evaluate(() => chrome.runtime.sendMessage({
    action: "getActivationSnapshot", targets: ["pimGroup"], refresh: "all"
  }));
  expect(reply.success, reply.error).toBe(true);
  expect(reply.data.refreshed.pimGroup).toMatchObject({ eligible: true, active: true });
  expect(reply.data.eligible.items[0].activationPolicyState).toBe("ready");
  expect((await probe()).calls.sort()).toEqual(["eligible", "instances", "requests", "batch", "batch", ...Array(7).fill("policy")].sort());
  await expect.poll(async () => (await probe()).writes).toBe(1);
});

test("two Azure requests at one known resource group share one scoped assignment query", async () => {
  const { page } = await coldStart();
  const now = Date.now();
  const scope = "/subscriptions/sub-a/resourceGroups/work";
  const requests = ["reader", "contributor"].map((role) => createTrackedPimRequest({
    item: {
      id: `azureRole:${role}:${scope}`, type: "azureRole", tenantId: tenant, principalId: principal,
      roleDefinitionId: `${scope}/providers/Microsoft.Authorization/roleDefinitions/${role}`,
      displayName: role, sourceName: role, status: "eligible", scope, scopeLabel: "Work"
    },
    action: "activate", tenantId: tenant, requestId: `approval-${role}`,
    payload: { status: "PendingApproval" }, requestedAt: new Date(now - 60_000).toISOString(), now
  })!);
  const token = azureToken(now);
  await worker.evaluate(async ({ requests, token, now }) => {
    await chrome.storage.session.set({ azureManagementToken: token, azureManagementTokenTimestamp: now, azureManagementTokenSource: "portal" });
    await chrome.storage.local.set({ "quickPimRequests.v1": { version: 1, requests } });
  }, { requests, token, now });
  await probe({ calls: [] });
  const response = await page.evaluate(() => chrome.runtime.sendMessage({ action: "refreshTrackedRequests" }));
  expect(response.success, response.error).toBe(true);
  expect((await probe()).calls.sort()).toEqual(["azure-instances", "azure-request", "azure-request"]);
});
