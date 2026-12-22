// Supplies the one web-standard feature the engine needs that QuickJS lacks: numeric text comparison.
// The engine uses it only to sort objective IDs. Any other use stops the program instead of guessing.

const OBJECTIVE_ID = /^NS-(\d+)$/;

function compareObjectiveIds(this: string, other: string, _locales?: Intl.LocalesArgument, options?: Intl.CollatorOptions): number {
  const left = OBJECTIVE_ID.exec(this)?.[1];
  const right = OBJECTIVE_ID.exec(other)?.[1];
  if (!options?.numeric || left === undefined || right === undefined) throw new TypeError('Only objective IDs can be compared.');
  return Math.sign(Number(left) - Number(right));
}

Object.defineProperty(String.prototype, 'localeCompare', { value: compareObjectiveIds, configurable: true, writable: true });
