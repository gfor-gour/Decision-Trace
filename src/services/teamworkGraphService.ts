import api from '@forge/api';
import type { GraphNodeRef, TeamworkGraphSummary } from '../types';
import { listRecentConfluencePages } from './confluenceService';

interface GraphQLResponse<T> {
  data?: T | null;
  errors?: Array<{ message?: string }>;
}

interface EchoData {
  echo?: string;
}

interface RecentlyViewedNode {
  __typename?: string;
  id?: string;
  title?: string;
  summary?: string;
  key?: string;
  webUrl?: string;
}

interface RecentlyViewedData {
  atlassianUserRecentlyViewed?: {
    edges?: Array<{ node?: RecentlyViewedNode | null }>;
  };
}

interface UserTeamsData {
  atlassianUserInTeams?: {
    edges?: Array<{
      node?: {
        id?: string;
        displayName?: string;
      } | null;
    }>;
  };
}

interface AssignedWorkData {
  atlassianUserAssignedJiraWorkItems?: {
    edges?: Array<{
      node?: {
        id?: string;
        key?: string;
        summary?: string;
        webUrl?: string;
      } | null;
    }>;
  };
}

interface PageOwnersData {
  confluencePageOwners?: {
    edges?: Array<{
      node?: {
        id?: string;
        accountId?: string;
        name?: string;
      } | null;
    }>;
  };
}

const ECHO_QUERY = `
  query decisionTrace_echo {
    echo(myString: "DecisionTrace-TWG-OK")
  }
`;

const RECENTLY_VIEWED_QUERY = `
  query decisionTrace_recentlyViewed($userId: ID!, $since: String!) {
    atlassianUserRecentlyViewed(userId: $userId, since: $since, first: 20) {
      edges {
        node {
          __typename
          ... on ConfluencePage {
            id
            title
            webUrl
          }
          ... on JiraWorkItem {
            id
            key
            summary
            webUrl
          }
        }
      }
    }
  }
`;

const USER_TEAMS_QUERY = `
  query decisionTrace_userTeams($userId: ID!) {
    atlassianUserInTeams(userId: $userId, first: 10) {
      edges {
        node {
          ... on AtlassianTeam {
            id
            displayName
          }
        }
      }
    }
  }
`;

const ASSIGNED_WORK_QUERY = `
  query decisionTrace_assignedWork($userId: ID!) {
    atlassianUserAssignedJiraWorkItems(userId: $userId, first: 10) {
      edges {
        node {
          ... on JiraWorkItem {
            id
            key
            summary
            webUrl
          }
        }
      }
    }
  }
`;

const PAGE_OWNERS_QUERY = `
  query decisionTrace_pageOwners($pageAri: ID!) {
    confluencePageOwners(id: $pageAri, first: 5) {
      edges {
        node {
          ... on AtlassianUser {
            id
            accountId
            name
          }
        }
      }
    }
  }
`;

const SYNTHETIC_ACCOUNT_IDS = new Set(['rovo-user', 'unknown-user', 'system-trigger']);

function isRealAtlassianAccountId(accountId?: string): accountId is string {
  if (!accountId) return false;
  const trimmed = accountId.trim();
  return trimmed.length >= 6 && !SYNTHETIC_ACCOUNT_IDS.has(trimmed);
}

export function extractCloudId(cloudId?: string, installContext?: string): string | undefined {
  if (cloudId && cloudId.trim().length > 0) return cloudId.trim();
  if (!installContext) return undefined;
  const match = installContext.match(/\/([0-9a-f-]{36})$/i);
  return match?.[1];
}

function toUserAri(accountId: string): string {
  return accountId.startsWith('ari:')
    ? accountId
    : `ari:cloud:identity::user/${accountId}`;
}

function toConfluencePageAri(cloudId: string, pageId: string): string {
  return pageId.startsWith('ari:')
    ? pageId
    : `ari:cloud:confluence:${cloudId}:page/${pageId}`;
}

