import { createHash, randomUUID } from 'node:crypto';
import { Filter, FilterConditions, kvs, WhereConditions } from '@forge/kvs';
import type {
  AuditEvent,
  ConflictFinding,
  CreateDecisionInput,
  DecisionRecord,
  ExceptionRecord,
  ExceptionStatus,
  MatchedDecision,
  MatchedDecisionRef,
  ScanResult,
} from '../types';

const DECISION_PREFIX = 'decision:';
const SCAN_PREFIX = 'scan:';
const EXCEPTION_PREFIX = 'exception:';
const AUDIT_PREFIX = 'audit:';
const ISSUE_AUDIT_PREFIX = 'audit-issue:';
const REGISTRY_VERSION_KEY = 'meta:registryVersion';
const REGISTRY_STATE_KEY = 'registry';
const MAX_EPOCH_MS = 9_999_999_999_999;
const KVS_PAGE_SIZE = 20;
const KVS_BATCH_GET_LIMIT = 25;
const KVS_BATCH_GET_CONCURRENCY = 4;
const KVS_TRANSACT_LIMIT = 25;
const MAX_ACTIVE_POLICIES = 500;
const GOVERNANCE_STATE_ENTITY = 'governance-state';
const EXCEPTION_VALIDITY_MS = 14 * 24 * 60 * 60 * 1000;
const DEFAULT_MAX_SCAN_BYTES = 180_000;
const MAX_STORED_FINDINGS = 20;
const MAX_STORED_EXCEPTIONS = 50;

type AuditInput = Omit<AuditEvent, 'id' | 'timestamp'>;
export type PolicyAuditInput = Omit<AuditInput, 'eventType' | 'decisionId' | 'decisionTitle'>;

interface GovernanceState {
  token: string;
  state?: string;
  expiresAt?: string;
  activeIds?: string[];
}

const KVS_KEY_RE = /^(?!\s+$)[a-zA-Z0-9:._\s-#]{1,500}$/;
export const ISSUE_KEY_RE = /^[A-Z][A-Z0-9_]{1,49}-\d{1,10}$/;
export const PROJECT_KEY_RE = /^[A-Z][A-Z0-9_]{1,49}$/;
export const ENTITY_ID_RE = /^(dec|exc|aud)-[a-z0-9-]{4,64}$/;
export const CONFLUENCE_PAGE_ID_RE = /^\d{1,20}$/;

export function isValidIssueKey(value?: string): value is string {
  return typeof value === 'string' && ISSUE_KEY_RE.test(value.trim().toUpperCase());
}

export function isValidProjectKey(value?: string): value is string {
  return typeof value === 'string' && PROJECT_KEY_RE.test(value.trim().toUpperCase());
}

export function isValidEntityId(value?: string): value is string {
  return typeof value === 'string' && ENTITY_ID_RE.test(value.trim());
}

export function isValidConfluencePageId(value?: string): value is string {
  return typeof value === 'string' && CONFLUENCE_PAGE_ID_RE.test(value.trim());
}

export function sanitizeBoundedText(raw: unknown, maxLen: number): string {
  return typeof raw === 'string' ? raw.trim().slice(0, maxLen) : '';
}

export function validateSafeConfluenceUrl(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  if (trimmed.startsWith('/wiki/')) {
    return trimmed.slice(0, 500);
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'https:') {
      return parsed.toString().slice(0, 500);
    }
    return undefined;
  } catch {
    return undefined;
  }
}

function assertValidKvsKey(key: string): void {
  if (!KVS_KEY_RE.test(key)) {
    throw new Error(`Invalid KVS key format: "${key.slice(0, 60)}"`);
  }
}

function generateId(prefix: 'dec' | 'exc' | 'aud'): string {
  const shortUuid = randomUUID().replace(/-/g, '').slice(0, 12);
  const ts = Date.now().toString(36);
  return `${prefix}-${ts}-${shortUuid}`;
}

function makeInvertedTimestampKey(isoTimestamp: string): string {
  const ms = Date.parse(isoTimestamp);
  const safeMs = Number.isFinite(ms) ? ms : Date.now();
  const inverted = Math.max(0, MAX_EPOCH_MS - safeMs);
  return String(inverted).padStart(13, '0');
}

function normalizeTermList(terms?: string[], maxItems = 30): string[] {
  if (!Array.isArray(terms)) return [];
  const seen = new Set<string>();
  const cleaned: string[] = [];
  for (const raw of terms) {
    if (typeof raw !== 'string') continue;
    const trimmed = raw.trim().toLowerCase().slice(0, 80);
    if (trimmed.length >= 2 && !seen.has(trimmed)) {
      seen.add(trimmed);
      cleaned.push(trimmed);
      if (cleaned.length >= maxItems) break;
    }
  }
  return cleaned;
}

function normalizeControlGroups(groups?: string[][]): string[][] | undefined {
  if (!Array.isArray(groups) || groups.length === 0) return undefined;
  const seenGroups = new Set<string>();
  const cleaned: string[][] = [];
  for (const group of groups) {
    const normalizedGroup = normalizeTermList(group, 8);
    if (normalizedGroup.length === 0) continue;
    const signature = normalizedGroup.join('\0');
    if (seenGroups.has(signature)) continue;
    seenGroups.add(signature);
    cleaned.push(normalizedGroup);
    if (cleaned.length >= 12) break;
  }
  return cleaned.length > 0 ? cleaned : undefined;
}

/**
 * Paginates KVS prefix queries using a constant page size across all cursor pages
 * (required by Forge KVS consistent-cursor contract) and stops only when nextCursor is absent.
 */
