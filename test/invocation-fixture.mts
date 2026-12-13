import fs from 'node:fs';
import path from 'node:path';
import { fixtureReply } from './swarm-fixtures.mts';

const raw: unknown = JSON.parse(fs.readFileSync(0, 'utf8'));
if (!raw || typeof raw !== 'object' || !('id' in raw) || typeof raw.id !== 'string' || !('op' in raw) ||
    !('contract' in raw) || raw.contract !== 'agent-invocation@0.1' || !('spi' in raw) || raw.spi !== '0.2' ||
    !('context' in raw) || !raw.context || typeof raw.context !== 'object' || !('deadlineMs' in raw.context)) {
  throw new Error('Invalid wire request');
}
if (raw.op === 'list-targets') {
  const targets = ['claude', 'codex', 'antigravity'].map(id => ({ id, harness: id, status: 'ready' }));
  process.stdout.write(JSON.stringify({ id: raw.id, spi: '0.2', provider: 'fixture', ok: true, result: { targets } }));
} else {
  if (raw.op !== 'invoke-turn' || !('params' in raw) || !raw.params || typeof raw.params !== 'object' ||
      !('prompt' in raw.params) || typeof raw.params.prompt !== 'string' ||
      !('target' in raw.params) || typeof raw.params.target !== 'string' ||
      !('sessionId' in raw.params) || (raw.params.sessionId !== null && raw.params.sessionId !== 'session-' + raw.params.target) ||
      !('timeoutMs' in raw.params) || raw.params.timeoutMs !== raw.context.deadlineMs ||
      !('readOnly' in raw.params) || raw.params.readOnly !== true) throw new Error('Invalid turn');
  const { prompt, target, sessionId } = raw.params;
  fs.appendFileSync(path.join(process.env.HARNESS_SPI_HOME!, 'calls'), '.');
  if (prompt === 'timeout') await new Promise<void>(resolve => setTimeout(resolve, 10_000));
  if (prompt === 'exit failure') process.exitCode = 1;
  process.stdout.write(JSON.stringify({
    id: prompt === 'wrong id' ? 'different' : raw.id,
    spi: prompt === 'wrong spi' ? '0.1' : '0.2',
    provider: prompt === 'wrong provider' ? 'other' : 'fixture',
    ok: true, result: target === 'reviewer' ? { ok: true, target, output: String(raw.params.timeoutMs) }
      : fixtureReply({ target, prompt, sessionId }),
  }));
}
