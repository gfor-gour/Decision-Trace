import { fetchConfluencePageById } from '../services/confluenceService';
import { fetchCurrentJiraUser } from '../services/jiraService';
import {
  normalizeDomain,
  normalizeSeverity,
  parseConfluenceRfcToDecision,
} from '../services/rfcParser';
import {
  appendAuditEvent,
  createDecision,
  findDecisionByConfluencePageId,
  isValidConfluencePageId,
  sanitizeBoundedText,
} from '../storage/decisionStore';
import type {
  ForgeActionContext,
  RegisterDecisionActionInput,
  RegisterDecisionActionOutput,
} from '../types';

function splitCsv(raw?: string): string[] {
  if (!raw) return [];
  return raw
    .split(/[,;|]/)
    .map((s) => s.trim().toLowerCase().slice(0, 80))
    .filter((s) => s.length >= 2)
    .slice(0, 30);
}

function getActorAccountId(context?: ForgeActionContext): string {
  return context?.principal?.accountId ?? context?.accountId ?? 'rovo-user';
}

export async function handler(
  payload: RegisterDecisionActionInput,
  context?: ForgeActionContext
): Promise<RegisterDecisionActionOutput> {
  try {
    const user = await fetchCurrentJiraUser();
    const actorAccountId = user?.accountId ?? getActorAccountId(context);
    const actorDisplayName = user?.displayName;

    let title = sanitizeBoundedText(payload.title, 200);
    let constraintSummary = sanitizeBoundedText(payload.constraintSummary, 1000);
    let keywords = splitCsv(payload.keywords);
    let forbiddenTerms = splitCsv(payload.forbiddenTerms);
    let requiredTerms = splitCsv(payload.requiredTerms);
    let domain = payload.domain?.trim() ? normalizeDomain(payload.domain) : undefined;
    let severity = payload.severity?.trim() ? normalizeSeverity(payload.severity) : undefined;
    let confluencePageId: string | undefined;
    let confluencePageTitle: string | undefined;
    let confluenceUrl: string | undefined;

    if (payload.confluencePageId && payload.confluencePageId.trim().length > 0) {
      const requestedPageId = payload.confluencePageId.trim();
      if (!isValidConfluencePageId(requestedPageId)) {
        return {
          success: false,
          message: `Invalid Confluence page ID "${requestedPageId}". Expected a numeric page ID.`,
        };
      }

      const existing = await findDecisionByConfluencePageId(requestedPageId);
      if (existing) {
        return {
          success: true,
          decision: existing,
          message: `Confluence page ${requestedPageId} is already registered as ACTIVE decision "${existing.title}" (${existing.id}).`,
        };
      }

      const page = await fetchConfluencePageById(requestedPageId, 'user');
      if (!page) {
        return {
          success: false,
          message: `Could not read Confluence page ID "${requestedPageId}". Verify the page ID and Confluence permissions.`,
        };
      }

      const parsed = parseConfluenceRfcToDecision(page.title, page.storageHtml);
      confluencePageId = page.id;
      confluencePageTitle = page.title;
      confluenceUrl = page.webUrl;

      if (!title) title = parsed.title;
      if (!constraintSummary) constraintSummary = parsed.constraintSummary;
      if (keywords.length === 0) keywords = parsed.keywords;
      if (forbiddenTerms.length === 0) forbiddenTerms = parsed.forbiddenTerms;
      if (requiredTerms.length === 0) requiredTerms = parsed.requiredTerms;
      if (!domain) domain = parsed.domain;
      if (!severity) severity = parsed.severity;
    }

    if (!title || !constraintSummary) {
      return {
        success: false,
        message:
          'Provide either a valid numeric confluencePageId or both title and constraintSummary to register a decision.',
      };
    }

    if (
      !confluencePageId &&
      (keywords.length === 0 || (forbiddenTerms.length === 0 && requiredTerms.length === 0))
    ) {
      const parsed = parseConfluenceRfcToDecision(title, constraintSummary);
      if (keywords.length === 0) keywords = parsed.keywords;
      if (forbiddenTerms.length === 0) forbiddenTerms = parsed.forbiddenTerms;
      if (requiredTerms.length === 0) requiredTerms = parsed.requiredTerms;
      if (!domain) domain = parsed.domain;
      if (!severity) severity = parsed.severity;
    }

    const decision = await createDecision({
      title,
      constraintSummary,
      keywords,
      forbiddenTerms,
      requiredTerms,
      domain: domain ?? 'GENERAL',
      severity: severity ?? 'MEDIUM',
      ownerAccountId: actorAccountId,
      ownerDisplayName: actorDisplayName,
      confluencePageId,
      confluencePageTitle,
      confluenceUrl,
    });

    await appendAuditEvent({
      eventType: 'DECISION_REGISTERED',
      decisionId: decision.id,
      decisionTitle: decision.title,
      actorAccountId,
      actorDisplayName,
      metadata: {
        domain: decision.domain,
        severity: decision.severity,
        source: confluencePageId ? 'CONFLUENCE_RFC' : 'DIRECT_INPUT',
      },
    });

    return {
      success: true,
      decision,
      message: `Registered ACTIVE decision "${decision.title}" (${decision.id}) in domain ${decision.domain} [${decision.severity}].`,
    };
  } catch (error) {
    console.error('[action:registerDecision] Error:', error);
    return {
      success: false,
      message: 'Failed to register decision due to an internal error. Please verify inputs and retry.',
    };
  }
}
