# QuickPIM++ Privacy Policy

Effective date: December 22, 2026

QuickPIM++ is a local-first browser extension for activating Microsoft Entra Privileged Identity Management roles, Azure resource roles, and PIM-enabled groups.

## Data Processed By The Extension

QuickPIM++ may process the following data in your browser profile:

- Microsoft Graph and Azure Management bearer tokens captured from Microsoft first-party portal pages.
- Eligible and active PIM role, group, and Azure role assignment metadata for enabled QuickPIM++ features.
- Role, group, subscription, administrative unit, device, and scope display names learned from Microsoft APIs.
- Local aliases, favorites, bundles, saved justifications, recent justification history, usage counters, preferences, enabled feature choices, and cached activation data.
- Bounded request identifiers, lifecycle status, item metadata, local justification and ticket text, continuation links, and sanitized errors for PIM requests submitted through QuickPIM++.
- A random installation identifier, user-editable installation label, browser/platform label, app version, last-sync time, and source attribution for synchronized activity and usage.

## How Data Is Used

QuickPIM++ uses this data only to:

- Display eligible and active PIM assignments in the extension popup for features you have enabled.
- Resolve friendly display names for roles, groups, scopes, subscriptions, administrative units, and devices.
- Submit self-activation requests to Microsoft Graph or Azure Management APIs.
- Queue a follow-on activation to start after current PIM access expires when you use an extension action.
- Check unresolved QuickPIM++ request status and display clickable local request details.
- Optionally show browser notifications for request state changes and approaching activation expiry when you explicitly enable that setting.
- Store local preferences and convenience data such as aliases, favorites, justifications, bundles, and enabled features.
- Optionally synchronize a bounded subset of preferences, aliases, favorites, justifications, bundles, usage counters, and recent activity through Chrome Sync or Microsoft Edge Sync.
- Display public changelog information from the QuickPIM++ GitHub repository in Settings.
- Help investigate an issue when you enable advanced troubleshooting.

QuickPIM++ avoids fetching feature areas that are disabled in Preferences, and Access Setup only checks portal access required by enabled role features.

## Optional advanced troubleshooting

Advanced troubleshooting is off by default. Enable it under **Settings → Diagnostics** before reproducing an issue. It stays on for this browser profile until you turn it off, including after a browser restart. It can cover multiple accounts used in that profile.

QuickPIM++ records a timeline of its own API operations, response status and counts, timings, retries, session availability, recovery steps and warning states. Temporary labels link repeated activity for the same account or scoped role when identifiers are available. They change at least every 24 hours of recording and when you clear the log. The export includes the time you marked the incident, the extension version, browser family and major version, and a summary of access availability.

The timeline excludes tokens, credentials, cookies, headers, raw URLs, request and response bodies, account and role names, identifiers supplied by Microsoft, ticket details, justifications and free-text errors. It does not record your browsing activity. QuickPIM++ encrypts the events on your device before storing them. Local indexing uses timestamps, sizes and counts. The recording preference, temporary label key and logs are excluded from settings backups and browser sync.

Events expire after 24 hours. If the browser is closed or the device is asleep, cleanup resumes when the extension runs again. Exports exclude expired events. To limit disk use, QuickPIM++ keeps the newest 8,192 encrypted batches up to 24 MiB. Diagnostics warns you if the history is incomplete.

**Export last 24 hours** downloads a ZIP containing encrypted files. While recording, clicking the logo inside the popup five times within three seconds does the same. Only the developer holds the private key to read these files. You decide whether to share a report. Nothing is sent automatically. **Clear data** removes local troubleshooting history and keeps recording on. Turning recording off or resetting the extension also clears the history. Downloaded or previously shared copies are separate.

## Data Storage

Captured tokens are stored only in session storage and are cleared when the local browser session ends. Settings, learned names, aliases, favorites, justifications, bundles, cached role data, activity history, and bounded tracked-request records use local extension storage.

