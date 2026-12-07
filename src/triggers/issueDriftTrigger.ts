import { scanJiraIssueForDrift } from '../services/scanOrchestrator';

interface JiraIssueTriggerEvent {
  eventType?: string;
  selfGenerated?: boolean;
  atlassianId?: string;
  issue?: {
    id?: string;
    key?: string;
  };
}

interface TriggerContext {
  cloudId?: string;
}

export async function run(
  event: JiraIssueTriggerEvent,
  context: TriggerContext
): Promise<void> {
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
      `[issueDriftTrigger] Completed scan for ${issueKey}: status=${scan.status}, conflicts=${scan.matchedDecisions.length}, evaluated=${scan.evaluatedDecisionCount}`
    );
  } catch (error) {
    console.error(`[issueDriftTrigger] Unexpected error scanning ${issueKey}:`, error);
  }
}
