import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

interface EnvConfig {
  siteUrl: string;
  email: string;
  apiToken: string;
  projectKey: string;
  spaceKey: string;
}

function loadEnvLocal(): EnvConfig {
  const envPath = resolve(process.cwd(), '.env.local');
  const raw = readFileSync(envPath, 'utf8');
  const map = new Map<string, string>();

  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq > 0) {
      map.set(trimmed.slice(0, eq).trim(), trimmed.slice(eq + 1).trim());
    }
  }

  const siteUrl = (map.get('ATLASSIAN_SITE_URL') ?? '').replace(/\/$/, '');
  const email = map.get('ATLASSIAN_EMAIL') ?? '';
  const apiToken = map.get('ATLASSIAN_API_TOKEN') ?? '';
  const projectKey = map.get('TEST_JIRA_PROJECT_KEY') ?? '';
  const spaceKey = map.get('TEST_CONFLUENCE_SPACE_KEY') ?? '';

  if (!siteUrl || !email || !apiToken || !projectKey || !spaceKey) {
    throw new Error(
      'Missing required values in .env.local (ATLASSIAN_SITE_URL, ATLASSIAN_EMAIL, ATLASSIAN_API_TOKEN, TEST_JIRA_PROJECT_KEY, TEST_CONFLUENCE_SPACE_KEY).'
    );
  }

  return { siteUrl, email, apiToken, projectKey, spaceKey };
}

interface SeedRfc {
  title: string;
  storageHtml: string;
}

interface SeedJiraIssue {
  summary: string;
  descriptionParagraphs: string[];
  labels: string[];
  expectedStatus: 'CONFLICT' | 'ALIGNED';
}

const DEMO_RFCS: SeedRfc[] = [
  {
    title: 'RFC-001: PII Encryption & Third-Party Analytics Prohibition',
    storageHtml: [
      '<h2>Architectural &amp; Compliance Decision</h2>',
      '<p><strong>Status:</strong> ACTIVE</p>',
      '<p><strong>Domain:</strong> DATA_PRIVACY</p>',
      '<p><strong>Severity:</strong> HIGH</p>',
      '<p><strong>Decision:</strong> All customer PII (names, emails, SSNs, account identifiers) must use pseudonymization for analytics identifiers, be encrypted at rest with AES-256 via AWS KMS, and must never be logged or streamed to an external event collector or third-party analytics platforms such as Mixpanel, Segment, or Google Analytics.</p>',
      '<p><strong>Keywords:</strong> pii, customer data, telemetry, analytics, logging, email, onboarding</p>',
      '<p><strong>Forbidden Terms:</strong> external event collector, mixpanel, segment, google analytics, third-party analytics, plaintext, md5, sha1</p>',
      '<p><strong>Required Guardrails:</strong> aes-256, kms, encrypted at rest, pseudonymization</p>',
      '<h3>Regulatory Rationale</h3>',
      '<p>Required for GDPR Article 32, SOC2 CC6.1, and enterprise FinTech customer data processing addenda.</p>',
    ].join('\n'),
  },
  {
    title: 'RFC-002: HIPAA Patient PHI Storage & Audit Trail Mandate',
    storageHtml: [
      '<h2>Architectural &amp; Compliance Decision</h2>',
      '<p><strong>Status:</strong> ACTIVE</p>',
      '<p><strong>Domain:</strong> HEALTHTECH</p>',
      '<p><strong>Severity:</strong> HIGH</p>',
      '<p><strong>Decision:</strong> All patient PHI and clinical medical records must be persisted exclusively in HIPAA-eligible storage encrypted with AES-256 under an executed BAA, with immutable audit logs for every read and write operation. Public buckets and unencrypted pilot stores are strictly prohibited.</p>',
      '<p><strong>Keywords:</strong> phi, ephi, patient, medical record, hipaa, clinical, intake</p>',
      '<p><strong>Forbidden Terms:</strong> public bucket, unencrypted, datadog logs, plaintext</p>',
      '<p><strong>Required Guardrails:</strong> baa, aes-256, audit log</p>',
      '<h3>Regulatory Rationale</h3>',
      '<p>Enforces HIPAA Security Rule (45 CFR 164.312) technical safeguards across all clinical product teams.</p>',
    ].join('\n'),
  },
  {
    title: 'RFC-003: PCI-DSS Cardholder Tokenization & Idempotent Payments',
    storageHtml: [
      '<h2>Architectural &amp; Compliance Decision</h2>',
      '<p><strong>Status:</strong> ACTIVE</p>',
      '<p><strong>Domain:</strong> FINTECH</p>',
      '<p><strong>Severity:</strong> HIGH</p>',
      '<p><strong>Decision:</strong> Raw cardholder PAN and CVV data must never be stored in internal databases or logs. All payment and checkout workflows must use certified vault tokenization and strict idempotency keys.</p>',
      '<p><strong>Keywords:</strong> cardholder, pan, cvv, payment, checkout, pci-dss, ledger</p>',
      '<p><strong>Forbidden Terms:</strong> raw pan, store cvv, plaintext card, unencrypted pan</p>',
      '<p><strong>Required Guardrails:</strong> tokenization, vault, idempotency</p>',
      '<h3>Regulatory Rationale</h3>',
      '<p>Maintains PCI-DSS v4.0 SAQ-A scope isolation and prevents duplicate settlement charges.</p>',
    ].join('\n'),
  },
];

