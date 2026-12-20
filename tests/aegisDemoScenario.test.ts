import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { describe, it } from 'node:test';
import {
  AEGIS_ISSUES,
  AEGIS_RFC_001_V2_HTML,
  AEGIS_RFCS,
} from '../scripts/seedAegisScenario.ts';
import type { ProjectIssueSnapshot } from '../src/services/jiraService.ts';
import { parseConfluenceRfcToDecision } from '../src/services/rfcParser.ts';
import type { DecisionRecord, ExceptionRecord } from '../src/types/index.ts';

async function loadSrcModule<T>(specifier: string): Promise<T> {
  const hook = registerHooks({
    resolve(spec, context, nextResolve) {
      if (
        (spec.startsWith('./') || spec.startsWith('../')) &&
        !/\.[a-z0-9]+$/i.test(spec) &&
        context.parentURL?.includes('/src/')
      ) {
        try {
          return nextResolve(`${spec}.ts`, context);
        } catch {
          return nextResolve(`${spec}/index.ts`, context);
        }
      }
      return nextResolve(spec, context);
    },
  });
  try {
    return (await import(specifier)) as T;
  } finally {
    hook.deregister();
  }
}

const FIXED_NOW_ISO = '2026-12-15T12:00:00.000Z';
const FIXED_NOW_MS = Date.parse(FIXED_NOW_ISO);
const FUTURE_EXPIRES_AT = '2026-12-29T12:00:00.000Z';
const V1_REVISION = '2026-12-10T00:00:00.000Z';
const V2_REVISION = '2026-12-15T12:00:00.000Z';

function must<T>(value: T | undefined, label: string): T {
  assert.ok(value !== undefined, `Expected ${label} to be defined`);
  return value;
}

function buildDecisionFromRfc(
  id: string,
  pageId: string,
  title: string,
  html: string,
  version: number,
  revision: string
): DecisionRecord {
  const parsed = parseConfluenceRfcToDecision(title, html);
  return {
    id,
    title: parsed.title,
    constraintSummary: parsed.constraintSummary,
    keywords: parsed.keywords,
    forbiddenTerms: parsed.forbiddenTerms,
    requiredTerms: parsed.requiredTerms,
    requiredControlGroups: parsed.requiredControlGroups,
    requiredControlMode: parsed.requiredControlMode,
    domain: parsed.domain,
    severity: parsed.severity,
    status: 'ACTIVE',
    confluencePageId: pageId,
    confluenceUrl: `https://example.atlassian.net/wiki/spaces/SEC/pages/${pageId}`,
    confluencePageVersion: version,
    createdAt: V1_REVISION,
    updatedAt: revision,
  };
}

function buildIssueSnapshots(): ProjectIssueSnapshot[] {
  return AEGIS_ISSUES.map((issue, idx) => {
    const key = `AEGIS-${idx + 1}`;
    const descriptionText = issue.descriptionParagraphs.join('\n');
    const combinedEvaluationText = [
      issue.summary,
      descriptionText,
      `Labels: ${issue.labels.join(', ')}`,
    ].join('\n');
    return {
      id: `id-${idx + 1}`,
      key,
      summary: issue.summary,
      descriptionText,
      labels: [...issue.labels],
      components: [],
      issueType: 'Task',
      status: 'In Progress',
      projectKey: 'AEGIS',
      combinedEvaluationText,
      reviewFingerprint: `fp-aegis-${idx + 1}`,
    };
  });
}

