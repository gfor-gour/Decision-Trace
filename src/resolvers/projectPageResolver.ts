import Resolver from '@forge/resolver';
import {
  fetchConfluencePageById,
  listRecentConfluencePages,
  type ConfluencePageSummary,
} from '../services/confluenceService';
import { evaluateTextAgainstDecisions } from '../services/decisionEngine';
import {
  fetchCurrentJiraUser,
  fetchRecentProjectIssues,
  postJiraAuditComment,
} from '../services/jiraService';
import {
  normalizeDomain,
  normalizeSeverity,
  parseConfluenceRfcToDecision,
} from '../services/rfcParser';
import { scanJiraIssueForDrift, scanProjectIssuesBatch } from '../services/scanOrchestrator';
import { gatherTeamworkGraphContext } from '../services/teamworkGraphService';
import {
  appendAuditEvent,
  createDecision,
  findDecisionByConfluencePageId,
  isValidConfluencePageId,
  isValidEntityId,
  isValidIssueKey,
  isValidProjectKey,
  listAllExceptions,
  listAuditEvents,
  listDecisions,
  listScanResults,
  resolveException,
  sanitizeBoundedText,
  supersedeDecision,
  validateSafeConfluenceUrl,
} from '../storage/decisionStore';
import type {
  AuditEvent,
  DecisionRecord,
  ExceptionRecord,
  MatchedDecision,
  ScanResult,
  ScanStatus,
  TeamworkGraphSummary,
} from '../types';

interface ResolverContext {
  cloudId?: string;
  accountId?: string;
  installContext?: string;
  extension?: {
    project?: {
      key?: string;
      id?: string;
    };
  };
}

interface DashboardResponse {
  ok: boolean;
  projectKey: string;
  decisions: DecisionRecord[];
  scans: ScanResult[];
  exceptions: ExceptionRecord[];
  auditEvents: AuditEvent[];
  confluencePages: ConfluencePageSummary[];
  graphContext: TeamworkGraphSummary;
  error?: string;
}

export interface SimulationResponse {
  ok: boolean;
  status?: ScanStatus;
  evaluatedDecisionCount?: number;
  matchedDecisions?: MatchedDecision[];
  graphContext?: TeamworkGraphSummary;
  error?: string;
}

const resolver = new Resolver();

function splitCsv(raw?: string): string[] {
  if (!raw) return [];
  return raw
    .split(/[,;|]/)
    .map((s) => s.trim().toLowerCase().slice(0, 80))
    .filter((s) => s.length >= 2)
    .slice(0, 30);
}

resolver.define('getDashboardData', async (req): Promise<DashboardResponse> => {
  const ctx = (req.context ?? {}) as ResolverContext;
  const payload = (req.payload ?? {}) as { spaceKey?: string };
  const projectKey = ctx.extension?.project?.key ?? '';

  try {
    const [currentUser, decisions, scans, exceptions, auditEvents, confluencePages] =
      await Promise.all([
        fetchCurrentJiraUser(),
        listDecisions(true),
        listScanResults(50),
        listAllExceptions(50),
        listAuditEvents(40),
        listRecentConfluencePages(20, payload.spaceKey),
      ]);

    const actorAccountId = currentUser?.accountId ?? ctx.accountId;
    const decisionPageIds = decisions
      .filter((d) => d.status === 'ACTIVE')
      .map((d) => d.confluencePageId)
      .filter((id): id is string => Boolean(id));

    const graphContext = await gatherTeamworkGraphContext({
      accountId: actorAccountId,
      cloudId: ctx.cloudId,
      installContext: ctx.installContext,
      decisionPageIds,
      allowUserContext: true,
    });

    return {
      ok: true,
      projectKey,
      decisions,
      scans,
      exceptions,
      auditEvents,
      confluencePages,
      graphContext,
    };
  } catch (error) {
    console.error('[projectPageResolver] getDashboardData error:', error);
    return {
      ok: false,
      projectKey,
      decisions: [],
      scans: [],
      exceptions: [],
      auditEvents: [],
      confluencePages: [],
      graphContext: {
        available: false,
        source: 'REST_FALLBACK',
        echoOk: false,
        relatedPages: [],
        relatedIssues: [],
        teams: [],
        pageOwners: [],
        queriedAt: new Date().toISOString(),
        diagnosticNote: 'Error loading governance dashboard.',
      },
      error: 'Failed to load DecisionTrace governance dashboard.',
    };
  }
});

