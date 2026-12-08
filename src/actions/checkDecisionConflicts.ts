import { evaluateTextAgainstDecisions, sanitizeDraftForEvaluation } from '../services/decisionEngine';
import {
  governanceErrorMessage,
  listVisibleDecisionsWithCoverage,
  requireJiraUser,
} from '../services/governanceAuthorization';
import { scanJiraIssueForDrift } from '../services/scanOrchestrator';
import { enrichPolicyFindings, extractCloudId } from '../services/teamworkGraphService';
import { isValidIssueKey, sanitizeBoundedText } from '../storage/decisionStore';
import type {
  CheckDecisionConflictsActionInput,
  CheckDecisionConflictsActionOutput,
  DriftAdvisory,
  ExceptionCoverageState,
  ForgeActionContext,
  MatchedDecision,
  ScanStatus,
} from '../types';

const MAX_SPEC_LENGTH = 50_000;

function getCurrentIssueKey(payload: CheckDecisionConflictsActionInput): string | undefined {
  const jira = payload.context?.jira;
  if (!jira || (jira.resourceType && jira.resourceType !== 'issue')) return undefined;
  if (typeof jira.issueKey === 'string' && isValidIssueKey(jira.issueKey)) {
    return jira.issueKey.trim().toUpperCase();
  }
  // Rovo may supply the issue number and project key separately.
  if (typeof jira.issueKey === 'number' && typeof jira.projectKey === 'string') {
    const composedKey = `${jira.projectKey.trim()}-${jira.issueKey}`;
    if (isValidIssueKey(composedKey)) return composedKey.trim().toUpperCase();
  }
  if (typeof jira.url !== 'string') return undefined;
  try {
    const path = new URL(jira.url).pathname;
    const key = /^\/browse\/([^/]+)\/?$/.exec(path)?.[1];
    return isValidIssueKey(key) ? key.toUpperCase() : undefined;
  } catch {
    return undefined;
  }
}

function buildAdvisory(status: ScanStatus, exceptionState: ExceptionCoverageState): DriftAdvisory {
  switch (status) {
    case 'NO_POLICIES':
      return 'NO_POLICIES';
    case 'UNSCANNED':
      return 'UNAVAILABLE';
    case 'ALIGNED':
      return 'NO_DRIFT';
    case 'EXCEPTION':
      return exceptionState === 'APPROVED' ? 'APPROVED_EXCEPTION' : 'REVIEW';
    case 'CONFLICT':
      return 'REVIEW';
  }
}

function buildRecommendedAction(
  advisory: DriftAdvisory,
  exceptionState: ExceptionCoverageState,
  matchedDecisions: MatchedDecision[],
  coverageNote?: string
): string {
  switch (advisory) {
    case 'NO_POLICIES':
      return 'Ask a policy maintainer to activate applicable decisions before relying on a drift check.';
    case 'UNAVAILABLE':
      return coverageNote
        ? `${coverageNote} Verify Confluence read permissions before treating this check as clear.`
        : 'Retry the check with a readable Jira issue or a complete proposal.';
    case 'NO_DRIFT': {
      const base =
        'No drift found against the policies you can access. Follow your usual implementation and review process.';
      return coverageNote ? `${base} ${coverageNote}` : base;
    }
    case 'APPROVED_EXCEPTION':
      return 'Follow the approved exception and its compensating controls for the reviewed work and time period.';
    case 'REVIEW': {
      if (exceptionState === 'PENDING') return 'Wait for formal exception approval or revise the proposed work.';
      const titles = matchedDecisions.map((match) => match.decisionTitle).join(', ');
      return 'Review these decisions with their designated reviewers and address each finding: ' + titles + '.';
    }
  }
}

type CheckResult = Pick<
  CheckDecisionConflictsActionOutput,
  'status' | 'evaluatedDecisionCount' | 'matchedDecisions' | 'exceptions' | 'graphContext'
> & {
  exceptionState?: ExceptionCoverageState;
  coverageNote?: string;
  totalFindingCount?: number;
};

