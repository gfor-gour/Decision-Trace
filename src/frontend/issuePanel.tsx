import React, { useCallback, useEffect, useState } from 'react';
import ForgeReconciler, {
  Badge,
  Box,
  Button,
  ButtonGroup,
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
  DecisionSeverity,
  ExceptionCoverageState,
  ExceptionRecord,
  MatchedDecision,
  ScanResult,
  ScanStatus,
} from '../types';

interface IssueGovernanceResponse {
  ok: boolean;
  issueKey: string;
  scan?: ScanResult;
  activeDecisionCount: number;
  recentIssueAudit: AuditEvent[];
  currentUser?: { accountId: string; displayName: string };
  error?: string;
}

interface ActionResponse {
  ok: boolean;
  scan?: ScanResult;
  message?: string;
  error?: string;
}

const cardStyle = xcss({
  backgroundColor: 'elevation.surface.raised',
  borderColor: 'color.border',
  borderStyle: 'solid',
  borderWidth: 'border.width',
  borderRadius: 'border.radius.200',
  padding: 'space.150',
});

const subtleBoxStyle = xcss({
  backgroundColor: 'elevation.surface.sunken',
  borderRadius: 'border.radius.100',
  padding: 'space.100',
});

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

function getStatusBadgeProps(
  status: ScanStatus,
  exceptionState?: ExceptionCoverageState
): {
  label: string;
  appearance: 'success' | 'removed' | 'moved' | 'inprogress' | 'default';
} {
  switch (status) {
    case 'ALIGNED':
      return { label: 'ALIGNED', appearance: 'success' };
    case 'CONFLICT':
      return { label: 'CONFLICT DETECTED', appearance: 'removed' };
    case 'EXCEPTION':
      return exceptionState === 'APPROVED'
        ? { label: 'EXCEPTION APPROVED', appearance: 'inprogress' }
        : { label: 'EXCEPTION PENDING', appearance: 'moved' };
    default:
      return { label: 'UNSCANNED', appearance: 'default' };
  }
}

function getSeverityAppearance(severity: DecisionSeverity): 'removed' | 'moved' | 'default' {
  if (severity === 'HIGH') return 'removed';
  if (severity === 'MEDIUM') return 'moved';
  return 'default';
}

function formatMatchType(type: MatchedDecision['matchType']): string {
  switch (type) {
    case 'FORBIDDEN_PATTERN':
      return 'Forbidden Pattern';
    case 'NEGATED_GUARDRAIL':
      return 'Guardrail Bypass';
    case 'MISSING_REQUIRED_GUARDRAIL':
      return 'Missing Guardrail';
  }
}

function formatTimestamp(iso?: string): string {
  if (!iso) return 'Never';
  try {
    return new Date(iso).toLocaleString();
  } catch {
    return iso;
  }
}

const DOMAIN_OPTIONS = [
  { label: 'Auto-detect from RFC / Text', value: 'AUTO' },
  { label: 'FinTech', value: 'FINTECH' },
  { label: 'HealthTech', value: 'HEALTHTECH' },
  { label: 'Data Privacy', value: 'DATA_PRIVACY' },
  { label: 'Security', value: 'SECURITY' },
  { label: 'Compliance', value: 'COMPLIANCE' },
  { label: 'Architecture', value: 'ARCHITECTURE' },
  { label: 'Infrastructure', value: 'INFRASTRUCTURE' },
  { label: 'General', value: 'GENERAL' },
];

const SEVERITY_OPTIONS = [
  { label: 'Auto-detect from RFC / Text', value: 'AUTO' },
  { label: 'HIGH (Critical Guardrail)', value: 'HIGH' },
  { label: 'MEDIUM', value: 'MEDIUM' },
  { label: 'LOW', value: 'LOW' },
];

