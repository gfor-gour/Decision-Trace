import assert from 'node:assert/strict';
import { test } from 'node:test';
import { kvs } from '@forge/kvs';
import {
  compactScanForStorage,
  createDecision,
  createException,
  listScanResultsForIssues,
  resolveException,
  saveScanResult,
  withdrawException,
} from '../src/storage/decisionStore.ts';
import type { AuditEvent } from '../src/types/audit.ts';
import type { ExceptionRecord, MatchedDecision, ScanResult } from '../src/types/scan.ts';

// Exercise the pinned SDK transaction builder and replace its transport at the network boundary.
const transport = kvs['storageApi'];
interface TransactionCondition {
  condition: string;
  property: string;
  values: unknown[];
}

interface Transaction {
  set?: Array<{
    key: string;
    entityName?: string;
    value: unknown;
    conditions?: { and?: TransactionCondition[]; or?: TransactionCondition[] };
  }>;
  check?: Array<{
    key: string;
    entityName?: string;
    conditions?: { and?: TransactionCondition[]; or?: TransactionCondition[] };
  }>;
}
const requester = { accountId: 'synthetic-requester', displayName: 'Policy Requester' };
const reviewer = { accountId: 'synthetic-reviewer', displayName: 'Policy Reviewer' };
const request = {
  issueKey: 'FIN-1',
  decisionId: 'dec-synthetic',
  decisionTitle: 'Export approval',
  requestedByAccountId: requester.accountId,
  requestedByDisplayName: requester.displayName,
  justification: 'A temporary exception is needed for the approved test window.',
  decisionRevision: '2026-12-08T00:00:00.000Z',
  reviewFingerprint: 'synthetic-fingerprint',
};

test('registers the policy row, active index and audit in one conditional transaction', async (t) => {
  t.mock.method(transport, 'getEntity', async () => ({ token: 'current', activeIds: ['dec-existing'] }));
  const transact = t.mock.method(transport, 'transact', async (transaction: Transaction) => {
    const registry = transaction.set?.find((write) => write.key === 'registry');
    assert.deepEqual(registry?.conditions?.and?.[0], {
      condition: 'EQUAL_TO', property: 'token', values: ['current'],
    });
    assert.equal(registry?.entityName, 'governance-state');
  });

  const decision = await createDecision({
    title: 'Export approval', constraintSummary: 'Require case-by-case review.', keywords: ['export'],
    requiredTerms: ['review'], domain: 'FINTECH', severity: 'HIGH', ownerAccountId: reviewer.accountId,
  }, { actorAccountId: reviewer.accountId });
  const transaction: Transaction = transact.mock.calls[0].arguments[0];
  const writes = transaction.set ?? [];
  assert.equal(transact.mock.callCount(), 1);
  assert.equal(writes.length, 3);
  assert.ok(writes.some((write) => write.key === `decision:${decision.id}`));
  assert.ok(writes.some((write) => write.key.startsWith('audit:')));
  assert.deepEqual((writes.find((write) => write.key === 'registry')?.value as { activeIds: string[] }).activeIds, [
    'dec-existing', decision.id,
  ]);
});

test('concurrent requests for the same revision share one pending exception', async (t) => {
  let record: ExceptionRecord | undefined;
  t.mock.method(transport, 'get', async () => record);
  t.mock.method(transport, 'getEntity', async () => record && ({ token: record.id, expiresAt: record.expiresAt }));
  const transact = t.mock.method(transport, 'transact', async (transaction: Transaction) => {
    const writes = transaction.set ?? [];
    const scope = writes.find((write) => write.key.startsWith('exception-scope:'));
    assert.deepEqual(scope?.conditions?.or?.map((condition) => condition.condition), ['NOT_EXISTS', 'LESS_THAN_EQUAL_TO']);
    if (record) throw new Error('Synthetic conditional transaction conflict');
    assert.equal(writes.filter((write) => write.key.startsWith('audit')).length, 2);
    record = writes.find((write) => write.key.startsWith('exception:'))?.value as ExceptionRecord;
  });

  const results = await Promise.all([createException(request), createException(request)]);
  assert.equal(transact.mock.callCount(), 2);
  assert.equal(results.filter((result) => result.created).length, 1);
  assert.equal(results[0].record.id, results[1].record.id);
  assert.ok(Date.parse(results[0].record.expiresAt ?? '') > Date.parse(results[0].record.createdAt));
});