describe('Aegis HealthPay realistic video demo scenario verification', () => {
  const decisionsV1: DecisionRecord[] = AEGIS_RFCS.map((rfc, idx) =>
    buildDecisionFromRfc(
      `dec-rfc-${idx + 1}`,
      `100${idx + 1}`,
      rfc.title,
      rfc.storageHtml,
      1,
      V1_REVISION
    )
  );
  const firstRfc = must(AEGIS_RFCS[0], 'AEGIS_RFCS[0]');
  const rfc1V2 = buildDecisionFromRfc(
    'dec-rfc-1',
    '1001',
    firstRfc.title,
    AEGIS_RFC_001_V2_HTML,
    2,
    V2_REVISION
  );
  const issues = buildIssueSnapshots();

  it('parses all 4 Aegis HealthPay RFCs with expected CNF grouped controls', () => {
    const rfc1 = must(decisionsV1[0], 'rfc1');
    const rfc2 = must(decisionsV1[1], 'rfc2');
    const rfc3 = must(decisionsV1[2], 'rfc3');
    const rfc4 = must(decisionsV1[3], 'rfc4');

    assert.equal(rfc1.domain, 'DATA_PRIVACY');
    assert.equal(rfc1.severity, 'HIGH');
    assert.deepEqual(rfc1.requiredControlGroups, [
      ['aes-256'],
      ['kms'],
      ['encrypted at rest'],
      ['pseudonymization'],
    ]);

    assert.equal(rfc2.domain, 'HEALTHTECH');
    assert.deepEqual(rfc2.requiredControlGroups, [['baa'], ['aes-256'], ['audit log']]);

    assert.equal(rfc3.domain, 'FINTECH');
    assert.deepEqual(rfc3.requiredControlGroups, [
      ['tokenization'],
      ['vault', 'hsm'],
      ['idempotency'],
    ]);

    assert.equal(rfc4.domain, 'SECURITY');
    assert.equal(rfc4.severity, 'MEDIUM');
    assert.deepEqual(rfc4.requiredControlGroups, [
      ['tls 1.3'],
      ['hmac'],
      ['rbac'],
      ['double-entry'],
    ]);

    assert.deepEqual(rfc1V2.requiredControlGroups, [
      ['aes-256'],
      ['kms'],
      ['encrypted at rest'],
      ['pseudonymization'],
      ['eu-central-1', 'eu-west-1'],
    ]);
  });

  it('evaluates all 5 Aegis Jira tickets with exact expected verdicts, 3-tier HIPAA findings, and zero false positives on remediation', async () => {
    const { evaluateTextAgainstDecisions } = await loadSrcModule<
      typeof import('../src/services/decisionEngine.ts')
    >('../src/services/decisionEngine.ts');

    const issue1 = must(issues[0], 'issue1');
    const issue2 = must(issues[1], 'issue2');
    const issue3 = must(issues[2], 'issue3');
    const issue4 = must(issues[3], 'issue4');
    const issue5 = must(issues[4], 'issue5');

    // Ticket 1: Onboarding -> Mixpanel (CONFLICT on RFC-001 only)
    const eval1 = evaluateTextAgainstDecisions({
      targetLabel: issue1.key,
      text: issue1.combinedEvaluationText,
      decisions: decisionsV1,
      issueKey: issue1.key,
      reviewFingerprint: issue1.reviewFingerprint,
      now: FIXED_NOW_MS,
    });
    assert.equal(eval1.status, 'CONFLICT');
    assert.deepEqual(
      eval1.matchedDecisions.map((m) => m.decisionId),
      ['dec-rfc-1']
    );

    // Ticket 2: Clinical PHI Pilot (CONFLICT on RFC-002 only, hitting ALL 3 deterministic tiers)
    const eval2 = evaluateTextAgainstDecisions({
      targetLabel: issue2.key,
      text: issue2.combinedEvaluationText,
      decisions: decisionsV1,
      issueKey: issue2.key,
      reviewFingerprint: issue2.reviewFingerprint,
      now: FIXED_NOW_MS,
    });
    assert.equal(eval2.status, 'CONFLICT');
    assert.deepEqual(
      eval2.matchedDecisions.map((m) => m.decisionId),
      ['dec-rfc-2']
    );
    const hipaaMatch = must(eval2.matchedDecisions[0], 'hipaaMatch');
    const findingTypes = new Set((hipaaMatch.findings ?? []).map((f) => f.matchType));
    assert.ok(findingTypes.has('FORBIDDEN_PATTERN'), 'Expected FORBIDDEN_PATTERN (datadog logs)');
    assert.ok(findingTypes.has('NEGATED_GUARDRAIL'), 'Expected NEGATED_GUARDRAIL (without AES-256 / defer BAA)');
    assert.ok(findingTypes.has('MISSING_REQUIRED_GUARDRAIL'), 'Expected MISSING_REQUIRED_GUARDRAIL (audit log)');

    // Ticket 3: PCI-DSS Stripe Vault Checkout (ALIGNED on v1)
    const eval3 = evaluateTextAgainstDecisions({
      targetLabel: issue3.key,
      text: issue3.combinedEvaluationText,
      decisions: decisionsV1,
      issueKey: issue3.key,
      reviewFingerprint: issue3.reviewFingerprint,
      now: FIXED_NOW_MS,
    });
    assert.equal(eval3.status, 'ALIGNED', `Unexpected Ticket 3 conflicts: ${JSON.stringify(eval3.matchedDecisions)}`);

    // Ticket 4: Remove Mixpanel & Segment remediation (ALIGNED — zero false positives!)
    const eval4 = evaluateTextAgainstDecisions({
      targetLabel: issue4.key,
      text: issue4.combinedEvaluationText,
      decisions: decisionsV1,
      issueKey: issue4.key,
      reviewFingerprint: issue4.reviewFingerprint,
      now: FIXED_NOW_MS,
    });
    assert.equal(eval4.status, 'ALIGNED', `Unexpected Ticket 4 false positive: ${JSON.stringify(eval4.matchedDecisions)}`);

    // Ticket 5: Payout settlement webhook TLS 1.3 + HMAC (ALIGNED on RFC-004, no cross-trigger)
    const eval5 = evaluateTextAgainstDecisions({
      targetLabel: issue5.key,
      text: issue5.combinedEvaluationText,
      decisions: decisionsV1,
      issueKey: issue5.key,
      reviewFingerprint: issue5.reviewFingerprint,
      now: FIXED_NOW_MS,
    });
    assert.equal(eval5.status, 'ALIGNED', `Unexpected Ticket 5 false positive: ${JSON.stringify(eval5.matchedDecisions)}`);
  });

  it('produces exact RFC-001 v1 -> v2 Impact Preview counters (1 Exception invalidated + 1 Newly needs review + 3 Stay aligned)', async () => {
    const { evaluatePolicyImpact } = await loadSrcModule<
      typeof import('../src/services/policyImpactService.ts')
    >('../src/services/policyImpactService.ts');

    const rfc1V1 = must(decisionsV1[0], 'rfc1V1');
    const pendingExceptionOnTicket1: ExceptionRecord = {
      id: 'exc-aegis-1',
      issueKey: 'AEGIS-1',
      decisionId: 'dec-rfc-1',
      decisionTitle: rfc1V1.title,
      decisionRevision: V1_REVISION,
      reviewFingerprint: 'fp-aegis-1',
      status: 'PENDING',
      requestedByAccountId: 'acc-dev-1',
      justification:
        'Temporary 14-day pilot for Q4 activation funnel telemetry using scrubbed staging cohort while internal KMS pipeline completes rollout.',
      createdAt: '2026-12-14T10:00:00.000Z',
      expiresAt: FUTURE_EXPIRES_AT,
    };

    const impact = evaluatePolicyImpact({
      projectKey: 'AEGIS',
      candidate: rfc1V2,
      existingDecision: rfc1V1,
      projectIssues: issues,
      currentExceptionsByIssue: new Map([['AEGIS-1', [pendingExceptionOnTicket1]]]),
      now: FIXED_NOW_MS,
    });

    assert.equal(impact.evaluatedIssueCount, 5);
    assert.equal(impact.invalidatedExceptionCount, 1);
    assert.equal(impact.newlyConflictingCount, 1);
    assert.equal(impact.staysAlignedCount, 3);
    assert.equal(impact.continuingConflictCount, 0);
    assert.equal(impact.resolvedConflictCount, 0);

    const byKey = new Map(impact.affectedIssues.map((item) => [item.issueKey, item]));
    assert.equal(byKey.get('AEGIS-1')?.impactType, 'EXCEPTION_INVALIDATED');
    assert.equal(byKey.get('AEGIS-1')?.invalidatedExceptionStatus, 'PENDING');
    assert.equal(byKey.get('AEGIS-3')?.impactType, 'NEW_CONFLICT');
    assert.equal(byKey.get('AEGIS-4')?.impactType, 'STAYS_ALIGNED');
  });

  it('verifies both External MCP draft-text checks against RFC-001 v2 (Draft 1 CONFLICT, Draft 2 ALIGNED)', async () => {
    const { evaluateTextAgainstDecisions } = await loadSrcModule<
      typeof import('../src/services/decisionEngine.ts')
    >('../src/services/decisionEngine.ts');

    const decisionsV2 = [rfc1V2, ...decisionsV1.slice(1)];

    const mcpDraft1 =
      'Add onboarding funnel worker that emits customer PII (email and account ID) to external event collector and Mixpanel, encrypting records with AES-256.';
    const res1 = evaluateTextAgainstDecisions({
      targetLabel: 'MCP Draft 1',
      text: mcpDraft1,
      decisions: decisionsV2,
      now: FIXED_NOW_MS,
    });
    assert.equal(res1.status, 'CONFLICT');
    assert.equal(res1.matchedDecisions[0]?.decisionId, 'dec-rfc-1');

    const mcpDraft2 =
      'Remove Mixpanel and external event collector from the onboarding funnel worker; apply pseudonymization to customer PII in our internal analytics pipeline in eu-central-1, encrypted at rest with AES-256 via AWS KMS.';
    const res2 = evaluateTextAgainstDecisions({
      targetLabel: 'MCP Draft 2',
      text: mcpDraft2,
      decisions: decisionsV2,
      now: FIXED_NOW_MS,
    });
    assert.equal(res2.status, 'ALIGNED', `Unexpected MCP Draft 2 conflict: ${JSON.stringify(res2.matchedDecisions)}`);
  });
});
