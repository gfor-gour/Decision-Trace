import { InvocationError, InvocationErrorCode } from '@forge/events';
import { JiraReadUnavailable } from '../services/jiraService';
import { scanJiraIssueForDrift } from '../services/scanOrchestrator';

interface JiraIssueTriggerEvent {
  eventType?: string;
  selfGenerated?: boolean;
  atlassianId?: string;
  retryContext?: { retryCount?: number };
  issue?: {
    id?: string;
    key?: string;
  };
}

interface TriggerContext {
  cloudId?: string;
}

function isTransientTriggerError(error: unknown): boolean {
  if (error instanceof JiraReadUnavailable) return true;
  if (!(error instanceof Error)) return false;
  const code = 'code' in error ? String((error as { code?: unknown }).code ?? '') : '';
  const status = 'status' in error ? Number((error as { status?: unknown }).status) : NaN;
  if (status === 429 || (Number.isFinite(status) && status >= 500)) return true;
  const text = `${code} ${error.name} ${error.message}`.toLowerCase();
  return /rate.?limit|throttl|timeout|timed out|econnreset|etimedout|503|502|504|429|temporar|unavailable|changed repeatedly|transaction|conflict|internal/.test(
    text
  );
}

export async function run(
  event: JiraIssueTriggerEvent,
  context: TriggerContext
): Promise<void | InvocationError> {
  if (event.selfGenerated) {
    console.log('[issueDriftTrigger] Skipping self-generated Jira event.');
    return;
  }

  const issueKey = event.issue?.key;
  if (!issueKey) {
    console.error('[issueDriftTrigger] Received trigger event without issue.key');
    return;
  }

  try {
    console.log(
      `[issueDriftTrigger] Evaluating ${issueKey} triggered by ${event.eventType ?? 'unknown'}`
    );

    const scan = await scanJiraIssueForDrift({
      issueKey,
      triggeredBy: 'TRIGGER',
      actorAccountId: event.atlassianId ?? 'system-trigger',
      cloudId: context.cloudId,
      authMode: 'app',
    });

    if (!scan) {
      console.error(`[issueDriftTrigger] Could not fetch or scan issue ${issueKey}`);
      return;
    }

    console.log(
      `[issueDriftTrigger] Evaluated ${issueKey}: status=${scan.status}, conflicts=${scan.matchedDecisions.length}, evaluated=${scan.evaluatedDecisionCount}`
    );
  } catch (error) {
    const retryCount = event.retryContext?.retryCount ?? 0;
    console.error(`[issueDriftTrigger] Scan failed for ${issueKey} (attempt ${retryCount + 1})`, error);
    if (!isTransientTriggerError(error)) {
      console.error(`[issueDriftTrigger] Non-transient error for ${issueKey}; skipping retry.`);
      return;
    }
    if (retryCount >= 4) throw error;

    const retryAfter = error instanceof JiraReadUnavailable ? error.retryAfterSeconds : undefined;
    const backoff = Math.ceil(Math.min(900, Math.max(5 * 2 ** retryCount, retryAfter ?? 0)));
    return new InvocationError({
      retryAfter: backoff,
      retryReason: error instanceof JiraReadUnavailable && error.status === 429
        ? InvocationErrorCode.FUNCTION_UPSTREAM_RATE_LIMITED
        : InvocationErrorCode.FUNCTION_RETRY_REQUEST,
      retryData: { issueKey },
    });
  }
}
