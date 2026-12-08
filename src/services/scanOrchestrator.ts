import {
  getCurrentExceptions,
  getRegistryVersion,
  listDecisions,
  listExceptionsForIssue,
  saveScanResult,
} from '../storage/decisionStore';
import type { DecisionRecord, ScanResult, ScanTriggerSource } from '../types';
import {
  EVALUATOR_VERSION,
  evaluateTextAgainstDecisions,
  recomputeScanStatus,
  sanitizeDraftForEvaluation,
} from './decisionEngine';
import { listVisibleDecisionsWithCoverage } from './governanceAuthorization';
import { fetchJiraIssue, getIssueReviewFingerprint, type JiraIssueDetails } from './jiraService';
import { emptyTeamworkGraphContext, enrichPolicyFindings } from './teamworkGraphService';

export interface ScanIssueOptions {
  issueKey: string;
  triggeredBy: ScanTriggerSource;
  actorAccountId: string;
  actorDisplayName?: string;
  cloudId?: string;
  installContext?: string;
  authMode?: 'user' | 'app';
  extraSpecText?: string;
  /** Optional already-fetched Jira issue snapshot to avoid redundant Jira reads. */
  preloadedIssue?: JiraIssueDetails;
  /** Only pass decisions already authorized for the caller. */
  preloadedDecisions?: DecisionRecord[];
  /** Optional additional visible decision IDs (e.g. superseded decisions) whose exception history may be shown. */
  visibleHistoryDecisionIds?: Set<string>;
  /** Optional partial-coverage notice paired with preloadedDecisions. */
  coverageNote?: string;
  /** Read-only checks from Jira, Rovo or MCP never publish shared snapshots. */
  readOnly?: boolean;
  includeOwnership?: boolean;
}

export type ScanBatchTarget =
  | string
  | JiraIssueDetails
  | { key: string; combinedEvaluationText?: string };

function isPreloadedIssue(target: ScanBatchTarget): target is JiraIssueDetails {
  return (
    typeof target !== 'string' &&
    'id' in target &&
    'summary' in target &&
    typeof target.combinedEvaluationText === 'string'
  );
}

