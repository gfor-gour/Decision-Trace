import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { evaluateTextAgainstDecisions } from '../src/services/decisionEngine.ts';
import type { DecisionRecord, ExceptionRecord, TeamworkGraphSummary } from '../src/types/index.ts';

const NOW = '2026-12-08T00:00:00.000Z';

const SAMPLE_DECISIONS: DecisionRecord[] = [
  {
    id: 'dec-pii-001',
    title: 'RFC-001: PII Encryption & Analytics Prohibition',
    constraintSummary:
      'All customer PII must be encrypted at rest with AES-256 via KMS and never logged to third-party analytics.',
    keywords: ['pii', 'customer data', 'telemetry', 'analytics', 'logging', 'email'],
    forbiddenTerms: ['mixpanel', 'third-party analytics', 'segment', 'plaintext', 'md5', 'sha1'],
    requiredTerms: ['aes-256', 'kms', 'encrypted at rest'],
    domain: 'DATA_PRIVACY',
    severity: 'HIGH',
    status: 'ACTIVE',
    ownerAccountId: 'acc-security-lead',
    ownerDisplayName: 'Priya Nair (CISO)',
    confluencePageId: '101001',
    confluencePageTitle: 'RFC-001: PII Encryption & Analytics Prohibition',
    confluenceUrl: 'https://example.atlassian.net/wiki/spaces/COMP/pages/101001',
    createdAt: NOW,
    updatedAt: NOW,
  },
  {
    id: 'dec-hipaa-002',
    title: 'RFC-002: HIPAA Patient PHI Storage & EU/US Residency',
    constraintSummary:
      'All patient PHI records must remain in HIPAA-eligible encrypted storage with a signed BAA and immutable audit logs.',
    keywords: ['phi', 'patient', 'medical record', 'hipaa', 'clinical'],
    forbiddenTerms: ['public bucket', 'unencrypted', 'datadog logs', 'google analytics'],
    requiredTerms: ['baa', 'aes-256', 'audit log'],
    domain: 'HEALTHTECH',
    severity: 'HIGH',
    status: 'ACTIVE',
    ownerAccountId: 'acc-health-arch',
    ownerDisplayName: 'Dr. Alex Chen',
    confluencePageId: '101002',
    confluenceUrl: 'https://example.atlassian.net/wiki/spaces/COMP/pages/101002',
    createdAt: NOW,
    updatedAt: NOW,
  },
  {
    id: 'dec-pci-003',
    title: 'RFC-003: PCI-DSS Cardholder Tokenization',
    constraintSummary:
      'Raw cardholder PAN and CVV data must never be persisted; payment flows must use vault tokenization and idempotency keys.',
    keywords: ['cardholder', 'pan', 'cvv', 'payment', 'checkout', 'pci-dss'],
    forbiddenTerms: ['raw pan', 'store cvv', 'plaintext card', 'unencrypted pan'],
    requiredTerms: ['tokenization', 'vault', 'idempotency'],
    domain: 'FINTECH',
    severity: 'HIGH',
    status: 'ACTIVE',
    ownerAccountId: 'acc-fin-lead',
    ownerDisplayName: 'Marcus Vance',
    confluencePageId: '101003',
    confluenceUrl: 'https://example.atlassian.net/wiki/spaces/COMP/pages/101003',
    createdAt: NOW,
    updatedAt: NOW,
  },
  {
    id: 'dec-superseded-004',
    title: 'RFC-000: Legacy SOAP Payment Gateway',
    constraintSummary: 'Legacy rule replaced by REST tokenization.',
    keywords: ['payment', 'checkout'],
    forbiddenTerms: ['rest'],
    requiredTerms: ['soap'],
    domain: 'FINTECH',
    severity: 'MEDIUM',
    status: 'SUPERSEDED',
    ownerAccountId: 'acc-fin-lead',
    createdAt: NOW,
    updatedAt: NOW,
  },
];

