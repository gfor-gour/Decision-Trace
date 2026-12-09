import Resolver from '@forge/resolver';
import { listRecentConfluencePages, type ConfluencePageSummary } from '../services/confluenceService';
import {
  evaluateTextAgainstDecisions,
  isEvaluableDecision,
  recomputeScanStatus,
  sanitizeDraftForEvaluation,
} from '../services/decisionEngine';
import { reviewExceptionForIssue, withdrawExceptionForIssue } from '../services/exceptionWorkflow';
import {
  canManagePolicies,
  canReviewException,
  canViewDecision,
  canWithdrawException,
  GovernanceError,
  governanceErrorMessage,
  listVisibleDecisionsWithCoverage,
  requireJiraUser,
  requirePolicyAdministrator,
  requireProjectVisibility,
} from '../services/governanceAuthorization';
import { fetchJiraIssue, fetchRecentProjectIssues, JiraReadUnavailable } from '../services/jiraService';
import { buildConfluencePolicyImpact } from '../services/policyImpactService';
import { fetchPolicyPreview, registerPolicy } from '../services/policyWorkflow';
import { scanProjectIssuesBatch } from '../services/scanOrchestrator';
import { archiveStarterPolicies, loadStarterPolicies } from '../services/starterPolicies';
import {
  emptyTeamworkGraphContext,
  enrichPolicyFindings,
  fetchGovernanceGraphOverview,
} from '../services/teamworkGraphService';
import {
  compactScanForStorage,
  getCurrentExceptions,
  getDecision,
  getRegistryVersion,
  isValidConfluencePageId,
  isValidEntityId,
  isValidIssueKey,
  isValidProjectKey,
  listAuditEvents,
  listAuditEventsForIssue,
  listExceptionsForIssue,
  listScanResultsForIssues,
  sanitizeBoundedText,
  supersedeDecision,
} from '../storage/decisionStore';
import type {
  AuditEvent,
  DecisionRecord,
  ExceptionRecord,
  MatchedDecision,
  ScanFreshness,
  ScanResult,
  ScanStatus,
  TeamworkGraphSummary,
} from '../types';

interface ResolverContext {
  cloudId?: string;
  installContext?: string;
  extension?: { project?: { key?: string } };
}

export interface McpStatusSummary {
  readOnly: boolean;
  tools: string[];
}

export interface DashboardResponse {
  ok: boolean;
  projectKey: string;
  decisions: DecisionRecord[];
  scans: ScanResult[];
  exceptions: ExceptionRecord[];
  auditEvents: AuditEvent[];
  confluencePages: ConfluencePageSummary[];
  graphContext: TeamworkGraphSummary;
  viewerAccountId?: string;
  canManagePolicies?: boolean;
  canResolveExceptionIds?: string[];
  withdrawableExceptionIds?: string[];
  coverageNote?: string;
  staleScanCount?: number;
  mcpStatus: McpStatusSummary;
  error?: string;
}

export interface SimulationResponse {
  ok: boolean;
  status?: ScanStatus;
  evaluatedDecisionCount?: number;
  matchedDecisions?: MatchedDecision[];
  graphContext?: TeamworkGraphSummary;
  coverageNote?: string;
  error?: string;
}

const resolver = new Resolver();
const PROJECT_DASHBOARD_ISSUE_LIMIT = 12;
const MCP_STATUS: McpStatusSummary = {
  readOnly: true,
  tools: ['check-decision-conflicts', 'list-active-decisions'],
};

function getProjectKey(context: ResolverContext): string {
  const projectKey = context.extension?.project?.key;
  if (!isValidProjectKey(projectKey)) throw new GovernanceError('Open DecisionTrace from a Jira project.');
  return projectKey.trim().toUpperCase();
}

