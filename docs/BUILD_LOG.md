# DecisionTrace — Engineering Build Log & Decision Record

This log documents every major engineering decision, security verification, implementation milestone, audit remediation, and the exact short list of user-required deployment steps so you can review the full build history at a glance.

---

## 1. Environment, Security & Package Audit (Phase 1)

### Local Machine & Resource Policy
- **Host:** Windows 11, Intel Core i5 10th Gen, 8 GB RAM, 255 GB SSD.
- **Execution Policy:** Zero Docker containers, zero heavy background daemons, strictly sequential local builds/tests to keep RAM usage minimal.

### Zero-Compromise Dependency Policy
- Installed with `npm install --ignore-scripts` and **exact-pinned** versions (zero `^` or `~` ranges), verified against official npm publishers:
  - `@forge/cli@14.2.0` (`atlassianartifactteam`) — Chosen because `14.2.0 >= 13.3.0` (supports `rovo:mcp`) while `@forge/cli@15+/16+` require Node `^22.23.4` and this host runs Node `v22.18.0`.
  - `@forge/api@8.6.0` (`atlassianartifactteam`)
  - `@forge/kvs@2.1.4` (`atlassianartifactteam`) — Required because `@forge/api` v8 removed legacy `storage`.
  - `@forge/resolver@2.0.2` (`atlassianartifactteam`)
  - `@forge/react@12.6.1` (`atlassianartifactteam`)
  - `@forge/bridge@7.5.0` (`atlassianartifactteam`)
  - `react@18.3.1` (`fb` / `react-bot`)
  - `typescript@5.8.3` (`typescript-bot` / Microsoft)
  - `@types/react@18.3.20` & `@types/node@22.15.3` (`types` / Microsoft)
- **Zero third-party test or utility libraries:** Tests run on Node 22's built-in `node:test` + `node:assert/strict` (`--experimental-strip-types`).
- **`npm audit` Note:** Zero compromised packages. The only transitive advisories originate inside Atlassian's own `@atlaskit/adf-schema` / build tooling. **Do NOT run `npm audit fix --force`**—it downgrades `@forge/bridge` to `5.8.0` and breaks `requestTeamworkGraph`.
- **Secrets Hygiene:** All site URLs, emails, and API tokens live strictly in gitignored `.env.local` (verified `!! .env.local` via `git status --ignored`). Zero secrets, tokens, or personal site URLs appear in committed source or test files.

---

## 2. Key Forge Platform Findings Incorporated Into Architecture

1. **`@forge/kvs` Replaces Legacy Storage:** All persistence uses `@forge/kvs` (`get`, `set`, `delete`, `query().where('key', WhereConditions.beginsWith(...))`) with constant `KVS_PAGE_SIZE = 20` (Forge KVS max limit) for valid cursor pagination.
2. **Teamwork Graph Curated Queries & Live Schema:** Uses `api.asUser().requestTeamworkGraph(query, variables)` (never `asApp()`) with Atlassian's curated GraphQL queries (`echo`, `atlassianUserRecentlyViewed`, `atlassianUserInTeams`, `atlassianUserAssignedJiraWorkItems`, `confluencePageOwners`). Live schema fields verified: `ConfluencePage.webUrl`, `JiraWorkItem.{key,summary,webUrl}`, `AtlassianUser.{accountId,name}`. Includes transparent Confluence REST v2 fallback when TWG owner attribution is unavailable.
3. **Jira Trigger Payload Behavior:** `avi:jira:created:issue` and `avi:jira:updated:issue` omit `issue.fields.description`. Our trigger fetches full issue details via `api.asApp().requestJira(...)` and declares `filter.ignoreSelf: true` to prevent infinite loops.
4. **Manifest Constraints Caught via Local `@forge/manifest` `FullValidationProcessor`:**
   - Forge CLI `14.2.0` schema does not accept `app.rovo` yet (`app should NOT have additional property 'rovo'`), so `app.rovo` is omitted for `14.2.0` compatibility. *(Optional upgrade note: if you upgrade Node to `>= 22.23.4` and `@forge/cli@16.1.0` before Jan 5, 2027, you can add `app.rovo` with `tag: dectrace`, `description`, and `keywords`.)*
   - Shortened `check-decision-conflicts` action description to stay within Forge's **255-character** action description limit.
   - Renamed action function keys (`fn-register-decision`, `fn-check-conflicts`, `fn-request-exception`, `fn-list-decisions`) to stay within Forge's **23-character** function key limit.

