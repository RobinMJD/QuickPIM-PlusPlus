// @vitest-environment node
import "fake-indexeddb/auto";
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { Decrypter, Encrypter, generateIdentity, identityToRecipient } from "age-encryption";
import { handleTroubleshooting, initializeTroubleshooting, traceGeneration, traceEvent, expireTroubleshooting } from "../src/lib/troubleshootingLog";
import { RETENTION_MS, TROUBLESHOOTING_KEY } from "../src/lib/troubleshooting";
import { maintainBatches, readLabelState } from "../src/lib/troubleshootingStore";
import { startMicrosoftTrace, type NetworkEvent } from "../src/lib/troubleshootingNetwork";

const key = vi.hoisted(() => ({ TROUBLESHOOTING_RECIPIENT: "", TROUBLESHOOTING_KEY_ID: "test" }));
vi.mock("../src/lib/troubleshootingRecipient", () => key);

const canary = "Bearer SECRET-do-not-save";
const sender = { id: "local", url: "chrome-extension://local/settings.html#diagnostics", frameId: 0 };
const local: Record<string, unknown> = {};
const snapshot = async () => ({ graph: { hasToken: true, source: canary }, graphTargets: {
  pimGroup: { hasToken: true, isExpired: true, principalName: canary, grantedScopes: [canary] }
}, azureManagement: { hasToken: false } });
type Result = { count: number; enabled: boolean; limited: boolean; files: string[] };
async function command(command: string, extra = {}, from = sender) {
  return await handleTroubleshooting({ command, ...extra }, from, snapshot) as Result;
}
const call = { kind: "microsoft", operation: "activate", outcome: "started", method: "POST" } as const;
const subject = { account: canary + "-user", role: canary + "-role" };
let decrypt: Decrypter;

async function report() {
  const { files } = await command("export", { trigger: "manual" });
  const [header, ...batches] = await Promise.all(files.map(async file => {
    const json = await decrypt.decrypt(Buffer.from(file, "base64"), "text");
    expect(json).not.toContain(canary);
    return JSON.parse(json);
  }));
  const events = batches.flatMap(batch => batch.events);
  expect(header.count).toBe(events.length);
  return { header, events };
}

beforeAll(async () => {
  const secret = await generateIdentity();
  key.TROUBLESHOOTING_RECIPIENT = await identityToRecipient(secret);
  decrypt = new Decrypter();
  decrypt.addIdentity(secret);
});

beforeEach(async () => {
  vi.stubGlobal("chrome", {
    runtime: { id: sender.id, getURL: (path: string) => "chrome-extension://local/" + path },
    storage: { local: {
      get: async (name: string) => ({ [name]: local[name] }),
      set: async (entries: Record<string, unknown>) => Object.assign(local, entries),
      remove: async (name: string) => { delete local[name]; }
    } },
    alarms: { create: vi.fn(), clear: vi.fn() }
  });
  await command("disable");
});
afterEach(async () => {
  vi.restoreAllMocks();
  await command("disable");
  vi.unstubAllGlobals();
});

