import { describe, expect, test } from "vitest";
import {
  applyQuickFilters,
  buildActivationItemLookup,
  filterAssignedActiveItems,
  formatActivationItemStatusLabel,
  formatRemainingActivationTime,
  getActivationStatusTitle,
  getBundlePreflight,
  getRowActionState,
  getRowPolicySummary,
  getRemainingActivationTimeUpdateDelay,
  mergeEligibleWithActive,
  shouldShowRemainingActivationTime,
  type QuickFilter
} from "../src/lib/popupModel";
import type { ActivationItem, QuickPimBundle } from "../src/lib/types";

const eligibleRole: ActivationItem = {
  id: "directoryRole:reader:/",
  type: "directoryRole",
  sourceName: "Reader",
  displayName: "Reader",
  principalId: "user-1",
  roleDefinitionId: "reader",
  directoryScopeId: "/",
  scopeLabel: "Tenant",
  status: "eligible",
  activationRequirements: { justification: true, maxDurationHours: 4 }
};

const activeRole: ActivationItem = {
  ...eligibleRole,
  id: "directoryRole:admin:/",
  sourceName: "Admin",
  displayName: "Admin",
  roleDefinitionId: "admin",
  status: "active",
  activeUntil: "2026-05-18T16:00:00.000Z",
  assignmentScheduleId: "schedule-1"
};

const blockedActiveRole: ActivationItem = {
  ...activeRole,
  id: "directoryRole:blocked:/",
  roleDefinitionId: "blocked",
  assignmentScheduleId: undefined,
  assignmentScheduleInstanceId: undefined
};

const assignedActiveRole: ActivationItem = {
  ...activeRole,
  id: "directoryRole:assigned:/",
  roleDefinitionId: "assigned",
  activeAssignmentType: "assigned",
  assignmentScheduleId: "assigned-schedule"
};

const pendingRole: ActivationItem = {
  ...eligibleRole,
  id: "directoryRole:pending:/",
  roleDefinitionId: "pending",
  displayName: "Pending Admin",
  pendingApprovalRequestId: "approval-1",
  status: "pendingApproval"
};

