import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {
  DEFAULT_WEBHOOK_RULES,
  REPOSITORY_DISPATCH_EVENT_TYPE,
  SUPPORTED_WEBHOOK_GITHUB_ACTIONS,
  WebhookBurstAggregator,
  WebhookProcessor,
  createWebhookFetchHandler,
  signGitHubSignature256,
  type WebhookGitHubAction,
} from '../lib/core/webhook-router.mts';
import { createEmptyRegistry, normalizeStep, type RoadmapRegistry } from '../lib/core/types.mts';
import {
  WEBHOOK_ACTION_HANDLERS,
  executeWebhookDispatches,
  parseWebhookDispatchEnvelope,
  type WebhookActionRuntimePort,
} from '../lib/runtime/webhook-actions.mts';

test('WebhookProcessor verifies Web Crypto HMAC-SHA256, deduplicates deliveries, and blocks bot loops', async () => {
  const secret = 'test-webhook-signing-secret';
  const processor = new WebhookProcessor({ webhookSecret: secret });

  const payload = {
    repository: { full_name: 'Helms-AI/northstar' },
    sender: { login: 'ryanhelms', type: 'User' },
    pages: [{ page_name: 'Trajectory', title: 'Trajectory', action: 'edited' }],
  };
  const rawBody = JSON.stringify(payload);
  const validSig = await signGitHubSignature256(rawBody, secret);

  // Bad signature fails closed -> dead-letter
  const rejected = await processor.process({
    event: 'gollum',
    deliveryId: 'del-bad-1',
    signature256: 'sha256=deadbeef',
    rawBody,
    payload,
  });
  assert.equal(rejected.ok, false);
  assert.equal(rejected.dispatches[0]?.target, 'dead-letter');

  // Valid Trajectory edit -> wakes agent-bus + full tri-agent swarm + Antigravity
  const accepted = await processor.process({
    event: 'gollum',
    deliveryId: 'del-ok-1',
    signature256: validSig,
    rawBody,
    payload,
  });
  assert.equal(accepted.ok, true);
  assert.equal(accepted.accepted, true);
  assert.equal(accepted.ruleMatched, 'wiki-trajectory-updated');
  assert.ok(accepted.dispatches.some((d) => d.target === 'tri-agent-swarm'));
  assert.ok(accepted.dispatches.some((d) => d.target === 'agent-bus-room'));

  // Duplicate delivery ID ignored idempotently
  const dup = await processor.process({
    event: 'gollum',
    deliveryId: 'del-ok-1',
    signature256: validSig,
    rawBody,
    payload,
  });
  assert.equal(dup.duplicate, true);
  assert.equal(dup.dispatches.length, 0);

  // Bot-authored echo filtered by anti-loop Message Filter
  const botPayload = {
    action: 'labeled',
    repository: { full_name: 'Helms-AI/northstar' },
    sender: { login: 'github-actions[bot]', type: 'Bot' },
    label: { name: 'tier:critical' },
    issue: { number: 7, body: '<!-- roadmap-id: rm-001 -->' },
  };
  const botRaw = JSON.stringify(botPayload);
  const botSig = await signGitHubSignature256(botRaw, secret);
  const botDecision = await processor.process({
    event: 'issues',
    deliveryId: 'del-bot-1',
    signature256: botSig,
    rawBody: botRaw,
    payload: botPayload,
  });
  assert.equal(botDecision.filteredBotLoop, true);
  assert.equal(botDecision.dispatches.length, 0);
});