resolver.define('getDashboardData', async (req): Promise<DashboardResponse> => {
  const ctx = req.context as ResolverContext;
  const payload = (req.payload ?? {}) as { spaceKey?: string };
  const fallbackGraph = emptyTeamworkGraphContext('Import a Confluence RFC policy to resolve live governance accountability.');
  const empty: DashboardResponse = {
    ok: false,
    projectKey: '',
    decisions: [],
    scans: [],
    exceptions: [],
    auditEvents: [],
    confluencePages: [],
    graphContext: fallbackGraph,
    mcpStatus: MCP_STATUS,
  };

  try {
    const projectKey = getProjectKey(ctx);
    await requireProjectVisibility(projectKey);
    const registryVersion = await getRegistryVersion();
    const [currentUser, administrator, decisionVisibility, visibleIssues, confluencePages, registryAudit] = await Promise.all([
      requireJiraUser(),
      canManagePolicies(),
      listVisibleDecisionsWithCoverage(true),
      fetchRecentProjectIssues(projectKey, PROJECT_DASHBOARD_ISSUE_LIMIT),
      listRecentConfluencePages(20, sanitizeBoundedText(payload.spaceKey, 100) || undefined),
      listAuditEvents(40),
    ]);
    const { decisions, coverageNote } = decisionVisibility;

    const visibleDecisions = new Map(decisions.map((decision) => [decision.id, decision]));
    const visibleActiveDecisions = decisions.filter((decision) => decision.status === 'ACTIVE');
    const visibleByKey = new Map(visibleIssues.map((issue) => [issue.key, issue]));
    const issueKeys = [...visibleByKey.keys()];

    // Run batched scan lookup, per-issue exception/audit reads, and live Teamwork Graph overview concurrently.
    const [cachedScans, exceptionLists, issueAuditLists, graphContext] = await Promise.all([
      listScanResultsForIssues(issueKeys),
      Promise.all(issueKeys.map((key) => listExceptionsForIssue(key))),
      Promise.all(issueKeys.map((key) => listAuditEventsForIssue(key, 12))),
      fetchGovernanceGraphOverview(visibleActiveDecisions, ctx.cloudId, ctx.installContext),
    ]);

    const activeCount = decisions.filter(isEvaluableDecision).length;
    const candidateEntries: Array<{
      scan: ScanResult;
      completeRefs: Array<{ decisionId: string; decisionRevision?: string }>;
    }> = [];
    for (const scan of cachedScans) {
      const issue = visibleByKey.get(scan.issueKey);
      const completeRefs =
        scan.allMatchedDecisionRefs ??
        (!scan.findingsTruncated
          ? scan.matchedDecisions.map((match) => ({
              decisionId: match.decisionId,
              decisionRevision: match.decisionRevision,
            }))
          : undefined);
      if (
        issue &&
        scan.issueId === issue.id &&
        completeRefs &&
        completeRefs.every((ref) => visibleDecisions.has(ref.decisionId))
      ) {
        candidateEntries.push({ scan, completeRefs });
      }
    }

    const currentExceptionsByScan = await Promise.all(
      candidateEntries.map(({ scan, completeRefs }) =>
        getCurrentExceptions(scan.issueKey, scan.reviewFingerprint, completeRefs as MatchedDecision[])
      )
    );

    const exceptionsById = new Map<string, ExceptionRecord>();
    for (const exception of exceptionLists.flat()) {
      if (visibleDecisions.has(exception.decisionId)) {
        exceptionsById.set(exception.id, exception);
      }
    }
    for (const currentList of currentExceptionsByScan) {
      for (const exception of currentList) {
        if (visibleDecisions.has(exception.decisionId)) {
          exceptionsById.set(exception.id, exception);
        }
      }
    }

    const exceptions = [...exceptionsById.values()]
      .sort((left, right) => right.createdAt.localeCompare(left.createdAt));
    const exceptionsByIssue = new Map<string, ExceptionRecord[]>();
    for (const exception of exceptions) {
      const list = exceptionsByIssue.get(exception.issueKey) ?? [];
      list.push(exception);
      exceptionsByIssue.set(exception.issueKey, list);
    }

    // Recompute CURRENT scan status from direct current-exception lookups while preserving stale scans explicitly.
    const scans = candidateEntries.map(({ scan, completeRefs }, index): ScanResult => {
      const issue = visibleByKey.get(scan.issueKey)!;
      const issueExceptions = exceptionsByIssue.get(scan.issueKey) ?? [];
      const currentExceptionsForScan = currentExceptionsByScan[index] ?? [];
      const { staleReason: _previousStaleReason, ...scanBase } = scan;

      let freshness: ScanFreshness = 'CURRENT';
      let staleReason: string | undefined;
      if (scan.reviewFingerprint !== issue.reviewFingerprint) {
        freshness = 'STALE_ISSUE';
        staleReason = 'Issue content changed since last check — recheck needed.';
      } else if (scan.registryVersion !== registryVersion || scan.evaluatedDecisionCount !== activeCount) {
        freshness = 'STALE_POLICY';
        staleReason = 'Active policies changed since last check — recheck needed.';
      }

      if (freshness === 'CURRENT') {
        const status = scan.status === 'UNSCANNED'
          ? { status: scan.status, exceptionState: scan.exceptionState, activeExceptionIds: [] }
          : recomputeScanStatus(completeRefs as MatchedDecision[], currentExceptionsForScan, {
            issueKey: scan.issueKey,
            reviewFingerprint: scan.reviewFingerprint,
            evaluatedDecisionCount: scan.evaluatedDecisionCount,
          });
        return {
          ...scanBase,
          ...status,
          freshness,
          graphContext,
          exceptions: issueExceptions,
        };
      }

      return {
        ...scanBase,
        freshness,
        staleReason,
        graphContext,
        exceptions: issueExceptions,
      };
    });

    const staleScanCount = scans.filter(
      (scan) => scan.freshness === 'STALE_POLICY' || scan.freshness === 'STALE_ISSUE'
    ).length;

    const nowMs = Date.now();
    const canResolveExceptionIds = exceptions.filter((exception) => {
      const issue = visibleByKey.get(exception.issueKey);
      const decision = visibleDecisions.get(exception.decisionId);
      return Boolean(
        issue &&
        decision &&
        canReviewException(exception, decision, currentUser.accountId, administrator) &&
        exception.decisionRevision === decision.updatedAt &&
        exception.reviewFingerprint === issue.reviewFingerprint &&
        exception.expiresAt &&
        Date.parse(exception.expiresAt) > nowMs
      );
    }).map((exception) => exception.id);

    const withdrawableExceptionIds = exceptions.filter((exception) => {
      const issue = visibleByKey.get(exception.issueKey);
      const decision = visibleDecisions.get(exception.decisionId);
      return Boolean(
        issue &&
        decision &&
        canWithdrawException(exception, decision, currentUser.accountId) &&
        exception.decisionRevision === decision.updatedAt &&
        exception.reviewFingerprint === issue.reviewFingerprint &&
        exception.expiresAt &&
        Date.parse(exception.expiresAt) > nowMs
      );
    }).map((exception) => exception.id);

    const auditEvents = [...registryAudit.filter((event) => !event.issueKey), ...issueAuditLists.flat()]
      .filter((event) => event.decisionId && visibleDecisions.has(event.decisionId))
      .sort((left, right) => right.timestamp.localeCompare(left.timestamp))
      .slice(0, 40);

    if (await getRegistryVersion() !== registryVersion) {
      throw new GovernanceError('The policy registry changed. Reload DecisionTrace to see current results.');
    }

    return {
      ok: true,
      projectKey,
      decisions,
      scans,
      exceptions,
      auditEvents,
      confluencePages,
      graphContext,
      viewerAccountId: currentUser.accountId,
      canManagePolicies: administrator,
      canResolveExceptionIds,
      withdrawableExceptionIds,
      ...(coverageNote ? { coverageNote } : {}),
      staleScanCount,
      mcpStatus: MCP_STATUS,
    };
  } catch (error) {
    console.error('[projectPageResolver] getDashboardData failed', error);
    if (error instanceof JiraReadUnavailable) {
      return {
        ...empty,
        error: 'UNAVAILABLE: Jira project issues are temporarily unavailable. Please retry in a moment.',
      };
    }
    return { ...empty, error: governanceErrorMessage(error, 'DecisionTrace could not load this project dashboard.') };
  }
});

