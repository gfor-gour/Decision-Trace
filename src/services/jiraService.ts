import api, { route } from '@forge/api';
import { createHash } from 'node:crypto';
import { isValidIssueKey, isValidProjectKey } from '../storage/decisionStore';
import { extractTextFromAdf } from './rfcParser';

export interface JiraIssueDetails {
  id: string;
  key: string;
  summary: string;
  descriptionText: string;
  labels: string[];
  components: string[];
  issueType: string;
  status: string;
  projectKey: string;
  updatedAt?: string;
  assigneeAccountId?: string;
  assigneeDisplayName?: string;
  reporterAccountId?: string;
  reporterDisplayName?: string;
  combinedEvaluationText: string;
}

interface RawJiraIssueResponse {
  id: string;
  key: string;
  fields?: {
    summary?: string;
    description?: unknown;
    labels?: string[];
    components?: Array<{ name?: string }>;
    issuetype?: { name?: string };
    status?: { name?: string };
    project?: { key?: string };
    updated?: string;
    assignee?: { accountId?: string; displayName?: string } | null;
    reporter?: { accountId?: string; displayName?: string } | null;
  };
}

export interface JiraUserProfile {
  accountId: string;
  displayName: string;
}

export class JiraReadUnavailable extends Error {
  readonly status?: number;
  readonly retryAfterSeconds?: number;

