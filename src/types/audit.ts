export type AuditEventType =
  | 'DECISION_REGISTERED'
  | 'DECISION_SUPERSEDED'
  | 'DECISION_DELETED'
  | 'SCAN_COMPLETED'
  | 'CONFLICT_DETECTED'
  | 'EXCEPTION_REQUESTED'
  | 'EXCEPTION_APPROVED'
  | 'EXCEPTION_REJECTED'
  | 'EXCEPTION_WITHDRAWN'
  | 'DECISION_ENFORCED';

export interface AuditEvent {
  id: string;
  eventType: AuditEventType;
  issueKey?: string;
  decisionId?: string;
  decisionTitle?: string;
  actorAccountId: string;
  actorDisplayName?: string;
  justification?: string;
  metadata?: Record<string, string | number | boolean>;
  timestamp: string;
}
