import { evaluateTextAgainstDecisions } from '../services/decisionEngine';
import { fetchCurrentJiraUser } from '../services/jiraService';
import { scanJiraIssueForDrift } from '../services/scanOrchestrator';
import { gatherTeamworkGraphContext } from '../services/teamworkGraphService';
import {
  appendAuditEvent,
  isValidIssueKey,
  listDecisions,
  sanitizeBoundedText,
} from '../storage/decisionStore';
import type {
  CheckDecisionConflictsActionInput,
  CheckDecisionConflictsActionOutput,
  ExceptionCoverageState,
  ForgeActionContext,
  MatchedDecision,
  ScanStatus,
} from '../types';

function buildRecommendedAction(
  status: ScanStatus,
  exceptionState: ExceptionCoverageState,
  matchedDecisions: MatchedDecision[]
): string {
  if (status === 'ALIGNED') {
    return 'Proceed — no active architectural or compliance decision drift detected.';
  }
  if (status === 'EXCEPTION') {
    return exceptionState === 'APPROVED'
      ? 'Proceed under APPROVED compliance exception. Ensure compensating controls documented in the exception remain intact.'
      : 'Hold merge until the PENDING compliance exception is formally approved by the decision owner.';
  }
  const hasHigh = matchedDecisions.some((m) => m.severity === 'HIGH');
  const ids = matchedDecisions.map((m) => m.decisionId).join(', ');
  return hasHigh
    ? `Block PR / remediate before implementation: resolve HIGH-severity conflict(s) [${ids}] or request a formal compliance exception with justification.`
    : `Review conflict(s) [${ids}] with the decision owner and either remediate or log an exception before merging.`;
}

