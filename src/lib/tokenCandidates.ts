import {
  GRAPH_TOKEN_TARGETS,
  getGraphTokenAuthStrengthScore,
  getGraphTokenOverallScore,
  getGraphTokenTargetScore,
  hasGraphActivationScope,
  type GraphTokenTarget
} from "./graphTokenCapabilities";
import { validateCapturedToken } from "./security";
import type { AccessSetupTarget, TokenKind } from "./types";

export const MICROSOFT_API_WRITE_TOKEN_MIN_VALIDITY_MS = 5 * 60_000;

export interface SelectedPortalTokenCandidate {
  token: string;
  tokenKind: TokenKind;
  identity: string;
}

export interface StoredGraphTokenCandidate {
  token?: string;
  timestamp?: number;
  source?: string;
}

interface ValidatedCandidate extends SelectedPortalTokenCandidate {
  decoded: Record<string, unknown>;
}

interface IdentitySelection {
  identity: string;
  candidates: SelectedPortalTokenCandidate[];
  coverage: number;
  quality: number;
  latestExpiry: number;
  targetFreshness: number;
}

export function selectPortalTokenCandidates(
  tokens: string[],
  options: { preferredIdentity?: string; requiredTargets?: AccessSetupTarget[]; now?: number } = {}
): SelectedPortalTokenCandidate[] {
  const now = options.now ?? Date.now();
  const byIdentity = new Map<string, ValidatedCandidate[]>();

  [...new Set(tokens)].sort().forEach((token) => {
    for (const tokenKind of ["graph", "azureManagement"] as const) {
      const validation = validateCapturedToken(token, tokenKind, now);
      if (!validation.ok) continue;
      const identity = getCandidateIdentity(validation.decoded);
      if (!identity) continue;
      const candidates = byIdentity.get(identity) || [];
      candidates.push({ token, tokenKind, identity, decoded: validation.decoded });
      byIdentity.set(identity, candidates);
    }
  });

  const selections = [...byIdentity.entries()].map(([identity, candidates]) =>
    buildIdentitySelection(identity, candidates, now, options.requiredTargets)
  );
  if (!selections.length) {
    return [];
  }

  const preferredIdentity = options.preferredIdentity?.trim().toLowerCase();
  const preferred = preferredIdentity
    ? selections.find((selection) => selection.identity === preferredIdentity)
    : undefined;
  return (preferred || selections.sort(compareIdentitySelections)[0]).candidates;
}

// Sort validated grants for a single identity, best first. Return zero for
// equivalent grants so session updates keep the existing cache generation.
export function compareGraphTokenClaims(
  left: Record<string, unknown>,
  right: Record<string, unknown>,
  target: GraphTokenTarget | undefined,
  now: number
): number {
  const targets = target ? [target] : GRAPH_TOKEN_TARGETS;
  const leftWrites = targets.filter((source) => hasGraphActivationScope(left, source)).length;
  const rightWrites = targets.filter((source) => hasGraphActivationScope(right, source)).length;
  if (leftWrites !== rightWrites) return rightWrites - leftWrites;

  const auth = getGraphTokenAuthStrengthScore(right) - getGraphTokenAuthStrengthScore(left);
  if (leftWrites) {
    if (auth) return auth;
    // A grant with extra scopes is no use for a write if it will already
    // fail the worker's minimum remaining lifetime check.
    const deadline = now + MICROSOFT_API_WRITE_TOKEN_MIN_VALIDITY_MS;
    const leftUsable = Number(left.exp) * 1000 > deadline;
    const rightUsable = Number(right.exp) * 1000 > deadline;
    if (leftUsable !== rightUsable) return leftUsable ? -1 : 1;
  }

  const score = target
    ? getGraphTokenTargetScore(right, target) - getGraphTokenTargetScore(left, target)
    : getGraphTokenOverallScore(right) - getGraphTokenOverallScore(left);
  return score || auth || Number(right.exp) - Number(left.exp);
}

