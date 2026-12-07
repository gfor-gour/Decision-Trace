import {
  appendAuditEvent,
  listDecisions,
  listExceptionsForIssue,
  saveScanResult,
} from '../storage/decisionStore';
import type { DecisionRecord, ScanResult, ScanTriggerSource, TeamworkGraphSummary } from '../types';
import { evaluateTextAgainstDecisions } from './decisionEngine';
import { fetchJiraIssue } from './jiraService';
import { gatherTeamworkGraphContext } from './teamworkGraphService';

export interface ScanIssueOptions {
  issueKey: string;
  triggeredBy: ScanTriggerSource;
  actorAccountId: string;
  actorDisplayName?: string;
  cloudId?: string;
  installContext?: string;
  authMode?: 'user' | 'app';
  /** Optional additional spec or PR diff text evaluated alongside the Jira issue content. */
  extraSpecText?: string;
  /** Optional preloaded decisions & graph context to avoid redundant calls in batch scans. */
  preloadedDecisions?: DecisionRecord[];
  preloadedGraphContext?: TeamworkGraphSummary;
  /** When true, KVS cache/audit writes are non-fatal (used by read-only GET actions). */
  nonFatalPersistence?: boolean;
}

export async function scanJiraIssueForDrift(
  options: ScanIssueOptions
): Promise<ScanResult | undefined> {
  const authMode = options.authMode ?? (options.triggeredBy === 'TRIGGER' ? 'app' : 'user');
  const [issue, activeDecisions, exceptions] = await Promise.all([
    fetchJiraIssue(options.issueKey, authMode),
    options.preloadedDecisions ? Promise.resolve(options.preloadedDecisions) : listDecisions(false),
    listExceptionsForIssue(options.issueKey),
  ]);

  if (!issue) {
    return undefined;
  }

  const decisionPageIds = activeDecisions
    .map((d) => d.confluencePageId)
    .filter((id): id is string => Boolean(id));

  const graphContext =
    options.preloadedGraphContext ??
    (await gatherTeamworkGraphContext({
      accountId: options.actorAccountId,
      cloudId: options.cloudId,
      installContext: options.installContext,
      decisionPageIds,
      allowUserContext: authMode === 'user',
    }));

  const evaluationText = options.extraSpecText?.trim()
    ? `${issue.combinedEvaluationText}\n\nProposed Spec / Diff:\n${options.extraSpecText.trim()}`
    : issue.combinedEvaluationText;

  const evaluation = evaluateTextAgainstDecisions({
    targetLabel: issue.key,
    text: evaluationText,
    decisions: activeDecisions,
    exceptions,
    graphContext,
  });

  const scanResult: ScanResult = {
    issueKey: issue.key,
    issueSummary: issue.summary,
    status: evaluation.status,
    exceptionState: evaluation.exceptionState,
    matchedDecisions: evaluation.matchedDecisions,
    activeExceptionIds: evaluation.activeExceptionIds,
    exceptions,
    graphContext,
    evaluatedDecisionCount: evaluation.evaluatedDecisionCount,
    scannedAt: new Date().toISOString(),
    triggeredBy: options.triggeredBy,
  };

  try {
    // Do not overwrite cached Jira issue scan when evaluating an ad-hoc extra PR diff
    if (!options.extraSpecText?.trim()) {
      await saveScanResult(scanResult);
    }

    await appendAuditEvent({
      eventType: evaluation.matchedDecisions.length > 0 ? 'CONFLICT_DETECTED' : 'SCAN_COMPLETED',
      issueKey: issue.key,
      actorAccountId: options.actorAccountId,
      actorDisplayName: options.actorDisplayName,
      metadata: {
        status: evaluation.status,
        conflictCount: evaluation.matchedDecisions.length,
        evaluatedDecisions: evaluation.evaluatedDecisionCount,
        graphSource: graphContext.source,
        triggeredBy: options.triggeredBy,
      },
    });
  } catch (persistError) {
    console.error(`[scanOrchestrator] Persistence warning for ${issue.key}:`, persistError);
    if (!options.nonFatalPersistence) {
      throw persistError;
    }
  }

  return scanResult;
}

/**
 * Efficiently scans multiple issues in a Jira project by loading active decisions and
 * Teamwork Graph context once, then evaluating issues with bounded concurrency to stay
 * well within Forge's 25-second invocation timeout.
 */
export async function scanProjectIssuesBatch(options: {
  issueKeys: string[];
  actorAccountId: string;
  actorDisplayName?: string;
  cloudId?: string;
  installContext?: string;
}): Promise<ScanResult[]> {
  if (options.issueKeys.length === 0) return [];

  const activeDecisions = await listDecisions(false);
  const decisionPageIds = activeDecisions
    .map((d) => d.confluencePageId)
    .filter((id): id is string => Boolean(id));

  const graphContext = await gatherTeamworkGraphContext({
    accountId: options.actorAccountId,
    cloudId: options.cloudId,
    installContext: options.installContext,
    decisionPageIds,
    allowUserContext: true,
  });

  const results: ScanResult[] = [];
  const chunkSize = 4;

  for (let i = 0; i < options.issueKeys.length; i += chunkSize) {
    const chunk = options.issueKeys.slice(i, i + chunkSize);
    const settled = await Promise.all(
      chunk.map((issueKey) =>
        scanJiraIssueForDrift({
          issueKey,
          triggeredBy: 'USER_PANEL',
          actorAccountId: options.actorAccountId,
          actorDisplayName: options.actorDisplayName,
          cloudId: options.cloudId,
          installContext: options.installContext,
          authMode: 'user',
          preloadedDecisions: activeDecisions,
          preloadedGraphContext: graphContext,
        })
      )
    );
    for (const scan of settled) {
      if (scan) results.push(scan);
    }
  }

  return results;
}
