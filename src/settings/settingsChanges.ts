import { mergeRestoredTrackedRequests } from "../lib/requestTracking";
import {
  MAX_ALIASES, MAX_ALIAS_LENGTH, MAX_BUNDLES, MAX_BUNDLE_ITEMS, MAX_BUNDLE_NAME_LENGTH, MAX_ITEM_ID_LENGTH, MAX_SAVED_JUSTIFICATIONS
} from "../lib/settings";
import type { QuickPimBundle, QuickPimSettings, TrackedPimRequestStore } from "../lib/types";

// Run these checks against the latest snapshot on every compare-and-set retry.
// Storage normalizers deliberately bound imported data and can truncate arrays.
export function setAliasValue(latest: QuickPimSettings, identity: string, value: string): QuickPimSettings {
  if (!Object.hasOwn(latest.aliasesByItemId, identity) && Object.keys(latest.aliasesByItemId).length >= MAX_ALIASES)
    throw new Error(`The limit is ${MAX_ALIASES} aliases. Remove one before adding another.`);
  if (identity.length > MAX_ITEM_ID_LENGTH || value.length > MAX_ALIAS_LENGTH)
    throw new Error("The alias or item identifier is too long to save.");
  return { ...latest, aliasesByItemId: { ...latest.aliasesByItemId, [identity]: value } };
}

export function saveReason(latest: QuickPimSettings, value: string, original?: string): QuickPimSettings {
  const values = latest.savedJustifications;
  if (original && !values.includes(original)) throw new Error("This reason changed elsewhere. Review the saved reasons and try again.");
  if (values.some((item) => item !== original && item.toLowerCase() === value.toLowerCase()))
    throw new Error("That reason is already saved.");
  if (!original && values.length >= MAX_SAVED_JUSTIFICATIONS)
    throw new Error(`The limit is ${MAX_SAVED_JUSTIFICATIONS} saved reasons. Remove one before adding another.`);
  return { ...latest, savedJustifications: original ? values.map((item) => item === original ? value : item) : [value, ...values] };
}

export function saveBundleDraft(latest: QuickPimSettings, bundle: QuickPimBundle, original?: QuickPimBundle): QuickPimSettings {
  if (bundle.name.length > MAX_BUNDLE_NAME_LENGTH || bundle.itemIds.length > MAX_BUNDLE_ITEMS ||
      bundle.itemIds.some((id) => !id.trim() || id.length > MAX_ITEM_ID_LENGTH))
    throw new Error("A bundle name, item count or item identifier exceeds the storage limit.");
  const existing = latest.bundles.find((item) => item.id === bundle.id);
  if (JSON.stringify(existing) !== JSON.stringify(original))
    throw new Error("This bundle changed elsewhere. Reopen it before saving.");
  if (!original && latest.bundles.length >= MAX_BUNDLES)
    throw new Error(`The limit is ${MAX_BUNDLES} bundles. Remove one before adding another.`);
  return { ...latest, bundles: original
    ? latest.bundles.map((item) => item.id === bundle.id ? bundle : item)
    : [bundle, ...latest.bundles] };
}

export function previewBackup(current: QuickPimSettings, saved: TrackedPimRequestStore,
  incoming: QuickPimSettings, requests: TrackedPimRequestStore) {
  const merged = mergeRestoredTrackedRequests(saved, requests);
  function compare(label: string, before: object, after: object) {
    const next = new Map(Object.entries(after));
    const previous = new Map(Object.entries(before));
    let added = 0, replaced = 0, retained = 0, removed = 0;
    for (const [key, value] of next) {
      if (!previous.has(key)) added++;
      else if (JSON.stringify(previous.get(key)) !== JSON.stringify(value)) replaced++;
      else retained++;
    }
    for (const key of previous.keys()) if (!next.has(key)) removed++;
    return { label, added, retained, replaced, removed };
  }
  const byId = (rows: { id: string }[]) => Object.fromEntries(rows.map((item) => [item.id, item]));
  const byValue = (rows: string[]) => Object.fromEntries(rows.map((value, index) => [value, index]));
  return [
    compare("Preferences", current.preferences, incoming.preferences),
    compare("Aliases", current.aliasesByItemId, incoming.aliasesByItemId),
    compare("Favorites", byValue(current.favoriteItemIds), byValue(incoming.favoriteItemIds)),
    compare("Bundles", byId(current.bundles), byId(incoming.bundles)),
    compare("Saved reasons", byValue(current.savedJustifications), byValue(incoming.savedJustifications)),
    compare("Recent reasons", byValue(current.recentJustifications), byValue(incoming.recentJustifications)),
    compare("Usage", current.usageStatsByItemId, incoming.usageStatsByItemId),
    compare("Activity", byId(current.activityHistory), byId(incoming.activityHistory)),
    compare("Activations", byId(current.activationHistory), byId(incoming.activationHistory)),
    compare("Requests", byId(saved.requests), byId(merged.requests))
  ].filter((row) => row.added || row.retained || row.removed || row.replaced);
}
