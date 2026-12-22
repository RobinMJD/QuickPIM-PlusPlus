import { Encrypter } from "age-encryption";
import { APP_VERSION } from "./appMetadata";
import { TROUBLESHOOTING_KEY_ID, TROUBLESHOOTING_RECIPIENT } from "./troubleshootingRecipient";
import {
  pageEvent, sanitizeNetworkEvent, type NetworkEvent, RETENTION_MS, TROUBLESHOOTING_KEY, validGeneration,
  type PageEvent, type TroubleshootingStatus, type ExportTrigger
} from "./troubleshooting";
import type { TraceSubject } from "./troubleshootingNetwork";
import { maintainBatches, readLabelState, resetStore, saveLabelState, type LabelState, type SealedBatch } from "./troubleshootingStore";
import type { TokenStatus, TokenStatusEntry } from "./types";

export const TRACE_ALARM = "quickpim-troubleshooting-expiry";
type Pending = { at: number; event: NetworkEvent | PageEvent; subject?: TraceSubject };
let generation: string | undefined;
let labels: LabelState | undefined;
let pending: Pending[] = [];
let timer: ReturnType<typeof setTimeout> | undefined;
let alarmAt: number | undefined;
let tail = Promise.resolve();
let lostAt: number | undefined;
let purgePending = false;
let consentUnavailable = false;

export function traceGeneration() { return generation; }
export function traceEnabled() { return !!generation; }

// Make clear, disable, key changes, expiry and export barriers for writes.
// A late completion from an old recording must not repopulate a cleared log.
function serialize<T>(task: () => Promise<T>) {
  const operation = tail.then(task);
  tail = operation.then(() => undefined, () => undefined);
  return operation;
}

function encode(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x4000) s += String.fromCharCode(...bytes.subarray(i, i + 0x4000));
  return btoa(s);
}

function encodeBatch(row: SealedBatch) {
  const prefix = "age-encryption.org/v1\n-> mlkem768x25519 ";
  if (!(row.box instanceof Uint8Array)
    || new TextDecoder().decode(row.box.subarray(0, prefix.length)) !== prefix) {
    throw new Error("Unreadable encrypted batch.");
  }
  return encode(row.box);
}

async function seal(value: unknown) {
  const enc = new Encrypter();
  enc.addRecipient(TROUBLESHOOTING_RECIPIENT);
  return enc.encrypt(JSON.stringify(value));
}