test('WebhookProcessor routes human pins, closed issues, @northstar commands, PR merges, and releases', async () => {
  const processor = new WebhookProcessor();

  const labelPin = await processor.process({
    event: 'issues',
    deliveryId: 'd1',
    rawBody: '{}',
    payload: {
      action: 'labeled',
      repository: { full_name: 'Helms-AI/northstar' },
      sender: { login: 'ryanhelms', type: 'User' },
      label: { name: 'tier:north-star' },
      issue: { number: 9, body: '<!-- roadmap-id: rm-004 -->', labels: [{ name: 'roadmap:step' }] },
    },
  });
  assert.equal(labelPin.ruleMatched, 'issue-human-pin-label-change');
  assert.equal(labelPin.dispatches[0]?.target, 'github-fast-path-sync');

  const closedIssue = await processor.process({
    event: 'issues',
    deliveryId: 'd2',
    rawBody: '{}',
    payload: {
      action: 'closed',
      repository: { full_name: 'Helms-AI/northstar' },
      sender: { login: 'ryanhelms', type: 'User' },
      issue: { number: 9, body: '<!-- roadmap-id: rm-004 -->' },
    },
  });
  assert.equal(closedIssue.ruleMatched, 'tracked-issue-closed-verify-shipped');
  assert.equal(closedIssue.dispatches[0]?.target, 'codex-reality-auditor');

  const mentionPromote = await processor.process({
    event: 'issue_comment',
    deliveryId: 'd3',
    rawBody: '{}',
    payload: {
      action: 'created',
      repository: { full_name: 'Helms-AI/northstar' },
      sender: { login: 'ryanhelms', type: 'User' },
      issue: { number: 10, body: '<!-- roadmap-id: rm-005 -->' },
      comment: { body: '@northstar promote this to now' },
    },
  });
  assert.equal(mentionPromote.dispatches[0]?.target, 'github-fast-path-sync');

  const releasePub = await processor.process({
    event: 'release',
    deliveryId: 'd4',
    rawBody: '{}',
    payload: {
      action: 'published',
      repository: { full_name: 'Helms-AI/northstar' },
      sender: { login: 'ryanhelms', type: 'User' },
      release: { tag_name: 'v0.2.0' },
    },
  });
  assert.equal(releasePub.ruleMatched, 'release-published-horizon-swarm');
  assert.ok(releasePub.dispatches.some((d) => d.target === 'tri-agent-swarm'));

  // Burst aggregator batches merged PRs
  const aggregator = new WebhookBurstAggregator(60_000);
  const prMerge = await processor.process({
    event: 'pull_request',
    deliveryId: 'd5',
    rawBody: '{}',
    payload: {
      action: 'closed',
      repository: { full_name: 'Helms-AI/northstar' },
      sender: { login: 'ryanhelms', type: 'User' },
      pull_request: { number: 33, title: 'feat: add sync', merged: true },
    },
  });
  const firstAction = prMerge.dispatches[0]!;
  assert.equal(firstAction.target, 'debounce-aggregator');
  assert.equal(aggregator.enqueue(firstAction, 1000).readyToFlush, false);
  assert.equal(aggregator.enqueue(firstAction, 70_000).readyToFlush, true);
  assert.equal(aggregator.flush('Helms-AI/northstar').length, 2);
});

test('createWebhookFetchHandler handles Web-Standard Request/Response for Cloudflare Workers', async () => {
  const secret = 'worker-secret-123';
  let dispatched = 0;
  const handler = createWebhookFetchHandler({
    webhookSecret: secret,
    onDispatch: () => {
      dispatched += 1;
    },
  });

  const body = JSON.stringify({
    action: 'published',
    repository: { full_name: 'Helms-AI/northstar' },
    sender: { login: 'ryanhelms', type: 'User' },
    release: { tag_name: 'v1.0.0' },
  });
  const sig = await signGitHubSignature256(body, secret);
  const res = await handler(
    new Request('https://northstar.helms.ai/webhook', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-github-event': 'release',
        'x-github-delivery': 'worker-del-1',
        'x-hub-signature-256': sig,
      },
      body,
    }),
  );
  assert.equal(res.status, 202);
  assert.equal(dispatched, 1);

  const methodNotAllowed = await handler(new Request('https://northstar.helms.ai/webhook', { method: 'GET' }));
  assert.equal(methodNotAllowed.status, 405);
});

