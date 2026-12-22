import { extensionChannel } from "./extensionChannel";
import { chromium, expect, test, type BrowserContext, type Page, type Worker } from "@playwright/test";
import { cp, readFile, writeFile, rm } from "node:fs/promises";
import path from "node:path";
import { buildTargetCacheKey } from "../../src/lib/access";
import { makeTokenStatus } from "../../src/lib/token";
import { formatLocalDateTime } from "../../src/lib/dateFormat";
import { createRequestOperationItems } from "../../src/lib/requestOperations";
import { createTrackedPimRequest } from "../../src/lib/requestTracking";
import type { ActivationItem, RequestOperationRecord, TokenStatus } from "../../src/lib/types";

let context: BrowserContext, worker: Worker, extensionId: string, extensionPath: string, profile: string;
const tenant = "11111111-1111-4111-8111-111111111111", principal = "22222222-2222-4222-8222-222222222222";
const reason = "Resolve the approved access incident for the application team";
let items: ActivationItem[];
let consoleIssues: string[];
let sessionStartedAt: number;
test.beforeEach(async ({}, info) => {
  consoleIssues = [];
  extensionPath = info.outputPath("instrumented-extension"); profile = info.outputPath("synthetic-profile");
  await cp(path.resolve("dist"), extensionPath, { recursive: true });
  // Install the same offline Microsoft stub before production initialization on
  // every worker start. The built application code itself is unmodified.
  const background = path.join(extensionPath, "background.js");
  await writeFile(background, `(${installOfflineMicrosoft.toString()})();\n${await readFile(background, "utf8")}`);
  await launch();
  items = fixtures(); sessionStartedAt = Date.now(); await seed();
});
test.afterEach(async () => {
  const relevantIssues = consoleIssues.filter((text) =>
    !/^A preload for 'chrome-extension:\/\/[^']+' is found, but is not used because it is a cross-world extension resource mismatch\.$/.test(text)
    && !/^The resource chrome-extension:\/\/[^ ]+ was preloaded using link preload but not used within a few seconds from the window's load event\. Please make sure it has an appropriate `as` value and it is preloaded intentionally\.$/.test(text));
  await context.close(); await rm(profile, { recursive: true, force: true }); await rm(extensionPath, { recursive: true, force: true }); expect(relevantIssues).toEqual([]); });
async function launch() {
  context = await chromium.launchPersistentContext(profile, { channel: extensionChannel, headless: true, offline: true, viewport: { width: 520, height: 600 }, args: [`--disable-extensions-except=${extensionPath}`, `--load-extension=${extensionPath}`] });
  worker = context.serviceWorkers()[0] || await context.waitForEvent("serviceworker"); extensionId = new URL(worker.url()).host;
  // Inspect application console output. Portal-recovery tabs are deliberately
  // offline and their expected network errors are outside the app surface.
  context.on("page", (page) => {
    page.on("pageerror", (error) => { if (page.url().startsWith(`chrome-extension://${extensionId}/`)) consoleIssues.push(error.message); });
    page.on("console", (message) => { if (page.url().startsWith(`chrome-extension://${extensionId}/`) && ["error", "warning"].includes(message.type())) consoleIssues.push(message.text()); });
  });
  // A worker target is announced before its module listeners necessarily load.
  // Real token capture needs those listeners too; do not seed synthetic access
  // before production can receive storage changes. This does not open a popup
  // or invoke request recovery itself.
  await expect.poll(() => worker.evaluate(() => chrome.runtime.onMessage.hasListeners()), { timeout: 12_000 }).toBe(true);
}
function fixtures(): ActivationItem[] {
  const base = { tenantId: tenant, principalId: principal, status: "eligible" as const, activationPolicyState: "ready" as const, activationRequirements: { justification: false, ticket: false, maxDurationHours: 8 } };
  return [
    { ...base, type: "pimGroup", id: "pimGroup:group-a:member", groupId: "group-a", accessId: "member", displayName: "Application Support", sourceName: "Application Support", scopeLabel: "Member" },
    { ...base, type: "pimGroup", id: "pimGroup:group-b:owner", groupId: "group-b", accessId: "owner", displayName: "Deployment Owners", sourceName: "Deployment Owners", scopeLabel: "Owner" },
    { ...base, type: "directoryRole", id: "directoryRole:role-a:/administrativeUnits/unit-a", roleDefinitionId: "role-a", directoryScopeId: "/administrativeUnits/unit-a", displayName: "Groups Administrator", sourceName: "Groups Administrator", scopeLabel: "Restricted unit A" },
    { ...base, type: "azureRole", id: "azureRole:role-a:/subscriptions/sub-a", roleDefinitionId: "/subscriptions/sub-a/providers/Microsoft.Authorization/roleDefinitions/role-a", scope: "/subscriptions/sub-a", displayName: "Contributor", sourceName: "Contributor", scopeLabel: "Subscription A" }
  ];
}
async function seed(restoreOnlyTokens = false) {
  // Replacing fixture items must keep the original session generation. A
  // second timestamp races startup migration and invalidates the test cache.
  if (restoreOnlyTokens) sessionStartedAt = Date.now();
  const now = sessionStartedAt;
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const token = (aud: string, scp?: string) => `${encode({ alg: "none" })}.${encode({ aud, tid: tenant, oid: principal, preferred_username: "tester@example.invalid", exp: Math.floor(now / 1000) + 3600, ...(scp ? { scp } : {}) })}.signature`;
  const graph = token("https://graph.microsoft.com", "RoleAssignmentSchedule.ReadWrite.Directory PrivilegedAccess.ReadWrite.AzureADGroup");
  const azure = token("https://management.azure.com/");
  const entry = makeTokenStatus(graph, now, "portal");
  const status: TokenStatus = { graph: entry, graphTargets: { directoryRole: entry, pimGroup: entry }, azureManagement: makeTokenStatus(azure, now, "portal") };
  const cache = { eligibleByTarget: Object.fromEntries(["directoryRole", "pimGroup", "azureRole"].map((target) => [target, { fetchedAt: now, cacheKey: buildTargetCacheKey(status, target as ActivationItem["type"]), errors: [], items: items.filter((item) => item.type === target) }])), activeByTarget: Object.fromEntries(["directoryRole", "pimGroup", "azureRole"].map((target) => [target, { fetchedAt: now, cacheKey: buildTargetCacheKey(status, target as ActivationItem["type"]), errors: [], items: [] }])) };
  await worker.evaluate(async ({ now, graph, azure, cache, items, restoreOnlyTokens }) => {
    if (!restoreOnlyTokens) await chrome.storage.local.set({
      "requestTestHarness": { hold: true, writes: [], unexpected: [], approval: false, items },
      "quickPimSettings.v1": { preferences: { enabledFeatures: ["directoryRole", "pimGroup", "azureRole", "bundles"], autoEnabledFeaturesInitialized: true, defaultDurationHours: 4, backgroundPreRefreshEnabled: false, permissionWarningIgnored: true }, bundles: [{ id: "bundle-a", name: "Incident response", itemIds: [items[0].id, items[1].id], defaultDurationHours: 2 }] },
      "quickPimDataCache.v1": cache
    });
    await chrome.storage.session.set({ graphToken: graph, tokenTimestamp: now, tokenSource: "portal", azureManagementToken: azure, azureManagementTokenTimestamp: now, azureManagementTokenSource: "portal" });
  }, { now, graph, azure, cache, items, restoreOnlyTokens });
}
async function popup() { const page = await context.newPage(); await page.goto(`chrome-extension://${extensionId}/popup.html`); return page; }
async function trackExtensionSource(source: Record<string, unknown>) {
  await worker.evaluate(async (source) => {
    const { requestTestHarness: harness } = await chrome.storage.local.get("requestTestHarness");
    await chrome.storage.local.set({ "quickPimRequests.v1": { version: 1, requests: [source] },
      requestTestHarness: { ...harness, extensionSource: source } });
  }, source);
}
async function evidence() { return worker.evaluate(async () => { const data = await chrome.storage.local.get(["requestTestHarness", "quickPimRequestOperations.v2", "quickPimPopupDraft.v1"]); return { harness: data.requestTestHarness as { hold: boolean; writes: Array<Record<string, any>>; unexpected: string[] }, operations: (data["quickPimRequestOperations.v2"] || []) as RequestOperationRecord[], draft: data["quickPimPopupDraft.v1"] }; }); }
async function release(approval = false, confirm = true) {
  await expect.poll(async () => (await evidence()).harness.writes.length).toBeGreaterThan(0);
  await worker.evaluate(async ({ approval, confirm }) => {
    const data = await chrome.storage.local.get("requestTestHarness"); const harness = data.requestTestHarness;
    await chrome.storage.local.set({ requestTestHarness: { ...harness, hold: false, approval,
      confirmedGroups: !approval && confirm ? harness.writes.filter((write: any) => write.action !== "selfDeactivate").map((write: any) => write.groupId).filter(Boolean) : [] } });
  }, { approval, confirm });
}
async function submitFromUI(page: Page, name: string) {
  await page.getByRole("button", { name: "PIM Groups", exact: true }).click();
  await page.locator(".role-row").filter({ hasText: name }).locator('input[type="checkbox"]').check();
  await page.getByRole("button", { name: /^Review (de)?activation$/ }).click();
  await page.getByRole("button", { name: "Activate 1 item", exact: true }).click();
}
async function start(page: Page, selected: ActivationItem[], action = "activateItems", extra: Record<string, unknown> = {}) {
  return page.evaluate(async ({ selected, action, extra, reason }) => chrome.runtime.sendMessage({ action: "startRequestOperation", request: { action, items: selected, operationId: crypto.randomUUID(), durationHours: 4, justification: reason, ...extra } }), { selected, action, extra, reason });
}

