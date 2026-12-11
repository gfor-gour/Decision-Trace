import React, { useCallback, useEffect, useRef, useState } from 'react';
import ForgeReconciler, {
  Box,
  Heading,
  Inline,
  Link,
  LoadingButton,
  Lozenge,
  SectionMessage,
  Spinner,
  Stack,
  Tag,
  TagGroup,
  Text,
  User,
  useProductContext,
  xcss,
} from '@forge/react';
import { callResolver } from './bridgeClient';
import {
  formatControlGroups,
  formatDomainLabel,
  freshnessPresentation,
  impactCategoryPresentation,
  isRenderableAccountId,
  scanStatusPresentation,
  severityAppearance,
} from './scanPresentation';
import type { ConfluenceBylineDetailsResponse } from '../types';

const containerStyle = xcss({
  padding: 'space.150',
});

const cardStyle = xcss({
  backgroundColor: 'elevation.surface.raised',
  borderColor: 'color.border',
  borderStyle: 'solid',
  borderWidth: 'border.width',
  borderRadius: 'border.radius.200',
  padding: 'space.150',
});

const issueRowStyle = xcss({
  backgroundColor: 'elevation.surface.sunken',
  borderRadius: 'border.radius.100',
  padding: 'space.100',
});

const ISSUE_KEY_SAFE_RE = /^[A-Z][A-Z0-9_]{1,49}-\d{1,10}$/i;
const PROJECT_KEY_SAFE_RE = /^[A-Z][A-Z0-9_]{1,49}$/i;

function normalizeSiteOrigin(siteUrl?: string): string | undefined {
  if (!siteUrl) return undefined;
  try {
    const parsed = new URL(siteUrl.trim());
    return parsed.protocol === 'https:' ? parsed.origin : undefined;
  } catch {
    return undefined;
  }
}

function buildIssueUrl(issueKey: string, siteUrl?: string): string | undefined {
  const origin = normalizeSiteOrigin(siteUrl);
  const trimmedKey = issueKey.trim();
  if (!origin || !ISSUE_KEY_SAFE_RE.test(trimmedKey)) return undefined;
  return `${origin}/browse/${encodeURIComponent(trimmedKey)}`;
}

function buildJiraProjectsUrl(siteUrl?: string, projectKey?: string): string | undefined {
  const origin = normalizeSiteOrigin(siteUrl);
  if (!origin) return undefined;
  const trimmedProject = projectKey?.trim();
  if (trimmedProject && PROJECT_KEY_SAFE_RE.test(trimmedProject)) {
    return `${origin}/jira/software/projects/${encodeURIComponent(trimmedProject)}/boards`;
  }
  return `${origin}/jira/projects`;
}

function MetricPair({ label, value }: { label: string; value: number }): React.ReactElement {
  return (
    <Inline space="space.050" alignBlock="center">
      <Text size="small" color="color.text.subtle">
        {label}:
      </Text>
      <Text size="small" weight="semibold">
        {value}
      </Text>
    </Inline>
  );
}