export async function scanJiraIssueForDrift(
  options: ScanIssueOptions
): Promise<ScanResult | undefined> {
  const authMode = options.authMode ?? (options.triggeredBy === 'TRIGGER' ? 'app' : 'user');
  const canPublish = authMode === 'app' && !options.readOnly && !options.extraSpecText?.trim();
  const registryVersion = canPublish ? await getRegistryVersion() : undefined;
  const [issue, decisionSet] = await Promise.all([
    options.preloadedIssue
      ? Promise.resolve(options.preloadedIssue)
      : fetchJiraIssue(options.issueKey, authMode),
    options.preloadedDecisions
      ? Promise.resolve({
          decisions: options.preloadedDecisions,
          coverageNote: options.coverageNote,
        })
      : authMode === 'user'
        ? listVisibleDecisionsWithCoverage()
        : listDecisions(false).then((decisions) => ({ decisions, coverageNote: undefined })),
  ]);
  if (!issue) return undefined;
  const { decisions: activeDecisions, coverageNote } = decisionSet;

  const extraSpec = options.extraSpecText?.trim();
  const reviewFingerprint = getIssueReviewFingerprint(issue);

  const evaluation = evaluateTextAgainstDecisions({
    targetLabel: issue.key,
    text: extraSpec ? sanitizeDraftForEvaluation(extraSpec) : issue.combinedEvaluationText,
    scopeContextText: extraSpec ? issue.combinedEvaluationText : undefined,
    decisions: activeDecisions,
  });

  const includeHistory = authMode === 'user' && !options.readOnly && options.includeOwnership !== false && !extraSpec;
  const [currentExceptions, history] = await Promise.all([
    getCurrentExceptions(issue.key, extraSpec ? undefined : reviewFingerprint, evaluation.matchedDecisions),
    includeHistory ? listExceptionsForIssue(issue.key) : [],
  ]);
  const verdict = evaluation.matchedDecisions.length
    ? recomputeScanStatus(evaluation.matchedDecisions, currentExceptions, { issueKey: issue.key, reviewFingerprint })
    : evaluation;
  const visibleDecisionIds = new Set(activeDecisions.map((decision) => decision.id));
  const exceptionsById = new Map(history
    .filter(
      (exception) =>
        visibleDecisionIds.has(exception.decisionId) ||
        Boolean(options.visibleHistoryDecisionIds?.has(exception.decisionId))
    )
    .map((exception) => [exception.id, exception]));
  for (const exception of currentExceptions) exceptionsById.set(exception.id, exception);

  const { matchedDecisions, graphContext } = authMode === 'user' && options.includeOwnership !== false
    ? await enrichPolicyFindings(evaluation.matchedDecisions, options)
    : {
        matchedDecisions: evaluation.matchedDecisions,
        graphContext: emptyTeamworkGraphContext('Open the Jira issue panel for source ownership.'),
      };

  const scanResult: ScanResult = {
    issueKey: issue.key,
    issueId: issue.id,
    issueUpdatedAt: issue.updatedAt,
    issueSummary: issue.summary,
    status: verdict.status,
    exceptionState: verdict.exceptionState,
    matchedDecisions,
    allMatchedDecisionRefs: matchedDecisions.map((m) => ({
      decisionId: m.decisionId,
      ...(m.decisionRevision !== undefined ? { decisionRevision: m.decisionRevision } : {}),
    })),
    totalFindingCount: matchedDecisions.length,
    freshness: 'CURRENT',
    ...(coverageNote ? { coverageNote } : {}),
    activeExceptionIds: verdict.activeExceptionIds,
    exceptions: [...exceptionsById.values()].sort((left, right) => right.createdAt.localeCompare(left.createdAt)),
    graphContext,
    evaluatedDecisionCount: evaluation.evaluatedDecisionCount,
    scannedAt: new Date().toISOString(),
    triggeredBy: options.triggeredBy,
    registryVersion,
    evaluatorVersion: EVALUATOR_VERSION,
    reviewFingerprint: extraSpec ? undefined : reviewFingerprint,
  };

  if (canPublish) {
    // The shared snapshot has no user-derived Graph data or duplicate exception history.
    // Omit per-scan audit noise (decisionId-less events are filtered out by visibility guards).
    await saveScanResult({ ...scanResult, exceptions: [] });
  }

  return scanResult;
}

/** Reuse the caller's visible policy set and preloaded Jira issues to bound latency. */
export async function scanProjectIssuesBatch(options: {
  issueKeys: ScanBatchTarget[];
  actorAccountId: string;
  actorDisplayName?: string;
  cloudId?: string;
  installContext?: string;
}): Promise<ScanResult[]> {
  if (options.issueKeys.length === 0) return [];

  const { decisions: activeDecisions, coverageNote } = await listVisibleDecisionsWithCoverage();
  const scans: ScanResult[] = [];
  const chunkSize = 4;
  for (let i = 0; i < options.issueKeys.length; i += chunkSize) {
    const chunk = options.issueKeys.slice(i, i + chunkSize);
    const settled = await Promise.allSettled(chunk.map((target) => {
      const preloadedIssue = isPreloadedIssue(target) ? target : undefined;
      const issueKey = typeof target === 'string' ? target : target.key;
      return scanJiraIssueForDrift({
        issueKey,
        triggeredBy: 'USER_PANEL',
        actorAccountId: options.actorAccountId,
        actorDisplayName: options.actorDisplayName,
        cloudId: options.cloudId,
        installContext: options.installContext,
        preloadedIssue,
        preloadedDecisions: activeDecisions,
        coverageNote,
        includeOwnership: false,
      });
    }));
    for (const result of settled) {
      if (result.status === 'fulfilled' && result.value) scans.push(result.value);
      else if (result.status === 'rejected') console.warn('[scanOrchestrator] Project scan item could not be evaluated');
    }
  }
  if (scans.length === 0) throw new Error('Project issues could not be evaluated.');
  return scans;
}
