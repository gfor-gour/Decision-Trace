import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { describe, it } from 'node:test';
import api from '@forge/api';
import { kvs } from '@forge/kvs';
import {
  enrichPolicyFindings,
  fetchGovernanceGraphOverview,
  fetchPolicyPageContributors,
  fetchPolicyPageOwnership,
  fetchUserTeams,
} from '../src/services/teamworkGraphService.ts';
import type { CreateDecisionInput, DecisionRecord, MatchedDecision } from '../src/types/index.ts';

const TEST_CLOUD_ID = 'abcd1234-1001-4000-8000-a12345678900';
const NOW = '2026-12-08T00:00:00.000Z';

/**
 * Node's native ESM resolver requires explicit `.ts` extensions on relative imports,
 * whereas Forge's bundler resolves extensionless `./foo` imports inside `src/`.
 * Register a temporary synchronous resolve hook only while loading a module under `src/`.
 */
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

async function loadPolicyWorkflow() {
  return loadSrcModule<typeof import('../src/services/policyWorkflow.ts')>(
    '../src/services/policyWorkflow.ts'
  );
}

describe('Policy Workflow Field Normalization (applyPolicyFields)', () => {
  const baseDefaults: CreateDecisionInput = {
    title: 'RFC-001: Customer Data Guardrail',
    constraintSummary: 'Encrypt PII at rest and avoid third-party trackers.',
    keywords: ['pii', 'customer data', 'analytics'],
    forbiddenTerms: ['mixpanel'],
    requiredTerms: ['aes-256', 'kms'],
    requiredControlMode: 'ALL',
    domain: 'DATA_PRIVACY',
    severity: 'HIGH',
  };

  it('normalizes requiredControlMode for ANY, ALL, and invalid fallback values', async () => {
    const { applyPolicyFields } = await loadPolicyWorkflow();

    const anyMode = applyPolicyFields(baseDefaults, { requiredControlMode: 'any' });
    assert.equal(anyMode.requiredControlMode, 'ANY');

    const allMode = applyPolicyFields(
      { ...baseDefaults, requiredControlMode: 'ANY' },
      { requiredControlMode: 'ALL' }
    );
    assert.equal(allMode.requiredControlMode, 'ALL');

    const fallbackMode = applyPolicyFields(
      { ...baseDefaults, requiredControlMode: 'ANY' },
      { requiredControlMode: 'UNKNOWN' }
    );
    assert.equal(fallbackMode.requiredControlMode, 'ANY');
  });

  it('preserves defaults on blank keywords and clears keywords only when applyGlobally is true', async () => {
    const { applyPolicyFields } = await loadPolicyWorkflow();

    const blankKept = applyPolicyFields(baseDefaults, { keywords: '' });
    assert.deepEqual(blankKept.keywords, ['pii', 'customer data', 'analytics']);

    const whitespaceKept = applyPolicyFields(baseDefaults, { keywords: '   ' });
    assert.deepEqual(whitespaceKept.keywords, ['pii', 'customer data', 'analytics']);

    const globalCleared = applyPolicyFields(baseDefaults, { keywords: '', applyGlobally: true });
    assert.deepEqual(globalCleared.keywords, []);

    const preserved = applyPolicyFields(baseDefaults, {});
    assert.deepEqual(preserved.keywords, ['pii', 'customer data', 'analytics']);
  });

  it('respects explicit domain/severity overrides and preserves defaults for AUTO', async () => {
    const { applyPolicyFields } = await loadPolicyWorkflow();

    const autoKept = applyPolicyFields(baseDefaults, { domain: 'AUTO', severity: 'AUTO' });
    assert.equal(autoKept.domain, 'DATA_PRIVACY');
    assert.equal(autoKept.severity, 'HIGH');

    const overridden = applyPolicyFields(baseDefaults, {
      domain: 'fintech',
      severity: 'critical',
      forbiddenTerms: 'mixpanel; segment',
      requiredTerms: 'vault, tokenization',
    });
    assert.equal(overridden.domain, 'FINTECH');
    assert.equal(overridden.severity, 'HIGH');
    assert.deepEqual(overridden.forbiddenTerms, ['mixpanel', 'segment']);
    assert.deepEqual(overridden.requiredTerms, ['vault', 'tokenization']);
  });

  it('rejects a required control group with 9 alternatives by throwing GovernanceError instead of truncating', async () => {
    const { applyPolicyFields } = await loadPolicyWorkflow();
    const { GovernanceError } = await loadSrcModule<
      typeof import('../src/services/governanceAuthorization.ts')
    >('../src/services/governanceAuthorization.ts');

    const nineAlternatives =
      'ctrl-1 OR ctrl-2 OR ctrl-3 OR ctrl-4 OR ctrl-5 OR ctrl-6 OR ctrl-7 OR ctrl-8 OR ctrl-9';

    assert.throws(
      () => applyPolicyFields(baseDefaults, { requiredTerms: nineAlternatives }),
      (error: unknown) => {
        assert.ok(error instanceof GovernanceError);
        assert.match(error.message, /up to 8 alternatives/i);
        return true;
      }
    );

    assert.throws(
      () =>
        applyPolicyFields(
          {
            ...baseDefaults,
            requiredControlGroups: [
              ['ctrl-1', 'ctrl-2', 'ctrl-3', 'ctrl-4', 'ctrl-5', 'ctrl-6', 'ctrl-7', 'ctrl-8', 'ctrl-9'],
            ],
          },
          {}
        ),
      (error: unknown) => {
        assert.ok(error instanceof GovernanceError);
        assert.match(error.message, /up to 8 alternatives/i);
        return true;
      }
    );
  });
});

