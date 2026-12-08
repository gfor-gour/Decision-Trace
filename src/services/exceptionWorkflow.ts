import {
  appendAuditEvent,
  createException,
  getDecision,
  getException,
  resolveException,
  withdrawException,
} from '../storage/decisionStore';
import type { ExceptionStatus } from '../types';
import { evaluateTextAgainstDecisions, isApplicableException } from './decisionEngine';
import {
  canActAsExceptionReviewer,
  canManagePolicies,
  canViewDecision,
  canWithdrawException,
  GovernanceError,
  requireJiraUser,
} from './governanceAuthorization';
import { fetchJiraIssue, getIssueReviewFingerprint, postJiraAuditComment } from './jiraService';

export async function requireVisibleIssue(issueKey: string, projectKey?: string) {
  const issue = await fetchJiraIssue(issueKey, 'user');
  if (!issue || issue.key !== issueKey || (projectKey && projectKey !== issue.projectKey)) {
    throw new GovernanceError('DecisionTrace could not verify access to this Jira issue.');
  }
  return issue;
}

async function requireVisibleDecision(decisionId: string) {
  const decision = await getDecision(decisionId);
  if (!decision || !(await canViewDecision(decision))) {
    throw new GovernanceError('DecisionTrace could not find a policy you can view.');
  }
  return decision;
}

function requireCurrentFinding(
  issue: Awaited<ReturnType<typeof requireVisibleIssue>>,
  decision: Awaited<ReturnType<typeof requireVisibleDecision>>,
) {
  const evaluation = evaluateTextAgainstDecisions({
    targetLabel: issue.key,
    text: issue.combinedEvaluationText,
    decisions: [decision],
  });
  const finding = evaluation.matchedDecisions[0];
  if (!finding) throw new GovernanceError('The current Jira issue has no finding for this active policy.');
  return finding;
}

export async function requestExceptionForIssue(input: { issueKey: string; decisionId: string; justification: string }) {
  const [actor, issue, decision] = await Promise.all([
    requireJiraUser(),
    requireVisibleIssue(input.issueKey),
    requireVisibleDecision(input.decisionId),
  ]);
  requireCurrentFinding(issue, decision);
  const { record: exception, created } = await createException({
    issueKey: issue.key,
    decisionId: decision.id,
    decisionTitle: decision.title,
    requestedByAccountId: actor.accountId,
    requestedByDisplayName: actor.displayName,
    justification: input.justification,
    decisionRevision: decision.updatedAt,
    reviewFingerprint: getIssueReviewFingerprint(issue),
  });

  // Jira viewers may not have access to the source policy or its exception details.
  const commentPosted = created && await postJiraAuditComment(
    issue.key,
    'Policy exception requested',
    `Review reference: ${exception.id}. Open DecisionTrace to view it with your workspace permissions.`,
  );
  return { exception, commentPosted, created };
}

export async function reviewExceptionForIssue(input: {
  issueKey: string;
  projectKey?: string;
  exceptionId: string;
  resolution: Extract<ExceptionStatus, 'APPROVED' | 'REJECTED'>;
}) {
  const [actor, issue, existing, administrator] = await Promise.all([
    requireJiraUser(),
    requireVisibleIssue(input.issueKey, input.projectKey),
    getException(input.issueKey, input.exceptionId),
    canManagePolicies(),
  ]);
  if (!existing) throw new GovernanceError('Exception request not found.');
  const decision = await requireVisibleDecision(existing.decisionId);
  if (existing.requestedByAccountId === actor.accountId) {
    throw new GovernanceError('A different reviewer must resolve this exception.');
  }
  if (!canActAsExceptionReviewer(decision, actor.accountId, administrator)) {
    throw new GovernanceError('Only the policy owner or a Jira administrator can resolve this exception.');
  }
  if (existing.status !== 'PENDING') {
    if (existing.status === input.resolution && existing.resolvedByAccountId === actor.accountId) {
      return { exception: existing, commentPosted: false };
    }
    throw new GovernanceError(`This request was already ${existing.status.toLowerCase()}.`);
  }
  const finding = requireCurrentFinding(issue, decision);
  if (!isApplicableException(existing, finding, { issueKey: issue.key, reviewFingerprint: getIssueReviewFingerprint(issue) })) {
    throw new GovernanceError('The request expired or the Jira issue or policy changed. Request a fresh review.');
  }

  const { record: exception, resolved } = await resolveException(existing, input.resolution, actor);
  if (!resolved && (exception.status !== input.resolution || exception.resolvedByAccountId !== actor.accountId)) {
    throw new GovernanceError(`This request was already ${exception.status.toLowerCase()}.`);
  }
  const commentPosted = resolved && await postJiraAuditComment(
    issue.key,
    `Policy exception ${input.resolution.toLowerCase()}`,
    `Review reference: ${exception.id}. Open DecisionTrace to view it with your workspace permissions.`,
  );
  return { exception, commentPosted };
}

export async function withdrawExceptionForIssue(input: {
  issueKey: string;
  projectKey?: string;
  exceptionId: string;
}) {
  const [actor, issue, existing] = await Promise.all([
    requireJiraUser(),
    requireVisibleIssue(input.issueKey, input.projectKey),
    getException(input.issueKey, input.exceptionId),
  ]);
  if (!existing) throw new GovernanceError('Exception request not found.');
  const decision = await requireVisibleDecision(existing.decisionId);
  if (existing.requestedByAccountId !== actor.accountId) {
    throw new GovernanceError('Only the requester can withdraw this exception request.');
  }
  if (existing.status !== 'PENDING') {
    if (existing.status === 'WITHDRAWN' && existing.resolvedByAccountId === actor.accountId) {
      return { exception: existing, commentPosted: false };
    }
    throw new GovernanceError(`This request was already ${existing.status.toLowerCase()}.`);
  }
  if (!canWithdrawException(existing, decision, actor.accountId)) {
    throw new GovernanceError('Only pending exceptions for active policies can be withdrawn.');
  }
  if (!existing.expiresAt || Date.parse(existing.expiresAt) <= Date.now()) {
    throw new GovernanceError('This exception request has already expired.');
  }

  const { record: exception, withdrawn } = await withdrawException(existing, actor);
  if (!withdrawn && (exception.status !== 'WITHDRAWN' || exception.resolvedByAccountId !== actor.accountId)) {
    throw new GovernanceError(`This request was already ${exception.status.toLowerCase()}.`);
  }
  const commentPosted = withdrawn && await postJiraAuditComment(
    issue.key,
    'Policy exception withdrawn',
    `Review reference: ${exception.id}. Open DecisionTrace to view it with your workspace permissions.`,
  );
  return { exception, commentPosted };
}

export async function acknowledgeIssueFinding(input: { issueKey: string; decisionId: string; note: string }) {
  const [actor, issue, decision] = await Promise.all([
    requireJiraUser(),
    requireVisibleIssue(input.issueKey),
    requireVisibleDecision(input.decisionId),
  ]);
  requireCurrentFinding(issue, decision);
  await appendAuditEvent({
    eventType: 'DECISION_ENFORCED',
    issueKey: issue.key,
    decisionId: decision.id,
    decisionTitle: decision.title,
    actorAccountId: actor.accountId,
    actorDisplayName: actor.displayName,
    justification: input.note || 'Confirmed this policy finding was reviewed.',
    metadata: { policyRevision: decision.updatedAt },
  });
  const commentPosted = await postJiraAuditComment(
    issue.key,
    'Policy finding acknowledged',
    'Open DecisionTrace for the policy finding and its audit history.',
  );
  return { commentPosted };
}
