# DecisionTrace

**DecisionTrace** is an Atlassian Forge architectural and compliance drift engine built for **Codegeist 2026 · Apps for Specialized Industries** (FinTech, HealthTech, and regulated SaaS teams). It converts approved Confluence RFC pages into deterministic guardrails, previews **what breaks across Jira issues and prior exceptions before activating a Confluence policy revision**, checks Jira issues and pre-PR draft text against active policies, routes escalation through **2-hop Atlassian Teamwork Graph accountability**, and exposes **Zero-Trust Read-Only Atlassian MCP tools** to external AI coding clients.

- **100% Runs on Atlassian Forge:** Backend, conditional KVS storage, Jira & Confluence native UI Kit, Rovo Agent, and MCP server all run natively on Forge (`nodejs22.x`) with **9 minimal scopes** and **zero `permissions.external`**.
- **Deterministic & Auditable:** All drift evaluation runs in strict TypeScript with exact quoted evidence and **zero Forge LLM calls**.

> **👩‍⚖️ Judges:** start with the **[Judge Setup & Demo Guide](docs/JUDGE_SETUP_GUIDE.md)** — install steps, a 5-minute fast path with expected results, copy-paste demo data, Rovo / MCP prompts, and troubleshooting. Privacy policy: [PRIVACY.md](PRIVACY.md).

---

## Architecture Overview

```mermaid
flowchart LR
    Conf["Confluence RFC Policies<br/>(REST v2 + Version Pinning)"] --> Parser["Negation-Safe RFC Parser<br/>(Grouped AND/OR Controls)"]
    Parser --> Impact["Bounded Policy-Change<br/>Impact Preview<br/>(Before Activation)"]
    Impact --> Workflow["Policy Workflow & Auth<br/>(Jira Admin + Preview)"]
    Workflow --> KVS[("Forge KVS Atomic Storage<br/>Compact Snapshots + Audit Trail")]

    Jira["Jira Issue Panel & Triggers<br/>(created / updated)"] --> Orch["Scan Orchestrator<br/>(User vs. App Isolation +<br/>Explicit Stale Freshness)"]
    Rovo["Rovo Agent<br/>(DecisionTrace Guardian)"] --> Orch
    MCP["Zero-Trust Read-Only MCP<br/>(Draft-Text Advisory Tools)"] --> Orch
    ConfByline["Confluence Content Byline<br/>(O(1) Indexed Fast Path +<br/>Live Revision Impact Preview)"]

    KVS --> Engine["3-Tier Deterministic Rule Engine<br/>(Forbidden / Negated / Grouped CNF)"]
    KVS --> ConfByline
    Orch --> Engine
    Impact --> ConfByline
    Engine --> TWG["2-Hop Teamwork Graph<br/>Page Owners + Contributors<br/>→ Related Atlassian Teams"]
    TWG --> UI["Jira UI Kit<br/>(Issue Panel + 5-Tab Registry)"]
    TWG --> ConfByline
```

### Core Layers

