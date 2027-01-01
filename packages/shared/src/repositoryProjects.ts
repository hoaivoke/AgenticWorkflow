import { type RepositoryIdentity, repositoryGroupingKeyOf } from "@t3tools/contracts/environment";

interface Repository {
  readonly repositoryIdentity?:
    | Pick<RepositoryIdentity, "canonicalKey" | "origin">
    | null
    | undefined;
  /** The repository's first commit, for a side without a remote to name it. */
  readonly rootCommit?: string | null | undefined;
}

/**
 * The projects that hold `source`'s repository. Prefer the same fork, then a shared upstream.
 * Active projects win over archived clones. Forks share a first commit, so it only matches when
 * a side has no remote.
 */
export function projectsWithRepository<
  TProject extends Repository & { readonly archivedAt?: string | null | undefined },
>(projects: ReadonlyArray<TProject>, source: Repository): ReadonlyArray<TProject> {
  const identity = source.repositoryIdentity ?? null;
  const group = identity && repositoryGroupingKeyOf(identity);
  const sameGroup = ({ repositoryIdentity }: TProject) =>
    repositoryIdentity != null && repositoryGroupingKeyOf(repositoryIdentity) === group;
  const matches = projects.filter((project) =>
    identity !== null && project.repositoryIdentity != null
      ? sameGroup(project) || project.repositoryIdentity.canonicalKey === identity.canonicalKey
      : source.rootCommit != null && project.rootCommit === source.rootCommit,
  );
  const active = matches.filter((project) => project.archivedAt == null);
  const candidates = active.length > 0 ? active : matches;
  const grouped = candidates.filter(sameGroup);
  return grouped.length > 0 ? grouped : candidates;
}
