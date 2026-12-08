import { getCurrentExceptions } from '../storage/decisionStore';
import type { DecisionRecord, ExceptionRecord } from '../types';
import { evaluateTextAgainstDecisions, isEvaluableDecision } from './decisionEngine';
import { fetchRecentProjectIssues, type ProjectIssueSnapshot } from './jiraService';
import { applyPolicyFields } from './policyWorkflow';
import type { ParsedDecisionDraft } from './rfcParser';

export type PolicyImpactCategory =
  | 'EXCEPTION_INVALIDATED'
  | 'NEW_CONFLICT'
  | 'CONTINUING_CONFLICT'
  | 'RESOLVED_CONFLICT'
  | 'STAYS_ALIGNED';

export type IssueBeforeStatus =
  | 'NOT_APPLICABLE'
  | 'ALIGNED'
  | 'CONFLICT'
  | 'EXCEPTION_APPROVED'
  | 'EXCEPTION_PENDING';

export interface PolicyImpactIssue {
  issueKey: string;
  issueSummary: string;
  beforeStatus: IssueBeforeStatus;
  afterStatus: 'ALIGNED' | 'CONFLICT';
  impactType: PolicyImpactCategory;
  invalidatedExceptionStatus?: 'APPROVED' | 'PENDING';
  invalidatedExceptionId?: string;
  reason?: string;
  matchedTerms?: string[];
}

export interface PolicyImpactSummary {
  projectKey: string;
  evaluatedIssueCount: number;
  isRevisionUpdate: boolean;
  existingPageVersion?: number;
  candidatePageVersion?: number;
  newlyConflictingCount: number;
  invalidatedExceptionCount: number;
  continuingConflictCount: number;
  resolvedConflictCount: number;
  staysAlignedCount: number;
  affectedIssues: PolicyImpactIssue[];
}

const MAX_POLICY_IMPACT_ISSUES = 15;
const MAX_REASON_LENGTH = 220;
const MAX_MATCHED_TERMS = 6;

const IMPACT_PRIORITY: Record<PolicyImpactCategory, number> = {
  EXCEPTION_INVALIDATED: 0,
  NEW_CONFLICT: 1,
  CONTINUING_CONFLICT: 2,
  RESOLVED_CONFLICT: 3,
  STAYS_ALIGNED: 4,
};

function truncateReason(raw?: string): string | undefined {
  if (!raw) return undefined;
  const normalized = raw.replace(/\s+/g, ' ').trim();
  if (!normalized) return undefined;
  if (normalized.length <= MAX_REASON_LENGTH) return normalized;
  return `${normalized.slice(0, MAX_REASON_LENGTH - 1).trimEnd()}…`;
}

function collectMatchedTerms(
  forbiddenTerms: string[] | undefined,
  missingRequiredTerms: string[] | undefined,
  fallbackFindingTerms?: string[]
): string[] | undefined {
  const combined = [...(forbiddenTerms ?? []), ...(missingRequiredTerms ?? [])];
  const source = combined.length > 0 ? combined : (fallbackFindingTerms ?? []);
  const seen = new Set<string>();
  const terms: string[] = [];

  for (const rawTerm of source) {
    const trimmed = rawTerm.trim();
    const key = trimmed.toLowerCase();
    if (!trimmed || seen.has(key)) continue;
    seen.add(key);
    terms.push(trimmed);
    if (terms.length >= MAX_MATCHED_TERMS) break;
  }

  return terms.length > 0 ? terms : undefined;
}