describe('Teamwork Graph Multi-Hop Enrichment & Overview', () => {
  const makeMatch = (decisionId: string, pageId?: string): MatchedDecision => ({
    decisionId,
    decisionTitle: `Policy ${decisionId}`,
    domain: 'FINTECH',
    severity: 'HIGH',
    matchType: 'FORBIDDEN_PATTERN',
    confidenceScore: 92,
    matchedTopicTerms: ['pii'],
    matchedForbiddenTerms: ['mixpanel'],
    missingRequiredTerms: [],
    reason: 'Detected prohibited terms: mixpanel.',
    confluencePageId: pageId,
    confluenceUrl: pageId ? `https://example.atlassian.net/wiki/spaces/COMP/pages/${pageId}` : undefined,
  });

  it('parses valid page owners even when Preview Teamwork Graph returns node: null and non-empty errors, and passes operationName', async (t) => {
    const calls: Array<{
      query: string;
      variables?: Record<string, unknown>;
      operationName?: string;
    }> = [];

    t.mock.method(console, 'warn', () => undefined);
    const mockedUserClient = {
      requestTeamworkGraph: async (
        query: string,
        variables?: Record<string, unknown>,
        operationName?: string
      ) => {
        calls.push({ query, variables, operationName });
        if (operationName === 'decisionTrace_pageOwners') {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              data: {
                confluencePageOwners: {
                  edges: [
                    { node: null },
                    {
                      node: {
                        id: 'ari:cloud:identity::user/acc-owner-101',
                        accountId: 'acc-owner-101',
                        name: 'Priya Nair',
                      },
                    },
                  ],
                },
              },
              errors: [{ message: 'Field node denied for hidden account' }],
            }),
          };
        }
        if (operationName === 'decisionTrace_pageContributors') {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              data: {
                confluencePageContributors: {
                  edges: [
                    {
                      node: {
                        id: 'ari:cloud:identity::user/acc-contrib-202',
                        accountId: 'acc-contrib-202',
                        name: 'Devon Brooks',
                      },
                    },
                  ],
                },
              },
            }),
          };
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({
            data: {
              atlassianUserInTeams: {
                edges: [
                  { node: null },
                  {
                    node: {
                      id: 'ari:cloud:identity::team/team-sec-01',
                      displayName: 'Security Architecture',
                    },
                  },
                ],
              },
            },
            errors: [{ message: 'Partial team edge omitted' }],
          }),
        };
      },
    } as unknown as ReturnType<typeof api.asUser>;

    t.mock.method(api, 'asUser', () => mockedUserClient);

    const owners = await fetchPolicyPageOwnership('101001', { cloudId: TEST_CLOUD_ID });
    assert.deepEqual(owners, [
      {
        ari: 'ari:cloud:identity::user/acc-owner-101',
        id: 'acc-owner-101',
        type: 'AtlassianUser',
        title: 'Priya Nair',
        detail: 'Policy page owner',
      },
    ]);

    const contributors = await fetchPolicyPageContributors('101001', { cloudId: TEST_CLOUD_ID });
    assert.equal(contributors.length, 1);
    assert.equal(contributors[0]?.title, 'Devon Brooks');

    const teams = await fetchUserTeams('acc-owner-101');
    assert.deepEqual(teams, [
      {
        ari: 'ari:cloud:identity::team/team-sec-01',
        id: 'team-sec-01',
        type: 'AtlassianTeam',
        title: 'Security Architecture',
        detail: 'Related Atlassian team',
      },
    ]);

    assert.deepEqual(
      calls.map((call) => call.operationName),
      ['decisionTrace_pageOwners', 'decisionTrace_pageContributors', 'decisionTrace_userTeams']
    );
    assert.deepEqual(calls[0]?.variables, {
      pageAri: `ari:cloud:confluence:${TEST_CLOUD_ID}:page/101001`,
    });
    assert.deepEqual(calls[2]?.variables, {
      userAri: 'ari:cloud:identity::user/acc-owner-101',
    });
  });

  it('uses 2-hop confluencePageContributors fallback and atlassianUserInTeams escalation attachment with strict per-page isolation', async () => {
    const matches: MatchedDecision[] = [
      makeMatch('dec-page-a', '5001'),
      makeMatch('dec-page-b', '5002'),
      makeMatch('dec-manual'),
    ];

    const result = await enrichPolicyFindings(
      matches,
      { cloudId: TEST_CLOUD_ID },
      {
        lookupOwners: async () => [],
        lookupContributors: async (pageId) =>
          pageId === '5001'
            ? [
                {
                  ari: 'ari:cloud:identity::user/acc-devon-5001',
                  id: 'acc-devon-5001',
                  type: 'AtlassianUser',
                  title: 'Devon',
                  detail: 'Policy page contributor',
                },
              ]
            : [],
        lookupUserTeams: async (accountId) =>
          accountId === 'acc-devon-5001'
            ? [
                {
                  ari: 'ari:cloud:identity::team/team-comp-eng',
                  id: 'team-comp-eng',
                  type: 'AtlassianTeam',
                  title: 'Compliance Engineering',
                  detail: 'Related Atlassian team',
                },
              ]
            : [],
      }
    );

    assert.equal(result.graphContext.available, true);
    assert.equal(result.graphContext.source, 'TEAMWORK_GRAPH');
    assert.equal(result.graphContext.escalationPathCount, 1);
    assert.deepEqual(
      result.graphContext.teams.map((team) => team.title),
      ['Compliance Engineering']
    );

    const first = result.matchedDecisions[0];
    const second = result.matchedDecisions[1];
    const manual = result.matchedDecisions[2];
    assert.ok(first && second && manual);

    assert.deepEqual(first.contributorNames, ['Devon']);
    assert.deepEqual(first.ownerTeamNames, ['Compliance Engineering']);
    assert.equal(first.graphProvenance, 'Teamwork Graph: Contributor Devon (Compliance Engineering)');

    // Strict per-page isolation: page 5002 and manual policy must never inherit page 5001's teams or contributors
    assert.equal(second.contributorNames, undefined);
    assert.equal(second.ownerTeamNames, undefined);
    assert.equal(second.graphProvenance, undefined);
    assert.equal(manual.contributorNames, undefined);
    assert.equal(manual.ownerTeamNames, undefined);
    assert.equal(manual.graphProvenance, undefined);
  });

  it('aggregates active Confluence policies in fetchGovernanceGraphOverview and ignores superseded/unlinked policies', async () => {
    const decisions: DecisionRecord[] = [
      {
        id: 'dec-active-1',
        title: 'RFC-001 PII Policy',
        constraintSummary: 'Encrypt PII.',
        keywords: ['pii'],
        forbiddenTerms: ['mixpanel'],
        requiredTerms: ['kms'],
        domain: 'DATA_PRIVACY',
        severity: 'HIGH',
        status: 'ACTIVE',
        confluencePageId: '7001',
        confluencePageTitle: 'RFC-001 PII Policy',
        confluenceUrl: 'https://example.atlassian.net/wiki/spaces/COMP/pages/7001',
        createdAt: NOW,
        updatedAt: NOW,
      },
      {
        id: 'dec-superseded-2',
        title: 'RFC-000 Superseded',
        constraintSummary: 'Old rule.',
        keywords: ['pii'],
        forbiddenTerms: ['legacy'],
        requiredTerms: [],
        domain: 'GENERAL',
        severity: 'LOW',
        status: 'SUPERSEDED',
        confluencePageId: '7002',
        createdAt: NOW,
        updatedAt: NOW,
      },
      {
        id: 'dec-manual-3',
        title: 'Manual Policy Without Page',
        constraintSummary: 'Manual rule.',
        keywords: ['payment'],
        forbiddenTerms: ['raw pan'],
        requiredTerms: [],
        domain: 'FINTECH',
        severity: 'HIGH',
        status: 'ACTIVE',
        createdAt: NOW,
        updatedAt: NOW,
      },
    ];

    const queriedPages: string[] = [];
    const overview = await fetchGovernanceGraphOverview(
      decisions,
      TEST_CLOUD_ID,
      undefined,
      {
        lookupOwners: async (pageId) => {
          queriedPages.push(pageId);
          return [
            {
              ari: 'ari:cloud:identity::user/acc-owner-7001',
              id: 'acc-owner-7001',
              type: 'AtlassianUser',
              title: 'Priya Nair',
            },
          ];
        },
        lookupContributors: async () => [
          {
            ari: 'ari:cloud:identity::user/acc-contrib-7001',
            id: 'acc-contrib-7001',
            type: 'AtlassianUser',
            title: 'Alex Chen',
          },
        ],
        lookupUserTeams: async (accountId) =>
          accountId === 'acc-owner-7001'
            ? [
                {
                  ari: 'ari:cloud:identity::team/team-risk',
                  id: 'team-risk',
                  type: 'AtlassianTeam',
                  title: 'Risk & Privacy',
                },
              ]
            : [],
      }
    );

    assert.deepEqual(queriedPages, ['7001']);
    assert.equal(overview.available, true);
    assert.equal(overview.source, 'TEAMWORK_GRAPH');
    assert.equal(overview.relatedPages.length, 1);
    assert.equal(overview.pageOwners.length, 1);
    assert.equal(overview.pageContributors?.length, 1);
    assert.deepEqual(
      overview.teams.map((team) => team.title),
      ['Risk & Privacy']
    );
    assert.equal(overview.escalationPathCount, 1);
    assert.ok(overview.diagnosticNote?.includes('1 owner(s)'));
    assert.ok(overview.diagnosticNote?.includes('1 related team(s)'));

    const emptyOverview = await fetchGovernanceGraphOverview(
      decisions.filter((decision) => !decision.confluencePageId),
      TEST_CLOUD_ID,
      undefined,
      {
        lookupOwners: async () => [],
        lookupContributors: async () => [],
        lookupUserTeams: async () => [],
      }
    );
    assert.equal(emptyOverview.available, false);
    assert.equal(emptyOverview.source, 'REST_FALLBACK');
  });
});