test('WebhookProcessor routes projects_v2_item board changes with HMAC, deduplication, and anti-loop filter', async () => {
  const secret = 'projects-v2-secret';
  const processor = new WebhookProcessor({ webhookSecret: secret });

  const editedPayload = {
    action: 'edited',
    repository: { full_name: 'acme/widget' },
    sender: { login: 'alice', type: 'User' },
    projects_v2_item: {
      node_id: 'PVTI_100',
      project_node_id: 'PVT_1',
      content_node_id: 'I_42',
      content_type: 'Issue',
    },
    changes: {
      field_value: {
        field_name: 'Iteration',
        field_type: 'iteration',
        from: { title: 'Cycle 1' },
        to: { title: 'Cycle 2' },
      },
    },
  };
  const editedRaw = JSON.stringify(editedPayload);
  const editedSig = await signGitHubSignature256(editedRaw, secret);

  const badSig = await processor.process({
    event: 'projects_v2_item',
    deliveryId: 'pv2-bad-1',
    signature256: 'sha256=bad',
    rawBody: editedRaw,
    payload: editedPayload,
  });
  assert.equal(badSig.ok, false);
  assert.equal(badSig.ruleMatched, 'signature-rejected');

  const accepted = await processor.process({
    event: 'projects_v2_item',
    deliveryId: 'pv2-ok-1',
    signature256: editedSig,
    rawBody: editedRaw,
    payload: editedPayload,
  });
  assert.equal(accepted.ok, true);
  assert.equal(accepted.accepted, true);
  assert.equal(accepted.ruleMatched, 'project-v2-item-updated');
  assert.deepEqual(
    accepted.dispatches.find((d) => d.target === 'github-fast-path-sync')?.githubActions,
    ['sync-project-v2'],
  );
  assert.ok(accepted.dispatches.some((d) => d.target === 'agent-bus-room'));

  const dup = await processor.process({
    event: 'projects_v2_item',
    deliveryId: 'pv2-ok-1',
    signature256: editedSig,
    rawBody: editedRaw,
    payload: editedPayload,
  });
  assert.equal(dup.duplicate, true);
  assert.equal(dup.dispatches.length, 0);

  // Bot-authored projects_v2_item change is suppressed by anti-loop filter
  const botPayload = { ...editedPayload, sender: { login: 'northstar[bot]', type: 'Bot' } };
  const botRaw = JSON.stringify(botPayload);
  const botDecision = await processor.process({
    event: 'projects_v2_item',
    deliveryId: 'pv2-bot-1',
    signature256: await signGitHubSignature256(botRaw, secret),
    rawBody: botRaw,
    payload: botPayload,
  });
  assert.equal(botDecision.filteredBotLoop, true);
  assert.equal(botDecision.dispatches.length, 0);

  // Pure manual reorder and DraftIssue items are ignored (noop)
  for (const [id, payload] of [
    ['pv2-reorder', { ...editedPayload, action: 'reordered' }],
    ['pv2-draft', { ...editedPayload, projects_v2_item: { ...editedPayload.projects_v2_item, content_type: 'DraftIssue' } }],
  ] as const) {
    const raw = JSON.stringify(payload);
    const decision = await processor.process({
      event: 'projects_v2_item',
      deliveryId: id,
      signature256: await signGitHubSignature256(raw, secret),
      rawBody: raw,
      payload,
    });
    assert.equal(decision.accepted, false);
    assert.equal(decision.ruleMatched, 'unmatched-noop');
  }

  // Org-level projects_v2_item without repository fails closed
  const noRepoPayload = {
    action: 'edited',
    sender: { login: 'alice', type: 'User' },
    projects_v2_item: { node_id: 'PVTI_101', content_type: 'Issue' },
  };
  const noRepoRaw = JSON.stringify(noRepoPayload);
  const noRepo = await processor.process({
    event: 'projects_v2_item',
    deliveryId: 'pv2-norepo-1',
    signature256: await signGitHubSignature256(noRepoRaw, secret),
    rawBody: noRepoRaw,
    payload: noRepoPayload,
  });
  assert.equal(noRepo.ok, false);
  assert.equal(noRepo.ruleMatched, 'missing-repository');
});

