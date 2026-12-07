import type { DecisionDomain, DecisionSeverity } from './decision';
import type { TeamworkGraphSummary } from './graph';

export type ScanStatus = 'ALIGNED' | 'CONFLICT' | 'EXCEPTION' | 'UNSCANNED';

export type ConflictMatchType =
  | 'FORBIDDEN_PATTERN'
  | 'NEGATED_GUARDRAIL'
  | 'MISSING_REQUIRED_GUARDRAIL';

export interface MatchedDecision {
  decisionId: string;
  decisionTitle: string;
  domain: DecisionDomain;
  severity: DecisionSeverity;
  matchType: ConflictMatchType;
  confidenceScore: number;
  matchedTopicTerms: string[];
  matchedForbiddenTerms: string[];
  missingRequiredTerms: string[];
  reason: string;
  confluenceUrl?: string;
  confluencePageId?: string;
  ownerAccountId: string;
  ownerDisplayName?: string;
  graphProvenance?: string;
}

export type ExceptionStatus = 'PENDING' | 'APPROVED' | 'REJECTED';

export interface ExceptionRecord {
  id: string;
  issueKey: string;
  decisionId: string;
  decisionTitle: string;
  status: ExceptionStatus;
  requestedByAccountId: string;
  requestedByDisplayName?: string;
  justification: string;
  createdAt: string;
  resolvedAt?: string;
  resolvedByAccountId?: string;
  selfApproved?: boolean;
}

export type ScanTriggerSource = 'TRIGGER' | 'USER_PANEL' | 'ROVO_AGENT' | 'MCP_CLIENT';

export type ExceptionCoverageState = 'NONE' | 'PENDING' | 'APPROVED';

export interface ScanResult {
  issueKey: string;
  issueSummary?: string;
  status: ScanStatus;
  exceptionState?: ExceptionCoverageState;
  matchedDecisions: MatchedDecision[];
  activeExceptionIds: string[];
  exceptions: ExceptionRecord[];
  graphContext: TeamworkGraphSummary;
  evaluatedDecisionCount: number;
  scannedAt: string;
  triggeredBy: ScanTriggerSource;
}
