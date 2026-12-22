import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import test from 'node:test';
import { replaceEnv } from './test-env.mts';

const SHOW = ['-c', 'printf "%s|%s" "${GH_TOKEN-unset}" "${FIXTURE-unset}"'];

test('child processes see only the replaced environment, then the original returns', async (t) => {
  const original = process.env;
  const token = process.env['GH_TOKEN'];
  process.env['GH_TOKEN'] = 'fake-developer-token';
  t.after(() => {
    if (token === undefined) delete process.env['GH_TOKEN'];
    else process.env['GH_TOKEN'] = token;
  });
  const before = { ...process.env };

  await t.test('replaced', (inner) => {
    replaceEnv(inner, { PATH: process.env['PATH'], FIXTURE: 'yes' });
    // No env option: this is how a child would inherit a developer's real credentials.
    assert.equal(execFileSync('/bin/sh', SHOW, { encoding: 'utf8' }), 'unset|yes');
    assert.equal(spawnSync('/bin/sh', SHOW, { encoding: 'utf8' }).stdout, 'unset|yes');
    assert.deepEqual(Object.keys(process.env).sort(), ['FIXTURE', 'PATH']);
  });

  assert.equal(process.env, original);
  assert.deepEqual({ ...process.env }, before);
  assert.equal(execFileSync('/bin/sh', SHOW, { encoding: 'utf8' }), 'fake-developer-token|unset');
});
