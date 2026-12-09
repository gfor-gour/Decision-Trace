import React, { useCallback, useEffect, useRef, useState } from 'react';
import ForgeReconciler, {
  Box,
  Button,
  ButtonGroup,
  EmptyState,
  Heading,
  HelperMessage,
  Inline,
  Label,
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
  isRenderableAccountId,
  scanStatusPresentation,
  severityAppearance,
} from './scanPresentation';
import type {
  AuditEvent,
  ExceptionRecord,
  MatchedDecision,
  RequiredControlMode,
  ScanResult,
} from '../types';

interface IssueGovernanceResponse {
  ok: boolean;
  issueKey: string;
  scan?: ScanResult;
  activeDecisionCount: number;
  recentIssueAudit: AuditEvent[];
  viewerAccountId?: string;
  canManagePolicies?: boolean;
  canResolveExceptionIds?: string[];
  withdrawableExceptionIds?: string[];
  supersededDecisionIds?: string[];
  coverageNote?: string;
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

type QuickRequiredControlMode = 'AUTO' | RequiredControlMode;

const REQUIRED_CONTROL_MODE_OPTIONS: { label: string; value: QuickRequiredControlMode }[] = [
  { label: 'Auto-detect from RFC / Text (default ALL)', value: 'AUTO' },
  { label: 'All listed controls required', value: 'ALL' },
  { label: 'Any single control satisfies', value: 'ANY' },
];

type WithdrawActionResponse = ActionResponse & Partial<IssueGovernanceResponse>;

const IssuePanelApp = (): React.ReactElement => {
  const context = useProductContext();
  const [loading, setLoading] = useState(true);
  const [scanning, setScanning] = useState(false);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [state, setState] = useState<IssueGovernanceResponse | null>(null);
  const loadRequest = useRef(0);
  const hasLoadedRef = useRef(false);
  const [banner, setBanner] = useState<{
    appearance: 'success' | 'error' | 'information';
    title: string;
    body: string;
  } | null>(null);
  const [modalError, setModalError] = useState<string | null>(null);

  // Exception request modal state
  const [exceptionTarget, setExceptionTarget] = useState<MatchedDecision | null>(null);
  const [justification, setJustification] = useState('');

  // Quick register policy modal state
  const [registerOpen, setRegisterOpen] = useState(false);
  const [regPageId, setRegPageId] = useState('');
  const [regTitle, setRegTitle] = useState('');
  const [regSummary, setRegSummary] = useState('');
  const [regKeywords, setRegKeywords] = useState('');
  const [regForbidden, setRegForbidden] = useState('');
  const [regRequired, setRegRequired] = useState('');
  const [regRequiredMode, setRegRequiredMode] = useState<QuickRequiredControlMode>('AUTO');
  const [regDomain, setRegDomain] = useState('AUTO');
  const [regSeverity, setRegSeverity] = useState('AUTO');

  const siteUrl = context?.siteUrl;

  const resetRegisterForm = (): void => {
    setRegPageId('');
    setRegTitle('');
    setRegSummary('');
    setRegKeywords('');
    setRegForbidden('');
    setRegRequired('');
    setRegRequiredMode('AUTO');
    setRegDomain('AUTO');
    setRegSeverity('AUTO');
    setModalError(null);
  };

  const closeExceptionModal = (): void => {
    setExceptionTarget(null);
    setJustification('');
    setModalError(null);
  };

  const closeRegisterModal = (): void => {
    setRegisterOpen(false);
    resetRegisterForm();
  };

  const loadState = useCallback(async (forceRescan = false) => {
    const requestId = ++loadRequest.current;
    if (forceRescan) {
      setScanning(true);
      setBanner(null);
    } else if (hasLoadedRef.current) {
      setScanning(true);
    } else {
      setLoading(true);
    }

    try {
      const res = await callResolver<IssueGovernanceResponse>('getIssueGovernanceState', {});
      if (requestId !== loadRequest.current) return;
      hasLoadedRef.current = true;
      setState(res);
      if (!res.ok && res.error) {
        setBanner({
          appearance: 'error',
          title: 'Governance Scan Error',
          body: res.error,
        });
      }
    } catch {
      if (requestId !== loadRequest.current) return;
      if (!hasLoadedRef.current) {
        setState(null);
      }
      setBanner({
        appearance: 'error',
        title: 'Connection Error',
        body: 'The issue check could not load. Try again.',
      });
    } finally {
      if (requestId === loadRequest.current) {
        setLoading(false);
        setScanning(false);
      }
    }
  }, []);

  useEffect(() => {
    void loadState(false);
    return () => {
      ++loadRequest.current;
    };
  }, [loadState]);

  const handleAcknowledge = async (match: MatchedDecision): Promise<void> => {
    setBusyKey(`acknowledge:${match.decisionId}`);
    setBanner(null);
    try {
      const res = await callResolver<ActionResponse>('acknowledgeAndEnforce', {
        decisionId: match.decisionId,
      });
      if (res.ok) {
        setBanner({
          appearance: 'success',
          title: 'Acknowledgement recorded',
          body: res.message ?? `Recorded your acknowledgement of “${match.decisionTitle}”.`,
        });
        await loadState(false);
      } else {
        setBanner({
          appearance: 'error',
          title: 'Action Failed',
          body: res.error ?? 'Could not record the acknowledgement.',
        });
      }
    } catch (error) {
      setBanner({
        appearance: 'error',
        title: 'Action Failed',
        body: error instanceof Error ? error.message : 'Could not record the acknowledgement.',
      });
    } finally {
      setBusyKey(null);
    }
  };

  const handleSubmitException = async (): Promise<void> => {
    if (!exceptionTarget) return;
    setBusyKey('submit-exception');
    setModalError(null);
    try {
      const res = await callResolver<ActionResponse>('requestException', {
        decisionId: exceptionTarget.decisionId,
        justification,
      });
      if (res.ok) {
        const decisionTitle = exceptionTarget.decisionTitle;
        closeExceptionModal();
        setBanner({
          appearance: 'success',
          title: 'Exception request logged',
          body:
            res.message ??
            `The exception request for “${decisionTitle}” is awaiting review.`,
        });
        await loadState(false);
      } else {
        setModalError(res.error ?? 'Could not submit the exception request.');
      }
    } catch (error) {
      setModalError(
        error instanceof Error ? error.message : 'Network error submitting exception request.'
      );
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
        exceptionId: exc.id,
        resolution,
      });
      if (res.ok) {
        setBanner({
          appearance: 'information',
          title: resolution === 'APPROVED' ? 'Exception approved' : 'Exception rejected',
          body: `Updated exception status for “${exc.decisionTitle}”.`,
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

  const handleWithdrawException = async (exc: ExceptionRecord): Promise<void> => {
    setBusyKey(`withdraw:${exc.id}`);
    setBanner(null);
    try {
      const res = await callResolver<WithdrawActionResponse>('withdrawException', {
        exceptionId: exc.id,
      });
      if (res.ok) {
        setBanner({
          appearance: 'information',
          title: 'Exception request withdrawn',
          body: res.message ?? `Withdrew your exception request for “${exc.decisionTitle}”.`,
        });
        if (res.scan) {
          hasLoadedRef.current = true;
          setState((current) => ({
            ok: true,
            issueKey: res.issueKey ?? current?.issueKey ?? '',
            scan: res.scan,
            activeDecisionCount: res.activeDecisionCount ?? current?.activeDecisionCount ?? 0,
            recentIssueAudit: res.recentIssueAudit ?? current?.recentIssueAudit ?? [],
            viewerAccountId: res.viewerAccountId ?? current?.viewerAccountId,
            canManagePolicies: res.canManagePolicies ?? current?.canManagePolicies,
            canResolveExceptionIds: res.canResolveExceptionIds ?? current?.canResolveExceptionIds,
            withdrawableExceptionIds:
              res.withdrawableExceptionIds ?? current?.withdrawableExceptionIds,
            supersededDecisionIds: res.supersededDecisionIds ?? current?.supersededDecisionIds,
            coverageNote: res.coverageNote ?? current?.coverageNote,
          }));
        } else {
          await loadState(false);
        }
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

  const handleRegisterDecision = async (): Promise<void> => {
    setBusyKey('register-decision');
    setModalError(null);
    try {
      const res = await callResolver<ActionResponse>('registerQuickDecision', {
        confluencePageId: regPageId || undefined,
        title: regTitle || undefined,
        constraintSummary: regSummary || undefined,
        keywords: regKeywords || undefined,
        forbiddenTerms: regForbidden || undefined,
        requiredTerms: regRequired || undefined,
        requiredControlMode: regRequiredMode === 'AUTO' ? undefined : regRequiredMode,
        domain: regDomain,
        severity: regSeverity,
      });
      if (res.ok) {
        closeRegisterModal();
        setBanner({
          appearance: 'success',
          title: 'Policy activated',
          body: 'The policy is active. The issue check will refresh.',
        });
        await loadState(false);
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

  if (loading && !state) {
    return (
      <Box padding="space.200">
        <Inline space="space.150" alignBlock="center">
          <Spinner size="medium" />
          <Text>Loading this issue’s policy check…</Text>
        </Inline>
      </Box>
    );
  }

  const scan = state?.scan;
  const coverageNote = state?.coverageNote ?? scan?.coverageNote;
  const status = displayScanStatus(scan?.status, scan?.evaluatedDecisionCount);
  const statusBadge = scanStatusPresentation(status, scan?.exceptionState);
  const canManagePolicies = state?.canManagePolicies === true;
  const viewerAccountId = state?.viewerAccountId;
  const reviewableExceptions = new Set(state?.canResolveExceptionIds);
  const withdrawableExceptions = new Set(state?.withdrawableExceptionIds);
  const supersededDecisionIds = new Set(state?.supersededDecisionIds ?? []);
  const nowMs = Date.now();
  const findingByDecisionId = new Map(
    (scan?.matchedDecisions ?? []).map((match) => [match.decisionId, match])
  );
  const activeExceptionDecisions = new Set(
    scan?.exceptions
      .filter((exception) => scan.activeExceptionIds.includes(exception.id))
      .map((exception) => exception.decisionId)
  );
  const acknowledgedDecisionIds = new Set(
    (state?.recentIssueAudit ?? [])
      .filter((event) => event.eventType === 'DECISION_ENFORCED')
      .flatMap((event) => (event.decisionId ? [event.decisionId] : []))
  );
  const selectedDomainOption =
    DOMAIN_OPTIONS.find((o) => o.value === regDomain) ?? DOMAIN_OPTIONS[0];
  const selectedSeverityOption =
    SEVERITY_OPTIONS.find((o) => o.value === regSeverity) ?? SEVERITY_OPTIONS[0];
  const selectedRequiredModeOption =
    REQUIRED_CONTROL_MODE_OPTIONS.find((o) => o.value === regRequiredMode) ??
    REQUIRED_CONTROL_MODE_OPTIONS[0];
  const justificationLen = justification.trim().length;
  const hasManualControls = Boolean(regForbidden.trim() || regRequired.trim());
  const canSubmitQuickRegister = Boolean(
    regPageId.trim() || (regTitle.trim() && regSummary.trim() && hasManualControls)
  );

  return (
    <Stack space="space.150">
      {/* Top Status & Action Bar */}
      <Inline spread="space-between" alignBlock="center" shouldWrap>
        <Inline space="space.100" alignBlock="center" shouldWrap>
          <Lozenge appearance={statusBadge.appearance}>{statusBadge.label}</Lozenge>
          {scan && (
            <Text size="small" color="color.text.subtle">
              {scan.evaluatedDecisionCount} {scan.evaluatedDecisionCount === 1 ? 'policy' : 'policies'} checked
              {' · '}{formatTimestamp(scan.scannedAt)}
            </Text>
          )}
        </Inline>
        <ButtonGroup>
          <LoadingButton
            appearance="subtle"
            isLoading={scanning}
            isDisabled={busyKey !== null}
            onClick={() => void loadState(true)}
          >
            Recheck issue
          </LoadingButton>
          {canManagePolicies && status !== 'NO_POLICIES' && (
            <Button
              appearance="subtle"
              isDisabled={busyKey !== null || scanning}
              onClick={() => {
                resetRegisterForm();
                setRegisterOpen(true);
              }}
            >
              Register policy
            </Button>
          )}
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

      {coverageNote && (
        <SectionMessage appearance="warning" title="Partial policy coverage">
          <Text>{coverageNote}</Text>
        </SectionMessage>
      )}

      {status === 'NO_POLICIES' && (
        <EmptyState
          header="No policies configured"
          description="A Jira administrator can import an approved Confluence RFC or load starter compliance policies in DecisionTrace Registry."
          primaryAction={
            canManagePolicies ? (
              <Button
                appearance="primary"
                isDisabled={busyKey !== null || scanning}
                onClick={() => {
                  resetRegisterForm();
                  setRegisterOpen(true);
                }}
              >
                Register a policy
              </Button>
            ) : undefined
          }
        />
      )}

      {status === 'UNSCANNED' && !banner && (
        <SectionMessage appearance="warning" title="Check unavailable">
          <Text>DecisionTrace could not check this issue. Retry when the issue and policies are available.</Text>
        </SectionMessage>
      )}

      {status === 'ALIGNED' && (
        <SectionMessage appearance="success">
          <Text>
            The check found no drift against the active policies for this issue.
          </Text>
        </SectionMessage>
      )}

      {/* Matched Conflicts List */}
      {scan && scan.matchedDecisions.length > 0 && (
        <Stack space="space.150">
          <Heading as="h4">Policy findings</Heading>
          {scan.matchedDecisions.map((match) => {
            const acknowledged = acknowledgedDecisionIds.has(match.decisionId);
            const hasActiveException = activeExceptionDecisions.has(match.decisionId);
            return (
              <Box key={match.decisionId} xcss={cardStyle}>
                <Stack space="space.100">
                  <Inline space="space.100" alignBlock="center" shouldWrap>
                    <Lozenge appearance={severityAppearance(match.severity)}>
                      {match.severity}
                    </Lozenge>
                    <Text weight="bold">{match.decisionTitle}</Text>
                    {acknowledged && <Lozenge appearance="default">Acknowledged</Lozenge>}
                  </Inline>

                  <DecisionEvidence decision={match} />
                  <DecisionSource decision={match} siteUrl={siteUrl} />

                  <ButtonGroup>
                    {acknowledged ? (
                      <Button appearance="subtle" isDisabled>
                        Acknowledgement recorded
                      </Button>
                    ) : (
                      <LoadingButton
                        appearance="subtle"
                        isLoading={busyKey === `acknowledge:${match.decisionId}`}
                        isDisabled={busyKey !== null || scanning}
                        onClick={() => void handleAcknowledge(match)}
                      >
                        Record acknowledgement
                      </LoadingButton>
                    )}
                    {!hasActiveException && (
                      <Button
                        appearance="default"
                        isDisabled={busyKey !== null || scanning}
                        onClick={() => {
                          setModalError(null);
                          setExceptionTarget(match);
                          setJustification('');
                        }}
                      >
                        Request exception
                      </Button>
                    )}
                  </ButtonGroup>
                </Stack>
              </Box>
            );
          })}
        </Stack>
      )}

      {/* Exceptions Section */}
      {scan && scan.exceptions.length > 0 && (
        <Stack space="space.100">
          <Heading as="h4">Logged exceptions ({scan.exceptions.length})</Heading>
          {scan.exceptions.map((exc) => {
            const exceptionStatus = exceptionStatusPresentation(exc);
            const canResolve = reviewableExceptions.has(exc.id);
            const canWithdraw = withdrawableExceptions.has(exc.id);
            const isRequester = Boolean(
              viewerAccountId && exc.requestedByAccountId === viewerAccountId
            );
            const isExpired = Boolean(exc.expiresAt && Date.parse(exc.expiresAt) <= nowMs);
            const activeFinding = findingByDecisionId.get(exc.decisionId);
            const isSupersededByPolicyUpdate =
              (exc.status === 'APPROVED' || exc.status === 'PENDING') &&
              !scan.activeExceptionIds.includes(exc.id) &&
              Boolean(
                supersededDecisionIds.has(exc.decisionId) ||
                  (activeFinding?.decisionRevision &&
                    exc.decisionRevision &&
                    exc.decisionRevision !== activeFinding.decisionRevision) ||
                  (!activeFinding &&
                    scan.matchedDecisions.some(
                      (match) =>
                        match.decisionTitle === exc.decisionTitle &&
                        match.decisionId !== exc.decisionId
                    ))
              );
            return (
              <Box key={exc.id} xcss={subtleBoxStyle}>
                <Stack space="space.075">
                  <Inline spread="space-between" alignBlock="center" shouldWrap>
                    <Inline space="space.100" alignBlock="center" shouldWrap>
                      <Lozenge appearance={exceptionStatus.appearance}>
                        {exceptionStatus.label}
                      </Lozenge>
                      {isSupersededByPolicyUpdate && (
                        <Lozenge appearance="moved">Superseded by policy update</Lozenge>
                      )}
                      <Text weight="semibold">{exc.decisionTitle}</Text>
                    </Inline>
                    {exc.status === 'PENDING' && canResolve && (
                      <ButtonGroup>
                        <LoadingButton
                          appearance="primary"
                          spacing="compact"
                          isLoading={busyKey === `resolve:${exc.id}`}
                          isDisabled={busyKey !== null || scanning}
                          onClick={() => void handleResolveException(exc, 'APPROVED')}
                        >
                          Approve
                        </LoadingButton>
                        <Button
                          appearance="danger"
                          spacing="compact"
                          isDisabled={busyKey !== null || scanning}
                          onClick={() => void handleResolveException(exc, 'REJECTED')}
                        >
                          Reject
                        </Button>
                      </ButtonGroup>
                    )}
                    {exc.status === 'PENDING' && !canResolve && canWithdraw && (
                      <LoadingButton
                        appearance="subtle"
                        spacing="compact"
                        isLoading={busyKey === `withdraw:${exc.id}`}
                        isDisabled={busyKey !== null || scanning}
                        onClick={() => void handleWithdrawException(exc)}
                      >
                        Withdraw request
                      </LoadingButton>
                    )}
                  </Inline>
                  {exc.status === 'PENDING' && !canResolve && (
                    <Text size="small" color="color.text.subtle">
                      {isSupersededByPolicyUpdate
                        ? 'Superseded — request a fresh exception'
                        : isExpired
                          ? 'Expired'
                          : canWithdraw || isRequester
                            ? 'Awaiting another reviewer (self-approval disabled)'
                            : 'Awaiting policy owner or admin review'}
                    </Text>
                  )}
                  <Text size="small">{exc.justification}</Text>
                  <Inline space="space.075" alignBlock="center" shouldWrap>
                    <Text size="small" color="color.text.subtlest">
                      Requested by
                    </Text>
                    {isRenderableAccountId(exc.requestedByAccountId) ? (
                      <User accountId={exc.requestedByAccountId} />
                    ) : (
                      <Text size="small" color="color.text.subtlest">
                        {exc.requestedByDisplayName ?? 'Atlassian user'}
                      </Text>
                    )}
                    <Text size="small" color="color.text.subtlest">
                      · {formatTimestamp(exc.createdAt)}
                    </Text>
                  </Inline>
                  {exc.expiresAt && exc.status !== 'WITHDRAWN' && (
                    <Text size="small" color="color.text.subtle">
                      Expires {formatTimestamp(exc.expiresAt)}
                    </Text>
                  )}
                </Stack>
              </Box>
            );
          })}
        </Stack>
      )}

      {/* Recent Issue Audit Activity */}
      {state && state.recentIssueAudit.length > 0 && (
        <Stack space="space.075">
          <Text size="small" weight="bold" color="color.text.subtle">
            Recent audit trail ({state.recentIssueAudit.length})
          </Text>
          {state.recentIssueAudit.slice(0, 5).map((ev) => (
            <Inline key={ev.id} space="space.075" alignBlock="center" shouldWrap>
              <Lozenge appearance="default">{formatAuditEventLabel(ev.eventType)}</Lozenge>
              <Text size="small" color="color.text.subtlest">
                {ev.decisionTitle ? `${ev.decisionTitle} — ` : ''}
                {ev.actorDisplayName ?? ev.actorAccountId} · {formatTimestamp(ev.timestamp)}
              </Text>
            </Inline>
          ))}
        </Stack>
      )}

      {/* Exception Request Modal */}
      <ModalTransition>
        {exceptionTarget && (
          <Modal
            onClose={() => {
              if (busyKey !== 'submit-exception') closeExceptionModal();
            }}
            width="medium"
          >
            <ModalHeader>
              <ModalTitle>Request policy exception</ModalTitle>
            </ModalHeader>
            <ModalBody>
              <Stack space="space.150">
                {modalError && (
                  <SectionMessage appearance="error" title="Exception request failed">
                    <Text>{modalError}</Text>
                  </SectionMessage>
                )}
                <Inline space="space.050" alignBlock="center" shouldWrap>
                  <Text>Policy:</Text>
                  <Text weight="bold">{exceptionTarget.decisionTitle}</Text>
                  <Text color="color.text.subtle">({exceptionTarget.severity})</Text>
                </Inline>
                <Box>
                  <Label labelFor="exc-justification">Business and technical justification</Label>
                  <TextArea
                    id="exc-justification"
                    placeholder="Explain the reason, compensating controls, and when the issue will be resolved."
                    value={justification}
                    onChange={(e) => setJustification(e.target.value)}
                    minimumRows={4}
                  />
                  <HelperMessage>
                    Enter at least 10 characters. A policy owner or admin other than the requester can approve or reject the request.
                  </HelperMessage>
                </Box>
              </Stack>
            </ModalBody>
            <ModalFooter>
              <Button
                appearance="subtle"
                isDisabled={busyKey === 'submit-exception'}
                onClick={closeExceptionModal}
              >
                Cancel
              </Button>
              <LoadingButton
                appearance="warning"
                isLoading={busyKey === 'submit-exception'}
                isDisabled={justificationLen < 10 || busyKey !== null}
                onClick={() => void handleSubmitException()}
              >
                Submit exception request
              </LoadingButton>
            </ModalFooter>
          </Modal>
        )}
      </ModalTransition>

      {/* Quick Register Policy Modal */}
      <ModalTransition>
        {registerOpen && (
          <Modal
            onClose={() => {
              if (busyKey !== 'register-decision') closeRegisterModal();
            }}
            width="medium"
          >
            <ModalHeader>
              <ModalTitle>Register policy</ModalTitle>
            </ModalHeader>
            <ModalBody>
              <Stack space="space.150">
                {modalError && (
                  <SectionMessage appearance="error" title="Could not activate policy">
                    <Text>{modalError}</Text>
                  </SectionMessage>
                )}
                <Box>
                  <Label labelFor="reg-page-id">
                    Confluence page ID (optional — auto-parses RFC rules)
                  </Label>
                  <Textfield
                    id="reg-page-id"
                    placeholder="e.g. 425986 (leave blank for manual entry)"
                    value={regPageId}
                    onChange={(e) => setRegPageId(e.target.value)}
                  />
                  <HelperMessage>
                    When a Page ID is provided, Domain, Severity, and Required control mode default
                    to Auto-detect unless explicitly overridden below.
                  </HelperMessage>
                </Box>
                <Box>
                  <Label labelFor="reg-title">Policy title</Label>
                  <Textfield
                    id="reg-title"
                    placeholder="e.g. RFC-001: PII Encryption & Analytics Prohibition"
                    value={regTitle}
                    onChange={(e) => setRegTitle(e.target.value)}
                  />
                </Box>
                <Box>
                  <Label labelFor="reg-summary">Policy summary</Label>
                  <TextArea
                    id="reg-summary"
                    placeholder="All PII must be encrypted at rest with AES-256 and never logged to third-party analytics."
                    value={regSummary}
                    onChange={(e) => setRegSummary(e.target.value)}
                    minimumRows={3}
                  />
                </Box>
                <Inline space="space.150" shouldWrap>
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
                  <Label labelFor="reg-keywords">Topic keywords (comma-separated)</Label>
                  <Textfield
                    id="reg-keywords"
                    placeholder="pii, customer data, telemetry, logging"
                    value={regKeywords}
                    onChange={(e) => setRegKeywords(e.target.value)}
                  />
                </Box>
                <Box>
                  <Label labelFor="reg-forbidden">Prohibited patterns (comma-separated)</Label>
                  <Textfield
                    id="reg-forbidden"
                    placeholder="mixpanel, external event collector, plaintext, md5"
                    value={regForbidden}
                    onChange={(e) => setRegForbidden(e.target.value)}
                  />
                </Box>
                <Box>
                  <Label labelFor="reg-required">Required controls (comma-separated)</Label>
                  <Textfield
                    id="reg-required"
                    placeholder="pseudonymization, kms, aes-256"
                    value={regRequired}
                    onChange={(e) => setRegRequired(e.target.value)}
                  />
                  <HelperMessage>
                    For manual policies, enter at least one prohibited pattern or required control.
                  </HelperMessage>
                </Box>
                <Box>
                  <Label labelFor="reg-required-mode">Required control mode</Label>
                  <Select
                    inputId="reg-required-mode"
                    options={REQUIRED_CONTROL_MODE_OPTIONS}
                    value={selectedRequiredModeOption}
                    onChange={(opt) => {
                      if (opt && !Array.isArray(opt)) {
                        setRegRequiredMode(
                          opt.value === 'ALL' || opt.value === 'ANY' ? opt.value : 'AUTO'
                        );
                      }
                    }}
                  />
                </Box>
              </Stack>
            </ModalBody>
            <ModalFooter>
              <Button
                appearance="subtle"
                isDisabled={busyKey === 'register-decision'}
                onClick={closeRegisterModal}
              >
                Cancel
              </Button>
              <LoadingButton
                appearance="primary"
                isLoading={busyKey === 'register-decision'}
                isDisabled={busyKey !== null || !canSubmitQuickRegister}
                onClick={() => void handleRegisterDecision()}
              >
                Save &amp; recheck issue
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