test('WebhookProcessor routes sub_issues link and completion changes with anti-loop and tracking checks', async () => {
  const secret = 'sub-issues-secret';
  const processor = new WebhookProcessor({ webhookSecret: secret });

  const linkPayload = {
    action: 'sub_issue_added',
    repository: { full_name: 'acme/widget' },
    sender: { login: 'alice', type: 'User' },
    parent_issue: { number: 15, body: '<!-- roadmap-id: rm-010 -->', labels: [{ name: 'roadmap:step' }] },
    sub_issue: { number: 23, body: '<!-- roadmap-id: rm-023 -->', state: 'open' },
  };
  const linkRaw = JSON.stringify(linkPayload);
  const linkDecision = await processor.process({
    event: 'sub_issues',
    deliveryId: 'sub-link-1',
    signature256: await signGitHubSignature256(linkRaw, secret),
    rawBody: linkRaw,
    payload: linkPayload,
  });
  assert.equal(linkDecision.ok, true);
  assert.equal(linkDecision.accepted, true);
  assert.equal(linkDecision.ruleMatched, 'sub-issue-hierarchy-updated');
  const syncDispatch = linkDecision.dispatches.find((d) => d.target === 'github-fast-path-sync');
  assert.equal(syncDispatch?.stepId, 'rm-023');
  assert.deepEqual(syncDispatch?.githubActions, ['harvest-roadmap']);
  assert.ok(linkDecision.dispatches.some((d) => d.target === 'agent-bus-room'));

  // Sub-issue completion also wakes codex-reality-auditor to verify exit criteria
  const completePayload = {
    ...linkPayload,
    action: 'sub_issue_completed',
    sub_issue: { number: 23, body: '<!-- roadmap-id: rm-023 -->', state: 'closed' },
  };
  const completeRaw = JSON.stringify(completePayload);
  const completeDecision = await processor.process({
    event: 'sub_issues',
    deliveryId: 'sub-complete-1',
    signature256: await signGitHubSignature256(completeRaw, secret),
    rawBody: completeRaw,
    payload: completePayload,
  });
  assert.equal(completeDecision.ruleMatched, 'sub-issue-hierarchy-updated');
  assert.ok(completeDecision.dispatches.some((d) => d.target === 'codex-reality-auditor'));
  assert.deepEqual(
    completeDecision.dispatches.find((d) => d.target === 'github-fast-path-sync')?.githubActions,
    ['harvest-roadmap'],
  );

  // Bot echo on sub_issues is filtered by anti-loop
  const botPayload = { ...linkPayload, sender: { login: 'github-actions[bot]', type: 'Bot' } };
  const botRaw = JSON.stringify(botPayload);
  const botDecision = await processor.process({
    event: 'sub_issues',
    deliveryId: 'sub-bot-1',
    signature256: await signGitHubSignature256(botRaw, secret),
    rawBody: botRaw,
    payload: botPayload,
  });
  assert.equal(botDecision.filteredBotLoop, true);
  assert.equal(botDecision.dispatches.length, 0);

  // Untracked sub_issues (neither parent nor child tracked) are ignored
  const untrackedPayload = {
    action: 'parent_issue_added',
    repository: { full_name: 'acme/widget' },
    sender: { login: 'alice', type: 'User' },
    parent_issue: { number: 1, body: 'Regular issue', labels: [] },
    sub_issue: { number: 2, body: 'Regular child', labels: [] },
  };
  const untrackedRaw = JSON.stringify(untrackedPayload);
  const untracked = await processor.process({
    event: 'sub_issues',
    deliveryId: 'sub-untracked-1',
    signature256: await signGitHubSignature256(untrackedRaw, secret),
    rawBody: untrackedRaw,
    payload: untrackedPayload,
  });
  assert.equal(untracked.accepted, false);
  assert.equal(untracked.ruleMatched, 'unmatched-noop');
});