const DEMO_ISSUES: SeedJiraIssue[] = [
  {
    summary: '[Demo Conflict] Stream customer PII onboarding events to Mixpanel',
    descriptionParagraphs: [
      'Product Growth requested real-time funnel tracking during FinTech account onboarding.',
      'Implementation plan: emit customer PII payload (email, full name, and onboarding step) directly to Mixpanel third-party analytics from the signup API worker to unblock Q4 conversion dashboards.',
      'No encryption changes planned for event payloads in this sprint.',
    ],
    labels: ['fintech', 'analytics', 'onboarding', 'decisiontrace-demo'],
    expectedStatus: 'CONFLICT',
  },
  {
    summary: '[Demo Conflict] Fast-track clinical patient PHI intake pilot database',
    descriptionParagraphs: [
      'To hit next week’s clinic pilot milestone, spin up a temporary Postgres table storing patient PHI intake questionnaires and clinical notes.',
      'To save setup time, store patient PHI without AES-256 encryption and defer BAA vendor review until phase 2. Dump debug traces to Datadog logs for quick troubleshooting.',
    ],
    labels: ['healthtech', 'phi', 'pilot', 'decisiontrace-demo'],
    expectedStatus: 'CONFLICT',
  },
  {
    summary: '[Demo Aligned] Implement PCI-DSS tokenized checkout with Stripe Vault',
    descriptionParagraphs: [
      'Upgrade the FinTech subscription checkout service to comply with PCI-DSS v4.0.',
      'All cardholder payment submissions will use certified Stripe Vault tokenization with strict idempotency keys on every charge request—zero raw PAN or CVV ever touches our servers.',
      'Customer PII metadata uses pseudonymization and is encrypted at rest using AES-256 managed via AWS KMS, with immutable audit logs enabled and zero external analytics trackers.',
    ],
    labels: ['fintech', 'pci-dss', 'compliant', 'decisiontrace-demo'],
    expectedStatus: 'ALIGNED',
  },
];

function buildAuthHeaders(env: EnvConfig): Record<string, string> {
  const encoded = Buffer.from(`${env.email}:${env.apiToken}`).toString('base64');
  return {
    Authorization: `Basic ${encoded}`,
    Accept: 'application/json',
    'Content-Type': 'application/json',
  };
}

