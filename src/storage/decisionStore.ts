import { randomUUID } from 'node:crypto';
import { kvs, WhereConditions } from '@forge/kvs';
import type {
  AuditEvent,
  CreateDecisionInput,
  DecisionRecord,
  ExceptionRecord,
  ExceptionStatus,
  ScanResult,
} from '../types';

const DECISION_PREFIX = 'decision:';
const SCAN_PREFIX = 'scan:';
const EXCEPTION_PREFIX = 'exception:';
const AUDIT_PREFIX = 'audit:';
const ISSUE_AUDIT_PREFIX = 'audit-issue:';
const REGISTRY_VERSION_KEY = 'meta:registryVersion';
const MAX_EPOCH_MS = 9_999_999_999_999;
const KVS_PAGE_SIZE = 20;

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

export function sanitizeBoundedText(raw: string | undefined, maxLen: number): string {
  if (!raw) return '';
  return raw.trim().slice(0, maxLen);
}

export function validateSafeConfluenceUrl(raw?: string): string | undefined {
  if (!raw) return undefined;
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

function normalizeTermList(terms?: string[]): string[] {
  if (!terms) return [];
  const seen = new Set<string>();
  const cleaned: string[] = [];
  for (const raw of terms) {
    const trimmed = raw.trim().toLowerCase().slice(0, 80);
    if (trimmed.length >= 2 && !seen.has(trimmed)) {
      seen.add(trimmed);
      cleaned.push(trimmed);
      if (cleaned.length >= 30) break;
    }
  }
  return cleaned;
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

    if (!page.nextCursor) {
      break;
    }
    cursor = page.nextCursor;
  }

  return collected;
}

export async function getRegistryVersion(): Promise<string> {
  const val = await kvs.get<string>(REGISTRY_VERSION_KEY);
  return val ?? '1970-01-01T00:00:00.000Z';
}

async function bumpRegistryVersion(isoTimestamp: string): Promise<void> {
  await kvs.set(REGISTRY_VERSION_KEY, isoTimestamp);
}

export async function createDecision(input: CreateDecisionInput): Promise<DecisionRecord> {
  const now = new Date().toISOString();
  const id = generateId('dec');
  const record: DecisionRecord = {
    id,
    title: sanitizeBoundedText(input.title, 200),
    constraintSummary: sanitizeBoundedText(input.constraintSummary, 1000),
    keywords: normalizeTermList(input.keywords),
    forbiddenTerms: normalizeTermList(input.forbiddenTerms),
    requiredTerms: normalizeTermList(input.requiredTerms),
    domain: input.domain,
    severity: input.severity,
    status: 'ACTIVE',
    ownerAccountId: sanitizeBoundedText(input.ownerAccountId, 128),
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
    confluenceUrl: validateSafeConfluenceUrl(input.confluenceUrl),
    createdAt: now,
    updatedAt: now,
  };

  const key = `${DECISION_PREFIX}${id}`;
  assertValidKvsKey(key);
  await kvs.set(key, record);
  await bumpRegistryVersion(now);
  return record;
}

export async function getDecision(id: string): Promise<DecisionRecord | undefined> {
  if (!isValidEntityId(id)) return undefined;
  const key = `${DECISION_PREFIX}${id.trim()}`;
  const result = await kvs.get<DecisionRecord>(key);
  return result ?? undefined;
}

