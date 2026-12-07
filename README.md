# DecisionTrace — Architectural & Compliance Decision Drift Engine

**DecisionTrace** is a 100% native **Atlassian Forge** governance platform built for regulated industries (**FinTech**, **HealthTech**, and **Critical Infrastructure**). It turns static Confluence Architecture Decision Records (ADRs / RFCs) into living, real-time compliance guardrails across **Jira**, **Rovo Chat**, **Atlassian Teamwork Graph**, and external AI coding agents (**Claude Code**, **Cursor**, **VS Code**) via **Atlassian MCP (`rovo:mcp`)**.

Built for **Codegeist 2026** targeting:
- **Main Category:** Apps for Specialized Industries
- **Stackable Bonus Categories:** Best Agents (`rovo:agent`), Best App with Atlassian MCP (`rovo:mcp`), and Best Apps with Teamwork Graph Integration (`requestTeamworkGraph`)

---

## Why DecisionTrace?

In regulated enterprises (HIPAA, PCI-DSS, SOC 2, GDPR), senior architects write binding compliance RFCs in Confluence (e.g., *"No raw PII in third-party analytics"*, *"Patient PHI must use AES-256 + signed BAA"*, *"Cardholder PAN must use Stripe Vault tokenization"*). Weeks later, engineers or AI coding assistants draft Jira tickets and pull requests that silently drift from those decisions—turning compliance into an expensive post-incident audit exercise.

**DecisionTrace closes the loop automatically:**
1. **Extract once from Confluence RFCs** (or define rules directly) into versioned `DecisionRecord` guardrails stored in Forge KVS (`@forge/kvs`).
2. **Detect drift automatically** on Jira issue creation/update (`avi:jira:created:issue`, `avi:jira:updated:issue`) and on-demand in Jira UI Kit panels, Rovo Chat, or IDE coding agents before a PR is opened.
3. **Attribute ownership via Teamwork Graph** (`api.asUser().requestTeamworkGraph(...)`) using Atlassian's curated GraphQL queries to surface policy owners, related RFC pages, and user teams—boosting confidence and routing exceptions to the right reviewer.
4. **Enforce auditable exception workflows** with `PENDING` -> `APPROVED`/`REJECTED` governance states, Jira audit comments, and reverse-chronological immutable audit logs.
5. **Run at \$0 LLM inference cost** using a deterministic, explainable 3-tier conflict engine inside Forge (zero external servers, zero third-party databases, zero data exfiltration).

---

## Architecture

```mermaid
flowchart LR
  subgraph Surfaces["User & Agent Surfaces"]
    JP["Jira Issue Panel\n(UI Kit)"]
    PP["Jira Project Page\n(5-Tab Registry + Pre-PR Simulator)"]
    RC["Rovo Chat\n(DecisionTrace Guardian)"]
    IDE["Claude Code / Cursor\n(External MCP Client)"]
  end

  subgraph Forge["Atlassian Forge App (nodejs22.x — 100% Hosted on Atlassian)"]
    TR["Jira Triggers\n(created / updated)"]
    RS["Forge Resolvers\n(issuePanel / projectPage)"]
    AC["4 Shared Actions\n(register, check, exception, list)"]
    OR["Scan Orchestrator +\nDeterministic 3-Tier Engine +\nRFC / ADF Parser"]
    KV[("@forge/kvs\nDecisions, Scans,\nExceptions, Audit Log")]
  end

  subgraph Platform["Atlassian Cloud APIs"]
    JAPI["Jira REST API v3"]
    CAPI["Confluence REST API v2"]
    TWG["Teamwork Graph\n(Curated GraphQL API)"]
  end

  JP --> RS
  PP --> RS
  RC --> AC
  IDE -->|"rovo:mcp\nhttps://mcp.atlassian.com/forge/<APP_UUID>"| AC
  TR --> OR
  RS --> OR
  AC --> OR
  OR --> KV
  OR --> JAPI
  OR --> CAPI
  OR -->|"asUser().requestTeamworkGraph()"| TWG
```

