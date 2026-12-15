import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { RequestActivity, useRequestActivity } from "../src/components/RequestActivity";
import { REQUEST_OPERATIONS_LOCAL_KEY } from "../src/lib/requestOperations";
import { REQUEST_TRACKING_KEY } from "../src/lib/requestTracking";
import type { RequestOperationRecord, TrackedPimRequest } from "../src/lib/types";

const identity = { tenantId: "private-tenant", principalId: "private-principal", label: "Private account" };
const itemId = "directoryRole:private-role:/";
function operation(): RequestOperationRecord {
  const now = Date.now();
  return {
    ...identity, id: "private_operation", state: "running", action: "activate", targets: ["directoryRole"],
    startedAt: now, updatedAt: now, justification: "Private justification", ticketInfo: { ticketNumber: "Private ticket" },
    itemIds: [itemId], items: [{
      ...identity, itemId, itemName: "Private name", scopeLabel: "Private scope", itemType: "directoryRole",
      state: "sending", updatedAt: now
    }]
  };
}

function request(op: RequestOperationRecord): TrackedPimRequest {
  const now = new Date(op.startedAt).toISOString();
  return {
    ...identity, id: "private-tracked", requestId: "private-request", itemType: "directoryRole", itemId,
    operationId: op.id, itemName: "Private name", action: "activate", requestedAt: now, updatedAt: now, checkCount: 0,
    status: "pendingApproval"
  };
}

let root: Root;
beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  document.body.innerHTML = '<div id="root"></div>';
  root = createRoot(document.querySelector("#root")!);
  if (!HTMLDialogElement.prototype.showModal) HTMLDialogElement.prototype.showModal = function () { this.open = true; };
});
afterEach(() => {
  act(() => root.unmount());
  vi.useRealTimers();
  vi.unstubAllGlobals();
  document.body.innerHTML = "";
});

describe("request progress and identity changes", () => {
  test("a restart shows only status until the original account returns, then hides details on sign-out", async () => {
    const op = operation();
    const props = { operations: [op], tracked: [request(op)] };
    await act(async () => root.render(<RequestActivity {...props} />));
    await act(async () => document.querySelector<HTMLButtonElement>(".request-activity-heading button")!.click());
    expect(document.body.textContent).toContain("Awaiting approval");
    expect(document.querySelector('[role="progressbar"]')).toBeNull();
    expect(document.body.innerHTML.toLowerCase()).not.toContain("private");
    expect(document.querySelector("article, details")).toBeNull();
    await act(async () => root.render(<RequestActivity {...props} identity={identity} />));
    expect(document.body.textContent).toContain("Private name");
    expect(document.body.textContent).toContain("Private justification");
    expect(document.body.textContent).toContain("Private ticket");
    await act(async () => root.render(<RequestActivity {...props} identity={{ ...identity, mismatch: true }} />));
    expect(document.body.innerHTML.toLowerCase()).not.toContain("private");
    expect(document.querySelector("dialog")).toBeNull();
    await act(async () => root.render(<RequestActivity {...props} identity={{ ...identity, tenantId: "different" }} />));
    expect(document.querySelector(".request-activity")).toBeNull();
    await act(async () => root.render(<RequestActivity {...props} mode="history" />));
    expect(document.querySelector(".request-activity")).toBeNull();
  });

  test("an actual partial result is the only source of a determinate progress value", async () => {
    const op = operation();
    const props = { operations: [op], tracked: [], identity };
    await act(async () => root.render(<RequestActivity {...props} />));
    expect(document.querySelector('[role="progressbar"]')?.hasAttribute("aria-valuenow")).toBe(false);
    op.itemIds.push("directoryRole:another:/");
    op.items!.push({ ...op.items![0], itemId: op.itemIds[1], state: "terminal",
      result: { itemId: op.itemIds[1], itemName: "Another", success: true, requestStatus: "active" } });
    await act(async () => root.render(<RequestActivity {...props} />));
    const meter = document.querySelector('[role="progressbar"]');
    expect(meter?.getAttribute("aria-valuenow")).toBe("1");
    expect(meter?.getAttribute("aria-valuemax")).toBe("2");
    expect(meter?.getAttribute("aria-valuetext")).toBe("1 of 2 confirmed");
  });
});

function ActivityHarness() {
  const activity = useRequestActivity();
  return <RequestActivity {...activity} identity={identity} />;
}

describe("request storage subscriptions", () => {
  test("newer storage events beat a stale opening snapshot with no reread or idle polling", async () => {
    type Change = (changes: Record<string, chrome.storage.StorageChange>, area: string) => void;
    let changed!: Change;
    const removeListener = vi.fn();
    const get = vi.fn(async () => ({}));
    let finish!: (value: unknown) => void;
    const sendMessage = vi.fn(() => new Promise<unknown>((resolve) => { finish = resolve; }));
    vi.stubGlobal("chrome", {
      runtime: { sendMessage },
      storage: { local: { get }, onChanged: { addListener: (listener: Change) => { changed = listener; }, removeListener } }
    });
    await act(async () => root.render(<ActivityHarness />));
    const op = operation();
    op.state = "complete";
    op.items![0].state = "terminal";
    const pending = request(op);
    await act(async () => changed({
      [REQUEST_OPERATIONS_LOCAL_KEY]: { newValue: [op] },
      [REQUEST_TRACKING_KEY]: { newValue: { version: 1, requests: [pending] } }
    }, "local"));
    await act(async () => finish({ success: true, data: [] }));
    expect(document.body.textContent).toContain("1 pending request");
    await act(async () => vi.advanceTimersByTimeAsync(120_000));
    expect(sendMessage).toHaveBeenCalledTimes(1);
    expect(get).toHaveBeenCalledTimes(1);
    await act(async () => changed({ [REQUEST_TRACKING_KEY]: { newValue: { version: 1, requests: [{
      ...pending, status: "scheduled", activeFrom: new Date(Date.now() + 1_000).toISOString()
    }] } } }, "local"));
    expect(document.querySelector('[role="progressbar"]')).toBeNull();
    await act(async () => vi.advanceTimersByTimeAsync(1_000));
    expect(document.querySelector('[role="progressbar"]')).toBeTruthy();
    await act(async () => vi.advanceTimersByTimeAsync(60_000));
    expect(document.querySelector('[role="progressbar"]')).toBeNull();
    expect(document.body.textContent).toContain("1 request needs attention");
    expect(sendMessage).toHaveBeenCalledTimes(1);
    expect(get).toHaveBeenCalledTimes(1);
    await act(async () => root.render(null));
    expect(removeListener).toHaveBeenCalledWith(changed);
    expect(vi.getTimerCount()).toBe(0);
  });

  test("losing the tracking store does not hide a running operation, and stalled work has a recovery check", async () => {
    const op = operation();
    const sendMessage = vi.fn(async () => ({ success: true, data: [op] }));
    const get = vi.fn(async () => ({})).mockRejectedValueOnce(new Error("Unavailable"));
    vi.stubGlobal("chrome", { runtime: { sendMessage }, storage: { local: { get } } });
    await act(async () => root.render(<ActivityHarness />));
    expect(document.body.textContent).toContain("temporarily unavailable");
    expect(document.querySelector('[role="progressbar"]')).toBeTruthy();
    await act(async () => vi.advanceTimersByTimeAsync(30_000));
    expect(sendMessage).toHaveBeenCalledTimes(2);
    expect(document.body.textContent).toContain("1 request in progress");
    expect(document.body.textContent).not.toContain("temporarily unavailable");
  });
});
