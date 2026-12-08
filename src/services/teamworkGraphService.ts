import api from '@forge/api';
import type { DecisionRecord, GraphNodeRef, MatchedDecision, TeamworkGraphSummary } from '../types';

interface GraphUserNode {
  id?: string;
  accountId?: string;
  name?: string;
}

interface GraphTeamNode {
  id?: string;
  displayName?: string;
}

interface GraphEdge<T> {
  node?: T | null;
}

interface GraphQLPayload<T> {
  data?: T | null;
  errors?: Array<{ message?: string }>;
}

interface PageOwnersData {
  confluencePageOwners?: {
    edges?: Array<GraphEdge<GraphUserNode>>;
  };
}

interface PageContributorsData {
  confluencePageContributors?: {
    edges?: Array<GraphEdge<GraphUserNode>>;
  };
}

interface UserTeamsData {
  atlassianUserInTeams?: {
    edges?: Array<GraphEdge<GraphTeamNode>>;
  };
}

const PAGE_OWNERS_OPERATION = 'decisionTrace_pageOwners';
const PAGE_CONTRIBUTORS_OPERATION = 'decisionTrace_pageContributors';
const USER_TEAMS_OPERATION = 'decisionTrace_userTeams';

const PAGE_OWNERS_QUERY = `
  query ${PAGE_OWNERS_OPERATION}($pageAri: ID!) {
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

const PAGE_CONTRIBUTORS_QUERY = `
  query ${PAGE_CONTRIBUTORS_OPERATION}($pageAri: ID!) {
    confluencePageContributors(id: $pageAri, first: 5) {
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

const USER_TEAMS_QUERY = `
  query ${USER_TEAMS_OPERATION}($userAri: ID!) {
    atlassianUserInTeams(userId: $userAri, first: 5) {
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

const PAGE_ID = /^\d+$/;
const CLOUD_ID = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;
const OWNERSHIP_QUERY_LIMIT = 4;
const TEAM_LOOKUP_USER_LIMIT = 3;
const SYNTHETIC_ACCOUNT_IDS = new Set(['rovo-user', 'unknown-user', 'system-trigger']);

export interface PolicyGraphContext {
  cloudId?: string;
  installContext?: string;
}

export interface GraphLookupDeps {
  lookupOwners?: typeof fetchPolicyPageOwnership;
  lookupContributors?: typeof fetchPolicyPageContributors;
  lookupUserTeams?: typeof fetchUserTeams;
}

export function extractCloudId(cloudId?: string, installContext?: string): string | undefined {
  const candidate = cloudId?.trim() || installContext?.split('/').at(-1);
  return candidate && CLOUD_ID.test(candidate) ? candidate : undefined;
}

function extractTrailingId(ari: string): string | undefined {
  const idx = ari.lastIndexOf('/');
  return idx >= 0 ? ari.slice(idx + 1) : undefined;
}

function isRealAccountId(accountId?: string): accountId is string {
  if (!accountId) return false;
  const trimmed = accountId.trim();
  return trimmed.length >= 6 && !SYNTHETIC_ACCOUNT_IDS.has(trimmed);
}

export function emptyTeamworkGraphContext(diagnosticNote?: string): TeamworkGraphSummary {
  return {
    available: false,
    source: 'REST_FALLBACK',
    echoOk: false,
    relatedPages: [],
    relatedIssues: [],
    teams: [],
    pageOwners: [],
    pageContributors: [],
    escalationPathCount: 0,
    queriedAt: new Date().toISOString(),
    diagnosticNote,
  };
}

async function requestTwg<T>(
  query: string,
  variables: Record<string, unknown>,
  operationName: string
): Promise<T | undefined> {
  try {
    const response = await api.asUser().requestTeamworkGraph(query, variables, operationName);
    if (!response.ok) {
      console.warn(`[teamworkGraphService] ${operationName} returned HTTP ${response.status}`);
      return undefined;
    }
    const result = (await response.json()) as GraphQLPayload<T>;
    if (result.errors?.length) {
      const firstError = result.errors[0];
      const message = typeof firstError?.message === 'string' && firstError.message.trim()
        ? firstError.message.trim().slice(0, 180)
        : 'partial GraphQL error';
      console.warn(`[teamworkGraphService] ${operationName} partial error: ${message}`);
    }
    return result.data ?? undefined;
  } catch {
    console.warn(`[teamworkGraphService] ${operationName} unavailable`);
    return undefined;
  }
}

function parseUserEdges(
  edges: Array<GraphEdge<GraphUserNode>> | undefined,
  detail?: string
): GraphNodeRef[] {
  const users = new Map<string, GraphNodeRef>();
  for (const edge of edges ?? []) {
    const node = edge?.node;
    const accountId = node?.accountId?.trim();
    const name = node?.name?.trim();
    if (!accountId) continue;
    const ari = node?.id?.trim() || `ari:cloud:identity::user/${accountId}`;
    users.set(accountId, {
      ari,
      id: accountId,
      type: 'AtlassianUser',
      title: name || undefined,
      detail,
    });
  }
  return [...users.values()];
}

export async function fetchPolicyPageOwnership(
  pageId: string,
  options: PolicyGraphContext
): Promise<GraphNodeRef[]> {
  const cloudId = extractCloudId(options.cloudId, options.installContext);
  if (!cloudId || !PAGE_ID.test(pageId)) return [];

  const data = await requestTwg<PageOwnersData>(
    PAGE_OWNERS_QUERY,
    { pageAri: `ari:cloud:confluence:${cloudId}:page/${pageId}` },
    PAGE_OWNERS_OPERATION
  );
  return parseUserEdges(data?.confluencePageOwners?.edges, 'Policy page owner');
}

export async function fetchPolicyPageContributors(
  pageId: string,
  options: PolicyGraphContext
): Promise<GraphNodeRef[]> {
  const cloudId = extractCloudId(options.cloudId, options.installContext);
  if (!cloudId || !PAGE_ID.test(pageId)) return [];

  const data = await requestTwg<PageContributorsData>(
    PAGE_CONTRIBUTORS_QUERY,
    { pageAri: `ari:cloud:confluence:${cloudId}:page/${pageId}` },
    PAGE_CONTRIBUTORS_OPERATION
  );
  return parseUserEdges(data?.confluencePageContributors?.edges, 'Policy page contributor');
}

export async function fetchUserTeams(accountId: string): Promise<GraphNodeRef[]> {
  if (!isRealAccountId(accountId)) return [];

  const data = await requestTwg<UserTeamsData>(
    USER_TEAMS_QUERY,
    { userAri: `ari:cloud:identity::user/${accountId.trim()}` },
    USER_TEAMS_OPERATION
  );
  const teams = new Map<string, GraphNodeRef>();
  for (const edge of data?.atlassianUserInTeams?.edges ?? []) {
    const node = edge?.node;
    const id = node?.id?.trim();
    const displayName = node?.displayName?.trim();
    if (!id || !displayName) continue;
    teams.set(id, {
      ari: id,
      id: extractTrailingId(id),
      type: 'AtlassianTeam',
      title: displayName,
      detail: 'Related Atlassian team',
    });
  }
  return [...teams.values()];
}

interface PageGraphResolution {
  ownersByPage: Map<string, GraphNodeRef[]>;
  contributorsByPage: Map<string, GraphNodeRef[]>;
  teamsByUser: Map<string, GraphNodeRef[]>;
  graphContext: TeamworkGraphSummary;
}

interface AnchoredPageTarget {
  pageId: string;
  title?: string;
  url?: string;
}

async function resolveAnchoredPagesGraph(
  targets: AnchoredPageTarget[],
  options: PolicyGraphContext,
  deps: Required<GraphLookupDeps>,
  emptyMessage: string,
  unavailableMessage: string
): Promise<PageGraphResolution> {
  const cloudId = extractCloudId(options.cloudId, options.installContext);
  const pages = new Map<string, AnchoredPageTarget>();
  for (const target of targets) {
    if (PAGE_ID.test(target.pageId) && !pages.has(target.pageId)) {
      pages.set(target.pageId, target);
    }
  }

  const checked = cloudId ? [...pages.keys()].slice(0, OWNERSHIP_QUERY_LIMIT) : [];
  const hop1Entries = await Promise.all(
    checked.map(async (pageId) => {
      const [owners, contributors] = await Promise.all([
        deps.lookupOwners(pageId, options),
        deps.lookupContributors(pageId, options),
      ]);
      return [pageId, owners, contributors] as const;
    })
  );

  const ownersByPage = new Map<string, GraphNodeRef[]>();
  const contributorsByPage = new Map<string, GraphNodeRef[]>();
  const orderedUserIds: string[] = [];
  const seenUserIds = new Set<string>();

  for (const [pageId, owners, contributors] of hop1Entries) {
    ownersByPage.set(pageId, owners);
    contributorsByPage.set(pageId, contributors);
    for (const owner of owners) {
      if (isRealAccountId(owner.id) && !seenUserIds.has(owner.id)) {
        seenUserIds.add(owner.id);
        orderedUserIds.push(owner.id);
      }
    }
  }
  for (const [, , contributors] of hop1Entries) {
    for (const contributor of contributors) {
      if (isRealAccountId(contributor.id) && !seenUserIds.has(contributor.id)) {
        seenUserIds.add(contributor.id);
        orderedUserIds.push(contributor.id);
      }
    }
  }

  // Hop 2: resolve related Atlassian Teams for up to 3 unique policy contacts.
  const usersToQuery = orderedUserIds.slice(0, TEAM_LOOKUP_USER_LIMIT);
  const teamEntries = await Promise.all(
    usersToQuery.map(async (accountId) => [accountId, await deps.lookupUserTeams(accountId)] as const)
  );
  const teamsByUser = new Map<string, GraphNodeRef[]>(teamEntries);

  const graphContext = emptyTeamworkGraphContext(pages.size > 0 ? unavailableMessage : emptyMessage);
  const uniqueOwners = new Map<string, GraphNodeRef>();
  const uniqueContributors = new Map<string, GraphNodeRef>();
  const uniqueTeams = new Map<string, GraphNodeRef>();
  let escalationPathCount = 0;

  for (const [pageId, owners, contributors] of hop1Entries) {
    if (owners.length === 0 && contributors.length === 0) continue;
    const target = pages.get(pageId);
    graphContext.relatedPages.push({
      ari: `ari:cloud:confluence:${cloudId}:page/${pageId}`,
      id: pageId,
      type: 'ConfluencePage',
      title: target?.title,
      url: target?.url,
    });
    for (const owner of owners) uniqueOwners.set(owner.ari, owner);
    for (const contributor of contributors) uniqueContributors.set(contributor.ari, contributor);

    const pageContactIds = [...owners, ...contributors]
      .map((user) => user.id)
      .filter((id): id is string => Boolean(id));
    let hasPageTeam = false;
    for (const userId of pageContactIds) {
      for (const team of teamsByUser.get(userId) ?? []) {
        uniqueTeams.set(team.ari, team);
        hasPageTeam = true;
      }
    }
    if (owners.length > 0 || contributors.length > 0 || hasPageTeam) {
      escalationPathCount += 1;
    }
  }

  if (graphContext.relatedPages.length > 0) {
    graphContext.available = true;
    graphContext.echoOk = true;
    graphContext.source = 'TEAMWORK_GRAPH';
    graphContext.pageOwners = [...uniqueOwners.values()];
    graphContext.pageContributors = [...uniqueContributors.values()];
    graphContext.teams = [...uniqueTeams.values()];
    graphContext.escalationPathCount = escalationPathCount;
    graphContext.diagnosticNote =
      `Teamwork Graph resolved ${graphContext.pageOwners.length} owner(s), ` +
      `${graphContext.pageContributors.length} contributor(s), and ` +
      `${graphContext.teams.length} related team(s) across ${graphContext.relatedPages.length} of ` +
      `${pages.size} policy source(s).`;
  }

  return { ownersByPage, contributorsByPage, teamsByUser, graphContext };
}

function buildGraphProvenance(
  ownerNames: string[],
  ownerTeamNames: string[],
  contributorNames: string[]
): string | undefined {
  const teamSuffix = ownerTeamNames.length > 0 ? ` (${ownerTeamNames.join(', ')})` : '';
  if (ownerNames.length > 0) {
    const ownerPart = ownerTeamNames.length > 0 || contributorNames.length > 0
      ? `Teamwork Graph: Owner${ownerNames.length > 1 ? 's' : ''} ${ownerNames.join(', ')}${teamSuffix}`
      : `Teamwork Graph source owner${ownerNames.length > 1 ? 's' : ''}: ${ownerNames.join(', ')}`;
    return contributorNames.length > 0
      ? `${ownerPart} · Contributors: ${contributorNames.join(', ')}`
      : ownerPart;
  }
  if (contributorNames.length > 0) {
    return ownerTeamNames.length > 0
      ? `Teamwork Graph: Contributor${contributorNames.length > 1 ? 's' : ''} ${contributorNames.join(', ')}${teamSuffix}`
      : `Teamwork Graph source contributor${contributorNames.length > 1 ? 's' : ''}: ${contributorNames.join(', ')}`;
  }
  return undefined;
}

function resolveLookupDeps(depsOrLookupOwners?: typeof fetchPolicyPageOwnership | GraphLookupDeps): Required<GraphLookupDeps> {
  if (typeof depsOrLookupOwners === 'function') {
    return {
      lookupOwners: depsOrLookupOwners,
      lookupContributors: async () => [],
      lookupUserTeams: async () => [],
    };
  }
  return {
    lookupOwners: depsOrLookupOwners?.lookupOwners ?? fetchPolicyPageOwnership,
    lookupContributors: depsOrLookupOwners?.lookupContributors ?? fetchPolicyPageContributors,
    lookupUserTeams: depsOrLookupOwners?.lookupUserTeams ?? fetchUserTeams,
  };
}

export async function enrichPolicyFindings(
  matches: MatchedDecision[],
  options: PolicyGraphContext,
  depsOrLookupOwners?: typeof fetchPolicyPageOwnership | GraphLookupDeps
): Promise<{ matchedDecisions: MatchedDecision[]; graphContext: TeamworkGraphSummary }> {
  const deps = resolveLookupDeps(depsOrLookupOwners);
  const targets: AnchoredPageTarget[] = [];
  for (const match of matches) {
    if (match.confluencePageId) {
      targets.push({
        pageId: match.confluencePageId,
        title: match.decisionTitle,
        url: match.confluenceUrl,
      });
    }
  }

  const { ownersByPage, contributorsByPage, teamsByUser, graphContext } = await resolveAnchoredPagesGraph(
    targets,
    options,
    deps,
    'Teamwork Graph resolves source owners, contributors, and owning teams when a finding links to a Confluence page.',
    'Source owners unavailable in Teamwork Graph. Findings still show the registered reviewer when configured.'
  );

  const matchedDecisions = matches.map((match) => {
    const pageId = match.confluencePageId;
    if (!pageId) return match;

    const owners = ownersByPage.get(pageId) ?? [];
    const contributors = contributorsByPage.get(pageId) ?? [];
    if (owners.length === 0 && contributors.length === 0) return match;

    const primaryOwner = owners[0];
    const ownerAccountIds = new Set(
      owners.map((owner) => owner.id).filter((id): id is string => Boolean(id))
    );
    const ownerNames = owners
      .map((owner) => owner.title)
      .filter((title): title is string => Boolean(title));
    const contributorNames = contributors
      .filter((contributor) => !contributor.id || !ownerAccountIds.has(contributor.id))
      .map((contributor) => contributor.title)
      .filter((title): title is string => Boolean(title));

    const teamNamesSet = new Set<string>();
    const contactAccountIds = [
      ...owners.map((owner) => owner.id),
      ...contributors.map((contributor) => contributor.id),
    ].filter((id): id is string => Boolean(id));
    for (const userId of contactAccountIds) {
      for (const team of teamsByUser.get(userId) ?? []) {
        if (team.title) teamNamesSet.add(team.title);
      }
    }
    const ownerTeamNames = [...teamNamesSet];
    const fallbackRole = owners.length > 0
      ? `owner${owners.length > 1 ? 's' : ''}`
      : `contributor${contributors.length > 1 ? 's' : ''}`;
    const graphProvenance = buildGraphProvenance(ownerNames, ownerTeamNames, contributorNames)
      ?? `Teamwork Graph source ${fallbackRole}`;

    return {
      ...match,
      ownerAccountId: match.ownerAccountId ?? primaryOwner?.id,
      ownerDisplayName: match.ownerDisplayName ?? primaryOwner?.title,
      ...(ownerTeamNames.length > 0 ? { ownerTeamNames } : {}),
      ...(contributorNames.length > 0 ? { contributorNames } : {}),
      graphProvenance,
    };
  });

  return { matchedDecisions, graphContext };
}

export async function fetchGovernanceGraphOverview(
  decisions: DecisionRecord[],
  cloudId?: string,
  installContext?: string,
  deps?: GraphLookupDeps
): Promise<TeamworkGraphSummary> {
  const resolvedDeps = resolveLookupDeps(deps);
  const targets: AnchoredPageTarget[] = [];
  for (const decision of decisions) {
    if (decision.status === 'ACTIVE' && decision.confluencePageId) {
      targets.push({
        pageId: decision.confluencePageId,
        title: decision.confluencePageTitle ?? decision.title,
        url: decision.confluenceUrl,
      });
    }
  }

  const { graphContext } = await resolveAnchoredPagesGraph(
    targets,
    { cloudId, installContext },
    resolvedDeps,
    'Import a Confluence RFC policy to resolve live source owners, contributors, and owning teams via Teamwork Graph.',
    'Teamwork Graph ownership data unavailable in this session. Registered policy reviewers remain available.'
  );

  return graphContext;
}