resolver.define('createDecisionManual', async (req) => {
  const payload = (req.payload ?? {}) as {
    title?: string;
    constraintSummary?: string;
    keywords?: string;
    forbiddenTerms?: string;
    requiredTerms?: string;
    requiredControlMode?: string;
    domain?: string;
    severity?: string;
    confluenceUrl?: string;
  };

  try {
    await requireProjectVisibility(getProjectKey(req.context as ResolverContext));
    const { decision } = await registerPolicy({
      ...payload,
      requiredControlMode: payload.requiredControlMode,
      pageId: undefined,
      expectedPageVersion: undefined,
      refresh: false,
      issueKey: undefined,
      source: 'DASHBOARD_MANUAL',
    });
    return { ok: true, decision };
  } catch (error) {
    console.error('[projectPageResolver] createDecisionManual failed', error);
    return { ok: false, error: governanceErrorMessage(error, 'Failed to create the policy.') };
  }
});

resolver.define('loadStarterPolicies', async (req) => {
  try {
    await requireProjectVisibility(getProjectKey(req.context as ResolverContext));
    const result = await loadStarterPolicies();
    const policyWord = result.createdCount === 1 ? 'policy' : 'policies';
    const message = result.alreadyLoaded
      ? 'All starter policies are already active in your registry.'
      : result.skippedCount > 0
        ? `Loaded ${result.createdCount} starter ${policyWord} (${result.skippedCount} already active).`
        : `Loaded ${result.createdCount} starter ${policyWord} into your registry.`;
    return {
      ok: true,
      createdCount: result.createdCount,
      skippedCount: result.skippedCount,
      alreadyLoaded: result.alreadyLoaded,
      decisions: result.created,
      message,
    };
  } catch (error) {
    console.error('[projectPageResolver] loadStarterPolicies failed', error);
    return { ok: false, error: governanceErrorMessage(error, 'Failed to load starter policies.') };
  }
});

