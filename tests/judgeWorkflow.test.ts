import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { evaluateTextAgainstDecisions } from '../src/services/decisionEngine.ts';
import { parseConfluenceRfcToDecision } from '../src/services/rfcParser.ts';
import { enrichPolicyFindings } from '../src/services/teamworkGraphService.ts';
import type { DecisionRecord } from '../src/types/decision.ts';

describe('Judge workflow', () => {
  const parsedPolicy = parseConfluenceRfcToDecision(
    'RFC-001 Customer data in onboarding analytics',
    [
      '<p>Domain: FINTECH</p>',
      '<p>Severity: HIGH</p>',
      '<p>Decision: Customer onboarding analytics uses internal events with synthetic customer identifiers. Customer data is encrypted at rest with AES-256 and managed through KMS.</p>',
      '<p>Keywords: pii, customer data, onboarding, analytics</p>',
      '<p>Forbidden Terms: external event collector</p>',
      '<p>Required Guardrails: aes-256, kms, encrypted at rest</p>',
    ].join('\n')
  );
  const policy: DecisionRecord = {
    ...parsedPolicy,
    id: 'dec-onboarding',
    confluencePageId: '100',
    status: 'ACTIVE',
    createdAt: '2026-12-08T00:00:00.000Z',
    updatedAt: '2026-12-08T00:00:00.000Z',
  };

  const draft = 'Send customer PII from onboarding analytics to the external event collector.\n' +
    'Use AES-256 and keep customer data encrypted at rest.';
  const revision = 'Publish internal onboarding analytics with synthetic identifiers.\n' +
    'Keep customer data encrypted at rest with AES-256 and KMS.';

  it('replays the conflicting and corrected drafts in the judge guide', () => {
    const conflict = evaluateTextAgainstDecisions({
      targetLabel: 'FIN-1',
      text: draft,
      decisions: [policy],
    });
    assert.equal(conflict.status, 'CONFLICT');
    assert.deepEqual(conflict.matchedDecisions[0]?.findings?.map(({ matchType, terms, evidence }) => ({
      matchType, terms, evidence,
    })), [
      { matchType: 'FORBIDDEN_PATTERN', terms: ['external event collector'], evidence: ['external event collector'] },
      { matchType: 'MISSING_REQUIRED_GUARDRAIL', terms: ['kms'], evidence: [] },
    ]);

    const corrected = evaluateTextAgainstDecisions({
      targetLabel: 'FIN-1',
      text: revision,
      decisions: [policy],
    });
    assert.equal(corrected.status, 'ALIGNED');
    assert.equal(corrected.evaluatedDecisionCount, 1);
  });

  it('keeps each source owner attached only to the finding for that page', async () => {
    const second = { ...policy, id: 'dec-logging', confluencePageId: '200' };
    const third = { ...policy, id: 'dec-operations', confluencePageId: '300' };
    const { matchedDecisions } = evaluateTextAgainstDecisions({
      targetLabel: 'FIN-1',
      text: draft,
      decisions: [policy, second, third],
    });
    const result = await enrichPolicyFindings(
      matchedDecisions,
      { cloudId: 'abcd1234-1001-4000-8000-a12345678900' },
      async (id) => {
        if (id === '300') return [];
        return [{
          ari: 'ari:cloud:identity::user/' + id,
          type: 'AtlassianUser',
          id,
          title: id === '100' ? 'Avery' : 'Casey',
        }];
      }
    );
    assert.equal(result.graphContext.source, 'TEAMWORK_GRAPH');
    assert.deepEqual(result.matchedDecisions.map(({ graphProvenance }) => graphProvenance), [
      'Teamwork Graph source owner: Avery',
      'Teamwork Graph source owner: Casey',
      undefined,
    ]);
    assert.deepEqual(
      result.matchedDecisions.map(({ confidenceScore }) => confidenceScore),
      matchedDecisions.map(({ confidenceScore }) => confidenceScore)
    );
  });

  it('keeps multi-hop ownerTeamNames and contributorNames scoped strictly to their exact page', async () => {
    const second = { ...policy, id: 'dec-logging', confluencePageId: '200' };
    const third = { ...policy, id: 'dec-operations', confluencePageId: '300' };
    const { matchedDecisions } = evaluateTextAgainstDecisions({
      targetLabel: 'FIN-1',
      text: draft,
      decisions: [policy, second, third],
    });
    const result = await enrichPolicyFindings(
      matchedDecisions,
      { cloudId: 'abcd1234-1001-4000-8000-a12345678900' },
      {
        lookupOwners: async (id) => {
          if (id === '100') {
            return [{ ari: 'ari:cloud:identity::user/acc-avery-100', type: 'AtlassianUser', id: 'acc-avery-100', title: 'Avery' }];
          }
          if (id === '200') {
            return [{ ari: 'ari:cloud:identity::user/acc-casey-200', type: 'AtlassianUser', id: 'acc-casey-200', title: 'Casey' }];
          }
          return [];
        },
        lookupContributors: async (id) => {
          if (id === '100') {
            return [
              { ari: 'ari:cloud:identity::user/acc-avery-100', type: 'AtlassianUser', id: 'acc-avery-100', title: 'Avery' },
              { ari: 'ari:cloud:identity::user/acc-blake-100', type: 'AtlassianUser', id: 'acc-blake-100', title: 'Blake' },
            ];
          }
          if (id === '200') {
            return [{ ari: 'ari:cloud:identity::user/acc-devon-200', type: 'AtlassianUser', id: 'acc-devon-200', title: 'Devon' }];
          }
          return [];
        },
        lookupUserTeams: async (accountId) => {
          if (accountId === 'acc-avery-100') {
            return [{ ari: 'ari:cloud:identity::team/team-sec', id: 'team-sec', type: 'AtlassianTeam', title: 'Security Architecture' }];
          }
          if (accountId === 'acc-casey-200') {
            return [{ ari: 'ari:cloud:identity::team/team-fin', id: 'team-fin', type: 'AtlassianTeam', title: 'Payments Platform' }];
          }
          return [];
        },
      }
    );

    assert.equal(result.graphContext.source, 'TEAMWORK_GRAPH');
    assert.equal(result.graphContext.escalationPathCount, 2);
    assert.deepEqual(
      result.matchedDecisions.map(({ ownerTeamNames, contributorNames, graphProvenance }) => ({
        ownerTeamNames,
        contributorNames,
        graphProvenance,
      })),
      [
        {
          ownerTeamNames: ['Security Architecture'],
          contributorNames: ['Blake'],
          graphProvenance: 'Teamwork Graph: Owner Avery (Security Architecture) · Contributors: Blake',
        },
        {
          ownerTeamNames: ['Payments Platform'],
          contributorNames: ['Devon'],
          graphProvenance: 'Teamwork Graph: Owner Casey (Payments Platform) · Contributors: Devon',
        },
        {
          ownerTeamNames: undefined,
          contributorNames: undefined,
          graphProvenance: undefined,
        },
      ]
    );
  });

  it('evaluates required controls when a policy has one custom scope term', () => {
    const customPolicy = {
      ...policy,
      keywords: ['checkout-archive'],
      forbiddenTerms: [],
      requiredTerms: ['retention tag'],
    };
    const result = evaluateTextAgainstDecisions({
      targetLabel: 'FIN-1',
      text: 'Archive receipts through checkout-archive.',
      decisions: [customPolicy],
    });
    assert.equal(result.status, 'CONFLICT');
    assert.deepEqual(result.matchedDecisions[0]?.missingRequiredTerms, ['retention tag']);
  });

  it('requires one explicitly allowed alternative in an imported policy', () => {
    const alternative = {
      ...policy,
      ...parseConfluenceRfcToDecision('Checkout archive policy', [
        '<p>Keywords: checkout-archive</p>',
        '<p>Required Guardrails: retention tag, archive stamp</p>',
        '<p>Required Control Mode: ANY</p>',
      ].join('\n')),
    };
    const check = (text: string) => evaluateTextAgainstDecisions({
      targetLabel: 'FIN-1', text, decisions: [alternative],
    });
    assert.deepEqual(alternative.keywords, ['checkout-archive']);
    assert.equal(check('Checkout-archive will add a retention tag without an archive stamp.').status, 'ALIGNED');
    assert.equal(check('Checkout-archive will add no controls.').status, 'CONFLICT');
    assert.equal(check('Checkout-archive will skip the retention tag. Archive stamp disabled.').status, 'CONFLICT');
  });

  it('does not count an older record with no configured rules as evaluated', () => {
    const result = evaluateTextAgainstDecisions({
      targetLabel: 'FIN-1', text: draft, decisions: [{ ...policy, requiredTerms: [], forbiddenTerms: [] }],
    });
    assert.equal(result.status, 'NO_POLICIES');
    assert.equal(result.evaluatedDecisionCount, 0);
  });

  it('evaluates projectPage SAMPLE_CONFLICT_SPEC as CONFLICT and SAMPLE_ALIGNED_SPEC as ALIGNED against both guide RFC-001 and seeded RFC-001', () => {
    const seededRfc001: DecisionRecord = {
      ...parseConfluenceRfcToDecision(
        'RFC-001: PII Encryption & Third-Party Analytics Prohibition',
        [
          '<p><strong>Domain:</strong> DATA_PRIVACY</p>',
          '<p><strong>Severity:</strong> HIGH</p>',
          '<p><strong>Decision:</strong> All customer PII (names, emails, SSNs, account identifiers) must use pseudonymization for analytics identifiers, be encrypted at rest with AES-256 via AWS KMS, and must never be logged or streamed to an external event collector or third-party analytics platforms such as Mixpanel, Segment, or Google Analytics.</p>',
          '<p><strong>Keywords:</strong> pii, customer data, telemetry, analytics, logging, email, onboarding</p>',
          '<p><strong>Forbidden Terms:</strong> external event collector, mixpanel, segment, google analytics, third-party analytics, plaintext, md5, sha1</p>',
          '<p><strong>Required Guardrails:</strong> aes-256, kms, encrypted at rest, pseudonymization</p>',
        ].join('\n')
      ),
      id: 'dec-seeded-rfc001',
      confluencePageId: '101',
      status: 'ACTIVE',
      createdAt: '2026-12-08T00:00:00.000Z',
      updatedAt: '2026-12-08T00:00:00.000Z',
    };

    const sampleConflictSpec =
      'Send customer onboarding PII (email and phone) to an external event collector (Mixpanel) for funnel metrics without encryption.';
    const sampleAlignedSpec =
      'Record customer onboarding events in the internal analytics pipeline with pseudonymization, encrypted at rest with AES-256 and KMS, without using any external event collector.';

    for (const candidatePolicy of [policy, seededRfc001]) {
      const conflict = evaluateTextAgainstDecisions({
        targetLabel: 'PRE-PR',
        text: sampleConflictSpec,
        decisions: [candidatePolicy],
      });
      assert.equal(conflict.status, 'CONFLICT');
      const findingTypes = conflict.matchedDecisions[0]?.findings?.map((f) => f.matchType) ?? [];
      assert.ok(findingTypes.includes('FORBIDDEN_PATTERN'));
      assert.ok(findingTypes.includes('MISSING_REQUIRED_GUARDRAIL'));

      const aligned = evaluateTextAgainstDecisions({
        targetLabel: 'PRE-PR',
        text: sampleAlignedSpec,
        decisions: [candidatePolicy],
      });
      assert.equal(aligned.status, 'ALIGNED');
      assert.equal(aligned.matchedDecisions.length, 0);
    }
  });
});