test('one reviewer wins concurrent decisions and the state and both audit rows commit together', async (t) => {
  const pending: ExceptionRecord = {
    ...request,
    id: 'exc-synthetic',
    status: 'PENDING',
    createdAt: '2026-12-08T00:00:00.000Z',
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
  };
  let current = pending;
  t.mock.method(transport, 'get', async () => current);
  const transact = t.mock.method(transport, 'transact', async (transaction: Transaction) => {
    const writes = transaction.set ?? [];
    const scope = writes.find((write) => write.key.startsWith('exception-scope:'));
    assert.deepEqual(scope?.conditions?.and?.slice(0, 2).map(({ property, values }) => [property, values[0]]), [
      ['token', pending.id], ['state', 'PENDING'],
    ]);
    if (current.status !== 'PENDING') throw new Error('Synthetic conditional transaction conflict');
    assert.equal(writes.filter((write) => write.key.startsWith('audit')).length, 2);
    current = writes.find((write) => write.key.startsWith('exception:'))?.value as ExceptionRecord;
  });

  await assert.rejects(resolveException(pending, 'APPROVED', requester), /valid review scope/);
  const results = await Promise.all([
    resolveException(pending, 'APPROVED', reviewer),
    resolveException(pending, 'REJECTED', reviewer),
  ]);
  assert.equal(transact.mock.callCount(), 2);
  assert.equal(results.filter((result) => result.resolved).length, 1);
  assert.deepEqual(results.map((result) => result.record.status), ['APPROVED', 'APPROVED']);
});

test('saveScanResult succeeds cleanly on an empty registry using conditional set(notExists) instead of check', async (t) => {
  const emptyVersion = '1970-01-01T00:00:00.000Z';
  const scan: ScanResult = {
    issueKey: 'fin-10',
    issueUpdatedAt: '2026-12-08T01:00:00.000Z',
    registryVersion: emptyVersion,
    status: 'NO_POLICIES',
    matchedDecisions: [],
    activeExceptionIds: [],
    exceptions: [],
    graphContext: {
      available: false,
      source: 'REST_FALLBACK',
      echoOk: false,
      relatedPages: [],
      relatedIssues: [],
      teams: [],
      pageOwners: [],
      queriedAt: '2026-12-08T01:00:00.000Z',
    },
    evaluatedDecisionCount: 0,
    scannedAt: '2026-12-08T01:00:00.000Z',
    triggeredBy: 'TRIGGER',
  };

  t.mock.method(transport, 'getEntity', async () => undefined);
  t.mock.method(transport, 'get', async () => undefined);
  let captured: Transaction | undefined;
  const transact = t.mock.method(transport, 'transact', async (transaction: Transaction) => {
    captured = transaction;
  });

  const saved = await saveScanResult(scan);
  assert.equal(saved, true);
  assert.equal(transact.mock.callCount(), 1);
  assert.ok(captured);
  assert.equal(captured.check?.length ?? 0, 0);

  const writes = captured.set ?? [];
  const registryWrite = writes.find((write) => write.key === 'registry');
  assert.ok(registryWrite);
  assert.equal(registryWrite.entityName, 'governance-state');
  assert.deepEqual(registryWrite.value, { token: emptyVersion });
  assert.equal(registryWrite.conditions?.and?.[0]?.condition, 'NOT_EXISTS');
  assert.equal(registryWrite.conditions?.and?.[0]?.property, 'token');

  const scanStateWrite = writes.find((write) => write.key === 'scan:FIN-10');
  assert.ok(scanStateWrite);
  assert.equal(scanStateWrite.entityName, 'governance-state');
  const resultWrite = writes.find((write) => write.key === 'result:FIN-10');
  assert.ok(resultWrite);
  assert.equal((resultWrite.value as ScanResult).issueKey, 'FIN-10');
});

