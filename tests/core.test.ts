import { describe, expect, test } from "vitest";
import {
  DEFAULT_SETTINGS,
  addRecentJustification,
  createActivationHistoryEntries,
  expandBundle,
  getAutoEnabledFeatures,
  getDisplayName,
  mergeImportedSettings,
  mergeSettings,
  migrateLegacyAliasesByItemId,
  migrateLegacyFavoriteItemIds,
  migrateLegacyItemSettingsForItems,
  migrateLegacyUsageStatsByItemId,
  recordActivityResults,
  recordActivations,
  sortItems
} from "../src/lib/settings";
import {
  applyActivationRequirements,
  buildActivationValidationRequest,
  buildDeactivationRequest,
  buildActivationRequest,
  buildRolePolicyRequirementMap,
  buildPimGroupPolicyRequirementMap,
  extractActivationRequirementsFromPolicyRules,
  durationHoursToIso,
  getActiveUntilFromScheduleInfo,
  normalizeActiveAssignmentType,
  normalizeAzureRole,
  normalizeDirectoryRole,
  normalizePimGroup
} from "../src/lib/pim";
import {
  MAX_USER_JUSTIFICATION_LENGTH,
  formatJustificationForActivationRequest
} from "../src/lib/justifications";
import {
  activationItemIdentitiesMatch,
  getActivationItemIdentity,
  getActivationItemTypeFromIdentity
} from "../src/lib/activationIdentity";
import { buildActivationItemLookup, normalizeActivationResponse } from "../src/lib/popupModel";
import type { ActivationItem, QuickPimBundle, QuickPimSettings } from "../src/lib/types";

const baseSettings: QuickPimSettings = {
  ...DEFAULT_SETTINGS,
  aliasesByItemId: {
    "directoryRole:reader:/": "Tenant reader alias"
  },
  usageStatsByItemId: {
    "directoryRole:reader:/": {
      activationCount: 3,
      lastUsedAt: "2026-05-17T10:00:00.000Z"
    },
    "pimGroup:group-1:member": {
      activationCount: 1,
      lastUsedAt: "2026-05-18T10:00:00.000Z"
    }
  }
};

describe("popup response and identity safety", () => {
  test("matches a legacy identity to one tenant-scoped identity without crossing known tenants", () => {
    expect(activationItemIdentitiesMatch(
      "directoryRole:reader:/",
      "tenant:tenant-one:directoryRole:reader:/"
    )).toBe(true);
    expect(activationItemIdentitiesMatch(
      "tenant:tenant-one:directoryRole:reader:/",
      "tenant:tenant-two:directoryRole:reader:/"
    )).toBe(false);
  });

  test("deduplicates activation results and treats conflicting duplicates as failures", () => {
    const response = normalizeActivationResponse({
      success: true,
      results: [
        { itemId: "directoryRole:reader:/", itemName: "Reader", success: true },
        { itemId: "DIRECTORYROLE:READER:/", itemName: "Reader", success: false, error: "Rejected" }
      ],
      errors: []
    });
    expect(response.success).toBe(false);
    expect(response.results).toHaveLength(1);
    expect(response.errors).toEqual([expect.objectContaining({ success: false, error: "Rejected" })]);
  });

  test("drops ambiguous legacy lookup aliases instead of targeting the last item", () => {
    const first: ActivationItem = {
      id: "tenant:tenant-1:directoryRole:reader:/",
      type: "directoryRole",
      sourceName: "Reader",
      displayName: "Reader",
      principalId: "user-1",
      roleDefinitionId: "reader",
      directoryScopeId: "/",
      scopeLabel: "Tenant",
      status: "eligible",
      tenantId: "tenant-1"
    };
    const second = { ...first, id: "tenant:tenant-2:directoryRole:reader:/", tenantId: "tenant-2" };
    const lookup = buildActivationItemLookup([first, second]);
    expect(lookup.get(first.id)).toBe(first);
    expect(lookup.get(second.id)).toBe(second);
    expect(lookup.has("directoryRole:reader:/")).toBe(false);
  });
});

