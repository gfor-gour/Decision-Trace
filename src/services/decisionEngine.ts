import type {
  ConflictMatchType,
  DecisionRecord,
  ExceptionCoverageState,
  ExceptionRecord,
  MatchedDecision,
  ScanStatus,
  TeamworkGraphSummary,
} from '../types';

export interface EvaluationInput {
  targetLabel: string;
  text: string;
  decisions: DecisionRecord[];
  exceptions?: ExceptionRecord[];
  graphContext?: TeamworkGraphSummary;
}

export interface EvaluationOutput {
  status: ScanStatus;
  exceptionState: ExceptionCoverageState;
  matchedDecisions: MatchedDecision[];
  evaluatedDecisionCount: number;
  activeExceptionIds: string[];
}

const HIGH_SPECIFICITY_TOPICS = new Set([
  'pii',
  'phi',
  'ephi',
  'pan',
  'cvv',
  'ssn',
  'hipaa',
  'pci-dss',
  'pci',
  'gdpr',
  'cardholder',
  'patient',
  'medical record',
  'data residency',
  'third-party analytics',
  'telemetry',
  'payment',
  'ledger',
]);

const STRONG_BYPASS_VERBS =
  '(?:without|skip(?:ping)?|bypass(?:ing)?|disable(?:d|ing)?|omit(?:ting)?|defer(?:ring)?|not\\s+us(?:e|ing)|remove|instead\\s+of|drop(?:ping)?)';

const REMEDIATION_VERBS =
  '(?:remove|removing|eliminate|eliminating|migrate\\s+away\\s+from|replace|replacing|stop\\s+us(?:e|ing)|do\\s+not\\s+(?:use|store|log|send)|never\\s+(?:use|store|log|send)|zero|without|no)';

const POST_NEGATION_STATES =
  '(?:disabled|omitted|deferred|skipped|bypassed|removed|not\\s+(?:enabled|used|signed|configured|required|encrypted))';