async function listByPrefix<T>(prefix: string, maxItems = 200): Promise<T[]> {
  assertValidKvsKey(prefix);
  const collected: T[] = [];
  let cursor: string | undefined;
  const maxPages = Math.max(5, Math.ceil(maxItems / KVS_PAGE_SIZE) + 5);

  for (let pageIndex = 0; pageIndex < maxPages && collected.length < maxItems; pageIndex++) {
    let builder = kvs
      .query()
      .where('key', WhereConditions.beginsWith(prefix))
      .limit(KVS_PAGE_SIZE);

    if (cursor) {
      builder = builder.cursor(cursor);
    }

    const page = await builder.getMany();
    for (const entry of page.results) {
      if (entry.value !== undefined && entry.value !== null) {
        collected.push(entry.value as T);
        if (collected.length >= maxItems) break;
      }
    }

    if (!page.nextCursor) return collected;
    if (page.nextCursor === cursor) throw new Error('Forge Storage did not advance its query cursor.');
    cursor = page.nextCursor;
  }

  if (collected.length < maxItems && cursor) throw new Error('Forge Storage did not complete its query.');
  return collected;
}

export async function getRegistryVersion(): Promise<string> {
  const registry = await kvs.entity<GovernanceState>(GOVERNANCE_STATE_ENTITY).get(REGISTRY_STATE_KEY);
  return registry?.token ?? await getLegacyRegistryVersion();
}

async function getLegacyRegistryVersion(): Promise<string> {
  return (await kvs.get<string>(REGISTRY_VERSION_KEY)) ?? '1970-01-01T00:00:00.000Z';
}

async function readActiveRegistry(): Promise<{
  state: GovernanceState | undefined;
  ids: string[];
  activeRecords?: DecisionRecord[];
}> {
  const state = await kvs.entity<GovernanceState>(GOVERNANCE_STATE_ENTITY).get(REGISTRY_STATE_KEY);
  if (state?.activeIds) return { state, ids: state.activeIds };

  // The first registry mutation adopts policies written before the active index existed.
  const previous = await listByPrefix<DecisionRecord>(DECISION_PREFIX, MAX_ACTIVE_POLICIES + 1);
  if (previous.length > MAX_ACTIVE_POLICIES) throw new Error('The previous policy registry exceeds the migration limit.');
  const exactRecords = await loadDecisions(previous.map((decision) => decision.id));
  const activeRecords = exactRecords.filter((decision) => decision.status === 'ACTIVE');
  return { state, ids: activeRecords.map((decision) => decision.id), activeRecords };
}

function updateRegistryVersion(
  transaction: ReturnType<typeof kvs.transact>,
  token: string,
  previous: GovernanceState | undefined,
  activeIds: string[],
): void {
  if (activeIds.length > MAX_ACTIVE_POLICIES) throw new Error('Too many active policies in this installation.');
  transaction.set<GovernanceState>(REGISTRY_STATE_KEY, { token, activeIds }, {
    entityName: GOVERNANCE_STATE_ENTITY,
    conditions: sameStateCondition(previous),
  });
}

function sameStateCondition(previous: GovernanceState | undefined) {
  if (!previous) return new Filter<GovernanceState>().and('token', FilterConditions.notExists());
  return new Filter<GovernanceState>().and('token', FilterConditions.equalTo(previous.token))
    .and('state', previous.state ? FilterConditions.equalTo(previous.state) : FilterConditions.notExists());
}

function buildDecisionRecord(
  input: CreateDecisionInput,
  audit: PolicyAuditInput,
  now: string,
  previous?: DecisionRecord,
  options: { requireTitleAndSummary?: boolean; rejectInvalidUrl?: boolean } = {},
): DecisionRecord {
  const id = generateId('dec');
  const requiredControlGroups = normalizeControlGroups(input.requiredControlGroups);
  const requiredTerms = requiredControlGroups
    ? normalizeTermList(requiredControlGroups.flat(), 12 * 8)
    : normalizeTermList(input.requiredTerms);
  const confluenceUrl = validateSafeConfluenceUrl(input.confluenceUrl);
  if (
    options.rejectInvalidUrl &&
    typeof input.confluenceUrl === 'string' &&
    input.confluenceUrl.trim().length > 0 &&
    !confluenceUrl
  ) {
    throw new Error('A policy source link must be a valid HTTPS or Confluence URL.');
  }
  const record: DecisionRecord = {
    id,
    title: sanitizeBoundedText(input.title, 200),
    constraintSummary: sanitizeBoundedText(input.constraintSummary, 1000),
    keywords: normalizeTermList(input.keywords),
    forbiddenTerms: normalizeTermList(input.forbiddenTerms),
    requiredTerms,
    ...(requiredControlGroups ? { requiredControlGroups } : {}),
    requiredControlMode: input.requiredControlMode ?? 'ALL',
    domain: input.domain,
    severity: input.severity,
    status: 'ACTIVE',
    ...(input.sourceTag ? { sourceTag: input.sourceTag } : {}),
    ownerAccountId: sanitizeBoundedText(input.ownerAccountId, 128) || undefined,
    ownerDisplayName: input.ownerDisplayName
      ? sanitizeBoundedText(input.ownerDisplayName, 128)
      : undefined,
    confluencePageId:
      input.confluencePageId && isValidConfluencePageId(input.confluencePageId)
        ? input.confluencePageId.trim()
        : undefined,
    confluencePageTitle: input.confluencePageTitle
      ? sanitizeBoundedText(input.confluencePageTitle, 200)
      : undefined,
    confluenceUrl,
    registeredByAccountId: sanitizeBoundedText(input.registeredByAccountId, 128) || audit.actorAccountId,
    confluencePageVersion: input.confluencePageVersion,
    replacesDecisionId: previous?.id,
    createdAt: now,
    updatedAt: now,
  };
  if (options.requireTitleAndSummary && (!record.title || !record.constraintSummary)) {
    throw new Error('An active policy must have both a title and a constraint summary.');
  }
  if (
    record.forbiddenTerms.length === 0 &&
    record.requiredTerms.length === 0 &&
    !record.requiredControlGroups?.length
  ) {
    throw new Error('An active policy must have at least one normalized control.');
  }
  if (record.confluencePageId && (!record.confluencePageVersion ||
    !Number.isSafeInteger(record.confluencePageVersion) || record.confluencePageVersion < 1)) {
    throw new Error('A linked policy must have a valid source version.');
  }
  return record;
}

