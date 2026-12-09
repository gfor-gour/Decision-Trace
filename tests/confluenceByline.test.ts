import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { registerHooks } from 'node:module';
import { describe, it, type TestContext } from 'node:test';
import api from '@forge/api';
import { kvs } from '@forge/kvs';
import {
  createDecision,
  createException,
  resolveException,
  saveScanResult,
} from '../src/storage/decisionStore.ts';
import type {
  BylineDynamicProperties,
  ConfluenceBylineDetailsResponse,
  DecisionRecord,
} from '../src/types/index.ts';

const TEST_CLOUD_ID = '11112222-3333-4444-8555-666677778888';
const CONFLUENCE_BASE_URL = 'https://decisiontrace-byline.atlassian.net';

const transport = kvs['storageApi'];

interface TransactionCondition {
  condition: string;
  property: string;
  values?: unknown[];
}

interface TransactionConditionGroup {
  and?: TransactionCondition[];
  or?: TransactionCondition[];
}

interface TransactionWrite {
  key: string;
  entityName?: string;
  value: unknown;
  conditions?: TransactionConditionGroup;
}

interface TransactionCheck {
  key: string;
  entityName?: string;
  conditions?: TransactionConditionGroup;
}

interface Transaction {
  set?: TransactionWrite[];
  check?: TransactionCheck[];
}

interface MockJiraIssue {
  id: string;
  key: string;
  projectKey: string;
  summary: string;
  description: string;
  updated: string;
}

interface MockConfluencePage {
  id: string;
  title: string;
  spaceId: string;
  status: string;
  ownerId: string;
  authorId: string;
  versionNumber: number;
  storageHtml: string;
  webui: string;
}

interface TwgPageGraph {
  owners?: Array<{ accountId: string; name: string }>;
  contributors?: Array<{ accountId: string; name: string }>;
}

/**
 * Node's native ESM resolver requires explicit `.ts` extensions on relative imports,
 * whereas Forge's bundler resolves extensionless `./foo` imports inside `src/`.
 * Also bridges `@forge/resolver` CJS/ESM default-export interop.
 */
async function loadBylineResolver() {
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
    return await import('../src/resolvers/confluenceBylineResolver.ts');
  } finally {
    hook.deregister();
  }
}

function evaluateCondition(
  current: Record<string, unknown> | undefined,
  cond: TransactionCondition
): boolean {
  const actual = current?.[cond.property];
  const expected = cond.values?.[0];

  switch (cond.condition) {
    case 'NOT_EXISTS':
      return actual === undefined;
    case 'EXISTS':
      return actual !== undefined;
    case 'EQUAL_TO':
      return actual === expected;
    case 'NOT_EQUAL_TO':
      return actual !== expected;
    case 'GREATER_THAN':
      if (typeof actual === 'string' && typeof expected === 'string') return actual > expected;
      if (typeof actual === 'number' && typeof expected === 'number') return actual > expected;
      return false;
    case 'LESS_THAN_EQUAL_TO':
      if (typeof actual === 'string' && typeof expected === 'string') return actual <= expected;
      if (typeof actual === 'number' && typeof expected === 'number') return actual <= expected;
      return false;
    default:
      throw new Error(`Unsupported KVS transaction condition: ${cond.condition}`);
  }
}

function evaluateConditionGroup(
  current: Record<string, unknown> | undefined,
  group?: TransactionConditionGroup
): boolean {
  if (!group) return true;
  if (group.and && group.and.length > 0 && !group.and.every((c) => evaluateCondition(current, c))) {
    return false;
  }
  if (group.or && group.or.length > 0 && !group.or.some((c) => evaluateCondition(current, c))) {
    return false;
  }
  return true;
}

function createInMemoryKvsMock(t: TestContext) {
  const kv = new Map<string, unknown>();
  const entities = new Map<string, Record<string, unknown>>();
  const transactions: Transaction[] = [];

  const entityKey = (entityName: string, key: string) => `${entityName}:${key}`;

  const get = t.mock.method(transport, 'get', async (req: { key: string }) => {
    const val = kv.get(req.key);
    return val !== undefined ? structuredClone(val) : undefined;
  });

  const getEntity = t.mock.method(
    transport,
    'getEntity',
    async (req: { entityName: string; key: string }) => {
      const val = entities.get(entityKey(req.entityName, req.key));
      return val !== undefined ? structuredClone(val) : undefined;
    }
  );

  const query = t.mock.method(
    transport,
    'query',
    async (req: { where?: Array<{ values?: unknown[]; value?: unknown }>; limit?: number; cursor?: string }) => {
      const prefix = String(req.where?.[0]?.values?.[0] ?? req.where?.[0]?.value ?? '');
      const matching = [...kv.entries()]
        .filter(([key]) => key.startsWith(prefix))
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));

      const startIndex = req.cursor ? Number.parseInt(req.cursor, 10) : 0;
      const limit = req.limit ?? 20;
      const slice = matching.slice(startIndex, startIndex + limit);
      const nextIndex = startIndex + slice.length;
      return {
        results: slice.map(([key, value]) => ({ key, value: structuredClone(value) })),
        ...(nextIndex < matching.length ? { nextCursor: String(nextIndex) } : {}),
      };
    }
  );

  const batchGet = t.mock.method(transport, 'batchGet', async (items: Array<{ key: string }>) => {
    const successfulKeys = items.flatMap((item) => {
      const value = kv.get(item.key);
      return value !== undefined ? [{ key: item.key, value: structuredClone(value) }] : [];
    });
    const failedKeys = items
      .filter((item) => !kv.has(item.key))
      .map((item) => ({ key: item.key }));
    return { successfulKeys, failedKeys };
  });

  const transact = t.mock.method(transport, 'transact', async (transaction: Transaction) => {
    transactions.push(transaction);
    const checks = transaction.check ?? [];
    const writes = transaction.set ?? [];

    for (const check of checks) {
      const current = check.entityName
        ? entities.get(entityKey(check.entityName, check.key))
        : (kv.get(check.key) as Record<string, unknown> | undefined);
      if (!evaluateConditionGroup(current, check.conditions)) {
        throw new Error(`Synthetic KVS check conflict on ${check.key}`);
      }
    }

    for (const write of writes) {
      const current = write.entityName
        ? entities.get(entityKey(write.entityName, write.key))
        : (kv.get(write.key) as Record<string, unknown> | undefined);
      if (!evaluateConditionGroup(current, write.conditions)) {
        throw new Error(`Synthetic KVS set conflict on ${write.key}`);
      }
    }

    for (const write of writes) {
      if (write.entityName) {
        entities.set(
          entityKey(write.entityName, write.key),
          structuredClone(write.value) as Record<string, unknown>
        );
      } else {
        kv.set(write.key, structuredClone(write.value));
      }
    }
  });

  return { kv, entities, transactions, get, getEntity, query, batchGet, transact };
}