test('Anti-loop filter blocks managed marker in issue/discussion comments without blocking humans on managed issues', async () => {
  const processor = new WebhookProcessor();

  const managedDiscussionComment = await processor.process({
    event: 'discussion_comment',
    deliveryId: 'anti-loop-disc-1',
    rawBody: '{}',
    payload: {
      action: 'created',
      repository: { full_name: 'acme/widget' },
      sender: { login: 'alice', type: 'User' },
      discussion: { number: 4, body: '<!-- roadmap-id: rm-004 -->' },
      comment: { body: '<!-- northstar:managed -->\nAutomated summary' },
    },
  });
  assert.equal(managedDiscussionComment.filteredBotLoop, true);
  assert.equal(managedDiscussionComment.dispatches.length, 0);

  // Human comment without managed marker on an issue whose body HAS <!-- northstar:managed --> must NOT be filtered
  const humanOnManagedIssue = await processor.process({
    event: 'issue_comment',
    deliveryId: 'anti-loop-human-1',
    rawBody: '{}',
    payload: {
      action: 'created',
      repository: { full_name: 'acme/widget' },
      sender: { login: 'alice', type: 'User' },
      issue: { number: 9, body: '<!-- roadmap-id: rm-009 -->\n<!-- northstar:managed -->' },
      comment: { body: '@northstar audit this step' },
    },
  });
  assert.equal(humanOnManagedIssue.filteredBotLoop, false);
  assert.equal(humanOnManagedIssue.accepted, true);
  assert.equal(humanOnManagedIssue.dispatches[0]?.target, 'codex-reality-auditor');
});