export async function createDecision(
  input: CreateDecisionInput,
  audit: PolicyAuditInput,
  previous?: DecisionRecord,
): Promise<DecisionRecord> {
  const now = new Date().toISOString();
  const record = buildDecisionRecord(input, audit, now, previous);
  const { id } = record;

  const registry = await readActiveRegistry();
  if (previous && !registry.ids.includes(previous.id)) throw new Error('The refreshed policy is no longer active.');
  const transaction = kvs.transact().set(`${DECISION_PREFIX}${id}`, record);
  updateRegistryVersion(transaction, `${now}/${id}`, registry.state, [
    ...registry.ids.filter((activeId) => activeId !== previous?.id),
    id,
  ]);

  if (record.confluencePageId) {
    const pageKey = `page:${record.confluencePageId}`;
    const current = await kvs.entity<GovernanceState>(GOVERNANCE_STATE_ENTITY).get(pageKey);
    const activeId = current?.state === 'ACTIVE' ? current.token : undefined;
    if ((activeId && activeId !== previous?.id) || (current && previous && activeId !== previous.id)) {
      throw new Error('The active policy changed while the RFC was being registered.');
    }
    transaction.set<GovernanceState>(pageKey, { token: id, state: 'ACTIVE' }, {
      entityName: GOVERNANCE_STATE_ENTITY,
      conditions: sameStateCondition(current),
    });
  }

  if (previous) {
    transaction.set(`${DECISION_PREFIX}${previous.id}`, {
      ...previous,
      status: 'SUPERSEDED',
      supersededByDecisionId: id,
      updatedAt: now,
    });
    addAuditToTransaction(transaction, {
      ...audit,
      eventType: 'DECISION_SUPERSEDED',
      decisionId: previous.id,
      decisionTitle: previous.title,
      metadata: { replacementId: id },
    });
  }
  addAuditToTransaction(transaction, {
    ...audit,
    eventType: 'DECISION_REGISTERED',
    decisionId: id,
    decisionTitle: record.title,
  });
  await transaction.execute();
  return record;
}

export async function createDecisionsBatch(
  inputs: CreateDecisionInput[],
  audit: PolicyAuditInput,
): Promise<{ created: DecisionRecord[]; skippedCount: number }> {
  if (inputs.length === 0) {
    return { created: [], skippedCount: 0 };
  }

  const now = new Date().toISOString();
  const validatedCandidates: Array<{ normalizedTitle: string; record: DecisionRecord }> = [];
  const seenInputTitles = new Set<string>();

  for (const input of inputs) {
    const record = buildDecisionRecord(input, audit, now, undefined, {
      requireTitleAndSummary: true,
      rejectInvalidUrl: true,
    });
    if (record.confluencePageId) {
      throw new Error('Batch policy creation does not support Confluence-linked policies.');
    }
    const normalizedTitle = record.title.trim().toLowerCase();
    if (seenInputTitles.has(normalizedTitle)) {
      continue;
    }
    seenInputTitles.add(normalizedTitle);
    validatedCandidates.push({ normalizedTitle, record });
  }

  const states = kvs.entity<GovernanceState>(GOVERNANCE_STATE_ENTITY);
  const auditOpsPerRecord = audit.issueKey && isValidIssueKey(audit.issueKey) ? 2 : 1;

  for (let attempt = 0; attempt < 2; attempt++) {
    const registry = await readActiveRegistry();
    const activeRecords = registry.activeRecords ?? await loadDecisions(registry.ids);
    const existingTitles = new Set(
      activeRecords
        .filter((decision) => decision.status === 'ACTIVE')
        .map((decision) => decision.title.trim().toLowerCase())
    );

    const toCreate = validatedCandidates
      .filter(({ normalizedTitle }) => !existingTitles.has(normalizedTitle))
      .map(({ record }) => record);
    const skippedCount = inputs.length - toCreate.length;

    if (toCreate.length === 0) {
      return { created: [], skippedCount: inputs.length };
    }

    if (registry.ids.length + toCreate.length > MAX_ACTIVE_POLICIES) {
      throw new Error('Too many active policies in this installation.');
    }

    const totalOps = toCreate.length * (1 + auditOpsPerRecord) + 1;
    if (totalOps > KVS_TRANSACT_LIMIT) {
      throw new Error(`Batch policy creation exceeds the ${KVS_TRANSACT_LIMIT}-operation transaction limit.`);
    }

    const transaction = kvs.transact();
    for (const record of toCreate) {
      transaction.set(`${DECISION_PREFIX}${record.id}`, record);
    }

    const lastId = toCreate[toCreate.length - 1]!.id;
    updateRegistryVersion(
      transaction,
      `${now}/${lastId}`,
      registry.state,
      [...registry.ids, ...toCreate.map((record) => record.id)],
    );

    for (const record of toCreate) {
      addAuditToTransaction(transaction, {
        ...audit,
        eventType: 'DECISION_REGISTERED',
        decisionId: record.id,
        decisionTitle: record.title,
      });
    }

    try {
      await transaction.execute();
      return { created: toCreate, skippedCount };
    } catch (error) {
      if (attempt === 0) {
        const currentRegistry = await states.get(REGISTRY_STATE_KEY);
        if (
          currentRegistry?.token !== registry.state?.token ||
          currentRegistry?.state !== registry.state?.state
        ) {
          continue;
        }
      }
      throw error;
    }
  }

  throw new Error('The policy registry changed concurrently during batch creation.');
}

export async function getDecision(id: string): Promise<DecisionRecord | undefined> {
  if (!isValidEntityId(id)) return undefined;
  const key = `${DECISION_PREFIX}${id.trim()}`;
  const result = await kvs.get<DecisionRecord>(key);
  return result ?? undefined;
}

