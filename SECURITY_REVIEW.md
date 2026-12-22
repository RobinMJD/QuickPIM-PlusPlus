# QuickPIM++ Security Review

Reviewed for v2.21.0.

## v2.21.0 Optional encrypted troubleshooting

Recording is off by default. The extension records only structured summaries, with temporary labels for accounts and scoped roles. Capturing a response requires the same recording session that began the call. Clearing the log invalidates pending writes. Disabling recording and resetting the extension erase local troubleshooting data.

QuickPIM++ encrypts events locally with age-encryption before storing them. A user can download the encrypted files as a ZIP assembled with fflate. The private key stays outside the extension. This release adds no browser permission or upload service.

## v2.20.1 Session refresh and approval checks

When Microsoft renews a session, QuickPIM++ discards responses tied to the previous credentials and rechecks the affected sources. Each source must pass both eligibility and active assignment checks for the current session before its recovery tabs can close. The new retry path only reads data and cannot resubmit a PIM request.

The approval label requires an explicit policy match for the selected role or group relationship. Microsoft still enforces the applicable policy at submission. This update adds no permissions or dependencies.

## v2.20.0 Access and request isolation

The popup restores sensitive draft fields only for a matching tenant and account. Activity hides details when it cannot verify ownership. A failed status check keeps the last verified state and prevents conflicting submissions. Scheduled access requires a matching active assignment before deactivation is available.

The background worker separates status and eligibility refreshes, rejects stale responses after a credential change and rechecks policy before resuming unsent work. Automatic read retries are bounded. Requests with unknown write outcomes are never automatically resubmitted. Source icons ship with the extension. These changes add no browser permissions or remote code.

## v2.19.0 Per-request Approval Refresh