export function evaluatePolicyImpact(input: {
  projectKey: string;
  candidate: DecisionRecord;
  existingDecision?: DecisionRecord;
  projectIssues: ProjectIssueSnapshot[];
  currentExceptionsByIssue: Map<string, ExceptionRecord[]>;
  now?: number;
}): PolicyImpactSummary {
  const boundedIssues = input.projectIssues.slice(0, MAX_POLICY_IMPACT_ISSUES);
  const affectedIssues: PolicyImpactIssue[] = [];

  let newlyConflictingCount = 0;
  let invalidatedExceptionCount = 0;
  let continuingConflictCount = 0;
  let resolvedConflictCount = 0;
  let staysAlignedCount = 0;

  for (const issue of boundedIssues) {
    const afterEval = evaluateTextAgainstDecisions({
      targetLabel: issue.key,
      text: issue.combinedEvaluationText,
      decisions: [input.candidate],
      issueKey: issue.key,
      reviewFingerprint: issue.reviewFingerprint,
      now: input.now,
    });
    const afterStatus: 'ALIGNED' | 'CONFLICT' =
      afterEval.matchedDecisions.length > 0 ? 'CONFLICT' : 'ALIGNED';

    let beforeStatus: IssueBeforeStatus = 'NOT_APPLICABLE';
    let activeExceptionId: string | undefined;

    if (input.existingDecision) {
      const beforeEval = evaluateTextAgainstDecisions({
        targetLabel: issue.key,
        text: issue.combinedEvaluationText,
        decisions: [input.existingDecision],
        exceptions: input.currentExceptionsByIssue.get(issue.key) ?? [],
        issueKey: issue.key,
        reviewFingerprint: issue.reviewFingerprint,
        now: input.now,
      });

      if (beforeEval.status === 'EXCEPTION' && beforeEval.exceptionState === 'APPROVED') {
        beforeStatus = 'EXCEPTION_APPROVED';
        activeExceptionId = beforeEval.activeExceptionIds[0];
      } else if (beforeEval.status === 'EXCEPTION' && beforeEval.exceptionState === 'PENDING') {
        beforeStatus = 'EXCEPTION_PENDING';
        activeExceptionId = beforeEval.activeExceptionIds[0];
      } else if (beforeEval.status === 'CONFLICT') {
        beforeStatus = 'CONFLICT';
      } else if (beforeEval.status === 'ALIGNED') {
        beforeStatus = 'ALIGNED';
      } else {
        beforeStatus = 'NOT_APPLICABLE';
      }
    }

    let impactType: PolicyImpactCategory;
    let invalidatedExceptionStatus: 'APPROVED' | 'PENDING' | undefined;
    let invalidatedExceptionId: string | undefined;

    if (
      (beforeStatus === 'EXCEPTION_APPROVED' || beforeStatus === 'EXCEPTION_PENDING') &&
      afterStatus === 'CONFLICT'
    ) {
      impactType = 'EXCEPTION_INVALIDATED';
      invalidatedExceptionStatus = beforeStatus === 'EXCEPTION_APPROVED' ? 'APPROVED' : 'PENDING';
      invalidatedExceptionId = activeExceptionId;
      invalidatedExceptionCount += 1;
    } else if (
      (beforeStatus === 'ALIGNED' || beforeStatus === 'NOT_APPLICABLE') &&
      afterStatus === 'CONFLICT'
    ) {
      impactType = 'NEW_CONFLICT';
      newlyConflictingCount += 1;
    } else if (beforeStatus === 'CONFLICT' && afterStatus === 'CONFLICT') {
      impactType = 'CONTINUING_CONFLICT';
      continuingConflictCount += 1;
    } else if (
      (beforeStatus === 'CONFLICT' ||
        beforeStatus === 'EXCEPTION_APPROVED' ||
        beforeStatus === 'EXCEPTION_PENDING') &&
      afterStatus === 'ALIGNED'
    ) {
      impactType = 'RESOLVED_CONFLICT';
      resolvedConflictCount += 1;
    } else {
      impactType = 'STAYS_ALIGNED';
      staysAlignedCount += 1;
    }

    const primaryAfterMatch = afterStatus === 'CONFLICT' ? afterEval.matchedDecisions[0] : undefined;
    const reason = primaryAfterMatch ? truncateReason(primaryAfterMatch.reason) : undefined;
    const matchedTerms = primaryAfterMatch
      ? collectMatchedTerms(
          primaryAfterMatch.matchedForbiddenTerms,
          primaryAfterMatch.missingRequiredTerms,
          primaryAfterMatch.findings?.flatMap((finding) => finding.terms)
        )
      : undefined;

    affectedIssues.push({
      issueKey: issue.key,
      issueSummary: issue.summary,
      beforeStatus,
      afterStatus,
      impactType,
      ...(invalidatedExceptionStatus ? { invalidatedExceptionStatus } : {}),
      ...(invalidatedExceptionId ? { invalidatedExceptionId } : {}),
      ...(reason ? { reason } : {}),
      ...(matchedTerms ? { matchedTerms } : {}),
    });
  }

  affectedIssues.sort(
    (left, right) =>
      IMPACT_PRIORITY[left.impactType] - IMPACT_PRIORITY[right.impactType] ||
      left.issueKey.localeCompare(right.issueKey)
  );

  return {
    projectKey: input.projectKey,
    evaluatedIssueCount: boundedIssues.length,
    isRevisionUpdate: Boolean(input.existingDecision),
    ...(input.existingDecision?.confluencePageVersion !== undefined
      ? { existingPageVersion: input.existingDecision.confluencePageVersion }
      : {}),
    ...(input.candidate.confluencePageVersion !== undefined
      ? { candidatePageVersion: input.candidate.confluencePageVersion }
      : {}),
    newlyConflictingCount,
    invalidatedExceptionCount,
    continuingConflictCount,
    resolvedConflictCount,
    staysAlignedCount,
    affectedIssues,
  };
}