### 3-Tier Deterministic Conflict Engine (`src/services/decisionEngine.ts`)
Every Jira issue or pre-PR feature spec is evaluated deterministically against all `ACTIVE` decisions:
- **Tier 1 — `FORBIDDEN_PATTERN` (Critical Drift):** Matches explicit disallowed vendors, storage patterns, or insecure mechanisms (e.g., `mixpanel`, `datadog`, `plaintext`, `md5`) using word-boundary matching—while recognizing remediation intent (e.g., *"Remove Mixpanel SDK and migrate to internal Snowplow"* is **not** falsely flagged).
- **Tier 2 — `NEGATED_GUARDRAIL` (Direct Bypass):** Detects both pre-negation (*"skip AES-256"*, *"without BAA"*) and post-negation (*"AES-256 disabled"*, *"BAA not signed"*) of mandatory controls, while avoiding false positives on benign phrasing (*"no issues with AES-256"*).
- **Tier 3 — `MISSING_REQUIRED_GUARDRAIL` (Coverage Gap):** Flags regulated-scope work (matched via topic keywords) that mentions zero required guardrails from the governing RFC.
- **Exception State Machine:** Distinguishes `CONFLICT`, `EXCEPTION PENDING`, `EXCEPTION APPROVED`, and `ALIGNED` (`recomputeScanStatus`). Rejected exceptions immediately revert the issue to `CONFLICT`.

---

## Forge Modules & Minimal Scopes (`manifest.yml`)

| Module Type | Key | Purpose |
|---|---|---|
| `jira:issuePanel` | `decision-trace-panel` | Inline compliance status (`ALIGNED`, `CONFLICT`, `EXCEPTION PENDING/APPROVED`), matched RFC links, Teamwork Graph tags, policy owner `<User>` chips, and 1-click Exception Request form |
| `jira:projectPage` | `decision-registry-page` | 5-tab Governance Control Center: **Registry**, **Confluence Import**, **Issue Drift Monitor**, **Exceptions & Audit Log**, and **Pre-PR Drift Simulator & MCP** + Teamwork Graph Insights card |
| `trigger` | `issue-drift-trigger` | Auto-scans created & updated Jira issues (`filter.ignoreSelf: true`) using `asApp()` |
| `rovo:agent` | `decision-trace-agent` | **DecisionTrace Guardian** Rovo Agent with grounded system prompt & 4 conversation starters |
| `rovo:mcp` | `decision-trace-mcp` | Exposes the 4 governance actions directly to external MCP clients (Claude Code, Cursor, VS Code) |
| `action` (shared) | `register-decision`, `check-decision-conflicts`, `request-decision-exception`, `list-active-decisions` | Single source of truth powering both Rovo Chat and Atlassian MCP |

**Least-Privilege Scopes (10 total):**
`storage:app`, `read:jira-work`, `write:jira-work`, `read:jira-user`, `read:page:confluence`, `read:space:confluence`, `read:graph:user:atlassian`, `read:graph:team:atlassian`, `read:graph:issue:jira`, `read:graph:page:confluence`.

---

## Project Structure