async function loadDecisions(ids: string[]): Promise<DecisionRecord[]> {
  const chunks: Array<Array<{ key: string }>> = [];
  for (let i = 0; i < ids.length; i += KVS_PAGE_SIZE) {
    chunks.push(ids.slice(i, i + KVS_PAGE_SIZE).map((id) => ({ key: `${DECISION_PREFIX}${id}` })));
  }

  const decisions: DecisionRecord[] = [];
  for (let i = 0; i < chunks.length; i += KVS_BATCH_GET_CONCURRENCY) {
    const wave = chunks.slice(i, i + KVS_BATCH_GET_CONCURRENCY);
    const batches = await Promise.all(
      wave.map(async (keys) => {
        const batch = await kvs.batchGet<DecisionRecord>(keys);
        if (batch.failedKeys.length || batch.successfulKeys.length !== keys.length) {
          throw new Error('Forge Storage did not return all policies in the registry.');
        }
        return batch.successfulKeys.map((item) => item.value);
      })
    );
    for (const batchValues of batches) {
      decisions.push(...batchValues);
    }
  }
  return decisions;
}

export async function listDecisions(includeSuperseded = false): Promise<DecisionRecord[]> {
  for (let attempt = 0; attempt < 3; attempt++) {
    const registry = await readActiveRegistry();
    const active = registry.activeRecords ?? await loadDecisions(registry.ids);
    const history = includeSuperseded
      ? (await listByPrefix<DecisionRecord>(DECISION_PREFIX, MAX_ACTIVE_POLICIES))
        .filter((decision) => decision.status === 'SUPERSEDED')
      : [];
    const current = await kvs.entity<GovernanceState>(GOVERNANCE_STATE_ENTITY).get(REGISTRY_STATE_KEY);
    if (current?.token !== registry.state?.token) continue;
    if (active.some((decision) => decision.status !== 'ACTIVE')) {
      throw new Error('The policy registry does not match its active index.');
    }
    return [...active, ...history].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }
  throw new Error('The policy registry changed repeatedly during the check.');
}

export async function findIndexedDecisionByConfluencePageId(
  confluencePageId: string
): Promise<DecisionRecord | undefined> {
  if (!isValidConfluencePageId(confluencePageId)) return undefined;
  const state = await kvs
    .entity<GovernanceState>(GOVERNANCE_STATE_ENTITY)
    .get(`page:${confluencePageId.trim()}`);
  if (!state || state.state !== 'ACTIVE') return undefined;
  return getDecision(state.token);
}

export async function findDecisionByConfluencePageId(
  confluencePageId: string
): Promise<DecisionRecord | undefined> {
  if (!isValidConfluencePageId(confluencePageId)) return undefined;
  const state = await kvs.entity<GovernanceState>(GOVERNANCE_STATE_ENTITY).get(`page:${confluencePageId.trim()}`);
  if (state) return state.state === 'ACTIVE' ? getDecision(state.token) : undefined;
  const all = await listDecisions(false);
  return all.find((d) => d.confluencePageId === confluencePageId.trim());
}

export async function supersedeDecision(existing: DecisionRecord, audit: PolicyAuditInput): Promise<DecisionRecord> {
  if (existing.status === 'SUPERSEDED') return existing;
  const registry = await readActiveRegistry();
  if (!registry.ids.includes(existing.id)) throw new Error('The policy is no longer active.');
  const now = new Date().toISOString();
  const updated: DecisionRecord = {
    ...existing,
    status: 'SUPERSEDED',
    updatedAt: now,
  };
  const stateKey = existing.confluencePageId ? `page:${existing.confluencePageId}` : `policy:${existing.id}`;
  const current = await kvs.entity<GovernanceState>(GOVERNANCE_STATE_ENTITY).get(stateKey);
  if (current && (current.token !== existing.id || current.state !== 'ACTIVE')) {
    throw new Error('The active policy changed before it could be superseded.');
  }
  const transaction = kvs.transact()
    .set<GovernanceState>(stateKey, { token: existing.id, state: 'SUPERSEDED' }, {
      entityName: GOVERNANCE_STATE_ENTITY,
      conditions: sameStateCondition(current),
    })
    .set(`${DECISION_PREFIX}${existing.id}`, updated);
  updateRegistryVersion(transaction, `${now}/${randomUUID()}`, registry.state, registry.ids.filter((id) => id !== existing.id));
  addAuditToTransaction(transaction, {
    ...audit,
    eventType: 'DECISION_SUPERSEDED',
    decisionId: updated.id,
    decisionTitle: updated.title,
  });
  await transaction.execute();
  return updated;
}

