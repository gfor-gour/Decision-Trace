# Codegeist 2026 — Official Requirements, Constraints & Engineering Standards

> **Agent Directive:** Read this document completely before writing code or modifying `manifest.yml`. Every architectural and implementation decision must strictly satisfy these hackathon rules, platform constraints, and production-grade engineering standards.

## 1. Hackathon Overview & Deadline
* **Event:** Atlassian Codegeist 2026
* **Hard Submission Deadline:** December 23, 2026 at 2:00 AM GMT+6 (Target internal freeze: **December 21, 2026**)
* **Core Theme:** *"AI can think. But knowing what to do takes context."* Build an Atlassian Forge app that leverages organizational context (Teamwork Graph, Jira, Confluence, Rovo) to connect work across silos and turn organizational data into concrete decisions.
* **Target Main Category:** **Apps for Specialized Industries** (framed for FinTech, HealthTech, and Regulated Software Engineering governance).
* **Target Bonus Prizes ($1,500 each — stackable with Grand Prizes):**
  1. **Best Agents (Rovo):** Uses `rovo:agent` and `action` modules (and optionally `rovo:skill`).
  2. **Best App with Atlassian MCP:** Exposes an MCP server via the `rovo:mcp` module.
  3. **Best Apps with Teamwork Graph Integration:** Consumes/traverses organizational context via the Teamwork Graph API (`requestTeamworkGraph`).

## 2. Judging Criteria (20% Each)
1. **Technological Implementation (20%):** Must be a genuine, working, non-trivial implementation when tested via the installation link—**no shallow LLM wrappers, no hardcoded demo paths, no fake mocked responses**.
2. **Design (20%):** Complete, coherent product experience using Atlassian Forge UI Kit (clean states, loading indicators, empty states, actionable buttons)—not a raw technical proof of concept.
3. **Potential Impact (20%):** Credible, specific solution to a real enterprise problem for regulated teams.
4. **Innovation/Idea (20%):** Novel concept ("Decision Drift Engine") that differs from generic ticket summarizers or PR reviewers.
5. **Presentation (20%):** Clear end-to-end live demo (< 5 min YouTube video) and frictionless judge installation instructions.

## 3. Hard Technical & Platform Constraints
* **100% Atlassian Forge Platform:** All backend logic, storage, and UI must run on Atlassian Forge. **Zero external servers, zero external databases.**
* **$0 AI Cost Rule:** **Do NOT use Forge LLM APIs.** They are billed and not covered by hackathon credits. All AI reasoning must run through `rovo:agent`, `rovo:mcp`, and deterministic TypeScript logic.
* **CLI & SDK Versions:**
  * Require `@forge/cli` `>= 16.1.0` on **Node.js `>= 22.23.4`** (verified on Node `v24.24.0` LTS; minimum `>= 13.3.0` for `rovo:mcp`) for live `app.rovo` metadata validation ahead of Atlassian's January 5, 2027 enforcement date (`forge lint` passes with `No issues found.`) and native `confluence:contentBylineItem` multi-product compatibility.
  * Use latest `@forge/api`, `@forge/kvs`, `@forge/resolver`, `@forge/react`, and `@forge/bridge`.
* **Rovo MCP (`rovo:mcp`) Rules:**
  * An app can declare at most **one** `rovo:mcp` module.
  * Each referenced `action` key must be unique and under 64 characters (max 50 actions).
  * External MCP endpoint format: `https://mcp.atlassian.com/forge/<APP_UUID>` (where `<APP_UUID>` is the UUID after `ari:cloud:ecosystem::app/` in `manifest.yml`).
  * External MCP exposure is **disabled by default** on every site; site admins must enable it under **Atlassian Administration → Apps → Sites → [Site] → Connected apps**.
* **Teamwork Graph (`requestTeamworkGraph`) Rules:**
  * Call via `api.asUser().requestTeamworkGraph(query, variables)` in backend functions (or `@forge/bridge` in frontend).
  * Scopes follow `read:graph:<object>:<product>` (e.g., `read:graph:user:atlassian`, `read:graph:page:confluence`, `read:graph:issue:jira`, `read:graph:team:atlassian`).
  * **Critical Gotcha:** Missing a scope for *any* object type in a traversal (including intermediate hops) **does not throw an error**—it silently returns empty results. Scope changes take ~1 minute to propagate.
  * Forge enforces a hard cap of **50 total scopes** per app. Declare only the exact scopes required.
* **Local Dev Hardware Constraint:** Developer machine has 8GB RAM (Windows 11 + WSL2). Use lightweight `forge tunnel` with Node.js—**never** spin up continuous heavy Docker containers for local development.

## 4. Production-Grade Code Standards (Mandatory for Antigravity)
* **Strict TypeScript:** `strict: true` in `tsconfig.json`. No `any` types; define explicit interfaces for all Forge Storage entities, Jira/Confluence API payloads, Teamwork Graph responses, and Rovo action inputs/outputs.
* **Modular Architecture:** Separate `src/resolvers/`, `src/services/` (Teamwork Graph, Jira, Confluence, Decision Engine), `src/storage/`, `src/actions/` (Rovo/MCP), and `src/frontend/` (Forge UI Kit).
* **Deterministic + AI Hybrid:** Core conflict detection, decision state transitions (`ACTIVE`, `EXCEPTION_REQUESTED`, `SUPERSEDED`), and audit logging must be deterministic TypeScript—never rely solely on prompt text for state integrity.
* **Graceful Error Handling & Logging:** Wrap all external API calls (`requestJira`, `requestConfluence`, `requestTeamworkGraph`) in structured `try/catch` blocks with clear, user-safe UI error states and diagnostic `console.error` logs.
* **Security & Secrets:** Never hardcode API tokens, emails, site URLs, or app IDs in source code. Keep secrets strictly in `.env.local` (gitignored) or Forge environment variables (`forge variables set`).