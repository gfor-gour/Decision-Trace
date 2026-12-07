import Resolver from '@forge/resolver';
import { fetchConfluencePageById } from '../services/confluenceService';
import { recomputeScanStatus } from '../services/decisionEngine';
import { fetchCurrentJiraUser, postJiraAuditComment } from '../services/jiraService';
import {
  normalizeDomain,
  normalizeSeverity,
  parseConfluenceRfcToDecision,
} from '../services/rfcParser';
import { scanJiraIssueForDrift } from '../services/scanOrchestrator';
import {
  appendAuditEvent,
  createDecision,
  createException,
  findActiveExceptionForIssueDecision,
  findDecisionByConfluencePageId,
  getDecision,
  getRegistryVersion,
  getScanResult,
  isValidConfluencePageId,
  isValidEntityId,
  isValidIssueKey,
  listAuditEventsForIssue,
  listDecisions,
  listExceptionsForIssue,
  resolveException,
  sanitizeBoundedText,
} from '../storage/decisionStore';
import type { AuditEvent, DecisionRecord, ScanResult } from '../types';

interface ResolverContext {
  cloudId?: string;
  accountId?: string;
  installContext?: string;
  extension?: {
    issue?: {
      key?: string;
      id?: string;
    };
    project?: {
      key?: string;
    };
  };
}

interface IssueGovernancePayload {
  ok: boolean;
  issueKey: string;
  scan?: ScanResult;
  activeDecisionCount: number;
  recentIssueAudit: AuditEvent[];
  currentUser?: { accountId: string; displayName: string };
  error?: string;
}

const resolver = new Resolver();

/**
 * Always prefer authoritative Forge context issue key to prevent cross-issue payload spoofing.
 */
function extractIssueKey(context: ResolverContext, payloadIssueKey?: string): string | undefined {
  const authoritative = context.extension?.issue?.key?.trim().toUpperCase();
  if (authoritative && isValidIssueKey(authoritative)) {
    return authoritative;
  }
  const fallback = payloadIssueKey?.trim().toUpperCase();
  return fallback && isValidIssueKey(fallback) ? fallback : undefined;
}

function splitCsv(raw?: string): string[] {
  if (!raw) return [];
  return raw
    .split(/[,;|]/)
    .map((s) => s.trim().toLowerCase().slice(0, 80))
    .filter((s) => s.length >= 2)
    .slice(0, 30);
}

resolver.define('getIssueGovernanceState', async (req): Promise<IssueGovernancePayload> => {
  const ctx = (req.context ?? {}) as ResolverContext;
  const payload = (req.payload ?? {}) as { issueKey?: string; forceRescan?: boolean };
  const issueKey = extractIssueKey(ctx, payload.issueKey);

  if (!issueKey) {
    return {
      ok: false,
      issueKey: '',
      activeDecisionCount: 0,
      recentIssueAudit: [],
      error: 'Unable to determine current Jira issue key from Forge context.',
    };
  }

  try {
    const [currentUser, activeDecisions, cachedScan, registryVersion] = await Promise.all([
      fetchCurrentJiraUser(),
      listDecisions(false),
      getScanResult(issueKey),
      getRegistryVersion(),
    ]);

    const actorAccountId = currentUser?.accountId ?? ctx.accountId ?? 'unknown-user';
    const isStale = !cachedScan || cachedScan.scannedAt < registryVersion;
    let scan = cachedScan;

    if (!scan || payload.forceRescan || isStale) {
      scan = await scanJiraIssueForDrift({
        issueKey,
        triggeredBy: 'USER_PANEL',
        actorAccountId,
        actorDisplayName: currentUser?.displayName,
        cloudId: ctx.cloudId,
        installContext: ctx.installContext,
        authMode: 'user',
        preloadedDecisions: activeDecisions,
      });
    } else {
      const latestExceptions = await listExceptionsForIssue(issueKey);
      const recomputed = recomputeScanStatus(scan.matchedDecisions, latestExceptions);
      scan = {
        ...scan,
        status: recomputed.status,
        exceptionState: recomputed.exceptionState,
        activeExceptionIds: recomputed.activeExceptionIds,
        exceptions: latestExceptions,
      };
    }

    const recentIssueAudit = await listAuditEventsForIssue(issueKey, 12);

    return {
      ok: true,
      issueKey,
      scan,
      activeDecisionCount: activeDecisions.length,
      recentIssueAudit,
      currentUser,
    };
  } catch (error) {
    console.error(`[issuePanelResolver] getIssueGovernanceState error for ${issueKey}:`, error);
    return {
      ok: false,
      issueKey,
      activeDecisionCount: 0,
      recentIssueAudit: [],
      error: 'Failed to load DecisionTrace governance state. Please click Re-Scan Context.',
    };
  }
});