describe("popup action helpers", () => {
  test("explains selectable and blocked row states", () => {
    const beforeExpiry = Date.parse("2026-05-18T12:00:00.000Z");
    expect(getRowActionState(eligibleRole, beforeExpiry)).toMatchObject({ mode: "activate", selectable: true });
    expect(getRowActionState(activeRole, beforeExpiry)).toMatchObject({ mode: "deactivate", selectable: true });
    expect(getRowActionState(activeRole, Date.parse("2026-05-18T16:00:00.000Z"))).toMatchObject({
      mode: "deactivate",
      selectable: false,
      reason: "This PIM activation has expired. Refresh roles to update its status."
    });
    expect(getRowActionState(blockedActiveRole, beforeExpiry)).toMatchObject({
      mode: "deactivate",
      selectable: false,
      reason: "Microsoft did not identify this assignment as a PIM activation, so QuickPIM++ will not try to disable it."
    });
    expect(getRowActionState(assignedActiveRole, beforeExpiry)).toMatchObject({
      mode: "deactivate",
      selectable: false,
      reason: "This role is active through an assigned access grant, not a PIM activation, so it cannot be disabled from QuickPIM++."
    });
    expect(getRowActionState(pendingRole, beforeExpiry)).toMatchObject({
      selectable: false,
      reason: "This request is pending approval."
    });
  });

  test("keeps a submitted request non-selectable without claiming it needs approval", () => {
    const submitted = { ...pendingRole, pendingApprovalRequestId: undefined };
    expect(formatActivationItemStatusLabel(submitted)).toBe("Request pending");
    expect(getActivationStatusTitle(submitted)).toBe("Activation request is pending.");
    expect(getRowActionState(submitted)).toEqual({ selectable: false, reason: "This request is pending." });
    expect(formatActivationItemStatusLabel(pendingRole)).toBe("Awaiting approval");
  });

  test("labels PIM activations and assigned active access differently", () => {
    expect(formatActivationItemStatusLabel({ ...activeRole, activeAssignmentType: "activated" })).toBe("PIM active");
    expect(formatActivationItemStatusLabel(assignedActiveRole)).toBe("Assigned");
    expect(getActivationStatusTitle(assignedActiveRole)).toBe(
      "Assigned access is active without a PIM activation and cannot be disabled from QuickPIM++."
    );
  });

  test("shows the nearest scheduled activation as pending without offering an action", () => {
    const now = Date.now();
    const next: ActivationItem = {
      ...eligibleRole,
      status: "scheduled",
      activeFrom: new Date(now + 60_000).toISOString(),
      activeUntil: new Date(now + 61 * 60_000).toISOString(),
      pendingApprovalRequestId: "next-request"
    };
    const later: ActivationItem = {
      ...next,
      activeFrom: new Date(now + 2 * 3600_000).toISOString(),
      activeUntil: new Date(now + 3 * 3600_000).toISOString(),
      pendingApprovalRequestId: "later-request"
    };
    for (const overlays of [[later, next], [next, later]]) {
      const rows = mergeEligibleWithActive([eligibleRole], overlays);
      expect(rows).toMatchObject([next]);
      expect(formatActivationItemStatusLabel(rows[0])).toBe("Scheduled");
      expect(getRowActionState(rows[0], now).selectable).toBe(false);
      expect(shouldShowRemainingActivationTime(rows[0], true, now)).toBe(false);
      expect(applyQuickFilters(rows, ["active"])).toEqual([]);
      expect(getBundlePreflight({ id: "bundle:reader", name: "Reader", itemIds: [eligibleRole.id] }, rows, ""))
        .toMatchObject({ readyCount: 0, alreadyActiveCount: 0, pendingApprovalCount: 1, isBlocked: true });
    }
  });

  test("keeps a current PIM activation visible ahead of a scheduled continuation", () => {
    const now = Date.now();
    const current: ActivationItem = {
      ...eligibleRole,
      status: "active",
      activeAssignmentType: "activated",
      assignmentScheduleId: "current-schedule",
      activeFrom: new Date(now - 60_000).toISOString(),
      activeUntil: new Date(now + 60_000).toISOString()
    };
    const continuation: ActivationItem = {
      ...eligibleRole,
      status: "scheduled",
      pendingApprovalRequestId: "continuation",
      activeFrom: new Date(now + 61_000).toISOString(),
      activeUntil: new Date(now + 3600_000).toISOString()
    };
    for (const overlays of [[current, continuation], [continuation, current]]) {
      const rows = mergeEligibleWithActive([eligibleRole], overlays);
      expect(rows).toMatchObject([current]);
      expect(rows[0].pendingApprovalRequestId).toBeUndefined();
      expect(getRowActionState(rows[0], now)).toMatchObject({ mode: "deactivate", selectable: true });
    }
  });

  test("matches Microsoft role identities case-insensitively and prefers a PIM activation over assigned access", () => {
    const eligible = {
      ...eligibleRole,
      id: "directoryRole:ROLE-1:/AdministrativeUnits/AU-1",
      roleDefinitionId: "ROLE-1",
      directoryScopeId: "/AdministrativeUnits/AU-1"
    };
    const assigned = {
      ...eligible,
      id: "directoryRole:role-1:/administrativeunits/au-1",
      roleDefinitionId: "role-1",
      directoryScopeId: "/administrativeunits/au-1/",
      status: "active" as const,
      activeAssignmentType: "assigned" as const,
      assignmentScheduleId: undefined
    };
    const activated = {
      ...assigned,
      activeAssignmentType: "activated" as const,
      assignmentScheduleId: "pim-schedule-1",
      activeFrom: "2026-05-18T15:55:00.000Z",
      activeUntil: "2026-05-18T16:00:00.000Z"
    };

    expect(mergeEligibleWithActive([eligible], [activated, assigned], { includeActiveOnly: true })).toMatchObject([{
      id: eligible.id,
      status: "active",
      activeAssignmentType: "activated",
      assignmentScheduleId: "pim-schedule-1",
      activeFrom: activated.activeFrom
    }]);
    expect(mergeEligibleWithActive([eligible], [assigned, activated], { includeActiveOnly: true })).toHaveLength(1);

    const activeOnly = mergeEligibleWithActive([], [assigned, activated], { includeActiveOnly: true });
    expect(activeOnly).toHaveLength(1);
    expect(activeOnly[0]).toMatchObject({
      activeAssignmentType: "activated",
      assignmentScheduleId: "pim-schedule-1"
    });
  });

  test("keeps administrative-unit activations selectable while the same tenant-wide role is active", () => {
    const scopes = ["/", "/administrativeUnits/au-1", "/administrativeUnits/au-2"];
    const eligibilities: ActivationItem[] = scopes.map((directoryScopeId) => ({
      ...eligibleRole,
      id: `directoryRole:groups-admin:${directoryScopeId}`,
      tenantId: "tenant-1",
      sourceName: "Groups Administrator",
      displayName: "Groups Administrator",
      roleDefinitionId: "groups-admin",
      directoryScopeId,
      scopeLabel: directoryScopeId === "/" ? "Tenant" : directoryScopeId
    }));
    const tenantActive: ActivationItem = {
      ...eligibilities[0],
      status: "active",
      activeAssignmentType: "activated",
      activeUntil: "2026-05-18T16:00:00.000Z",
      assignmentScheduleId: "tenant-schedule"
    };

    const rows = mergeEligibleWithActive(eligibilities, [tenantActive], { includeActiveOnly: true });
    const lookup = buildActivationItemLookup(rows);
    const now = Date.parse("2026-05-18T12:00:00.000Z");

    expect(rows).toHaveLength(3);
    expect(rows.map((item) => item.status)).toEqual(["active", "eligible", "eligible"]);
    expect(getRowActionState(rows[0], now)).toMatchObject({ mode: "deactivate", selectable: true });
    for (const eligible of eligibilities.slice(1)) {
      const scopedRow = lookup.get(eligible.id);
      expect(scopedRow).toEqual(eligible);
      expect(getRowActionState(scopedRow!, now)).toMatchObject({ mode: "activate", selectable: true });
      expect(scopedRow?.assignmentScheduleId).toBeUndefined();
    }
  });

  test("hides assigned active roles by default without hiding PIM activations", () => {
    const pimActiveRole = { ...activeRole, activeAssignmentType: "activated" as const };
    const unknownActiveRole = { ...blockedActiveRole, activeAssignmentType: "unknown" as const };
    expect(filterAssignedActiveItems([eligibleRole, pimActiveRole, assignedActiveRole, unknownActiveRole], false)).toEqual([
      eligibleRole,
      pimActiveRole
    ]);
    expect(filterAssignedActiveItems([eligibleRole, pimActiveRole, assignedActiveRole, unknownActiveRole], true)).toEqual([
      eligibleRole,
      pimActiveRole,
      assignedActiveRole,
      unknownActiveRole
    ]);
    expect(formatActivationItemStatusLabel(activeRole)).toBe("PIM active");
  });

  test("formats and limits remaining-time counters to visible PIM activations", () => {
    const now = Date.parse("2026-05-18T12:00:00.000Z");
    expect(formatRemainingActivationTime("2026-05-18T14:05:30.000Z", now)).toBe("2h 05m");
    expect(formatRemainingActivationTime("2026-05-18T13:00:00.000Z", now)).toBe("60m 00s");
    expect(formatRemainingActivationTime("2026-05-18T12:59:05.000Z", now)).toBe("59m 05s");
    expect(formatRemainingActivationTime("2026-05-18T12:00:42.000Z", now)).toBe("0m 42s");
    expect(formatRemainingActivationTime("2026-05-18T11:59:00.000Z", now)).toBeUndefined();
    expect(formatRemainingActivationTime("invalid", now)).toBeUndefined();

    const pimActiveRole = { ...activeRole, activeAssignmentType: "activated" as const };
    expect(shouldShowRemainingActivationTime(pimActiveRole, true, now)).toBe(true);
    expect(shouldShowRemainingActivationTime(pimActiveRole, false, now)).toBe(false);
    expect(shouldShowRemainingActivationTime(assignedActiveRole, true, now)).toBe(false);
    expect(shouldShowRemainingActivationTime(eligibleRole, true, now)).toBe(false);
    expect(getRemainingActivationTimeUpdateDelay("2026-05-18T14:05:30.000Z", now)).toBe(31_020);
    expect(getRemainingActivationTimeUpdateDelay("2026-05-18T12:59:05.000Z", now)).toBe(1_020);
    expect(getRemainingActivationTimeUpdateDelay("2026-05-18T11:59:00.000Z", now)).toBeUndefined();
  });

  test("summarizes approval only when the policy explicitly answers it", () => {
    expect(getRowPolicySummary(eligibleRole)).toEqual([
      "Max duration: 4 hours",
      "Reason required",
      "Ticket not required"
    ]);
    expect(getRowPolicySummary({ ...eligibleRole, activationRequirements: { isApprovalRequired: false } }))
      .toContain("Approval not required");
    const confirmed: ActivationItem = { ...eligibleRole, activationRequirements: { isApprovalRequired: true } };
    const pending: ActivationItem = { ...confirmed, activationPolicyState: "pending" };
    expect(getRowPolicySummary(confirmed)).toContain("Approval required");
    expect(getRowPolicySummary(pending)).not.toContain("Approval required");
    const bundle = { id: "reader", name: "Reader", itemIds: [eligibleRole.id] };
    expect(getBundlePreflight(bundle, [confirmed], "Check access").needsApproval).toBe(true);
    expect(getBundlePreflight(bundle, [pending], "Check access").needsApproval).toBe(false);
    expect(getBundlePreflight(bundle, [eligibleRole], "Check access").needsApproval).toBe(false);
  });

  test("an old active overlay cannot restore an approval requirement after a policy update", () => {
    const overlay: ActivationItem = { ...eligibleRole, status: "active", activationRequirements: { isApprovalRequired: true } };
    for (const isApprovalRequired of [false, undefined]) {
      const current = { ...eligibleRole, activationRequirements: { isApprovalRequired } };
      const [merged] = mergeEligibleWithActive([current], [overlay]);
      expect(merged.status).toBe("active");
      expect(merged.activationRequirements?.isApprovalRequired).toBe(isApprovalRequired);
    }
  });

  test("applies quick filters after row data is assembled", () => {
    const filters: QuickFilter[] = ["active"];
    expect(applyQuickFilters([
      { ...eligibleRole, isPrivileged: true },
      { ...activeRole, isPrivileged: true },
      { ...assignedActiveRole, isPrivileged: false }
    ], filters)).toEqual([{ ...activeRole, isPrivileged: true }]);
  });
});