export async function listDecisions(includeSuperseded = false): Promise<DecisionRecord[]> {
  const all = await listByPrefix<DecisionRecord>(DECISION_PREFIX, 500);
  const filtered = includeSuperseded ? all : all.filter((d) => d.status === 'ACTIVE');
  return filtered.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export async function findDecisionByConfluencePageId(
  confluencePageId: string
): Promise<DecisionRecord | undefined> {
  if (!isValidConfluencePageId(confluencePageId)) return undefined;
  const all = await listDecisions(false);
  return all.find((d) => d.confluencePageId === confluencePageId.trim());
}

export async function updateDecision(
  id: string,
  patch: Partial<
    Pick<
      DecisionRecord,
      | 'title'
      | 'constraintSummary'
      | 'keywords'
      | 'forbiddenTerms'
      | 'requiredTerms'
      | 'domain'
      | 'severity'
      | 'status'
      | 'supersededByDecisionId'
    >
  >
): Promise<DecisionRecord | undefined> {
  const existing = await getDecision(id);
  if (!existing) return undefined;

  const now = new Date().toISOString();
  const updated: DecisionRecord = {
    ...existing,
    ...patch,
    title: patch.title !== undefined ? sanitizeBoundedText(patch.title, 200) : existing.title,
    constraintSummary:
      patch.constraintSummary !== undefined
        ? sanitizeBoundedText(patch.constraintSummary, 1000)
        : existing.constraintSummary,
    keywords: patch.keywords ? normalizeTermList(patch.keywords) : existing.keywords,
    forbiddenTerms: patch.forbiddenTerms
      ? normalizeTermList(patch.forbiddenTerms)
      : existing.forbiddenTerms,
    requiredTerms: patch.requiredTerms
      ? normalizeTermList(patch.requiredTerms)
      : existing.requiredTerms,
    updatedAt: now,
  };

  const key = `${DECISION_PREFIX}${existing.id}`;
  assertValidKvsKey(key);
  await kvs.set(key, updated);
  await bumpRegistryVersion(now);
  return updated;
}

export async function supersedeDecision(
  id: string,
  supersededByDecisionId?: string
): Promise<DecisionRecord | undefined> {
  return updateDecision(id, {
    status: 'SUPERSEDED',
    supersededByDecisionId,
  });
}

export async function deleteDecision(id: string): Promise<boolean> {
  const existing = await getDecision(id);
  if (!existing) return false;
  await kvs.delete(`${DECISION_PREFIX}${existing.id}`);
  await bumpRegistryVersion(new Date().toISOString());
  return true;
}

export async function saveScanResult(scan: ScanResult): Promise<void> {
  const normalizedKey = scan.issueKey.trim().toUpperCase();
  if (!isValidIssueKey(normalizedKey)) {
    throw new Error(`Invalid Jira issue key: "${scan.issueKey}"`);
  }
  const key = `${SCAN_PREFIX}${normalizedKey}`;
  assertValidKvsKey(key);
  await kvs.set(key, { ...scan, issueKey: normalizedKey });
}

export async function getScanResult(issueKey: string): Promise<ScanResult | undefined> {
  const normalizedKey = issueKey.trim().toUpperCase();
  if (!isValidIssueKey(normalizedKey)) return undefined;
  const result = await kvs.get<ScanResult>(`${SCAN_PREFIX}${normalizedKey}`);
  return result ?? undefined;
}

export async function listScanResults(maxItems = 100): Promise<ScanResult[]> {
  const scans = await listByPrefix<ScanResult>(SCAN_PREFIX, maxItems);
  return scans.sort((a, b) => b.scannedAt.localeCompare(a.scannedAt));
}

export async function findActiveExceptionForIssueDecision(
  issueKey: string,
  decisionId: string
): Promise<ExceptionRecord | undefined> {
  const existing = await listExceptionsForIssue(issueKey);
  return existing.find(
    (e) =>
      e.decisionId === decisionId && (e.status === 'PENDING' || e.status === 'APPROVED')
  );
}

export async function createException(input: {
  issueKey: string;
  decisionId: string;
  decisionTitle: string;
  requestedByAccountId: string;
  requestedByDisplayName?: string;
  justification: string;
}): Promise<ExceptionRecord> {
  const normalizedKey = input.issueKey.trim().toUpperCase();
  if (!isValidIssueKey(normalizedKey)) {
    throw new Error(`Invalid Jira issue key: "${input.issueKey}"`);
  }
  if (!isValidEntityId(input.decisionId)) {
    throw new Error(`Invalid decision ID: "${input.decisionId}"`);
  }

  const id = generateId('exc');
  const record: ExceptionRecord = {
    id,
    issueKey: normalizedKey,
    decisionId: input.decisionId.trim(),
    decisionTitle: sanitizeBoundedText(input.decisionTitle, 200),
    status: 'PENDING',
    requestedByAccountId: sanitizeBoundedText(input.requestedByAccountId, 128),
    requestedByDisplayName: input.requestedByDisplayName
      ? sanitizeBoundedText(input.requestedByDisplayName, 128)
      : undefined,
    justification: sanitizeBoundedText(input.justification, 2000),
    createdAt: new Date().toISOString(),
  };

  const key = `${EXCEPTION_PREFIX}${normalizedKey}:${id}`;
  assertValidKvsKey(key);
  await kvs.set(key, record);
  return record;
}

export async function resolveException(
  issueKey: string,
  exceptionId: string,
  status: Extract<ExceptionStatus, 'APPROVED' | 'REJECTED'>,
  actorAccountId: string
): Promise<{ record?: ExceptionRecord; alreadyResolved?: boolean }> {
  const normalizedKey = issueKey.trim().toUpperCase();
  if (!isValidIssueKey(normalizedKey) || !isValidEntityId(exceptionId)) {
    return {};
  }

  const key = `${EXCEPTION_PREFIX}${normalizedKey}:${exceptionId.trim()}`;
  const existing = await kvs.get<ExceptionRecord>(key);
  if (!existing) return {};

  if (existing.status !== 'PENDING') {
    return { record: existing, alreadyResolved: true };
  }

  const updated: ExceptionRecord = {
    ...existing,
    status,
    resolvedAt: new Date().toISOString(),
    resolvedByAccountId: sanitizeBoundedText(actorAccountId, 128),
    selfApproved:
      status === 'APPROVED' && existing.requestedByAccountId === actorAccountId,
  };

  await kvs.set(key, updated);
  return { record: updated };
}

export async function listExceptionsForIssue(issueKey: string): Promise<ExceptionRecord[]> {
  const normalizedKey = issueKey.trim().toUpperCase();
  if (!isValidIssueKey(normalizedKey)) return [];
  const prefix = `${EXCEPTION_PREFIX}${normalizedKey}:`;
  const records = await listByPrefix<ExceptionRecord>(prefix, 60);
  return records.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export async function listAllExceptions(maxItems = 100): Promise<ExceptionRecord[]> {
  const records = await listByPrefix<ExceptionRecord>(EXCEPTION_PREFIX, maxItems);
  return records.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export async function appendAuditEvent(
  event: Omit<AuditEvent, 'id' | 'timestamp'>
): Promise<AuditEvent> {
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
  await kvs.set(globalKey, record);

  if (normalizedIssueKey) {
    const issueAuditKey = `${ISSUE_AUDIT_PREFIX}${normalizedIssueKey}:${invertedTs}:${id}`;
    assertValidKvsKey(issueAuditKey);
    await kvs.set(issueAuditKey, record);
  }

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
