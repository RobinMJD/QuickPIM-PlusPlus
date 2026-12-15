import { AccessIcon } from "../components/AccessIcon";
import { useEffect, useMemo, useState } from "react";
import { buildTargetCacheKeys, buildTokenCacheKey, hasRequiredPortalToken, type AccessCapabilityItem } from "../lib/access";
import { APP_VERSION } from "../lib/appMetadata";
import { DEFAULT_ACTIVE_CACHE_TTL_MS, getTargetEntriesFromCache } from "../lib/cache";
import { formatLocalDateTime } from "../lib/dateFormat";
import { getIdentityContext, type IdentityContext } from "../lib/identityContext";
import { getActivationItemIdentity } from "../lib/activationIdentity";
import { SCHEDULE_START_CONFIRMATION_MS, getEffectiveTrackedRequestStatus, trackedRequestMatchesTokenIdentity, trackedRequestStatusLabel } from "../lib/requestTracking";
import { tabLabel } from "../lib/popupModel";
import { buildFeatureCacheKey, getEnabledRoleFeatures } from "../lib/settings";
import type { AccessSetupTarget, QuickPimDataCache, QuickPimSettings, TokenStatus, TrackedPimRequest } from "../lib/types";

export type SettingsTab = "home" | "role-access" | "appearance" | "aliases" | "activation" | "justifications" | "bundles" | "activity" | "sync" | "diagnostics" | "backup" | "reset" | "about";

function SettingsNavIcon({ tab }: { tab: SettingsTab }) {
  const pathByTab: Record<SettingsTab, string[]> = {
    home: ["M3 11.5 12 4l9 7.5", "M5 10.5V20h14v-9.5", "M9 20v-6h6v6"],
    "role-access": ["M12 3l7 3v5c0 4.5-2.8 8.1-7 10-4.2-1.9-7-5.5-7-10V6l7-3z", "M9.5 12.5l1.8 1.8 3.8-4.4"],
    appearance: ["M3 5h18v12H3z", "M8 21h8", "M12 17v4"],
    activation: ["M12 3v3", "M12 18v3", "M6.6 6.6l2.1 2.1", "M15.3 15.3l2.1 2.1", "M5 12h3", "M16 12h3", "M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6z"],
    activity: ["M4 19h16", "M7 16V8", "M12 16V5", "M17 16v-6"],
    aliases: ["M4 7h16", "M7 4v6", "M17 4v6", "M6 14h7", "M6 18h11"],
    justifications: ["M6 4h9l3 3v13H6z", "M14 4v4h4", "M9 12h6", "M9 16h6"],
    bundles: ["M5 7h14v5H5z", "M7 12v5h10v-5", "M9 7V5h6v2"],
    sync: ["M7 7a5 5 0 0 1 8.6-3.5L18 6", "M17 17a5 5 0 0 1-8.6 3.5L6 18", "M18 2v4h-4", "M6 22v-4h4"],
    diagnostics: ["M4 5h16", "M4 12h16", "M4 19h16", "M8 5v14", "M16 5v14"],
    backup: ["M5 5h14v14H5z", "M8 9h8", "M8 13h8", "M8 17h5"],
    reset: ["M4 7h16", "M9 7V4h6v3", "M7 7l1 14h8l1-14", "M10 11v6", "M14 11v6"],
    about: ["M12 17v-5", "M12 8h.01", "M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20z"]
  };
  return (
    <span className="settings-nav-icon" aria-hidden="true">
      <svg viewBox="0 0 24 24">
        {pathByTab[tab].map((path) => (
          <path d={path} key={path} />
        ))}
      </svg>
    </span>
  );
}

