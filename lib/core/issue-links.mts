export interface IssueLink {
  readonly repo: string;
  readonly number: number;
}

export function issueKey({ repo, number }: IssueLink): string {
  return `${repo.toLowerCase()}#${number}`;
}

/** A child or a same-number issue in another repository cannot imply a dependency. */
export function blockerSteps(blockedBy: readonly IssueLink[], stepByIssue: ReadonlyMap<string, string>): string[] {
  return [...new Set(blockedBy.flatMap(ref => stepByIssue.get(issueKey(ref)) ?? []))];
}

export interface BlockerDelta {
  readonly add: readonly IssueLink[];
  readonly remove: readonly IssueLink[];
}

/** Preserve blockers without a verified roadmap mapping. */
export function blockerDelta(current: readonly IssueLink[], desired: readonly IssueLink[], known: ReadonlyMap<string, string>): BlockerDelta {
  const wanted = new Map(desired.map(ref => [issueKey(ref), ref]));
  const present = new Set(current.map(issueKey));
  return {
    add: [...wanted].filter(([key]) => !present.has(key)).map(([, ref]) => ref),
    remove: current.filter(ref => known.has(issueKey(ref)) && !wanted.has(issueKey(ref))),
  };
}
