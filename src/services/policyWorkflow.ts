import {
  createDecision,
  findDecisionByConfluencePageId,
  isValidConfluencePageId,
  sanitizeBoundedText,
  validateSafeConfluenceUrl,
} from '../storage/decisionStore';
import type { CreateDecisionInput, RequiredControlMode } from '../types';
import { fetchConfluencePageById } from './confluenceService';
import { GovernanceError, requirePolicyAdministrator } from './governanceAuthorization';
import { normalizeDomain, normalizeSeverity, parseConfluenceRfcToDecision } from './rfcParser';

export interface PolicyFields {
  title?: string;
  constraintSummary?: string;
  keywords?: string;
  applyGlobally?: boolean;
  forbiddenTerms?: string;
  requiredTerms?: string;
  requiredControlMode?: RequiredControlMode | (string & {});
  domain?: string;
  severity?: string;
  confluenceUrl?: string;
}

function parseTerms(raw: unknown, fallback: string[]): string[] {
  const text = sanitizeBoundedText(raw, 2500);
  return text ? text.split(/[,;|]/).map((term) => term.trim()).filter(Boolean) : fallback;
}

function normalizeControlMode(
  raw: unknown,
  fallback: RequiredControlMode = 'ALL'
): RequiredControlMode {
  const mode = sanitizeBoundedText(raw, 10).toUpperCase();
  if (mode === 'ANY') return 'ANY';
  if (mode === 'ALL') return 'ALL';
  return fallback;
}

function hasExplicitControlMode(raw: unknown): boolean {
  const mode = sanitizeBoundedText(raw, 10).toUpperCase();
  return mode === 'ANY' || mode === 'ALL';
}

function flattenUniqueTerms(groups: string[][]): string[] {
  const seen = new Set<string>();
  const flat: string[] = [];
  for (const group of groups) {
    for (const term of group) {
      const normalized = term.trim();
      const key = normalized.toLowerCase();
      if (normalized && !seen.has(key)) {
        seen.add(key);
        flat.push(normalized);
      }
    }
  }
  return flat;
}

export function parseRequiredControlGroups(
  raw: unknown,
  fallbackTerms: string[],
  fallbackGroups: string[][] | undefined,
  mode: RequiredControlMode,
  fallbackMode: RequiredControlMode = 'ALL',
  explicitModeOverride = false
): {
  requiredTerms: string[];
  requiredControlGroups?: string[][];
  requiredControlMode: RequiredControlMode;
} {
  const text = sanitizeBoundedText(raw, 2500);
  if (text) {
    const parsedGroups: string[][] = [];
    for (const rawEntry of text.split(/[,;]/)) {
      const entry = rawEntry.trim();
      if (!entry) continue;
      const parts = entry
        .split(/\s*\|\s*|\s+\bor\b\s+/i)
        .map((term) => term.trim())
        .filter(Boolean);
      const uniqueGroup: string[] = [];
      const seenInGroup = new Set<string>();
      for (const part of parts) {
        const key = part.toLowerCase();
        if (!seenInGroup.has(key)) {
          seenInGroup.add(key);
          uniqueGroup.push(part);
        }
      }
      if (uniqueGroup.length > 0) {
        parsedGroups.push(uniqueGroup);
      }
    }

    const flatTerms = flattenUniqueTerms(parsedGroups);
    if (flatTerms.length === 0) {
      return { requiredTerms: [], requiredControlGroups: undefined, requiredControlMode: mode };
    }
    const hasNestedGroup = parsedGroups.some((group) => group.length > 1);
    if (hasNestedGroup) {
      return {
        requiredTerms: flatTerms,
        requiredControlGroups: parsedGroups,
        requiredControlMode: parsedGroups.length === 1 ? 'ANY' : 'ALL',
      };
    }
    if (mode === 'ANY') {
      return {
        requiredTerms: flatTerms,
        requiredControlGroups: [flatTerms],
        requiredControlMode: 'ANY',
      };
    }
    return {
      requiredTerms: flatTerms,
      requiredControlGroups: parsedGroups,
      requiredControlMode: 'ALL',
    };
  }

  const cleanedFallbackGroups = (fallbackGroups ?? [])
    .map((group) => group.map((term) => term.trim()).filter(Boolean))
    .filter((group) => group.length > 0);
  const cleanedFallbackTerms = fallbackTerms.map((term) => term.trim()).filter(Boolean);

  if (explicitModeOverride && mode !== fallbackMode) {
    const baseTerms =
      cleanedFallbackTerms.length > 0
        ? cleanedFallbackTerms
        : flattenUniqueTerms(cleanedFallbackGroups);
    if (baseTerms.length === 0) {
      return { requiredTerms: [], requiredControlGroups: undefined, requiredControlMode: mode };
    }
    return {
      requiredTerms: baseTerms,
      requiredControlGroups: mode === 'ANY' ? [baseTerms] : baseTerms.map((term) => [term]),
      requiredControlMode: mode,
    };
  }

  if (cleanedFallbackGroups.length > 0) {
    const flatTerms =
      cleanedFallbackTerms.length > 0
        ? cleanedFallbackTerms
        : flattenUniqueTerms(cleanedFallbackGroups);
    return {
      requiredTerms: flatTerms,
      requiredControlGroups: cleanedFallbackGroups,
      requiredControlMode: mode,
    };
  }

  if (cleanedFallbackTerms.length === 0) {
    return { requiredTerms: [], requiredControlGroups: undefined, requiredControlMode: mode };
  }

  return {
    requiredTerms: cleanedFallbackTerms,
    requiredControlGroups:
      mode === 'ANY' ? [cleanedFallbackTerms] : cleanedFallbackTerms.map((term) => [term]),
    requiredControlMode: mode,
  };
}