export interface PolicyImpactResult {
  impact?: PolicyImpactSummary;
  unavailable?: boolean;
  skippedReason?: string;
}

export async function buildConfluencePolicyImpact(options: {
  projectKey: string;
  preview: ParsedDecisionDraft & {
    confluencePageId: string;
    confluencePageTitle?: string;
    confluencePageVersion?: number;
    confluenceUrl?: string;
    ownerAccountId?: string;
    existingDecisionId?: string;
    existingDecisionRevision?: string;
    existingPageVersion?: number;
    requiredControlsExceededLimit?: boolean;
  };
  existingDecision?: DecisionRecord;
  maxIssues?: number;
}): Promise<PolicyImpactResult> {
  if (
    options.existingDecision &&
    options.preview.confluencePageVersion !== undefined &&
    options.existingDecision.confluencePageVersion === options.preview.confluencePageVersion
  ) {
    return { skippedReason: 'This source version is already active.' };
  }

  if (options.preview.requiredControlsExceededLimit) {
    return {};
  }

  const normalizedPreview = applyPolicyFields(options.preview, {});
  const now = new Date().toISOString();
  const candidate: DecisionRecord = {
    id: options.existingDecision?.id ?? 'preview-candidate',
    title: normalizedPreview.title,
    constraintSummary: normalizedPreview.constraintSummary,
    keywords: normalizedPreview.keywords,
    forbiddenTerms: normalizedPreview.forbiddenTerms ?? [],
    requiredTerms: normalizedPreview.requiredTerms ?? [],
    requiredControlGroups: normalizedPreview.requiredControlGroups,
    requiredControlMode: normalizedPreview.requiredControlMode,
    domain: normalizedPreview.domain,
    severity: normalizedPreview.severity,
    status: 'ACTIVE',
    ownerAccountId: options.preview.ownerAccountId,
    confluencePageId: options.preview.confluencePageId,
    confluencePageTitle: options.preview.confluencePageTitle,
    confluenceUrl: options.preview.confluenceUrl,
    confluencePageVersion: options.preview.confluencePageVersion,
    createdAt: now,
    updatedAt: '__preview_revision__',
  };

  if (!isEvaluableDecision(candidate)) {
    return {};
  }

  const issueLimit = Math.max(1, Math.min(MAX_POLICY_IMPACT_ISSUES, options.maxIssues ?? 10));
  let projectIssues: ProjectIssueSnapshot[];
  try {
    projectIssues = await fetchRecentProjectIssues(options.projectKey, issueLimit);
  } catch (error) {
    console.warn('[policyImpactService] Unable to fetch project issues for policy impact preview:', error);
    return { unavailable: true };
  }

  const currentExceptionsByIssue = new Map<string, ExceptionRecord[]>();
  const existingDecision = options.existingDecision;
  if (existingDecision && isEvaluableDecision(existingDecision)) {
    const exceptionLookups = projectIssues
      .slice(0, MAX_POLICY_IMPACT_ISSUES)
      .map((issue) => {
        const beforeEval = evaluateTextAgainstDecisions({
          targetLabel: issue.key,
          text: issue.combinedEvaluationText,
          decisions: [existingDecision],
          issueKey: issue.key,
          reviewFingerprint: issue.reviewFingerprint,
        });
        return { issue, findings: beforeEval.matchedDecisions };
      })
      .filter((entry) => entry.findings.length > 0);

    try {
      const exceptionResults = await Promise.all(
        exceptionLookups.map(async ({ issue, findings }) => ({
          issueKey: issue.key,
          exceptions: await getCurrentExceptions(issue.key, issue.reviewFingerprint, findings),
        }))
      );
      for (const { issueKey, exceptions } of exceptionResults) {
        currentExceptionsByIssue.set(issueKey, exceptions);
      }
    } catch (error) {
      console.warn('[policyImpactService] Unable to load current exceptions for policy impact preview:', error);
      return { unavailable: true };
    }
  }

  const summary = evaluatePolicyImpact({
    projectKey: options.projectKey,
    candidate,
    existingDecision,
    projectIssues,
    currentExceptionsByIssue,
  });

  const impact =
    summary.existingPageVersion === undefined && options.preview.existingPageVersion !== undefined
      ? {
          ...summary,
          existingPageVersion: options.preview.existingPageVersion,
        }
      : summary;

  return { impact };
}
