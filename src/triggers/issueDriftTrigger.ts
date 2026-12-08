import { InvocationError, InvocationErrorCode } from '@forge/events';
import { JiraReadUnavailable } from '../services/jiraService';
import { scanJiraIssueForDrift } from '../services/scanOrchestrator';

export interface JiraIssueTriggerEvent {
  eventType?: string;
  selfGenerated?: boolean;
  atlassianId?: string;
  retryContext?: { retryCount?: number };
  issue?: {
    id?: string;
    key?: string;
  };
  changelog?: {
    items?: Array<{
      field?: string;
      fieldId?: string;
    }>;
  };
}

interface TriggerContext {
  cloudId?: string;
}

const EVALUATED_ISSUE_FIELDS = new Set([
  'summary',
  'description',
  'label',
  'labels',
  'component',
  'components',
]);

export function shouldScanTriggerEvent(
  event: JiraIssueTriggerEvent
): { scan: boolean; reason?: string } {
  if (event.selfGenerated) {
    return { scan: false, reason: 'self-generated' };
  }

  if (!event.issue?.key?.trim()) {
    return { scan: false, reason: 'missing-issue-key' };
  }

  if (
    event.eventType === 'avi:jira:updated:issue' &&
    Array.isArray(event.changelog?.items) &&
    event.changelog.items.length > 0
  ) {
    const allItemsIdentifyNonEvaluatedFields = event.changelog.items.every((item) => {
      const field = (item.field ?? '').trim().toLowerCase();
      const fieldId = (item.fieldId ?? '').trim().toLowerCase();
      if (!field && !fieldId) return false;
      return !EVALUATED_ISSUE_FIELDS.has(field) && !EVALUATED_ISSUE_FIELDS.has(fieldId);
    });
    if (allItemsIdentifyNonEvaluatedFields) {
      return { scan: false, reason: 'non-evaluated-fields-only' };
    }
  }

  return { scan: true };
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
  const decision = shouldScanTriggerEvent(event);
  if (!decision.scan) {
    if (decision.reason === 'missing-issue-key') {
      console.error('[issueDriftTrigger] Received trigger event without issue.key');
    } else if (decision.reason === 'self-generated') {
      console.log('[issueDriftTrigger] Skipping self-generated Jira event.');
    } else {
      console.log(
        `[issueDriftTrigger] Skipping ${event.issue?.key ?? 'unknown'} (${decision.reason ?? 'filtered'}).`
      );
    }
    return;
  }

  const issueKey = event.issue!.key!;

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
