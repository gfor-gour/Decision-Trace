import React, { useCallback, useEffect, useState } from 'react';
import ForgeReconciler, {
  Badge,
  Box,
  Button,
  ButtonGroup,
  DynamicTable,
  EmptyState,
  Heading,
  HelperMessage,
  Inline,
  Label,
  Link,
  LoadingButton,
  Lozenge,
  Modal,
  ModalBody,
  ModalFooter,
  ModalHeader,
  ModalTitle,
  ModalTransition,
  SectionMessage,
  SectionMessageAction,
  Select,
  Spinner,
  Stack,
  Tab,
  TabList,
  TabPanel,
  Tabs,
  Tag,
  TagGroup,
  Text,
  TextArea,
  Textfield,
  User,
  useProductContext,
  xcss,
} from '@forge/react';
import { callResolver } from './bridgeClient';
import type {
  AuditEvent,
  DecisionRecord,
  ExceptionRecord,
  MatchedDecision,
  ScanResult,
  ScanStatus,
  TeamworkGraphSummary,
} from '../types';

interface ConfluencePageSummary {
  id: string;
  title: string;
  spaceId?: string;
  status?: string;
  webUrl?: string;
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

interface SimpleActionResponse {
  ok: boolean;
  error?: string;
  scannedCount?: number;
  conflictCount?: number;
}

interface SimulationResponse {
  ok: boolean;
  status?: ScanStatus;
  evaluatedDecisionCount?: number;
  matchedDecisions?: MatchedDecision[];
  graphContext?: TeamworkGraphSummary;
  error?: string;
}

const kpiCardStyle = xcss({
  backgroundColor: 'elevation.surface.raised',
  borderColor: 'color.border',
  borderStyle: 'solid',
  borderWidth: 'border.width',
  borderRadius: 'border.radius.200',
  padding: 'space.200',
  minWidth: '160px',
});

const surfaceCardStyle = xcss({
  backgroundColor: 'elevation.surface.raised',
  borderColor: 'color.border',
  borderStyle: 'solid',
  borderWidth: 'border.width',
  borderRadius: 'border.radius.200',
  padding: 'space.200',
});

const containerStyle = xcss({
  padding: 'space.300',
});

const DOMAIN_FILTER_OPTIONS = [
  { label: 'All Domains', value: 'ALL' },
  { label: 'FinTech', value: 'FINTECH' },
  { label: 'HealthTech', value: 'HEALTHTECH' },
  { label: 'Data Privacy', value: 'DATA_PRIVACY' },
  { label: 'Security', value: 'SECURITY' },
  { label: 'Compliance', value: 'COMPLIANCE' },
  { label: 'Architecture', value: 'ARCHITECTURE' },
  { label: 'Infrastructure', value: 'INFRASTRUCTURE' },
  { label: 'General', value: 'GENERAL' },
];

const CREATE_DOMAIN_OPTIONS = DOMAIN_FILTER_OPTIONS.filter((o) => o.value !== 'ALL');

const SEVERITY_OPTIONS = [
  { label: 'HIGH (Critical Guardrail)', value: 'HIGH' },
  { label: 'MEDIUM', value: 'MEDIUM' },
  { label: 'LOW', value: 'LOW' },
];

const SAMPLE_CONFLICT_SPEC =
  'PR #418 — Add FinTech signup funnel instrumentation: emit customer PII (email, full name) directly to Mixpanel third-party analytics from onboarding-worker.ts and store patient PHI notes in Postgres without AES-256 encryption.';

const SAMPLE_ALIGNED_SPEC =
  'PR #419 — Upgrade PCI-DSS checkout service to use Stripe Vault tokenization with strict idempotency keys. Customer PII metadata is encrypted at rest with AES-256 via AWS KMS and immutable audit logs enabled.';

function formatDate(iso?: string): string {
  if (!iso) return '-';
  try {
    return new Date(iso).toLocaleString();
  } catch {
    return iso;
  }
}

function isRenderableAccountId(accountId?: string): accountId is string {
  if (!accountId) return false;
  return (
    accountId.length >= 10 &&
    !['rovo-user', 'unknown-user', 'system-trigger'].includes(accountId)
  );
}

function resolveFullUrl(url: string | undefined, siteUrl?: string): string | undefined {
  if (!url) return undefined;
  if (url.startsWith('https://')) return url;
  if (url.startsWith('/wiki/') && siteUrl) {
    return `${siteUrl.replace(/\/$/, '')}${url}`;
  }
  return undefined;
}

function buildIssueUrl(issueKey: string, siteUrl?: string): string | undefined {
  if (!siteUrl || !issueKey) return undefined;
  return `${siteUrl.replace(/\/$/, '')}/browse/${issueKey}`;
}

const ProjectPageApp = (): React.ReactElement => {
  const context = useProductContext();
  const [loading, setLoading] = useState(true);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [data, setData] = useState<DashboardResponse | null>(null);
  const [domainFilter, setDomainFilter] = useState('ALL');
  const [spaceFilter, setSpaceFilter] = useState('');
  const [banner, setBanner] = useState<{
    appearance: 'success' | 'error' | 'information';
    title: string;
    body: string;
  } | null>(null);

  // Manual register modal
  const [createOpen, setCreateOpen] = useState(false);
  const [title, setTitle] = useState('');
  const [summary, setSummary] = useState('');
  const [keywords, setKeywords] = useState('');
  const [forbiddenTerms, setForbiddenTerms] = useState('');
  const [requiredTerms, setRequiredTerms] = useState('');
  const [domain, setDomain] = useState('FINTECH');
  const [severity, setSeverity] = useState('HIGH');
  const [confluenceUrl, setConfluenceUrl] = useState('');

  // Pre-PR Simulator state
  const [simSpec, setSimSpec] = useState('');
  const [simResult, setSimResult] = useState<SimulationResponse | null>(null);

  const projectKey =
    (context?.extension as { project?: { key?: string } } | undefined)?.project?.key ??
    data?.projectKey ??
    '';
  const siteUrl = context?.siteUrl;

  const resetCreateForm = (): void => {
    setTitle('');
    setSummary('');
    setKeywords('');
    setForbiddenTerms('');
    setRequiredTerms('');
    setDomain('FINTECH');
    setSeverity('HIGH');
    setConfluenceUrl('');
  };

  const loadDashboard = useCallback(async (spaceKey?: string) => {
    setLoading(true);
    try {
      const res = await callResolver<DashboardResponse>('getDashboardData', {
        spaceKey: spaceKey || undefined,
      });
      setData(res);
      if (!res.ok && res.error) {
        setBanner({ appearance: 'error', title: 'Load Error', body: res.error });
      }
    } catch (error) {
      setBanner({
        appearance: 'error',
        title: 'Connection Error',
        body: error instanceof Error ? error.message : 'Unable to load governance dashboard.',
      });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadDashboard();
  }, [loadDashboard]);

  const handleImportPage = async (page: ConfluencePageSummary): Promise<void> => {
    setBusyKey(`import:${page.id}`);
    setBanner(null);
    try {
      const res = await callResolver<SimpleActionResponse>('importConfluenceDecision', {
        pageId: page.id,
      });
      if (res.ok) {
        setBanner({
          appearance: 'success',
          title: 'Confluence RFC Imported',
          body: `"${page.title}" was parsed deterministically and registered as an ACTIVE guardrail.`,
        });
        await loadDashboard(spaceFilter);
      } else {
        setBanner({
          appearance: 'error',
          title: 'Import Failed',
          body: res.error ?? 'Could not import page.',
        });
      }
    } catch (error) {
      setBanner({
        appearance: 'error',
        title: 'Import Failed',
        body: error instanceof Error ? error.message : 'Network error importing page.',
      });
    } finally {
      setBusyKey(null);
    }
  };

  const handleSupersede = async (decision: DecisionRecord): Promise<void> => {
    setBusyKey(`supersede:${decision.id}`);
    setBanner(null);
    try {
      const res = await callResolver<SimpleActionResponse>('supersedeDecision', {
        decisionId: decision.id,
      });
      if (res.ok) {
        setBanner({
          appearance: 'information',
          title: 'Decision Superseded',
          body: `"${decision.title}" is now marked SUPERSEDED and excluded from future drift alerts.`,
        });
        await loadDashboard(spaceFilter);
      } else {
        setBanner({
          appearance: 'error',
          title: 'Action Failed',
          body: res.error ?? 'Could not supersede decision.',
        });
      }
    } catch (error) {
      setBanner({
        appearance: 'error',
        title: 'Action Failed',
        body: error instanceof Error ? error.message : 'Network error superseding decision.',
      });
    } finally {
      setBusyKey(null);
    }
  };

  const handleResolveException = async (
    exc: ExceptionRecord,
    resolution: 'APPROVED' | 'REJECTED'
  ): Promise<void> => {
    setBusyKey(`exc:${exc.id}`);
    setBanner(null);
    try {
      const res = await callResolver<SimpleActionResponse>('resolveExceptionFromDashboard', {
        issueKey: exc.issueKey,
        exceptionId: exc.id,
        resolution,
      });
      if (res.ok) {
        setBanner({
          appearance: 'success',
          title: `Exception ${resolution}`,
          body: `Updated exception on ${exc.issueKey} and recorded immutable audit event.`,
        });
        await loadDashboard(spaceFilter);
      } else {
        setBanner({
          appearance: 'error',
          title: 'Resolution Failed',
          body: res.error ?? 'Could not resolve exception.',
        });
      }
    } catch (error) {
      setBanner({
        appearance: 'error',
        title: 'Resolution Failed',
        body: error instanceof Error ? error.message : 'Network error resolving exception.',
      });
    } finally {
      setBusyKey(null);
    }
  };

  const handleScanProject = async (): Promise<void> => {
    setBusyKey('scan-project');
    setBanner(null);
    try {
      const res = await callResolver<SimpleActionResponse>('scanProjectIssues', {
        projectKey,
      });
      if (res.ok) {
        setBanner({
          appearance: 'information',
          title: 'Project Drift Scan Complete',
          body: `Evaluated ${res.scannedCount ?? 0} recent issue(s) in ${projectKey}; detected ${res.conflictCount ?? 0} open conflict(s).`,
        });
        await loadDashboard(spaceFilter);
      } else {
        setBanner({
          appearance: 'error',
          title: 'Project Scan Failed',
          body: res.error ?? 'Could not scan project issues.',
        });
      }
    } catch (error) {
      setBanner({
        appearance: 'error',
        title: 'Project Scan Failed',
        body: error instanceof Error ? error.message : 'Network error scanning project issues.',
      });
    } finally {
      setBusyKey(null);
    }
  };

  const handleCreateManual = async (): Promise<void> => {
    setBusyKey('create-manual');
    setBanner(null);
    try {
      const res = await callResolver<SimpleActionResponse>('createDecisionManual', {
        title,
        constraintSummary: summary,
        keywords,
        forbiddenTerms,
        requiredTerms,
        domain,
        severity,
        confluenceUrl: confluenceUrl || undefined,
      });
      if (res.ok) {
        const createdTitle = title;
        setCreateOpen(false);
        resetCreateForm();
        setBanner({
          appearance: 'success',
          title: 'Decision Registered',
          body: `"${createdTitle}" is now ACTIVE in DecisionTrace.`,
        });
        await loadDashboard(spaceFilter);
      } else {
        setBanner({
          appearance: 'error',
          title: 'Creation Failed',
          body: res.error ?? 'Could not create decision.',
        });
      }
    } catch (error) {
      setBanner({
        appearance: 'error',
        title: 'Creation Failed',
        body: error instanceof Error ? error.message : 'Network error creating decision.',
      });
    } finally {
      setBusyKey(null);
    }
  };

  const handleRunSimulation = async (): Promise<void> => {
    setBusyKey('simulate');
    setSimResult(null);
    try {
      const res = await callResolver<SimulationResponse>('simulatePrePrDriftCheck', {
        specText: simSpec,
      });
      setSimResult(res);
    } catch (error) {
      setSimResult({
        ok: false,
        error: error instanceof Error ? error.message : 'Failed to run simulation.',
      });
    } finally {
      setBusyKey(null);
    }
  };

  if (loading && !data) {
    return (
      <Box xcss={containerStyle}>
        <Inline space="space.150" alignBlock="center">
          <Spinner size="large" />
          <Text>Loading DecisionTrace Governance Registry &amp; Teamwork Graph context...</Text>
        </Inline>
      </Box>
    );
  }

  const decisions = data?.decisions ?? [];
  const activeDecisions = decisions.filter((d) => d.status === 'ACTIVE');
  const filteredDecisions =
    domainFilter === 'ALL'
      ? decisions
      : decisions.filter((d) => d.domain === domainFilter);
  const scans = data?.scans ?? [];
  const conflictScans = scans.filter((s) => s.status === 'CONFLICT');
  const exceptions = data?.exceptions ?? [];
  const pendingExceptions = exceptions.filter((e) => e.status === 'PENDING');
  const auditEvents = data?.auditEvents ?? [];
  const confluencePages = data?.confluencePages ?? [];
  const graphContext = data?.graphContext;
  const registeredPageIds = new Set(
    activeDecisions.map((d) => d.confluencePageId).filter((id): id is string => Boolean(id))
  );

  const selectedDomainFilter =
    DOMAIN_FILTER_OPTIONS.find((o) => o.value === domainFilter) ?? DOMAIN_FILTER_OPTIONS[0];
  const selectedCreateDomain =
    CREATE_DOMAIN_OPTIONS.find((o) => o.value === domain) ?? CREATE_DOMAIN_OPTIONS[0];
  const selectedCreateSeverity =
    SEVERITY_OPTIONS.find((o) => o.value === severity) ?? SEVERITY_OPTIONS[0];

  return (
    <Box xcss={containerStyle}>
      <Stack space="space.250">
        {/* Header */}
        <Inline spread="space-between" alignBlock="center">
          <Stack space="space.050">
            <Heading as="h1">DecisionTrace Governance Registry</Heading>
            <Text color="color.text.subtle">
              Turn Confluence architectural &amp; compliance RFCs into live Jira guardrails,
              Teamwork Graph context, and pre-PR MCP checks.
            </Text>
          </Stack>
          <ButtonGroup>
            <LoadingButton
              appearance="subtle"
              isLoading={busyKey === 'scan-project'}
              isDisabled={busyKey !== null}
              onClick={() => void handleScanProject()}
            >
              Scan Project Issues
            </LoadingButton>
            <Button
              appearance="primary"
              onClick={() => {
                resetCreateForm();
                setCreateOpen(true);
              }}
            >
              Register Decision
            </Button>
          </ButtonGroup>
        </Inline>

        {banner && (
          <SectionMessage
            appearance={banner.appearance}
            title={banner.title}
            actions={[
              <SectionMessageAction key="dismiss" onClick={() => setBanner(null)}>
                Dismiss
              </SectionMessageAction>,
            ]}
          >
            <Text>{banner.body}</Text>
          </SectionMessage>
        )}

        {/* KPI Cards */}
        <Inline space="space.200" shouldWrap>
          <Box xcss={kpiCardStyle}>
            <Stack space="space.050">
              <Text size="small" color="color.text.subtlest">
                Active Guardrails
              </Text>
              <Heading as="h2">{activeDecisions.length}</Heading>
            </Stack>
          </Box>
          <Box xcss={kpiCardStyle}>
            <Stack space="space.050">
              <Text size="small" color="color.text.subtlest">
                Issues Evaluated
              </Text>
              <Heading as="h2">{scans.length}</Heading>
            </Stack>
          </Box>
          <Box xcss={kpiCardStyle}>
            <Stack space="space.050">
              <Text size="small" color="color.text.subtlest">
                Open Drift Conflicts
              </Text>
              <Heading as="h2">{conflictScans.length}</Heading>
            </Stack>
          </Box>
          <Box xcss={kpiCardStyle}>
            <Stack space="space.050">
              <Text size="small" color="color.text.subtlest">
                Pending Exceptions
              </Text>
              <Heading as="h2">{pendingExceptions.length}</Heading>
            </Stack>
          </Box>
          <Box xcss={kpiCardStyle}>
            <Stack space="space.075">
              <Text size="small" color="color.text.subtlest">
                Teamwork Graph
              </Text>
              <Lozenge appearance={graphContext?.echoOk ? 'success' : 'default'}>
                {graphContext?.echoOk ? 'CONNECTED' : 'FALLBACK'}
              </Lozenge>
            </Stack>
          </Box>
        </Inline>

        {/* Teamwork Graph Live Context Summary Card */}
        {graphContext && (
          <Box xcss={surfaceCardStyle}>
            <Stack space="space.100">
              <Inline spread="space-between" alignBlock="center">
                <Inline space="space.100" alignBlock="center">
                  <Heading as="h4">Teamwork Graph Organizational Context</Heading>
                  <Lozenge
                    appearance={
                      graphContext.source === 'TEAMWORK_GRAPH'
                        ? 'inprogress'
                        : graphContext.source === 'HYBRID'
                          ? 'new'
                          : 'default'
                    }
                  >
                    {graphContext.source}
                  </Lozenge>
                </Inline>
                <Text size="small" color="color.text.subtlest">
                  {graphContext.relatedPages.length} pages · {graphContext.relatedIssues.length}{' '}
                  issues · {graphContext.teams.length} teams · {graphContext.pageOwners.length}{' '}
                  RFC owners
                </Text>
              </Inline>
              <Text size="small" color="color.text.subtle">
                {graphContext.diagnosticNote}
              </Text>
              {(graphContext.teams.length > 0 || graphContext.pageOwners.length > 0) && (
                <TagGroup>
                  {graphContext.teams.map((t) => (
                    <Tag key={t.ari} text={`Team: ${t.title ?? 'Team'}`} color="purpleLight" />
                  ))}
                  {graphContext.pageOwners.map((o) => (
                    <Tag key={o.ari} text={`RFC Owner: ${o.title ?? 'Owner'}`} color="tealLight" />
                  ))}
                </TagGroup>
              )}
            </Stack>
          </Box>
        )}

        {/* Main Tabbed Workspace */}
        <Tabs id="decisiontrace-tabs">
          <TabList>
            <Tab>Decision Registry ({decisions.length})</Tab>
            <Tab>Import Confluence RFCs ({confluencePages.length})</Tab>
            <Tab>Issue Drift Monitor ({scans.length})</Tab>
            <Tab>Exceptions &amp; Audit Log ({auditEvents.length})</Tab>
            <Tab>Pre-PR Simulator &amp; MCP</Tab>
          </TabList>

          {/* TAB 1: DECISION REGISTRY */}
          <TabPanel>
            <Box paddingBlockStart="space.200">
              <Stack space="space.150">
                <Inline space="space.150" alignBlock="center">
                  <Box>
                    <Label labelFor="domain-filter">Filter by Domain</Label>
                    <Select
                      inputId="domain-filter"
                      options={DOMAIN_FILTER_OPTIONS}
                      value={selectedDomainFilter}
                      onChange={(opt) => {
                        if (opt && !Array.isArray(opt)) setDomainFilter(opt.value);
                      }}
                    />
                  </Box>
                </Inline>

                {filteredDecisions.length === 0 ? (
                  <EmptyState
                    header="No Decisions Registered"
                    description="Register a compliance guardrail manually or import existing Confluence RFC pages from the next tab."
                    primaryAction={
                      <Button
                        appearance="primary"
                        onClick={() => {
                          resetCreateForm();
                          setCreateOpen(true);
                        }}
                      >
                        Register Decision
                      </Button>
                    }
                  />
                ) : (
                  <DynamicTable
                    head={{
                      cells: [
                        { key: 'title', content: 'Decision & Policy' },
                        { key: 'domain', content: 'Domain' },
                        { key: 'severity', content: 'Severity' },
                        { key: 'status', content: 'Status' },
                        { key: 'rules', content: 'Guardrail Rules' },
                        { key: 'actions', content: 'Actions' },
                      ],
                    }}
                    rows={filteredDecisions.map((d) => {
                      const rfcHref = resolveFullUrl(d.confluenceUrl, siteUrl);
                      return {
                        key: d.id,
                        cells: [
                          {
                            key: 'title',
                            content: (
                              <Stack space="space.050">
                                <Text weight="bold">{d.title}</Text>
                                <Text size="small" color="color.text.subtle">
                                  {d.constraintSummary}
                                </Text>
                                <Inline space="space.100" alignBlock="center">
                                  {rfcHref && (
                                    <Link href={rfcHref} openNewTab>
                                      Source Confluence RFC
                                    </Link>
                                  )}
                                  {isRenderableAccountId(d.ownerAccountId) && (
                                    <User accountId={d.ownerAccountId} />
                                  )}
                                </Inline>
                              </Stack>
                            ),
                          },
                          {
                            key: 'domain',
                            content: <Lozenge appearance="default">{d.domain}</Lozenge>,
                          },
                          {
                            key: 'severity',
                            content: (
                              <Lozenge
                                appearance={
                                  d.severity === 'HIGH'
                                    ? 'removed'
                                    : d.severity === 'MEDIUM'
                                      ? 'moved'
                                      : 'default'
                                }
                              >
                                {d.severity}
                              </Lozenge>
                            ),
                          },
                          {
                            key: 'status',
                            content: (
                              <Lozenge appearance={d.status === 'ACTIVE' ? 'success' : 'default'}>
                                {d.status}
                              </Lozenge>
                            ),
                          },
                          {
                            key: 'rules',
                            content: (
                              <Stack space="space.025">
                                <Text size="small">
                                  Forbidden: {d.forbiddenTerms.join(', ') || 'None'}
                                </Text>
                                <Text size="small">
                                  Required: {d.requiredTerms.join(', ') || 'None'}
                                </Text>
                              </Stack>
                            ),
                          },
                          {
                            key: 'actions',
                            content:
                              d.status === 'ACTIVE' ? (
                                <LoadingButton
                                  appearance="subtle"
                                  spacing="compact"
                                  isLoading={busyKey === `supersede:${d.id}`}
                                  isDisabled={busyKey !== null}
                                  onClick={() => void handleSupersede(d)}
                                >
                                  Supersede
                                </LoadingButton>
                              ) : (
                                <Text size="small" color="color.text.subtlest">
                                  Archived
                                </Text>
                              ),
                          },
                        ],
                      };
                    })}
                    rowsPerPage={10}
                  />
                )}
              </Stack>
            </Box>
          </TabPanel>

          {/* TAB 2: CONFLUENCE RFC IMPORT */}
          <TabPanel>
            <Box paddingBlockStart="space.200">
              <Stack space="space.150">
                <Inline space="space.100" alignBlock="end">
                  <Box>
                    <Label labelFor="space-filter">Confluence Space Key (optional)</Label>
                    <Textfield
                      id="space-filter"
                      placeholder="e.g. COMP or SD"
                      value={spaceFilter}
                      onChange={(e) => setSpaceFilter(e.target.value)}
                    />
                  </Box>
                  <LoadingButton
                    appearance="subtle"
                    isLoading={loading}
                    onClick={() => void loadDashboard(spaceFilter)}
                  >
                    Filter Pages
                  </LoadingButton>
                </Inline>

                {confluencePages.length === 0 ? (
                  <EmptyState
                    header="No Confluence Pages Found"
                    description="Check the Confluence space key or verify Confluence permissions for DecisionTrace."
                  />
                ) : (
                  <DynamicTable
                    head={{
                      cells: [
                        { key: 'title', content: 'Confluence Page' },
                        { key: 'id', content: 'Page ID' },
                        { key: 'import', content: 'Action' },
                      ],
                    }}
                    rows={confluencePages.map((p) => {
                      const alreadyImported = registeredPageIds.has(p.id);
                      const pageHref = resolveFullUrl(p.webUrl, siteUrl);
                      return {
                        key: p.id,
                        cells: [
                          {
                            key: 'title',
                            content: pageHref ? (
                              <Link href={pageHref} openNewTab>
                                {p.title}
                              </Link>
                            ) : (
                              <Text weight="medium">{p.title}</Text>
                            ),
                          },
                          { key: 'id', content: <Text size="small">{p.id}</Text> },
                          {
                            key: 'import',
                            content: alreadyImported ? (
                              <Lozenge appearance="success">REGISTERED</Lozenge>
                            ) : (
                              <LoadingButton
                                appearance="primary"
                                spacing="compact"
                                isLoading={busyKey === `import:${p.id}`}
                                isDisabled={busyKey !== null}
                                onClick={() => void handleImportPage(p)}
                              >
                                Import as Guardrail
                              </LoadingButton>
                            ),
                          },
                        ],
                      };
                    })}
                    rowsPerPage={10}
                  />
                )}
              </Stack>
            </Box>
          </TabPanel>

          {/* TAB 3: ISSUE DRIFT MONITOR */}
          <TabPanel>
            <Box paddingBlockStart="space.200">
              {scans.length === 0 ? (
                <EmptyState
                  header="No Issues Scanned Yet"
                  description="Click 'Scan Project Issues' above or open any Jira issue to run a live Teamwork Graph conflict scan."
                  primaryAction={
                    <LoadingButton
                      appearance="primary"
                      isLoading={busyKey === 'scan-project'}
                      onClick={() => void handleScanProject()}
                    >
                      Scan Project Issues
                    </LoadingButton>
                  }
                />
              ) : (
                <DynamicTable
                  head={{
                    cells: [
                      { key: 'issue', content: 'Issue' },
                      { key: 'status', content: 'Governance Status' },
                      { key: 'conflicts', content: 'Conflicts' },
                      { key: 'source', content: 'Context Source' },
                      { key: 'scannedAt', content: 'Last Scanned' },
                    ],
                  }}
                  rows={scans.map((s) => {
                    const issueHref = buildIssueUrl(s.issueKey, siteUrl);
                    const statusLabel =
                      s.status === 'EXCEPTION'
                        ? s.exceptionState === 'APPROVED'
                          ? 'EXCEPTION APPROVED'
                          : 'EXCEPTION PENDING'
                        : s.status;
                    return {
                      key: s.issueKey,
                      cells: [
                        {
                          key: 'issue',
                          content: (
                            <Stack space="space.025">
                              {issueHref ? (
                                <Link href={issueHref} openNewTab>
                                  {s.issueKey}
                                </Link>
                              ) : (
                                <Text weight="bold">{s.issueKey}</Text>
                              )}
                              <Text size="small" color="color.text.subtle">
                                {s.issueSummary ?? ''}
                              </Text>
                            </Stack>
                          ),
                        },
                        {
                          key: 'status',
                          content: (
                            <Lozenge
                              appearance={
                                s.status === 'ALIGNED'
                                  ? 'success'
                                  : s.status === 'CONFLICT'
                                    ? 'removed'
                                    : s.exceptionState === 'APPROVED'
                                      ? 'inprogress'
                                      : 'moved'
                              }
                            >
                              {statusLabel}
                            </Lozenge>
                          ),
                        },
                        {
                          key: 'conflicts',
                          content: (
                            <Text>
                              {s.matchedDecisions.length === 0
                                ? 'None'
                                : s.matchedDecisions.map((m) => m.decisionTitle).join('; ')}
                            </Text>
                          ),
                        },
                        {
                          key: 'source',
                          content: <Lozenge appearance="default">{s.graphContext.source}</Lozenge>,
                        },
                        {
                          key: 'scannedAt',
                          content: <Text size="small">{formatDate(s.scannedAt)}</Text>,
                        },
                      ],
                    };
                  })}
                  rowsPerPage={10}
                />
              )}
            </Box>
          </TabPanel>

          {/* TAB 4: EXCEPTIONS & AUDIT LOG */}
          <TabPanel>
            <Box paddingBlockStart="space.200">
              <Stack space="space.250">
                <Stack space="space.100">
                  <Heading as="h3">Exception Requests ({exceptions.length})</Heading>
                  {exceptions.length === 0 ? (
                    <Text color="color.text.subtlest">No compliance exceptions requested yet.</Text>
                  ) : (
                    <DynamicTable
                      head={{
                        cells: [
                          { key: 'issue', content: 'Issue' },
                          { key: 'decision', content: 'Decision' },
                          { key: 'justification', content: 'Justification' },
                          { key: 'status', content: 'Status' },
                          { key: 'actions', content: 'Review' },
                        ],
                      }}
                      rows={exceptions.map((e) => {
                        const issueHref = buildIssueUrl(e.issueKey, siteUrl);
                        return {
                          key: e.id,
                          cells: [
                            {
                              key: 'issue',
                              content: issueHref ? (
                                <Link href={issueHref} openNewTab>
                                  {e.issueKey}
                                </Link>
                              ) : (
                                <Text weight="bold">{e.issueKey}</Text>
                              ),
                            },
                            { key: 'decision', content: <Text>{e.decisionTitle}</Text> },
                            {
                              key: 'justification',
                              content: <Text size="small">{e.justification}</Text>,
                            },
                            {
                              key: 'status',
                              content: (
                                <Lozenge
                                  appearance={
                                    e.status === 'APPROVED'
                                      ? 'success'
                                      : e.status === 'REJECTED'
                                        ? 'removed'
                                        : 'moved'
                                  }
                                >
                                  {e.status}
                                </Lozenge>
                              ),
                            },
                            {
                              key: 'actions',
                              content:
                                e.status === 'PENDING' ? (
                                  <ButtonGroup>
                                    <LoadingButton
                                      appearance="primary"
                                      spacing="compact"
                                      isLoading={busyKey === `exc:${e.id}`}
                                      isDisabled={busyKey !== null}
                                      onClick={() => void handleResolveException(e, 'APPROVED')}
                                    >
                                      Approve
                                    </LoadingButton>
                                    <Button
                                      appearance="danger"
                                      spacing="compact"
                                      isDisabled={busyKey !== null}
                                      onClick={() => void handleResolveException(e, 'REJECTED')}
                                    >
                                      Reject
                                    </Button>
                                  </ButtonGroup>
                                ) : (
                                  <Text size="small" color="color.text.subtlest">
                                    Resolved {formatDate(e.resolvedAt)}
                                  </Text>
                                ),
                            },
                          ],
                        };
                      })}
                      rowsPerPage={8}
                    />
                  )}
                </Stack>

                <Stack space="space.100">
                  <Heading as="h3">Immutable Governance Audit Trail ({auditEvents.length})</Heading>
                  {auditEvents.length === 0 ? (
                    <Text color="color.text.subtlest">No audit events recorded yet.</Text>
                  ) : (
                    <DynamicTable
                      head={{
                        cells: [
                          { key: 'time', content: 'Timestamp' },
                          { key: 'event', content: 'Event' },
                          { key: 'issue', content: 'Issue' },
                          { key: 'decision', content: 'Decision' },
                          { key: 'actor', content: 'Actor' },
                        ],
                      }}
                      rows={auditEvents.map((ev) => {
                        const issueHref = ev.issueKey
                          ? buildIssueUrl(ev.issueKey, siteUrl)
                          : undefined;
                        return {
                          key: ev.id,
                          cells: [
                            {
                              key: 'time',
                              content: <Text size="small">{formatDate(ev.timestamp)}</Text>,
                            },
                            {
                              key: 'event',
                              content: <Lozenge appearance="default">{ev.eventType}</Lozenge>,
                            },
                            {
                              key: 'issue',
                              content:
                                ev.issueKey && issueHref ? (
                                  <Link href={issueHref} openNewTab>
                                    {ev.issueKey}
                                  </Link>
                                ) : (
                                  <Text>{ev.issueKey ?? '-'}</Text>
                                ),
                            },
                            {
                              key: 'decision',
                              content: (
                                <Text>{ev.decisionTitle ?? ev.decisionId ?? '-'}</Text>
                              ),
                            },
                            {
                              key: 'actor',
                              content: isRenderableAccountId(ev.actorAccountId) ? (
                                <User accountId={ev.actorAccountId} />
                              ) : (
                                <Text size="small">
                                  {ev.actorDisplayName ?? ev.actorAccountId}
                                </Text>
                              ),
                            },
                          ],
                        };
                      })}
                      rowsPerPage={10}
                    />
                  )}
                </Stack>
              </Stack>
            </Box>
          </TabPanel>

          {/* TAB 5: PRE-PR DRIFT SIMULATOR & ATLASSIAN MCP */}
          <TabPanel>
            <Box paddingBlockStart="space.200">
              <Stack space="space.200">
                <SectionMessage
                  appearance="information"
                  title="Shift-Left Compliance via Atlassian MCP (rovo:mcp)"
                >
                  <Text>
                    External AI coding agents (Claude Code, Cursor, Rovo Studio) can invoke the
                    exact same deterministic DecisionTrace engine before opening a PR using the
                    app&apos;s Forge MCP endpoint (enable under Atlassian Administration → Apps →
                    Sites → Connected apps). Test any PR diff or feature spec live below:
                  </Text>
                </SectionMessage>

                <Box xcss={surfaceCardStyle}>
                  <Stack space="space.150">
                    <Inline spread="space-between" alignBlock="center" shouldWrap>
                      <Label labelFor="sim-spec">
                        Paste a PR Diff, Architecture Proposal, or Feature Spec
                      </Label>
                      <ButtonGroup>
                        <Button
                          appearance="subtle"
                          spacing="compact"
                          onClick={() => setSimSpec(SAMPLE_CONFLICT_SPEC)}
                        >
                          Load FinTech/HealthTech Conflict Sample
                        </Button>
                        <Button
                          appearance="subtle"
                          spacing="compact"
                          onClick={() => setSimSpec(SAMPLE_ALIGNED_SPEC)}
                        >
                          Load Compliant PCI-DSS Sample
                        </Button>
                      </ButtonGroup>
                    </Inline>
                    <TextArea
                      id="sim-spec"
                      placeholder="Paste proposed code changes, data pipeline design, or ticket draft..."
                      value={simSpec}
                      onChange={(e) => setSimSpec(e.target.value)}
                      minimumRows={5}
                    />
                    <Inline space="space.100" alignBlock="center">
                      <LoadingButton
                        appearance="primary"
                        isLoading={busyKey === 'simulate'}
                        isDisabled={simSpec.trim().length < 10 || busyKey !== null}
                        onClick={() => void handleRunSimulation()}
                      >
                        Run Pre-PR Conflict Check
                      </LoadingButton>
                      <Text size="small" color="color.text.subtlest">
                        Evaluates against {activeDecisions.length} active guardrail(s) + Teamwork
                        Graph context.
                      </Text>
                    </Inline>
                  </Stack>
                </Box>

                {simResult && !simResult.ok && (
                  <SectionMessage appearance="error" title="Simulation Error">
                    <Text>{simResult.error ?? 'Unable to evaluate specification.'}</Text>
                  </SectionMessage>
                )}

                {simResult && simResult.ok && (
                  <Stack space="space.150">
                    <SectionMessage
                      appearance={simResult.status === 'ALIGNED' ? 'success' : 'error'}
                      title={
                        simResult.status === 'ALIGNED'
                          ? 'ALIGNED — Safe to Open PR'
                          : `CONFLICT DETECTED (${simResult.matchedDecisions?.length ?? 0} violation(s)) — Block PR`
                      }
                    >
                      <Text>
                        Evaluated {simResult.evaluatedDecisionCount ?? 0} active decision(s) via{' '}
                        {simResult.graphContext?.source ?? 'WORKSPACE'}.
                      </Text>
                    </SectionMessage>

                    {(simResult.matchedDecisions ?? []).map((m) => (
                      <Box key={m.decisionId} xcss={surfaceCardStyle}>
                        <Stack space="space.075">
                          <Inline spread="space-between" alignBlock="center">
                            <Inline space="space.100" alignBlock="center">
                              <Lozenge appearance={m.severity === 'HIGH' ? 'removed' : 'moved'}>
                                {m.severity}
                              </Lozenge>
                              <Text weight="bold">{m.decisionTitle}</Text>
                            </Inline>
                            <Badge appearance="important">{m.confidenceScore}%</Badge>
                          </Inline>
                          <Text>{m.reason}</Text>
                          {m.graphProvenance && (
                            <Text size="small" color="color.text.information">
                              {m.graphProvenance}
                            </Text>
                          )}
                        </Stack>
                      </Box>
                    ))}
                  </Stack>
                )}
              </Stack>
            </Box>
          </TabPanel>
        </Tabs>

        {/* Manual Register Decision Modal */}
        <ModalTransition>
          {createOpen && (
            <Modal
              onClose={() => {
                setCreateOpen(false);
                resetCreateForm();
              }}
              width="medium"
            >
              <ModalHeader>
                <ModalTitle>Register Organizational Decision</ModalTitle>
              </ModalHeader>
              <ModalBody>
                <Stack space="space.150">
                  <Box>
                    <Label labelFor="m-title">Decision Title</Label>
                    <Textfield
                      id="m-title"
                      placeholder="e.g. RFC-001: PII Encryption & Analytics Prohibition"
                      value={title}
                      onChange={(e) => setTitle(e.target.value)}
                    />
                  </Box>
                  <Box>
                    <Label labelFor="m-summary">Constraint Summary</Label>
                    <TextArea
                      id="m-summary"
                      placeholder="Describe the mandatory compliance or architectural rule..."
                      value={summary}
                      onChange={(e) => setSummary(e.target.value)}
                      minimumRows={3}
                    />
                  </Box>
                  <Inline space="space.150">
                    <Box>
                      <Label labelFor="m-domain">Domain</Label>
                      <Select
                        inputId="m-domain"
                        options={CREATE_DOMAIN_OPTIONS}
                        value={selectedCreateDomain}
                        onChange={(opt) => {
                          if (opt && !Array.isArray(opt)) setDomain(opt.value);
                        }}
                      />
                    </Box>
                    <Box>
                      <Label labelFor="m-severity">Severity</Label>
                      <Select
                        inputId="m-severity"
                        options={SEVERITY_OPTIONS}
                        value={selectedCreateSeverity}
                        onChange={(opt) => {
                          if (opt && !Array.isArray(opt)) setSeverity(opt.value);
                        }}
                      />
                    </Box>
                  </Inline>
                  <Box>
                    <Label labelFor="m-keywords">Topic Keywords (comma-separated)</Label>
                    <Textfield
                      id="m-keywords"
                      placeholder="pii, customer data, telemetry, analytics"
                      value={keywords}
                      onChange={(e) => setKeywords(e.target.value)}
                    />
                  </Box>
                  <Box>
                    <Label labelFor="m-forbidden">Forbidden Patterns (comma-separated)</Label>
                    <Textfield
                      id="m-forbidden"
                      placeholder="mixpanel, third-party analytics, plaintext, md5"
                      value={forbiddenTerms}
                      onChange={(e) => setForbiddenTerms(e.target.value)}
                    />
                  </Box>
                  <Box>
                    <Label labelFor="m-required">Required Guardrails (comma-separated)</Label>
                    <Textfield
                      id="m-required"
                      placeholder="aes-256, kms, encrypted at rest"
                      value={requiredTerms}
                      onChange={(e) => setRequiredTerms(e.target.value)}
                    />
                  </Box>
                  <Box>
                    <Label labelFor="m-url">Confluence RFC URL (optional)</Label>
                    <Textfield
                      id="m-url"
                      placeholder="https://your-site.atlassian.net/wiki/spaces/COMP/pages/..."
                      value={confluenceUrl}
                      onChange={(e) => setConfluenceUrl(e.target.value)}
                    />
                    <HelperMessage>Must be a valid https:// URL or /wiki/... path.</HelperMessage>
                  </Box>
                </Stack>
              </ModalBody>
              <ModalFooter>
                <Button
                  appearance="subtle"
                  onClick={() => {
                    setCreateOpen(false);
                    resetCreateForm();
                  }}
                >
                  Cancel
                </Button>
                <LoadingButton
                  appearance="primary"
                  isLoading={busyKey === 'create-manual'}
                  isDisabled={!title.trim() || !summary.trim() || busyKey !== null}
                  onClick={() => void handleCreateManual()}
                >
                  Register Guardrail
                </LoadingButton>
              </ModalFooter>
            </Modal>
          )}
        </ModalTransition>
      </Stack>
    </Box>
  );
};

ForgeReconciler.render(
  <React.StrictMode>
    <ProjectPageApp />
  </React.StrictMode>
);