resolver.define('requestException', async (req) => {
  const ctx = (req.context ?? {}) as ResolverContext;
  const payload = (req.payload ?? {}) as {
    issueKey?: string;
    decisionId?: string;
    justification?: string;
  };

  const issueKey = extractIssueKey(ctx, payload.issueKey);
  const decisionId = payload.decisionId?.trim();
  const justification = sanitizeBoundedText(payload.justification, 2000);

  if (!issueKey || !isValidEntityId(decisionId) || justification.length < 10) {
    return {
      ok: false,
      error: 'Please provide a clear exception justification (at least 10 characters).',
    };
  }

  try {
    const [decision, existingExc, currentUser] = await Promise.all([
      getDecision(decisionId),
      findActiveExceptionForIssueDecision(issueKey, decisionId),
      fetchCurrentJiraUser(),
    ]);

    if (!decision) {
      return { ok: false, error: `Decision "${decisionId}" not found.` };
    }
    if (decision.status !== 'ACTIVE') {
      return { ok: false, error: `Decision "${decision.title}" is already ${decision.status}.` };
    }
    if (existingExc) {
      return {
        ok: false,
        error: `An active (${existingExc.status}) exception already exists on ${issueKey} for "${decision.title}".`,
      };
    }

    const actorAccountId = currentUser?.accountId ?? ctx.accountId ?? 'unknown-user';
    const actorDisplayName = currentUser?.displayName ?? 'Atlassian User';

    const exception = await createException({
      issueKey,
      decisionId: decision.id,
      decisionTitle: decision.title,
      requestedByAccountId: actorAccountId,
      requestedByDisplayName: actorDisplayName,
      justification,
    });

    await appendAuditEvent({
      eventType: 'EXCEPTION_REQUESTED',
      issueKey,
      decisionId: decision.id,
      decisionTitle: decision.title,
      actorAccountId,
      actorDisplayName,
      justification,
      metadata: { exceptionId: exception.id },
    });

    const scan = await scanJiraIssueForDrift({
      issueKey,
      triggeredBy: 'USER_PANEL',
      actorAccountId,
      actorDisplayName,
      cloudId: ctx.cloudId,
      installContext: ctx.installContext,
      authMode: 'user',
    });

    const commentPosted = await postJiraAuditComment(
      issueKey,
      `Exception Requested for "${decision.title}"`,
      `Requested by ${actorDisplayName}. Justification: ${justification}`
    );

    return {
      ok: true,
      exception,
      scan,
      commentPosted,
      message: commentPosted
        ? `Exception logged and recorded in Jira comments for "${decision.title}".`
        : `Exception logged in DecisionTrace audit trail (Jira comment could not be posted).`,
    };
  } catch (error) {
    console.error('[issuePanelResolver] requestException error:', error);
    return { ok: false, error: 'Failed to submit exception request.' };
  }
});