```text
DecisionTrace/
├── manifest.yml                          # Forge modules, Rovo Agent, Rovo MCP, triggers & scopes
├── package.json                          # Exact-pinned official Forge & TypeScript dependencies
├── tsconfig.json                         # Strict TypeScript (zero `any`, strictNullChecks)
├── docs/
│   ├── 01_HACKATHON_REQUIREMENTS.md      # Codegeist 2026 rules & prize alignment
│   ├── 02_DECISIONTRACE_PLAN.md          # Engineering plan & architecture decisions
│   ├── BUILD_LOG.md                      # Chronological build log, security audits & setup checklist
│   └── JUDGE_SETUP_GUIDE.md              # Judge evaluation guide, MCP setup & 4-min demo script
├── scripts/
│   └── seedDemoData.ts                   # Idempotent FinTech/HealthTech RFC + Jira ticket seeder
├── src/
│   ├── types/                            # Domain models (decision, scan, audit, graph, actions)
│   ├── storage/
│   │   └── decisionStore.ts              # @forge/kvs CRUD, validation, cursor pagination, cache versioning
│   ├── services/
│   │   ├── rfcParser.ts                  # Confluence XHTML & Jira ADF deterministic parser
│   │   ├── decisionEngine.ts             # 3-tier conflict engine & exception state machine
│   │   ├── teamworkGraphService.ts       # Curated Teamwork Graph GraphQL queries + REST fallback
│   │   ├── jiraService.ts                # Validated Jira REST v3 client
│   │   ├── confluenceService.ts          # Validated Confluence REST v2 client
│   │   └── scanOrchestrator.ts           # Single-issue + bounded-concurrency project batch scans
│   ├── triggers/
│   │   └── issueDriftTrigger.ts          # Jira created/updated auto-evaluator
│   ├── actions/                          # 4 shared Rovo Agent + Rovo MCP handlers
│   ├── resolvers/                        # UI Kit resolvers (issuePanel & projectPage)
│   └── frontend/                         # Native Forge UI Kit (@forge/react) views
└── tests/
    ├── decisionEngine.test.ts            # 12 unit tests (3 tiers, negation, remediation, TWG, exceptions)
    ├── rfcParser.test.ts                 # 5 unit tests (XHTML, ADF, entity decoding, inference)
    └── e2eScenario.test.ts               # 3 full FinTech/HealthTech end-to-end scenario tests
```

---

## Quick Start (Local Verification & Deployment)

### Prerequisites
- Node.js `>= 22.18.0`
- Atlassian Forge CLI (`npm install -g @forge/cli@14.2.0` on Node 22.18.x, or `@forge/cli@latest` on Node `>= 22.23.4`)
- An Atlassian Cloud Developer Site with Jira & Confluence enabled

### 1. Install Dependencies Safely
```bash
npm install --ignore-scripts
```

### 2. Run Typecheck & Unit/E2E Tests
Uses Node 22's built-in `node:test` runner (zero third-party test frameworks):
```bash
npm run typecheck
npm test
```

### 3. Register, Deploy & Install on Your Atlassian Site
```bash
forge login
forge register "DecisionTrace"
forge deploy -e development
forge install -s <YOUR_SITE>.atlassian.net -p jira --confirm-scopes --non-interactive
forge install -s <YOUR_SITE>.atlassian.net -p confluence --confirm-scopes --non-interactive
```

### 4. Seed Sample FinTech & HealthTech RFCs + Jira Tickets (Optional)
Create a local `.env.local` (gitignored) with:
```dotenv
ATLASSIAN_SITE_URL=https://<YOUR_SITE>.atlassian.net
ATLASSIAN_EMAIL=<YOUR_ATLASSIAN_EMAIL>
ATLASSIAN_API_TOKEN=<YOUR_API_TOKEN>
TEST_JIRA_PROJECT_KEY=<YOUR_PROJECT_KEY>
TEST_CONFLUENCE_SPACE_KEY=<YOUR_SPACE_KEY>
```
Then run:
```bash
npm run seed
```
This creates 3 Confluence Decision RFCs (PII Analytics, HIPAA PHI, PCI-DSS Tokenization) and 3 Jira issues (2 intentionally conflicting, 1 cleanly aligned).

### 5. Connect External MCP Clients (Claude Code / Cursor)
See [`docs/JUDGE_SETUP_GUIDE.md`](./docs/JUDGE_SETUP_GUIDE.md) for the 2-step Atlassian Admin toggle and MCP client configuration pointing to `https://mcp.atlassian.com/forge/<APP_UUID>`.

---

## Security & Privacy Guarantees
- **100% Runs on Atlassian:** Zero external servers, zero egress endpoints, zero third-party LLM calls (`$0` AI cost).
- **Exact-Pinned Dependencies:** Every package in `package.json` is exact-pinned and publisher-verified.
- **Strict Input Validation:** KVS key injection protection, `https://`-only URL validation, payload size bounds, and sanitized action error responses.
- **Zero Secrets in Source:** All credentials live strictly in gitignored `.env.local`; Forge runtime uses scoped Atlassian OAuth tokens (`asUser()` / `asApp()`).
