import Resolver from '@forge/resolver';
import { isApplicableException } from '../services/decisionEngine';
import {
  acknowledgeIssueFinding,
  requestExceptionForIssue,
  requireVisibleIssue,
  reviewExceptionForIssue,
  withdrawExceptionForIssue,
} from '../services/exceptionWorkflow';
import {
  canManagePolicies,
  canReviewException,
  canWithdrawException,
  governanceErrorMessage,
  listVisibleDecisionsWithCoverage,
  requireJiraUser,
} from '../services/governanceAuthorization';
import { JiraReadUnavailable } from '../services/jiraService';
import { registerPolicy } from '../services/policyWorkflow';
import { scanJiraIssueForDrift } from '../services/scanOrchestrator';
import {
  isValidEntityId,
  isValidIssueKey,
  listAuditEventsForIssue,
  sanitizeBoundedText,
} from '../storage/decisionStore';
import type { AuditEvent, ScanResult } from '../types';

interface ResolverContext {
  cloudId?: string;
  installContext?: string;
  extension?: { issue?: { key?: string } };
}

export interface IssueGovernancePayload {
  ok: boolean;
  issueKey: string;
  scan?: ScanResult;
  activeDecisionCount: number;
  recentIssueAudit: AuditEvent[];
  currentUser?: { accountId: string; displayName: string };
  viewerAccountId?: string;
  canManagePolicies?: boolean;
  canResolveExceptionIds?: string[];
  withdrawableExceptionIds?: string[];
  supersededDecisionIds?: string[];
  coverageNote?: string;
  error?: string;
}

const resolver = new Resolver();

function currentIssueKey(context: ResolverContext): string | undefined {
  const key = context.extension?.issue?.key;
  return isValidIssueKey(key) ? key.trim().toUpperCase() : undefined;
}

async function loadIssueGovernanceState(ctx: ResolverContext): Promise<IssueGovernancePayload> {
  const issueKey = currentIssueKey(ctx);
  const failure: IssueGovernancePayload = {
    ok: false,
    issueKey: issueKey ?? '',
    activeDecisionCount: 0,
    recentIssueAudit: [],
  };
  if (!issueKey) return { ...failure, error: 'Open DecisionTrace from a Jira issue to run a check.' };

  try {
    const [currentUser, decisionVisibility, administrator] = await Promise.all([
      requireJiraUser(),
      listVisibleDecisionsWithCoverage(true),
      canManagePolicies(),
    ]);
    const { decisions, coverageNote } = decisionVisibility;
    const activeDecisions = decisions.filter((decision) => decision.status === 'ACTIVE');
    const visibleHistoryDecisionIds = new Set(decisions.map((decision) => decision.id));
    const supersededDecisionIds = decisions
      .filter((decision) => decision.status === 'SUPERSEDED')
      .map((decision) => decision.id);
    const scan = await scanJiraIssueForDrift({
      issueKey,
      triggeredBy: 'USER_PANEL',
      actorAccountId: currentUser.accountId,
      actorDisplayName: currentUser.displayName,
      cloudId: ctx.cloudId,
      installContext: ctx.installContext,
      authMode: 'user',
      preloadedDecisions: activeDecisions,
      visibleHistoryDecisionIds,
      coverageNote,
    });
    if (!scan || scan.issueKey !== issueKey) {
      return { ...failure, error: 'DecisionTrace could not verify your access to this Jira issue.' };
    }

    const visibleDecisions = new Map(decisions.map((decision) => [decision.id, decision]));
    const findings = new Map(scan.matchedDecisions.map((match) => [match.decisionId, match]));
    const recentIssueAudit = (await listAuditEventsForIssue(issueKey, 30))
      .filter((event) => event.decisionId && visibleDecisions.has(event.decisionId))
      .slice(0, 12);
    const canResolveExceptionIds = scan.exceptions.filter((exception) => {
      const finding = findings.get(exception.decisionId);
      return Boolean(
        finding &&
        canReviewException(exception, visibleDecisions.get(exception.decisionId), currentUser.accountId, administrator) &&
        isApplicableException(exception, finding, { issueKey, reviewFingerprint: scan.reviewFingerprint })
      );
    }).map((exception) => exception.id);
    const withdrawableExceptionIds = scan.exceptions.filter((exception) => {
      const finding = findings.get(exception.decisionId);
      return Boolean(
        finding &&
        canWithdrawException(exception, visibleDecisions.get(exception.decisionId), currentUser.accountId) &&
        isApplicableException(exception, finding, { issueKey, reviewFingerprint: scan.reviewFingerprint })
      );
    }).map((exception) => exception.id);

    return {
      ok: true,
      issueKey,
      scan,
      activeDecisionCount: activeDecisions.length,
      recentIssueAudit,
      currentUser,
      viewerAccountId: currentUser.accountId,
      canManagePolicies: administrator,
      canResolveExceptionIds,
      withdrawableExceptionIds,
      supersededDecisionIds,
      ...(coverageNote ? { coverageNote } : {}),
    };
  } catch (error) {
    console.error('[issuePanelResolver] getIssueGovernanceState failed', error);
    if (error instanceof JiraReadUnavailable) {
      return {
        ...failure,
        error: 'UNAVAILABLE: Jira issue details are temporarily unavailable. Please retry in a moment.',
      };
    }
    return {
      ...failure,
      error: governanceErrorMessage(error, 'DecisionTrace could not complete this check. Try again.'),
    };
  }
}