describe("bundle preflight", () => {
  test("counts ready, skipped, pending, blocked, required inputs, and strictest duration", () => {
    const bundle: QuickPimBundle = {
      id: "bundle:ops",
      name: "Ops",
      itemIds: [eligibleRole.id, activeRole.id, pendingRole.id, "missing"],
      defaultDurationHours: 8
    };

    expect(getBundlePreflight(bundle, [eligibleRole, activeRole, pendingRole], "")).toMatchObject({
      readyCount: 1,
      alreadyActiveCount: 1,
      pendingApprovalCount: 1,
      missingCount: 1,
      needsJustification: true,
      isBlocked: true,
      blockedReason: "A required justification is missing.",
      strictestMaxDurationHours: 4,
      durationHours: 4
    });
  });

  test("resolves tenant-qualified bundle identities against the current tenant items", () => {
    const tenantRole = { ...eligibleRole, tenantId: "tenant-one" };
    const bundle: QuickPimBundle = {
      id: "bundle:tenant-ops",
      name: "Tenant ops",
      itemIds: ["tenant:tenant-one:directoryRole:reader:/"],
      defaultJustification: "Complete approved maintenance"
    };

    expect(getBundlePreflight(bundle, [tenantRole], "")).toMatchObject({
      readyCount: 1,
      missingCount: 0,
      isBlocked: false
    });
  });
});