const sections: Array<[string, SettingsTab[]]> = [
  ["Workspace", ["home", "role-access", "activity", "bundles"]],
  ["Preferences", ["appearance", "activation", "aliases"]],
  ["Support", ["sync", "diagnostics", "about"]]
];
const names: Record<SettingsTab, string> = {
  home: "Overview", "role-access": "Access", activity: "Activity", bundles: "Bundles",
  appearance: "Appearance", activation: "Requests", aliases: "Names & reasons", justifications: "Justifications",
  sync: "Data & sync", backup: "Backup & restore", reset: "Reset", diagnostics: "Diagnostics", about: "About"
};
const subpages: Partial<Record<SettingsTab, SettingsTab[]>> = {
  aliases: ["aliases", "justifications"],
  sync: ["sync", "backup", "reset"]
};
const sectionFor = (tab: SettingsTab) => tab === "justifications" ? "aliases" : tab === "backup" || tab === "reset" ? "sync" : tab;
type NavigationProps = { tab: SettingsTab; onSelect: (tab: SettingsTab) => void };

export function SettingsNavigation({ tab, onSelect }: NavigationProps) {
  const section = sectionFor(tab);
  return (
    <nav className="settings-nav" aria-label="Settings sections">
      <h1><img src="/img/QuickPim48.png" alt="" width="30" height="30" />QuickPIM++<span className="sr-only"> Settings</span></h1>
      <select className="select compact-nav" aria-label="Settings page" value={section}
        onChange={(event) => onSelect(event.target.value as SettingsTab)}>
        {sections.map(([title, tabs]) => <optgroup key={title} label={title}>
          {tabs.map((item) => <option key={item} value={item}>{names[item]}</option>)}
        </optgroup>)}
      </select>
      {sections.map(([title, tabs]) => (
        <div className="settings-nav-group" key={title}>
          <p className="settings-nav-heading">{title}</p>
          {tabs.map((item) => (
            <button key={item} aria-current={section === item ? "page" : undefined}
              className={section === item ? "active" : ""} onClick={() => onSelect(item)}>
              <SettingsNavIcon tab={item} />
              <span>{names[item]}</span>
            </button>
          ))}
        </div>
      ))}
      <span className="workspace-version">v{APP_VERSION}</span>
    </nav>
  );
}

export function SettingsSubnav({ tab, onSelect }: NavigationProps) {
  const section = sectionFor(tab);
  const pages = subpages[section];
  if (!pages) return null;
  return <nav className="workspace-subnav" aria-label={names[section]}>
    {pages.map((item) => <button key={item} aria-current={tab === item ? "page" : undefined}
      onClick={() => onSelect(item)}>{item === "aliases" ? "Names & aliases" : item === "sync" ? "Browser sync" : names[item]}</button>)}
  </nav>;
}

export function AccountHeader({ identity }: { identity: IdentityContext }) {
  const initials = identity.principalName?.split("@")[0].split(/[._ -]+/).slice(0, 2).map((part) => part[0]).join("").toUpperCase();
  return <header className="workspace-account">
    <span><SettingsNavIcon tab="role-access" />{identity.mismatch ? "Accounts differ" : identity.tenantId ? `Tenant ${identity.tenantId}` : "Microsoft access"}</span>
    <span>{identity.mismatch ? "Reconnect using one account" : identity.principalName || identity.label || "No account linked"}
      {initials && !identity.mismatch ? <b aria-hidden="true">{initials}</b> : null}
    </span>
  </header>;
}

