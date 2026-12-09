import {
  findDecisionByConfluencePageId,
  findIndexedDecisionByConfluencePageId,
  getCurrentExceptions,
  getRegistryVersion,
  isValidConfluencePageId,
  listScanResultsForIssues,
} from '../storage/decisionStore';
import type {
  BylineDynamicProperties,
  BylineJiraIssueItem,
  BylinePolicySummary,
  BylineRevisionImpactSummary,
  ConfluenceBylineDetailsResponse,
  DecisionRecord,
  ExceptionRecord,
  ScanFreshness,
} from '../types';
import {
  fetchConfluencePageMetadata,
  fetchConfluencePageWithStatus,
} from './confluenceService';
import {
  evaluateTextAgainstDecisions,
  isEvaluableDecision,
  recomputeScanStatus,
} from './decisionEngine';
import {
  fetchRecentVisibleIssues,
  JiraReadUnavailable,
  type ProjectIssueSnapshot,
} from './jiraService';
import { evaluatePolicyImpact } from './policyImpactService';
import { applyPolicyFields } from './policyWorkflow';
import { parseConfluenceRfcToDecision, stripHtmlToText } from './rfcParser';
import {
  emptyTeamworkGraphContext,
  fetchGovernanceGraphOverview,
} from './teamworkGraphService';

const DEFAULT_BYLINE_TITLE = 'DecisionTrace';
const NEUTRAL_BYLINE_PROPERTIES: BylineDynamicProperties = {
  title: DEFAULT_BYLINE_TITLE,
  tooltip: 'View DecisionTrace policy status for this Confluence page',
};

const STRUCTURED_RFC_LABEL_RE =
  /(?:^|\n)\s*(?:domain|severity|decision|constraint|keywords|forbidden\s+terms|required\s+(?:guardrails|controls))\s*:/i;

const MAX_BYLINE_ISSUES = 5;
const MAX_REASON_LENGTH = 220;

function truncateReason(raw?: string): string | undefined {
  if (!raw) return undefined;
  const normalized = raw.replace(/\s+/g, ' ').trim();
  if (!normalized) return undefined;
  if (normalized.length <= MAX_REASON_LENGTH) return normalized;
  return `${normalized.slice(0, MAX_REASON_LENGTH - 1).trimEnd()}…`;
}

function buildEmptyBylineResponse(
  state: ConfluenceBylineDetailsResponse['state'],
  graphNote?: string
): ConfluenceBylineDetailsResponse {
  return {
    ok: state !== 'UNAVAILABLE',
    state,
    evaluatedJiraIssueCount: 0,
    conflictingIssueCount: 0,
    pendingExceptionCount: 0,
    approvedExceptionCount: 0,
    staleIssueCount: 0,
    impactedIssues: [],
    graphContext: emptyTeamworkGraphContext(graphNote),
  };
}

