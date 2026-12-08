import React from 'react';
import { Inline, Link, Stack, Tag, TagGroup, Text, User } from '@forge/react';
import type {
  AuditEventType,
  DecisionDomain,
  DecisionSeverity,
  ExceptionCoverageState,
  ExceptionRecord,
  MatchedDecision,
  RequiredControlMode,
  ScanFreshness,
  ScanStatus,
} from '../types';
import type { PolicyImpactCategory } from '../services/policyImpactService';

interface StatusPresentation {
  label: string;
  appearance: 'success' | 'removed' | 'moved' | 'inprogress' | 'default';
}

export function scanStatusPresentation(
  status: ScanStatus,
  exceptionState?: ExceptionCoverageState
): StatusPresentation {
  switch (status) {
    case 'ALIGNED':
      return { label: 'No drift found', appearance: 'success' };
    case 'CONFLICT':
      return { label: 'Needs review', appearance: 'removed' };
    case 'EXCEPTION':
      return exceptionState === 'APPROVED'
        ? { label: 'Exception approved', appearance: 'inprogress' }
        : { label: 'Exception pending', appearance: 'moved' };
    case 'NO_POLICIES':
      return { label: 'No policies configured', appearance: 'default' };
    case 'UNSCANNED':
      return { label: 'Check unavailable', appearance: 'default' };
  }
}

export function displayScanStatus(status?: ScanStatus, evaluatedDecisionCount?: number): ScanStatus {
  if (status === 'ALIGNED' && evaluatedDecisionCount === 0) return 'NO_POLICIES';
  return status ?? 'UNSCANNED';
}

export function exceptionStatusPresentation(exception: ExceptionRecord): StatusPresentation {
  if (exception.status === 'WITHDRAWN') return { label: 'Withdrawn', appearance: 'default' };
  if (exception.status === 'REJECTED') return { label: 'Rejected', appearance: 'removed' };
  if (exception.expiresAt && Date.parse(exception.expiresAt) <= Date.now()) {
    return { label: 'Expired', appearance: 'default' };
  }
  if (exception.status === 'PENDING') return { label: 'Pending', appearance: 'moved' };
  return exception.expiresAt
    ? { label: 'Approved', appearance: 'inprogress' }
    : { label: 'Historical approval', appearance: 'default' };
}

export function severityAppearance(severity: DecisionSeverity): 'removed' | 'moved' | 'default' {
  if (severity === 'HIGH') return 'removed';
  if (severity === 'MEDIUM') return 'moved';
  return 'default';
}

export function freshnessPresentation(freshness?: ScanFreshness): {
  label: string;
  appearance: 'success' | 'moved' | 'default';
} {
  switch (freshness) {
    case 'STALE_POLICY':
      return { label: 'Stale · policy updated', appearance: 'moved' };
    case 'STALE_ISSUE':
      return { label: 'Stale · issue edited', appearance: 'moved' };
    case 'CURRENT':
      return { label: 'Current', appearance: 'success' };
    default:
      return { label: 'Unchecked', appearance: 'default' };
  }
}

export function formatControlGroups(input: {
  requiredTerms?: string[];
  requiredControlMode?: RequiredControlMode;
  requiredControlGroups?: string[][];
}): string {
  let groups: string[][];
  if (input.requiredControlGroups && input.requiredControlGroups.length > 0) {
    groups = input.requiredControlGroups
      .map((group) => group.map((term) => term.trim()).filter(Boolean))
      .filter((group) => group.length > 0);
  } else if (input.requiredTerms && input.requiredTerms.length > 0) {
    const terms = input.requiredTerms.map((term) => term.trim()).filter(Boolean);
    if (terms.length === 0) {
      groups = [];
    } else if (input.requiredControlMode === 'ANY') {
      groups = [terms];
    } else {
      groups = terms.map((term) => [term]);
    }
  } else {
    groups = [];
  }

  if (groups.length === 0) return 'None';
  if (groups.length === 1) {
    const firstGroup = groups[0] ?? [];
    if (firstGroup.length === 0) return 'None';
    return firstGroup.length > 1 ? `Any one of: ${firstGroup.join(', ')}` : (firstGroup[0] ?? 'None');
  }
  if (groups.every((group) => group.length === 1)) {
    return groups.map((group) => group[0] ?? '').filter(Boolean).join(', ');
  }
  return groups
    .map((group) => (group.length > 1 ? `(${group.join(' OR ')})` : (group[0] ?? '')))
    .filter(Boolean)
    .join(' AND ');
}

