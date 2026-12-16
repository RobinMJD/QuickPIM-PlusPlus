import { describe, expect, test } from "vitest";
import {
  buildAccessCapabilityItems,
  buildNameLookupDiagnostic,
  buildTargetCacheKey,
  buildTokenCacheKey,
  classifyAccessFailure,
  getAccessSetupTargets,
  getPortalUrlsForTargets,
  isTargetCacheKeyForCurrentIdentity
} from "../src/lib/access";
import { ENTRA_PORTAL_URLS } from "../src/lib/popupModel";
import { needsPortalSignInCheck } from "../src/lib/portalTokenRefresh";
import type { AccessDiagnostic, QuickPimDataCache, TokenStatus } from "../src/lib/types";

const missingTokens: TokenStatus = {
  graph: { hasToken: false },
  azureManagement: { hasToken: false }
};

const freshTokensWithoutVisibleScopes: TokenStatus = {
  graph: {
    hasToken: true,
    isExpired: false,
    tokenAge: 1,
    grantedScopes: []
  },
  azureManagement: {
    hasToken: true,
    isExpired: false,
    tokenAge: 1
  }
};

const freshTokensWithPimGroupReadOnlyScope: TokenStatus = {
  graph: {
    hasToken: true,
    isExpired: false,
    tokenAge: 1,
    grantedScopes: ["PrivilegedEligibilitySchedule.Read.AzureADGroup"]
  },
  graphTargets: {
    pimGroup: {
      hasToken: true,
      isExpired: false,
      tokenAge: 1,
      grantedScopes: ["PrivilegedEligibilitySchedule.Read.AzureADGroup"]
    }
  },
  azureManagement: {
    hasToken: true,
    isExpired: false,
    tokenAge: 1
  }
};

