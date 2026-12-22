import { chromium, expect, test as base, type Download, type Page, type Worker } from "@playwright/test";
import { unzipSync } from "fflate";
import { readFile, rm } from "node:fs/promises";
import path from "node:path";
import { extensionChannel } from "./extensionChannel";

const canary = "never-log-this-synthetic-value";
const principal = "22222222-2222-4222-8222-222222222222";
const marker = "quickPimTroubleshooting.v1";

async function seedOfflineSources(worker: Worker) {
  const now = Date.now();
  const encode = (data: unknown) => Buffer.from(JSON.stringify(data)).toString("base64url");
  const token = (aud: string, scp?: string) => [encode({ alg: "none" }), encode({
    aud, scp, preferred_username: canary + "@example.invalid", oid: principal,
    tid: "11111111-1111-4111-8111-111111111111", exp: Math.floor(now / 1000) + 3600
  }), canary].join(".");

  await worker.evaluate(async ({ graph, azure, now, canary }) => {
    // Both sources have usable credentials but only some calls succeed.
    // Test the production response readers, including a sensitive error body.
    globalThis.fetch = async (input) => {
      const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
      const denied = url.pathname.includes("/assignmentScheduleRequests/") || url.pathname.endsWith("/managementGroups");
      const body = denied ? { error: { code: canary, message: "Access denied " + canary } }
        : url.pathname === "/subscriptions" ? { value: [{ subscriptionId: canary, displayName: canary }] }
        : { value: [] };
      return new Response(JSON.stringify(body), {
        status: denied ? 403 : 200,
        headers: { "Content-Type": "application/json", "X-Private": canary }
      });
    };
    await chrome.storage.local.set({ "quickPimSettings.v1": { preferences: {
      enabledFeatures: ["pimGroup", "azureRole"], autoEnabledFeaturesInitialized: true,
      backgroundPreRefreshEnabled: false, permissionWarningIgnored: true
    } } });
    await chrome.storage.session.set({
      graphToken: graph, tokenTimestamp: now, tokenSource: "portal",
      azureManagementToken: azure, azureManagementTokenTimestamp: now, azureManagementTokenSource: "portal"
    });
  }, {
    graph: token("https://graph.microsoft.com", "PrivilegedAccess.ReadWrite.AzureADGroup"),
    azure: token("https://management.azure.com/"), now, canary
  });
}

const test = base.extend<{ extension: { settings: Page; popup: () => Promise<Page>; downloads: Download[] } }>({
  extension: async ({}, use) => {
    const dist = path.resolve("dist");
    const context = await chromium.launchPersistentContext("", {
      channel: extensionChannel, headless: true, offline: true, acceptDownloads: true,
      args: [`--disable-extensions-except=${dist}`, `--load-extension=${dist}`]
    });
    try {
      const worker = context.serviceWorkers()[0] || await context.waitForEvent("serviceworker");
      await expect.poll(() => worker.evaluate(() => chrome.runtime.onMessage.hasListeners()), { timeout: 12_000 }).toBe(true);
      await seedOfflineSources(worker);
      const downloads: Download[] = [];
      async function open(view: string) {
        const page = await context.newPage();
        page.on("download", (download) => downloads.push(download));
        if (view === "popup.html") await page.setViewportSize({ width: 520, height: 600 });
        await page.goto(new URL(view, worker.url()).href);
        return page;
      }
      const settings = await open("settings.html#diagnostics");
      await expect(settings.locator(".troubleshooting-state")).toHaveText("Off");
      await use({ settings, popup: () => open("popup.html"), downloads });
    } finally {
      // Playwright owns the disposable profile and removes its downloads.
      await context.close();
    }
  }
});

async function readSources(settings: Page) {
  const response = await settings.evaluate(() => chrome.runtime.sendMessage({
    action: "getActivationSnapshot", targets: ["pimGroup", "azureRole"], detail: "core"
  }));
  expect(response.success, response.error).toBe(true);
  expect(response.data.eligibleByTarget.pimGroup.errors).toEqual([]);
  expect(response.data.activeByTarget.pimGroup.errors.join()).toContain(canary);
  expect(response.data.eligibleByTarget.azureRole.errors.join()).toContain(canary);
}

async function status(settings: Page) {
  const response = await settings.evaluate(() => chrome.runtime.sendMessage({ action: "troubleshooting", command: "status" }));
  expect(response.success, response.error).toBe(true);
  return response.data as { enabled: boolean; count: number };
}

