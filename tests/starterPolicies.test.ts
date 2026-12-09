import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { describe, it, type TestContext } from 'node:test';
import api from '@forge/api';
import { kvs } from '@forge/kvs';
import { evaluateTextAgainstDecisions } from '../src/services/decisionEngine.ts';
import {
  createDecision,
  createDecisionsBatch,
  supersedeDecisionsBatch,
} from '../src/storage/decisionStore.ts';
import type { AuditEvent, CreateDecisionInput, DecisionRecord } from '../src/types/index.ts';

const transport = kvs['storageApi'];

interface TransactionCondition {
  condition: string;
  property: string;
  values?: unknown[];
}

interface TransactionWrite {
  key: string;
  entityName?: string;
  value: unknown;
  conditions?: { and?: TransactionCondition[]; or?: TransactionCondition[] };
}

interface Transaction {
  set?: TransactionWrite[];
  check?: Array<{
    key: string;
    entityName?: string;
    conditions?: { and?: TransactionCondition[]; or?: TransactionCondition[] };
  }>;
}

/**
 * Node's native ESM resolver requires explicit `.ts` extensions on relative imports,
 * whereas Forge's bundler resolves extensionless `./foo` imports inside `src/`.
 */
async function loadSrcModule<T>(specifier: string): Promise<T> {
  const hook = registerHooks({
    resolve(spec, context, nextResolve) {
      if (spec === '@forge/resolver' && context.parentURL?.includes('/src/')) {
        const resolved = nextResolve(spec, context);
        if ('url' in resolved) {
          return { url: `${resolved.url}?esm-interop`, shortCircuit: true };
        }
      }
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
    load(url, context, nextLoad) {
      if (url.endsWith('?esm-interop')) {
        const baseUrl = url.slice(0, -'?esm-interop'.length);
        return {
          format: 'module',
          shortCircuit: true,
          source: `import mod from ${JSON.stringify(baseUrl)}; export default mod.default ?? mod;`,
        };
      }
      return nextLoad(url, context);
    },
  });
  try {
    return (await import(specifier)) as T;
  } finally {
    hook.deregister();
  }
}

function createInMemoryKvsMock(t: TestContext) {
  const kv = new Map<string, unknown>();
  const entities = new Map<string, Record<string, unknown>>();
  const transactions: Transaction[] = [];

  const entityKey = (entityName: string, key: string) => `${entityName}:${key}`;

  t.mock.method(transport, 'get', async (req: { key: string }) => kv.get(req.key));
  t.mock.method(
    transport,
    'getEntity',
    async (req: { entityName: string; key: string }) => entities.get(entityKey(req.entityName, req.key))
  );
  t.mock.method(
    transport,
    'query',
    async (req: { where?: Array<{ values?: unknown[]; value?: unknown }> }) => {
      const prefix = String(req.where?.[0]?.values?.[0] ?? req.where?.[0]?.value ?? '');
      const results = [...kv.entries()]
        .filter(([key]) => key.startsWith(prefix))
        .map(([key, value]) => ({ key, value }));
      return { results };
    }
  );
  t.mock.method(transport, 'batchGet', async (items: Array<{ key: string }>) => {
    const successfulKeys = items.flatMap((item) => {
      const value = kv.get(item.key);
      return value !== undefined ? [{ key: item.key, value }] : [];
    });
    const failedKeys = items
      .filter((item) => !kv.has(item.key))
      .map((item) => ({ key: item.key }));
    return { successfulKeys, failedKeys };
  });

  const transact = t.mock.method(transport, 'transact', async (transaction: Transaction) => {
    transactions.push(transaction);
    const writes = transaction.set ?? [];

    // Validate all CAS conditions before mutating state.
    for (const write of writes) {
      if (!write.conditions?.and) continue;
      const current = write.entityName
        ? entities.get(entityKey(write.entityName, write.key))
        : (kv.get(write.key) as Record<string, unknown> | undefined);

      for (const cond of write.conditions.and) {
        const actual = current?.[cond.property];
        if (cond.condition === 'NOT_EXISTS' && actual !== undefined) {
          throw new Error('Synthetic conditional transaction conflict');
        }
        if (cond.condition === 'EQUAL_TO' && actual !== cond.values?.[0]) {
          throw new Error('Synthetic conditional transaction conflict');
        }
      }
    }

    // Apply writes atomically.
    for (const write of writes) {
      if (write.entityName) {
        entities.set(entityKey(write.entityName, write.key), write.value as Record<string, unknown>);
      } else {
        kv.set(write.key, write.value);
      }
    }
  });

  return { kv, entities, transactions, transact };
}

function mockJiraUser(
  t: TestContext,
  options: { accountId: string; displayName: string; isAdmin: boolean; canBrowse?: boolean }
) {
  const mockedUserClient = {
    requestJira: async (path: unknown) => {
      const url = typeof path === 'string' ? path : String((path as { value?: string })?.value ?? path);
      if (url.includes('/rest/api/3/myself')) {
        return {
          ok: true,
          status: 200,
          headers: new Headers(),
          json: async () => ({ accountId: options.accountId, displayName: options.displayName }),
        };
      }
      if (url.includes('/rest/api/3/mypermissions')) {
        const isBrowse = url.includes('BROWSE_PROJECTS');
        const permKey = isBrowse ? 'BROWSE_PROJECTS' : 'ADMINISTER';
        const allowed = isBrowse ? (options.canBrowse ?? true) : options.isAdmin;
        return {
          ok: true,
          status: 200,
          headers: new Headers(),
          json: async () => ({
            permissions: { [permKey]: { havePermission: allowed } },
          }),
        };
      }
      return {
        ok: false,
        status: 404,
        headers: new Headers(),
        json: async () => ({}),
      };
    },
  } as unknown as ReturnType<typeof api.asUser>;

  t.mock.method(api, 'asUser', () => mockedUserClient);
}

const SAMPLE_CONFLICT_SPEC =
  'Send customer onboarding PII (email and phone) to an external event collector (Mixpanel) for funnel metrics without encryption.';

const SAMPLE_ALIGNED_SPEC =
  'Record customer onboarding events in the internal analytics pipeline in eu-central-1 with pseudonymization, encrypted at rest with AES-256 and KMS, without using any external event collector.';

describe('Starter Policies Service & Batch Storage', () => {
  it('rejects non-admin callers cleanly without writing to KVS', async (t) => {
    const { loadStarterPolicies } = await loadSrcModule<
      typeof import('../src/services/starterPolicies.ts')
    >('../src/services/starterPolicies.ts');
    const { GovernanceError } = await loadSrcModule<
      typeof import('../src/services/governanceAuthorization.ts')
    >('../src/services/governanceAuthorization.ts');

    const store = createInMemoryKvsMock(t);
    mockJiraUser(t, { accountId: 'acc-dev-1', displayName: 'Regular Developer', isAdmin: false });

    await assert.rejects(
      loadStarterPolicies(),
      (error: unknown) => {
        assert.ok(error instanceof GovernanceError);
        assert.match(error.message, /Only Jira administrators can manage policies/i);
        return true;
      }
    );

    assert.equal(store.transact.mock.callCount(), 0);
    assert.equal(store.kv.size, 0);
    assert.equal(store.entities.size, 0);
  });

  it('loads all 3 starter policies atomically with audit events and registry update, and is idempotent on repeat calls', async (t) => {
    const { loadStarterPolicies, STARTER_POLICY_DEFINITIONS } = await loadSrcModule<
      typeof import('../src/services/starterPolicies.ts')
    >('../src/services/starterPolicies.ts');

    const store = createInMemoryKvsMock(t);
    mockJiraUser(t, { accountId: 'acc-admin-1', displayName: 'Priya Admin', isAdmin: true });

    // First call: creates all 3 atomically in a single transaction
    const first = await loadStarterPolicies();
    assert.equal(first.createdCount, 3);
    assert.equal(first.skippedCount, 0);
    assert.equal(first.alreadyLoaded, false);
    assert.equal(first.created.length, 3);
    assert.equal(store.transact.mock.callCount(), 1);

    const tx = store.transactions[0]!;
    const writes = tx.set ?? [];
    // 3 decisions + 3 audit rows + 1 governance-state registry update = 7 ops
    assert.equal(writes.length, 7);

    const decisionWrites = writes.filter((w) => w.key.startsWith('decision:'));
    const auditWrites = writes.filter((w) => w.key.startsWith('audit:'));
    const registryWrite = writes.find((w) => w.key === 'registry' && w.entityName === 'governance-state');

    assert.equal(decisionWrites.length, 3);
    assert.equal(auditWrites.length, 3);
    assert.ok(registryWrite);
    assert.equal(registryWrite.conditions?.and?.[0]?.condition, 'NOT_EXISTS');
    assert.equal(registryWrite.conditions?.and?.[0]?.property, 'token');

    const registryState = registryWrite.value as { token: string; activeIds: string[] };
    assert.deepEqual(
      registryState.activeIds,
      first.created.map((d) => d.id)
    );
    assert.ok(registryState.token.endsWith(`/${first.created[2]!.id}`));

    for (const [idx, decision] of first.created.entries()) {
      assert.equal(decision.title, STARTER_POLICY_DEFINITIONS[idx]!.title);
      assert.equal(decision.status, 'ACTIVE');
      assert.equal(decision.sourceTag, 'STARTER_PACK');
      assert.equal(decision.ownerAccountId, 'acc-admin-1');
      assert.equal(decision.ownerDisplayName, 'Priya Admin');
      assert.equal(decision.registeredByAccountId, 'acc-admin-1');
      const persisted = store.kv.get(`decision:${decision.id}`) as DecisionRecord | undefined;
      assert.equal(persisted?.sourceTag, 'STARTER_PACK');
    }

    for (const auditWrite of auditWrites) {
      const ev = auditWrite.value as AuditEvent;
      assert.equal(ev.eventType, 'DECISION_REGISTERED');
      assert.equal(ev.actorAccountId, 'acc-admin-1');
      assert.equal(ev.actorDisplayName, 'Priya Admin');
      assert.deepEqual(ev.metadata, { source: 'STARTER_PACK' });
    }

    // Second sequential call: completely idempotent with zero KVS writes
    const second = await loadStarterPolicies();
    assert.equal(second.createdCount, 0);
    assert.equal(second.skippedCount, 3);
    assert.equal(second.alreadyLoaded, true);
    assert.deepEqual(second.created, []);
    assert.equal(store.transact.mock.callCount(), 1);
  });

  it('converges with zero duplicates under concurrent double-click via CAS retry', async (t) => {
    const { STARTER_POLICY_DEFINITIONS } = await loadSrcModule<
      typeof import('../src/services/starterPolicies.ts')
    >('../src/services/starterPolicies.ts');

    const store = createInMemoryKvsMock(t);
    const inputs: CreateDecisionInput[] = STARTER_POLICY_DEFINITIONS.map((d) => ({
      ...d,
      keywords: [...d.keywords],
      forbiddenTerms: d.forbiddenTerms ? [...d.forbiddenTerms] : [],
      requiredTerms: d.requiredTerms ? [...d.requiredTerms] : [],
      requiredControlGroups: d.requiredControlGroups?.map((g) => [...g]),
      ownerAccountId: 'acc-admin-1',
      ownerDisplayName: 'Priya Admin',
      registeredByAccountId: 'acc-admin-1',
    }));
    const audit = {
      actorAccountId: 'acc-admin-1',
      actorDisplayName: 'Priya Admin',
      metadata: { source: 'STARTER_PACK' },
    };

    const [resA, resB] = await Promise.all([
      createDecisionsBatch(inputs, audit),
      createDecisionsBatch(inputs, audit),
    ]);

    const totalCreated = resA.created.length + resB.created.length;
    const totalSkipped = resA.skippedCount + resB.skippedCount;
    assert.equal(totalCreated, 3);
    assert.equal(totalSkipped, 3);

    const registry = store.entities.get('governance-state:registry') as
      | { token: string; activeIds: string[] }
      | undefined;
    assert.ok(registry);
    assert.equal(registry.activeIds.length, 3);

    const storedDecisions = [...store.kv.entries()]
      .filter(([key]) => key.startsWith('decision:'))
      .map(([, value]) => value as DecisionRecord);
    assert.equal(storedDecisions.length, 3);
  });

  it('validates inputs and deduplicates duplicate titles within a batch', async (t) => {
    const store = createInMemoryKvsMock(t);
    const audit = { actorAccountId: 'acc-admin-1', actorDisplayName: 'Priya Admin' };

    await assert.rejects(
      createDecisionsBatch(
        [
          {
            title: 'Invalid Empty Controls',
            constraintSummary: 'No controls defined.',
            keywords: ['pii'],
            forbiddenTerms: [],
            requiredTerms: [],
            domain: 'DATA_PRIVACY',
            severity: 'HIGH',
          },
        ],
        audit
      ),
      /at least one normalized control/i
    );

    await assert.rejects(
      createDecisionsBatch(
        [
          {
            title: 'Invalid URL Policy',
            constraintSummary: 'Encrypt PII.',
            keywords: ['pii'],
            requiredTerms: ['aes-256'],
            confluenceUrl: 'javascript:alert(1)',
            domain: 'DATA_PRIVACY',
            severity: 'HIGH',
          },
        ],
        audit
      ),
      /valid HTTPS or Confluence URL/i
    );

    assert.equal(store.transact.mock.callCount(), 0);

    const dupResult = await createDecisionsBatch(
      [
        {
          title: 'Starter: Unique Guardrail',
          constraintSummary: 'Require KMS.',
          keywords: ['pii'],
          requiredTerms: ['kms'],
          domain: 'DATA_PRIVACY',
          severity: 'HIGH',
        },
        {
          title: '  starter: unique guardrail  ',
          constraintSummary: 'Duplicate title in same batch.',
          keywords: ['pii'],
          requiredTerms: ['kms'],
          domain: 'DATA_PRIVACY',
          severity: 'HIGH',
        },
      ],
      audit
    );

    assert.equal(dupResult.created.length, 1);
    assert.equal(dupResult.skippedCount, 1);
    assert.equal(store.transact.mock.callCount(), 1);
  });

  it('archiveStarterPolicies rejects non-admin callers cleanly without mutating KVS', async (t) => {
    const { archiveStarterPolicies, loadStarterPolicies } = await loadSrcModule<
      typeof import('../src/services/starterPolicies.ts')
    >('../src/services/starterPolicies.ts');
    const { GovernanceError } = await loadSrcModule<
      typeof import('../src/services/governanceAuthorization.ts')
    >('../src/services/governanceAuthorization.ts');

    const store = createInMemoryKvsMock(t);
    mockJiraUser(t, { accountId: 'acc-admin-1', displayName: 'Priya Admin', isAdmin: true });
    await loadStarterPolicies();
    const txAfterLoad = store.transact.mock.callCount();

    mockJiraUser(t, { accountId: 'acc-dev-1', displayName: 'Regular Dev', isAdmin: false });
    await assert.rejects(
      archiveStarterPolicies(),
      (error: unknown) => {
        assert.ok(error instanceof GovernanceError);
        assert.match(error.message, /Only Jira administrators can manage policies/i);
        return true;
      }
    );
    assert.equal(store.transact.mock.callCount(), txAfterLoad);
  });

  it('archiveStarterPolicies atomically supersedes all 3 starter policies with audit events, preserves manual and Confluence policies, and is idempotent', async (t) => {
    const { archiveStarterPolicies, isStarterPolicy, loadStarterPolicies } = await loadSrcModule<
      typeof import('../src/services/starterPolicies.ts')
    >('../src/services/starterPolicies.ts');

    const store = createInMemoryKvsMock(t);
    mockJiraUser(t, { accountId: 'acc-admin-1', displayName: 'Priya Admin', isAdmin: true });

    const loaded = await loadStarterPolicies();
    assert.equal(loaded.createdCount, 3);
    assert.ok(loaded.created.every((d) => d.sourceTag === 'STARTER_PACK' && isStarterPolicy(d)));

    // Also create a custom manual policy AND a Confluence-linked policy (even with a starter-like title!)
    const manualPolicy = await createDecision(
      {
        title: 'Custom Manual: Internal Secret Rotation',
        constraintSummary: 'Rotate API keys every 90 days using Vault.',
        keywords: ['api key', 'secret'],
        requiredTerms: ['vault'],
        domain: 'SECURITY',
        severity: 'HIGH',
      },
      { actorAccountId: 'acc-admin-1', actorDisplayName: 'Priya Admin' }
    );
    const confluencePolicy = await createDecision(
      {
        title: loaded.created[0]!.title,
        constraintSummary: 'Confluence-backed RFC policy.',
        keywords: ['pii'],
        forbiddenTerms: ['mixpanel'],
        requiredTerms: ['aes-256'],
        domain: 'DATA_PRIVACY',
        severity: 'HIGH',
        confluencePageId: '9001',
        confluencePageTitle: 'RFC-9001',
        confluencePageVersion: 1,
        sourceTag: 'STARTER_PACK',
      },
      { actorAccountId: 'acc-admin-1', actorDisplayName: 'Priya Admin' }
    );
    assert.equal(isStarterPolicy(manualPolicy), false);
    assert.equal(isStarterPolicy(confluencePolicy), false);

    const txBeforeArchive = store.transact.mock.callCount();
    const archived = await archiveStarterPolicies();
    assert.equal(archived.archivedCount, 3);
    assert.equal(archived.alreadyEmpty, false);
    assert.equal(store.transact.mock.callCount(), txBeforeArchive + 1);

    const archiveTx = store.transactions[store.transactions.length - 1]!;
    const writes = archiveTx.set ?? [];
    // 3 * (policy state + decision update + audit row) + 1 registry update = 10 ops
    assert.equal(writes.length, 10);

    const auditWrites = writes.filter((w) => w.key.startsWith('audit:'));
    assert.equal(auditWrites.length, 3);
    for (const auditWrite of auditWrites) {
      const ev = auditWrite.value as AuditEvent;
      assert.equal(ev.eventType, 'DECISION_SUPERSEDED');
      assert.equal(ev.actorAccountId, 'acc-admin-1');
      assert.deepEqual(ev.metadata, { source: 'STARTER_PACK' });
    }

    // Starter policies are SUPERSEDED; manual and Confluence policies remain ACTIVE
    for (const starter of loaded.created) {
      const stored = store.kv.get(`decision:${starter.id}`) as DecisionRecord | undefined;
      assert.equal(stored?.status, 'SUPERSEDED');
    }
    assert.equal((store.kv.get(`decision:${manualPolicy.id}`) as DecisionRecord).status, 'ACTIVE');
    assert.equal((store.kv.get(`decision:${confluencePolicy.id}`) as DecisionRecord).status, 'ACTIVE');

    const registry = store.entities.get('governance-state:registry') as { activeIds: string[] };
    assert.deepEqual(registry.activeIds.sort(), [manualPolicy.id, confluencePolicy.id].sort());

    // Idempotent second call: 0 KVS writes, alreadyEmpty=true
    const txBeforeSecond = store.transact.mock.callCount();
    const second = await archiveStarterPolicies();
    assert.equal(second.archivedCount, 0);
    assert.equal(second.alreadyEmpty, true);
    assert.equal(store.transact.mock.callCount(), txBeforeSecond);
  });

  it('archiveStarterPolicies converges safely under concurrent double-click via CAS retry', async (t) => {
    const { archiveStarterPolicies, loadStarterPolicies } = await loadSrcModule<
      typeof import('../src/services/starterPolicies.ts')
    >('../src/services/starterPolicies.ts');

    const store = createInMemoryKvsMock(t);
    mockJiraUser(t, { accountId: 'acc-admin-1', displayName: 'Priya Admin', isAdmin: true });

    const loaded = await loadStarterPolicies();
    assert.equal(loaded.createdCount, 3);

    const [resA, resB] = await Promise.all([
      archiveStarterPolicies(),
      archiveStarterPolicies(),
    ]);

    assert.equal(resA.archivedCount + resB.archivedCount, 3);
    assert.equal([resA.alreadyEmpty, resB.alreadyEmpty].filter(Boolean).length, 1);

    const registry = store.entities.get('governance-state:registry') as { activeIds: string[] };
    assert.deepEqual(registry.activeIds, []);

    const supersededAudits = [...store.kv.entries()]
      .filter(([key]) => key.startsWith('audit:'))
      .map(([, val]) => val as AuditEvent)
      .filter((ev) => ev.eventType === 'DECISION_SUPERSEDED');
    assert.equal(supersededAudits.length, 3);
  });

  it('supersedeDecisionsBatch rejects Confluence-linked policies without writing to KVS', async (t) => {
    const store = createInMemoryKvsMock(t);

    const confluenceDecision = await createDecision(
      {
        title: 'RFC-100: Linked Policy',
        constraintSummary: 'Enforce KMS.',
        keywords: ['pii'],
        requiredTerms: ['kms'],
        domain: 'DATA_PRIVACY',
        severity: 'HIGH',
        confluencePageId: '10001',
        confluencePageTitle: 'RFC-100',
        confluencePageVersion: 1,
      },
      { actorAccountId: 'acc-admin-1', actorDisplayName: 'Priya Admin' }
    );
    const txAfterCreate = store.transact.mock.callCount();

    await assert.rejects(
      supersedeDecisionsBatch([confluenceDecision], {
        actorAccountId: 'acc-admin-1',
        actorDisplayName: 'Priya Admin',
      }),
      /Batch supersede does not support Confluence-linked policies/i
    );

    assert.equal(store.transact.mock.callCount(), txAfterCreate);
    assert.equal(
      (store.kv.get(`decision:${confluenceDecision.id}`) as DecisionRecord).status,
      'ACTIVE'
    );
  });
});

describe('ProjectPageResolver Starter Policy Actions', () => {
  it('loadStarterPolicies enforces project visibility and admin role, and returns concise success/idempotent messages', async (t) => {
    const { handler } = await loadSrcModule<
      typeof import('../src/resolvers/projectPageResolver.ts')
    >('../src/resolvers/projectPageResolver.ts');

    const store = createInMemoryKvsMock(t);
    t.mock.method(console, 'error', () => undefined);

    const req = {
      call: { functionKey: 'loadStarterPolicies', payload: {} },
      context: { extension: { project: { key: 'FIN' } } },
    };

    // Non-admin rejected cleanly
    mockJiraUser(t, { accountId: 'acc-dev-1', displayName: 'Dev User', isAdmin: false, canBrowse: true });
    const denied = (await handler(req as never)) as { ok: boolean; error?: string };
    assert.equal(denied.ok, false);
    assert.match(denied.error ?? '', /Only Jira administrators can manage policies/i);
    assert.equal(store.transact.mock.callCount(), 0);

    // Admin loads freshly
    mockJiraUser(t, { accountId: 'acc-admin-1', displayName: 'Priya Admin', isAdmin: true, canBrowse: true });
    const first = (await handler(req as never)) as {
      ok: boolean;
      createdCount: number;
      skippedCount: number;
      alreadyLoaded: boolean;
      decisions: DecisionRecord[];
      message: string;
    };
    assert.equal(first.ok, true);
    assert.equal(first.createdCount, 3);
    assert.equal(first.skippedCount, 0);
    assert.equal(first.alreadyLoaded, false);
    assert.equal(first.decisions.length, 3);
    assert.ok(first.decisions.every((d) => d.sourceTag === 'STARTER_PACK'));
    assert.match(first.message, /Loaded 3 starter policies/i);

    // Second click returns alreadyLoaded message
    const second = (await handler(req as never)) as {
      ok: boolean;
      createdCount: number;
      skippedCount: number;
      alreadyLoaded: boolean;
      decisions: DecisionRecord[];
      message: string;
    };
    assert.equal(second.ok, true);
    assert.equal(second.createdCount, 0);
    assert.equal(second.skippedCount, 3);
    assert.equal(second.alreadyLoaded, true);
    assert.equal(second.decisions.length, 0);
    assert.match(second.message, /already active/i);
  });

  it('archiveStarterPolicies enforces project visibility and admin role, archives atomically, and returns concise idempotent messages', async (t) => {
    const { handler } = await loadSrcModule<
      typeof import('../src/resolvers/projectPageResolver.ts')
    >('../src/resolvers/projectPageResolver.ts');

    const store = createInMemoryKvsMock(t);
    t.mock.method(console, 'error', () => undefined);

    const loadReq = {
      call: { functionKey: 'loadStarterPolicies', payload: {} },
      context: { extension: { project: { key: 'FIN' } } },
    };
    const archiveReq = {
      call: { functionKey: 'archiveStarterPolicies', payload: {} },
      context: { extension: { project: { key: 'FIN' } } },
    };

    // Seed starter policies as admin
    mockJiraUser(t, { accountId: 'acc-admin-1', displayName: 'Priya Admin', isAdmin: true, canBrowse: true });
    const loaded = (await handler(loadReq as never)) as { ok: boolean; createdCount: number };
    assert.equal(loaded.ok, true);
    assert.equal(loaded.createdCount, 3);
    const txAfterLoad = store.transact.mock.callCount();

    // Admin without project visibility (canBrowse=false) is rejected before archiving
    mockJiraUser(t, { accountId: 'acc-admin-1', displayName: 'Priya Admin', isAdmin: true, canBrowse: false });
    const noBrowse = (await handler(archiveReq as never)) as { ok: boolean; error?: string };
    assert.equal(noBrowse.ok, false);
    assert.match(noBrowse.error ?? '', /verify your access to this Jira project/i);
    assert.equal(store.transact.mock.callCount(), txAfterLoad);

    // Non-admin with project visibility is rejected
    mockJiraUser(t, { accountId: 'acc-dev-1', displayName: 'Dev User', isAdmin: false, canBrowse: true });
    const nonAdmin = (await handler(archiveReq as never)) as { ok: boolean; error?: string };
    assert.equal(nonAdmin.ok, false);
    assert.match(nonAdmin.error ?? '', /Only Jira administrators can manage policies/i);
    assert.equal(store.transact.mock.callCount(), txAfterLoad);

    // Admin with project visibility archives all 3 atomically
    mockJiraUser(t, { accountId: 'acc-admin-1', displayName: 'Priya Admin', isAdmin: true, canBrowse: true });
    const firstArchive = (await handler(archiveReq as never)) as {
      ok: boolean;
      archivedCount: number;
      alreadyEmpty: boolean;
      message: string;
    };
    assert.equal(firstArchive.ok, true);
    assert.equal(firstArchive.archivedCount, 3);
    assert.equal(firstArchive.alreadyEmpty, false);
    assert.match(firstArchive.message, /Archived 3 starter policies/i);

    // Second call is idempotent
    const secondArchive = (await handler(archiveReq as never)) as {
      ok: boolean;
      archivedCount: number;
      alreadyEmpty: boolean;
      message: string;
    };
    assert.equal(secondArchive.ok, true);
    assert.equal(secondArchive.archivedCount, 0);
    assert.equal(secondArchive.alreadyEmpty, true);
    assert.match(secondArchive.message, /No active starter policies/i);
  });
});

describe('Starter Policies Evaluation Matrix', () => {
  async function materializeStarterPolicies(): Promise<DecisionRecord[]> {
    const { STARTER_POLICY_DEFINITIONS } = await loadSrcModule<
      typeof import('../src/services/starterPolicies.ts')
    >('../src/services/starterPolicies.ts');
    return STARTER_POLICY_DEFINITIONS.map((def, idx) => ({
      id: `dec-starter-${idx + 1}`,
      title: def.title,
      constraintSummary: def.constraintSummary,
      keywords: [...def.keywords],
      forbiddenTerms: [...(def.forbiddenTerms ?? [])],
      requiredTerms: [...(def.requiredTerms ?? [])],
      requiredControlGroups: def.requiredControlGroups?.map((g) => [...g]),
      requiredControlMode: def.requiredControlMode,
      domain: def.domain,
      severity: def.severity,
      status: 'ACTIVE',
      createdAt: '2026-12-09T00:00:00.000Z',
      updatedAt: '2026-12-09T00:00:00.000Z',
    }));
  }

  it('flags Demo Mixpanel PII conflict as CONFLICT', async () => {
    const decisions = await materializeStarterPolicies();
    const res = evaluateTextAgainstDecisions({
      targetLabel: 'FIN-1',
      text: '[Demo Conflict] Stream customer PII onboarding events to Mixpanel. Emit customer PII payload (email, full name, and onboarding step) directly to Mixpanel third-party analytics from the signup API worker.',
      decisions,
    });
    assert.equal(res.status, 'CONFLICT');
    assert.ok(res.matchedDecisions.some((m) => m.decisionTitle.includes('PII Encryption')));
  });

  it('flags Demo HIPAA PHI conflict as CONFLICT', async () => {
    const decisions = await materializeStarterPolicies();
    const res = evaluateTextAgainstDecisions({
      targetLabel: 'FIN-2',
      text: '[Demo Conflict] Fast-track clinical patient PHI intake pilot database. Store patient PHI without AES-256 encryption and defer BAA vendor review until phase 2. Dump debug traces to Datadog logs.',
      decisions,
    });
    assert.equal(res.status, 'CONFLICT');
    assert.ok(res.matchedDecisions.some((m) => m.decisionTitle.includes('HIPAA Patient PHI')));
  });

  it('passes Demo Stripe Vault PCI-DSS aligned ticket as ALIGNED', async () => {
    const decisions = await materializeStarterPolicies();
    const res = evaluateTextAgainstDecisions({
      targetLabel: 'FIN-3',
      text: '[Demo Aligned] Implement PCI-DSS tokenized checkout with Stripe Vault. All cardholder payment submissions use Stripe Vault tokenization with strict idempotency keys and zero raw PAN stored. Customer PII metadata uses pseudonymization and is encrypted at rest using AES-256 via AWS KMS with immutable audit logs enabled and zero third-party analytics trackers.',
      decisions,
    });
    assert.equal(res.status, 'ALIGNED');
    assert.equal(res.matchedDecisions.length, 0);
  });

  it('passes payment ticket using HSM instead of Vault as ALIGNED (CNF vault OR hsm)', async () => {
    const decisions = await materializeStarterPolicies();
    const res = evaluateTextAgainstDecisions({
      targetLabel: 'FIN-4',
      text: 'Upgrade PCI-DSS payment checkout to use HSM tokenization and strict idempotency keys for all cardholder charges without storing raw PAN or CVV.',
      decisions,
    });
    assert.equal(res.status, 'ALIGNED');
    assert.equal(res.matchedDecisions.length, 0);
  });

  it('flags payment ticket with neither Vault nor HSM as CONFLICT (MISSING_REQUIRED_GUARDRAIL)', async () => {
    const decisions = await materializeStarterPolicies();
    const res = evaluateTextAgainstDecisions({
      targetLabel: 'FIN-5',
      text: 'Upgrade PCI-DSS payment checkout to use tokenization and strict idempotency keys for all cardholder charges without storing raw PAN or CVV.',
      decisions,
    });
    assert.equal(res.status, 'CONFLICT');
    const pciMatch = res.matchedDecisions.find((m) => m.decisionTitle.includes('PCI-DSS'));
    assert.ok(pciMatch);
    assert.equal(pciMatch.matchType, 'MISSING_REQUIRED_GUARDRAIL');
    assert.deepEqual(pciMatch.missingRequiredTerms, ['vault', 'hsm']);
  });

  it('evaluates Pre-PR SAMPLE_CONFLICT_SPEC as CONFLICT and SAMPLE_ALIGNED_SPEC as ALIGNED', async () => {
    const decisions = await materializeStarterPolicies();

    const conflict = evaluateTextAgainstDecisions({
      targetLabel: 'Pre-PR Conflict Sample',
      text: SAMPLE_CONFLICT_SPEC,
      decisions,
    });
    assert.equal(conflict.status, 'CONFLICT');
    assert.ok(conflict.matchedDecisions.some((m) => m.decisionTitle.includes('PII Encryption')));

    const aligned = evaluateTextAgainstDecisions({
      targetLabel: 'Pre-PR Aligned Sample',
      text: SAMPLE_ALIGNED_SPEC,
      decisions,
    });
    assert.equal(aligned.status, 'ALIGNED');
    assert.equal(aligned.matchedDecisions.length, 0);
  });
});
