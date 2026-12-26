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

export interface FieldDelta {
  readonly expected: string;
  readonly next: string;
}

export function fieldDelta(expected: string, next: string): FieldDelta | null {
  return expected === next ? null : { expected, next };
}
