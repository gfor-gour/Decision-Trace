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

export function applyPolicyFields(defaults: CreateDecisionInput, overrides: PolicyFields): CreateDecisionInput {
  const domain = sanitizeBoundedText(overrides.domain, 30);
  const severity = sanitizeBoundedText(overrides.severity, 10);
  const keywords = overrides.applyGlobally
    ? []
    : parseTerms(overrides.keywords, defaults.keywords);
  return {
    ...defaults,
    title: sanitizeBoundedText(overrides.title, 200) || defaults.title,
    constraintSummary: sanitizeBoundedText(overrides.constraintSummary, 1000) || defaults.constraintSummary,
    keywords,
    forbiddenTerms: parseTerms(overrides.forbiddenTerms, defaults.forbiddenTerms ?? []),
    requiredTerms: parseTerms(overrides.requiredTerms, defaults.requiredTerms ?? []),
    requiredControlMode: normalizeControlMode(overrides.requiredControlMode, defaults.requiredControlMode ?? 'ALL'),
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
  const hasControl = [...(draft.forbiddenTerms ?? []), ...(draft.requiredTerms ?? [])]
    .some((term) => term.trim().length >= 2);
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