test("popup closure preserves a running activation, its parameters, and a separate new request", async ({}, info) => {
  let page = await popup(); const issues: string[] = [];
  page.on("pageerror", (error) => issues.push(error.message));
  await submitFromUI(page, items[0].displayName);
  await expect(page.getByRole("region", { name: "Requests", exact: true })).toContainText("1 request in progress");
  await expect(page.getByRole("button", { name: "Back to role selection" })).toHaveCount(0);
  await page.close();
  await expect.poll(async () => (await evidence()).harness.writes.length).toBe(1);
  page = await popup();
  await expect(page.getByRole("region", { name: "Requests", exact: true })).toContainText("1 request in progress");
  await expect(page.getByRole("progressbar", { name: "Request progress", exact: true })).toBeInViewport({ ratio: 1 });
  await page.getByRole("button", { name: "View requests" }).click();
  await expect(page.getByRole("region", { name: "Requests", exact: true })).toContainText("Application Support");
  await expect(page.getByRole("region", { name: "Requests", exact: true })).toContainText("4 hours");
  await expect(page.getByRole("region", { name: "Requests", exact: true })).toContainText("Submitting to Microsoft");
  expect(await page.locator(".smart-progress-panel").count()).toBe(0);
  await page.screenshot({ path: info.outputPath("requests-expanded.png") });
  await page.getByRole("button", { name: "Hide requests" }).click();
  await submitFromUI(page, items[1].displayName);
  await expect(page.getByRole("region", { name: "Requests", exact: true })).toContainText("2 requests in progress");
  await expect.poll(async () => (await evidence()).harness.writes.length).toBe(2);
  const snapshot = await evidence();
  expect(snapshot.operations).toHaveLength(2);
  expect(snapshot.operations.find((op) => op.items?.[0].itemName === "Application Support")?.durationHours).toBe(4);
  await page.screenshot({ path: info.outputPath("requests-compact.png") });
  await page.close(); await release();
  await expect.poll(async () => (await evidence()).operations.every((op) => op.state === "complete")).toBe(true);
  page = await popup(); await page.getByRole("button", { name: "View requests" }).click();
  await expect(page.getByRole("region", { name: "Requests", exact: true })).toContainText("Active");
  expect((await evidence()).harness.writes).toHaveLength(2);
  expect((await evidence()).harness.unexpected).toEqual([]);
  expect(issues).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollHeight <= innerHeight && document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test("closing immediately after Activate still hands off exactly once", async () => {
  const page = await popup();
  await page.getByRole("button", { name: "PIM Groups", exact: true }).click();
  await page.locator(".role-row").filter({ hasText: items[0].displayName }).locator('input[type="checkbox"]').check();
  await page.getByRole("button", { name: /^Review (de)?activation$/ }).click();
  await page.getByRole("button", { name: "Activate 1 item", exact: true }).click({ noWaitAfter: true });
  await page.close();
  await expect.poll(async () => (await evidence()).harness.writes.length).toBe(1);
  await release();
  const reopened = await popup(); await expect(reopened.getByRole("button", { name: "Activate 1 item", exact: true })).toHaveCount(0);
  expect((await evidence()).harness.writes).toHaveLength(1);
});

test("directory, Azure and bundle requests have independent durable progress and partial results", async () => {
  const page = await popup();
  const result = await start(page, [items[2], items[3]], "activateItems", { bundleName: "Cross-source incident", durationHours: 2 });
  expect(result.success).toBe(true);
  await page.close();
  await expect.poll(async () => (await evidence()).harness.writes.length).toBe(2);
  const reopened = await popup(); await reopened.getByRole("button", { name: "View requests" }).click();
  await expect(reopened.getByRole("region", { name: "Requests", exact: true })).toContainText("Cross-source incident");
  await expect(reopened.getByRole("region", { name: "Requests", exact: true })).toContainText("Restricted unit A");
  await expect(reopened.getByRole("region", { name: "Requests", exact: true })).toContainText("Subscription A");
  await release(true);
  await expect.poll(async () => (await evidence()).operations[0].state).toBe("complete");
  await expect(reopened.getByRole("region", { name: "Requests", exact: true })).toContainText("Awaiting approval");
  const duplicate = await start(reopened, [items[2]]);
  expect(duplicate.success).toBe(false);
  expect((await evidence()).harness.writes).toHaveLength(2);
});

test("deactivation continues after popup closure and reports its own parameters", async () => {
  const page = await popup();
  const active = { ...items[0], status: "active", activeAssignmentType: "activated", assignmentScheduleId: "schedule-a", assignmentScheduleInstanceId: "instance-a", activeFrom: new Date(Date.now() - 10 * 60_000).toISOString(), activeUntil: new Date(Date.now() + 3600_000).toISOString() } as ActivationItem;
  const result = await start(page, [active], "deactivateItems", { justification: "Incident finished; remove temporary access" });
  expect(result, JSON.stringify(result)).toMatchObject({ success: true }); await page.close();
  await expect.poll(async () => (await evidence()).harness.writes.length).toBe(1);
  await release();
  const reopened = await popup(); await reopened.getByRole("button", { name: "View requests" }).click();
  await expect(reopened.getByRole("region", { name: "Requests", exact: true })).toContainText("Deactivate");
  await expect(reopened.getByRole("region", { name: "Requests", exact: true })).toContainText("Deactivated");
  expect((await evidence()).harness.writes[0]).toMatchObject({ action: "selfDeactivate", targetScheduleId: "schedule-a" });
});

test("access extensions use durable progress after their requesting page closes", async () => {
  const page = await popup();
  const source = { id: "tracked-original", itemId: items[0].id, itemType: "pimGroup", itemName: items[0].displayName, action: "activate", requestId: "source-original", principalId: principal, tenantId: tenant, groupId: "group-a", accessId: "member", scopeLabel: "Member", status: "active", requestedAt: new Date().toISOString(), updatedAt: new Date().toISOString(), activeUntil: new Date(Date.now() + 3600_000).toISOString(), durationHours: 1, justification: reason, activationRequirements: { justification: false, ticket: false }, checkCount: 0 };
  await trackExtensionSource(source);
  const result = await page.evaluate(async () => chrome.runtime.sendMessage({ action: "startRequestOperation", request: { action: "extendTrackedRequest", requestId: "source-original" } }));
  expect(result, JSON.stringify(result)).toMatchObject({ success: true }); await page.close();
  await expect.poll(async () => (await evidence()).harness.writes.length).toBe(1);
  const reopened = await popup(); await reopened.getByRole("button", { name: "View requests" }).click();
  await expect(reopened.getByRole("region", { name: "Requests", exact: true })).toContainText("Extend");
  expect((await evidence()).operations[0]).toMatchObject({ kind: "extension", sourceRequestId: "source-original", durationHours: 0.5 });
  await release(); await expect.poll(async () => (await evidence()).operations[0].state).toBe("complete");
  expect((await evidence()).harness.writes).toHaveLength(1);
});

test("review: disable accepts an empty optional note despite required activation fields", async () => {
  const active = { ...items[0], status: "active", activeAssignmentType: "activated", assignmentScheduleId: "schedule-a",
    assignmentScheduleInstanceId: "instance-a", activeFrom: new Date(Date.now() - 600_000).toISOString(),
    activeUntil: new Date(Date.now() + 3600_000).toISOString(), activationRequirements: { justification: true, ticket: true } };
  await worker.evaluate(async (active) => {
    const data = await chrome.storage.local.get("quickPimDataCache.v1");
    data["quickPimDataCache.v1"].activeByTarget.pimGroup.items = [active];
    data["quickPimDataCache.v1"].eligibleByTarget.pimGroup.items[0].activationRequirements = active.activationRequirements;
    await chrome.storage.local.set(data);
  }, active);
  const page = await popup();
  await page.getByRole("button", { name: "PIM Groups", exact: true }).click();
  await page.locator(".role-row").filter({ hasText: items[0].displayName }).locator('input[type="checkbox"]').check();
  await page.getByRole("button", { name: /^Review (de)?activation$/ }).click();
  await expect(page.getByLabel("Optional note")).toHaveValue("");
  await page.getByRole("button", { name: "Disable 1 item", exact: true }).click();
  await page.close();
  await expect.poll(async () => (await evidence()).harness.writes.length).toBe(1);
  await release();
  await expect.poll(async () => (await evidence()).operations[0].state).toBe("complete");
  expect((await evidence()).harness.writes[0]).toMatchObject({ action: "selfDeactivate", targetScheduleId: "schedule-a" });
});

test("review: a stale extension source is rejected before any privileged write", async () => {
  const source = { id: "tracked-original", itemId: items[0].id, itemType: "pimGroup", itemName: items[0].displayName,
    action: "activate", requestId: "source-original", principalId: principal, tenantId: tenant, groupId: "group-a", accessId: "member",
    scopeLabel: "Member", status: "active", requestedAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
    activeUntil: new Date(Date.now() + 3600_000).toISOString(), durationHours: 1, justification: reason,
    activationRequirements: { justification: false, ticket: false }, checkCount: 0 };
  await trackExtensionSource(source);
  await worker.evaluate(async () => {
    const data = await chrome.storage.local.get("requestTestHarness");
    await chrome.storage.local.set({ requestTestHarness: { ...data.requestTestHarness, extensionNoLongerActive: true } });
  });
  const page = await popup();
  const reply = await page.evaluate(() => chrome.runtime.sendMessage({ action: "startRequestOperation", request: { action: "extendTrackedRequest", requestId: "source-original" } }));
  expect(reply.success).toBe(true);
  await page.close();
  await expect.poll(async () => (await evidence()).operations[0]?.state).toBe("error");
  expect((await evidence()).operations[0].items?.some((item) => item.state === "uncertain")).toBe(false);
  expect((await evidence()).harness.writes).toHaveLength(0);
});

test("review: missing Azure policy data stays unresolved and blocks activation", async () => {
  const page = await popup();
  const item = { ...items[3], activationPolicyState: "pending" as const };
  const enriched = await page.evaluate((item) => chrome.runtime.sendMessage({ action: "enrichActivationPolicies", items: [item] }), item);
  expect(enriched.success, enriched.error).toBe(true);
  expect(enriched.data[0].activationPolicyState).toBe("pending");
  const response = await start(page, [item]);
  expect(response.success, response.error).toBe(true);
  await expect.poll(async () => (await evidence()).operations[0]?.state).toBe("error");
  expect((await evidence()).operations[0].items?.some((item) => item.state === "uncertain")).toBe(false);
  expect((await evidence()).harness.writes).toHaveLength(0);
});

test("review: policy lookups reject stale accounts and tenants across all role sources", async () => {
  const page = await popup();
  for (const item of [items[0], items[2], items[3]]) {
    for (const changed of [{ principalId: "33333333-3333-4333-8333-333333333333" }, { tenantId: "44444444-4444-4444-8444-444444444444" }]) {
      const response = await page.evaluate((item) => chrome.runtime.sendMessage({ action: "enrichActivationPolicies", items: [item] }), { ...item, ...changed });
      expect(response.success).toBe(false);
      expect(response.error).toContain("another signed-in account or tenant");
    }
  }
  expect((await evidence()).harness.writes).toHaveLength(0);
});

test("review: idle requests read once and new work updates immediately from storage", async () => {
  await worker.evaluate(() => {
    (globalThis as any).requestPollCount = 0;
    chrome.runtime.onMessage.addListener((message) => {
      if (message.action === "getRequestOperations") (globalThis as any).requestPollCount++;
      return false;
    });
  });
  const page = await popup();
  const polls = () => worker.evaluate(() => (globalThis as any).requestPollCount as number);
  await expect.poll(polls).toBe(1);
  await page.waitForTimeout(4_000);
  expect(await polls()).toBe(1);
  await submitFromUI(page, items[0].displayName);
  await expect(page.getByText("1 request in progress", { exact: true })).toBeVisible({ timeout: 2000 });
  expect(await polls()).toBe(1);
  await expect(page.getByRole("progressbar", { name: "Request progress", exact: true })).toBeVisible();
  await release();
});

test("review: an old settings read cannot undo a concurrent settings reset", async () => {
  await worker.evaluate(async () => {
    const data = await chrome.storage.local.get("quickPimSettings.v1");
    await chrome.storage.local.set({ "quickPimSettings.v1": { ...data["quickPimSettings.v1"], preferences: { ...data["quickPimSettings.v1"].preferences, darkMode: true } }, "quickPimSettingsRevision.v1": 42 });
  });
  const page = await context.newPage();
  await page.addInitScript(() => {
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area === "local" && changes["quickPimSettings.v1"] && changes["quickPimSettingsRevision.v1"]?.newValue === 0) {
        (globalThis as any).settingsResetObserved = true;
      }
    });
    const original = chrome.storage.local.get.bind(chrome.storage.local);
    let held = false;
    (chrome.storage.local as any).get = async (keys: string | string[]) => {
      const snapshot = await original(keys);
      if (!held && Array.isArray(keys) && keys.includes("quickPimSettings.v1")) {
        held = true;
        await new Promise<void>((resolve) => { (globalThis as any).releaseSettingsRead = resolve; });
      }
      return snapshot;
    };
  });
  await page.goto(`chrome-extension://${extensionId}/popup.html`);
  await page.waitForFunction(() => typeof (globalThis as any).releaseSettingsRead === "function");
  await worker.evaluate(async () => {
    const data = await chrome.storage.local.get("quickPimSettings.v1");
    await chrome.storage.local.set({ "quickPimSettings.v1": { ...data["quickPimSettings.v1"], preferences: { ...data["quickPimSettings.v1"].preferences, darkMode: false } }, "quickPimSettingsRevision.v1": 0 });
  });
  // Wait until the real storage event has published the new settings before
  // allowing the older read (with its larger pre-reset revision) to finish.
  await page.waitForFunction(() => (globalThis as any).settingsResetObserved === true);
  await page.evaluate(() => (globalThis as any).releaseSettingsRead());
  await expect(page.locator(".role-row").first()).toBeVisible();
  await expect(page.locator("body")).not.toHaveClass(/dark/);
});