function buildOutput(target: string, result: CheckResult): CheckDecisionConflictsActionOutput {
  const exceptionState = result.exceptionState ?? 'NONE';
  const rawAdvisory = buildAdvisory(result.status, exceptionState);
  const partialCoverageBlocked = Boolean(result.coverageNote && rawAdvisory === 'NO_DRIFT');
  const advisory: DriftAdvisory = partialCoverageBlocked ? 'UNAVAILABLE' : rawAdvisory;
  const policyCount = result.evaluatedDecisionCount;
  const conflictCount = result.matchedDecisions.length;
  const totalFindingCount = result.totalFindingCount ?? conflictCount;
  const summary =
    advisory === 'NO_POLICIES'
      ? 'No active policies were available for this check.'
      : partialCoverageBlocked
        ? `${target} — Drift check incomplete because some Confluence-linked policies could not be verified (${policyCount} visible policies evaluated).`
        : target + ' — ' + conflictCount + ' decision(s) with findings across ' + policyCount + ' visible policies evaluated.';

  return {
    success: advisory !== 'UNAVAILABLE',
    target,
    status: result.status,
    exceptionState,
    advisory,
    shouldBlockPr: partialCoverageBlocked || (advisory !== 'NO_DRIFT' && advisory !== 'APPROVED_EXCEPTION'),
    recommendedAction: partialCoverageBlocked
      ? `${result.coverageNote} Verify Confluence read permissions before treating this check as clear.`
      : buildRecommendedAction(
          advisory,
          exceptionState,
          result.matchedDecisions,
          result.coverageNote
        ),
    evaluatedDecisionCount: policyCount,
    conflictCount,
    totalFindingCount,
    ...(result.coverageNote ? { coverageNote: result.coverageNote } : {}),
    matchedDecisions: result.matchedDecisions,
    exceptions: result.exceptions.map(({ id, issueKey, decisionId, status, expiresAt }) => ({
      id, issueKey, decisionId, status, expiresAt,
    })),
    graphContext: {
      available: result.graphContext.available,
      source: result.graphContext.source,
      relatedPages: result.graphContext.relatedPages,
      relatedIssues: [],
      teams: result.graphContext.teams,
      pageOwners: result.graphContext.pageOwners,
      pageContributors: result.graphContext.pageContributors ?? [],
      escalationPathCount: result.graphContext.escalationPathCount ?? 0,
      diagnosticNote: result.graphContext.diagnosticNote,
    },
    summary,
  };
}

function unavailable(target: string, message: string): CheckDecisionConflictsActionOutput {
  return {
    success: false,
    target,
    status: 'UNSCANNED',
    exceptionState: 'NONE',
    advisory: 'UNAVAILABLE',
    shouldBlockPr: true,
    recommendedAction: message,
    evaluatedDecisionCount: 0,
    conflictCount: 0,
    totalFindingCount: 0,
    matchedDecisions: [],
    exceptions: [],
    graphContext: {
      available: false,
      source: 'REST_FALLBACK',
      relatedPages: [],
      relatedIssues: [],
      teams: [],
      pageOwners: [],
      pageContributors: [],
      escalationPathCount: 0,
    },
    summary: 'Drift check unavailable. ' + message,
  };
}

export async function handler(
  payload: CheckDecisionConflictsActionInput = {},
  context?: ForgeActionContext
): Promise<CheckDecisionConflictsActionOutput> {
  if (
    !payload ||
    [payload.issueKey, payload.specText, payload.title].some((field) => field !== undefined && typeof field !== 'string')
  ) {
    return unavailable('Unspecified target', 'Provide text fields for the Jira issue, proposal, or title.');
  }
  const requestedKey = payload.issueKey?.trim().toUpperCase();
  if (requestedKey && !isValidIssueKey(requestedKey)) {
    return unavailable('Invalid issue key', 'Supply a Jira issue key such as FIN-101.');
  }
  if (payload.specText && payload.specText.length > MAX_SPEC_LENGTH) {
    return unavailable(requestedKey || 'Submitted proposal', 'Submit proposal text of at most 50,000 characters.');
  }

  const specText = payload.specText?.trim() ?? '';
  const issueKey = requestedKey || (specText ? undefined : getCurrentIssueKey(payload));
  const title = sanitizeBoundedText(payload.title, 200);
  const target = issueKey && specText ? issueKey + ' + proposed change' : issueKey || title || 'Submitted proposal';
  if (!issueKey && !specText) {
    return unavailable(target, 'Provide a Jira issue key or the text of a proposed change.');
  }

  try {
    const user = await requireJiraUser();
    const cloudId = extractCloudId(context?.cloudId, context?.installContext)
      ?? context?.installation?.contexts?.find((entry) => entry.cloudId)?.cloudId
      ?? (typeof payload.context?.cloudId === 'string' ? payload.context.cloudId : undefined);
    if (issueKey) {
      const scan = await scanJiraIssueForDrift({
        issueKey,
        triggeredBy: specText ? 'MCP_CLIENT' : 'ROVO_AGENT',
        actorAccountId: user.accountId,
        actorDisplayName: user.displayName,
        cloudId,
        installContext: context?.installContext,
        authMode: 'user',
        extraSpecText: specText || undefined,
        readOnly: true,
      });

      if (!scan) {
        return unavailable(target, 'Verify that the Jira issue exists and that you have read access.');
      }
      return buildOutput(target, {
        ...scan,
        coverageNote: scan.coverageNote,
        exceptions: scan.exceptions.filter((exception) => scan.activeExceptionIds.includes(exception.id)),
      });
    }

    const { decisions, coverageNote } = await listVisibleDecisionsWithCoverage();
    const evaluation = evaluateTextAgainstDecisions({
      targetLabel: target,
      text: sanitizeDraftForEvaluation(title ? title + '\n' + specText : specText),
      decisions,
    });
    const provenance = await enrichPolicyFindings(evaluation.matchedDecisions, {
      cloudId,
      installContext: context?.installContext,
    });
    return buildOutput(target, {
      ...evaluation,
      ...provenance,
      exceptions: [],
      totalFindingCount: provenance.matchedDecisions.length,
      coverageNote,
    });
  } catch (error) {
    console.error('[action:checkDecisionConflicts] Check failed:', error);
    return unavailable(target, governanceErrorMessage(error, 'Verify your access and retry the check.'));
  }
}