resolver.define('resolveException', async (req) => {
  const ctx = (req.context ?? {}) as ResolverContext;
  const payload = (req.payload ?? {}) as {
    issueKey?: string;
    exceptionId?: string;
    resolution?: string;
  };

  const issueKey = extractIssueKey(ctx, payload.issueKey);
  const resolution = payload.resolution;
  if (
    !issueKey ||
    !isValidEntityId(payload.exceptionId) ||
    (resolution !== 'APPROVED' && resolution !== 'REJECTED')
  ) {
    return { ok: false, error: 'Invalid exception resolution parameters.' };
  }

  try {
    const currentUser = await fetchCurrentJiraUser();
    const actorAccountId = currentUser?.accountId ?? ctx.accountId ?? 'unknown-user';
    const actorDisplayName = currentUser?.displayName ?? 'Atlassian User';

    const { record: updated, alreadyResolved } = await resolveException(
      issueKey,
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
      issueKey,
      decisionId: updated.decisionId,
      decisionTitle: updated.decisionTitle,
      actorAccountId,
      actorDisplayName,
      metadata: {
        exceptionId: updated.id,
        selfApproved: Boolean(updated.selfApproved),
      },
    });

    const scan = await scanJiraIssueForDrift({
      issueKey,
      triggeredBy: 'USER_PANEL',
      actorAccountId,
      actorDisplayName,
      cloudId: ctx.cloudId,
      installContext: ctx.installContext,
      authMode: 'user',
    });

    const commentPosted = await postJiraAuditComment(
      issueKey,
      `Exception ${resolution} for "${updated.decisionTitle}"`,
      `Resolved by ${actorDisplayName}${
        updated.selfApproved ? ' (self-approval recorded in audit log)' : ''
      }. Original justification: ${updated.justification}`
    );

    return { ok: true, exception: updated, scan, commentPosted };
  } catch (error) {
    console.error('[issuePanelResolver] resolveException error:', error);
    return { ok: false, error: 'Failed to resolve exception.' };
  }
});

resolver.define('acknowledgeAndEnforce', async (req) => {
  const ctx = (req.context ?? {}) as ResolverContext;
  const payload = (req.payload ?? {}) as {
    issueKey?: string;
    decisionId?: string;
    note?: string;
  };

  const issueKey = extractIssueKey(ctx, payload.issueKey);
  if (!issueKey || !isValidEntityId(payload.decisionId)) {
    return { ok: false, error: 'Invalid issueKey or decisionId.' };
  }

  try {
    const [decision, currentUser] = await Promise.all([
      getDecision(payload.decisionId),
      fetchCurrentJiraUser(),
    ]);

    if (!decision) {
      return { ok: false, error: 'Decision not found.' };
    }

    const actorAccountId = currentUser?.accountId ?? ctx.accountId ?? 'unknown-user';
    const actorDisplayName = currentUser?.displayName ?? 'Atlassian User';
    const note =
      sanitizeBoundedText(payload.note, 1000) ||
      `Acknowledged conflict with "${decision.title}" and committed to enforce compliance requirements before implementation.`;

    await appendAuditEvent({
      eventType: 'DECISION_ENFORCED',
      issueKey,
      decisionId: decision.id,
      decisionTitle: decision.title,
      actorAccountId,
      actorDisplayName,
      justification: note,
    });

    const commentPosted = await postJiraAuditComment(
      issueKey,
      `Policy Enforced: "${decision.title}"`,
      `${actorDisplayName} acknowledged this compliance requirement: ${note}`
    );

    return {
      ok: true,
      commentPosted,
      message: commentPosted
        ? `Recorded enforcement acknowledgment for "${decision.title}" and posted Jira audit comment.`
        : `Recorded enforcement acknowledgment for "${decision.title}" in audit log (Jira comment could not be posted).`,
    };
  } catch (error) {
    console.error('[issuePanelResolver] acknowledgeAndEnforce error:', error);
    return { ok: false, error: 'Failed to record enforcement acknowledgment.' };
  }
});

