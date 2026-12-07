import type { DecisionDomain, DecisionRecord, DecisionSeverity } from './decision';
import type { ExceptionCoverageState, ExceptionRecord, MatchedDecision, ScanStatus } from './scan';
import type { TeamworkGraphSummary } from './graph';

export interface ForgeActionContext {
  cloudId?: string;
  accountId?: string;
  principal?: {
    accountId?: string;
  };
  installContext?: string;
}

export interface RegisterDecisionActionInput {
  confluencePageId?: string;
  title?: string;
  constraintSummary?: string;
  keywords?: string;
  forbiddenTerms?: string;
  requiredTerms?: string;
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
}

export interface CheckDecisionConflictsActionOutput {
  success: boolean;
  target: string;
  status: ScanStatus;
  exceptionState: ExceptionCoverageState;
  shouldBlockPr: boolean;
  recommendedAction: string;
  evaluatedDecisionCount: number;
  conflictCount: number;
  matchedDecisions: MatchedDecision[];
  exceptions: ExceptionRecord[];
  graphContext: Pick<
    TeamworkGraphSummary,
    'available' | 'source' | 'relatedPages' | 'relatedIssues' | 'teams' | 'pageOwners' | 'diagnosticNote'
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
    ownerAccountId: string;
    ownerDisplayName?: string;
    confluenceUrl?: string;
  }>;
  message: string;
}
