import { extensionChannel } from "./extensionChannel";
import { chromium, expect, test, type BrowserContext, type Page, type Worker } from "@playwright/test";
import path from "node:path";
import { createTrackedPimRequest } from "../../src/lib/requestTracking";
import type { ActivationItem, QuickPimDataCache } from "../../src/lib/types";

type Controls = {
  calls: string[];
  writes: number;
  denyRequests?: boolean;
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
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const token = [encode({ alg: "none" }), encode({
    aud: "https://graph.microsoft.com", tid: tenant, oid: principal, preferred_username: "tester@example.invalid",
    exp: Math.floor(Date.now() / 1000) + 3600, scp: "PrivilegedAccess.ReadWrite.AzureADGroup"
  }), "signature"].join(".");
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

test("403 preserves the last scheduled row, disables access and exposes a targeted retry", async () => {
  const { page } = await coldStart();
  await page.close();
  await expireStatus();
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
  await expect(denied.locator(".role-row input[type=checkbox]:enabled")).toHaveCount(0);
  await probe({ denyRequests: false, calls: [] });
  await retry.click();
  await expect(retry).toHaveCount(0);
  await expect.poll(async () => (await cache())?.activeByTarget?.pimGroup?.errors).toEqual([]);
  expect((await probe()).calls).toContain("eligible");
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
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const token = [encode({ alg: "none" }), encode({
    aud: "https://management.azure.com/", tid: tenant, oid: principal, exp: Math.floor(now / 1000) + 3600
  }), "signature"].join(".");
  await worker.evaluate(async ({ requests, token, now }) => {
    await chrome.storage.session.set({ azureManagementToken: token, azureManagementTokenTimestamp: now, azureManagementTokenSource: "portal" });
    await chrome.storage.local.set({ "quickPimRequests.v1": { version: 1, requests } });
  }, { requests, token, now });
  await probe({ calls: [] });
  const response = await page.evaluate(() => chrome.runtime.sendMessage({ action: "refreshTrackedRequests" }));
  expect(response.success, response.error).toBe(true);
  expect((await probe()).calls.sort()).toEqual(["azure-instances", "azure-request", "azure-request"]);
});