test('withdrawException enforces atomic CAS, requester-only access, and clean already-resolved handling', async (t) => {
  const pending: ExceptionRecord = {
    ...request,
    id: 'exc-withdraw-1',
    status: 'PENDING',
    createdAt: '2026-12-08T00:00:00.000Z',
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
  };

  let current = pending;
  let capturedAudits: AuditEvent[] = [];
  t.mock.method(transport, 'get', async () => current);
  const transact = t.mock.method(transport, 'transact', async (transaction: Transaction) => {
    const writes = transaction.set ?? [];
    const scope = writes.find((write) => write.key.startsWith('exception-scope:'));
    assert.deepEqual(
      scope?.conditions?.and?.slice(0, 2).map(({ property, values }) => [property, values[0]]),
      [
        ['token', pending.id],
        ['state', 'PENDING'],
      ]
    );
    assert.equal(scope?.conditions?.and?.[2]?.condition, 'GREATER_THAN');
    if (current.status !== 'PENDING') throw new Error('Synthetic CAS conflict');
    capturedAudits = writes
      .filter((write) => write.key.startsWith('audit'))
      .map((write) => write.value as AuditEvent);
    current = writes.find((write) => write.key.startsWith('exception:'))?.value as ExceptionRecord;
  });

  // Non-requester cannot withdraw
  await assert.rejects(withdrawException(pending, reviewer), /Only the requester can withdraw/);
  assert.equal(transact.mock.callCount(), 0);

  // Requester atomically withdraws their PENDING exception
  const first = await withdrawException(pending, requester);
  assert.equal(first.withdrawn, true);
  assert.equal(first.record.status, 'WITHDRAWN');
  assert.equal(first.record.resolvedByAccountId, requester.accountId);
  assert.equal(transact.mock.callCount(), 1);
  assert.equal(capturedAudits.length, 2);
  assert.ok(capturedAudits.every((ev) => ev.eventType === 'EXCEPTION_WITHDRAWN'));

  // Withdrawing an already-resolved record returns cleanly without a transaction
  const alreadyResolved = await withdrawException(first.record, requester);
  assert.equal(alreadyResolved.withdrawn, false);
  assert.equal(alreadyResolved.record.status, 'WITHDRAWN');
  assert.equal(transact.mock.callCount(), 1);

  // Stale concurrent PENDING attempt loses CAS and returns current WITHDRAWN record cleanly
  const staleRace = await withdrawException(pending, requester);
  assert.equal(staleRace.withdrawn, false);
  assert.equal(staleRace.record.status, 'WITHDRAWN');
  assert.equal(transact.mock.callCount(), 2);
});

test('listScanResultsForIssues deduplicates keys and loads snapshots via batchGet', async (t) => {
  const makeScan = (issueKey: string): ScanResult => ({
    issueKey,
    status: 'ALIGNED',
    matchedDecisions: [],
    activeExceptionIds: [],
    exceptions: [],
    graphContext: {
      available: false,
      source: 'REST_FALLBACK',
      echoOk: false,
      relatedPages: [],
      relatedIssues: [],
      teams: [],
      pageOwners: [],
      queriedAt: '2026-12-08T00:00:00.000Z',
    },
    evaluatedDecisionCount: 1,
    scannedAt: '2026-12-08T00:00:00.000Z',
    triggeredBy: 'TRIGGER',
  });

  const stored = new Map<string, ScanResult>([
    ['result:FIN-1', makeScan('FIN-1')],
    ['result:FIN-2', makeScan('FIN-2')],
  ]);

  const requestedChunks: string[][] = [];
  const batchGet = t.mock.method(
    transport,
    'batchGet',
    async (items: Array<{ key: string }>) => {
      requestedChunks.push(items.map((item) => item.key));
      const successfulKeys = items.flatMap((item) => {
        const value = stored.get(item.key);
        return value ? [{ key: item.key, value }] : [];
      });
      return { successfulKeys, failedKeys: [] };
    }
  );

  const scans = await listScanResultsForIssues(['fin-1', 'FIN-1', 'FIN-2', 'bad-key', 'FIN-3']);
  assert.equal(batchGet.mock.callCount(), 1);
  assert.deepEqual(requestedChunks, [['result:FIN-1', 'result:FIN-2', 'result:FIN-3']]);
  assert.deepEqual(scans.map((scan) => scan.issueKey), ['FIN-1', 'FIN-2']);

  const emptyScans = await listScanResultsForIssues(['not valid']);
  assert.deepEqual(emptyScans, []);
  assert.equal(batchGet.mock.callCount(), 1);
});

