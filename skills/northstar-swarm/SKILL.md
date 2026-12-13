---
name: northstar-swarm
description: Run the 4-round tri-agent (Antigravity + Claude Code + Codex) continuously evolving roadmap and brainstorming swarm against a repository's Trajectory, codebase reality, and GitHub surfaces in full-auto hybrid mode via Harness SPI.
---

# Tri-Agent Continuously Evolving Roadmap Swarm (`northstar-swarm`)

When status reports `storage.wikiState: "skipped"`, use the roadmap branch and omit Wiki setup from the request. This happens automatically for private repositories on a confirmed GitHub Free plan.

Orchestrate **Antigravity (Gemini)**, **Claude (Claude Code)**, and **Codex** to audit shipped work, validate dependencies, brainstorm high-leverage possibilities, debate disagreements, and publish an updated visual Roadmap across GitHub Wiki, Issues, Discussions, Milestones, and Projects v2.

## Default Configuration

- **`AUTONOMY_MODE`**: `full-auto` (pushes `.wiki.git`, ensures standard labels, syncs Milestones, idempotent Issues for `north-star`/`critical`/`very-important`, posts `moonshot`/`maybe-later`/debate Discussions, and syncs Projects v2 when configured). Override with `wiki-auto` or `review` when requested.
- **`PEER_MODE`**: `hybrid` — discovers installed harnesses via `harness-discovery@1` SPI (`detect`), connects to live peers/rooms via `agent-messaging@1` SPI (`peers`, `rooms`, `send`), and executes headless read-only turns via `agent-invocation@0.1` SPI (`list-targets`, `invoke-turn`, `fanout`, `list-sessions`) with clean fallback to read-only CLI sessions (`claude -p` / `codex exec`) only when zero SPI invocation providers are registered.

## 4-Round Execution Protocol

### Verified hybrid execution

After readiness checks and authorization for model usage, prefer the configured `agent-invocation@0.1` provider. Call `northstar_swarm_statement` with `execute: true`, `peer_mode: "hybrid"`, the intended `autonomy_mode` and `focus_prompt`. This performs harvest, independent turns, resumed critique, merge and validation. Inspect the returned evidence, participants and registry. Do not repeat these rounds or retry an installed provider's failed turn via CLI.

For a complete verified result, go directly to Round 4 with the returned `reviewId` as `review_id` on the same MCP connection. Never pass replacement registry data. If the review lacks an ID, report partial findings and stop before publication. Missing evidence, a changed revision, conflicting votes, unresolved dependency fixes and human holds require review.

Use the manual rounds below for prompt generation, live rooms, explicit CLI coordination or the zero-provider fallback. These reports remain previews. Never represent manual coordination as a verified provider session.

### Round 0 — Recon & Two-Way Reconciliation (`recon` worker)
1. Call `northstar_status` before harvesting. Check repository permissions, Issues, Projects, Wiki, Discussions and linked open projects. If access fails, report project availability as unknown. Ask about all missing features and choices together using `preflight.prompt`, including permission to enable a wiki and create its first page where needed. Follow `northstar-init` and recheck after approved changes. Never change access or settings or create a project automatically.
2. Call `northstar_harvest` and review any updated findings. Collect:
   - `Trajectory.md` (human-owned North Stars, Non-Goals, Triggers) and `Roadmap-Registry.md`.
   - `git log` commits since `last_analyzed_sha`, merged/open PRs, and Releases.
   - GitHub Issues & Discussions with automatic two-way human-pin reconciliation (`tier:*` / `horizon:*` / `status:*` label edits and `🚀`/`👎` Discussion reactions become `human_pin: true`).
   - Milestones and GitHub Projects v2 list.
3. Use the status result for harness discovery, messaging and invocation. When `PEER_MODE != cli-only` and `environment.messaging.connected` is true, query active peers and rooms via `agent-messaging@1` (`peers`, `rooms`).

### Round 1 — Independent Parallel Generation (Zero Groupthink)
Call `northstar_swarm_statement` to generate the tailored Round 1 prompts, then run all three perspectives in parallel with the identical Reality Dossier:

1. **Claude (`claude-strategist`) — Trajectory Architect & Product Visionary:**
   - **Primary (SPI):** Deliver via `agent-messaging@1` (`send`) to a live Claude peer if connected, OR invoke via `agent-invocation@0.1` (`invoke-turn` / `fanout` with `target: "claude"`, `readOnly: true`).
   - **Zero-Provider Fallback (when no `agent-invocation@0.1` provider is installed):**
     ```bash
     claude -p --session-id "$SESSION_UUID" \
       --allowedTools "Read,Grep,Glob,Bash(git log *),Bash(git status *)" \
       --output-format json "$CLAUDE_R1_PROMPT"
     ```
   - Focus: North Star progress, emergent capabilities unlocked by recent PRs, `revisit_trigger` checks on `maybe-later` / `moonshot` steps, and Trajectory Drift detection.
2. **Codex (`codex-auditor`) — Engineering Reality & Dependency Critic:**
   - **Primary (SPI):** Deliver via `agent-messaging@1` (`send`) to a live Codex peer if connected, OR invoke via `agent-invocation@0.1` (`invoke-turn` / `fanout` with `target: "codex"`, `readOnly: true`).
   - **Zero-Provider Fallback (when no `agent-invocation@0.1` provider is installed):**
     ```bash
     codex exec --ignore-user-config -s read-only -c model_reasoning_effort='"medium"' -o /tmp/northstar-codex-r1.md "$CODEX_R1_PROMPT"
     ```
   - Focus: Verify `exit_criteria` in actual code/commits before marking any step `shipped`, uncover hidden prerequisites, pressure-test effort/risk estimates, and reject Non-Goal violations.
3. **Antigravity (`antigravity-explorer`) — Possibilities & Ecosystem Explorer:**
   - Focus: Divergent `moonshot` and `maybe-later` bets (each with an explicit `revisit_trigger`), synergy links across steps, GitHub/ecosystem opportunities, and 1–2 respectful "Challenge the Trajectory" questions.

### Round 2 — Adversarial Cross-Critique Debate
Share a compact digest of Round 1 outputs across all three agents by resuming the exact same sessions:
- **Primary (SPI):** Resume via `agent-invocation@0.1` (`invoke-turn` passing `sessionId`, discovered via `list-sessions` if needed) OR continue in the `agent-messaging@1` room (`send` / `rooms`).
- **Zero-Provider Fallback:** `claude -p --resume "$SESSION_UUID" --allowedTools "Read,Grep,Glob" --output-format json "$ROUND2_PROMPT"` and `codex exec resume --ignore-user-config -c model_reasoning_effort='"low"' <SESSION_ID> -o /tmp/northstar-codex-r2.md "$ROUND2_PROMPT"`.
- Antigravity: reviews Claude + Codex proposals and maps synergies.

Each agent votes `ENDORSE | REFINE | DEFER_MAYBE_LATER | REJECT_NON_GOAL | ESCALATE_TO_HUMAN` with concise reasoning and dependency fixes. Never flatten genuine 2-vs-1 disagreements — mark them `split-needs-human`.

### Round 3 — Deterministic Merge, Validation & Rendering
1. Call `northstar_merge` to merge accepted proposals and consensus verdicts into `Roadmap-Registry.md` while preserving every `human_pin: true` field.
2. Call `northstar_validate` to assert zero schema errors, zero dependency cycles, and zero secret/personal-path leaks (routes through the `dlp-sanitizer@0.1` SPI pipeline fail-closed when configured, falling back cleanly to built-in regex hygiene).
3. Call `northstar_render` to inspect generated Mermaid DAGs, Quadrant Matrix, North Star Scorecard, and `Roadmap-Ideas.md`.

### Round 4 — Safe Multi-Surface GitHub Sync
Only proceed with a verified `review_id`. Keep that ID and the project selection unchanged between preview and publication.
1. Recheck readiness and preview `northstar_sync` with `dry_run: true` and the intended project selector. For full sync use `project_number` as a string of digits or `"auto"` for exactly one eligible open linked project. Omit it or use `"none"` to skip enrollment. Resolve a failed selection before retrying. Use `allow_partial: true` only after explicit acceptance of the listed optional gaps. Required blockers still apply.
2. On authorized publication, repeat the agreed settings and report only actual transport and votes. Verify issue and discussion links and confirm project membership for existing and newly created issues. Report any failed additions.
3. Report a crisp executive briefing to the user: Wiki URLs, newly verified shipped items, newly created/updated Issues & Discussions, resurfaced `maybe-later` triggers, and any `split-needs-human` decisions.