export function SourceOverview({ sources, tokenStatus, busy, onCheck, onRecover, interactionRequired, onNavigate }: {
  sources: AccessCapabilityItem[];
  tokenStatus: TokenStatus | null;
  busy: boolean;
  onCheck: (target: AccessSetupTarget) => void;
  onRecover: (target: AccessSetupTarget) => void;
  interactionRequired: boolean;
  onNavigate: (tab: SettingsTab) => void;
}) {
  if (!tokenStatus) return <p className="muted" role="status">Reading Microsoft access…</p>;
  if (!sources.length) return <p className="muted">No role sources enabled. <button className="workspace-link" onClick={() => onNavigate("appearance")}>Choose role sources</button></p>;
  // An untested token only needs its source checked, not another portal sign-in.
  const unverified = (source: AccessCapabilityItem) => source.status === "limited"
    && !source.lastError && hasRequiredPortalToken(source.target, tokenStatus);
  const needsRecovery = sources.filter((source) => source.status !== "ready" && !unverified(source));
  const readyNames = sources.filter((source) => source.status === "ready").map(({ label }) => label);
  const mismatch = getIdentityContext(tokenStatus).mismatch;
  return <>
    {mismatch ? <p className="message error" role="alert">Different Microsoft accounts or tenants were captured. Reconnect using one account before submitting requests.</p>
      : needsRecovery.length && !interactionRequired ? <div className="workspace-warning">
        <div><strong>{needsRecovery.map(({ label }) => label).join(", ")} · Access needs attention</strong>
          <p>{readyNames.length ? `Available now · ${readyNames.join(", ")}` : "Reconnect using your Microsoft account."}</p></div>
        <button className="btn" disabled={busy} onClick={() => onRecover(needsRecovery[0].target)}>Reconnect {needsRecovery[0].label}</button>
      </div> : null}
    <table className="workspace-sources" aria-label="Microsoft role sources">
      <thead><tr><th>Source</th><th>Status</th><th>Last checked</th><th aria-label="Action" /></tr></thead>
      <tbody>{sources.map((source) => {
        const ready = source.status === "ready";
        const last = [source.lastFailureAt, source.lastSuccessAt].sort().reverse().find(Boolean);
        const canCheck = ready || unverified(source);
        const action = canCheck ? "Check status" : "Reconnect";
        return <tr key={source.target}>
          <th scope="row"><AccessIcon type={source.target} />{source.label}</th>
          <td><span className={ready ? "workspace-badge ready" : canCheck ? "workspace-badge unchecked" : "workspace-badge warning"} title={source.detail}>
            {ready ? "Ready" : canCheck ? "Not checked" : source.status === "limited" ? "Limited" : "Sign-in needed"}</span></td>
          <td>{last ? <time dateTime={last}>{formatLocalDateTime(last)}</time> : "No checks yet"}</td>
          <td><button className="workspace-link" disabled={busy || interactionRequired} aria-label={`${action} for ${source.label}`}
            onClick={() => canCheck ? onCheck(source.target) : onRecover(source.target)}>{action}</button></td>
        </tr>;
      })}</tbody>
    </table>
  </>;
}

// Update the displayed state at a real schedule boundary. An idle Settings
// page without a pending start or end needs no interval or API call.
export function useRequestClock(requests: TrackedPimRequest[], cache?: QuickPimDataCache) {
  const [revision, tick] = useState(0);
  const now = useMemo(() => Date.now(), [revision, requests, cache]);
  useEffect(() => {
    let next = Infinity;
    const include = (at: number) => { if (at > now && at < next) next = at; };
    const windowFor = (entry: { activeFrom?: string; activeUntil?: string; status: string }) => {
      const start = Date.parse(entry.activeFrom || "");
      include(start);
      if (entry.status === "scheduled") include(start + SCHEDULE_START_CONFIRMATION_MS);
      include(Date.parse(entry.activeUntil || ""));
    };
    requests.forEach(windowFor);
    for (const entry of [cache?.active, ...Object.values(cache?.activeByTarget || {})]) {
      if (!entry) continue;
      include(entry.fetchedAt + DEFAULT_ACTIVE_CACHE_TTL_MS);
      for (const item of entry.items) if (item.status === "scheduled" || item.status === "pendingApproval") windowFor(item);
    }
    if (!Number.isFinite(next)) return;
    const timer = window.setTimeout(() => tick((value) => value + 1), Math.max(0, Math.min(2_147_483_647, next - Date.now())));
    return () => window.clearTimeout(timer);
  }, [requests, cache, now]);
  return now;
}