function makeAdfDoc(text: string) {
  return {
    type: 'doc',
    version: 1,
    content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
  };
}

function toRawJiraIssue(issue: MockJiraIssue) {
  return {
    id: issue.id,
    key: issue.key,
    fields: {
      summary: issue.summary,
      description: makeAdfDoc(issue.description),
      labels: [],
      components: [],
      issuetype: { name: 'Story' },
      status: { name: 'In Progress' },
      project: { key: issue.projectKey },
      updated: issue.updated,
    },
  };
}

function computeIssueFingerprint(issue: MockJiraIssue): string {
  const combinedEvaluationText = [issue.summary, issue.description].filter(Boolean).join('\n');
  return createHash('sha256')
    .update(JSON.stringify([issue.id, combinedEvaluationText]))
    .digest('hex');
}

function toRawConfluencePage(page: MockConfluencePage) {
  return {
    id: page.id,
    title: page.title,
    spaceId: page.spaceId,
    status: page.status,
    ownerId: page.ownerId,
    authorId: page.authorId,
    version: {
      number: page.versionNumber,
      authorId: page.ownerId,
    },
    body: {
      storage: {
        value: page.storageHtml,
      },
    },
    _links: {
      base: CONFLUENCE_BASE_URL,
      webui: page.webui,
    },
  };
}

function extractUrl(path: unknown): string {
  if (typeof path === 'string') return path;
  if (path && typeof path === 'object' && 'value' in path) {
    return String((path as { value?: unknown }).value ?? '');
  }
  return String(path);
}

function createBylineApiMock(
  t: TestContext,
  options: {
    pages?: MockConfluencePage[];
    jiraIssues?: MockJiraIssue[];
    confluenceStatusOverride?: number | 'NETWORK_ERROR';
    jiraStatusOverride?: number | 'NETWORK_ERROR';
    twgByPageId?: Record<string, TwgPageGraph>;
    teamsByUserId?: Record<string, Array<{ id: string; displayName: string }>>;
  } = {}
) {
  const pages = new Map<string, MockConfluencePage>((options.pages ?? []).map((p) => [p.id, p]));
  let jiraIssues: MockJiraIssue[] = [...(options.jiraIssues ?? [])];
  let confluenceOverride = options.confluenceStatusOverride;
  let jiraOverride = options.jiraStatusOverride;

  const calls = {
    confluence: [] as string[],
    jira: [] as string[],
    twg: [] as Array<{ operationName?: string; variables?: Record<string, unknown> }>,
  };

  const userClient = {
    requestConfluence: async (path: unknown) => {
      const rawUrl = extractUrl(path);
      calls.confluence.push(rawUrl);

      if (confluenceOverride === 'NETWORK_ERROR') {
        throw new Error('ECONNRESET: Confluence unreachable');
      }
      if (typeof confluenceOverride === 'number') {
        return {
          ok: false,
          status: confluenceOverride,
          headers: new Headers(),
          json: async () => ({ message: `HTTP ${confluenceOverride}` }),
        };
      }

      const parsed = new URL(rawUrl, 'https://localhost');
      const match = /^\/wiki\/api\/v2\/pages\/(\d+)$/.exec(parsed.pathname);
      if (match) {
        const page = pages.get(match[1]!);
        if (!page) {
          return { ok: false, status: 404, headers: new Headers(), json: async () => ({}) };
        }
        return {
          ok: true,
          status: 200,
          headers: new Headers(),
          json: async () => toRawConfluencePage(page),
        };
      }

      return { ok: false, status: 404, headers: new Headers(), json: async () => ({}) };
    },

    requestJira: async (path: unknown) => {
      const rawUrl = extractUrl(path);
      calls.jira.push(rawUrl);

      if (jiraOverride === 'NETWORK_ERROR') {
        throw new Error('ETIMEDOUT: Jira unreachable');
      }
      if (typeof jiraOverride === 'number') {
        return {
          ok: false,
          status: jiraOverride,
          headers: new Headers(),
          json: async () => ({ message: `HTTP ${jiraOverride}` }),
        };
      }

      const parsed = new URL(rawUrl, 'https://localhost');
      if (parsed.pathname === '/rest/api/3/search/jql') {
        const maxResults = Number.parseInt(parsed.searchParams.get('maxResults') ?? '15', 10);
        const slice = [...jiraIssues]
          .sort((a, b) => b.updated.localeCompare(a.updated))
          .slice(0, Number.isFinite(maxResults) ? maxResults : 15)
          .map(toRawJiraIssue);
        return {
          ok: true,
          status: 200,
          headers: new Headers(),
          json: async () => ({ issues: slice }),
        };
      }

      return { ok: false, status: 404, headers: new Headers(), json: async () => ({}) };
    },

    requestTeamworkGraph: async (
      _query: string,
      variables?: Record<string, unknown>,
      operationName?: string
    ) => {
      calls.twg.push({ operationName, variables });

      if (operationName === 'decisionTrace_pageOwners') {
        const pageId = /page\/(\d+)$/.exec(String(variables?.pageAri ?? ''))?.[1];
        const owners = (pageId ? options.twgByPageId?.[pageId]?.owners : undefined) ?? [];
        return {
          ok: true,
          status: 200,
          headers: new Headers(),
          json: async () => ({
            data: {
              confluencePageOwners: {
                edges: owners.map((u) => ({
                  node: {
                    id: `ari:cloud:identity::user/${u.accountId}`,
                    accountId: u.accountId,
                    name: u.name,
                  },
                })),
              },
            },
          }),
        };
      }

      if (operationName === 'decisionTrace_pageContributors') {
        const pageId = /page\/(\d+)$/.exec(String(variables?.pageAri ?? ''))?.[1];
        const contributors = (pageId ? options.twgByPageId?.[pageId]?.contributors : undefined) ?? [];
        return {
          ok: true,
          status: 200,
          headers: new Headers(),
          json: async () => ({
            data: {
              confluencePageContributors: {
                edges: contributors.map((u) => ({
                  node: {
                    id: `ari:cloud:identity::user/${u.accountId}`,
                    accountId: u.accountId,
                    name: u.name,
                  },
                })),
              },
            },
          }),
        };
      }

      if (operationName === 'decisionTrace_userTeams') {
        const accountId = /user\/([^/]+)$/.exec(String(variables?.userAri ?? ''))?.[1];
        const teams = (accountId ? options.teamsByUserId?.[accountId] : undefined) ?? [];
        return {
          ok: true,
          status: 200,
          headers: new Headers(),
          json: async () => ({
            data: {
              atlassianUserInTeams: {
                edges: teams.map((team) => ({
                  node: {
                    id: `ari:cloud:identity::team/${team.id}`,
                    displayName: team.displayName,
                  },
                })),
              },
            },
          }),
        };
      }

      return { ok: true, status: 200, headers: new Headers(), json: async () => ({ data: {} }) };
    },
  } as unknown as ReturnType<typeof api.asUser>;

  t.mock.method(api, 'asUser', () => userClient);

  return {
    calls,
    pages,
    setConfluenceOverride(next: number | 'NETWORK_ERROR' | undefined) {
      confluenceOverride = next;
    },
    setJiraOverride(next: number | 'NETWORK_ERROR' | undefined) {
      jiraOverride = next;
    },
    setJiraIssues(next: MockJiraIssue[]) {
      jiraIssues = [...next];
    },
    resetCallCounts() {
      calls.confluence.length = 0;
      calls.jira.length = 0;
      calls.twg.length = 0;
    },
  };
}

