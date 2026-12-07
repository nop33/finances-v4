export const DEFAULT_GIT_SHA = 'dev';
export const DEFAULT_BUILD_DATE = 'dev';

export type BuildInfo = {
  git_sha: string;
  build_date: string;
};

function nonempty(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}

export function buildInfo(env: NodeJS.Dict<string | undefined> = process.env): BuildInfo {
  return {
    git_sha: nonempty(env.GIT_SHA) ?? DEFAULT_GIT_SHA,
    build_date: nonempty(env.BUILD_DATE) ?? DEFAULT_BUILD_DATE
  };
}