async function ensureLabels(now: number, id = generation): Promise<LabelState> {
  if (!id) throw new Error("Recording is off.");
  if (!labels || labels.generation !== id || labels.since > now || labels.since <= now - RETENTION_MS) {
    const key = await crypto.subtle.generateKey({ name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    const state = { key, generation: id, since: now, limitedAt: lostAt };
    await saveLabelState(state);
    labels = state;
  }
  return labels;
}

// No identifiers, token hashes or reverse lookup tables reach persistent storage.
// Two installations (or rotations) produce unrelated pseudonyms for the same item.
async function label(key: CryptoKey, type: "role" | "account", value?: string) {
  if (!value || typeof value !== "string" || value.length > 4096) return;
  const bytes = new TextEncoder().encode(type + "/" + value);
  const mac = await crypto.subtle.sign("HMAC", key, bytes);
  return type + "-" + encode(new Uint8Array(mac, 0, 12));
}

async function schedule(when: number | undefined) {
  if (when === alarmAt) return;
  if (when === undefined) await chrome.alarms.clear(TRACE_ALARM);
  else await chrome.alarms.create(TRACE_ALARM, { when });
  alarmAt = when;
}

async function noteLoss() {
  lostAt = Date.now();
  if (labels) {
    labels.limitedAt = lostAt;
    await saveLabelState(labels).catch(() => undefined);
  }
}

async function maintain(batch?: SealedBatch, list = false) {
  const now = Date.now();
  const result = await maintainBatches(now, batch, list);
  if (result.limited) await noteLoss();
  await schedule(result.oldest === undefined ? undefined : result.oldest + RETENTION_MS);
  return result;
}

function takePending() {
  clearTimeout(timer);
  timer = undefined;
  const buffer = pending;
  pending = [];
  return buffer;
}

function flush() {
  const id = generation;
  const buffer = takePending();
  if (!id || !buffer.length) return;
  void serialize(async () => {
    if (generation !== id) return;
    try {
      const now = Date.now();
      const { key } = await ensureLabels(now);
      const events = await Promise.all(buffer.map(async ({ at, event, subject }) => ({
        at, ...event,
        account: await label(key, "account", subject?.account),
        role: await label(key, "role", subject?.role)
      })));
      const box = await seal({ version: 1, events });
      await maintain({ at: Math.min(...events.map(e => e.at)), box, count: events.length });
    } catch {
      // Storage or encryption failure must neither log plaintext nor interrupt PIM.
      await noteLoss();
    }
  });
}

export function traceEvent(input: NetworkEvent | PageEvent, subject?: TraceSubject, expected = generation) {
  if (!generation || expected !== generation) return;
  const event = sanitizeNetworkEvent(input) ?? pageEvent(input);
  if (!event) return;
  pending.push({ at: Date.now(), event, subject });
  if (pending.length >= 48) flush();
  else timer ??= setTimeout(flush, 40);
}

// A late storage read must never undo a queued clear or disable.
export function initializeTroubleshooting() {
  return serialize(restoreConsent);
}

async function restoreConsent() {
  let value: unknown;
  try {
    value = (await chrome.storage.local.get(TROUBLESHOOTING_KEY))[TROUBLESHOOTING_KEY];
    if (validGeneration(value)) labels = await readLabelState();
    consentUnavailable = false;
  } catch {
    // Unknown consent is neither permission to record nor proof of deletion.
    generation = undefined;
    takePending();
    consentUnavailable = true;
    return;
  }
  // A stale local marker alone cannot restore consent after a partial reset.
  if (!validGeneration(value) || labels?.generation !== value) {
    if (generation || value !== undefined || purgePending) await stop();
    else {
      // An interrupted removal may have cleared the marker before the database.
      // Keep this off the critical path while ordering it before any new writes.
      await resetStore().catch(() => { purgePending = true; });
    }
    return;
  }
  generation = value;
  lostAt = labels.limitedAt;
  await cleanupExpired();
}

async function cleanupExpired() {
  alarmAt = undefined;
  if (!generation) return;
  try {
    await maintain();
    await ensureLabels(Date.now());
  } catch {
    await noteLoss();
    await schedule(Date.now() + 60_000).catch(() => undefined);
  }
}

export function expireTroubleshooting() {
  return serialize(cleanupExpired);
}

async function stop() {
  generation = undefined;
  takePending();
  lostAt = undefined;
  labels = undefined;
  // A terminated worker must finish deleting on its next startup.
  purgePending = true;
  try {
    await chrome.storage.local.set({ [TROUBLESHOOTING_KEY]: "purging" });
  } catch {
    // A full local storage area may reject a write but still permit removal.
    await chrome.storage.local.remove(TROUBLESHOOTING_KEY).catch(() => undefined);
    await chrome.storage.local.set({ [TROUBLESHOOTING_KEY]: "purging" }).catch(() => undefined);
  }
  await resetStore();
  await chrome.storage.local.remove(TROUBLESHOOTING_KEY);
  consentUnavailable = false;
  purgePending = false;
  await chrome.alarms.clear(TRACE_ALARM);
  alarmAt = undefined;
}

export function resetTroubleshooting() {
  return serialize(stop);
}

async function start() {
  const id = crypto.randomUUID();
  await ensureLabels(Date.now(), id);
  await chrome.storage.local.set({ [TROUBLESHOOTING_KEY]: id });
  generation = id;
}

async function status(): Promise<TroubleshootingStatus> {
  if (purgePending || consentUnavailable) throw new Error("Recording status unavailable.");
  const count = generation ? (await maintain()).eventCount : 0;
  return { enabled: !!generation, count,
    limited: !!lostAt && lostAt > Date.now() - RETENTION_MS };
}

function availability(source?: TokenStatusEntry) {
  return !source?.hasToken ? "missing" : source.isExpired ? "expired" : "present";
}

async function exportFiles(trigger: ExportTrigger, incidentAt: number, snapshot: () => Promise<TokenStatus>) {
  if (!generation) throw new Error("Recording is off.");
  const { rows } = await maintain(undefined, true);
  const tokens = await snapshot().catch(() => undefined);
  const now = Date.now();
  const fresh = rows.filter(row => row.at > now - RETENTION_MS && row.at <= now);
  const files = fresh.map(encodeBatch);
  // Bind the order and completeness of the opaque parts to the encrypted index.
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(files.join("\n")));
  const browser = /\b(Edg|Chrome)\/(\d+)/g;
  const family = Array.from(navigator.userAgent.matchAll(browser)).pop();
  const marker = await seal({
    version: 1, keyId: TROUBLESHOOTING_KEY_ID, extension: APP_VERSION,
    browser: family ? family[1] + "/" + family[2] : "other",
    incidentAt, trigger, count: fresh.reduce((sum, row) => sum + row.count, 0),
    limited: !!lostAt && lostAt > now - RETENTION_MS,
    access: tokens && {
      directoryRole: availability(tokens.graphTargets?.directoryRole),
      pimGroup: availability(tokens.graphTargets?.pimGroup),
      azureRole: availability(tokens.azureManagement)
    },
    partsDigest: encode(new Uint8Array(digest))
  });
  return { files: [encode(marker), ...files], generation };
}

export function handleTroubleshooting(
  message: Record<string, unknown>, sender: chrome.runtime.MessageSender, snapshot: () => Promise<TokenStatus>
) {
  const page = sender.url?.split(/[?#]/)[0];
  const popup = page === chrome.runtime.getURL("popup.html");
  const settings = page === chrome.runtime.getURL("settings.html");
  if (sender.id !== chrome.runtime.id || (!popup && !settings) || (sender.frameId ?? 0) !== 0) {
    throw new Error("Untrusted troubleshooting sender.");
  }
  const { command, trigger } = message;
  if (command === "record") {
    const event = pageEvent(message.event);
    if (!event || (event.kind === "source") !== popup) throw new Error("Invalid troubleshooting event.");
    if (generation && message.generation === generation) traceEvent(event);
    return;
  }
  const incidentAt = Date.now();
  if (command === "export" && (popup ? trigger === "shortcut" : trigger === "manual")) {
    flush();
    return serialize(() => exportFiles(popup ? "shortcut" : "manual", incidentAt, snapshot));
  }
  if (!settings || typeof command !== "string" || !["status", "clear", "disable", "enable"].includes(command)) {
    throw new Error("Unsupported troubleshooting command.");
  }
  if (command === "status") flush();
  return serialize(async () => {
    if (command === "status" && consentUnavailable) await restoreConsent();
    if (command === "disable") await stop();
    if ((command === "clear" && generation) || (command === "enable" && !generation)) {
      await stop();
      await start();
    }
    return status();
  });
}
