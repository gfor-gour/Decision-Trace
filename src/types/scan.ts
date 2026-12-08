import type { DecisionDomain, DecisionSeverity } from './decision';
import type { TeamworkGraphSummary } from './graph';

export type ScanStatus = 'ALIGNED' | 'CONFLICT' | 'EXCEPTION' | 'NO_POLICIES' | 'UNSCANNED';

export type ConflictMatchType =
  | 'FORBIDDEN_PATTERN'
  | 'NEGATED_GUARDRAIL'
  | 'MISSING_REQUIRED_GUARDRAIL';

export interface ConflictFinding {
  matchType: ConflictMatchType;
  terms: string[];
  evidence: string[];
  reason: string;
}

export interface MatchedDecisionRef {
  decisionId: string;
  decisionRevision?: string;
}

export interface MatchedDecision {
  decisionId: string;
  decisionRevision?: string;
  decisionTitle: string;
  domain: DecisionDomain;
  severity: DecisionSeverity;
  matchType: ConflictMatchType;
  confidenceScore: number;
  matchedTopicTerms: string[];
  matchedForbiddenTerms: string[];
  missingRequiredTerms: string[];
  reason: string;
  findings?: ConflictFinding[];
  confluenceUrl?: string;
  confluencePageId?: string;
  ownerAccountId?: string;
  ownerDisplayName?: string;
  ownerTeamNames?: string[];
  contributorNames?: string[];
  graphProvenance?: string;
}

export type ExceptionStatus = 'PENDING' | 'APPROVED' | 'REJECTED' | 'WITHDRAWN';

export interface ExceptionRecord {
  id: string;
  issueKey: string;
  decisionId: string;
  decisionTitle: string;
  decisionRevision?: string;
  reviewFingerprint?: string;
  expiresAt?: string;
  status: ExceptionStatus;
  requestedByAccountId: string;
  requestedByDisplayName?: string;
  justification: string;
  createdAt: string;
  resolvedAt?: string;
  resolvedByAccountId?: string;
  resolvedByDisplayName?: string;
  selfApproved?: boolean;
}

export type ScanTriggerSource = 'TRIGGER' | 'USER_PANEL' | 'ROVO_AGENT' | 'MCP_CLIENT';

export type ExceptionCoverageState = 'NONE' | 'PENDING' | 'APPROVED';

export type ScanFreshness = 'CURRENT' | 'STALE_POLICY' | 'STALE_ISSUE' | 'UNSCANNED';

export interface ScanResult {
  issueKey: string;
  issueId?: string;
  issueUpdatedAt?: string;
  registryVersion?: string;
  evaluatorVersion?: string;
  reviewFingerprint?: string;
  issueSummary?: string;
  status: ScanStatus;
  exceptionState?: ExceptionCoverageState;
  matchedDecisions: MatchedDecision[];
  allMatchedDecisionRefs?: MatchedDecisionRef[];
  totalFindingCount?: number;
  findingsTruncated?: boolean;
  freshness?: ScanFreshness;
  staleReason?: string;
  coverageNote?: string;
  activeExceptionIds: string[];
  exceptions: ExceptionRecord[];
  graphContext: TeamworkGraphSummary;
  evaluatedDecisionCount: number;
  scannedAt: string;
  triggeredBy: ScanTriggerSource;
}
