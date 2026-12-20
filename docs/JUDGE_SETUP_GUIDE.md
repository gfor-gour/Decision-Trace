# DecisionTrace — Judge Setup & Demo Guide

DecisionTrace helps regulated FinTech and HealthTech engineering teams catch architectural and compliance drift from approved Confluence RFC policies before code is written or merged—and preview **what breaks across Jira issues and prior exceptions before activating a Confluence policy revision**. One Confluence policy, one Jira issue, and two short drafts are all you need to verify the full end-to-end flow in under five minutes.

> **Everything runs on Atlassian Forge** — no external servers, no API keys, no LLM calls, and no data leaves Atlassian (`permissions.external` is empty). All checks are deterministic and quote their exact evidence. Use synthetic data only. See also the [Privacy Policy](../PRIVACY.md) and the [README](../README.md) for architecture and the 9 declared scopes.

## Judge Fast Path (≈5 minutes)

| # | Do this | You should see |
| --- | --- | --- |
| 1 | Install (Section 1) → open **DecisionTrace Registry** in a Jira project | A 5-tab control center (**Policies**, **Confluence import**, **Issue checks**, **Exceptions and audit**, **Pre-PR check**) |
| 2 | **Load starter policies** (no-setup path) *or* publish `RFC-001` in Confluence and **Preview policy → Activate policy** (Section 2, Steps A–B) | Active policies; with starter policies, a **`Starter pack`** lozenge. With `RFC-001`, the Confluence byline shows **`DecisionTrace · Active v1`** |
| 3 | Create the conflicting Jira issue (Section 2, Step C) and open the **DecisionTrace** issue panel | **Needs review** with `external event collector` (prohibited) and `Missing: kms`, plus Teamwork Graph owners / **Related teams** |
| 4 | Fix the description → **Recheck issue** | **No drift found** |
| 5 | **Request exception** → **Withdraw request** (Section 3) | **Exception pending** → **Withdrawn**; audit entry in **Exceptions and audit** |
| 6 | Tighten `RFC-001` to v2 and **Review source version** (Section 6) | **Policy-change impact preview** (newly impacted issues, invalidated exceptions); after activation **`Stale · policy updated`** / **`Superseded by policy update`** |
| 7 | **Pre-PR check** → **Try a conflicting draft** / **Try a compliant draft** (Section 7) | **Needs review** then **No drift found** |
| 8 | Rovo Chat → **DecisionTrace Guardian** (Section 5) | Verdict with quoted evidence, source Confluence link, and accountability contacts |