test('compactScanForStorage bounds payload size, preserves metadata, and strips user-derived graph fields', () => {
  const hugeReason = 'Violates encryption and residency policy. '.repeat(45);
  const findings: MatchedDecision[] = Array.from({ length: 35 }, (_, idx) => ({
    decisionId: `dec-massive-${String(idx + 1).padStart(2, '0')}`,
    decisionRevision: '2026-12-08T00:00:00.000Z',
    decisionTitle: `RFC-${idx + 1}: Massive Governance Policy ${'X'.repeat(180)}`,
    domain: 'DATA_PRIVACY',
    severity: 'HIGH',
    matchType: 'MISSING_REQUIRED_GUARDRAIL',
    confidenceScore: 84,
    matchedTopicTerms: Array.from({ length: 14 }, (__, j) => `topic-term-${j}`),
    matchedForbiddenTerms: Array.from({ length: 14 }, (__, j) => `forbidden-term-${j}`),
    missingRequiredTerms: Array.from({ length: 14 }, (__, j) => `required-control-${j}`),
    reason: hugeReason,
    findings: [
      {
        matchType: 'MISSING_REQUIRED_GUARDRAIL',
        terms: Array.from({ length: 12 }, (__, j) => `control-${j}`),
        evidence: Array.from({ length: 12 }, (__, j) => `evidence-${j}-${'E'.repeat(150)}`),
        reason: hugeReason,
      },
    ],
    confluencePageId: `${10000 + idx}`,
    confluenceUrl: `https://example.atlassian.net/wiki/spaces/COMP/pages/${10000 + idx}`,
    ownerAccountId: 'acc-owner-1',
    ownerDisplayName: 'Priya Nair',
    ownerTeamNames: ['Security Architecture'],
    contributorNames: ['Alex Chen'],
    graphProvenance: 'Teamwork Graph: Owner Priya Nair (Security Architecture)',
  }));

  const massiveScan: ScanResult = {
    issueKey: 'fin-99',
    issueId: '10099',
    issueUpdatedAt: '2026-12-08T02:00:00.000Z',
    issueSummary: 'Massive multi-policy compliance review '.repeat(12),
    status: 'EXCEPTION',
    exceptionState: 'PENDING',
    matchedDecisions: findings,
    activeExceptionIds: ['exc-101', 'exc-102'],
    exceptions: [
      {
        id: 'exc-101',
        issueKey: 'FIN-99',
        decisionId: 'dec-massive-01',
        decisionTitle: 'RFC-1',
        status: 'PENDING',
        requestedByAccountId: requester.accountId,
        justification: 'Temporary exception under review.',
        decisionRevision: '2026-12-08T00:00:00.000Z',
        reviewFingerprint: 'fp-massive',
        createdAt: '2026-12-08T00:00:00.000Z',
      },
    ],
    graphContext: {
      available: true,
      source: 'TEAMWORK_GRAPH',
      echoOk: true,
      relatedPages: [
        {
          ari: 'ari:cloud:confluence:site-1:page/10000',
          id: '10000',
          type: 'ConfluencePage',
          title: 'RFC-1',
        },
      ],
      relatedIssues: [
        {
          ari: 'ari:cloud:jira:site-1:issue/10099',
          id: '10099',
          type: 'JiraWorkItem',
          title: 'FIN-99',
        },
      ],
      teams: [
        {
          ari: 'ari:cloud:identity::team/team-sec-01',
          id: 'team-sec-01',
          type: 'AtlassianTeam',
          title: 'Security Architecture',
        },
      ],
      pageOwners: [
        {
          ari: 'ari:cloud:identity::user/acc-owner-1',
          id: 'acc-owner-1',
          type: 'AtlassianUser',
          title: 'Priya Nair',
        },
      ],
      pageContributors: [
        {
          ari: 'ari:cloud:identity::user/acc-contrib-1',
          id: 'acc-contrib-1',
          type: 'AtlassianUser',
          title: 'Alex Chen',
        },
      ],
      escalationPathCount: 1,
      diagnosticNote: 'Teamwork Graph resolved 1 owner(s) and 1 related team(s).',
      queriedAt: '2026-12-08T02:00:00.000Z',
    },
    evaluatedDecisionCount: 42,
    registryVersion: '2026-12-08T01:30:00.000Z/rev-9',
    reviewFingerprint: 'fp-massive',
    evaluatorVersion: '2.0.0',
    scannedAt: '2026-12-08T02:00:00.000Z',
    triggeredBy: 'TRIGGER',
  };

  const compacted = compactScanForStorage(massiveScan);
  assert.ok(Buffer.byteLength(JSON.stringify(compacted), 'utf8') <= 180_000);
  assert.equal(compacted.issueKey, 'FIN-99');
  assert.equal(compacted.findingsTruncated, true);
  assert.equal(compacted.totalFindingCount, 35);
  assert.equal(compacted.status, 'EXCEPTION');
  assert.equal(compacted.exceptionState, 'PENDING');
  assert.equal(compacted.evaluatedDecisionCount, 42);
  assert.deepEqual(compacted.activeExceptionIds, ['exc-101', 'exc-102']);
  assert.equal(compacted.evaluatorVersion, '2.0.0');
  assert.equal(compacted.registryVersion, '2026-12-08T01:30:00.000Z/rev-9');
  assert.deepEqual(compacted.exceptions, []);
  assert.equal(compacted.graphContext.available, false);
  assert.equal(compacted.graphContext.source, 'REST_FALLBACK');
  assert.deepEqual(compacted.graphContext.relatedPages, []);
  assert.deepEqual(compacted.graphContext.relatedIssues, []);
  assert.deepEqual(compacted.graphContext.teams, []);
  assert.deepEqual(compacted.graphContext.pageOwners, []);
  assert.equal(compacted.graphContext.pageContributors, undefined);
  assert.equal(compacted.graphContext.diagnosticNote, undefined);
  assert.ok(compacted.matchedDecisions.length > 0 && compacted.matchedDecisions.length <= 20);
  for (const match of compacted.matchedDecisions) {
    assert.equal(match.ownerTeamNames, undefined);
    assert.equal(match.contributorNames, undefined);
    assert.equal(match.graphProvenance, undefined);
  }

  const tight = compactScanForStorage(massiveScan, 4_000);
  assert.ok(Buffer.byteLength(JSON.stringify(tight), 'utf8') <= 4_000);
  assert.equal(tight.findingsTruncated, true);
  assert.equal(tight.totalFindingCount, 35);
  assert.equal(tight.status, 'EXCEPTION');
  assert.equal(tight.exceptionState, 'PENDING');
  assert.equal(tight.evaluatedDecisionCount, 42);
  assert.deepEqual(tight.activeExceptionIds, ['exc-101', 'exc-102']);
  assert.equal(tight.evaluatorVersion, '2.0.0');
  assert.equal(tight.registryVersion, '2026-12-08T01:30:00.000Z/rev-9');
  assert.equal(tight.graphContext.available, false);
  assert.deepEqual(tight.graphContext.teams, []);
  assert.deepEqual(tight.graphContext.pageOwners, []);
});

