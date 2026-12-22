# QuickPIM++ Store Listing (en-US)

## Identity

- Product name: `QuickPIM++`
- Category: `Developer Tools`
- Language: `English (United States)`
- Website: `https://github.com/RobinMJD/QuickPIM-PlusPlus`
- Support URL: `https://github.com/RobinMJD/QuickPIM-PlusPlus/issues`
- Privacy policy: `https://github.com/RobinMJD/QuickPIM-PlusPlus/blob/main/PRIVACY.md`
- Pricing: Free
- Visibility: Public
- Markets: All available markets, including future markets
- Mature content: No

## Short Description

Activate Microsoft Entra roles, Azure roles, and PIM groups from one fast, local-first browser extension.

## Full Description

QuickPIM++ makes Microsoft Privileged Identity Management easier to use without weakening its just-in-time access model. It brings eligible Microsoft Entra roles, PIM-enabled groups, Azure resource roles, and reusable activation bundles into one focused browser popup.

Find the access you need, choose a policy-compliant duration, provide a meaningful justification when required, and submit the activation without repeatedly navigating Microsoft portal blades. Active PIM assignments can be reviewed and, when Microsoft exposes the required schedule identifiers, disabled before expiry.

Highlights:

- One searchable list with distinct icons for Microsoft Entra roles, PIM groups and Azure resource roles.
- Friendly names for roles, groups, subscriptions, administrative units, devices, and scopes when available.
- Favorites, aliases, search, sorting and one-click reuse of recent justifications from History.
- Activation bundles that skip already-active items and validate requirements before submission.
- Policy-aware duration choices plus clear approval, justification, ticket, and active-until details.
- Requests continue in the background while you close the popup or start unrelated work. Select View requests to see each item, scope, submitted parameters, approval state, and result.
- Local activity history and optional request-status notifications.
- Optional troubleshooting in Settings > Diagnostics. Save an encrypted report of the last 24 hours to share privately with the developer.
- An optional, cancellable background retry when Microsoft temporarily blocks early deactivation.
- Optional browser-account sync for useful preferences, aliases, favorites, justifications, bundles, usage, and recent activity within Chrome or Edge.
- Guided Role Access recovery that opens only the Microsoft portal pages needed to refresh access.
- Session-only token storage, local-only access data, and bounded browser-account sync controls for non-token convenience data.
- Active and Pending filters, individual status checks, scheduled start times, dark mode and backup previews.

QuickPIM++ does not require a dedicated app registration, manual token entry, or a developer-controlled backend. It works with validated Microsoft portal tokens available in the signed-in browser session. Tokens and extension settings are not sold or sent to the developer.

Getting started:

1. Use a work or school account in a Microsoft Entra tenant licensed for Privileged Identity Management (PIM). Your administrator must already have assigned the account eligible access to at least one supported role or PIM group. A personal Microsoft account or a permanent active assignment without eligibility is not sufficient for activation.
2. Sign in to https://entra.microsoft.com/ in the same browser profile as QuickPIM++. Confirm that your eligible assignment appears in the portal's PIM My roles page.
3. Choose Load roles. If Microsoft asks you to sign in or choose a tenant, complete the prompt. For missing sources, use Settings > Access > Open missing portal pages and select Recheck now.
4. In the **All** tab, search for the eligible role and check its scope. Choose Review activation. Check your account and duration, then enter any required justification or ticket. Activate 1 item submits a real PIM request.
5. Use Pending to see scheduled and pending requests. Check one request with the refresh icon on its row. Open Settings > Activity for its timeline. A scheduled start triggers a check for active access.

PIM Groups and Azure Roles follow the same pattern but need their own eligible assignments. Without the corresponding access, a source may be empty or hidden. Choose sources in Settings > Appearance. Settings and appearance can be explored without tenant access, but the extension has no sample roles or built-in demo account. QuickPIM++ cannot create eligibility or bypass Microsoft licensing, MFA, approval, or role policies.

## Privacy Disclosure

Advanced troubleshooting is off by default. It records encrypted summaries of calls, outcomes and retries for up to 24 hours on this device. Temporary labels link repeated activity across accounts used in the profile. Reports exclude authentication data, names and justifications. They can only be read with the developer’s private key. You choose whether to share a downloaded ZIP. Turning recording off clears the local history.

QuickPIM++ handles authentication tokens, PIM assignment metadata, request identifiers, settings, aliases, favorites, justifications, bundles, activity history, and cached display names only to provide its extension functionality. Tokens use browser session storage. Other bounded convenience data uses local extension storage and, when Browser Sync is enabled, the signed-in browser account's extension sync service. Data is sent only to Microsoft Graph, Azure Management, the browser sync service, and the public GitHub API as described in the privacy policy. No data is sold or sent to a developer-controlled server.

## Certification Notes

Use the complete text in [certification-notes.txt](certification-notes.txt) for Partner Center's **Notes for certification** field. The automated Edge publisher reads this same file. The notes identify the primary purpose, required test account, exact UI steps, expected results, and missing-access behavior.

To check recovery, close the popup during a request and reopen it. The submitted items and parameters remain visible. Restarting the browser never resubmits an uncertain request. Unsent items can resume if the original account reconnects within 15 minutes of the request starting.

Reviewer reference:

- Test with an authorized non-production tenant/account. The account needs an existing eligible assignment and a [PIM license](https://learn.microsoft.com/en-us/entra/id-governance/privileged-identity-management/pim-getting-started) such as Microsoft Entra ID P2 or Microsoft Entra ID Governance. QuickPIM++ does not supply a shared test account or create tenant access.
- Use the submitted Edge package in Edge, rather than the Chrome Web Store edition. Pin it from the browser's Extensions menu and use the same browser profile for the Microsoft portal session.
- Settings > Access contains **Access status & recovery**. Recovery opens the needed Microsoft pages in a collapsed background tab group. **Continue Microsoft sign-in** indicates that the tester must complete the Microsoft prompt. **Recheck now** refreshes the access checks.
- **Activate 1 item** sends a real PIM request. Use a meaningful justification such as `Microsoft Edge certification: verify temporary activation of the test account role.` Generic `test` or `testing` is intentionally rejected.
- Check **Settings > Activity > Requests > Check status** and the matching Microsoft PIM portal. Pending approval is expected for approval-protected assignments; it is not a completed activation.
- To test early deactivation where supported, select the active assignment, then **Review deactivation > Disable 1 item**. Microsoft may require the activation to remain active for five minutes first.
- PIM Groups and Azure Roles require their own eligible assignments. Tenant-free checks cover Settings, saved justifications, appearance, and backup controls; they do not validate PIM activation.
- Screenshots use fictional demonstration data. They do not represent credentials or a demo mode available in the submitted package.

## Assets

- Store icon: `assets/icon-300.png` (300 x 300)
- Screenshot 1: `assets/screenshot-01-popup-roles-1280x800.png` (1280 x 800) - browse eligible roles in the popup
- Screenshot 2: `assets/screenshot-02-popup-activation-1280x800.png` (1280 x 800) - policy-aware activation review
- Screenshot 3: `assets/screenshot-03-popup-bundles-1280x800.png` (1280 x 800) - repeatable bundle activation
- Screenshot 4: `assets/screenshot-04-popup-active-1280x800.png` (1280 x 800) - active PIM countdown and early disable
- Screenshot 5: `assets/screenshot-05-settings-appearance-1280x800.png` (1280 x 800) - popup and appearance preferences
- Small promotional tile: `assets/small-promo-440x280.png` (440 x 280)
- Large promotional tile: `assets/large-promo-1400x560.png` (1400 x 560)
