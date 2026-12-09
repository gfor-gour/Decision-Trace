# DecisionTrace — Engineering Build Log & Decision Record

This log documents every major engineering decision, security verification, implementation milestone, audit remediation, and the exact short list of user-required deployment steps so you can review the full build history at a glance.

## Hackathon hardening pass

- Scan outcomes now distinguish absent policies, unavailable checks, findings that need review, applicable exceptions, and a check with no drift signals. A single policy can return several findings with exact evidence. A Confluence policy can require every term or accept any one of its listed controls.
- Portal reads verify Jira project and issue visibility and the caller's access to source pages. Policy administration and exception review are checked in the backend. Exceptions expire after 14 days and apply to the evaluated issue content and policy revision.
- Policy and exception changes use conditional Forge transactions with their audit events. The active policy index and current exception lookups use point reads. Trigger snapshots carry the policy registry version and Jira revision, and temporary errors request a Forge retry.
- Confluence import previews the parsed controls, shows the source version, and supports activation of a new version. Teamwork Graph resolves ownership for pages cited by the actual findings. Shared scans store no personal Graph data.
- The manifest declares Jira as primary and Confluence as optional. External MCP exposes read-only policy listing and advisory checks. The Rovo agent also supports authorized registration and exception requests.

| Check | Result |
| --- | --- |
| `npm run typecheck` | Passed |
| `npm test` | 32 passed, including the judge scenario, exact Graph ownership attribution, and simulated concurrent governance writes |
| `npm run lint` | Passed with zero errors and the upcoming Rovo metadata warning |
| Forge 16.1.0 local validator and bundler on Node 22.23.4 | Manifest passed. Seven backend functions and both Jira UI Kit resources bundled. |
| `git diff --check` | Passed |
| `npm audit --omit=dev` | Two moderate and eight high advisories in inherited dependency trees. The prescribed Forge UI dependency downgrades are outside this change. |