export async function handler(
  payload: CheckDecisionConflictsActionInput,
  context?: ForgeActionContext
): Promise<CheckDecisionConflictsActionOutput> {
  try {
    const user = await fetchCurrentJiraUser();
    const actorAccountId =
      user?.accountId ?? context?.principal?.accountId ?? context?.accountId ?? 'rovo-user';

    const issueKey = payload.issueKey?.trim().toUpperCase();
    const specText = sanitizeBoundedText(payload.specText, 50_000);
    const title = sanitizeBoundedText(payload.title, 200);

    if (issueKey && isValidIssueKey(issueKey)) {
      const scan = await scanJiraIssueForDrift({
        issueKey,
        triggeredBy: specText ? 'MCP_CLIENT' : 'ROVO_AGENT',
        actorAccountId,
        actorDisplayName: user?.displayName,
        cloudId: context?.cloudId,
        installContext: context?.installContext,
        authMode: 'user',
        extraSpecText: specText || undefined,
        nonFatalPersistence: true,
      });

      if (!scan) {
        return {
          success: false,
          target: issueKey,
          status: 'UNSCANNED',
          exceptionState: 'NONE',
          shouldBlockPr: false,
          recommendedAction: `Verify that Jira issue ${issueKey} exists and that you have read access.`,
          evaluatedDecisionCount: 0,
          conflictCount: 0,
          matchedDecisions: [],
          exceptions: [],
          graphContext: {
            available: false,
            source: 'REST_FALLBACK',
            relatedPages: [],
            relatedIssues: [],
            teams: [],
            pageOwners: [],
            diagnosticNote: `Issue ${issueKey} could not be fetched from Jira.`,
          },
          summary: `Unable to fetch Jira issue ${issueKey}. Verify the issue key and permissions.`,
        };
      }

      const exceptionState: ExceptionCoverageState = scan.exceptionState ?? 'NONE';
      const shouldBlockPr =
        scan.status === 'CONFLICT' ||
        (scan.status === 'EXCEPTION' && exceptionState === 'PENDING');
      const target = specText ? `${issueKey} + Proposed Diff/Spec` : issueKey;
      const summary =
        scan.matchedDecisions.length === 0
          ? `${target} is ALIGNED across ${scan.evaluatedDecisionCount} active organizational decision(s).`
          : `${target} status is ${scan.status}${
              scan.status === 'EXCEPTION' ? ` (${exceptionState})` : ''
            }: detected ${scan.matchedDecisions.length} conflict(s) across ${scan.evaluatedDecisionCount} active decision(s).`;

      return {
        success: true,
        target,
        status: scan.status,
        exceptionState,
        shouldBlockPr,
        recommendedAction: buildRecommendedAction(
          scan.status,
          exceptionState,
          scan.matchedDecisions
        ),
        evaluatedDecisionCount: scan.evaluatedDecisionCount,
        conflictCount: scan.matchedDecisions.length,
        matchedDecisions: scan.matchedDecisions,
        exceptions: scan.exceptions,
        graphContext: {
          available: scan.graphContext.available,
          source: scan.graphContext.source,
          relatedPages: scan.graphContext.relatedPages.slice(0, 5),
          relatedIssues: scan.graphContext.relatedIssues.slice(0, 5),
          teams: scan.graphContext.teams.slice(0, 5),
          pageOwners: scan.graphContext.pageOwners.slice(0, 5),
          diagnosticNote: scan.graphContext.diagnosticNote,
        },
        summary,
      };
    }

    if (!specText) {
      return {
        success: false,
        target: 'unspecified',
        status: 'UNSCANNED',
        exceptionState: 'NONE',
        shouldBlockPr: false,
        recommendedAction:
          'Provide a Jira issueKey (e.g. PROJ-101) and/or specText (feature spec or PR diff) to evaluate.',
        evaluatedDecisionCount: 0,
        conflictCount: 0,
        matchedDecisions: [],
        exceptions: [],
        graphContext: {
          available: false,
          source: 'REST_FALLBACK',
          relatedPages: [],
          relatedIssues: [],
          teams: [],
          pageOwners: [],
        },
        summary:
          'Provide either a valid Jira issueKey (e.g. PROJ-101) or specText (feature spec / PR diff summary) to check for decision conflicts.',
      };
    }

    const activeDecisions = await listDecisions(false);
    const decisionPageIds = activeDecisions
      .map((d) => d.confluencePageId)
      .filter((id): id is string => Boolean(id));

    const graphContext = await gatherTeamworkGraphContext({
      accountId: actorAccountId,
      cloudId: context?.cloudId,
      installContext: context?.installContext,
      decisionPageIds,
      allowUserContext: true,
    });

    const combinedText = title ? `${title}\n${specText}` : specText;
    const evaluation = evaluateTextAgainstDecisions({
      targetLabel: title || 'Pre-PR Spec Check',
      text: combinedText,
      decisions: activeDecisions,
      graphContext,
    });

    try {
      await appendAuditEvent({
        eventType: evaluation.matchedDecisions.length > 0 ? 'CONFLICT_DETECTED' : 'SCAN_COMPLETED',
        actorAccountId,
        actorDisplayName: user?.displayName,
        metadata: {
          target: title || 'MCP_SPEC_CHECK',
          status: evaluation.status,
          conflictCount: evaluation.matchedDecisions.length,
          evaluatedDecisions: evaluation.evaluatedDecisionCount,
          graphSource: graphContext.source,
          triggeredBy: 'MCP_CLIENT',
        },
      });
    } catch (auditErr) {
      console.error('[action:checkDecisionConflicts] Non-fatal audit error:', auditErr);
    }

    const targetLabel = title || 'Submitted Feature Spec / Diff';
    const shouldBlockPr = evaluation.status === 'CONFLICT';
    const summary =
      evaluation.matchedDecisions.length === 0
        ? `${targetLabel} is ALIGNED across ${evaluation.evaluatedDecisionCount} active organizational decision(s).`
        : `${targetLabel} has ${evaluation.matchedDecisions.length} compliance/architectural conflict(s) across ${evaluation.evaluatedDecisionCount} active decision(s).`;

    return {
      success: true,
      target: targetLabel,
      status: evaluation.status,
      exceptionState: evaluation.exceptionState,
      shouldBlockPr,
      recommendedAction: buildRecommendedAction(
        evaluation.status,
        evaluation.exceptionState,
        evaluation.matchedDecisions
      ),
      evaluatedDecisionCount: evaluation.evaluatedDecisionCount,
      conflictCount: evaluation.matchedDecisions.length,
      matchedDecisions: evaluation.matchedDecisions,
      exceptions: [],
      graphContext: {
        available: graphContext.available,
        source: graphContext.source,
        relatedPages: graphContext.relatedPages.slice(0, 5),
        relatedIssues: graphContext.relatedIssues.slice(0, 5),
        teams: graphContext.teams.slice(0, 5),
        pageOwners: graphContext.pageOwners.slice(0, 5),
        diagnosticNote: graphContext.diagnosticNote,
      },
      summary,
    };
  } catch (error) {
    console.error('[action:checkDecisionConflicts] Error:', error);
    return {
      success: false,
      target: payload.issueKey ?? payload.title ?? 'unknown',
      status: 'UNSCANNED',
      exceptionState: 'NONE',
      shouldBlockPr: false,
      recommendedAction: 'Retry conflict check or open the DecisionTrace panel in Jira.',
      evaluatedDecisionCount: 0,
      conflictCount: 0,
      matchedDecisions: [],
      exceptions: [],
      graphContext: {
        available: false,
        source: 'REST_FALLBACK',
        relatedPages: [],
        relatedIssues: [],
        teams: [],
        pageOwners: [],
      },
      summary: 'Conflict check failed due to an internal error. Please retry.',
    };
  }
}