  constructor(status?: number, retryAfterSeconds?: number) {
    super('Jira did not return a work item snapshot.');
    this.status = status;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

const EVALUATION_FIELDS = 'summary,description,labels,components,issuetype,status,project,assignee,reporter,updated';

export function getIssueReviewFingerprint(
  issue: Pick<JiraIssueDetails, 'id' | 'combinedEvaluationText'>
): string {
  return createHash('sha256')
    .update(JSON.stringify([issue.id, issue.combinedEvaluationText]))
    .digest('hex');
}

function toJiraIssueDetails(raw: RawJiraIssueResponse): JiraIssueDetails {
  const fields = raw.fields ?? {};
  const summary = fields.summary ?? '';
  const descriptionText = extractTextFromAdf(fields.description);
  const labels = Array.isArray(fields.labels) ? fields.labels : [];
  const components = Array.isArray(fields.components)
    ? fields.components
        .map((component) => component.name)
        .filter((name): name is string => typeof name === 'string' && name.length > 0)
    : [];
  const combinedEvaluationText = [
    summary,
    descriptionText,
    labels.length > 0 ? `Labels: ${[...labels].sort().join(', ')}` : '',
    components.length > 0 ? `Components: ${[...components].sort().join(', ')}` : '',
  ].filter(Boolean).join('\n');
  const updatedMillis = fields.updated ? Date.parse(fields.updated) : NaN;

  return {
    id: raw.id,
    key: raw.key,
    summary,
    descriptionText,
    labels,
    components,
    issueType: fields.issuetype?.name ?? 'Task',
    status: fields.status?.name ?? 'Unknown',
    projectKey: fields.project?.key ?? '',
    updatedAt: Number.isFinite(updatedMillis) ? new Date(updatedMillis).toISOString() : undefined,
    assigneeAccountId: fields.assignee?.accountId,
    assigneeDisplayName: fields.assignee?.displayName,
    reporterAccountId: fields.reporter?.accountId,
    reporterDisplayName: fields.reporter?.displayName,
    combinedEvaluationText,
  };
}

export async function fetchJiraIssue(
  issueKey: string,
  authMode: 'user' | 'app' = 'user'
): Promise<JiraIssueDetails | undefined> {
  const normalizedKey = issueKey.trim().toUpperCase();
  if (!isValidIssueKey(normalizedKey)) {
    console.error(`[jiraService] Invalid issueKey rejected: "${issueKey}"`);
    return undefined;
  }

  try {
    const client = authMode === 'app' ? api.asApp() : api.asUser();
    const res = await client.requestJira(
      route`/rest/api/3/issue/${normalizedKey}?fields=${EVALUATION_FIELDS}`,
      { headers: { Accept: 'application/json' } }
    );

    if (!res.ok) {
      console.error(`[jiraService] Failed to fetch issue ${normalizedKey} (${res.status})`);
      if (res.status === 429 || res.status >= 500) {
        const retryAfter = Number(res.headers.get('Retry-After'));
        throw new JiraReadUnavailable(res.status, retryAfter > 0 ? retryAfter : undefined);
      }
      return undefined;
    }

    const raw = (await res.json()) as RawJiraIssueResponse;
    if (!raw.id || !raw.key || !raw.fields) throw new JiraReadUnavailable();
    return toJiraIssueDetails(raw);
  } catch (error) {
    console.error(`[jiraService] Error fetching issue ${normalizedKey}`);
    if (error instanceof JiraReadUnavailable) {
      throw error;
    }
    if (authMode === 'app') {
      throw new JiraReadUnavailable();
    }
    return undefined;
  }
}

export async function fetchCurrentJiraUser(): Promise<JiraUserProfile | undefined> {
  try {
    const res = await api.asUser().requestJira(route`/rest/api/3/myself`, {
      headers: { Accept: 'application/json' },
    });
    if (!res.ok) return undefined;
    const data = (await res.json()) as { accountId?: string; displayName?: string };
    if (!data.accountId) return undefined;
    return {
      accountId: data.accountId,
      displayName: data.displayName ?? 'Atlassian User',
    };
  } catch (error) {
    console.error('[jiraService] Error fetching current user:', error);
    return undefined;
  }
}

export interface ProjectIssueSnapshot extends JiraIssueDetails {
  reviewFingerprint: string;
}

export async function fetchRecentProjectIssues(
  projectKey: string,
  maxResults = 15
): Promise<ProjectIssueSnapshot[]> {
  const normalizedProject = projectKey.trim().toUpperCase();
  if (!isValidProjectKey(normalizedProject)) {
    console.error(`[jiraService] Rejected invalid projectKey for JQL: "${projectKey}"`);
    return [];
  }

  const boundedMax = Math.max(1, Math.min(100, Math.floor(maxResults)));

  try {
    const jql = `project = "${normalizedProject}" ORDER BY updated DESC`;
    const res = await api
      .asUser()
      .requestJira(
        route`/rest/api/3/search/jql?jql=${jql}&maxResults=${boundedMax}&fields=${EVALUATION_FIELDS}`,
        { headers: { Accept: 'application/json' } }
      );
    if (!res.ok) {
      console.error(`[jiraService] Project issue search failed (${res.status})`);
      throw new JiraReadUnavailable(res.status);
    }
    const data = (await res.json()) as { issues?: RawJiraIssueResponse[] };
    if (!Array.isArray(data.issues) || data.issues.some((raw) => !raw.id || !raw.key || !raw.fields)) {
      throw new JiraReadUnavailable();
    }
    return data.issues.map((raw) => {
      const issue = toJiraIssueDetails(raw);
      return {
        ...issue,
        reviewFingerprint: getIssueReviewFingerprint(issue),
      };
    });
  } catch (error) {
    console.error('[jiraService] Error searching project issues');
    throw error instanceof JiraReadUnavailable ? error : new JiraReadUnavailable();
  }
}

export async function fetchRecentVisibleIssues(
  maxResults = 15
): Promise<ProjectIssueSnapshot[]> {
  const safeMax = Number.isFinite(maxResults) ? maxResults : 15;
  const boundedMax = Math.max(1, Math.min(25, Math.floor(safeMax)));

  try {
    const jql = 'updated >= -180d ORDER BY updated DESC';
    const res = await api
      .asUser()
      .requestJira(
        route`/rest/api/3/search/jql?jql=${jql}&maxResults=${boundedMax}&fields=${EVALUATION_FIELDS}`,
        { headers: { Accept: 'application/json' } }
      );
    if (!res.ok) {
      console.error(`[jiraService] Visible issue search failed (${res.status})`);
      throw new JiraReadUnavailable(res.status);
    }
    const data = (await res.json()) as { issues?: RawJiraIssueResponse[] };
    if (!Array.isArray(data.issues) || data.issues.some((raw) => !raw.id || !raw.key || !raw.fields)) {
      throw new JiraReadUnavailable();
    }
    return data.issues.map((raw) => {
      const issue = toJiraIssueDetails(raw);
      return {
        ...issue,
        reviewFingerprint: getIssueReviewFingerprint(issue),
      };
    });
  } catch (error) {
    console.error('[jiraService] Error searching recent visible issues');
    throw error instanceof JiraReadUnavailable ? error : new JiraReadUnavailable();
  }
}

export async function postJiraAuditComment(
  issueKey: string,
  headline: string,
  details: string
): Promise<boolean> {
  const normalizedKey = issueKey.trim().toUpperCase();
  if (!isValidIssueKey(normalizedKey)) return false;

  const safeHeadline = headline.trim() || 'DecisionTrace Governance Update';
  const safeDetails = details.trim() || 'Recorded via DecisionTrace.';

  try {
    const body = {
      body: {
        type: 'doc',
        version: 1,
        content: [
          {
            type: 'paragraph',
            content: [
              {
                type: 'text',
                text: `[DecisionTrace] ${safeHeadline}`,
                marks: [{ type: 'strong' }],
              },
            ],
          },
          {
            type: 'paragraph',
            content: [{ type: 'text', text: safeDetails }],
          },
        ],
      },
    };

    const res = await api
      .asUser()
      .requestJira(route`/rest/api/3/issue/${normalizedKey}/comment`, {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
      });

    if (!res.ok) {
      console.error(`[jiraService] Failed to post comment on ${normalizedKey} (${res.status})`);
      return false;
    }
    return true;
  } catch (error) {
    console.error(`[jiraService] Error posting comment on ${normalizedKey}:`, error);
    return false;
  }
}
