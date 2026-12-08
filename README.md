# DecisionTrace

**DecisionTrace** is an Atlassian Forge architectural and compliance drift engine built for **Codegeist 2026 · Apps for Specialized Industries** (FinTech, HealthTech, and regulated SaaS teams). It converts approved Confluence RFC pages into deterministic guardrails, checks Jira issues and pre-PR specifications against active policies, routes escalation through **2-hop Atlassian Teamwork Graph accountability**, and exposes **Zero-Trust Read-Only Atlassian MCP tools** to external AI coding clients.

- **100% Runs on Atlassian Forge:** Backend, conditional KVS storage, Jira UI Kit, Rovo Agent, and MCP server all run natively on Forge (`nodejs22.x`).
- **Deterministic & Auditable:** All drift evaluation runs in strict TypeScript with exact quoted evidence and **zero Forge LLM calls**.

---

## Architecture Overview

```mermaid
flowchart LR
    Conf["Confluence RFC Policies<br/>(REST v2 + Version Pinning)"] --> Parser["Deterministic RFC Parser<br/>(src/services/rfcParser.ts)"]
    Parser --> Workflow["Policy Workflow & Auth<br/>(Jira Admin + Preview)"]
    Workflow --> KVS[("Forge KVS Atomic Storage<br/>governance-state CAS + Audit Trail")]

    Jira["Jira Issue Panel & Triggers<br/>(created / updated)"] --> Orch["Scan Orchestrator<br/>(User vs. App Isolation)"]
    Rovo["Rovo Agent<br/>(DecisionTrace Guardian)"] --> Orch
    MCP["Zero-Trust Read-Only MCP<br/>(check-decision-conflicts,<br/>list-active-decisions)"] --> Orch

    KVS --> Engine["3-Tier Deterministic Rule Engine<br/>(Forbidden / Negated / Missing)"]
    Orch --> Engine
    Engine --> TWG["2-Hop Teamwork Graph<br/>Page Owners + Contributors<br/>→ Owning Atlassian Teams"]
    TWG --> UI["Jira UI Kit<br/>(Issue Panel + 5-Tab Registry)"]
```

### Core Layers

| Layer | File(s) | Responsibility |
| --- | --- | --- |
| **Forge Manifest** | [manifest.yml](manifest.yml) | Jira issue panel (`decision-trace-panel`), project page (`decision-registry-page`), issue triggers, Rovo Agent (`decision-trace-agent`), read-only `rovo:mcp`, Jira-first compatibility, and 9 minimal scopes. |
| **RFC & ADF Parser** | [src/services/rfcParser.ts](src/services/rfcParser.ts) | Parses Confluence XHTML storage format and Jira ADF into structured rules; filters placeholders (`None`, `N/A`), deduplicates freeform synonyms, and infers `ANY` vs. `ALL` required control mode. |
| **Rule Engine** | [src/services/decisionEngine.ts](src/services/decisionEngine.ts) | 3-tier conflict detection (`FORBIDDEN_PATTERN`, `NEGATED_GUARDRAIL`, `MISSING_REQUIRED_GUARDRAIL`) with remediation-verb awareness, contraction/negation bypass detection, ambiguous-term scoping, and revision-pinned exception coverage. |
| **2-Hop Teamwork Graph** | [src/services/teamworkGraphService.ts](src/services/teamworkGraphService.ts) | Named `api.asUser().requestTeamworkGraph(...)` queries traversing **Hop 1** (`confluencePageOwners` + `confluencePageContributors`) → **Hop 2** (`atlassianUserInTeams`), strictly isolated per Confluence page and resilient to partial Preview errors. |
| **Scan Orchestrator** | [src/services/scanOrchestrator.ts](src/services/scanOrchestrator.ts) | Separates app-authorized background trigger snapshots from user-authorized live checks; keeps live personal Teamwork Graph data out of shared KVS snapshots. |
| **Governance Authorization** | [src/services/governanceAuthorization.ts](src/services/governanceAuthorization.ts) | Enforces Jira identity, project visibility, Confluence page visibility, Jira administrator policy management, reviewer authorization, and requester-only withdrawal. |
| **Atomic Forge KVS** | [src/storage/decisionStore.ts](src/storage/decisionStore.ts) | Conditional `kvs.transact()` writes over the `governance-state` custom entity for policy indexes, trigger snapshots, 14-day exception scopes, and dual-indexed reverse-chronological audit logs, plus `kvs.batchGet` scan hydration. |
| **Jira Native UI Kit** | [src/frontend/](src/frontend/) | Issue panel (`issuePanel.tsx`) and 5-tab project control center (`projectPage.tsx`: **Policies**, **Confluence import**, **Issue checks**, **Exceptions and audit**, **Pre-PR check**). |

---

## Key Capabilities