function escapeRegex(literal: string): string {
  return literal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function buildFlexibleTermPattern(term: string): string | undefined {
  const parts = term
    .trim()
    .toLowerCase()
    .split(/[\s-]+/)
    .filter((p) => p.length > 0)
    .map(escapeRegex);
  if (parts.length === 0) return undefined;
  return `(?<![a-z0-9])${parts.join('[\\s-]+')}(?![a-z0-9])`;
}

function textMatchesTerm(normalizedText: string, term: string): boolean {
  const pattern = buildFlexibleTermPattern(term);
  if (!pattern) return false;
  return new RegExp(pattern, 'i').test(normalizedText);
}

/**
 * Returns true if a required guardrail is explicitly bypassed or disabled
 * (e.g. "without AES-256", "defer BAA review", "AES-256 disabled", "BAA not signed").
 */
function textNegatesRequiredTerm(normalizedText: string, term: string): boolean {
  const termPattern = buildFlexibleTermPattern(term);
  if (!termPattern) return false;

  const preBypass = new RegExp(
    `(?<![a-z0-9])${STRONG_BYPASS_VERBS}(?:\\s+[a-z0-9-]+){0,5}\\s+${termPattern}`,
    'i'
  );
  if (preBypass.test(normalizedText)) return true;

  // Tighter window for bare "no" to avoid matching "no issues with AES-256"
  const bareNoBypass = new RegExp(
    `(?<![a-z0-9])no\\s+(?!issues?\\b|problems?\\b|errors?\\b|changes?\\b)(?:[a-z0-9-]+\\s+){0,2}${termPattern}`,
    'i'
  );
  if (bareNoBypass.test(normalizedText)) return true;

  // Post-negation: "AES-256 disabled", "KMS not enabled", "BAA not signed"
  const postNegation = new RegExp(
    `${termPattern}(?:\\s+[a-z0-9-]+){0,3}\\s+${POST_NEGATION_STATES}(?![a-z0-9])`,
    'i'
  );
  return postNegation.test(normalizedText);
}

/**
 * Returns true when every occurrence of a forbidden term in the text is explicitly
 * negated/remediated (e.g., "Remove Mixpanel tracking", "Zero raw PAN", "Eliminate plaintext").
 */
function isForbiddenTermRemediated(normalizedText: string, term: string): boolean {
  const termPattern = buildFlexibleTermPattern(term);
  if (!termPattern) return false;

  const remediationPattern = new RegExp(
    `(?<![a-z0-9])${REMEDIATION_VERBS}(?:\\s+[a-z0-9-]+){0,3}\\s+${termPattern}`,
    'i'
  );
  return remediationPattern.test(normalizedText);
}

function findGraphProvenance(
  decision: DecisionRecord,
  graphContext?: TeamworkGraphSummary
): string | undefined {
  if (!graphContext) return undefined;

  const matchedPage = graphContext.relatedPages.find(
    (p) =>
      (decision.confluencePageId &&
        (p.id === decision.confluencePageId || p.ari.endsWith(`/${decision.confluencePageId}`))) ||
      (decision.confluenceUrl && p.url === decision.confluenceUrl)
  );

  const ownerNames = graphContext.pageOwners
    .map((o) => o.title)
    .filter((n): n is string => Boolean(n))
    .slice(0, 2);

  if (matchedPage) {
    const sourceLabel =
      graphContext.source === 'TEAMWORK_GRAPH'
        ? 'Teamwork Graph'
        : graphContext.source === 'HYBRID'
          ? 'Teamwork Graph + Workspace Context'
          : 'Workspace Context';
    const ownerSuffix = ownerNames.length > 0 ? ` · Owner(s): ${ownerNames.join(', ')}` : '';
    return `Linked via ${sourceLabel}: "${matchedPage.title ?? decision.confluencePageTitle ?? decision.title}"${ownerSuffix}`;
  }

  if (graphContext.teams.length > 0 && graphContext.source !== 'REST_FALLBACK') {
    const teamNames = graphContext.teams
      .map((t) => t.title)
      .filter((n): n is string => Boolean(n))
      .slice(0, 2);
    if (teamNames.length > 0) {
      return `Evaluated with Teamwork Graph team context (${teamNames.join(', ')})`;
    }
  }

  return undefined;
}

export function recomputeScanStatus(
  matchedDecisions: MatchedDecision[],
  exceptions: ExceptionRecord[]
): {
  status: ScanStatus;
  exceptionState: ExceptionCoverageState;
  activeExceptionIds: string[];
} {
  const activeExceptions = exceptions.filter(
    (e) => e.status === 'PENDING' || e.status === 'APPROVED'
  );
  const coveredDecisionIds = new Set(activeExceptions.map((e) => e.decisionId));

  if (matchedDecisions.length === 0) {
    return {
      status: 'ALIGNED',
      exceptionState: 'NONE',
      activeExceptionIds: activeExceptions.map((e) => e.id),
    };
  }

  const allCovered = matchedDecisions.every((m) => coveredDecisionIds.has(m.decisionId));
  if (!allCovered) {
    return {
      status: 'CONFLICT',
      exceptionState: 'NONE',
      activeExceptionIds: activeExceptions.map((e) => e.id),
    };
  }

  const approvedDecisionIds = new Set(
    activeExceptions.filter((e) => e.status === 'APPROVED').map((e) => e.decisionId)
  );
  const allApproved = matchedDecisions.every((m) => approvedDecisionIds.has(m.decisionId));

  return {
    status: 'EXCEPTION',
    exceptionState: allApproved ? 'APPROVED' : 'PENDING',
    activeExceptionIds: activeExceptions.map((e) => e.id),
  };
}

const SEVERITY_RANK: Record<DecisionRecord['severity'], number> = {
  HIGH: 3,
  MEDIUM: 2,
  LOW: 1,
};

export function evaluateTextAgainstDecisions(input: EvaluationInput): EvaluationOutput {
  const activeDecisions = input.decisions.filter((d) => d.status === 'ACTIVE');
  const normalizedText = input.text.replace(/\s+/g, ' ').trim();
  const matchedDecisions: MatchedDecision[] = [];

  if (normalizedText.length > 0) {
    for (const decision of activeDecisions) {
      const matchedTopicTerms = decision.keywords.filter((k) =>
        textMatchesTerm(normalizedText, k)
      );

      // Only flag forbidden terms that are NOT explicitly being removed/remediated
      const matchedForbiddenTerms = decision.forbiddenTerms.filter(
        (f) => textMatchesTerm(normalizedText, f) && !isForbiddenTermRemediated(normalizedText, f)
      );

      const negatedRequiredTerms = decision.requiredTerms.filter((r) =>
        textNegatesRequiredTerm(normalizedText, r)
      );
      const satisfiedRequiredTerms = decision.requiredTerms.filter(
        (r) => textMatchesTerm(normalizedText, r) && !negatedRequiredTerms.includes(r)
      );
      const missingRequiredTerms = decision.requiredTerms.filter(
        (r) => !satisfiedRequiredTerms.includes(r)
      );

      const hasHighSpecificityTopic = matchedTopicTerms.some((t) =>
        HIGH_SPECIFICITY_TOPICS.has(t.toLowerCase())
      );
      const touchesScope =
        matchedTopicTerms.length >= 2 ||
        (matchedTopicTerms.length >= 1 && hasHighSpecificityTopic);

      let matchType: ConflictMatchType | undefined;
      let confidenceScore = 0;
      let reason = '';

      // Tier 1: Direct forbidden pattern detected
      if (
        matchedForbiddenTerms.length > 0 &&
        (matchedTopicTerms.length > 0 ||
          matchedForbiddenTerms.some((t) => t.includes(' ') || t.includes('-') || t.length >= 6))
      ) {
        matchType = 'FORBIDDEN_PATTERN';
        confidenceScore = Math.min(
          100,
          88 + matchedForbiddenTerms.length * 4 + matchedTopicTerms.length * 2
        );
        reason = `Violates "${decision.title}": detected prohibited pattern(s) [${matchedForbiddenTerms.join(', ')}]${
          matchedTopicTerms.length > 0
            ? ` within regulated scope (${matchedTopicTerms.join(', ')})`
            : ''
        }. Policy: ${decision.constraintSummary}`;
      }
      // Tier 2: Explicit bypass or post-negation of a required guardrail
      else if (
        negatedRequiredTerms.length > 0 &&
        (matchedTopicTerms.length > 0 || decision.keywords.length === 0)
      ) {
        matchType = 'NEGATED_GUARDRAIL';
        confidenceScore = Math.min(98, 86 + negatedRequiredTerms.length * 5);
        reason = `Appears to bypass mandatory guardrail(s) [${negatedRequiredTerms.join(', ')}] required by "${decision.title}". Policy: ${decision.constraintSummary}`;
      }
      // Tier 3: Touches regulated scope while omitting all required guardrails
      else if (
        touchesScope &&
        decision.requiredTerms.length > 0 &&
        satisfiedRequiredTerms.length === 0
      ) {
        matchType = 'MISSING_REQUIRED_GUARDRAIL';
        confidenceScore = Math.min(84, 70 + matchedTopicTerms.length * 4);
        reason = `Touches regulated topic(s) [${matchedTopicTerms.join(', ')}] governed by "${decision.title}", but omits required guardrail(s) [${missingRequiredTerms.join(', ')}]. Policy: ${decision.constraintSummary}`;
      }

      if (matchType) {
        const graphProvenance = findGraphProvenance(decision, input.graphContext);
        if (graphProvenance) {
          confidenceScore = Math.min(100, confidenceScore + 4);
        }

        matchedDecisions.push({
          decisionId: decision.id,
          decisionTitle: decision.title,
          domain: decision.domain,
          severity: decision.severity,
          matchType,
          confidenceScore,
          matchedTopicTerms,
          matchedForbiddenTerms,
          missingRequiredTerms,
          reason,
          confluenceUrl: decision.confluenceUrl,
          confluencePageId: decision.confluencePageId,
          ownerAccountId: decision.ownerAccountId,
          ownerDisplayName: decision.ownerDisplayName,
          graphProvenance,
        });
      }
    }
  }

  matchedDecisions.sort((a, b) => {
    const sevDiff = SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity];
    if (sevDiff !== 0) return sevDiff;
    return b.confidenceScore - a.confidenceScore;
  });

  const { status, exceptionState, activeExceptionIds } = recomputeScanStatus(
    matchedDecisions,
    input.exceptions ?? []
  );

  return {
    status,
    exceptionState,
    matchedDecisions,
    evaluatedDecisionCount: activeDecisions.length,
    activeExceptionIds,
  };
}