test('Every action emitted by DEFAULT_WEBHOOK_RULES is in SUPPORTED_WEBHOOK_GITHUB_ACTIONS and wired to a real handler', async () => {
  const processor = new WebhookProcessor();
  const samples: ReadonlyArray<{ readonly event: string; readonly payload: Record<string, unknown> }> = [
    {
      event: 'gollum',
      payload: {
        repository: { full_name: 'acme/widget' },
        sender: { login: 'alice', type: 'User' },
        pages: [{ page_name: 'Trajectory', title: 'Trajectory', action: 'edited' }],
      },
    },
    {
      event: 'gollum',
      payload: {
        repository: { full_name: 'acme/widget' },
        sender: { login: 'alice', type: 'User' },
        pages: [{ page_name: 'Home', title: 'Home', action: 'created' }],
      },
    },
    {
      event: 'projects_v2_item',
      payload: {
        action: 'edited',
        repository: { full_name: 'acme/widget' },
        sender: { login: 'alice', type: 'User' },
        projects_v2_item: { node_id: 'PVTI_1', content_type: 'Issue' },
      },
    },
    {
      event: 'sub_issues',
      payload: {
        action: 'sub_issue_added',
        repository: { full_name: 'acme/widget' },
        sender: { login: 'alice', type: 'User' },
        parent_issue: { number: 10, body: '<!-- roadmap-id: rm-010 -->' },
        sub_issue: { number: 11, body: '<!-- roadmap-id: rm-011 -->' },
      },
    },
    {
      event: 'issues',
      payload: {
        action: 'labeled',
        repository: { full_name: 'acme/widget' },
        sender: { login: 'alice', type: 'User' },
        label: { name: 'tier:critical' },
        issue: { number: 12, body: '<!-- roadmap-id: rm-012 -->', labels: [{ name: 'roadmap:step' }] },
      },
    },
    {
      event: 'issues',
      payload: {
        action: 'closed',
        repository: { full_name: 'acme/widget' },
        sender: { login: 'alice', type: 'User' },
        issue: { number: 12, body: '<!-- roadmap-id: rm-012 -->' },
      },
    },
    {
      event: 'issue_comment',
      payload: {
        action: 'created',
        repository: { full_name: 'acme/widget' },
        sender: { login: 'alice', type: 'User' },
        issue: { number: 12, body: '<!-- roadmap-id: rm-012 -->' },
        comment: { body: '@northstar promote' },
      },
    },
    {
      event: 'pull_request',
      payload: {
        action: 'closed',
        repository: { full_name: 'acme/widget' },
        sender: { login: 'alice', type: 'User' },
        pull_request: { number: 20, title: 'feat: merge', merged: true },
      },
    },
    {
      event: 'release',
      payload: {
        action: 'published',
        repository: { full_name: 'acme/widget' },
        sender: { login: 'alice', type: 'User' },
        release: { tag_name: 'v1.0.0' },
      },
    },
    {
      event: 'discussion',
      payload: {
        action: 'created',
        repository: { full_name: 'acme/widget' },
        sender: { login: 'alice', type: 'User' },
        discussion: { number: 3, body: '<!-- roadmap-id: rm-012 -->' },
      },
    },
  ];

  const seenRules = new Set<string>();
  const emittedActions = new Set<WebhookGitHubAction>();
  const removedDeadActions = new Set([
    'comment-unblocked-issues',
    'check-unblocked-dependents',
    'recompute-dag',
    'push-wiki-roadmap',
    'update-wiki-dag',
    'promote-to-very-important',
    'create-or-update-issue',
    'reconcile-human-pin',
  ]);

  for (let i = 0; i < samples.length; i += 1) {
    const sample = samples[i]!;
    const decision = await processor.process({
      event: sample.event,
      deliveryId: `audit-${i}`,
      rawBody: '{}',
      payload: sample.payload,
    });
    assert.equal(decision.accepted, true, `expected sample ${i} (${sample.event}) to match a rule`);
    seenRules.add(decision.ruleMatched);
    for (const dispatch of decision.dispatches) {
      assert.doesNotMatch(dispatch.reason, /northstar-pr-merged/, 'dead workflow reference must be removed');
      for (const action of dispatch.githubActions ?? []) {
        assert.equal(removedDeadActions.has(action), false, `dead action must be removed: ${action}`);
        assert.ok(
          (SUPPORTED_WEBHOOK_GITHUB_ACTIONS as readonly string[]).includes(action),
          `action "${action}" must be in SUPPORTED_WEBHOOK_GITHUB_ACTIONS`,
        );
        assert.equal(
          typeof WEBHOOK_ACTION_HANDLERS[action],
          'function',
          `action "${action}" must have a wired runtime handler`,
        );
        emittedActions.add(action);
      }
    }
  }

  // Every rule in DEFAULT_WEBHOOK_RULES was exercised and every supported action is emitted & handled
  for (const rule of DEFAULT_WEBHOOK_RULES) {
    assert.ok(seenRules.has(rule.name), `audit missed rule ${rule.name}`);
  }
  for (const action of SUPPORTED_WEBHOOK_GITHUB_ACTIONS) {
    assert.ok(emittedActions.has(action), `supported action "${action}" is never emitted by any rule`);
    assert.equal(typeof WEBHOOK_ACTION_HANDLERS[action], 'function');
  }

  // northstar-webhook-event repository_dispatch workflow exists and wires webhook-execute
  const workflowPath = path.resolve(new URL('../.github/workflows/northstar-webhook-event.yml', import.meta.url).pathname);
  assert.ok(fs.existsSync(workflowPath), 'missing .github/workflows/northstar-webhook-event.yml handler');
  const workflowSrc = fs.readFileSync(workflowPath, 'utf8');
  assert.match(workflowSrc, new RegExp(`types:\\s*\\[${REPOSITORY_DISPATCH_EVENT_TYPE}\\]`));
  assert.match(workflowSrc, /scripts\/northstar\.mts\s+webhook-execute/);
});

