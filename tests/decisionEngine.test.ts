import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluateTextAgainstDecisions,
  sanitizeDraftForEvaluation,
} from '../src/services/decisionEngine.ts';
import type { DecisionRecord, ExceptionRecord, TeamworkGraphSummary } from '../src/types/index.ts';

const NOW = '2026-12-08T00:00:00.000Z';
const EXPIRES_AT = '2026-12-22T00:00:00.000Z';
const REVIEW_FINGERPRINT = 'reviewed-issue-content';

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
      text: 'Implement PCI-DSS checkout using Stripe Vault tokenization and idempotency keys. Customer PII is encrypted at rest using AES-256 via AWS KMS with zero external analytics.',
      decisions: SAMPLE_DECISIONS,
    });

    assert.equal(result.status, 'ALIGNED');
    assert.equal(result.matchedDecisions.length, 0);
  });

  it('reports partial coverage as a finding for each missing required control', () => {
    const result = evaluateTextAgainstDecisions({
      targetLabel: 'FIN-4',
      text: 'Implement PCI-DSS checkout using tokenization.',
      decisions: SAMPLE_DECISIONS,
    });

    assert.equal(result.status, 'CONFLICT');
    assert.deepEqual(result.matchedDecisions[0]?.findings?.map(({ matchType, terms }) => ({ matchType, terms })), [
      { matchType: 'MISSING_REQUIRED_GUARDRAIL', terms: ['vault', 'idempotency'] },
    ]);
  });

  it('distinguishes an empty registry and blank work from no drift', () => {
    const input = {
      targetLabel: 'FIN-4',
      text: 'Implement PCI-DSS checkout.',
      decisions: SAMPLE_DECISIONS.filter((decision) => decision.status === 'SUPERSEDED'),
    };
    const emptyRegistry = evaluateTextAgainstDecisions(input);
    assert.equal(emptyRegistry.status, 'NO_POLICIES');
    assert.equal(emptyRegistry.evaluatedDecisionCount, 0);
    assert.equal(evaluateTextAgainstDecisions({
      ...input,
      text: '  ',
      decisions: SAMPLE_DECISIONS,
    }).status, 'UNSCANNED');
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
        decisionRevision: NOW,
        reviewFingerprint: REVIEW_FINGERPRINT,
        expiresAt: EXPIRES_AT,
        resolvedByAccountId: 'acc-security-lead',
      },
    ];

    const result = evaluateTextAgainstDecisions({
      targetLabel: 'GFG-1',
      text: 'Stream customer PII to Mixpanel for temporary cohort test.',
      decisions: SAMPLE_DECISIONS,
      exceptions,
      issueKey: 'GFG-1',
      reviewFingerprint: REVIEW_FINGERPRINT,
      now: Date.parse(NOW),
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
        decisionRevision: NOW,
        reviewFingerprint: REVIEW_FINGERPRINT,
      },
    ];

    const result = evaluateTextAgainstDecisions({
      targetLabel: 'GFG-1',
      text: 'Stream customer PII to Mixpanel.',
      decisions: SAMPLE_DECISIONS,
      exceptions,
      issueKey: 'GFG-1',
      reviewFingerprint: REVIEW_FINGERPRINT,
      now: Date.parse(NOW),
    });

    assert.equal(result.status, 'CONFLICT');
    assert.equal(result.activeExceptionIds.length, 0);
  });

  it('keeps the policy verdict independent of the viewer’s Teamwork Graph context', () => {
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

    const input = {
      targetLabel: 'FIN-1',
      text: 'Log customer PII events directly to Mixpanel.',
      decisions: SAMPLE_DECISIONS,
    };

    assert.deepEqual(
      evaluateTextAgainstDecisions({ ...input, graphContext }),
      evaluateTextAgainstDecisions(input)
    );
  });

  it('does NOT flag remediation tickets that remove forbidden vendors and enable encryption', () => {
    const result = evaluateTextAgainstDecisions({
      targetLabel: 'FIN-6',
      text: 'Security cleanup: Remove Mixpanel tracking from customer PII onboarding. Keep records encrypted at rest with AES-256 via KMS.',
      decisions: SAMPLE_DECISIONS,
    });

    assert.equal(result.status, 'ALIGNED');
    assert.equal(result.matchedDecisions.length, 0);
  });

  it('keeps findings for a prohibited term that also appears in remediation text', () => {
    const result = evaluateTextAgainstDecisions({
      targetLabel: 'FIN-6',
      text: 'Remove Mixpanel from sign-in. Send onboarding PII to Mixpanel.',
      decisions: SAMPLE_DECISIONS,
    });
    const finding = result.matchedDecisions[0]?.findings?.[0];

    assert.equal(finding?.matchType, 'FORBIDDEN_PATTERN');
    assert.deepEqual(finding.evidence, ['Mixpanel']);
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
      text: 'Load test verified no issues with AES-256 and KMS. Customer PII records are encrypted at rest.',
      decisions: SAMPLE_DECISIONS,
    });

    assert.equal(result.status, 'ALIGNED');
    assert.equal(result.matchedDecisions.length, 0);
  });

  it('distinguishes EXCEPTION PENDING from EXCEPTION APPROVED in exceptionState', () => {
    const pending: ExceptionRecord = {
      id: 'exc-pending',
      issueKey: 'FIN-1',
      decisionId: 'dec-pii-001',
      decisionTitle: 'RFC-001',
      status: 'PENDING',
      requestedByAccountId: 'acc-dev-1',
      justification: 'Awaiting CISO signoff for synthetic test accounts.',
      createdAt: NOW,
      decisionRevision: NOW,
      reviewFingerprint: REVIEW_FINGERPRINT,
      expiresAt: EXPIRES_AT,
    };
    const input = {
      targetLabel: 'FIN-1',
      text: 'Stream customer PII to Mixpanel.',
      decisions: SAMPLE_DECISIONS,
      issueKey: 'FIN-1',
      reviewFingerprint: REVIEW_FINGERPRINT,
      now: Date.parse(NOW),
    };
    const pendingRes = evaluateTextAgainstDecisions({ ...input, exceptions: [pending] });
    assert.equal(pendingRes.status, 'EXCEPTION');
    assert.equal(pendingRes.exceptionState, 'PENDING');
    const expiredPending = evaluateTextAgainstDecisions({
      ...input,
      now: Date.parse(EXPIRES_AT),
      exceptions: [pending],
    });
    assert.equal(expiredPending.status, 'CONFLICT');
    assert.deepEqual(expiredPending.activeExceptionIds, []);

    const approvedRes = evaluateTextAgainstDecisions({
      ...input,
      exceptions: [{ ...pending, status: 'APPROVED', resolvedByAccountId: 'acc-security-lead' }],
    });
    assert.equal(approvedRes.status, 'EXCEPTION');
    assert.equal(approvedRes.exceptionState, 'APPROVED');
  });

  it('requires a new review for changed work, changed policy, expired or legacy approvals, and self-approval', () => {
    const approved: ExceptionRecord = {
      id: 'exc-approved',
      issueKey: 'FIN-1',
      decisionId: 'dec-pii-001',
      decisionTitle: 'RFC-001',
      status: 'APPROVED',
      requestedByAccountId: 'acc-dev-1',
      resolvedByAccountId: 'acc-security-lead',
      justification: 'One-time approval using synthetic accounts.',
      decisionRevision: NOW,
      reviewFingerprint: REVIEW_FINGERPRINT,
      createdAt: NOW,
      expiresAt: EXPIRES_AT,
    };
    const input = {
      targetLabel: 'FIN-1',
      issueKey: 'FIN-1',
      text: 'Stream customer PII to Mixpanel.',
      decisions: SAMPLE_DECISIONS,
      reviewFingerprint: REVIEW_FINGERPRINT,
      now: Date.parse(NOW),
      exceptions: [approved],
    };
    const invalidScopes = [
      { ...input, issueKey: 'FIN-2' },
      { ...input, reviewFingerprint: 'different-content' },
      { ...input, reviewFingerprint: undefined },
      { ...input, now: Date.parse(EXPIRES_AT) },
      { ...input, exceptions: [{ ...approved, decisionRevision: 'different-revision' }] },
      { ...input, exceptions: [{ ...approved, reviewFingerprint: undefined }] },
      { ...input, exceptions: [{ ...approved, resolvedByAccountId: approved.requestedByAccountId }] },
    ];

    for (const candidate of invalidScopes) {
      const result = evaluateTextAgainstDecisions(candidate);
      assert.equal(result.status, 'CONFLICT');
      assert.deepEqual(result.activeExceptionIds, []);
    }
  });

  it('flags contraction and negative-verb bypasses as NEGATED_GUARDRAIL instead of satisfied', () => {
    const piiResult = evaluateTextAgainstDecisions({
      targetLabel: 'FIN-9',
      text: "Customer PII sync: We won't use AES-256 and we will not enable KMS for the beta, though records stay encrypted at rest.",
      decisions: SAMPLE_DECISIONS,
    });
    assert.equal(piiResult.status, 'CONFLICT');
    const piiMatch = piiResult.matchedDecisions.find((m) => m.decisionId === 'dec-pii-001');
    assert.ok(piiMatch);
    assert.equal(piiMatch.matchType, 'NEGATED_GUARDRAIL');
    assert.deepEqual(piiMatch.findings?.[0]?.terms, ['aes-256', 'kms']);
    assert.deepEqual(piiMatch.missingRequiredTerms, []);

    const hipaaResult = evaluateTextAgainstDecisions({
      targetLabel: 'FIN-10',
      text: "Clinical patient PHI intake: we don't sign BAA for dev environments, while AES-256 and audit log are enabled.",
      decisions: SAMPLE_DECISIONS,
    });
    assert.equal(hipaaResult.status, 'CONFLICT');
    const hipaaMatch = hipaaResult.matchedDecisions.find((m) => m.decisionId === 'dec-hipaa-002');
    assert.ok(hipaaMatch);
    assert.equal(hipaaMatch.matchType, 'NEGATED_GUARDRAIL');
    assert.deepEqual(hipaaMatch.findings?.[0]?.terms, ['baa']);
    assert.deepEqual(hipaaMatch.missingRequiredTerms, []);
  });

  it('does NOT falsely flag past-tense remediation tickets such as "Replaced Mixpanel ... and enabled KMS"', () => {
    const result = evaluateTextAgainstDecisions({
      targetLabel: 'FIN-11',
      text: 'Customer PII telemetry cleanup: Replaced Mixpanel with internal Snowplow, stopped using Segment, and enabled KMS with AES-256 encrypted at rest.',
      decisions: SAMPLE_DECISIONS,
    });

    assert.equal(result.status, 'ALIGNED');
    assert.equal(result.matchedDecisions.length, 0);
  });

  it('skips ambiguous generic forbidden terms (segment, plaintext) out of scope but flags them when topic keywords match', () => {
    const outOfScope = evaluateTextAgainstDecisions({
      targetLabel: 'FIN-12',
      text: 'Update SVG path segment rendering and export plaintext markdown summary for release notes.',
      decisions: SAMPLE_DECISIONS,
    });
    assert.equal(outOfScope.status, 'ALIGNED');
    assert.equal(outOfScope.matchedDecisions.length, 0);

    const inScope = evaluateTextAgainstDecisions({
      targetLabel: 'FIN-13',
      text: 'Send customer PII email events to Segment in plaintext during onboarding.',
      decisions: SAMPLE_DECISIONS,
    });
    assert.equal(inScope.status, 'CONFLICT');
    const match = inScope.matchedDecisions.find((m) => m.decisionId === 'dec-pii-001');
    assert.ok(match);
    assert.ok(match.matchedForbiddenTerms.includes('segment'));
    assert.ok(match.matchedForbiddenTerms.includes('plaintext'));
  });

  it('fires NEGATED_GUARDRAIL in ANY mode on explicit bypass even when !touchesScope', () => {
    const residencyPolicy: DecisionRecord = {
      id: 'dec-residency-any',
      title: 'EU Data Residency Alternatives',
      constraintSummary: 'Regional backups must reside in eu-central-1 or eu-west-1.',
      keywords: ['storage', 'backup'],
      forbiddenTerms: [],
      requiredTerms: ['eu-central-1', 'eu-west-1'],
      requiredControlMode: 'ANY',
      domain: 'DATA_PRIVACY',
      severity: 'HIGH',
      status: 'ACTIVE',
      createdAt: NOW,
      updatedAt: NOW,
    };

    const bypassed = evaluateTextAgainstDecisions({
      targetLabel: 'FIN-14',
      text: 'Deploy regional storage bucket while skipping eu-central-1 residency.',
      decisions: [residencyPolicy],
    });
    assert.equal(bypassed.status, 'CONFLICT');
    const match = bypassed.matchedDecisions[0];
    assert.ok(match);
    assert.equal(match.matchType, 'NEGATED_GUARDRAIL');
    assert.deepEqual(match.matchedTopicTerms, ['storage']);
    assert.deepEqual(match.missingRequiredTerms, []);
    assert.deepEqual(match.findings?.[0]?.terms, ['eu-central-1']);

    const alternativeProvided = evaluateTextAgainstDecisions({
      targetLabel: 'FIN-15',
      text: 'Deploy regional storage bucket in eu-west-1 instead of eu-central-1.',
      decisions: [residencyPolicy],
    });
    assert.equal(alternativeProvided.status, 'ALIGNED');
    assert.equal(alternativeProvided.matchedDecisions.length, 0);
  });

  it('includes reasons for ALL finding types in MatchedDecision.reason when multiple findings fire', () => {
    const result = evaluateTextAgainstDecisions({
      targetLabel: 'FIN-16',
      text: 'Stream customer PII onboarding analytics to Mixpanel.',
      decisions: SAMPLE_DECISIONS,
    });
    assert.equal(result.status, 'CONFLICT');
    const match = result.matchedDecisions.find((m) => m.decisionId === 'dec-pii-001');
    assert.ok(match);
    assert.deepEqual(
      match.findings?.map((f) => f.matchType),
      ['FORBIDDEN_PATTERN', 'MISSING_REQUIRED_GUARDRAIL']
    );
    assert.ok(match.reason.includes('Detected prohibited terms: mixpanel.'));
    assert.ok(match.reason.includes('The work does not describe required controls: aes-256, kms, encrypted at rest.'));
    assert.ok(match.reason.includes('Policy: '));
  });

  it('returns status immediately to CONFLICT when an exception is WITHDRAWN', () => {
    const withdrawn: ExceptionRecord = {
      id: 'exc-withdrawn',
      issueKey: 'GFG-1',
      decisionId: 'dec-pii-001',
      decisionTitle: 'RFC-001: PII Encryption & Analytics Prohibition',
      status: 'WITHDRAWN',
      requestedByAccountId: 'acc-dev-1',
      resolvedByAccountId: 'acc-dev-1',
      resolvedAt: NOW,
      justification: 'Withdrawn after removing Mixpanel from scope.',
      createdAt: NOW,
      decisionRevision: NOW,
      reviewFingerprint: REVIEW_FINGERPRINT,
      expiresAt: EXPIRES_AT,
    };

    const result = evaluateTextAgainstDecisions({
      targetLabel: 'GFG-1',
      text: 'Stream customer PII to Mixpanel.',
      decisions: SAMPLE_DECISIONS,
      exceptions: [withdrawn],
      issueKey: 'GFG-1',
      reviewFingerprint: REVIEW_FINGERPRINT,
      now: Date.parse(NOW),
    });

    assert.equal(result.status, 'CONFLICT');
    assert.equal(result.exceptionState, 'NONE');
    assert.deepEqual(result.activeExceptionIds, []);
  });

  it('enforces mixed AND/OR requiredControlGroups (KMS AND (eu-central-1 OR eu-west-1)) without false greens', () => {
    const groupedPolicy: DecisionRecord = {
      id: 'dec-kms-eu-residency',
      title: 'RFC-106: KMS & EU Residency',
      constraintSummary: 'Services handling GDPR customer data must use KMS and store data in eu-central-1 or eu-west-1.',
      keywords: ['gdpr', 'customer data'],
      forbiddenTerms: [],
      requiredTerms: ['kms', 'eu-central-1', 'eu-west-1'],
      requiredControlGroups: [['kms'], ['eu-central-1', 'eu-west-1']],
      requiredControlMode: 'ALL',
      domain: 'DATA_PRIVACY',
      severity: 'HIGH',
      status: 'ACTIVE',
      createdAt: NOW,
      updatedAt: NOW,
    };

    const missingKms = evaluateTextAgainstDecisions({
      targetLabel: 'FIN-17',
      text: 'Store GDPR customer data in eu-west-1 buckets for regional analytics.',
      decisions: [groupedPolicy],
    });
    assert.equal(missingKms.status, 'CONFLICT');
    const missingKmsMatch = missingKms.matchedDecisions[0];
    assert.ok(missingKmsMatch);
    assert.equal(missingKmsMatch.matchType, 'MISSING_REQUIRED_GUARDRAIL');
    assert.ok(missingKmsMatch.missingRequiredTerms.includes('kms'));
    assert.deepEqual(missingKmsMatch.missingRequiredTerms, ['kms']);

    const missingRegion = evaluateTextAgainstDecisions({
      targetLabel: 'FIN-18',
      text: 'Store GDPR customer data encrypted using KMS managed keys.',
      decisions: [groupedPolicy],
    });
    assert.equal(missingRegion.status, 'CONFLICT');
    const missingRegionMatch = missingRegion.matchedDecisions[0];
    assert.ok(missingRegionMatch);
    assert.equal(missingRegionMatch.matchType, 'MISSING_REQUIRED_GUARDRAIL');
    assert.ok(missingRegionMatch.reason.includes('eu-central-1'));
    assert.ok(missingRegionMatch.reason.includes('eu-west-1'));

    const alignedWest = evaluateTextAgainstDecisions({
      targetLabel: 'FIN-19',
      text: 'Store GDPR customer data encrypted with KMS in eu-west-1.',
      decisions: [groupedPolicy],
    });
    assert.equal(alignedWest.status, 'ALIGNED');
    assert.equal(alignedWest.matchedDecisions.length, 0);

    const alignedCentral = evaluateTextAgainstDecisions({
      targetLabel: 'FIN-20',
      text: 'Store GDPR customer data encrypted with KMS in eu-central-1.',
      decisions: [groupedPolicy],
    });
    assert.equal(alignedCentral.status, 'ALIGNED');
    assert.equal(alignedCentral.matchedDecisions.length, 0);
  });

  it('uses scopeContextText only for topic scope matching and never to satisfy required controls', () => {
    const piiEncryptionPolicy: DecisionRecord = {
      id: 'dec-pii-scope-iso',
      title: 'RFC-109: PII KMS Encryption',
      constraintSummary: 'Customer PII must be encrypted with AES-256 and KMS.',
      keywords: ['customer pii', 'pii'],
      forbiddenTerms: [],
      requiredTerms: ['aes-256', 'kms'],
      requiredControlMode: 'ALL',
      domain: 'DATA_PRIVACY',
      severity: 'HIGH',
      status: 'ACTIVE',
      createdAt: NOW,
      updatedAt: NOW,
    };

    const result = evaluateTextAgainstDecisions({
      targetLabel: 'FIN-21',
      scopeContextText: 'Existing Jira ticket: processes customer PII encrypted using KMS keys.',
      text: 'Proposed draft: serialize payloads with AES-256 before writing to storage.',
      decisions: [piiEncryptionPolicy],
    });

    assert.equal(result.status, 'CONFLICT');
    const match = result.matchedDecisions[0];
    assert.ok(match);
    assert.equal(match.matchType, 'MISSING_REQUIRED_GUARDRAIL');
    assert.ok(match.matchedTopicTerms.includes('customer pii'));
    assert.deepEqual(match.missingRequiredTerms, ['kms']);
  });

  it('sanitizes unified git diffs by dropping removed lines while preserving normal markdown bullets', () => {
    const unifiedDiff = [
      'diff --git a/src/crypto.ts b/src/crypto.ts',
      'index 1111111..2222222 100644',
      '--- a/src/crypto.ts',
      '+++ b/src/crypto.ts',
      '@@ -1,2 +1,2 @@',
      '- use kms',
      '+ use plaintext',
    ].join('\n');

    const sanitizedDiff = sanitizeDraftForEvaluation(unifiedDiff);
    assert.ok(!sanitizedDiff.includes('kms'));
    assert.ok(sanitizedDiff.includes('use plaintext'));

    const diffEvaluation = evaluateTextAgainstDecisions({
      targetLabel: 'PR-101',
      scopeContextText: 'Handles customer PII storage.',
      text: sanitizedDiff,
      decisions: SAMPLE_DECISIONS,
    });
    assert.equal(diffEvaluation.status, 'CONFLICT');
    const piiMatch = diffEvaluation.matchedDecisions.find((m) => m.decisionId === 'dec-pii-001');
    assert.ok(piiMatch);
    assert.ok(piiMatch.matchedForbiddenTerms.includes('plaintext'));
    assert.ok(piiMatch.missingRequiredTerms.includes('kms'));

    const markdownBullet = '- Encrypt customer PII with aes-256 and kms';
    assert.equal(sanitizeDraftForEvaluation(markdownBullet), markdownBullet);
  });

  it('detects coordinated negation across ANY alternatives while allowing explicit alternative adoption', () => {
    const anyPolicy: DecisionRecord = {
      id: 'dec-payment-kms-or-mfa',
      title: 'RFC-115: Payment KMS or MFA Guardrail',
      constraintSummary: 'Payment flows must use KMS or MFA.',
      keywords: ['payment'],
      forbiddenTerms: [],
      requiredTerms: ['kms', 'mfa'],
      requiredControlMode: 'ANY',
      domain: 'FINTECH',
      severity: 'HIGH',
      status: 'ACTIVE',
      createdAt: NOW,
      updatedAt: NOW,
    };

    const bothNegated = evaluateTextAgainstDecisions({
      targetLabel: 'FIN-22',
      text: 'Payment will not use KMS or MFA.',
      decisions: [anyPolicy],
    });
    assert.equal(bothNegated.status, 'CONFLICT');
    const match = bothNegated.matchedDecisions[0];
    assert.ok(match);
    assert.equal(match.matchType, 'NEGATED_GUARDRAIL');
    assert.deepEqual(match.findings?.[0]?.terms, ['kms', 'mfa']);

    const alternativeAdopted = evaluateTextAgainstDecisions({
      targetLabel: 'FIN-23',
      text: 'Payment will not use KMS, and will use MFA.',
      decisions: [anyPolicy],
    });
    assert.equal(alternativeAdopted.status, 'ALIGNED');
    assert.equal(alternativeAdopted.matchedDecisions.length, 0);
  });

  it('strips unified diff file/hunk metadata and removed lines while preserving trailing markdown bullets', () => {
    const patchWithTrailingMarkdown =
      'diff --git a/kms.tf b/kms.tf\n--- a/kms.tf\n+++ b/kms.tf\n@@ -1,2 +1,1 @@ func kms()\n-use kms\n keep pii\n\n- Use Mixpanel';

    const sanitized = sanitizeDraftForEvaluation(patchWithTrailingMarkdown);
    assert.ok(!/\bkms\b/i.test(sanitized), 'Diff headers, hunk label, and removed lines must not satisfy kms');
    assert.ok(sanitized.includes('keep pii'));
    assert.ok(sanitized.includes('- Use Mixpanel'), 'Trailing markdown bullet must be preserved');

    const result = evaluateTextAgainstDecisions({
      targetLabel: 'PR-102',
      text: sanitized,
      decisions: SAMPLE_DECISIONS,
    });
    assert.equal(result.status, 'CONFLICT');
    const piiMatch = result.matchedDecisions.find((m) => m.decisionId === 'dec-pii-001');
    assert.ok(piiMatch);
    assert.ok(piiMatch.matchedForbiddenTerms.includes('mixpanel'));
    assert.ok(piiMatch.missingRequiredTerms.includes('kms'));
    assert.deepEqual(
      piiMatch.findings?.map((f) => f.matchType),
      ['FORBIDDEN_PATTERN', 'MISSING_REQUIRED_GUARDRAIL']
    );
  });

  it('suppresses coordinated avoidance and remediation lists without allowing positive adoption or cancelled remediation', () => {
    const avoided = evaluateTextAgainstDecisions({
      targetLabel: 'FIN-24',
      text: 'Record customer onboarding PII events encrypted at rest with AES-256 and KMS without using any external event collector or Mixpanel.',
      decisions: SAMPLE_DECISIONS,
    });
    assert.equal(avoided.status, 'ALIGNED');
    assert.equal(avoided.matchedDecisions.length, 0);

    const removedList = evaluateTextAgainstDecisions({
      targetLabel: 'FIN-25',
      text: 'Customer PII cleanup: remove Mixpanel, Segment, and Google Analytics while keeping AES-256 and KMS encrypted at rest.',
      decisions: SAMPLE_DECISIONS,
    });
    assert.equal(removedList.status, 'ALIGNED');
    assert.equal(removedList.matchedDecisions.length, 0);

    const switchedVendor = evaluateTextAgainstDecisions({
      targetLabel: 'FIN-26',
      text: 'Customer PII cleanup: removed Mixpanel and enabled Segment with AES-256 and KMS encrypted at rest.',
      decisions: SAMPLE_DECISIONS,
    });
    assert.equal(switchedVendor.status, 'CONFLICT');
    assert.ok(switchedVendor.matchedDecisions[0]?.matchedForbiddenTerms.includes('segment'));

    const cancelledRemoval = evaluateTextAgainstDecisions({
      targetLabel: 'FIN-27',
      text: 'Customer PII onboarding: we will not remove Mixpanel or Segment yet, though AES-256 and KMS encrypted at rest are active.',
      decisions: SAMPLE_DECISIONS,
    });
    assert.equal(cancelledRemoval.status, 'CONFLICT');
    assert.ok(cancelledRemoval.matchedDecisions[0]?.matchedForbiddenTerms.includes('mixpanel'));
    assert.ok(cancelledRemoval.matchedDecisions[0]?.matchedForbiddenTerms.includes('segment'));
  });
});