const IssuePanelApp = (): React.ReactElement => {
  const context = useProductContext();
  const [loading, setLoading] = useState(true);
  const [scanning, setScanning] = useState(false);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [state, setState] = useState<IssueGovernanceResponse | null>(null);
  const [banner, setBanner] = useState<{
    appearance: 'success' | 'error' | 'information';
    title: string;
    body: string;
  } | null>(null);

  // Exception request modal state
  const [exceptionTarget, setExceptionTarget] = useState<MatchedDecision | null>(null);
  const [justification, setJustification] = useState('');

  // Quick register decision modal state
  const [registerOpen, setRegisterOpen] = useState(false);
  const [regPageId, setRegPageId] = useState('');
  const [regTitle, setRegTitle] = useState('');
  const [regSummary, setRegSummary] = useState('');
  const [regKeywords, setRegKeywords] = useState('');
  const [regForbidden, setRegForbidden] = useState('');
  const [regRequired, setRegRequired] = useState('');
  const [regDomain, setRegDomain] = useState('AUTO');
  const [regSeverity, setRegSeverity] = useState('AUTO');

  const issueKey =
    (context?.extension as { issue?: { key?: string } } | undefined)?.issue?.key ?? '';
  const siteUrl = context?.siteUrl;

  const resetRegisterForm = (): void => {
    setRegPageId('');
    setRegTitle('');
    setRegSummary('');
    setRegKeywords('');
    setRegForbidden('');
    setRegRequired('');
    setRegDomain('AUTO');
    setRegSeverity('AUTO');
  };

  const loadState = useCallback(
    async (forceRescan = false) => {
      if (forceRescan) {
        setScanning(true);
      } else {
        setLoading(true);
      }

      try {
        const res = await callResolver<IssueGovernanceResponse>('getIssueGovernanceState', {
          issueKey: issueKey || undefined,
          forceRescan,
        });
        setState(res);
        if (!res.ok && res.error) {
          setBanner({
            appearance: 'error',
            title: 'Governance Scan Error',
            body: res.error,
          });
        }
      } catch (error) {
        setBanner({
          appearance: 'error',
          title: 'Connection Error',
          body: error instanceof Error ? error.message : 'Unable to reach DecisionTrace resolver.',
        });
      } finally {
        setLoading(false);
        setScanning(false);
      }
    },
    [issueKey]
  );

  useEffect(() => {
    void loadState(false);
  }, [loadState]);

  const handleEnforce = async (match: MatchedDecision): Promise<void> => {
    setBusyKey(`enforce:${match.decisionId}`);
    setBanner(null);
    try {
      const res = await callResolver<ActionResponse>('acknowledgeAndEnforce', {
        issueKey: state?.issueKey || issueKey,
        decisionId: match.decisionId,
      });
      if (res.ok) {
        setBanner({
          appearance: 'success',
          title: 'Enforcement Acknowledged',
          body:
            res.message ??
            `Acknowledged "${match.decisionTitle}" and posted audit record to Jira.`,
        });
        await loadState(false);
      } else {
        setBanner({
          appearance: 'error',
          title: 'Action Failed',
          body: res.error ?? 'Could not record enforcement.',
        });
      }
    } catch (error) {
      setBanner({
        appearance: 'error',
        title: 'Action Failed',
        body: error instanceof Error ? error.message : 'Network error recording enforcement.',
      });
    } finally {
      setBusyKey(null);
    }
  };

  const handleSubmitException = async (): Promise<void> => {
    if (!exceptionTarget) return;
    setBusyKey('submit-exception');
    setBanner(null);
    try {
      const res = await callResolver<ActionResponse>('requestException', {
        issueKey: state?.issueKey || issueKey,
        decisionId: exceptionTarget.decisionId,
        justification,
      });
      if (res.ok) {
        const decisionTitle = exceptionTarget.decisionTitle;
        setExceptionTarget(null);
        setJustification('');
        setBanner({
          appearance: 'success',
          title: 'Exception Request Logged',
          body:
            res.message ??
            `Formal exception recorded in immutable audit trail for "${decisionTitle}".`,
        });
        await loadState(false);
      } else {
        setBanner({
          appearance: 'error',
          title: 'Exception Request Failed',
          body: res.error ?? 'Could not submit exception request.',
        });
      }
    } catch (error) {
      setBanner({
        appearance: 'error',
        title: 'Exception Request Failed',
        body: error instanceof Error ? error.message : 'Network error submitting exception.',
      });
    } finally {
      setBusyKey(null);
    }
  };

  const handleResolveException = async (
    exc: ExceptionRecord,
    resolution: 'APPROVED' | 'REJECTED'
  ): Promise<void> => {
    setBusyKey(`resolve:${exc.id}`);
    setBanner(null);
    try {
      const res = await callResolver<ActionResponse>('resolveException', {
        issueKey: exc.issueKey,
        exceptionId: exc.id,
        resolution,
      });
      if (res.ok) {
        setBanner({
          appearance: 'information',
          title: `Exception ${resolution}`,
          body: `Updated exception status for "${exc.decisionTitle}".`,
        });
        await loadState(false);
      } else {
        setBanner({
          appearance: 'error',
          title: 'Resolution Failed',
          body: res.error ?? 'Could not update exception.',
        });
      }
    } catch (error) {
      setBanner({
        appearance: 'error',
        title: 'Resolution Failed',
        body: error instanceof Error ? error.message : 'Network error updating exception.',
      });
    } finally {
      setBusyKey(null);
    }
  };

  const handleRegisterDecision = async (): Promise<void> => {
    setBusyKey('register-decision');
    setBanner(null);
    try {
      const res = await callResolver<ActionResponse>('registerQuickDecision', {
        issueKey: state?.issueKey || issueKey,
        confluencePageId: regPageId || undefined,
        title: regTitle || undefined,
        constraintSummary: regSummary || undefined,
        keywords: regKeywords || undefined,
        forbiddenTerms: regForbidden || undefined,
        requiredTerms: regRequired || undefined,
        domain: regDomain,
        severity: regSeverity,
      });
      if (res.ok) {
        setRegisterOpen(false);
        resetRegisterForm();
        setBanner({
          appearance: 'success',
          title: 'Decision Registered & Issue Re-Scanned',
          body: 'New organizational guardrail is now ACTIVE and evaluated against this ticket.',
        });
        await loadState(false);
      } else {
        setBanner({
          appearance: 'error',
          title: 'Registration Failed',
          body: res.error ?? 'Could not register decision.',
        });
      }
    } catch (error) {
      setBanner({
        appearance: 'error',
        title: 'Registration Failed',
        body: error instanceof Error ? error.message : 'Network error registering decision.',
      });
    } finally {
      setBusyKey(null);
    }
  };

  if (loading) {
    return (
      <Box padding="space.200">
        <Inline space="space.150" alignBlock="center">
          <Spinner size="medium" />
          <Text>Scanning Teamwork Graph &amp; active organizational decisions...</Text>
        </Inline>
      </Box>
    );
  }

  const scan = state?.scan;
  const status: ScanStatus = scan?.status ?? 'UNSCANNED';
  const statusBadge = getStatusBadgeProps(status, scan?.exceptionState);
  const activeCount = state?.activeDecisionCount ?? 0;
  const enforcedDecisionIds = new Set(
    (state?.recentIssueAudit ?? [])
      .filter((e) => e.eventType === 'DECISION_ENFORCED' && e.decisionId)
      .map((e) => e.decisionId as string)
  );
  const selectedDomainOption =
    DOMAIN_OPTIONS.find((o) => o.value === regDomain) ?? DOMAIN_OPTIONS[0];
  const selectedSeverityOption =
    SEVERITY_OPTIONS.find((o) => o.value === regSeverity) ?? SEVERITY_OPTIONS[0];
  const justificationLen = justification.trim().length;

  return (
    <Stack space="space.150">
      {/* Top Status & Action Bar */}
      <Inline spread="space-between" alignBlock="center">
        <Inline space="space.100" alignBlock="center">
          <Lozenge appearance={statusBadge.appearance}>{statusBadge.label}</Lozenge>
          <Text size="small" color="color.text.subtlest">
            {activeCount} active rule{activeCount === 1 ? '' : 's'} · Scanned{' '}
            {formatTimestamp(scan?.scannedAt)}
          </Text>
        </Inline>
        <ButtonGroup>
          <LoadingButton
            appearance="subtle"
            isLoading={scanning}
            onClick={() => void loadState(true)}
          >
            Re-Scan Context
          </LoadingButton>
          <Button
            appearance="primary"
            onClick={() => {
              resetRegisterForm();
              setRegisterOpen(true);
            }}
          >
            Register Decision
          </Button>
        </ButtonGroup>
      </Inline>

      {/* Dismissible Banner Feedback */}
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

      {/* Teamwork Graph Provenance & Live Context Strip */}
      {scan?.graphContext && (
        <Box xcss={subtleBoxStyle}>
          <Stack space="space.075">
            <Inline space="space.100" alignBlock="center" shouldWrap>
              <Lozenge
                appearance={
                  scan.graphContext.source === 'TEAMWORK_GRAPH'
                    ? 'inprogress'
                    : scan.graphContext.source === 'HYBRID'
                      ? 'new'
                      : 'default'
                }
              >
                {scan.graphContext.source === 'TEAMWORK_GRAPH'
                  ? 'Teamwork Graph Live'
                  : scan.graphContext.source === 'HYBRID'
                    ? 'Teamwork Graph + Workspace'
                    : 'Workspace Context'}
              </Lozenge>
              <Text size="small" color="color.text.subtle">
                {scan.graphContext.diagnosticNote ??
                  `${scan.graphContext.relatedPages.length} page(s) · ${scan.graphContext.relatedIssues.length} issue(s) · ${scan.graphContext.teams.length} team(s)`}
              </Text>
            </Inline>
            {(scan.graphContext.teams.length > 0 || scan.graphContext.pageOwners.length > 0) && (
              <TagGroup>
                {scan.graphContext.teams.slice(0, 3).map((t) => (
                  <Tag key={t.ari} text={`Team: ${t.title ?? 'Team'}`} color="purpleLight" />
                ))}
                {scan.graphContext.pageOwners.slice(0, 3).map((o) => (
                  <Tag key={o.ari} text={`RFC Owner: ${o.title ?? 'Owner'}`} color="tealLight" />
                ))}
              </TagGroup>
            )}
          </Stack>
        </Box>
      )}

      {/* No active decisions yet */}
      {activeCount === 0 && (
        <EmptyState
          header="No Active Compliance Decisions Registered"
          description="Import a Confluence Decision RFC from the DecisionTrace Registry project page or register your first architectural guardrail here."
          primaryAction={
            <Button
              appearance="primary"
              onClick={() => {
                resetRegisterForm();
                setRegisterOpen(true);
              }}
            >
              Register First Decision
            </Button>
          }
        />
      )}

      {/* Aligned State */}
      {activeCount > 0 && status === 'ALIGNED' && (
        <SectionMessage appearance="success" title="No Decision Drift Detected">
          <Text>
            This issue is aligned with all {scan?.evaluatedDecisionCount ?? activeCount} active
            architectural and compliance decisions.
          </Text>
        </SectionMessage>
      )}

      {/* Matched Conflicts List */}
      {scan && scan.matchedDecisions.length > 0 && (
        <Stack space="space.150">
          <Heading as="h4">
            Matched Governance Guardrails ({scan.matchedDecisions.length})
          </Heading>
          {scan.matchedDecisions.map((match) => {
            const rfcHref = resolveFullUrl(match.confluenceUrl, siteUrl);
            const isEnforced = enforcedDecisionIds.has(match.decisionId);
            return (
              <Box key={match.decisionId} xcss={cardStyle}>
                <Stack space="space.100">
                  <Inline spread="space-between" alignBlock="center">
                    <Inline space="space.100" alignBlock="center">
                      <Lozenge appearance={getSeverityAppearance(match.severity)}>
                        {match.severity}
                      </Lozenge>
                      <Text weight="bold">{match.decisionTitle}</Text>
                      {isEnforced && <Lozenge appearance="success">ENFORCED</Lozenge>}
                    </Inline>
                    <Inline space="space.075" alignBlock="center">
                      <Badge appearance="important">{match.confidenceScore}%</Badge>
                      <Lozenge appearance="default">{formatMatchType(match.matchType)}</Lozenge>
                    </Inline>
                  </Inline>

                  <Text>{match.reason}</Text>

                  <TagGroup>
                    <Tag text={match.domain} color="blueLight" />
                    {match.matchedForbiddenTerms.map((term) => (
                      <Tag key={`f-${term}`} text={`Forbidden: ${term}`} color="redLight" />
                    ))}
                    {match.missingRequiredTerms.map((term) => (
                      <Tag key={`m-${term}`} text={`Missing: ${term}`} color="yellowLight" />
                    ))}
                  </TagGroup>

                  <Inline spread="space-between" alignBlock="center" shouldWrap>
                    <Inline space="space.150" alignBlock="center">
                      {isRenderableAccountId(match.ownerAccountId) ? (
                        <Inline space="space.050" alignBlock="center">
                          <Text size="small" color="color.text.subtlest">
                            Owner:
                          </Text>
                          <User accountId={match.ownerAccountId} />
                        </Inline>
                      ) : (
                        <Text size="small" color="color.text.subtlest">
                          Owner: {match.ownerDisplayName ?? match.ownerAccountId}
                        </Text>
                      )}
                      {rfcHref && (
                        <Link href={rfcHref} openNewTab>
                          View Confluence RFC
                        </Link>
                      )}
                    </Inline>
                    <ButtonGroup>
                      <LoadingButton
                        appearance="subtle"
                        isLoading={busyKey === `enforce:${match.decisionId}`}
                        isDisabled={busyKey !== null}
                        onClick={() => void handleEnforce(match)}
                      >
                        {isEnforced ? 'Re-Acknowledge' : 'Acknowledge & Enforce'}
                      </LoadingButton>
                      <Button
                        appearance="warning"
                        isDisabled={busyKey !== null}
                        onClick={() => {
                          setExceptionTarget(match);
                          setJustification('');
                        }}
                      >
                        Request Exception
                      </Button>
                    </ButtonGroup>
                  </Inline>

                  {match.graphProvenance && (
                    <Text size="small" color="color.text.information">
                      {match.graphProvenance}
                    </Text>
                  )}
                </Stack>
              </Box>
            );
          })}
        </Stack>
      )}

      {/* Exceptions Section */}
      {scan && scan.exceptions.length > 0 && (
        <Stack space="space.100">
          <Heading as="h4">Logged Exceptions ({scan.exceptions.length})</Heading>
          {scan.exceptions.map((exc) => (
            <Box key={exc.id} xcss={subtleBoxStyle}>
              <Stack space="space.075">
                <Inline spread="space-between" alignBlock="center">
                  <Inline space="space.100" alignBlock="center">
                    <Lozenge
                      appearance={
                        exc.status === 'APPROVED'
                          ? 'success'
                          : exc.status === 'REJECTED'
                            ? 'removed'
                            : 'moved'
                      }
                    >
                      {exc.status}
                    </Lozenge>
                    <Text weight="semibold">{exc.decisionTitle}</Text>
                  </Inline>
                  {exc.status === 'PENDING' && (
                    <ButtonGroup>
                      <LoadingButton
                        appearance="primary"
                        spacing="compact"
                        isLoading={busyKey === `resolve:${exc.id}`}
                        isDisabled={busyKey !== null}
                        onClick={() => void handleResolveException(exc, 'APPROVED')}
                      >
                        Approve
                      </LoadingButton>
                      <Button
                        appearance="danger"
                        spacing="compact"
                        isDisabled={busyKey !== null}
                        onClick={() => void handleResolveException(exc, 'REJECTED')}
                      >
                        Reject
                      </Button>
                    </ButtonGroup>
                  )}
                </Inline>
                <Text size="small">Justification: {exc.justification}</Text>
                <Inline space="space.075" alignBlock="center">
                  <Text size="small" color="color.text.subtlest">
                    Requested by
                  </Text>
                  {isRenderableAccountId(exc.requestedByAccountId) ? (
                    <User accountId={exc.requestedByAccountId} />
                  ) : (
                    <Text size="small" color="color.text.subtlest">
                      {exc.requestedByDisplayName ?? exc.requestedByAccountId}
                    </Text>
                  )}
                  <Text size="small" color="color.text.subtlest">
                    · {formatTimestamp(exc.createdAt)}
                  </Text>
                </Inline>
              </Stack>
            </Box>
          ))}
        </Stack>
      )}

      {/* Recent Issue Audit Activity */}
      {state && state.recentIssueAudit.length > 0 && (
        <Stack space="space.075">
          <Text size="small" weight="bold" color="color.text.subtle">
            Recent Audit Trail ({state.recentIssueAudit.length})
          </Text>
          {state.recentIssueAudit.slice(0, 5).map((ev) => (
            <Text key={ev.id} size="small" color="color.text.subtlest">
              [{ev.eventType}] {ev.decisionTitle ? `${ev.decisionTitle} — ` : ''}
              {ev.actorDisplayName ?? ev.actorAccountId} · {formatTimestamp(ev.timestamp)}
            </Text>
          ))}
        </Stack>
      )}

      {/* Exception Request Modal */}
      <ModalTransition>
        {exceptionTarget && (
          <Modal
            onClose={() => {
              setExceptionTarget(null);
              setJustification('');
            }}
            width="medium"
          >
            <ModalHeader>
              <ModalTitle>Request Compliance Exception</ModalTitle>
            </ModalHeader>
            <ModalBody>
              <Stack space="space.150">
                <Text>
                  Decision: <Text weight="bold">{exceptionTarget.decisionTitle}</Text> (
                  {exceptionTarget.severity})
                </Text>
                <Box>
                  <Label labelFor="exc-justification">
                    Business &amp; Technical Justification (immutable audit log)
                  </Label>
                  <TextArea
                    id="exc-justification"
                    placeholder="Explain compensating controls, risk owner approval, and remediation target date..."
                    value={justification}
                    onChange={(e) => setJustification(e.target.value)}
                    minimumRows={4}
                  />
                  <HelperMessage>
                    {justificationLen < 10
                      ? `Minimum 10 characters required for compliance audit trail (${justificationLen}/10).`
                      : `Ready to submit (${justificationLen} characters).`}
                  </HelperMessage>
                </Box>
              </Stack>
            </ModalBody>
            <ModalFooter>
              <Button
                appearance="subtle"
                onClick={() => {
                  setExceptionTarget(null);
                  setJustification('');
                }}
              >
                Cancel
              </Button>
              <LoadingButton
                appearance="warning"
                isLoading={busyKey === 'submit-exception'}
                isDisabled={justificationLen < 10 || busyKey !== null}
                onClick={() => void handleSubmitException()}
              >
                Submit Exception
              </LoadingButton>
            </ModalFooter>
          </Modal>
        )}
      </ModalTransition>

      {/* Quick Register Decision Modal */}
      <ModalTransition>
        {registerOpen && (
          <Modal
            onClose={() => {
              setRegisterOpen(false);
              resetRegisterForm();
            }}
            width="medium"
          >
            <ModalHeader>
              <ModalTitle>Register Organizational Decision</ModalTitle>
            </ModalHeader>
            <ModalBody>
              <Stack space="space.150">
                <Box>
                  <Label labelFor="reg-page-id">
                    Confluence Page ID (optional — auto-parses RFC rules)
                  </Label>
                  <Textfield
                    id="reg-page-id"
                    placeholder="e.g. 425986 (leave blank for manual entry)"
                    value={regPageId}
                    onChange={(e) => setRegPageId(e.target.value)}
                  />
                  <HelperMessage>
                    When a Page ID is provided, Domain and Severity default to Auto-detect unless
                    explicitly overridden below.
                  </HelperMessage>
                </Box>
                <Box>
                  <Label labelFor="reg-title">Decision Title</Label>
                  <Textfield
                    id="reg-title"
                    placeholder="e.g. RFC-001: PII Encryption & Analytics Prohibition"
                    value={regTitle}
                    onChange={(e) => setRegTitle(e.target.value)}
                  />
                </Box>
                <Box>
                  <Label labelFor="reg-summary">Constraint Summary</Label>
                  <TextArea
                    id="reg-summary"
                    placeholder="All PII must be encrypted at rest with AES-256 and never logged to third-party analytics."
                    value={regSummary}
                    onChange={(e) => setRegSummary(e.target.value)}
                    minimumRows={3}
                  />
                </Box>
                <Inline space="space.150">
                  <Box>
                    <Label labelFor="reg-domain">Domain</Label>
                    <Select
                      inputId="reg-domain"
                      options={DOMAIN_OPTIONS}
                      value={selectedDomainOption}
                      onChange={(opt) => {
                        if (opt && !Array.isArray(opt)) setRegDomain(opt.value);
                      }}
                    />
                  </Box>
                  <Box>
                    <Label labelFor="reg-severity">Severity</Label>
                    <Select
                      inputId="reg-severity"
                      options={SEVERITY_OPTIONS}
                      value={selectedSeverityOption}
                      onChange={(opt) => {
                        if (opt && !Array.isArray(opt)) setRegSeverity(opt.value);
                      }}
                    />
                  </Box>
                </Inline>
                <Box>
                  <Label labelFor="reg-keywords">Topic Keywords (comma-separated)</Label>
                  <Textfield
                    id="reg-keywords"
                    placeholder="pii, customer data, telemetry, logging"
                    value={regKeywords}
                    onChange={(e) => setRegKeywords(e.target.value)}
                  />
                </Box>
                <Box>
                  <Label labelFor="reg-forbidden">Forbidden Patterns (comma-separated)</Label>
                  <Textfield
                    id="reg-forbidden"
                    placeholder="mixpanel, third-party analytics, plaintext, md5"
                    value={regForbidden}
                    onChange={(e) => setRegForbidden(e.target.value)}
                  />
                </Box>
                <Box>
                  <Label labelFor="reg-required">Required Guardrails (comma-separated)</Label>
                  <Textfield
                    id="reg-required"
                    placeholder="aes-256, kms, encrypted at rest"
                    value={regRequired}
                    onChange={(e) => setRegRequired(e.target.value)}
                  />
                </Box>
              </Stack>
            </ModalBody>
            <ModalFooter>
              <Button
                appearance="subtle"
                onClick={() => {
                  setRegisterOpen(false);
                  resetRegisterForm();
                }}
              >
                Cancel
              </Button>
              <LoadingButton
                appearance="primary"
                isLoading={busyKey === 'register-decision'}
                isDisabled={
                  busyKey !== null || (!regPageId.trim() && (!regTitle.trim() || !regSummary.trim()))
                }
                onClick={() => void handleRegisterDecision()}
              >
                Save &amp; Re-Scan Issue
              </LoadingButton>
            </ModalFooter>
          </Modal>
        )}
      </ModalTransition>
    </Stack>
  );
};

ForgeReconciler.render(
  <React.StrictMode>
    <IssuePanelApp />
  </React.StrictMode>
);
