import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { describe, it, type TestContext } from 'node:test';
import api from '@forge/api';
import { kvs } from '@forge/kvs';
import type { DashboardResponse } from '../src/resolvers/projectPageResolver.ts';
import type { IssueGovernancePayload } from '../src/resolvers/issuePanelResolver.ts';
import type { PolicyImpactSummary } from '../src/services/policyImpactService.ts';
import type {
  BylineDynamicProperties,
  CheckDecisionConflictsActionOutput,
  ConfluenceBylineDetailsResponse,
  DecisionRecord,
  ExceptionRecord,
  ListActiveDecisionsActionOutput,
  RequestDecisionExceptionActionOutput,
  ScanResult,
} from '../src/types/index.ts';

const TEST_CLOUD_ID = '11112222-3333-4444-8555-666677778888';
const PROJECT_KEY = 'GFG';
const CONFLUENCE_BASE_URL = 'https://decisiontrace-qa.atlassian.net';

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

interface MockUser {
  accountId: string;
  displayName: string;
  isAdmin: boolean;
  canBrowse: boolean;
  canViewConfluencePages?: boolean;
}

interface MockJiraIssue {
  id: string;
  key: string;
  summary: string;
  description: string;
  projectKey: string;
  updated: string;
  labels?: string[];
  components?: string[];
  issueType?: string;
  status?: string;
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

interface PostedJiraComment {
  issueKey: string;
  body: unknown;
}

/**
 * Node's native ESM resolver requires explicit `.ts` extensions on relative imports,
 * whereas Forge's bundler resolves extensionless `./foo` imports inside `src/`.
 * Also bridges `@forge/resolver` CJS/ESM default-export interop.
 */
async function loadSrcModules() {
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
    const [
      projectPageResolver,
      issuePanelResolver,
      confluenceBylineResolver,
      checkDecisionConflicts,
      listActiveDecisions,
      requestDecisionException,
      issueDriftTrigger,
    ] = await Promise.all([
      import('../src/resolvers/projectPageResolver.ts'),
      import('../src/resolvers/issuePanelResolver.ts'),
      import('../src/resolvers/confluenceBylineResolver.ts'),
      import('../src/actions/checkDecisionConflicts.ts'),
      import('../src/actions/listActiveDecisions.ts'),
      import('../src/actions/requestDecisionException.ts'),
      import('../src/triggers/issueDriftTrigger.ts'),
    ]);
    return {
      projectPageHandler: projectPageResolver.handler,
      issuePanelHandler: issuePanelResolver.handler,
      bylineHandler: confluenceBylineResolver.handler,
      bylineDynamicProperties: confluenceBylineResolver.getDynamicProperties,
      checkDecisionConflicts: checkDecisionConflicts.handler,
      listActiveDecisions: listActiveDecisions.handler,
      requestDecisionException: requestDecisionException.handler,
      issueDriftTrigger: issueDriftTrigger.run,
    };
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
      if (typeof actual === 'string' && typeof expected === 'string') {
        return actual > expected;
      }
      if (typeof actual === 'number' && typeof expected === 'number') {
        return actual > expected;
      }
      return false;
    case 'LESS_THAN_EQUAL_TO':
      if (typeof actual === 'string' && typeof expected === 'string') {
        return actual <= expected;
      }
      if (typeof actual === 'number' && typeof expected === 'number') {
        return actual <= expected;
      }
      return false;
    default:
      throw new Error(`Unsupported KVS transaction condition in QA harness: ${cond.condition}`);
  }
}

function evaluateConditionGroup(
  current: Record<string, unknown> | undefined,
  group?: TransactionConditionGroup
): boolean {
  if (!group) return true;
  if (group.and && group.and.length > 0) {
    if (!group.and.every((cond) => evaluateCondition(current, cond))) {
      return false;
    }
  }
  if (group.or && group.or.length > 0) {
    if (!group.or.some((cond) => evaluateCondition(current, cond))) {
      return false;
    }
  }
  return true;
}

/**
 * Full-fidelity in-memory Forge KVS mock supporting entities, lexicographically
 * ordered prefix queries with pagination, batchGet, and atomic CAS transactions
 * (`check` + `set` with `and` / `or` conditions).
 */
