import { describe, expect, test } from "vitest";
import {
  compareGraphTokenClaims,
  selectBestStoredGraphTokenForTarget,
  selectPortalTokenCandidates
} from "../src/lib/tokenCandidates";

const NOW = Date.parse("2026-07-15T10:00:00.000Z");
const graphClaims = {
  aud: "https://graph.microsoft.com",
  tid: "tenant-1",
  oid: "user-1",
  scp: "RoleAssignmentSchedule.ReadWrite.Directory PrivilegedAssignmentSchedule.ReadWrite.AzureADGroup"
};
const broadScopes = `${graphClaims.scp} RoleEligibilitySchedule.Read.Directory PrivilegedEligibilitySchedule.Read.AzureADGroup`;

describe("portal token candidate selection", () => {
  test("both Graph sources prefer a usable grant over extra scopes at the five-minute write cutoff", () => {
    const deadline = NOW + 5 * 60_000;
    const near = createToken({ ...graphClaims, scp: broadScopes, exp: deadline / 1000 });
    const fresh = createToken({ ...graphClaims, exp: (deadline + 1_000) / 1000 });
    for (const tokens of [[near, fresh], [fresh, near]]) {
      expect(selectPortalTokenCandidates(tokens, { now: NOW }).map((entry) => entry.token)).toEqual([fresh]);
      for (const target of [undefined, "directoryRole", "pimGroup"] as const) {
        const stored = tokens.map((token) => ({ token, timestamp: token === near ? NOW : NOW - 1_000 }));
        expect(selectBestStoredGraphTokenForTarget(stored, target, NOW)?.token).toBe(fresh);
        // Both pass the safety window here, so the broader grant is still preferred.
        expect(selectBestStoredGraphTokenForTarget(stored, target, NOW - 1_000)?.token).toBe(near);
      }
    }
  });

  test("freshness cannot replace activation scopes or a stronger authentication context", () => {
    const challenged = createToken({ ...graphClaims, amr: ["mfa"], exp: NOW / 1000 + 90 });
    const ordinary = createToken({ ...graphClaims, exp: NOW / 1000 + 3600 });
    const readOnly = createToken({ ...graphClaims, amr: ["mfa"], exp: NOW / 1000 + 7200,
      scp: "RoleEligibilitySchedule.Read.Directory PrivilegedEligibilitySchedule.Read.AzureADGroup" });
    const tokens = [ordinary, readOnly, challenged];
    expect(selectPortalTokenCandidates(tokens, { now: NOW }).map((entry) => entry.token)).toEqual([challenged]);
    for (const target of ["directoryRole", "pimGroup"] as const) {
      expect(selectBestStoredGraphTokenForTarget(tokens.map((token) => ({ token })), target, NOW)?.token).toBe(challenged);
    }
  });

  test("equivalent grants keep the current generation regardless of portal scan order", () => {
    const first = { ...graphClaims, exp: NOW / 1000 + 3600, jti: "grant-a" };
    const second = { ...first, jti: "grant-b" };
    for (const target of [undefined, "directoryRole", "pimGroup"] as const) {
      expect(compareGraphTokenClaims(first, second, target, NOW)).toBe(0);
      expect(compareGraphTokenClaims(second, first, target, NOW)).toBe(0);
    }
    const candidates = [createToken(first), createToken(second)];
    expect(selectPortalTokenCandidates(candidates, { now: NOW }))
      .toEqual(selectPortalTokenCandidates([...candidates].reverse(), { now: NOW }));
  });

  test("cannot let an unrepresentable high-scoring expiry displace a usable token", () => {
    const claims = { aud: "https://graph.microsoft.com", tid: "tenant-1", oid: "user-1", scp: "RoleAssignmentSchedule.ReadWrite.Directory" };
    const usable = createToken({ ...claims, exp: (NOW + 60_250) / 1000 });
    const malformed = createToken({ ...claims, exp: 10_000_000_000_000, scp: `${claims.scp} PrivilegedAssignmentSchedule.ReadWrite.AzureADGroup` });
    expect(selectPortalTokenCandidates([malformed, usable], { now: NOW }).map((candidate) => candidate.token)).toEqual([usable]);
    expect(selectBestStoredGraphTokenForTarget([{ token: malformed }, { token: usable }], "directoryRole", NOW)?.token).toBe(usable);
  });

  test("keeps separate Graph tokens needed by Entra roles and PIM Groups", () => {
    const directoryToken = createToken({
      aud: "https://graph.microsoft.com",
      tid: "tenant-1",
      oid: "user-1",
      scp: "RoleAssignmentSchedule.ReadWrite.Directory",
      exp: Math.floor((NOW + 60 * 60_000) / 1000)
    });
    const groupToken = createToken({
      aud: "https://graph.microsoft.com",
      tid: "tenant-1",
      oid: "user-1",
      scp: "PrivilegedAssignmentSchedule.ReadWrite.AzureADGroup",
      exp: Math.floor((NOW + 60 * 60_000) / 1000)
    });

    const selected = selectPortalTokenCandidates([directoryToken, groupToken], { now: NOW });

    expect(selected.filter((candidate) => candidate.tokenKind === "graph").map((candidate) => candidate.token)).toEqual(
      expect.arrayContaining([directoryToken, groupToken])
    );
  });

  test("never combines portal tokens from different tenant identities", () => {
    const tenantAGraph = createToken({
      aud: "https://graph.microsoft.com",
      tid: "tenant-a",
      oid: "user-a",
      scp: "RoleAssignmentSchedule.ReadWrite.Directory",
      exp: Math.floor((NOW + 60 * 60_000) / 1000)
    });
    const tenantBGraph = createToken({
      aud: "https://graph.microsoft.com",
      tid: "tenant-b",
      oid: "user-b",
      scp: "RoleAssignmentSchedule.ReadWrite.Directory PrivilegedAssignmentSchedule.ReadWrite.AzureADGroup",
      exp: Math.floor((NOW + 60 * 60_000) / 1000)
    });
    const tenantBAzure = createToken({
      aud: "https://management.azure.com/",
      tid: "tenant-b",
      oid: "user-b",
      exp: Math.floor((NOW + 60 * 60_000) / 1000)
    });

    const selected = selectPortalTokenCandidates([tenantAGraph, tenantBGraph, tenantBAzure], { now: NOW });

    expect(new Set(selected.map((candidate) => candidate.identity))).toEqual(new Set(["tenant-b:user-b"]));
    expect(selected.map((candidate) => candidate.token)).toEqual(expect.arrayContaining([tenantBGraph, tenantBAzure]));
  });

  test("prefers the currently captured identity when that portal account is still represented", () => {
    const tenantAGraph = createToken({
      aud: "https://graph.microsoft.com",
      tid: "tenant-a",
      oid: "user-a",
      scp: "RoleAssignmentSchedule.ReadWrite.Directory",
      exp: Math.floor((NOW + 60 * 60_000) / 1000)
    });
    const tenantBGraph = createToken({
      aud: "https://graph.microsoft.com",
      tid: "tenant-b",
      oid: "user-b",
      scp: "RoleAssignmentSchedule.ReadWrite.Directory PrivilegedAssignmentSchedule.ReadWrite.AzureADGroup",
      exp: Math.floor((NOW + 60 * 60_000) / 1000)
    });

    const selected = selectPortalTokenCandidates(
      [tenantAGraph, tenantBGraph],
      { now: NOW, preferredIdentity: "TENANT-A:USER-A" }
    );

    expect(selected).toHaveLength(1);
    expect(selected[0]).toMatchObject({ identity: "tenant-a:user-a", token: tenantAGraph });
  });

  test("selects the newer equally capable identity when no passive-tab preference is supplied", () => {
    const olderAccountToken = createToken({
      aud: "https://graph.microsoft.com",
      tid: "tenant-a",
      oid: "user-a",
      scp: "RoleAssignmentSchedule.ReadWrite.Directory PrivilegedAssignmentSchedule.ReadWrite.AzureADGroup",
      exp: Math.floor((NOW + 30 * 60_000) / 1000)
    });
    const activeAccountToken = createToken({
      aud: "https://graph.microsoft.com",
      tid: "tenant-b",
      oid: "user-b",
      scp: "RoleAssignmentSchedule.ReadWrite.Directory PrivilegedAssignmentSchedule.ReadWrite.AzureADGroup",
      exp: Math.floor((NOW + 60 * 60_000) / 1000)
    });

    const selected = selectPortalTokenCandidates([olderAccountToken, activeAccountToken], { now: NOW });

    expect(new Set(selected.map((candidate) => candidate.identity))).toEqual(new Set(["tenant-b:user-b"]));
  });

  test("does not let a target-specific read token shadow a generic write-capable token", () => {
    const readOnlyGroupToken = createToken({
      aud: "https://graph.microsoft.com",
      tid: "tenant-1",
      oid: "user-1",
      scp: "PrivilegedEligibilitySchedule.Read.AzureADGroup PrivilegedAssignmentSchedule.Read.AzureADGroup",
      exp: Math.floor((NOW + 90 * 60_000) / 1000)
    });
    const writeCapableGroupToken = createToken({
      aud: "https://graph.microsoft.com",
      tid: "tenant-1",
      oid: "user-1",
      scp: "PrivilegedAssignmentSchedule.ReadWrite.AzureADGroup PrivilegedEligibilitySchedule.ReadWrite.AzureADGroup",
      exp: Math.floor((NOW + 60 * 60_000) / 1000)
    });

    const selected = selectBestStoredGraphTokenForTarget([
      { token: readOnlyGroupToken, timestamp: NOW + 1_000, source: "PIM list" },
      { token: writeCapableGroupToken, timestamp: NOW, source: "PIM activation" }
    ], "pimGroup", NOW);

    expect(selected?.token).toBe(writeCapableGroupToken);
  });
});

function createToken(payload: Record<string, unknown>): string {
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  return `${encode({ alg: "none", typ: "JWT" })}.${encode(payload)}.signature`;
}