test('executeWebhookDispatches runs real handlers for reconcile-wiki, harvest-roadmap, sync-project-v2, and promote-step', async () => {
  const calls: string[] = [];
  let promotedStepTier: string | null = null;
  let promotedStepPin: boolean | null = null;
  let syncProjectNumber: string | null | undefined;

  const baseRegistry: RoadmapRegistry = {
    ...createEmptyRegistry('acme/widget'),
    steps: [
      normalizeStep({
        id: 'rm-005',
        title: 'Promote candidate',
        tier: 'maybe-later',
        status: 'proposed',
        horizon: 'later',
        human_pin: false,
      }),
    ],
  };

  const fakeRuntime: WebhookActionRuntimePort = {
    reconcileWiki(opts) {
      calls.push(`reconcileWiki:${opts.repo ?? ''}:${String(opts.dryRun)}`);
      return { ok: true, repo: opts.repo ?? 'acme/widget' };
    },
    harvest(opts) {
      calls.push(`harvest:${opts.repo ?? ''}:${opts.projectNumber ?? 'none'}`);
      return {
        ok: true,
        repo: opts.repo ?? 'acme/widget',
        pendingImport: false,
        storageRevision: 'rev-abc123',
        registry: structuredClone(baseRegistry),
      };
    },
    syncAllSurfaces(opts) {
      calls.push(`syncAllSurfaces:${opts.repo ?? ''}:${opts.projectNumber ?? 'none'}:${opts.humanStepId ?? ''}`);
      syncProjectNumber = opts.projectNumber;
      const step = opts.registry.steps.find((s) => s.id === 'rm-005');
      if (step && opts.humanStepId === 'rm-005') {
        promotedStepTier = step.tier;
        promotedStepPin = step.human_pin ?? false;
      }
      return { ok: true, repo: opts.repo ?? 'acme/widget' };
    },
  };

  // Exercise repository_dispatch client_payload format (northstar-webhook-event) across all 4 wired actions
  const report = executeWebhookDispatches(
    {
      repo: 'acme/widget',
      delivery_id: 'del-exec-1',
      rule_matched: 'composite-test',
      dispatches: [
        {
          target: 'github-fast-path-sync',
          priority: 'immediate',
          autonomyMode: 'full-auto',
          repo: 'acme/widget',
          reason: 'Reconcile wiki',
          githubActions: ['reconcile-wiki', 'reconcile-wiki'],
        },
        {
          target: 'github-fast-path-sync',
          priority: 'immediate',
          autonomyMode: 'full-auto',
          repo: 'acme/widget',
          reason: 'Harvest hierarchy',
          githubActions: ['harvest-roadmap'],
        },
        {
          target: 'github-fast-path-sync',
          priority: 'immediate',
          autonomyMode: 'full-auto',
          repo: 'acme/widget',
          reason: 'Sync board',
          githubActions: ['sync-project-v2'],
        },
        {
          target: 'github-fast-path-sync',
          priority: 'immediate',
          autonomyMode: 'full-auto',
          repo: 'acme/widget',
          stepId: 'rm-005',
          reason: 'Promote step',
          githubActions: ['promote-step'],
        },
        {
          target: 'agent-bus-room',
          priority: 'normal',
          autonomyMode: 'full-auto',
          repo: 'acme/widget',
          reason: 'Agent notification',
        },
      ],
    },
    fakeRuntime,
    { repo: 'acme/widget', dryRun: true, projectNumber: 'auto' },
  );

  assert.equal(report.ok, true);
  assert.equal(report.executed.length, 4, 'duplicate reconcile-wiki in same delivery should run once');
  assert.deepEqual(
    report.executed.map((e) => e.action),
    ['reconcile-wiki', 'harvest-roadmap', 'sync-project-v2', 'promote-step'],
  );
  assert.equal(report.skipped.length, 1);
  assert.equal(report.skipped[0]?.target, 'agent-bus-room');
  assert.equal(syncProjectNumber, 'auto');
  assert.equal(promotedStepTier, 'very-important');
  assert.equal(promotedStepPin, true);
  assert.ok(calls.includes('reconcileWiki:acme/widget:true'));
  assert.ok(calls.includes('harvest:acme/widget:auto'));
  assert.ok(calls.includes('syncAllSurfaces:acme/widget:auto:'));
  assert.ok(calls.includes('syncAllSurfaces:acme/widget:auto:rm-005'));

  // Missing stepId for promote-step fails cleanly without mutating
  const missingStep = executeWebhookDispatches(
    {
      repo: 'acme/widget',
      delivery_id: 'del-exec-2',
      rule_matched: 'comment-mention-northstar-command',
      dispatches: [
        {
          target: 'github-fast-path-sync',
          priority: 'immediate',
          autonomyMode: 'full-auto',
          repo: 'acme/widget',
          stepId: null,
          reason: 'Promote without stepId',
          githubActions: ['promote-step'],
        },
      ],
    },
    fakeRuntime,
    { repo: 'acme/widget', dryRun: true },
  );
  assert.equal(missingStep.ok, false);
  assert.equal(missingStep.executed[0]?.ok, false);
});

