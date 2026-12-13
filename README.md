# northstar

Autonomous tri-agent (**Google Antigravity**, **Claude Code**, and **OpenAI Codex**) roadmap, trajectory, and event-driven webhook routing plugin backed by GitHub Wikis, Issues, Discussions, Milestones, and Projects v2.

**Documentation:** [northstar.helms.ai/docs](https://northstar.helms.ai/docs) · [Knowledge Graph](https://northstar.helms.ai/docs/graph) · [`/llms.txt`](https://northstar.helms.ai/llms.txt)

## Install

### Claude Code

```bash
/plugin install northstar --marketplace ryanhelms/marketplace
```

Or via CLI:

```bash
claude plugin marketplace add ryanhelms/marketplace
claude plugin install northstar@ryanhelms
```

### OpenAI Codex

```bash
codex plugin marketplace add https://github.com/ryanhelms/marketplace
```

Then enable `northstar@ryanhelms` via `/plugins`.

### Google Antigravity

Copy `plugins/northstar` from `ryanhelms/marketplace` (or this repo's runtime files) into `~/.gemini/config/plugins/northstar`. Native `.antigravity-plugin/plugin.json` and `mcp_config.json` are included.

## What Northstar Provides

- **GitHub preflight:** Start with [the read-only setup check](docs/reference/mcp-and-cli.md#github-preflight). Review missing features and permissions together before publishing. Choose a linked GitHub project for roadmap issues or skip enrollment.
- **Universal GitHub Wiki Standard:** Canonical `_Sidebar.md`, human-owned `Trajectory.md`, deterministic `Roadmap.md` (Mermaid dependency DAG + Quadrant Matrix + North Star Scorecard), `Roadmap-Registry.md` SSOT, `Roadmap-Ideas.md`, and `Roadmap-Log.md`.
- **Tri-Agent Swarm Protocol (`full-auto` hybrid default):** 4-round Scatter-Gather & Cross-Critique across Antigravity, Claude Code, and Codex via Harness SPI (`harness-discovery@1`, `agent-messaging@1`, `agent-invocation@0.1`, `dlp-sanitizer@0.1`) with clean CLI fallbacks, plus `context-provider@1` SessionStart integration.
- **Two-Way GitHub Steering:** Syncs Labels, Milestones, idempotent Issues (`<!-- roadmap-id: rm-NNN -->`), Discussions (`🚀`/`👎` reactions), and Projects v2 while protecting `human_pin: true`.
- **Event-Driven EIP Webhook Router & `agent-bus` Extension Bridge:** Browser/Cloudflare-Worker-native Web Crypto HMAC-SHA256 webhook router + native `agent-bus` `SubprocessExtension` (`node scripts/northstar.mts extension`) without modifying `agent-bus` core.
- **Browser-Native Strict TypeScript + Atomic Design:** Zero runtime dependencies; shared isomorphic `lib/core/*.mts` powering Node 24 CLI/MCP, Cloudflare Workers, and the interactive Atomic Design workbench on `northstar.helms.ai`.

## Development

```bash
npm run typecheck
npm test
npm run validate
npm run check:rules
npm run validate:deploy
npm run hooks:install
NODE_AUTH_TOKEN=$(gh auth token) npm --prefix site install && npm run site:test
```
