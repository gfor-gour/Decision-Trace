# DecisionTrace — Technical Architecture, Execution Plan & Agent Onboarding

> **Agent Directive:** You are the lead engineering partner building **DecisionTrace** for Codegeist 2026. Read `docs/01_HACKATHON_REQUIREMENTS.md` alongside this document. Before writing application code, review **Section 5 (What You Need From Me)**, collect all required inputs in a single batch, store them securely in `.env.local` (and verify `.gitignore`), and never ask for the same credentials repeatedly.

## 1. Product Vision & End Goal
**DecisionTrace** is an **Architectural & Compliance Decision Drift Engine** for regulated organizations (FinTech, HealthTech, Critical Infrastructure) built natively on Atlassian Forge.

* **The Problem:** Organizations lock critical compliance and architectural decisions in Confluence RFCs and policies (e.g., *"All PII must be encrypted at rest with AES-256 and never logged to third-party analytics"*). Months later, a new Jira ticket silently violates that decision because teams lack live cross-silo context.
* **The End Goal:** Turn Confluence decisions into executable organizational guardrails. When work is created or updated in Jira, DecisionTrace traverses the **Teamwork Graph** and **Forge Storage**, detects conflicts against active decisions, surfaces a live **Aligned / Conflict Detected** audit panel directly inside the Jira issue, lets teams **Enforce**, **Request Exception**, or **Supersede** with an immutable audit log, and exposes the same conflict check to external AI coding agents (Claude Code / Cursor / Rovo Studio) via **Atlassian MCP (`rovo:mcp`)**.

## 2. System Architecture & Forge Modules

### `manifest.yml` Module Map
1. **`jira:issuePanel` (`decision-trace-panel`)** — Forge UI Kit React panel on every Jira issue showing:
   * Overall Status Badge: `ALIGNED`, `CONFLICT DETECTED`, `EXCEPTION PENDING`, or `UNSCANNED`.
   * List of matched active decisions with conflict severity, exact Confluence source link, and decision owner.
   * Action buttons: **Re-Scan Context**, **Request Exception** (with justification), **Acknowledge / Enforce**, and **Register New Decision**.
2. **`jira:projectPage` (`decision-registry-page`)** — Central governance dashboard inside Jira listing all active/superseded organizational decisions, audit trail of exceptions, and quick-import from Confluence pages.
3. **`trigger` (`issue-drift-trigger`)** — Listens to `avi:jira:created:issue` and `avi:jira:updated:issue` to automatically evaluate new/edited tickets against active decisions and cache results in Forge Storage.
4. **`rovo:agent` (`decision-trace-agent`)** — Conversational governance copilot in Rovo Chat that answers *"Does this ticket violate any compliance decisions?"*, *"Who owns the data-residency policy?"*, and executes actions.
5. **`rovo:mcp` (`decision-trace-mcp`)** — Exposes core `action` modules as MCP tools at `https://mcp.atlassian.com/forge/<APP_UUID>` so developers can run `check_decision_conflicts` from their IDE *before* opening a PR.
6. **`action` Modules (Shared by Rovo Agent & Rovo MCP):**
   * `register-decision`: Extracts and stores a structured Decision Record from a Confluence page ID or text.
   * `check-decision-conflicts`: Evaluates a Jira issue key (or raw feature spec text) against active decisions + Teamwork Graph context.
   * `request-decision-exception`: Logs a formal exception request with owner attribution and audit timestamp.
   * `list-active-decisions`: Returns active organizational constraints filtered by domain/component.

### Data Model (Forge Storage — Key-Value / Entity)
* `decision:<id>`: `{ id, title, constraintSummary, keywords[], domain, severity: 'HIGH'|'MEDIUM'|'LOW', status: 'ACTIVE'|'SUPERSEDED', ownerAccountId, confluencePageId, confluenceUrl, createdAt, updatedAt }`
* `scan:<issueKey>`: `{ issueKey, status: 'ALIGNED'|'CONFLICT'|'EXCEPTION', matchedDecisions: [{ decisionId, reason, severity }], scannedAt }`
* `audit:<timestamp>:<id>`: `{ eventType, issueKey, decisionId, actorAccountId, justification, timestamp }`