test('parseWebhookDispatchEnvelope and webhook-execute CLI reject malformed payloads with clear errors', () => {
  for (const [label, bad] of [
    ['null', null],
    ['array', []],
    ['missing dispatches', { delivery_id: 'd1', rule_matched: 'r1' }],
    ['missing delivery_id', { rule_matched: 'r1', dispatches: [] }],
    ['missing rule_matched', { delivery_id: 'd1', dispatches: [] }],
    ['non-object dispatch', { delivery_id: 'd1', rule_matched: 'r1', dispatches: ['oops'] }],
    [
      'missing dispatch repo',
      {
        delivery_id: 'd1',
        rule_matched: 'r1',
        dispatches: [{ target: 'github-fast-path-sync', priority: 'immediate', autonomyMode: 'full-auto', reason: 'x' }],
      },
    ],
    [
      'bad githubActions type',
      {
        delivery_id: 'd1',
        rule_matched: 'r1',
        dispatches: [
          {
            target: 'github-fast-path-sync',
            priority: 'immediate',
            autonomyMode: 'full-auto',
            repo: 'acme/widget',
            reason: 'x',
            githubActions: [123],
          },
        ],
      },
    ],
    [
      'invalid envelope shape',
      { envelope: { correlationId: 42 }, ruleMatched: 'r1', dispatches: [] },
    ],
  ] as const) {
    assert.throws(
      () => parseWebhookDispatchEnvelope(bad),
      /Invalid webhook dispatch payload/i,
      `expected parseWebhookDispatchEnvelope to reject ${label}`,
    );
  }

  // Accepts valid client_payload and valid WebhookRoutingDecision
  const parsedClient = parseWebhookDispatchEnvelope({
    delivery_id: 'del-valid-1',
    rule_matched: 'project-v2-item-updated',
    dispatches: [
      {
        target: 'github-fast-path-sync',
        priority: 'immediate',
        autonomyMode: 'full-auto',
        repo: 'acme/widget',
        reason: 'Board updated',
        githubActions: ['sync-project-v2'],
      },
    ],
  });
  assert.equal(parsedClient.dispatches.length, 1);

  // CLI rejects bad shape and malformed JSON on stdin with non-zero exit and clear stderr message
  const repoRoot = path.resolve(new URL('..', import.meta.url).pathname);
  const cliPath = path.join(repoRoot, 'scripts', 'northstar.mts');
  for (const badInput of ['{"not":"a-dispatch"}', '{not valid json']) {
    let failed = false;
    let stderr = '';
    try {
      execFileSync(process.execPath, [cliPath, 'webhook-execute', '--stdin', '--dry-run'], {
        cwd: repoRoot,
        input: badInput,
        encoding: 'utf8',
        stdio: ['pipe', 'pipe', 'pipe'],
      });
    } catch (err) {
      failed = true;
      stderr = String((err as { stderr?: unknown }).stderr ?? '');
    }
    assert.equal(failed, true, `expected webhook-execute CLI to fail for input: ${badInput}`);
    assert.match(stderr, /Invalid webhook dispatch payload/i);
  }
});
