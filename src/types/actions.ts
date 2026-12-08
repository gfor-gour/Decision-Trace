import type { DecisionDomain, DecisionRecord, DecisionSeverity } from './decision';
import type { ExceptionCoverageState, ExceptionRecord, MatchedDecision, ScanStatus } from './scan';
import type { TeamworkGraphSummary } from './graph';

export interface ForgeActionContext {
  cloudId?: string;
  accountId?: string;
  principal?: {
    accountId?: string;
  };
  installation?: { contexts: Array<{ cloudId?: string }> };
  installContext?: string;
}

export interface RegisterDecisionActionInput {
  confluencePageId?: string;
  title?: string;
  constraintSummary?: string;
  keywords?: string;
  forbiddenTerms?: string;
  requiredTerms?: string;
  requiredControlMode?: string;
  domain?: string;
  severity?: string;
}

export interface RegisterDecisionActionOutput {
  success: boolean;
  decision?: DecisionRecord;
  message: string;
}

export interface CheckDecisionConflictsActionInput {
  issueKey?: string;
  specText?: string;
  title?: string;
  context?: {
    cloudId?: string;
    jira?: {
      issueKey?: string | number;
      projectKey?: string;
      resourceType?: string;
      url?: string;
    };
  };
}

export type DriftAdvisory =
  | 'NO_POLICIES'
  | 'UNAVAILABLE'
  | 'REVIEW'
  | 'NO_DRIFT'
  | 'APPROVED_EXCEPTION';

export interface CheckDecisionConflictsActionOutput {
  success: boolean;
  target: string;
  status: ScanStatus;
  exceptionState: ExceptionCoverageState;
  advisory: DriftAdvisory;
  /** Advisory only. True when the proposal needs review or a check could not establish coverage. */
  shouldBlockPr: boolean;
  recommendedAction: string;
  evaluatedDecisionCount: number;
  conflictCount: number;
  totalFindingCount?: number;
  coverageNote?: string;
  matchedDecisions: MatchedDecision[];
  exceptions: Array<Pick<ExceptionRecord, 'id' | 'issueKey' | 'decisionId' | 'status' | 'expiresAt'>>;
  graphContext: Pick<
    TeamworkGraphSummary,
    | 'available'
    | 'source'
    | 'relatedPages'
    | 'relatedIssues'
    | 'teams'
    | 'pageOwners'
    | 'pageContributors'
    | 'escalationPathCount'
    | 'diagnosticNote'
  >;
  summary: string;
}

export interface RequestDecisionExceptionActionInput {
  issueKey: string;
  decisionId: string;
  justification: string;
}

export interface RequestDecisionExceptionActionOutput {
  success: boolean;
  exception?: ExceptionRecord;
  commentPosted?: boolean;
  message: string;
}

export interface ListActiveDecisionsActionInput {
  domain?: string;
  severity?: string;
  includeSuperseded?: boolean;
}

export interface ListActiveDecisionsActionOutput {
  success: boolean;
  totalCount: number;
  decisions: Array<{
    id: string;
    title: string;
    constraintSummary: string;
    domain: DecisionDomain;
    severity: DecisionSeverity;
    status: DecisionRecord['status'];
    keywords: string[];
    forbiddenTerms: string[];
    requiredTerms: string[];
    requiredControlGroups?: string[][];
    requiredControlMode: 'ALL' | 'ANY';
    ownerAccountId?: string;
    ownerDisplayName?: string;
    confluenceUrl?: string;
  }>;
  message: string;
}
