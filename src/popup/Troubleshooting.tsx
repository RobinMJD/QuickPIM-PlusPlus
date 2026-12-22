import { useEffect, useRef, useState } from "react";
import {
  downloadTroubleshooting,
  isTroubleshootingEnabled,
  reportSourceState,
  watchTroubleshooting
} from "../lib/troubleshootingClient";
import type { AccessSetupTarget, PortalRecoveryStatus } from "../lib/types";

export function sourceWarningState(target: AccessSetupTarget, recovery: PortalRecoveryStatus) {
  if (recovery.interactionTargets.includes(target)) return "sign-in";
  return recovery.managedTargets.includes(target) ? "checking" : "retry";
}

export const sourceActionLabel = { "sign-in": "Sign in", checking: "Checking…", retry: "Retry" };

export function usePopupTroubleshooting(targets: AccessSetupTarget[], recovery: PortalRecoveryStatus) {
  const [enabled, setEnabled] = useState(false);
  const previous = useRef(new Map<AccessSetupTarget, ReturnType<typeof sourceWarningState>>());
  useEffect(() => {
    let revision = 0;
    const refresh = async () => {
      const current = ++revision;
      const active = await isTroubleshootingEnabled().catch(() => false);
      if (current === revision) setEnabled(active);
    };
    const unsubscribe = watchTroubleshooting(refresh);
    void refresh();
    return () => { ++revision; unsubscribe(); };
  }, []);

  // Record only changes to the warning actions the user sees, never their text.
  useEffect(() => {
    if (!enabled) {
      previous.current.clear();
      return;
    }
    const next = new Map(targets.map(target => [target, sourceWarningState(target, recovery)] as const));
    for (const [target, state] of next) {
      if (previous.current.get(target) !== state) reportSourceState(target, state);
    }
    for (const target of previous.current.keys()) {
      if (!next.has(target)) reportSourceState(target, "resolved");
    }
    previous.current = next;
  }, [enabled, targets, recovery]);
  return enabled;
}

const shortcutLabel = "Click five times to export troubleshooting data";

export function TroubleshootingShortcut() {
  const button = useRef<HTMLButtonElement>(null);
  const clicks = useRef<number[]>([]);
  const exporting = useRef(false);
  const [feedback, setFeedback] = useState<"preparing" | "ready" | "failed">();

  useEffect(() => {
    const reset = () => { clicks.current = []; };
    const checkOutside = (event: Event) => {
      if (!button.current?.contains(event.target as Node)) reset();
    };
    document.addEventListener("click", checkOutside, true);
    document.addEventListener("visibilitychange", reset);
    window.addEventListener("blur", reset);
    return () => {
      document.removeEventListener("click", checkOutside, true);
      document.removeEventListener("visibilitychange", reset);
      window.removeEventListener("blur", reset);
    };
  }, []);

  useEffect(() => {
    if (!feedback || feedback === "preparing") return;
    const timer = window.setTimeout(() => {
      exporting.current = false;
      setFeedback(undefined);
    }, 3_000);
    return () => window.clearTimeout(timer);
  }, [feedback]);

  async function press() {
    if (exporting.current) return;
    const now = performance.now();
    clicks.current = clicks.current.filter(time => now - time <= 3_000);
    if (clicks.current.push(now) < 5) return;
    clicks.current = [];
    exporting.current = true;
    setFeedback("preparing");
    try {
      await downloadTroubleshooting("shortcut");
      setFeedback("ready");
    } catch {
      setFeedback("failed");
    }
  }

  return (
    <>
      <button type="button" ref={button} className="troubleshooting-shortcut" aria-label={shortcutLabel} title={shortcutLabel}
        aria-disabled={!!feedback} onClick={() => void press()}
        onKeyDown={event => { if (event.repeat && event.key === "Enter") event.preventDefault(); }}>
        <img src="/img/QuickPim48.png" alt="" draggable={false} />
      </button>
      {feedback && <span className="troubleshooting-toast" role={feedback === "failed" ? "alert" : "status"}>
        {feedback === "failed" ? "Export failed. Try Settings → Diagnostics."
          : feedback === "preparing" ? "Preparing encrypted ZIP…" : "Encrypted ZIP download started."}
      </span>}
    </>
  );
}