function bylineDetailsRequest(
  contentId: string | number | undefined,
  contentType: string | undefined = 'page'
) {
  return {
    call: { functionKey: 'getBylineDetails', payload: {} },
    context: {
      cloudId: TEST_CLOUD_ID,
      extension: {
        content: {
          ...(contentId !== undefined ? { id: contentId } : {}),
          ...(contentType !== undefined ? { type: contentType } : {}),
        },
      },
    },
  } as never;
}

const RFC_9001_V1_HTML = [
  '<p>Domain: DATA_PRIVACY</p>',
  '<p>Severity: HIGH</p>',
  '<p>Decision: Customer PII onboarding and analytics workloads must encrypt data at rest with AES-256 and KMS and must never send events to Mixpanel.</p>',
  '<p>Keywords: pii, customer data, onboarding, analytics</p>',
  '<p>Forbidden Terms: mixpanel</p>',
  '<p>Required Guardrails: aes-256, kms</p>',
].join('\n');

const RFC_9001_V2_HTML = [
  '<p>Domain: DATA_PRIVACY</p>',
  '<p>Severity: HIGH</p>',
  '<p>Decision: Customer PII onboarding and analytics workloads must encrypt data at rest with AES-256 and KMS, enforce EU residency in eu-central-1 or eu-west-1, and must never send events to Mixpanel.</p>',
  '<p>Keywords: pii, customer data, onboarding, analytics</p>',
  '<p>Forbidden Terms: mixpanel</p>',
  '<p>Required Guardrails: aes-256, kms, eu-central-1 OR eu-west-1</p>',
].join('\n');

async function seedTrackedRfcPolicy(options: {
  pageId: string;
  title: string;
  version: number;
  forbiddenTerms?: string[];
  requiredTerms?: string[];
  keywords?: string[];
  ownerAccountId?: string;
  ownerDisplayName?: string;
}): Promise<DecisionRecord> {
  return createDecision(
    {
      title: options.title,
      constraintSummary:
        'Customer PII onboarding and analytics workloads must encrypt data at rest with AES-256 and KMS and must never send events to Mixpanel.',
      keywords: options.keywords ?? ['pii', 'customer data', 'onboarding', 'analytics'],
      forbiddenTerms: options.forbiddenTerms ?? ['mixpanel'],
      requiredTerms: options.requiredTerms ?? ['aes-256', 'kms'],
      requiredControlGroups: (options.requiredTerms ?? ['aes-256', 'kms']).map((term) => [term]),
      requiredControlMode: 'ALL',
      domain: 'DATA_PRIVACY',
      severity: 'HIGH',
      ownerAccountId: options.ownerAccountId ?? 'acc-owner-1',
      ownerDisplayName: options.ownerDisplayName ?? 'Priya Nair',
      confluencePageId: options.pageId,
      confluencePageTitle: options.title,
      confluenceUrl: `${CONFLUENCE_BASE_URL}/wiki/spaces/COMP/pages/${options.pageId}`,
      confluencePageVersion: options.version,
    },
    {
      actorAccountId: 'acc-admin-1',
      actorDisplayName: 'Admin User',
      metadata: { source: 'CONFLUENCE_IMPORT' },
    }
  );
}