describe("PIM item normalization", () => {
  test("infers item types from legacy and tenant-qualified identities", () => {
    expect(getActivationItemTypeFromIdentity("directoryRole:reader:/")).toBe("directoryRole");
    expect(getActivationItemTypeFromIdentity("tenant:TENANT-1:pimGroup:GROUP-1:member")).toBe("pimGroup");
    expect(getActivationItemTypeFromIdentity("tenant:tenant-1:azureRole:reader:/subscriptions/sub-1")).toBe("azureRole");
    expect(getActivationItemTypeFromIdentity("unknown:item")).toBeUndefined();
  });

  test("normalizes Microsoft active assignment types without guessing", () => {
    expect(normalizeActiveAssignmentType("Activated")).toBe("activated");
    expect(normalizeActiveAssignmentType("assigned")).toBe("assigned");
    expect(normalizeActiveAssignmentType(undefined)).toBe("unknown");
    expect(normalizeActiveAssignmentType("futureValue")).toBe("unknown");
  });

  test("normalizes directory roles with alias-ready stable ids", () => {
    const item = normalizeDirectoryRole({
      roleDefinitionId: "reader",
      principalId: "user-1",
      directoryScopeId: "/",
      roleName: "Global Reader"
    });

    expect(item).not.toHaveProperty("raw");

    expect(item).toMatchObject({
      id: "directoryRole:reader:/",
      type: "directoryRole",
      sourceName: "Global Reader",
      displayName: "Global Reader",
      principalId: "user-1",
      directoryScopeId: "/"
    });
  });

  test("normalizes directory role scope display names when available", () => {
    const item = normalizeDirectoryRole({
      roleDefinitionId: "groups-admin",
      principalId: "user-1",
      directoryScopeId: "/administrativeUnits/au-1",
      directoryScopeDisplayName: "Paris Devices",
      roleName: "Groups Administrator"
    });

    expect(item).toMatchObject({
      id: "directoryRole:groups-admin:/administrativeUnits/au-1",
      scopeLabel: "Paris Devices"
    });
  });

  test("normalizes Azure roles with expanded display names and eligibility schedule ids", () => {
    const item = normalizeAzureRole({
      id: "/subscriptions/sub-1/providers/Microsoft.Authorization/RoleEligibilityScheduleInstances/elig-1",
      name: "elig-1",
      subscriptionId: "sub-1",
      subscriptionName: "Production",
      properties: {
        principalId: "user-1",
        roleDefinitionId: "/subscriptions/sub-1/providers/Microsoft.Authorization/roleDefinitions/contributor",
        roleEligibilityScheduleId: "/subscriptions/sub-1/providers/Microsoft.Authorization/roleEligibilitySchedules/schedule-1",
        scope: "/subscriptions/sub-1/resourceGroups/rg-app",
        expandedProperties: {
          roleDefinition: {
            displayName: "Contributor"
          },
          scope: {
            displayName: "rg-app",
            type: "resourcegroup"
          }
        }
      }
    });

    expect(item).toMatchObject({
      id: "azureRole:contributor:/subscriptions/sub-1/resourceGroups/rg-app",
      type: "azureRole",
      sourceName: "Contributor",
      scopeLabel: "Production / rg-app",
      roleEligibilityScheduleId: "/subscriptions/sub-1/providers/Microsoft.Authorization/roleEligibilitySchedules/schedule-1"
    });
  });

  test("normalizes inherited Azure management group roles without subscription duplication", () => {
    const item = normalizeAzureRole({
      id: "/subscriptions/sub-1/providers/Microsoft.Authorization/RoleEligibilityScheduleInstances/elig-1",
      name: "elig-1",
      subscriptionId: "sub-1",
      subscriptionName: "FR_HQ_AzDevOps_PRD01_SUB",
      properties: {
        principalId: "user-1",
        roleDefinitionId: "/subscriptions/sub-1/providers/Microsoft.Authorization/roleDefinitions/acdd72a7-3385-48ef-bd42-f606fba81ae7",
        roleEligibilityScheduleId: "/providers/Microsoft.Authorization/roleEligibilitySchedules/root-reader",
        scope: "/providers/Microsoft.Management/managementGroups/tenant-root",
        expandedProperties: {
          roleDefinition: {
            displayName: "Reader"
          },
          scope: {
            displayName: "Tenant Root Group",
            type: "managementgroup"
          }
        }
      }
    });

    expect(item).toMatchObject({
      id: "azureRole:acdd72a7-3385-48ef-bd42-f606fba81ae7:/providers/Microsoft.Management/managementGroups/tenant-root",
      scopeLabel: "Tenant Root Group"
    });
  });

  test("normalizes PIM groups for both member and owner access", () => {
    const item = normalizePimGroup(
      {
        groupId: "group-1",
        principalId: "user-1",
        accessId: "owner",
        memberType: "direct"
      },
      {
        displayName: "Break Glass Operators"
      }
    );

    expect(item).toMatchObject({
      id: "pimGroup:group-1:owner",
      type: "pimGroup",
      sourceName: "Break Glass Operators",
      accessId: "owner",
      groupId: "group-1",
      scopeLabel: "Owner"
    });
  });

  test("extracts activation maximum duration from PIM policy rules", () => {
    expect(
      extractActivationRequirementsFromPolicyRules([
        {
          id: "Expiration_EndUser_Assignment",
          maximumDuration: "PT4H",
          target: {
            caller: "EndUser",
            level: "Assignment"
          }
        },
        {
          id: "Enablement_EndUser_Assignment",
          enabledRules: ["Justification", "Ticketing"],
          target: {
            caller: "EndUser",
            level: "Assignment"
          }
        }
      ])
    ).toEqual({
      justification: true,
      ticket: true,
      maxDurationHours: 4
    });
  });

  test("extracts approval requirement from PIM policy rules", () => {
    expect(
      extractActivationRequirementsFromPolicyRules([
        {
          id: "Approval_EndUser_Assignment",
          target: {
            caller: "EndUser",
            level: "Assignment"
          },
          setting: {
            isApprovalRequired: true,
            isRequestorJustificationRequired: true
          }
        }
      ])
    ).toEqual({
      isApprovalRequired: true,
      justification: true
    });
  });

  test("disabled approval stays disabled even with stages, a mode and mandatory justification", () => {
    expect(extractActivationRequirementsFromPolicyRules([{
      id: "Approval_EndUser_Assignment",
      setting: {
        isApprovalRequired: false, approvalMode: "SingleStage", approvalStages: [{}],
        isRequestorJustificationRequired: true
      }
    }])).toEqual({ isApprovalRequired: false, justification: true });
  });

  test("omits approval when the activation flag is missing, malformed, contradictory or for another action", () => {
    const approval = { id: "Approval_EndUser_Assignment", setting: { isApprovalRequired: true } };
    for (const rules of [
      [{ id: approval.id, setting: { approvalMode: "SingleStage", approvalStages: [{}] } }],
      [{ id: approval.id, setting: { isApprovalRequired: "true" as unknown as boolean } }],
      [{ ...approval, target: { caller: "Admin", level: "Assignment" } }],
      [{ ...approval, target: { caller: "EndUser", level: "Eligibility" } }],
      [{ ...approval, ruleType: "RoleManagementPolicyEnablementRule" }],
      [{ ...approval, id: "Approval_Admin_Assignment", target: { caller: "EndUser", level: "Assignment" } }],
      [approval, { ...approval, setting: { isApprovalRequired: false } }]
    ]) {
      expect(extractActivationRequirementsFromPolicyRules(rules).isApprovalRequired).toBeUndefined();
    }
  });

  test("does not let configured rules mask conflicting effective approval rules", () => {
    const rule = (isApprovalRequired: boolean) => ({ id: "Approval_EndUser_Assignment", setting: { isApprovalRequired } });
    const byRole = buildRolePolicyRequirementMap([
      { roleDefinitionId: "reader", policy: { rules: [rule(true)], effectiveRules: [rule(false)] } },
      { roleDefinitionId: "admin", policy: { rules: [], effectiveRules: [rule(true)] } }
    ]);
    expect(byRole.reader.isApprovalRequired).toBeUndefined();
    expect(byRole.admin.isApprovalRequired).toBe(true);
  });

  test("a policy refresh can revoke an earlier approval flag without removing other requirements", () => {
    const role = normalizeDirectoryRole({ roleDefinitionId: "reader" });
    const previous = applyActivationRequirements(role, { isApprovalRequired: true, ticket: true });
    const latest = applyActivationRequirements(previous, { maxDurationHours: 2 });
    expect(latest.activationRequirements?.isApprovalRequired).toBeUndefined();
    expect(latest.activationRequirements).toMatchObject({ ticket: true, maxDurationHours: 2 });
  });

  test("resolves approval separately by role and group access and omits ambiguous policies", () => {
    const policy = (roleDefinitionId: string, isApprovalRequired: boolean) => ({
      roleDefinitionId,
      policy: { rules: [{ id: "Approval_EndUser_Assignment", setting: { isApprovalRequired } }] }
    });
    const member = policy("member", true);
    const owner = policy("owner", false);
    const byAccess = buildPimGroupPolicyRequirementMap([member, owner]);
    expect(byAccess.member.isApprovalRequired).toBe(true);
    expect(byAccess.owner.isApprovalRequired).toBe(false);
    expect(buildPimGroupPolicyRequirementMap([policy("unknown", true)]).default.isApprovalRequired).toBeUndefined();
    const byRole = buildRolePolicyRequirementMap([policy("reader", false), policy("reader", true), policy("admin", true)]);
    expect(byRole.reader.isApprovalRequired).toBeUndefined();
    expect(byRole.admin.isApprovalRequired).toBe(true);
  });
});