**Contents:** [1 Install](#1-install--connect-jira--confluence) · [2 Quickstart](#2-quickstart-reproduce-the-fintech-drift--remediation-flow) · [3 Separation of Duties](#3-separation-of-duties--solo-judge-exception-testing) · [4 Teamwork Graph](#4-verify-teamwork-graph-2-hop-accountability) · [5 Rovo Chat](#5-test-rovo-chat-decisiontrace-guardian) · [6 Revision Impact Preview](#step-6-recommended-differentiator-policy-revision-impact-preview) · [7 Pre-PR check & MCP](#7-test-the-draft-text-advisory-check--zero-trust-read-only-atlassian-mcp-rovomcp) · [8 Demo outline](#8-four-minute-demo-recording-outline) · [Troubleshooting](#troubleshooting) · [Checklist](#end-to-end-verification-checklist)

---

## 1. Install & Connect Jira + Confluence

1. Open the Forge installation link from the Devpost submission and sign in as an **organization administrator** on a site (`https://<YOUR_SITE>.atlassian.net`) with **Jira** and **Confluence**.
2. Install **DecisionTrace** in **Jira** first and connect **Confluence** on the same site. If Confluence is offered separately, open **Atlassian Administration → Apps → Sites → `<YOUR_SITE>.atlassian.net` → Connected apps → DecisionTrace** and connect Confluence there.
   - Teamwork Graph scopes (`read:graph:user:atlassian`, `read:graph:page:confluence`, `read:graph:team:atlassian`) require organization administrator approval during installation.
   - Confluence page visibility distinguishes outages from per-page restrictions: HTTP `401` or Confluence unavailability **fails closed** (**Check unavailable**), while per-page `403`/`404` restrictions exclude unreadable policies, surface a **Partial policy coverage** warning banner, and return a non-green advisory (`shouldBlockPr: true`).
3. Open any Jira project and select **DecisionTrace Registry** from the left project navigation. Jira administrators can preview, activate, refresh, and supersede policies.

> **Maintainer note:** Deploy to production (`forge deploy -e production`) before enabling **Sharing** in the Atlassian Developer Console, and verify the install link on a fresh site. For local development from source, use a registered app ID, run `forge deploy -e development`, install Jira first, and connect Confluence on the same site. See [Forge distribution](https://developer.atlassian.com/platform/forge/distribute-your-apps/), [Compatibility migration](https://developer.atlassian.com/platform/forge/migrating-a-forge-app-to-support-multiple-atlassian-apps/), and [Teamwork Graph limitations](https://developer.atlassian.com/platform/teamwork-graph/limitations-and-considerations/).

---

## 2. Quickstart: Reproduce the FinTech Drift & Remediation Flow

> **30-Second Fast-Start Option (No CLI or Confluence Setup Required):** On a brand-new site with `0` active policies, Jira administrators can click **Load starter policies** inside the **Set up the first policy** banner on **DecisionTrace Registry**. This atomically loads 3 specialized-industry starter policies (**Data Privacy PII**, **HealthTech HIPAA PHI**, and **FinTech PCI-DSS** with grouped `tokenization AND (vault OR hsm) AND idempotency` controls) using zero extra scopes so you can test **Pre-PR check**, Jira issue drift, and **DecisionTrace Guardian** in Rovo Chat immediately. Each starter policy displays a **`Starter pack`** lozenge in the **Policies** table. When you are ready to transition cleanly to live Confluence RFC imports, click **Archive starter policies** in the **Policies** tab toolbar to atomically supersede all starter policies (recording `DECISION_SUPERSEDED` audit events) while leaving Confluence-linked and manual policies untouched, then continue with Step A below.

### Step A — Publish RFC-001 in Confluence

Create and publish a Confluence page titled **`RFC-001 Customer data in onboarding analytics`** (give project participants read access). Paste the following lines as separate paragraphs:

```text
Domain: FINTECH
Severity: HIGH
Decision: Customer onboarding analytics uses internal events with synthetic customer identifiers. Customer data is encrypted at rest with AES-256 and managed through KMS.
Keywords: pii, customer data, onboarding, analytics
Forbidden Terms: external event collector, mixpanel
Required Guardrails: aes-256, kms, encrypted at rest
```

*(Tip: DecisionTrace's negation-safe RFC parser also supports grouped `AND`/`OR` controls in structured fields—for example `kms, eu-central-1 OR eu-west-1`—and prevents prohibited terms from leaking into required guardrails. Including both `external event collector` and `mixpanel` ensures the policy matches both the Jira draft below and the **Try a conflicting draft** button in **Pre-PR check**. Before importing, clicking **DecisionTrace** in the Confluence page byline displays an **`RFC structure detected`** onboarding hint with a direct link to Jira.)*

### Step B — Preview & Activate the Policy in Jira (and Verify the Confluence Byline)

1. Open **DecisionTrace Registry** in your Jira project and select the **Confluence import** tab.
2. Locate **`RFC-001 Customer data in onboarding analytics`** and click **Preview policy**.
3. Verify the parsed scope keywords, prohibited patterns, required controls, Confluence source version, **Policy owner**, and the **Policy-change impact preview** card showing how recent project issues will be affected, then click **Activate policy**.
4. **Verify Native Confluence Content Byline (Cross-Product Governance):** Reload **`RFC-001 Customer data in onboarding analytics`** in Confluence. The page byline now displays **`DecisionTrace · Active v1`** (using zero extra scopes). Click it to open the native UI Kit popup displaying:
   - Active guardrails (prohibited patterns and required controls),
   - Live caller-visible Jira drift status (evaluated via caller-authorized Jira JQL—recheck this popup right after Step C to see conflicting Jira tickets directly inside Confluence), and
   - 2-hop Teamwork Graph accountability (page owners, contributors, and **Related teams** scoped strictly to `RFC-001`).

> **Optional multi-RFC FinTech + HealthTech showcase:** If you are running from source with `.env.local` configured (`ATLASSIAN_SITE_URL`, `ATLASSIAN_EMAIL`, `ATLASSIAN_API_TOKEN`, `TEST_JIRA_PROJECT_KEY`, `TEST_CONFLUENCE_SPACE_KEY`), run `npm run seed` to create **three** Confluence RFCs (**RFC-001 PII & Analytics**, **RFC-002 HIPAA Patient PHI & BAA**, **RFC-003 PCI-DSS Stripe Vault Tokenization**) and three matching Jira issues (2 conflicting, 1 aligned).
>
> **Optional "Aegis HealthPay" scenario (4 RFCs, 5 tickets):** `npm run seed:aegis` (idempotent—existing titles are skipped) creates **RFC-001 Customer PII Encryption & Analytics Prohibition**, **RFC-002 HIPAA Patient PHI Storage & Audit Trail Mandate**, **RFC-003 PCI-DSS Cardholder Tokenization & Idempotent Payments**, and **RFC-004 Partner Webhook Transport & Payout Settlement Integrity**, plus five Jira tickets. Import the four RFCs from **DecisionTrace Registry → Confluence import**; then expect **Needs review** on `Stream member onboarding funnel events to Mixpanel` and `Fast-track clinical patient PHI intake pilot database`, and **No drift found** on `Upgrade subscription checkout to PCI-DSS v4.0 Stripe Vault tokenization`, `Remove Mixpanel and Segment from member signup telemetry` (a remediation ticket, not a violation), and `Harden provider payout settlement webhook with TLS 1.3 and HMAC`. Adding `eu-central-1 OR eu-west-1` to the Aegis `RFC-001` guardrails (v2) demonstrates the revision impact preview. This path needs an Atlassian API token on a test site; the Fast Path above needs none.

### Step C — Trigger Real-Time Drift Detection on a Jira Issue

1. Create a Jira issue in the same project titled **`Measure onboarding conversion`** with this description:

```text
Send customer PII from onboarding analytics to the external event collector.
Use AES-256 and keep customer data encrypted at rest.
```

2. Open the **DecisionTrace** issue panel on the ticket (or view the **Issue checks** tab in **DecisionTrace Registry** to see the compact background Jira trigger snapshot).
3. Expect **Needs review** with two deterministic findings and exact quoted evidence:
   - **Prohibited pattern:** `external event collector`
   - **Required control missing:** `Missing: kms`
4. Now edit the issue description to the remediated design:

```text
Publish internal onboarding analytics with synthetic identifiers.
Keep customer data encrypted at rest with AES-256 and KMS.
```

5. Save and click **Recheck issue**. Expect **No drift found** (`ALIGNED`).

---

## 3. Separation of Duties & Solo-Judge Exception Testing

DecisionTrace enforces regulated **Separation of Duties** on compliance exceptions:

- Click **Request exception** on any conflicting finding in the **DecisionTrace** issue panel and submit a justification (at least 10 characters). The issue moves to **Exception pending** (14-day validity, pinned to the exact issue content fingerprint and policy revision).
- **Self-approval is intentionally blocked:** The requester cannot approve or reject their own exception—both the UI and backend authorization prevent self-approval to satisfy SOC2 / HIPAA / PCI-DSS audit controls.
- **Testing with a single judge account:** After requesting an exception, click **Withdraw request** to cancel your pending request immediately. The exception updates to **Withdrawn** (`EXCEPTION_WITHDRAWN`), the issue status returns to **Needs review** (`CONFLICT`), and an atomic `EXCEPTION_WITHDRAWN` entry is recorded in the **Exceptions and audit** tab.
- **Testing full approval with two accounts:** Assign a second site user (Jira administrator or the Confluence page owner set before import) to click **Approve** or **Reject** on the pending request. Editing the Jira issue or activating a newer Confluence policy revision automatically invalidates stale approvals and displays a **Superseded by policy update** badge on outdated exceptions.

---

## 4. Verify Teamwork Graph 2-Hop Accountability

> **Teamwork Graph 2-Hop Accountability Callout**
> DecisionTrace uses `api.asUser().requestTeamworkGraph(...)` with named operations to traverse **2 hops** from each Confluence policy page cited in a finding:
> 1. **Hop 1 (Page → People):** `confluencePageOwners` + `confluencePageContributors` (`decisionTrace_pageOwners`, `decisionTrace_pageContributors`) identify the exact policy page owners and active contributors.
> 2. **Hop 2 (People → Related Teams):** `atlassianUserInTeams` (`decisionTrace_userTeams`) resolves the **Related teams** (Atlassian Teams) for those contacts.
>
> **How to verify:**
> - Ensure your Confluence policy page has an owner or contributor who belongs to an **Atlassian Team** on `<YOUR_SITE>.atlassian.net`.
> - Open the conflicting Jira issue's **DecisionTrace** panel or the **DecisionTrace Registry** overview: each finding displays the exact Confluence source owner, active contributors, and **Related teams** **scoped strictly to that exact policy page** (never leaked across unrelated policies, and never persisted into shared app storage).

---

## 5. Test Rovo Chat (`DecisionTrace Guardian`)

Open **Rovo Chat** in Jira, select the **DecisionTrace Guardian** agent, and paste either prompt:

**Prompt 1 — Live Jira Issue Drift & Accountability Assessment:**
```text
Check Jira issue <ISSUE_KEY> for architectural or compliance drift. Quote the exact evidence for every finding, link the source Confluence policy, and show the Teamwork Graph page owners, contributors, and Related teams.
```

**Prompt 2 — Pre-PR Draft-Text Advisory Review:**
```text
List all HIGH severity FINTECH and HEALTHTECH policies, then check this proposed feature spec for compliance drift before I open a PR: "Stream customer PII from onboarding analytics to Mixpanel using AES-256 encryption without KMS."
```

---

## Step 6 (Recommended Differentiator): Policy Revision Impact Preview

Verify DecisionTrace's signature governance workflow—**"What breaks when a compliance policy changes?"**—across both Confluence and Jira in 60 seconds:

1. **Tighten RFC-001 in Confluence (v1 → v2):** Open **`RFC-001 Customer data in onboarding analytics`** in Confluence and update the **Required Guardrails** line to add a grouped regional residency control:
   ```text
   Required Guardrails: aes-256, kms, encrypted at rest, eu-central-1 OR eu-west-1
   ```
   Publish the page so Confluence increments the page version (e.g., `v1 → v2`).
2. **See Live Revision Impact Right Inside Confluence (Content Byline):** Immediately after publishing `v2`, notice the Confluence page byline automatically updates to **`DecisionTrace · Sync v1→v2`**. Click it to open the native UI Kit popup and inspect the live **Revision impact preview** *before switching to Jira*—showing newly conflicting caller-visible Jira issues, invalidated prior exceptions, and any `Too many required control groups` or `No enforceable controls found` guardrail warnings right alongside the page's 2-hop Teamwork Graph accountability.
3. **Preview Impact Before Activation in Jira:** Switch to **DecisionTrace Registry** → **Confluence import**, locate `RFC-001`, and click **Review source version**.
4. **Inspect the Policy-Change Impact Preview Card:** Before anything is mutated, the modal displays:
   - Parsed grouped controls formatted clearly (`aes-256 AND kms AND encrypted at rest AND (eu-central-1 OR eu-west-1)`).
   - Bounded impact counters across recent issues in the current project: **Evaluated issues**, **Newly need review**, **Prior exceptions invalidated**, and **Stay aligned** (plus **Still need review** / **Now aligned** when applicable).
   - Previously compliant tickets now flagged **Newly needs review** (missing `eu-central-1 OR eu-west-1`), and—if any ticket held an `APPROVED` or `PENDING` exception on v1—an explicit **Prior exceptions will be invalidated** warning plus an **Exception invalidated** badge on that ticket.
5. **Activate Revision & Verify Stale / Superseded / Confluence Active v2 States:** Click **Activate new revision**.
   - At the top of **DecisionTrace Registry**, an explicit **`N issue check(s) are stale`** warning banner appears with a one-click **Recheck stale issues** action.
   - In **Issue checks**, affected prior scans show the **`Stale · policy updated`** badge and stale reason until rechecked.
   - In **Exceptions and audit** (and on the Jira issue panel), any prior `APPROVED`/`PENDING` exception from v1 displays a **`Superseded by policy update`** badge so reviewers immediately see why fresh approval is required.
   - Click **Recheck stale issues** to refresh the visible project issues against v2 in your current session (without overwriting background trigger snapshots).
   - Reload **`RFC-001`** in Confluence to confirm the Content Byline immediately returns to **`DecisionTrace · Active v2`**.

---

## 7. Test the Draft-Text Advisory Check & Zero-Trust Read-Only Atlassian MCP (`rovo:mcp`)

### In-Jira Draft-Text Advisory Check (Zero Setup)
The **Pre-PR check** tab runs a deterministic **draft-text advisory check** on pasted design specifications, ticket drafts, or proposed change summaries (it does not claim source-code AST or full git diff parsing).
1. Open **DecisionTrace Registry** → **Pre-PR check**.
2. Click **Try a conflicting draft** → **Run draft-text advisory check** to see immediate drift findings (`Needs review`), then click **Try a compliant draft** → **Run draft-text advisory check** to verify remediation (`No drift found`).

### External Coding Client Setup (Claude Code / Cursor)
DecisionTrace's `rovo:mcp` module exposes **only read-only advisory tools** (`check-decision-conflicts` and `list-active-decisions`)—external coding clients can never register policies, approve exceptions, or mutate Jira/Confluence state.

1. In Atlassian Administration, open **Apps → Sites → `<YOUR_SITE>.atlassian.net` → Connected apps → DecisionTrace** and enable **External MCP access** for `check-decision-conflicts` and `list-active-decisions`.
2. Add the remote Forge MCP server to Claude Code or Cursor (the UUID is the end of `app.id` in [manifest.yml](../manifest.yml); for this repository it is `aded0d23-7c57-4746-8e35-17565709cf97`—if you install your own deployment, use your own `app.id`):

```text
https://mcp.atlassian.com/forge/aded0d23-7c57-4746-8e35-17565709cf97
```

3. Complete the Atlassian OAuth prompt and select `<YOUR_SITE>.atlassian.net`.
4. Paste this copy-paste verification prompt into **Claude Code** or **Cursor**:

```text
Use the DecisionTrace MCP tools (list-active-decisions and check-decision-conflicts) to run a draft-text advisory check on this proposed feature change against our active compliance policies before I open a pull request:
"Add onboarding funnel worker that sends customer PII (email and user ID) to external event collector and Mixpanel, storing records with AES-256 encryption."
Report the advisory verdict, exact evidence, missing controls, and Teamwork Graph contacts and Related teams. Then re-run check-decision-conflicts with this revised draft:
"Publish internal onboarding analytics in eu-central-1 with synthetic identifiers (pseudonymization); keep customer PII encrypted at rest with AES-256 and KMS."
```

*(Reference: [Rovo MCP setup for third-party AI clients](https://developer.atlassian.com/platform/forge/manifest-reference/modules/rovo-mcp/#connect-tools-to-third-party-ai-clients-preview))*

---

## 8. Four-Minute Demo Recording Outline

- **0:00–0:45 — Policy Registration & Confluence Byline:** Show `RFC-001` in Confluence (highlighting the untracked **`RFC structure detected`** hint, or demonstrate 1-click **Load starter policies** → **`Starter pack`** lozenge → **Archive starter policies** if starting from a blank site); open **DecisionTrace Registry** → **Confluence import** → **Preview policy** → **Activate policy**, then reload `RFC-001` in Confluence to show **`DecisionTrace · Active v1`**.
- **0:45–1:40 — Live Drift Detection & 2-Hop Teamwork Graph:** Save the conflicting Jira issue; show the trigger snapshot in **Issue checks**, open the **DecisionTrace** panel to highlight exact evidence, missing `kms`, and Teamwork Graph owners/contributors/**Related teams** (visible in both Jira and the Confluence byline popup).
- **1:40–2:25 — Governed Exception Lifecycle & Remediation:** Click **Request exception**, show Separation of Duties + **Withdraw request** (or second-user **Approve**), then fix the issue description and click **Recheck issue** → **No drift found**.
- **2:25–3:20 — Policy Revision Impact Preview (Confluence Byline → Jira) & Stale/Superseded Visibility:** Tighten `RFC-001` in Confluence (`v1 → v2` with grouped `eu-central-1 OR eu-west-1`), click **`DecisionTrace · Sync v1→v2`** right inside Confluence to showcase the live **Revision impact preview**, then switch to Jira **Review source version** → activate v2 → highlight **`Stale · policy updated`** + **`Superseded by policy update`** + one-click **Recheck stale issues**, and show the Confluence byline updated to **`DecisionTrace · Active v2`**.
- **3:20–4:00 — Rovo Chat & Zero-Trust MCP Draft-Text Advisory Check:** Run **Try a conflicting draft** and **Try a compliant draft** in **Pre-PR check**, ask **DecisionTrace Guardian** in Rovo Chat, and run `check-decision-conflicts` from Claude Code / Cursor.

Use synthetic data only and keep the public YouTube recording under five minutes ([Codegeist rules](https://codegeist2026.devpost.com/rules)).

---

## Troubleshooting

| Symptom | Cause / fix |
| --- | --- |
| **DecisionTrace Registry** is missing from the Jira project sidebar | The app is installed on the site but not visible in that project type. Open a software / business project and refresh; confirm the install in **Atlassian Administration → Apps → Sites**. |
| **Load starter policies** banner does not appear | The banner only shows to **Jira administrators** on a site with `0` active policies. Use an admin account, or import `RFC-001` from Confluence instead. |
| `RFC-001` is not listed under **Confluence import** | Confluence is not connected on the same site, or the page is still a draft. Publish it, give your user read access, and click refresh. |
| **Check unavailable** | A required Jira/Confluence read failed (HTTP `401` / outage) and DecisionTrace intentionally **fails closed**. Reload and retry; confirm the Confluence connection. |
| **Partial policy coverage** warning | One or more policy pages are restricted (`403`/`404`) for your user. Intentional: unreadable policies are excluded and the advisory stays non-green (`shouldBlockPr: true`). |
| Related teams are empty | The page owner / contributors are not in an **Atlassian Team**. Add them to a Team (Teams directory) and recheck. |
| Byline shows no DecisionTrace item | The page is not imported yet (untracked pages show nothing, or the **`RFC structure detected`** hint). Import and activate it in Jira first. |
| Rovo agent or MCP tools not visible | Rovo availability / **External MCP access** must be enabled by an organization admin (Section 5 and Section 7). |
| Cannot approve my own exception | Intended Separation of Duties—use **Withdraw request** or a second user (Section 3). |

---

## End-to-End Verification Checklist

- [ ] A fresh organization administrator installs the production link on `<YOUR_SITE>.atlassian.net` and connects Confluence following only this guide.
- [ ] On a fresh site (`0` policies), **Load starter policies** loads all 3 starter guardrails with **`Starter pack`** lozenges, and **Archive starter policies** atomically supersedes only starter policies (`DECISION_SUPERSEDED` audit events) without affecting Confluence-linked or manual policies.
- [ ] A non-admin can view and check visible issues; policy activation and reviewing another user's exception require configured roles.
- [ ] HTTP `401` / Confluence unavailability fails closed (**Check unavailable**), while per-page `403`/`404` restrictions surface **Partial policy coverage** and return a non-green advisory (`shouldBlockPr: true`).
- [ ] Native Confluence Content Byline shows **`RFC structure detected`** on untracked structured RFC pages, **`DecisionTrace · Active v1`** after import (with live caller-visible Jira drift status and 2-hop Teamwork Graph accountability), **`DecisionTrace · Sync v1→v2`** with an inline **Revision impact preview** immediately after publishing `v2`, and **`DecisionTrace · Active v2`** after activation.
- [ ] Updating a Confluence RFC surfaces a **Policy-change impact preview** (newly impacted issues + invalidated exceptions) before activation, marks prior scans **Stale · policy updated**, and tags outdated exceptions **Superseded by policy update**.
- [ ] Teamwork Graph 2-hop accountability displays exact page owners, contributors, and **Related teams** scoped strictly to each cited policy page.
- [ ] Rovo Chat (`DecisionTrace Guardian`), the in-Jira **Pre-PR check**, and an external MCP client (Claude Code / Cursor) return matching draft-text advisory verdicts on conflicting vs. revised drafts.
