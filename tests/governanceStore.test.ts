import assert from 'node:assert/strict';
import { test } from 'node:test';
import { kvs } from '@forge/kvs';
import {
  createDecision,
  createException,
  listScanResultsForIssues,
  resolveException,
  saveScanResult,
  withdrawException,
} from '../src/storage/decisionStore.ts';
import type { AuditEvent } from '../src/types/audit.ts';
import type { ExceptionRecord, ScanResult } from '../src/types/scan.ts';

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
