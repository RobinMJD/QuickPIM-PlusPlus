import { afterEach, describe, expect, test, vi } from "vitest";
import {
  DEFAULT_SETTINGS, MAX_ALIASES, MAX_ALIAS_LENGTH, MAX_BUNDLES, MAX_BUNDLE_ITEMS, MAX_SAVED_JUSTIFICATIONS
} from "../src/lib/settings";
import { previewBackup, saveBundleDraft, saveReason, setAliasValue } from "../src/settings/settingsChanges";
import { POPUP_DRAFT_KEY, loadPopupDraft, savePopupDraft, savePopupDraftIfUnchanged, type PopupDraftInput } from "../src/lib/popupDraft";
import { sanitizeTrackedRequestStore } from "../src/lib/requestTracking";
import type { TrackedPimRequest } from "../src/lib/types";

afterEach(() => vi.unstubAllGlobals());

describe("Settings list updates", () => {
  const bundle = { id: "one", name: "One", itemIds: ["directoryRole:reader:/"] };
  test("a full list accepts edits but never evicts another saved bundle", () => {
    const bundles = Array.from({ length: MAX_BUNDLES }, (_, i) => ({ ...bundle, id: String(i) }));
    const settings = { ...DEFAULT_SETTINGS, bundles };
    expect(() => saveBundleDraft(settings, bundle)).toThrow(/limit/);
    const edited = { ...bundles[0], name: "Updated" };
    const next = saveBundleDraft(settings, edited, bundles[0]);
    expect(next.bundles).toHaveLength(MAX_BUNDLES);
    expect(next.bundles[0]).toEqual(edited);
    expect(next.bundles.at(-1)).toEqual(bundles.at(-1));
    expect(() => saveBundleDraft(next, bundles[0], bundles[0])).toThrow(/changed elsewhere/);
  });
  test("preserves unavailable items and rejects an over-limit selection before normalization", () => {
    const itemIds = Array.from({ length: MAX_BUNDLE_ITEMS }, (_, i) => `directoryRole:removed-${i}:/`);
    expect(saveBundleDraft(DEFAULT_SETTINGS, { ...bundle, itemIds }).bundles[0].itemIds).toEqual(itemIds);
    expect(() => saveBundleDraft(DEFAULT_SETTINGS, { ...bundle, itemIds: [...itemIds, "pimGroup:g1:member"] })).toThrow(/limit/);
  });
  test("edits aliases and saved reasons at capacity without replacing other entries", () => {
    const aliasesByItemId = Object.fromEntries(Array.from({ length: MAX_ALIASES }, (_, i) => [`directoryRole:role-${i}:/`, String(i)]));
    const savedJustifications = Array.from({ length: MAX_SAVED_JUSTIFICATIONS }, (_, i) => `Review audit ${i}`);
    const settings = { ...DEFAULT_SETTINGS, aliasesByItemId, savedJustifications };
    expect(() => setAliasValue(settings, "directoryRole:new:/", "New")).toThrow(/limit/);
    expect(() => setAliasValue(settings, "directoryRole:role-0:/", "a".repeat(MAX_ALIAS_LENGTH + 1))).toThrow(/too long/);
    expect(setAliasValue(settings, "directoryRole:role-0:/", "Reader").aliasesByItemId["directoryRole:role-0:/"]).toBe("Reader");
    expect(() => saveReason(settings, "Review newly logged activities")).toThrow(/limit/);
    expect(() => saveReason(settings, "Review audit 1", "Review audit 0")).toThrow(/already saved/);
    expect(saveReason(settings, "Audit assets", savedJustifications[0]).savedJustifications).toEqual(["Audit assets", ...savedJustifications.slice(1)]);
    expect(() => saveReason(settings, "Audit assets", "Removed")).toThrow(/changed elsewhere/);
  });
});

test("restore preview preserves pending requests and shows removed entries and changed preferences", () => {
  const current = { ...DEFAULT_SETTINGS, aliasesByItemId: { reader: "Reader" } };
  const incoming = { ...DEFAULT_SETTINGS, preferences: { ...DEFAULT_SETTINGS.preferences, darkMode: !DEFAULT_SETTINGS.preferences.darkMode } };
  const request: TrackedPimRequest = {
    id: "directoryRole:req", requestId: "req", itemId: "directoryRole:reader:/", itemName: "Reader", itemType: "directoryRole",
    action: "activate", principalId: "account", tenantId: "tenant", status: "pendingApproval", checkCount: 0,
    requestedAt: new Date().toISOString(), updatedAt: new Date().toISOString()
  };
  const saved = sanitizeTrackedRequestStore({ version: 1, requests: [request] });
  const preview = previewBackup(current, saved, incoming, { version: 1, requests: [] });
  expect(preview).toEqual(expect.arrayContaining([
    expect.objectContaining({ label: "Preferences", replaced: 1 }),
    expect.objectContaining({ label: "Aliases", removed: 1 }),
    expect.objectContaining({ label: "Requests", retained: 1, removed: 0 })
  ]));
});

test("a popup edit during a Settings handoff wins even with an identical timestamp", async () => {
  const state: Record<string, unknown> = {};
  const storage = {
    get: async (key: string) => ({ [key]: state[key] }),
    set: async (patch: Record<string, unknown>) => Object.assign(state, patch),
    remove: async (key: string) => { delete state[key]; }
  };
  vi.stubGlobal("chrome", { storage: { local: storage, session: storage } });
  const now = Date.now();
  const draft: PopupDraftInput = {
    selectedIds: ["directoryRole:reader:/"], tab: "directoryRole", sortMode: "name", search: "", requestMode: "activate",
    durationHours: 1, tenantId: "tenant", principalId: "account", isActivationReviewOpen: true,
    justification: "Review policy approvals", ticketNumber: "", ticketSystem: ""
  };
  await savePopupDraft(draft, now);
  const expected = await loadPopupDraft(now);
  await savePopupDraft({ ...draft, justification: "Updated in the popup" }, now);
  expect(await savePopupDraftIfUnchanged(draft, expected, now)).toBe(false);
  expect(state[POPUP_DRAFT_KEY]).toMatchObject({ justification: "Updated in the popup" });
  expect(await savePopupDraftIfUnchanged(draft, await loadPopupDraft(now), now)).toBe(true);
  expect(state[POPUP_DRAFT_KEY]).toMatchObject({ justification: draft.justification });
});
