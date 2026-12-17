# Changelog

All notable changes to this project are documented here.
The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project uses [Semantic Versioning](https://semver.org/spec/v2.0.0.html). All packages share one version (ADR-019).

## [Unreleased]

### Added
- A held call's result carries the approval state in `_meta["io.github.leandro-jm.mcp-gateway/approval"]` (`status`, `approvalId`, `url`, `expiresAt`, `subscribe`), so chat hosts can render it without parsing the model-facing text (ADR-031 addendum).
- New `cuit` value detector (category `documento`) for Argentine CUIT and CUIL numbers in the formatted form `XX-XXXXXXXX-X`, with prefix and check digit validation.
- Server-side tool effect and human approval (ADR-031).
  - Every tool has an effect, `read`, `write`, `external`, `destructive` or `financial`. The crawler classifies it from the `x-mcp-effect` extension, the HTTP method and verbs in the operation id and path (en, pt, es); owners may raise it and admins may also lower it. The MCP annotations clients see are derived from it, and policies select it with `effect:<effect>`. A drift that raises the effect disables the tool.
  - New policy rule effect `require_approval` (`conditions.approval`: approver `self` or a `role`, `ttlSec`). It never grants access: when other rules allow the call, the call is held until a person approves it. The agent gets a link to the Admin UI and repeats the call with the same arguments. An approval covers one call, bound to the requester, the tool version and the arguments, and expires.
  - Admin API `/approvals` (decisions need a session token, so an agent cannot approve itself; role approvals need someone other than the requester) and an Admin UI **Approvals** page with a pending count. People with only the `agent` role can now sign in to the Admin UI, where they see Approvals and Tokens.
  - A confirmation from a plan view (ADR-022) counts as a `self` approval. Composite tools carry the approval of their steps. The call event has an `approval` summary without arguments, there is a new `mcp_approvals_total` metric, and the maintenance job expires and prunes requests.
  - New `ADMIN_UI_URL` variable for the approval link (defaults to `PUBLIC_URL`) and tenant setting `approvals.maxPendingPerSubject` (default 20). Migrations `0027_tool_effect`, `0028_policy_require_approval` and `0029_approvals`.
- MCP events for approvals (ADR-032), on the [`io.modelcontextprotocol/events`](https://modelcontextprotocol.io/extensions/events/overview) extension (Beta, SEP-3415).
  - One event, `gateway_approval_updated`, tells the requester that an approval was approved, rejected or expired. The payload has the approval id, status, tool name, times and Admin UI link, never the arguments, preview or decision note. An optional `approvalId` argument narrows it to one request.
  - `events/list`, `events/poll` and `events/stream` for 2026-07-28 clients on `/mcp`, `/mcp/omni` and `/mcp/s/:slug`, advertised in `server/discover` only when the tenant turns events on. Events are derived from the approval requests themselves (no new table), behind opaque cursors signed with a key derived from the tenant data key.
  - Push streams wake up through Redis pub/sub (one connection per replica, targeted at the requester), send heartbeats, revalidate the token and tenant on every heartbeat, and end with the final result on shutdown. Limits per subject and per replica (`EVENTS_MAX_STREAMS_PER_REPLICA`, default 2000) and a poll budget answer `ResourceExhausted`.
  - Tenant settings `events` (`enabled`, off by default; `pollIntervalMs`, `pollsPerMinute`, `maxStreamsPerSubject`), the Admin API `/settings/events` and an **Events** tab in Settings.
  - A held call tells a client that declared the extension that it can subscribe to the event (`details.subscribe`) instead of retrying.
  - New `event` call-event kind and the `mcp_events_delivered_total`, `mcp_event_streams_active` and `mcp_events_lag_seconds` metrics. The example client is `examples/events-client.ts`, and the hub load test is in `docs/perf/events-hub-2026-12-08.md`.
  - Proxies in front of the gateway need an idle timeout above the heartbeat (`docs/deploy.md`).

### Changed
- **Behavior change:** an OpenAPI import (preview, new source or merge) is refused above `IMPORT_MAX_OPERATIONS` operations (default 5000). Reading the spec and generating its tools run on the event loop, and a 4 MB JSON spec froze the gateway for every tenant for about 3.5 s; cURL, Postman and HAR imports keep their limit of 500.
- **Behavior change:** after the upgrade, the crawler reclassifies OpenAPI tools on their next crawl, silently, without disabling them. Tools reclassified as `external`, `destructive` or `financial` (for example `POST /payments` or `POST /emails`) are no longer covered by a generic allow such as `*`. They need an explicit allow, by name, by a pattern with at least three literal characters or by an `effect:` selector. Review your policies with the simulator before upgrading.

### Fixed
- A masked CUIT keeps its shape (`**-****5678-*`) instead of collapsing to `***`, like the other documents, and a `cuit` or `cuil` field name now redacts an unformatted CUIT the same way `cpf` does.

## [0.2.0] - 2026-11-18

### Added
- Landing page (`apps/site`) in English, Portuguese and Spanish, published to GitHub Pages (ADR-020).
- MCP protocol revision 2026-07-28 (stateless, per-request envelope) on every MCP endpoint, served next to 2025-era clients (ADR-021). Client name, version and capabilities from the envelope feed the call identity.
- Generative UI on tool results via MCP Apps (ADR-022): per-tool views (table, chart, card, form, confirmation plan, map, diagram) from `@mcp-ui-kit`, inferred by the crawler and activated in the Admin UI; tenant appearance (accent, chart palette, basemap) with a contrast and color-blindness gate; `ui://mcp-gateway/*` resources; destructive tools with a plan view require a one-time human confirmation from 2026-07-28 clients with UI. Playground can simulate an MCP Apps client.
- Public multi-arch (`linux/amd64`, `linux/arm64`) images on Docker Hub: `leandrojm/mcp-gateway`, `leandrojm/mcp-gateway-crawler` and `leandrojm/mcp-gateway-admin-ui`, published by CI on `v*` tags and by `pnpm docker:publish` (`scripts/docker-publish.sh`). `pnpm docker:build` builds them locally to try the production stack.
- Portainer guide in `docs/deploy.md`: web editor, Git repository and webhook modes, first admin from the container console.
- First-run setup in the Admin UI (ADR-024): on an instance without users, a setup screen guarded by the new `SETUP_TOKEN` variable creates the platform admin and the first tenant and signs in. A platform admin without tenants now gets a "create the first tenant" form instead of a dead end.
- Admin UI **Tenants** page for the platform admin: create, rename, suspend/reactivate, switch to and remove tenants.
- Optional decision-model tool router (ADR-025), off by default (`TOOL_ROUTER_ENABLED`, then per tenant and per point): reranks Omni `search_tools`, shortlists `tools/list` by an agent intent (`mcp-gateway-intent` header or request `_meta`) and gates risky `tools/call` before the upstream. Providers: OpenAI Decisions API and TypeSafe Jev (experimental) through one adapter (`@mcp-gateway/tool-router`). It only narrows what the policy allows, falls back to the previous behavior on any failure, sends PII-redacted text only, and records its decisions in the call event (`plugins`, `gate`) and in `mcp_router_*` metrics. New Admin API `/settings/tool-router` (+ `/provider`, `/test`), Admin UI **Settings → Tool router** tab, migration `0024_tenant_decision_settings`.
- OAuth 2.1 for MCP clients (ADR-030), off by default (`OAUTH_ENABLED`, then per tenant in **Settings → App connections**): apps such as Claude.ai, ChatGPT and IDEs connect with the person's own account instead of a pasted token.
  - The gateway is the authorization server of MCP spec 2026-07-28. It publishes Protected Resource Metadata for each MCP endpoint (RFC 9728) and authorization server metadata (RFC 8414), and the 401 challenge points to them.
  - Public clients only, with PKCE `S256`. Apps register through Client ID Metadata Documents, fetched through the SSRF guard, or through dynamic registration (RFC 7591, `OAUTH_DCR_ENABLED`). Redirect URIs match exactly, except the port on loopback. Responses carry `iss` (RFC 9207), and resources are limited to the gateway (RFC 8707).
  - Server-rendered login and consent pages in en, pt-BR and es. They have no scripts, a strict CSP, are bound to the browser and carry a CSRF token. The consent page warns about local and self-registered apps, and an existing grant skips it.
  - Tokens are opaque and stored as hashes, like the API tokens: `mgw_` access tokens tied to a grant and rotating `mgr_` refresh tokens (`offline_access`). A code or refresh token redeemed twice revokes the grant. Revocation follows RFC 7009.
  - Policies see the app as `oauth:<host>` (verified host) or `oauth:dcr:<id>`. OAuth tokens never reach the Admin API.
  - Tenants choose between an allowlist (default, empty admits no app) and any app, and may shorten the token lifetimes. People see and disconnect their apps in **Tokens → Connected apps**; tenant admins see everyone's; platform admins can disable an app everywhere. Disabling a person or resetting their password disconnects their apps.
  - New `@mcp-gateway/oauth` pure package, migration `0026_oauth`, `mcp_oauth_*` metrics and the `McpOAuthSecretReuse` alert. The Admin UI nginx forwards `/oauth/` and `/.well-known/oauth-` without its own CSP.
- Admin UI **Getting started** guide (ADR-023): what the gateway is, an eight-step checklist up to the first agent call with auto-detected progress, how-to and examples for each step, optional next steps and a glossary. The home page opens it while essential steps are pending. `GET /admin/v1/me` now returns `publicUrl`.
- Agent benchmark harness (ADR-027) in `apps/bench` (`@mcp-gateway/bench`). It measures task success, latency and cost when an agent uses a large catalog directly or through the gateway's discovery modes (Omni, Omni with rerank and intent shortlist). It talks to any installation over HTTP only, with an 80-task answer key and Wilson 95% intervals. The first run, on a 162-tool API with Claude Haiku 5.5, is in [`docs/perf/agent-bench-2026-11-04.md`](docs/perf/agent-bench-2026-11-04.md): Omni cut tool-definition tokens from 108k to 1.5k per call and cost per task by 12.9×, while task success went from 99% to 91%.

### Changed
- Runtime moved from Node 22 to Node 26 LTS (ADR-028): `engines.node >= 26`, `.nvmrc`, `node:26-alpine` images, CI and the `tsup` target. CI actions bumped to their Node 24 runtime majors (`actions/checkout@v7`, `actions/setup-node@v7`, `pnpm/action-setup@v6`, Docker actions), removing the Node 20 deprecation warnings.
- MCP SDK moved from `@modelcontextprotocol/sdk` 1.x to `@modelcontextprotocol/server` / `@modelcontextprotocol/node` 2.x.
- `resources/read` of a missing or expired artifact now answers `-32602` with `data.uri` (was `-32002`), as the 2026-07-28 revision requires.
- `/mcp/omni` dynamic sessions remain available to 2025-era clients only; 2026-07-28 clients get the static mode.
- **Breaking (deploy):** the production compose now takes `IMAGE_NAMESPACE` (default `leandrojm`, Docker Hub) instead of `IMAGE_PREFIX`. GHCR images were renamed to the same scheme: `ghcr.io/leandro-jm/mcp-gateway`, `mcp-gateway-crawler` and `mcp-gateway-admin-ui` (were `ghcr.io/leandro-jm/mcp-gateway/{gateway,crawler,admin-ui}`).
- `@mcp-ui-kit/*` is consumed from npm instead of a sibling checkout, so the repo builds (and its images build) on its own.
- MinIO image: `cgr.dev/chainguard/minio` in the compose files and tests, since `minio/minio` was removed from Docker Hub.
- CI also publishes the `main` channel (`main` and `sha-<commit>` tags) to Docker Hub on every push to main, and an optional `deploy` job redeploys a Dokploy compose service through its API once the images are pushed. The production compose pulls the app images on every deploy (`pull_policy: always`), so `TAG=main` or `latest` always gets the current image.
- Admin UI top bar: the whole tenant crumb opens the switcher, and it only looks clickable when there is another tenant to switch to; the `Gateway` crumb is now a plain label.
- Admin UI charts now use Apache ECharts (ADR-028, replacing ADR-018), tree-shaken and lazy-loaded. Changes on the chart screens:
  - Every chart follows the light/dark theme live and still flips to a table.
  - Charts have crosshair tooltips, zoom on long series and clickable legends.
  - Separate latency and call-volume charts, with trend sparklines on the SRE cards.
  - A usage × error-rate scatter that filters the tools table, and per-agent adoption as stacked bars.
  - Drift impact and volume anomalies shown as before → after charts.
  - A force-directed co-usage graph you can zoom and drag.
  - A true per-call waterfall, with the gateway overhead shown apart.
  - A clickable session timeline that follows the replay.
  - The dark-mode chart palette was re-stepped for contrast and color-blind separation.
- Admin UI tables are paginated (ADR-029): a shared pager with range, page size (remembered per browser) and numbered pages. Audit pages on the server (it no longer stops at 200 events), Calls pages over its cursor instead of "Load more", and the other lists page in the browser. Projections only loads the projections of the visible page.
- Admin UI shows skeletons while data loads (tables, dashboards, drawers, settings and the page itself) instead of blank areas, and "no items" messages only appear once loading is done.
- New visual language for the Admin UI and the landing page (ADR-026, replacing the look of ADR-005): neutral zinc palette with a monochrome accent (color only for state), Geist and Geist Mono fonts, rounded cards with a soft shadow, sentence-case headings and status pills with a dot. The Admin UI shell now has a full-height sidebar with the brand and labeled groups (Operate, Configure, Manage), a top bar with `tenant / current page` breadcrumb and an account menu, and a horizontal nav under 960px. Light and dark themes keep the same selector, with dark as the default.
- Landing page repositioned around governing every MCP server in the company (control plane): new hero diagram, problem, pillars, servers, sources and generative UI sections, agent benchmark numbers, OAuth and setup-screen quickstart, and recaptured Admin UI screenshots (ADR-020).

### Fixed
- FinOps view: the token savings of the tool router shortlist (ADR-025) now count in the hourly rollups (new mechanism `shortlist`, metric `tokens_saved_shortlist`, "Without the gateway" total and per-mechanism chart), and the per-client, per-agent and per-subject "Saved" column includes the Omni and shortlist savings of `tools/list`, matching the cards. Migration `0025_shortlist_savings` adds the column and recomputes the rollups that still have raw call events.
- Single-file landing page build now embeds the Geist Sans font.

## [0.1.0] - 2026-10-04

First public release.

### Added
- Multi-tenant registry of sources, virtual servers and tools, with an Admin API (`/admin/v1`).
- OpenAPI crawler that generates agent-friendly tools (disabled by default) and detects drift; multi-format API import.
- MCP data plane over Streamable HTTP: `/mcp`, `/mcp/omni` (incremental discovery via `search_tools` / `get_tool_schema` / `call_tool`) and self-service virtual servers at `/mcp/s/:slug`.
- Credential vault and token manager for upstreams (client credentials, password, API key, static bearer).
- Opaque API tokens and users in Postgres, plus per-tenant/role/client/tool policies with default deny.
- PII redaction engine with Brazilian detectors (CPF, CNPJ, PIS, …) and mask/hash/drop/tokenize strategies.
- Response projection (JSONPath include/exclude, array and byte limits, agent `_fields`).
- Composite tools (JSONata), manual tools and a natural-language composer backed by the tenant's LLM.
- Large responses as artifacts (`artifact://`) with partial reads, and a generated TypeScript SDK for code-mode agents.
- Agent observability: one `CallEvent` per call feeding audit, Prometheus metrics, OpenTelemetry traces and analytics; call explorer, trajectories and `/mcp/observability`.
- React Admin UI with i18n (`en`, `pt-BR`, `es`).
- Docker images for gateway, crawler and Admin UI; production compose file and deployment guide.

[Unreleased]: https://github.com/leandro-jm/mcp-gateway/compare/v0.2.0...HEAD
[0.2.0]: https://github.com/leandro-jm/mcp-gateway/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/leandro-jm/mcp-gateway/releases/tag/v0.1.0
