import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { AccessSetupTarget, PortalRecoveryStatus } from "../src/lib/types";
import * as client from "../src/lib/troubleshootingClient";
import { TroubleshootingShortcut, usePopupTroubleshooting } from "../src/popup/Troubleshooting";
import { TroubleshootingPanel } from "../src/settings/TroubleshootingPanel";

vi.mock("../src/lib/troubleshootingClient", () => ({
  watchTroubleshooting: vi.fn(),
  getTroubleshootingStatus: vi.fn(),
  setTroubleshooting: vi.fn(),
  clearTroubleshooting: vi.fn(),
  downloadTroubleshooting: vi.fn(),
  isTroubleshootingEnabled: vi.fn(),
  reportSourceState: vi.fn()
}));

const enabled = { enabled: true, count: 8, limited: false };
const disabled = { enabled: false, count: 0, limited: false };
let root: Root;
let changed: () => void;
beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.mocked(client.watchTroubleshooting).mockImplementation(callback => {
    changed = callback;
    return () => {};
  });
  root = createRoot(document.body.appendChild(document.createElement("div")));
});
afterEach(() => {
  act(() => root.unmount());
  document.body.replaceChildren();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

test("the switch ignores a stale recording status after it is disabled in another window", async () => {
  let finish!: (value: typeof enabled) => void;
  vi.mocked(client.getTroubleshootingStatus)
    .mockReturnValueOnce(new Promise(resolve => { finish = resolve; }))
    .mockResolvedValueOnce(disabled);
  await act(async () => root.render(<TroubleshootingPanel />));
  const toggle = document.querySelector<HTMLButtonElement>('[role="switch"]')!;
  expect(toggle.disabled).toBe(true);
  await act(async () => { changed(); });
  await act(async () => finish(enabled));
  expect(toggle.disabled).toBe(false);
  expect(toggle.getAttribute("aria-checked")).toBe("false");
  expect(document.querySelector<HTMLButtonElement>(".btn.primary")?.disabled).toBe(true);
});

test("allows a user to stop recording and purge when the status read fails", async () => {
  vi.mocked(client.getTroubleshootingStatus).mockRejectedValue(new Error("storage unavailable"));
  vi.mocked(client.setTroubleshooting).mockResolvedValue(disabled);
  await act(async () => root.render(<TroubleshootingPanel />));
  const stop = [...document.querySelectorAll("button")].find(button => button.textContent === "Stop and clear")!;
  await act(async () => stop.click());
  expect(client.setTroubleshooting).toHaveBeenCalledWith(false);
  expect(document.querySelector(".troubleshooting-state")?.textContent).toBe("Off");
});

test("exposes incomplete history and allows retry without echoing raw error text", async () => {
  vi.mocked(client.getTroubleshootingStatus).mockResolvedValue({ ...enabled, limited: true });
  vi.mocked(client.downloadTroubleshooting).mockRejectedValueOnce(new Error("private-error-context"));
  await act(async () => root.render(<TroubleshootingPanel />));
  expect(document.body.textContent).toContain("report may be incomplete");
  const download = document.querySelector<HTMLButtonElement>(".btn.primary")!;
  await act(async () => download.click());
  expect(client.downloadTroubleshooting).toHaveBeenCalledWith("manual");
  expect(document.body.textContent).toContain("Could not export");
  expect(document.body.textContent).not.toContain("private-error-context");
  expect(download.disabled).toBe(false);
});

test("the five-click gesture expires, resets on blur, debounces repeats and removes its notice", async () => {
  await act(async () => root.render(<TroubleshootingShortcut />));
  const button = document.querySelector<HTMLButtonElement>(".troubleshooting-shortcut")!;
  function click(count: number) {
    for (let n = 0; n < count; n++) button.click();
  }
  await act(async () => click(4));
  await act(async () => vi.advanceTimersByTimeAsync(3_001));
  await act(async () => click(4));
  window.dispatchEvent(new Event("blur"));
  await act(async () => click(4));
  expect(client.downloadTroubleshooting).not.toHaveBeenCalled();
  await act(async () => click(6));
  expect(client.downloadTroubleshooting).toHaveBeenCalledTimes(1);
  expect(client.downloadTroubleshooting).toHaveBeenCalledWith("shortcut");
  expect(document.querySelector('[role="status"]')?.textContent).toContain("download started");
  await act(async () => vi.advanceTimersByTimeAsync(3_001));
  expect(document.querySelector('[role="status"]')).toBeNull();
});

test("records changed warning actions only while enabled, including resolution", async () => {
  function Warnings({ targets, status }: { targets: AccessSetupTarget[]; status: PortalRecoveryStatus }) {
    const active = usePopupTroubleshooting(targets, status);
    return active ? <TroubleshootingShortcut /> : null;
  }
  const status: PortalRecoveryStatus = { state: "waiting", grouped: false, managedTargets: ["pimGroup"], interactionTargets: [] };
  vi.mocked(client.isTroubleshootingEnabled).mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  await act(async () => root.render(<Warnings targets={["pimGroup", "azureRole"]} status={status} />));
  expect(client.reportSourceState).not.toHaveBeenCalled();
  await act(async () => { changed(); });
  await act(async () => root.render(<Warnings targets={["pimGroup", "azureRole"]} status={{ ...status }} />));
  await act(async () => root.render(<Warnings targets={["pimGroup"]} status={{ ...status, interactionTargets: ["pimGroup"] }} />));
  expect(vi.mocked(client.reportSourceState).mock.calls).toEqual([
    ["pimGroup", "checking"], ["azureRole", "retry"], ["pimGroup", "sign-in"], ["azureRole", "resolved"]
  ]);
});