export async function supersedeDecisionsBatch(
  decisions: DecisionRecord[],
  audit: PolicyAuditInput,
): Promise<{ superseded: DecisionRecord[]; skippedCount: number }> {
  for (const decision of decisions) {
    if (decision.confluencePageId) {
      throw new Error('Batch supersede does not support Confluence-linked policies.');
    }
  }

  if (decisions.length === 0) {
    return { superseded: [], skippedCount: 0 };
  }

  const uniqueById = new Map<string, DecisionRecord>();
  for (const decision of decisions) {
    if (!uniqueById.has(decision.id)) {
      uniqueById.set(decision.id, decision);
    }
  }
  const uniqueDecisions = [...uniqueById.values()];
  if (uniqueDecisions.length === 0) {
    return { superseded: [], skippedCount: 0 };
  }

  const states = kvs.entity<GovernanceState>(GOVERNANCE_STATE_ENTITY);
  const auditOpsPerRecord = audit.issueKey && isValidIssueKey(audit.issueKey) ? 2 : 1;

  for (let attempt = 0; attempt < 2; attempt++) {
    const registry = await readActiveRegistry();
    const activeIdSet = new Set(registry.ids);
    const activeTargets = uniqueDecisions.filter(
      (decision) => decision.status === 'ACTIVE' && activeIdSet.has(decision.id)
    );

    if (activeTargets.length === 0) {
      return { superseded: [], skippedCount: uniqueDecisions.length };
    }

    const totalOps = activeTargets.length * (2 + auditOpsPerRecord) + 1;
    if (totalOps > KVS_TRANSACT_LIMIT) {
      throw new Error(
        `Batch policy supersede exceeds the ${KVS_TRANSACT_LIMIT}-operation transaction limit.`
      );
    }

    const stateEntries = await Promise.all(
      activeTargets.map(async (decision) => {
        const stateKey = `policy:${decision.id}`;
        const current = await states.get(stateKey);
        return { decision, stateKey, current };
      })
    );

    const invalidState = stateEntries.find(
      ({ decision, current }) =>
        current !== undefined && (current.token !== decision.id || current.state !== 'ACTIVE')
    );
    if (invalidState) {
      if (attempt === 0) {
        const currentRegistry = await states.get(REGISTRY_STATE_KEY);
        if (
          currentRegistry?.token !== registry.state?.token ||
          currentRegistry?.state !== registry.state?.state
        ) {
          continue;
        }
      }
      throw new Error('The active policy changed before it could be superseded.');
    }

    const now = new Date().toISOString();
    const superseded: DecisionRecord[] = [];
    const supersededIds = new Set<string>();
    const transaction = kvs.transact();

    for (const { decision, stateKey, current } of stateEntries) {
      const updated: DecisionRecord = {
        ...decision,
        status: 'SUPERSEDED',
        updatedAt: now,
      };
      superseded.push(updated);
      supersededIds.add(decision.id);
      transaction
        .set<GovernanceState>(
          stateKey,
          { token: decision.id, state: 'SUPERSEDED' },
          {
            entityName: GOVERNANCE_STATE_ENTITY,
            conditions: sameStateCondition(current),
          }
        )
        .set(`${DECISION_PREFIX}${decision.id}`, updated);
    }

    updateRegistryVersion(
      transaction,
      `${now}/${randomUUID()}`,
      registry.state,
      registry.ids.filter((id) => !supersededIds.has(id)),
    );

    for (const updated of superseded) {
      addAuditToTransaction(transaction, {
        ...audit,
        eventType: 'DECISION_SUPERSEDED',
        decisionId: updated.id,
        decisionTitle: updated.title,
      });
    }

    try {
      await transaction.execute();
      return {
        superseded,
        skippedCount: uniqueDecisions.length - superseded.length,
      };
    } catch (error) {
      if (attempt === 0) {
        const currentRegistry = await states.get(REGISTRY_STATE_KEY);
        if (
          currentRegistry?.token !== registry.state?.token ||
          currentRegistry?.state !== registry.state?.state
        ) {
          continue;
        }
      }
      throw error;
    }
  }

  throw new Error('The policy registry changed concurrently during batch supersede.');
}

function compactStringList(items: string[] | undefined, maxItems: number, maxLen: number): string[] {
  if (!Array.isArray(items) || items.length === 0) return [];
  const compacted: string[] = [];
  for (const item of items) {
    const cleaned = sanitizeBoundedText(item, maxLen);
    if (cleaned) {
      compacted.push(cleaned);
      if (compacted.length >= maxItems) break;
    }
  }
  return compacted;
}

function compactFindingForStorage(finding: ConflictFinding): ConflictFinding {
  return {
    matchType: finding.matchType,
    terms: compactStringList(finding.terms, 8, 120),
    evidence: compactStringList(finding.evidence, 8, 120),
    reason: sanitizeBoundedText(finding.reason, 240),
  };
}

function compactMatchedDecisionForStorage(match: MatchedDecision): MatchedDecision {
  return {
    decisionId: match.decisionId,
    ...(match.decisionRevision !== undefined ? { decisionRevision: match.decisionRevision } : {}),
    decisionTitle: sanitizeBoundedText(match.decisionTitle, 160),
    domain: match.domain,
    severity: match.severity,
    matchType: match.matchType,
    confidenceScore: match.confidenceScore,
    matchedTopicTerms: compactStringList(match.matchedTopicTerms, 10, 80),
    matchedForbiddenTerms: compactStringList(match.matchedForbiddenTerms, 10, 80),
    missingRequiredTerms: compactStringList(match.missingRequiredTerms, 10, 80),
    reason: sanitizeBoundedText(match.reason, 320),
    ...(Array.isArray(match.findings)
      ? { findings: match.findings.slice(0, 3).map(compactFindingForStorage) }
      : {}),
    ...(match.confluenceUrl !== undefined ? { confluenceUrl: match.confluenceUrl } : {}),
    ...(match.confluencePageId !== undefined ? { confluencePageId: match.confluencePageId } : {}),
    ...(match.ownerAccountId !== undefined ? { ownerAccountId: match.ownerAccountId } : {}),
    ...(match.ownerDisplayName !== undefined
      ? { ownerDisplayName: sanitizeBoundedText(match.ownerDisplayName, 128) }
      : {}),
  };
}

