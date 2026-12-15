import { loadRequestOperations } from "./requestOperations";
import { activationItemIdentitiesMatch } from "./activationIdentity";
import type { RequestOperationRecord, PopupRequestMode, PopupTab, SortDirection, SortMode } from "./types";
import type { QuickFilter } from "./popupModel";
import { MAX_ACTIVATION_DURATION_HOURS, MIN_ACTIVATION_DURATION_HOURS } from "./duration";
import { sanitizeUserJustification } from "./justifications";
import { createStorageMutationLock } from "./storageMutation";

export const POPUP_DRAFT_KEY = "quickPimPopupDraft.v1";

const POPUP_DRAFT_TTL_MS = 24 * 60 * 60 * 1000;
export const MAX_SELECTED_IDS = 100;
const MAX_ITEM_ID_LENGTH = 512;
export const MAX_SEARCH_LENGTH = 120;
const MAX_TICKET_FIELD_LENGTH = 128;
const MAX_IDENTITY_FIELD_LENGTH = 128;
const MAX_FUTURE_CLOCK_SKEW_MS = 5 * 60 * 1000;
const withPopupDraftMutationLock = createStorageMutationLock("quickPimPopupDraftMutation");

const POPUP_TABS: PopupTab[] = ["all", "directoryRole", "pimGroup", "azureRole", "bundles"];
const SORT_MODES: SortMode[] = ["name", "lastUsed", "activationCount", "scope"];
const SORT_DIRECTIONS: SortDirection[] = ["ascending", "descending"];
const QUICK_FILTERS: QuickFilter[] = ["active", "pending"];

export interface PopupDraft {
  updatedAt: number;
  submittedOperationId?: string;
  tab: PopupTab;
  search: string;
  sortMode: SortMode;
  sortDirection: SortDirection;
  quickFilters: QuickFilter[];
  selectedIds: string[];
  durationHours: number;
  justification: string;
  ticketSystem: string;
  ticketNumber: string;
  isActivationReviewOpen: boolean;
  requestMode?: PopupRequestMode;
  tenantId?: string;
  principalId?: string;
}

export type PopupDraftInput = Omit<PopupDraft, "updatedAt" | "quickFilters" | "sortDirection"> & {
  updatedAt?: number;
  quickFilters?: QuickFilter[];
  sortDirection?: SortDirection;
};

export async function loadPopupDraft(now = Date.now()): Promise<PopupDraft | undefined> {
  const result = await chrome.storage.local.get(POPUP_DRAFT_KEY);
  const draft = sanitizePopupDraft(result[POPUP_DRAFT_KEY], now);
  if (draft?.selectedIds.length) {
    const operations = await loadRequestOperations();
    const submitted = operations.some((operation) => operation.id === draft.submittedOperationId
      || (["running", "uncertain"].includes(operation.state) && draftMatchesOperation(draft, operation)));
    if (submitted) return { ...draft, selectedIds: [], isActivationReviewOpen: false, requestMode: undefined, justification: "", ticketSystem: "", ticketNumber: "" };
  }
  return draft;
}

export async function savePopupDraft(draft: PopupDraftInput, now = Date.now()): Promise<void> {
  const safeDraft = sanitizePopupDraft({ ...draft, updatedAt: now }, now);
  const storage = chrome.storage.local;
  return withPopupDraftMutationLock(async () => {
    if (!safeDraft || !hasPopupDraftContent(safeDraft)) {
      await storage.remove(POPUP_DRAFT_KEY);
      return;
    }
    await storage.set({ [POPUP_DRAFT_KEY]: safeDraft });
  });
}

// A review in Settings may race a popup opened in another window. Compare
// inside the same lock as normal popup writes before replacing its draft.
export async function savePopupDraftIfUnchanged(
  draft: PopupDraftInput, expected: PopupDraft | undefined, now = Date.now()
): Promise<boolean> {
  const next = sanitizePopupDraft({ ...draft, updatedAt: now }, now);
  if (!next?.selectedIds.length || next.selectedIds.length !== draft.selectedIds.length) {
    throw new Error("This request cannot be prepared safely. Select the item in the popup.");
  }
  return withPopupDraftMutationLock(async () => {
    const current = await loadPopupDraft(now);
    if (JSON.stringify(current) !== JSON.stringify(expected)) return false;
    await chrome.storage.local.set({ [POPUP_DRAFT_KEY]: next });
    return true;
  });
}

export async function clearPopupDraft(): Promise<void> {
  const storage = chrome.storage.local;
  return withPopupDraftMutationLock(() => storage.remove(POPUP_DRAFT_KEY));
}

export async function clearSubmittedPopupDraft(operation: Pick<RequestOperationRecord, "id" | "itemIds" | "action" | "justification" | "durationHours" | "tenantId" | "principalId" | "ticketInfo">): Promise<void> {
  const storage = chrome.storage.local;
  await withPopupDraftMutationLock(async () => {
    // Read the raw draft here: loadPopupDraft deliberately hides submitted
    // selections and would prevent this cleanup after the popup disappeared.
    const stored = await storage.get(POPUP_DRAFT_KEY);
    const draft = sanitizePopupDraft(stored[POPUP_DRAFT_KEY]);
    if (!draft || !draftMatchesOperation(draft, operation)) return;
    await storage.remove(POPUP_DRAFT_KEY);
  });
}