export function selectBestStoredGraphTokenForTarget(
  candidates: StoredGraphTokenCandidate[],
  target: GraphTokenTarget | undefined,
  now = Date.now()
): StoredGraphTokenCandidate | undefined {
  return candidates
    .flatMap((candidate) => {
      if (!candidate.token) return [];
      const validation = validateCapturedToken(candidate.token, "graph", now);
      return validation.ok ? [{ candidate, decoded: validation.decoded }] : [];
    })
    .sort((left, right) =>
      compareGraphTokenClaims(left.decoded, right.decoded, target, now)
      || (right.candidate.timestamp || 0) - (left.candidate.timestamp || 0)
      || String(left.candidate.token).localeCompare(String(right.candidate.token))
    )[0]?.candidate;
}

function buildIdentitySelection(
  identity: string,
  candidates: ValidatedCandidate[],
  now: number,
  requiredTargets?: AccessSetupTarget[]
): IdentitySelection {
  const graphCandidates = candidates.filter((candidate) => candidate.tokenKind === "graph");
  const azureCandidates = candidates.filter((candidate) => candidate.tokenKind === "azureManagement");
  const genericGraph = selectGraphCandidate(graphCandidates, now);
  const directoryGraph = selectGraphCandidate(graphCandidates, now, "directoryRole");
  const pimGroupGraph = selectGraphCandidate(graphCandidates, now, "pimGroup");
  const azure = azureCandidates.sort((left, right) =>
    Number(right.decoded.exp) - Number(left.decoded.exp) || left.token.localeCompare(right.token)
  )[0];
  const selected = dedupeCandidates([genericGraph, directoryGraph, pimGroupGraph, azure]);
  const required = new Set(requiredTargets?.length ? requiredTargets : ["directoryRole", "pimGroup", "azureRole"]);
  const targetCandidates = [
    required.has("directoryRole") ? directoryGraph : undefined,
    required.has("pimGroup") ? pimGroupGraph : undefined,
    required.has("azureRole") ? azure : undefined
  ].filter((candidate): candidate is ValidatedCandidate => Boolean(candidate));
  const coverage = targetCandidates.length;
  const quality = candidateScore(genericGraph, (candidate) => getGraphTokenOverallScore(candidate.decoded))
    + candidateScore(directoryGraph, (candidate) => getGraphTokenTargetScore(candidate.decoded, "directoryRole"))
    + candidateScore(pimGroupGraph, (candidate) => getGraphTokenTargetScore(candidate.decoded, "pimGroup"))
    + Number(Boolean(azure));

  return {
    identity,
    candidates: selected.map(({ token, tokenKind, identity: candidateIdentity }) => ({
      token,
      tokenKind,
      identity: candidateIdentity
    })),
    coverage,
    quality,
    latestExpiry: Math.max(0, ...selected.map((candidate) => Number(candidate.decoded.exp) || 0)),
    targetFreshness: targetCandidates.length
      ? Math.min(...targetCandidates.map((candidate) => Number(candidate.decoded.exp) || 0))
      : 0
  };
}

function selectGraphCandidate(
  candidates: ValidatedCandidate[],
  now: number,
  target?: GraphTokenTarget
): ValidatedCandidate | undefined {
  return candidates
    .filter((candidate) => !target || getGraphTokenTargetScore(candidate.decoded, target) > 0)
    .sort((left, right) =>
      compareGraphTokenClaims(left.decoded, right.decoded, target, now) || left.token.localeCompare(right.token)
    )[0];
}

function dedupeCandidates(candidates: Array<ValidatedCandidate | undefined>): ValidatedCandidate[] {
  const seen = new Set<string>();
  return candidates.filter((candidate): candidate is ValidatedCandidate => {
    if (!candidate) return false;
    const key = `${candidate.tokenKind}:${candidate.token}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function candidateScore(
  candidate: ValidatedCandidate | undefined,
  getScore: (candidate: ValidatedCandidate) => number
): number {
  return candidate ? getScore(candidate) : 0;
}

function compareIdentitySelections(left: IdentitySelection, right: IdentitySelection): number {
  return right.coverage - left.coverage
    || right.targetFreshness - left.targetFreshness
    || right.quality - left.quality
    || right.latestExpiry - left.latestExpiry
    || left.identity.localeCompare(right.identity);
}

function getCandidateIdentity(decoded: Record<string, unknown>): string | undefined {
  return typeof decoded.tid === "string" && typeof decoded.oid === "string"
    ? `${decoded.tid.toLowerCase()}:${decoded.oid.toLowerCase()}`
    : undefined;
}
