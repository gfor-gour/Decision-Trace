import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { describe, it } from 'node:test';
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

async function loadPolicyImpactService() {
  return loadSrcModule<typeof import('../src/services/policyImpactService.ts')>(
    '../src/services/policyImpactService.ts'
  );
}

const FIXED_NOW_ISO = '2026-12-08T12:00:00.000Z';
const FIXED_NOW_MS = Date.parse(FIXED_NOW_ISO);
const FUTURE_EXPIRES_AT = '2026-12-22T12:00:00.000Z';
const PAST_EXPIRES_AT = '2026-12-01T12:00:00.000Z';
const V1_REVISION = '2026-12-01T00:00:00.000Z';

function makeIssue(
  key: string,
  summary: string,
  descriptionText: string,
  reviewFingerprint = `fp-${key.toLowerCase()}`
): ProjectIssueSnapshot {
  const combinedEvaluationText = `${summary}\n${descriptionText}`;
  return {
    id: `id-${key.toLowerCase()}`,
    key,
    summary,
    descriptionText,
    labels: [],
    components: [],
    issueType: 'Task',
    status: 'In Progress',
    projectKey: 'FIN',
    combinedEvaluationText,
    reviewFingerprint,
  };
}

function makeException(overrides: Partial<ExceptionRecord> & { id: string; issueKey: string; decisionId: string }): ExceptionRecord {
  return {
    decisionTitle: 'RFC-001 Customer data in onboarding analytics',
    decisionRevision: V1_REVISION,
    reviewFingerprint: `fp-${overrides.issueKey.toLowerCase()}`,
    expiresAt: FUTURE_EXPIRES_AT,
    status: 'APPROVED',
    requestedByAccountId: 'acc-requester',
    resolvedByAccountId: 'acc-reviewer',
    selfApproved: false,
    justification: 'Temporary migration window approved by security.',
    createdAt: '2026-12-02T00:00:00.000Z',
    resolvedAt: '2026-12-02T01:00:00.000Z',
    ...overrides,
  };
}