| Layer | File(s) | Responsibility |
| --- | --- | --- |
| **Forge Manifest** | [manifest.yml](manifest.yml) | Jira issue panel (`decision-trace-panel`), project page (`decision-registry-page`), Confluence content byline (`decision-trace-byline`), issue triggers, Rovo Agent (`decision-trace-agent`), read-only `rovo:mcp`, live `app.rovo` metadata (`tag: dectrace`), Jira-first compatibility, and 9 minimal scopes (zero `permissions.external`). |
| **RFC & ADF Parser** | [src/services/rfcParser.ts](src/services/rfcParser.ts) | Negation-safe parsing of Confluence XHTML storage format and Jira ADF into structured rules; supports grouped CNF `AND`/`OR` controls (`kms AND (eu-central-1 OR eu-west-1)`), filters placeholders (`None`, `N/A`), deduplicates freeform synonyms, and prevents prohibited terms from leaking into required guardrails. |
| **Policy-Change Impact Preview** | [src/services/policyImpactService.ts](src/services/policyImpactService.ts) | Evaluates bounded recent Jira issues in the current project *before* activating a new Confluence policy or revision, surfacing newly conflicting tickets and prior revision-bound exceptions that will be invalidated. |
| **Confluence Content Byline** | [src/services/confluenceBylineService.ts](src/services/confluenceBylineService.ts), [src/resolvers/confluenceBylineResolver.ts](src/resolvers/confluenceBylineResolver.ts), [src/frontend/confluenceByline.tsx](src/frontend/confluenceByline.tsx) | Native `confluence:contentBylineItem` (`decision-trace-byline`, resource `byline-ui-resource`, resolver `byline-resolver`, dynamic properties `byline-dyn-props`). Performs an O(1) indexed KVS point read (`findIndexedDecisionByConfluencePageId`) with zero HTTP calls on untracked pages and identical neutral output on `403`/`404`/`401` (zero existence oracle), then renders live `Active vN` / `Sync vN→vM` status, inline **Revision impact preview**, caller-visible Jira drift status, and 2-hop Teamwork Graph accountability inside Confluence. |
| **Rule Engine** | [src/services/decisionEngine.ts](src/services/decisionEngine.ts) | 3-tier conflict detection (`FORBIDDEN_PATTERN`, `NEGATED_GUARDRAIL`, `MISSING_REQUIRED_GUARDRAIL`) with grouped `AND`/`OR` control evaluation, remediation-verb awareness, contraction/negation bypass detection, ambiguous-term scoping, and revision-pinned exception coverage. |
| **2-Hop Teamwork Graph** | [src/services/teamworkGraphService.ts](src/services/teamworkGraphService.ts) | Named `api.asUser().requestTeamworkGraph(...)` queries traversing **Hop 1** (`confluencePageOwners` + `confluencePageContributors`) → **Hop 2** (`atlassianUserInTeams`), strictly isolated per Confluence page and resilient to partial Preview errors. |
| **Scan Orchestrator** | [src/services/scanOrchestrator.ts](src/services/scanOrchestrator.ts) | Separates app-authorized background trigger snapshots from user-authorized live checks; tracks explicit scan freshness (`CURRENT`, `STALE_POLICY`, `STALE_ISSUE`), enforces compact KVS snapshot bounds, and keeps live personal Teamwork Graph data out of shared KVS snapshots. |
| **Governance Authorization** | [src/services/governanceAuthorization.ts](src/services/governanceAuthorization.ts) | Enforces Jira identity, project visibility, Confluence page visibility (HTTP `401` / Confluence unavailability fails closed as **Check unavailable**, while per-page `403`/`404` restrictions exclude unreadable policies, surface **Partial policy coverage**, and return a non-green advisory `shouldBlockPr: true`), Jira administrator policy management, reviewer authorization, and requester-only withdrawal. |
| **Atomic Forge KVS** | [src/storage/decisionStore.ts](src/storage/decisionStore.ts) | Conditional `kvs.transact()` writes over the `governance-state` custom entity for policy indexes, starter-pack batch load/archive (`createDecisionsBatch`, `supersedeDecisionsBatch`), compact trigger snapshots (`totalFindingCount` / `findingsTruncated`), 14-day exception scopes, and dual-indexed reverse-chronological audit logs, plus `kvs.batchGet` scan hydration. |
| **Jira Native UI Kit** | [src/frontend/](src/frontend/) | Issue panel (`issuePanel.tsx`) and 5-tab project control center (`projectPage.tsx`: **Policies**, **Confluence import**, **Issue checks**, **Exceptions and audit**, **Pre-PR check**). |

---

## Key Capabilities

### 1. Bounded Policy-Change Impact Preview (*"What breaks when a compliance policy changes?"*)
Before a Jira administrator activates a new Confluence RFC or refreshes an existing policy to a newer published version (`v1 → v2`), the **Confluence import** preview modal runs a bounded read-only impact preview against recent project issues:
- Displays inline counters for **Evaluated issues**, **Newly need review**, **Prior exceptions invalidated**, and **Stay aligned** (plus **Still need review** / **Now aligned** when applicable).
- Flags revision-bound `APPROVED` or `PENDING` exceptions from the previous policy version with an explicit warning that prior exceptions will **not** carry over after activation and will require fresh review.
- Lists impacted Jira tickets with impact badges (**Exception invalidated**, **Newly needs review**, **Still needs review**, **Now aligned**) and concise drift reasons before any state is mutated.

### 2. Native Confluence Content Byline (Cross-Product Governance Inside Confluence)
Every Confluence RFC page gets live cross-product governance visibility via `confluence:contentBylineItem` (`decision-trace-byline`) with **zero extra scopes**:
- **O(1) Untracked Fast Path & Zero Existence Oracle:** `byline-dyn-props` performs a single indexed KVS point read (`findIndexedDecisionByConfluencePageId`). Untracked pages make **0 HTTP calls** and return the exact same neutral byline properties as `403`/`404` or `401` responses so restricted pages cannot be probed.
- **Live Status & Revision Drift Indicator:** Tracked RFC pages display **`DecisionTrace · Active vN`** in the Confluence page header, switching immediately to **`DecisionTrace · Sync vN→vM`** as soon as an author publishes a newer Confluence page revision past the active Jira policy version.
- **In-Confluence Governance Popup:** Clicking the byline opens a native UI Kit popup displaying:
  - Active guardrails (prohibited patterns and grouped CNF required controls),
  - Live **Revision impact preview** right inside Confluence when `vLive > vActive` (newly conflicting issues, invalidated prior exceptions, and `Too many required control groups` / `No enforceable controls found` warnings before switching to Jira),
  - Caller-authorized visible Jira drift status evaluated via `api.asUser().requestJira` bounded JQL (zero cross-project `asApp()` KVS leakage; degrades gracefully if Jira access is unavailable),
  - 2-hop Teamwork Graph accountability (page owners, contributors, and **Related teams** scoped strictly to that page),
  - An **`RFC structure detected`** onboarding hint linking to Jira on untracked pages with explicit structured RFC labels.

