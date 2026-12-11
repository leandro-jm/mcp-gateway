# @mcp-gateway/events

Protocol logic for the MCP Events extension (`io.modelcontextprotocol/events`, ADR-032): totally ordered positions, opaque signed cursors bound to a tenant and subject, the read window (settle delay, `maxAgeMs` floor and replay ceiling with `truncated`) and the server bounds for `maxEvents`, `nextPollMs` and `heartbeatMs`.

Pure package: no I/O (enforced by ESLint). The `events/*` handlers, the approval event source and the push hub live in `apps/gateway/src/mcp/events`.

Part of the [mcp-gateway](../../README.md) monorepo; internal and not published to npm. Licensed under [Apache-2.0](../../LICENSE).