resolver.define('archiveStarterPolicies', async (req) => {
  try {
    await requireProjectVisibility(getProjectKey(req.context as ResolverContext));
    const result = await archiveStarterPolicies();
    return {
      ok: true,
      archivedCount: result.archivedCount,
      alreadyEmpty: result.alreadyEmpty,
      message: result.alreadyEmpty
        ? 'No active starter policies were found to archive.'
        : `Archived ${result.archivedCount} starter ${result.archivedCount === 1 ? 'policy' : 'policies'}.`,
    };
  } catch (error) {
    console.error('[projectPageResolver] archiveStarterPolicies failed', error);
    return { ok: false, error: governanceErrorMessage(error, 'Failed to archive starter policies.') };
  }
});

resolver.define('previewConfluenceDecision', async (req) => {
  const { pageId } = (req.payload ?? {}) as { pageId?: string };
  if (!isValidConfluencePageId(pageId)) return { ok: false, error: 'Select a valid Confluence page.' };

  try {
    const projectKey = getProjectKey(req.context as ResolverContext);
    await Promise.all([
      requireProjectVisibility(projectKey),
      requirePolicyAdministrator(),
    ]);
    const { preview, existing } = await fetchPolicyPreview(pageId.trim());
    const { impact, unavailable, skippedReason } = await buildConfluencePolicyImpact({
      projectKey,
      preview,
      existingDecision: existing,
      maxIssues: PROJECT_DASHBOARD_ISSUE_LIMIT,
    });
    return {
      ok: true,
      preview,
      impact,
      impactUnavailable: unavailable,
      impactSkippedReason: skippedReason,
    };
  } catch (error) {
    console.error('[projectPageResolver] previewConfluenceDecision failed', error);
    return { ok: false, error: governanceErrorMessage(error, 'Failed to preview the Confluence policy.') };
  }
});

