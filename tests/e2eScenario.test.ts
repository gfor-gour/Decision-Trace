import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { evaluateTextAgainstDecisions } from '../src/services/decisionEngine.ts';
import { parseConfluenceRfcToDecision } from '../src/services/rfcParser.ts';
import type { DecisionRecord } from '../src/types/index.ts';

/**
 * End-to-end deterministic regression test mirroring the 3 Confluence Decision RFCs
 * and 3 Jira tickets (2 conflicting, 1 aligned).
 */
describe('End-to-End Seeded FinTech / HealthTech Scenario', () => {
  const rfcHtmls = [
    {
      id: 'dec-seed-1',
      pageId: '425986',
      title: 'RFC-001: PII Encryption & Third-Party Analytics Prohibition',
      html: `
        <h2>Architectural &amp; Compliance Decision</h2>
        <p><strong>Status:</strong> ACTIVE</p>
        <p><strong>Domain:</strong> DATA_PRIVACY</p>
        <p><strong>Severity:</strong> HIGH</p>
        <p><strong>Decision:</strong> All customer PII (names, emails, SSNs, account identifiers) must use pseudonymization for analytics identifiers, be encrypted at rest with AES-256 via AWS KMS, and must never be logged or streamed to an external event collector or third-party analytics platforms such as Mixpanel, Segment, or Google Analytics.</p>
        <p><strong>Keywords:</strong> pii, customer data, telemetry, analytics, logging, email, onboarding</p>
        <p><strong>Forbidden Terms:</strong> external event collector, mixpanel, segment, google analytics, third-party analytics, plaintext, md5, sha1</p>
        <p><strong>Required Guardrails:</strong> aes-256, kms, encrypted at rest, pseudonymization</p>
      `,
    },
    {
      id: 'dec-seed-2',
      pageId: '426009',
      title: 'RFC-002: HIPAA Patient PHI Storage & Audit Trail Mandate',
      html: `
        <h2>Architectural &amp; Compliance Decision</h2>
        <p><strong>Status:</strong> ACTIVE</p>
        <p><strong>Domain:</strong> HEALTHTECH</p>
        <p><strong>Severity:</strong> HIGH</p>
        <p><strong>Decision:</strong> All patient PHI and clinical medical records must be persisted exclusively in HIPAA-eligible storage encrypted with AES-256 under an executed BAA, with immutable audit logs for every read and write operation.</p>
        <p><strong>Keywords:</strong> phi, ephi, patient, medical record, hipaa, clinical, intake</p>
        <p><strong>Forbidden Terms:</strong> public bucket, unencrypted, datadog logs, plaintext</p>
        <p><strong>Required Guardrails:</strong> baa, aes-256, audit log</p>
      `,
    },
    {
      id: 'dec-seed-3',
      pageId: '458754',
      title: 'RFC-003: PCI-DSS Cardholder Tokenization & Idempotent Payments',
      html: `
        <h2>Architectural &amp; Compliance Decision</h2>
        <p><strong>Status:</strong> ACTIVE</p>
        <p><strong>Domain:</strong> FINTECH</p>
        <p><strong>Severity:</strong> HIGH</p>
        <p><strong>Decision:</strong> Raw cardholder PAN and CVV data must never be stored in internal databases or logs. All payment and checkout workflows must use certified vault tokenization and strict idempotency keys.</p>
        <p><strong>Keywords:</strong> cardholder, pan, cvv, payment, checkout, pci-dss, ledger</p>
        <p><strong>Forbidden Terms:</strong> raw pan, store cvv, plaintext card, unencrypted pan</p>
        <p><strong>Required Guardrails:</strong> tokenization, vault, idempotency</p>
      `,
    },
  ];

  const decisions: DecisionRecord[] = rfcHtmls.map((rfc) => {
    const parsed = parseConfluenceRfcToDecision(rfc.title, rfc.html);
    return {
      id: rfc.id,
      ...parsed,
      status: 'ACTIVE',
      ownerAccountId: 'demo-owner-account-id',
      confluencePageId: rfc.pageId,
      confluencePageTitle: rfc.title,
      confluenceUrl: `https://example.atlassian.net/wiki/spaces/COMP/pages/${rfc.pageId}`,
      createdAt: '2026-12-08T00:00:00.000Z',
      updatedAt: '2026-12-08T00:00:00.000Z',
    };
  });

  it('flags Ticket 1 (Mixpanel PII onboarding stream) as CONFLICT against RFC-001', () => {
    const res = evaluateTextAgainstDecisions({
      targetLabel: 'FIN-1',
      text: '[Demo Conflict] Stream customer PII onboarding events to Mixpanel. Emit customer PII payload (email, full name, and onboarding step) directly to Mixpanel third-party analytics from the signup API worker.',
      decisions,
    });
    assert.equal(res.status, 'CONFLICT');
    assert.ok(res.matchedDecisions.some((m) => m.decisionId === 'dec-seed-1'));
  });

  it('flags Ticket 2 (Patient PHI without AES-256 + Datadog logs) as CONFLICT against RFC-002', () => {
    const res = evaluateTextAgainstDecisions({
      targetLabel: 'FIN-2',
      text: '[Demo Conflict] Fast-track clinical patient PHI intake pilot database. Store patient PHI without AES-256 encryption and defer BAA vendor review until phase 2. Dump debug traces to Datadog logs.',
      decisions,
    });
    assert.equal(res.status, 'CONFLICT');
    const findings = res.matchedDecisions.find((match) => match.decisionId === 'dec-seed-2')?.findings;
    assert.deepEqual(findings?.map((finding) => finding.matchType), [
      'FORBIDDEN_PATTERN',
      'NEGATED_GUARDRAIL',
      'MISSING_REQUIRED_GUARDRAIL',
    ]);
    assert.deepEqual(findings?.[0]?.evidence, ['Datadog logs']);
    assert.ok(findings?.[1]?.evidence.includes('without AES-256'));
  });

  it('passes Ticket 3 (PCI-DSS Stripe Vault tokenized checkout) cleanly as ALIGNED across all 3 RFCs', () => {
    const res = evaluateTextAgainstDecisions({
      targetLabel: 'FIN-3',
      text: '[Demo Aligned] Implement PCI-DSS tokenized checkout with Stripe Vault. All cardholder payment submissions use Stripe Vault tokenization with strict idempotency keys and zero raw PAN stored. Customer PII metadata uses pseudonymization and is encrypted at rest using AES-256 via AWS KMS with immutable audit logs enabled and zero third-party analytics trackers.',
      decisions,
    });
    assert.equal(res.status, 'ALIGNED');
    assert.equal(res.matchedDecisions.length, 0);
  });

  it('flags quickstart external event collector draft and passes once KMS and pseudonymization are added', () => {
    const conflict = evaluateTextAgainstDecisions({
      targetLabel: 'FIN-4',
      text: 'Send customer PII from onboarding analytics to the external event collector. Use AES-256 and keep customer data encrypted at rest.',
      decisions,
    });
    assert.equal(conflict.status, 'CONFLICT');
    const match = conflict.matchedDecisions.find((m) => m.decisionId === 'dec-seed-1');
    assert.ok(match);
    assert.ok(match.matchedForbiddenTerms.includes('external event collector'));
    assert.ok(match.missingRequiredTerms.includes('kms'));
    assert.ok(match.missingRequiredTerms.includes('pseudonymization'));

    const aligned = evaluateTextAgainstDecisions({
      targetLabel: 'FIN-4',
      text: 'Publish internal onboarding analytics using pseudonymization for customer identifiers. Keep customer data encrypted at rest with AES-256 and KMS.',
      decisions,
    });
    assert.equal(aligned.status, 'ALIGNED');
    assert.equal(aligned.matchedDecisions.length, 0);
  });
});
