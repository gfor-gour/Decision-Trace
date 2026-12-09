import type {
  ConflictFinding,
  DecisionRecord,
  ExceptionCoverageState,
  ExceptionRecord,
  MatchedDecision,
  ScanStatus,
  TeamworkGraphSummary,
} from '../types';

export const EVALUATOR_VERSION = '2.0.0';

interface ReviewScope {
  issueKey?: string;
  reviewFingerprint?: string;
  now?: number;
}

export interface EvaluationInput extends ReviewScope {
  targetLabel: string;
  text: string;
  /** Optional surrounding context (such as a linked Jira issue) used only for topic scope matching. */
  scopeContextText?: string;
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

const DIFF_META_LINE_RE =
  /^(?:index [0-9a-f]+\.\.[0-9a-f]+|old mode \d+|new mode \d+|deleted file mode \d+|new file mode \d+|similarity index \d+%|rename from |rename to |Binary files |\\ No newline at end of file)/;
const DIFF_HUNK_LINE_RE = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;

/**
 * Sanitizes draft or unified-diff text prior to control evaluation.
 * Plain prose and markdown bullet lists are returned intact; unified git diffs
 * drop diff/file/hunk headers and removed (`-`) lines while stripping leading
 * `+`/` ` prefixes inside active hunks so deleted code and metadata can never
 * satisfy required controls, and trailing markdown bullets are preserved.
 */
export function sanitizeDraftForEvaluation(rawText: string): string {
  if (!rawText) return rawText;

  const hasGitDiffHeader = /^diff --git /m.test(rawText);
  const hasHunkHeader = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/m.test(rawText);
  const hasUnifiedFileHeaders = /^--- \S/m.test(rawText) && /^\+\+\+ \S/m.test(rawText);

  if (!hasGitDiffHeader && !hasHunkHeader && !hasUnifiedFileHeaders) {
    return rawText;
  }

  const lines = rawText.split(/\r?\n/);
  const output: string[] = [];
  let inFence = false;
  let inHunk = false;
  let oldRem = 0;
  let newRem = 0;

  for (const line of lines) {
    const trimmed = line.trim();

    if (/^```/.test(trimmed) && (!inHunk || !line.startsWith(' '))) {
      inFence = !inFence;
      if (!inFence) {
        inHunk = false;
        oldRem = 0;
        newRem = 0;
      }
      continue;
    }

    if (inHunk) {
      if (line.startsWith('-') && oldRem > 0) {
        oldRem -= 1;
        if (oldRem <= 0 && newRem <= 0) inHunk = false;
        continue;
      }
      if (line.startsWith('+') && newRem > 0) {
        newRem -= 1;
        output.push(line.slice(1));
        if (oldRem <= 0 && newRem <= 0) inHunk = false;
        continue;
      }
      if (line.startsWith(' ') && (oldRem > 0 || newRem > 0)) {
        oldRem -= 1;
        newRem -= 1;
        output.push(line.slice(1));
        if (oldRem <= 0 && newRem <= 0) inHunk = false;
        continue;
      }
      if (line.startsWith('\\')) {
        continue;
      }
      inHunk = false;
      oldRem = 0;
      newRem = 0;
    }

    if (
      /^diff --git /.test(line) ||
      /^--- \S/.test(line) ||
      /^\+\+\+ \S/.test(line) ||
      DIFF_META_LINE_RE.test(line)
    ) {
      continue;
    }

    const hunkMatch = DIFF_HUNK_LINE_RE.exec(line);
    if (hunkMatch) {
      oldRem = hunkMatch[2] !== undefined ? Number(hunkMatch[2]) : 1;
      newRem = hunkMatch[4] !== undefined ? Number(hunkMatch[4]) : 1;
      inHunk = oldRem > 0 || newRem > 0;
      continue;
    }

    output.push(line);
  }

  return output.join('\n');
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
const NEGATION_SPAN_WORD =
  '(?!(?:but|then|yet|while|however|instead|though|although|use|uses|using|send|sends|sending|enable|enables|enabled|enabling|allow|allows|allowing|with|add|adds|added|adding|require|requires|required|requiring|include|includes|included|including|keep|keeps|keeping|will|shall|must|should)\\b)[\\p{L}\\p{N}-]+';
const NEGATION_SEP = '(?:[ \\t]*,[ \\t]*|[ \\t]+)';
const REMEDIATION_QUALIFIER =
  '(?:the|a|an|our|all|any|existing|legacy|old|current|remaining|vendor|third[- ]party|store|storing|stored|log|logging|logged|send|sending|sent|using)';
const REMEDIATION_LIST_WORD =
  '(?!(?:and|or|nor|but|yet|while|however|instead|though|although|for|to|into|from|with|via|by|in|on|at|of|use|uses|using|send|sends|sending|sent|stream|streams|streaming|emit|emits|emitting|enable|enables|enabled|enabling|allow|allows|allowing|add|adds|added|adding|keep|keeps|kept|keeping|store|stores|stored|storing|log|logs|logged|logging|write|writes|writing|dump|dumps|dumping|will|shall|must|should|plan|planned|planning)\\b)[\\p{L}\\p{N}-]+';
const REMEDIATION_LIST_ITEM =
  REMEDIATION_LIST_WORD + '(?:[ \\t]+' + REMEDIATION_LIST_WORD + '){0,3}';
const REMEDIATION_LIST_JOIN =
  '(?:[ \\t]*,[ \\t]*(?:(?:or|nor|and)[ \\t]+)?|[ \\t]+(?:or|nor|and)[ \\t]+)';
const REMEDIATION_BEFORE = new RegExp(
  '(?<!' + TERM_BOUNDARY + ')(' + REMEDIATION_VERB + '|' + AVOIDANCE_VERB +
    ')(?:[ \\t]+' + REMEDIATION_QUALIFIER + '){0,4}[ \\t]+$',
  'iu'
);
const REMEDIATION_COORDINATED_BEFORE = new RegExp(
  '(?<!' + TERM_BOUNDARY + ')(' + REMEDIATION_VERB + '|' + AVOIDANCE_VERB +
    ')(?:[ \\t]+' + REMEDIATION_QUALIFIER + '){0,4}[ \\t]+(?:' +
    REMEDIATION_LIST_ITEM + REMEDIATION_LIST_JOIN + '){1,3}$',
  'iu'
);
const NEGATION_BEFORE = new RegExp(
  '(?<!' + TERM_BOUNDARY + ')' + BYPASS_VERB +
    '(?:' + NEGATION_SEP + NEGATION_SPAN_WORD + '){0,8}' + NEGATION_SEP + '$',
  'iu'
);
const BARE_NO_BEFORE = new RegExp(
  '(?<!' + TERM_BOUNDARY + ')no[ \\t]+(?!(?:issues?|problems?|errors?|changes?)\\b)' +
    '(?:' + NEGATION_SPAN_WORD + NEGATION_SEP + '){0,5}$',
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
    const remediation = REMEDIATION_BEFORE.exec(prefix) ?? REMEDIATION_COORDINATED_BEFORE.exec(prefix);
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

function normalizeGroupList(groups?: string[][]): string[][] {
  if (!Array.isArray(groups)) return [];
  return groups
    .map((group) =>
      Array.isArray(group)
        ? [...new Set(group.map((term) => term.trim()).filter((term) => term.length > 0))]
        : []
    )
    .filter((group) => group.length > 0);
}

function resolveRequiredControlGroups(decision: DecisionRecord): string[][] {
  const normalizedTerms = decision.requiredTerms.map((term) => term.trim()).filter(Boolean);
  const explicitGroups = normalizeGroupList(decision.requiredControlGroups);

  if (explicitGroups.length > 0) {
    const hasMultiTermGroup = explicitGroups.some((group) => group.length > 1);
    if (normalizedTerms.length === 0) {
      return hasMultiTermGroup ? explicitGroups : [];
    }
    const groupTermSet = new Set(explicitGroups.flat().map((term) => term.toLowerCase()));
    const requiredTermSet = new Set(normalizedTerms.map((term) => term.toLowerCase()));
    const matchesRequiredTerms =
      groupTermSet.size === requiredTermSet.size &&
      [...requiredTermSet].every((term) => groupTermSet.has(term));
    if (matchesRequiredTerms) {
      return explicitGroups;
    }
  }

  if (normalizedTerms.length === 0) return [];
  if (decision.requiredControlMode === 'ANY') {
    return [normalizedTerms];
  }
  return normalizedTerms.map((term) => [term]);
}

function evaluateDecision(
  text: string,
  decision: DecisionRecord,
  scopeContextText?: string
): MatchedDecision | undefined {
  const scopeText = scopeContextText?.trim() ? `${scopeContextText}\n${text}` : text;
  const matchedTopicTerms = decision.keywords.filter((term) => textMatchesTerm(scopeText, term));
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
  const missingGroupLabels: string[] = [];
  const controlGroups = resolveRequiredControlGroups(decision);
  const isSingleAlternativeGroup = controlGroups.length === 1 && controlGroups[0]!.length > 1;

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
    for (const group of controlGroups) {
      const groupNegated: string[] = [];
      const groupBypassEvidence: string[] = [];
      let groupSatisfied = false;

      for (const term of group) {
        const bypass = findBypassEvidence(text, term);
        if (bypass) {
          groupNegated.push(term);
          groupBypassEvidence.push(bypass);
        } else if (textMatchesTerm(text, term)) {
          groupSatisfied = true;
        }
      }

      if (!groupSatisfied) {
        if (groupNegated.length > 0) {
          negatedRequiredTerms.push(...groupNegated);
          bypassEvidence.push(...groupBypassEvidence);
        } else if (touchesScope) {
          missingRequiredTerms.push(...group);
          missingGroupLabels.push(
            group.length === 1 ? group[0]! : 'one of (' + group.join(', ') + ')'
          );
        }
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
  if (negatedRequiredTerms.length > 0) {
    confidenceScore = Math.max(confidenceScore, Math.min(98, 86 + negatedRequiredTerms.length * 5));
    findings.push({
      matchType: 'NEGATED_GUARDRAIL',
      terms: negatedRequiredTerms,
      evidence: bypassEvidence,
      reason: isSingleAlternativeGroup
        ? negatedRequiredTerms.length === controlGroups[0]!.length
          ? 'The work explicitly defers or disables every accepted control: ' + negatedRequiredTerms.join(', ') + '.'
          : 'The work explicitly defers or disables an accepted control without specifying an alternative: ' +
            negatedRequiredTerms.join(', ') +
            '.'
        : 'The work explicitly defers or disables required controls: ' + negatedRequiredTerms.join(', ') + '.',
    });
  }
  if (missingRequiredTerms.length > 0) {
    confidenceScore = Math.max(confidenceScore, Math.min(84, 70 + matchedTopicTerms.length * 4));
    findings.push({
      matchType: 'MISSING_REQUIRED_GUARDRAIL',
      terms: missingRequiredTerms,
      evidence: [],
      reason: isSingleAlternativeGroup
        ? 'The work needs at least one accepted control: ' + controlGroups[0]!.join(', ') + '.'
        : 'The work does not describe required controls: ' + missingGroupLabels.join(', ') + '.',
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
    missingRequiredTerms,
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
    const finding = evaluateDecision(text, decision, input.scopeContextText);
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
  return (
    decision.status === 'ACTIVE' &&
    (decision.forbiddenTerms.length > 0 ||
      decision.requiredTerms.length > 0 ||
      resolveRequiredControlGroups(decision).length > 0)
  );
}