### Teamwork Graph Integration Strategy
* Use `api.asUser().requestTeamworkGraph()` to traverse from the current Jira issue / user to related Confluence pages, team owners, and linked work items.
* Include a clean fallback to Jira/Confluence REST APIs if a test site has minimal Teamwork Graph history, while clearly displaying Teamwork Graph provenance in the UI whenever graph relationships are returned.

## 3. Phased Execution Plan (Target: 13 Days Build + 2 Days Polish/Submit)

* **Phase 1: Bootstrap & Hello World (Days 1–2)**
  * Initialize Forge TypeScript app, configure strict `tsconfig.json`, and set up `manifest.yml` with required scopes.
  * Deploy (`forge deploy`) and install (`forge install`) on the dev Jira + Confluence site.
  * Verify `requestTeamworkGraph` connectivity and `rovo:mcp` tool registration.
* **Phase 2: Storage & Deterministic Decision Engine (Days 3–5)**
  * Implement Forge Storage CRUD for Decisions, Scans, and Audit Logs.
  * Build the deterministic rule/keyword + metadata matcher and Confluence page ingestion service.
  * Wire `avi:jira:created:issue` / `updated` triggers.
* **Phase 3: Rovo Agent & Atlassian MCP Server (Days 6–8)**
  * Implement all 4 `action` functions (`register-decision`, `check-decision-conflicts`, `request-decision-exception`, `list-active-decisions`).
  * Wire `rovo:agent` instructions and `rovo:mcp` tool exposure.
  * Test end-to-end inside Rovo Chat and via an external MCP client (Claude Code).
* **Phase 4: Forge UI Kit Polish (Days 9–11)**
  * Build `jira:issuePanel` and `jira:projectPage` with crisp Atlassian Design System components, loading/empty states, and one-click exception workflows.
  * Seed realistic FinTech/HealthTech sample data (Confluence RFCs + conflicting Jira tickets) for testing.
* **Phase 5: Distribution, QA & Submission Prep (Days 12–13)**
  * Enable Forge app sharing (`forge settings` / Developer Console) and generate the public installation link.
  * Test fresh installation end-to-end, verify zero missing scopes, and write Judge Setup Instructions (including the 2-step Admin toggle for external MCP).

## 4. What Antigravity Needs From Me (Single-Batch Onboarding)

> **Agent Instruction:** Ask me for the following items **once** at the start. Store all non-committed values in `.env.local` (and immediately verify `.env.local` is listed in `.gitignore`). Use `forge login` / Forge CLI auth for deployments—never ask me to paste my Atlassian API token repeatedly.

1. **Atlassian Dev Site URL:** e.g., `https://<your-site>.atlassian.net`
2. **Atlassian Account Email:** (for `forge login` and API testing)
3. **Atlassian API Token:** (generated from `id.atlassian.com/manage-profile/security/api-tokens` — store in `.env.local` as `ATLASSIAN_API_TOKEN` if needed for CLI/scripts)
4. **Target Test Jira Project Key & Confluence Space Key:** (e.g., `FIN` and `COMP`) so sample seed scripts and tests target the right workspace.
5. **Confirmation of `@forge/cli` Version:** Verify `forge --version` is `>= 13.3.0`.

### Required `.env.local` Template (Never Commit)
```bash
ATLASSIAN_SITE_URL=[https://your-site.atlassian.net](https://your-site.atlassian.net)
ATLASSIAN_EMAIL=your-email@example.com
ATLASSIAN_API_TOKEN=your-token-here
TEST_JIRA_PROJECT_KEY=
TEST_CONFLUENCE_SPACE_KEY=