test('compactScanForStorage preserves all 35 allMatchedDecisionRefs even when matchedDecisions is truncated or squeezed under 4_000 bytes', () => {
  const revision = '2026-12-08T00:00:00.000Z';
  const findings: MatchedDecision[] = Array.from({ length: 35 }, (_, idx) => ({
    decisionId: `dec-ref-${String(idx + 1).padStart(2, '0')}`,
    decisionRevision: revision,
    decisionTitle: `RFC-${idx + 1}: Policy ${'Z'.repeat(120)}`,
    domain: 'DATA_PRIVACY',
    severity: 'HIGH',
    matchType: 'MISSING_REQUIRED_GUARDRAIL',
    confidenceScore: 84,
    matchedTopicTerms: ['pii', 'telemetry'],
    matchedForbiddenTerms: [],
    missingRequiredTerms: ['kms', 'aes-256'],
    reason: 'Missing required encryption guardrails. '.repeat(20),
  }));
  const expectedRefs = findings.map(({ decisionId, decisionRevision }) => ({
    decisionId,
    decisionRevision,
  }));

  const scan: ScanResult = {
    issueKey: 'FIN-135',
    issueUpdatedAt: '2026-12-08T02:00:00.000Z',
    status: 'CONFLICT',
    matchedDecisions: findings,
    activeExceptionIds: [],
    exceptions: [],
    graphContext: {
      available: false,
      source: 'REST_FALLBACK',
      echoOk: false,
      relatedPages: [],
      relatedIssues: [],
      teams: [],
      pageOwners: [],
      queriedAt: '2026-12-08T02:00:00.000Z',
    },
    evaluatedDecisionCount: 35,
    registryVersion: '2026-12-08T01:30:00.000Z/rev-35',
    reviewFingerprint: 'fp-35-findings',
    evaluatorVersion: '2.0.0',
    scannedAt: '2026-12-08T02:00:00.000Z',
    triggeredBy: 'TRIGGER',
  };

  const defaultCompacted = compactScanForStorage(scan);
  assert.ok(defaultCompacted.matchedDecisions.length <= 20);
  assert.equal(defaultCompacted.findingsTruncated, true);
  assert.equal(defaultCompacted.totalFindingCount, 35);
  assert.equal(defaultCompacted.allMatchedDecisionRefs?.length, 35);
  assert.deepEqual(defaultCompacted.allMatchedDecisionRefs, expectedRefs);

  const squeezed = compactScanForStorage(scan, 4_000);
  assert.ok(Buffer.byteLength(JSON.stringify(squeezed), 'utf8') <= 4_000);
  assert.ok(squeezed.matchedDecisions.length <= 20);
  assert.equal(squeezed.findingsTruncated, true);
  assert.equal(squeezed.totalFindingCount, 35);
  assert.equal(squeezed.allMatchedDecisionRefs?.length, 35);
  assert.deepEqual(squeezed.allMatchedDecisionRefs, expectedRefs);
});