const ConfluenceBylineApp = (): React.ReactElement => {
  const context = useProductContext();
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [data, setData] = useState<ConfluenceBylineDetailsResponse | null>(null);
  const [fetchError, setFetchError] = useState<string | null>(null);
  const loadRequest = useRef(0);
  const hasLoadedRef = useRef(false);

  const siteUrl = context?.siteUrl;
  const jiraImportUrl = buildJiraProjectsUrl(siteUrl, data?.primaryProjectKey);

  const loadDetails = useCallback(async (isRefresh = false) => {
    const requestId = ++loadRequest.current;
    if (isRefresh || hasLoadedRef.current) {
      setRefreshing(true);
    } else {
      setLoading(true);
    }
    setFetchError(null);

    try {
      const response = await callResolver<ConfluenceBylineDetailsResponse>('getBylineDetails', {});
      if (requestId !== loadRequest.current) return;
      hasLoadedRef.current = true;
      setData(response);
    } catch (error) {
      if (requestId !== loadRequest.current) return;
      if (!hasLoadedRef.current) {
        setData(null);
      }
      setFetchError(
        error instanceof Error
          ? error.message
          : 'DecisionTrace could not check this Confluence page right now.'
      );
    } finally {
      if (requestId === loadRequest.current) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, []);

  useEffect(() => {
    void loadDetails(false);
    return () => {
      ++loadRequest.current;
    };
  }, [loadDetails]);

  if (loading && !data) {
    return (
      <Box xcss={containerStyle}>
        <Inline space="space.150" alignBlock="center">
          <Spinner size="medium" />
          <Text>Checking DecisionTrace policy status…</Text>
        </Inline>
      </Box>
    );
  }

  if (!data?.ok || data.state === 'UNAVAILABLE') {
    return (
      <Box xcss={containerStyle}>
        <Stack space="space.150" alignInline="start">
          <SectionMessage appearance="warning" title="Policy status unavailable">
            <Text>
              {data?.error ??
                fetchError ??
                'DecisionTrace could not read this Confluence page or its policy status.'}
            </Text>
          </SectionMessage>
          <LoadingButton
            appearance="primary"
            spacing="compact"
            isLoading={refreshing}
            onClick={() => void loadDetails(true)}
          >
            Retry
          </LoadingButton>
        </Stack>
      </Box>
    );
  }

  if (data.state === 'UNTRACKED') {
    return (
      <Box xcss={containerStyle}>
        <Stack space="space.150">
          {fetchError && (
            <SectionMessage appearance="warning" title="Refresh failed">
              <Text>{fetchError}</Text>
            </SectionMessage>
          )}

          <Inline spread="space-between" alignBlock="center" shouldWrap>
            <Inline space="space.100" alignBlock="center" shouldWrap>
              <Heading as="h3">DecisionTrace</Heading>
              <Lozenge appearance="default">Not tracked</Lozenge>
            </Inline>
            <LoadingButton
              appearance="subtle"
              spacing="compact"
              isLoading={refreshing}
              onClick={() => void loadDetails(true)}
            >
              Refresh
            </LoadingButton>
          </Inline>

          <Text size="small" color="color.text.subtle">
            This Confluence page is not yet registered as an active DecisionTrace policy.
          </Text>

          {data.hasRfcStructure && (
            <SectionMessage appearance="information" title="RFC structure detected">
              <Text>
                This page appears ready for import in Jira → DecisionTrace Registry → Confluence
                import.
              </Text>
            </SectionMessage>
          )}

          {jiraImportUrl && (
            <Inline space="space.100" alignBlock="center" shouldWrap>
              <Link href={jiraImportUrl} openNewTab>
                Open Jira to import policy
              </Link>
            </Inline>
          )}
        </Stack>
      </Box>
    );
  }

  const policy = data.policy;
  if (!policy) {
    return (
      <Box xcss={containerStyle}>
        <Stack space="space.150" alignInline="start">
          <SectionMessage appearance="warning" title="Policy status unavailable">
            <Text>Active policy details were not returned for this page.</Text>
          </SectionMessage>
          <LoadingButton
            appearance="primary"
            spacing="compact"
            isLoading={refreshing}
            onClick={() => void loadDetails(true)}
          >
            Retry
          </LoadingButton>
        </Stack>
      </Box>
    );
  }

  const isSyncNeeded = data.state === 'SYNC_NEEDED';
  const activeVersionLabel =
    policy.activePageVersion !== undefined ? `v${policy.activePageVersion}` : undefined;
  const liveVersionLabel =
    policy.livePageVersion !== undefined ? `v${policy.livePageVersion}` : undefined;

  const statusBadge = isSyncNeeded
    ? {
        appearance: 'moved' as const,
        label:
          activeVersionLabel && liveVersionLabel
            ? `Sync needed · ${activeVersionLabel} → ${liveVersionLabel}`
            : activeVersionLabel
              ? `Sync needed · ${activeVersionLabel}`
              : 'Sync needed',
      }
    : {
        appearance: 'success' as const,
        label: activeVersionLabel ? `Active · ${activeVersionLabel}` : 'Active',
      };

  const revisionImpact = data.revisionImpact;
  const revisionImpactedIssues = (revisionImpact?.affectedIssues ?? [])
    .filter((item) => item.impactType !== 'STAYS_ALIGNED')
    .slice(0, 5);
  const totalRevisionImpactedCount = revisionImpact
    ? revisionImpact.invalidatedExceptionCount +
      revisionImpact.newlyConflictingCount +
      revisionImpact.continuingConflictCount +
      revisionImpact.resolvedConflictCount
    : 0;

  const visibleImpactedIssues = data.impactedIssues.slice(0, 5);
  const totalImpactedIssueCount =
    data.conflictingIssueCount + data.pendingExceptionCount + data.approvedExceptionCount;

  const graphOwners = data.graphContext.pageOwners ?? [];
  const graphContributors = data.graphContext.pageContributors ?? [];
  const graphTeams = data.graphContext.teams ?? [];
  const hasFallbackOwner = Boolean(
    isRenderableAccountId(policy.ownerAccountId) || policy.ownerDisplayName
  );
  const hasAccountabilityData =
    graphOwners.length > 0 ||
    graphContributors.length > 0 ||
    graphTeams.length > 0 ||
    hasFallbackOwner;
  const contributorNames = graphContributors
    .map((contributor) => contributor.title ?? contributor.id)
    .filter((name): name is string => Boolean(name))
    .slice(0, 5);

  return (
    <Box xcss={containerStyle}>
      <Stack space="space.150">
        {fetchError && (
          <SectionMessage appearance="warning" title="Refresh failed">
            <Text>{fetchError}</Text>
          </SectionMessage>
        )}

        {/* Header & Status Bar */}
        <Stack space="space.075">
          <Heading as="h3">{policy.title}</Heading>

          <Inline spread="space-between" alignBlock="center" shouldWrap>
            <Inline space="space.075" alignBlock="center" shouldWrap>
              <Lozenge appearance={statusBadge.appearance}>{statusBadge.label}</Lozenge>
              <Lozenge appearance="default">{formatDomainLabel(policy.domain)}</Lozenge>
              <Lozenge appearance={severityAppearance(policy.severity)}>{policy.severity}</Lozenge>
            </Inline>
            <LoadingButton
              appearance="subtle"
              spacing="compact"
              isLoading={refreshing}
              onClick={() => void loadDetails(true)}
            >
              Refresh
            </LoadingButton>
          </Inline>

          <Text size="small" color="color.text.subtle">
            {policy.constraintSummary}
          </Text>
        </Stack>

        {/* Sync Needed Warning & Live Revision Impact */}
        {isSyncNeeded && (
          <Stack space="space.100">
            <SectionMessage
              appearance="warning"
              title="Confluence page updated past active policy"
            >
              <Text>
                {activeVersionLabel && liveVersionLabel
                  ? `Active enforcement still uses ${activeVersionLabel} until a Jira administrator activates ${liveVersionLabel} in DecisionTrace Registry → Confluence import.`
                  : 'Active enforcement still uses the previously activated policy revision until a Jira administrator activates the latest page version in DecisionTrace Registry → Confluence import.'}
              </Text>
            </SectionMessage>

            {revisionImpact && revisionImpact.controlsExceededLimit && (
              <SectionMessage appearance="warning" title="Too many required control groups">
                <Text>
                  This updated page exceeds the maximum required control group limit. Simplify the
                  required controls in Confluence before activating the new revision.
                </Text>
              </SectionMessage>
            )}

            {revisionImpact && revisionImpact.controlsMissing && (
              <SectionMessage appearance="warning" title="No enforceable controls found">
                <Text>
                  The updated Confluence page does not contain any enforceable prohibited patterns
                  or required controls and cannot be activated until controls are restored.
                </Text>
              </SectionMessage>
            )}

            {revisionImpact &&
              !revisionImpact.controlsExceededLimit &&
              !revisionImpact.controlsMissing && (
                <Box xcss={cardStyle}>
                  <Stack space="space.100">
                    <Inline spread="space-between" alignBlock="center" shouldWrap>
                      <Heading as="h4">Revision impact preview</Heading>
                      {jiraImportUrl && (
                        <Link href={jiraImportUrl} openNewTab>
                          {data.primaryProjectKey
                            ? `Open Jira (${data.primaryProjectKey})`
                            : 'Open Jira Registry'}
                        </Link>
                      )}
                    </Inline>

                    <Inline space="space.150" alignBlock="center" shouldWrap>
                      <MetricPair label="Evaluated" value={revisionImpact.evaluatedIssueCount} />
                      <MetricPair
                        label="Newly need review"
                        value={revisionImpact.newlyConflictingCount}
                      />
                      <MetricPair
                        label="Exceptions invalidated"
                        value={revisionImpact.invalidatedExceptionCount}
                      />
                      {revisionImpact.continuingConflictCount > 0 && (
                        <MetricPair
                          label="Still need review"
                          value={revisionImpact.continuingConflictCount}
                        />
                      )}
                      {revisionImpact.resolvedConflictCount > 0 && (
                        <MetricPair
                          label="Now aligned"
                          value={revisionImpact.resolvedConflictCount}
                        />
                      )}
                    </Inline>

                    {revisionImpactedIssues.length > 0 ? (
                      <Stack space="space.075">
                        {revisionImpactedIssues.map((item) => {
                          const category = impactCategoryPresentation(item.impactType);
                          const issueHref = buildIssueUrl(item.issueKey, siteUrl);
                          return (
                            <Box key={item.issueKey} xcss={issueRowStyle}>
                              <Stack space="space.025">
                                <Inline space="space.075" alignBlock="center" shouldWrap>
                                  {issueHref ? (
                                    <Link href={issueHref} openNewTab>
                                      {item.issueKey}
                                    </Link>
                                  ) : (
                                    <Text size="small" weight="bold">
                                      {item.issueKey}
                                    </Text>
                                  )}
                                  <Lozenge appearance={category.appearance}>
                                    {category.label}
                                  </Lozenge>
                                  {item.invalidatedExceptionStatus && (
                                    <Lozenge appearance="moved">
                                      {item.invalidatedExceptionStatus === 'APPROVED'
                                        ? 'Prior approved exception'
                                        : 'Prior pending exception'}
                                    </Lozenge>
                                  )}
                                  <Text size="small">{item.issueSummary}</Text>
                                </Inline>
                                {item.reason && (
                                  <Text size="small" color="color.text.subtle">
                                    {item.reason}
                                  </Text>
                                )}
                              </Stack>
                            </Box>
                          );
                        })}
                        {totalRevisionImpactedCount > revisionImpactedIssues.length && (
                          <Text size="small" color="color.text.subtlest">
                            Showing {revisionImpactedIssues.length} of {totalRevisionImpactedCount}{' '}
                            impacted issues.
                          </Text>
                        )}
                      </Stack>
                    ) : (
                      <Text size="small" color="color.text.subtle">
                        No visible recent Jira issues are impacted by this pending revision.
                      </Text>
                    )}
                  </Stack>
                </Box>
              )}

            {!revisionImpact && data.revisionImpactUnavailable && (
              <Text size="small" color="color.text.subtle">
                Live revision impact preview is temporarily unavailable.
              </Text>
            )}
          </Stack>
        )}

        {/* Active Guardrails Card */}
        <Box xcss={cardStyle}>
          <Stack space="space.075">
            <Heading as="h4">Active guardrails</Heading>
            <Inline space="space.075" alignBlock="center" shouldWrap>
              <Text size="small" weight="semibold">
                Prohibited patterns:
              </Text>
              <Text size="small">{policy.forbiddenTerms.join(', ') || 'None'}</Text>
            </Inline>
            <Inline space="space.075" alignBlock="center" shouldWrap>
              <Text size="small" weight="semibold">
                Required controls:
              </Text>
              <Text size="small">{formatControlGroups(policy)}</Text>
            </Inline>
          </Stack>
        </Box>

        {/* Visible Jira Drift Status Card */}
        <Box xcss={cardStyle}>
          <Stack space="space.100">
            <Heading as="h4">Visible Jira drift status</Heading>

            {data.jiraAccessUnavailable ? (
              <Text size="small" color="color.text.subtle">
                Jira issue visibility is unavailable for this account.
              </Text>
            ) : (
              <Stack space="space.100">
                <Inline space="space.150" alignBlock="center" shouldWrap>
                  <MetricPair label="Evaluated" value={data.evaluatedJiraIssueCount} />
                  <MetricPair label="Needs review" value={data.conflictingIssueCount} />
                  <MetricPair label="Pending exceptions" value={data.pendingExceptionCount} />
                  <MetricPair label="Approved exceptions" value={data.approvedExceptionCount} />
                  {data.staleIssueCount > 0 && (
                    <MetricPair label="Stale Jira scans" value={data.staleIssueCount} />
                  )}
                </Inline>

                {visibleImpactedIssues.length > 0 ? (
                  <Stack space="space.075">
                    {visibleImpactedIssues.map((item) => {
                      const status = scanStatusPresentation(item.status, item.exceptionState);
                      const isStaleScan =
                        item.freshness === 'STALE_POLICY' || item.freshness === 'STALE_ISSUE';
                      const staleBadge = isStaleScan
                        ? freshnessPresentation(item.freshness)
                        : undefined;
                      const issueHref = buildIssueUrl(item.issueKey, siteUrl);
                      return (
                        <Box key={item.issueKey} xcss={issueRowStyle}>
                          <Stack space="space.025">
                            <Inline space="space.075" alignBlock="center" shouldWrap>
                              {issueHref ? (
                                <Link href={issueHref} openNewTab>
                                  {item.issueKey}
                                </Link>
                              ) : (
                                <Text size="small" weight="bold">
                                  {item.issueKey}
                                </Text>
                              )}
                              <Lozenge appearance={status.appearance}>{status.label}</Lozenge>
                              {staleBadge && (
                                <Lozenge appearance={staleBadge.appearance}>
                                  {staleBadge.label}
                                </Lozenge>
                              )}
                              <Text size="small">{item.issueSummary}</Text>
                            </Inline>
                            {item.reason && (
                              <Text size="small" color="color.text.subtle">
                                {item.reason}
                              </Text>
                            )}
                          </Stack>
                        </Box>
                      );
                    })}
                    {totalImpactedIssueCount > visibleImpactedIssues.length && (
                      <Text size="small" color="color.text.subtlest">
                        Showing {visibleImpactedIssues.length} of {totalImpactedIssueCount} visible
                        issues.
                      </Text>
                    )}
                  </Stack>
                ) : data.evaluatedJiraIssueCount > 0 ? (
                  <Text size="small" color="color.text.subtle">
                    No visible recent Jira issues currently drift from this policy.
                  </Text>
                ) : (
                  <Text size="small" color="color.text.subtle">
                    No visible recent Jira issues have been evaluated against this policy yet.
                  </Text>
                )}
              </Stack>
            )}
          </Stack>
        </Box>

        {/* Teamwork Graph Accountability Card */}
        {hasAccountabilityData && (
          <Box xcss={cardStyle}>
            <Stack space="space.100">
              <Heading as="h4">Teamwork Graph accountability</Heading>

              {graphOwners.length > 0 ? (
                <Inline space="space.075" alignBlock="center" shouldWrap>
                  <Text size="small" color="color.text.subtle">
                    Page owners:
                  </Text>
                  {graphOwners.slice(0, 5).map((owner) =>
                    isRenderableAccountId(owner.id) ? (
                      <User key={owner.ari} accountId={owner.id} />
                    ) : (
                      <Text key={owner.ari} size="small">
                        {owner.title ?? owner.id ?? 'Policy owner'}
                      </Text>
                    )
                  )}
                </Inline>
              ) : hasFallbackOwner ? (
                <Inline space="space.075" alignBlock="center" shouldWrap>
                  <Text size="small" color="color.text.subtle">
                    Policy owner:
                  </Text>
                  {isRenderableAccountId(policy.ownerAccountId) ? (
                    <User accountId={policy.ownerAccountId} />
                  ) : (
                    <Text size="small">{policy.ownerDisplayName}</Text>
                  )}
                </Inline>
              ) : null}

              {graphContributors.length > 0 && (
                <Inline space="space.075" alignBlock="center" shouldWrap>
                  <Text size="small" color="color.text.subtle">
                    Contributors ({graphContributors.length}):
                  </Text>
                  <Text size="small">
                    {contributorNames.length > 0
                      ? contributorNames.join(', ')
                      : `${graphContributors.length} active`}
                  </Text>
                </Inline>
              )}

              {graphTeams.length > 0 && (
                <Inline space="space.075" alignBlock="center" shouldWrap>
                  <Text size="small" color="color.text.subtle">
                    Related teams:
                  </Text>
                  <TagGroup>
                    {graphTeams.slice(0, 6).map((team) => (
                      <Tag
                        key={team.ari}
                        text={team.title ?? team.id ?? 'Atlassian Team'}
                        color="purpleLight"
                        isRemovable={false}
                      />
                    ))}
                  </TagGroup>
                </Inline>
              )}

              {data.graphContext.source === 'TEAMWORK_GRAPH' && (
                <Text size="small" color="color.text.information">
                  Resolved via 2-hop Atlassian Teamwork Graph
                </Text>
              )}
            </Stack>
          </Box>
        )}
      </Stack>
    </Box>
  );
};

ForgeReconciler.render(
  <React.StrictMode>
    <ConfluenceBylineApp />
  </React.StrictMode>
);