resolver.define('importConfluenceDecision', async (req) => {
  const {
    pageId,
    expectedPageVersion,
    expectedExistingDecisionId,
    expectedExistingDecisionRevision,
    refresh,
  } = (req.payload ?? {}) as {
    pageId?: string;
    expectedPageVersion?: number;
    expectedExistingDecisionId?: string | null;
    expectedExistingDecisionRevision?: string;
    refresh?: boolean;
  };
  if (!isValidConfluencePageId(pageId)) return { ok: false, error: 'Select a valid Confluence page.' };
  if (!expectedPageVersion || !Number.isSafeInteger(expectedPageVersion) || expectedPageVersion < 1) {
    return { ok: false, error: 'Preview this Confluence page before activating its policy.' };
  }

  const normalizedExpectedExistingDecisionId =
    expectedExistingDecisionId === null
      ? null
      : typeof expectedExistingDecisionId === 'string'
        ? sanitizeBoundedText(expectedExistingDecisionId, 80)
        : undefined;
  const normalizedExpectedExistingDecisionRevision =
    typeof expectedExistingDecisionRevision === 'string'
      ? sanitizeBoundedText(expectedExistingDecisionRevision, 80)
      : undefined;

  try {
    await requireProjectVisibility(getProjectKey(req.context as ResolverContext));
    const outcome = await registerPolicy({
      pageId,
      expectedPageVersion,
      expectedExistingDecisionId: normalizedExpectedExistingDecisionId,
      expectedExistingDecisionRevision: normalizedExpectedExistingDecisionRevision,
      refresh: refresh === true,
      source: 'CONFLUENCE_IMPORT',
    });
    return { ok: true, decision: outcome.decision, created: outcome.created };
  } catch (error) {
    console.error('[projectPageResolver] importConfluenceDecision failed', error);
    return { ok: false, error: governanceErrorMessage(error, 'Failed to import the Confluence policy.') };
  }
});

resolver.define('supersedeDecision', async (req) => {
  const { decisionId, reason } = (req.payload ?? {}) as { decisionId?: string; reason?: string };
  if (!isValidEntityId(decisionId)) return { ok: false, error: 'Select a valid policy.' };

  try {
    const [actor, existing] = await Promise.all([
      requirePolicyAdministrator(),
      getDecision(decisionId),
      requireProjectVisibility(getProjectKey(req.context as ResolverContext)),
    ]);
    if (!existing || !(await canViewDecision(existing))) {
      return { ok: false, error: 'DecisionTrace could not find a policy you can view.' };
    }
    const decision = await supersedeDecision(existing, {
      actorAccountId: actor.accountId,
      actorDisplayName: actor.displayName,
      justification: sanitizeBoundedText(reason, 1000) || 'Policy superseded from the DecisionTrace registry.',
    });
    return { ok: true, decision };
  } catch (error) {
    console.error('[projectPageResolver] supersedeDecision failed', error);
    return { ok: false, error: governanceErrorMessage(error, 'Failed to supersede the policy.') };
  }
});

resolver.define('resolveExceptionFromDashboard', async (req) => {
  const { issueKey, exceptionId, resolution } = (req.payload ?? {}) as {
    issueKey?: string;
    exceptionId?: string;
    resolution?: string;
  };
  if (!isValidIssueKey(issueKey) || !isValidEntityId(exceptionId) ||
    (resolution !== 'APPROVED' && resolution !== 'REJECTED')) {
    return { ok: false, error: 'Select a valid exception and review outcome.' };
  }

  try {
    const projectKey = getProjectKey(req.context as ResolverContext);
    const outcome = await reviewExceptionForIssue({ issueKey: issueKey.trim().toUpperCase(), projectKey, exceptionId, resolution });
    return { ok: true, ...outcome };
  } catch (error) {
    console.error('[projectPageResolver] resolveExceptionFromDashboard failed', error);
    return { ok: false, error: governanceErrorMessage(error, 'Failed to resolve the exception.') };
  }
});

resolver.define('withdrawException', async (req) => {
  const { issueKey, exceptionId } = (req.payload ?? {}) as {
    issueKey?: string;
    exceptionId?: string;
  };
  if (!isValidIssueKey(issueKey) || !isValidEntityId(exceptionId)) {
    return { ok: false, error: 'Select a valid pending exception to withdraw.' };
  }

  try {
    const projectKey = getProjectKey(req.context as ResolverContext);
    const outcome = await withdrawExceptionForIssue({
      issueKey: issueKey.trim().toUpperCase(),
      projectKey,
      exceptionId,
    });
    return { ok: true, ...outcome, message: 'Exception request withdrawn.' };
  } catch (error) {
    console.error('[projectPageResolver] withdrawException failed', error);
    return { ok: false, error: governanceErrorMessage(error, 'Failed to withdraw the exception.') };
  }
});