resolver.define('createDecisionManual', async (req) => {
  const ctx = (req.context ?? {}) as ResolverContext;
  const payload = (req.payload ?? {}) as {
    title?: string;
    constraintSummary?: string;
    keywords?: string;
    forbiddenTerms?: string;
    requiredTerms?: string;
    domain?: string;
    severity?: string;
    confluenceUrl?: string;
  };

  const title = sanitizeBoundedText(payload.title, 200);
  const constraintSummary = sanitizeBoundedText(payload.constraintSummary, 1000);
  if (!title || !constraintSummary) {
    return { ok: false, error: 'Decision Title and Constraint Summary are required.' };
  }

  const rawUrl = payload.confluenceUrl?.trim();
  const validatedUrl = validateSafeConfluenceUrl(rawUrl);
  if (rawUrl && !validatedUrl) {
    return {
      ok: false,
      error: 'Confluence URL must be a valid https:// URL or /wiki/... path.',
    };
  }

  try {
    const currentUser = await fetchCurrentJiraUser();
    const actorAccountId = currentUser?.accountId ?? ctx.accountId ?? 'unknown-user';
    const actorDisplayName = currentUser?.displayName ?? 'Atlassian User';

    const parsed = parseConfluenceRfcToDecision(title, constraintSummary);

    const decision = await createDecision({
      title,
      constraintSummary,
      keywords:
        splitCsv(payload.keywords).length > 0 ? splitCsv(payload.keywords) : parsed.keywords,
      forbiddenTerms:
        splitCsv(payload.forbiddenTerms).length > 0
          ? splitCsv(payload.forbiddenTerms)
          : parsed.forbiddenTerms,
      requiredTerms:
        splitCsv(payload.requiredTerms).length > 0
          ? splitCsv(payload.requiredTerms)
          : parsed.requiredTerms,
      domain: payload.domain ? normalizeDomain(payload.domain) : parsed.domain,
      severity: payload.severity ? normalizeSeverity(payload.severity) : parsed.severity,
      ownerAccountId: actorAccountId,
      ownerDisplayName: actorDisplayName,
      confluenceUrl: validatedUrl,
    });

    await appendAuditEvent({
      eventType: 'DECISION_REGISTERED',
      decisionId: decision.id,
      decisionTitle: decision.title,
      actorAccountId,
      actorDisplayName,
      metadata: {
        domain: decision.domain,
        severity: decision.severity,
        source: 'DASHBOARD_MANUAL',
      },
    });

    return { ok: true, decision };
  } catch (error) {
    console.error('[projectPageResolver] createDecisionManual error:', error);
    return { ok: false, error: 'Failed to create decision record.' };
  }
});

