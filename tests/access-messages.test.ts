import { describe, expect, test } from "vitest";
import { filterLoadErrorsForAccessState } from "../src/lib/accessMessages";
import type { AccessCapabilityItem } from "../src/lib/access";

const readyCapabilities: AccessCapabilityItem[] = [
  { target: "directoryRole", label: "Entra Roles", status: "ready", detail: "Last API check succeeded." },
  { target: "pimGroup", label: "PIM Groups", status: "ready", detail: "Last API check succeeded." },
  { target: "azureRole", label: "Azure Roles", status: "ready", detail: "Last API check succeeded." }
];

describe("popup access messages", () => {
  test("suppresses stale permission errors when all capability checks are ready", () => {
    const errors = filterLoadErrorsForAccessState(
      [
        '{"errorCode":"PermissionScopeNotGranted","message":"Authorization failed due to missing permission scope RoleEligibilitySchedule.Read.Directory"}',
        "Service temporarily unavailable"
      ],
      readyCapabilities
    );

    expect(errors).toEqual(["Service temporarily unavailable"]);
  });

  test("routes permission errors to the feature-specific access warning", () => {
    const errors = filterLoadErrorsForAccessState(
      [
        "Authorization failed due to missing permission scope RoleEligibilitySchedule.Read.Directory",
        "Service temporarily unavailable"
      ],
      [
        readyCapabilities[0],
        { target: "pimGroup", label: "PIM Groups", status: "limited", detail: "Blocked." },
        readyCapabilities[2]
      ]
    );

    expect(errors).toEqual(["Service temporarily unavailable"]);
  });

  test("routes missing, rejected and interactive sign-in errors to access recovery", () => {
    const errors = filterLoadErrorsForAccessState(
      [
        "Graph token is missing.",
        "HTTP 401 · Access denied.",
        "HTTP 403 · Access denied.",
        "InvalidAuthenticationToken",
        "invalid_token",
        "Additional sign-in is required by a claims challenge.",
        "Network unavailable",
        "Request timed out after 401 ms"
      ],
      [
        { target: "directoryRole", label: "Entra Roles", status: "needsPortalRefresh", detail: "Open portal." }
      ]
    );

    expect(errors).toEqual(["Network unavailable", "Request timed out after 401 ms"]);
  });
});
