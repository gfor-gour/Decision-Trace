import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { describe, it } from 'node:test';
import api from '@forge/api';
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
 * Register a temporary synchronous resolve hook only while loading `policyWorkflow.ts`.
 */
async function loadPolicyWorkflow() {
  const hook = registerHooks({
    resolve(specifier, context, nextResolve) {
      if (
        (specifier.startsWith('./') || specifier.startsWith('../')) &&
        !/\.[a-z0-9]+$/i.test(specifier) &&
        context.parentURL?.includes('/src/')
      ) {
        try {
          return nextResolve(`${specifier}.ts`, context);
        } catch {
          return nextResolve(`${specifier}/index.ts`, context);
        }
      }
      return nextResolve(specifier, context);
    },
  });
  try {
    return await import('../src/services/policyWorkflow.ts');
  } finally {
    hook.deregister();
  }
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
        detail: 'Owning governance team',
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
                  detail: 'Owning governance team',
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
    assert.ok(overview.diagnosticNote?.includes('1 team(s)'));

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