export function compactScanForStorage(
  scan: ScanResult,
  maxBytes = DEFAULT_MAX_SCAN_BYTES,
): ScanResult {
  const normalizedKey = scan.issueKey.trim().toUpperCase();
  const sourceMatches = Array.isArray(scan.matchedDecisions) ? scan.matchedDecisions : [];
  const allMatchedDecisionRefs: MatchedDecisionRef[] =
    Array.isArray(scan.allMatchedDecisionRefs) && scan.allMatchedDecisionRefs.length > 0
      ? scan.allMatchedDecisionRefs.map((ref) => ({
          decisionId: ref.decisionId,
          ...(ref.decisionRevision !== undefined ? { decisionRevision: ref.decisionRevision } : {}),
        }))
      : sourceMatches.map((match) => ({
          decisionId: match.decisionId,
          ...(match.decisionRevision !== undefined ? { decisionRevision: match.decisionRevision } : {}),
        }));
  const totalFindingCount = scan.totalFindingCount ?? Math.max(sourceMatches.length, allMatchedDecisionRefs.length);
  const compacted = sourceMatches
    .slice(0, MAX_STORED_FINDINGS)
    .map(compactMatchedDecisionForStorage);
  const activeExceptionIds = [...new Set(scan.activeExceptionIds ?? [])].slice(
    0,
    MAX_STORED_EXCEPTIONS,
  );

  let candidate: ScanResult = {
    issueKey: normalizedKey,
    ...(scan.issueId !== undefined ? { issueId: scan.issueId } : {}),
    ...(scan.issueUpdatedAt !== undefined ? { issueUpdatedAt: scan.issueUpdatedAt } : {}),
    ...(scan.issueSummary !== undefined
      ? { issueSummary: sanitizeBoundedText(scan.issueSummary, 200) }
      : {}),
    status: scan.status,
    ...(scan.exceptionState !== undefined ? { exceptionState: scan.exceptionState } : {}),
    matchedDecisions: compacted,
    allMatchedDecisionRefs,
    activeExceptionIds,
    exceptions: [],
    graphContext: {
      available: false,
      source: 'REST_FALLBACK',
      echoOk: false,
      relatedPages: [],
      relatedIssues: [],
      teams: [],
      pageOwners: [],
      queriedAt: scan.scannedAt,
    },
    evaluatedDecisionCount: scan.evaluatedDecisionCount,
    totalFindingCount,
    findingsTruncated: totalFindingCount > compacted.length,
    ...(scan.registryVersion !== undefined ? { registryVersion: scan.registryVersion } : {}),
    ...(scan.reviewFingerprint !== undefined ? { reviewFingerprint: scan.reviewFingerprint } : {}),
    ...(scan.evaluatorVersion !== undefined ? { evaluatorVersion: scan.evaluatorVersion } : {}),
    scannedAt: scan.scannedAt,
    triggeredBy: scan.triggeredBy,
  };

  const byteLimit = Math.max(0, maxBytes);
  while (
    candidate.matchedDecisions.length > 0 &&
    Buffer.byteLength(JSON.stringify(candidate), 'utf8') > byteLimit
  ) {
    candidate = {
      ...candidate,
      matchedDecisions: candidate.matchedDecisions.slice(0, candidate.matchedDecisions.length - 1),
      findingsTruncated: true,
    };
  }

  return candidate;
}

export async function saveScanResult(scan: ScanResult, audit?: AuditInput): Promise<boolean> {
  const normalizedKey = scan.issueKey.trim().toUpperCase();
  if (!isValidIssueKey(normalizedKey)) {
    throw new Error(`Invalid Jira issue key: "${scan.issueKey}"`);
  }
  const registryVersion = scan.registryVersion;
  if (!registryVersion) return false;
  const updatedAt = Date.parse(scan.issueUpdatedAt ?? '');
  if (!Number.isFinite(updatedAt)) return false;

  const compactedScan = compactScanForStorage({ ...scan, issueKey: normalizedKey });
  const key = `${SCAN_PREFIX}${normalizedKey}`;
  const token = new Date(updatedAt).toISOString();
  const states = kvs.entity<GovernanceState>(GOVERNANCE_STATE_ENTITY);
  for (let attempt = 0; attempt < 3; attempt++) {
    const [registry, previous] = await Promise.all([states.get(REGISTRY_STATE_KEY), states.get(key)]);
    if (registryVersion !== (registry?.token ?? await getLegacyRegistryVersion()) ||
      (previous && (previous.token > token || (previous.token === token && previous.state === registryVersion)))) {
      return false;
    }

    const transaction = kvs.transact();
    if (registry) {
      transaction.check(REGISTRY_STATE_KEY, {
        entityName: GOVERNANCE_STATE_ENTITY,
        conditions: sameStateCondition(registry),
      });
    } else {
      transaction.set<GovernanceState>(
        REGISTRY_STATE_KEY,
        { token: registryVersion },
        {
          entityName: GOVERNANCE_STATE_ENTITY,
          conditions: new Filter<GovernanceState>().and('token', FilterConditions.notExists()),
        },
      );
    }
    transaction
      .set<GovernanceState>(key, { token, state: registryVersion }, {
        entityName: GOVERNANCE_STATE_ENTITY,
        conditions: sameStateCondition(previous),
      })
      .set(`result:${normalizedKey}`, compactedScan);
    if (audit) addAuditToTransaction(transaction, audit);
    try {
      await transaction.execute();
      return true;
    } catch (error) {
      const [currentRegistry, current] = await Promise.all([states.get(REGISTRY_STATE_KEY), states.get(key)]);
      if (currentRegistry?.token !== registry?.token) {
        if (!registry && currentRegistry?.token === registryVersion) continue;
        return false;
      }
      if (current?.token === previous?.token && current?.state === previous?.state) throw error;
    }
  }
  return false;
}

export async function getScanResult(issueKey: string): Promise<ScanResult | undefined> {
  const normalizedKey = issueKey.trim().toUpperCase();
  if (!isValidIssueKey(normalizedKey)) return undefined;
  return kvs.get<ScanResult>(`result:${normalizedKey}`);
}

export async function listScanResultsForIssues(issueKeys: string[]): Promise<ScanResult[]> {
  const normalizedKeys = [...new Set(
    issueKeys
      .map((key) => key.trim().toUpperCase())
      .filter((key) => isValidIssueKey(key))
  )];
  if (normalizedKeys.length === 0) return [];

  const scans: ScanResult[] = [];
  for (let i = 0; i < normalizedKeys.length; i += KVS_BATCH_GET_LIMIT) {
    const chunk = normalizedKeys.slice(i, i + KVS_BATCH_GET_LIMIT);
    const batch = await kvs.batchGet<ScanResult>(chunk.map((key) => ({ key: `result:${key}` })));
    for (const item of batch.successfulKeys) {
      if (item.value) scans.push(item.value);
    }
  }
  return scans;
}

function exceptionScopeKey(issueKey: string, decisionId: string, decisionRevision: string, reviewFingerprint: string): string {
  const scope = createHash('sha256')
    .update(JSON.stringify([issueKey, decisionId, decisionRevision, reviewFingerprint]))
    .digest('hex');
  return `exception-scope:${scope}`;
}

