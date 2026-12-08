# DecisionTrace technical plan

DecisionTrace checks Jira work and proposed changes against active Confluence decisions. The primary audience is a FinTech engineering team tracking customer-data controls. The same workflow can cover other regulated teams through their own policy registry.

## Runtime and storage

- Jira is the required Forge product. Confluence connects as the source of published policies on the same Atlassian site.
- The rule engine evaluates scope, prohibited patterns, explicitly bypassed controls, and each mandatory term. It returns the findings and any text evidence. Checks run in Forge without a Forge LLM dependency.
- The Jira event trigger evaluates with app identity, writes a revision-bound snapshot, and retries transient failures. User-facing checks use caller access and leave the shared snapshot alone. The project dashboard only presents recent issues visible to the caller and suppresses stale snapshots.
- For interactive findings, Teamwork Graph queries owners of the exact accessible Confluence pages involved. This evidence helps a user identify the source owner. The registered reviewer and Jira administrators have review authority, subject to source and issue access.
- The Jira UI and Rovo agent use the same policy and exception workflows. The external MCP endpoint exposes read-only checks and policy listing.

A policy record keeps its published Confluence page version and reviewer. Refresh creates a new policy and links it to the superseded record. The active index and governance writes are conditional. An exception references a policy revision, a fingerprint of evaluated Jira text, and its expiry. The audit event commits with the corresponding state. Jira comments contain review references for users with different policy permissions.

## Verification gates

1. **Local.** Typecheck, test the parser and decision engine, validate the Forge manifest, and bundle both Jira entries and all backend handlers.
2. **Development site.** Verify Jira trigger writes, Confluence import and refresh, actual Teamwork Graph ownership, and two-user exception handling. Include a restricted issue and restricted policy as negative access checks.
3. **Fresh install.** Use the production sharing link on a second site. Verify the Jira install, Confluence connection, Rovo Chat, and an external MCP OAuth session from that environment.
4. **Submission.** Record the same FinTech scenario described in the [judge guide](JUDGE_SETUP_GUIDE.md). Include the installation link and the public video. Aim to freeze the working submission on December 21, 2026.

See the [hackathon requirements](01_HACKATHON_REQUIREMENTS.md) for the competition constraints and the [build log](BUILD_LOG.md) for completed checks and deployment status.
