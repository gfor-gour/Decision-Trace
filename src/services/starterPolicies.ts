import { createDecisionsBatch, listDecisions, supersedeDecisionsBatch } from '../storage/decisionStore';
import type { CreateDecisionInput, DecisionRecord } from '../types';
import { requirePolicyAdministrator } from './governanceAuthorization';

export type StarterPolicyDefinition = Pick<
  CreateDecisionInput,
  | 'title'
  | 'constraintSummary'
  | 'keywords'
  | 'forbiddenTerms'
  | 'requiredControlGroups'
  | 'requiredTerms'
  | 'requiredControlMode'
  | 'domain'
  | 'severity'
>;

export interface LoadStarterPoliciesResult {
  created: DecisionRecord[];
  createdCount: number;
  skippedCount: number;
  alreadyLoaded: boolean;
}

export interface ArchiveStarterPoliciesResult {
  archivedCount: number;
  alreadyEmpty: boolean;
}

export const STARTER_POLICY_DEFINITIONS: readonly StarterPolicyDefinition[] = Object.freeze([
  {
    title: 'Starter: PII Encryption & Third-Party Analytics Prohibition',
    domain: 'DATA_PRIVACY',
    severity: 'HIGH',
    constraintSummary:
      'Customer PII must use pseudonymization, AES-256 encryption at rest via KMS, and must never be sent to external event collectors or third-party analytics platforms.',
    keywords: ['pii', 'customer data', 'telemetry', 'analytics', 'logging', 'email', 'onboarding'],
    forbiddenTerms: [
      'external event collector',
      'mixpanel',
      'segment',
      'google analytics',
      'third-party analytics',
      'plaintext',
      'md5',
      'sha1',
    ],
    requiredControlGroups: [['aes-256'], ['kms'], ['encrypted at rest'], ['pseudonymization']],
    requiredTerms: ['aes-256', 'kms', 'encrypted at rest', 'pseudonymization'],
    requiredControlMode: 'ALL',
  },
  {
    title: 'Starter: HIPAA Patient PHI Storage & Audit Trail Mandate',
    domain: 'HEALTHTECH',
    severity: 'HIGH',
    constraintSummary:
      'Patient PHI and clinical medical records must be stored under an executed BAA with AES-256 encryption and immutable audit logs; public buckets and unencrypted pilot stores are prohibited.',
    keywords: ['phi', 'ephi', 'patient', 'medical record', 'hipaa', 'clinical', 'intake'],
    forbiddenTerms: ['public bucket', 'unencrypted', 'datadog logs', 'plaintext'],
    requiredControlGroups: [['baa'], ['aes-256'], ['audit log']],
    requiredTerms: ['baa', 'aes-256', 'audit log'],
    requiredControlMode: 'ALL',
  },
  {
    title: 'Starter: PCI-DSS Cardholder Tokenization & Idempotent Payments',
    domain: 'FINTECH',
    severity: 'HIGH',
    constraintSummary:
      'Raw cardholder PAN and CVV data must never be stored. Payment and checkout workflows must use vault or HSM tokenization and strict idempotency keys.',
    keywords: ['cardholder', 'pan', 'cvv', 'payment', 'checkout', 'pci-dss', 'ledger'],
    forbiddenTerms: ['raw pan', 'store cvv', 'plaintext card', 'unencrypted pan'],
    requiredControlGroups: [['tokenization'], ['vault', 'hsm'], ['idempotency']],
    requiredTerms: ['tokenization', 'vault', 'hsm', 'idempotency'],
    requiredControlMode: 'ALL',
  },
]);

const STARTER_POLICY_TITLES: ReadonlySet<string> = new Set(
  STARTER_POLICY_DEFINITIONS.map((definition) => definition.title.trim().toLowerCase())
);

export function isStarterPolicy(
  decision: Pick<DecisionRecord, 'sourceTag' | 'title' | 'confluencePageId'>
): boolean {
  if (decision.confluencePageId) return false;
  if (decision.sourceTag === 'STARTER_PACK') return true;
  return STARTER_POLICY_TITLES.has(decision.title.trim().toLowerCase());
}

export async function loadStarterPolicies(): Promise<LoadStarterPoliciesResult> {
  const actor = await requirePolicyAdministrator();
  const inputs: CreateDecisionInput[] = STARTER_POLICY_DEFINITIONS.map((definition) => ({
    ...definition,
    sourceTag: 'STARTER_PACK',
    keywords: [...definition.keywords],
    forbiddenTerms: definition.forbiddenTerms ? [...definition.forbiddenTerms] : [],
    requiredTerms: definition.requiredTerms ? [...definition.requiredTerms] : [],
    requiredControlGroups: definition.requiredControlGroups?.map((group) => [...group]),
    ownerAccountId: actor.accountId,
    ownerDisplayName: actor.displayName,
    registeredByAccountId: actor.accountId,
  }));

  const { created, skippedCount } = await createDecisionsBatch(inputs, {
    actorAccountId: actor.accountId,
    actorDisplayName: actor.displayName,
    metadata: { source: 'STARTER_PACK' },
  });

  return {
    created,
    createdCount: created.length,
    skippedCount,
    alreadyLoaded: created.length === 0 && skippedCount === STARTER_POLICY_DEFINITIONS.length,
  };
}

export async function archiveStarterPolicies(): Promise<ArchiveStarterPoliciesResult> {
  const actor = await requirePolicyAdministrator();
  const activeDecisions = await listDecisions(false);
  const starterPolicies = activeDecisions.filter((decision) => isStarterPolicy(decision));

  if (starterPolicies.length === 0) {
    return { archivedCount: 0, alreadyEmpty: true };
  }

  const { superseded } = await supersedeDecisionsBatch(starterPolicies, {
    actorAccountId: actor.accountId,
    actorDisplayName: actor.displayName,
    metadata: { source: 'STARTER_PACK' },
  });

  return {
    archivedCount: superseded.length,
    alreadyEmpty: superseded.length === 0,
  };
}