function extractTrailingId(ari: string): string | undefined {
  const idx = ari.lastIndexOf('/');
  return idx >= 0 ? ari.slice(idx + 1) : undefined;
}

async function runTwgQuery<T>(
  query: string,
  variables?: Record<string, unknown>
): Promise<GraphQLResponse<T>> {
  try {
    const response = await api.asUser().requestTeamworkGraph(query, variables);
    if (!response.ok) {
      const text = await response.text();
      console.error(`[teamworkGraphService] HTTP ${response.status}: ${text.slice(0, 300)}`);
      return { errors: [{ message: `HTTP ${response.status}` }] };
    }
    const json = (await response.json()) as GraphQLResponse<T>;
    if (json.errors && json.errors.length > 0) {
      console.error('[teamworkGraphService] GraphQL errors:', JSON.stringify(json.errors));
    }
    return json;
  } catch (error) {
    console.error('[teamworkGraphService] requestTeamworkGraph threw:', error);
    return { errors: [{ message: error instanceof Error ? error.message : String(error) }] };
  }
}

export interface GraphQueryOptions {
  accountId?: string;
  cloudId?: string;
  installContext?: string;
  decisionPageIds?: string[];
  allowUserContext: boolean;
}

export async function gatherTeamworkGraphContext(
  options: GraphQueryOptions
): Promise<TeamworkGraphSummary> {
  const queriedAt = new Date().toISOString();

  // Teamwork Graph requires asUser() — background triggers run asApp()
  if (!options.allowUserContext) {
    return {
      available: false,
      source: 'REST_FALLBACK',
      echoOk: false,
      relatedPages: [],
      relatedIssues: [],
      teams: [],
      pageOwners: [],
      queriedAt,
      diagnosticNote:
        'Background trigger executed in app context (Teamwork Graph requires user context; open the Jira issue panel for live Teamwork Graph traversal).',
    };
  }

  const relatedPages: GraphNodeRef[] = [];
  const relatedIssues: GraphNodeRef[] = [];
  const teams: GraphNodeRef[] = [];
  const pageOwners: GraphNodeRef[] = [];
  const seenPageAris = new Set<string>();
  const seenIssueAris = new Set<string>();

  // 1. Connectivity probe
  const echoRes = await runTwgQuery<EchoData>(ECHO_QUERY);
  const echoOk = echoRes.data?.echo === 'DecisionTrace-TWG-OK';
  const resolvedCloudId = extractCloudId(options.cloudId, options.installContext);

  if (echoOk && isRealAtlassianAccountId(options.accountId)) {
    const userAri = toUserAri(options.accountId);

    // 2. Run curated queries in parallel
    const [recentRes, teamsRes, assignedRes] = await Promise.all([
      runTwgQuery<RecentlyViewedData>(RECENTLY_VIEWED_QUERY, {
        userId: userAri,
        since: 'P30D',
      }),
      runTwgQuery<UserTeamsData>(USER_TEAMS_QUERY, { userId: userAri }),
      runTwgQuery<AssignedWorkData>(ASSIGNED_WORK_QUERY, { userId: userAri }),
    ]);

    for (const edge of recentRes.data?.atlassianUserRecentlyViewed?.edges ?? []) {
      const node = edge?.node;
      if (!node?.id) continue;
      if (node.__typename === 'ConfluencePage' && !seenPageAris.has(node.id)) {
        seenPageAris.add(node.id);
        relatedPages.push({
          ari: node.id,
          id: extractTrailingId(node.id),
          type: 'ConfluencePage',
          title: node.title,
          url: node.webUrl,
          detail: 'Recently viewed via Teamwork Graph',
        });
      } else if (node.__typename === 'JiraWorkItem' && !seenIssueAris.has(node.id)) {
        seenIssueAris.add(node.id);
        relatedIssues.push({
          ari: node.id,
          id: node.key ?? extractTrailingId(node.id),
          type: 'JiraWorkItem',
          title: node.summary ?? node.key,
          url: node.webUrl,
          detail: 'Recently viewed via Teamwork Graph',
        });
      }
    }

    for (const edge of assignedRes.data?.atlassianUserAssignedJiraWorkItems?.edges ?? []) {
      const node = edge?.node;
      if (!node?.id || seenIssueAris.has(node.id)) continue;
      seenIssueAris.add(node.id);
      relatedIssues.push({
        ari: node.id,
        id: node.key ?? extractTrailingId(node.id),
        type: 'JiraWorkItem',
        title: node.summary ?? node.key,
        url: node.webUrl,
        detail: 'Assigned work item via Teamwork Graph',
      });
    }

    for (const edge of teamsRes.data?.atlassianUserInTeams?.edges ?? []) {
      const node = edge?.node;
      if (!node?.id) continue;
      teams.push({
        ari: node.id,
        id: extractTrailingId(node.id),
        type: 'AtlassianTeam',
        title: node.displayName ?? 'Atlassian Team',
      });
    }

    // 3. Query Confluence page owners for up to 3 registered decision RFC pages
    if (resolvedCloudId && options.decisionPageIds && options.decisionPageIds.length > 0) {
      const uniquePageIds = Array.from(new Set(options.decisionPageIds)).slice(0, 3);
      const ownerResponses = await Promise.all(
        uniquePageIds.map((pid) =>
          runTwgQuery<PageOwnersData>(PAGE_OWNERS_QUERY, {
            pageAri: toConfluencePageAri(resolvedCloudId, pid),
          })
        )
      );

      for (const ownerRes of ownerResponses) {
        for (const edge of ownerRes.data?.confluencePageOwners?.edges ?? []) {
          const node = edge?.node;
          if (!node?.id) continue;
          if (!pageOwners.some((o) => o.ari === node.id)) {
            pageOwners.push({
              ari: node.id,
              id: node.accountId ?? extractTrailingId(node.id),
              type: 'AtlassianUser',
              title: node.name ?? 'Page Owner',
            });
          }
        }
      }
    }
  }

  const graphNodeCount =
    relatedPages.length + relatedIssues.length + teams.length + pageOwners.length;

  // 4. Clean REST fallback if Teamwork Graph history has no Confluence pages on a fresh dev site
  if (relatedPages.length === 0) {
    const restPages = await listRecentConfluencePages(10);
    for (const p of restPages) {
      const syntheticAri = `confluence:page:${p.id}`;
      if (!seenPageAris.has(syntheticAri)) {
        seenPageAris.add(syntheticAri);
        relatedPages.push({
          ari: syntheticAri,
          id: p.id,
          type: 'ConfluencePage',
          title: p.title,
          url: p.webUrl,
          detail: 'Confluence REST v2 workspace context',
        });
      }
    }

    const source = echoOk && graphNodeCount > 0 ? 'HYBRID' : 'REST_FALLBACK';

    return {
      available: echoOk,
      source,
      echoOk,
      relatedPages,
      relatedIssues,
      teams,
      pageOwners,
      queriedAt,
      diagnosticNote: echoOk
        ? `Teamwork Graph connected (echo OK; ${graphNodeCount} live graph node(s) + ${restPages.length} Confluence REST page(s)).`
        : `Teamwork Graph unavailable in current session; using Confluence REST v2 fallback (${restPages.length} page(s)).`,
    };
  }

  return {
    available: true,
    source: 'TEAMWORK_GRAPH',
    echoOk: true,
    relatedPages,
    relatedIssues,
    teams,
    pageOwners,
    queriedAt,
    diagnosticNote: `Teamwork Graph live traversal returned ${relatedPages.length} page(s), ${relatedIssues.length} issue(s), ${teams.length} team(s), and ${pageOwners.length} owner(s).`,
  };
}