resolver.define('getIssueGovernanceState', async (req): Promise<IssueGovernancePayload> => {
  return loadIssueGovernanceState(req.context as ResolverContext);
});

resolver.define('requestException', async (req) => {
  const issueKey = currentIssueKey(req.context as ResolverContext);
  const payload = (req.payload ?? {}) as { decisionId?: string; justification?: string };
  const decisionId = sanitizeBoundedText(payload.decisionId, 80);
  const justification = sanitizeBoundedText(payload.justification, 2000);
  if (!issueKey || !isValidEntityId(decisionId) || justification.length < 10) {
    return { ok: false, error: 'Select a policy finding and provide a justification of at least 10 characters.' };
  }

  try {
    const outcome = await requestExceptionForIssue({ issueKey, decisionId, justification });
    return {
      ok: true,
      ...outcome,
      message: outcome.created ? 'Exception request recorded.' : 'A review already exists for this policy and issue revision.',
    };
  } catch (error) {
    console.error('[issuePanelResolver] requestException failed', error);
    return { ok: false, error: governanceErrorMessage(error, 'Failed to submit the exception request.') };
  }
});

resolver.define('resolveException', async (req) => {
  const issueKey = currentIssueKey(req.context as ResolverContext);
  const { exceptionId, resolution } = (req.payload ?? {}) as { exceptionId?: string; resolution?: string };
  if (!issueKey || !isValidEntityId(exceptionId) || (resolution !== 'APPROVED' && resolution !== 'REJECTED')) {
    return { ok: false, error: 'Select a valid exception and review outcome.' };
  }

  try {
    return { ok: true, ...await reviewExceptionForIssue({ issueKey, exceptionId, resolution }) };
  } catch (error) {
    console.error('[issuePanelResolver] resolveException failed', error);
    return { ok: false, error: governanceErrorMessage(error, 'Failed to resolve the exception.') };
  }
});

resolver.define('withdrawException', async (req) => {
  const ctx = req.context as ResolverContext;
  const issueKey = currentIssueKey(ctx);
  const { exceptionId } = (req.payload ?? {}) as { exceptionId?: string };
  if (!issueKey || !isValidEntityId(exceptionId)) {
    return { ok: false, error: 'Select a valid pending exception to withdraw.' };
  }

  try {
    const outcome = await withdrawExceptionForIssue({ issueKey, exceptionId });
    return {
      ok: true,
      ...outcome,
      message: 'Exception request withdrawn.',
    };
  } catch (error) {
    console.error('[issuePanelResolver] withdrawException failed', error);
    return { ok: false, error: governanceErrorMessage(error, 'Failed to withdraw the exception.') };
  }
});

resolver.define('acknowledgeAndEnforce', async (req) => {
  const issueKey = currentIssueKey(req.context as ResolverContext);
  const { decisionId, note } = (req.payload ?? {}) as { decisionId?: string; note?: string };
  if (!issueKey || !isValidEntityId(decisionId)) {
    return { ok: false, error: 'Select a finding for this Jira issue.' };
  }

  try {
    return {
      ok: true,
      ...await acknowledgeIssueFinding({ issueKey, decisionId, note: sanitizeBoundedText(note, 1000) }),
      message: 'The finding acknowledgment was recorded in DecisionTrace.',
    };
  } catch (error) {
    console.error('[issuePanelResolver] acknowledgeAndEnforce failed', error);
    return { ok: false, error: governanceErrorMessage(error, 'Failed to record the acknowledgment.') };
  }
});

resolver.define('registerQuickDecision', async (req) => {
  const issueKey = currentIssueKey(req.context as ResolverContext);
  if (!issueKey) return { ok: false, error: 'Open DecisionTrace from a Jira issue first.' };
  const payload = (req.payload ?? {}) as {
    confluencePageId?: string;
    title?: string;
    constraintSummary?: string;
    keywords?: string;
    forbiddenTerms?: string;
    requiredTerms?: string;
    requiredControlMode?: string;
    domain?: string;
    severity?: string;
  };

  try {
    await requireVisibleIssue(issueKey);
    const { decision } = await registerPolicy({
      ...payload,
      requiredControlMode: payload.requiredControlMode,
      pageId: payload.confluencePageId,
      expectedPageVersion: undefined,
      refresh: false,
      issueKey,
      source: 'ISSUE_PANEL',
    });
    return { ok: true, decision };
  } catch (error) {
    console.error('[issuePanelResolver] registerQuickDecision failed', error);
    return { ok: false, error: governanceErrorMessage(error, 'Failed to register the policy.') };
  }
});

export const handler = resolver.getDefinitions();
