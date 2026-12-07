export type DecisionSeverity = 'HIGH' | 'MEDIUM' | 'LOW';

export type DecisionStatus = 'ACTIVE' | 'SUPERSEDED';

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
  domain: DecisionDomain;
  severity: DecisionSeverity;
  status: DecisionStatus;
  ownerAccountId: string;
  ownerDisplayName?: string;
  confluencePageId?: string;
  confluencePageTitle?: string;
  confluenceUrl?: string;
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
  domain: DecisionDomain;
  severity: DecisionSeverity;
  ownerAccountId: string;
  ownerDisplayName?: string;
  confluencePageId?: string;
  confluencePageTitle?: string;
  confluenceUrl?: string;
}
