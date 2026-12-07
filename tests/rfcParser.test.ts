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
});