describe("automatic feature discovery", () => {
  test("keeps role sources visible when they only return active or pending items", () => {
    const activeGroup: ActivationItem = {
      id: "pimGroup:group-1:member",
      type: "pimGroup",
      sourceName: "Emergency operators",
      displayName: "Emergency operators",
      principalId: "user-1",
      groupId: "group-1",
      accessId: "member",
      scopeLabel: "Member",
      status: "active",
      activeAssignmentType: "activated",
      assignmentScheduleId: "schedule-1"
    };
    const pendingAzureRole: ActivationItem = {
      id: "azureRole:reader:/subscriptions/sub-1",
      type: "azureRole",
      sourceName: "Reader",
      displayName: "Reader",
      principalId: "user-1",
      roleDefinitionId: "/subscriptions/sub-1/providers/Microsoft.Authorization/roleDefinitions/reader",
      scope: "/subscriptions/sub-1",
      scopeLabel: "Production",
      status: "pendingApproval"
    };

    expect(getAutoEnabledFeatures([activeGroup, pendingAzureRole])).toEqual(["pimGroup", "azureRole", "bundles"]);
  });
});

describe("settings helpers", () => {
  const items: ActivationItem[] = [
    {
      id: "directoryRole:reader:/",
      type: "directoryRole",
      sourceName: "Global Reader",
      displayName: "Global Reader",
      principalId: "user-1",
      roleDefinitionId: "reader",
      directoryScopeId: "/",
      scopeLabel: "Tenant",
      status: "eligible"
    },
    {
      id: "pimGroup:group-1:member",
      type: "pimGroup",
      sourceName: "Break Glass Operators",
      displayName: "Break Glass Operators",
      principalId: "user-1",
      groupId: "group-1",
      accessId: "member",
      scopeLabel: "Member",
      status: "eligible"
    }
  ];

  test("manual aliases override API names", () => {
    expect(getDisplayName(items[0], baseSettings)).toBe("Tenant reader alias");
    expect(getDisplayName(items[1], baseSettings)).toBe("Break Glass Operators");
  });

  test("does not apply legacy role-specific settings across tenant-qualified items", () => {
    const tenantOneItem = { ...items[0], tenantId: "tenant-one" };
    const tenantTwoItem = { ...items[0], tenantId: "tenant-two" };
    const tenantSettings: QuickPimSettings = {
      ...baseSettings,
      aliasesByItemId: {
        ...baseSettings.aliasesByItemId,
        "tenant:tenant-one:directoryRole:reader:/": "Tenant one reader"
      },
      favoriteItemIds: ["tenant:tenant-one:directoryRole:reader:/"]
    };

    expect(getDisplayName(tenantOneItem, tenantSettings)).toBe("Tenant one reader");
    expect(getDisplayName(tenantTwoItem, tenantSettings)).toBe("Global Reader");
    expect(sortItems([tenantTwoItem, tenantOneItem], tenantSettings, "name")[0]).toMatchObject({ tenantId: "tenant-one" });
  });

  test("migrates a unique legacy alias to the tenant-scoped item identity", () => {
    const tenantGroup = { ...items[1], tenantId: "tenant-one" };
    const migrated = migrateLegacyAliasesByItemId(
      { "pimGroup:group-1:member": "Daily privileged group" },
      [tenantGroup]
    );

    expect(migrated).toEqual({
      "tenant:tenant-one:pimGroup:group-1:member": "Daily privileged group"
    });
    expect(getDisplayName(tenantGroup, { ...baseSettings, aliasesByItemId: migrated })).toBe("Daily privileged group");
  });

  test("migrates a unique legacy favorite and keeps it pinned for the current tenant", () => {
    const tenantReader = { ...items[0], tenantId: "tenant-one" };
    const tenantGroup = { ...items[1], tenantId: "tenant-one" };
    const migrated = migrateLegacyItemSettingsForItems(
      {
        ...baseSettings,
        favoriteItemIds: ["directoryRole:reader:/"]
      },
      [tenantGroup, tenantReader]
    );

    expect(migrated.favoriteItemIds).toEqual(["tenant:tenant-one:directoryRole:reader:/"]);
    expect(sortItems([tenantGroup, tenantReader], migrated, "name")[0]).toEqual(tenantReader);
  });

  test("does not migrate an ambiguous legacy favorite across tenants", () => {
    const legacyFavorites = ["directoryRole:reader:/"];
    const migrated = migrateLegacyFavoriteItemIds(legacyFavorites, [
      { ...items[0], tenantId: "tenant-one" },
      { ...items[0], tenantId: "tenant-two" }
    ]);

    expect(migrated).toBe(legacyFavorites);
  });

  test("does not migrate an ambiguous legacy alias across tenants", () => {
    const tenantOneGroup = { ...items[1], tenantId: "tenant-one" };
    const tenantTwoGroup = { ...items[1], tenantId: "tenant-two" };
    const aliases = { "pimGroup:group-1:member": "Ambiguous group" };

    expect(migrateLegacyAliasesByItemId(aliases, [tenantOneGroup, tenantTwoGroup])).toBe(aliases);
  });

  test("migrates legacy usage to a unique tenant identity without losing per-device counts", () => {
    const tenantReader = { ...items[0], tenantId: "tenant-one" };
    const migrated = migrateLegacyUsageStatsByItemId({
      "directoryRole:reader:/": {
        activationCount: 3,
        lastUsedAt: "2026-05-17T10:00:00.000Z"
      },
      "tenant:tenant-one:directoryRole:reader:/": {
        activationCount: 1,
        lastUsedAt: "2026-05-18T10:00:00.000Z",
        byInstallationId: {
          "device-one": { activationCount: 1, lastUsedAt: "2026-05-18T10:00:00.000Z" }
        }
      }
    }, [tenantReader]);

    expect(migrated).toEqual({
      "tenant:tenant-one:directoryRole:reader:/": {
        activationCount: 4,
        legacyActivationCount: 3,
        lastUsedAt: "2026-05-18T10:00:00.000Z",
        byInstallationId: {
          "device-one": { activationCount: 1, lastUsedAt: "2026-05-18T10:00:00.000Z" }
        }
      }
    });
  });

  test("does not migrate ambiguous legacy usage across tenants", () => {
    const usage = { "directoryRole:reader:/": { activationCount: 3 } };
    expect(migrateLegacyUsageStatsByItemId(usage, [
      { ...items[0], tenantId: "tenant-one" },
      { ...items[0], tenantId: "tenant-two" }
    ])).toBe(usage);
  });

  test("migrates bundle and history item IDs only when the tenant target is unambiguous", () => {
    const tenantReader = { ...items[0], tenantId: "tenant-one" };
    const settings = {
      ...baseSettings,
      bundles: [{ id: "bundle-tenant", name: "Tenant work", itemIds: [items[0].id] }],
      activityHistory: [{
        id: "activity-tenant",
        action: "activate" as const,
        result: "success" as const,
        itemId: items[0].id,
        itemName: items[0].displayName,
        itemType: items[0].type,
        tenantId: "tenant-one",
        requestedAt: "2026-05-18T12:00:00.000Z"
      }],
      activationHistory: [{
        id: "activation-tenant",
        itemId: items[0].id,
        itemName: items[0].displayName,
        itemType: items[0].type,
        tenantId: "tenant-one",
        activatedAt: "2026-05-18T12:00:00.000Z"
      }]
    };

    const migrated = migrateLegacyItemSettingsForItems(settings, [tenantReader]);
    const canonical = getActivationItemIdentity(tenantReader);
    expect(migrated.bundles[0].itemIds).toEqual([canonical]);
    expect(migrated.activityHistory[0].itemId).toBe(canonical);
    expect(migrated.activationHistory[0].itemId).toBe(canonical);

    const ambiguous = migrateLegacyItemSettingsForItems(settings, [
      tenantReader,
      { ...tenantReader, tenantId: "tenant-two" }
    ]);
    expect(ambiguous.bundles[0].itemIds).toEqual([items[0].id]);
    expect(ambiguous.activityHistory[0].itemId).toBe(canonical);
  });

  test("records new tenant activity with the tenant-scoped item identity", () => {
    const tenantReader = { ...items[0], tenantId: "tenant-one" };
    const updated = recordActivityResults(baseSettings, {
      action: "activate",
      items: [tenantReader],
      response: {
        success: true,
        results: [{ itemId: items[0].id, itemName: items[0].displayName, success: true }],
        errors: []
      },
      requestedAt: "2026-05-18T12:00:00.000Z",
      completedAt: "2026-05-18T12:00:01.000Z"
    });

    expect(updated.activityHistory[0].itemId).toBe(getActivationItemIdentity(tenantReader));
  });

  test("preserves an existing tenant-scoped alias while removing its redundant legacy key", () => {
    const tenantGroup = { ...items[1], tenantId: "tenant-one" };
    expect(migrateLegacyAliasesByItemId({
      "pimGroup:group-1:member": "Legacy alias",
      "tenant:tenant-one:pimGroup:group-1:member": "Tenant alias"
    }, [tenantGroup])).toEqual({
      "tenant:tenant-one:pimGroup:group-1:member": "Tenant alias"
    });
  });

  test("sorts by name, last use, and activation count", () => {
    expect(sortItems(items, baseSettings, "name").map((item) => item.id)).toEqual([
      "pimGroup:group-1:member",
      "directoryRole:reader:/"
    ]);
    expect(sortItems(items, baseSettings, "lastUsed").map((item) => item.id)).toEqual([
      "pimGroup:group-1:member",
      "directoryRole:reader:/"
    ]);
    expect(sortItems(items, baseSettings, "activationCount").map((item) => item.id)).toEqual([
      "directoryRole:reader:/",
      "pimGroup:group-1:member"
    ]);
    expect(sortItems(items, baseSettings, "name", undefined, "descending").map((item) => item.id)).toEqual([
      "directoryRole:reader:/",
      "pimGroup:group-1:member"
    ]);
    expect(sortItems(items, baseSettings, "lastUsed", undefined, "ascending").map((item) => item.id)).toEqual([
      "directoryRole:reader:/",
      "pimGroup:group-1:member"
    ]);
  });

  test("places favorite roles before other items for every sort mode", () => {
    const favoriteSettings: QuickPimSettings = {
      ...baseSettings,
      favoriteItemIds: ["directoryRole:reader:/"]
    };

    expect(sortItems(items, favoriteSettings, "lastUsed").map((item) => item.id)).toEqual([
      "directoryRole:reader:/",
      "pimGroup:group-1:member"
    ]);
    expect(sortItems(items, favoriteSettings, "name").map((item) => item.id)).toEqual([
      "directoryRole:reader:/",
      "pimGroup:group-1:member"
    ]);
  });

  test("maintains de-duplicated recent justifications with saved templates separate", () => {
    const updated = addRecentJustification(
      {
        ...baseSettings,
        recentJustifications: ["Access incident", "Daily admin"],
        savedJustifications: ["Patch window"]
      },
      "Daily admin"
    );

    expect(updated.recentJustifications).toEqual(["Daily admin", "Access incident"]);
    expect(updated.savedJustifications).toEqual(["Patch window"]);
  });

  test("expands bundles and preserves default activation fields", () => {
    const bundle: QuickPimBundle = {
      id: "bundle-1",
      name: "Daily ops",
      itemIds: ["directoryRole:reader:/", "pimGroup:group-1:member"],
      defaultDurationHours: 2,
      defaultJustification: "Daily operations"
    };

    expect(expandBundle(bundle, items)).toMatchObject({
      items,
      durationHours: 2,
      justification: "Daily operations",
      ticketInfo: {}
    });
  });

  test("drops obsolete ticket defaults from imported bundles", () => {
    const imported = mergeSettings({
      bundles: [
        {
          id: "bundle-1",
          name: "Daily ops",
          itemIds: ["directoryRole:reader:/"],
          defaultTicketSystem: "Jira",
          defaultTicketNumber: "OPS-1"
        } as QuickPimBundle
      ]
    });

    expect(imported.bundles[0]).not.toHaveProperty("defaultTicketSystem");
    expect(imported.bundles[0]).not.toHaveProperty("defaultTicketNumber");
    expect(expandBundle(imported.bundles[0], items).ticketInfo).toEqual({});
  });

  test("bundle expansion skips already active items", () => {
    const bundle: QuickPimBundle = {
      id: "bundle-1",
      name: "Daily ops",
      itemIds: ["directoryRole:reader:/", "pimGroup:group-1:member"]
    };

    expect(expandBundle(bundle, [{ ...items[0], status: "active" }, items[1]]).items).toEqual([items[1]]);
  });

  test("records activation usage and history entries", () => {
    const now = "2026-05-18T12:00:00.000Z";
    const updated = recordActivations(baseSettings, items, now);
    expect(updated.usageStatsByItemId["directoryRole:reader:/"]).toEqual({
      activationCount: 4,
      lastUsedAt: now
    });

    const history = createActivationHistoryEntries(items, "Daily ops", now);
    expect(history).toHaveLength(2);
    expect(history[0]).toMatchObject({
      itemId: "directoryRole:reader:/",
      bundleName: "Daily ops",
      activatedAt: now
    });
  });

  test("sanitizes imported settings instead of trusting arbitrary persisted shapes", () => {
    const imported = mergeSettings({
      aliasesByItemId: {
        "directoryRole:reader:/": "x".repeat(180),
        ["bad-key".repeat(80)]: "Ignored"
      },
      savedJustifications: ["Patch window", "Patch window", "x".repeat(2000)],
      recentJustifications: ["Recent work", "x".repeat(2000)],
      favoriteItemIds: ["directoryRole:reader:/", "x".repeat(600), "directoryRole:reader:/"],
      bundles: [
        {
          id: "bundle:unsafe",
          name: "x".repeat(120),
          itemIds: Array.from({ length: 140 }, (_, index) => `item-${index}`),
          defaultDurationHours: 99,
          defaultJustification: "x".repeat(2000)
        }
      ],
      preferences: {
        defaultDurationHours: 99,
        defaultExtensionDurationHours: 3,
        defaultSort: "invalid" as any,
        defaultSortDirection: "invalid" as any,
        recentJustificationLimit: 99,
        activityHistoryLimit: 999,
        darkMode: true,
        showAssignedRoles: true,
        showRemainingActivationTime: false,
        showActivationCounters: true,
        showEnablementDetails: true,
        showLastEnablementDate: true,
        backgroundPreRefreshEnabled: false,
        requestNotificationsEnabled: true,
        expiryReminderMinutes: 999,
        enabledFeatures: ["directoryRole", "pimGroup", "unknown" as any, "directoryRole"]
      }
    });

    expect(imported.aliasesByItemId["directoryRole:reader:/"]).toHaveLength(120);
    expect(imported.aliasesByItemId).not.toHaveProperty("bad-key".repeat(80));
    expect(imported.savedJustifications).toHaveLength(2);
    expect(imported.savedJustifications[1]).toHaveLength(MAX_USER_JUSTIFICATION_LENGTH);
    expect(imported.recentJustifications[1]).toHaveLength(MAX_USER_JUSTIFICATION_LENGTH);
    expect(imported.favoriteItemIds).toEqual(["directoryRole:reader:/"]);
    expect(imported.bundles[0].name).toHaveLength(80);
    expect(imported.bundles[0].itemIds).toHaveLength(100);
    expect(imported.bundles[0].defaultDurationHours).toBe(24);
    expect(imported.bundles[0].defaultJustification).toHaveLength(MAX_USER_JUSTIFICATION_LENGTH);
    expect(formatJustificationForActivationRequest(imported.savedJustifications[1])).toHaveLength(1024);
    expect(imported.bundles[0]).not.toHaveProperty("defaultTicketSystem");
    expect(imported.bundles[0]).not.toHaveProperty("defaultTicketNumber");
    expect(imported.preferences).toMatchObject({
      defaultDurationHours: 24,
      defaultExtensionDurationHours: 0.5,
      defaultSort: "name",
      defaultSortDirection: "ascending",
      recentJustificationLimit: 20,
      activityHistoryLimit: 200,
      darkMode: true,
      showAssignedRoles: true,
      showRemainingActivationTime: false,
      showActivationCounters: true,
      showEnablementDetails: true,
      showLastEnablementDate: true,
      backgroundPreRefreshEnabled: false,
      requestNotificationsEnabled: true,
      expiryReminderMinutes: 15,
      enabledFeatures: ["directoryRole", "pimGroup"]
    });
    expect(imported.preferences).not.toHaveProperty("showAdvancedSettings");
  });

  test("counts valid imported entries instead of letting malformed values consume collection limits", () => {
    const aliasesByItemId = Object.fromEntries([
      ...Array.from({ length: 300 }, (_, index) => [`bad-${index}`, ""]),
      ["DirectoryRole:VALID:/", "Valid alias"]
    ]);
    const bundles = [
      ...Array.from({ length: 50 }, (_, index) => ({ id: `empty-${index}`, name: "", itemIds: [] })),
      { id: "bundle:valid", name: "Valid", itemIds: ["PimGroup:GROUP-1:Member"] }
    ];

    const imported = mergeSettings({ aliasesByItemId, bundles });

    expect(imported.aliasesByItemId).toEqual({ "directoryRole:valid:/": "Valid alias" });
    expect(imported.bundles).toEqual([
      expect.objectContaining({ id: "bundle:valid", itemIds: ["pimGroup:group-1:member"] })
    ]);
  });

  test("normalizes case-insensitive role identifiers and rejects invalid imported timestamps", () => {
    const imported = mergeSettings({
      aliasesByItemId: {
        "DirectoryRole:Reader:/": "First",
        "directoryrole:reader:/": "Latest"
      },
      favoriteItemIds: ["DirectoryRole:Reader:/", "directoryrole:reader:/"],
      usageStatsByItemId: {
        "DirectoryRole:Reader:/": { activationCount: 2, lastUsedAt: "not-a-date" }
      },
      activityHistory: [{
        id: "invalid-time",
        action: "activate",
        result: "success",
        itemId: "DirectoryRole:Reader:/",
        itemName: "Reader",
        itemType: "directoryRole",
        requestedAt: "not-a-date"
      }]
    });

    expect(imported.aliasesByItemId).toEqual({ "directoryRole:reader:/": "Latest" });
    expect(imported.favoriteItemIds).toEqual(["directoryRole:reader:/"]);
    expect(imported.usageStatsByItemId["directoryRole:reader:/"]).toMatchObject({ activationCount: 2 });
    expect(imported.activityHistory).toEqual([]);
  });

  test("migrates a saved sorter without a direction to its natural direction", () => {
    const imported = mergeSettings({
      preferences: {
        ...DEFAULT_SETTINGS.preferences,
        defaultSort: "lastUsed",
        defaultSortDirection: undefined as never
      }
    });

    expect(imported.preferences.defaultSort).toBe("lastUsed");
    expect(imported.preferences.defaultSortDirection).toBe("descending");
  });

  test("preserves omitted sections when importing a partial settings object", () => {
    const current: QuickPimSettings = {
      ...baseSettings,
      savedJustifications: ["Existing incident reason"],
      preferences: { ...baseSettings.preferences, darkMode: true }
    };
    const imported = mergeImportedSettings(current, {
      aliasesByItemId: { "directoryRole:reader:/": "Imported alias" }
    });

    expect(imported.aliasesByItemId).toEqual({ "directoryRole:reader:/": "Imported alias" });
    expect(imported.savedJustifications).toEqual(["Existing incident reason"]);
    expect(imported.preferences.darkMode).toBe(true);
  });

  test("drops empty imported bundles and repairs duplicate bundle identifiers", () => {
    const imported = mergeSettings({
      bundles: [
        { id: "bundle:duplicate", name: "Empty", itemIds: [] },
        { id: "bundle:duplicate", name: "First", itemIds: ["directoryRole:reader:/"] },
        { id: "bundle:duplicate", name: "Second", itemIds: ["pimGroup:group-1:member"] }
      ]
    });

    expect(imported.bundles.map((bundle) => bundle.name)).toEqual(["First", "Second"]);
    expect(new Set(imported.bundles.map((bundle) => bundle.id)).size).toBe(2);
  });

  test("hides popup row metadata by default while allowing explicit display preferences", () => {
    expect(DEFAULT_SETTINGS.preferences.showActivationCounters).toBe(false);
    expect(DEFAULT_SETTINGS.preferences.showEnablementDetails).toBe(false);
    expect(DEFAULT_SETTINGS.preferences.showLastEnablementDate).toBe(false);
    expect(DEFAULT_SETTINGS.preferences.showAssignedRoles).toBe(false);
    expect(DEFAULT_SETTINGS.preferences.showRemainingActivationTime).toBe(true);
    expect(mergeSettings({ preferences: { showAssignedRoles: true } as QuickPimSettings["preferences"] }).preferences.showAssignedRoles).toBe(true);
    expect(mergeSettings({ preferences: { showRemainingActivationTime: false } as QuickPimSettings["preferences"] }).preferences.showRemainingActivationTime).toBe(false);
    expect(mergeSettings({ preferences: { showActivationCounters: true } as QuickPimSettings["preferences"] }).preferences.showActivationCounters).toBe(true);
    expect(mergeSettings({ preferences: { showEnablementDetails: true } as QuickPimSettings["preferences"] }).preferences.showEnablementDetails).toBe(true);
    expect(mergeSettings({ preferences: { showLastEnablementDate: true } as unknown as QuickPimSettings["preferences"] }).preferences.showLastEnablementDate).toBe(true);
    expect(mergeSettings({ preferences: { showLastEnablementDate: true } as unknown as QuickPimSettings["preferences"] }).preferences.showEnablementDetails).toBe(false);
    expect(mergeSettings({ preferences: { showActivationCounters: "yes" } as unknown as QuickPimSettings["preferences"] }).preferences.showActivationCounters).toBe(false);
    expect(mergeSettings({ preferences: { showEnablementDetails: "yes" } as unknown as QuickPimSettings["preferences"] }).preferences.showEnablementDetails).toBe(false);
    expect(mergeSettings({ preferences: { showLastEnablementDate: "yes" } as unknown as QuickPimSettings["preferences"] }).preferences.showLastEnablementDate).toBe(false);
    expect(mergeSettings({ preferences: { showAssignedRoles: "yes" } as unknown as QuickPimSettings["preferences"] }).preferences.showAssignedRoles).toBe(false);
    expect(mergeSettings({ preferences: { showRemainingActivationTime: "yes" } as unknown as QuickPimSettings["preferences"] }).preferences.showRemainingActivationTime).toBe(true);
    expect(mergeSettings({ preferences: { hideRemainingActivationTime: true } as unknown as QuickPimSettings["preferences"] }).preferences.showRemainingActivationTime).toBe(false);
  });
});