function createFullKvsMock(t: TestContext) {
  const kv = new Map<string, unknown>();
  const entities = new Map<string, Record<string, unknown>>();
  const transactions: Transaction[] = [];

  const entityKey = (entityName: string, key: string) => `${entityName}:${key}`;

  t.mock.method(transport, 'get', async (req: { key: string }) => {
    const val = kv.get(req.key);
    return val !== undefined ? structuredClone(val) : undefined;
  });

  t.mock.method(
    transport,
    'getEntity',
    async (req: { entityName: string; key: string }) => {
      const val = entities.get(entityKey(req.entityName, req.key));
      return val !== undefined ? structuredClone(val) : undefined;
    }
  );

  t.mock.method(
    transport,
    'query',
    async (req: {
      where?: Array<{ values?: unknown[]; value?: unknown }>;
      limit?: number;
      cursor?: string;
    }) => {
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

  t.mock.method(transport, 'batchGet', async (items: Array<{ key: string }>) => {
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

    // Validate all checks and write conditions atomically before applying mutations.
    for (const check of checks) {
      const current = check.entityName
        ? entities.get(entityKey(check.entityName, check.key))
        : (kv.get(check.key) as Record<string, unknown> | undefined);
      if (!evaluateConditionGroup(current, check.conditions)) {
        throw new Error(`Synthetic KVS check condition conflict on ${check.key}`);
      }
    }

    for (const write of writes) {
      const current = write.entityName
        ? entities.get(entityKey(write.entityName, write.key))
        : (kv.get(write.key) as Record<string, unknown> | undefined);
      if (!evaluateConditionGroup(current, write.conditions)) {
        throw new Error(`Synthetic KVS set condition conflict on ${write.key}`);
      }
    }

    // Apply writes atomically.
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

  return { kv, entities, transactions, transact };
}

function makeAdfDoc(text: string) {
  return {
    type: 'doc',
    version: 1,
    content: [
      {
        type: 'paragraph',
        content: [{ type: 'text', text }],
      },
    ],
  };
}

function toRawJiraIssue(issue: MockJiraIssue) {
  return {
    id: issue.id,
    key: issue.key,
    fields: {
      summary: issue.summary,
      description: makeAdfDoc(issue.description),
      labels: issue.labels ?? [],
      components: (issue.components ?? []).map((name) => ({ name })),
      issuetype: { name: issue.issueType ?? 'Story' },
      status: { name: issue.status ?? 'In Progress' },
      project: { key: issue.projectKey },
      updated: issue.updated,
    },
  };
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

function extractUrlString(path: unknown): string {
  if (typeof path === 'string') return path;
  if (path && typeof path === 'object' && 'value' in path) {
    return String((path as { value?: unknown }).value ?? '');
  }
  return String(path);
}

/**
 * Stateful Forge API mock covering Jira REST v3, Confluence REST v2, and
 * Teamwork Graph (`asUser` and `asApp`) with dynamic active-account switching.
 */
function createForgeEnvironmentMock(
  t: TestContext,
  initial: {
    activeUser: MockUser;
    issues: MockJiraIssue[];
    confluencePages: MockConfluencePage[];
    usersById: Record<string, MockUser>;
  }
) {
  let activeUser: MockUser = initial.activeUser;
  const issues = new Map<string, MockJiraIssue>(
    initial.issues.map((issue) => [issue.key.toUpperCase(), issue])
  );
  const confluencePages = new Map<string, MockConfluencePage>(
    initial.confluencePages.map((page) => [page.id, page])
  );
  const jiraComments: PostedJiraComment[] = [];

  const handleJiraRequest = async (
    path: unknown,
    init?: { method?: string; body?: string },
    mode: 'user' | 'app' = 'user'
  ) => {
    const rawUrl = extractUrlString(path);
    const parsedUrl = new URL(rawUrl, 'https://localhost');
    const pathname = parsedUrl.pathname;
    const method = (init?.method ?? 'GET').toUpperCase();

    if (pathname === '/rest/api/3/myself') {
      return {
        ok: true,
        status: 200,
        headers: new Headers(),
        json: async () => ({
          accountId: activeUser.accountId,
          displayName: activeUser.displayName,
        }),
      };
    }

    if (pathname === '/rest/api/3/mypermissions') {
      const permissionsParam = parsedUrl.searchParams.get('permissions') ?? '';
      const isBrowse = permissionsParam.includes('BROWSE_PROJECTS');
      const permKey = isBrowse ? 'BROWSE_PROJECTS' : 'ADMINISTER';
      const allowed = isBrowse ? activeUser.canBrowse : activeUser.isAdmin;
      return {
        ok: true,
        status: 200,
        headers: new Headers(),
        json: async () => ({
          permissions: { [permKey]: { havePermission: allowed } },
        }),
      };
    }

    if (pathname === '/rest/api/3/search/jql') {
      const jql = parsedUrl.searchParams.get('jql') ?? '';
      const projectMatch = /project\s*=\s*"([^"]+)"/i.exec(jql);
      const requestedProject = projectMatch?.[1]?.toUpperCase();
      const maxResults = Number.parseInt(parsedUrl.searchParams.get('maxResults') ?? '15', 10);

      const matching = [...issues.values()]
        .filter((issue) => !requestedProject || issue.projectKey.toUpperCase() === requestedProject)
        .sort((a, b) => b.updated.localeCompare(a.updated))
        .slice(0, Number.isFinite(maxResults) ? maxResults : 15)
        .map(toRawJiraIssue);

      return {
        ok: true,
        status: 200,
        headers: new Headers(),
        json: async () => ({ issues: matching }),
      };
    }

    const commentMatch = /^\/rest\/api\/3\/issue\/([^/]+)\/comment$/.exec(pathname);
    if (commentMatch && method === 'POST') {
      const issueKey = decodeURIComponent(commentMatch[1]!).toUpperCase();
      if (!issues.has(issueKey)) {
        return { ok: false, status: 404, headers: new Headers(), json: async () => ({}) };
      }
      jiraComments.push({
        issueKey,
        body: init?.body ? JSON.parse(init.body) : undefined,
      });
      return {
        ok: true,
        status: 201,
        headers: new Headers(),
        json: async () => ({ id: `comment-${jiraComments.length}` }),
      };
    }

    const issueMatch = /^\/rest\/api\/3\/issue\/([^/]+)$/.exec(pathname);
    if (issueMatch && method === 'GET') {
      const issueKey = decodeURIComponent(issueMatch[1]!).toUpperCase();
      const found = issues.get(issueKey);
      if (!found || (mode === 'user' && !activeUser.canBrowse)) {
        return { ok: false, status: 404, headers: new Headers(), json: async () => ({}) };
      }
      return {
        ok: true,
        status: 200,
        headers: new Headers(),
        json: async () => toRawJiraIssue(found),
      };
    }

    return { ok: false, status: 404, headers: new Headers(), json: async () => ({}) };
  };

  const handleConfluenceRequest = async (path: unknown, mode: 'user' | 'app' = 'user') => {
    const rawUrl = extractUrlString(path);
    const parsedUrl = new URL(rawUrl, 'https://localhost');
    const pathname = parsedUrl.pathname;

    if (mode === 'user' && activeUser.canViewConfluencePages === false) {
      return {
        ok: false,
        status: 403,
        headers: new Headers(),
        json: async () => ({ message: 'Forbidden' }),
      };
    }

    if (pathname === '/wiki/api/v2/pages') {
      const idFilter = parsedUrl.searchParams.get('id');
      const requestedIds = idFilter
        ? new Set(
            idFilter
              .split(',')
              .map((id) => id.trim())
              .filter(Boolean)
          )
        : undefined;

      const results = [...confluencePages.values()]
        .filter((page) => !requestedIds || requestedIds.has(page.id))
        .map(toRawConfluencePage);

      return {
        ok: true,
        status: 200,
        headers: new Headers(),
        json: async () => ({
          results,
          _links: { base: CONFLUENCE_BASE_URL },
        }),
      };
    }

    const pageMatch = /^\/wiki\/api\/v2\/pages\/(\d+)$/.exec(pathname);
    if (pageMatch) {
      const pageId = pageMatch[1]!;
      const page = confluencePages.get(pageId);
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
  };

  const handleTeamworkGraph = async (
    _query: string,
    variables?: Record<string, unknown>,
    operationName?: string
  ) => {
    if (operationName === 'decisionTrace_pageOwners') {
      const pageAri = String(variables?.pageAri ?? '');
      const pageId = /page\/(\d+)$/.exec(pageAri)?.[1];
      const page = pageId ? confluencePages.get(pageId) : undefined;
      const owner = page ? initial.usersById[page.ownerId] : undefined;
      return {
        ok: true,
        status: 200,
        headers: new Headers(),
        json: async () => ({
          data: {
            confluencePageOwners: {
              edges: owner
                ? [
                    {
                      node: {
                        id: `ari:cloud:identity::user/${owner.accountId}`,
                        accountId: owner.accountId,
                        name: owner.displayName,
                      },
                    },
                  ]
                : [],
            },
          },
        }),
      };
    }

    if (operationName === 'decisionTrace_pageContributors') {
      return {
        ok: true,
        status: 200,
        headers: new Headers(),
        json: async () => ({
          data: {
            confluencePageContributors: { edges: [] },
          },
        }),
      };
    }

    if (operationName === 'decisionTrace_userTeams') {
      return {
        ok: true,
        status: 200,
        headers: new Headers(),
        json: async () => ({
          data: {
            atlassianUserInTeams: {
              edges: [
                {
                  node: {
                    id: 'ari:cloud:identity::team/team-sec-arch',
                    displayName: 'Security Architecture',
                  },
                },
              ],
            },
          },
        }),
      };
    }

    return { ok: true, status: 200, headers: new Headers(), json: async () => ({ data: {} }) };
  };

  const userClient = {
    requestJira: (path: unknown, init?: { method?: string; body?: string }) =>
      handleJiraRequest(path, init, 'user'),
    requestConfluence: (path: unknown) => handleConfluenceRequest(path, 'user'),
    requestTeamworkGraph: handleTeamworkGraph,
  } as unknown as ReturnType<typeof api.asUser>;

  const appClient = {
    requestJira: (path: unknown, init?: { method?: string; body?: string }) =>
      handleJiraRequest(path, init, 'app'),
    requestConfluence: (path: unknown) => handleConfluenceRequest(path, 'app'),
  } as unknown as ReturnType<typeof api.asApp>;

  t.mock.method(api, 'asUser', () => userClient);
  t.mock.method(api, 'asApp', () => appClient);

  return {
    setActiveUser(user: MockUser) {
      activeUser = user;
    },
    issues,
    confluencePages,
    jiraComments,
  };
}

function projectRequest(functionKey: string, payload: Record<string, unknown> = {}) {
  return {
    call: { functionKey, payload },
    context: {
      cloudId: TEST_CLOUD_ID,
      extension: { project: { key: PROJECT_KEY } },
    },
  } as never;
}

function issuePanelRequest(
  issueKey: string,
  functionKey: string,
  payload: Record<string, unknown> = {}
) {
  return {
    call: { functionKey, payload },
    context: {
      cloudId: TEST_CLOUD_ID,
      extension: { issue: { key: issueKey } },
    },
  } as never;
}

function bylineDetailsRequest(pageId: string, contentType = 'page') {
  return {
    call: { functionKey: 'getBylineDetails', payload: {} },
    context: {
      cloudId: TEST_CLOUD_ID,
      extension: { content: { id: pageId, type: contentType } },
    },
  } as never;
}

describe('DecisionTrace Full-Lifecycle End-to-End Integration QA', () => {
  it('executes the complete judge & production lifecycle from fresh onboarding through revision upgrade and Pre-PR advisory', async (t) => {
    const {
      projectPageHandler,
      issuePanelHandler,
      checkDecisionConflicts,
      listActiveDecisions,
      requestDecisionException,
      issueDriftTrigger,
    } = await loadSrcModules();

    // Suppress expected error/warn logs from negative-path assertions (e.g. non-admin & SoD rejections).
    t.mock.method(console, 'error', () => undefined);
    t.mock.method(console, 'warn', () => undefined);
    t.mock.method(console, 'log', () => undefined);

    const store = createFullKvsMock(t);

    // Three realistic personas:
    // - Account A: Jira Admin & engineering lead (requester on GFG-1 — proving SoD blocks even an admin from self-approving!)
    // - Account B: Independent Jira Admin & Security Architect (policy importer & independent reviewer)
    // - Regular Developer: Non-admin Jira user (verifies admin-only policy management guard)
    const accountA: MockUser = {
      accountId: 'acc-lead-a',
      displayName: 'Alex Rivera',
      isAdmin: true,
      canBrowse: true,
    };
    const accountB: MockUser = {
      accountId: 'acc-security-b',
      displayName: 'Priya Nair',
      isAdmin: true,
      canBrowse: true,
    };
    const regularDev: MockUser = {
      accountId: 'acc-dev-c',
      displayName: 'Samira Patel',
      isAdmin: false,
      canBrowse: true,
    };

    const rfc9001V1Html = [
      '<p>Domain: DATA_PRIVACY</p>',
      '<p>Severity: HIGH</p>',
      '<p>Decision: Customer PII onboarding and analytics workloads must encrypt data at rest with AES-256 and KMS and must never send events to Mixpanel.</p>',
      '<p>Keywords: pii, customer data, onboarding, analytics</p>',
      '<p>Forbidden Terms: mixpanel</p>',
      '<p>Required Guardrails: aes-256, kms</p>',
    ].join('\n');

    const rfc9001V2Html = [
      '<p>Domain: DATA_PRIVACY</p>',
      '<p>Severity: HIGH</p>',
      '<p>Decision: Customer PII onboarding and analytics workloads must encrypt data at rest with AES-256 and KMS, enforce EU residency in eu-central-1 or eu-west-1, and must never send events to Mixpanel.</p>',
      '<p>Keywords: pii, customer data, onboarding, analytics</p>',
      '<p>Forbidden Terms: mixpanel</p>',
      '<p>Required Guardrails: aes-256, kms, eu-central-1 OR eu-west-1</p>',
    ].join('\n');

    const env = createForgeEnvironmentMock(t, {
      activeUser: accountB,
      usersById: {
        [accountA.accountId]: accountA,
        [accountB.accountId]: accountB,
        [regularDev.accountId]: regularDev,
      },
      issues: [
        {
          id: '10001',
          key: 'GFG-1',
          projectKey: PROJECT_KEY,
          summary: 'Stream customer onboarding PII events to Mixpanel',
          description:
            'Emit customer PII payload (email, full name, and onboarding step) directly to Mixpanel third-party analytics from the signup API worker without encryption.',
          updated: '2026-12-09T10:01:00.000Z',
        },
        {
          id: '10002',
          key: 'GFG-2',
          projectKey: PROJECT_KEY,
          summary: 'Fast-track clinical patient PHI intake pilot database',
          description:
            'Store patient PHI and clinical intake records in an unencrypted pilot database without AES-256 encryption, defer BAA vendor review until phase 2, and dump debug traces to Datadog logs.',
          updated: '2026-12-09T10:02:00.000Z',
        },
        {
          id: '10003',
          key: 'GFG-3',
          projectKey: PROJECT_KEY,
          summary: 'Implement PCI-DSS tokenized checkout with Stripe Vault',
          description:
            'All cardholder payment submissions use Stripe Vault tokenization with strict idempotency keys and zero raw PAN stored. Customer PII metadata uses pseudonymization and is encrypted at rest using AES-256 via AWS KMS with immutable audit logs enabled and zero third-party analytics trackers.',
          updated: '2026-12-09T10:03:00.000Z',
        },
      ],
      confluencePages: [
        {
          id: '9001',
          title: 'RFC-9001: EU Customer PII Residency & Encryption',
          spaceId: 'space-comp-1',
          status: 'current',
          ownerId: accountB.accountId,
          authorId: accountB.accountId,
          versionNumber: 1,
          storageHtml: rfc9001V1Html,
          webui: '/spaces/COMP/pages/9001',
        },
      ],
    });

    // =========================================================================
    // PHASE 1: Fresh Site Onboarding (0 active policies)
    // =========================================================================
    env.setActiveUser(accountB);

    const freshDashboard = (await projectPageHandler(
      projectRequest('getDashboardData')
    )) as DashboardResponse;
    assert.equal(freshDashboard.ok, true);
    assert.equal(freshDashboard.projectKey, PROJECT_KEY);
    assert.deepEqual(freshDashboard.decisions, []);
    assert.equal(freshDashboard.canManagePolicies, true);
    assert.deepEqual(freshDashboard.scans, []);
    assert.equal(freshDashboard.staleScanCount, 0);
    assert.equal(freshDashboard.confluencePages.length, 1);
    assert.equal(freshDashboard.confluencePages[0]?.id, '9001');

    const freshPanelGfg1 = (await issuePanelHandler(
      issuePanelRequest('GFG-1', 'getIssueGovernanceState')
    )) as IssueGovernancePayload;
    assert.equal(freshPanelGfg1.ok, true);
    assert.equal(freshPanelGfg1.activeDecisionCount, 0);
    assert.equal(freshPanelGfg1.scan?.status, 'NO_POLICIES');
    assert.deepEqual(freshPanelGfg1.scan?.matchedDecisions, []);

    const freshActionCheck: CheckDecisionConflictsActionOutput = await checkDecisionConflicts(
      {
        title: 'Onboarding funnel telemetry',
        specText: 'Stream customer PII events to Mixpanel without encryption.',
      },
      { cloudId: TEST_CLOUD_ID }
    );
    assert.equal(freshActionCheck.success, true);
    assert.equal(freshActionCheck.status, 'NO_POLICIES');
    assert.equal(freshActionCheck.advisory, 'NO_POLICIES');
    assert.equal(freshActionCheck.evaluatedDecisionCount, 0);
    assert.equal(freshActionCheck.shouldBlockPr, true);

    // =========================================================================
    // PHASE 2: 1-Click Starter Policies -> Real Drift Detection
    // =========================================================================
    // Non-admin cannot load starter policies.
    env.setActiveUser(regularDev);
    const nonAdminLoad = (await projectPageHandler(
      projectRequest('loadStarterPolicies')
    )) as { ok: boolean; error?: string };
    assert.equal(nonAdminLoad.ok, false);
    assert.match(nonAdminLoad.error ?? '', /Only Jira administrators can manage policies/i);
    assert.equal(store.kv.size, 0);

    // Admin loads all 3 starter policies atomically.
    env.setActiveUser(accountB);
    const starterLoad = (await projectPageHandler(
      projectRequest('loadStarterPolicies')
    )) as {
      ok: boolean;
      createdCount: number;
      skippedCount: number;
      alreadyLoaded: boolean;
      decisions: DecisionRecord[];
      message: string;
    };
    assert.equal(starterLoad.ok, true);
    assert.equal(starterLoad.createdCount, 3);
    assert.equal(starterLoad.skippedCount, 0);
    assert.equal(starterLoad.alreadyLoaded, false);
    assert.equal(starterLoad.decisions.length, 3);

    const starterPiiPolicy = starterLoad.decisions.find((d) =>
      d.title.includes('PII Encryption')
    );
    const starterHipaaPolicy = starterLoad.decisions.find((d) =>
      d.title.includes('HIPAA Patient PHI')
    );
    const starterPciPolicy = starterLoad.decisions.find((d) =>
      d.title.includes('PCI-DSS Cardholder')
    );
    assert.ok(starterPiiPolicy && starterHipaaPolicy && starterPciPolicy);

    // Project-wide live scan evaluates all 3 issues -> 2 CONFLICT + 1 ALIGNED.
    const projectScan = (await projectPageHandler(
      projectRequest('scanProjectIssues')
    )) as {
      ok: boolean;
      attemptedCount: number;
      failedCount: number;
      scannedCount: number;
      conflictCount: number;
      scans: ScanResult[];
    };
    assert.equal(projectScan.ok, true);
    assert.equal(projectScan.attemptedCount, 3);
    assert.equal(projectScan.failedCount, 0);
    assert.equal(projectScan.scannedCount, 3);
    assert.equal(projectScan.conflictCount, 2);

    const scanByKey = new Map(projectScan.scans.map((scan) => [scan.issueKey, scan]));
    assert.equal(scanByKey.get('GFG-1')?.status, 'CONFLICT');
    assert.equal(scanByKey.get('GFG-2')?.status, 'CONFLICT');
    assert.equal(scanByKey.get('GFG-3')?.status, 'ALIGNED');
    assert.equal(scanByKey.get('GFG-1')?.freshness, 'CURRENT');
    assert.equal(scanByKey.get('GFG-3')?.matchedDecisions.length, 0);

    // Issue panel confirms exact findings & quoted evidence on GFG-1 and ALIGNED on GFG-3.
    const gfg1Panel = (await issuePanelHandler(
      issuePanelRequest('GFG-1', 'getIssueGovernanceState')
    )) as IssueGovernancePayload;
    assert.equal(gfg1Panel.ok, true);
    assert.equal(gfg1Panel.activeDecisionCount, 3);
    assert.equal(gfg1Panel.scan?.status, 'CONFLICT');
    assert.equal(gfg1Panel.scan?.matchedDecisions.length, 1);

    const gfg1Match = gfg1Panel.scan!.matchedDecisions[0]!;
    assert.equal(gfg1Match.decisionId, starterPiiPolicy.id);
    assert.equal(gfg1Match.matchType, 'FORBIDDEN_PATTERN');
    assert.ok(gfg1Match.matchedForbiddenTerms.includes('mixpanel'));
    assert.ok(gfg1Match.matchedForbiddenTerms.includes('third-party analytics'));
    assert.ok(gfg1Match.missingRequiredTerms.includes('aes-256'));
    assert.ok(gfg1Match.missingRequiredTerms.includes('kms'));
    const forbiddenFinding = gfg1Match.findings?.find(
      (f) => f.matchType === 'FORBIDDEN_PATTERN'
    );
    assert.ok(forbiddenFinding, 'GFG-1 must include structured FORBIDDEN_PATTERN finding');
    assert.ok(
      forbiddenFinding.evidence.some((quote) => /mixpanel/i.test(quote)),
      `Expected quoted Mixpanel evidence in ${JSON.stringify(forbiddenFinding.evidence)}`
    );

    const gfg3Panel = (await issuePanelHandler(
      issuePanelRequest('GFG-3', 'getIssueGovernanceState')
    )) as IssueGovernancePayload;
    assert.equal(gfg3Panel.ok, true);
    assert.equal(gfg3Panel.scan?.status, 'ALIGNED');
    assert.deepEqual(gfg3Panel.scan?.matchedDecisions, []);

    // Simulate real Jira issue lifecycle triggers publishing shared KVS scan snapshots
    // (required for dashboard cached scan freshness tracking and exception status recomputation).
    for (const issueKey of ['GFG-1', 'GFG-2', 'GFG-3']) {
      await issueDriftTrigger(
        {
          eventType: 'avi:jira:created:issue',
          issue: { key: issueKey },
          atlassianId: accountB.accountId,
        },
        { cloudId: TEST_CLOUD_ID }
      );
    }

    const postStarterDashboard = (await projectPageHandler(
      projectRequest('getDashboardData')
    )) as DashboardResponse;
    assert.equal(postStarterDashboard.ok, true);
    assert.equal(postStarterDashboard.decisions.length, 3);
    assert.equal(postStarterDashboard.scans.length, 3);
    assert.equal(postStarterDashboard.staleScanCount, 0);
    assert.ok(postStarterDashboard.scans.every((scan) => scan.freshness === 'CURRENT'));

    // =========================================================================
    // PHASE 3: Two-Account Exception Governance + Separation of Duties + Withdrawal
    // =========================================================================
    // Account A requests an exception on GFG-1 via issuePanelResolver.
    env.setActiveUser(accountA);
    const excReq1 = (await issuePanelHandler(
      issuePanelRequest('GFG-1', 'requestException', {
        decisionId: starterPiiPolicy.id,
        justification:
          'Temporary 7-day migration window while deprecating legacy Mixpanel worker in favor of internal KMS pipeline.',
      })
    )) as { ok: boolean; created?: boolean; commentPosted?: boolean; exception?: ExceptionRecord };
    assert.equal(excReq1.ok, true);
    assert.equal(excReq1.created, true);
    assert.equal(excReq1.commentPosted, true);
    assert.equal(excReq1.exception?.status, 'PENDING');
    assert.equal(excReq1.exception?.requestedByAccountId, accountA.accountId);
    const firstExceptionId = excReq1.exception!.id;

    // Issue panel for Account A reflects EXCEPTION (PENDING), withdrawable, NOT self-resolvable.
    const gfg1PendingPanel = (await issuePanelHandler(
      issuePanelRequest('GFG-1', 'getIssueGovernanceState')
    )) as IssueGovernancePayload;
    assert.equal(gfg1PendingPanel.ok, true);
    assert.equal(gfg1PendingPanel.scan?.status, 'EXCEPTION');
    assert.equal(gfg1PendingPanel.scan?.exceptionState, 'PENDING');
    assert.ok(gfg1PendingPanel.withdrawableExceptionIds?.includes(firstExceptionId));
    assert.ok(!gfg1PendingPanel.canResolveExceptionIds?.includes(firstExceptionId));

    // Separation of Duties: Account A (despite being a Jira admin!) cannot approve own exception.
    const selfApproveAttempt = (await projectPageHandler(
      projectRequest('resolveExceptionFromDashboard', {
        issueKey: 'GFG-1',
        exceptionId: firstExceptionId,
        resolution: 'APPROVED',
      })
    )) as { ok: boolean; error?: string };
    assert.equal(selfApproveAttempt.ok, false);
    assert.match(
      selfApproveAttempt.error ?? '',
      /different reviewer must resolve this exception/i
    );

    // Account A withdraws the pending exception -> GFG-1 returns to CONFLICT.
    const withdrawRes = (await projectPageHandler(
      projectRequest('withdrawException', {
        issueKey: 'GFG-1',
        exceptionId: firstExceptionId,
      })
    )) as { ok: boolean; exception?: ExceptionRecord; commentPosted?: boolean };
    assert.equal(withdrawRes.ok, true);
    assert.equal(withdrawRes.exception?.status, 'WITHDRAWN');
    assert.equal(withdrawRes.commentPosted, true);

    const gfg1AfterWithdraw = (await issuePanelHandler(
      issuePanelRequest('GFG-1', 'getIssueGovernanceState')
    )) as IssueGovernancePayload;
    assert.equal(gfg1AfterWithdraw.ok, true);
    assert.equal(gfg1AfterWithdraw.scan?.status, 'CONFLICT');
    assert.equal(gfg1AfterWithdraw.scan?.exceptionState, 'NONE');

    // Account A re-requests exception on GFG-1.
    const excReq2 = (await issuePanelHandler(
      issuePanelRequest('GFG-1', 'requestException', {
        decisionId: starterPiiPolicy.id,
        justification:
          'Updated compensating controls: PII stripped at edge proxy during 5-day Mixpanel sunset window.',
      })
    )) as { ok: boolean; created?: boolean; exception?: ExceptionRecord };
    assert.equal(excReq2.ok, true);
    assert.equal(excReq2.created, true);
    assert.equal(excReq2.exception?.status, 'PENDING');
    assert.notEqual(excReq2.exception?.id, firstExceptionId);
    const secondExceptionId = excReq2.exception!.id;

    // Also exercise the Rovo/MCP `requestDecisionException` action on GFG-2 (HIPAA PHI conflict)
    // and have Account B reject it so both APPROVED and REJECTED paths are verified end-to-end.
    const actionExcReq: RequestDecisionExceptionActionOutput = await requestDecisionException({
      issueKey: 'GFG-2',
      decisionId: starterHipaaPolicy.id,
      justification: 'Requesting short pilot exemption before executing BAA with database vendor.',
    });
    assert.equal(actionExcReq.success, true);
    assert.equal(actionExcReq.exception?.status, 'PENDING');
    assert.equal(actionExcReq.commentPosted, true);

    // Account B (independent admin/reviewer) sees both pending exceptions as resolvable.
    env.setActiveUser(accountB);
    const reviewerDashboardBefore = (await projectPageHandler(
      projectRequest('getDashboardData')
    )) as DashboardResponse;
    assert.equal(reviewerDashboardBefore.ok, true);
    assert.ok(reviewerDashboardBefore.canResolveExceptionIds?.includes(secondExceptionId));
    assert.ok(reviewerDashboardBefore.canResolveExceptionIds?.includes(actionExcReq.exception!.id));

    // Account B approves GFG-1's re-requested exception and rejects GFG-2's HIPAA exception.
    const approveRes = (await projectPageHandler(
      projectRequest('resolveExceptionFromDashboard', {
        issueKey: 'GFG-1',
        exceptionId: secondExceptionId,
        resolution: 'APPROVED',
      })
    )) as { ok: boolean; exception?: ExceptionRecord; commentPosted?: boolean };
    assert.equal(approveRes.ok, true);
    assert.equal(approveRes.exception?.status, 'APPROVED');
    assert.equal(approveRes.exception?.resolvedByAccountId, accountB.accountId);
    assert.equal(approveRes.commentPosted, true);

    const rejectGfg2Res = (await projectPageHandler(
      projectRequest('resolveExceptionFromDashboard', {
        issueKey: 'GFG-2',
        exceptionId: actionExcReq.exception!.id,
        resolution: 'REJECTED',
      })
    )) as { ok: boolean; exception?: ExceptionRecord };
    assert.equal(rejectGfg2Res.ok, true);
    assert.equal(rejectGfg2Res.exception?.status, 'REJECTED');

    // Verify getDashboardData shows GFG-1 as EXCEPTION (APPROVED) and GFG-2 as CONFLICT.
    const dashboardAfterApproval = (await projectPageHandler(
      projectRequest('getDashboardData')
    )) as DashboardResponse;
    assert.equal(dashboardAfterApproval.ok, true);
    const gfg1DashScan = dashboardAfterApproval.scans.find((s) => s.issueKey === 'GFG-1');
    const gfg2DashScan = dashboardAfterApproval.scans.find((s) => s.issueKey === 'GFG-2');
    assert.equal(gfg1DashScan?.status, 'EXCEPTION');
    assert.equal(gfg1DashScan?.exceptionState, 'APPROVED');
    assert.equal(gfg1DashScan?.freshness, 'CURRENT');
    assert.equal(gfg2DashScan?.status, 'CONFLICT');

    // =========================================================================
    // PHASE 4: Confluence RFC v1 -> v2 Upgrade -> Impact Preview -> Stale & Superseded Lifecycle
    // =========================================================================
    // Step 4a: Preview Confluence RFC v1 (read-only).
    env.setActiveUser(accountB);
    const txCountBeforeV1Preview = store.transact.mock.callCount();
    const v1PreviewRes = (await projectPageHandler(
      projectRequest('previewConfluenceDecision', { pageId: '9001' })
    )) as {
      ok: boolean;
      preview?: DecisionRecord & { existingDecisionId?: string; existingDecisionRevision?: string };
      impact?: PolicyImpactSummary;
    };
    assert.equal(v1PreviewRes.ok, true);
    assert.equal(v1PreviewRes.preview?.confluencePageVersion, 1);
    assert.deepEqual(v1PreviewRes.preview?.forbiddenTerms, ['mixpanel']);
    assert.deepEqual(v1PreviewRes.preview?.requiredTerms, ['aes-256', 'kms']);
    assert.equal(v1PreviewRes.impact?.isRevisionUpdate, false);
    assert.equal(v1PreviewRes.impact?.newlyConflictingCount, 1); // GFG-1
    assert.equal(v1PreviewRes.impact?.staysAlignedCount, 2); // GFG-2, GFG-3
    assert.equal(
      store.transact.mock.callCount(),
      txCountBeforeV1Preview,
      'previewConfluenceDecision must be strictly read-only'
    );

    // Step 4b: Import Confluence RFC v1.
    const v1ImportRes = (await projectPageHandler(
      projectRequest('importConfluenceDecision', {
        pageId: '9001',
        expectedPageVersion: 1,
        expectedExistingDecisionId: null,
        refresh: false,
      })
    )) as { ok: boolean; created?: boolean; decision?: DecisionRecord };
    assert.equal(v1ImportRes.ok, true);
    assert.equal(v1ImportRes.created, true);
    const v1Decision = v1ImportRes.decision!;
    assert.equal(v1Decision.confluencePageId, '9001');
    assert.equal(v1Decision.confluencePageVersion, 1);
    assert.equal(v1Decision.status, 'ACTIVE');

    // Refresh cached issue snapshots onto the v1 policy registry baseline.
    for (const issueKey of ['GFG-1', 'GFG-2', 'GFG-3']) {
      await issueDriftTrigger(
        {
          eventType: 'avi:jira:updated:issue',
          issue: { key: issueKey },
          changelog: { items: [{ field: 'description' }] },
          atlassianId: accountB.accountId,
        },
        { cloudId: TEST_CLOUD_ID }
      );
    }

    // Step 4c: Account A requests and Account B approves a v1-pinned exception on GFG-1.
    env.setActiveUser(accountA);
    const v1ExcReq = (await issuePanelHandler(
      issuePanelRequest('GFG-1', 'requestException', {
        decisionId: v1Decision.id,
        justification:
          'Approved RFC-9001 v1 migration carve-out while signup worker migrates off Mixpanel.',
      })
    )) as { ok: boolean; created?: boolean; exception?: ExceptionRecord };
    assert.equal(v1ExcReq.ok, true);
    assert.equal(v1ExcReq.created, true);
    const v1ExceptionId = v1ExcReq.exception!.id;
    assert.equal(v1ExcReq.exception?.decisionId, v1Decision.id);
    assert.equal(v1ExcReq.exception?.decisionRevision, v1Decision.updatedAt);

    env.setActiveUser(accountB);
    const v1ExcApprove = (await projectPageHandler(
      projectRequest('resolveExceptionFromDashboard', {
        issueKey: 'GFG-1',
        exceptionId: v1ExceptionId,
        resolution: 'APPROVED',
      })
    )) as { ok: boolean; exception?: ExceptionRecord };
    assert.equal(v1ExcApprove.ok, true);
    assert.equal(v1ExcApprove.exception?.status, 'APPROVED');

    // Confirm GFG-1 is CURRENT and EXCEPTION (APPROVED) against the v1 baseline.
    const v1BaselineDashboard = (await projectPageHandler(
      projectRequest('getDashboardData')
    )) as DashboardResponse;
    assert.equal(v1BaselineDashboard.ok, true);
    assert.equal(v1BaselineDashboard.staleScanCount, 0);
    const gfg1V1Scan = v1BaselineDashboard.scans.find((s) => s.issueKey === 'GFG-1');
    assert.equal(gfg1V1Scan?.status, 'EXCEPTION');
    assert.equal(gfg1V1Scan?.exceptionState, 'APPROVED');
    assert.equal(gfg1V1Scan?.freshness, 'CURRENT');

    // Step 4d: Confluence page 9001 is updated to version 2 adding grouped control `eu-central-1 OR eu-west-1`.
    const page9001 = env.confluencePages.get('9001')!;
    env.confluencePages.set('9001', {
      ...page9001,
      versionNumber: 2,
      storageHtml: rfc9001V2Html,
    });

    // Step 4e: Admin previews Confluence page 9001 (v1 -> v2 impact preview, strictly read-only).
    const txCountBeforeV2Preview = store.transact.mock.callCount();
    const v2PreviewRes = (await projectPageHandler(
      projectRequest('previewConfluenceDecision', { pageId: '9001' })
    )) as {
      ok: boolean;
      preview?: {
        confluencePageVersion?: number;
        requiredControlGroups?: string[][];
        existingDecisionId?: string;
        existingDecisionRevision?: string;
      };
      impact?: PolicyImpactSummary;
    };
    assert.equal(v2PreviewRes.ok, true);
    assert.equal(v2PreviewRes.preview?.confluencePageVersion, 2);
    assert.equal(v2PreviewRes.preview?.existingDecisionId, v1Decision.id);
    assert.equal(v2PreviewRes.preview?.existingDecisionRevision, v1Decision.updatedAt);
    assert.deepEqual(v2PreviewRes.preview?.requiredControlGroups, [
      ['aes-256'],
      ['kms'],
      ['eu-central-1', 'eu-west-1'],
    ]);

    const impact = v2PreviewRes.impact;
    assert.ok(impact, 'Expected PolicyImpactSummary for v1 -> v2 upgrade preview');
    assert.equal(impact.isRevisionUpdate, true);
    assert.equal(impact.existingPageVersion, 1);
    assert.equal(impact.candidatePageVersion, 2);
    assert.ok(
      impact.invalidatedExceptionCount >= 1,
      `Expected invalidatedExceptionCount >= 1, got ${impact.invalidatedExceptionCount}`
    );
    assert.ok(
      impact.newlyConflictingCount >= 1,
      `Expected newlyConflictingCount >= 1, got ${impact.newlyConflictingCount}`
    );

    const gfg1Impact = impact.affectedIssues.find((i) => i.issueKey === 'GFG-1');
    const gfg3Impact = impact.affectedIssues.find((i) => i.issueKey === 'GFG-3');
    assert.equal(gfg1Impact?.impactType, 'EXCEPTION_INVALIDATED');
    assert.equal(gfg1Impact?.beforeStatus, 'EXCEPTION_APPROVED');
    assert.equal(gfg1Impact?.afterStatus, 'CONFLICT');
    assert.equal(gfg1Impact?.invalidatedExceptionStatus, 'APPROVED');
    assert.equal(gfg1Impact?.invalidatedExceptionId, v1ExceptionId);

    assert.equal(gfg3Impact?.impactType, 'NEW_CONFLICT');
    assert.equal(gfg3Impact?.beforeStatus, 'ALIGNED');
    assert.equal(gfg3Impact?.afterStatus, 'CONFLICT');
    assert.ok(gfg3Impact?.matchedTerms?.includes('eu-central-1'));
    assert.ok(gfg3Impact?.matchedTerms?.includes('eu-west-1'));

    // Assert read-only preview did NOT mutate KVS — active policy in storage is STILL v1!
    assert.equal(store.transact.mock.callCount(), txCountBeforeV2Preview);
    const storedV1DuringPreview = store.kv.get(`decision:${v1Decision.id}`) as
      | DecisionRecord
      | undefined;
    assert.equal(storedV1DuringPreview?.status, 'ACTIVE');
    assert.equal(storedV1DuringPreview?.confluencePageVersion, 1);
    const pageStateDuringPreview = store.entities.get('governance-state:page:9001') as
      | { token: string; state: string }
      | undefined;
    assert.equal(pageStateDuringPreview?.token, v1Decision.id);
    assert.equal(pageStateDuringPreview?.state, 'ACTIVE');

    // Step 4f: Optimistic version guard rejects stale expectedPageVersion=1 before valid v2 import.
    const staleVersionImport = (await projectPageHandler(
      projectRequest('importConfluenceDecision', {
        pageId: '9001',
        expectedPageVersion: 1,
        expectedExistingDecisionId: v1Decision.id,
        expectedExistingDecisionRevision: v1Decision.updatedAt,
        refresh: true,
      })
    )) as { ok: boolean; error?: string };
    assert.equal(staleVersionImport.ok, false);
    assert.match(staleVersionImport.error ?? '', /Confluence page changed/i);

    // Step 4g: Admin imports v2 with exact optimistic baseline guards.
    const v2ImportRes = (await projectPageHandler(
      projectRequest('importConfluenceDecision', {
        pageId: '9001',
        expectedPageVersion: 2,
        expectedExistingDecisionId: v1Decision.id,
        expectedExistingDecisionRevision: v1Decision.updatedAt,
        refresh: true,
      })
    )) as { ok: boolean; created?: boolean; decision?: DecisionRecord };
    assert.equal(v2ImportRes.ok, true);
    assert.equal(v2ImportRes.created, true);
    const v2Decision = v2ImportRes.decision!;
    assert.equal(v2Decision.confluencePageId, '9001');
    assert.equal(v2Decision.confluencePageVersion, 2);
    assert.equal(v2Decision.replacesDecisionId, v1Decision.id);
    assert.equal(v2Decision.status, 'ACTIVE');

    const storedV1AfterUpgrade = store.kv.get(`decision:${v1Decision.id}`) as
      | DecisionRecord
      | undefined;
    assert.equal(storedV1AfterUpgrade?.status, 'SUPERSEDED');
    assert.equal(storedV1AfterUpgrade?.supersededByDecisionId, v2Decision.id);

    // Step 4h: getDashboardData flags cached scans as STALE_POLICY with staleScanCount > 0.
    const staleDashboard = (await projectPageHandler(
      projectRequest('getDashboardData')
    )) as DashboardResponse;
    assert.equal(staleDashboard.ok, true);
    assert.ok(
      (staleDashboard.staleScanCount ?? 0) > 0,
      `Expected staleScanCount > 0 after v2 policy activation, got ${staleDashboard.staleScanCount}`
    );
    assert.equal(staleDashboard.staleScanCount, 3);
    assert.ok(staleDashboard.scans.every((scan) => scan.freshness === 'STALE_POLICY'));
    assert.ok(
      staleDashboard.scans.every((scan) =>
        /Active policies changed since last check/i.test(scan.staleReason ?? '')
      )
    );
    // Live Teamwork Graph overview resolved page 9001 ownership + team escalation path.
    assert.equal(staleDashboard.graphContext.available, true);
    assert.equal(staleDashboard.graphContext.source, 'TEAMWORK_GRAPH');
    assert.ok(
      staleDashboard.graphContext.teams.some((team) => team.title === 'Security Architecture')
    );

    // Step 4i: issuePanelResolver (`getIssueGovernanceState`) on GFG-1 returns supersededDecisionIds
    // containing v1Decision.id alongside the v1-pinned exception so UI renders "Superseded by policy update".
    const gfg1PostUpgradePanel = (await issuePanelHandler(
      issuePanelRequest('GFG-1', 'getIssueGovernanceState')
    )) as IssueGovernancePayload;
    assert.equal(gfg1PostUpgradePanel.ok, true);
    assert.ok(
      gfg1PostUpgradePanel.supersededDecisionIds?.includes(v1Decision.id),
      `Expected supersededDecisionIds to include ${v1Decision.id}`
    );
    assert.ok(
      gfg1PostUpgradePanel.scan?.exceptions.some(
        (exc) => exc.id === v1ExceptionId && exc.decisionId === v1Decision.id
      ),
      'Expected GFG-1 exception history to preserve the superseded v1 exception for UI labeling'
    );
    // GFG-1 is now CONFLICT again because the v1-pinned exception does NOT excuse v2!
    assert.equal(gfg1PostUpgradePanel.scan?.status, 'CONFLICT');
    const gfg1V2Finding = gfg1PostUpgradePanel.scan?.matchedDecisions.find(
      (m) => m.decisionId === v2Decision.id
    );
    assert.ok(gfg1V2Finding, 'GFG-1 must flag a live finding against RFC-9001 v2');
    assert.equal(
      gfg1V2Finding.graphProvenance,
      'Teamwork Graph: Owner Priya Nair (Security Architecture)'
    );

    // Step 4j: Targeted stale recheck via scanProjectIssues({ issueKeys: ['GFG-1', 'GFG-3'] })
    // brings both back to freshness === 'CURRENT' and flags both against RFC-9001 v2.
    const targetedRecheck = (await projectPageHandler(
      projectRequest('scanProjectIssues', { issueKeys: ['GFG-1', 'GFG-3'] })
    )) as {
      ok: boolean;
      attemptedCount: number;
      failedCount: number;
      scannedCount: number;
      conflictCount: number;
      scans: ScanResult[];
    };
    assert.equal(targetedRecheck.ok, true);
    assert.equal(targetedRecheck.attemptedCount, 2);
    assert.equal(targetedRecheck.failedCount, 0);
    assert.equal(targetedRecheck.scannedCount, 2);
    assert.equal(targetedRecheck.conflictCount, 2);
    assert.deepEqual(
      targetedRecheck.scans.map((s) => s.issueKey).sort(),
      ['GFG-1', 'GFG-3']
    );

    const recheckedGfg1 = targetedRecheck.scans.find((s) => s.issueKey === 'GFG-1')!;
    const recheckedGfg3 = targetedRecheck.scans.find((s) => s.issueKey === 'GFG-3')!;
    assert.equal(recheckedGfg1.freshness, 'CURRENT');
    assert.equal(recheckedGfg1.status, 'CONFLICT');
    assert.ok(recheckedGfg1.matchedDecisions.some((m) => m.decisionId === v2Decision.id));

    assert.equal(recheckedGfg3.freshness, 'CURRENT');
    assert.equal(recheckedGfg3.status, 'CONFLICT');
    const gfg3V2Match = recheckedGfg3.matchedDecisions.find(
      (m) => m.decisionId === v2Decision.id
    );
    assert.ok(gfg3V2Match, 'GFG-3 must now conflict with RFC-9001 v2 residency control');
    assert.equal(gfg3V2Match.matchType, 'MISSING_REQUIRED_GUARDRAIL');
    assert.deepEqual(gfg3V2Match.missingRequiredTerms, ['eu-central-1', 'eu-west-1']);

    // =========================================================================
    // PHASE 5: Rovo & MCP Pre-PR Draft Advisory
    // =========================================================================
    // 5a: listActiveDecisions filters accurately by comma-separated domains and severity.
    const filteredDecisions: ListActiveDecisionsActionOutput = await listActiveDecisions({
      domain: 'FINTECH, HEALTHTECH',
      severity: 'HIGH',
    });
    assert.equal(filteredDecisions.success, true);
    assert.equal(filteredDecisions.totalCount, 2);
    assert.deepEqual(
      filteredDecisions.decisions.map((d) => d.domain).sort(),
      ['FINTECH', 'HEALTHTECH']
    );
    assert.ok(filteredDecisions.decisions.every((d) => d.severity === 'HIGH'));
    assert.ok(filteredDecisions.decisions.every((d) => d.status === 'ACTIVE'));

    // Superseded v1 is hidden by default and visible only when includeSuperseded=true.
    const allActive: ListActiveDecisionsActionOutput = await listActiveDecisions({});
    assert.equal(allActive.success, true);
    assert.equal(allActive.totalCount, 4);
    assert.ok(!allActive.decisions.some((d) => d.id === v1Decision.id));

    const withSuperseded: ListActiveDecisionsActionOutput = await listActiveDecisions({
      includeSuperseded: true,
    });
    assert.equal(withSuperseded.success, true);
    assert.equal(withSuperseded.totalCount, 5);
    assert.ok(
      withSuperseded.decisions.some(
        (d) => d.id === v1Decision.id && d.status === 'SUPERSEDED'
      )
    );

    // 5b: checkDecisionConflicts blocks a conflicting PR draft.
    const conflictingDraft: CheckDecisionConflictsActionOutput = await checkDecisionConflicts(
      {
        title: 'PR #418: Stream signup PII telemetry to Mixpanel',
        specText:
          'Send customer PII (email and onboarding analytics) directly to Mixpanel from the Node worker without encryption or EU region pinning.',
      },
      { cloudId: TEST_CLOUD_ID }
    );
    assert.equal(conflictingDraft.success, true);
    assert.equal(conflictingDraft.status, 'CONFLICT');
    assert.equal(conflictingDraft.advisory, 'REVIEW');
    assert.equal(conflictingDraft.shouldBlockPr, true);
    assert.equal(conflictingDraft.evaluatedDecisionCount, 4);
    assert.ok(conflictingDraft.conflictCount >= 2);
    assert.ok(
      conflictingDraft.matchedDecisions.some((m) => m.decisionId === starterPiiPolicy.id)
    );
    assert.ok(
      conflictingDraft.matchedDecisions.some((m) => m.decisionId === v2Decision.id)
    );
    assert.equal(conflictingDraft.graphContext.available, true);
    assert.equal(conflictingDraft.graphContext.source, 'TEAMWORK_GRAPH');

    // 5c: checkDecisionConflicts passes a compliant PR draft with `eu-central-1` (satisfying CNF group).
    const compliantDraftEuCentral: CheckDecisionConflictsActionOutput =
      await checkDecisionConflicts(
        {
          title: 'PR #419: Internal EU-resident onboarding analytics pipeline',
          specText:
            'Process customer PII onboarding analytics internally in eu-central-1 with pseudonymization, encrypted at rest using AES-256 via AWS KMS, without using any external event collector.',
        },
        { cloudId: TEST_CLOUD_ID }
      );
    assert.equal(compliantDraftEuCentral.success, true);
    assert.equal(compliantDraftEuCentral.status, 'ALIGNED');
    assert.equal(compliantDraftEuCentral.advisory, 'NO_DRIFT');
    assert.equal(compliantDraftEuCentral.shouldBlockPr, false);
    assert.equal(compliantDraftEuCentral.conflictCount, 0);
    assert.equal(compliantDraftEuCentral.evaluatedDecisionCount, 4);

    // 5d: Alternative EU region (`eu-west-1`) also satisfies `eu-central-1 OR eu-west-1`.
    const compliantDraftEuWest: CheckDecisionConflictsActionOutput =
      await checkDecisionConflicts(
        {
          title: 'PR #420: EU-West failover onboarding analytics pipeline',
          specText:
            'Process customer PII onboarding analytics internally in eu-west-1 with pseudonymization, encrypted at rest using AES-256 via AWS KMS, without using any external event collector.',
        },
        { cloudId: TEST_CLOUD_ID }
      );
    assert.equal(compliantDraftEuWest.success, true);
    assert.equal(compliantDraftEuWest.status, 'ALIGNED');
    assert.equal(compliantDraftEuWest.advisory, 'NO_DRIFT');
    assert.equal(compliantDraftEuWest.shouldBlockPr, false);
    assert.equal(compliantDraftEuWest.conflictCount, 0);

    // 5e: Fail-closed safety when a caller lacks Confluence page read access (HTTP 403):
    // checkDecisionConflicts must NOT return a false NO_DRIFT when RFC-9001 v2 is hidden.
    env.setActiveUser({
      ...regularDev,
      canViewConfluencePages: false,
    });
    const restrictedDraftCheck: CheckDecisionConflictsActionOutput =
      await checkDecisionConflicts(
        {
          title: 'PR #421: PII onboarding without EU region (viewer lacks Confluence access)',
          specText:
            'Process customer PII onboarding analytics internally with pseudonymization, encrypted at rest using AES-256 via AWS KMS, without using any external event collector.',
        },
        { cloudId: TEST_CLOUD_ID }
      );
    assert.equal(restrictedDraftCheck.success, false);
    assert.equal(restrictedDraftCheck.advisory, 'UNAVAILABLE');
    assert.equal(restrictedDraftCheck.shouldBlockPr, true);
    assert.equal(restrictedDraftCheck.evaluatedDecisionCount, 3);
    assert.match(restrictedDraftCheck.coverageNote ?? '', /Partial policy coverage/i);

    // 5f: Verify Jira audit comments and immutable KVS audit trail across the full lifecycle.
    env.setActiveUser(accountB);
    assert.ok(
      env.jiraComments.length >= 6,
      `Expected >= 6 Jira audit comments across exception lifecycle, got ${env.jiraComments.length}`
    );
    const finalDashboard = (await projectPageHandler(
      projectRequest('getDashboardData')
    )) as DashboardResponse;
    assert.equal(finalDashboard.ok, true);
    const auditEventTypes = new Set(finalDashboard.auditEvents.map((ev) => ev.eventType));
    for (const expectedEventType of [
      'DECISION_REGISTERED',
      'DECISION_SUPERSEDED',
      'EXCEPTION_REQUESTED',
      'EXCEPTION_WITHDRAWN',
      'EXCEPTION_APPROVED',
      'EXCEPTION_REJECTED',
    ] as const) {
      assert.ok(
        auditEventTypes.has(expectedEventType),
        `Expected audit trail to contain ${expectedEventType}`
      );
    }
  });

  it('verifies seamless Starter Policies -> Archive Starter Policies -> Confluence RFC Import -> Byline Active v1 -> Edit v1->v2 Sync Needed & Live Impact -> Jira Activate v2 -> Byline Active v2', async (t) => {
    const {
      projectPageHandler,
      issuePanelHandler,
      bylineHandler,
      bylineDynamicProperties,
    } = await loadSrcModules();

    t.mock.method(console, 'error', () => undefined);
    t.mock.method(console, 'warn', () => undefined);
    t.mock.method(console, 'log', () => undefined);

    const store = createFullKvsMock(t);

    const accountA: MockUser = {
      accountId: 'acc-lead-a',
      displayName: 'Alex Rivera',
      isAdmin: true,
      canBrowse: true,
    };
    const accountB: MockUser = {
      accountId: 'acc-security-b',
      displayName: 'Priya Nair',
      isAdmin: true,
      canBrowse: true,
    };

    const rfc9001V1Html = [
      '<p>Domain: DATA_PRIVACY</p>',
      '<p>Severity: HIGH</p>',
      '<p>Decision: Customer PII onboarding and analytics workloads must encrypt data at rest with AES-256 and KMS and must never send events to Mixpanel.</p>',
      '<p>Keywords: pii, customer data, onboarding, analytics</p>',
      '<p>Forbidden Terms: mixpanel</p>',
      '<p>Required Guardrails: aes-256, kms</p>',
    ].join('\n');

    const rfc9001V2Html = [
      '<p>Domain: DATA_PRIVACY</p>',
      '<p>Severity: HIGH</p>',
      '<p>Decision: Customer PII onboarding and analytics workloads must encrypt data at rest with AES-256 and KMS, enforce EU residency in eu-central-1 or eu-west-1, and must never send events to Mixpanel.</p>',
      '<p>Keywords: pii, customer data, onboarding, analytics</p>',
      '<p>Forbidden Terms: mixpanel</p>',
      '<p>Required Guardrails: aes-256, kms, eu-central-1 OR eu-west-1</p>',
    ].join('\n');

    const env = createForgeEnvironmentMock(t, {
      activeUser: accountB,
      usersById: {
        [accountA.accountId]: accountA,
        [accountB.accountId]: accountB,
      },
      issues: [
        {
          id: '10001',
          key: 'GFG-1',
          projectKey: PROJECT_KEY,
          summary: 'Stream customer onboarding PII events to Mixpanel',
          description:
            'Emit customer PII payload directly to Mixpanel third-party analytics from the signup API worker without encryption.',
          updated: '2026-12-09T10:01:00.000Z',
        },
        {
          id: '10002',
          key: 'GFG-2',
          projectKey: PROJECT_KEY,
          summary: 'Unrelated billing invoice PDF layout tweak',
          description: 'Adjust line-item column padding on generated invoice PDFs.',
          updated: '2026-12-09T10:02:00.000Z',
        },
        {
          id: '10003',
          key: 'GFG-3',
          projectKey: PROJECT_KEY,
          summary: 'Encrypted customer PII onboarding analytics without EU pinning',
          description:
            'Store customer PII onboarding analytics encrypted at rest with AES-256 via AWS KMS and zero third-party trackers.',
          updated: '2026-12-09T10:03:00.000Z',
        },
      ],
      confluencePages: [
        {
          id: '9001',
          title: 'RFC-9001: EU Customer PII Residency & Encryption',
          spaceId: 'space-comp-1',
          status: 'current',
          ownerId: accountB.accountId,
          authorId: accountB.accountId,
          versionNumber: 1,
          storageHtml: rfc9001V1Html,
          webui: '/spaces/COMP/pages/9001',
        },
      ],
    });

    // STEP 1: Load Starter Policies -> 3 active starter policies with STARTER_PACK provenance.
    env.setActiveUser(accountB);
    const starterLoad = (await projectPageHandler(
      projectRequest('loadStarterPolicies')
    )) as { ok: boolean; createdCount: number; decisions: DecisionRecord[] };
    assert.equal(starterLoad.ok, true);
    assert.equal(starterLoad.createdCount, 3);
    assert.ok(starterLoad.decisions.every((d) => d.sourceTag === 'STARTER_PACK'));

    // Before RFC import, Confluence byline reports neutral / UNTRACKED with structured RFC detection.
    const preImportBadge: BylineDynamicProperties = await bylineDynamicProperties({
      extension: { content: { id: '9001', type: 'page' } },
    });
    assert.equal(preImportBadge.title, 'DecisionTrace');

    const preImportByline = (await bylineHandler(
      bylineDetailsRequest('9001')
    )) as ConfluenceBylineDetailsResponse;
    assert.equal(preImportByline.ok, true);
    assert.equal(preImportByline.state, 'UNTRACKED');
    assert.equal(preImportByline.hasRfcStructure, true);

    // STEP 2: Archive Starter Policies cleanly before transitioning to real Confluence RFCs.
    const archiveRes = (await projectPageHandler(
      projectRequest('archiveStarterPolicies')
    )) as { ok: boolean; archivedCount: number; alreadyEmpty: boolean; message: string };
    assert.equal(archiveRes.ok, true);
    assert.equal(archiveRes.archivedCount, 3);
    assert.equal(archiveRes.alreadyEmpty, false);
    assert.match(archiveRes.message, /Archived 3 starter policies/i);

    const postArchiveDash = (await projectPageHandler(
      projectRequest('getDashboardData')
    )) as DashboardResponse;
    assert.equal(postArchiveDash.ok, true);
    assert.equal(
      postArchiveDash.decisions.filter((d) => d.status === 'ACTIVE').length,
      0
    );
    assert.equal(
      postArchiveDash.decisions.filter((d) => d.status === 'SUPERSEDED').length,
      3
    );

    // STEP 3: Import Confluence RFC-9001 v1 from Jira.
    const v1Import = (await projectPageHandler(
      projectRequest('importConfluenceDecision', {
        pageId: '9001',
        expectedPageVersion: 1,
        expectedExistingDecisionId: null,
        refresh: false,
      })
    )) as { ok: boolean; created?: boolean; decision?: DecisionRecord };
    assert.equal(v1Import.ok, true);
    assert.equal(v1Import.created, true);
    const v1Decision = v1Import.decision!;
    assert.equal(v1Decision.confluencePageVersion, 1);

    // STEP 4: Confluence Byline shows Active v1 + live Jira drift + Teamwork Graph.
    const v1Badge = await bylineDynamicProperties({
      extension: { content: { id: '9001', type: 'page' } },
    });
    assert.equal(v1Badge.title, 'DecisionTrace · Active v1');

    const v1Byline = (await bylineHandler(
      bylineDetailsRequest('9001')
    )) as ConfluenceBylineDetailsResponse;
    assert.equal(v1Byline.ok, true);
    assert.equal(v1Byline.state, 'ACTIVE_CURRENT');
    assert.equal(v1Byline.policy?.id, v1Decision.id);
    assert.equal(v1Byline.policy?.activePageVersion, 1);
    assert.equal(v1Byline.policy?.livePageVersion, 1);
    assert.equal(v1Byline.evaluatedJiraIssueCount, 3);
    assert.equal(v1Byline.conflictingIssueCount, 1);
    assert.equal(v1Byline.approvedExceptionCount, 0);
    assert.equal(v1Byline.impactedIssues.length, 1);
    assert.equal(v1Byline.impactedIssues[0]?.issueKey, 'GFG-1');
    assert.equal(v1Byline.impactedIssues[0]?.status, 'CONFLICT');
    assert.equal(v1Byline.graphContext.available, true);
    assert.equal(v1Byline.graphContext.source, 'TEAMWORK_GRAPH');
    assert.ok(v1Byline.graphContext.teams.some((team) => team.title === 'Security Architecture'));

    // Approve a v1-pinned exception on GFG-1 (Account A requests -> Account B approves).
    env.setActiveUser(accountA);
    const excReq = (await issuePanelHandler(
      issuePanelRequest('GFG-1', 'requestException', {
        decisionId: v1Decision.id,
        justification: 'Approved v1 migration window for Mixpanel worker decommissioning.',
      })
    )) as { ok: boolean; exception?: ExceptionRecord };
    assert.equal(excReq.ok, true);
    const v1ExceptionId = excReq.exception!.id;

    env.setActiveUser(accountB);
    const excApprove = (await projectPageHandler(
      projectRequest('resolveExceptionFromDashboard', {
        issueKey: 'GFG-1',
        exceptionId: v1ExceptionId,
        resolution: 'APPROVED',
      })
    )) as { ok: boolean; exception?: ExceptionRecord };
    assert.equal(excApprove.ok, true);
    assert.equal(excApprove.exception?.status, 'APPROVED');

    const v1BylineWithException = (await bylineHandler(
      bylineDetailsRequest('9001')
    )) as ConfluenceBylineDetailsResponse;
    assert.equal(v1BylineWithException.state, 'ACTIVE_CURRENT');
    assert.equal(v1BylineWithException.conflictingIssueCount, 0);
    assert.equal(v1BylineWithException.approvedExceptionCount, 1);
    assert.equal(v1BylineWithException.impactedIssues[0]?.issueKey, 'GFG-1');
    assert.equal(v1BylineWithException.impactedIssues[0]?.status, 'EXCEPTION');
    assert.equal(v1BylineWithException.impactedIssues[0]?.exceptionState, 'APPROVED');

    // STEP 5: Confluence Edit v1 -> v2 -> Byline switches to Sync v1→v2 with read-only live impact preview.
    const page9001 = env.confluencePages.get('9001')!;
    env.confluencePages.set('9001', {
      ...page9001,
      versionNumber: 2,
      storageHtml: rfc9001V2Html,
    });

    const txBeforeSyncPreview = store.transact.mock.callCount();
    const syncBadge = await bylineDynamicProperties({
      extension: { content: { id: '9001', type: 'page' } },
    });
    assert.equal(syncBadge.title, 'DecisionTrace · Sync v1→v2');

    const syncByline = (await bylineHandler(
      bylineDetailsRequest('9001')
    )) as ConfluenceBylineDetailsResponse;
    assert.equal(syncByline.ok, true);
    assert.equal(syncByline.state, 'SYNC_NEEDED');
    assert.equal(syncByline.policy?.activePageVersion, 1);
    assert.equal(syncByline.policy?.livePageVersion, 2);
    assert.ok(syncByline.revisionImpact, 'Expected live read-only revisionImpact in byline');
    assert.equal(syncByline.revisionImpact.newlyConflictingCount, 1);
    assert.equal(syncByline.revisionImpact.invalidatedExceptionCount, 1);
    assert.equal(
      syncByline.revisionImpact.affectedIssues.find((i) => i.issueKey === 'GFG-1')?.impactType,
      'EXCEPTION_INVALIDATED'
    );
    assert.equal(
      syncByline.revisionImpact.affectedIssues.find((i) => i.issueKey === 'GFG-1')
        ?.invalidatedExceptionStatus,
      'APPROVED'
    );
    assert.equal(
      syncByline.revisionImpact.affectedIssues.find((i) => i.issueKey === 'GFG-3')?.impactType,
      'NEW_CONFLICT'
    );
    assert.equal(
      store.transact.mock.callCount(),
      txBeforeSyncPreview,
      'Byline Sync Needed preview must be strictly read-only'
    );

    // STEP 6: Jira Admin activates v2.
    const v2Import = (await projectPageHandler(
      projectRequest('importConfluenceDecision', {
        pageId: '9001',
        expectedPageVersion: 2,
        expectedExistingDecisionId: v1Decision.id,
        expectedExistingDecisionRevision: v1Decision.updatedAt,
        refresh: true,
      })
    )) as { ok: boolean; created?: boolean; decision?: DecisionRecord };
    assert.equal(v2Import.ok, true);
    assert.equal(v2Import.created, true);
    const v2Decision = v2Import.decision!;
    assert.equal(v2Decision.confluencePageVersion, 2);
    assert.equal(v2Decision.replacesDecisionId, v1Decision.id);

    // STEP 7: Confluence Byline returns to Active v2 with live v2 conflict counts (GFG-1 + GFG-3).
    const v2Badge = await bylineDynamicProperties({
      extension: { content: { id: '9001', type: 'page' } },
    });
    assert.equal(v2Badge.title, 'DecisionTrace · Active v2');

    const v2Byline = (await bylineHandler(
      bylineDetailsRequest('9001')
    )) as ConfluenceBylineDetailsResponse;
    assert.equal(v2Byline.ok, true);
    assert.equal(v2Byline.state, 'ACTIVE_CURRENT');
    assert.equal(v2Byline.policy?.id, v2Decision.id);
    assert.equal(v2Byline.policy?.activePageVersion, 2);
    assert.equal(v2Byline.policy?.livePageVersion, 2);
    assert.equal(v2Byline.revisionImpact, undefined);
    assert.equal(v2Byline.conflictingIssueCount, 2);
    assert.equal(v2Byline.approvedExceptionCount, 0);
    assert.deepEqual(
      v2Byline.impactedIssues.map((i) => i.issueKey).sort(),
      ['GFG-1', 'GFG-3']
    );
    assert.ok(v2Byline.impactedIssues.every((i) => i.status === 'CONFLICT'));
  });
});