export function UpcomingAccess({ settings, tokenStatus, dataCache, requests, onNavigate }: {
  settings: QuickPimSettings; tokenStatus: TokenStatus | null; dataCache: QuickPimDataCache; requests: TrackedPimRequest[];
  onNavigate: (tab: SettingsTab) => void;
}) {
  const now = useRequestClock(requests, dataCache);
  const rows = useMemo(() => {
    const identity = getIdentityContext(tokenStatus);
    if (!tokenStatus || !identity.principalId || !identity.tenantId || identity.mismatch) return [];
    const targets = getEnabledRoleFeatures(settings);
    const entries = getTargetEntriesFromCache(dataCache, "active", targets, buildTargetCacheKeys(tokenStatus, targets), {
      legacyCacheKey: buildFeatureCacheKey(buildTokenCacheKey(tokenStatus), targets), now, freshTtlMs: DEFAULT_ACTIVE_CACHE_TTL_MS
    });
    const mine = requests.filter((request) => trackedRequestMatchesTokenIdentity(request, identity) && targets.includes(request.itemType));
    const rows = mine.flatMap((request) => {
      const status = getEffectiveTrackedRequestStatus(request, now);
      const unconfirmed = request.status === "scheduled" && status === "statusUnavailable";
      if (request.action !== "activate" || (!unconfirmed && !["submitted", "scheduled", "pendingApproval", "provisioning"].includes(status))) return [];
      return [{ id: request.id, name: request.itemName, scope: request.scopeLabel, type: request.itemType, status, from: request.activeFrom }];
    });
    for (const target of targets) {
      const cache = entries[target];
      if (!cache?.isFresh) continue;
      for (const item of cache.entry?.items || []) {
        if (item.status !== "scheduled" && item.status !== "pendingApproval") continue;
        if (item.principalId.toLowerCase() !== identity.principalId.toLowerCase()
            || (item.tenantId && item.tenantId.toLowerCase() !== identity.tenantId.toLowerCase())) continue;
        if (mine.some((request) => item.pendingApprovalRequestId ? request.requestId === item.pendingApprovalRequestId :
          request.itemId === getActivationItemIdentity(item) || request.itemId === item.id)) continue;
        if (Date.parse(item.activeUntil || "") <= now) continue;
        const start = Date.parse(item.activeFrom || "");
        const status = item.status === "scheduled" && start <= now
          ? now < start + SCHEDULE_START_CONFIRMATION_MS ? "provisioning" : "statusUnavailable" : item.status;
        rows.push({ id: getActivationItemIdentity(item), name: item.displayName, scope: item.scopeLabel, type: item.type, status, from: item.activeFrom });
      }
    }
    return rows.sort((a, b) => (Date.parse(a.from || "") || Infinity) - (Date.parse(b.from || "") || Infinity));
  }, [requests, dataCache, settings, tokenStatus, now]);

  return <section className="workspace-upcoming">
    <div className="panel-title-row">
      <h3>Upcoming access</h3>
      <button className="workspace-link" onClick={() => onNavigate("activity")}>Open activity <span aria-hidden="true">↗</span></button>
    </div>
    {rows.slice(0, 5).map((row) => <div key={row.id} className="workspace-upcoming-row">
      <AccessIcon type={row.type} tile />
      <div><strong>{row.name}</strong><p className="muted">{[tabLabel(row.type), row.scope].filter(Boolean).join(" · ")}</p></div>
      <span className={`request-status ${row.status}`}>{trackedRequestStatusLabel(row.status)}{row.status === "scheduled" && row.from ? ` · ${formatLocalDateTime(row.from)}` : ""}</span>
    </div>)}
    {!rows.length ? <p className="muted">No upcoming requests to show for this account.</p> : null}
    {rows.length > 5 ? <button className="workspace-link" onClick={() => onNavigate("activity")}>View all requests</button> : null}
    <button className="workspace-link" onClick={() => onNavigate("bundles")}>Manage bundles</button>
  </section>;
}