function draftMatchesOperation(draft: PopupDraft, operation: Pick<RequestOperationRecord, "itemIds" | "action" | "justification" | "durationHours" | "tenantId" | "principalId" | "ticketInfo">): boolean {
  return draft.selectedIds.length === operation.itemIds.length
    && draft.requestMode === operation.action
    && (draft.tenantId || "").toLowerCase() === (operation.tenantId || "").toLowerCase()
    && (draft.principalId || "").toLowerCase() === (operation.principalId || "").toLowerCase()
    && draft.justification.trim() === (operation.justification || "").trim()
    && draft.ticketSystem.trim() === (operation.ticketInfo?.ticketSystem || "").trim()
    && draft.ticketNumber.trim() === (operation.ticketInfo?.ticketNumber || "").trim()
    && (operation.action !== "activate" || draft.durationHours === operation.durationHours)
    && draft.selectedIds.every((id) => operation.itemIds.some((submitted) => activationItemIdentitiesMatch(id, submitted)));
}

export function sanitizePopupDraft(value: unknown, now = Date.now()): PopupDraft | undefined {
  if (!isRecord(value)) {
    return undefined;
  }

  const updatedAt = typeof value.updatedAt === "number" && Number.isFinite(value.updatedAt) ? value.updatedAt : 0;
  if (!updatedAt || now - updatedAt > POPUP_DRAFT_TTL_MS || updatedAt - now > MAX_FUTURE_CLOCK_SKEW_MS) {
    return undefined;
  }

  const selectedIds = sanitizeSelectedIds(value.selectedIds);
  const tenantId = selectedIds.length ? sanitizeString(value.tenantId, MAX_IDENTITY_FIELD_LENGTH) : "";
  const principalId = selectedIds.length ? sanitizeString(value.principalId, MAX_IDENTITY_FIELD_LENGTH) : "";
  const sortMode = isSortMode(value.sortMode) ? value.sortMode : "name";
  const draft: PopupDraft = {
    updatedAt,
    ...(typeof value.submittedOperationId === "string" && /^[a-zA-Z0-9_-]{1,100}$/.test(value.submittedOperationId) ? { submittedOperationId: value.submittedOperationId } : {}),
    tab: isPopupTab(value.tab) ? value.tab : "all",
    search: sanitizeString(value.search, MAX_SEARCH_LENGTH),
    sortMode,
    sortDirection: isSortDirection(value.sortDirection) ? value.sortDirection : defaultSortDirection(sortMode),
    quickFilters: sanitizeQuickFilters(value.quickFilters),
    selectedIds,
    durationHours: sanitizeDuration(value.durationHours),
    justification: selectedIds.length ? sanitizeUserJustification(value.justification) : "",
    ticketSystem: selectedIds.length ? sanitizeString(value.ticketSystem, MAX_TICKET_FIELD_LENGTH) : "",
    ticketNumber: selectedIds.length ? sanitizeString(value.ticketNumber, MAX_TICKET_FIELD_LENGTH) : "",
    isActivationReviewOpen: Boolean(value.isActivationReviewOpen && selectedIds.length),
    ...(selectedIds.length && isPopupRequestMode(value.requestMode) ? { requestMode: value.requestMode } : {}),
    ...(tenantId ? { tenantId } : {}),
    ...(principalId ? { principalId } : {})
  };

  return hasPopupDraftContent(draft) ? draft : undefined;
}

export function hasPopupDraftContent(draft: PopupDraftInput): boolean {
  return Boolean(
    draft.selectedIds.length ||
      draft.search.trim() ||
      draft.tab !== "all" ||
      draft.sortMode !== "name" ||
      draft.sortDirection === "descending" ||
      draft.quickFilters?.length
  );
}

function sanitizeQuickFilters(value: unknown): QuickFilter[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return [...new Set(value.filter((item): item is QuickFilter => typeof item === "string" && QUICK_FILTERS.includes(item as QuickFilter)))];
}

function sanitizeSelectedIds(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const seen = new Set<string>();
  const result: string[] = [];
  for (const item of value) {
    const safeItem = sanitizeString(item, MAX_ITEM_ID_LENGTH);
    if (!safeItem || seen.has(safeItem.toLowerCase())) {
      continue;
    }
    seen.add(safeItem.toLowerCase());
    result.push(safeItem);
    if (result.length >= MAX_SELECTED_IDS) {
      break;
    }
  }
  return result;
}

function sanitizeDuration(value: unknown): number {
  const numeric = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(numeric)) {
    return MIN_ACTIVATION_DURATION_HOURS;
  }
  return Math.min(
    MAX_ACTIVATION_DURATION_HOURS,
    Math.max(MIN_ACTIVATION_DURATION_HOURS, Math.round(numeric * 2) / 2)
  );
}

function sanitizeString(value: unknown, maxLength: number): string {
  return typeof value === "string" ? value.trim().slice(0, maxLength) : "";
}

function isPopupTab(value: unknown): value is PopupTab {
  return typeof value === "string" && POPUP_TABS.includes(value as PopupTab);
}

function isSortMode(value: unknown): value is SortMode {
  return typeof value === "string" && SORT_MODES.includes(value as SortMode);
}

function isSortDirection(value: unknown): value is SortDirection {
  return typeof value === "string" && SORT_DIRECTIONS.includes(value as SortDirection);
}

function defaultSortDirection(sortMode: SortMode): SortDirection {
  return sortMode === "lastUsed" || sortMode === "activationCount" ? "descending" : "ascending";
}

function isPopupRequestMode(value: unknown): value is PopupRequestMode {
  return value === "activate" || value === "deactivate";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}