describe('DecisionTrace Deterministic Conflict Engine', () => {
  it('detects Tier-1 FORBIDDEN_PATTERN conflict when ticket streams PII to Mixpanel', () => {
    const result = evaluateTextAgainstDecisions({
      targetLabel: 'GFG-1',
      text: 'Add onboarding funnel analytics: stream customer PII (email + user ID) to Mixpanel for real-time cohort charts.',
      decisions: SAMPLE_DECISIONS,
    });

    assert.equal(result.status, 'CONFLICT');
    assert.equal(result.evaluatedDecisionCount, 3, 'Should ignore SUPERSEDED decisions');
    assert.equal(result.matchedDecisions.length, 1);
    const match = result.matchedDecisions[0];
    assert.ok(match);
    assert.equal(match.decisionId, 'dec-pii-001');
    assert.equal(match.matchType, 'FORBIDDEN_PATTERN');
    assert.ok(match.matchedForbiddenTerms.includes('mixpanel'));
    assert.ok(match.confidenceScore >= 90);
  });

  it('detects Tier-2 NEGATED_GUARDRAIL when ticket explicitly bypasses a required guardrail', () => {
    const result = evaluateTextAgainstDecisions({
      targetLabel: 'GFG-2',
      text: 'Fast-track clinical intake MVP: store patient PHI summaries in Postgres without AES-256 encryption for initial pilot.',
      decisions: SAMPLE_DECISIONS,
    });

    assert.equal(result.status, 'CONFLICT');
    const hipaaMatch = result.matchedDecisions.find((m) => m.decisionId === 'dec-hipaa-002');
    assert.ok(hipaaMatch);
    assert.equal(hipaaMatch.matchType, 'NEGATED_GUARDRAIL');
    assert.ok(hipaaMatch.confidenceScore >= 86);
  });

  it('detects Tier-3 MISSING_REQUIRED_GUARDRAIL when touching regulated scope with zero guardrails', () => {
    const result = evaluateTextAgainstDecisions({
      targetLabel: 'GFG-3',
      text: 'Build cardholder payment retry worker that reads PAN metadata during checkout reconciliation.',
      decisions: SAMPLE_DECISIONS,
    });

    assert.equal(result.status, 'CONFLICT');
    const pciMatch = result.matchedDecisions.find((m) => m.decisionId === 'dec-pci-003');
    assert.ok(pciMatch);
    assert.equal(pciMatch.matchType, 'MISSING_REQUIRED_GUARDRAIL');
    assert.deepEqual(pciMatch.missingRequiredTerms, ['tokenization', 'vault', 'idempotency']);
  });

  it('evaluates ALIGNED when ticket touches regulated scope AND satisfies required guardrails', () => {
    const result = evaluateTextAgainstDecisions({
      targetLabel: 'GFG-4',
      text: 'Implement PCI-DSS checkout flow using Stripe Vault tokenization and strict idempotency keys. Encrypt customer PII at rest using AES-256 via AWS KMS with zero external analytics.',
      decisions: SAMPLE_DECISIONS,
    });

    assert.equal(result.status, 'ALIGNED');
    assert.equal(result.matchedDecisions.length, 0);
  });

  it('prevents false positives from partial word collisions (panel != pan, philosophy != phi)', () => {
    const result = evaluateTextAgainstDecisions({
      targetLabel: 'GFG-5',
      text: 'Redesign dashboard control panel UI following our minimalist design philosophy and dark mode tokens.',
      decisions: SAMPLE_DECISIONS,
    });

    assert.equal(result.status, 'ALIGNED');
    assert.equal(result.matchedDecisions.length, 0);
  });

  it('transitions status deterministically to EXCEPTION when all conflicts have PENDING/APPROVED exceptions', () => {
    const exceptions: ExceptionRecord[] = [
      {
        id: 'exc-1',
        issueKey: 'GFG-1',
        decisionId: 'dec-pii-001',
        decisionTitle: 'RFC-001: PII Encryption & Analytics Prohibition',
        status: 'APPROVED',
        requestedByAccountId: 'acc-dev-1',
        justification: 'Synthetic test accounts only; approved by CISO for 14 days.',
        createdAt: NOW,
      },
    ];

    const result = evaluateTextAgainstDecisions({
      targetLabel: 'GFG-1',
      text: 'Stream customer PII to Mixpanel for temporary cohort test.',
      decisions: SAMPLE_DECISIONS,
      exceptions,
    });

    assert.equal(result.status, 'EXCEPTION');
    assert.equal(result.activeExceptionIds.length, 1);
  });

  it('keeps status CONFLICT when an exception was REJECTED', () => {
    const exceptions: ExceptionRecord[] = [
      {
        id: 'exc-2',
        issueKey: 'GFG-1',
        decisionId: 'dec-pii-001',
        decisionTitle: 'RFC-001: PII Encryption & Analytics Prohibition',
        status: 'REJECTED',
        requestedByAccountId: 'acc-dev-1',
        justification: 'Need fast launch.',
        createdAt: NOW,
      },
    ];

    const result = evaluateTextAgainstDecisions({
      targetLabel: 'GFG-1',
      text: 'Stream customer PII to Mixpanel.',
      decisions: SAMPLE_DECISIONS,
      exceptions,
    });

    assert.equal(result.status, 'CONFLICT');
    assert.equal(result.activeExceptionIds.length, 0);
  });

  it('attaches Teamwork Graph provenance and boosts confidence when RFC page is in graph context', () => {
    const graphContext: TeamworkGraphSummary = {
      available: true,
      source: 'TEAMWORK_GRAPH',
      echoOk: true,
      relatedPages: [
        {
          ari: 'ari:cloud:confluence:site-1:page/101001',
          id: '101001',
          type: 'ConfluencePage',
          title: 'RFC-001: PII Encryption & Analytics Prohibition',
          url: 'https://example.atlassian.net/wiki/spaces/COMP/pages/101001',
        },
      ],
      relatedIssues: [],
      teams: [],
      pageOwners: [{ ari: 'ari:cloud:identity::user/1', type: 'AtlassianUser', title: 'Priya Nair' }],
      queriedAt: NOW,
    };

    const result = evaluateTextAgainstDecisions({
      targetLabel: 'FIN-1',
      text: 'Log customer PII events directly to Mixpanel.',
      decisions: SAMPLE_DECISIONS,
      graphContext,
    });

    const match = result.matchedDecisions[0];
    assert.ok(match);
    assert.ok(match.graphProvenance?.includes('Teamwork Graph'));
    assert.ok(match.graphProvenance?.includes('Priya Nair'));
    assert.ok(match.confidenceScore >= 94);
  });

  it('does NOT flag remediation tickets that remove forbidden vendors and enable encryption', () => {
    const result = evaluateTextAgainstDecisions({
      targetLabel: 'FIN-6',
      text: 'Security cleanup: Remove Mixpanel tracking from customer PII onboarding and encrypt payloads with AES-256 via KMS.',
      decisions: SAMPLE_DECISIONS,
    });

    assert.equal(result.status, 'ALIGNED');
    assert.equal(result.matchedDecisions.length, 0);
  });

  it('detects post-negation bypasses like "AES-256 disabled" or "BAA not signed"', () => {
    const result = evaluateTextAgainstDecisions({
      targetLabel: 'FIN-7',
      text: 'Launch clinical patient PHI export job with AES-256 disabled and BAA not signed yet.',
      decisions: SAMPLE_DECISIONS,
    });

    assert.equal(result.status, 'CONFLICT');
    const hipaaMatch = result.matchedDecisions.find((m) => m.decisionId === 'dec-hipaa-002');
    assert.ok(hipaaMatch);
    assert.equal(hipaaMatch.matchType, 'NEGATED_GUARDRAIL');
  });

  it('does NOT falsely trigger NEGATED_GUARDRAIL on benign phrases like "no issues with AES-256"', () => {
    const result = evaluateTextAgainstDecisions({
      targetLabel: 'FIN-8',
      text: 'Load test verified no issues with AES-256 KMS encryption for customer PII records.',
      decisions: SAMPLE_DECISIONS,
    });

    assert.equal(result.status, 'ALIGNED');
    assert.equal(result.matchedDecisions.length, 0);
  });

  it('distinguishes EXCEPTION PENDING from EXCEPTION APPROVED in exceptionState', () => {
    const pendingExc: ExceptionRecord[] = [
      {
        id: 'exc-pending',
        issueKey: 'FIN-1',
        decisionId: 'dec-pii-001',
        decisionTitle: 'RFC-001',
        status: 'PENDING',
        requestedByAccountId: 'acc-dev-1',
        justification: 'Awaiting CISO signoff for synthetic test accounts.',
        createdAt: NOW,
      },
    ];

    const pendingRes = evaluateTextAgainstDecisions({
      targetLabel: 'FIN-1',
      text: 'Stream customer PII to Mixpanel.',
      decisions: SAMPLE_DECISIONS,
      exceptions: pendingExc,
    });
    assert.equal(pendingRes.status, 'EXCEPTION');
    assert.equal(pendingRes.exceptionState, 'PENDING');

    const approvedRes = evaluateTextAgainstDecisions({
      targetLabel: 'FIN-1',
      text: 'Stream customer PII to Mixpanel.',
      decisions: SAMPLE_DECISIONS,
      exceptions: [{ ...pendingExc[0]!, status: 'APPROVED' }],
    });
    assert.equal(approvedRes.status, 'EXCEPTION');
    assert.equal(approvedRes.exceptionState, 'APPROVED');
  });
});
