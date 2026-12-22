import { sendRuntimeMessage } from "./runtimeMessaging";
import {
  TROUBLESHOOTING_KEY, validGeneration, type ExportTrigger, type PageEvent, type SourceState, type TroubleshootingStatus
} from "./troubleshooting";
import type { AccessSetupTarget } from "./types";

export type { TroubleshootingStatus };
function command<T = TroubleshootingStatus>(command: string, options: Record<string, unknown> = {}) {
  return sendRuntimeMessage<T>({ action: "troubleshooting", command, ...options });
}

export const getTroubleshootingStatus = () => command("status");
export const setTroubleshooting = (enabled: boolean) => command(enabled ? "enable" : "disable");
export const clearTroubleshooting = () => command("clear");

async function getGeneration(): Promise<string | undefined> {
  const marker = (await chrome.storage.local.get(TROUBLESHOOTING_KEY))[TROUBLESHOOTING_KEY];
  return validGeneration(marker) ? marker : undefined;
}

export async function isTroubleshootingEnabled(): Promise<boolean> {
  return Boolean(await getGeneration());
}

export function watchTroubleshooting(callback: () => void): () => void {
  const change = (changes: Record<string, unknown>, area: string) => {
    if (area === "local" && TROUBLESHOOTING_KEY in changes) callback();
  };
  chrome.storage?.onChanged?.addListener?.(change);
  return () => chrome.storage?.onChanged?.removeListener?.(change);
}

function report(marker: Promise<string | undefined>, event: PageEvent) {
  void marker.then((generation) => generation ? command("record", { generation, event }) : undefined).catch(() => undefined);
}

export function reportSourceState(target: AccessSetupTarget, state: SourceState) {
  report(getGeneration(), { kind: "source", target, state });
}

export function startGithubTrace(url: string) {
  const generation = getGeneration();
  const start = Date.now();
  const operation = url.includes("/commits") ? "commits" : "releases";
  const send = (status: number, outcome: Extract<PageEvent, { kind: "github" }>["outcome"]) =>
    report(generation, { kind: "github", operation, status, outcome, call: start, durationMs: Date.now() - start });
  send(0, "started");
  return send;
}

// Only the encrypted age files cross the worker boundary. No download permission or network transfer.
export async function downloadTroubleshooting(trigger: ExportTrigger): Promise<void> {
  const { zipSync } = await import("fflate");
  const { files, generation } = await command<{ files: string[]; generation: string }>("export", { trigger });
  const entries: Record<string, Uint8Array> = {};
  files.forEach((value, i) => {
    entries[String(i).padStart(5, "0") + ".age"] = Uint8Array.from(atob(value), c => c.charCodeAt(0));
  });
  const blob = new Blob([new Uint8Array(zipSync(entries, { level: 0 }))], { type: "application/zip" });
  if (!generation || generation !== await getGeneration()) throw new Error("Recording was cleared.");
  const anchor = document.createElement("a");
  anchor.href = URL.createObjectURL(blob);
  anchor.download = "QuickPIM-troubleshooting-" + new Date().toISOString().replace(/[:.]/g, "-") + ".zip";
  try {
    anchor.click();
  } finally {
    window.setTimeout(() => URL.revokeObjectURL(anchor.href), 10_000);
  }
}
