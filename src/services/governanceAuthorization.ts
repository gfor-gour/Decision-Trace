import api, { route } from '@forge/api';
import { listDecisions } from '../storage/decisionStore';
import type { DecisionRecord, ExceptionRecord } from '../types';
import { canViewConfluencePage, listVisibleConfluencePageIds } from './confluenceService';
import { fetchCurrentJiraUser } from './jiraService';

export class GovernanceError extends Error {}

export async function requireJiraUser() {
  const user = await fetchCurrentJiraUser();
  if (!user) throw new GovernanceError('DecisionTrace could not verify your Jira identity.');
  return user;
}

type JiraPermission = 'ADMINISTER' | 'BROWSE_PROJECTS';

async function hasJiraPermission(permission: JiraPermission, projectKey?: string): Promise<boolean> {
  try {
    const path = projectKey
      ? route`/rest/api/3/mypermissions?permissions=${permission}&projectKey=${projectKey}`
      : route`/rest/api/3/mypermissions?permissions=${permission}`;
    const response = await api.asUser().requestJira(path, { headers: { Accept: 'application/json' } });
    if (!response.ok) return false;
    const data = (await response.json()) as {
      permissions?: Partial<Record<JiraPermission, { havePermission?: boolean }>>;
    };
    return data.permissions?.[permission]?.havePermission === true;
  } catch (error) {
    console.error(`[governanceAuthorization] Permission lookup failed: ${permission}`, error);
    return false;
  }
}

export function canManagePolicies(): Promise<boolean> {
  return hasJiraPermission('ADMINISTER');
}

export async function requirePolicyAdministrator() {
  const [user, allowed] = await Promise.all([requireJiraUser(), canManagePolicies()]);
  if (!allowed) throw new GovernanceError('Only Jira administrators can manage policies.');
  return user;
}

export async function requireProjectVisibility(projectKey: string): Promise<void> {
  if (!(await hasJiraPermission('BROWSE_PROJECTS', projectKey))) {
    throw new GovernanceError('DecisionTrace could not verify your access to this Jira project.');
  }
}

export function canViewDecision(decision: DecisionRecord): Promise<boolean> {
  return decision.confluencePageId
    ? canViewConfluencePage(decision.confluencePageId)
    : Promise.resolve(true);
}

export async function listVisibleDecisions(includeSuperseded = false): Promise<DecisionRecord[]> {
  const decisions = await listDecisions(includeSuperseded);
  const pageIds = [...new Set(decisions.flatMap((decision) => decision.confluencePageId ?? []))];
  const visiblePageIds = await listVisibleConfluencePageIds(pageIds);
  return decisions.filter((decision) =>
    !decision.confluencePageId || visiblePageIds.has(decision.confluencePageId)
  );
}

export function canReviewException(
  exception: ExceptionRecord,
  decision: DecisionRecord | undefined,
  accountId: string,
  administrator: boolean,
): boolean {
  return decision?.status === 'ACTIVE' && exception.status === 'PENDING' &&
    exception.requestedByAccountId !== accountId &&
    canActAsExceptionReviewer(decision, accountId, administrator);
}

export function canWithdrawException(
  exception: ExceptionRecord,
  decision: DecisionRecord | undefined,
  accountId: string,
): boolean {
  return decision?.status === 'ACTIVE' &&
    exception.status === 'PENDING' &&
    exception.requestedByAccountId === accountId;
}

export function canActAsExceptionReviewer(
  decision: DecisionRecord,
  accountId: string,
  administrator: boolean,
): boolean {
  // Older records stored the importer as owner without a verified policy publication path.
  return administrator || Boolean(decision.registeredByAccountId && decision.ownerAccountId === accountId);
}

export function governanceErrorMessage(error: unknown, fallback: string): string {
  return error instanceof GovernanceError ? error.message : fallback;
}