// Inspect the extension's actual database. Moving the retention timestamps
// simulates waking after a long sleep without changing the authentication clock.
async function storedReports(settings: Page, expire = false) {
  return settings.evaluate(async (expire) => {
    const name = "quickpim-troubleshooting-v1";
    if (!(await indexedDB.databases()).some((db) => db.name === name)) return [];
    return new Promise<Array<{ fields: string[]; count: number; ciphertext: number[] }>>((resolve, reject) => {
      const request = indexedDB.open(name);
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        const db = request.result;
        const tx = db.transaction("events", expire ? "readwrite" : "readonly");
        const store = tx.objectStore("events");
        const records = store.getAll();
        records.onsuccess = () => {
          if (expire) {
            for (const row of records.result) store.put({ ...row, at: Date.now() - 25 * 60 * 60_000 });
          }
        };
        tx.onabort = () => reject(tx.error);
        tx.oncomplete = () => resolve(records.result.map((row) => ({
          fields: Object.keys(row).sort(), count: row.count, ciphertext: Array.from(new Uint8Array(row.box))
        })));
        db.close();
      };
    });
  }, expire);
}

function expectEncrypted(bytes: Uint8Array) {
  const text = Buffer.from(bytes).toString("latin1");
  expect(text.startsWith("age-encryption.org/v1\n")).toBe(true);
  for (const value of [canary, principal, "Bearer ", "graph.microsoft.com", "management.azure.com", "AGE-SECRET-KEY"]) {
    expect(text.includes(value)).toBe(false);
  }
}

test("a cold browser preserves opt-in and encrypted records, restores cleanup and honors disable", async ({}, info) => {
  const profile = info.outputPath("troubleshooting-profile");
  const dist = path.resolve("dist");
  let firstCount = 0;
  try {
    for (const stage of ["enable", "resume", "disabled"]) {
      const context = await chromium.launchPersistentContext(profile, {
        channel: extensionChannel, headless: true, offline: true,
        args: [`--disable-extensions-except=${dist}`, `--load-extension=${dist}`]
      });
      try {
        const worker = context.serviceWorkers()[0] || await context.waitForEvent("serviceworker");
        await expect.poll(() => worker.evaluate(() => chrome.runtime.onMessage.hasListeners())).toBe(true);
        await seedOfflineSources(worker);
        const page = await context.newPage();
        await page.goto(new URL("settings.html#diagnostics", worker.url()).href);
        const toggle = page.getByRole("switch", { name: "Advanced troubleshooting" });
        const alarm = () => worker.evaluate(async () => !!await chrome.alarms.get("quickpim-troubleshooting-expiry"));
        if (stage === "enable") {
          await toggle.click();
          await expect(toggle).toHaveAttribute("aria-checked", "true");
          await readSources(page);
          firstCount = (await status(page)).count;
          expect(firstCount).toBeGreaterThan(0);
          await worker.evaluate(async () => chrome.alarms.clear("quickpim-troubleshooting-expiry"));
        } else if (stage === "resume") {
          await expect(toggle).toHaveAttribute("aria-checked", "true");
          expect((await status(page)).count).toBeGreaterThanOrEqual(firstCount);
          await expect.poll(alarm).toBe(true);
          await readSources(page);
          expect((await status(page)).count).toBeGreaterThan(firstCount);
          await toggle.click();
          await expect(page.locator(".troubleshooting-state")).toHaveText("Off");
          expect(await status(page)).toMatchObject({ enabled: false, count: 0 });
        } else {
          await expect(page.locator(".troubleshooting-state")).toHaveText("Off");
          expect(await storedReports(page)).toEqual([]);
          expect(await alarm()).toBe(false);
        }
      } finally {
        await context.close();
      }
    }
  } finally {
    await rm(profile, { recursive: true, force: true });
  }
});

async function verifyDownload(page: Page, action: () => Promise<void>) {
  const [download] = await Promise.all([page.waitForEvent("download"), action()]);
  expect(download.suggestedFilename()).toMatch(/\.zip$/i);
  const file = await download.path();
  if (!file) throw new Error("Missing troubleshooting download");
  const zip = await readFile(file);
  expect(zip.includes(canary)).toBe(false);
  const files = Object.entries(unzipSync(zip));
  // The incident marker and recorded events must both be encrypted.
  expect(files.length).toBeGreaterThan(1);
  for (const [name, data] of files) {
    expect(name).toMatch(/\.age$/);
    expectEncrypted(data);
  }
}