The existing development app was registered and deployed before this pass. Its separate Jira and Confluence installations were confirmed with a read-only CLI listing. The updated working tree has no cloud deployment yet. Plan the [compatibility migration](https://developer.atlassian.com/platform/forge/migrating-a-forge-app-to-support-multiple-atlassian-apps/) before touching the legacy standalone Confluence installation. Then follow the [judge setup guide](JUDGE_SETUP_GUIDE.md) for live verification and distribution.

Forge has announced that enforcement of `app.rovo` metadata begins January 5, 2027. The released manifest validator bundled with CLI 16.1.0 still rejects the field as unknown. The submitted manifest currently uses the schema accepted by the released tooling. Recheck support before the judging period and add the metadata once the release accepts it. [Atlassian changelog](https://developer.atlassian.com/changelog/?rl_entry=dab417a114a8) *(Superseded by Section 10: upgraded to Node v24.24.0 + @forge/cli@16.1.0 with live app.rovo passing `forge lint` with 0 errors and 0 warnings.)*

---

## Previous release history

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
   - Forge CLI `14.2.0` schema does not accept `app.rovo` yet (`app should NOT have additional property 'rovo'`), so `app.rovo` is omitted for `14.2.0` compatibility. *(Optional upgrade note: if you upgrade Node to `>= 22.23.4` and `@forge/cli@16.1.0` before Jan 5, 2027, you can add `app.rovo` with `tag: dectrace`, `description`, and `keywords`.)* *(Superseded by Section 10: upgraded to Node v24.24.0 + @forge/cli@16.1.0 with live app.rovo passing `forge lint` with 0 errors and 0 warnings.)*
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
  - Executed `npm run seed` against the configured Atlassian dev site (`.env.local`):
    - **Confluence Space (`<SPACE_KEY>`):** Created RFC-001 (PII/Analytics), RFC-002 (HIPAA PHI), and RFC-003 (PCI-DSS Tokenization).
    - **Jira Project (`<PROJECT_KEY>`):** Created 3 demo issues — 2 conflicting (Mixpanel PII; PHI without AES-256 + Datadog logs) and 1 aligned (Stripe Vault PCI-DSS).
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

## 5. Verification Results for the Previous Release

| Check | Command | Result |
|---|---|---|
| TypeScript Strict Check | `npm run typecheck` | **PASS** (0 errors, zero `any`) |
| Unit & E2E Test Suites | `npm test` | **PASS** (20/20 tests across 3 suites) |
| Forge Manifest Lint | `forge lint` | **PASS** (0 errors; 1 non-blocking `app.rovo` future-deprecation warning before Jan 5, 2027) |
| Forge Build & Deploy (`development`) | `forge deploy -e development --non-interactive` | **PASS** — Deployed v2.0.0 (**Eligible for Runs on Atlassian**) |
| Forge Installation (Jira + Confluence) | `forge install` (`jira` & `confluence`) | **PASS** — Installed with all 10 scopes |
| Handler Export Parity & Secrets Hygiene | Automated scan + `git status --ignored` | **PASS** (7/7 handlers match; `.env.local` ignored) |

### Bundler Fix Applied During First Deploy
- Forge CLI's internal `ts-loader` reads root `tsconfig.json` and failed on the first deploy because `noEmit: true` prevented emitting compiled JS.
- **Fix:** Removed `noEmit` and `allowImportingTsExtensions` from root `tsconfig.json` (scoped to `src/`), added `tsconfig.typecheck.json` extending it for `src/`, `tests/`, and `scripts/`, and pointed `npm run typecheck` to `tsc -p tsconfig.typecheck.json --noEmit`.

---

## 6. Original Deployment Checklist

- [x] **Step 1 — Developer Space & App Registration:** Completed (registered in Atlassian Developer Space, `app.id` written to `manifest.yml`).
- [x] **Step 2 — Lint & Deploy to Development:** Completed (`Runs on Atlassian` eligible).
- [x] **Step 3 — Install into Jira & Confluence:** Completed on your dev site.
- [ ] **Step 4 — Enable External MCP in Atlassian Admin (for Claude Code / Cursor demo):**
  - Open **Atlassian Administration (`admin.atlassian.com`) → Apps → Sites → `<YOUR_SITE>.atlassian.net` → Connected apps → DecisionTrace** and enable **External MCP access**.
  - Endpoint URL: `https://mcp.atlassian.com/forge/<APP_UUID>` (where `<APP_UUID>` is the UUID at the bottom of `manifest.yml` after `ari:cloud:ecosystem::app/`).
- [ ] **Step 5 — Live Smoke Test in Jira & Rovo:**
  - Open Jira project `<PROJECT_KEY>` → **DecisionTrace Registry** → **Confluence import** (`<SPACE_KEY>`) → activate seeded RFC-001, RFC-002, and RFC-003 pages → scan the seeded demo issues (verify the 2 conflicting issues show **Needs review** and the 1 compliant issue shows **No drift found**).
- [ ] **Step 6 — Deploy Production & Enable Public App Sharing (Before Devpost Submission):**
  - Run `forge deploy -e production` and toggle **App Sharing** in Atlassian Developer Console (`https://developer.atlassian.com/console/myapps/`) to generate the public judge installation link required for Codegeist 2026.

---

## 7. Phase 5 — Multi-Agent Technical Review & Championship Polish

Following an independent 3-reviewer audit (Forge Platform & Storage Reliability, Rule Engine & NLP Accuracy, and Product UX / Judge Experience), all high-priority findings were remediated and verified across the codebase:

### Key Fixes & Architectural Upgrades
1. **Atomic KVS Storage & Batch Reads (`src/storage/decisionStore.ts`):**
   - Fixed empty-registry `saveScanResult` transactions to initialize `governance-state` (`registry`) via conditional `.set(..., notExists())` instead of `.check(..., notExists())`, preventing first-scan failures before any policy is activated.
   - Added atomic requester-only `withdrawException` CAS (`PENDING → WITHDRAWN`) with dual-indexed `EXCEPTION_WITHDRAWN` audit writes so solo judges and engineers can cancel pending requests immediately while preserving strict Separation of Duties.
   - Added `listScanResultsForIssues` using chunked `kvs.batchGet` (25 keys/chunk) for fast project dashboard hydration.
2. **2-Hop Teamwork Graph Accountability (`src/services/teamworkGraphService.ts`, `manifest.yml`):**
   - Upgraded Teamwork Graph enrichment to traverse **Hop 1** (`confluencePageOwners` + `confluencePageContributors`) → **Hop 2** (`atlassianUserInTeams`) using named GraphQL operations (`decisionTrace_pageOwners`, `decisionTrace_pageContributors`, `decisionTrace_userTeams`) under 9 minimal scopes.
   - Hardened Preview GraphQL parsing so partial responses with `node: null` and non-empty `errors` still surface valid owners/teams cleanly, with `source: 'TEAMWORK_GRAPH'` and strict per-page isolation across findings.
3. **Rule Engine & RFC Parser Precision (`src/services/decisionEngine.ts`, `src/services/rfcParser.ts`, `src/services/policyWorkflow.ts`):**
   - Added contraction & negative-verb bypass detection (`"won't use AES-256"`, `"will not enable KMS"`, `"don't sign BAA"`), past-tense remediation suppression (`"Replaced Mixpanel with internal Snowplow"`), out-of-scope ambiguous generic term gating (`segment`, `plaintext`), `ANY`-mode bypass enforcement when `!touchesScope`, multi-finding `reason` aggregation, and immediate `WITHDRAWN` exception invalidation.
   - Added placeholder filtering (`None`, `N/A`, `TBD`), freeform near-synonym deduplication (`aes-256-gcm` vs `aes-256`, `encrypted at rest` vs `encryption`, `immutable audit` vs `audit log`), freeform `"or"` → `requiredControlMode: 'ANY'` inference, and explicit empty `keywords` clearing in `applyPolicyFields`.
4. **Automated Test Suite, Demo Seed & Championship Docs:**
   - Expanded Node 22 native test coverage across 6 suites (`tests/decisionEngine.test.ts`, `tests/rfcParser.test.ts`, `tests/judgeWorkflow.test.ts`, `tests/governanceStore.test.ts`, `tests/e2eScenario.test.ts`, and new `tests/workflowsAndActions.test.ts`) to **53 deterministic tests**.
   - Aligned `scripts/seedDemoData.ts` RFC-001 (`external event collector`, `mixpanel`, `pseudonymization`, `kms`) while preserving RFC-002 (HealthTech HIPAA PHI) and RFC-003 (FinTech PCI-DSS Stripe Vault).
   - Updated `README.md` and `docs/JUDGE_SETUP_GUIDE.md` with exact UI labels, solo-judge Separation of Duties / **Withdraw request** flow, 2-hop Teamwork Graph verification callout, Rovo Chat prompts, and Zero-Trust Read-Only MCP (`rovo:mcp`) setup.

---

## 8. Phase 2 — Policy-Change Impact Preview, Freshness Visibility & Accuracy Polish

### Differentiator & Governance UX Upgrades
1. **Bounded Policy-Change Impact Preview (`src/services/policyImpactService.ts`, `src/frontend/projectPage.tsx`, `src/frontend/scanPresentation.tsx`):**
   - `previewConfluenceDecision` now evaluates recent Jira issues in the current project *before* activating a new Confluence policy or revision, returning `{ ok: true, preview, impact }`.
   - The Confluence import preview modal renders a bordered **Policy-change impact preview** card showing inline counters (**Evaluated issues**, **Newly need review**, **Prior exceptions invalidated**, **Stay aligned**), a warning banner whenever revision-bound approvals from the prior page version will be invalidated, and up to 6 impacted issues with category badges (`Exception invalidated`, `Newly needs review`, `Still needs review`, `Now aligned`, `Stays aligned`), prior exception badges, and concise reasons.
2. **Explicit Stale Scan State & Superseded Exception Visibility (`src/frontend/projectPage.tsx`, `src/frontend/issuePanel.tsx`):**
   - When stored project scans fall behind active policy changes or Jira issue edits, `projectPage.tsx` surfaces a top warning banner (`N issue check(s) are stale`) with one-click **Recheck stale issues**, plus per-row `Stale · policy updated` / `Stale · issue edited` lozenges, `staleReason` messages, and compact snapshot truncation notes (`Showing X of Y findings`) in **Issue checks**.
   - Both the **Exceptions and audit** tab and Jira issue panel display an explicit **`Superseded by policy update`** (`appearance="moved"`) lozenge on `APPROVED` or `PENDING` exceptions pinned to an outdated policy revision.
3. **Grouped `AND`/`OR` Controls, Partial Coverage & Accurate Framing:**
   - Added `formatControlGroups(...)` in `src/frontend/scanPresentation.tsx` to format CNF grouped controls clearly (e.g. `kms AND (eu-central-1 OR eu-west-1)`, `Any one of: aes-256, kms`) across the **Policies** table and Confluence preview modal.
   - Added `Partial policy coverage` warning banners (`data.coverageNote`, `simResult.coverageNote`, `state.coverageNote`) across the dashboard, Pre-PR simulator, and issue panel when per-page `403`/`404` Confluence restrictions exclude unreadable policies (returning a non-green advisory `shouldBlockPr: true`), while HTTP `401` / Confluence unavailability fails closed (`Check unavailable`).
   - Updated Teamwork Graph labels from `"Owning teams"` / `"Escalation teams"` to **`Related teams`** and framed the Pre-PR simulator and MCP checks accurately as **Draft-text advisory checks** (deterministic text evaluation rather than source-code AST or git diff parsing).
   - Replaced nested `<Text>` elements inside `<Text>` in `issuePanel.tsx` with sibling `<Text>` inside `<Inline>` for strict Forge UI Kit compliance.
   - Added **Step 6 (Recommended Differentiator): Policy Revision Impact Preview** to `docs/JUDGE_SETUP_GUIDE.md` and aligned `README.md`.

---

## 9. Wave 4 — Codex (`gpt-6.2-sol`) & Antigravity Adversarial Review & Hardening

Two independent adversarial audits (Codex `gpt-6.2-sol` + Antigravity Auditor) reviewed the Phase 2 Policy-Change Impact Preview, authorization boundaries, KVS truncation edge cases, frontend UX, and documentation. All Critical, High, Medium, and Low findings were remediated:

1. **Truncated Snapshot Authorization & 21+ Finding Status Integrity (`src/resolvers/projectPageResolver.ts`):**
   - Cached dashboard scans now verify caller visibility across the complete finding reference list (`allMatchedDecisionRefs`, withholding legacy truncated snapshots lacking complete refs) rather than only the top-20 truncated `matchedDecisions`.
   - `getCurrentExceptions` and `recomputeScanStatus` evaluate against complete finding refs so an uncovered 21st finding can never render as `EXCEPTION/APPROVED`.
2. **Impact Preview Parity, Unchanged-Version Handling & Optimistic Locking (`src/services/policyImpactService.ts`, `src/resolvers/projectPageResolver.ts`, `src/frontend/projectPage.tsx`):**
   - `buildConfluencePolicyImpact` skips unchanged active Confluence page versions (`{ skippedReason: 'This source version is already active.' }`) so previewing an active version never reports false `EXCEPTION_INVALIDATED`, skips over-limit control-group drafts, returns `{ unavailable: true }` when Jira reads fail, and canonicalizes candidates via `applyPolicyFields(preview, {})` so preview matches activation identically.
   - `importConfluenceDecision` forwards `expectedExistingDecisionId` and `expectedExistingDecisionRevision` to `registerPolicy` to prevent TOCTOU race conditions between preview and activation.
   - The Confluence import preview modal blocks activation with a **Too many required control groups** warning when `requiredControlsExceededLimit` is set, hides impact cards on unchanged versions, shows a subtle unavailable note on transient preview fetch failures, displays `continuingConflictCount` and `resolvedConflictCount` inline when non-zero, formats prior exception badges cleanly (`Prior approved exception` / `Prior pending exception`), filters out `STAYS_ALIGNED` rows from the impacted list (`Showing X of Y impacted issues`), and updates warning copy to cover both approved and pending revision-bound exceptions.
3. **Bounded Project Recheck & Payload Compaction (`src/resolvers/projectPageResolver.ts`, `src/frontend/projectPage.tsx`):**
   - `scanProjectIssues` aligns its default fetch cap with `PROJECT_DASHBOARD_ISSUE_LIMIT` (12), accepts optional validated/deduplicated `issueKeys` scoped strictly to the current project, and compacts each returned scan (`compactScanForStorage(..., 100_000)` with `freshness: 'CURRENT'`, preserved `coverageNote`, and `<= 10` active/recent exceptions) to stay well within Forge's 5 MB resolver limit even at 150 active policies.
   - Stale banners hide the **Recheck stale issues** action when 0 active policies remain, pass targeted stale `issueKeys` when clicked, refresh `coverageNote`, and use accurate singular/plural copy.
4. **Superseded & Expired Exception Accuracy (`src/resolvers/issuePanelResolver.ts`, `src/frontend/issuePanel.tsx`, `src/frontend/projectPage.tsx`, `src/frontend/scanPresentation.tsx`):**
   - `issuePanelResolver` passes `visibleHistoryDecisionIds` into `scanJiraIssueForDrift` and returns `supersededDecisionIds` so `issuePanel.tsx` reliably badges superseded exceptions.
   - Both the dashboard **Pending exceptions** KPI and exception Review cells exclude/identify superseded and expired `PENDING` requests (`Superseded — request a fresh exception` / `Expired`) instead of showing `Awaiting another reviewer`.
   - `formatControlGroups` cleanly falls back to `requiredTerms` when `requiredControlGroups` contains only empty groups, and `formatDomainLabel` / `formatAuditEventLabel` add safe raw-value fallbacks.
5. **Demo & Documentation Alignment (`src/frontend/projectPage.tsx`, `docs/JUDGE_SETUP_GUIDE.md`, `README.md`, `docs/BUILD_LOG.md`):**
   - Added `in eu-central-1` to `SAMPLE_ALIGNED_SPEC` and Step 7's revised MCP draft so Step 7 stays green immediately after Step 6's `eu-central-1 OR eu-west-1` policy tightening.
   - Aligned structured-field syntax (`kms, eu-central-1 OR eu-west-1`), clarified session-scoped **Recheck stale issues** behavior, updated `simulatePrePrDriftCheck` validation copy, and clearly distinguished HTTP `401` fail-closed (`Check unavailable`) from per-page `403`/`404` **Partial policy coverage** (`shouldBlockPr: true`).

| Wave 4 Verification Check | Result |
| --- | --- |
| `npm run typecheck` | **PASS** (0 errors) |
| `npm test` | **PASS** (80/80 tests across 10 suites) |

## 10. Priority 1 — Node 24.24.0 LTS, `@forge/cli@16.1.0` & Live `app.rovo` Manifest Compliance

- Upgraded the local build/deployment toolchain to SHA-256-verified **Node.js `v24.24.0` LTS** and **`@forge/cli@16.1.0`** (updated `package.json` `engines.node` to `>=22.23.4`).
- Added the required `app.rovo` metadata block (`tag: dectrace`, concise description, 5 domain keywords) directly to `manifest.yml` ahead of Atlassian's January 5, 2027 enforcement deadline.
- Verified **`forge lint` passes with `No issues found.` (0 errors, 0 warnings)**, `npm run typecheck` passes with 0 errors, and all **80 / 80 tests** pass on Node `v24.24.0`.

## 11. Priority 2 — Admin-Only 1-Click Starter Policies (Zero Additional Scopes)

- Added `src/services/starterPolicies.ts` with 3 specialized-industry starter guardrails (**Data Privacy PII**, **HealthTech HIPAA PHI**, and **FinTech PCI-DSS** showcasing grouped CNF `tokenization AND (vault OR hsm) AND idempotency` controls) aligned with both the demo fixtures and Pre-PR sample drafts.
- Added atomic, CAS-guarded `createDecisionsBatch` in `src/storage/decisionStore.ts` with normalized active-title deduplication and single-transaction retry so repeated or concurrent clicks never create duplicate active policies.
- Wired admin-only `loadStarterPolicies` in `src/resolvers/projectPageResolver.ts` (enforcing both `requireProjectVisibility` and `requirePolicyAdministrator`) and surfaced **Load starter policies** directly in the empty-state banner of `src/frontend/projectPage.tsx`.
- Added unit and concurrency tests in `tests/starterPolicies.test.ts` and updated `README.md` and `docs/JUDGE_SETUP_GUIDE.md`.

## 12. Priority 3 — Full-Lifecycle E2E QA, Live Runtime Health & Coordinated Avoidance Fix

- Verified live Forge cloud runtime health: `governance-state` `by-key` custom entity indexes are `ACTIVE` in both `development` and `production`, with zero error logs in `development`.
- Added `tests/fullLifecycleQa.test.ts` exercising the complete real-world multi-user lifecycle end-to-end across `projectPageResolver`, `issuePanelResolver`, `issueDriftTrigger`, `checkDecisionConflicts`, `listActiveDecisions`, and `requestDecisionException` (fresh install → starter policies → drift scan → 2-account Separation of Duties + withdrawal → Confluence RFC `v1 → v2` Impact Preview → `STALE_POLICY` + `Superseded by policy update` → targeted stale recheck → MCP/Rovo fail-closed checks).
- Fixed a real-world false positive surfaced during QA in `src/services/decisionEngine.ts`: added bounded `REMEDIATION_COORDINATED_BEFORE` handling so coordinated avoidance/remediation phrases (e.g. `"without using any external event collector or Mixpanel"` or `"remove Mixpanel, Segment, and Google Analytics"`) do not falsely flag secondary prohibited terms while still flagging positive adoption (`"removed Mixpanel and enabled Segment"`) and cancelled remediation (`"will not remove Mixpanel or Segment"`).
- Aligned `src/frontend/issuePanel.tsx` empty-state onboarding copy with 1-click starter policies.

## 13. Priority 2 Polish, Priority 4 Confluence Content Byline & Adversarial Hardening

### Priority 2 Polish — Starter-Pack Provenance & Atomic Clean Archive
- Tagged all 3 starter guardrails with `sourceTag: 'STARTER_PACK'` and surfaced a **`Starter pack`** lozenge in the **Policies** table so administrators can immediately distinguish starter policies from Confluence-linked or manually authored guardrails.
- Added admin-only **Archive starter policies** (`archiveStarterPolicies` / `supersedeDecisionsBatch` in `src/storage/decisionStore.ts` and `src/resolvers/projectPageResolver.ts`) in the **Policies** tab toolbar to atomically supersede all active `STARTER_PACK` policies with `DECISION_SUPERSEDED` audit events while leaving Confluence-linked and manual policies untouched—enabling a seamless transition from 30-second starter testing to live Confluence RFC imports.

### Priority 4 — Native Confluence Content Byline (`confluence:contentBylineItem`, 0 New Scopes)
- Declared `confluence:contentBylineItem` (`decision-trace-byline`) in `manifest.yml` backed by native UI Kit resource `byline-ui-resource` (`src/frontend/confluenceByline.tsx`), resolver `byline-resolver`, and dynamic properties `byline-dyn-props` (`src/resolvers/confluenceBylineResolver.ts`, `src/services/confluenceBylineService.ts`) using **0 new scopes** (still **9 minimal scopes**, **0 `permissions.external`**, **100% Runs on Atlassian**).
- **O(1) Untracked Fast Path & Zero Existence Oracle:** `byline-dyn-props` performs a single indexed KVS point read (`findIndexedDecisionByConfluencePageId`). Untracked pages execute **0 HTTP calls** and return the exact same neutral byline properties as `403`/`404` or `401` responses, eliminating existence oracles.
- **Cross-Product Governance Inside Confluence:** Tracked RFC pages display **`DecisionTrace · Active vN`** or immediately switch to **`DecisionTrace · Sync vN→vM`** when a Confluence page is published past the active policy revision. Clicking opens a native UI Kit popup showing:
  - Active guardrails (prohibited patterns & grouped CNF required controls),
  - Live **Revision impact preview** right inside Confluence when `vLive > vActive` (newly conflicting caller-visible issues, invalidated prior exceptions, and `Too many required control groups` / `No enforceable controls found` warnings before switching to Jira),
  - Caller-authorized visible Jira drift status evaluated via `api.asUser().requestJira` bounded JQL (zero cross-project `asApp()` KVS leakage; degrades gracefully if Jira access is unavailable),
  - 2-hop Teamwork Graph accountability (page owners, contributors, and **Related teams** scoped strictly to that exact page), and
  - An **`RFC structure detected`** onboarding hint linking to Jira on untracked pages with explicit structured RFC labels.

### Independent Adversarial Audit Remediation
- Completed an independent adversarial security, platform, and UX review across the starter-pack archive flow and Confluence Content Byline: **0 Critical, 0 High, and all 4 Medium + 6 Low findings remediated** and covered by automated tests.

### Verification Summary

| Check | Command | Result |
| --- | --- | --- |
| TypeScript Strict Check | `npm run typecheck` | **PASS** (0 errors, zero `any`) |
| Automated Test Suites | `npm test` | **PASS** (**109 / 109 tests passing across 15 suites**) |
| Forge Manifest Lint | `npm run lint` (`forge lint`) | **PASS** (`No issues found.` — 0 errors, 0 warnings; live `app.rovo` verified on Node `v24.24.0` LTS + `@forge/cli@16.1.0`) |
| Live Cloud Deploy (`development`) | `forge deploy -e development --non-interactive` | **DEPLOYED `v3.3.0`** — **Eligible for Runs on Atlassian**; multi-app site install `Up-to-date` across Jira + Confluence; `forge logs -e development --limit 20` clean (0 errors) |
| Live Cloud Deploy (`production`) | `forge deploy -e production --non-interactive` | **DEPLOYED `v2.1.0`** — **Eligible for Runs on Atlassian** |