resolver.define('registerQuickDecision', async (req) => {
  const ctx = (req.context ?? {}) as ResolverContext;
  const payload = (req.payload ?? {}) as {
    issueKey?: string;
    confluencePageId?: string;
    title?: string;
    constraintSummary?: string;
    keywords?: string;
    forbiddenTerms?: string;
    requiredTerms?: string;
    domain?: string;
    severity?: string;
  };

  const issueKey = extractIssueKey(ctx, payload.issueKey);

  try {
    const currentUser = await fetchCurrentJiraUser();
    const actorAccountId = currentUser?.accountId ?? ctx.accountId ?? 'unknown-user';
    const actorDisplayName = currentUser?.displayName ?? 'Atlassian User';

    let decision: DecisionRecord;

    if (payload.confluencePageId && payload.confluencePageId.trim().length > 0) {
      const requestedPageId = payload.confluencePageId.trim();
      if (!isValidConfluencePageId(requestedPageId)) {
        return { ok: false, error: 'Confluence Page ID must be numeric (e.g. 425986).' };
      }

      const existing = await findDecisionByConfluencePageId(requestedPageId);
      if (existing) {
        return {
          ok: false,
          error: `Confluence page ${requestedPageId} is already registered as ACTIVE decision "${existing.title}".`,
        };
      }

      const page = await fetchConfluencePageById(requestedPageId, 'user');
      if (!page) {
        return {
          ok: false,
          error: `Confluence page ID "${requestedPageId}" could not be fetched.`,
        };
      }

      const parsed = parseConfluenceRfcToDecision(page.title, page.storageHtml);
      const overrideDomain = payload.domain?.trim() && payload.domain !== 'AUTO';
      const overrideSeverity = payload.severity?.trim() && payload.severity !== 'AUTO';

      decision = await createDecision({
        title: sanitizeBoundedText(payload.title, 200) || parsed.title,
        constraintSummary:
          sanitizeBoundedText(payload.constraintSummary, 1000) || parsed.constraintSummary,
        keywords: splitCsv(payload.keywords).length > 0 ? splitCsv(payload.keywords) : parsed.keywords,
        forbiddenTerms:
          splitCsv(payload.forbiddenTerms).length > 0
            ? splitCsv(payload.forbiddenTerms)
            : parsed.forbiddenTerms,
        requiredTerms:
          splitCsv(payload.requiredTerms).length > 0
            ? splitCsv(payload.requiredTerms)
            : parsed.requiredTerms,
        domain: overrideDomain ? normalizeDomain(payload.domain) : parsed.domain,
        severity: overrideSeverity ? normalizeSeverity(payload.severity) : parsed.severity,
        ownerAccountId: actorAccountId,
        ownerDisplayName: actorDisplayName,
        confluencePageId: page.id,
        confluencePageTitle: page.title,
        confluenceUrl: page.webUrl,
      });
    } else {
      const title = sanitizeBoundedText(payload.title, 200);
      const summary = sanitizeBoundedText(payload.constraintSummary, 1000);
      if (!title || !summary) {
        return {
          ok: false,
          error: 'Provide a Confluence Page ID or both Decision Title and Constraint Summary.',
        };
      }
      const parsed = parseConfluenceRfcToDecision(title, summary);
      const overrideDomain = payload.domain?.trim() && payload.domain !== 'AUTO';
      const overrideSeverity = payload.severity?.trim() && payload.severity !== 'AUTO';

      decision = await createDecision({
        title,
        constraintSummary: summary,
        keywords: splitCsv(payload.keywords).length > 0 ? splitCsv(payload.keywords) : parsed.keywords,
        forbiddenTerms:
          splitCsv(payload.forbiddenTerms).length > 0
            ? splitCsv(payload.forbiddenTerms)
            : parsed.forbiddenTerms,
        requiredTerms:
          splitCsv(payload.requiredTerms).length > 0
            ? splitCsv(payload.requiredTerms)
            : parsed.requiredTerms,
        domain: overrideDomain ? normalizeDomain(payload.domain) : parsed.domain,
        severity: overrideSeverity ? normalizeSeverity(payload.severity) : parsed.severity,
        ownerAccountId: actorAccountId,
        ownerDisplayName: actorDisplayName,
      });
    }

    await appendAuditEvent({
      eventType: 'DECISION_REGISTERED',
      issueKey,
      decisionId: decision.id,
      decisionTitle: decision.title,
      actorAccountId,
      actorDisplayName,
      metadata: { domain: decision.domain, severity: decision.severity },
    });

    const scan = issueKey
      ? await scanJiraIssueForDrift({
          issueKey,
          triggeredBy: 'USER_PANEL',
          actorAccountId,
          actorDisplayName,
          cloudId: ctx.cloudId,
          installContext: ctx.installContext,
          authMode: 'user',
        })
      : undefined;

    return { ok: true, decision, scan };
  } catch (error) {
    console.error('[issuePanelResolver] registerQuickDecision error:', error);
    return { ok: false, error: 'Failed to register decision.' };
  }
});

export const handler = resolver.getDefinitions();