export function impactCategoryPresentation(category: PolicyImpactCategory): StatusPresentation {
  switch (category) {
    case 'EXCEPTION_INVALIDATED':
      return { label: 'Exception invalidated', appearance: 'removed' };
    case 'NEW_CONFLICT':
      return { label: 'Newly needs review', appearance: 'removed' };
    case 'CONTINUING_CONFLICT':
      return { label: 'Still needs review', appearance: 'moved' };
    case 'RESOLVED_CONFLICT':
      return { label: 'Now aligned', appearance: 'success' };
    case 'STAYS_ALIGNED':
      return { label: 'Stays aligned', appearance: 'success' };
  }
}

const AUDIT_EVENT_LABELS: Record<AuditEventType, string> = {
  DECISION_REGISTERED: 'Policy activated',
  DECISION_SUPERSEDED: 'Policy superseded',
  DECISION_DELETED: 'Policy removed',
  SCAN_COMPLETED: 'Issue checked',
  CONFLICT_DETECTED: 'Drift detected',
  EXCEPTION_REQUESTED: 'Exception requested',
  EXCEPTION_APPROVED: 'Exception approved',
  EXCEPTION_REJECTED: 'Exception rejected',
  EXCEPTION_WITHDRAWN: 'Exception withdrawn',
  DECISION_ENFORCED: 'Finding acknowledged',
};

export function formatAuditEventLabel(eventType: AuditEventType): string {
  return AUDIT_EVENT_LABELS[eventType];
}

const DOMAIN_LABELS: Record<DecisionDomain, string> = {
  FINTECH: 'FinTech',
  HEALTHTECH: 'HealthTech',
  DATA_PRIVACY: 'Data Privacy',
  SECURITY: 'Security',
  COMPLIANCE: 'Compliance',
  ARCHITECTURE: 'Architecture',
  INFRASTRUCTURE: 'Infrastructure',
  GENERAL: 'General',
};

export function formatDomainLabel(domain: DecisionDomain): string {
  return DOMAIN_LABELS[domain];
}

const findingLabels: Record<MatchedDecision['matchType'], string> = {
  FORBIDDEN_PATTERN: 'Prohibited pattern',
  NEGATED_GUARDRAIL: 'Control explicitly bypassed',
  MISSING_REQUIRED_GUARDRAIL: 'Required control missing',
};

function uniqueTerms(terms: string[], limit = 5): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const term of terms) {
    const trimmed = term.trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(trimmed);
    if (result.length >= limit) break;
  }
  return result;
}

export function isRenderableAccountId(accountId?: string): accountId is string {
  return Boolean(
    accountId &&
      accountId.length >= 10 &&
      !['rovo-user', 'unknown-user', 'system-trigger'].includes(accountId)
  );
}

export function resolveFullUrl(url: string | undefined, siteUrl?: string): string | undefined {
  if (!url) return undefined;
  if (url.startsWith('https://')) return url;
  if (url.startsWith('/wiki/') && siteUrl) return `${siteUrl.replace(/\/$/, '')}${url}`;
  return undefined;
}