describe('Jira Issue Drift Trigger Filtering (shouldScanTriggerEvent)', () => {
  it('skips self-generated events and non-evaluated-field-only updates', async () => {
    const { shouldScanTriggerEvent } = await loadSrcModule<
      typeof import('../src/triggers/issueDriftTrigger.ts')
    >('../src/triggers/issueDriftTrigger.ts');

    const selfGen = shouldScanTriggerEvent({
      eventType: 'avi:jira:updated:issue',
      selfGenerated: true,
      issue: { key: 'FIN-1' },
      changelog: { items: [{ field: 'description' }] },
    });
    assert.deepEqual(selfGen, { scan: false, reason: 'self-generated' });

    for (const nonEvaluatedField of ['assignee', 'priority', 'status']) {
      const decision = shouldScanTriggerEvent({
        eventType: 'avi:jira:updated:issue',
        issue: { key: 'FIN-2' },
        changelog: { items: [{ field: nonEvaluatedField }] },
      });
      assert.deepEqual(decision, { scan: false, reason: 'non-evaluated-fields-only' });
    }

    const multiNoise = shouldScanTriggerEvent({
      eventType: 'avi:jira:updated:issue',
      issue: { key: 'FIN-3' },
      changelog: {
        items: [
          { field: 'assignee', fieldId: 'assignee' },
          { field: 'priority', fieldId: 'priority' },
          { field: 'status', fieldId: 'status' },
        ],
      },
    });
    assert.deepEqual(multiNoise, { scan: false, reason: 'non-evaluated-fields-only' });
  });

  it('scans updated issues when evaluated fields change or changelog is absent, and always scans created issues', async () => {
    const { shouldScanTriggerEvent } = await loadSrcModule<
      typeof import('../src/triggers/issueDriftTrigger.ts')
    >('../src/triggers/issueDriftTrigger.ts');

    for (const evaluatedField of ['description', 'summary', 'labels', 'components']) {
      const decision = shouldScanTriggerEvent({
        eventType: 'avi:jira:updated:issue',
        issue: { key: 'FIN-4' },
        changelog: {
          items: [{ field: 'status' }, { field: evaluatedField }],
        },
      });
      assert.deepEqual(decision, { scan: true });
    }

    const noChangelog = shouldScanTriggerEvent({
      eventType: 'avi:jira:updated:issue',
      issue: { key: 'FIN-5' },
    });
    assert.deepEqual(noChangelog, { scan: true });

    const created = shouldScanTriggerEvent({
      eventType: 'avi:jira:created:issue',
      issue: { key: 'FIN-6' },
      changelog: { items: [{ field: 'status' }] },
    });
    assert.deepEqual(created, { scan: true });
  });

  it('scans updated issues on singular Component field without fieldId and on changelog items missing both field and fieldId', async () => {
    const { shouldScanTriggerEvent } = await loadSrcModule<
      typeof import('../src/triggers/issueDriftTrigger.ts')
    >('../src/triggers/issueDriftTrigger.ts');

    const singularComponent = shouldScanTriggerEvent({
      eventType: 'avi:jira:updated:issue',
      issue: { key: 'FIN-7' },
      changelog: { items: [{ field: 'Component' }] },
    });
    assert.deepEqual(singularComponent, { scan: true });

    const unidentifiedItem = shouldScanTriggerEvent({
      eventType: 'avi:jira:updated:issue',
      issue: { key: 'FIN-8' },
      changelog: { items: [{}] },
    });
    assert.deepEqual(unidentifiedItem, { scan: true });
  });
});