export function applyPolicyFields(defaults: CreateDecisionInput, overrides: PolicyFields): CreateDecisionInput {
  const domain = sanitizeBoundedText(overrides.domain, 30);
  const severity = sanitizeBoundedText(overrides.severity, 10);
  const keywords = overrides.applyGlobally
    ? []
    : parseTerms(overrides.keywords, defaults.keywords);
  const fallbackMode = defaults.requiredControlMode ?? 'ALL';
  const requestedMode = normalizeControlMode(overrides.requiredControlMode, fallbackMode);
  const required = parseRequiredControlGroups(
    overrides.requiredTerms,
    defaults.requiredTerms ?? [],
    defaults.requiredControlGroups,
    requestedMode,
    fallbackMode,
    hasExplicitControlMode(overrides.requiredControlMode)
  );
  return {
    ...defaults,
    title: sanitizeBoundedText(overrides.title, 200) || defaults.title,
    constraintSummary: sanitizeBoundedText(overrides.constraintSummary, 1000) || defaults.constraintSummary,
    keywords,
    forbiddenTerms: parseTerms(overrides.forbiddenTerms, defaults.forbiddenTerms ?? []),
    requiredTerms: required.requiredTerms,
    requiredControlGroups: required.requiredControlGroups,
    requiredControlMode: required.requiredControlMode,
    domain: domain && domain !== 'AUTO' ? normalizeDomain(domain) : defaults.domain,
    severity: severity && severity !== 'AUTO' ? normalizeSeverity(severity) : defaults.severity,
  };
}

export async function fetchPolicyPreview(pageId: string) {
  if (!isValidConfluencePageId(pageId)) {
    throw new GovernanceError('A valid Confluence page ID is required.');
  }
  const page = await fetchConfluencePageById(pageId, 'user');
  if (!page || (page.status && page.status !== 'current')) {
    throw new GovernanceError('DecisionTrace could not read a published Confluence page with that ID.');
  }
  if (!page.versionNumber || !Number.isSafeInteger(page.versionNumber) || page.versionNumber < 1) {
    throw new GovernanceError('DecisionTrace could not verify the published Confluence page version.');
  }
  const existing = await findDecisionByConfluencePageId(page.id);
  const parsed = parseConfluenceRfcToDecision(page.title, page.storageHtml);
  const preview = {
    ...parsed,
    confluencePageId: page.id,
    confluencePageTitle: page.title,
    confluenceUrl: page.webUrl,
    confluencePageVersion: page.versionNumber,
    ownerAccountId: existing?.confluencePageVersion ? existing.ownerAccountId ?? page.ownerAccountId : page.ownerAccountId,
    existingDecisionId: existing?.id,
    existingPageVersion: existing?.confluencePageVersion,
  };
  return { preview, existing };
}

export async function registerPolicy(input: PolicyFields & {
  pageId?: string;
  expectedPageVersion?: number;
  refresh?: boolean;
  issueKey?: string;
  source: string;
}) {
  const actor = await requirePolicyAdministrator();
  let existing;
  let defaults: CreateDecisionInput;

  const pageId = sanitizeBoundedText(input.pageId, 50);
  if (pageId) {
    const result = await fetchPolicyPreview(pageId);
    const { preview } = result;
    existing = result.existing;
    if (input.expectedPageVersion !== undefined && input.expectedPageVersion !== preview.confluencePageVersion) {
      throw new GovernanceError('The Confluence page changed. Preview it again before activating the policy.');
    }
    if (existing && !input.refresh) return { decision: existing, created: false, actor };
    if (existing && (!preview.confluencePageVersion ||
      (existing.confluencePageVersion && preview.confluencePageVersion <= existing.confluencePageVersion))) {
      throw new GovernanceError('The Confluence page has no newer published version.');
    }
    defaults = preview;
  } else {
    const title = sanitizeBoundedText(input.title, 200);
    const constraintSummary = sanitizeBoundedText(input.constraintSummary, 1000);
    if (!title || !constraintSummary) {
      throw new GovernanceError('Enter a Confluence page ID or both a title and a policy summary.');
    }
    const confluenceUrl = validateSafeConfluenceUrl(input.confluenceUrl);
    if (input.confluenceUrl && !confluenceUrl) throw new GovernanceError('Enter a valid HTTPS source link.');
    defaults = {
      ...parseConfluenceRfcToDecision(title, constraintSummary),
      title,
      constraintSummary,
      ownerAccountId: actor.accountId,
      ownerDisplayName: actor.displayName,
      confluenceUrl,
    };
  }

  const draft = applyPolicyFields(defaults, input);
  const hasControl = [
    ...(draft.forbiddenTerms ?? []),
    ...(draft.requiredTerms ?? []),
    ...(draft.requiredControlGroups?.flat() ?? []),
  ].some((term) => term.trim().length >= 2);
  if (!hasControl) {
    throw new GovernanceError('Define at least one prohibited pattern or required control before activating this policy.');
  }
  const decision = await createDecision(draft, {
    issueKey: input.issueKey,
    actorAccountId: actor.accountId,
    actorDisplayName: actor.displayName,
    metadata: {
      source: input.source,
      ...(draft.confluencePageVersion ? { confluencePageVersion: draft.confluencePageVersion } : {}),
    },
  }, existing);
  return { decision, created: true, actor };
}
