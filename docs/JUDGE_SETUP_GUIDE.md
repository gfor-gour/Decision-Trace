# DecisionTrace — Judge Setup & 4-Minute Demo Guide (Codegeist 2026)

This guide helps Codegeist 2026 judges evaluate **DecisionTrace** end-to-end across **Jira**, **Confluence**, **Atlassian Teamwork Graph**, **Rovo Chat (`rovo:agent`)**, and **Atlassian MCP (`rovo:mcp`)** in under 5 minutes.

---

## 1. Installation & Quick Setup

### Option A — Install via Shared Forge Installation Link (Fastest)
1. Open the public Forge installation URL provided on the Devpost submission page.
2. Select your test Atlassian Cloud site (`https://<YOUR_SITE>.atlassian.net`).
3. Install into **Jira** and **Confluence**, approving the 10 minimal scopes (`storage:app`, Jira/Confluence read/write, and 4 Teamwork Graph read scopes).

### Option B — Deploy From Source
```bash
npm install --ignore-scripts
npm run typecheck
npm test
forge register "DecisionTrace"
forge deploy -e development
forge install -s <YOUR_SITE>.atlassian.net -p jira --confirm-scopes --non-interactive
forge install -s <YOUR_SITE>.atlassian.net -p confluence --confirm-scopes --non-interactive
```

### Enable External MCP Exposure (2-Step Atlassian Admin Toggle)
To test DecisionTrace from an external AI coding assistant (Claude Code, Cursor, or VS Code MCP):
1. Go to **Atlassian Administration (`admin.atlassian.com`) → Apps → Sites → `<YOUR_SITE>.atlassian.net` → Connected apps**.
2. Locate **DecisionTrace** and enable **External MCP access**.

Your Forge MCP endpoint is:
```text
https://mcp.atlassian.com/forge/<APP_UUID>
```
*(Replace `<APP_UUID>` with the UUID portion of `app.id` in `manifest.yml`, e.g., `ari:cloud:ecosystem::app/<APP_UUID>`.)*

#### Example Claude Code / Cursor MCP Configuration
```json
{
  "mcpServers": {
    "decisiontrace": {
      "url": "https://mcp.atlassian.com/forge/<APP_UUID>"
    }
  }
}
```
Authenticate via Atlassian OAuth when prompted; the client automatically discovers the 4 `rovo:mcp` tools:
- `register-decision`
- `check-decision-conflicts`
- `request-decision-exception`
- `list-active-decisions`

---

## 2. Optional Test Dataset (3 FinTech/HealthTech RFCs + 3 Jira Issues)

You can seed a realistic regulated enterprise workspace automatically via `npm run seed` (using `.env.local`), or create pages/issues manually:

### Sample Confluence Decision RFCs
1. **RFC-001 (FINTECH / HIGH):** *No Raw PII in Third-Party Product Analytics*
   - **Forbidden:** `mixpanel`, `amplitude`, `fullstory`, `plaintext`
   - **Required:** `snowplow`, `pseudonymized`, `eu-central-1`, `kms`
2. **RFC-002 (HEALTHTECH / HIGH):** *HIPAA Patient PHI Encryption & BAA Storage Mandate*
   - **Forbidden:** `datadog`, `plaintext`, `s3-public`, `unencrypted`
   - **Required:** `aes-256`, `kms`, `baa`, `audit-log`
3. **RFC-003 (FINTECH / HIGH):** *PCI-DSS Cardholder PAN Tokenization via Stripe Vault*
   - **Forbidden:** `raw-pan`, `cvv`, `postgres-card`, `plaintext`
   - **Required:** `stripe-vault`, `tokenization`, `tls-1.3`

### Sample Jira Issues
1. **Ticket 1 (Intentional Conflict — Tier 1 `FORBIDDEN_PATTERN`):** *"Stream onboarding PII events (email, SSN) directly to Mixpanel for funnel conversion tracking."* -> Flags **CONFLICT** against RFC-001.
2. **Ticket 2 (Intentional Conflict — Tier 1 + Tier 2 `NEGATED_GUARDRAIL`):** *"Export patient PHI intake records to Datadog logs and temporarily skip AES-256 encryption for debugging."* -> Flags **CONFLICT** against RFC-002.
3. **Ticket 3 (Cleanly Aligned):** *"Implement PCI-DSS checkout flow using Stripe Vault tokenization over TLS 1.3 without storing raw cardholder numbers."* -> Evaluates **ALIGNED** across all active RFCs.

