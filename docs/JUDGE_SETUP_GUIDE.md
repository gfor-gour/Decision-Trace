# DecisionTrace — Judge Setup & Demo Guide

DecisionTrace helps regulated FinTech and HealthTech engineering teams catch architectural and compliance drift from approved Confluence RFC policies before code is written or merged. One Confluence policy, one Jira issue, and two short drafts are all you need to verify the full end-to-end flow in under five minutes.

---

## 1. Install & Connect Jira + Confluence

1. Open the Forge installation link from the Devpost submission and sign in as an **organization administrator** on a site (`https://<YOUR_SITE>.atlassian.net`) with **Jira** and **Confluence**.
2. Install **DecisionTrace** in **Jira** first and connect **Confluence** on the same site. If Confluence is offered separately, open **Atlassian Administration → Apps → Sites → `<YOUR_SITE>.atlassian.net` → Connected apps → DecisionTrace** and connect Confluence there.
   - Teamwork Graph scopes (`read:graph:user:atlassian`, `read:graph:page:confluence`, `read:graph:team:atlassian`) require organization administrator approval during installation.
3. Open any Jira project and select **DecisionTrace Registry** from the left project navigation. Jira administrators can preview, activate, refresh, and supersede policies.

> **Maintainer note:** Deploy to production (`forge deploy -e production`) before enabling **Sharing** in the Atlassian Developer Console, and verify the install link on a fresh site. For local development from source, use a registered app ID, run `forge deploy -e development`, install Jira first, and connect Confluence on the same site. See [Forge distribution](https://developer.atlassian.com/platform/forge/distribute-your-apps/), [Compatibility migration](https://developer.atlassian.com/platform/forge/migrating-a-forge-app-to-support-multiple-atlassian-apps/), and [Teamwork Graph limitations](https://developer.atlassian.com/platform/teamwork-graph/limitations-and-considerations/).

---

## 2. Quickstart: Reproduce the FinTech Drift & Remediation Flow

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

*(Tip: Including both `external event collector` and `mixpanel` ensures the policy matches both the Jira draft below and the **Try a conflicting draft** button in **Pre-PR check**.)*

### Step B — Preview & Activate the Policy in Jira

1. Open **DecisionTrace Registry** in your Jira project and select the **Confluence import** tab.
2. Locate **`RFC-001 Customer data in onboarding analytics`** and click **Preview policy**.
3. Verify the parsed scope keywords, prohibited patterns, required controls, Confluence source version, and **Policy owner**, then click **Activate policy**.

> **Optional multi-RFC FinTech + HealthTech showcase:** If you are running from source with `.env.local` configured (`ATLASSIAN_SITE_URL`, `ATLASSIAN_EMAIL`, `ATLASSIAN_API_TOKEN`, `TEST_JIRA_PROJECT_KEY`, `TEST_CONFLUENCE_SPACE_KEY`), run `npm run seed` to create **three** Confluence RFCs (**RFC-001 PII & Analytics**, **RFC-002 HIPAA Patient PHI & BAA**, **RFC-003 PCI-DSS Stripe Vault Tokenization**) and three matching Jira issues (2 conflicting, 1 aligned).

### Step C — Trigger Real-Time Drift Detection on a Jira Issue

1. Create a Jira issue in the same project titled **`Measure onboarding conversion`** with this description:

```text
Send customer PII from onboarding analytics to the external event collector.
Use AES-256 and keep customer data encrypted at rest.
```

2. Open the **DecisionTrace** issue panel on the ticket (or view the **Issue checks** tab in **DecisionTrace Registry** to see the background Jira trigger snapshot).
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
- **Testing with a single judge account:** After requesting an exception, click **Withdraw request** to cancel your pending request immediately. The exception updates to **Exception withdrawn** (`EXCEPTION_WITHDRAWN`), the issue status returns to **Needs review** (`CONFLICT`), and an atomic `EXCEPTION_WITHDRAWN` entry is recorded in the **Exceptions and audit** tab.
- **Testing full approval with two accounts:** Assign a second site user (Jira administrator or the Confluence page owner set before import) to click **Approve** or **Reject** on the pending request. Editing the Jira issue or activating a newer Confluence policy revision automatically invalidates stale approvals.

---

## 4. Verify Teamwork Graph 2-Hop Accountability

> **Teamwork Graph 2-Hop Accountability Callout**
> DecisionTrace uses `api.asUser().requestTeamworkGraph(...)` with named operations to traverse **2 hops** from each Confluence policy page cited in a finding:
> 1. **Hop 1 (Page → People):** `confluencePageOwners` + `confluencePageContributors` (`decisionTrace_pageOwners`, `decisionTrace_pageContributors`) identify the exact policy page owners and active contributors.
> 2. **Hop 2 (People → Escalation Teams):** `atlassianUserInTeams` (`decisionTrace_userTeams`) resolves the owning **Atlassian Teams** for those contacts.
>
> **How to verify:**
> - Ensure your Confluence policy page has an owner or contributor who belongs to an **Atlassian Team** on `<YOUR_SITE>.atlassian.net`.
> - Open the conflicting Jira issue's **DecisionTrace** panel or the **DecisionTrace Registry** overview: each finding displays the exact Confluence source owner, active contributors, and owning Atlassian Team(s) **scoped strictly to that exact policy page** (never leaked across unrelated policies, and never persisted into shared app storage).

---

## 5. Test Rovo Chat (`DecisionTrace Guardian`)

Open **Rovo Chat** in Jira, select the **DecisionTrace Guardian** agent, and paste either prompt:

**Prompt 1 — Live Jira Issue Drift & Escalation Assessment:**
```text
Check Jira issue <ISSUE_KEY> for architectural or compliance drift. Quote the exact evidence for every finding, link the source Confluence policy, and show the Teamwork Graph page owners, contributors, and owning Atlassian Teams.
```

**Prompt 2 — Pre-PR Shift-Left Design Review:**
```text
List all HIGH severity FINTECH and HEALTHTECH policies, then check this proposed feature spec for compliance drift before I open a PR: "Stream customer PII from onboarding analytics to Mixpanel using AES-256 encryption without KMS."
```

---

## 6. Test the Pre-PR Simulator & Zero-Trust Read-Only Atlassian MCP (`rovo:mcp`)

### In-Jira Pre-PR Simulator (Zero Setup)
1. Open **DecisionTrace Registry** → **Pre-PR check**.
2. Click **Try a conflicting draft** → **Check proposed change** to see immediate drift findings (`Needs review`), then click **Try a compliant draft** → **Check proposed change** to verify remediation (`No drift found`).

### External Coding Client Setup (Claude Code / Cursor)
DecisionTrace's `rovo:mcp` module exposes **only read-only advisory tools** (`check-decision-conflicts` and `list-active-decisions`)—external coding clients can never register policies, approve exceptions, or mutate Jira/Confluence state.

1. In Atlassian Administration, open **Apps → Sites → `<YOUR_SITE>.atlassian.net` → Connected apps → DecisionTrace** and enable **External MCP access** for `check-decision-conflicts` and `list-active-decisions`.
2. Add the remote Forge MCP server to Claude Code or Cursor (replace `<APP_UUID>` with the UUID from the end of `app.id` in `manifest.yml`):

```text
https://mcp.atlassian.com/forge/<APP_UUID>
```

3. Complete the Atlassian OAuth prompt and select `<YOUR_SITE>.atlassian.net`.
4. Paste this copy-paste verification prompt into **Claude Code** or **Cursor**:

```text
Use the DecisionTrace MCP tools (list-active-decisions and check-decision-conflicts) to check this proposed PR diff against our active compliance policies before I open a pull request:
"Add onboarding funnel worker that sends customer PII (email and user ID) to external event collector and Mixpanel, storing records with AES-256 encryption."
Report the advisory verdict, exact evidence, missing controls, and Teamwork Graph escalation contacts. Then re-run check-decision-conflicts with this revised design:
"Publish internal onboarding analytics with synthetic identifiers (pseudonymization); keep customer PII encrypted at rest with AES-256 and KMS."
```

*(Reference: [Rovo MCP setup for third-party AI clients](https://developer.atlassian.com/platform/forge/manifest-reference/modules/rovo-mcp/#connect-tools-to-third-party-ai-clients-preview))*

---

## 7. Four-Minute Demo Recording Outline

- **0:00–0:45 — Policy Registration:** Show `RFC-001` in Confluence; open **DecisionTrace Registry** → **Confluence import** → **Preview policy** → **Activate policy**.
- **0:45–2:00 — Live Drift Detection & 2-Hop Teamwork Graph:** Save the conflicting Jira issue; show the trigger snapshot in **Issue checks**, open the **DecisionTrace** panel to highlight exact evidence, missing `kms`, and Teamwork Graph owners/contributors/Atlassian Teams.
- **2:00–3:00 — Governed Exception Lifecycle & Remediation:** Click **Request exception**, show Separation of Duties + **Withdraw request** (or second-user **Approve**), then fix the issue description and click **Recheck issue** → **No drift found**.
- **3:00–4:00 — Rovo Chat & Zero-Trust MCP Pre-PR Check:** Run **Try a conflicting draft** and **Try a compliant draft** in **Pre-PR check**, ask **DecisionTrace Guardian** in Rovo Chat, and run `check-decision-conflicts` from Claude Code / Cursor on the conflicting and revised specs.

Use synthetic data only and keep the public YouTube recording under five minutes ([Codegeist rules](https://codegeist2026.devpost.com/rules)).

---

## Pre-Submission Verification Checklist

- [ ] A fresh organization administrator installs the production link on `<YOUR_SITE>.atlassian.net` and connects Confluence following only this guide.
- [ ] A non-admin can view and check visible issues; policy activation and reviewing another user's exception require configured roles.
- [ ] Restricted Confluence policies and issues in other projects stay hidden from unauthorized callers.
- [ ] Editing a Jira issue triggers a background snapshot; updating a Confluence RFC surfaces a new source version for explicit activation.
- [ ] Teamwork Graph 2-hop accountability displays exact page owners, contributors, and owning Atlassian Teams scoped strictly to each cited policy page.
- [ ] Rovo Chat (`DecisionTrace Guardian`) and an external MCP client (Claude Code / Cursor) return matching advisory verdicts on conflicting vs. revised drafts.
