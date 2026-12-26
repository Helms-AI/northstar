/** Compare display words across copies of a board. IDs belong only to the selected copy. */
export function projectWord(text: string): string {
  return text.trim().toLowerCase().replace(/[\s_-]+/g, '-');
}

interface NamedOption { readonly id: string; readonly name: string }

export function projectOptions<T extends NamedOption>(options: readonly T[]): Map<string, T> | null {
  const result = new Map<string, T>();
  const ids = new Set<string>();
  for (const option of options) {
    const key = projectWord(option.name);
    if (!key || result.has(key) || ids.has(option.id)) return null;
    ids.add(option.id);
    result.set(key, option);
  }
  return result;
}

const isShippedName = (field: string, value: string): boolean => projectWord(field) === 'status' && projectWord(value) === 'shipped';

/** Whether a board shows this roadmap value. A board can call shipped work Done. That confirms a shipped step, but never ships one. */
export function showsValue(field: string, value: string, shown: string): boolean {
  return projectWord(value) === projectWord(shown) || (isShippedName(field, value) && projectWord(shown) === 'done');
}

/** The option for a roadmap value. If a board has both Shipped and Done, Shipped is the one. */
export function optionFor<T>(options: ReadonlyMap<string, T>, field: string, value: string): T | undefined {
  return options.get(projectWord(value)) ?? (isShippedName(field, value) ? options.get('done') : undefined);
}

export interface FieldDelta {
  readonly expected: string;
  readonly next: string;
}

export function fieldDelta(expected: string, next: string): FieldDelta | null {
  return expected === next ? null : { expected, next };
}