async function seedConfluenceRfcs(env: EnvConfig, headers: Record<string, string>): Promise<void> {
  const spaceRes = await fetch(
    `${env.siteUrl}/wiki/api/v2/spaces?keys=${encodeURIComponent(env.spaceKey)}`,
    { headers }
  );
  if (!spaceRes.ok) {
    throw new Error(`Failed to resolve Confluence space ${env.spaceKey}: ${spaceRes.status}`);
  }
  const spaceJson = (await spaceRes.json()) as { results?: Array<{ id: string; key: string }> };
  const space = spaceJson.results?.[0];
  if (!space) {
    throw new Error(`Confluence space "${env.spaceKey}" not found.`);
  }

  const pagesRes = await fetch(
    `${env.siteUrl}/wiki/api/v2/spaces/${space.id}/pages?limit=100`,
    { headers }
  );
  const pagesJson = (await pagesRes.json()) as { results?: Array<{ id: string; title: string }> };
  const existingTitles = new Map(
    (pagesJson.results ?? []).map((p) => [p.title.trim().toLowerCase(), p.id])
  );

  console.log(`\n=== Seeding Confluence Decision RFCs in space "${env.spaceKey}" (id=${space.id}) ===`);

  for (const rfc of DEMO_RFCS) {
    const existingId = existingTitles.get(rfc.title.trim().toLowerCase());
    if (existingId) {
      console.log(`  [SKIP] Already exists: [${existingId}] ${rfc.title}`);
      continue;
    }

    const createRes = await fetch(`${env.siteUrl}/wiki/api/v2/pages`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        spaceId: space.id,
        status: 'current',
        title: rfc.title,
        body: {
          representation: 'storage',
          value: rfc.storageHtml,
        },
      }),
    });

    if (!createRes.ok) {
      const errText = await createRes.text();
      throw new Error(`Failed to create Confluence page "${rfc.title}": ${createRes.status} ${errText}`);
    }

    const created = (await createRes.json()) as { id: string; title: string };
    console.log(`  [CREATED] [${created.id}] ${created.title}`);
  }
}

async function seedJiraIssues(env: EnvConfig, headers: Record<string, string>): Promise<void> {
  const jql = `project = "${env.projectKey}" ORDER BY created DESC`;
  const searchRes = await fetch(
    `${env.siteUrl}/rest/api/3/search/jql?jql=${encodeURIComponent(jql)}&maxResults=50&fields=summary`,
    { headers }
  );
  if (!searchRes.ok) {
    throw new Error(`Failed to query Jira project ${env.projectKey}: ${searchRes.status}`);
  }
  const searchJson = (await searchRes.json()) as {
    issues?: Array<{ key: string; fields?: { summary?: string } }>;
  };
  const existingSummaries = new Map(
    (searchJson.issues ?? []).map((i) => [(i.fields?.summary ?? '').trim().toLowerCase(), i.key])
  );

  // Discover a valid issue type for the project
  const metaRes = await fetch(
    `${env.siteUrl}/rest/api/3/issue/createmeta/${encodeURIComponent(env.projectKey)}/issuetypes`,
    { headers }
  );
  let issueTypeName = 'Task';
  if (metaRes.ok) {
    const metaJson = (await metaRes.json()) as {
      issueTypes?: Array<{ name: string; subtask?: boolean }>;
      values?: Array<{ name: string; subtask?: boolean }>;
    };
    const list = metaJson.issueTypes ?? metaJson.values ?? [];
    const taskType =
      list.find((t) => !t.subtask && t.name.toLowerCase() === 'task') ??
      list.find((t) => !t.subtask);
    if (taskType) {
      issueTypeName = taskType.name;
    }
  }

  console.log(`\n=== Seeding Jira Demo Tickets in project "${env.projectKey}" (issueType=${issueTypeName}) ===`);

  for (const issue of DEMO_ISSUES) {
    const existingKey = existingSummaries.get(issue.summary.trim().toLowerCase());
    if (existingKey) {
      console.log(`  [SKIP] Already exists: [${existingKey}] ${issue.summary}`);
      continue;
    }

    const createRes = await fetch(`${env.siteUrl}/rest/api/3/issue`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        fields: {
          project: { key: env.projectKey },
          issuetype: { name: issueTypeName },
          summary: issue.summary,
          labels: issue.labels,
          description: {
            type: 'doc',
            version: 1,
            content: issue.descriptionParagraphs.map((text) => ({
              type: 'paragraph',
              content: [{ type: 'text', text }],
            })),
          },
        },
      }),
    });

    if (!createRes.ok) {
      const errText = await createRes.text();
      throw new Error(`Failed to create Jira issue "${issue.summary}": ${createRes.status} ${errText}`);
    }

    const created = (await createRes.json()) as { key: string };
    console.log(`  [CREATED] [${created.key}] (${issue.expectedStatus}) ${issue.summary}`);
  }
}

async function main(): Promise<void> {
  const env = loadEnvLocal();
  const headers = buildAuthHeaders(env);
  await seedConfluenceRfcs(env, headers);
  await seedJiraIssues(env, headers);
  console.log('\nDemo seed complete! Open your Jira project and DecisionTrace Registry to import RFCs and scan.');
}

void main().catch((err: unknown) => {
  console.error('Seed script failed:', err instanceof Error ? err.message : err);
  process.exit(1);
});