The approval control reads the selected request with the matching tenant and principal. When needed, it checks active assignments in the matching group or role scope and updates the corresponding row. Unrelated requests and assignments retain their existing state. The control uses the existing Microsoft API permissions and does not submit a new PIM request. The development-only WebSocket dependency was updated to address [GHSA-37g9-w4hg-h9qr](https://github.com/advisories/GHSA-37g9-w4hg-h9qr).

## v2.18.23 Request and Data Integrity Review

The review covered extension permissions, token handling, Microsoft API requests, activation and deactivation, request progress and recovery, settings and sync, and the release pipeline. Active-assignment evidence can confirm a request after a partial provider failure. Request reconciliation matches the tenant, principal and target, and older deactivations or continuations cannot replace a newer request's state. Invalid collection and schedule responses are handled before they can clear cached results or interrupt tracking.

Reset keeps the browser-sync deletion marker through interruption and retries a pending deletion before restoring synced data. The release ZIP uses UTC timestamps, and canceled release jobs cannot start Store submission. This update adds no browser permissions or dependencies.

## v2.18.22 Approval-State Reconciliation

Newly observed PIM activations reconcile pending request tracking with the same tenant, principal, role/scope or group relationship, schedule identifier when available, and activation window. Older activations, direct assignments, ambiguous matches, future continuations and terminal requests do not confirm a pending activation. Tracking updates persist across popup closure; stale pending responses and older concurrent polls cannot overwrite an established activation. The completion timestamp remains stable so notices expire once. Background assignment reads retain the token's tenant identity. No permissions or privileged write retries are added. Regression checks use synthetic accounts and offline Microsoft responses, including an unchanged request endpoint that continues returning PendingApproval after the activation becomes visible.

The build and test tools use a checked-in, restricted picomatch fork to address [GHSA-fc5q-39xc-vjpf](https://github.com/advisories/GHSA-fc5q-39xc-vjpf). The parser rejects repeated extglobs and disables raw regex plus and star quantifier handling. Tests verify that Vite, Vitest, tinyglobby and fdir resolve the restricted parser and that ordinary file discovery still works. This dependency is development-only.

## v2.18.21 Full Application Review

The source review covered permissions, token capture and storage, runtime messages, API destinations, request journals and recovery, scopes and accounts, settings and browser sync, imports and reset, notifications, UI lifecycle, dependencies, and release workflows. No confirmed exploitable vulnerability was found in the reviewed baseline; this is not a guarantee against undiscovered issues or evidence of live tenant behavior.

Deactivation no longer inherits activation-only mandatory fields. Extension requests verify the original live activation before sending, including after restart, and completed deactivations reconcile matching activation history. Missing Azure policy data stays unresolved; explicit policy lookups verify the selected account and tenant before fetching. The request journal records sending only at the actual mutation boundary, so failed validation reads remain definitely unsent while ambiguous writes remain protected against replay. Microsoft request deadlines include response-body consumption and propagate cancellation.

Settings and their revision are read atomically; concurrent settings events take priority over earlier reads, including resets. History clearing and restore preserve active and unresolved tracking. Draft matching includes account, scope, duration, reason, and ticket parameters; failed draft reads cannot overwrite unseen saved work. Recovery tab IDs are owned by a browser session and reconstructed from exact journey markers after restart. JWT display claims decode as UTF-8. The active eligibility overlay retains the original activation start time for disable retry scheduling.

Idle popup request polling slows to thirty seconds and switches back to three seconds when work arrives. Terminal disable notices expire after ten seconds while their local history remains accessible in Settings. Privacy and activation-field descriptions match the implementation. No permissions or dependencies are added.

## v2.18.20 Progress and Notice Lifecycle

Expanded progress uses a native dialog with bounded scrolling and browser focus/Escape handling. Completed popup notices expire after ten seconds; acknowledgement and expiry retain the execution journal and Activity history. Pending approvals, scheduled requests, uncertain writes, and unavailable tracking remain unresolved. Role rows retain submission and bounded assignment-confirmation phases, including after approval; unresolved older writes remain duplicate-protected. Session token changes refresh the popup identity and clear stale account data before loading the new account. These changes do not add permissions, dependencies, automatic privileged writes, or write retries. Synthetic browser regressions verify account switching, popup closure, restart recovery, completion expiry, partial requests, keyboard access, and status-refresh transitions.

## v2.18.19 Request UI Recovery

The popup acknowledges a finished bundle only after all item outcomes have actually been visible, excluding the area covered by the pinned action footer. Open or focused result details survive the arrival of new work. Account changes reset local disclosure state; the existing tenant/principal journal filter remains authoritative. Accepted writes whose status tracking is unavailable remain unresolved and duplicate-protected until tracking recovers. Status-read and acknowledgement failures preserve the journal and expose a recoverable UI notice. This change adds no permissions, dependencies, tokens, or Microsoft write paths. Browser tests use synthetic accounts and offline API responses.

## v2.18.18 Popup Result Acknowledgement

Viewed final results receive a bounded local timestamp under the existing journal mutation lock. Acknowledgement never deletes the operation, changes its execution checkpoint, extends its retention timestamp, or removes Activity history. Pending approval, provisioning, scheduled, unknown, and unavailable outcomes stay visible. The upgrade migration acknowledges only existing final results from versions before v2.18.18. No permissions, token handling, Microsoft writes, or sync data are added.

## v2.18.16 Background Request Review

Activation, deactivation, bundles, and access extensions hand off to durable background operations before the UI confirms startup. Stored snapshots exclude tokens and raw API objects. Account, tenant, role/group, scope, duration, justification, and ticket details are isolated from later popup drafts. Conflicting in-flight, pending approval, and uncertain operations remain guarded per account and item/scope; unrelated requests can proceed.

After restart, only items durably recorded as prepared and never sent may resume, within 15 minutes of the original action and after fresh access to the original account is available. No sign-in tab opens automatically for restart recovery. Sending or uncertain items are never automatically replayed. Accepted request IDs and per-item results are reconciled rather than restarting progress. Popup and real browser restart tests use synthetic accounts and an offline Microsoft API stub; they do not change tenant privileges.

## v2.18.15 Deferred Disable Review

Only a definite Microsoft HTTP 400/409 rejection containing the five-minute active-duration minimum creates a retry offer. The user must explicitly accept it. A local, non-synchronized record pins tenant, principal, role/group, scope/access type, and both assignment schedule identifiers; raw responses and tokens are excluded. A one-shot browser alarm claims the record durably, checks a fresh active assignment with the original account, and sends one deactivation through the existing operation ledger and item lock. It never opens sign-in pages or retries an ambiguous write. Pending retries can be cancelled; interrupted attempts fail closed on worker restart. Retries more than 15 minutes late stop rather than unexpectedly disabling access later. Records are bounded, ignored after 24 hours, and pruned on browser startup or retry-record changes; a full reset removes them and their alarm.

Regression coverage includes explicit opt-in, cancellation, popup closure, real browser alarms, replacement activations, account/scope isolation, concurrent dispatch, missing access, late execution, and uncertain outcomes. Live Microsoft tenant deactivation remains a user acceptance check. Development-tool dependency advisories were resolved within the existing major versions.

## v2.18.14 Security Review

The repository security review found no demonstrated authorization bypass, cross-account write, token exfiltration, or executable import path. It identified an input-robustness defect: a malformed portal token could contain an expiration outside the JavaScript Date range and break status rendering. Capture, candidate selection, legacy migration, write freshness checks, and status rendering now share bounded NumericDate validation; the collector also rejects invalid expiry values. Invalid stored values fail closed without throwing, while valid fractional timestamps remain supported.

The review also corrected documentation for all-frame Entra capture, durable local recovery ownership, token-generation cache keys, and local reset with deferred cloud deletion. Microsoft remains the token-signature and privilege-authorization authority. This source review does not verify live tenant policy, browser-account sync transport, Store certification, or GitHub environment protection settings.

## v2.18.13 Scoped Activation Review

An explicit duplicate-assignment response from the optional Entra validation-only request no longer prevents the actual scoped activation from being submitted. Only HTTP 400/409 with a recognized duplicate service code or the precise legacy duplicate message qualifies. The actual request retains the original principal, role, scope, duration, and policy inputs and executes once outside the fallback handler. Actual-write rejection or ambiguity is never converted into success or retried by this fallback; permission, MFA, policy, throttling, and transport failures in validation still stop submission.

Structured error handling retains bounded service codes and HTTP status independently of localized messages while preserving token redaction and claims-challenge recovery. Regression coverage checks tenant/AU activation in both orders, distinct AU identities and locks, scope-specific tracking, pending approval propagation, and actual-write failure handling. Microsoft remains authoritative for same-scope duplicates and all activation policy enforcement. The reported tenant scenario requires confirmation with the released extension; simulated API regressions do not substitute for that live check.

## v2.18.12 Extension Lifecycle Review

Scheduled continuations now retain Microsoft approval state instead of reporting every accepted request as immediately queued. Approval-required extensions remain non-duplicable while pending, notify when approved, scheduled, active, denied, failed, or canceled, and present a details-only expiry reminder after a continuation has already been requested. Active-assignment cache entries are invalidated when tracked continuations become active or expire, and stale active rows are removed at their Microsoft end time.

## v2.18.11 Release Pipeline Safety Review

Release packaging and publication now require a successful `CI` workflow for the exact tagged commit. The gate polls by immutable commit SHA and fails closed for failed, cancelled, timed-out, skipped, neutral, or missing CI outcomes, so GitHub and Store publication jobs cannot race ahead of the repository's primary validation workflow.

Chrome Web Store publication detects an older active submission, cancels it through the official API, waits until the Store confirms that the review is no longer active, and only then uploads the newer verified package. A retry for the same version is idempotent and does not cancel or duplicate its own review. Microsoft Edge Add-ons does not expose a documented cancellation API, so superseded Edge reviews must be cancelled in Partner Center before the verified replacement is submitted.

## v2.18.9 Access Recovery Consistency Review

Access Setup now reloads the persisted capability cache after pending Settings hydration and autosave work completes. Portal rescans, recovery-page selection, and manual access rechecks therefore use one current cache snapshot instead of a render-time snapshot that could briefly be empty and open unnecessary Microsoft portal tabs.

## v2.18.8 Tenant Identity Compatibility Review

The tenant-qualified identity rollout was audited across aliases, favorites, usage counters, bundles, popup drafts, in-progress operations, automatic recovery, and activity history. Legacy tenantless identifiers now migrate only when a current item or an explicit history tenant resolves them unambiguously. Newly written records use tenant-qualified identities, while compatibility matching accepts an old unscoped result only when it cannot cross a known tenant boundary.

Popup drafts saved before account metadata existed are rebound only when every selected item is still available and its tenant or principal proves it belongs to the current Microsoft context. Explicitly mismatched or unverifiable selections are cleared. Durable request operations reject conflicting embedded tenants, recover legacy result identifiers safely, and remain isolated by tenant and principal.

## v2.18.0 Lifecycle And Concurrency Review

The request lifecycle, tenant boundaries, portal recovery, cache semantics, browser sync, backup/reset, tracking, notifications, and bounded-retention paths were re-audited against service-worker interruption, browser restart, partial API failure, concurrent extension contexts, and clock-skewed installations. Privileged writes now use a durable per-item local journal, ambiguous outcomes are reconciled rather than resent, role and request identities carry tenant boundaries, cross-context settings mutations use background compare-and-set semantics, target refresh deadlines cancel underlying Microsoft reads, and policy/name lookup gaps remain visible as sanitized diagnostics without hiding usable cached role data.

Browser sync now commits remote generations before their corresponding local baseline, preserves bounded per-installation provenance, and keeps purge/resume markers monotonic. A local reset can complete while cloud sync is unavailable; a durable tombstone blocks stale restoration and retries cloud cleanup later. Tracked requests are included in explicit JSON backup and restore, while live in-progress operations and notification reminder state remain local.

## v2.17.6 Notification Reliability Review

The saved notification preference is now reconciled with the optional permission granted to each browser installation. Settings clearly reports a missing permission, provides a user-initiated repair and test action, and includes the effective state in sanitized diagnostics. Permission changes immediately reschedule request tracking. Expiry delivery now catches up for recently missed alarms after browser sleep and backs off failed delivery attempts to avoid a tight retry loop.

## v2.17.0 Audit Outcome

The repository, built extension, browser permissions, token lifecycle, Microsoft API request paths, runtime messages, imported and synchronized data, reset behavior, release workflows, and dependencies were reviewed. The audit found and fixed:

- A low-severity diagnostics disclosure where an Entra URL fragment could be retained as token provenance and later included in a user-exported support report. Token provenance is now a fixed allowlisted label.
- Incomplete full-reset behavior that could allow browser-synchronized data to return after local storage was cleared. A reset records deletion intent before clearing local data; a durable tombstone blocks stale cloud restoration and retries deletion if the cloud purge fails.
- Resource-exhaustion paths that normalized oversized imported cache, learned-name, and sync structures before applying final limits. Raw inputs are now bounded before expensive traversal and sorting.
- Defense-in-depth gaps around portal storage capture, Microsoft API redirects, future-dated tokens, write-time token validation, and unsafe object keys. Capture is restricted to matching HTTPS Entra frames, redirects are rejected, requests omit credentials and referrers, `nbf` is checked with clock skew, privileged writes revalidate audience/expiry/identity, and reserved prototype keys are rejected.

`npm audit --audit-level=low` reported zero known dependency vulnerabilities. No tracked credentials or private-key material were found.

Browser Sync uses immutable activity event identifiers and per-installation monotonic counters to merge concurrent local activity without silently overwriting another installation. It is not a distributed lock: Microsoft remains authoritative when separate browsers submit the same role request at the same time.

The v2.17.0 Browser Sync review additionally validates complete snapshot generations before applying them, accounts for the browser's real JSON storage quota, preserves complete local categories when the cloud copy is truncated, merges concurrent bundle fields and per-installation usage changes, and retries transient delivery failures without making Settings unavailable. A written generation is acknowledged only after it is read back, so a competing last-writer manifest is reconciled on the next pass instead of hiding a local edit.

## Threat Model

QuickPIM++ is a local MV3 browser extension that captures Microsoft Graph and Azure Management bearer tokens from first-party Microsoft portal traffic. It also runs a narrow content script in all matching Entra frames on `https://entra.microsoft.com/*` to collect access-token candidates already present in that Microsoft page's storage, with limits on value size, candidate counts, and IndexedDB traversal, then validates token structure, audience, expiry, not-before time, tenant, and principal in the background worker before storing anything. Microsoft Graph and Azure Management remain the cryptographic signature and authorization enforcement boundary. The settings home page also fetches public release or commit metadata from GitHub for the changelog. The main risks are token exposure, over-broad extension permissions, untrusted runtime messages, unsafe imported settings, and unintended API calls outside Microsoft Graph or Azure Management.

## Token Handling

- Captured tokens stay in `chrome.storage.session` and are not sent anywhere except Microsoft Graph and Azure Management APIs.
- Legacy local token keys are migrated only after validation, copied to session storage for the current browser session, and removed from local storage. Invalid or expired legacy token values are removed without migration.
- Session-stored tokens are cleared by Chrome when the browser session ends.
- The GitHub changelog fetch is read-only public metadata and does not include captured tokens, settings, or local role data.
- Tokens are structurally validated before storage for API audience, numeric expiry and not-before times within the supported Date range, tenant ID, and principal ID. Privileged writes repeat these checks and require the token principal to match the selected assignment. Microsoft APIs cryptographically validate token signatures and enforce authorization. A token from another tenant or principal clears the previous session token set before it is stored.
- Token capture, migration, replacement, and cleanup mutations are serialized. Cleanup removes an invalid token only if the stored value still matches the validated stale snapshot, so it cannot delete a token captured concurrently.
- Expired or invalid stored tokens are cleared when detected.
- Errors are redacted before being displayed or returned from the background worker.
- The diagnostics support report contains aggregate counts and sanitized capability state only. It excludes tokens, authorization headers, account names, role names, full object IDs, tickets, and justification text.
- Advanced troubleshooting is a separate, opt-in timeline. The worker reconstructs event summaries from fixed labels and bounded numbers. A rotating non-exportable HMAC key creates temporary account and scoped-role labels. The extension stores only encrypted event batches plus local indexing and rotation metadata. The feature adds no network endpoint or permission.
- Each batch uses an age hybrid post-quantum public recipient. The private key is absent from the extension. The encrypted incident marker includes a digest over the ordered encrypted batches. This detects missing, altered or reordered parts. Anyone with the public key can construct a report, so its contents must be treated as untrusted input.
- Diagnostic controls require a top-level settings sender. The popup can only report enumerated UI events and request a shortcut export. Clear and disable invalidate pending work, rotate or destroy the label key and clear IndexedDB. Startup resumes interrupted purges. Neither recording consent nor report data is included in sync or settings backups.
- Activation and deactivation operations are journaled in bounded local storage without bearer tokens. The background worker owns the Microsoft request, so closing the popup does not cancel it; reopening the popup reconnects to its progress and result. Accepted and uncertain items are checkpointed independently so a browser restart can reconcile them without blindly resending a privileged write.
- Automatic portal recovery retries only failures identified before an activation or deactivation write was sent. Ambiguous network timeouts and server responses are never replayed automatically, preventing duplicate privileged-access requests.
- Follow-on activation requests are submitted once with a future start time and linked to their source request. Their submission state is persisted before the Microsoft write; an ambiguous result is marked unknown and cannot be retried until the user verifies Microsoft PIM.
- A Microsoft claims or MFA challenge requires a newly captured portal token before retry. QuickPIM++ discards the matching managed recovery tab, opens a fresh inactive portal page, focuses it only when Microsoft requires interaction, and retries after the token signature changes.

## Access And Messaging

- The runtime records browser and Store provenance in sanitized Diagnostics. A confirmed Chrome Web Store copy running in Microsoft Edge is disabled and guided to the Edge Add-ons edition; local development, managed, sideloaded, and unknown installations remain usable. The migration backup contains settings and local activity history, never captured tokens or API caches.

- Host permissions are limited to `https://graph.microsoft.com/*`, `https://management.azure.com/*`, `https://entra.microsoft.com/*`, and `https://api.github.com/*` for public changelog metadata.
- The `alarms` permission schedules bounded background pre-refresh, request tracking, browser sync, and recovery cleanup. Pre-refresh first asks already-open Entra tabs to rescan Microsoft-page storage within the collector limits when a token is missing or near expiry; it skips API work if no usable token is then available and never displays UI messages.
- Request-status alarms are one-shot and exist only while a QuickPIM++ request is unresolved or an enabled expiry reminder is pending. Checks are capped per run, use bounded concurrency and exponential backoff, and stop after the 30-day tracking lifetime.
- The `tabGroups` permission is used only to label and collapse temporary portal-recovery tabs created by QuickPIM++. Those tabs open inactive, are tracked in durable local extension storage, and close after a matching newer usable token or successful API refresh. Extension-created tabs remain tracked through a hidden Microsoft authentication redirect so account selection can be completed without granting QuickPIM++ access to Microsoft login pages. Moving a tab out of the managed group or navigating it to another visible site untracks it without closing it; a ten-minute alarm removes abandoned managed tabs.
- Entra content-script token messages are accepted only from matching HTTPS `entra.microsoft.com` frames and still pass the same token validation before storage. The content script limits scanned databases, stores, records, value length, recursion depth, and token count.
- Popup refresh, background pre-refresh, and Access Setup share a bounded, timed, single-flight scan of already-open Entra tabs before opening new setup pages; the extension does not request Chrome cookie access and cannot exchange Microsoft session cookies directly for API tokens.
- Extension pages use an explicit MV3 content security policy.
- Background runtime messages are accepted only from this extension and are validated before privileged actions run.
- The popup displays the captured account and tenant context, warns when live tokens belong to different identities, and the background rejects a request whose role principal does not match the selected API token.
- Unsupported token injection paths are not exposed; users can clear captured tokens from Settings.

## Storage And Settings

- Imported settings, browser-sync snapshots, cached assignments, and learned-name maps are bounded before normalization, then normalized through length, type, range, count, timestamp, and reserved-key limits.
- Popup activation drafts are bounded, stored locally, expire after 24 hours, and are cleared when the in-progress selection is no longer useful.
- Popup draft mutations and learned reference-name mutations are serialized; learned names are merged by timestamp so concurrent refresh completion cannot restore stale data.
- Captured tokens, API caches, learned names, popup drafts, in-progress requests, and notification permission remain local to the installation.
- Official Chrome and Edge Store editions can synchronize a bounded, sanitized subset of preferences, aliases, favorites, justifications, bundles, usage, and recent activity through the browser account's extension sync service. Chrome Sync and Microsoft Edge Sync remain separate ecosystems. Random per-installation IDs and user-defined device labels attribute activity without requesting a hostname.
- Browser sync is enabled by default but controlled per installation. Synced data can be purged with independent monotonic purge and resume markers that cannot overwrite each other at the storage-item level. Active purge markers pause other installations before payload keys are removed, reject stale snapshot epochs, and retire stale installation heartbeats on reconciliation.
- A full extension reset always clears the confirmed local scope after user confirmation. If browser-sync purge cannot be confirmed, a durable deletion tombstone prevents stale cloud data from being restored and retries remote cleanup later.
- Sync payloads use category timestamps, deferred three-way baselines, deterministic sanitization, bounded chunks, real JSON storage-byte accounting, quota headroom for atomic-generation replacement, per-installation device records, event-union activity merging, and per-installation monotonic usage counters. Clock revisions that cannot be ordered safely keep the local edit pending. Corrupt, partially delivered, stale-epoch, or unsupported generations and control records are rejected without replacing local settings. Tokens and Microsoft request identifiers are never included.
- Tracked request records keep only bounded request identifiers, item metadata, lifecycle state, local justification and ticket text, continuation links, and sanitized diagnostics. Tokens and raw Microsoft API payloads are never persisted in request history.
- Request records are matched to the captured tenant and principal before status calls are made. Microsoft API URLs remain constrained to the existing Graph and Azure Management allowlists.
- Browser notifications require an optional permission requested only when the user enables request notifications; the feature is disabled by default and request tracking remains usable without it.
- Bundle and activation fields are bounded before being sent to Microsoft APIs.
- Activation messages reject duplicate logical role targets, durations outside 30 minutes to 24 hours, and durations above the strictest known tenant policy before a Microsoft write is attempted.
- Fast role loading treats policy metadata as provisional, never substitutes an unknown policy with a successful policy state, and rechecks pending policy data before activation.
- Cached role data is keyed by tenant, principal, token capability, and capture generation. One signed-in identity cannot reuse another identity's PIM snapshot, and a newly captured token requires an authoritative API recheck.

## Dependency And Repository Hygiene

- Build tooling is kept in `devDependencies`.
- `npm audit --audit-level=low` is part of CI and the exact-tag release gate.
- Release workflows pin third-party actions to immutable commit SHAs, require successful main CI for the exact tagged commit, rerun tests and audit, and refuse to overwrite a different existing release asset.
- The release workflow reads Chrome Web Store OAuth credentials and Microsoft Edge Add-ons API credentials from its named GitHub environments. Operators must configure the required environment protections; those live settings are outside the source review. Direct publisher scripts accept operator-provided environment variables and rely on the caller to supply a verified package. Credentials are never embedded in the extension package, repository, release assets, or listing metadata.
- Chrome and Edge packages are generated from the same verified `dist/` payload, checked for a root manifest, matching version, path traversal, and unwanted metadata before publication.
- CI loads the built MV3 extension in Chromium and checks popup keyboard behavior, fixed-width layout, footer alignment, and responsive Settings diagnostics before packaging.
- Generated build output, dependencies, and bundled tool runtimes remain ignored by git.

## Remaining Accepted Risks

- QuickPIM++ intentionally relies on captured portal tokens. Session-only storage reduces persistence, but a compromised live browser profile or extension context could still expose current-session tokens.
- QuickPIM++ does not download Microsoft signing keys or perform local JWT signature verification. Captured candidates remain provisional until Microsoft Graph or Azure Management accepts them; a forged storage value cannot gain Microsoft privileges, but could disrupt local token selection until a usable candidate replaces it or the user clears session tokens.
- Browser extension sync storage is provided by the signed-in browser account and is not treated as encrypted secret storage. Synced data deliberately excludes tokens and live request state, but saved justifications and activity metadata may still be visible to that browser account's sync infrastructure.
- Browser sync is eventually consistent and subject to the provider's transport, policy, and quota limits. Cloud snapshot chunks are batched, local change bursts are coalesced, heartbeat writes are bounded, and a provider write-rate rejection enters a persisted cooldown before an automatic retry. Chrome Sync and Microsoft Edge Sync do not exchange extension data with each other; the extension preserves complete local data and exposes Backup & Restore when a bounded cloud category cannot be transported in full.
- Azure RBAC authorization is enforced server-side by Azure; QuickPIM++ can detect captured Azure Management tokens but cannot prove every target scope has sufficient RBAC until an API call is made.
- Authentication-context-protected activations may still require interactive portal steps outside the extension.