---

## 3. Implementation Summary (Phases 1–4 Complete)

- **Core Types (`src/types/`):** Strictly typed `decision.ts`, `scan.ts`, `audit.ts`, `graph.ts`, `actions.ts`, `index.ts` (zero `any`).
- **Storage Layer (`src/storage/decisionStore.ts`):** `@forge/kvs` CRUD for Decisions, Scans, Exceptions, and dual-indexed reverse-chronological Audit Logs (`audit:` + `audit-issue:<key>:`), `crypto.randomUUID()`, strict KVS key/URL/length validation, `meta:registryVersion` scan cache invalidation, and `PENDING`-only exception transitions.
- **Deterministic Engine & Parsers (`src/services/`):**
  - `rfcParser.ts` — Confluence storage XHTML & Jira ADF parser with separated indicator/guardrail/topic allowlists, boundary regex matching, `<script>`/`<style>` stripping, numeric XML entity decoding, and explicit-field preservation.
  - `decisionEngine.ts` — 3-tier conflict engine (`FORBIDDEN_PATTERN`, `NEGATED_GUARDRAIL`, `MISSING_REQUIRED_GUARDRAIL`) with remediation-verb awareness, pre/post-negation detection, `recomputeScanStatus` distinguishing `EXCEPTION PENDING` vs `EXCEPTION APPROVED`, and Teamwork Graph provenance boosting.
  - `teamworkGraphService.ts`, `jiraService.ts`, `confluenceService.ts`, `scanOrchestrator.ts` — Validated REST v3/v2 + curated TWG GraphQL clients with bounded-concurrency batch project scans (stays comfortably under Forge's 25s invocation limit).
- **Triggers & Shared Rovo/MCP Actions (`src/triggers/`, `src/actions/`):**
  - Auto-scan trigger on issue created/updated.
  - 4 shared actions (`register-decision`, `check-decision-conflicts`, `request-decision-exception`, `list-active-decisions`) powering both `rovo:agent` and `rovo:mcp`, supporting combined `issueKey + specText` pre-PR checks, multi-domain filters, Confluence deduplication, `shouldBlockPr`, and `recommendedAction`.
- **Native UI Kit Frontends (`src/resolvers/`, `src/frontend/`):**
  - `issuePanel.tsx` — Controlled selects, `CONFLICT` / `EXCEPTION PENDING` / `EXCEPTION APPROVED` / `ALIGNED` badges, `<User>` owner chips, Teamwork Graph tags, `<HelperMessage>` validation, and dismissible status banners.
  - `projectPage.tsx` — 5-tab Governance Control Center (**Registry**, **Import Confluence RFC**, **Issue Drift Monitor**, **Exceptions & Audit Log**, **Pre-PR Drift Simulator & MCP**) + KPI strip and live Teamwork Graph Insights card.
- **Live Workspace Seeding (`scripts/seedDemoData.ts`):**
  - Executed `npm run seed` against your configured Atlassian dev site (`.env.local`):
    - **Confluence Space `SD` (`id=98327`):** Created RFC-001 (`425986` — PII/Analytics), RFC-002 (`426009` — HIPAA PHI), RFC-003 (`458754` — PCI-DSS Tokenization).
    - **Jira Project `GFG` (`id=10001`):** Created `GFG-1` (Conflict: Mixpanel PII), `GFG-2` (Conflict: PHI without AES-256 + Datadog logs), `GFG-3` (Aligned: Stripe Vault PCI-DSS).
- **Documentation:** Created [`README.md`](../README.md) and [`docs/JUDGE_SETUP_GUIDE.md`](./JUDGE_SETUP_GUIDE.md).

---

## 4. Senior Security, Platform & UX Audit Remediations (Pass 5)

Two independent subagent reviews (Security & Forge Platform Auditor + Product UX & Codegeist Judge Reviewer) were completed and all Critical, High, and top Medium/UX findings were remediated:
- Fixed KVS cursor pagination limit mismatch (`KVS_PAGE_SIZE = 20`) and added `meta:registryVersion` cache invalidation so stale scans recompute automatically when policies change.
- Fixed Teamwork Graph schema field names (`webUrl`, `AtlassianUser.name`, `JiraWorkItem.{key,summary,webUrl}`), added HTTP response checks, and extracted `cloudId` from `installContext`.
- Hardened input validation across resolvers, actions, and KVS keys (`https://`-only URL validation, max payload bounds, `PENDING`-only exception transitions, sanitized error messages).
- Upgraded `decisionEngine.ts` to eliminate false positives on remediation tickets (*"Remove Mixpanel SDK"*) and benign negation (*"no issues with AES-256"*), detect post-negations (*"AES-256 disabled"*), and separate `EXCEPTION PENDING` vs `EXCEPTION APPROVED`.
- Added the 5th **Pre-PR Drift Simulator & MCP** tab in `projectPage.tsx` so judges can test shift-left PR drift checks directly inside Jira as well as via external MCP clients.
- Ran `@forge/manifest` `FullValidationProcessor` locally and fixed action description length (<= 255 chars) and function key length (<= 23 chars).

---

## 5. Verification Results (Latest Run)

| Check | Command | Result |
|---|---|---|
| TypeScript Strict Check | `npm run typecheck` | **PASS** (0 errors, zero `any`) |
| Unit & E2E Test Suites | `npm test` | **PASS** (20/20 tests across 3 suites in ~314ms) |
| Forge Manifest Schema & Module Rules | `@forge/manifest` `FullValidationProcessor` | **PASS** (0 schema, module, key, scope, or trigger errors) |
| Handler Export Parity | Automated export check across all 7 handlers | **PASS** (7/7 exact matches with `manifest.yml`) |
| Security & Secrets Hygiene | Automated regex scan + `git status --ignored` | **PASS** (0 hardcoded secrets/URLs/emails; `.env.local` ignored) |

---

## 6. Action Items Requiring User Attention (Ready-to-Run Checklist)

### Why `forge register` Was Paused for You
Running `forge developer-spaces list --json` returned `[]` (no Atlassian Developer Space exists on your account yet). Forge CLI requires an interactive TTY prompt to create your first Developer Space, so `manifest.yml` retains the placeholder `app.id: ari:cloud:ecosystem::app/00000000-0000-4000-8000-000000000000` until you run Step 1 below.

### Exact Steps to Go Live (~3 Minutes)
Open PowerShell in `D:\DecisionTrace` and run:

- [ ] **Step 1 — Create Developer Space & Register App (interactive prompt):**
  ```powershell
  forge register "DecisionTrace"
  ```
  *(When prompted, create/select your Developer Space; Forge will automatically write your real `app.id` into `manifest.yml`.)*

- [ ] **Step 2 — Lint & Deploy to Development:**
  ```powershell
  forge lint
  forge deploy -e development
  ```

- [ ] **Step 3 — Install into Jira & Confluence (using your `.env.local` site):**
  ```powershell
  forge install -s <YOUR_SITE>.atlassian.net -p jira --confirm-scopes --non-interactive
  forge install -s <YOUR_SITE>.atlassian.net -p confluence --confirm-scopes --non-interactive
  ```

- [ ] **Step 4 — Enable External MCP in Atlassian Admin (for Claude Code / Cursor demo):**
  - Open **Atlassian Administration (`admin.atlassian.com`) → Apps → Sites → `<YOUR_SITE>.atlassian.net` → Connected apps → DecisionTrace** and enable **External MCP access**.
  - Endpoint URL: `https://mcp.atlassian.com/forge/<YOUR_APP_UUID>` (UUID from `manifest.yml` after Step 1).

- [ ] **Step 5 — Live Smoke Test & Public App Sharing (Before Submission):**
  - Open Jira project `GFG` → **DecisionTrace Registry** → **Import Confluence RFC** (`SD`) → register pages `425986`, `426009`, `458754` → scan `GFG-1`, `GFG-2`, `GFG-3` (verify `GFG-1` & `GFG-2` show **CONFLICT**, `GFG-3` shows **ALIGNED**).
  - Toggle **App Sharing** in Atlassian Developer Console (`https://developer.atlassian.com/console/myapps/`) to generate the public judge installation link for Devpost.
