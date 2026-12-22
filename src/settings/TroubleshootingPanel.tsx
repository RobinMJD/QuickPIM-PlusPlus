import { useCallback, useEffect, useRef, useState } from "react";
import {
  clearTroubleshooting,
  downloadTroubleshooting,
  getTroubleshootingStatus,
  setTroubleshooting,
  watchTroubleshooting,
  type TroubleshootingStatus
} from "../lib/troubleshootingClient";

type Action = "enable" | "disable" | "export" | "clear";

const confirmations: Record<Action, string> = {
  enable: "Recording started. Reproduce the issue, then export the ZIP.",
  disable: "Recording stopped and local troubleshooting data cleared.",
  export: "Encrypted ZIP download started. Share the file with the developer if you choose.",
  clear: "Troubleshooting data cleared."
};

const failures: Record<Action, string> = {
  enable: "Could not start recording. Try again.",
  disable: "Could not confirm that recording stopped and data was cleared. Check the status and retry.",
  export: "Could not export the encrypted ZIP. Check the status and retry.",
  clear: "Could not confirm that the data was cleared. Try again."
};

export function TroubleshootingPanel() {
  const [status, setStatus] = useState<TroubleshootingStatus>();
  const [readFailed, setReadFailed] = useState(false);
  const [pending, setPending] = useState<Action>();
  const [feedback, setFeedback] = useState<{ text: string; error: boolean }>();
  const revision = useRef(0);

  // Settings can be open in more than one tab. Ignore late reads that predate
  // another read or an explicit action, especially after turning recording off.
  const refresh = useCallback(async () => {
    const request = ++revision.current;
    try {
      const current = await getTroubleshootingStatus();
      if (request === revision.current) {
        setStatus(current);
        setReadFailed(false);
      }
    } catch {
      if (request === revision.current) {
        setStatus(undefined);
        setReadFailed(true);
      }
    }
  }, []);

  useEffect(() => {
    void refresh();
    const unsubscribe = watchTroubleshooting(() => {
      setFeedback(undefined);
      void refresh();
    });
    window.addEventListener("focus", refresh);
    return () => {
      ++revision.current;
      unsubscribe();
      window.removeEventListener("focus", refresh);
    };
  }, [refresh]);

  async function run(action: Action) {
    if (pending || (!status && action !== "disable")) return;
    setPending(action);
    setFeedback(undefined);
    const request = ++revision.current;
    try {
      if (action === "export") {
        await downloadTroubleshooting("manual");
        void refresh();
      } else {
        const next = action === "clear" ? await clearTroubleshooting() : await setTroubleshooting(action === "enable");
        if (request === revision.current) {
          setStatus(next);
          setReadFailed(false);
        }
      }
      setFeedback({ text: confirmations[action], error: false });
    } catch {
      setFeedback({ text: failures[action], error: true });
      void refresh();
    } finally {
      setPending(undefined);
    }
  }

  const enabled = status?.enabled === true;
  const state = readFailed ? "Unavailable" : !status ? "Checking…" : !enabled ? "Off"
    : `Recording · ${status.count} ${status.count === 1 ? "event" : "events"}`;
  return (
    <section className="troubleshooting-panel settings-section-gap" aria-labelledby="troubleshooting-title">
      <div className="troubleshooting-header">
        <h3 id="troubleshooting-title">Advanced troubleshooting</h3>
        <button type="button" className="troubleshooting-switch" role="switch" aria-checked={enabled}
          aria-labelledby="troubleshooting-title" aria-describedby="troubleshooting-summary"
          disabled={!status || !!pending} onClick={() => void run(enabled ? "disable" : "enable")}>
          <span className="troubleshooting-state">{state}</span>
          <span className="sync-master-switch-track" aria-hidden="true"><span /></span>
        </button>
      </div>
      <p id="troubleshooting-summary">
        Record QuickPIM++ calls, response summaries, timing and retries for all accounts used in this browser profile.
        Recording stays on until you switch it off. Events expire after 24 hours. Switching off clears the local history.
      </p>
      <p className="muted">
        Temporary labels link repeated activity without account or role names. Logs exclude tokens, other sensitive
        authentication data and justifications. Only the QuickPIM++ developer can read the encrypted ZIP.
        Nothing is sent automatically.
      </p>
      {status?.limited && <p className="diagnostic-warning" role="alert">Some events are unavailable. The report may be incomplete.</p>}
      {readFailed && <div className="button-row">
        <p className="diagnostic-warning" role="alert">Could not check recording status.</p>
        <button className="workspace-link" disabled={!!pending} onClick={() => void refresh()}>Retry</button>
        <button className="btn" disabled={!!pending} onClick={() => void run("disable")}>Stop and clear</button>
      </div>}
      <div className="button-row">
        <button className="btn primary" disabled={!enabled || !!pending} onClick={() => void run("export")}>
          {pending === "export" ? "Preparing ZIP…" : "Export last 24 hours"}
        </button>
        <button className="btn" disabled={!enabled || !!pending} onClick={() => void run("clear")}>
          {pending === "clear" ? "Clearing…" : "Clear data"}
        </button>
        <span className="muted">While recording, click the popup logo five times in three seconds to mark the issue and download the ZIP.</span>
      </div>
      {enabled && <p className="muted">Clearing local data leaves recording on and keeps any downloaded files.</p>}
      {feedback && <p role={feedback.error ? "alert" : "status"} className={feedback.error ? "diagnostic-warning" : "troubleshooting-success"}>{feedback.text}</p>}
    </section>
  );
}
