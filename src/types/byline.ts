import type { DecisionDomain, DecisionSeverity, RequiredControlMode } from './decision';
import type { TeamworkGraphSummary } from './graph';
import type { ExceptionCoverageState, ScanFreshness, ScanStatus } from './scan';

export type BylinePolicyState = 'ACTIVE_CURRENT' | 'SYNC_NEEDED' | 'UNTRACKED' | 'UNAVAILABLE';

export interface BylineDynamicProperties {
  title: string;
  tooltip: string;
}

export interface BylinePolicySummary {
  id: string;
  title: string;
  constraintSummary: string;
  domain: DecisionDomain;
  severity: DecisionSeverity;
  forbiddenTerms: string[];
  requiredTerms: string[];
  requiredControlGroups?: string[][];
  requiredControlMode?: RequiredControlMode;
  activePageVersion?: number;
  livePageVersion?: number;
  ownerAccountId?: string;
  ownerDisplayName?: string;
  updatedAt: string;
}

export interface BylineJiraIssueItem {
  issueKey: string;
  issueSummary: string;
  projectKey: string;
  status: ScanStatus;
  exceptionState?: ExceptionCoverageState;
  freshness: ScanFreshness;
  reason?: string;
}

export interface BylineRevisionImpactIssue {
  issueKey: string;
  issueSummary: string;
  impactType:
    | 'EXCEPTION_INVALIDATED'
    | 'NEW_CONFLICT'
    | 'CONTINUING_CONFLICT'
    | 'RESOLVED_CONFLICT'
    | 'STAYS_ALIGNED';
  invalidatedExceptionStatus?: 'APPROVED' | 'PENDING';
  reason?: string;
}

export interface BylineRevisionImpactSummary {
  evaluatedIssueCount: number;
  newlyConflictingCount: number;
  invalidatedExceptionCount: number;
  continuingConflictCount: number;
  resolvedConflictCount: number;
  staysAlignedCount: number;
  controlsExceededLimit?: boolean;
  controlsMissing?: boolean;
  affectedIssues: BylineRevisionImpactIssue[];
}

export interface ConfluenceBylineDetailsResponse {
  ok: boolean;
  state: BylinePolicyState;
  pageId?: string;
  pageTitle?: string;
  policy?: BylinePolicySummary;
  /** True when the untracked Confluence page appears to include structured RFC metadata fields. */
  hasRfcStructure?: boolean;
  evaluatedJiraIssueCount: number;
  conflictingIssueCount: number;
  pendingExceptionCount: number;
  approvedExceptionCount: number;
  staleIssueCount: number;
  jiraAccessUnavailable?: boolean;
  impactedIssues: BylineJiraIssueItem[];
  revisionImpact?: BylineRevisionImpactSummary;
  revisionImpactUnavailable?: boolean;
  graphContext: TeamworkGraphSummary;
  primaryProjectKey?: string;
  error?: string;
}