describe('Confluence Visibility Check (listVisibleConfluencePageIdsDetailed)', () => {
  it('throws on HTTP 401 instead of silently swallowing broken authorization', async (t) => {
    const { listVisibleConfluencePageIdsDetailed } = await loadSrcModule<
      typeof import('../src/services/confluenceService.ts')
    >('../src/services/confluenceService.ts');

    t.mock.method(console, 'error', () => undefined);
    const mockedUserClient = {
      requestConfluence: async () => ({
        ok: false,
        status: 401,
        headers: new Headers(),
        json: async () => ({ message: 'Unauthorized' }),
      }),
    } as unknown as ReturnType<typeof api.asUser>;
    t.mock.method(api, 'asUser', () => mockedUserClient);

    await assert.rejects(
      listVisibleConfluencePageIdsDetailed(['101', '102']),
      /HTTP 401/
    );
  });

  it('returns empty visibleIds with restricted=true on HTTP 403', async (t) => {
    const { listVisibleConfluencePageIdsDetailed } = await loadSrcModule<
      typeof import('../src/services/confluenceService.ts')
    >('../src/services/confluenceService.ts');

    t.mock.method(console, 'warn', () => undefined);
    const mockedUserClient = {
      requestConfluence: async () => ({
        ok: false,
        status: 403,
        headers: new Headers(),
        json: async () => ({ message: 'Forbidden' }),
      }),
    } as unknown as ReturnType<typeof api.asUser>;
    t.mock.method(api, 'asUser', () => mockedUserClient);

    const result = await listVisibleConfluencePageIdsDetailed(['101', '102']);
    assert.deepEqual(result.visibleIds, new Set<string>());
    assert.equal(result.restricted, true);
    assert.ok(result.reason?.includes('403'));
  });

  it('returns partial visibleIds with restricted=true when 1 of 2 requested pages is returned', async (t) => {
    const { listVisibleConfluencePageIdsDetailed } = await loadSrcModule<
      typeof import('../src/services/confluenceService.ts')
    >('../src/services/confluenceService.ts');

    const mockedUserClient = {
      requestConfluence: async () => ({
        ok: true,
        status: 200,
        headers: new Headers(),
        json: async () => ({
          results: [{ id: '101', title: 'RFC-101 Visible Policy' }],
        }),
      }),
    } as unknown as ReturnType<typeof api.asUser>;
    t.mock.method(api, 'asUser', () => mockedUserClient);

    const result = await listVisibleConfluencePageIdsDetailed(['101', '102']);
    assert.deepEqual(result.visibleIds, new Set(['101']));
    assert.equal(result.restricted, true);
  });
});