describe('Confluence Content Byline (Dynamic Properties & Details)', () => {
  it('O(1) untracked fast path: blogpost, invalid pageId, and untracked pageId return neutral DecisionTrace with 0 Confluence/Jira/TWG HTTP calls', async (t) => {
    const { getDynamicProperties } = await loadBylineResolver();
    const store = createInMemoryKvsMock(t);
    const apiMock = createBylineApiMock(t, {
      pages: [
        {
          id: '77777',
          title: 'Untracked Engineering Blog',
          spaceId: 'space-eng',
          status: 'current',
          ownerId: 'acc-owner-1',
          authorId: 'acc-owner-1',
          versionNumber: 1,
          storageHtml: '<p>General engineering update.</p>',
          webui: '/spaces/ENG/pages/77777',
        },
      ],
    });

    // 1. Non-page contentType (blogpost) -> zero KVS and zero HTTP calls
    const blogRes: BylineDynamicProperties = await getDynamicProperties({
      extension: { content: { id: '77777', type: 'blogpost' } },
    });
    assert.equal(blogRes.title, 'DecisionTrace');
    assert.equal(store.getEntity.mock.callCount(), 0);
    assert.equal(apiMock.calls.confluence.length, 0);
    assert.equal(apiMock.calls.jira.length, 0);
    assert.equal(apiMock.calls.twg.length, 0);

    // 2. Invalid pageId (non-numeric / missing) -> zero KVS and zero HTTP calls
    const invalidRes = await getDynamicProperties({
      extension: { content: { id: 'not-a-numeric-id', type: 'page' } },
    });
    assert.equal(invalidRes.title, 'DecisionTrace');
    const missingRes = await getDynamicProperties({ extension: { content: { type: 'page' } } });
    assert.equal(missingRes.title, 'DecisionTrace');
    assert.equal(store.getEntity.mock.callCount(), 0);
    assert.equal(apiMock.calls.confluence.length, 0);
    assert.equal(apiMock.calls.jira.length, 0);
    assert.equal(apiMock.calls.twg.length, 0);

    // 3. Valid numeric untracked pageId -> neutral fallback, exactly 1 indexed KVS point read, 0 HTTP calls
    const untrackedRes = await getDynamicProperties({
      extension: { content: { id: '77777', type: 'page' } },
    });
    assert.equal(untrackedRes.title, 'DecisionTrace');
    assert.equal(untrackedRes.tooltip, 'View DecisionTrace policy status for this Confluence page');
    assert.equal(store.getEntity.mock.callCount(), 1);
    assert.equal(apiMock.calls.confluence.length, 0);
    assert.equal(apiMock.calls.jira.length, 0);
    assert.equal(apiMock.calls.twg.length, 0);
  });

  it('tracked v1 current: returns Active v1 badge, live Jira drift counts, sorted impactedIssues, and 2-hop TWG strictly scoped to that page', async (t) => {
    const { getDynamicProperties, handler } = await loadBylineResolver();
    createInMemoryKvsMock(t);

    const decision9001 = await seedTrackedRfcPolicy({
      pageId: '9001',
      title: 'RFC-9001: EU Customer PII Encryption',
      version: 1,
    });
    // Second tracked policy on another page (9002) to verify strict single-page TWG scoping.
    await seedTrackedRfcPolicy({
      pageId: '9002',
      title: 'RFC-9002: Unrelated Infrastructure Standard',
      version: 1,
      keywords: ['kubernetes'],
      forbiddenTerms: ['privileged container'],
      requiredTerms: ['seccomp'],
      ownerAccountId: 'acc-other-owner',
      ownerDisplayName: 'Other Owner',
    });

    const issueConflict: MockJiraIssue = {
      id: '20001',
      key: 'FIN-1',
      projectKey: 'FIN',
      summary: 'Stream customer onboarding PII to Mixpanel',
      description: 'Send customer PII onboarding events directly to Mixpanel without encryption.',
      updated: '2026-12-09T11:00:00.000Z',
    };
    const issuePendingExc: MockJiraIssue = {
      id: '20002',
      key: 'FIN-2',
      projectKey: 'FIN',
      summary: 'Temporary Mixpanel analytics funnel for onboarding PII',
      description: 'Emit customer PII onboarding telemetry to Mixpanel during migration.',
      updated: '2026-12-09T10:50:00.000Z',
    };
    const issueApprovedExc: MockJiraIssue = {
      id: '20003',
      key: 'FIN-3',
      projectKey: 'FIN',
      summary: 'Legacy Mixpanel PII telemetry bridge',
      description: 'Forward customer PII onboarding analytics to Mixpanel while decommissioning.',
      updated: '2026-12-09T10:40:00.000Z',
    };
    const issueAligned: MockJiraIssue = {
      id: '20004',
      key: 'FIN-4',
      projectKey: 'FIN',
      summary: 'Internal encrypted customer PII onboarding analytics',
      description: 'Store customer PII onboarding analytics encrypted at rest with AES-256 and KMS.',
      updated: '2026-12-09T10:30:00.000Z',
    };

    // Seed 1 PENDING exception on FIN-2 and 1 APPROVED exception on FIN-3 for decision9001.
    await createException({
      issueKey: 'FIN-2',
      decisionId: decision9001.id,
      decisionTitle: decision9001.title,
      requestedByAccountId: 'acc-dev-1',
      requestedByDisplayName: 'Dev Requester',
      justification: 'Short migration carve-out pending security review.',
      decisionRevision: decision9001.updatedAt,
      reviewFingerprint: computeIssueFingerprint(issuePendingExc),
    });

    const approvedExc = await createException({
      issueKey: 'FIN-3',
      decisionId: decision9001.id,
      decisionTitle: decision9001.title,
      requestedByAccountId: 'acc-dev-1',
      requestedByDisplayName: 'Dev Requester',
      justification: 'Approved 7-day bridge while legacy Mixpanel worker shuts down.',
      decisionRevision: decision9001.updatedAt,
      reviewFingerprint: computeIssueFingerprint(issueApprovedExc),
    });
    await resolveException(approvedExc.record, 'APPROVED', {
      accountId: 'acc-sec-reviewer',
      displayName: 'Priya Nair',
    });

    const apiMock = createBylineApiMock(t, {
      pages: [
        {
          id: '9001',
          title: 'RFC-9001: EU Customer PII Encryption',
          spaceId: 'space-comp',
          status: 'current',
          ownerId: 'acc-owner-1',
          authorId: 'acc-owner-1',
          versionNumber: 1,
          storageHtml: RFC_9001_V1_HTML,
          webui: '/spaces/COMP/pages/9001',
        },
      ],
      jiraIssues: [issueConflict, issuePendingExc, issueApprovedExc, issueAligned],
      twgByPageId: {
        '9001': {
          owners: [{ accountId: 'acc-owner-1', name: 'Priya Nair' }],
          contributors: [{ accountId: 'acc-contrib-1', name: 'Jordan Lee' }],
        },
        '9002': {
          owners: [{ accountId: 'acc-other-owner', name: 'Should Not Appear' }],
          contributors: [{ accountId: 'acc-other-contrib', name: 'Leaked Contributor' }],
        },
      },
      teamsByUserId: {
        'acc-owner-1': [{ id: 'team-sec-arch', displayName: 'Security Architecture' }],
        'acc-contrib-1': [{ id: 'team-privacy-eng', displayName: 'Privacy Engineering' }],
        'acc-other-owner': [{ id: 'team-infra', displayName: 'Should Not Appear Team' }],
      },
    });

    // Dynamic properties check
    const dynProps = await getDynamicProperties({
      extension: { content: { id: '9001', type: 'page' } },
    });
    assert.equal(dynProps.title, 'DecisionTrace · Active v1');
    assert.equal(apiMock.calls.confluence.length, 1);
    assert.equal(apiMock.calls.jira.length, 0);
    assert.equal(apiMock.calls.twg.length, 0);

    // Byline details check
    apiMock.resetCallCounts();
    const details = (await handler(bylineDetailsRequest('9001', 'page'))) as ConfluenceBylineDetailsResponse;
    assert.equal(details.ok, true);
    assert.equal(details.state, 'ACTIVE_CURRENT');
    assert.equal(details.pageId, '9001');
    assert.equal(details.policy?.id, decision9001.id);
    assert.equal(details.policy?.activePageVersion, 1);
    assert.equal(details.policy?.livePageVersion, 1);
    assert.deepEqual(details.policy?.forbiddenTerms, ['mixpanel']);
    assert.deepEqual(details.policy?.requiredTerms, ['aes-256', 'kms']);

    assert.equal(details.evaluatedJiraIssueCount, 4);
    assert.equal(details.conflictingIssueCount, 1);
    assert.equal(details.pendingExceptionCount, 1);
    assert.equal(details.approvedExceptionCount, 1);
    assert.equal(details.primaryProjectKey, 'FIN');
    assert.equal(details.revisionImpact, undefined);

    // Sorted: CONFLICT -> EXCEPTION (PENDING) -> EXCEPTION (APPROVED)
    assert.equal(details.impactedIssues.length, 3);
    assert.equal(details.impactedIssues[0]?.issueKey, 'FIN-1');
    assert.equal(details.impactedIssues[0]?.status, 'CONFLICT');
    assert.equal(details.impactedIssues[1]?.issueKey, 'FIN-2');
    assert.equal(details.impactedIssues[1]?.status, 'EXCEPTION');
    assert.equal(details.impactedIssues[1]?.exceptionState, 'PENDING');
    assert.equal(details.impactedIssues[2]?.issueKey, 'FIN-3');
    assert.equal(details.impactedIssues[2]?.status, 'EXCEPTION');
    assert.equal(details.impactedIssues[2]?.exceptionState, 'APPROVED');

    // 2-hop Teamwork Graph strictly scoped to page 9001
    assert.equal(details.graphContext.available, true);
    assert.equal(details.graphContext.source, 'TEAMWORK_GRAPH');
    assert.deepEqual(
      details.graphContext.pageOwners.map((o) => o.title),
      ['Priya Nair']
    );
    assert.deepEqual(
      details.graphContext.pageContributors?.map((c) => c.title),
      ['Jordan Lee']
    );
    assert.deepEqual(
      details.graphContext.teams.map((team) => team.title).sort(),
      ['Privacy Engineering', 'Security Architecture']
    );
    assert.ok(
      apiMock.calls.twg
        .filter((c) => c.operationName?.includes('page'))
        .every((c) => String(c.variables?.pageAri ?? '').endsWith('page/9001')),
      'TWG page queries must be strictly scoped to page 9001'
    );
    assert.ok(!JSON.stringify(details).includes('Should Not Appear'));
  });

  it('tracked v1 -> v2 sync needed: returns Sync v1→v2 badge and read-only live revisionImpact showing newlyConflictingCount and invalidatedExceptionCount', async (t) => {
    const { getDynamicProperties, handler } = await loadBylineResolver();
    const store = createInMemoryKvsMock(t);

    const decision9001 = await seedTrackedRfcPolicy({
      pageId: '9001',
      title: 'RFC-9001: EU Customer PII Residency & Encryption',
      version: 1,
    });

    const issueContinuing: MockJiraIssue = {
      id: '20011',
      key: 'FIN-1',
      projectKey: 'FIN',
      summary: 'Stream customer onboarding PII to Mixpanel',
      description: 'Emit customer PII onboarding events directly to Mixpanel without encryption.',
      updated: '2026-12-09T11:00:00.000Z',
    };
    const issueApprovedExc: MockJiraIssue = {
      id: '20012',
      key: 'FIN-2',
      projectKey: 'FIN',
      summary: 'Legacy Mixpanel PII bridge',
      description: 'Send customer PII onboarding events to Mixpanel during decommissioning window.',
      updated: '2026-12-09T10:50:00.000Z',
    };
    const issueNewlyConflicting: MockJiraIssue = {
      id: '20013',
      key: 'FIN-3',
      projectKey: 'FIN',
      summary: 'Encrypted customer PII onboarding analytics without EU region pinning',
      description: 'Store customer PII onboarding analytics encrypted at rest with AES-256 via KMS.',
      updated: '2026-12-09T10:40:00.000Z',
    };
    const issueStaysAligned: MockJiraIssue = {
      id: '20014',
      key: 'FIN-4',
      projectKey: 'FIN',
      summary: 'EU-resident encrypted customer PII onboarding analytics',
      description:
        'Store customer PII onboarding analytics in eu-central-1 encrypted at rest with AES-256 via KMS.',
      updated: '2026-12-09T10:30:00.000Z',
    };

    // Approved v1 exception on FIN-2 will be invalidated by v2!
    const v1Exc = await createException({
      issueKey: 'FIN-2',
      decisionId: decision9001.id,
      decisionTitle: decision9001.title,
      requestedByAccountId: 'acc-dev-1',
      requestedByDisplayName: 'Dev Requester',
      justification: 'Approved v1 carve-out for legacy Mixpanel worker.',
      decisionRevision: decision9001.updatedAt,
      reviewFingerprint: computeIssueFingerprint(issueApprovedExc),
    });
    await resolveException(v1Exc.record, 'APPROVED', {
      accountId: 'acc-sec-reviewer',
      displayName: 'Priya Nair',
    });

    // Confluence page 9001 is now at version 2 (adding `eu-central-1 OR eu-west-1`).
    createBylineApiMock(t, {
      pages: [
        {
          id: '9001',
          title: 'RFC-9001: EU Customer PII Residency & Encryption',
          spaceId: 'space-comp',
          status: 'current',
          ownerId: 'acc-owner-1',
          authorId: 'acc-owner-1',
          versionNumber: 2,
          storageHtml: RFC_9001_V2_HTML,
          webui: '/spaces/COMP/pages/9001',
        },
      ],
      jiraIssues: [issueContinuing, issueApprovedExc, issueNewlyConflicting, issueStaysAligned],
      twgByPageId: {
        '9001': { owners: [{ accountId: 'acc-owner-1', name: 'Priya Nair' }] },
      },
      teamsByUserId: {
        'acc-owner-1': [{ id: 'team-sec-arch', displayName: 'Security Architecture' }],
      },
    });

    const txCountBefore = store.transact.mock.callCount();

    const dynProps = await getDynamicProperties({
      extension: { content: { id: '9001', type: 'page' } },
    });
    assert.equal(dynProps.title, 'DecisionTrace · Sync v1→v2');
    assert.match(dynProps.tooltip, /v2.*v1/i);

    const details = (await handler(bylineDetailsRequest('9001', 'page'))) as ConfluenceBylineDetailsResponse;
    assert.equal(details.ok, true);
    assert.equal(details.state, 'SYNC_NEEDED');
    assert.equal(details.policy?.activePageVersion, 1);
    assert.equal(details.policy?.livePageVersion, 2);

    assert.ok(details.revisionImpact, 'Expected live read-only revisionImpact preview');
    assert.equal(details.revisionImpact.evaluatedIssueCount, 4);
    assert.equal(details.revisionImpact.newlyConflictingCount, 1);
    assert.equal(details.revisionImpact.invalidatedExceptionCount, 1);
    assert.equal(details.revisionImpact.continuingConflictCount, 1);
    assert.equal(details.revisionImpact.staysAlignedCount, 1);

    const fin2Impact = details.revisionImpact.affectedIssues.find((i) => i.issueKey === 'FIN-2');
    assert.equal(fin2Impact?.impactType, 'EXCEPTION_INVALIDATED');
    assert.equal(fin2Impact?.invalidatedExceptionStatus, 'APPROVED');

    const fin3Impact = details.revisionImpact.affectedIssues.find((i) => i.issueKey === 'FIN-3');
    assert.equal(fin3Impact?.impactType, 'NEW_CONFLICT');

    // Strictly read-only: zero KVS writes during byline inspection
    assert.equal(store.transact.mock.callCount(), txCountBefore);
  });

  it('HTTP 403 and 404 non-disclosure: returns neutral DecisionTrace / UNTRACKED with zero policy title, rules, or version leaked', async (t) => {
    const { getDynamicProperties, handler } = await loadBylineResolver();
    createInMemoryKvsMock(t);

    await seedTrackedRfcPolicy({
      pageId: '9001',
      title: 'TOP-SECRET-ALGO-9001: Restricted Compliance Standard',
      version: 4,
      forbiddenTerms: ['secret-vendor-xyz'],
      requiredTerms: ['quantum-hsm-9001'],
      ownerDisplayName: 'Confidential Owner Name',
    });

    const apiMock = createBylineApiMock(t);

    for (const statusCode of [403, 404] as const) {
      apiMock.resetCallCounts();
      apiMock.setConfluenceOverride(statusCode);

      const dynProps = await getDynamicProperties({
        extension: { content: { id: '9001', type: 'page' } },
      });
      assert.equal(dynProps.title, 'DecisionTrace');
      const dynJson = JSON.stringify(dynProps);
      assert.ok(!dynJson.includes('TOP-SECRET-ALGO-9001'));
      assert.ok(!dynJson.includes('v4'));
      assert.ok(!dynJson.includes('HIGH'));

      const details = (await handler(bylineDetailsRequest('9001', 'page'))) as ConfluenceBylineDetailsResponse;
      assert.equal(details.ok, true);
      assert.equal(details.state, 'UNTRACKED');
      assert.equal(details.policy, undefined);
      assert.equal(details.pageTitle, undefined);
      assert.equal(details.evaluatedJiraIssueCount, 0);
      assert.deepEqual(details.impactedIssues, []);

      const serialized = JSON.stringify(details);
      for (const secret of [
        'TOP-SECRET-ALGO-9001',
        'secret-vendor-xyz',
        'quantum-hsm-9001',
        'Confidential Owner Name',
      ]) {
        assert.ok(
          !serialized.includes(secret),
          `HTTP ${statusCode} response must not disclose "${secret}"`
        );
      }
      assert.equal(apiMock.calls.jira.length, 0);
      assert.equal(apiMock.calls.twg.length, 0);
    }
  });

  it('HTTP 401 and network outage fail-closed: getBylineDetails returns UNAVAILABLE and getDynamicProperties returns neutral fallback without throwing', async (t) => {
    const { getDynamicProperties, handler } = await loadBylineResolver();
    t.mock.method(console, 'error', () => undefined);
    createInMemoryKvsMock(t);

    await seedTrackedRfcPolicy({
      pageId: '9001',
      title: 'RFC-9001: Secret Guardrail',
      version: 2,
      forbiddenTerms: ['forbidden-leak-token'],
    });

    const apiMock = createBylineApiMock(t);

    for (const failureMode of [401, 'NETWORK_ERROR'] as const) {
      apiMock.resetCallCounts();
      apiMock.setConfluenceOverride(failureMode);

      const dynProps = await getDynamicProperties({
        extension: { content: { id: '9001', type: 'page' } },
      });
      assert.equal(dynProps.title, 'DecisionTrace');
      assert.ok(!JSON.stringify(dynProps).includes('RFC-9001'));

      const details = (await handler(bylineDetailsRequest('9001', 'page'))) as ConfluenceBylineDetailsResponse;
      assert.equal(details.ok, false);
      assert.equal(details.state, 'UNAVAILABLE');
      assert.equal(details.pageId, '9001');
      assert.equal(details.policy, undefined);
      assert.ok(details.error && details.error.length > 0);
      assert.ok(!JSON.stringify(details).includes('forbidden-leak-token'));
      assert.equal(apiMock.calls.jira.length, 0);
      assert.equal(apiMock.calls.twg.length, 0);
    }
  });

  it('Jira access unavailable graceful degradation (HTTP 403 and 500): returns ok=true with policy metadata, Teamwork Graph, and jiraAccessUnavailable=true', async (t) => {
    const { handler } = await loadBylineResolver();
    t.mock.method(console, 'error', () => undefined);
    t.mock.method(console, 'warn', () => undefined);
    createInMemoryKvsMock(t);

    const decision = await seedTrackedRfcPolicy({
      pageId: '9001',
      title: 'RFC-9001: EU Customer PII Encryption',
      version: 1,
    });

    const apiMock = createBylineApiMock(t, {
      pages: [
        {
          id: '9001',
          title: 'RFC-9001: EU Customer PII Encryption',
          spaceId: 'space-comp',
          status: 'current',
          ownerId: 'acc-owner-1',
          authorId: 'acc-owner-1',
          versionNumber: 1,
          storageHtml: RFC_9001_V1_HTML,
          webui: '/spaces/COMP/pages/9001',
        },
      ],
      twgByPageId: {
        '9001': { owners: [{ accountId: 'acc-owner-1', name: 'Priya Nair' }] },
      },
      teamsByUserId: {
        'acc-owner-1': [{ id: 'team-sec-arch', displayName: 'Security Architecture' }],
      },
    });

    for (const jiraStatus of [403, 500] as const) {
      apiMock.setJiraOverride(jiraStatus);

      const details = (await handler(bylineDetailsRequest('9001', 'page'))) as ConfluenceBylineDetailsResponse;
      assert.equal(details.ok, true);
      assert.equal(details.state, 'ACTIVE_CURRENT');
      assert.equal(details.jiraAccessUnavailable, true);
      assert.equal(details.policy?.id, decision.id);
      assert.equal(details.policy?.title, decision.title);
      assert.equal(details.evaluatedJiraIssueCount, 0);
      assert.equal(details.conflictingIssueCount, 0);
      assert.deepEqual(details.impactedIssues, []);
      assert.equal(details.graphContext.available, true);
      assert.equal(details.graphContext.source, 'TEAMWORK_GRAPH');
      assert.deepEqual(
        details.graphContext.pageOwners.map((o) => o.title),
        ['Priya Nair']
      );
      assert.deepEqual(
        details.graphContext.teams.map((team) => team.title),
        ['Security Architecture']
      );
    }
  });

  it('Jira issue permission isolation: cached KVS result:SECRET-1 never leaks into counts or impactedIssues when omitted by caller requestJira', async (t) => {
    const { handler } = await loadBylineResolver();
    const store = createInMemoryKvsMock(t);

    const decision = await seedTrackedRfcPolicy({
      pageId: '9001',
      title: 'RFC-9001: EU Customer PII Encryption',
      version: 1,
    });

    const registry = store.entities.get('governance-state:registry') as { token: string };
    // Pre-populate KVS cache with a conflicting scan for SECRET-1 (restricted Jira project).
    const saved = await saveScanResult({
      issueKey: 'SECRET-1',
      issueId: '99999',
      issueUpdatedAt: '2026-12-09T11:00:00.000Z',
      issueSummary: 'Classified M&A customer PII Mixpanel export',
      status: 'CONFLICT',
      matchedDecisions: [
        {
          decisionId: decision.id,
          decisionRevision: decision.updatedAt,
          decisionTitle: decision.title,
          domain: decision.domain,
          severity: decision.severity,
          matchType: 'FORBIDDEN_PATTERN',
          confidenceScore: 95,
          matchedTopicTerms: ['pii'],
          matchedForbiddenTerms: ['mixpanel'],
          missingRequiredTerms: ['aes-256', 'kms'],
          reason: 'Forbidden Mixpanel usage in SECRET-1.',
        },
      ],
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
        queriedAt: '2026-12-09T11:00:00.000Z',
      },
      evaluatedDecisionCount: 1,
      registryVersion: registry.token,
      reviewFingerprint: 'secret-fingerprint-1',
      scannedAt: '2026-12-09T11:00:00.000Z',
      triggeredBy: 'TRIGGER',
    });
    assert.equal(saved, true);
    assert.ok(store.kv.has('result:SECRET-1'));

    // Caller's requestJira returns only PUB-1 (aligned), NEVER SECRET-1.
    createBylineApiMock(t, {
      pages: [
        {
          id: '9001',
          title: 'RFC-9001: EU Customer PII Encryption',
          spaceId: 'space-comp',
          status: 'current',
          ownerId: 'acc-owner-1',
          authorId: 'acc-owner-1',
          versionNumber: 1,
          storageHtml: RFC_9001_V1_HTML,
          webui: '/spaces/COMP/pages/9001',
        },
      ],
      jiraIssues: [
        {
          id: '30001',
          key: 'PUB-1',
          projectKey: 'PUB',
          summary: 'Compliant encrypted customer PII onboarding analytics',
          description: 'Customer PII onboarding analytics encrypted at rest with AES-256 and KMS.',
          updated: '2026-12-09T11:05:00.000Z',
        },
      ],
    });

    const details = (await handler(bylineDetailsRequest('9001', 'page'))) as ConfluenceBylineDetailsResponse;
    assert.equal(details.ok, true);
    assert.equal(details.state, 'ACTIVE_CURRENT');
    assert.equal(details.evaluatedJiraIssueCount, 1);
    assert.equal(details.conflictingIssueCount, 0);
    assert.equal(details.pendingExceptionCount, 0);
    assert.equal(details.approvedExceptionCount, 0);
    assert.deepEqual(details.impactedIssues, []);
    assert.ok(!JSON.stringify(details).includes('SECRET-1'));
    assert.ok(!JSON.stringify(details).includes('Classified M&A'));
  });

  it('untracked RFC detection: flags structured RFC pages with hasRfcStructure=true and plain meeting notes with hasRfcStructure=false', async (t) => {
    const { handler } = await loadBylineResolver();
    createInMemoryKvsMock(t);

    createBylineApiMock(t, {
      pages: [
        {
          id: '8001',
          title: 'RFC-8001: Analytics Privacy Guardrails',
          spaceId: 'space-comp',
          status: 'current',
          ownerId: 'acc-owner-1',
          authorId: 'acc-owner-1',
          versionNumber: 1,
          storageHtml: [
            '<p>Domain: DATA_PRIVACY</p>',
            '<p>Forbidden Terms: mixpanel, segment</p>',
            '<p>Required Guardrails: aes-256, kms</p>',
          ].join('\n'),
          webui: '/spaces/COMP/pages/8001',
        },
        {
          id: '8002',
          title: 'Weekly Team Sync - Dec 9',
          spaceId: 'space-eng',
          status: 'current',
          ownerId: 'acc-owner-1',
          authorId: 'acc-owner-1',
          versionNumber: 1,
          storageHtml:
            '<p>Agenda: Q4 sprint demo schedule, holiday PTO calendar, and lunch spots for Friday.</p>',
          webui: '/spaces/ENG/pages/8002',
        },
      ],
    });

    const rfcDetails = (await handler(bylineDetailsRequest('8001', 'page'))) as ConfluenceBylineDetailsResponse;
    assert.equal(rfcDetails.ok, true);
    assert.equal(rfcDetails.state, 'UNTRACKED');
    assert.equal(rfcDetails.pageId, '8001');
    assert.equal(rfcDetails.hasRfcStructure, true);

    const notesDetails = (await handler(bylineDetailsRequest('8002', 'page'))) as ConfluenceBylineDetailsResponse;
    assert.equal(notesDetails.ok, true);
    assert.equal(notesDetails.state, 'UNTRACKED');
    assert.equal(notesDetails.pageId, '8002');
    assert.equal(notesDetails.hasRfcStructure, false);
  });

  it('audit regressions (M-2/M-3): prevents tooltip existence oracle across untracked/403/401 and ignores plain prose mentioning encryption without RFC labels', async (t) => {
    const { getDynamicProperties, handler } = await loadBylineResolver();
    createInMemoryKvsMock(t);

    await seedTrackedRfcPolicy({
      pageId: '9101',
      title: 'RFC-9101: Secret Compliance Guardrail',
      version: 1,
    });

    const apiMock = createBylineApiMock(t, {
      pages: [
        {
          id: '9102',
          title: 'Sprint Retro Notes',
          spaceId: 'space-eng',
          status: 'current',
          ownerId: 'acc-owner-1',
          authorId: 'acc-owner-1',
          versionNumber: 1,
          storageHtml:
            '<p>Reminder: our staging bucket must use encryption and audit log rotation next quarter.</p>',
          webui: '/spaces/ENG/pages/9102',
        },
      ],
    });

    // Untracked page vs tracked+403 vs tracked+401 must return byte-for-byte identical neutral properties (M-2)
    const untrackedProps = await getDynamicProperties({
      extension: { content: { id: '99999', type: 'page' } },
    });
    apiMock.setConfluenceOverride(403);
    const restrictedProps = await getDynamicProperties({
      extension: { content: { id: '9101', type: 'page' } },
    });
    apiMock.setConfluenceOverride(401);
    const unavailableProps = await getDynamicProperties({
      extension: { content: { id: '9101', type: 'page' } },
    });
    assert.deepEqual(restrictedProps, untrackedProps);
    assert.deepEqual(unavailableProps, untrackedProps);

    // Plain prose mentioning guardrail terms without structured RFC labels must NOT flag hasRfcStructure (M-3)
    apiMock.setConfluenceOverride(undefined);
    const retroDetails = (await handler(bylineDetailsRequest('9102', 'page'))) as ConfluenceBylineDetailsResponse;
    assert.equal(retroDetails.ok, true);
    assert.equal(retroDetails.state, 'UNTRACKED');
    assert.equal(retroDetails.hasRfcStructure, false);
  });

  it('audit regression (M-4): surfaces controlsMissing and controlsExceededLimit on SYNC_NEEDED even when zero visible Jira issues exist', async (t) => {
    const { handler } = await loadBylineResolver();
    createInMemoryKvsMock(t);

    await seedTrackedRfcPolicy({
      pageId: '9201',
      title: 'RFC-9201: Policy With Stripped Controls',
      version: 1,
    });
    await seedTrackedRfcPolicy({
      pageId: '9202',
      title: 'RFC-9202: Policy With Over-Limit Controls',
      version: 1,
    });

    createBylineApiMock(t, {
      pages: [
        {
          id: '9201',
          title: 'RFC-9201: Policy With Stripped Controls',
          spaceId: 'space-comp',
          status: 'current',
          ownerId: 'acc-owner-1',
          authorId: 'acc-owner-1',
          versionNumber: 2,
          storageHtml: [
            '<p>Domain: DATA_PRIVACY</p>',
            '<p>Forbidden Terms: None</p>',
            '<p>Required Guardrails: None</p>',
          ].join('\n'),
          webui: '/spaces/COMP/pages/9201',
        },
        {
          id: '9202',
          title: 'RFC-9202: Policy With Over-Limit Controls',
          spaceId: 'space-comp',
          status: 'current',
          ownerId: 'acc-owner-1',
          authorId: 'acc-owner-1',
          versionNumber: 2,
          storageHtml: [
            '<p>Domain: DATA_PRIVACY</p>',
            '<p>Required Guardrails: region-1 OR region-2 OR region-3 OR region-4 OR region-5 OR region-6 OR region-7 OR region-8 OR region-9</p>',
          ].join('\n'),
          webui: '/spaces/COMP/pages/9202',
        },
      ],
      jiraIssues: [],
    });

    const missingRes = (await handler(bylineDetailsRequest('9201', 'page'))) as ConfluenceBylineDetailsResponse;
    assert.equal(missingRes.ok, true);
    assert.equal(missingRes.state, 'SYNC_NEEDED');
    assert.equal(missingRes.evaluatedJiraIssueCount, 0);
    assert.equal(missingRes.revisionImpact?.controlsMissing, true);

    const overLimitRes = (await handler(bylineDetailsRequest('9202', 'page'))) as ConfluenceBylineDetailsResponse;
    assert.equal(overLimitRes.ok, true);
    assert.equal(overLimitRes.state, 'SYNC_NEEDED');
    assert.equal(overLimitRes.evaluatedJiraIssueCount, 0);
    assert.equal(overLimitRes.revisionImpact?.controlsExceededLimit, true);
  });
});
