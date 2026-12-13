import assert from 'node:assert/strict';
import test from 'node:test';
import {
  WebhookBurstAggregator,
  WebhookProcessor,
  createWebhookFetchHandler,
  signGitHubSignature256,
} from '../lib/core/webhook-router.mts';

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