export async function getCurrentExceptions(
  issueKey: string,
  reviewFingerprint: string | undefined,
  findings: MatchedDecision[],
): Promise<ExceptionRecord[]> {
  if (!reviewFingerprint || findings.length === 0) return [];
  const states = kvs.entity<GovernanceState>(GOVERNANCE_STATE_ENTITY);
  const records: ExceptionRecord[] = [];
  const now = new Date().toISOString();
  for (let i = 0; i < findings.length; i += KVS_PAGE_SIZE) {
    const slice = findings.slice(i, i + KVS_PAGE_SIZE);
    const current = await Promise.all(slice.map(async (finding) => {
      if (!finding.decisionRevision) return undefined;
      const key = exceptionScopeKey(issueKey, finding.decisionId, finding.decisionRevision, reviewFingerprint);
      const state = await states.get(key);
      if (!state?.expiresAt || state.expiresAt <= now || state.state === 'REJECTED' || state.state === 'WITHDRAWN') {
        return undefined;
      }
      return getException(issueKey, state.token);
    }));
    records.push(...current.filter((record): record is ExceptionRecord => Boolean(record)));
  }
  return records;
}

export async function createException(input: {
  issueKey: string;
  decisionId: string;
  decisionTitle: string;
  requestedByAccountId: string;
  requestedByDisplayName?: string;
  justification: string;
  decisionRevision: string;
  reviewFingerprint: string;
}): Promise<{ record: ExceptionRecord; created: boolean }> {
  const normalizedKey = input.issueKey.trim().toUpperCase();
  if (!isValidIssueKey(normalizedKey)) {
    throw new Error(`Invalid Jira issue key: "${input.issueKey}"`);
  }
  const normalizedDecisionId = input.decisionId.trim();
  if (!isValidEntityId(normalizedDecisionId)) {
    throw new Error(`Invalid decision ID: "${input.decisionId}"`);
  }

  const now = Date.now();
  const id = generateId('exc');
  const record: ExceptionRecord = {
    id,
    issueKey: normalizedKey,
    decisionId: normalizedDecisionId,
    decisionTitle: sanitizeBoundedText(input.decisionTitle, 200),
    status: 'PENDING',
    requestedByAccountId: sanitizeBoundedText(input.requestedByAccountId, 128),
    requestedByDisplayName: input.requestedByDisplayName
      ? sanitizeBoundedText(input.requestedByDisplayName, 128)
      : undefined,
    justification: sanitizeBoundedText(input.justification, 2000),
    createdAt: new Date(now).toISOString(),
    expiresAt: new Date(now + EXCEPTION_VALIDITY_MS).toISOString(),
    decisionRevision: input.decisionRevision,
    reviewFingerprint: input.reviewFingerprint,
  };

  const scopeKey = exceptionScopeKey(normalizedKey, normalizedDecisionId, input.decisionRevision, input.reviewFingerprint);
  const conditions = new Filter<GovernanceState>()
    .or('token', FilterConditions.notExists())
    .or('expiresAt', FilterConditions.lessThanEqualTo(record.createdAt));
  const transaction = kvs.transact()
    .set<GovernanceState>(scopeKey, { token: id, state: 'PENDING', expiresAt: record.expiresAt }, { entityName: GOVERNANCE_STATE_ENTITY, conditions })
    .set(`${EXCEPTION_PREFIX}${normalizedKey}:${id}`, record);
  addAuditToTransaction(transaction, {
    eventType: 'EXCEPTION_REQUESTED',
    issueKey: normalizedKey,
    decisionId: normalizedDecisionId,
    decisionTitle: record.decisionTitle,
    actorAccountId: record.requestedByAccountId,
    actorDisplayName: record.requestedByDisplayName,
    justification: record.justification,
    metadata: { exceptionId: id, policyRevision: input.decisionRevision, expiresAt: record.expiresAt ?? '' },
  });
  try {
    await transaction.execute();
    return { record, created: true };
  } catch (error) {
    const current = await kvs.entity<GovernanceState>(GOVERNANCE_STATE_ENTITY).get(scopeKey);
    if (current?.expiresAt && current.expiresAt > record.createdAt) {
      const existing = await getException(normalizedKey, current.token);
      if (existing) return { record: existing, created: false };
    }
    throw error;
  }
}

export async function getException(issueKey: string, exceptionId: string): Promise<ExceptionRecord | undefined> {
  const normalizedKey = issueKey.trim().toUpperCase();
  if (!isValidIssueKey(normalizedKey) || !isValidEntityId(exceptionId)) return undefined;
  return kvs.get<ExceptionRecord>(`${EXCEPTION_PREFIX}${normalizedKey}:${exceptionId.trim()}`);
}

export async function resolveException(
  existing: ExceptionRecord,
  status: Extract<ExceptionStatus, 'APPROVED' | 'REJECTED'>,
  actor: { accountId: string; displayName: string },
): Promise<{ record: ExceptionRecord; resolved: boolean }> {
  if (existing.status !== 'PENDING') return { record: existing, resolved: false };
  const resolvedAt = new Date().toISOString();
  if (!existing.reviewFingerprint || !existing.decisionRevision ||
    !existing.expiresAt || existing.expiresAt <= resolvedAt ||
    existing.requestedByAccountId === actor.accountId) {
    throw new Error('The exception no longer has a valid review scope.');
  }

  const updated: ExceptionRecord = {
    ...existing,
    status,
    resolvedAt,
    resolvedByAccountId: actor.accountId,
    resolvedByDisplayName: sanitizeBoundedText(actor.displayName, 128) || undefined,
  };
  const scopeKey = exceptionScopeKey(existing.issueKey, existing.decisionId, existing.decisionRevision, existing.reviewFingerprint);
  const conditions = new Filter<GovernanceState>()
    .and('token', FilterConditions.equalTo(existing.id))
    .and('state', FilterConditions.equalTo('PENDING'))
    .and('expiresAt', FilterConditions.greaterThan(resolvedAt));
  const transaction = kvs.transact()
    .set<GovernanceState>(scopeKey, { token: existing.id, state: status, expiresAt: status === 'REJECTED' ? resolvedAt : updated.expiresAt }, {
      entityName: GOVERNANCE_STATE_ENTITY,
      conditions,
    })
    .set(`${EXCEPTION_PREFIX}${existing.issueKey}:${existing.id}`, updated);
  addAuditToTransaction(transaction, {
    eventType: status === 'APPROVED' ? 'EXCEPTION_APPROVED' : 'EXCEPTION_REJECTED',
    issueKey: existing.issueKey,
    decisionId: existing.decisionId,
    decisionTitle: existing.decisionTitle,
    actorAccountId: actor.accountId,
    actorDisplayName: actor.displayName,
    metadata: { exceptionId: existing.id, policyRevision: existing.decisionRevision, expiresAt: existing.expiresAt },
  });
  try {
    await transaction.execute();
    return { record: updated, resolved: true };
  } catch (error) {
    const current = await getException(existing.issueKey, existing.id);
    if (current && current.status !== 'PENDING') return { record: current, resolved: false };
    throw error;
  }
}