test("review: expired disable notices leave history intact and restore keyboard focus", async () => {
  const now = Date.now();
  const active = { ...items[0], status: "active", activeAssignmentType: "activated", activeFrom: new Date(now - 600_000).toISOString(),
    activeUntil: new Date(now + 3600_000).toISOString(), assignmentScheduleId: "source-schedule", assignmentScheduleInstanceId: "source-instance" };
  await worker.evaluate(async ({ active, now }) => chrome.storage.local.set({ "quickPimDeactivationRetries.v1": [{ id: "expired-retry", item: active,
    justification: "Incident resolved", ticketInfo: {}, state: "submitted", createdAt: now - 10_000, updatedAt: now - 8_000,
    retryAt: now - 9_000, detail: "Disable request submitted." }] }), { active, now });
  // Keep the remaining two seconds of the notice independent of browser startup.
  const page = await context.newPage();
  await page.clock.install({ time: new Date(now - 1_000) });
  await page.clock.pauseAt(new Date(now));
  await page.goto(`chrome-extension://${extensionId}/popup.html`);
  const dismiss = page.getByRole("region", { name: "Disable retries" }).getByRole("button", { name: "Dismiss", exact: true });
  await dismiss.focus();
  await expect(dismiss).toBeFocused();
  await page.clock.fastForward(2_100);
  await page.clock.resume();
  await expect(page.getByRole("region", { name: "Disable retries" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Settings", exact: true })).toBeFocused();
  const settings = await context.newPage();
  await settings.goto(`chrome-extension://${extensionId}/settings.html#activity`);
  await settings.getByText("Background operations and disable retries", { exact: true }).click();
  await settings.getByText("Disable retry history (1)", { exact: true }).click();
  await expect(settings.getByText("Disable request submitted.", { exact: true })).toBeVisible();
});

for (const deactivate of [false, true]) {
  test(`review: a failed ${deactivate ? "disable" : "activation"} checkpoint never claims a write happened`, async () => {
    await worker.evaluate(() => {
      const original = chrome.storage.local.set.bind(chrome.storage.local);
      let failed = false;
      chrome.storage.local.set = async (values) => {
        const records = (values as Record<string, unknown>)["quickPimRequestOperations.v2"];
        if (!failed && Array.isArray(records) && records.some((record) => record.items?.some((item: any) => item.state === "sending"))) {
          failed = true;
          throw new Error("Storage temporarily unavailable before sending");
        }
        return original(values);
      };
    });
    const item = deactivate ? { ...items[0], status: "active" as const, activeAssignmentType: "activated" as const,
      assignmentScheduleId: "schedule-a", activeFrom: new Date(Date.now() - 600_000).toISOString(), activeUntil: new Date(Date.now() + 3600_000).toISOString() } : items[0];
    const page = await popup();
    const reply = await start(page, [item], deactivate ? "deactivateItems" : "activateItems");
    expect(reply.success).toBe(true);
    await expect.poll(async () => (await evidence()).operations[0]?.state).toBe("complete");
    const operation = (await evidence()).operations[0];
    expect(operation.items?.[0].result).toMatchObject({ success: false });
    expect(operation.items?.[0].result?.outcomeUnknown).not.toBe(true);
    expect((await evidence()).harness.writes).toHaveLength(0);
    // The failed checkpoint was definitely before the HTTP mutation: a new
    // explicit request for this item remains available and sends only once.
    expect((await start(page, [item], deactivate ? "deactivateItems" : "activateItems")).success).toBe(true);
    await expect.poll(async () => (await evidence()).harness.writes.length).toBe(1);
    await release();
  });
}

test("real browser restart preserves uncertain writes without submitting them again", async ({}, info) => {
  const page = await popup(); expect((await start(page, [items[0]])).success).toBe(true);
  await expect.poll(async () => (await evidence()).harness.writes.length).toBe(1);
  const originalId = (await evidence()).operations[0].id;
  await context.close(); await launch();
  const reopened = await popup(); await reopened.getByRole("button", { name: "View requests" }).click();
  await expect(reopened.getByRole("region", { name: "Requests", exact: true })).toContainText("Outcome unknown");
  await expect(reopened.getByRole("button", { name: "Activate 1 item", exact: true })).toHaveCount(0);
  await reopened.screenshot({ path: info.outputPath("request-restart-uncertain.png") });
  const snapshot = await evidence(); expect(snapshot.operations[0].popupResultSeenAt).toBeUndefined(); expect(snapshot.operations[0].id).toBe(originalId); expect(snapshot.operations[0].justification).toBe(reason);
  expect(snapshot.harness.writes).toHaveLength(1);
  await seed(true); await reopened.reload();
  expect((await evidence()).harness.writes).toHaveLength(1);
});

// A new capture invalidates cached policy. A resumed item must be checked
// against the current policy of that exact group before any write.
async function stageRecovery(operation: RequestOperationRecord, groupId: string, accessId: "member" | "owner", maximumDuration = "PT8H") {
  await worker.evaluate(async ({ operation, policy }) => {
    const { requestTestHarness } = await chrome.storage.local.get("requestTestHarness");
    const writes = operation.items?.some((item) => item.state === "uncertain")
      ? [{ groupId: "group-a", action: "selfActivate", testId: "request-1" }] : [];
    await chrome.storage.local.set({
      "quickPimRequestOperations.v2": [operation],
      requestTestHarness: { ...requestTestHarness, writes, recoveryPolicy: policy }
    });
  }, { operation, policy: { groupId, accessId, maximumDuration } });
}

function preparedRecoveryOperation(): RequestOperationRecord {
  const now = Date.now();
  return {
    id: "restart_prepared_1234", action: "activate", itemIds: [items[0].id], targets: ["pimGroup"],
    tenantId: tenant, principalId: principal, items: createRequestOperationItems([items[0]], now),
    state: "running", startedAt: now, updatedAt: now, durationHours: 4, justification: reason,
    resumePayload: { items: [items[0]], durationHours: 4, justification: reason }
  };
}

test("real browser restart resumes only never-sent items after original-account access returns", async () => {
  const op = preparedRecoveryOperation();
  await stageRecovery(op, "group-a", "member");
  await context.close(); await launch();
  const reopened = await popup(); await reopened.getByRole("button", { name: "View requests" }).click();
  await expect(reopened.getByRole("region", { name: "Requests", exact: true })).toContainText("Waiting for Microsoft access");
  await expect(reopened.getByRole("dialog")).not.toContainText(reason);
  await expect(reopened.getByRole("dialog")).not.toContainText(items[0].displayName);
  expect((await evidence()).harness.writes).toHaveLength(0);
  await Promise.all([
    seed(true),
    reopened.evaluate(() => Promise.all(Array.from({ length: 4 }, () =>
      chrome.runtime.sendMessage({ action: "getRequestOperations" }))))
  ]);
  await release();
  await expect.poll(async () => (await evidence()).operations[0].state).toBe("complete");
  expect((await evidence()).harness.writes).toHaveLength(1);
  expect((await evidence()).operations[0].id).toBe(op.id);
  expect((await evidence()).operations[0].waitingForAccess).toBeUndefined();
});

test("a failed toolbar icon update cannot prevent recovery on restart without opening the popup", async () => {
  await stageRecovery(preparedRecoveryOperation(), "group-a", "member");
  await context.close();
  const background = path.join(extensionPath, "background.js");
  await writeFile(background, `chrome.action.setIcon = async () => { throw Error("Icon unavailable"); };\n${await readFile(background, "utf8")}`);
  await launch();
  await expect.poll(async () => (await evidence()).operations[0]?.waitingForAccess).toBe(true);
  expect((await evidence()).harness.writes).toHaveLength(0);
  await seed(true);
  await release();
  await expect.poll(async () => (await evidence()).operations[0]?.state).toBe("complete");
  expect((await evidence()).harness.writes).toHaveLength(1);
});

test("a tighter policy after browser restart keeps the prepared item unsent", async () => {
  await stageRecovery(preparedRecoveryOperation(), "group-a", "member", "PT1H");
  await context.close(); await launch(); await seed(true);
  await expect.poll(async () => (await evidence()).operations[0].state).toBe("error");
  const snapshot = await evidence();
  expect(snapshot.operations[0].error).toContain("1-hour policy maximum");
  expect(snapshot.harness.writes).toHaveLength(0);
});

test("bundle activation survives closure and presents each partial result", async () => {
  const page = await popup(); await page.getByRole("button", { name: "Bundles", exact: true }).click();
  await page.getByRole("button", { name: "Activate now", exact: true }).click(); await page.close();
  await expect.poll(async () => (await evidence()).harness.writes.length).toBe(2);
  await worker.evaluate(async () => { const data = await chrome.storage.local.get("requestTestHarness"); await chrome.storage.local.set({ requestTestHarness: { ...data.requestTestHarness, failGroup: "group-b" } }); });
  await release();
  await expect.poll(async () => (await evidence()).operations[0].state).toBe("complete");
  const reopened = await popup(); await reopened.getByRole("button", { name: "View requests" }).click();
  const panel = reopened.getByRole("region", { name: "Requests", exact: true });
  await expect(panel).toContainText("Incident response"); await expect(panel).toContainText("2 hours");
  await expect(panel).toContainText("Active"); await expect(panel).toContainText("Failed");
  expect((await evidence()).operations[0].response?.errors).toHaveLength(1);
});

test("accepted approval requests keep their identity and status across a real browser restart", async () => {
  const page = await popup(); expect((await start(page, [items[0]])).success).toBe(true);
  await release(true); await expect.poll(async () => (await evidence()).operations[0].state).toBe("complete");
  const id = (await evidence()).operations[0].id; await context.close(); await launch();
  const reopened = await popup(); await reopened.getByRole("button", { name: "View requests" }).click();
  await expect(reopened.getByRole("region", { name: "Requests", exact: true })).toContainText("Awaiting approval");
  expect((await evidence()).operations[0].popupResultSeenAt).toBeUndefined();
  expect((await evidence()).operations[0].id).toBe(id); expect((await evidence()).harness.writes).toHaveLength(1);
});

test("completion of an older request does not reset a new form or its selected duration", async () => {
  const page = await popup(); await submitFromUI(page, items[0].displayName);
  await expect.poll(async () => (await evidence()).harness.writes.length).toBe(1);
  await page.locator(".role-row").filter({ hasText: items[1].displayName }).locator('input[type="checkbox"]').check();
  await page.getByRole("button", { name: /^Review (de)?activation$/ }).click();
  const duration = page.getByRole("button", { name: "2 hours", exact: true }); await duration.click();
  await release(); await expect.poll(async () => (await evidence()).operations[0].state).toBe("complete");
  await expect(duration).toHaveAttribute("aria-pressed", "true"); await expect(page.getByRole("button", { name: "Activate 1 item", exact: true })).toBeVisible();
  await page.close(); const reopened = await popup();
  await expect(reopened.getByRole("button", { name: "2 hours", exact: true })).toHaveAttribute("aria-pressed", "true");
  expect((await evidence()).harness.writes).toHaveLength(1);
});

for (const type of ["directoryRole", "azureRole"] as const) {
  test(`${type} deactivation survives closing its requesting popup`, async () => {
    const page = await popup(); const item = items.find((item) => item.type === type)!;
    const active = { ...item, status: "active", activeAssignmentType: "activated", assignmentScheduleId: "schedule-a", assignmentScheduleInstanceId: "instance-a", activeUntil: new Date(Date.now() + 3600_000).toISOString() } as ActivationItem;
    const result = await start(page, [active], "deactivateItems"); expect(result, JSON.stringify(result)).toMatchObject({ success: true }); await page.close();
    await expect.poll(async () => (await evidence()).harness.writes.length).toBe(1); await release();
    await expect.poll(async () => (await evidence()).operations[0].state).toBe("complete");
    const reopened = await popup(); await reopened.getByRole("button", { name: "View requests" }).click();
    await expect(reopened.getByRole("region", { name: "Requests", exact: true })).toContainText("Deactivated");
  });
  test(`${type} extension survives closing its requesting popup`, async () => {
    const page = await popup(); const item = items.find((item) => item.type === type)!;
    const source = { ...item, id: "source-extension", itemId: item.id, itemType: item.type, itemName: item.displayName, ...(item.type === "azureRole" ? { azureScope: item.scope, roleEligibilityScheduleId: "eligibility-original" } : {}), action: "activate", requestId: "source-original", status: "active", requestedAt: new Date().toISOString(), updatedAt: new Date().toISOString(), activeUntil: new Date(Date.now() + 3600_000).toISOString(), justification: reason, checkCount: 0 };
    await trackExtensionSource(source);
    const result = await page.evaluate(async () => chrome.runtime.sendMessage({ action: "startRequestOperation", request: { action: "extendTrackedRequest", requestId: "source-original" } }));
    expect(result, JSON.stringify(result)).toMatchObject({ success: true }); await page.close();
    await expect.poll(async () => (await evidence()).harness.writes.length).toBe(1); await release();
    await expect.poll(async () => (await evidence()).operations[0].state).toBe("complete");
    expect((await evidence()).operations[0]).toMatchObject({ kind: "extension", sourceRequestId: "source-original" });
  });
}

test("a restarted batch resumes its unsent item but never replays its uncertain item", async () => {
  const now = Date.now(); const records = createRequestOperationItems(items.slice(0, 2), now); records[0].state = "uncertain";
  const op: RequestOperationRecord = { id: "restart_partial_1234", action: "activate", itemIds: items.slice(0, 2).map((item) => item.id), targets: ["pimGroup"], tenantId: tenant, principalId: principal, items: records, state: "uncertain", startedAt: now, updatedAt: now, durationHours: 4, justification: reason, resumePayload: { items: items.slice(0, 2), durationHours: 4, justification: reason } };
  await stageRecovery(op, "group-b", "owner");
  await context.close(); await launch(); await seed(true);
  await expect.poll(async () => (await evidence()).harness.writes.length).toBe(2); await release();
  await expect.poll(async () => (await evidence()).operations[0].response?.results.length).toBe(2);
  const snapshot = await evidence();
  expect(snapshot.operations[0].state).toBe("uncertain");
  expect(snapshot.harness.writes).toHaveLength(2);
  expect(snapshot.harness.writes.filter((write) => write.groupId === "group-a")).toHaveLength(1);
  expect(snapshot.harness.writes.filter((write) => write.groupId === "group-b")).toHaveLength(1);
  expect(snapshot.operations[0].id).toBe(op.id);
  expect(snapshot.operations[0].resumePayload).toBeUndefined();
});

test("request details remain usable in dark mode and through keyboard navigation", async ({}, info) => {
  await worker.evaluate(async () => {
    const data = await chrome.storage.local.get("quickPimSettings.v1");
    await chrome.storage.local.set({ "quickPimSettings.v1": { ...data["quickPimSettings.v1"], preferences: { ...data["quickPimSettings.v1"].preferences, darkMode: true } } });
  });
  const page = await popup(); await start(page, [items[2]], "activateItems", { ticketInfo: { ticketSystem: "ServiceNow", ticketNumber: "INC-1245" } });
  const view = page.getByRole("button", { name: "View requests" }); await view.focus(); await page.keyboard.press("Enter");
  const parameters = page.locator(".request-activity-card summary"); await parameters.focus(); await page.keyboard.press("Enter");
  await expect(page.locator(".request-activity-card details")).toHaveAttribute("open", "");
  await expect(page.getByRole("region", { name: "Requests", exact: true })).toContainText("INC-1245");
  if (await page.getByRole("dialog", { name: "Request details", exact: true }).isVisible()) await page.keyboard.press("Escape");
  await expect(page.getByRole("button", { name: "Settings", exact: true })).toBeInViewport({ ratio: 1 });
  await page.screenshot({ path: info.outputPath("requests-dark-details.png") });
  expect(await page.evaluate(() => document.documentElement.scrollHeight <= innerHeight && document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await release();
});

for (const darkMode of [false, true]) {
  test(`request progress and expanded details stay visible above a long role list (${darkMode ? "dark" : "light"})`, async ({}, info) => {
    items = [...items, ...Array.from({ length: 30 }, (_, index) => ({ ...items[0], id: `pimGroup:extra-${index}:member`, groupId: `extra-${index}`, displayName: `Additional eligible role ${index + 1}`, sourceName: `Additional eligible role ${index + 1}` }))];
    await seed();
    if (darkMode) await worker.evaluate(async () => {
      const data = await chrome.storage.local.get("quickPimSettings.v1");
      await chrome.storage.local.set({ "quickPimSettings.v1": { ...data["quickPimSettings.v1"], preferences: { ...data["quickPimSettings.v1"].preferences, darkMode: true } } });
    });
    const page = await popup();
    const syncReminder = page.getByRole("button", { name: "Do not remind me", exact: true });
    if (await syncReminder.isVisible()) await syncReminder.click();
    await page.getByRole("button", { name: "PIM Groups", exact: true }).click();
    await start(page, [items[0]]);
    await expect(page.getByRole("region", { name: "Requests", exact: true })).toContainText("1 request in progress");
    await expect(page.getByRole("progressbar", { name: "Request progress", exact: true })).toBeInViewport({ ratio: 1 });
    await page.getByRole("button", { name: "View requests", exact: true }).click();
    await page.screenshot({ path: info.outputPath(`request-panel-${darkMode ? "dark" : "light"}.png`) });
    const details = page.locator("#request-activity-details");
    expect(await details.evaluate((element) => element.clientHeight)).toBeGreaterThan(100);
    await expect(page.getByRole("article", { name: "Activate Application Support", exact: true })).toBeInViewport();
    await expect(page.locator("#request-activity-details").getByText("Submitting to Microsoft", { exact: true })).toBeInViewport();
    if (await page.getByRole("dialog", { name: "Request details", exact: true }).isVisible()) await page.keyboard.press("Escape");
    await expect(page.getByRole("button", { name: "Settings", exact: true })).toBeInViewport({ ratio: 1 });
    await submitFromUI(page, items[1].displayName);
    await expect(page.getByRole("region", { name: "Requests", exact: true })).toContainText("2 requests in progress");
    expect(await page.evaluate(() => document.documentElement.scrollHeight <= innerHeight && document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await release();
    await expect.poll(async () => (await evidence()).operations.every((op) => op.state === "complete")).toBe(true);
    await expect(page.getByRole("progressbar", { name: "Request progress", exact: true })).toHaveCount(0);
    await page.getByRole("button", { name: "View requests", exact: true }).click();
    expect(await details.evaluate((element) => element.clientHeight)).toBeGreaterThan(100);
    await expect(page.getByRole("article", { name: "Activate Deployment Owners", exact: true })).toBeInViewport();
    await page.getByRole("article", { name: "Activate Application Support", exact: true }).scrollIntoViewIfNeeded();
    await expect(page.getByRole("article", { name: "Activate Application Support", exact: true })).toBeInViewport();
    if (await page.getByRole("dialog", { name: "Request details", exact: true }).isVisible()) await page.keyboard.press("Escape");
    await expect(page.getByRole("button", { name: "Settings", exact: true })).toBeInViewport({ ratio: 1 });
    await page.screenshot({ path: info.outputPath(`request-results-${darkMode ? "dark" : "light"}.png`) });
  });
}

test("a completed result expires across popup and browser restarts without removing history", async () => {
  let page = await popup(); await start(page, [items[0]]); await page.close(); await release();
  await expect.poll(async () => (await evidence()).operations[0].state).toBe("complete");
  page = await popup();
  await expect(page.getByRole("region", { name: "Requests", exact: true })).toContainText("1 new result");
  // Reopening does not restart the completion notice lifetime.
  await page.close(); page = await popup();
  await expect(page.getByRole("button", { name: "View requests", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "View requests", exact: true }).click();
  await expect(page.getByRole("region", { name: "Requests", exact: true }).getByText("Active", { exact: true })).toBeInViewport();
  await expect.poll(async () => Boolean((await evidence()).operations[0].popupResultSeenAt), { timeout: 13_000 }).toBe(true);
  await page.close(); await context.close(); await launch(); await seed(true); page = await popup();
  await expect(page.getByRole("region", { name: "Requests", exact: true })).toHaveCount(0);
  expect((await evidence()).operations).toHaveLength(1);
  const history = await worker.evaluate(async () => (await chrome.storage.local.get("quickPimRequests.v1"))["quickPimRequests.v1"]);
  expect(history.requests[0].operationId).toBe((await evidence()).operations[0].id);
  expect(history.requests).toHaveLength(1);
  await start(page, [items[1]]);
  await page.getByRole("button", { name: "View requests", exact: true }).click();
  await expect(page.getByRole("article", { name: "Activate Deployment Owners", exact: true })).toBeVisible();
  await expect(page.getByRole("article", { name: "Activate Application Support", exact: true })).toHaveCount(0);
  const settings = await context.newPage(); await settings.setViewportSize({ width: 1000, height: 720 });
  await settings.goto(`chrome-extension://${extensionId}/settings.html#activity`);
  await settings.getByText("Background operations and disable retries", { exact: true }).click();
  await settings.getByRole("region", { name: "Requests", exact: true }).getByRole("button", { name: "View requests", exact: true }).click();
  await settings.getByRole("article", { name: "Activate Application Support", exact: true }).scrollIntoViewIfNeeded();
  await expect(settings.getByRole("article", { name: "Activate Application Support", exact: true })).toBeInViewport();
  await settings.close();
});

test("starting another request never extends a completed notice or removes pending work", async ({}, info) => {
  const completed = await seedUiResult();
  await worker.evaluate(async (completed) => chrome.storage.local.set({ "quickPimRequestOperations.v2": [{ ...completed, startedAt: Date.now() - 30_000, terminalAt: Date.now() - 20_000, updatedAt: Date.now() - 20_000, items: completed.items?.map(item => ({ ...item, updatedAt: Date.now() - 20_000 })) }] }), completed);
  const page = await popup(); await start(page, [items[1]]);
  await page.getByRole("button", { name: "View requests", exact: true }).click();
  await expect(page.getByRole("article", { name: "Activate Application Support", exact: true })).toHaveCount(0);
  await expect(page.getByRole("article", { name: "Activate Deployment Owners", exact: true })).toBeInViewport();
  await page.screenshot({ path: info.outputPath("only-running-request.png") });
  expect((await evidence()).operations).toHaveLength(2);
});

test("old unread results stay in history without returning to the popup", async () => {
  const result = await seedUiResult();
  await worker.evaluate(async (result) => chrome.storage.local.set({ "quickPimRequestOperations.v2": [{ ...result, startedAt: Date.now() - 30_000, terminalAt: Date.now() - 20_000, updatedAt: Date.now() - 20_000 }] }), result);
  const page = await popup(); await expect(page.getByRole("region", { name: "Requests", exact: true })).toHaveCount(0);
  expect((await evidence()).operations).toHaveLength(1);
  const settings = await context.newPage(); await settings.setViewportSize({ width: 1000, height: 720 });
  await settings.goto(`chrome-extension://${extensionId}/settings.html#activity`);
  await settings.getByText("Background operations and disable retries", { exact: true }).click();
  await settings.getByRole("button", { name: "View requests", exact: true }).click();
  await expect(settings.getByRole("article", { name: "Activate Application Support", exact: true })).toBeVisible();
});

async function seedUiResult(selected = [items[0]], failLast = false) {
  const now = Date.now();
  const operation: RequestOperationRecord = {
    id: "ui_audit_result_1234", action: "activate", state: "complete", itemIds: selected.map((item) => item.id), targets: [...new Set(selected.map((item) => item.type))],
    tenantId: tenant, principalId: principal, startedAt: now, updatedAt: now, durationHours: 4, justification: reason,
    items: createRequestOperationItems(selected, now).map((item, index) => ({ ...item, state: "terminal", result: { itemId: item.itemId, itemName: item.itemName, success: !(failLast && index === selected.length - 1), requestStatus: failLast && index === selected.length - 1 ? "failed" : "active", ...(failLast && index === selected.length - 1 ? { error: "The final item was denied by policy." } : {}) } }))
  };
  await worker.evaluate(async ({ operation, selected }) => {
    const data = await chrome.storage.local.get(["quickPimDataCache.v1", "requestTestHarness"]); const cache = data["quickPimDataCache.v1"];
    const successful = selected.filter((_item, index) => operation.items?.[index]?.result?.success);
    for (const target of ["directoryRole", "pimGroup", "azureRole"]) {
      cache.activeByTarget[target].items = successful.filter(item => item.type === target)
        .map(item => ({ ...item, status: "active", activeAssignmentType: "activated", activeUntil: new Date(Date.now() + 3600_000).toISOString() }));
    }
    await chrome.storage.local.set({ "quickPimRequestOperations.v2": [operation], "quickPimDataCache.v1": cache, requestTestHarness: { ...data.requestTestHarness, confirmedGroups: successful.filter((item: any) => item.groupId).map((item: any) => item.groupId) } });
  }, { operation, selected });
  return operation;
}
async function afterPaint(page: Page) { await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))); }

test("audit: bundle outcomes remain readable through the last partial failure", async ({}, info) => {
  const selected = Array.from({ length: 12 }, (_, index) => ({ ...items[0], id: `pimGroup:audit-${index}:member`, groupId: `audit-${index}`, displayName: `Audit bundle item ${index + 1}` }));
  await seedUiResult(selected, true);
  const page = await popup(); await page.getByRole("button", { name: "View requests", exact: true }).click();
  const labels = page.locator(".request-result-label"); await expect(labels.first()).toBeInViewport({ ratio: 1 }); await afterPaint(page);
  await page.screenshot({ path: info.outputPath("bundle-first-outcome.png") });
  expect((await evidence()).operations[0].popupResultSeenAt).toBeUndefined();
  for (const label of await labels.all()) { await label.scrollIntoViewIfNeeded(); await afterPaint(page); }
  await expect(labels.last()).toHaveText("Failed");
  await expect(labels.last()).toBeInViewport({ ratio: 1 });
  await page.screenshot({ path: info.outputPath("bundle-final-outcome.png") });
});

test("audit: new work does not remove a result whose parameters are being inspected", async ({}, info) => {
  await seedUiResult(); const page = await popup(); await page.getByRole("button", { name: "View requests", exact: true }).click();
  const card = page.getByRole("article", { name: "Activate Application Support", exact: true });
  await card.getByText("Parameters and result", { exact: true }).click(); await card.locator("summary").focus();
  await start(page, [items[1]]);
  await expect(card.locator("details")).toHaveAttribute("open", ""); await expect(card.locator("summary")).toBeFocused();
  await page.screenshot({ path: info.outputPath("inspection-preserved.png") });
});

test("audit: dismissing the last result preserves keyboard focus and the next request starts collapsed", async () => {
  await seedUiResult(); const page = await popup(); await page.getByRole("button", { name: "View requests", exact: true }).click();
  const dismiss = page.getByRole("button", { name: "Dismiss result", exact: true }); await dismiss.focus(); await page.keyboard.press("Enter");
  await expect(page.getByRole("region", { name: "Requests", exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Settings", exact: true })).toBeFocused();
  await start(page, [items[1]]);
  await expect(page.getByRole("button", { name: "View requests", exact: true })).toHaveAttribute("aria-expanded", "false");
});

test("audit: status storage failures are visible without a cached request and recover without stale errors", async () => {
  const page = await context.newPage();
  await page.addInitScript(() => {
    const storage = chrome.storage.local as unknown as { get: (key: unknown) => Promise<Record<string, unknown>> };
    const original = storage.get.bind(storage);
    Object.assign(window, { restoreAuditRead: () => { storage.get = original; } });
    storage.get = async (key) => { if (["quickPimRequestOperations.v2", "quickPimRequests.v1"].includes(String(key))) throw new Error("Synthetic read failure"); return original(key); };
  });
  await page.goto(`chrome-extension://${extensionId}/popup.html`);
  await expect(page.getByRole("region", { name: "Requests", exact: true })).toContainText("temporarily unavailable");
  await page.evaluate(() => (window as any).restoreAuditRead());
  await page.getByRole("button", { name: "Retry request status", exact: true }).click();
  await expect(page.getByRole("region", { name: "Requests", exact: true })).toHaveCount(0);
  await start(page, [items[1]]);
  await expect(page.getByRole("region", { name: "Requests", exact: true })).not.toContainText("unavailable");
});

test("audit: failed result acknowledgement can be retried without losing history or leaving stale messages", async () => {
  await seedUiResult(); const page = await context.newPage();
  await page.addInitScript(() => {
    const storage = chrome.storage.local as unknown as { set: (values: Record<string, unknown>) => Promise<void> };
    const original = storage.set.bind(storage);
    Object.assign(window, { restoreAuditWrite: () => { storage.set = original; } });
    storage.set = async (values) => {
      if ((values["quickPimRequestOperations.v2"] as Array<{ popupResultSeenAt?: number }> | undefined)?.some((op) => op.popupResultSeenAt)) throw new Error("Synthetic acknowledgement failure");
      return original(values);
    };
  });
  await page.goto(`chrome-extension://${extensionId}/popup.html`); await page.getByRole("button", { name: "View requests", exact: true }).click();
  await page.getByRole("button", { name: "Dismiss result", exact: true }).click();
  await expect(page.getByRole("region", { name: "Requests", exact: true })).toContainText("Could not dismiss");
  expect((await evidence()).operations[0].popupResultSeenAt).toBeUndefined();
  await page.evaluate(() => (window as any).restoreAuditWrite());
  await page.getByRole("button", { name: "Dismiss result", exact: true }).click();
  await expect(page.getByRole("region", { name: "Requests", exact: true })).toHaveCount(0);
  expect((await evidence()).operations).toHaveLength(1);
  await start(page, [items[1]]); await page.getByRole("button", { name: "View requests", exact: true }).click();
  await expect(page.getByRole("region", { name: "Requests", exact: true })).not.toContainText("Could not dismiss");
});

test("audit: changing accounts resets expanded request details and preserves account boundaries", async () => {
  await seedUiResult(); const page = await popup(); await page.getByRole("button", { name: "View requests", exact: true }).click();
  const other = "33333333-3333-4333-8333-333333333333", now = Date.now();
  const op: RequestOperationRecord = { id: "audit_other_account", action: "activate", state: "running", tenantId: tenant, principalId: other, itemIds: [items[1].id], targets: ["pimGroup"], startedAt: now, updatedAt: now, items: createRequestOperationItems([{ ...items[1], principalId: other }], now) };
  await worker.evaluate(async ({ other, op }) => {
    const tokens = await chrome.storage.session.get(["graphToken", "azureManagementToken"]);
    const change = (token: string) => { const parts = token.split("."); const claims = JSON.parse(atob(parts[1].replace(/-/g, "+").replace(/_/g, "/"))); claims.oid = other; claims.preferred_username = "other@example.invalid"; parts[1] = btoa(JSON.stringify(claims)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, ""); return parts.join("."); };
    const data = await chrome.storage.local.get("quickPimRequestOperations.v2");
    await chrome.storage.local.set({ "quickPimRequestOperations.v2": [...data["quickPimRequestOperations.v2"], op] });
    await chrome.storage.session.set({ graphToken: change(tokens.graphToken), azureManagementToken: change(tokens.azureManagementToken), tokenTimestamp: Date.now(), azureManagementTokenTimestamp: Date.now() });
  }, { other, op });
  await expect(page.getByRole("button", { name: "View requests", exact: true })).toHaveAttribute("aria-expanded", "false");
  await page.getByRole("button", { name: "View requests", exact: true }).click();
  await expect(page.getByRole("article", { name: "Activate Application Support", exact: true })).toHaveCount(0);
  await expect(page.getByRole("article", { name: "Activate Deployment Owners", exact: true })).toBeVisible();
});

test("audit: request details, queued disable retries and banners keep footer controls usable", async ({}, info) => {
  await seedUiResult(); const now = Date.now();
  const active = { ...items[1], status: "active", activeAssignmentType: "activated", activeFrom: new Date(now - 10_000).toISOString(), activeUntil: new Date(now + 3600_000).toISOString(), assignmentScheduleId: "audit-schedule", assignmentScheduleInstanceId: "audit-instance" };
  await worker.evaluate(async ({ active, now }) => chrome.storage.local.set({ "quickPimDeactivationRetries.v1": [{ id: "audit-retry", item: active, justification: "Incorrect role selected for the approved task", ticketInfo: {}, state: "queued", createdAt: now, updatedAt: now, retryAt: now + 290_000 }] }), { active, now });
  const page = await popup(); await page.getByRole("button", { name: "View requests", exact: true }).click();
  await page.getByRole("button", { name: "Hide requests", exact: true }).click();
  await expect(page.getByRole("button", { name: "Cancel retry", exact: true })).toBeInViewport();
  if (await page.getByRole("dialog", { name: "Request details", exact: true }).isVisible()) await page.keyboard.press("Escape");
  await expect(page.getByRole("button", { name: "Settings", exact: true })).toBeInViewport({ ratio: 1 });
  expect(await page.evaluate(() => document.documentElement.scrollHeight <= innerHeight)).toBe(true);
  await page.screenshot({ path: info.outputPath("stacked-notices.png") });
  await page.getByRole("button", { name: "PIM Groups", exact: true }).click();
  await page.locator(".role-row").filter({ hasText: items[1].displayName }).locator('input[type="checkbox"]').check();
  await page.getByRole("button", { name: /^Review (de)?activation$/ }).click();
  await expect(page.getByRole("button", { name: "Activate 1 item", exact: true })).toBeInViewport({ ratio: 1 });
  await page.getByRole("button", { name: "Back to role selection", exact: true }).click();
  await page.getByRole("button", { name: "Cancel retry", exact: true }).click();
  await expect(page.getByRole("button", { name: "Cancel retry", exact: true })).toHaveCount(0);
});

test("audit: long parameters, dark mode, reduced motion and rapid disclosure toggles remain usable", async ({}, info) => {
  const op = await seedUiResult([{ ...items[0], displayName: "LongRole".repeat(40), scopeLabel: "LongScope".repeat(35) }]);
  op.justification = "Detailed justification ".repeat(40); op.ticketInfo = { ticketSystem: "ServiceDesk".repeat(10), ticketNumber: "INC".repeat(40) };
  await worker.evaluate(async (op) => {
    const data = await chrome.storage.local.get("quickPimSettings.v1");
    await chrome.storage.local.set({ "quickPimRequestOperations.v2": [op], "quickPimSettings.v1": { ...data["quickPimSettings.v1"], preferences: { ...data["quickPimSettings.v1"].preferences, darkMode: true } } });
  }, op);
  const page = await popup(); await page.emulateMedia({ reducedMotion: "reduce" });
  await page.getByRole("button", { name: "View requests", exact: true }).click(); await page.locator(".request-activity-card summary").click();
  const pane = page.locator(".request-activity-details"); expect(await pane.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  if (await page.getByRole("dialog", { name: "Request details", exact: true }).isVisible()) await page.keyboard.press("Escape");
  await expect(page.getByRole("button", { name: "Settings", exact: true })).toBeInViewport({ ratio: 1 });
  await page.screenshot({ path: info.outputPath("long-parameters-dark.png") });
  await start(page, [items[1]]);
  await page.getByRole("button", { name: "View requests", exact: true }).click();
  for (let index = 0; index < 8; index++) await page.getByRole("button", { name: index % 2 ? "View requests" : "Hide requests", exact: true }).click();
  await expect(page.getByRole("progressbar", { name: "Request progress", exact: true })).toBeInViewport({ ratio: 1 });
  for (const indicator of await page.locator(".request-activity-progress > span").all()) await expect(indicator).toHaveCSS("animation-name", "none");
});

test("regression: refresh icon turns from submission while progress can be expanded", async ({}, info) => {
  const page = await popup(); await submitFromUI(page, items[0].displayName);
  await expect.poll(async () => (await evidence()).harness.writes.length).toBe(1);
  await page.getByRole("button", { name: "View requests", exact: true }).click();
  await expect(page.getByRole("progressbar", { name: "Request details progress", exact: true })).toBeInViewport({ ratio: 1 });
  await page.screenshot({ path: info.outputPath("submission-progress.png") });
  await expect(page.locator(".refresh-button")).toHaveClass(/spinning/);
  await expect(page.locator("#request-activity-details").getByText("Submitting to Microsoft", { exact: true })).toBeInViewport({ ratio: 1 });
});

test("regression: completed notices expire automatically without expanding or dismissing", async () => {
  await seedUiResult(); let page = await popup();
  await expect(page.getByRole("region", { name: "Requests", exact: true })).toContainText("1 new result");
  await expect(page.getByRole("region", { name: "Requests", exact: true })).toHaveCount(0, { timeout: 13_000 });
  expect((await evidence()).operations).toHaveLength(1);
  await page.close(); page = await popup();
  await expect(page.getByRole("region", { name: "Requests", exact: true })).toHaveCount(0);
});

test("regression: accepted activation keeps its role pending while active assignments refresh", async () => {
  const page = await popup(); await submitFromUI(page, items[0].displayName);
  await release(false, false); await expect.poll(async () => (await evidence()).operations[0].state).toBe("complete");
  const row = page.locator(".role-row").filter({ hasText: items[0].displayName });
  await expect(row).toContainText("Confirming activation");
  await expect(row.locator('input[type="checkbox"]')).toHaveCount(0);
  await expect(page.getByRole("progressbar", { name: "Request progress", exact: true })).toBeInViewport({ ratio: 1 });
  await worker.evaluate(async () => { const data = await chrome.storage.local.get("requestTestHarness"); await chrome.storage.local.set({ requestTestHarness: { ...data.requestTestHarness, confirmedGroups: ["group-a"] } }); });
  await page.locator(".refresh-button").click();
  await expect(row).toContainText("PIM active");
  await expect(page.locator(".refresh-button")).not.toHaveClass(/spinning/);
  await expect(page.getByRole("progressbar", { name: "Request progress", exact: true })).toHaveCount(0);
  expect((await evidence()).harness.writes).toHaveLength(1);
});

test("regression: expanded progress keeps readable height with larger text and a new request form", async ({}, info) => {
  const page = await popup(); await start(page, [items[0]]);
  await page.getByRole("button", { name: "PIM Groups", exact: true }).click();
  await page.locator(".role-row").filter({ hasText: items[1].displayName }).locator('input[type="checkbox"]').check();
  await page.getByRole("button", { name: /^Review (de)?activation$/ }).click();
  await writeFile(path.join(extensionPath, "larger-text.css"), ".request-activity { font-size: 32px; } .request-activity-heading .btn { font-size: 24px; }");
  await page.addStyleTag({ url: `chrome-extension://${extensionId}/larger-text.css` });
  await page.getByRole("button", { name: "View requests", exact: true }).click();
  await page.screenshot({ path: info.outputPath("expanded-large-text.png") });
  expect(await page.locator("#request-activity-details").evaluate(el => el.clientHeight)).toBeGreaterThanOrEqual(140);
  await expect(page.locator("#request-activity-details").getByText("Submitting to Microsoft", { exact: true })).toBeInViewport({ ratio: 1 });
  await page.keyboard.press("Escape");
  await expect(page.getByRole("button", { name: "View requests", exact: true })).toBeFocused();
  await expect(page.getByRole("button", { name: "Activate 1 item", exact: true })).toBeInViewport({ ratio: 1 });
});

test("regression: automatic expiry closes inspected results and returns keyboard focus", async () => {
  await seedUiResult(); const page = await popup(); await page.getByRole("button", { name: "View requests", exact: true }).click();
  const parameters = page.locator(".request-activity-card summary"); await parameters.click(); await parameters.focus();
  await expect(page.getByRole("region", { name: "Requests", exact: true })).toHaveCount(0, { timeout: 13_000 });
  await expect(page.getByRole("button", { name: "Settings", exact: true })).toBeFocused();
  expect((await evidence()).operations).toHaveLength(1);
});

test("regression: active assignment clears stale approval, unlocks disable and survives reopening", async ({}, info) => {
  let page = await popup(); await submitFromUI(page, items[0].displayName); await release(true);
  const row = () => page.locator(".role-row").filter({ hasText: items[0].displayName });
  await expect(row()).toContainText("Awaiting approval");
  await worker.evaluate(async () => {
    const data = await chrome.storage.local.get("requestTestHarness");
    await chrome.storage.local.set({ requestTestHarness: { ...data.requestTestHarness, staleApproval: true, confirmedGroups: ["group-a"] } });
  });
  await page.locator(".refresh-button").click();
  await expect(row()).toContainText("PIM active");
  await expect(row()).not.toContainText("Awaiting approval");
  await expect(row().locator('input[type="checkbox"]')).toBeEnabled();
  await expect(row().locator(".remaining-activation-time")).toBeVisible();
  await page.screenshot({ path: info.outputPath("approved-group-active.png") });
  await page.close(); page = await popup();
  await page.getByRole("button", { name: "PIM Groups", exact: true }).click();
  await expect(row()).toContainText("PIM active");
  await expect(page.getByRole("region", { name: "Requests", exact: true })).toHaveCount(0, { timeout: 13_000 });
  await row().locator('input[type="checkbox"]').check();
  await page.getByRole("button", { name: /^Review (de)?activation$/ }).click();
  await expect(page.getByRole("button", { name: "Disable 1 item", exact: true })).toBeEnabled();
  expect((await evidence()).harness.writes).toHaveLength(1);
});

test("regression: background polling confirms approval from an assignment while the request endpoint lags", async () => {
  let page = await popup(); await submitFromUI(page, items[0].displayName); await release(true);
  await expect(page.locator(".role-row").filter({ hasText: items[0].displayName })).toContainText("Awaiting approval");
  await page.close();
  await worker.evaluate(async () => {
    const data = await chrome.storage.local.get("requestTestHarness");
    await chrome.storage.local.set({ requestTestHarness: { ...data.requestTestHarness, staleApproval: true, confirmedGroups: ["group-a"] } });
  });
  const settings = await context.newPage(); await settings.goto(`chrome-extension://${extensionId}/settings.html#activity`);
  const reply = await settings.evaluate(() => chrome.runtime.sendMessage({ action: "refreshTrackedRequests" }));
  expect(reply.success, reply.error).toBe(true);
  const tracked = await worker.evaluate(async () => (await chrome.storage.local.get("quickPimRequests.v1"))["quickPimRequests.v1"].requests);
  expect(tracked[0]).toMatchObject({ status: "active", targetScheduleId: "schedule-group-a" });
  await settings.close(); page = await popup();
  await page.getByRole("button", { name: "PIM Groups", exact: true }).click();
  await page.locator(".refresh-button").click();
  await expect(page.locator(".role-row").filter({ hasText: items[0].displayName })).toContainText("PIM active");
  expect((await evidence()).harness.writes).toHaveLength(1);
});

test("refreshes one approval from its row without refreshing the popup or other requests", async ({}, info) => {
  const page = await popup();
  await page.getByRole("button", { name: "PIM Groups", exact: true }).click();
  expect((await start(page, items.slice(0, 2))).success).toBe(true);
  await release(true);

  const row = page.locator(".role-row").filter({ hasText: items[0].displayName });
  const other = page.locator(".role-row").filter({ hasText: items[1].displayName });
  const check = row.getByRole("button", { name: `Refresh approval status for ${items[0].displayName}` });
  await expect(check).toBeVisible();
  await expect(other.getByRole("button", { name: /Refresh approval status/ })).toBeVisible();
  await expect.poll(async () => (await evidence()).operations[0]?.state).toBe("complete");
  await expect(page.locator(".refresh-button")).not.toHaveClass(/spinning/);
  const requestId = (await evidence()).harness.writes.find((write) => write.groupId === "group-a")?.testId;
  expect(requestId).toBeTruthy();
  await worker.evaluate(async (requestId) => {
    const { requestTestHarness: harness } = await chrome.storage.local.get("requestTestHarness");
    await chrome.storage.local.set({ requestTestHarness: {
      ...harness, staleApproval: true, approvalCheck: { requestId, hold: true, reads: [] }
    } });
  }, requestId);
  await check.focus();
  await check.press("Enter");
  await expect(check).toHaveAttribute("aria-disabled", "true");
  await expect(row.getByRole("status")).toHaveText("Checking approval…");
  await expect(other.getByRole("button", { name: /Refresh approval status/ })).toBeEnabled();
  await expect(page.locator(".refresh-button")).not.toHaveClass(/spinning/);
  await page.screenshot({ path: info.outputPath("approval-refresh-in-progress.png") });
  await worker.evaluate(async () => {
    const { requestTestHarness: harness } = await chrome.storage.local.get("requestTestHarness");
    await chrome.storage.local.set({ requestTestHarness: {
      ...harness, approvalCheck: { ...harness.approvalCheck, hold: false }, confirmedGroups: ["group-a"]
    } });
  });
  await expect(row).toContainText("PIM active");
  await expect(row.getByRole("checkbox")).toBeFocused();
  await expect(check).toHaveCount(0);
  await expect(other).toContainText("Awaiting approval");
  await expect(page.locator(".refresh-button")).not.toHaveClass(/spinning/);
  const reads = await worker.evaluate(async () => (await chrome.storage.local.get("requestTestHarness")).requestTestHarness.approvalCheck.reads);
  expect(reads).toEqual([
    `/v1.0/identityGovernance/privilegedAccess/group/assignmentScheduleRequests/${requestId}`,
    "/v1.0/identityGovernance/privilegedAccess/group/assignmentScheduleInstances?groupId eq 'group-a'"
  ]);
  expect((await evidence()).harness.writes).toHaveLength(2);
});

test("a future grant from Entra stays scheduled after reopening and reflects a portal cancellation", async ({}, info) => {
  const start = new Date(Date.now() + 180_000).toISOString();
  await worker.evaluate(async (start) => {
    const data = await chrome.storage.local.get(["requestTestHarness", "quickPimDataCache.v1"]);
    const cache = data["quickPimDataCache.v1"];
    delete cache.activeByTarget.pimGroup;
    await chrome.storage.local.set({
      "quickPimDataCache.v1": cache,
      requestTestHarness: {
        ...data.requestTestHarness, portalApprovalStatus: "Granted", portalStart: start,
        approvalCheck: { requestId: "portal-0", reads: [] }
      }
    });
  }, start);
  let page = await popup();
  await expect(page).toHaveTitle("QuickPIM++");
  await expect(page).toHaveURL(`chrome-extension://${extensionId}/popup.html`);
  await page.getByRole("button", { name: "PIM Groups", exact: true }).click();
  const row = () => page.locator(".role-row").filter({ hasText: items[0].displayName });
  await expect(row().locator(".status-badge")).toHaveText("Scheduled");
  await expect(row().locator(".scheduled-start-time")).toHaveText(`Starts ${formatLocalDateTime(start)}`);
  await expect(row().locator(".scheduled-countdown")).toHaveText(/in \d+m \d+s/);
  await expect(row().getByRole("checkbox")).toHaveCount(0);
  await expect(page.locator(".refresh-button")).not.toHaveClass(/spinning/);
  await expect(page.locator("vite-error-overlay")).toHaveCount(0);
  const reminder = page.getByRole("button", { name: "Do not remind me", exact: true });
  if (await reminder.isVisible()) await reminder.click();
  await page.close();
  page = await popup();
  await page.getByRole("button", { name: "PIM Groups", exact: true }).click();
  await expect(row().locator(".scheduled-start-time")).toHaveAttribute("datetime", start);
  await expect(row().locator(".scheduled-start-time")).toBeInViewport({ ratio: 1 });
  await expect(page.locator(".role-row").filter({ hasText: items[1].displayName })).toContainText("Awaiting approval");
  await page.screenshot({ path: info.outputPath("scheduled-start.png") });
  const check = row().getByRole("button", { name: /Refresh activation status/ });
  await check.click();
  await expect(check).not.toHaveAttribute("aria-disabled", "true");
  await expect(row().locator(".status-badge")).toHaveText("Scheduled");
  const reads = await worker.evaluate(async () => {
    const { requestTestHarness: harness } = await chrome.storage.local.get("requestTestHarness");
    await chrome.storage.local.set({ requestTestHarness: { ...harness, portalApprovalStatus: "Canceled" } });
    return harness.approvalCheck.reads;
  });
  expect(reads).toEqual(["/v1.0/identityGovernance/privilegedAccess/group/assignmentScheduleRequests/portal-0"]);
  await check.click();
  await expect(row().getByRole("checkbox")).toBeEnabled();
  await expect(row().locator(".scheduled-start-time")).toHaveCount(0);
  await expect(page.locator(".role-row").filter({ hasText: items[1].displayName })).toContainText("Awaiting approval");
  expect((await evidence()).harness.writes).toEqual([]);
});

test("a future Entra grant only marks its own administrative unit and respects the countdown setting", async () => {
  const start = new Date(Date.now() + 86400_000).toISOString();
  await worker.evaluate(async (start) => {
    const data = await chrome.storage.local.get(["requestTestHarness", "quickPimDataCache.v1", "quickPimSettings.v1"]);
    const cache = data["quickPimDataCache.v1"];
    const settings = data["quickPimSettings.v1"];
    const role = cache.eligibleByTarget.directoryRole.items[0];
    delete cache.eligibleByTarget.directoryRole;
    delete cache.activeByTarget.directoryRole;
    await chrome.storage.local.set({
      "quickPimDataCache.v1": cache,
      "quickPimSettings.v1": { ...settings, preferences: {
        ...settings.preferences, darkMode: true, showRemainingActivationTime: false
      } },
      requestTestHarness: { ...data.requestTestHarness, directoryGrant: {
        ...role, id: "future-directory", action: "selfActivate", status: "Granted",
        createdDateTime: new Date().toISOString(), roleName: role.displayName, directoryScopeDisplayName: role.scopeLabel,
        scheduleInfo: { startDateTime: start, expiration: { duration: "PT2H" } }
      } }
    });
  }, start);
  const page = await popup();
  await page.getByRole("button", { name: "Entra Roles", exact: true }).click();
  const row = page.locator(".role-row").filter({ hasText: "Restricted unit A" });
  await expect(row.locator(".status-badge")).toHaveText("Scheduled");
  await expect(row.locator(".scheduled-start-time")).toHaveText(`Starts ${formatLocalDateTime(start)}`);
  await expect(row.locator(".scheduled-countdown")).toHaveCount(0);
  await expect(row.getByRole("checkbox")).toHaveCount(0);
  await expect(page.locator(".role-row").filter({ hasText: "Tenant" }).getByRole("checkbox")).toBeEnabled();
  expect((await evidence()).harness.writes).toEqual([]);
});

test("reopening after a scheduled start rechecks fresh cached data before enabling Disable", async () => {
  await worker.evaluate(async () => {
    const data = await chrome.storage.local.get(["requestTestHarness", "quickPimDataCache.v1"]);
    const cache = data["quickPimDataCache.v1"];
    const start = new Date(Date.now() - 10_000).toISOString();
    const end = new Date(Date.now() + 3600_000).toISOString();
    const item = data.requestTestHarness.items[0];
    cache.activeByTarget.pimGroup.fetchedAt = Date.now() - 180_000;
    cache.activeByTarget.pimGroup.items = [{ ...item, status: "scheduled", activeFrom: start, activeUntil: end, pendingApprovalRequestId: "portal-0" }];
    await chrome.storage.local.set({
      "quickPimDataCache.v1": cache,
      requestTestHarness: {
        ...data.requestTestHarness, portalApprovalStatus: "Granted", portalStart: start,
        extensionSource: { ...item, itemType: "pimGroup", activeFrom: start, activeUntil: end }
      }
    });
  });
  const page = await popup();
  await page.getByRole("button", { name: "PIM Groups", exact: true }).click();
  const row = page.locator(".role-row").filter({ hasText: items[0].displayName });
  await expect(row.locator(".status-badge")).toHaveText("PIM active");
  await expect(row.getByRole("checkbox")).toBeEnabled();
  await expect(row.locator(".scheduled-countdown")).toHaveCount(0);
  expect((await evidence()).harness.writes).toEqual([]);
});

test("a delayed assignment stays non-actionable until a scoped check confirms access", async () => {
  await worker.evaluate(async () => {
    const data = await chrome.storage.local.get(["requestTestHarness", "quickPimDataCache.v1"]);
    const cache = data["quickPimDataCache.v1"];
    delete cache.activeByTarget.pimGroup;
    await chrome.storage.local.set({
      "quickPimDataCache.v1": cache,
      requestTestHarness: {
        ...data.requestTestHarness, portalApprovalStatus: "Granted", portalStart: new Date(Date.now() - 3_000).toISOString()
      }
    });
  });
  const page = await popup();
  await page.getByRole("button", { name: "PIM Groups", exact: true }).click();
  const row = page.locator(".role-row").filter({ hasText: items[0].displayName });
  await expect(row.locator(".status-badge")).toHaveText("Confirming activation");
  await expect(row.getByRole("checkbox")).toHaveCount(0);
  await expect(row.locator(".scheduled-countdown")).toHaveCount(0);
  const check = row.getByRole("button", { name: /Refresh activation status/ });
  await check.click();
  await expect(check).not.toHaveAttribute("aria-disabled", "true");
  await expect(row.locator(".status-badge")).toHaveText("Confirming activation");
  await worker.evaluate(async () => {
    const { requestTestHarness: harness } = await chrome.storage.local.get("requestTestHarness");
    await chrome.storage.local.set({ requestTestHarness: {
      ...harness, extensionSource: { ...harness.items[0], itemType: "pimGroup", activeFrom: harness.portalStart,
        activeUntil: new Date(Date.now() + 3600_000).toISOString() }
    } });
  });
  await check.click();
  await expect(row.locator(".status-badge")).toHaveText("PIM active");
  await expect(row.getByRole("checkbox")).toBeEnabled();
  await expect(page.locator(".refresh-button")).not.toHaveClass(/spinning/);
  expect((await evidence()).harness.writes).toEqual([]);
});

test("approval becomes scheduled and only becomes active when the matching instance starts", async () => {
  const page = await popup();
  await page.getByRole("button", { name: "PIM Groups", exact: true }).click();
  await worker.evaluate(async () => {
    const { requestTestHarness: harness } = await chrome.storage.local.get("requestTestHarness");
    await chrome.storage.local.set({ requestTestHarness: { ...harness, portalApprovalStatus: "PendingApproval" } });
  });
  await page.locator(".refresh-button").click();
  const row = page.locator(".role-row").filter({ hasText: items[0].displayName });
  await expect(row).toContainText("Awaiting approval");
  await expect(page.locator(".refresh-button")).not.toHaveClass(/spinning/);
  await worker.evaluate(async () => {
    const { requestTestHarness: harness } = await chrome.storage.local.get("requestTestHarness");
    const start = Date.now() + 3_000;
    await chrome.storage.local.set({ requestTestHarness: {
      ...harness, portalApprovalStatus: "Granted", portalStart: new Date(start).toISOString(),
      extensionSource: { ...harness.items[0], itemType: "pimGroup", activeFrom: new Date(start).toISOString(),
        activeUntil: new Date(start + 8 * 3600_000).toISOString() }
    } });
  });
  await row.getByRole("button", { name: /Refresh approval status/ }).click();
  await expect(row.locator(".status-badge")).toHaveText("Scheduled");
  await expect(row.getByRole("checkbox")).toHaveCount(0);
  await page.locator(".refresh-button").click();
  await expect(page.locator(".refresh-button")).not.toHaveClass(/spinning/);
  await expect(row.getByRole("button", { name: /Refresh activation status/ })).toBeVisible();
  await expect(row.locator(".status-badge")).toHaveText("PIM active", { timeout: 8_000 });
  await expect(row.getByRole("checkbox")).toBeEnabled();
  await expect(row.locator(".scheduled-start-time")).toHaveCount(0);
  await expect(row.locator(".remaining-activation-time")).toBeVisible();
  expect((await evidence()).harness.writes).toEqual([]);
});

test("checks and retries a portal-discovered approval without removing another pending row", async () => {
  const page = await popup();
  await page.getByRole("button", { name: "PIM Groups", exact: true }).click();
  await worker.evaluate(async () => {
    const { requestTestHarness: harness } = await chrome.storage.local.get("requestTestHarness");
    await chrome.storage.local.set({ requestTestHarness: { ...harness, portalApprovalStatus: "PendingApproval", approvalCheck: { requestId: "portal-0", fail: true, reads: [] } } });
  });
  await page.locator(".refresh-button").click();
  const row = page.locator(".role-row").filter({ hasText: items[0].displayName });
  const other = page.locator(".role-row").filter({ hasText: items[1].displayName });
  const check = row.getByRole("button", { name: /Refresh approval status/ });
  await expect(check).toBeVisible();
  await expect(other.getByRole("button", { name: /Refresh approval status/ })).toBeVisible();
  await check.click();
  await expect(row.getByRole("status")).toContainText("Approval endpoint temporarily unavailable");
  await expect(check).toBeEnabled();
  await worker.evaluate(async () => {
    const { requestTestHarness: harness } = await chrome.storage.local.get("requestTestHarness");
    await chrome.storage.local.set({ requestTestHarness: { ...harness, approvalCheck: { ...harness.approvalCheck, fail: false } } });
  });
  await check.click();
  await expect(row.getByRole("status")).toContainText("Still awaiting approval");
  await expect(check).toBeEnabled();
  await worker.evaluate(async () => {
    const { requestTestHarness: harness } = await chrome.storage.local.get("requestTestHarness");
    await chrome.storage.local.set({ requestTestHarness: { ...harness, portalApprovalStatus: "Denied", approvalCheck: { ...harness.approvalCheck, fail: false } } });
  });
  await check.click();
  await expect(row.getByRole("status")).toContainText("Denied");
  await expect(row.getByRole("checkbox")).toBeEnabled();
  await expect(check).toHaveCount(0);
  await expect(other).toContainText("Awaiting approval");
  expect((await evidence()).harness.writes).toHaveLength(0);
});

for (const [type, itemIndex] of [["directoryRole", 2], ["azureRole", 3]] as const) {
  test(`refreshes the approval on a ${type} row without loading other role sources`, async () => {
    const item = items[itemIndex];
    const now = Date.now();
    const pending = createTrackedPimRequest({
      item, tenantId: tenant, action: "activate", requestId: "approval-test",
      payload: { status: "PendingApproval" }, requestedAt: new Date(now - 60_000).toISOString(), now
    })!;
    await worker.evaluate(async (pending) => {
      const { requestTestHarness: harness } = await chrome.storage.local.get("requestTestHarness");
      await chrome.storage.local.set({
        "quickPimRequests.v1": { version: 1, requests: [pending] },
        requestTestHarness: { ...harness, approvalReadFailure: pending.itemType,
          extensionSource: { ...pending, activeFrom: new Date(Date.now() - 15_000).toISOString(), activeUntil: new Date(Date.now() + 3600_000).toISOString() }
        }
      });
    }, pending);
    const page = await popup();
    await page.getByRole("button", { name: type === "directoryRole" ? "Entra Roles" : "Azure Roles", exact: true }).click();
    const row = page.locator(".role-row").filter({ hasText: item.displayName });
    const check = row.getByRole("button", { name: /Refresh approval status/ });
    await expect(check).toBeVisible();
    await worker.evaluate(async () => {
      const { requestTestHarness: harness } = await chrome.storage.local.get("requestTestHarness");
      await chrome.storage.local.set({ requestTestHarness: { ...harness, approvalCheck: { requestId: "approval-test", reads: [] } } });
    });
    await check.click();
    await expect(row).toContainText("PIM active");
    const reads = await worker.evaluate(async () => (await chrome.storage.local.get("requestTestHarness")).requestTestHarness.approvalCheck.reads);
    // A transient 503 from the directory request read permits one bounded GET retry.
    expect(reads).toHaveLength(type === "directoryRole" ? 3 : 2);
    expect(reads[0]).toMatch(/\/roleAssignmentScheduleRequests\/approval-test$/);
    if (type === "directoryRole") expect(reads[1]).toBe(reads[0]);
    expect(reads.at(-1)).toMatch(type === "directoryRole"
      ? /roleAssignmentScheduleInstances\?.*directoryScopeId eq '\/administrativeUnits\/unit-a'/
      : /^\/subscriptions\/sub-a\/providers\/Microsoft\.Authorization\/roleAssignmentScheduleInstances\?asTarget\(\)$/);
    expect((await evidence()).harness.writes).toHaveLength(0);
  });

  test(`background confirms a ${type} approval when another Microsoft read fails`, async () => {
    const item = items[itemIndex];
    const now = Date.now();
    const pending = createTrackedPimRequest({
      item, tenantId: tenant, action: "activate", requestId: "approval-test",
      payload: { status: "PendingApproval" }, requestedAt: new Date(now - 60_000).toISOString(), now
    })!;
    await worker.evaluate(async ({ pending, type, now }) => {
      const { requestTestHarness: harness } = await chrome.storage.local.get("requestTestHarness");
      await chrome.storage.local.set({
        "quickPimRequests.v1": { version: 1, requests: [pending] },
        requestTestHarness: { ...harness, approvalReadFailure: type, extensionSource: {
          ...pending, activeFrom: new Date(now - 15_000).toISOString(), activeUntil: new Date(now + 3600_000).toISOString()
        } }
      });
    }, { pending, type, now });
    const settings = await context.newPage();
    await settings.goto(`chrome-extension://${extensionId}/settings.html#activity`);
  await settings.getByText("Background operations and disable retries", { exact: true }).click();
    const reply = await settings.evaluate(() => chrome.runtime.sendMessage({ action: "refreshTrackedRequests" }));
    expect(reply.success, reply.error).toBe(true);
    const tracked = await worker.evaluate(async () => (await chrome.storage.local.get("quickPimRequests.v1"))["quickPimRequests.v1"].requests);
    expect(tracked[0]).toMatchObject({ status: "active", targetScheduleId: "source-schedule" });
    expect((await evidence()).harness.writes).toHaveLength(0);
  });
}

test("regression: awaiting approval stays visible without endlessly spinning", async () => {
  const page = await popup(); await submitFromUI(page, items[0].displayName); await release(true);
  await expect(page.locator(".role-row").filter({ hasText: items[0].displayName })).toContainText("Awaiting approval");
  await expect(page.locator(".refresh-button")).not.toHaveClass(/spinning/);
  await page.getByRole("button", { name: "View requests", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Request details", exact: true }); await expect(dialog).toContainText("Awaiting approval");
  await expect(dialog.getByRole("progressbar")).toHaveCount(0);
  for (let index = 0; index < 8; index++) { await page.keyboard.press("Tab"); expect(await page.evaluate(() => document.activeElement === document.body || Boolean(document.activeElement?.closest("dialog")))).toBe(true); }
  await page.keyboard.press("Escape"); await expect(page.getByRole("button", { name: "View requests", exact: true })).toBeFocused();
});

test("regression: finishing one request does not stop another request spinner or show a success check", async () => {
  const page = await popup(); await start(page, items.slice(0, 2));
  await expect.poll(async () => (await evidence()).harness.writes.length).toBe(2);
  await worker.evaluate(async () => { const data = await chrome.storage.local.get("requestTestHarness"); await chrome.storage.local.set({ requestTestHarness: { ...data.requestTestHarness, hold: false, holdGroup: "group-b", confirmedGroups: ["group-a"] } }); });
  await expect(page.getByRole("region", { name: "Requests", exact: true })).toContainText("request in progress");
  await expect.poll(async () => (await evidence()).operations[0].items?.filter(item => item.requestId === "request-1").length).toBe(1);
  await expect(page.locator(".refresh-button")).toHaveClass(/spinning/);
  await expect(page.locator(".refresh-success-indicator")).toHaveCount(0);
  await worker.evaluate(async () => { const data = await chrome.storage.local.get("requestTestHarness"); await chrome.storage.local.set({ requestTestHarness: { ...data.requestTestHarness, holdGroup: undefined, confirmedGroups: ["group-a", "group-b"] } }); });
  await expect.poll(async () => (await evidence()).operations[0].state).toBe("complete");
  await expect(page.locator(".refresh-button")).not.toHaveClass(/spinning/);
  expect((await evidence()).harness.writes).toHaveLength(2);
});

test("source tabs, sorting and both filters fit the popup and keep the selection across sources", async () => {
  const page = await popup();
  const sources = page.getByRole("group", { name: "Filter by source" });
  await expect(sources.getByRole("button")).toHaveCount(5);
  await expect(sources.getByRole("button", { name: "Bundles" })).toBeInViewport({ ratio: 1 });
  await expect(page.locator(".access-count")).toHaveText("4 eligible items");
  await expect(page.locator(".role-row").first().locator(".favorite-button")).toHaveCSS("opacity", "1");
  await page.locator(".sort-menu > summary").click();
  await page.getByRole("menuitemradio", { name: "Activation count" }).click();
  for (const selector of [".source-tabs", ".access-filters", ".access-list"]) {
    expect(await page.locator(selector).evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  }
  await sources.getByRole("button", { name: "PIM Groups" }).click();
  await expect(page.locator(".access-count")).toHaveText("2 items shown");
  await page.getByRole("checkbox", { name: /Select Application Support/ }).check();
  await sources.getByRole("button", { name: "Entra Roles" }).click();
  await expect(page.locator(".role-row")).toHaveCount(1);
  await page.getByRole("checkbox", { name: /Select Groups Administrator/ }).check();
  await sources.getByRole("button", { name: "All sources" }).click();
  await expect(page.locator(".role-row.selected")).toHaveCount(2);
  await expect(page.locator(".selection-footer")).toBeInViewport({ ratio: 1 });
  expect((await evidence()).harness.writes).toHaveLength(0);
});

test("review: only the two groups with confirmed approval show badges in a six-item selection", async () => {
  items[1] = { ...items[1], type: "pimGroup", id: "pimGroup:group-b:member", groupId: "group-b",
    accessId: "member", scopeLabel: "Member", displayName: "Device Support", sourceName: "Device Support" };
  items[2] = { ...items[2], type: "directoryRole", id: "directoryRole:role-a:/", roleDefinitionId: "role-a",
    directoryScopeId: "/", displayName: "Application Administrator", sourceName: "Application Administrator", scopeLabel: "Tenant" };
  items.push(
    { ...items[2], type: "directoryRole", id: "directoryRole:role-b:/", roleDefinitionId: "role-b", directoryScopeId: "/",
      displayName: "Authentication Administrator", sourceName: "Authentication Administrator", scopeLabel: "Tenant" },
    { ...items[3], type: "azureRole", id: "azureRole:role-a:/subscriptions/sub-b", scope: "/subscriptions/sub-b",
      roleDefinitionId: "/subscriptions/sub-b/providers/Microsoft.Authorization/roleDefinitions/role-a", scopeLabel: "Subscription B" }
  );
  await worker.evaluate(async () => {
    const { requestTestHarness } = await chrome.storage.local.get("requestTestHarness");
    await chrome.storage.local.set({ requestTestHarness: { ...requestTestHarness, reviewPolicies: true } });
  });
  const initial = await popup();
  const response = await initial.evaluate((items) => chrome.runtime.sendMessage({ action: "enrichActivationPolicies", items }), items);
  expect(response.success, response.error).toBe(true);
  await initial.close();
  items = response.data;
  for (const item of items) {
    expect(item.activationRequirements?.isApprovalRequired).toBe(item.type === "pimGroup");
  }
  await seed();
  const page = await popup();
  for (const item of items) {
    await page.locator(".role-row").filter({ hasText: item.displayName }).filter({ hasText: item.scopeLabel })
      .getByRole("checkbox").check();
  }
  await page.getByRole("button", { name: "Review activation" }).click();
  const rows = page.locator(".review-target");
  await expect(rows).toHaveCount(6);
  await expect(rows.first()).toBeInViewport({ ratio: 1 });
  await expect(rows.last()).toBeInViewport({ ratio: 1 });
  for (const item of items) {
    const row = rows.filter({ hasText: item.displayName }).filter({ hasText: item.scopeLabel });
    await expect(row).toHaveCount(1);
    const badge = row.getByText("Approval required", { exact: true });
    if (item.type === "pimGroup") await expect(badge).toBeVisible();
    else await expect(badge).toHaveCount(0);
  }
  expect((await evidence()).harness.writes).toEqual([]);
});

test("review: six long selections leave the justification and a recent reason in view", async () => {
  for (const suffix of ["operations", "archive"]) {
    const resource = `rg-production-identity-monitoring-west-europe-${suffix}`;
    const scope = `/subscriptions/sub-a/resourceGroups/${resource}`;
    items.push({ ...items[3], type: "azureRole", id: `azureRole:role-a:${scope}`, scope,
      roleDefinitionId: "/subscriptions/sub-a/providers/Microsoft.Authorization/roleDefinitions/role-a",
      scopeLabel: `Production Security Services / ${resource}` });
  }
  for (const item of items.filter(item => item.type === "pimGroup")) {
    item.sourceName = item.displayName = `Corporate_Identity_Management_Production_Administrators_${item.groupId}`;
    item.activationRequirements = { justification: true, isApprovalRequired: true };
  }
  await seed();
  await worker.evaluate(async reason => {
    const key = "quickPimSettings.v1";
    const settings = (await chrome.storage.local.get(key))[key];
    await chrome.storage.local.set({ [key]: { ...settings, recentJustifications: [reason, "Review security settings"] } });
  }, reason);
  const page = await popup();
  for (const item of items) {
    await page.locator(".role-row").filter({ hasText: item.displayName }).filter({ hasText: item.scopeLabel })
      .getByRole("checkbox").check();
  }
  await page.getByRole("button", { name: "Review activation" }).click();
  const field = page.locator(".justification-textarea");
  const recent = page.getByRole("tabpanel", { name: "Justification history" }).getByRole("button", { name: reason });
  const activate = page.getByRole("button", { name: "Activate 6 items" });
  // Assert before clicking or scrolling so automatic browser scrolling cannot hide a layout regression.
  await expect(field).toBeInViewport({ ratio: 1 });
  await expect(recent).toBeInViewport({ ratio: 1 });
  await expect(activate).toBeInViewport({ ratio: 1 });
  const form = page.locator(".activation-review-scroll");
  expect(await form.evaluate(el => el.scrollHeight - el.clientHeight)).toBeLessThanOrEqual(1);
  await recent.click();
  await expect(field).toHaveValue(reason);
  await expect(activate).toBeEnabled();
  const rows = page.locator(".review-target");
  await expect(rows).toHaveCount(6);
  await expect(rows.getByText("Approval required", { exact: true })).toHaveCount(2);
  for (const item of items) {
    const row = rows.filter({ hasText: item.displayName }).filter({ hasText: item.scopeLabel });
    await row.scrollIntoViewIfNeeded();
    await expect(row.getByRole("button", { name: /^Remove / })).toBeInViewport({ ratio: 1 });
    expect(await row.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  }
  await expect(page.getByRole("heading", { name: "Selected access (6)" })).toBeInViewport({ ratio: 1 });
  expect(await form.evaluate(el => el.scrollTop)).toBe(0);
  await rows.last().getByRole("button", { name: /^Remove / }).click();
  await expect(page.getByRole("button", { name: "Activate 5 items" })).toBeInViewport({ ratio: 1 });
  await expect(field).toHaveValue(reason);
  expect((await evidence()).harness.writes).toEqual([]);
});

test("a processing row does not borrow a scheduled request ID for approval", async () => {
  const now = Date.now();
  const scheduled = createTrackedPimRequest({
    item: items[0], tenantId: tenant, action: "activate", requestId: "future-activation",
    payload: { status: "Granted", scheduleInfo: {
      startDateTime: new Date(now + 600_000).toISOString(), expiration: { type: "afterDuration", duration: "PT1H" }
    } },
    requestedAt: new Date(now).toISOString(), now
  })!;
  expect(scheduled.status).toBe("scheduled");
  await worker.evaluate(async (scheduled) => {
    const cache = (await chrome.storage.local.get("quickPimDataCache.v1"))["quickPimDataCache.v1"];
    cache.activeByTarget.pimGroup.items = [{ ...cache.eligibleByTarget.pimGroup.items[0], status: "pendingApproval" }];
    await chrome.storage.local.set({
      "quickPimDataCache.v1": cache,
      "quickPimRequests.v1": { version: 1, requests: [scheduled] }
    });
  }, scheduled);
  const page = await popup();
  const row = page.locator(".role-row").filter({ hasText: items[0].displayName });
  await expect(row).toContainText("Request pending");
  await expect(row.getByRole("checkbox")).toHaveCount(0);
  await expect(row.getByRole("button", { name: /Refresh approval/ })).toHaveCount(0);
  expect((await evidence()).harness.writes).toEqual([]);
});

test("review: a legacy cached approval flag alone does not confirm approval", async () => {
  const legacyRequirements = { approval: true, justification: true, maxDurationHours: 1 };
  items[0].activationRequirements = legacyRequirements;
  await seed();
  const page = await popup();
  await page.getByRole("checkbox", { name: /Select Application Support/ }).check();
  await page.getByRole("button", { name: "Review activation" }).click();
  const row = page.locator(".review-target");
  await expect(row).toContainText("Application Support");
  await expect(row.getByText("Approval required", { exact: true })).toHaveCount(0);
  await expect(page.locator(".justification-textarea")).toBeVisible();
  await expect(page.locator(".duration-choices [aria-pressed=true]")).toHaveText("1 hour");
  expect((await evidence()).harness.writes).toEqual([]);
});

test("workspace reviews the original names and exact scopes across sources and restores the draft", async () => {
  await worker.evaluate(async () => {
    const data = await chrome.storage.local.get(["quickPimDataCache.v1", "quickPimSettings.v1"]);
    const cache = data["quickPimDataCache.v1"];
    const settings = data["quickPimSettings.v1"];
    const role = cache.eligibleByTarget.directoryRole.items[0];
    const group = cache.eligibleByTarget.pimGroup.items[0];
    group.activationRequirements = { justification: true, ticket: true, maxDurationHours: 1 };
    cache.eligibleByTarget.directoryRole.items.push({
      ...role, id: "directoryRole:role-a:/", directoryScopeId: "/", scopeLabel: "Entire tenant"
    });
    await chrome.storage.local.set({
      "quickPimSettings.v1": { ...settings, aliasesByItemId: { [group.id]: "On-call team" } },
      "quickPimDataCache.v1": cache
    });
  });
  let page = await popup();
  await expect(page.getByRole("button", { name: "All sources" })).toHaveAttribute("aria-pressed", "true");
  for (const [type, icon] of [["directoryRole", "shield-user"], ["pimGroup", "users-round"], ["azureRole", "cloud"]]) {
    const symbol = page.locator(`.role-meta .access-icon-${type}`).first();
    await expect(symbol).toBeVisible();
    await expect(symbol).toHaveAttribute("aria-hidden", "true");
    const mask = await symbol.evaluate((el) => getComputedStyle(el, "::before").maskImage);
    expect(mask).toContain(`/img/lucide/${icon}.svg`);
    await symbol.evaluate(async (_, url) => {
      const image = new Image();
      image.src = url;
      await image.decode();
    }, `/img/lucide/${icon}.svg`);
  }
  const search = page.getByLabel("Filter roles");
  await search.fill("/administrativeUnits/unit-a");
  await expect(page.locator(".role-row")).toHaveCount(1);
  await page.getByRole("checkbox", { name: /Groups Administrator, Entra, Restricted unit A/ }).check();
  await search.fill("Application Support");
  await page.getByRole("checkbox", { name: /On-call team/ }).check();
  await page.getByRole("button", { name: "Review activation" }).click();
  await expect(page.locator(".review-target")).toHaveCount(2);
  await expect(page.locator(".review-target .access-icon-directoryRole")).toBeVisible();
  await expect(page.locator(".review-target .access-icon-pimGroup")).toBeVisible();
  await expect(page.getByText("Application Support", { exact: true })).toBeVisible();
  await expect(page.getByText("Entra · Restricted unit A", { exact: true })).toBeVisible();
  await expect(page.getByText("Entire tenant")).toHaveCount(0);
  await expect(page.locator(".duration-choices [aria-pressed=true]")).toHaveText("1 hour");
  await expect(page.locator("#activation-duration option[value='2']")).toHaveCount(0);
  await page.locator(".justification-textarea").fill(reason);
  await page.getByLabel("Ticket system").fill("Test support");
  await page.getByLabel("Ticket number").fill("INC-42");
  await expect.poll(async () => (await evidence()).draft?.ticketNumber).toBe("INC-42");
  await page.close();
  page = await popup();
  await expect(page.getByLabel("Ticket number")).toHaveValue("INC-42");
  await expect(page.locator(".justification-textarea")).toHaveValue(reason);
  await page.getByRole("button", { name: /Remove Groups Administrator/ }).click();
  await page.getByRole("button", { name: /Remove On-call/ }).click();
  await expect(page.getByLabel("Filter roles")).toHaveValue("Application Support");
  await expect.poll(async () => (await evidence()).draft).toMatchObject({
    selectedIds: [], justification: "", ticketNumber: "", ticketSystem: "", isActivationReviewOpen: false
  });
  await page.getByRole("checkbox", { name: /On-call team/ }).check();
  await page.getByRole("button", { name: "Review activation" }).click();
  await expect(page.getByLabel("Ticket number")).toHaveValue("");
  await expect(page.locator(".justification-textarea")).toHaveValue("");
  expect((await evidence()).harness.writes).toEqual([]);
});

test("workspace keeps pending and active access distinct and names skipped bundle targets", async () => {
  await worker.evaluate(async () => {
    const data = await chrome.storage.local.get(["quickPimDataCache.v1","quickPimSettings.v1"]);
    const cache = data["quickPimDataCache.v1"];
    const settings = data["quickPimSettings.v1"];
    const [group, other] = cache.eligibleByTarget.pimGroup.items;
    const active = cache.eligibleByTarget.azureRole.items[0];
    const scheduled = cache.eligibleByTarget.directoryRole.items[0];
    const now = Date.now();
    cache.activeByTarget.pimGroup.items = [{ ...group, status: "pendingApproval", pendingApprovalRequestId: "test-approval" }];
    cache.activeByTarget.directoryRole.items = [{ ...scheduled, status: "scheduled", pendingApprovalRequestId: "test-start",
      activeFrom: new Date(now + 600_000).toISOString(), activeUntil: new Date(now + 3600_000).toISOString() }];
    cache.activeByTarget.azureRole.items = [{ ...active, status: "active", activeAssignmentType: "activated",
      activeFrom: new Date(now - 600_000).toISOString(), activeUntil: new Date(now + 3600_000).toISOString(),
      assignmentScheduleId: "test-schedule", assignmentScheduleInstanceId: "test-instance" }];
    settings.bundles[0].itemIds = [group.id, scheduled.id, active.id, other.id];
    await chrome.storage.local.set({ "quickPimSettings.v1": settings, "quickPimDataCache.v1": cache });
  });
  const page = await popup();
  const pending = page.getByRole("checkbox", { name: /^Pending/ });
  await expect(page.locator(".pending-count")).toHaveText("2");
  await pending.check();
  await expect(page.locator(".role-row")).toHaveCount(2);
  await expect(page.locator(".role-row input")).toHaveCount(0);
  await page.getByRole("checkbox", { name: "Active", exact: true }).check();
  await expect(page.locator(".role-row")).toHaveCount(3);
  await pending.uncheck();
  await expect(page.locator(".role-row")).toHaveCount(1);
  await expect(page.locator(".role-row")).toContainText("Contributor");
  await page.getByRole("button", { name: "Bundles", exact: true }).click();
  await expect(page.locator(".bundle-target").filter({ hasText: "Application Support" })).toContainText("Skip · Awaiting approval");
  await expect(page.locator(".bundle-target").filter({ hasText: "Groups Administrator" })).toContainText("Skip · Scheduled");
  await expect(page.locator(".bundle-target").filter({ hasText: "Contributor" })).toContainText("Skip · Already active");
  await expect(page.getByRole("button", { name: "Activate now" })).toHaveCount(0);
  await page.getByRole("button", { name: "Review 1 ready" }).click();
  await expect(page.locator(".review-target")).toHaveCount(1);
  await expect(page.locator(".review-target")).toContainText("Deployment Owners");
  expect((await evidence()).harness.writes).toEqual([]);
});

test("workspace direct bundle submission leaves another draft intact and asks before replacement", async () => {
  await worker.evaluate(async () => {
    const key = "quickPimDataCache.v1";
    const cache = (await chrome.storage.local.get(key))[key];
    cache.eligibleByTarget.directoryRole.items[0].activationRequirements.justification = true;
    await chrome.storage.local.set({ [key]: cache });
  });
  let page = await popup();
  await page.getByRole("checkbox", { name: /Groups Administrator/ }).check();
  await page.getByRole("button", { name: "Review activation" }).click();
  await page.locator(".justification-textarea").fill(reason);
  await page.getByRole("button", { name: "Back to role selection" }).click();
  await page.getByRole("button", { name: "Bundles", exact: true }).click();
  await page.getByRole("button", { name: "Review bundle" }).click();
  await expect(page.getByRole("button", { name: "Replace draft and review" })).toBeVisible();
  await page.getByRole("button", { name: "Keep draft" }).click();
  await page.getByRole("button", { name: "Activate now" }).click();
  await expect.poll(async () => (await evidence()).harness.writes.length).toBe(2);
  await page.close();
  page = await popup();
  await page.getByRole("button", { name: "Back to access" }).click();
  await page.getByRole("button", { name: "Review activation" }).click();
  await expect(page.locator(".review-target")).toHaveCount(1);
  await expect(page.locator(".review-target")).toContainText("Groups Administrator");
  await expect(page.locator(".justification-textarea")).toHaveValue(reason);
  expect((await evidence()).operations[0].justification).not.toBe(reason);
  await release();
});

function installOfflineMicrosoft() {
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
  let serial = Promise.resolve();
  globalThis.fetch = async (input, init) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    const body = init?.body ? JSON.parse(String(init.body)) : {};
    const write = ["POST", "PUT"].includes(init?.method || "") && /(?:assignmentScheduleRequests|roleAssignmentScheduleRequests)/i.test(url.pathname);
    if (write) {
      if (body.isValidationOnly) return json({ status: "Validated" });
      let id = "";
      serial = serial.then(async () => {
        const { requestTestHarness: harness } = await chrome.storage.local.get("requestTestHarness");
        if (!harness) throw new Error("Offline test has no request configuration");
        id = `request-${harness.writes.length + 1}`;
        harness.writes.push({ ...body, testId: id, endpoint: url.pathname });
        await chrome.storage.local.set({ requestTestHarness: harness });
      }); await serial;
      let harness = (await chrome.storage.local.get("requestTestHarness")).requestTestHarness;
      while (harness.hold || (harness.holdGroup && harness.holdGroup === body.groupId)) { await new Promise((resolve) => setTimeout(resolve, 25)); harness = (await chrome.storage.local.get("requestTestHarness")).requestTestHarness; }
      if (harness.failGroup && body.groupId === harness.failGroup) return json({ error: { code: "Denied", message: "The test policy denied this request." } }, 403);
      const status = body.action === "selfDeactivate" ? "Revoked" : harness.approval ? "PendingApproval" : "Provisioned";
      return json({ id, ...body, status, ...(body.properties ? { properties: { ...body.properties, status } } : {}) }, 201);
    }
    if (["graph.microsoft.com", "management.azure.com"].includes(url.hostname)) {
      let harness = (await chrome.storage.local.get("requestTestHarness")).requestTestHarness;
      if (harness?.reviewPolicies && url.pathname.endsWith("/roleManagementPolicyAssignments")) {
        // Self-activation can retain a configured mode and stages even when approval is disabled.
        const rule = (isApprovalRequired: boolean) => ({
          id: "Approval_EndUser_Assignment", target: { caller: "EndUser", level: "Assignment" },
          setting: { isApprovalRequired, approvalMode: "SingleStage", approvalStages: [{}] }
        });
        if (url.hostname === "management.azure.com") {
          return json({ value: [{ properties: { roleDefinitionId: "role-a", effectiveRules: [rule(false)] } }] });
        }
        const group = url.searchParams.get("$filter")?.includes("scopeType eq 'Group'");
        return json({ value: (group ? ["member", "owner"] : ["role-a", "role-b"]).map((roleDefinitionId) => ({
          roleDefinitionId, policy: { rules: [rule(roleDefinitionId === "member")] }
        })) });
      }
      const policy = harness?.recoveryPolicy;
      if (policy && url.pathname === "/beta/policies/roleManagementPolicyAssignments"
        && url.searchParams.get("$filter") === `scopeId eq '${policy.groupId}' and scopeType eq 'Group'`) {
        return json({ value: [{ id: `policy-${policy.accessId}`, roleDefinitionId: policy.accessId, policy: { rules: [
          { id: "Expiration_EndUser_Assignment", maximumDuration: policy.maximumDuration }
        ] } }] });
      }
      if (harness?.approvalCheck) {
        const direct = url.pathname.toLowerCase().endsWith(`assignmentschedulerequests/${harness.approvalCheck.requestId}`);
        if (direct || harness.approvalCheck.reads.length) {
          serial = serial.then(async () => {
            const latest = (await chrome.storage.local.get("requestTestHarness")).requestTestHarness;
            const filter = url.searchParams.get("$filter");
            latest.approvalCheck.reads.push(url.pathname + (filter ? `?${filter}` : ""));
            await chrome.storage.local.set({ requestTestHarness: latest });
          });
          await serial;
        }
        if (direct) {
          while (harness.approvalCheck.hold) {
            await new Promise((resolve) => setTimeout(resolve, 25));
            harness = (await chrome.storage.local.get("requestTestHarness")).requestTestHarness;
          }
          if (harness.approvalCheck.fail) return json({ error: { message: "Approval endpoint temporarily unavailable." } }, 503);
        }
      }
      if (harness?.portalApprovalStatus && url.pathname.includes("/privilegedAccess/group/assignmentScheduleRequests")) {
        const pending = harness.items.filter((item: ActivationItem) => item.type === "pimGroup").map((item: ActivationItem, index: number) => ({
          ...item, id: `portal-${index}`, status: index === 0 ? harness.portalApprovalStatus : "PendingApproval",
          action: "selfActivate", createdDateTime: new Date(Date.now() - 3 * 86400_000).toISOString(),
          ...(index === 0 && harness.portalStart ? {
            completedDateTime: harness.portalStart, targetScheduleId: "source-schedule", isValidationOnly: false,
            scheduleInfo: { startDateTime: harness.portalStart, expiration: { type: "afterDuration", duration: "PT8H", endDateTime: null } }
          } : {})
        }));
        return json(url.pathname.includes("/portal-") ? pending.find((item: ActivationItem) => url.pathname.endsWith(`/${item.id}`)) : { value: pending });
      }
      if (harness?.directoryGrant && url.pathname.includes("/roleManagement/directory/roleEligibilityScheduleInstances")) {
        const { principalId, roleDefinitionId, roleName, directoryScopeId, directoryScopeDisplayName } = harness.directoryGrant;
        const role = { principalId, roleDefinitionId, roleDefinition: { id: roleDefinitionId, displayName: roleName } };
        return json({ value: [
          { ...role, id: "eligible-unit", directoryScopeId, directoryScopeDisplayName },
          { ...role, id: "eligible-tenant", directoryScopeId: "/" }
        ] });
      }
      if (harness?.directoryGrant && url.pathname.includes("/roleManagement/directory/roleAssignmentScheduleRequests")) {
        return json({ value: [harness.directoryGrant] });
      }
      if (harness?.approvalReadFailure === "directoryRole" && url.pathname.includes("/roleManagement/directory/roleAssignmentScheduleRequests")) {
        return json({ error: { message: "Request listing temporarily unavailable." } }, 503);
      }
      if (harness?.approvalReadFailure === "azureRole") {
        if (url.pathname.includes("/roleAssignmentScheduleRequests/")) return json({ properties: { status: "PendingApproval" } });
        if (url.pathname.startsWith("/subscriptions/sub-b/")) return json({ error: { message: "Subscription access denied." } }, 403);
      }
      if (harness?.staleApproval && url.pathname.includes("/privilegedAccess/group/assignmentScheduleRequests")) {
        const requests = harness.writes.map((write: any) => ({ ...write, id: write.testId, status: "PendingApproval" }));
        return json(url.pathname.includes("/request-") ? requests.find((request: any) => url.pathname.endsWith(`/${request.id}`)) || {} : { value: requests });
      }
      const source = harness?.extensionSource;
      if (source && !harness?.extensionNoLongerActive) {
        if (source.itemType === "pimGroup" && url.pathname.includes("/privilegedAccess/group/assignmentScheduleInstances")) return json({ value: [{
          id: "source-instance", assignmentScheduleId: "source-schedule", groupId: source.groupId, principalId: source.principalId,
          accessId: source.accessId, assignmentType: "Activated", startDateTime: source.activeFrom || new Date(Date.now() - 60_000).toISOString(), endDateTime: source.activeUntil
        }] });
        if (source.itemType === "directoryRole" && url.pathname.includes("/roleManagement/directory/roleAssignmentScheduleInstances")) return json({ value: [{
          id: "source-instance", roleAssignmentScheduleId: "source-schedule", roleDefinitionId: source.roleDefinitionId, principalId: source.principalId,
          directoryScopeId: source.directoryScopeId, assignmentType: "Activated", startDateTime: source.activeFrom || new Date(Date.now() - 60_000).toISOString(),
          endDateTime: source.activeUntil, roleDefinition: { id: source.roleDefinitionId, displayName: source.itemName }
        }] });
        if (source.itemType === "azureRole" && url.pathname.endsWith("/roleAssignmentScheduleInstances")) return json({ value: [{
          id: "source-instance", properties: { roleAssignmentScheduleId: "source-schedule", roleAssignmentScheduleInstanceId: "source-instance",
            roleDefinitionId: source.roleDefinitionId, scope: source.azureScope, principalId: source.principalId, assignmentType: "Activated",
            startDateTime: source.activeFrom || new Date(Date.now() - 60_000).toISOString(), endDateTime: source.activeUntil }
        }] });
      }
      if (source?.itemType === "azureRole" && url.pathname === "/subscriptions") return json({
        value: [{ subscriptionId: "sub-a", displayName: "Subscription A" },
          ...(harness.approvalReadFailure === "azureRole" ? [{ subscriptionId: "sub-b", displayName: "Subscription B" }] : [])]
      });
      if (url.pathname.includes("/privilegedAccess/group/assignmentScheduleInstances")) return json({ value: (harness?.items || []).filter((item: any) => (harness?.confirmedGroups || []).includes(item.groupId)).map((item: any) => ({ id: `instance-${item.groupId}`, assignmentScheduleId: `schedule-${item.groupId}`, groupId: item.groupId, principalId: item.principalId, accessId: item.accessId, assignmentType: "Activated", startDateTime: harness.writes.find((write: any) => write.groupId === item.groupId && write.action === "selfActivate")?.scheduleInfo?.startDateTime || new Date(Date.now() - 10_000).toISOString(), endDateTime: new Date(Date.now() + 3600_000).toISOString() })) });
      if (url.pathname.includes("/privilegedAccess/group/eligibilityScheduleInstances")) return json({ value: (harness?.items || []).filter((item: ActivationItem) => item.type === "pimGroup").map((item: any) => ({ id: `eligibility-${item.groupId}`, groupId: item.groupId, principalId: item.principalId, accessId: item.accessId })) });
      if (url.pathname.endsWith("/$batch")) return json({ responses: (body.requests || []).map((request: { id: string; url: string }) => ({ id: request.id, status: 200, body: { id: "group-a", displayName: request.url.includes("group-b") ? "Deployment Owners" : "Application Support", value: [] } })) });
      return json({ value: [] });
    }
    if (url.hostname === "api.github.com") return json([]);
    throw new Error(`Unexpected offline request ${url.origin}${url.pathname}`);
  };
}
