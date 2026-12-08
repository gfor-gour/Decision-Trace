import { governanceErrorMessage } from '../services/governanceAuthorization';
import { registerPolicy } from '../services/policyWorkflow';
import type { RegisterDecisionActionInput, RegisterDecisionActionOutput } from '../types';

export async function handler(payload: RegisterDecisionActionInput): Promise<RegisterDecisionActionOutput> {
  try {
    const { decision, created } = await registerPolicy({
      ...payload,
      requiredControlMode: payload?.requiredControlMode,
      pageId: payload?.confluencePageId,
      issueKey: undefined,
      expectedPageVersion: undefined,
      refresh: false,
      source: 'ROVO_ACTION',
    });
    return {
      success: true,
      decision,
      message: created ? 'Registered an active policy.' : 'This Confluence page already has an active policy.',
    };
  } catch (error) {
    console.error('[action:registerDecision] Registration failed', error);
    return {
      success: false,
      message: governanceErrorMessage(error, 'DecisionTrace could not register the policy.'),
    };
  }
}
