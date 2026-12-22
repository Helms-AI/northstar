import type { TestContext } from 'node:test';

function fill(env: NodeJS.ProcessEnv): void {
  for (const name of Object.keys(process.env)) delete process.env[name];
  for (const [name, value] of Object.entries(env)) if (value !== undefined) process.env[name] = value;
}

/**
 * Gives one test its own environment and restores the original afterwards.
 * It changes process.env in place. From Node 24.24, child processes ignore a replacement object and
 * inherit the real environment, including a developer's credentials.
 */
export function replaceEnv(t: TestContext, env: NodeJS.ProcessEnv): void {
  const previous = { ...process.env };
  t.after(() => fill(previous));
  fill(env);
}