resolver.define('scanProjectIssues', async (req) => {
  const ctx = req.context as ResolverContext;
  const payload = (req.payload ?? {}) as { issueKeys?: unknown };
  const requestedIssueKeys = Array.isArray(payload.issueKeys)
    ? [...new Set(
        payload.issueKeys
          .filter((key): key is string => typeof key === 'string')
          .map((key) => key.trim().toUpperCase())
          .filter((key) => isValidIssueKey(key))
      )].slice(0, PROJECT_DASHBOARD_ISSUE_LIMIT)
    : [];

  try {
    const projectKey = getProjectKey(ctx);
    await requireProjectVisibility(projectKey);
    const currentUser = await requireJiraUser();

    let issues;
    let attemptedCount: number;
    if (requestedIssueKeys.length > 0) {
      const fetched = await Promise.all(
        requestedIssueKeys.map((key) => fetchJiraIssue(key, 'user'))
      );
      issues = fetched.filter(
        (issue): issue is NonNullable<typeof issue> =>
          Boolean(issue && issue.projectKey.toUpperCase() === projectKey)
      );
      attemptedCount = requestedIssueKeys.length;
    } else {
      issues = await fetchRecentProjectIssues(projectKey, PROJECT_DASHBOARD_ISSUE_LIMIT);
      attemptedCount = issues.length;
    }

    const results =
      issues.length > 0
        ? await scanProjectIssuesBatch({
            issueKeys: issues,
            actorAccountId: currentUser.accountId,
            actorDisplayName: currentUser.displayName,
            cloudId: ctx.cloudId,
            installContext: ctx.installContext,
          })
        : [];

    const compactedScans = results.map((scan): ScanResult => {
      const activeIds = new Set(scan.activeExceptionIds);
      const boundedExceptions = [
        ...scan.exceptions.filter((exception) => activeIds.has(exception.id)),
        ...scan.exceptions.filter((exception) => !activeIds.has(exception.id)),
      ].slice(0, 10);
      const compacted = compactScanForStorage(scan, 100_000);
      return {
        ...compacted,
        freshness: 'CURRENT',
        ...(scan.coverageNote ? { coverageNote: scan.coverageNote } : {}),
        exceptions: boundedExceptions,
      };
    });

    return {
      ok: true,
      attemptedCount,
      failedCount: Math.max(0, attemptedCount - compactedScans.length),
      scannedCount: compactedScans.length,
      conflictCount: compactedScans.filter((result) => result.status === 'CONFLICT').length,
      scans: compactedScans,
    };
  } catch (error) {
    console.error('[projectPageResolver] scanProjectIssues failed', error);
    if (error instanceof JiraReadUnavailable) {
      return { ok: false, error: 'UNAVAILABLE: Jira project issues are temporarily unavailable. Please retry in a moment.' };
    }
    return { ok: false, error: governanceErrorMessage(error, 'Failed to check the project issues.') };
  }
});

resolver.define('simulatePrePrDriftCheck', async (req): Promise<SimulationResponse> => {
  const ctx = req.context as ResolverContext;
  const { specText: rawSpec } = (req.payload ?? {}) as { specText?: string };
  const specText = sanitizeBoundedText(rawSpec, 50_000);
  if (specText.length < 10 || (typeof rawSpec === 'string' && rawSpec.trim().length > 50_000)) {
    return { ok: false, error: 'Enter draft text between 10 and 50,000 characters.' };
  }

  try {
    await Promise.all([requireJiraUser(), requireProjectVisibility(getProjectKey(ctx))]);
    const { decisions, coverageNote } = await listVisibleDecisionsWithCoverage();
    const evaluation = evaluateTextAgainstDecisions({
      targetLabel: 'Pre-PR Drift Simulator',
      text: sanitizeDraftForEvaluation(specText),
      decisions,
    });
    const findings = await enrichPolicyFindings(evaluation.matchedDecisions, ctx);

    return {
      ok: true,
      status: evaluation.status,
      evaluatedDecisionCount: evaluation.evaluatedDecisionCount,
      ...(coverageNote ? { coverageNote } : {}),
      ...findings,
    };
  } catch (error) {
    console.error('[projectPageResolver] simulatePrePrDriftCheck failed', error);
    return { ok: false, error: governanceErrorMessage(error, 'DecisionTrace could not check the proposal.') };
  }
});

export const handler = resolver.getDefinitions();
