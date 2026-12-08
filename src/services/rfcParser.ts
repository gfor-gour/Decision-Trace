import type { DecisionDomain, DecisionSeverity, RequiredControlMode } from '../types';

export const MAX_REQUIRED_CONTROL_GROUPS = 12;
export const MAX_ALTERNATIVES_PER_GROUP = 8;

export interface ParsedDecisionDraft {
  title: string;
  constraintSummary: string;
  keywords: string[];
  forbiddenTerms: string[];
  requiredTerms: string[];
  requiredControlGroups?: string[][];
  requiredControlMode: RequiredControlMode;
  requiredControlsExceededLimit?: boolean;
  domain: DecisionDomain;
  severity: DecisionSeverity;
}

const ENTITY_MAP: Record<string, string> = {
  '&amp;': '&',
  '&lt;': '<',
  '&gt;': '>',
  '&quot;': '"',
  '&#39;': "'",
  '&apos;': "'",
  '&nbsp;': ' ',
  '&mdash;': ' - ',
  '&ndash;': ' - ',
};

const TERM_BOUNDARY = '[\\p{L}\\p{N}]';

function escapeRegex(literal: string): string {
  return literal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function buildTermPattern(term: string): string | undefined {
  const parts = term
    .trim()
    .toLowerCase()
    .split(/[\s-]+/)
    .filter((p) => p.length > 0)
    .map(escapeRegex);
  return parts.length > 0 ? parts.join('[\\s-]+') : undefined;
}

function matchesTermBoundary(text: string, term: string): boolean {
  const pattern = buildTermPattern(term);
  if (!pattern) return false;
  const regex = new RegExp(`(?<!${TERM_BOUNDARY})${pattern}(?!${TERM_BOUNDARY})`, 'iu');
  return regex.test(text);
}

export function stripHtmlToText(html: string): string {
  if (!html) return '';

  const withoutScripts = html
    .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ');

  const withBreaks = withoutScripts
    .replace(/<\/(p|div|li|tr|h[1-6]|br)>/gi, '\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, ' ');

  const decoded = withBreaks
    .replace(
      /&(?:amp|lt|gt|quot|#39|apos|nbsp|mdash|ndash);/gi,
      (match) => ENTITY_MAP[match.toLowerCase()] ?? ' '
    )
    .replace(/&#(\d+);/g, (_m, dec: string) => {
      const code = Number.parseInt(dec, 10);
      return Number.isFinite(code) && code >= 32 && code <= 126 ? String.fromCharCode(code) : ' ';
    })
    .replace(/&#x([0-9a-f]+);/gi, (_m, hex: string) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) && code >= 32 && code <= 126 ? String.fromCharCode(code) : ' ';
    });

  return decoded
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

interface AdfNode {
  type?: string;
  text?: string;
  attrs?: {
    url?: string;
    text?: string;
  };
  content?: AdfNode[];
}

const BLOCK_ADF_TYPES = new Set([
  'paragraph',
  'heading',
  'listItem',
  'tableRow',
  'codeBlock',
  'blockquote',
]);

export function extractTextFromAdf(adf: unknown): string {
  if (typeof adf === 'string') return adf;
  if (!adf || typeof adf !== 'object') return '';

  const chunks: string[] = [];

  const walk = (node: AdfNode, depth: number): void => {
    if (depth > 50) return;

    if (typeof node.text === 'string') {
      chunks.push(node.text);
    } else if (typeof node.attrs?.text === 'string') {
      chunks.push(` ${node.attrs.text} `);
    }

    if (typeof node.attrs?.url === 'string') {
      chunks.push(` ${node.attrs.url} `);
    }

    if (Array.isArray(node.content)) {
      for (const child of node.content) {
        walk(child, depth + 1);
      }
      if (node.type && BLOCK_ADF_TYPES.has(node.type)) {
        chunks.push('\n');
      }
    }
  };

  walk(adf as AdfNode, 0);
  return chunks.join('').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
}

/** Explicit non-compliant vendors, weak crypto, or unsafe storage patterns. */
const KNOWN_FORBIDDEN_INDICATORS: ReadonlyArray<string> = [
  'third-party analytics',
  'mixpanel',
  'segment',
  'google analytics',
  'amplitude',
  'datadog logs',
  'plaintext',
  'unencrypted',
  'md5',
  'sha1',
  'public bucket',
  'raw pan',
  'store cvv',
  'plaintext card',
  'us-east-1',
];

/** Positive security/compliance controls expected when touching regulated scope. */
const KNOWN_REQUIRED_GUARDRAILS: ReadonlyArray<string> = [
  'aes-256',
  'aes-256-gcm',
  'tls 1.3',
  'kms',
  'hsm',
  'vault',
  'baa',
  'tokenization',
  'tokenized',
  'audit log',
  'immutable audit',
  'eu-central-1',
  'eu-west-1',
  'idempotency',
  'double-entry',
  'encryption',
  'encrypted at rest',
  'anonymized',
  'pseudonymized',
  'consent',
  'mfa',
  'rbac',
];

/** Regulated domain scope terms (never auto-classified as forbidden patterns). */
const KNOWN_TOPIC_KEYWORDS: ReadonlyArray<string> = [
  'pci-dss',
  'hipaa',
  'gdpr',
  'soc2',
  'iso 27001',
  'pii',
  'phi',
  'ephi',
  'pan',
  'cvv',
  'ssn',
  'cardholder',
  'payment',
  'checkout',
  'ledger',
  'patient',
  'clinical',
  'medical record',
  'data residency',
  'telemetry',
  'logging',
  'analytics',
  'retention',
  'webhook',
  's3 bucket',
  'onboarding',
  'customer data',
];

const STOP_WORDS = new Set([
  'this', 'that', 'with', 'from', 'have', 'will', 'must', 'should', 'never',
  'always', 'every', 'about', 'into', 'over', 'under', 'their', 'there', 'which',
  'where', 'when', 'what', 'them', 'then', 'than', 'also', 'only', 'such', 'been',
  'being', 'were', 'are', 'for', 'and', 'the', 'not', 'all', 'any', 'can', 'may',
  'use', 'used', 'using', 'decision', 'status', 'context', 'policy', 'standard',
  'team', 'teams', 'system', 'systems', 'service', 'services', 'data', 'application',
]);

function extractLabeledField(text: string, label: string): string | undefined {
  const regex = new RegExp(`^\\s*${label}\\s*:\\s*(.+)$`, 'im');
  const match = text.match(regex);
  return match?.[1]?.trim();
}

const PLACEHOLDER_TERMS = new Set([
  'none',
  'n/a',
  'na',
  'n.a.',
  'null',
  'nil',
  'tbd',
  '-',
]);

function splitCsvTerms(value: string | undefined): string[] {
  if (!value) return [];
  return value
    .split(/[,;|]/)
    .map((s) => s.trim().toLowerCase())
    .filter((s) => s.length >= 2 && !PLACEHOLDER_TERMS.has(s));
}

export function normalizeDomain(raw?: string): DecisionDomain {
  const upper = (raw ?? '').trim().toUpperCase().replace(/[\s-]+/g, '_');
  const valid: ReadonlySet<DecisionDomain> = new Set([
    'SECURITY',
    'COMPLIANCE',
    'DATA_PRIVACY',
    'ARCHITECTURE',
    'INFRASTRUCTURE',
    'FINTECH',
    'HEALTHTECH',
    'GENERAL',
  ]);
  if (valid.has(upper as DecisionDomain)) {
    return upper as DecisionDomain;
  }
  if (/FIN|PAY|CARD|PCI|LEDGER|BANK/.test(upper)) return 'FINTECH';
  if (/HEALTH|HIPAA|PHI|PATIENT|CLINIC|MED/.test(upper)) return 'HEALTHTECH';
  if (/PRIV|PII|GDPR|RESIDEN/.test(upper)) return 'DATA_PRIVACY';
  if (/SEC|CRYPT|AUTH|TLS|ZERO/.test(upper)) return 'SECURITY';
  if (/COMP|AUDIT|SOC|ISO|REGUL/.test(upper)) return 'COMPLIANCE';
  if (/INFRA|CLOUD|AWS|REGION|K8S/.test(upper)) return 'INFRASTRUCTURE';
  if (/ARCH|API|EVENT|MICRO/.test(upper)) return 'ARCHITECTURE';
  return 'GENERAL';
}

export function normalizeSeverity(raw?: string): DecisionSeverity {
  const upper = (raw ?? '').trim().toUpperCase();
  if (upper === 'HIGH' || upper === 'CRITICAL' || upper === 'P0' || upper === 'P1') {
    return 'HIGH';
  }
  if (upper === 'LOW' || upper === 'P3' || upper === 'INFO') {
    return 'LOW';
  }
  return 'MEDIUM';
}

function inferDomainFromText(text: string): DecisionDomain {
  if (/\b(pci-dss|cardholder|pan|cvv|payment|ledger|fintech|settlement|kyc|aml)\b/i.test(text)) {
    return 'FINTECH';
  }
  if (/\b(hipaa|phi|ephi|patient|clinical|hl7|fhir|baa|medical)\b/i.test(text)) {
    return 'HEALTHTECH';
  }
  if (/\b(gdpr|pii|data residency|eu-central|personal data|consent|right to be forgotten)\b/i.test(text)) {
    return 'DATA_PRIVACY';
  }
  if (/\b(aes-256|tls|kms|encryption|zero-trust|mfa|secret|credential|vulnerability)\b/i.test(text)) {
    return 'SECURITY';
  }
  if (/\b(soc2|iso 27001|audit|compliance|regulatory|sox)\b/i.test(text)) {
    return 'COMPLIANCE';
  }
  if (/\b(region|aws|vpc|kubernetes|terraform|s3|infrastructure)\b/i.test(text)) {
    return 'INFRASTRUCTURE';
  }
  return 'ARCHITECTURE';
}

function inferSeverityFromText(text: string): DecisionSeverity {
  if (
    /\b(critical|mandatory|must not|never|prohibited|forbidden|hipaa|pci-dss|gdpr|pii|phi|cardholder)\b/i.test(
      text
    )
  ) {
    return 'HIGH';
  }
  if (/\b(should|recommended|preferred)\b/i.test(text)) {
    return 'LOW';
  }
  return 'MEDIUM';
}

function matchAllowlist(text: string, allowlist: ReadonlyArray<string>): string[] {
  return allowlist.filter((term) => matchesTermBoundary(text, term));
}

const NEGATIVE_MODALITY_RE =
  /\b(?:must\s+(?:not|never)|shall\s+(?:not|never)|mustn['’]t|never|prohibited|forbidden|do\s+not|don['’]t|disallowed|banned)\b/i;

const POSITIVE_MODALITY_RE =
  /\b(?:must(?!\s+(?:not|never)\b)|shall(?!\s+(?:not|never)\b)|required|mandatory|encrypted)\b/i;

const DIRECT_NEGATION_BEFORE_RE =
  /\b(?:not|never|without|no)\s+(?:(?:a|an|the|any|use|using|via|with|in)\s+){0,2}$/i;

const OR_CONNECTOR_BETWEEN_RE =
  /^(?:\s*,\s*|\s+)or\s+(?:(?:in|with|via|by|using|through|a|an|the)\s+){0,2}$/i;

const COMMA_BETWEEN_RE = /^\s*,\s*$/;

const FREEFORM_REQUIRED_OVERLAPS: ReadonlyArray<readonly [specific: string, redundant: string]> = [
  ['aes-256-gcm', 'aes-256'],
  ['encrypted at rest', 'encryption'],
  ['immutable audit', 'audit log'],
  ['tokenization', 'tokenized'],
];

interface TermSpanMatch {
  term: string;
  start: number;
  end: number;
}

const CLAUSE_SPLIT_RE =
  /;|,?\s+(?:but|however|whereas|while)\s+|,?\s+and\s+(?=(?:must|shall|mustn['’]t|never|do\s+not|don['’]t|prohibited|forbidden|disallowed|banned|required|mandatory)\b)/i;

function splitSentenceIntoClauses(sentence: string): string[] {
  const initialParts = sentence
    .split(CLAUSE_SPLIT_RE)
    .map((part) => part.trim())
    .filter(Boolean);

  const clauses: string[] = [];
  for (const part of initialParts) {
    if (POSITIVE_MODALITY_RE.test(part) && NEGATIVE_MODALITY_RE.test(part) && /,\s+and\s+/i.test(part)) {
      const subClauses = part
        .split(/,\s+and\s+/i)
        .map((sub) => sub.trim())
        .filter(Boolean);
      clauses.push(...subClauses);
    } else {
      clauses.push(part);
    }
  }
  return clauses;
}

function findOrderedAllowlistMatches(
  text: string,
  allowlist: ReadonlyArray<string>
): TermSpanMatch[] {
  const rawMatches: TermSpanMatch[] = [];
  for (const term of allowlist) {
    const pattern = buildTermPattern(term);
    if (!pattern) continue;
    const regex = new RegExp(`(?<!${TERM_BOUNDARY})${pattern}(?!${TERM_BOUNDARY})`, 'giu');
    for (const match of text.matchAll(regex)) {
      if (match.index === undefined) continue;
      rawMatches.push({
        term,
        start: match.index,
        end: match.index + match[0].length,
      });
    }
  }

  rawMatches.sort((a, b) => a.start - b.start || (b.end - b.start) - (a.end - a.start));

  const kept: TermSpanMatch[] = [];
  for (const candidate of rawMatches) {
    const containedInPrevious = kept.some(
      (existing) => candidate.start >= existing.start && candidate.end <= existing.end
    );
    if (!containedInPrevious) {
      kept.push(candidate);
    }
  }
  return kept;
}

function extractPositiveControlGroups(
  clause: string,
  forbiddenSet: ReadonlySet<string>
): string[][] {
  const ordered = findOrderedAllowlistMatches(clause, KNOWN_REQUIRED_GUARDRAILS).filter((match) => {
    if (forbiddenSet.has(match.term)) return false;
    const prefix = clause.slice(Math.max(0, match.start - 40), match.start);
    return !DIRECT_NEGATION_BEFORE_RE.test(prefix);
  });

  if (ordered.length === 0) return [];

  const isOrChainComma = (index: number): boolean => {
    for (let j = index; j < ordered.length - 1; j += 1) {
      const current = ordered[j]!;
      const next = ordered[j + 1]!;
      if (next.start < current.end) return false;
      const gap = clause.slice(current.end, next.start);
      if (OR_CONNECTOR_BETWEEN_RE.test(gap)) return true;
      if (!COMMA_BETWEEN_RE.test(gap)) return false;
    }
    return false;
  };

  const groups: string[][] = [[ordered[0]!.term]];
  for (let i = 1; i < ordered.length; i += 1) {
    const prev = ordered[i - 1]!;
    const curr = ordered[i]!;
    const between = curr.start >= prev.end ? clause.slice(prev.end, curr.start) : '';
    const mergeIntoCurrent =
      curr.start >= prev.end &&
      (OR_CONNECTOR_BETWEEN_RE.test(between) ||
        (COMMA_BETWEEN_RE.test(between) && isOrChainComma(i)));

    if (mergeIntoCurrent) {
      const activeGroup = groups[groups.length - 1]!;
      if (!activeGroup.includes(curr.term)) {
        activeGroup.push(curr.term);
      }
    } else {
      groups.push([curr.term]);
    }
  }

  return groups;
}

function deduplicateFreeformRequiredGroups(groups: string[][]): string[][] {
  const singletonTerms = new Set(
    groups.filter((group) => group.length === 1).map((group) => group[0]!)
  );

  return groups
    .map((group) => {
      if (group.length === 1) {
        const term = group[0]!;
        const shadowedBySingleton = FREEFORM_REQUIRED_OVERLAPS.some(
          ([specific, redundant]) => redundant === term && singletonTerms.has(specific)
        );
        return shadowedBySingleton ? [] : group;
      }

      const groupSet = new Set(group);
      return group.filter(
        (term) =>
          !FREEFORM_REQUIRED_OVERLAPS.some(
            ([specific, redundant]) => redundant === term && groupSet.has(specific)
          )
      );
    })
    .filter((group) => group.length > 0);
}

function stripWrappingParens(value: string): string {
  return value.trim().replace(/^\(+|\)+$/g, '').trim();
}

function parseExplicitRequiredGroups(value: string | undefined): string[][] {
  if (!value) return [];
  const groups: string[][] = [];
  for (const rawEntry of value.split(/[,;]|\s+and\s+/i)) {
    const unwrappedEntry = stripWrappingParens(rawEntry);
    if (!unwrappedEntry) continue;
    const parts = unwrappedEntry
      .split(/\s*\|\s*|\s+\bor\b\s+/i)
      .map((s) => stripWrappingParens(s).toLowerCase())
      .filter((s) => s.length >= 2 && !PLACEHOLDER_TERMS.has(s));
    const uniqueGroup = [...new Set(parts)];
    if (uniqueGroup.length > 0) {
      groups.push(uniqueGroup);
    }
  }
  return groups;
}

export function normalizeRequiredControlGroups(
  groups: string[][]
): { groups: string[][]; flatTerms: string[]; truncated: boolean } {
  const seenGroupKeys = new Set<string>();
  const normalizedGroups: string[][] = [];
  let truncated = false;

  for (const group of groups) {
    const cleanedGroup: string[] = [];
    const seenInGroup = new Set<string>();
    for (const rawTerm of group) {
      const term = stripWrappingParens(rawTerm).toLowerCase();
      if (term.length < 2 || PLACEHOLDER_TERMS.has(term)) continue;
      if (seenInGroup.has(term)) continue;
      seenInGroup.add(term);
      if (cleanedGroup.length >= MAX_ALTERNATIVES_PER_GROUP) {
        truncated = true;
        continue;
      }
      cleanedGroup.push(term);
    }
    if (cleanedGroup.length === 0) continue;
    const key = cleanedGroup.join('\0');
    if (seenGroupKeys.has(key)) continue;
    seenGroupKeys.add(key);
    if (normalizedGroups.length >= MAX_REQUIRED_CONTROL_GROUPS) {
      truncated = true;
      continue;
    }
    normalizedGroups.push(cleanedGroup);
  }

  const seenTerms = new Set<string>();
  const flatTerms: string[] = [];
  for (const group of normalizedGroups) {
    for (const term of group) {
      if (!seenTerms.has(term)) {
        seenTerms.add(term);
        flatTerms.push(term);
      }
    }
  }

  return {
    groups: normalizedGroups,
    flatTerms,
    truncated,
  };
}

export function parseConfluenceRfcToDecision(
  title: string,
  storageHtml: string
): ParsedDecisionDraft {
  const plain = stripHtmlToText(storageHtml);
  const combined = `${title}\n${plain}`;

  // 1. Parse explicit structured RFC metadata labels if present
  const explicitDomain = extractLabeledField(plain, 'Domain');
  const explicitSeverity = extractLabeledField(plain, 'Severity');
  const explicitKeywordsField = extractLabeledField(plain, 'Keywords');
  const explicitKeywords = splitCsvTerms(explicitKeywordsField);
  const explicitForbiddenField = extractLabeledField(plain, 'Forbidden(?: Terms| Patterns)?');
  const explicitForbidden = splitCsvTerms(explicitForbiddenField);
  const explicitRequiredField = extractLabeledField(plain, 'Required(?: Terms| Guardrails| Controls)?');
  const explicitControlModeField = extractLabeledField(plain, 'Required Control Mode');
  const explicitSummary =
    extractLabeledField(plain, '(?:Constraint Summary|Decision Summary|Constraint|Rule)') ??
    extractLabeledField(plain, 'Decision');

  // 2. Derive constraint summary with non-empty fallback chain
  const unlabeledSentences = plain
    .split(/(?<=[.!?])\s+|\n+/)
    .map((s) => s.trim())
    .filter(
      (s) =>
        s.length >= 10 &&
        !/^(domain|severity|keywords|forbidden(?: terms| patterns)?|required(?: terms| guardrails| controls| control mode)?|owner|status)\s*:/i.test(
          s
        )
    );

  const sentences = unlabeledSentences.filter((s) => s.length >= 20);

  const normativeSentences = sentences.filter((s) =>
    /\b(must|never|prohibited|forbidden|mandatory|required|shall)\b/i.test(s)
  );

  const constraintSummary =
    explicitSummary ||
    (normativeSentences.length > 0
      ? normativeSentences.slice(0, 2).join(' ')
      : sentences.slice(0, 2).join(' ')) ||
    plain.slice(0, 500) ||
    title.trim();

  // 3. Populate forbidden & required guardrails:
  //    Respect explicit RFC fields verbatim (including explicit "None"); only fall back to prose heuristics when omitted.
  const forbiddenSet = new Set<string>(explicitForbidden);
  const clauses = unlabeledSentences.flatMap(splitSentenceIntoClauses);

  if (explicitForbiddenField === undefined) {
    for (const clause of clauses) {
      if (NEGATIVE_MODALITY_RE.test(clause)) {
        for (const term of matchAllowlist(clause, KNOWN_FORBIDDEN_INDICATORS)) {
          forbiddenSet.add(term);
        }
        for (const term of matchAllowlist(clause, KNOWN_REQUIRED_GUARDRAILS)) {
          forbiddenSet.add(term);
        }
      }
    }
  }

  let rawRequiredGroups: string[][];
  if (explicitRequiredField !== undefined) {
    rawRequiredGroups = parseExplicitRequiredGroups(explicitRequiredField);
  } else {
    const proseGroups: string[][] = [];
    for (const clause of clauses) {
      if (NEGATIVE_MODALITY_RE.test(clause)) continue;
      if (POSITIVE_MODALITY_RE.test(clause)) {
        proseGroups.push(...extractPositiveControlGroups(clause, forbiddenSet));
      }
    }
    rawRequiredGroups = deduplicateFreeformRequiredGroups(proseGroups);
  }

  const initialNormalized = normalizeRequiredControlGroups(rawRequiredGroups);
  let finalGroups = initialNormalized.groups;
  const hasMultiTermGroup = finalGroups.some((group) => group.length > 1);
  let requiredControlMode: RequiredControlMode = 'ALL';

  if (explicitControlModeField !== undefined) {
    const explicitMode: RequiredControlMode =
      explicitControlModeField.toUpperCase() === 'ANY' ? 'ANY' : 'ALL';
    if (explicitMode === 'ANY' && !hasMultiTermGroup) {
      requiredControlMode = 'ANY';
      finalGroups =
        initialNormalized.flatTerms.length > 0 ? [initialNormalized.flatTerms] : [];
    } else if (hasMultiTermGroup && finalGroups.length >= 2) {
      requiredControlMode = 'ALL';
    } else if (hasMultiTermGroup && finalGroups.length === 1) {
      requiredControlMode = 'ANY';
    } else {
      requiredControlMode = explicitMode;
    }
  } else if (finalGroups.length === 1 && finalGroups[0]!.length > 1) {
    requiredControlMode = 'ANY';
  } else {
    requiredControlMode = 'ALL';
  }

  const finalNormalized = normalizeRequiredControlGroups(finalGroups);
  const requiredTerms = finalNormalized.flatTerms;
  const requiredControlGroups =
    finalNormalized.groups.length > 0 ? finalNormalized.groups : undefined;
  const requiredControlsExceededLimit = initialNormalized.truncated || finalNormalized.truncated;
  const requiredSet = new Set<string>(requiredTerms);

  // 4. Build topic keywords list using strict word-boundary allowlist matching
  const keywordSet = new Set<string>(explicitKeywords);
  if (explicitKeywordsField === undefined && keywordSet.size === 0) {
    for (const term of matchAllowlist(combined, KNOWN_TOPIC_KEYWORDS)) {
      if (!forbiddenSet.has(term) && !requiredSet.has(term)) {
        keywordSet.add(term);
      }
    }
  }

  if (explicitKeywordsField === undefined && keywordSet.size < 3) {
    const titleWords = title
      .toLowerCase()
      .replace(/[^a-z0-9-\s]/g, ' ')
      .split(/\s+/)
      .filter((w) => w.length >= 4 && !STOP_WORDS.has(w) && !forbiddenSet.has(w) && !requiredSet.has(w));
    for (const word of titleWords) {
      keywordSet.add(word);
    }
  }

  const domain = explicitDomain
    ? normalizeDomain(explicitDomain)
    : inferDomainFromText(combined);

  const severity = explicitSeverity
    ? normalizeSeverity(explicitSeverity)
    : inferSeverityFromText(combined);

  return {
    title: title.trim().slice(0, 200),
    constraintSummary: constraintSummary.slice(0, 500),
    keywords: Array.from(keywordSet).slice(0, 15),
    forbiddenTerms: Array.from(forbiddenSet).slice(0, 12),
    requiredTerms,
    ...(requiredControlGroups ? { requiredControlGroups } : {}),
    requiredControlMode,
    ...(requiredControlsExceededLimit ? { requiredControlsExceededLimit: true } : {}),
    domain,
    severity,
  };
}
