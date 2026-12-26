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