function pickPrimaryProjectKey(issues: ProjectIssueSnapshot[]): string | undefined {
  const counts = new Map<string, number>();
  for (const issue of issues) {
    const key = issue.projectKey.trim().toUpperCase();
    if (!key) continue;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  let bestKey: string | undefined;
  let bestCount = 0;
  for (const [key, count] of counts.entries()) {
    if (count > bestCount) {
      bestKey = key;
      bestCount = count;
    }
  }
  return bestKey;
}

function impactedIssueSortRank(item: BylineJiraIssueItem): number {
  if (item.status === 'CONFLICT') return 0;
  if (item.status === 'EXCEPTION' && item.exceptionState === 'PENDING') return 1;
  if (item.status === 'EXCEPTION' && item.exceptionState === 'APPROVED') return 2;
  return 3;
}

export async function resolveBylineDynamicProperties(
  pageId?: string,
  contentType?: string
): Promise<BylineDynamicProperties> {
  // Strict O(1) fast path: reject non-pages or invalid page IDs with zero KVS/HTTP calls.
  if ((contentType && contentType !== 'page') || !isValidConfluencePageId(pageId)) {
    return NEUTRAL_BYLINE_PROPERTIES;
  }

  const cleanPageId = pageId.trim();

  // Single O(1) indexed KVS point read: untracked pages return immediately with 0 HTTP calls and no registry scan.
  const decision = await findIndexedDecisionByConfluencePageId(cleanPageId);
  if (!decision || decision.status !== 'ACTIVE') {
    return NEUTRAL_BYLINE_PROPERTIES;
  }

  // Tracked page: verify viewer access & live version via asUser().
  // Untracked, RESTRICTED (403/404), and UNAVAILABLE all return identical neutral properties to prevent existence oracles.
  const lookup = await fetchConfluencePageMetadata(cleanPageId);
  if (lookup.status !== 'OK') {
    return NEUTRAL_BYLINE_PROPERTIES;
  }

  const { page } = lookup;
  if (
    page.versionNumber !== undefined &&
    decision.confluencePageVersion !== undefined &&
    page.versionNumber > decision.confluencePageVersion
  ) {
    return {
      title: `DecisionTrace · Sync v${decision.confluencePageVersion}→v${page.versionNumber}`,
      tooltip: `Confluence page updated to v${page.versionNumber} (active policy is v${decision.confluencePageVersion}). Click to preview Jira impact.`,
    };
  }

  return {
    title:
      decision.confluencePageVersion !== undefined
        ? `DecisionTrace · Active v${decision.confluencePageVersion}`
        : 'DecisionTrace · Active',
    tooltip: `Active ${decision.severity} policy in DecisionTrace. Click to view Jira drift status and accountability.`,
  };
}

export async function getConfluenceBylineDetails(input: {
  pageId?: string;
  contentType?: string;
  cloudId?: string;
  installContext?: string;
}): Promise<ConfluenceBylineDetailsResponse> {
  if ((input.contentType && input.contentType !== 'page') || !isValidConfluencePageId(input.pageId)) {
    return buildEmptyBylineResponse(
      'UNTRACKED',
      'DecisionTrace policy tracking applies to Confluence pages.'
    );
  }

  const cleanPageId = input.pageId.trim();
  const pageLookup = await fetchConfluencePageWithStatus(cleanPageId);

  if (pageLookup.status === 'RESTRICTED') {
    return buildEmptyBylineResponse('UNTRACKED');
  }

  if (pageLookup.status === 'UNAVAILABLE') {
    return {
      ...buildEmptyBylineResponse(
        'UNAVAILABLE',
        'Confluence page access could not be verified.'
      ),
      ok: false,
      state: 'UNAVAILABLE',
      pageId: cleanPageId,
      error: 'Confluence page access could not be verified. Check your connection and retry.',
    };
  }

  const { page } = pageLookup;
  const decision = await findDecisionByConfluencePageId(page.id);

  if (!decision || decision.status !== 'ACTIVE') {
    const parsed = parseConfluenceRfcToDecision(page.title, page.storageHtml);
    const plainText = stripHtmlToText(page.storageHtml);
    const hasExtractedControls =
      parsed.forbiddenTerms.length > 0 ||
      parsed.requiredTerms.length > 0 ||
      (parsed.requiredControlGroups?.length ?? 0) > 0;
    const hasRfcStructure =
      (!page.status || page.status === 'current') &&
      !parsed.requiredControlsExceededLimit &&
      hasExtractedControls &&
      STRUCTURED_RFC_LABEL_RE.test(plainText);

    return {
      ...buildEmptyBylineResponse(
        'UNTRACKED',
        'Register this Confluence page as a DecisionTrace policy to monitor Jira drift and ownership.'
      ),
      ok: true,
      state: 'UNTRACKED',
      pageId: page.id,
      pageTitle: page.title,
      hasRfcStructure,
    };
  }

  const needsSync = Boolean(
    page.versionNumber !== undefined &&
      decision.confluencePageVersion !== undefined &&
      page.versionNumber > decision.confluencePageVersion
  );

  let jiraAccessUnavailable = false;
  const [visibleIssues, graphContext, registryVersion] = await Promise.all([
    fetchRecentVisibleIssues(15).catch((error: unknown) => {
      if (!(error instanceof JiraReadUnavailable)) {
        console.warn('[confluenceBylineService] Unexpected Jira visibility error:', error);
      }
      jiraAccessUnavailable = true;
      return [] as ProjectIssueSnapshot[];
    }),
    fetchGovernanceGraphOverview([decision], input.cloudId, input.installContext),
    getRegistryVersion(),
  ]);

  const primaryProjectKey = pickPrimaryProjectKey(visibleIssues);
  const cachedScans =
    visibleIssues.length > 0
      ? await listScanResultsForIssues(visibleIssues.map((issue) => issue.key))
      : [];
  const cachedScansByKey = new Map(
    cachedScans.map((scan) => [scan.issueKey.trim().toUpperCase(), scan])
  );

  const issueEvaluations = visibleIssues.map((issue) => ({
    issue,
    evaluation: evaluateTextAgainstDecisions({
      targetLabel: issue.key,
      text: issue.combinedEvaluationText,
      decisions: [decision],
      issueKey: issue.key,
      reviewFingerprint: issue.reviewFingerprint,
    }),
  }));

  const currentExceptionsByIssue = new Map<string, ExceptionRecord[]>();
  const matchedEvaluations = issueEvaluations.filter(
    ({ evaluation }) => evaluation.matchedDecisions.length > 0
  );
  if (matchedEvaluations.length > 0) {
    const loadedExceptions = await Promise.all(
      matchedEvaluations.map(async ({ issue, evaluation }) => ({
        issueKey: issue.key,
        exceptions: await getCurrentExceptions(
          issue.key,
          issue.reviewFingerprint,
          evaluation.matchedDecisions
        ),
      }))
    );
    for (const { issueKey, exceptions } of loadedExceptions) {
      currentExceptionsByIssue.set(issueKey, exceptions);
    }
  }

  let conflictingIssueCount = 0;
  let pendingExceptionCount = 0;
  let approvedExceptionCount = 0;
  let staleIssueCount = 0;
  const impactedCandidates: BylineJiraIssueItem[] = [];

  for (const { issue, evaluation } of issueEvaluations) {
    if (evaluation.matchedDecisions.length === 0) continue;

    const exceptions = currentExceptionsByIssue.get(issue.key) ?? [];
    const recomputed = recomputeScanStatus(evaluation.matchedDecisions, exceptions, {
      issueKey: issue.key,
      reviewFingerprint: issue.reviewFingerprint,
      evaluatedDecisionCount: evaluation.evaluatedDecisionCount,
    });

    const cachedScan = cachedScansByKey.get(issue.key.trim().toUpperCase());
    let freshness: ScanFreshness = 'UNSCANNED';
    if (
      cachedScan &&
      cachedScan.status !== 'UNSCANNED' &&
      (!cachedScan.issueId || cachedScan.issueId === issue.id)
    ) {
      if (cachedScan.reviewFingerprint !== issue.reviewFingerprint) {
        freshness = 'STALE_ISSUE';
      } else if (cachedScan.registryVersion !== registryVersion) {
        freshness = 'STALE_POLICY';
      } else {
        freshness = 'CURRENT';
      }
    }
    if (freshness === 'STALE_ISSUE' || freshness === 'STALE_POLICY') {
      staleIssueCount += 1;
    }

    if (recomputed.status === 'CONFLICT') {
      conflictingIssueCount += 1;
    } else if (recomputed.status === 'EXCEPTION') {
      if (recomputed.exceptionState === 'APPROVED') {
        approvedExceptionCount += 1;
      } else if (recomputed.exceptionState === 'PENDING') {
        pendingExceptionCount += 1;
      }
    }

    const primaryMatch = evaluation.matchedDecisions[0];
    const reason = primaryMatch ? truncateReason(primaryMatch.reason) : undefined;
    impactedCandidates.push({
      issueKey: issue.key,
      issueSummary: issue.summary,
      projectKey: issue.projectKey,
      status: recomputed.status,
      exceptionState: recomputed.exceptionState,
      freshness,
      ...(reason ? { reason } : {}),
    });
  }

  impactedCandidates.sort(
    (left, right) =>
      impactedIssueSortRank(left) - impactedIssueSortRank(right) ||
      left.issueKey.localeCompare(right.issueKey)
  );
  const impactedIssues = impactedCandidates.slice(0, MAX_BYLINE_ISSUES);

  let revisionImpact: BylineRevisionImpactSummary | undefined;
  let revisionImpactUnavailable = false;

  if (needsSync) {
    try {
      const parsed = parseConfluenceRfcToDecision(page.title, page.storageHtml);
      if (parsed.requiredControlsExceededLimit) {
        revisionImpact = {
          evaluatedIssueCount: 0,
          newlyConflictingCount: 0,
          invalidatedExceptionCount: 0,
          continuingConflictCount: 0,
          resolvedConflictCount: 0,
          staysAlignedCount: 0,
          controlsExceededLimit: true,
          affectedIssues: [],
        };
      } else {
        const normalizedCandidate = applyPolicyFields(parsed, {});
        const candidate: DecisionRecord = {
          id: decision.id,
          title: normalizedCandidate.title,
          constraintSummary: normalizedCandidate.constraintSummary,
          keywords: normalizedCandidate.keywords,
          forbiddenTerms: normalizedCandidate.forbiddenTerms ?? [],
          requiredTerms: normalizedCandidate.requiredTerms ?? [],
          ...(normalizedCandidate.requiredControlGroups
            ? { requiredControlGroups: normalizedCandidate.requiredControlGroups }
            : {}),
          requiredControlMode: normalizedCandidate.requiredControlMode,
          domain: normalizedCandidate.domain,
          severity: normalizedCandidate.severity,
          status: 'ACTIVE',
          ownerAccountId: decision.ownerAccountId ?? page.ownerAccountId,
          ownerDisplayName: decision.ownerDisplayName,
          confluencePageId: page.id,
          confluencePageTitle: page.title,
          confluenceUrl: page.webUrl ?? decision.confluenceUrl,
          confluencePageVersion: page.versionNumber,
          createdAt: decision.createdAt,
          updatedAt: '__preview__',
        };

        if (!isEvaluableDecision(candidate)) {
          revisionImpact = {
            evaluatedIssueCount: 0,
            newlyConflictingCount: 0,
            invalidatedExceptionCount: 0,
            continuingConflictCount: 0,
            resolvedConflictCount: 0,
            staysAlignedCount: 0,
            controlsMissing: true,
            affectedIssues: [],
          };
        } else if (jiraAccessUnavailable) {
          revisionImpactUnavailable = true;
        } else {
          const summary = evaluatePolicyImpact({
            projectKey: primaryProjectKey ?? 'SITE',
            candidate,
            existingDecision: decision,
            projectIssues: visibleIssues,
            currentExceptionsByIssue,
          });
          revisionImpact = {
            evaluatedIssueCount: summary.evaluatedIssueCount,
            newlyConflictingCount: summary.newlyConflictingCount,
            invalidatedExceptionCount: summary.invalidatedExceptionCount,
            continuingConflictCount: summary.continuingConflictCount,
            resolvedConflictCount: summary.resolvedConflictCount,
            staysAlignedCount: summary.staysAlignedCount,
            affectedIssues: summary.affectedIssues
              .filter((item) => item.impactType !== 'STAYS_ALIGNED')
              .slice(0, MAX_BYLINE_ISSUES)
              .map((item) => ({
                issueKey: item.issueKey,
                issueSummary: item.issueSummary,
                impactType: item.impactType,
                ...(item.invalidatedExceptionStatus
                  ? { invalidatedExceptionStatus: item.invalidatedExceptionStatus }
                  : {}),
                ...(item.reason ? { reason: item.reason } : {}),
              })),
          };
        }
      }
    } catch (error) {
      console.warn('[confluenceBylineService] Unable to compute revision impact preview:', error);
      revisionImpactUnavailable = true;
    }
  }

  const policy: BylinePolicySummary = {
    id: decision.id,
    title: decision.title,
    constraintSummary: decision.constraintSummary,
    domain: decision.domain,
    severity: decision.severity,
    forbiddenTerms: decision.forbiddenTerms,
    requiredTerms: decision.requiredTerms,
    ...(decision.requiredControlGroups
      ? { requiredControlGroups: decision.requiredControlGroups }
      : {}),
    ...(decision.requiredControlMode
      ? { requiredControlMode: decision.requiredControlMode }
      : {}),
    ...(decision.confluencePageVersion !== undefined
      ? { activePageVersion: decision.confluencePageVersion }
      : {}),
    ...(page.versionNumber !== undefined ? { livePageVersion: page.versionNumber } : {}),
    ...(decision.ownerAccountId ? { ownerAccountId: decision.ownerAccountId } : {}),
    ...(decision.ownerDisplayName ? { ownerDisplayName: decision.ownerDisplayName } : {}),
    updatedAt: decision.updatedAt,
  };

  return {
    ok: true,
    state: needsSync ? 'SYNC_NEEDED' : 'ACTIVE_CURRENT',
    pageId: page.id,
    pageTitle: page.title,
    policy,
    evaluatedJiraIssueCount: visibleIssues.length,
    conflictingIssueCount,
    pendingExceptionCount,
    approvedExceptionCount,
    staleIssueCount,
    ...(jiraAccessUnavailable ? { jiraAccessUnavailable: true } : {}),
    impactedIssues,
    ...(revisionImpact ? { revisionImpact } : {}),
    ...(revisionImpactUnavailable ? { revisionImpactUnavailable: true } : {}),
    graphContext,
    ...(primaryProjectKey ? { primaryProjectKey } : {}),
  };
}