### 1. Deterministic 3-Tier Drift Detection
- **Forbidden Patterns (`FORBIDDEN_PATTERN`):** Flags prohibited vendors or unsafe storage patterns (e.g. `external event collector`, `mixpanel`, `raw pan`, `public bucket`) while suppressing false positives on remediation tickets (*"Replaced Mixpanel with internal Snowplow"*) and out-of-scope ambiguous words (*"SVG path segment"*).
- **Explicit Guardrail Bypasses (`NEGATED_GUARDRAIL`):** Catches pre-negation, contractions, and post-negation bypasses (*"without AES-256"*, *"we won't use KMS"*, *"don't sign BAA"*, *"AES-256 disabled"*) while ignoring benign phrasing (*"no issues with AES-256"*).
- **Missing Required Controls (`MISSING_REQUIRED_GUARDRAIL`):** Supports both `ALL` (every control required by default) and `ANY` (`Required Control Mode: ANY` or freeform `"or"` alternatives like `eu-central-1 or eu-west-1`).

| Verdict | Meaning |
| --- | --- |
| **Needs review** | At least one finding needs remediation or a governed exception. |
| **Exception pending** | A revision-pinned exception request is awaiting independent review. |
| **Exception approved** | All current findings are covered by a non-expired, independently approved exception for the exact issue content and policy revision. |
| **No drift found** | No configured drift signals were detected across active policies visible to the caller. |
| **No policies configured** | No active visible policies exist yet. |
| **Check unavailable** | A required Jira or Confluence read did not complete reliably. |

### 2. 2-Hop Teamwork Graph Accountability
For every Confluence RFC cited in a finding or active in the registry, DecisionTrace resolves live accountability as the signed-in user:
1. **Hop 1 — Policy Contacts:** `confluencePageOwners` (`decisionTrace_pageOwners`) and `confluencePageContributors` (`decisionTrace_pageContributors`).
2. **Hop 2 — Owning Escalation Teams:** `atlassianUserInTeams` (`decisionTrace_userTeams`) maps those owners and contributors to their owning **Atlassian Teams**.

Ownership, contributors, and team badges stay strictly scoped to the exact Confluence page referenced by each finding and are never written into shared cross-user storage.

### 3. Revision-Pinned 14-Day Exceptions & Separation of Duties
- Every exception is pinned to the **exact Jira issue content fingerprint** and **exact active policy revision** and expires automatically after **14 days**.
- **Separation of Duties:** Requesters cannot approve or reject their own requests—an independent reviewer (policy reviewer or Jira administrator) must resolve them.
- **Requester Withdrawal:** Requesters can cancel a `PENDING` exception at any time via **Withdraw request**, atomically transitioning the scope to `WITHDRAWN`, appending an `EXCEPTION_WITHDRAWN` audit record, and restoring the issue to **Needs review**.
- Editing the Jira issue or activating a newer Confluence RFC version invalidates stale exceptions automatically.

### 4. Zero-Trust Read-Only Atlassian MCP (`rovo:mcp`)
External AI coding clients (Claude Code, Cursor, etc.) connect via Atlassian's Forge MCP gateway (`https://mcp.atlassian.com/forge/<APP_UUID>`) and receive **read-only advisory access only**:
- `check-decision-conflicts` — Evaluates a Jira issue, raw `specText` / git diff, or both against policies visible to the authenticated user.
- `list-active-decisions` — Lists active organizational guardrails visible to the caller, filterable by domain(s) and severity(ies).

Mutating actions (`register-decision`, `request-decision-exception`) remain restricted to the in-product **DecisionTrace Guardian** Rovo Agent and authorized Jira UI flows.

---

## Minimal Permissions (9 Scopes)

Declared in [manifest.yml](manifest.yml):

| Scope | Purpose |
| --- | --- |
| `storage:app` | Atomic Forge KVS persistence (`governance-state`, policies, snapshots, exceptions, audit trail). |
| `read:jira-work` | Read Jira issue content, project metadata, and caller permissions (`BROWSE_PROJECTS`, `ADMINISTER`). |
| `write:jira-work` | Post governance exception & acknowledgement audit comments on Jira issues. |
| `read:jira-user` | Resolve the current Jira user identity for audit attribution and Separation of Duties. |
| `read:page:confluence` | Fetch published Confluence RFC pages, versions, and verify caller page visibility. |
| `read:space:confluence` | Resolve optional Confluence space keys when browsing RFC pages to import. |
| `read:graph:user:atlassian` | Resolve Atlassian user identity nodes in Teamwork Graph queries. |
| `read:graph:page:confluence` | Query `confluencePageOwners` and `confluencePageContributors` (Hop 1). |
| `read:graph:team:atlassian` | Query `atlassianUserInTeams` to resolve owning governance teams (Hop 2). |

---

## Develop & Verify

Requires **Node.js `>= 22.18.0`** (LTS) and the **Forge CLI**.

```sh
npm ci --ignore-scripts
npm run typecheck
npm test
npm run lint
```

- **Site placeholders:** Keep personal site credentials exclusively in gitignored `.env.local` (`https://<YOUR_SITE>.atlassian.net`); never commit tokens, emails, or account IDs.
- **Deployment:** Jira is the required primary app and Confluence is the optional companion app on the same site. See [docs/JUDGE_SETUP_GUIDE.md](docs/JUDGE_SETUP_GUIDE.md) for installation, demo scripts, Rovo prompts, and MCP configuration, and [docs/BUILD_LOG.md](docs/BUILD_LOG.md) for the full engineering and audit log.
