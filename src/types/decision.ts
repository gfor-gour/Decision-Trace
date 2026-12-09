export type DecisionSeverity = 'HIGH' | 'MEDIUM' | 'LOW';

export type DecisionStatus = 'ACTIVE' | 'SUPERSEDED';
export type RequiredControlMode = 'ALL' | 'ANY';
export type DecisionSourceTag = 'STARTER_PACK';

export type DecisionDomain =
  | 'SECURITY'
  | 'COMPLIANCE'
  | 'DATA_PRIVACY'
  | 'ARCHITECTURE'
  | 'INFRASTRUCTURE'
  | 'FINTECH'
  | 'HEALTHTECH'
  | 'GENERAL';

export interface DecisionRecord {
  id: string;
  title: string;
  constraintSummary: string;
  /** Topic keywords that indicate a ticket falls within this decision's governance scope. */
  keywords: string[];
  /** Explicit patterns/phrases that directly violate this decision. */
  forbiddenTerms: string[];
  /** Guardrail terms expected when a ticket touches this decision's topic scope. */
  requiredTerms: string[];
  /** Conjunctive normal form control groups: every inner group is an OR-list of acceptable alternatives and all groups must be satisfied. */
  requiredControlGroups?: string[][];
  requiredControlMode?: RequiredControlMode;
  domain: DecisionDomain;
  severity: DecisionSeverity;
  status: DecisionStatus;
  sourceTag?: DecisionSourceTag;
  ownerAccountId?: string;
  ownerDisplayName?: string;
  registeredByAccountId?: string;
  confluencePageId?: string;
  confluencePageTitle?: string;
  confluenceUrl?: string;
  confluencePageVersion?: number;
  replacesDecisionId?: string;
  supersededByDecisionId?: string;
  createdAt: string;
  updatedAt: string;
}

export interface CreateDecisionInput {
  title: string;
  constraintSummary: string;
  keywords: string[];
  forbiddenTerms?: string[];
  requiredTerms?: string[];
  requiredControlGroups?: string[][];
  requiredControlMode?: RequiredControlMode;
  domain: DecisionDomain;
  severity: DecisionSeverity;
  sourceTag?: DecisionSourceTag;
  ownerAccountId?: string;
  ownerDisplayName?: string;
  registeredByAccountId?: string;
  confluencePageId?: string;
  confluencePageTitle?: string;
  confluenceUrl?: string;
  confluencePageVersion?: number;
}
