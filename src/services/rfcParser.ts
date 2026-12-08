import type { DecisionDomain, DecisionSeverity, RequiredControlMode } from '../types';

export interface ParsedDecisionDraft {
  title: string;
  constraintSummary: string;
  keywords: string[];
  forbiddenTerms: string[];
  requiredTerms: string[];
  requiredControlMode: RequiredControlMode;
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

const FREEFORM_REQUIRED_OVERLAPS: ReadonlyArray<readonly [specific: string, redundant: string]> = [
  ['aes-256-gcm', 'aes-256'],
  ['encrypted at rest', 'encryption'],
  ['immutable audit', 'audit log'],
  ['tokenization', 'tokenized'],
];

function deduplicateFreeformRequiredTerms(requiredSet: Set<string>): void {
  for (const [specific, redundant] of FREEFORM_REQUIRED_OVERLAPS) {
    if (requiredSet.has(specific)) {
      requiredSet.delete(redundant);
    }
  }
}

function connectsControlsWithOr(sentences: string[], requiredTerms: string[]): boolean {
  if (requiredTerms.length < 2) return false;
  const patterns = requiredTerms
    .map(buildTermPattern)
    .filter((pattern): pattern is string => Boolean(pattern));
  const orConnector = '(?:\\s*,\\s*|\\s+)or\\s+(?:(?:in|with|via|by|a|an|the)\\s+)?';

  for (let i = 0; i < patterns.length; i += 1) {
    const first = patterns[i];
    if (!first) continue;
    for (let j = i + 1; j < patterns.length; j += 1) {
      const second = patterns[j];
      if (!second) continue;
      const forward = new RegExp(`(?<!${TERM_BOUNDARY})${first}${orConnector}${second}(?!${TERM_BOUNDARY})`, 'iu');
      const reverse = new RegExp(`(?<!${TERM_BOUNDARY})${second}${orConnector}${first}(?!${TERM_BOUNDARY})`, 'iu');
      if (sentences.some((sentence) => forward.test(sentence) || reverse.test(sentence))) {
        return true;
      }
    }
  }
  return false;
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
  const explicitRequired = splitCsvTerms(explicitRequiredField);
  const explicitControlModeField = extractLabeledField(plain, 'Required Control Mode');
  const explicitSummary =
    extractLabeledField(plain, '(?:Constraint Summary|Decision Summary|Constraint|Rule)') ??
    extractLabeledField(plain, 'Decision');

  // 2. Derive constraint summary with non-empty fallback chain
  const sentences = plain
    .split(/(?<=[.!?])\s+|\n+/)
    .map((s) => s.trim())
    .filter(
      (s) =>
        s.length >= 20 &&
        !/^(domain|severity|keywords|forbidden(?: terms| patterns)?|required(?: terms| guardrails| controls| control mode)?|owner|status)\s*:/i.test(
          s
        )
    );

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
  const requiredSet = new Set<string>(explicitRequired);

  if (explicitForbiddenField === undefined) {
    for (const sentence of sentences) {
      if (/\b(must not|never|prohibited|forbidden|do not|disallowed|banned)\b/i.test(sentence)) {
        for (const term of matchAllowlist(sentence, KNOWN_FORBIDDEN_INDICATORS)) {
          forbiddenSet.add(term);
        }
      }
    }
  }

  const requiredMatchedSentences: string[] = [];
  if (explicitRequiredField === undefined) {
    for (const sentence of sentences) {
      if (/\b(must|required|mandatory|shall|encrypted)\b/i.test(sentence)) {
        const matched = matchAllowlist(sentence, KNOWN_REQUIRED_GUARDRAILS);
        if (matched.length > 0) {
          requiredMatchedSentences.push(sentence);
          for (const term of matched) {
            requiredSet.add(term);
          }
        }
      }
    }
    deduplicateFreeformRequiredTerms(requiredSet);
  }

  const requiredTerms = Array.from(requiredSet).slice(0, 12);
  let requiredControlMode: RequiredControlMode = 'ALL';
  if (explicitControlModeField !== undefined) {
    requiredControlMode = explicitControlModeField.toUpperCase() === 'ANY' ? 'ANY' : 'ALL';
  } else if (
    explicitRequiredField === undefined &&
    connectsControlsWithOr(requiredMatchedSentences, requiredTerms)
  ) {
    requiredControlMode = 'ANY';
  }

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
    requiredControlMode,
    domain,
    severity,
  };
}
