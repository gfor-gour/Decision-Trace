import api, { route } from '@forge/api';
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
    assignee?: { accountId?: string; displayName?: string } | null;
    reporter?: { accountId?: string; displayName?: string } | null;
  };
}

export interface JiraUserProfile {
  accountId: string;
  displayName: string;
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
      route`/rest/api/3/issue/${normalizedKey}?fields=summary,description,labels,components,issuetype,status,project,assignee,reporter`,
      { headers: { Accept: 'application/json' } }
    );

    if (!res.ok) {
      const body = await res.text();
      console.error(`[jiraService] Failed to fetch issue ${normalizedKey} (${res.status}): ${body}`);
      return undefined;
    }

    const raw = (await res.json()) as RawJiraIssueResponse;
    const fields = raw.fields ?? {};
    const summary = fields.summary ?? '';
    const descriptionText = extractTextFromAdf(fields.description);
    const labels = Array.isArray(fields.labels) ? fields.labels : [];
    const components = Array.isArray(fields.components)
      ? fields.components
          .map((c) => c.name)
          .filter((n): n is string => typeof n === 'string' && n.length > 0)
      : [];

    const combinedEvaluationText = [
      summary,
      descriptionText,
      labels.length > 0 ? `Labels: ${labels.join(', ')}` : '',
      components.length > 0 ? `Components: ${components.join(', ')}` : '',
    ]
      .filter((part) => part.length > 0)
      .join('\n');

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
      assigneeAccountId: fields.assignee?.accountId,
      assigneeDisplayName: fields.assignee?.displayName,
      reporterAccountId: fields.reporter?.accountId,
      reporterDisplayName: fields.reporter?.displayName,
      combinedEvaluationText,
    };
  } catch (error) {
    console.error(`[jiraService] Error fetching issue ${normalizedKey}:`, error);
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

export async function fetchRecentProjectIssues(
  projectKey: string,
  maxResults = 15
): Promise<Array<{ key: string; summary: string; status: string }>> {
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
        route`/rest/api/3/search/jql?jql=${jql}&maxResults=${boundedMax}&fields=summary,status`,
        { headers: { Accept: 'application/json' } }
      );
    if (!res.ok) {
      console.error(`[jiraService] Project issue search failed (${res.status})`);
      return [];
    }
    const data = (await res.json()) as {
      issues?: Array<{
        key: string;
        fields?: { summary?: string; status?: { name?: string } };
      }>;
    };
    return (data.issues ?? []).map((issue) => ({
      key: issue.key,
      summary: issue.fields?.summary ?? '',
      status: issue.fields?.status?.name ?? 'Unknown',
    }));
  } catch (error) {
    console.error('[jiraService] Error searching project issues:', error);
    return [];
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