export async function withdrawException(
  existing: ExceptionRecord,
  actor: { accountId: string; displayName?: string },
): Promise<{ record: ExceptionRecord; withdrawn: boolean }> {
  if (existing.status !== 'PENDING') return { record: existing, withdrawn: false };
  const resolvedAt = new Date().toISOString();
  if (
    !existing.reviewFingerprint ||
    !existing.decisionRevision ||
    !existing.expiresAt ||
    existing.expiresAt <= resolvedAt ||
    existing.requestedByAccountId !== actor.accountId
  ) {
    throw new Error('Only the requester can withdraw an active pending exception.');
  }

  const updated: ExceptionRecord = {
    ...existing,
    status: 'WITHDRAWN',
    resolvedAt,
    resolvedByAccountId: actor.accountId,
    resolvedByDisplayName: actor.displayName ? sanitizeBoundedText(actor.displayName, 128) : undefined,
  };
  const scopeKey = exceptionScopeKey(
    existing.issueKey,
    existing.decisionId,
    existing.decisionRevision,
    existing.reviewFingerprint,
  );
  const conditions = new Filter<GovernanceState>()
    .and('token', FilterConditions.equalTo(existing.id))
    .and('state', FilterConditions.equalTo('PENDING'))
    .and('expiresAt', FilterConditions.greaterThan(resolvedAt));
  const transaction = kvs.transact()
    .set<GovernanceState>(
      scopeKey,
      { token: existing.id, state: 'WITHDRAWN', expiresAt: resolvedAt },
      { entityName: GOVERNANCE_STATE_ENTITY, conditions },
    )
    .set(`${EXCEPTION_PREFIX}${existing.issueKey}:${existing.id}`, updated);
  addAuditToTransaction(transaction, {
    eventType: 'EXCEPTION_WITHDRAWN',
    issueKey: existing.issueKey,
    decisionId: existing.decisionId,
    decisionTitle: existing.decisionTitle,
    actorAccountId: actor.accountId,
    actorDisplayName: actor.displayName,
    metadata: { exceptionId: existing.id, policyRevision: existing.decisionRevision },
  });
  try {
    await transaction.execute();
    return { record: updated, withdrawn: true };
  } catch (error) {
    const current = await getException(existing.issueKey, existing.id);
    if (current && current.status !== 'PENDING') return { record: current, withdrawn: false };
    throw error;
  }
}

export async function listExceptionsForIssue(issueKey: string): Promise<ExceptionRecord[]> {
  const normalizedKey = issueKey.trim().toUpperCase();
  if (!isValidIssueKey(normalizedKey)) return [];
  const prefix = `${EXCEPTION_PREFIX}${normalizedKey}:`;
  const records = await listByPrefix<ExceptionRecord>(prefix, 60);
  return records.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

function addAuditToTransaction(transaction: ReturnType<typeof kvs.transact>, event: AuditInput): AuditEvent {
  const timestamp = new Date().toISOString();
  const id = generateId('aud');
  const normalizedIssueKey =
    event.issueKey && isValidIssueKey(event.issueKey)
      ? event.issueKey.trim().toUpperCase()
      : undefined;

  const record: AuditEvent = {
    ...event,
    id,
    issueKey: normalizedIssueKey,
    decisionTitle: event.decisionTitle
      ? sanitizeBoundedText(event.decisionTitle, 200)
      : undefined,
    justification: event.justification
      ? sanitizeBoundedText(event.justification, 2000)
      : undefined,
    timestamp,
  };

  const invertedTs = makeInvertedTimestampKey(timestamp);
  const globalKey = `${AUDIT_PREFIX}${invertedTs}:${id}`;
  assertValidKvsKey(globalKey);
  transaction.set(globalKey, record);

  if (normalizedIssueKey) {
    const issueAuditKey = `${ISSUE_AUDIT_PREFIX}${normalizedIssueKey}:${invertedTs}:${id}`;
    assertValidKvsKey(issueAuditKey);
    transaction.set(issueAuditKey, record);
  }

  return record;
}

export async function appendAuditEvent(event: AuditInput): Promise<AuditEvent> {
  const transaction = kvs.transact();
  const record = addAuditToTransaction(transaction, event);
  await transaction.execute();
  return record;
}

export async function listAuditEvents(limit = 50): Promise<AuditEvent[]> {
  return listByPrefix<AuditEvent>(AUDIT_PREFIX, limit);
}

export async function listAuditEventsForIssue(
  issueKey: string,
  limit = 20
): Promise<AuditEvent[]> {
  const normalizedKey = issueKey.trim().toUpperCase();
  if (!isValidIssueKey(normalizedKey)) return [];
  return listByPrefix<AuditEvent>(`${ISSUE_AUDIT_PREFIX}${normalizedKey}:`, limit);
}