describe("activation request builders", () => {
  test("computes active end time from schedule info", () => {
    expect(
      getActiveUntilFromScheduleInfo({
        startDateTime: "2026-05-18T12:00:00.000Z",
        expiration: {
          duration: "PT2H"
        }
      })
    ).toBe("2026-05-18T14:00:00.000Z");
    expect(
      getActiveUntilFromScheduleInfo({
        expiration: {
          endDateTime: "2026-05-18T15:00:00.000Z"
        }
      })
    ).toBe("2026-05-18T15:00:00.000Z");
    expect(
      getActiveUntilFromScheduleInfo({
        expiration: {
          endDateTime: "not-a-date"
        }
      })
    ).toBeUndefined();
  });

  test("maps policy requirements by full id, leaf id, and member owner aliases", () => {
    const requirements = buildRolePolicyRequirementMap([
      {
        roleDefinitionId: "/subscriptions/sub-1/providers/Microsoft.Authorization/roleDefinitions/contributor",
        policy: {
          rules: [
            {
              id: "Expiration_EndUser_Assignment",
              maximumDuration: "PT4H",
              target: { caller: "EndUser", level: "Assignment" }
            }
          ]
        }
      },
      {
        id: "group-member-policy",
        properties: {
          roleDefinitionId: "member",
          policy: {
            rules: [
              {
                id: "Expiration_EndUser_Assignment",
                maximumDuration: "PT2H",
                target: { caller: "EndUser", level: "Assignment" }
              }
            ]
          }
        }
      }
    ]);

    expect(requirements["/subscriptions/sub-1/providers/microsoft.authorization/roledefinitions/contributor"]).toMatchObject({
      maxDurationHours: 4
    });
    expect(requirements.contributor).toMatchObject({ maxDurationHours: 4 });
    expect(requirements.member).toMatchObject({ maxDurationHours: 2 });
    expect(requirements["group-member-policy"]).toMatchObject({ maxDurationHours: 2 });
  });

  test("converts fractional hours to ISO-8601 minute durations", () => {
    expect(durationHoursToIso(1.5)).toBe("PT90M");
  });

  test("builds directory, Azure, and PIM group activation payloads", () => {
    const startDateTime = "2026-05-18T12:00:00.000Z";
    const ticketInfo = { ticketSystem: "Jira", ticketNumber: "OPS-1" };

    expect(
      buildActivationRequest(
        {
          id: "directoryRole:reader:/",
          type: "directoryRole",
          sourceName: "Global Reader",
          displayName: "Global Reader",
          principalId: "user-1",
          roleDefinitionId: "reader",
          directoryScopeId: "/",
          scopeLabel: "Tenant",
          status: "eligible"
        },
        2,
        "Need access",
        ticketInfo,
        startDateTime
      )
    ).toMatchObject({
      endpoint: "https://graph.microsoft.com/v1.0/roleManagement/directory/roleAssignmentScheduleRequests",
      method: "POST",
      tokenKind: "graph",
      body: {
        action: "selfActivate",
        roleDefinitionId: "reader",
        directoryScopeId: "/"
      }
    });

    expect(
      buildActivationRequest(
        {
          id: "azureRole:contributor:/subscriptions/sub-1",
          type: "azureRole",
          sourceName: "Contributor",
          displayName: "Contributor",
          principalId: "user-1",
          roleDefinitionId: "/subscriptions/sub-1/providers/Microsoft.Authorization/roleDefinitions/contributor",
          roleEligibilityScheduleId: "schedule-1",
          scope: "/subscriptions/sub-1",
          scopeLabel: "Production",
          status: "eligible"
        },
        2,
        "Need access",
        ticketInfo,
        startDateTime,
        "request-1"
      )
    ).toMatchObject({
      endpoint:
        "https://management.azure.com/subscriptions/sub-1/providers/Microsoft.Authorization/roleAssignmentScheduleRequests/request-1?api-version=2020-10-01",
      method: "PUT",
      tokenKind: "azureManagement",
      body: {
        properties: {
          requestType: "SelfActivate",
          linkedRoleEligibilityScheduleId: "schedule-1"
        }
      }
    });

    expect(
      buildActivationRequest(
        {
          id: "pimGroup:group-1:member",
          type: "pimGroup",
          sourceName: "Break Glass Operators",
          displayName: "Break Glass Operators",
          principalId: "user-1",
          groupId: "group-1",
          accessId: "member",
          scopeLabel: "Member",
          status: "eligible"
        },
        2,
        "Need access",
        ticketInfo,
        startDateTime
      )
    ).toMatchObject({
      endpoint: "https://graph.microsoft.com/v1.0/identityGovernance/privilegedAccess/group/assignmentScheduleRequests",
      method: "POST",
      tokenKind: "graph",
      body: {
        action: "selfActivate",
        accessId: "member",
        groupId: "group-1"
      }
    });
  });

  test("builds a portal-style directory role activation validation payload", () => {
    const request = buildActivationValidationRequest(
      {
        id: "directoryRole:hybrid:/",
        type: "directoryRole",
        sourceName: "Hybrid Identity Administrator",
        displayName: "Hybrid Identity Administrator",
        principalId: "user-1",
        roleDefinitionId: "9b895d92-2cd3-44c7-9d02-a6ac2d5ea5c3",
        directoryScopeId: "/",
        scopeLabel: "Tenant",
        status: "eligible"
      },
      2,
      "Need access",
      {},
      "2026-07-09T08:29:52.248Z"
    );

    expect(request).toMatchObject({
      endpoint: "https://graph.microsoft.com/v1.0/roleManagement/directory/roleAssignmentScheduleRequests",
      method: "POST",
      tokenKind: "graph",
      body: {
        action: "selfActivate",
        directoryScopeId: "/",
        isValidationOnly: true,
        justification: "Need access {Activated using QuickPIM++}",
        principalId: "user-1",
        roleDefinitionId: "9b895d92-2cd3-44c7-9d02-a6ac2d5ea5c3",
        scheduleInfo: {
          expiration: {
            duration: "PT120M",
            type: "AfterDuration"
          },
          startDateTime: "2026-07-09T08:29:52.248Z"
        }
      }
    });
  });

  test("builds directory, Azure, and PIM group deactivation payloads", () => {
    const directoryRequest = buildDeactivationRequest(
      {
        id: "directoryRole:reader:/",
        type: "directoryRole",
        sourceName: "Global Reader",
        displayName: "Global Reader",
        principalId: "user-1",
        roleDefinitionId: "reader",
        directoryScopeId: "/",
        scopeLabel: "Tenant",
        status: "active",
        assignmentScheduleId: "directory-schedule-1"
      },
      "No longer needed",
      {},
      "2026-06-12T10:00:00.000Z",
      "request-1"
    );

    expect(directoryRequest).toMatchObject({
      endpoint: "https://graph.microsoft.com/v1.0/roleManagement/directory/roleAssignmentScheduleRequests",
      method: "POST",
      tokenKind: "graph",
      body: {
        action: "selfDeactivate",
        principalId: "user-1",
        roleDefinitionId: "reader",
        directoryScopeId: "/",
        targetScheduleId: "directory-schedule-1",
        justification: "No longer needed {Activated using QuickPIM++}"
      }
    });

    const azureRequest = buildDeactivationRequest(
      {
        id: "azureRole:owner:/subscriptions/sub-1",
        type: "azureRole",
        sourceName: "Owner",
        displayName: "Owner",
        principalId: "user-1",
        roleDefinitionId: "/subscriptions/sub-1/providers/Microsoft.Authorization/roleDefinitions/owner",
        scope: "/subscriptions/sub-1",
        scopeLabel: "Production",
        status: "active",
        assignmentScheduleId: "/subscriptions/sub-1/providers/Microsoft.Authorization/roleAssignmentSchedules/schedule-1",
        assignmentScheduleInstanceId: "/subscriptions/sub-1/providers/Microsoft.Authorization/roleAssignmentScheduleInstances/instance-1"
      },
      "",
      {},
      "2026-06-12T10:00:00.000Z",
      "request-2"
    );

    expect(azureRequest).toMatchObject({
      endpoint: "https://management.azure.com/subscriptions/sub-1/providers/Microsoft.Authorization/roleAssignmentScheduleRequests/request-2?api-version=2020-10-01",
      method: "PUT",
      tokenKind: "azureManagement",
      body: {
        properties: {
          requestType: "SelfDeactivate",
          principalId: "user-1",
          roleDefinitionId: "/subscriptions/sub-1/providers/Microsoft.Authorization/roleDefinitions/owner",
          targetRoleAssignmentScheduleId: "/subscriptions/sub-1/providers/Microsoft.Authorization/roleAssignmentSchedules/schedule-1",
          targetRoleAssignmentScheduleInstanceId: "/subscriptions/sub-1/providers/Microsoft.Authorization/roleAssignmentScheduleInstances/instance-1"
        }
      }
    });

    const azureInstanceOnlyRequest = buildDeactivationRequest(
      {
        id: "azureRole:reader:/subscriptions/sub-1",
        type: "azureRole",
        sourceName: "Reader",
        displayName: "Reader",
        principalId: "user-1",
        roleDefinitionId: "/subscriptions/sub-1/providers/Microsoft.Authorization/roleDefinitions/reader",
        scope: "/subscriptions/sub-1",
        scopeLabel: "Production",
        status: "active",
        assignmentScheduleInstanceId: "/subscriptions/sub-1/providers/Microsoft.Authorization/roleAssignmentScheduleInstances/instance-2"
      },
      "",
      {},
      "2026-06-12T10:00:00.000Z",
      "request-instance-only"
    );
    expect(azureInstanceOnlyRequest.body.properties).toMatchObject({
      targetRoleAssignmentScheduleInstanceId: "/subscriptions/sub-1/providers/Microsoft.Authorization/roleAssignmentScheduleInstances/instance-2"
    });
    expect(azureInstanceOnlyRequest.body.properties).not.toHaveProperty("targetRoleAssignmentScheduleId");

    const pimGroupRequest = buildDeactivationRequest(
      {
        id: "pimGroup:group-1:owner",
        type: "pimGroup",
        sourceName: "Privileged Group",
        displayName: "Privileged Group",
        principalId: "user-1",
        groupId: "group-1",
        accessId: "owner",
        scopeLabel: "Owner",
        status: "active",
        assignmentScheduleId: "group-schedule-1"
      },
      "Switching context",
      {},
      "2026-06-12T10:00:00.000Z",
      "request-3"
    );

    expect(pimGroupRequest).toMatchObject({
      endpoint: "https://graph.microsoft.com/v1.0/identityGovernance/privilegedAccess/group/assignmentScheduleRequests",
      method: "POST",
      tokenKind: "graph",
      body: {
        action: "selfDeactivate",
        accessId: "owner",
        principalId: "user-1",
        groupId: "group-1",
        targetScheduleId: "group-schedule-1",
        justification: "Switching context {Activated using QuickPIM++}"
      }
    });
  });

  test("rejects deactivation requests without an active target schedule", () => {
    const baseRole: ActivationItem = {
      id: "directoryRole:reader:/",
      type: "directoryRole",
      sourceName: "Global Reader",
      displayName: "Global Reader",
      principalId: "user-1",
      roleDefinitionId: "reader",
      directoryScopeId: "/",
      scopeLabel: "Tenant",
      status: "eligible"
    };

    expect(() => buildDeactivationRequest(baseRole, "")).toThrow("Only active items can be deactivated.");
    expect(() => buildDeactivationRequest({ ...baseRole, status: "active" }, "")).toThrow(
      "Deactivation item is missing the active assignment schedule."
    );
    expect(() => buildDeactivationRequest({
      ...baseRole,
      status: "active",
      activeAssignmentType: "assigned",
      assignmentScheduleId: "assigned-schedule"
    }, "")).toThrow("Only roles activated through PIM can be disabled from QuickPIM++.");
    expect(() => buildDeactivationRequest({
      ...baseRole,
      status: "active",
      activeAssignmentType: "activated",
      assignmentScheduleId: "expired-schedule",
      activeUntil: "2000-01-01T00:00:00.000Z"
    }, "")).toThrow("This PIM activation has already expired. Refresh roles before trying again.");
  });

  test("appends the QuickPIM++ marker only to outbound activation payload justifications", () => {
    const directoryRequest = buildActivationRequest(
      {
        id: "directoryRole:reader:/",
        type: "directoryRole",
        sourceName: "Global Reader",
        displayName: "Global Reader",
        principalId: "user-1",
        roleDefinitionId: "reader",
        directoryScopeId: "/",
        scopeLabel: "Tenant",
        status: "eligible"
      },
      1,
      "Need access"
    );
    const azureRequest = buildActivationRequest(
      {
        id: "azureRole:reader:/subscriptions/sub-1",
        type: "azureRole",
        sourceName: "Reader",
        displayName: "Reader",
        principalId: "user-1",
        roleDefinitionId: "/subscriptions/sub-1/providers/Microsoft.Authorization/roleDefinitions/reader",
        scope: "/subscriptions/sub-1",
        scopeLabel: "Production",
        status: "eligible"
      },
      1,
      "Need access"
    );
    const groupRequest = buildActivationRequest(
      {
        id: "pimGroup:group-1:member",
        type: "pimGroup",
        sourceName: "Break Glass Operators",
        displayName: "Break Glass Operators",
        principalId: "user-1",
        groupId: "group-1",
        accessId: "member",
        scopeLabel: "Member",
        status: "eligible"
      },
      1,
      "Need access"
    );

    expect(directoryRequest.body).toMatchObject({
      justification: "Need access {Activated using QuickPIM++}"
    });
    expect((azureRequest.body.properties as Record<string, unknown>).justification).toBe(
      "Need access {Activated using QuickPIM++}"
    );
    expect(groupRequest.body).toMatchObject({
      justification: "Need access {Activated using QuickPIM++}"
    });
  });

  test("rejects justification text that exceeds the outbound limit after adding the audit marker", () => {
    const item: ActivationItem = {
      id: "directoryRole:reader:/",
      type: "directoryRole",
      sourceName: "Global Reader",
      displayName: "Global Reader",
      principalId: "user-1",
      roleDefinitionId: "reader",
      directoryScopeId: "/",
      scopeLabel: "Tenant",
      status: "eligible"
    };

    expect(() => buildActivationRequest(item, 1, "x".repeat(1024))).toThrow(
      "including the QuickPIM++ audit marker"
    );
    expect(() => buildDeactivationRequest({
      ...item,
      status: "active",
      activeAssignmentType: "activated",
      assignmentScheduleId: "schedule-1"
    }, "x".repeat(1024))).toThrow("including the QuickPIM++ audit marker");
  });

  test("allows Azure management group scopes for activation payloads", () => {
    const request = buildActivationRequest(
      {
        id: "azureRole:reader:/providers/Microsoft.Management/managementGroups/tenant-root",
        type: "azureRole",
        sourceName: "Reader",
        displayName: "Reader",
        principalId: "user-1",
        roleDefinitionId: "/providers/Microsoft.Authorization/roleDefinitions/acdd72a7-3385-48ef-bd42-f606fba81ae7",
        scope: "/providers/Microsoft.Management/managementGroups/tenant-root",
        scopeLabel: "Tenant Root Group",
        status: "eligible"
      },
      1,
      "Admin task",
      {},
      "2026-05-18T12:00:00.000Z",
      "request-1"
    );

    expect(request.endpoint).toBe(
      "https://management.azure.com/providers/Microsoft.Management/managementGroups/tenant-root/providers/Microsoft.Authorization/roleAssignmentScheduleRequests/request-1?api-version=2020-10-01"
    );
  });
});