describe("access recovery after a failed Microsoft read", () => {
  const eligible: AccessDiagnostic = {
    target: "pimGroup", operation: "eligible", endpointLabel: "Group eligibility",
    success: true, checkedAt: "2026-05-18T12:01:00.000Z"
  };
  const active: AccessDiagnostic = {
    target: "pimGroup", operation: "active", endpointLabel: "Active group assignments",
    success: true, checkedAt: "2026-05-18T12:02:00.000Z"
  };

  function capability(eligibleChecks: AccessDiagnostic[], activeChecks: AccessDiagnostic[]) {
    const entry = {
      cacheKey: buildTargetCacheKey(freshTokensWithoutVisibleScopes, "pimGroup"),
      fetchedAt: Date.parse(active.checkedAt),
      items: [],
      errors: []
    };
    return buildAccessCapabilityItems(freshTokensWithoutVisibleScopes, {
      eligibleByTarget: { pimGroup: { ...entry, diagnostics: eligibleChecks } },
      activeByTarget: { pimGroup: { ...entry, diagnostics: activeChecks } }
    }, ["pimGroup"])[0];
  }

  test.each<[string, string, boolean]>([
    ["HTTP 401 · Access denied.", "rejectedToken", true],
    ["InvalidAuthenticationToken", "rejectedToken", true],
    ["invalid_token", "rejectedToken", true],
    ["Graph token is missing.", "missingToken", true],
    ["HTTP 401 · Access token has expired.", "expiredToken", true],
    ["HTTP 401 · interaction_required", "claimsChallenge", true],
    ["Additional sign-in is required by a claims challenge.", "claimsChallenge", true],
    ["HTTP 403 · Access denied.", "forbidden", false],
    ["HTTP 403 · Missing permission scope.", "missingCapability", true]
  ])("chooses recovery for a failed active check despite successful eligibility (%s)", (error, failureKind, needsSignIn) => {
    expect(classifyAccessFailure(error)).toBe(failureKind);
    const result = capability([eligible], [{ ...active, success: false, error }]);
    expect(result).toMatchObject({
      status: "limited", failureKind, lastError: error, lastFailureOperation: "active", lastSuccessOperation: "eligible"
    });
    expect(needsPortalSignInCheck(result, freshTokensWithoutVisibleScopes)).toBe(needsSignIn);
  });

  test("a successful active check and a later lookup warning cannot hide a rejected eligibility token", () => {
    const rejected: AccessDiagnostic = {
      ...eligible, success: false, failureKind: "unknown", error: "HTTP 401 · Access denied."
    };
    const result = capability([rejected], [active, {
      target: "pimGroup", operation: "nameLookup", success: false, checkedAt: "2026-05-18T12:03:00.000Z",
      failureKind: "unknown", error: "A group name could not be resolved."
    }]);

    expect(result).toMatchObject({
      status: "limited",
      failureKind: "rejectedToken",
      lastFailureOperation: "eligible",
      lastFailureEndpoint: eligible.endpointLabel,
      lastFailureAt: eligible.checkedAt,
      lastError: rejected.error,
      lastSuccessOperation: "active",
      recommendedAction: expect.stringContaining("fresh token")
    });
  });

  test("uses the latest blocked read even when only the failure kind is available", () => {
    const result = capability(
      [{ ...eligible, success: false, error: "HTTP 403 · Access denied." }],
      [{ ...active, success: false, failureKind: "rejectedToken" }]
    );
    expect(result).toMatchObject({ status: "limited", failureKind: "rejectedToken", lastFailureOperation: "active" });
    expect(result.lastError).toBeUndefined();
  });

  test("a successful recheck of the same endpoint clears the rejection", () => {
    const recovered = { ...active, checkedAt: "2026-05-18T12:03:00.000Z" };
    const result = capability([eligible], [{ ...active, success: false, error: "HTTP 401 · Access denied." }, recovered]);
    expect(result.status).toBe("ready");
    expect(result.failureKind).toBeUndefined();
    expect(result.lastError).toBeUndefined();
    expect(result.recommendedAction).toBeUndefined();
    expect(needsPortalSignInCheck(result, freshTokensWithoutVisibleScopes)).toBe(false);
  });

  test.each(["Failed to fetch", "Request timed out after 401 ms", "Request timed out after 403 ms", "Network error HTTP 4010"])(
    "does not infer token rejection from a transport failure (%s)", (error) => {
      const result = capability([eligible], [{ ...active, success: false, error }]);
      expect(result).toMatchObject({ status: "ready", failureKind: "network", lastError: error });
      expect(needsPortalSignInCheck(result, freshTokensWithoutVisibleScopes)).toBe(false);
    }
  );
});