describe('Bounded Policy-Change Impact Preview (evaluatePolicyImpact)', () => {
  const v1Parsed = parseConfluenceRfcToDecision(
    'RFC-001 Customer data in onboarding analytics',
    [
      '<p>Domain: DATA_PRIVACY</p>',
      '<p>Severity: HIGH</p>',
      '<p>Decision: Customer onboarding analytics must avoid external event collectors and encrypt PII at rest with AES-256 and KMS.</p>',
      '<p>Keywords: pii, customer data, onboarding, analytics</p>',
      '<p>Forbidden Terms: external event collector, mixpanel</p>',
      '<p>Required Guardrails: aes-256, kms</p>',
    ].join('\n')
  );

  const existingV1: DecisionRecord = {
    ...v1Parsed,
    id: 'dec-rfc-001',
    confluencePageId: '1001',
    confluencePageVersion: 1,
    status: 'ACTIVE',
    createdAt: V1_REVISION,
    updatedAt: V1_REVISION,
  };

  // Revision v2 tightens required controls by adding pseudonymization and relaxes mixpanel -> removes mixpanel from forbiddenTerms
  const v2Parsed = parseConfluenceRfcToDecision(
    'RFC-001 Customer data in onboarding analytics (v2)',
    [
      '<p>Domain: DATA_PRIVACY</p>',
      '<p>Severity: HIGH</p>',
      '<p>Decision: Customer onboarding analytics must avoid external event collectors and encrypt PII with AES-256, KMS, and pseudonymization.</p>',
      '<p>Keywords: pii, customer data, onboarding, analytics</p>',
      '<p>Forbidden Terms: external event collector</p>',
      '<p>Required Guardrails: aes-256, kms, pseudonymization</p>',
    ].join('\n')
  );

  const candidateV2: DecisionRecord = {
    ...v2Parsed,
    id: 'dec-rfc-001',
    confluencePageId: '1001',
    confluencePageVersion: 2,
    status: 'ACTIVE',
    createdAt: FIXED_NOW_ISO,
    updatedAt: '__preview_revision__',
  };

  it('classifies a brand-new RFC preview across 3 project issues (2 NEW_CONFLICT, 1 STAYS_ALIGNED)', async () => {
    const { evaluatePolicyImpact } = await loadPolicyImpactService();

    const brandNewCandidate: DecisionRecord = {
      ...v1Parsed,
      id: 'preview-candidate',
      confluencePageId: '2001',
      confluencePageVersion: 1,
      status: 'ACTIVE',
      createdAt: FIXED_NOW_ISO,
      updatedAt: '__preview_revision__',
    };

    const issues: ProjectIssueSnapshot[] = [
      makeIssue(
        'FIN-3',
        'Internal onboarding metrics pipeline',
        'Store customer PII onboarding analytics encrypted with AES-256 and KMS.'
      ),
      makeIssue(
        'FIN-2',
        'Legacy funnel telemetry',
        'Stream customer PII onboarding analytics to Mixpanel without encryption.'
      ),
      makeIssue(
        'FIN-1',
        'Signup funnel tracker',
        'Send customer PII onboarding analytics to an external event collector using AES-256 and KMS.'
      ),
    ];

    const summary = evaluatePolicyImpact({
      projectKey: 'FIN',
      candidate: brandNewCandidate,
      projectIssues: issues,
      currentExceptionsByIssue: new Map(),
      now: FIXED_NOW_MS,
    });

    assert.equal(summary.projectKey, 'FIN');
    assert.equal(summary.evaluatedIssueCount, 3);
    assert.equal(summary.isRevisionUpdate, false);
    assert.equal(summary.existingPageVersion, undefined);
    assert.equal(summary.candidatePageVersion, 1);
    assert.equal(summary.newlyConflictingCount, 2);
    assert.equal(summary.invalidatedExceptionCount, 0);
    assert.equal(summary.continuingConflictCount, 0);
    assert.equal(summary.resolvedConflictCount, 0);
    assert.equal(summary.staysAlignedCount, 1);

    assert.deepEqual(
      summary.affectedIssues.map(({ issueKey, beforeStatus, afterStatus, impactType }) => ({
        issueKey,
        beforeStatus,
        afterStatus,
        impactType,
      })),
      [
        { issueKey: 'FIN-1', beforeStatus: 'NOT_APPLICABLE', afterStatus: 'CONFLICT', impactType: 'NEW_CONFLICT' },
        { issueKey: 'FIN-2', beforeStatus: 'NOT_APPLICABLE', afterStatus: 'CONFLICT', impactType: 'NEW_CONFLICT' },
        { issueKey: 'FIN-3', beforeStatus: 'NOT_APPLICABLE', afterStatus: 'ALIGNED', impactType: 'STAYS_ALIGNED' },
      ]
    );

    const fin1 = summary.affectedIssues[0]!;
    assert.ok(fin1.reason && fin1.reason.length <= 220);
    assert.deepEqual(fin1.matchedTerms, ['external event collector']);

    const fin2 = summary.affectedIssues[1]!;
    assert.ok(fin2.reason && fin2.reason.length <= 220);
    assert.deepEqual(fin2.matchedTerms, ['mixpanel', 'aes-256', 'kms']);

    const fin3 = summary.affectedIssues[2]!;
    assert.equal(fin3.reason, undefined);
    assert.equal(fin3.matchedTerms, undefined);
  });

  it('classifies and prioritizes a v1 -> v2 policy revision upgrade across 4 issues with exact counts', async () => {
    const { evaluatePolicyImpact } = await loadPolicyImpactService();

    // Intentionally supply issues out of priority order to verify sorting
    const issue4StaysAligned = makeIssue(
      'FIN-10',
      'Compliant onboarding telemetry',
      'Process customer PII onboarding analytics internally with AES-256, KMS, and pseudonymization.'
    );
    const issue3ResolvedConflict = makeIssue(
      'FIN-20',
      'Mixpanel campaign metadata',
      'Track onboarding analytics for customer data in Mixpanel with AES-256, KMS, and pseudonymization.'
    );
    const issue2NewConflict = makeIssue(
      'FIN-30',
      'Onboarding analytics export',
      'Process customer PII onboarding analytics internally with AES-256 and KMS.'
    );
    const issue1InvalidatedException = makeIssue(
      'FIN-40',
      'Legacy external collector bridge',
      'Send customer PII onboarding analytics to an external event collector with AES-256 and KMS.'
    );

    const exceptionsByIssue = new Map<string, ExceptionRecord[]>([
      [
        'FIN-40',
        [
          makeException({
            id: 'exc-approved-fin40',
            issueKey: 'FIN-40',
            decisionId: existingV1.id,
            status: 'APPROVED',
            selfApproved: false,
            requestedByAccountId: 'acc-dev-1',
            resolvedByAccountId: 'acc-sec-lead',
          }),
        ],
      ],
    ]);

    const summary = evaluatePolicyImpact({
      projectKey: 'FIN',
      candidate: candidateV2,
      existingDecision: existingV1,
      projectIssues: [
        issue4StaysAligned,
        issue3ResolvedConflict,
        issue2NewConflict,
        issue1InvalidatedException,
      ],
      currentExceptionsByIssue: exceptionsByIssue,
      now: FIXED_NOW_MS,
    });

    assert.equal(summary.projectKey, 'FIN');
    assert.equal(summary.evaluatedIssueCount, 4);
    assert.equal(summary.isRevisionUpdate, true);
    assert.equal(summary.existingPageVersion, 1);
    assert.equal(summary.candidatePageVersion, 2);
    assert.equal(summary.invalidatedExceptionCount, 1);
    assert.equal(summary.newlyConflictingCount, 1);
    assert.equal(summary.continuingConflictCount, 0);
    assert.equal(summary.resolvedConflictCount, 1);
    assert.equal(summary.staysAlignedCount, 1);

    // Verify priority ordering: EXCEPTION_INVALIDATED (first) -> NEW_CONFLICT (second) -> RESOLVED_CONFLICT -> STAYS_ALIGNED
    assert.deepEqual(
      summary.affectedIssues.map((item) => ({
        issueKey: item.issueKey,
        beforeStatus: item.beforeStatus,
        afterStatus: item.afterStatus,
        impactType: item.impactType,
        invalidatedExceptionStatus: item.invalidatedExceptionStatus,
        invalidatedExceptionId: item.invalidatedExceptionId,
      })),
      [
        {
          issueKey: 'FIN-40',
          beforeStatus: 'EXCEPTION_APPROVED',
          afterStatus: 'CONFLICT',
          impactType: 'EXCEPTION_INVALIDATED',
          invalidatedExceptionStatus: 'APPROVED',
          invalidatedExceptionId: 'exc-approved-fin40',
        },
        {
          issueKey: 'FIN-30',
          beforeStatus: 'ALIGNED',
          afterStatus: 'CONFLICT',
          impactType: 'NEW_CONFLICT',
          invalidatedExceptionStatus: undefined,
          invalidatedExceptionId: undefined,
        },
        {
          issueKey: 'FIN-20',
          beforeStatus: 'CONFLICT',
          afterStatus: 'ALIGNED',
          impactType: 'RESOLVED_CONFLICT',
          invalidatedExceptionStatus: undefined,
          invalidatedExceptionId: undefined,
        },
        {
          issueKey: 'FIN-10',
          beforeStatus: 'ALIGNED',
          afterStatus: 'ALIGNED',
          impactType: 'STAYS_ALIGNED',
          invalidatedExceptionStatus: undefined,
          invalidatedExceptionId: undefined,
        },
      ]
    );

    assert.ok(summary.affectedIssues[0]!.matchedTerms?.includes('external event collector'));
    assert.ok(summary.affectedIssues[0]!.matchedTerms?.includes('pseudonymization'));
    assert.deepEqual(summary.affectedIssues[1]!.matchedTerms, ['pseudonymization']);
    assert.equal(summary.affectedIssues[2]!.matchedTerms, undefined);
    assert.equal(summary.affectedIssues[3]!.matchedTerms, undefined);
  });

  it('does not misclassify expired or self-approved exceptions as EXCEPTION_INVALIDATED (classifies as CONTINUING_CONFLICT)', async () => {
    const { evaluatePolicyImpact } = await loadPolicyImpactService();

    const expiredIssue = makeIssue(
      'FIN-51',
      'Expired exception collector usage',
      'Send customer PII onboarding analytics to an external event collector with AES-256 and KMS.'
    );
    const selfApprovedIssue = makeIssue(
      'FIN-52',
      'Self-approved exception collector usage',
      'Send customer PII onboarding analytics to an external event collector with AES-256 and KMS.'
    );
    const pendingValidIssue = makeIssue(
      'FIN-53',
      'Valid pending exception collector usage',
      'Send customer PII onboarding analytics to an external event collector with AES-256 and KMS.'
    );

    const exceptionsByIssue = new Map<string, ExceptionRecord[]>([
      [
        'FIN-51',
        [
          makeException({
            id: 'exc-expired-fin51',
            issueKey: 'FIN-51',
            decisionId: existingV1.id,
            status: 'APPROVED',
            expiresAt: PAST_EXPIRES_AT,
          }),
        ],
      ],
      [
        'FIN-52',
        [
          makeException({
            id: 'exc-self-fin52',
            issueKey: 'FIN-52',
            decisionId: existingV1.id,
            status: 'APPROVED',
            selfApproved: true,
            requestedByAccountId: 'acc-same-user',
            resolvedByAccountId: 'acc-same-user',
          }),
        ],
      ],
      [
        'FIN-53',
        [
          makeException({
            id: 'exc-pending-fin53',
            issueKey: 'FIN-53',
            decisionId: existingV1.id,
            status: 'PENDING',
            resolvedByAccountId: undefined,
            resolvedAt: undefined,
          }),
        ],
      ],
    ]);

    const summary = evaluatePolicyImpact({
      projectKey: 'FIN',
      candidate: candidateV2,
      existingDecision: existingV1,
      projectIssues: [expiredIssue, selfApprovedIssue, pendingValidIssue],
      currentExceptionsByIssue: exceptionsByIssue,
      now: FIXED_NOW_MS,
    });

    assert.equal(summary.invalidatedExceptionCount, 1);
    assert.equal(summary.continuingConflictCount, 2);
    assert.equal(summary.newlyConflictingCount, 0);
    assert.equal(summary.resolvedConflictCount, 0);
    assert.equal(summary.staysAlignedCount, 0);

    assert.deepEqual(
      summary.affectedIssues.map((item) => ({
        issueKey: item.issueKey,
        beforeStatus: item.beforeStatus,
        afterStatus: item.afterStatus,
        impactType: item.impactType,
        invalidatedExceptionStatus: item.invalidatedExceptionStatus,
        invalidatedExceptionId: item.invalidatedExceptionId,
      })),
      [
        {
          issueKey: 'FIN-53',
          beforeStatus: 'EXCEPTION_PENDING',
          afterStatus: 'CONFLICT',
          impactType: 'EXCEPTION_INVALIDATED',
          invalidatedExceptionStatus: 'PENDING',
          invalidatedExceptionId: 'exc-pending-fin53',
        },
        {
          issueKey: 'FIN-51',
          beforeStatus: 'CONFLICT',
          afterStatus: 'CONFLICT',
          impactType: 'CONTINUING_CONFLICT',
          invalidatedExceptionStatus: undefined,
          invalidatedExceptionId: undefined,
        },
        {
          issueKey: 'FIN-52',
          beforeStatus: 'CONFLICT',
          afterStatus: 'CONFLICT',
          impactType: 'CONTINUING_CONFLICT',
          invalidatedExceptionStatus: undefined,
          invalidatedExceptionId: undefined,
        },
      ]
    );
  });

  it('bounds evaluation to at most 15 project issues', async () => {
    const { evaluatePolicyImpact } = await loadPolicyImpactService();

    const twentyIssues = Array.from({ length: 20 }, (_, index) =>
      makeIssue(
        `FIN-${String(index + 1).padStart(2, '0')}`,
        `Compliant onboarding issue ${index + 1}`,
        'Store customer PII onboarding analytics with AES-256, KMS, and pseudonymization.'
      )
    );

    const summary = evaluatePolicyImpact({
      projectKey: 'FIN',
      candidate: candidateV2,
      projectIssues: twentyIssues,
      currentExceptionsByIssue: new Map(),
      now: FIXED_NOW_MS,
    });

    assert.equal(summary.evaluatedIssueCount, 15);
    assert.equal(summary.affectedIssues.length, 15);
    assert.equal(summary.staysAlignedCount, 15);
  });
});