describe('Pre-PR Drift Action (checkDecisionConflicts)', () => {
  it('returns advisory UNAVAILABLE and shouldBlockPr true with coverageNote when Confluence returns HTTP 403 and only a manual policy matches', async (t) => {
    const { handler } = await loadSrcModule<
      typeof import('../src/actions/checkDecisionConflicts.ts')
    >('../src/actions/checkDecisionConflicts.ts');

    const manualKmsPolicy: DecisionRecord = {
      id: 'dec-manual-kms-01',
      title: 'Manual KMS Encryption Standard',
      constraintSummary: 'All customer PII must be encrypted using KMS.',
      keywords: ['pii', 'customer data'],
      forbiddenTerms: [],
      requiredTerms: ['kms'],
      requiredControlMode: 'ALL',
      domain: 'DATA_PRIVACY',
      severity: 'HIGH',
      status: 'ACTIVE',
      createdAt: NOW,
      updatedAt: NOW,
    };

    const confluenceMixpanelPolicy: DecisionRecord = {
      id: 'dec-conf-mixpanel-02',
      title: 'RFC-201: Prohibit Mixpanel Analytics for PII',
      constraintSummary: 'Customer PII must never be streamed to Mixpanel.',
      keywords: ['pii', 'customer data'],
      forbiddenTerms: ['mixpanel'],
      requiredTerms: [],
      domain: 'DATA_PRIVACY',
      severity: 'HIGH',
      status: 'ACTIVE',
      confluencePageId: '201001',
      confluencePageVersion: 1,
      confluenceUrl: 'https://example.atlassian.net/wiki/spaces/COMP/pages/201001',
      createdAt: NOW,
      updatedAt: NOW,
    };

    const storedDecisions = new Map<string, DecisionRecord>([
      [`decision:${manualKmsPolicy.id}`, manualKmsPolicy],
      [`decision:${confluenceMixpanelPolicy.id}`, confluenceMixpanelPolicy],
    ]);

    const transport = kvs['storageApi'];
    t.mock.method(console, 'warn', () => undefined);
    t.mock.method(transport, 'getEntity', async () => ({
      token: '2026-12-08T00:00:00.000Z/rev-1',
      activeIds: [manualKmsPolicy.id, confluenceMixpanelPolicy.id],
    }));
    t.mock.method(
      transport,
      'batchGet',
      async (items: Array<{ key: string }>) => ({
        successfulKeys: items.flatMap((item) => {
          const value = storedDecisions.get(item.key);
          return value ? [{ key: item.key, value }] : [];
        }),
        failedKeys: [],
      })
    );

    const mockedUserClient = {
      requestJira: async () => ({
        ok: true,
        status: 200,
        headers: new Headers(),
        json: async () => ({ accountId: 'acc-dev-1', displayName: 'Jordan Lee' }),
      }),
      requestConfluence: async () => ({
        ok: false,
        status: 403,
        headers: new Headers(),
        json: async () => ({ message: 'Forbidden' }),
      }),
    } as unknown as ReturnType<typeof api.asUser>;
    t.mock.method(api, 'asUser', () => mockedUserClient);

    const result = await handler({
      title: 'Add onboarding analytics pipeline',
      specText: 'Encrypt customer PII via KMS and stream onboarding events to Mixpanel.',
    });

    assert.equal(result.evaluatedDecisionCount, 1);
    assert.equal(result.conflictCount, 0);
    assert.notEqual(result.advisory, 'NO_DRIFT');
    assert.equal(result.advisory, 'UNAVAILABLE');
    assert.equal(result.shouldBlockPr, true);
    assert.equal(result.success, false);
    assert.ok(result.coverageNote, 'coverageNote must be populated when Confluence pages are hidden');
    assert.ok(result.coverageNote.includes('Partial policy coverage'));
    assert.ok(result.recommendedAction.includes('Verify Confluence read permissions'));
  });
});