Request operations also retain a validated, token-free snapshot of never-sent items so work can continue after popup closure or a browser restart. Snapshots include account/tenant identifiers, role or group identifiers, scope, requested duration, justification, and ticket details. They are local only, excluded from browser sync and backups, and removed after a response is recorded. Completed operation metadata is bounded to 100 records for up to 30 days; nonterminal records expire after seven days. Only never-sent items may resume automatically, within 15 minutes and with access to the original account. Requests that may already have reached Microsoft are never automatically resent. The popup's request details and Settings → Activity show outcomes, including partial and uncertain results. A draft can be restored for the same Microsoft tenant and account. A saved selection with incomplete account identifiers is cleared. History shows summary information for the browser profile and hides request details when ownership cannot be verified.

On official Store installations, browser sync is enabled by default. A bounded subset of non-token convenience data may be stored in the signed-in browser account's extension sync service. Chrome Sync and Microsoft Edge Sync are separate services and do not synchronize directly with each other. Tokens, API caches, learned names, popup drafts, in-progress requests, and notification permission are never included. Sync can be disabled for each installation and its cloud copy can be deleted from Settings.

QuickPIM++ does not operate a developer-controlled backend service and does not send this local extension data to the developer.

If Microsoft rejects an early deactivation because of its five-minute minimum, QuickPIM++ can offer a single automatic retry. Choosing it stores the original activation identifiers, intended retry time, optional note/ticket details, and outcome only in local extension storage. Retry history expires after 24 hours; stored entries are cleaned on the next browser startup or retry-record change. These retry records are not synchronized or included in backups. You can cancel a waiting retry from the popup. Execution requires the same Microsoft account and an unchanged active assignment; unavailable access, interrupted or uncertain attempts, and missed retry windows stop without automatically opening sign-in pages.

## Data Sharing

QuickPIM++ sends activation and read requests only to Microsoft Graph and Azure Management APIs for the signed-in Microsoft tenant and scopes available to the current user.

The Settings home page may request public release or commit metadata from GitHub's public API to show the project changelog. Local extension data is not included in those GitHub requests.

QuickPIM++ does not sell, rent, or transfer user data to third parties.

## Permissions

QuickPIM++ requests the minimum browser permissions needed for its purpose:

- `storage` to keep local settings, aliases, learned names, cached data, session-only captured portal tokens, temporary recovery-tab identifiers, and the optional browser-account sync payload.
- `webRequest` to detect Microsoft portal requests containing usable Microsoft Graph or Azure Management bearer tokens.
- `tabGroups` to place extension-created portal-recovery pages in a labeled collapsed group; QuickPIM++ does not use it to reorganize unrelated tabs.
- `alarms` to refresh stale role data, check unresolved QuickPIM++ requests, expire optional troubleshooting events and run an explicitly accepted deactivation retry after Microsoft's minimum active duration.
- Optional `notifications`, requested only when enabled in Preferences, to report request status changes or approaching expiry.
- Access to `graph.microsoft.com` and `management.azure.com` to read PIM data and submit activation requests for enabled features.
- Access to `entra.microsoft.com` to support portal-driven token capture during Access Setup.
- Access to `api.github.com` to load public changelog data in Settings.

## User Control

Choose role sources and bundles under Settings → Appearance. Disabled sources are hidden in the popup and excluded from data refreshes and access checks.

You can clear captured tokens, learned names, tracked requests, recent justification history, and usage metrics from the Settings page.

You can disable Browser Sync independently on each installation, rename any installation shown in the sync list by its generated static ID, and delete the synchronized cloud copy. Backup & Restore remains available for moving data between Chrome and Edge or installations without native extension sync.

The full reset action attempts to purge the synchronized cloud copy, then clears local and session data. If the browser cannot confirm the cloud purge, QuickPIM++ records a durable pending-deletion marker, blocks restoration of stale synchronized data, and retries cloud cleanup later. Local reset completion does not mean cloud deletion has already succeeded.

You can also remove all local extension data by uninstalling QuickPIM++ from the browser.

## Contact

Keep troubleshooting ZIPs private. Do not attach them to public issues.

For questions, visit the [QuickPIM++ GitHub repository](https://github.com/RobinMJD/QuickPIM-PlusPlus).
