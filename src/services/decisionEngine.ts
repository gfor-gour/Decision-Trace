import type {
  ConflictFinding,
  DecisionRecord,
  ExceptionCoverageState,
  ExceptionRecord,
  MatchedDecision,
  ScanStatus,
  TeamworkGraphSummary,
} from '../types';

interface ReviewScope {
  issueKey?: string;
  reviewFingerprint?: string;
  now?: number;
}

export interface EvaluationInput extends ReviewScope {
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

const AMBIGUOUS_FORBIDDEN_TERMS = new Set([
  'segment',
  'plaintext',
  'unencrypted',
  'public',
  'logging',
  'export',
  'storage',
  'bucket',
  'token',
  'cookie',
  'analytics',
]);

const SPECIFIC_FORBIDDEN_TERMS = new Set([
  'mixpanel',
  'amplitude',
  'fullstory',
  'datadog',
  'hotjar',
  'heap',
  'md5',
  'sha1',
]);

const TERM_BOUNDARY = '[\\p{L}\\p{N}]';
const CONTEXT_LENGTH = 120;
const REMEDIATION_VERB =
  '(?:remov(?:e|ed|ing)|eliminat(?:e|ed|ing)|migrat(?:e|ed|ing)\\s+away\\s+from|replac(?:e|ed|ing)|stop(?:ped|ping)?\\s+us(?:e|ing)|drop(?:ped|ping)?|deprecat(?:e|ed|ing)|decommission(?:ed|ing)?|rip(?:ped|ping)?\\s+out)';
const AVOIDANCE_VERB =
  '(?:do\\s+not\\s+(?:use|store|log|send)|never(?:\\s+(?:use|store|log|send))?|zero|without|no)';
const NEGATIVE_CONTROL_ACTION =
  "(?:won['’]t|don['’]t|doesn['’]t|didn['’]t|can['’]t|cannot|couldn['’]t|haven['’]t|hasn['’]t|never|will[ \\t]+not|do[ \\t]+not|does[ \\t]+not|did[ \\t]+not|have[ \\t]+not|has[ \\t]+not|not)(?:[ \\t]+(?:be|yet))?[ \\t]+(?:us(?:e|ed|ing)|enabl(?:e|ed|ing)|implement(?:ed|ing)?|add(?:ed|ing)?|sign(?:ed|ing)?|configur(?:e|ed|ing)|encrypt(?:ed|ing)?|enforc(?:e|ed|ing)|appl(?:y|ied|ying)|maintain(?:ed|ing)?|requir(?:e|ed|ing)|includ(?:e|ed|ing))";
const BYPASS_VERB =
  '(?:without|skip(?:ping)?|bypass(?:ing)?|disable(?:d|ing)?|omit(?:ting)?|defer(?:ring)?|avoid(?:ing)?(?:[ \\t]+using)?|remov(?:e|ed|ing)|instead\\s+of|drop(?:ped|ping)?|' +
  NEGATIVE_CONTROL_ACTION +
  ')';
const NEGATED_STATE =
  '(?:disabled|omitted|deferred|skipped|bypassed|removed|not\\s+(?:enabled|used|signed|configured|required|encrypted))';
const CLAUSE_WORD =
  '(?!(?:and|or|but|then|yet|while|however|instead|use|uses|using|send|sends|sending|enable|enables|allow|allows)\\b)[\\p{L}\\p{N}-]+';
const REMEDIATION_QUALIFIER =
  '(?:the|a|an|our|all|any|existing|legacy|old|current|remaining|vendor|third[- ]party|store|storing|stored|log|logging|logged|send|sending|sent|using)';
const REMEDIATION_BEFORE = new RegExp(
  '(?<!' + TERM_BOUNDARY + ')(' + REMEDIATION_VERB + '|' + AVOIDANCE_VERB +
    ')(?:[ \\t]+' + REMEDIATION_QUALIFIER + '){0,4}[ \\t]+$',
  'iu'
);
const NEGATION_BEFORE = new RegExp(
  '(?<!' + TERM_BOUNDARY + ')' + BYPASS_VERB + '(?:[ \\t]+' + CLAUSE_WORD + '){0,5}[ \\t]+$',
  'iu'
);
const BARE_NO_BEFORE = new RegExp(
  '(?<!' + TERM_BOUNDARY + ')no[ \\t]+(?!(?:issues?|problems?|errors?|changes?)\\b)' +
    '(?:' + CLAUSE_WORD + '[ \\t]+){0,2}$',
  'iu'
);
const NEGATION_AFTER = new RegExp(
  '^(?:[ \\t]+' + CLAUSE_WORD + '){0,3}[ \\t]+' + NEGATED_STATE + '(?!' + TERM_BOUNDARY + ')',
  'iu'
);
const VERB_CANCELLED =
  /(?:\b(?:not|never|cannot|can['’]t|don['’]t|doesn['’]t|didn['’]t|won['’]t|shouldn['’]t|mustn['’]t)(?:[ \t]+(?:yet|ever))?)[ \t]+$/i;

function escapeRegex(literal: string): string {
  return literal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function matchesForTerm(text: string, term: string): Iterable<RegExpMatchArray> {
  const parts = term.trim().split(/[\s-]+/).filter(Boolean).map(escapeRegex);
  if (parts.length === 0) return [];
  const phrase = parts.join('[ \\t-]+');
  return text.matchAll(new RegExp('(?<!' + TERM_BOUNDARY + ')' + phrase + '(?!' + TERM_BOUNDARY + ')', 'giu'));
}

function textMatchesTerm(text: string, term: string): boolean {
  return !matchesForTerm(text, term)[Symbol.iterator]().next().done;
}

function contextBefore(text: string, index: number): string {
  return text.slice(Math.max(0, index - CONTEXT_LENGTH), index);
}

function findForbiddenEvidence(text: string, term: string): string | undefined {
  for (const match of matchesForTerm(text, term)) {
    const prefix = contextBefore(text, match.index!);
    const remediation = REMEDIATION_BEFORE.exec(prefix);
    if (!remediation || VERB_CANCELLED.test(prefix.slice(0, remediation.index))) {
      return match[0];
    }
  }
  return undefined;
}

function findBypassEvidence(text: string, term: string): string | undefined {
  for (const match of matchesForTerm(text, term)) {
    const index = match.index!;
    const prefix = contextBefore(text, index);
    const suffixStart = index + match[0].length;
    const suffix = text.slice(suffixStart, suffixStart + CONTEXT_LENGTH);
    const before = NEGATION_BEFORE.exec(prefix) ?? BARE_NO_BEFORE.exec(prefix);
    if (before && !VERB_CANCELLED.test(prefix.slice(0, before.index))) {
      return before[0] + match[0];
    }
    const after = NEGATION_AFTER.exec(suffix);
    if (after) return match[0] + after[0];
  }
  return undefined;
}

export function isApplicableException(
  exception: ExceptionRecord,
  finding: MatchedDecision,
  scope: ReviewScope
): boolean {
  if (
    !scope.issueKey ||
    !scope.reviewFingerprint ||
    !finding.decisionRevision ||
    exception.issueKey !== scope.issueKey ||
    exception.decisionId !== finding.decisionId ||
    exception.decisionRevision !== finding.decisionRevision ||
    exception.reviewFingerprint !== scope.reviewFingerprint
  ) {
    return false;
  }
  if (!(Date.parse(exception.expiresAt ?? '') > (scope.now ?? Date.now()))) return false;

  if (exception.status === 'PENDING') return true;
  return (
    exception.status === 'APPROVED' &&
    !exception.selfApproved &&
    Boolean(exception.resolvedByAccountId) &&
    exception.resolvedByAccountId !== exception.requestedByAccountId
  );
}

export function recomputeScanStatus(
  matchedDecisions: MatchedDecision[],
  exceptions: ExceptionRecord[],
  scope: ReviewScope & { evaluatedDecisionCount?: number } = {}
): {
  status: ScanStatus;
  exceptionState: ExceptionCoverageState;
  activeExceptionIds: string[];
} {
  if (matchedDecisions.length === 0) {
    return {
      status: scope.evaluatedDecisionCount === 0 ? 'NO_POLICIES' : 'ALIGNED',
      exceptionState: 'NONE',
      activeExceptionIds: [],
    };
  }

  const matchesByDecisionId = new Map(matchedDecisions.map((match) => [match.decisionId, match]));
  const now = scope.now ?? Date.now();
  const activeExceptions = exceptions.filter((exception) => {
    const match = matchesByDecisionId.get(exception.decisionId);
    return match && isApplicableException(exception, match, { ...scope, now });
  });
  const coveredDecisionIds = new Set(activeExceptions.map((exception) => exception.decisionId));
  const activeExceptionIds = activeExceptions.map((exception) => exception.id);

  if (!matchedDecisions.every((match) => coveredDecisionIds.has(match.decisionId))) {
    return { status: 'CONFLICT', exceptionState: 'NONE', activeExceptionIds };
  }

  const approvedDecisionIds = new Set(
    activeExceptions.filter((exception) => exception.status === 'APPROVED').map((exception) => exception.decisionId)
  );
  const allApproved = matchedDecisions.every((match) => approvedDecisionIds.has(match.decisionId));

  return { status: 'EXCEPTION', exceptionState: allApproved ? 'APPROVED' : 'PENDING', activeExceptionIds };
}

const SEVERITY_RANK: Record<DecisionRecord['severity'], number> = {
  HIGH: 3,
  MEDIUM: 2,
  LOW: 1,
};

function evaluateDecision(text: string, decision: DecisionRecord): MatchedDecision | undefined {
  const matchedTopicTerms = decision.keywords.filter((term) => textMatchesTerm(text, term));
  const hasHighSpecificityTopic = matchedTopicTerms.some((term) => HIGH_SPECIFICITY_TOPICS.has(term.toLowerCase()));
  const globalPolicy = decision.keywords.length === 0;
  const touchesScope = globalPolicy || matchedTopicTerms.length >= 2 || hasHighSpecificityTopic ||
    (decision.keywords.length === 1 && matchedTopicTerms.length === 1);
  const findings: ConflictFinding[] = [];
  const matchedForbiddenTerms: string[] = [];
  const forbiddenEvidence: string[] = [];
  const negatedRequiredTerms: string[] = [];
  const bypassEvidence: string[] = [];
  const missingRequiredTerms: string[] = [];
  const alternativesAllowed = decision.requiredControlMode === 'ANY';
  let satisfiedAlternative = false;

  for (const term of decision.forbiddenTerms) {
    const normalizedTerm = term.trim().toLowerCase();
    const isAmbiguousGeneric = AMBIGUOUS_FORBIDDEN_TERMS.has(normalizedTerm);
    const hasSpecificPattern =
      !isAmbiguousGeneric &&
      (normalizedTerm.includes(' ') ||
        normalizedTerm.includes('-') ||
        SPECIFIC_FORBIDDEN_TERMS.has(normalizedTerm) ||
        normalizedTerm.length >= 6);
    if (!globalPolicy) {
      if (isAmbiguousGeneric && !touchesScope) continue;
      if (matchedTopicTerms.length === 0 && !hasSpecificPattern) continue;
    }
    const evidence = findForbiddenEvidence(text, term);
    if (evidence) {
      matchedForbiddenTerms.push(term);
      forbiddenEvidence.push(evidence);
    }
  }

  if (globalPolicy || matchedTopicTerms.length > 0) {
    for (const term of decision.requiredTerms) {
      const bypass = findBypassEvidence(text, term);
      if (bypass) {
        negatedRequiredTerms.push(term);
        bypassEvidence.push(bypass);
      } else if (textMatchesTerm(text, term)) {
        satisfiedAlternative = true;
      } else if (touchesScope) {
        missingRequiredTerms.push(term);
      }
    }
  }

  let confidenceScore = 0;
  if (matchedForbiddenTerms.length > 0) {
    confidenceScore = Math.min(100, 88 + matchedForbiddenTerms.length * 4 + matchedTopicTerms.length * 2);
    findings.push({
      matchType: 'FORBIDDEN_PATTERN',
      terms: matchedForbiddenTerms,
      evidence: forbiddenEvidence,
      reason: 'Detected prohibited terms: ' + matchedForbiddenTerms.join(', ') + '.',
    });
  }
  if (negatedRequiredTerms.length > 0 && !(alternativesAllowed && satisfiedAlternative)) {
    confidenceScore = Math.max(confidenceScore, Math.min(98, 86 + negatedRequiredTerms.length * 5));
    findings.push({
      matchType: 'NEGATED_GUARDRAIL',
      terms: negatedRequiredTerms,
      evidence: bypassEvidence,
      reason: alternativesAllowed
        ? negatedRequiredTerms.length === decision.requiredTerms.length
          ? 'The work explicitly defers or disables every accepted control: ' + negatedRequiredTerms.join(', ') + '.'
          : 'The work explicitly defers or disables an accepted control without specifying an alternative: ' +
            negatedRequiredTerms.join(', ') +
            '.'
        : 'The work explicitly defers or disables required controls: ' + negatedRequiredTerms.join(', ') + '.',
    });
  }
  if (missingRequiredTerms.length > 0 && !(alternativesAllowed && satisfiedAlternative)) {
    confidenceScore = Math.max(confidenceScore, Math.min(84, 70 + matchedTopicTerms.length * 4));
    findings.push({
      matchType: 'MISSING_REQUIRED_GUARDRAIL',
      terms: missingRequiredTerms,
      evidence: [],
      reason: alternativesAllowed
        ? 'The work needs at least one accepted control: ' + decision.requiredTerms.join(', ') + '.'
        : 'The work does not describe required controls: ' + missingRequiredTerms.join(', ') + '.',
    });
  }

  const primary = findings[0];
  if (!primary) return undefined;

  const combinedReasons = [...new Set(findings.map((finding) => finding.reason.trim()).filter(Boolean))].join(' ');

  return {
    decisionId: decision.id,
    decisionRevision: decision.updatedAt,
    decisionTitle: decision.title,
    domain: decision.domain,
    severity: decision.severity,
    matchType: primary.matchType,
    confidenceScore,
    matchedTopicTerms,
    matchedForbiddenTerms,
    missingRequiredTerms: alternativesAllowed && satisfiedAlternative ? [] : missingRequiredTerms,
    reason: combinedReasons + ' Policy: ' + decision.constraintSummary,
    findings,
    confluenceUrl: decision.confluenceUrl,
    confluencePageId: decision.confluencePageId,
    ownerAccountId: decision.ownerAccountId,
    ownerDisplayName: decision.ownerDisplayName,
  };
}

export function evaluateTextAgainstDecisions(input: EvaluationInput): EvaluationOutput {
  const activeDecisions = input.decisions.filter(isEvaluableDecision);
  const text = input.text.trim();
  if (!text || activeDecisions.length === 0) {
    return {
      status: text ? 'NO_POLICIES' : 'UNSCANNED',
      exceptionState: 'NONE',
      matchedDecisions: [],
      evaluatedDecisionCount: 0,
      activeExceptionIds: [],
    };
  }

  const matchedDecisions = activeDecisions.flatMap((decision) => {
    const finding = evaluateDecision(text, decision);
    return finding ? [finding] : [];
  });
  matchedDecisions.sort(
    (a, b) => SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity] || b.confidenceScore - a.confidenceScore
  );

  const evaluatedDecisionCount = activeDecisions.length;
  return {
    ...recomputeScanStatus(matchedDecisions, input.exceptions ?? [], {
      issueKey: input.issueKey,
      reviewFingerprint: input.reviewFingerprint,
      now: input.now,
      evaluatedDecisionCount,
    }),
    matchedDecisions,
    evaluatedDecisionCount,
  };
}

export function isEvaluableDecision(decision: DecisionRecord): boolean {
  return decision.status === 'ACTIVE' && (decision.forbiddenTerms.length > 0 || decision.requiredTerms.length > 0);
}