describe("portal-driven access setup", () => {
  test("reports unresolved role and scope display names without blocking loaded data", () => {
    const diagnostic = buildNameLookupDiagnostic("directoryRole", [{
      id: "directoryRole:role-1:/administrativeUnits/unit-1",
      type: "directoryRole",
      sourceName: "role-1",
      displayName: "role-1",
      principalId: "user-1",
      roleDefinitionId: "role-1",
      directoryScopeId: "/administrativeUnits/unit-1",
      scopeLabel: "/administrativeUnits/unit-1",
      status: "eligible"
    }], "eligible", "2026-05-18T12:00:00.000Z");

    expect(diagnostic).toMatchObject({
      target: "directoryRole",
      success: false,
      checkedAt: "2026-05-18T12:00:00.000Z",
      operation: "nameLookup",
      endpointLabel: "Eligible Entra Roles display names",
      failureKind: "unknown",
      error: expect.stringContaining("Raw identifiers remain available")
    });
  });

  test("records successful name resolution so a prior lookup warning can recover", () => {
    const diagnostic = buildNameLookupDiagnostic("pimGroup", [{
      id: "pimGroup:group-1:member",
      type: "pimGroup",
      sourceName: "Privileged Operations",
      displayName: "Privileged Operations",
      principalId: "user-1",
      groupId: "group-1",
      accessId: "member",
      scopeLabel: "Member",
      status: "eligible"
    }], "eligible", "2026-05-18T12:01:00.000Z");

    expect(diagnostic).toEqual({
      target: "pimGroup",
      success: true,
      checkedAt: "2026-05-18T12:01:00.000Z",
      operation: "nameLookup",
      endpointLabel: "Eligible PIM Groups display names"
    });
  });

  test("does not invent a name lookup result for an empty role source", () => {
    expect(buildNameLookupDiagnostic("azureRole", [], "active")).toBeUndefined();
  });

  test("selects only portal targets that need setup", () => {
    const items = buildAccessCapabilityItems(missingTokens, {});

    expect(getAccessSetupTargets(items)).toEqual(["directoryRole", "pimGroup", "azureRole"]);
    expect(getPortalUrlsForTargets(["directoryRole", "azureRole"])).toEqual([
      ENTRA_PORTAL_URLS.directoryRole,
      ENTRA_PORTAL_URLS.azureRole
    ]);
    expect(getPortalUrlsForTargets(["directoryRole", "pimGroup", "azureRole"])).toEqual([
      "https://entra.microsoft.com/#view/Microsoft_Azure_PIMCommon/ActivationMenuBlade/~/aadmigratedroles",
      "https://entra.microsoft.com/#view/Microsoft_Azure_PIMCommon/ActivationMenuBlade/~/aadgroup",
      "https://entra.microsoft.com/#view/Microsoft_Azure_PIMCommon/ActivationMenuBlade/~/azurerbac"
    ]);
  });

  test("uses successful API diagnostics over missing token scope claims", () => {
    const cache: QuickPimDataCache = {
      eligibleByTarget: {
        pimGroup: {
          items: [],
          errors: [],
          fetchedAt: Date.parse("2026-05-18T12:00:00.000Z"),
          cacheKey: buildTargetCacheKey(freshTokensWithoutVisibleScopes, "pimGroup"),
          diagnostics: [
            {
              target: "pimGroup",
              success: true,
              checkedAt: "2026-05-18T12:00:00.000Z"
            }
          ]
        }
      }
    };

    const status = buildAccessCapabilityItems(freshTokensWithoutVisibleScopes, cache);

    expect(status.find((item) => item.target === "pimGroup")).toMatchObject({
      status: "ready",
      detail: "Last API check succeeded."
    });
  });

  test("does not mark PIM groups ready when activation write scope is missing", () => {
    const cache: QuickPimDataCache = {
      eligibleByTarget: {
        pimGroup: {
          items: [
            {
              id: "pimGroup:group-1:member",
              type: "pimGroup",
              sourceName: "Ops Group",
              displayName: "Ops Group",
              principalId: "user-1",
              groupId: "group-1",
              accessId: "member",
              scopeLabel: "Group",
              status: "eligible"
            }
          ],
          errors: [],
          fetchedAt: Date.parse("2026-05-18T12:00:00.000Z"),
          cacheKey: buildTargetCacheKey(freshTokensWithPimGroupReadOnlyScope, "pimGroup"),
          diagnostics: [
            {
              target: "pimGroup",
              success: true,
              checkedAt: "2026-05-18T12:00:00.000Z"
            }
          ]
        }
      }
    };

    const status = buildAccessCapabilityItems(freshTokensWithPimGroupReadOnlyScope, cache);

    expect(status.find((item) => item.target === "pimGroup")).toMatchObject({
      status: "limited",
      detail: "Captured Graph token can read PIM Groups, but it is missing the write scope required for activation.",
      lastError: expect.stringContaining("PrivilegedAssignmentSchedule.ReadWrite.AzureADGroup")
    });
    expect(getAccessSetupTargets(status)).toContain("pimGroup");
  });

  test("does not use an unscoped legacy cache as evidence for the current identity", () => {
    const cache: QuickPimDataCache = {
      eligible: {
        items: [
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
          }
        ],
        errors: [],
        fetchedAt: Date.parse("2026-05-18T12:00:00.000Z")
      }
    };

    const status = buildAccessCapabilityItems(freshTokensWithoutVisibleScopes, cache);

    expect(status.find((item) => item.target === "directoryRole")).toMatchObject({
      status: "limited",
      detail: expect.stringContaining("has not yet verified")
    });
  });

  test("surfaces the newest permission failure while retaining cached items", () => {
    const cache: QuickPimDataCache = {
      eligibleByTarget: {
        pimGroup: {
          items: [
            {
              id: "pimGroup:group-1:member",
              type: "pimGroup",
              sourceName: "Ops Group",
              displayName: "Ops Group",
              principalId: "user-1",
              groupId: "group-1",
              accessId: "member",
              scopeLabel: "Group",
              status: "eligible"
            }
          ],
          errors: [],
          fetchedAt: Date.parse("2026-05-18T12:00:00.000Z"),
          cacheKey: buildTargetCacheKey(freshTokensWithoutVisibleScopes, "pimGroup"),
          diagnostics: [
            {
              target: "pimGroup",
              success: false,
              checkedAt: "2026-05-18T12:01:00.000Z",
              error: "Authorization failed due to missing permission scope PrivilegedAssignmentSchedule.Read.AzureADGroup"
            }
          ]
        },
        azureRole: {
          items: [],
          errors: [],
          fetchedAt: Date.parse("2026-05-18T12:00:00.000Z"),
          cacheKey: buildTargetCacheKey(freshTokensWithoutVisibleScopes, "azureRole"),
          diagnostics: [
            {
              target: "azureRole",
              success: true,
              checkedAt: "2026-05-18T12:00:00.000Z"
            }
          ]
        }
      }
    };

    const status = buildAccessCapabilityItems(freshTokensWithoutVisibleScopes, cache);

    expect(status.find((item) => item.target === "pimGroup")).toMatchObject({
      status: "limited",
      detail: "Cached data is available, but the latest Microsoft API check was blocked."
    });
  });

  test("isolates feature failures instead of marking every feature limited", () => {
    const cache: QuickPimDataCache = {
      eligibleByTarget: {
        directoryRole: {
          items: [],
          errors: [],
          fetchedAt: Date.parse("2026-05-18T12:00:00.000Z"),
          cacheKey: buildTargetCacheKey(freshTokensWithoutVisibleScopes, "directoryRole"),
          diagnostics: [
            {
              target: "directoryRole",
              success: true,
              checkedAt: "2026-05-18T12:00:00.000Z"
            }
          ]
        },
        pimGroup: {
          items: [],
          errors: [],
          fetchedAt: Date.parse("2026-05-18T12:00:00.000Z"),
          cacheKey: buildTargetCacheKey(freshTokensWithoutVisibleScopes, "pimGroup"),
          diagnostics: [
            {
              target: "pimGroup",
              success: false,
              checkedAt: "2026-05-18T12:01:00.000Z",
              error: "Authorization failed due to missing permission scope PrivilegedAssignmentSchedule.Read.AzureADGroup"
            }
          ]
        },
        azureRole: {
          items: [],
          errors: [],
          fetchedAt: Date.parse("2026-05-18T12:00:00.000Z"),
          cacheKey: buildTargetCacheKey(freshTokensWithoutVisibleScopes, "azureRole"),
          diagnostics: [
            {
              target: "azureRole",
              success: true,
              checkedAt: "2026-05-18T12:00:00.000Z"
            }
          ]
        }
      }
    };

    const status = buildAccessCapabilityItems(freshTokensWithoutVisibleScopes, cache);

    expect(status.find((item) => item.target === "directoryRole")).toMatchObject({ status: "ready" });
    expect(status.find((item) => item.target === "pimGroup")).toMatchObject({ status: "limited" });
    expect(status.find((item) => item.target === "azureRole")).toMatchObject({ status: "ready" });
  });

  test("ignores capability diagnostics cached for another tenant or principal", () => {
    const oldStatus: TokenStatus = {
      graph: { hasToken: true, tenantId: "tenant-a", principalId: "user-a", grantedScopes: [] },
      azureManagement: { hasToken: false }
    };
    const currentStatus: TokenStatus = {
      graph: { hasToken: true, tenantId: "tenant-b", principalId: "user-b", grantedScopes: [] },
      azureManagement: { hasToken: false }
    };
    const cache: QuickPimDataCache = {
      eligibleByTarget: {
        directoryRole: {
          items: [],
          errors: [],
          fetchedAt: Date.parse("2026-05-18T12:00:00.000Z"),
          cacheKey: buildTargetCacheKey(oldStatus, "directoryRole"),
          diagnostics: [{ target: "directoryRole", success: true, checkedAt: "2026-05-18T12:00:00.000Z" }]
        }
      }
    };

    expect(buildAccessCapabilityItems(currentStatus, cache, ["directoryRole"])[0]).toMatchObject({
      status: "limited",
      detail: expect.stringContaining("has not yet verified")
    });
  });

  test("includes the token generation in cache keys even when visible capability is unchanged", () => {
    const first = buildTokenCacheKey({
      graph: {
        hasToken: true,
        capturedAt: 1,
        expiresAt: "2026-05-18T14:00:00.000Z",
        grantedScopes: ["RoleManagement.Read.Directory", "RoleEligibilitySchedule.Read.Directory"]
      },
      azureManagement: {
        hasToken: true,
        capturedAt: 1,
        expiresAt: "2026-05-18T14:00:00.000Z"
      }
    });
    const second = buildTokenCacheKey({
      graph: {
        hasToken: true,
        capturedAt: 2,
        expiresAt: "2026-05-18T14:00:00.000Z",
        grantedScopes: ["RoleEligibilitySchedule.Read.Directory", "RoleManagement.Read.Directory"]
      },
      azureManagement: {
        hasToken: true,
        capturedAt: 2,
        expiresAt: "2026-05-18T14:00:00.000Z"
      }
    });

    expect(second).not.toBe(first);
  });

  test("invalidates target cache once when a token is renewed with the same identity and scopes", () => {
    const first: TokenStatus = {
      graph: {
        hasToken: true,
        capturedAt: 1,
        tenantId: "tenant-a",
        principalId: "user-a",
        expiresAt: "2026-05-18T14:00:00.000Z",
        grantedScopes: ["RoleEligibilitySchedule.Read.Directory"]
      },
      azureManagement: {
        hasToken: true,
        capturedAt: 1,
        tenantId: "tenant-a",
        principalId: "user-a",
        expiresAt: "2026-05-18T14:00:00.000Z"
      }
    };
    const renewed: TokenStatus = {
      graph: {
        ...first.graph,
        capturedAt: 2,
        expiresAt: "2026-05-18T15:00:00.000Z"
      },
      azureManagement: {
        ...first.azureManagement,
        capturedAt: 2,
        expiresAt: "2026-05-18T15:00:00.000Z"
      }
    };

    expect(buildTokenCacheKey(renewed)).not.toBe(buildTokenCacheKey(first));
    expect(buildTargetCacheKey(renewed, "directoryRole")).not.toBe(buildTargetCacheKey(first, "directoryRole"));
    expect(buildTargetCacheKey(renewed, "azureRole")).not.toBe(buildTargetCacheKey(first, "azureRole"));
  });

  test("includes target-specific Graph tokens in cache keys", () => {
    const first = buildTokenCacheKey({
      graph: {
        hasToken: true,
        grantedScopes: ["RoleEligibilitySchedule.Read.Directory"]
      },
      graphTargets: {
        pimGroup: {
          hasToken: true,
          grantedScopes: ["PrivilegedEligibilitySchedule.Read.AzureADGroup"]
        }
      },
      azureManagement: {
        hasToken: true
      }
    });
    const second = buildTokenCacheKey({
      graph: {
        hasToken: true,
        grantedScopes: ["RoleEligibilitySchedule.Read.Directory"]
      },
      graphTargets: {
        pimGroup: {
          hasToken: true,
          grantedScopes: ["PrivilegedAssignmentSchedule.ReadWrite.AzureADGroup"]
        }
      },
      azureManagement: {
        hasToken: true
      }
    });

    expect(second).not.toBe(first);
  });

  test("builds independent target cache keys so unrelated token changes do not invalidate every feature", () => {
    const first: TokenStatus = {
      graph: {
        hasToken: true,
        expiresAt: "2026-05-18T14:00:00.000Z",
        grantedScopes: ["RoleEligibilitySchedule.Read.Directory"]
      },
      graphTargets: {
        directoryRole: {
          hasToken: true,
          expiresAt: "2026-05-18T14:00:00.000Z",
          grantedScopes: ["RoleEligibilitySchedule.Read.Directory"]
        },
        pimGroup: {
          hasToken: true,
          expiresAt: "2026-05-18T14:00:00.000Z",
          grantedScopes: ["PrivilegedEligibilitySchedule.Read.AzureADGroup"]
        }
      },
      azureManagement: {
        hasToken: true,
        expiresAt: "2026-05-18T14:00:00.000Z"
      }
    };
    const second: TokenStatus = {
      ...first,
      graphTargets: {
        ...first.graphTargets,
        pimGroup: {
          hasToken: true,
          expiresAt: "2026-05-18T15:00:00.000Z",
          grantedScopes: ["PrivilegedAssignmentSchedule.ReadWrite.AzureADGroup"]
        }
      }
    };

    expect(buildTargetCacheKey(second, "directoryRole")).toBe(buildTargetCacheKey(first, "directoryRole"));
    expect(buildTargetCacheKey(second, "azureRole")).toBe(buildTargetCacheKey(first, "azureRole"));
    expect(buildTargetCacheKey(second, "pimGroup")).not.toBe(buildTargetCacheKey(first, "pimGroup"));
  });

  test("isolates cached role data by tenant and principal", () => {
    const first: TokenStatus = {
      graph: { hasToken: true, tenantId: "tenant-a", principalId: "user-a" },
      azureManagement: { hasToken: false }
    };
    const second: TokenStatus = {
      graph: { hasToken: true, tenantId: "tenant-b", principalId: "user-a" },
      azureManagement: { hasToken: false }
    };
    expect(buildTargetCacheKey(first, "directoryRole")).not.toBe(buildTargetCacheKey(second, "directoryRole"));
  });

  test("allows scope-changed display cache only for the same tenant and principal", () => {
    const previous: TokenStatus = {
      graph: {
        hasToken: true,
        tenantId: "tenant-a",
        principalId: "user-a",
        grantedScopes: ["PrivilegedAssignmentSchedule.ReadWrite.AzureADGroup"]
      },
      azureManagement: { hasToken: false }
    };
    const current: TokenStatus = {
      graph: {
        hasToken: true,
        tenantId: "tenant-a",
        principalId: "user-a",
        grantedScopes: ["PrivilegedEligibilitySchedule.Read.AzureADGroup"]
      },
      azureManagement: { hasToken: false }
    };
    const anotherAccount: TokenStatus = {
      ...current,
      graph: { ...current.graph, principalId: "user-b" }
    };
    const previousKey = buildTargetCacheKey(previous, "pimGroup");

    expect(isTargetCacheKeyForCurrentIdentity(previousKey, current, "pimGroup")).toBe(true);
    expect(isTargetCacheKeyForCurrentIdentity(previousKey, anotherAccount, "pimGroup")).toBe(false);
  });
});