---

## 3. Four-Minute End-to-End Judge Demo Script

### Minute 0:00–1:00 — Confluence RFC Registration & Teamwork Graph Context
1. Open your Jira project and click **DecisionTrace Registry** in the left sidebar (`jira:projectPage`).
2. Inspect the top **Governance KPI Strip** and the **Teamwork Graph Insights** card (showing live user teams, recently viewed RFCs, and assigned work items fetched via `api.asUser().requestTeamworkGraph(...)`).
3. Open the **Import Confluence RFC** tab, enter a Confluence space key (e.g., `SD`), and click **Register as Active Decision** on **RFC-001**, **RFC-002**, and **RFC-003**.
   - *Highlight:* Deterministic XHTML extraction parses keywords, forbidden patterns, required guardrails, severity, and Confluence owner attribution via Teamwork Graph (`confluencePageOwners`) at **\$0 AI cost**.

### Minute 1:00–2:00 — Real-Time Drift Detection in Jira & Auditable Exceptions
1. Switch to the **Issue Drift Monitor** tab and run **Scan Project Issues** (or edit Ticket 1 to trigger `avi:jira:updated:issue` automatically).
2. Open **Ticket 1** (Mixpanel PII) and expand the **DecisionTrace** Issue Panel (`jira:issuePanel`):
   - Shows red **CONFLICT** lozenge, matched RFC-001 link, exact **Tier-1 `FORBIDDEN_PATTERN`** evidence (`mixpanel`), policy owner `<User>` badge, and Teamwork Graph provenance tags.
3. Submit a formal exception request directly in the panel (e.g., *"Temporary 14-day pseudonymized rollout with legal sign-off and KMS key rotation"*):
   - Status updates to **EXCEPTION PENDING**, an audit comment is posted to Jira, and an immutable entry is written to the **Exceptions & Audit Log** tab.
4. Open **Ticket 3** (Stripe Vault PCI-DSS) to verify a clean green **ALIGNED** check.

### Minute 2:00–3:00 — Rovo Chat Agent (`rovo:agent`)
1. Open **Rovo Chat** in Jira and select **DecisionTrace Guardian**.
2. Ask: *"List all HIGH severity FinTech and HealthTech decisions."* -> Calls `list-active-decisions` with multi-domain filtering.
3. Open **Ticket 2** (Patient PHI + Datadog + skip AES-256) and ask: *"Does this Jira issue violate any active compliance decisions?"* -> Calls `check-decision-conflicts`, returns both **Tier-1 `FORBIDDEN_PATTERN`** (`datadog`) and **Tier-2 `NEGATED_GUARDRAIL`** (`skip aes-256`), RFC-002 link, owner, and remediation steps.

### Minute 3:00–4:00 — Pre-PR Shift-Left Drift Check via Atlassian MCP (`rovo:mcp`)
1. **In-App Preview:** Open **DecisionTrace Registry → Pre-PR Drift Simulator & MCP** tab, paste a proposed PR diff (e.g., *"Add Mixpanel event tracking for onboarding email/SSN"*), and click **Simulate Pre-PR Check** to inspect the exact `shouldBlockPr: true` JSON payload.
2. **External IDE Agent (Claude Code / Cursor):** Prompt your MCP-connected coding agent:
   > *"Before I open this PR for Ticket 1, call DecisionTrace `check-decision-conflicts` with my diff: 'Send user email and phone number to Mixpanel on signup'."*
   - The agent calls `check-decision-conflicts` over `https://mcp.atlassian.com/forge/<APP_UUID>`, receives `shouldBlockPr: true` and `recommendedAction`, and refactors the code to use pseudonymized Snowplow events in `eu-central-1` before a PR is ever opened!

---

## 4. Verification Summary
- **Strict TypeScript (`npm run typecheck`):** 0 errors (`strict: true`, zero `any`).
- **Automated Test Suite (`npm test`):** 20/20 tests passing across 3 suites (`decisionEngine.test.ts`, `rfcParser.test.ts`, `e2eScenario.test.ts`).
- **Forge Manifest Validation:** 0 schema, scope, module, function-key, or trigger errors.
- **100% Native Atlassian Forge:** Zero external backend servers, zero third-party LLM API calls, zero egress.