export function DecisionSignals({ decision }: { decision: MatchedDecision }): React.ReactElement {
  const forbiddenTerms = uniqueTerms(decision.matchedForbiddenTerms, 5);
  const bypassedTerms = uniqueTerms(
    (decision.findings ?? [])
      .filter((finding) => finding.matchType === 'NEGATED_GUARDRAIL')
      .flatMap((finding) => finding.terms),
    5
  );
  const bypassedKeys = new Set(bypassedTerms.map((term) => term.toLowerCase()));
  const missingSource =
    decision.findings && decision.findings.length > 0
      ? decision.findings
          .filter((finding) => finding.matchType === 'MISSING_REQUIRED_GUARDRAIL')
          .flatMap((finding) => finding.terms)
      : decision.missingRequiredTerms;
  const missingTerms = uniqueTerms(
    missingSource.filter((term) => !bypassedKeys.has(term.trim().toLowerCase())),
    5
  );
  const relatedTeams = uniqueTerms(decision.ownerTeamNames ?? [], 4);

  return (
    <TagGroup>
      <Tag text={formatDomainLabel(decision.domain)} color="standard" isRemovable={false} />
      {forbiddenTerms.map((term) => (
        <Tag
          key={`forbidden:${term.toLowerCase()}`}
          text={`Prohibited: ${term}`}
          color="redLight"
          isRemovable={false}
        />
      ))}
      {bypassedTerms.map((term) => (
        <Tag
          key={`bypassed:${term.toLowerCase()}`}
          text={`Bypassed: ${term}`}
          color="orangeLight"
          isRemovable={false}
        />
      ))}
      {missingTerms.map((term) => (
        <Tag
          key={`missing:${term.toLowerCase()}`}
          text={`Missing: ${term}`}
          color="yellowLight"
          isRemovable={false}
        />
      ))}
      {relatedTeams.map((team) => (
        <Tag
          key={`team:${team.toLowerCase()}`}
          text={`Related team: ${team}`}
          color="purpleLight"
          isRemovable={false}
        />
      ))}
    </TagGroup>
  );
}

export function DecisionEvidence({ decision }: { decision: MatchedDecision }): React.ReactElement {
  if (!decision.findings?.length) {
    return (
      <Stack space="space.075">
        <DecisionSignals decision={decision} />
        <Stack space="space.050">
          <Text weight="semibold">{findingLabels[decision.matchType]}</Text>
          <Text>{decision.reason}</Text>
        </Stack>
      </Stack>
    );
  }

  return (
    <Stack space="space.100">
      <DecisionSignals decision={decision} />
      {decision.findings.map((finding) => (
        <Stack key={finding.matchType} space="space.025">
          <Text weight="semibold">{findingLabels[finding.matchType]}</Text>
          <Text>{finding.reason}</Text>
          {finding.evidence.length > 0 && (
            <Text size="small" color="color.text.subtle">
              Matched text {finding.evidence.map((phrase) => `“${phrase}”`).join(', ')}
            </Text>
          )}
        </Stack>
      ))}
    </Stack>
  );
}

export function DecisionSource({
  decision,
  siteUrl,
}: {
  decision: MatchedDecision;
  siteUrl?: string;
}): React.ReactElement | null {
  const sourceUrl = resolveFullUrl(decision.confluenceUrl, siteUrl);
  const reviewer = isRenderableAccountId(decision.ownerAccountId) ? (
    <Inline space="space.050" alignBlock="center">
      <Text size="small" color="color.text.subtle">Policy owner</Text>
      <User accountId={decision.ownerAccountId} />
    </Inline>
  ) : decision.ownerDisplayName ? (
    <Text size="small" color="color.text.subtle">
      Policy owner · {decision.ownerDisplayName}
    </Text>
  ) : null;
  const contributors = uniqueTerms(decision.contributorNames ?? [], 5);
  if (!sourceUrl && !reviewer && contributors.length === 0 && !decision.graphProvenance) {
    return null;
  }

  return (
    <Stack space="space.050">
      {(sourceUrl || reviewer) && (
        <Inline space="space.150" alignBlock="center" shouldWrap>
          {sourceUrl && (
            <Link href={sourceUrl} openNewTab>
              Open source policy
            </Link>
          )}
          {reviewer}
        </Inline>
      )}
      {contributors.length > 0 && (
        <Text size="small" color="color.text.subtle">
          Contributors · {contributors.join(', ')}
        </Text>
      )}
      {decision.graphProvenance && (
        <Text size="small" color="color.text.information">{decision.graphProvenance}</Text>
      )}
    </Stack>
  );
}