describe("encrypted timeline", () => {
  test("does not export when disabled or accept control requests from the portal, subframes or the popup", async () => {
    traceEvent(call, subject);
    expect(await command("status")).toMatchObject({ enabled: false, count: 0 });
    await expect(command("export", { trigger: "manual" })).rejects.toThrow();
    for (const from of [
      { ...sender, frameId: 8 }, { ...sender, url: "https://entra.microsoft.com/settings.html" },
      { ...sender, url: "chrome-extension://local/popup.html" }, { ...sender, id: "other" },
      { ...sender, url: "chrome-extension://local/settings.html.extra" }
    ]) await expect(command("enable", {}, from)).rejects.toThrow();
    expect(traceGeneration()).toBeUndefined();
  });

  test("does not retain secret-bearing inputs, even in decrypted reports, and links repeated subjects across worker initialization", async () => {
    await command("enable");
    traceEvent({ ...call, url: canary, headers: canary, response: canary, error: canary } as NetworkEvent, subject);
    traceEvent({ ...call, operation: canary } as unknown as NetworkEvent);
    await command("record", { generation: traceGeneration(), event: { kind: "github", operation: "releases",
      call: 1, durationMs: 66, outcome: "error", status: 403, body: canary } });
    await command("status");
    await initializeTroubleshooting();
    traceEvent({ ...call, outcome: "retry" }, subject);
    traceEvent(call, { ...subject, role: canary + "-other" });
    traceEvent(call, { ...subject, account: canary + "-other" });
    const { header, events } = await report();
    expect(header).toMatchObject({ count: 5, trigger: "manual", access: { pimGroup: "expired", azureRole: "missing" } });
    expect(events[0].role).toMatch(/^role-/);
    expect(events[0].account).toMatch(/^account-/);
    expect(events[0].role).toEqual(events[2].role);
    expect(events[0].account).toEqual(events[2].account);
    expect(events[0].role).not.toEqual(events[3].role);
    expect(events[0].account).not.toEqual(events[4].account);
    expect((await readLabelState())?.key.extractable).toBe(false);
    expect(JSON.stringify(local)).not.toContain(canary);
  });

  test("expires at the 24-hour boundary even across sleep, rotates labels and rejects clock rollback", async () => {
    const now = Date.now();
    const clock = vi.spyOn(Date, "now").mockReturnValue(now);
    await command("enable");
    traceEvent(call, subject);
    const first = (await report()).events[0];
    expect(chrome.alarms.create).toHaveBeenCalledWith(expect.any(String), { when: now + RETENTION_MS });
    clock.mockReturnValue(now + RETENTION_MS - 1);
    expect((await command("status")).count).toBe(1);
    clock.mockReturnValue(now + RETENTION_MS);
    await expireTroubleshooting();
    expect((await report()).events).toEqual([]);
    traceEvent(call, subject);
    expect((await report()).events[0].role).not.toBe(first.role);
    clock.mockReturnValue(now);
    expect((await report()).events).toEqual([]);
  });

  test("forgets pending and late events at purge boundaries, while allowing fresh recording", async () => {
    await command("enable");
    const id = traceGeneration();
    const finish = startMicrosoftTrace("https://graph.microsoft.com/v1.0/groups/abc");
    for (let i = 0; i < 53; i++) traceEvent(call, subject);
    await command("clear");
    expect(traceGeneration()).toBeDefined();
    expect(traceGeneration()).not.toBe(id);
    finish?.("success", 200);
    await command("record", { generation: id, event: {
      kind: "github", operation: "commits", call: 1, durationMs: 10, outcome: "success", status: 200
    } });
    expect((await report()).events).toHaveLength(0);
    traceEvent(call, subject);
    expect((await report()).events).toHaveLength(1);
    await command("disable");
    expect(local[TROUBLESHOOTING_KEY]).toBeUndefined();
    expect(await readLabelState()).toBeUndefined();
    await command("enable");
    expect((await report()).events).toHaveLength(0);
  });

  test("reports an incomplete log instead of falling back to unencrypted data", async () => {
    await command("enable");
    const broken = vi.spyOn(Encrypter.prototype, "encrypt").mockImplementation(() => { throw Error(canary); });
    traceEvent(call, subject);
    expect(await command("status")).toMatchObject({ count: 0, limited: true });
    broken.mockRestore();
    expect((await report()).header.limited).toBe(true);
    await command("clear");
    expect((await command("status")).limited).toBe(false);
  });

  test("finishes an interrupted deletion before recording can resume", async () => {
    await command("enable");
    traceEvent(call, subject);
    await command("status");
    local[TROUBLESHOOTING_KEY] = "purging";
    await initializeTroubleshooting();
    expect(await command("status")).toMatchObject({ enabled: false, count: 0 });
    expect(await readLabelState()).toBeUndefined();
  });

  test("never exports a damaged or unencrypted local record", async () => {
    await command("enable");
    const now = Date.now();
    await maintainBatches(now, { at: now, count: 1, box: new TextEncoder().encode(canary) });
    await expect(command("export", { trigger: "manual" })).rejects.toThrow("Unreadable encrypted batch");
    expect(await command("clear")).toMatchObject({ enabled: true, count: 0 });
  });

  test("fails closed on unreadable consent and recovers without reporting a false Off state", async () => {
    await command("enable");
    const reading = vi.spyOn(chrome.storage.local, "get").mockRejectedValue(new Error("offline"));
    await initializeTroubleshooting();
    expect(traceGeneration()).toBeUndefined();
    traceEvent(call, subject);
    await expect(command("status")).rejects.toThrow("unavailable");
    reading.mockRestore();
    expect(await command("status")).toMatchObject({ enabled: true, count: 0 });
  });

  test("removes recording consent and history even if writing a purge marker fails", async () => {
    await command("enable");
    traceEvent(call, subject);
    expect((await command("status")).count).toBe(1);
    vi.spyOn(chrome.storage.local, "set").mockRejectedValueOnce(new Error("quota"));
    expect(await command("disable")).toMatchObject({ enabled: false, count: 0 });
    await initializeTroubleshooting();
    expect(traceGeneration()).toBeUndefined();
    expect((await maintainBatches(Date.now())).eventCount).toBe(0);
    expect(await readLabelState()).toBeUndefined();
  });

  test("a delayed consent retry cannot restart recording after a concurrent disable", async () => {
    await command("enable");
    const saved = local[TROUBLESHOOTING_KEY];
    const read = vi.spyOn(chrome.storage.local, "get").mockRejectedValueOnce(new Error("offline"));
    await initializeTroubleshooting();
    let release!: () => void;
    const delayed = new Promise<void>(resolve => { release = resolve; });
    read.mockImplementationOnce(async () => {
      await delayed;
      return { [TROUBLESHOOTING_KEY]: saved };
    });
    const retry = command("status");
    await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(2));
    const disable = command("disable");
    release();
    await Promise.allSettled([retry, disable]);
    expect(await disable).toMatchObject({ enabled: false });
    expect(traceGeneration()).toBeUndefined();
    expect(await readLabelState()).toBeUndefined();
  });

  test("a stale marker cannot resurrect consent after its database was cleared", async () => {
    await command("enable");
    const old = local[TROUBLESHOOTING_KEY];
    await command("disable");
    local[TROUBLESHOOTING_KEY] = old;
    await initializeTroubleshooting();
    expect(await command("status")).toMatchObject({ enabled: false, count: 0 });
    expect(local[TROUBLESHOOTING_KEY]).toBeUndefined();
  });

  test("a cold worker clears orphaned records left after losing a purge marker", async () => {
    const now = Date.now();
    await maintainBatches(now, { at: now, count: 1, box: new Uint8Array([1]) });
    await initializeTroubleshooting();
    expect((await maintainBatches(Date.now())).eventCount).toBe(0);
    expect(traceGeneration()).toBeUndefined();
  });

  test("keeps the newest batches within the storage budget and counts only surviving events", async () => {
    const now = Date.now();
    const box = new Uint8Array(13 * 1024 * 1024);
    await maintainBatches(now, { at: now - 1, count: 3, box });
    const result = await maintainBatches(now, { at: now, count: 2, box });
    expect(result).toMatchObject({ limited: true, oldest: now, eventCount: 2 });
    expect((await maintainBatches(now + RETENTION_MS)).eventCount).toBe(0);
  });

  test("the wrong key cannot open the incident marker or any batch", async () => {
    await command("enable");
    traceEvent(call, subject);
    const { files } = await command("export", { trigger: "manual" });
    const wrong = new Decrypter();
    wrong.addIdentity(await generateIdentity());
    expect(files.length).toBe(2);
    for (const file of files) {
      await expect(wrong.decrypt(Buffer.from(file, "base64"), "text")).rejects.toThrow();
    }
  });
});