resolver.define('importConfluenceDecision', async (req) => {
  const ctx = (req.context ?? {}) as ResolverContext;
  const payload = (req.payload ?? {}) as { pageId?: string };
  const pageId = payload.pageId?.trim();

  if (!isValidConfluencePageId(pageId)) {
    return { ok: false, error: 'Valid numeric Confluence pageId is required.' };
  }

  try {
    const existing = await findDecisionByConfluencePageId(pageId);
    if (existing) {
      return {
        ok: false,
        error: `This Confluence page is already registered as ACTIVE decision "${existing.title}" (${existing.id}).`,
      };
    }

    const [page, currentUser] = await Promise.all([
      fetchConfluencePageById(pageId, 'user'),
      fetchCurrentJiraUser(),
    ]);

    if (!page) {
      return { ok: false, error: `Could not read Confluence page ${pageId}.` };
    }

    const actorAccountId = currentUser?.accountId ?? ctx.accountId ?? 'unknown-user';
    const actorDisplayName = currentUser?.displayName ?? 'Atlassian User';
    const parsed = parseConfluenceRfcToDecision(page.title, page.storageHtml);

    const decision = await createDecision({
      title: parsed.title,
      constraintSummary: parsed.constraintSummary,
      keywords: parsed.keywords,
      forbiddenTerms: parsed.forbiddenTerms,
      requiredTerms: parsed.requiredTerms,
      domain: parsed.domain,
      severity: parsed.severity,
      ownerAccountId: actorAccountId,
      ownerDisplayName: actorDisplayName,
      confluencePageId: page.id,
      confluencePageTitle: page.title,
      confluenceUrl: page.webUrl,
    });

    await appendAuditEvent({
      eventType: 'DECISION_REGISTERED',
      decisionId: decision.id,
      decisionTitle: decision.title,
      actorAccountId,
      actorDisplayName,
      metadata: {
        domain: decision.domain,
        severity: decision.severity,
        confluencePageId: page.id,
        source: 'CONFLUENCE_IMPORT',
      },
    });

    return { ok: true, decision };
  } catch (error) {
    console.error('[projectPageResolver] importConfluenceDecision error:', error);
    return { ok: false, error: 'Failed to import Confluence RFC.' };
  }
});

resolver.define('supersedeDecision', async (req) => {
  const ctx = (req.context ?? {}) as ResolverContext;
  const payload = (req.payload ?? {}) as { decisionId?: string; reason?: string };

  if (!isValidEntityId(payload.decisionId)) {
    return { ok: false, error: 'Valid decisionId is required.' };
  }

  try {
    const currentUser = await fetchCurrentJiraUser();
    const actorAccountId = currentUser?.accountId ?? ctx.accountId ?? 'unknown-user';
    const actorDisplayName = currentUser?.displayName ?? 'Atlassian User';

    const updated = await supersedeDecision(payload.decisionId);
    if (!updated) {
      return { ok: false, error: 'Decision not found.' };
    }

    await appendAuditEvent({
      eventType: 'DECISION_SUPERSEDED',
      decisionId: updated.id,
      decisionTitle: updated.title,
      actorAccountId,
      actorDisplayName,
      justification:
        sanitizeBoundedText(payload.reason, 1000) ||
        'Marked SUPERSEDED from DecisionTrace Registry.',
    });

    return { ok: true, decision: updated };
  } catch (error) {
    console.error('[projectPageResolver] supersedeDecision error:', error);
    return { ok: false, error: 'Failed to supersede decision.' };
  }
});

resolver.define('resolveExceptionFromDashboard', async (req) => {
  const ctx = (req.context ?? {}) as ResolverContext;
  const payload = (req.payload ?? {}) as {
    issueKey?: string;
    exceptionId?: string;
    resolution?: string;
  };

  const resolution = payload.resolution;
  if (
    !isValidIssueKey(payload.issueKey) ||
    !isValidEntityId(payload.exceptionId) ||
    (resolution !== 'APPROVED' && resolution !== 'REJECTED')
  ) {
    return { ok: false, error: 'Invalid issueKey, exceptionId, or resolution.' };
  }

  try {
    const currentUser = await fetchCurrentJiraUser();
    const actorAccountId = currentUser?.accountId ?? ctx.accountId ?? 'unknown-user';
    const actorDisplayName = currentUser?.displayName ?? 'Atlassian User';

    const { record: updated, alreadyResolved } = await resolveException(
      payload.issueKey,
      payload.exceptionId,
      resolution,
      actorAccountId
    );
    if (!updated) {
      return { ok: false, error: 'Exception record not found.' };
    }
    if (alreadyResolved) {
      return {
        ok: false,
        error: `Exception is already ${updated.status} and cannot be re-resolved.`,
      };
    }

    await appendAuditEvent({
      eventType: resolution === 'APPROVED' ? 'EXCEPTION_APPROVED' : 'EXCEPTION_REJECTED',
      issueKey: updated.issueKey,
      decisionId: updated.decisionId,
      decisionTitle: updated.decisionTitle,
      actorAccountId,
      actorDisplayName,
      metadata: {
        exceptionId: updated.id,
        selfApproved: Boolean(updated.selfApproved),
      },
    });

    await scanJiraIssueForDrift({
      issueKey: updated.issueKey,
      triggeredBy: 'USER_PANEL',
      actorAccountId,
      actorDisplayName,
      cloudId: ctx.cloudId,
      installContext: ctx.installContext,
      authMode: 'user',
    });

    const commentPosted = await postJiraAuditComment(
      updated.issueKey,
      `Exception ${resolution} for "${updated.decisionTitle}"`,
      `Resolved by ${actorDisplayName} via DecisionTrace Registry.`
    );

    return { ok: true, exception: updated, commentPosted };
  } catch (error) {
    console.error('[projectPageResolver] resolveExceptionFromDashboard error:', error);
    return { ok: false, error: 'Failed to resolve exception.' };
  }
});