### 3. Deterministic 3-Tier Drift Detection & Grouped `AND`/`OR` Controls
- **Forbidden Patterns (`FORBIDDEN_PATTERN`):** Flags prohibited vendors or unsafe storage patterns (e.g. `external event collector`, `mixpanel`, `raw pan`, `public bucket`) while suppressing false positives on remediation tickets (*"Replaced Mixpanel with internal Snowplow"*) and out-of-scope ambiguous words (*"SVG path segment"*).
- **Explicit Guardrail Bypasses (`NEGATED_GUARDRAIL`):** Catches pre-negation, contractions, and post-negation bypasses (*"without AES-256"*, *"we won't use KMS"*, *"don't sign BAA"*, *"AES-256 disabled"*) while ignoring benign phrasing (*"no issues with AES-256"*).
- **Grouped `AND`/`OR` Control Evaluation (`MISSING_REQUIRED_GUARDRAIL`):** Evaluates Conjunctive Normal Form (CNF) control groups—such as `kms AND (eu-central-1 OR eu-west-1)`—alongside simple `ALL` and `ANY` (`Any one of: ...`) modes, backed by negation-safe RFC parsing.

| Verdict / Badge | Meaning |
| --- | --- |
| **Needs review** | At least one finding needs remediation or a governed exception. |
| **Exception pending** | A revision-pinned exception request is awaiting independent review. |
| **Exception approved** | All current findings are covered by a non-expired, independently approved exception for the exact issue content and policy revision. |
| **No drift found** | No configured drift signals were detected across active policies visible to the caller. |
| **No policies configured** | No active visible policies exist yet. |
| **Check unavailable** | A required Jira or Confluence read did not complete reliably (including HTTP `401` / Confluence unavailability, which fails closed). |
| **Stale · policy updated** / **Stale · issue edited** | Stored project scan predates an active policy change or Jira issue edit; a top warning banner offers one-click **Recheck stale issues** (refreshing visible issues in the current session). |
| **Superseded by policy update** | An existing `APPROVED` or `PENDING` exception is pinned to an older policy revision and no longer covers the tightened active rule. |
| **Partial policy coverage** | Warning shown when per-page `403`/`404` Confluence restrictions exclude one or more source pages; draft-text/MCP advisories also return a non-green recommendation (`shouldBlockPr: true`). |

### 4. 2-Hop Teamwork Graph Accountability
For every Confluence RFC cited in a finding or active in the registry, DecisionTrace resolves live accountability as the signed-in user:
1. **Hop 1 — Policy Contacts:** `confluencePageOwners` (`decisionTrace_pageOwners`) and `confluencePageContributors` (`decisionTrace_pageContributors`).
2. **Hop 2 — Related Atlassian Teams:** `atlassianUserInTeams` (`decisionTrace_userTeams`) maps those owners and contributors to their **Related teams** in Atlassian Teams.

Ownership, contributors, and **Related teams** badges stay strictly scoped to the exact Confluence page referenced by each finding and are never written into shared cross-user storage.

### 5. Revision-Pinned 14-Day Exceptions & Separation of Duties
- Every exception is pinned to the **exact Jira issue content fingerprint** and **exact active policy revision** and expires automatically after **14 days**.
- **Separation of Duties:** Requesters cannot approve or reject their own requests—an independent reviewer (policy reviewer or Jira administrator) must resolve them.
- **Requester Withdrawal:** Requesters can cancel a `PENDING` exception at any time via **Withdraw request**, atomically transitioning the scope to `WITHDRAWN`, appending an `EXCEPTION_WITHDRAWN` audit record, and restoring the issue to **Needs review**.
- Editing the Jira issue or activating a newer Confluence RFC version invalidates stale exceptions automatically and surfaces a **Superseded by policy update** badge on outdated approvals in both the Jira issue panel and **Exceptions and audit** tab.

