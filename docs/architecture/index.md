# Architecture

## Core Guides

- [Universal GitHub Wiki Contract](wiki-contract.md) — Standard flat layout in `<repo>.wiki.git` across every repository
- [Tri-Agent Swarm Protocol](tri-agent-swarm.md) — Hybrid `agent-bus` and session-resumed CLI orchestration across Antigravity, Claude Code, and Codex
- [Event-Driven Webhook Router](webhook-router.md) — Cloudflare-Worker-native EIP Content-Based Router that kickstarts agents and fast-path syncs
- [Agent Bus Extension Integration](agent-bus-extension.md) — Attach Northstar via `agent-bus`'s SubprocessExtension & WebhookExtension without touching `agent-bus` core
- [Design Patterns & Strict TypeScript](patterns.md) — Browser-native strict TypeScript, Gang of Four, Enterprise Integration Patterns, and Atomic Design
- [Native Roadmap Provider](native-provider.md) — Self-contained, read-only macOS binary that answers roadmap requests with invented data