resolver.define('scanProjectIssues', async (req) => {
  const ctx = (req.context ?? {}) as ResolverContext;
  const payload = (req.payload ?? {}) as { projectKey?: string };
  const authoritativeProject = ctx.extension?.project?.key?.trim().toUpperCase();
  const requestedProject = payload.projectKey?.trim().toUpperCase();
  const projectKey =
    (authoritativeProject && isValidProjectKey(authoritativeProject)
      ? authoritativeProject
      : undefined) ??
    (requestedProject && isValidProjectKey(requestedProject) ? requestedProject : undefined);

  if (!projectKey) {
    return { ok: false, error: 'No valid Jira project key found in context.' };
  }

  try {
    const [currentUser, issues] = await Promise.all([
      fetchCurrentJiraUser(),
      fetchRecentProjectIssues(projectKey, 10),
    ]);

    const actorAccountId = currentUser?.accountId ?? ctx.accountId ?? 'unknown-user';
    const results = await scanProjectIssuesBatch({
      issueKeys: issues.map((i) => i.key),
      actorAccountId,
      actorDisplayName: currentUser?.displayName,
      cloudId: ctx.cloudId,
      installContext: ctx.installContext,
    });

    return {
      ok: true,
      scannedCount: results.length,
      conflictCount: results.filter((r) => r.status === 'CONFLICT').length,
      scans: results,
    };
  } catch (error) {
    console.error('[projectPageResolver] scanProjectIssues error:', error);
    return { ok: false, error: 'Failed to scan project issues.' };
  }
});

resolver.define('simulatePrePrDriftCheck', async (req): Promise<SimulationResponse> => {
  const ctx = (req.context ?? {}) as ResolverContext;
  const payload = (req.payload ?? {}) as { specText?: string };
  const specText = sanitizeBoundedText(payload.specText, 25_000);

  if (specText.length < 10) {
    return {
      ok: false,
      error: 'Enter at least 10 characters of a feature specification or PR diff to simulate.',
    };
  }

  try {
    const [currentUser, activeDecisions] = await Promise.all([
      fetchCurrentJiraUser(),
      listDecisions(false),
    ]);

    const decisionPageIds = activeDecisions
      .map((d) => d.confluencePageId)
      .filter((id): id is string => Boolean(id));

    const graphContext = await gatherTeamworkGraphContext({
      accountId: currentUser?.accountId ?? ctx.accountId,
      cloudId: ctx.cloudId,
      installContext: ctx.installContext,
      decisionPageIds,
      allowUserContext: true,
    });

    const evaluation = evaluateTextAgainstDecisions({
      targetLabel: 'Pre-PR Drift Simulator',
      text: specText,
      decisions: activeDecisions,
      graphContext,
    });

    return {
      ok: true,
      status: evaluation.status,
      evaluatedDecisionCount: evaluation.evaluatedDecisionCount,
      matchedDecisions: evaluation.matchedDecisions,
      graphContext,
    };
  } catch (error) {
    console.error('[projectPageResolver] simulatePrePrDriftCheck error:', error);
    return { ok: false, error: 'Failed to run Pre-PR drift simulation.' };
  }
});

export const handler = resolver.getDefinitions();
