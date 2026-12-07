import { normalizeDomain, normalizeSeverity } from '../services/rfcParser';
import { listDecisions } from '../storage/decisionStore';
import type {
  DecisionDomain,
  DecisionSeverity,
  ListActiveDecisionsActionInput,
  ListActiveDecisionsActionOutput,
} from '../types';

function splitFilterValues(raw?: string): string[] {
  if (!raw) return [];
  return raw
    .split(/[,;|]|\band\b/i)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

export async function handler(
  payload?: ListActiveDecisionsActionInput
): Promise<ListActiveDecisionsActionOutput> {
  try {
    const includeSuperseded = Boolean(payload?.includeSuperseded);
    let decisions = await listDecisions(includeSuperseded);

    const domainTokens = splitFilterValues(payload?.domain);
    if (domainTokens.length > 0) {
      const targetDomains = new Set<DecisionDomain>(domainTokens.map(normalizeDomain));
      decisions = decisions.filter((d) => targetDomains.has(d.domain));
    }

    const severityTokens = splitFilterValues(payload?.severity);
    if (severityTokens.length > 0) {
      const targetSeverities = new Set<DecisionSeverity>(severityTokens.map(normalizeSeverity));
      decisions = decisions.filter((d) => targetSeverities.has(d.severity));
    }

    return {
      success: true,
      totalCount: decisions.length,
      decisions: decisions.map((d) => ({
        id: d.id,
        title: d.title,
        constraintSummary: d.constraintSummary,
        domain: d.domain,
        severity: d.severity,
        status: d.status,
        keywords: d.keywords,
        forbiddenTerms: d.forbiddenTerms,
        requiredTerms: d.requiredTerms,
        ownerAccountId: d.ownerAccountId,
        ownerDisplayName: d.ownerDisplayName,
        confluenceUrl: d.confluenceUrl,
      })),
      message:
        decisions.length === 0
          ? 'No matching organizational decisions found.'
          : `Found ${decisions.length} matching organizational decision(s).`,
    };
  } catch (error) {
    console.error('[action:listActiveDecisions] Error:', error);
    return {
      success: false,
      totalCount: 0,
      decisions: [],
      message: 'Failed to retrieve active decisions from DecisionTrace storage.',
    };
  }
}