test("only opted-in calls are stored, encrypted before persistence and deleted on clear, expiry or disable", async ({ extension }) => {
  const { settings, downloads } = extension;
  const toggle = settings.getByRole("switch", { name: "Advanced troubleshooting" });
  const state = settings.locator(".troubleshooting-state");
  const manual = settings.getByRole("button", { name: "Export last 24 hours" });
  await expect(toggle).toHaveAttribute("aria-checked", "false");
  await expect(manual).toBeDisabled();
  await readSources(settings);
  expect(await status(settings)).toMatchObject({ enabled: false, count: 0 });
  expect(await storedReports(settings)).toEqual([]);

  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-checked", "true");
  await readSources(settings);
  const { count } = await status(settings);
  expect(count).toBeGreaterThanOrEqual(7); // Three Graph reads and four Azure reads.
  const rows = await storedReports(settings);
  expect(rows.reduce((total, row) => total + row.count, 0)).toEqual(count);
  for (const row of rows) {
    expect(row.fields).toEqual(["at", "box", "count", "id"]);
    expectEncrypted(Uint8Array.from(row.ciphertext));
  }
  const consent = await settings.evaluate(async (key) => ({
    local: Boolean((await chrome.storage.local.get(key))[key]),
    synced: Boolean((await chrome.storage.sync.get(key))[key])
  }), marker);
  expect(consent).toEqual({ local: true, synced: false });
  await settings.reload();
  await expect(toggle).toHaveAttribute("aria-checked", "true");
  await expect(state).toContainText(/[1-9]\d* events?/);
  expect(downloads).toHaveLength(0);
  await verifyDownload(settings, () => manual.click());
  await settings.getByRole("button", { name: "Clear data", exact: true }).click();
  await expect(state).toHaveText("Recording · 0 events");
  await expect(toggle).toHaveAttribute("aria-checked", "true");
  expect(await storedReports(settings)).toEqual([]);

  await readSources(settings);
  expect((await status(settings)).count).toBeGreaterThan(0);
  await storedReports(settings, true);
  expect(await status(settings)).toMatchObject({ enabled: true, count: 0 });
  expect(await storedReports(settings)).toEqual([]);
  await readSources(settings);
  expect((await status(settings)).count).toBeGreaterThan(0);
  await toggle.click();
  await expect(state).toHaveText("Off");
  expect(await storedReports(settings)).toEqual([]);
  await readSources(settings);
  expect(await status(settings)).toMatchObject({ enabled: false, count: 0 });
  expect(downloads).toHaveLength(1);
});

test("full extension reset clears troubleshooting history, consent, session and expiry alarm", async ({ extension }) => {
  const { settings } = extension;
  const toggle = settings.getByRole("switch", { name: "Advanced troubleshooting" });
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-checked", "true");
  await readSources(settings);
  expect((await status(settings)).count).toBeGreaterThan(0);
  await expect.poll(() => settings.evaluate(async () => {
    const reset = await chrome.runtime.sendMessage({ action: "resetExtensionData" });
    if (!reset.success && !reset.error?.includes("Wait for the current")) throw new Error(reset.error);
    return reset.success;
  })).toBe(true);
  expect(await status(settings)).toMatchObject({ enabled: false, count: 0 });
  expect(await storedReports(settings)).toHaveLength(0);
  expect(await settings.evaluate(async key => ({
    consent: !!(await chrome.storage.local.get(key))[key],
    alarm: !!await chrome.alarms.get("quickpim-troubleshooting-expiry"),
    session: !!(await chrome.storage.session.get("graphToken")).graphToken
  }), marker)).toEqual({ consent: false, alarm: false, session: false });
});

test("only five consecutive logo clicks export, with consent honored across popup closure", async ({ extension }) => {
  const { settings, downloads, popup } = extension;
  const toggle = settings.getByRole("switch", { name: "Advanced troubleshooting" });
  const first = await popup();
  await first.locator(".brand img").click({ clickCount: 5 });
  await expect(first.locator(".troubleshooting-shortcut")).toHaveCount(0);
  await first.close();
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-checked", "true");
  await readSources(settings);
  const second = await popup();
  await second.locator(".troubleshooting-shortcut").click({ clickCount: 4 });
  await expect(second.locator(".troubleshooting-toast")).toHaveCount(0);
  await second.close();
  const reopened = await popup();
  const logo = reopened.locator(".troubleshooting-shortcut");
  await logo.click({ clickCount: 4 });
  await reopened.locator(".brand h1").click();
  await logo.click({ clickCount: 4 });
  await expect(reopened.locator(".troubleshooting-toast")).toHaveCount(0);
  expect(downloads).toHaveLength(0);
  await verifyDownload(reopened, () => logo.click());
  await toggle.click();
  await expect(settings.locator(".troubleshooting-state")).toHaveText("Off");
  await expect(logo).toHaveCount(0);
  await reopened.locator(".brand img").click({ clickCount: 5 });
  await reopened.close();
  expect(downloads).toHaveLength(1);
});
