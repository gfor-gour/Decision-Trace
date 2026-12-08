import {
  governanceErrorMessage,
  listVisibleDecisions,
  requireJiraUser,
} from '../services/governanceAuthorization';
import type {
  DecisionDomain,
  DecisionSeverity,
  ListActiveDecisionsActionInput,
  ListActiveDecisionsActionOutput,
} from '../types';

const VALID_DOMAINS: ReadonlySet<DecisionDomain> = new Set([
  'SECURITY',
  'COMPLIANCE',
  'DATA_PRIVACY',
  'ARCHITECTURE',
  'INFRASTRUCTURE',
  'FINTECH',
  'HEALTHTECH',
  'GENERAL',
]);

function splitFilterValues(raw?: string): string[] {
  if (typeof raw !== 'string') return [];
  return raw
    .split(/[,;|]|\band\b/i)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

function parseStrictDomainFilter(raw: string): DecisionDomain | undefined {
  const normalized = raw.trim().toUpperCase().replace(/[\s-]+/g, '_');
  return VALID_DOMAINS.has(normalized as DecisionDomain)
    ? (normalized as DecisionDomain)
    : undefined;
}

function parseStrictSeverityFilter(raw: string): DecisionSeverity | undefined {
  const normalized = raw.trim().toUpperCase();
  if (normalized === 'HIGH' || normalized === 'CRITICAL' || normalized === 'P0' || normalized === 'P1') {
    return 'HIGH';
  }
  if (normalized === 'MEDIUM' || normalized === 'P2') {
    return 'MEDIUM';
  }
  if (normalized === 'LOW' || normalized === 'P3' || normalized === 'INFO') {
    return 'LOW';
  }
  return undefined;
}

export async function handler(
  payload?: ListActiveDecisionsActionInput
): Promise<ListActiveDecisionsActionOutput> {
  try {
    await requireJiraUser();
    let decisions = await listVisibleDecisions(payload?.includeSuperseded === true);

    const domainTokens = splitFilterValues(payload?.domain);
    if (domainTokens.length > 0) {
      const targetDomains = new Set<DecisionDomain>(
        domainTokens
          .map(parseStrictDomainFilter)
          .filter((domain): domain is DecisionDomain => domain !== undefined)
      );
      decisions = targetDomains.size > 0
        ? decisions.filter((d) => targetDomains.has(d.domain))
        : [];
    }

    const severityTokens = splitFilterValues(payload?.severity);
    if (severityTokens.length > 0) {
      const targetSeverities = new Set<DecisionSeverity>(
        severityTokens
          .map(parseStrictSeverityFilter)
          .filter((severity): severity is DecisionSeverity => severity !== undefined)
      );
      decisions = targetSeverities.size > 0
        ? decisions.filter((d) => targetSeverities.has(d.severity))
        : [];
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
        ...(d.requiredControlGroups?.length ? { requiredControlGroups: d.requiredControlGroups } : {}),
        requiredControlMode: d.requiredControlMode ?? 'ALL',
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
      message: governanceErrorMessage(
        error,
        'Failed to retrieve active decisions from DecisionTrace storage.'
      ),
    };
  }
}