### 6. Draft-Text Advisory Checks & Zero-Trust Read-Only Atlassian MCP (`rovo:mcp`)
Both the in-Jira **Pre-PR check** tab and external AI coding clients (Claude Code, Cursor, etc.) via Atlassian's Forge MCP gateway (`https://mcp.atlassian.com/forge/<APP_UUID>`) run **deterministic draft-text advisory checks** on pasted design specifications, ticket drafts, or proposed change summaries (not source-code AST or full git diff parsers), with **read-only advisory access only**:
- `check-decision-conflicts` — Evaluates a Jira issue, raw `specText` draft, or both against active policies visible to the authenticated user (failing closed on HTTP `401`/Confluence unavailability, and returning `coverageNote` with `shouldBlockPr: true` on per-page `403`/`404` partial coverage).
- `list-active-decisions` — Lists active organizational guardrails visible to the caller, filterable by domain(s) and severity(ies).

Mutating actions (`register-decision`, `request-decision-exception`) remain restricted to the in-product **DecisionTrace Guardian** Rovo Agent and authorized Jira UI flows.

---

## Minimal Permissions (9 Scopes — Unchanged)

Declared in [manifest.yml](manifest.yml) with **zero `permissions.external`** (**100% Runs on Atlassian**). Zero new scopes were added for 1-Click Starter Policies or the Confluence Content Byline:

| Scope | Purpose |
| --- | --- |
| `storage:app` | Atomic Forge KVS persistence (`governance-state`, policies, compact snapshots, exceptions, audit trail). |
| `read:jira-work` | Read Jira issue content, project metadata, and caller permissions (`BROWSE_PROJECTS`, `ADMINISTER`). |
| `write:jira-work` | Post governance exception & acknowledgement audit comments on Jira issues. |
| `read:jira-user` | Resolve the current Jira user identity for audit attribution and Separation of Duties. |
| `read:page:confluence` | Fetch published Confluence RFC pages, versions, and verify caller page visibility (HTTP `401`/unavailable fails closed; per-page `403`/`404` surfaces **Partial policy coverage**). |
| `read:space:confluence` | Resolve optional Confluence space keys when browsing RFC pages to import. |
| `read:graph:user:atlassian` | Resolve Atlassian user identity nodes in Teamwork Graph queries. |
| `read:graph:page:confluence` | Query `confluencePageOwners` and `confluencePageContributors` (Hop 1). |
| `read:graph:team:atlassian` | Query `atlassianUserInTeams` to resolve related Atlassian Teams (Hop 2). |

---

## Develop & Verify

Requires **Node.js `>= 22.23.4`** (verified on Node **`v24.24.0` LTS**) and **`@forge/cli@16.1.0`**.

```sh
npm ci --ignore-scripts
npm run typecheck   # 0 errors, zero `any`
npm test            # 113 / 113 tests passing across 16 suites
npm run lint        # forge lint: No issues found. (0 errors, 0 warnings)
```

- **1-Click Starter Policies & Clean Archive (Zero Extra Scopes):** On a fresh installation with `0` active policies, Jira administrators can click **Load starter policies** (`loadStarterPolicies` / `createDecisionsBatch`) in the **DecisionTrace Registry** banner to atomically load 3 specialized-industry starter guardrails (Data Privacy PII, HealthTech HIPAA PHI, and FinTech PCI-DSS with grouped CNF `tokenization AND (vault OR hsm) AND idempotency`). Starter policies carry `sourceTag: 'STARTER_PACK'` and display a **`Starter pack`** lozenge in the **Policies** table. When ready to switch to live Confluence RFC imports, Jira administrators can click **Archive starter policies** (`archiveStarterPolicies` / `supersedeDecisionsBatch`) in the **Policies** tab toolbar to atomically supersede all starter policies with `DECISION_SUPERSEDED` audit events while leaving Confluence-linked and manual policies untouched.
- **Rovo Metadata (`app.rovo`):** Configured live in [manifest.yml](manifest.yml) (`tag: dectrace`, description, keywords) ahead of Atlassian's January 5, 2027 enforcement date — `forge lint` passes with `No issues found.` (**0 errors, 0 warnings**).
- **Site placeholders:** Keep personal site credentials exclusively in gitignored `.env.local` (`https://<YOUR_SITE>.atlassian.net`); never commit tokens, emails, or account IDs.
- **Deployment:** Jira is the required primary app and Confluence is the optional companion app on the same site. See [docs/JUDGE_SETUP_GUIDE.md](docs/JUDGE_SETUP_GUIDE.md) for installation, the Policy Revision Impact Preview and Confluence Content Byline walkthroughs, demo scripts, Rovo prompts, and MCP configuration.
