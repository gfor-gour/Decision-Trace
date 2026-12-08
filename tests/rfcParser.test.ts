import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  extractTextFromAdf,
  parseConfluenceRfcToDecision,
  stripHtmlToText,
} from '../src/services/rfcParser.ts';

describe('Confluence RFC & Jira ADF Deterministic Parser', () => {
  it('strips Confluence XHTML storage format and decodes XML entities cleanly', () => {
    const html =
      '<h1>RFC-001: PII Policy</h1><p>All PII &amp; PHI must use AES-256 &mdash; never Mixpanel.</p>';
    const plain = stripHtmlToText(html);
    assert.ok(plain.includes('RFC-001: PII Policy'));
    assert.ok(plain.includes('All PII & PHI must use AES-256 - never Mixpanel.'));
    assert.ok(!plain.includes('<p>'));
  });

  it('extracts structured metadata fields when explicitly present in a Confluence RFC', () => {
    const html = `
      <p><strong>Domain:</strong> FINTECH</p>
      <p><strong>Severity:</strong> HIGH</p>
      <p><strong>Decision:</strong> Raw cardholder PAN and CVV must never be stored in application databases; all checkout flows must use vault tokenization and idempotency keys.</p>
      <p><strong>Keywords:</strong> cardholder, pan, cvv, payment, checkout</p>
      <p><strong>Forbidden Terms:</strong> raw pan, store cvv, plaintext card</p>
      <p><strong>Required Guardrails:</strong> tokenization, vault, idempotency</p>
    `;

    const parsed = parseConfluenceRfcToDecision('RFC-003: PCI-DSS Cardholder Tokenization', html);
    assert.equal(parsed.domain, 'FINTECH');
    assert.equal(parsed.severity, 'HIGH');
    assert.ok(parsed.forbiddenTerms.includes('raw pan'));
    assert.ok(parsed.forbiddenTerms.includes('store cvv'));
    assert.ok(parsed.requiredTerms.includes('tokenization'));
    assert.ok(parsed.requiredTerms.includes('vault'));
    assert.ok(parsed.keywords.includes('cardholder'));
  });

  it('infers domain, severity, forbidden terms, and required guardrails from freeform prose RFCs', () => {
    const html = `
      <h2>Architectural Decision</h2>
      <p>All customer PII must be encrypted at rest with AES-256 using KMS keys.</p>
      <p>Teams must never stream PII to Mixpanel, Segment, or third-party analytics services, and plaintext storage is strictly prohibited.</p>
    `;

    const parsed = parseConfluenceRfcToDecision('Customer Data Privacy Guardrail', html);
    assert.equal(parsed.domain, 'DATA_PRIVACY');
    assert.equal(parsed.severity, 'HIGH');
    assert.ok(parsed.forbiddenTerms.includes('mixpanel'));
    assert.ok(parsed.forbiddenTerms.includes('third-party analytics'));
    assert.ok(parsed.requiredTerms.includes('aes-256'));
    assert.ok(parsed.requiredTerms.includes('kms'));
  });

  it('recursively extracts readable plain text and links from Jira ADF JSON documents', () => {
    const adf = {
      type: 'doc',
      version: 1,
      content: [
        {
          type: 'paragraph',
          content: [
            { type: 'text', text: 'Send patient PHI telemetry to ' },
            { type: 'text', text: 'Mixpanel', marks: [{ type: 'strong' }] },
          ],
        },
        {
          type: 'paragraph',
          content: [
            {
              type: 'inlineCard',
              attrs: { url: 'https://example.atlassian.net/wiki/spaces/COMP/pages/101001' },
            },
            {
              type: 'status',
              attrs: { text: 'NON-COMPLIANT' },
            },
          ],
        },
      ],
    };

    const text = extractTextFromAdf(adf);
    assert.ok(text.includes('Send patient PHI telemetry to'));
    assert.ok(text.includes('Mixpanel'));
    assert.ok(text.includes('https://example.atlassian.net/wiki/spaces/COMP/pages/101001'));
    assert.ok(text.includes('NON-COMPLIANT'));
  });

  it('strips script/style blocks, decodes numeric entities, and falls back to title on empty pages', () => {
    const html = '<script>alert("xss")</script><style>body{}</style><p>AES&#45;256</p>';
    const plain = stripHtmlToText(html);
    assert.ok(!plain.includes('alert'));
    assert.ok(plain.includes('AES-256'));

    const emptyDraft = parseConfluenceRfcToDecision('RFC-999: Short Policy Title', '<p>TBD</p>');
    assert.ok(emptyDraft.constraintSummary.length > 0);
  });

  it('filters placeholder values (None, N/A, TBD) in explicit Forbidden Terms and Required Controls without prose fallback', () => {
    const html = `
      <p><strong>Domain:</strong> SECURITY</p>
      <p><strong>Severity:</strong> MEDIUM</p>
      <p><strong>Decision:</strong> Teams must never bypass security review and should follow encryption standards.</p>
      <p><strong>Keywords:</strong> onboarding, telemetry</p>
      <p><strong>Forbidden Terms:</strong> None</p>
      <p><strong>Required Controls:</strong> N/A</p>
    `;

    const parsed = parseConfluenceRfcToDecision('RFC-101: Placeholder Handling Policy', html);
    assert.deepEqual(parsed.forbiddenTerms, []);
    assert.deepEqual(parsed.requiredTerms, []);

    const multiPlaceholder = parseConfluenceRfcToDecision(
      'RFC-102: Multi-Placeholder Policy',
      '<p>Forbidden Terms: None, N/A, TBD, -</p><p>Required Guardrails: null; nil; n.a.</p>'
    );
    assert.deepEqual(multiPlaceholder.forbiddenTerms, []);
    assert.deepEqual(multiPlaceholder.requiredTerms, []);
  });

  it('deduplicates redundant synonymous required controls extracted from freeform prose', () => {
    const html = `
      <p>All customer PII must be encrypted at rest with AES-256-GCM encryption and maintain immutable audit log records.</p>
    `;

    const parsed = parseConfluenceRfcToDecision('RFC-103: Encryption & Immutable Audit', html);
    assert.ok(parsed.requiredTerms.includes('aes-256-gcm'));
    assert.ok(!parsed.requiredTerms.includes('aes-256'));
    assert.ok(parsed.requiredTerms.includes('encrypted at rest'));
    assert.ok(!parsed.requiredTerms.includes('encryption'));
    assert.ok(parsed.requiredTerms.includes('immutable audit'));
    assert.ok(!parsed.requiredTerms.includes('audit log'));
  });

  it('infers requiredControlMode ANY when freeform prose joins accepted controls with "or"', () => {
    const anyHtml = `
      <p>All GDPR customer data must be stored in eu-central-1 or eu-west-1 to satisfy regional residency.</p>
    `;
    const anyParsed = parseConfluenceRfcToDecision('RFC-104: EU Residency', anyHtml);
    assert.ok(anyParsed.requiredTerms.includes('eu-central-1'));
    assert.ok(anyParsed.requiredTerms.includes('eu-west-1'));
    assert.equal(anyParsed.requiredControlMode, 'ANY');

    const allHtml = `
      <p>All customer PII must be encrypted with AES-256 and KMS before persistence.</p>
    `;
    const allParsed = parseConfluenceRfcToDecision('RFC-105: Mandatory KMS', allHtml);
    assert.ok(allParsed.requiredTerms.includes('aes-256'));
    assert.ok(allParsed.requiredTerms.includes('kms'));
    assert.equal(allParsed.requiredControlMode, 'ALL');
  });

  it('parses mixed AND/OR prose as requiredControlGroups with requiredControlMode ALL', () => {
    const html = '<p>Services must use KMS and store data in eu-central-1 or eu-west-1.</p>';
    const parsed = parseConfluenceRfcToDecision('RFC-106: KMS & EU Residency', html);
    assert.deepEqual(parsed.requiredControlGroups, [['kms'], ['eu-central-1', 'eu-west-1']]);
    assert.equal(parsed.requiredControlMode, 'ALL');
    assert.deepEqual(parsed.requiredTerms, ['kms', 'eu-central-1', 'eu-west-1']);
  });

  it('classifies negated guardrail prose under forbiddenTerms rather than requiredTerms', () => {
    const html = '<p>Services must not use KMS for temporary cache data.</p>';
    const parsed = parseConfluenceRfcToDecision('RFC-107: Temporary Cache Boundary', html);
    assert.ok(parsed.forbiddenTerms.includes('kms'));
    assert.ok(!parsed.requiredTerms.includes('kms'));
    assert.deepEqual(parsed.requiredTerms, []);
  });

  it('parses explicit Required Controls with mixed commas and OR alternatives into requiredControlGroups', () => {
    const html = '<p><strong>Required Controls:</strong> kms, eu-central-1 or eu-west-1</p>';
    const parsed = parseConfluenceRfcToDecision('RFC-108: Explicit Mixed Controls', html);
    assert.deepEqual(parsed.requiredControlGroups, [['kms'], ['eu-central-1', 'eu-west-1']]);
    assert.equal(parsed.requiredControlMode, 'ALL');
    assert.deepEqual(parsed.requiredTerms, ['kms', 'eu-central-1', 'eu-west-1']);
  });

  it('strips wrapping parentheses from parenthesized explicit Required Guardrails expressions', () => {
    const html =
      '<p><strong>Required Guardrails:</strong> aes-256, kms, encrypted at rest, (eu-central-1 OR eu-west-1)</p>';
    const parsed = parseConfluenceRfcToDecision('RFC-109: Parenthesized Guardrails', html);

    assert.deepEqual(parsed.requiredControlGroups, [
      ['aes-256'],
      ['kms'],
      ['encrypted at rest'],
      ['eu-central-1', 'eu-west-1'],
    ]);
    assert.equal(parsed.requiredControlMode, 'ALL');
    assert.deepEqual(parsed.requiredTerms, [
      'aes-256',
      'kms',
      'encrypted at rest',
      'eu-central-1',
      'eu-west-1',
    ]);
    for (const term of [...parsed.requiredTerms, ...(parsed.requiredControlGroups?.flat() ?? [])]) {
      assert.ok(!term.includes('(') && !term.includes(')'), `Unexpected parenthesis in term: ${term}`);
    }
  });

  it('parses explicit AND-joined Required Controls with parenthesized OR alternatives', () => {
    const html = '<p><strong>Required Controls:</strong> KMS AND (eu-central-1 OR eu-west-1)</p>';
    const parsed = parseConfluenceRfcToDecision('RFC-110: Explicit AND-Joined Controls', html);

    assert.deepEqual(parsed.requiredControlGroups, [['kms'], ['eu-central-1', 'eu-west-1']]);
    assert.equal(parsed.requiredControlMode, 'ALL');
    assert.deepEqual(parsed.requiredTerms, ['kms', 'eu-central-1', 'eu-west-1']);
  });

  it('separates mixed-polarity prose clauses without cross-contaminating required and forbidden terms', () => {
    const butClause = parseConfluenceRfcToDecision(
      'RFC-111: Mixed Polarity But Clause',
      '<p>Payment systems must use KMS but must not log plaintext.</p>'
    );
    assert.ok(butClause.requiredTerms.includes('kms'));
    assert.ok(butClause.forbiddenTerms.includes('plaintext'));
    assert.ok(!butClause.forbiddenTerms.includes('kms'));

    const andClause = parseConfluenceRfcToDecision(
      'RFC-112: Mixed Polarity And Clause',
      '<p>Payment systems must not use plaintext, and must use KMS and MFA.</p>'
    );
    assert.ok(andClause.forbiddenTerms.includes('plaintext'));
    assert.ok(andClause.requiredTerms.includes('kms'));
    assert.ok(andClause.requiredTerms.includes('mfa'));
    assert.ok(!andClause.forbiddenTerms.includes('kms'));
    assert.ok(!andClause.forbiddenTerms.includes('mfa'));
  });

  it('preserves alternative group semantics during overlap deduplication when a specific control appears in another sentence', () => {
    const html = '<p>Services must use AES-256 or KMS. Vault backups must use AES-256-GCM.</p>';
    const parsed = parseConfluenceRfcToDecision('RFC-113: Overlap Deduplication Preservation', html);

    assert.ok(
      parsed.requiredControlGroups?.some(
        (group) => group.length === 2 && group[0] === 'aes-256' && group[1] === 'kms'
      ),
      'aes-256 must remain in ["aes-256", "kms"] rather than making kms solely mandatory'
    );
    assert.deepEqual(parsed.requiredControlGroups, [
      ['aes-256', 'kms'],
      ['vault'],
      ['aes-256-gcm'],
    ]);
    assert.ok(parsed.requiredTerms.includes('aes-256'));
    assert.ok(parsed.requiredTerms.includes('kms'));
    assert.ok(parsed.requiredTerms.includes('aes-256-gcm'));
  });

  it('sets requiredControlsExceededLimit when an explicit required control group has more than 8 alternatives', () => {
    const html =
      '<p><strong>Required Controls:</strong> ctrl-1 OR ctrl-2 OR ctrl-3 OR ctrl-4 OR ctrl-5 OR ctrl-6 OR ctrl-7 OR ctrl-8 OR ctrl-9</p>';
    const parsed = parseConfluenceRfcToDecision('RFC-114: Over-Limit Alternatives', html);

    assert.equal(parsed.requiredControlsExceededLimit, true);
    assert.equal(parsed.requiredControlGroups?.[0]?.length, 8);
  });
});
