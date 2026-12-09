import React, { useCallback, useEffect, useRef, useState } from 'react';
import ForgeReconciler, {
  Box,
  Button,
  ButtonGroup,
  Code,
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
import {
  DecisionEvidence,
  DecisionSource,
  displayScanStatus,
  exceptionStatusPresentation,
  formatAuditEventLabel,
  formatControlGroups,
  formatDomainLabel,
  freshnessPresentation,
  impactCategoryPresentation,
  isRenderableAccountId,
  resolveFullUrl,
  scanStatusPresentation,
  severityAppearance,
} from './scanPresentation';
import type { PolicyImpactSummary } from '../services/policyImpactService';
import type {
  AuditEvent,
  DecisionDomain,
  DecisionRecord,
  DecisionSeverity,
  ExceptionRecord,
  MatchedDecision,
  RequiredControlMode,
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
  graphContext?: TeamworkGraphSummary;
  viewerAccountId?: string;
  canManagePolicies?: boolean;
  canResolveExceptionIds?: string[];
  withdrawableExceptionIds?: string[];
  coverageNote?: string;
  staleScanCount?: number;
  mcpStatus?: { readOnly: boolean; tools: string[] };
  error?: string;
}

interface SimpleActionResponse {
  ok: boolean;
  error?: string;
  scannedCount?: number;
  conflictCount?: number;
  failedCount?: number;
  scans?: ScanResult[];
  message?: string;
}

interface LoadStarterPoliciesResponse {
  ok: boolean;
  error?: string;
  message?: string;
  createdCount?: number;
  skippedCount?: number;
  alreadyLoaded?: boolean;
}

interface PolicyPreview {
  title: string;
  constraintSummary: string;
  keywords: string[];
  forbiddenTerms: string[];
  requiredTerms: string[];
  requiredControlGroups?: string[][];
  requiredControlMode?: DecisionRecord['requiredControlMode'];
  domain: DecisionDomain;
  severity: DecisionSeverity;
  ownerAccountId?: string;
  confluencePageVersion?: number;
  existingDecisionId?: string;
  existingDecisionRevision?: string;
  existingPageVersion?: number;
  requiredControlsExceededLimit?: boolean;
}

interface PreviewResponse {
  ok: boolean;
  preview?: PolicyPreview;
  impact?: PolicyImpactSummary;
  impactUnavailable?: boolean;
  impactSkippedReason?: string;
  error?: string;
}

interface SimulationResponse {
  ok: boolean;
  status?: ScanStatus;
  evaluatedDecisionCount?: number;
  matchedDecisions?: MatchedDecision[];
  graphContext?: TeamworkGraphSummary;
  coverageNote?: string;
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

const REQUIRED_CONTROL_MODE_OPTIONS: { label: string; value: RequiredControlMode }[] = [
  { label: 'All listed controls required', value: 'ALL' },
  { label: 'Any single control satisfies', value: 'ANY' },
];

const SAMPLE_CONFLICT_SPEC =
  'Send customer onboarding PII (email and phone) to an external event collector (Mixpanel) for funnel metrics without encryption.';

const SAMPLE_ALIGNED_SPEC =
  'Record customer onboarding events in the internal analytics pipeline in eu-central-1 with pseudonymization, encrypted at rest with AES-256 and KMS, without using any external event collector.';

const IMPORT_TAB_INDEX = 1;

function formatDate(iso?: string): string {
  if (!iso) return '-';
  try {
    return new Date(iso).toLocaleString();
  } catch {
    return iso;
  }
}

const ISSUE_KEY_SAFE_RE = /^[A-Z][A-Z0-9_]{1,49}-\d{1,10}$/i;
const STARTER_PACK_TITLES = new Set([
  'starter: pii encryption & third-party analytics prohibition',
  'starter: hipaa patient phi storage & audit trail mandate',
  'starter: pci-dss cardholder tokenization & idempotent payments',
]);

function normalizeHttpsOrigin(siteUrl?: string): string | undefined {
  if (!siteUrl) return undefined;
  try {
    const parsed = new URL(siteUrl.trim());
    return parsed.protocol === 'https:' ? parsed.origin : undefined;
  } catch {
    return undefined;
  }
}

function buildIssueUrl(issueKey: string, siteUrl?: string): string | undefined {
  const origin = normalizeHttpsOrigin(siteUrl);
  const trimmedKey = issueKey.trim();
  if (!origin || !ISSUE_KEY_SAFE_RE.test(trimmedKey)) return undefined;
  return `${origin}/browse/${encodeURIComponent(trimmedKey)}`;
}

function prGatePresentation(status: ScanStatus): {
  label: string;
  appearance: 'success' | 'removed' | 'moved' | 'default';
} {
  if (status === 'CONFLICT') return { label: 'Recommend holding PR', appearance: 'removed' };
  if (status === 'ALIGNED') return { label: 'Ready for PR', appearance: 'success' };
  if (status === 'NO_POLICIES') return { label: 'No policies active', appearance: 'default' };
  return { label: 'Check unavailable', appearance: 'moved' };
}

function isStarterPackDecision(d: DecisionRecord): boolean {
  return (
    !d.confluencePageId &&
    (d.sourceTag === 'STARTER_PACK' || STARTER_PACK_TITLES.has(d.title.trim().toLowerCase()))
  );
}

const ProjectPageApp = (): React.ReactElement => {
  const context = useProductContext();
  const [loading, setLoading] = useState(true);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [data, setData] = useState<DashboardResponse | null>(null);
  const loadRequest = useRef(0);
  const [selectedTab, setSelectedTab] = useState(0);
  const [domainFilter, setDomainFilter] = useState('ALL');
  const [spaceFilter, setSpaceFilter] = useState('');
  const [importDraft, setImportDraft] = useState<{
    page: ConfluencePageSummary;
    preview: PolicyPreview;
    impact?: PolicyImpactSummary;
    impactUnavailable?: boolean;
    impactSkippedReason?: string;
  } | null>(null);
  const [banner, setBanner] = useState<{
    appearance: 'success' | 'error' | 'information';
    title: string;
    body: string;
  } | null>(null);
  const [modalError, setModalError] = useState<string | null>(null);

  // Manual register modal
  const [createOpen, setCreateOpen] = useState(false);
  const [title, setTitle] = useState('');
  const [summary, setSummary] = useState('');
  const [keywords, setKeywords] = useState('');
  const [forbiddenTerms, setForbiddenTerms] = useState('');
  const [requiredTerms, setRequiredTerms] = useState('');
  const [requiredControlMode, setRequiredControlMode] = useState<RequiredControlMode>('ALL');
  const [domain, setDomain] = useState('FINTECH');
  const [severity, setSeverity] = useState('HIGH');
  const [confluenceUrl, setConfluenceUrl] = useState('');

  // Pre-PR Simulator state
  const [simSpec, setSimSpec] = useState('');
  const [simResult, setSimResult] = useState<SimulationResponse | null>(null);

  const updateSpec = (value: string): void => {
    setSimSpec(value);
    setSimResult(null);
  };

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
    setRequiredControlMode('ALL');
    setDomain('FINTECH');
    setSeverity('HIGH');
    setConfluenceUrl('');
    setModalError(null);
  };

  const closeCreateModal = (): void => {
    setCreateOpen(false);
    resetCreateForm();
  };

  const loadDashboard = useCallback(async (spaceKey?: string) => {
    const requestId = ++loadRequest.current;
    setLoading(true);
    try {
      const res = await callResolver<DashboardResponse>('getDashboardData', {
        spaceKey: spaceKey || undefined,
      });
      if (requestId !== loadRequest.current) return;
      setData(res);
      if (!res.ok && res.error) {
        setBanner({ appearance: 'error', title: 'Load Error', body: res.error });
      }
    } catch (error) {
      if (requestId !== loadRequest.current) return;
      setBanner({
        appearance: 'error',
        title: 'Connection Error',
        body: error instanceof Error ? error.message : 'Unable to load governance dashboard.',
      });
    } finally {
      if (requestId === loadRequest.current) {
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    void loadDashboard();
    return () => {
      ++loadRequest.current;
    };
  }, [loadDashboard]);

  const handlePreviewPage = async (page: ConfluencePageSummary): Promise<void> => {
    setBusyKey(`preview:${page.id}`);
    setBanner(null);
    setModalError(null);
    try {
      const res = await callResolver<PreviewResponse>('previewConfluenceDecision', { pageId: page.id });
      if (res.ok && res.preview) {
        setImportDraft({
          page,
          preview: res.preview,
          impact: res.impact,
          impactUnavailable: res.impactUnavailable,
          impactSkippedReason: res.impactSkippedReason,
        });
      } else {
        setBanner({
          appearance: 'error',
          title: 'Policy preview unavailable',
          body: res.error ?? 'Could not preview the Confluence page.',
        });
      }
    } catch {
      setBanner({
        appearance: 'error',
        title: 'Policy preview unavailable',
        body: 'Could not preview the Confluence page. Try again.',
      });
    } finally {
      setBusyKey(null);
    }
  };

  const handleImportPage = async (): Promise<void> => {
    if (!importDraft) return;
    const { page, preview } = importDraft;
    const refresh = Boolean(preview.existingDecisionId);
    setBusyKey(`import:${page.id}`);
    setModalError(null);
    try {
      const res = await callResolver<SimpleActionResponse>('importConfluenceDecision', {
        pageId: page.id,
        expectedPageVersion: preview.confluencePageVersion,
        expectedExistingDecisionId: preview.existingDecisionId ?? null,
        expectedExistingDecisionRevision: preview.existingDecisionRevision,
        refresh,
      });
      if (res.ok) {
        setImportDraft(null);
        setModalError(null);
        setBanner({
          appearance: 'success',
          title: refresh ? 'Policy version updated' : 'Policy activated',
          body: res.message ?? `“${preview.title}” will be used in future checks.`,
        });
        await loadDashboard(spaceFilter);
      } else {
        setModalError(res.error ?? 'Review the latest Confluence page and try again.');
      }
    } catch {
      setModalError('Could not activate the policy. Review the source and try again.');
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
          title: 'Policy superseded',
          body: `“${decision.title}” is now marked SUPERSEDED and excluded from future drift alerts.`,
        });
        await loadDashboard(spaceFilter);
      } else {
        setBanner({
          appearance: 'error',
          title: 'Action Failed',
          body: res.error ?? 'Could not supersede policy.',
        });
      }
    } catch (error) {
      setBanner({
        appearance: 'error',
        title: 'Action Failed',
        body: error instanceof Error ? error.message : 'Network error superseding policy.',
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
          title: resolution === 'APPROVED' ? 'Exception approved' : 'Exception rejected',
          body: res.message ?? `Recorded the review for ${exc.issueKey} in the audit trail.`,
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

  const handleWithdrawException = async (exc: ExceptionRecord): Promise<void> => {
    setBusyKey(`withdraw:${exc.id}`);
    setBanner(null);
    try {
      const res = await callResolver<SimpleActionResponse>('withdrawException', {
        issueKey: exc.issueKey,
        exceptionId: exc.id,
      });
      if (res.ok) {
        setBanner({
          appearance: 'information',
          title: 'Exception request withdrawn',
          body: res.message ?? `Withdrew your exception request for ${exc.issueKey}.`,
        });
        await loadDashboard(spaceFilter);
      } else {
        setBanner({
          appearance: 'error',
          title: 'Withdrawal Failed',
          body: res.error ?? 'Could not withdraw the exception request.',
        });
      }
    } catch (error) {
      setBanner({
        appearance: 'error',
        title: 'Withdrawal Failed',
        body: error instanceof Error ? error.message : 'Network error withdrawing exception.',
      });
    } finally {
      setBusyKey(null);
    }
  };

  const handleScanProject = async (targetIssueKeys?: string[]): Promise<void> => {
    setBusyKey('scan-project');
    setBanner(null);
    try {
      const res = await callResolver<SimpleActionResponse>('scanProjectIssues', {
        projectKey,
        ...(targetIssueKeys && targetIssueKeys.length > 0 ? { issueKeys: targetIssueKeys } : {}),
      });
      if (res.ok) {
        if (res.scans) {
          const newScans = res.scans;
          const checkedKeys = new Set(newScans.map((scan) => scan.issueKey));
          const returnedCoverageNote = newScans.find((scan) => scan.coverageNote)?.coverageNote;
          setData((current) => {
            if (!current) return current;
            const mergedScans = [
              ...newScans,
              ...current.scans.filter((scan) => !checkedKeys.has(scan.issueKey)),
            ].sort((left, right) => right.scannedAt.localeCompare(left.scannedAt));
            const remainingStale = mergedScans.filter(
              (scan) => scan.freshness === 'STALE_POLICY' || scan.freshness === 'STALE_ISSUE'
            ).length;
            return {
              ...current,
              scans: mergedScans,
              staleScanCount: remainingStale,
              ...(returnedCoverageNote !== undefined ? { coverageNote: returnedCoverageNote } : {}),
            };
          });
        }
        const scannedCount = res.scannedCount ?? 0;
        const conflictCount = res.conflictCount ?? 0;
        const failedCount = res.failedCount ?? 0;
        setBanner({
          appearance: 'information',
          title: 'Recent issue check complete',
          body: `Checked ${scannedCount} ${scannedCount === 1 ? 'issue' : 'issues'} and found ${conflictCount} that ${conflictCount === 1 ? 'needs' : 'need'} review.${
            failedCount ? ` The check was unavailable for ${failedCount} ${failedCount === 1 ? 'issue' : 'issues'}.` : ''
          }`,
        });
        setSelectedTab(2);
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

  const handleLoadStarterPolicies = async (): Promise<void> => {
    if (busyKey !== null || loading) return;
    setBusyKey('starter');
    setBanner(null);
    try {
      const res = await callResolver<LoadStarterPoliciesResponse>('loadStarterPolicies');
      if (!res.ok) {
        setBanner({
          appearance: 'error',
          title: 'Could not load starter policies',
          body: res.error || 'Unable to load starter compliance policies. Try again.',
        });
        return;
      }
      await loadDashboard(spaceFilter);
      if (res.createdCount && res.createdCount > 0) {
        const policyLabel =
          res.createdCount === 1 ? 'starter compliance policy' : 'starter compliance policies';
        const verb = res.createdCount === 1 ? 'is' : 'are';
        setBanner({
          appearance: 'success',
          title: 'Starter policies loaded',
          body: `${res.createdCount} ${policyLabel} (FinTech PCI-DSS, HealthTech HIPAA, and Data Privacy PII) ${verb} now active. Click Check recent issues, open any Jira issue, or test Pre-PR check—and import a Confluence RFC anytime to preview Policy-Change Impact.`,
        });
      } else {
        setBanner({
          appearance: 'information',
          title: 'Starter policies already active',
          body: res.message || 'Starter policies are already active in this registry.',
        });
      }
    } catch (error) {
      setBanner({
        appearance: 'error',
        title: 'Could not load starter policies',
        body:
          error instanceof Error
            ? error.message
            : 'Unable to load starter compliance policies. Try again.',
      });
    } finally {
      setBusyKey(null);
    }
  };

  const handleArchiveStarterPolicies = async (): Promise<void> => {
    if (busyKey !== null || loading) return;
    setBusyKey('archive-starter');
    setBanner(null);
    try {
      const res = await callResolver<{
        ok: boolean;
        archivedCount?: number;
        alreadyEmpty?: boolean;
        message?: string;
        error?: string;
      }>('archiveStarterPolicies', {});
      if (!res.ok) {
        setBanner({
          appearance: 'error',
          title: 'Could not archive starter policies',
          body: res.error || 'Unable to archive starter policies. Try again.',
        });
        return;
      }
      await loadDashboard(spaceFilter);
      if (res.alreadyEmpty || !res.archivedCount) {
        setBanner({
          appearance: 'information',
          title: 'No starter policies to archive',
          body: res.message || 'No active starter policies were found to archive.',
        });
      } else {
        setBanner({
          appearance: 'success',
          title: 'Starter policies archived',
          body:
            res.message ||
            `Archived ${res.archivedCount} starter ${res.archivedCount === 1 ? 'policy' : 'policies'}.`,
        });
      }
    } catch (error) {
      setBanner({
        appearance: 'error',
        title: 'Could not archive starter policies',
        body:
          error instanceof Error
            ? error.message
            : 'Unable to archive starter policies. Try again.',
      });
    } finally {
      setBusyKey(null);
    }
  };

  const handleCreateManual = async (): Promise<void> => {
    setBusyKey('create-manual');
    setModalError(null);
    try {
      const res = await callResolver<SimpleActionResponse>('createDecisionManual', {
        title,
        constraintSummary: summary,
        keywords: keywords.trim() || undefined,
        forbiddenTerms,
        requiredTerms,
        requiredControlMode,
        domain,
        severity,
        confluenceUrl: confluenceUrl || undefined,
      });
      if (res.ok) {
        const createdTitle = title;
        closeCreateModal();
        setBanner({
          appearance: 'success',
          title: 'Policy activated',
          body: `“${createdTitle}” is now active in DecisionTrace.`,
        });
        await loadDashboard(spaceFilter);
      } else {
        setModalError(res.error ?? 'Could not activate the policy.');
      }
    } catch (error) {
      setModalError(
        error instanceof Error ? error.message : 'Network error activating policy.'
      );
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
          <Text>Loading project policy checks…</Text>
        </Inline>
      </Box>
    );
  }

  const decisions = data?.decisions ?? [];
  const activeDecisions = decisions.filter((d) => d.status === 'ACTIVE');
  const activeStarterDecisions = activeDecisions.filter(isStarterPackDecision);
  const decisionsById = new Map(decisions.map((d) => [d.id, d]));
  const activeDecisionsById = new Map(activeDecisions.map((d) => [d.id, d]));
  const filteredDecisions =
    domainFilter === 'ALL'
      ? decisions
      : decisions.filter((d) => d.domain === domainFilter);
  const scans = data?.scans ?? [];
  const conflictScans = scans.filter((scan) => scan.status === 'CONFLICT');
  const staleIssueKeys = scans
    .filter((scan) => scan.freshness === 'STALE_POLICY' || scan.freshness === 'STALE_ISSUE')
    .map((scan) => scan.issueKey);
  const staleScanCount = data?.staleScanCount ?? staleIssueKeys.length;
  const exceptions = data?.exceptions ?? [];
  const nowMs = Date.now();
  const isExceptionExpired = (exception: ExceptionRecord): boolean =>
    Boolean(exception.expiresAt && Date.parse(exception.expiresAt) <= nowMs);
  const isExceptionSuperseded = (exception: ExceptionRecord): boolean => {
    if (exception.status !== 'APPROVED' && exception.status !== 'PENDING') return false;
    const activeDecision = activeDecisionsById.get(exception.decisionId);
    const recordedDecision = decisionsById.get(exception.decisionId);
    return Boolean(
      (activeDecision &&
        exception.decisionRevision &&
        exception.decisionRevision !== activeDecision.updatedAt) ||
        recordedDecision?.status === 'SUPERSEDED'
    );
  };
  const pendingExceptions = exceptions.filter(
    (exception) =>
      exception.status === 'PENDING' &&
      !isExceptionExpired(exception) &&
      !isExceptionSuperseded(exception)
  );
  const auditEvents = data?.auditEvents ?? [];
  const confluencePages = data?.confluencePages ?? [];
  const graphContext = data?.graphContext;
  const mcpStatus = data?.mcpStatus ?? {
    readOnly: true,
    tools: ['check-decision-conflicts', 'list-active-decisions'],
  };
  const viewerAccountId = data?.viewerAccountId;
  const canManagePolicies = data?.canManagePolicies === true;
  const reviewableExceptions = new Set(data?.canResolveExceptionIds);
  const withdrawableExceptions = new Set(data?.withdrawableExceptionIds);
  const registeredPageIds = new Set(
    activeDecisions.map((d) => d.confluencePageId).filter((id): id is string => Boolean(id))
  );

  const selectedDomainFilter =
    DOMAIN_FILTER_OPTIONS.find((o) => o.value === domainFilter) ?? DOMAIN_FILTER_OPTIONS[0];
  const selectedCreateDomain =
    CREATE_DOMAIN_OPTIONS.find((o) => o.value === domain) ?? CREATE_DOMAIN_OPTIONS[0];
  const selectedCreateSeverity =
    SEVERITY_OPTIONS.find((o) => o.value === severity) ?? SEVERITY_OPTIONS[0];
  const selectedRequiredModeOption =
    REQUIRED_CONTROL_MODE_OPTIONS.find((o) => o.value === requiredControlMode) ??
    REQUIRED_CONTROL_MODE_OPTIONS[0];
  const importBusy = Boolean(importDraft && busyKey === `import:${importDraft.page.id}`);
  const sourceIsCurrent = Boolean(
    importDraft?.preview.existingDecisionId &&
      importDraft.preview.confluencePageVersion !== undefined &&
      importDraft.preview.confluencePageVersion === importDraft.preview.existingPageVersion
  );
  const controlsExceededLimit = Boolean(importDraft?.preview.requiredControlsExceededLimit);
  const previewHasControls = Boolean(
    importDraft &&
      (importDraft.preview.forbiddenTerms.length ||
        importDraft.preview.requiredTerms.length ||
        importDraft.preview.requiredControlGroups?.some((group) => group.length > 0))
  );
  const previewVersionKnown = importDraft?.preview.confluencePageVersion !== undefined;
  const canSubmitManualPolicy = Boolean(
    title.trim() && summary.trim() && (forbiddenTerms.trim() || requiredTerms.trim())
  );
  const simulationStatus = displayScanStatus(simResult?.status, simResult?.evaluatedDecisionCount);
  const simulationPrGate = prGatePresentation(simulationStatus);
  const importSourceUrl = resolveFullUrl(importDraft?.page.webUrl, siteUrl);

  const graphOwners = graphContext?.pageOwners ?? [];
  const graphContributorsCount = graphContext?.pageContributors?.length ?? 0;
  const graphTeams = graphContext?.teams ?? [];
  const graphEscalationPaths = graphContext?.escalationPathCount ?? 0;

  if (!data?.ok) {
    return (
      <Box xcss={containerStyle}>
        <Stack space="space.150" alignInline="start">
          <SectionMessage appearance="error" title="Project policy data unavailable">
            <Text>{banner?.body ?? 'Could not load DecisionTrace for this project.'}</Text>
          </SectionMessage>
          <LoadingButton appearance="primary" isLoading={loading} onClick={() => void loadDashboard(spaceFilter)}>
            Retry
          </LoadingButton>
        </Stack>
      </Box>
    );
  }

  return (
    <Box xcss={containerStyle}>
      <Stack space="space.250">
        <Inline spread="space-between" alignBlock="center" shouldWrap>
          <Stack space="space.050">
            <Heading as="h1">DecisionTrace Registry</Heading>
            <Text color="color.text.subtle">
              Check {projectKey || 'this project'} against approved Confluence policies.
            </Text>
          </Stack>
          <ButtonGroup>
            <LoadingButton
              appearance="subtle"
              isLoading={busyKey === 'scan-project'}
              isDisabled={busyKey !== null || loading || activeDecisions.length === 0}
              onClick={() => void handleScanProject()}
            >
              Check recent issues
            </LoadingButton>
            {canManagePolicies && activeDecisions.length > 0 && (
              <Button
                appearance="primary"
                isDisabled={busyKey !== null || loading}
                onClick={() => setSelectedTab(IMPORT_TAB_INDEX)}
              >
                Import a policy
              </Button>
            )}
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

        {data.coverageNote && (
          <SectionMessage appearance="warning" title="Partial policy coverage">
            <Text>{data.coverageNote}</Text>
          </SectionMessage>
        )}

        {staleScanCount > 0 && (
          <SectionMessage
            appearance="warning"
            title={`${staleScanCount} ${staleScanCount === 1 ? 'issue check is' : 'issue checks are'} stale`}
            actions={
              activeDecisions.length > 0
                ? [
                    <SectionMessageAction
                      key="recheck-stale"
                      onClick={() => {
                        if (busyKey === null && !loading) {
                          void handleScanProject(staleIssueKeys);
                        }
                      }}
                    >
                      Recheck stale issues
                    </SectionMessageAction>,
                  ]
                : undefined
            }
          >
            <Text>
              {activeDecisions.length > 0
                ? `Active policies or issue content changed since ${
                    staleScanCount === 1 ? 'this check' : 'these checks'
                  } ran. Recheck ${
                    staleScanCount === 1 ? 'this stale issue' : 'stale issues'
                  } to refresh compliance status in this session.`
                : `No active policies remain. Activate a policy before rechecking stale ${
                    staleScanCount === 1 ? 'issue' : 'issues'
                  }.`}
            </Text>
          </SectionMessage>
        )}

        {activeDecisions.length === 0 && (
          <SectionMessage
            appearance="information"
            title="Set up the first policy"
            actions={
              canManagePolicies
                ? [
                    <SectionMessageAction key="import" onClick={() => setSelectedTab(IMPORT_TAB_INDEX)}>
                      Import from Confluence
                    </SectionMessageAction>,
                    <SectionMessageAction
                      key="starter"
                      onClick={() => {
                        void handleLoadStarterPolicies();
                      }}
                    >
                      {busyKey === 'starter' ? 'Loading starter policies...' : 'Load starter policies'}
                    </SectionMessageAction>,
                    <SectionMessageAction
                      key="manual"
                      onClick={() => {
                        resetCreateForm();
                        setCreateOpen(true);
                      }}
                    >
                      Create a policy
                    </SectionMessageAction>,
                  ]
                : undefined
            }
          >
            <Text>
              {canManagePolicies
                ? 'Import an approved Confluence RFC, load 3 starter compliance policies for instant testing, or create a policy manually.'
                : 'Ask a Jira administrator to activate a policy before running checks.'}
            </Text>
          </SectionMessage>
        )}

        <Inline space="space.200" shouldWrap>
          <Box xcss={kpiCardStyle}>
            <Stack space="space.050">
              <Text size="small" color="color.text.subtlest">
                Active policies
              </Text>
              <Heading as="h2">{activeDecisions.length}</Heading>
            </Stack>
          </Box>
          <Box xcss={kpiCardStyle}>
            <Stack space="space.050">
              <Text size="small" color="color.text.subtlest">
                Recent issue checks
              </Text>
              <Heading as="h2">{scans.length}</Heading>
            </Stack>
          </Box>
          <Box xcss={kpiCardStyle}>
            <Stack space="space.050">
              <Text size="small" color="color.text.subtlest">
                Issues needing review
              </Text>
              <Heading as="h2">{conflictScans.length}</Heading>
            </Stack>
          </Box>
          <Box xcss={kpiCardStyle}>
            <Stack space="space.050">
              <Text size="small" color="color.text.subtlest">
                Pending exceptions
              </Text>
              <Heading as="h2">{pendingExceptions.length}</Heading>
            </Stack>
          </Box>
        </Inline>

        {/* Teamwork Graph Accountability Overview Card */}
        {graphContext && (() => {
          const hasConfluencePolicies = activeDecisions.some((d) => Boolean(d.confluencePageId));
          const graphBadge = graphContext.available
            ? { appearance: 'success' as const, label: 'Teamwork Graph Active' }
            : !hasConfluencePolicies
              ? { appearance: 'inprogress' as const, label: 'Ready for Confluence RFCs' }
              : { appearance: 'moved' as const, label: 'REST Fallback' };
          return (
            <Box xcss={surfaceCardStyle}>
              <Stack space="space.100">
                <Inline spread="space-between" alignBlock="center" shouldWrap>
                  <Inline space="space.100" alignBlock="center" shouldWrap>
                    <Heading as="h4">Teamwork Graph accountability</Heading>
                    <Lozenge appearance={graphBadge.appearance}>{graphBadge.label}</Lozenge>
                  </Inline>
                  <Inline space="space.200" alignBlock="center" shouldWrap>
                    <Inline space="space.050" alignBlock="center">
                      <Text size="small" color="color.text.subtle">Source owners:</Text>
                      <Text size="small" weight="semibold">{graphOwners.length}</Text>
                    </Inline>
                    <Inline space="space.050" alignBlock="center">
                      <Text size="small" color="color.text.subtle">Active contributors:</Text>
                      <Text size="small" weight="semibold">{graphContributorsCount}</Text>
                    </Inline>
                    <Inline space="space.050" alignBlock="center">
                      <Text size="small" color="color.text.subtle">Related teams:</Text>
                      <Text size="small" weight="semibold">{graphTeams.length}</Text>
                    </Inline>
                    <Inline space="space.050" alignBlock="center">
                      <Text size="small" color="color.text.subtle">Escalation paths:</Text>
                      <Text size="small" weight="semibold">{graphEscalationPaths}</Text>
                    </Inline>
                  </Inline>
                </Inline>

              {(graphOwners.length > 0 || graphTeams.length > 0) && (
                <Inline space="space.200" alignBlock="center" shouldWrap>
                  {graphOwners.length > 0 && (
                    <Inline space="space.075" alignBlock="center" shouldWrap>
                      <Text size="small" color="color.text.subtle">
                        Policy owners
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
                  )}
                  {graphTeams.length > 0 && (
                    <Inline space="space.075" alignBlock="center" shouldWrap>
                      <Text size="small" color="color.text.subtle">
                        Related teams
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
                </Inline>
              )}

                {!graphContext.available && graphContext.diagnosticNote && (
                  <Text size="small" color="color.text.subtle">
                    {graphContext.diagnosticNote}
                  </Text>
                )}
              </Stack>
            </Box>
          );
        })()}

        <Tabs id="decisiontrace-tabs" selected={selectedTab} onChange={setSelectedTab}>
          <TabList>
            <Tab>Policies</Tab>
            <Tab>Confluence import</Tab>
            <Tab>Issue checks</Tab>
            <Tab>Exceptions and audit</Tab>
            <Tab>Pre-PR check</Tab>
          </TabList>

          {/* TAB 1: DECISION REGISTRY */}
          <TabPanel>
            <Box paddingBlockStart="space.200">
              <Stack space="space.150">
                <Inline space="space.150" alignBlock="end" shouldWrap>
                  <Box>
                    <Label labelFor="domain-filter">Filter by domain</Label>
                    <Select
                      inputId="domain-filter"
                      options={DOMAIN_FILTER_OPTIONS}
                      value={selectedDomainFilter}
                      onChange={(opt) => {
                        if (opt && !Array.isArray(opt)) setDomainFilter(opt.value);
                      }}
                    />
                  </Box>
                  {canManagePolicies && activeDecisions.length > 0 && (
                    <Button
                      appearance="subtle"
                      isDisabled={busyKey !== null || loading}
                      onClick={() => {
                        resetCreateForm();
                        setCreateOpen(true);
                      }}
                    >
                      Create a policy
                    </Button>
                  )}
                  {canManagePolicies && activeStarterDecisions.length > 0 && (
                    <LoadingButton
                      appearance="subtle"
                      isLoading={busyKey === 'archive-starter'}
                      isDisabled={busyKey !== null || loading}
                      onClick={() => void handleArchiveStarterPolicies()}
                    >
                      Archive starter policies
                    </LoadingButton>
                  )}
                </Inline>

                {filteredDecisions.length === 0 ? (
                  <EmptyState
                    header={decisions.length > 0 ? 'No policies match this filter' : 'No policies to display'}
                    description={decisions.length > 0 ? 'Choose another domain to see more policies.' : undefined}
                  />
                ) : (
                  <DynamicTable
                    head={{
                      cells: [
                      { key: 'title', content: 'Policy' },
                        { key: 'domain', content: 'Domain' },
                        { key: 'severity', content: 'Severity' },
                        { key: 'status', content: 'Status' },
                      { key: 'rules', content: 'Controls' },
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
                                <Inline space="space.100" alignBlock="center" shouldWrap>
                                  {isStarterPackDecision(d) && (
                                    <Lozenge appearance="new">Starter pack</Lozenge>
                                  )}
                                  {rfcHref && (
                                    <Link href={rfcHref} openNewTab>
                                      {d.confluencePageVersion === undefined
                                        ? 'Open source policy'
                                        : `Open source policy · v${d.confluencePageVersion}`}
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
                            content: <Lozenge appearance="default">{formatDomainLabel(d.domain)}</Lozenge>,
                          },
                          {
                            key: 'severity',
                            content: (
                              <Lozenge appearance={severityAppearance(d.severity)}>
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
                                  Prohibited: {d.forbiddenTerms.join(', ') || 'None'}
                                </Text>
                                <Text size="small">
                                  Required controls: {formatControlGroups(d)}
                                </Text>
                              </Stack>
                            ),
                          },
                          {
                            key: 'actions',
                            content:
                              d.status === 'ACTIVE' && canManagePolicies ? (
                                <LoadingButton
                                  appearance="subtle"
                                  spacing="compact"
                                  isLoading={busyKey === `supersede:${d.id}`}
                                  isDisabled={busyKey !== null}
                                  onClick={() => void handleSupersede(d)}
                                >
                                  Supersede
                                </LoadingButton>
                              ) : d.status === 'SUPERSEDED' ? (
                                <Text size="small" color="color.text.subtlest">
                                  Archived
                                </Text>
                              ) : (
                                <Text size="small" color="color.text.subtlest">
                                  —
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
                <Inline space="space.100" alignBlock="end" shouldWrap>
                  <Box>
                    <Label labelFor="space-filter">Confluence space key (optional)</Label>
                    <Textfield
                      id="space-filter"
                      placeholder="e.g. RISK"
                      value={spaceFilter}
                      onChange={(e) => setSpaceFilter(e.target.value)}
                    />
                  </Box>
                  <LoadingButton
                    appearance="subtle"
                    isLoading={loading}
                    isDisabled={busyKey !== null}
                    onClick={() => void loadDashboard(spaceFilter)}
                  >
                    Find pages
                  </LoadingButton>
                </Inline>

                {confluencePages.length === 0 ? (
                  <EmptyState
                    header="No Confluence pages found"
                    description="Check the space key, your access to its pages, and whether Confluence is connected to DecisionTrace."
                  />
                ) : (
                  <DynamicTable
                    head={{
                      cells: [
                        { key: 'title', content: 'Confluence page' },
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
                            content: canManagePolicies ? (
                              <LoadingButton
                                appearance={alreadyImported ? 'subtle' : 'primary'}
                                spacing="compact"
                                isLoading={busyKey === `preview:${p.id}`}
                                isDisabled={busyKey !== null || loading}
                                onClick={() => void handlePreviewPage(p)}
                              >
                                {alreadyImported ? 'Review source version' : 'Preview policy'}
                              </LoadingButton>
                            ) : alreadyImported ? (
                              <Lozenge appearance="success">Active</Lozenge>
                            ) : (
                              <Text size="small" color="color.text.subtlest">
                                Admin required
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

          {/* TAB 3: ISSUE DRIFT MONITOR */}
          <TabPanel>
            <Box paddingBlockStart="space.200">
              {scans.length === 0 ? (
                <EmptyState
                  header="No recent issue checks"
                  description="Open a Jira issue and its DecisionTrace panel, or check recent issues in this project."
                  primaryAction={
                    <LoadingButton
                      appearance="primary"
                      isLoading={busyKey === 'scan-project'}
                      isDisabled={busyKey !== null || loading || activeDecisions.length === 0}
                      onClick={() => void handleScanProject()}
                    >
                      Check recent issues
                    </LoadingButton>
                  }
                />
              ) : (
                <DynamicTable
                  head={{
                    cells: [
                      { key: 'issue', content: 'Issue' },
                      { key: 'status', content: 'Result' },
                      { key: 'conflicts', content: 'Policy findings' },
                      { key: 'source', content: 'Check source' },
                      { key: 'scannedAt', content: 'Checked at' },
                    ],
                  }}
                  rows={scans.map((s) => {
                    const issueHref = buildIssueUrl(s.issueKey, siteUrl);
                    const status = displayScanStatus(s.status, s.evaluatedDecisionCount);
                    const result = scanStatusPresentation(status, s.exceptionState);
                    const isStale =
                      s.freshness === 'STALE_POLICY' || s.freshness === 'STALE_ISSUE';
                    const freshnessBadge = isStale ? freshnessPresentation(s.freshness) : null;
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
                            <Stack space="space.050" alignInline="start">
                              <Inline space="space.075" alignBlock="center" shouldWrap>
                                <Lozenge appearance={result.appearance}>
                                  {result.label}
                                </Lozenge>
                                {freshnessBadge && (
                                  <Lozenge appearance={freshnessBadge.appearance}>
                                    {freshnessBadge.label}
                                  </Lozenge>
                                )}
                              </Inline>
                              {isStale && s.staleReason && (
                                <Text size="small" color="color.text.subtle">
                                  {s.staleReason}
                                </Text>
                              )}
                            </Stack>
                          ),
                        },
                        {
                          key: 'conflicts',
                          content: (
                            <Stack space="space.025">
                              <Text>
                                {s.matchedDecisions.map((match) => match.decisionTitle).join(' · ') || '—'}
                              </Text>
                              {s.findingsTruncated && s.totalFindingCount && (
                                <Text size="small" color="color.text.subtlest">
                                  Showing {s.matchedDecisions.length} of {s.totalFindingCount} findings
                                </Text>
                              )}
                            </Stack>
                          ),
                        },
                        {
                          key: 'source',
                          content: <Text size="small">{s.triggeredBy === 'TRIGGER' ? 'Jira update' : 'Requested check'}</Text>,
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
                  <Heading as="h3">Exception requests ({exceptions.length})</Heading>
                  {exceptions.length === 0 ? (
                    <Text color="color.text.subtlest">No compliance exceptions requested yet.</Text>
                  ) : (
                    <DynamicTable
                      head={{
                        cells: [
                          { key: 'issue', content: 'Issue' },
                          { key: 'decision', content: 'Policy' },
                          { key: 'justification', content: 'Justification' },
                          { key: 'status', content: 'Status' },
                          { key: 'actions', content: 'Review' },
                        ],
                      }}
                      rows={exceptions.map((e) => {
                        const issueHref = buildIssueUrl(e.issueKey, siteUrl);
                        const exceptionStatus = exceptionStatusPresentation(e);
                        const canResolve = reviewableExceptions.has(e.id);
                        const canWithdraw = withdrawableExceptions.has(e.id);
                        const isRequester = Boolean(
                          viewerAccountId && e.requestedByAccountId === viewerAccountId
                        );
                        const isExpired = isExceptionExpired(e);
                        const isSupersededByPolicyUpdate = isExceptionSuperseded(e);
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
                                <Stack space="space.050" alignInline="start">
                                  <Inline space="space.075" alignBlock="center" shouldWrap>
                                    <Lozenge appearance={exceptionStatus.appearance}>
                                      {exceptionStatus.label}
                                    </Lozenge>
                                    {isSupersededByPolicyUpdate && (
                                      <Lozenge appearance="moved">
                                        Superseded by policy update
                                      </Lozenge>
                                    )}
                                  </Inline>
                                  {e.expiresAt && e.status !== 'WITHDRAWN' && (
                                    <Text size="small" color="color.text.subtle">Expires {formatDate(e.expiresAt)}</Text>
                                  )}
                                </Stack>
                              ),
                            },
                            {
                              key: 'actions',
                              content:
                                e.status === 'PENDING' && isSupersededByPolicyUpdate ? (
                                  <Text size="small" color="color.text.subtle">
                                    Superseded — request a fresh exception
                                  </Text>
                                ) : e.status === 'PENDING' && isExpired ? (
                                  <Text size="small" color="color.text.subtle">
                                    Expired
                                  </Text>
                                ) : e.status === 'PENDING' && canResolve ? (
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
                                ) : e.status === 'PENDING' && canWithdraw ? (
                                  <Stack space="space.050" alignInline="start">
                                    <Text size="small" color="color.text.subtle">
                                      Awaiting another reviewer (self-approval disabled)
                                    </Text>
                                    <LoadingButton
                                      appearance="subtle"
                                      spacing="compact"
                                      isLoading={busyKey === `withdraw:${e.id}`}
                                      isDisabled={busyKey !== null}
                                      onClick={() => void handleWithdrawException(e)}
                                    >
                                      Withdraw request
                                    </LoadingButton>
                                  </Stack>
                                ) : e.status === 'PENDING' ? (
                                  <Text size="small" color="color.text.subtle">
                                    {isRequester
                                      ? 'Awaiting another reviewer (self-approval disabled)'
                                      : 'Awaiting policy owner or admin review'}
                                  </Text>
                                ) : e.status === 'WITHDRAWN' ? (
                                  <Text size="small" color="color.text.subtlest">
                                    {e.resolvedAt ? `Withdrawn ${formatDate(e.resolvedAt)}` : 'Withdrawn'}
                                  </Text>
                                ) : e.resolvedAt ? (
                                  <Text size="small" color="color.text.subtlest">
                                    Resolved {formatDate(e.resolvedAt)}
                                  </Text>
                                ) : (
                                  <Text size="small" color="color.text.subtlest">
                                    —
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
                  <Heading as="h3">Governance audit trail ({auditEvents.length})</Heading>
                  {auditEvents.length === 0 ? (
                    <Text color="color.text.subtlest">No audit events recorded yet.</Text>
                  ) : (
                    <DynamicTable
                      head={{
                        cells: [
                          { key: 'time', content: 'Timestamp' },
                          { key: 'event', content: 'Event' },
                          { key: 'issue', content: 'Issue' },
                          { key: 'decision', content: 'Policy' },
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
                              content: (
                                <Lozenge appearance="default">
                                  {formatAuditEventLabel(ev.eventType)}
                                </Lozenge>
                              ),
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
                <Box xcss={surfaceCardStyle}>
                  <Stack space="space.100">
                    <Inline spread="space-between" alignBlock="center" shouldWrap>
                      <Inline space="space.100" alignBlock="center" shouldWrap>
                        <Heading as="h4">Atlassian MCP (rovo:mcp)</Heading>
                        <Lozenge appearance="inprogress">
                          {mcpStatus.readOnly ? 'Zero-Trust Read-Only Mode' : 'Configured'}
                        </Lozenge>
                      </Inline>
                      <Text size="small" color="color.text.subtle">
                        {mcpStatus.tools.length} read-only tools exposed
                      </Text>
                    </Inline>
                    <Text size="small" color="color.text.subtle">
                      External IDE coding agents (Claude Code, Cursor, VS Code) get instant draft-text
                      advisory checks before opening a pull request, while policy activation and exception
                      approvals remain admin and human-gated inside Jira and Rovo.
                    </Text>
                    <Inline space="space.100" alignBlock="center" shouldWrap>
                      <Text size="small" weight="semibold">
                        Exposed tools:
                      </Text>
                      {mcpStatus.tools.map((tool) => (
                        <Code key={tool}>{tool}</Code>
                      ))}
                    </Inline>
                  </Stack>
                </Box>

                <Box xcss={surfaceCardStyle}>
                  <Stack space="space.150">
                    <Inline spread="space-between" alignBlock="center" shouldWrap>
                      <Stack space="space.025">
                        <Label labelFor="sim-spec">Draft-text advisory check</Label>
                        <Text size="small" color="color.text.subtle">
                          Evaluates pasted design text, ticket drafts, or change summaries against active policies (deterministic text check — not a source-code AST or git diff parser).
                        </Text>
                      </Stack>
                      <ButtonGroup>
                        <Button
                          appearance="subtle"
                          spacing="compact"
                          isDisabled={busyKey !== null}
                          onClick={() => updateSpec(SAMPLE_CONFLICT_SPEC)}
                        >
                          Try a conflicting draft
                        </Button>
                        <Button
                          appearance="subtle"
                          spacing="compact"
                          isDisabled={busyKey !== null}
                          onClick={() => updateSpec(SAMPLE_ALIGNED_SPEC)}
                        >
                          Try a compliant draft
                        </Button>
                      </ButtonGroup>
                    </Inline>
                    <TextArea
                      id="sim-spec"
                      placeholder="Paste a draft design specification, ticket text, or proposed change summary for a draft-text advisory check."
                      value={simSpec}
                      isDisabled={busyKey === 'simulate'}
                      onChange={(e) => updateSpec(e.target.value)}
                      minimumRows={5}
                    />
                    <Inline space="space.100" alignBlock="center">
                      <LoadingButton
                        appearance="primary"
                        isLoading={busyKey === 'simulate'}
                        isDisabled={simSpec.trim().length < 10 || busyKey !== null}
                        onClick={() => void handleRunSimulation()}
                      >
                        Run draft-text advisory check
                      </LoadingButton>
                      <Text size="small" color="color.text.subtlest">
                        {activeDecisions.length} active {activeDecisions.length === 1 ? 'policy' : 'policies'}
                      </Text>
                    </Inline>
                  </Stack>
                </Box>

                {simResult && !simResult.ok && (
                  <SectionMessage appearance="error" title="Check unavailable">
                    <Text>{simResult.error ?? 'Unable to evaluate draft text.'}</Text>
                  </SectionMessage>
                )}

                {simResult && simResult.ok && (
                  <Stack space="space.150">
                    {simResult.coverageNote && (
                      <SectionMessage appearance="warning" title="Partial policy coverage">
                        <Text>{simResult.coverageNote}</Text>
                      </SectionMessage>
                    )}

                    <Inline space="space.100" alignBlock="center" shouldWrap>
                      <Lozenge appearance="inprogress">Draft-text advisory</Lozenge>
                      <Text size="small" color="color.text.subtle">
                        Advisory pre-PR recommendation
                      </Text>
                      <Lozenge appearance={simulationPrGate.appearance}>
                        {simulationPrGate.label}
                      </Lozenge>
                    </Inline>

                    <SectionMessage
                      appearance={simulationStatus === 'ALIGNED' ? 'success' : 'warning'}
                      title={scanStatusPresentation(simulationStatus).label}
                    >
                      <Text>
                        {simulationStatus === 'NO_POLICIES'
                          ? 'Activate a policy in the registry before evaluating this draft.'
                          : simulationStatus === 'UNSCANNED'
                            ? 'Retry when the relevant policies are available.'
                            : `Checked ${simResult.evaluatedDecisionCount ?? 0} active ${
                                (simResult.evaluatedDecisionCount ?? 0) === 1 ? 'policy' : 'policies'
                              } against the draft text. Review this advisory result before opening a pull request.`}
                      </Text>
                    </SectionMessage>

                    {(simResult.matchedDecisions ?? []).map((m) => (
                      <Box key={m.decisionId} xcss={surfaceCardStyle}>
                        <Stack space="space.075">
                          <Inline space="space.100" alignBlock="center" shouldWrap>
                            <Lozenge appearance={severityAppearance(m.severity)}>
                              {m.severity}
                            </Lozenge>
                            <Text weight="bold">{m.decisionTitle}</Text>
                          </Inline>
                          <DecisionEvidence decision={m} />
                          <DecisionSource decision={m} siteUrl={siteUrl} />
                        </Stack>
                      </Box>
                    ))}
                  </Stack>
                )}
              </Stack>
            </Box>
          </TabPanel>
        </Tabs>

        <ModalTransition>
          {importDraft && (
            <Modal
              onClose={() => {
                if (!importBusy) {
                  setImportDraft(null);
                  setModalError(null);
                }
              }}
              width="large"
            >
              <ModalHeader>
                <ModalTitle>Review policy before activation</ModalTitle>
              </ModalHeader>
              <ModalBody>
                <Stack space="space.150">
                  {modalError && (
                    <SectionMessage appearance="error" title="Policy activation failed">
                      <Text>{modalError}</Text>
                    </SectionMessage>
                  )}
                  <Stack space="space.050">
                    <Heading as="h3">{importDraft.preview.title}</Heading>
                    <Text>{importDraft.preview.constraintSummary}</Text>
                  </Stack>
                  <Inline space="space.075" alignBlock="center" shouldWrap>
                    <Lozenge appearance="default">
                      {formatDomainLabel(importDraft.preview.domain)}
                    </Lozenge>
                    <Lozenge appearance={severityAppearance(importDraft.preview.severity)}>
                      {importDraft.preview.severity}
                    </Lozenge>
                    {importDraft.preview.confluencePageVersion !== undefined && (
                      <Text size="small" color="color.text.subtle">
                        Confluence version {importDraft.preview.confluencePageVersion}
                      </Text>
                    )}
                    {importSourceUrl && (
                      <Link href={importSourceUrl} openNewTab>
                        Open in Confluence
                      </Link>
                    )}
                  </Inline>
                  <Stack space="space.075">
                    <Inline space="space.075" alignBlock="center" shouldWrap>
                      <Text weight="semibold">Scope:</Text>
                      <Text>{importDraft.preview.keywords.join(', ') || 'No keywords'}</Text>
                    </Inline>
                    <Inline space="space.075" alignBlock="center" shouldWrap>
                      <Text weight="semibold">Prohibited patterns:</Text>
                      <Text>{importDraft.preview.forbiddenTerms.join(', ') || 'None'}</Text>
                    </Inline>
                    <Inline space="space.075" alignBlock="center" shouldWrap>
                      <Text weight="semibold">Required controls:</Text>
                      <Text>{formatControlGroups(importDraft.preview)}</Text>
                    </Inline>
                  </Stack>
                  {isRenderableAccountId(importDraft.preview.ownerAccountId) && (
                    <Inline space="space.075" alignBlock="center">
                      <Text size="small" color="color.text.subtle">Policy owner</Text>
                      <User accountId={importDraft.preview.ownerAccountId} />
                    </Inline>
                  )}

                  {!sourceIsCurrent && !controlsExceededLimit && importDraft.impact && (() => {
                    const impact = importDraft.impact;
                    const impactedIssues = impact.affectedIssues.filter(
                      (item) => item.impactType !== 'STAYS_ALIGNED'
                    );
                    const shownImpactedIssues = impactedIssues.slice(0, 6);
                    return (
                      <Box xcss={surfaceCardStyle}>
                        <Stack space="space.150">
                          <Heading as="h4">
                            Policy-change impact preview ({impact.projectKey})
                          </Heading>
                          <Inline space="space.200" alignBlock="center" shouldWrap>
                            <Inline space="space.050" alignBlock="center" shouldWrap>
                              <Text size="small" color="color.text.subtle">Evaluated issues:</Text>
                              <Text size="small" weight="semibold">
                                {impact.evaluatedIssueCount}
                              </Text>
                            </Inline>
                            <Inline space="space.050" alignBlock="center" shouldWrap>
                              <Text size="small" color="color.text.subtle">Newly need review:</Text>
                              <Text size="small" weight="semibold">
                                {impact.newlyConflictingCount}
                              </Text>
                            </Inline>
                            <Inline space="space.050" alignBlock="center" shouldWrap>
                              <Text size="small" color="color.text.subtle">
                                Prior exceptions invalidated:
                              </Text>
                              <Text size="small" weight="semibold">
                                {impact.invalidatedExceptionCount}
                              </Text>
                            </Inline>
                            {impact.continuingConflictCount > 0 && (
                              <Inline space="space.050" alignBlock="center" shouldWrap>
                                <Text size="small" color="color.text.subtle">Still need review:</Text>
                                <Text size="small" weight="semibold">
                                  {impact.continuingConflictCount}
                                </Text>
                              </Inline>
                            )}
                            {impact.resolvedConflictCount > 0 && (
                              <Inline space="space.050" alignBlock="center" shouldWrap>
                                <Text size="small" color="color.text.subtle">Now aligned:</Text>
                                <Text size="small" weight="semibold">
                                  {impact.resolvedConflictCount}
                                </Text>
                              </Inline>
                            )}
                            <Inline space="space.050" alignBlock="center" shouldWrap>
                              <Text size="small" color="color.text.subtle">Stay aligned:</Text>
                              <Text size="small" weight="semibold">
                                {impact.staysAlignedCount}
                              </Text>
                            </Inline>
                          </Inline>

                          {impact.invalidatedExceptionCount > 0 && (
                            <SectionMessage
                              appearance="warning"
                              title="Prior exceptions will be invalidated"
                            >
                              <Text>
                                {impact.existingPageVersion !== undefined &&
                                impact.candidatePageVersion !== undefined
                                  ? `Revision-bound exceptions from v${impact.existingPageVersion} will not carry over to v${impact.candidatePageVersion} and will require fresh review after activation.`
                                  : 'Revision-bound exceptions from the prior policy revision will not carry over to this version and will require fresh review after activation.'}
                              </Text>
                            </SectionMessage>
                          )}

                          {impactedIssues.length > 0 ? (
                            <Stack space="space.100">
                              {shownImpactedIssues.map((item) => {
                                const category = impactCategoryPresentation(item.impactType);
                                const itemHref = buildIssueUrl(item.issueKey, siteUrl);
                                return (
                                  <Stack key={item.issueKey} space="space.025">
                                    <Inline space="space.075" alignBlock="center" shouldWrap>
                                      {itemHref ? (
                                        <Link href={itemHref} openNewTab>
                                          {item.issueKey}
                                        </Link>
                                      ) : (
                                        <Text weight="bold">{item.issueKey}</Text>
                                      )}
                                      <Text size="small">{item.issueSummary}</Text>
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
                                    </Inline>
                                    {item.afterStatus === 'CONFLICT' && item.reason && (
                                      <Text size="small" color="color.text.subtle">
                                        {item.reason}
                                      </Text>
                                    )}
                                  </Stack>
                                );
                              })}
                              <Text size="small" color="color.text.subtlest">
                                Showing {shownImpactedIssues.length} of {impactedIssues.length} impacted issues
                              </Text>
                            </Stack>
                          ) : (
                            <Text size="small" color="color.text.subtle">
                              No recent issues in this project are impacted by this policy.
                            </Text>
                          )}
                        </Stack>
                      </Box>
                    );
                  })()}

                  {!sourceIsCurrent && !controlsExceededLimit && !importDraft.impact && importDraft.impactUnavailable && (
                    <Text size="small" color="color.text.subtle">
                      Project impact preview is temporarily unavailable.
                    </Text>
                  )}

                  {!previewVersionKnown ? (
                    <SectionMessage appearance="warning" title="Source version unavailable">
                      <Text>Reopen the preview when the published Confluence version is available.</Text>
                    </SectionMessage>
                  ) : controlsExceededLimit ? (
                    <SectionMessage appearance="warning" title="Too many required control groups">
                      <Text>
                        Policies support up to 12 required control groups with up to 8 alternatives per group. Simplify the Confluence policy and preview it again.
                      </Text>
                    </SectionMessage>
                  ) : !previewHasControls ? (
                    <SectionMessage appearance="warning" title="No controls found">
                      <Text>Add prohibited patterns or required controls to the Confluence policy, then preview it again.</Text>
                    </SectionMessage>
                  ) : sourceIsCurrent ? (
                    <Text color="color.text.subtle">
                      {importDraft.impactSkippedReason ?? 'This source version is already active.'}
                    </Text>
                  ) : importDraft.preview.existingDecisionId ? (
                    <Text color="color.text.subtle">
                      Activating this revision replaces the current policy for future checks.
                    </Text>
                  ) : null}
                </Stack>
              </ModalBody>
              <ModalFooter>
                <Button
                  appearance="subtle"
                  isDisabled={importBusy}
                  onClick={() => {
                    setImportDraft(null);
                    setModalError(null);
                  }}
                >
                  {sourceIsCurrent ? 'Close' : 'Cancel'}
                </Button>
                {!sourceIsCurrent && (
                  <LoadingButton
                    appearance="primary"
                    isLoading={importBusy}
                    isDisabled={
                      busyKey !== null ||
                      !previewHasControls ||
                      !previewVersionKnown ||
                      controlsExceededLimit
                    }
                    onClick={() => void handleImportPage()}
                  >
                    {importDraft.preview.existingDecisionId ? 'Activate new revision' : 'Activate policy'}
                  </LoadingButton>
                )}
              </ModalFooter>
            </Modal>
          )}
        </ModalTransition>

        {/* Manual Register Policy Modal */}
        <ModalTransition>
          {createOpen && (
            <Modal
              onClose={() => {
                if (busyKey !== 'create-manual') closeCreateModal();
              }}
              width="medium"
            >
              <ModalHeader>
                <ModalTitle>Create policy</ModalTitle>
              </ModalHeader>
              <ModalBody>
                <Stack space="space.150">
                  {modalError && (
                    <SectionMessage appearance="error" title="Could not activate policy">
                      <Text>{modalError}</Text>
                    </SectionMessage>
                  )}
                  <Box>
                    <Label labelFor="m-title">Policy title</Label>
                    <Textfield
                      id="m-title"
                      placeholder="e.g. RFC-001: PII Encryption & Analytics Prohibition"
                      value={title}
                      onChange={(e) => setTitle(e.target.value)}
                    />
                  </Box>
                  <Box>
                    <Label labelFor="m-summary">Policy summary</Label>
                    <TextArea
                      id="m-summary"
                      placeholder="Describe the mandatory compliance or architectural rule..."
                      value={summary}
                      onChange={(e) => setSummary(e.target.value)}
                      minimumRows={3}
                    />
                  </Box>
                  <Inline space="space.150" shouldWrap>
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
                    <Label labelFor="m-keywords">Topic keywords (comma-separated)</Label>
                    <Textfield
                      id="m-keywords"
                      placeholder="pii, customer data, telemetry, analytics"
                      value={keywords}
                      onChange={(e) => setKeywords(e.target.value)}
                    />
                  </Box>
                  <Box>
                    <Label labelFor="m-forbidden">Prohibited patterns (comma-separated)</Label>
                    <Textfield
                      id="m-forbidden"
                      placeholder="mixpanel, external event collector, plaintext, md5"
                      value={forbiddenTerms}
                      onChange={(e) => setForbiddenTerms(e.target.value)}
                    />
                  </Box>
                  <Box>
                    <Label labelFor="m-required">Required controls (comma-separated)</Label>
                    <Textfield
                      id="m-required"
                      placeholder="pseudonymization, kms, aes-256"
                      value={requiredTerms}
                      onChange={(e) => setRequiredTerms(e.target.value)}
                    />
                    <HelperMessage>
                      Enter at least one prohibited pattern or required control to activate this policy.
                    </HelperMessage>
                  </Box>
                  <Box>
                    <Label labelFor="m-required-mode">Required control mode</Label>
                    <Select
                      inputId="m-required-mode"
                      options={REQUIRED_CONTROL_MODE_OPTIONS}
                      value={selectedRequiredModeOption}
                      onChange={(opt) => {
                        if (opt && !Array.isArray(opt)) {
                          setRequiredControlMode(opt.value === 'ANY' ? 'ANY' : 'ALL');
                        }
                      }}
                    />
                  </Box>
                  <Box>
                    <Label labelFor="m-url">Confluence policy URL (optional)</Label>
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
                  isDisabled={busyKey === 'create-manual'}
                  onClick={closeCreateModal}
                >
                  Cancel
                </Button>
                <LoadingButton
                  appearance="primary"
                  isLoading={busyKey === 'create-manual'}
                  isDisabled={!canSubmitManualPolicy || busyKey !== null}
                  onClick={() => void handleCreateManual()}
                >
                  Activate policy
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
