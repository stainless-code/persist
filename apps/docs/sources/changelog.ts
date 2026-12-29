import { join } from "node:path";

import type { ContentSource, SourceContext } from "blume/sources";
import { githubReleasesSource } from "blume/sources/github-releases.ts";
import type { GithubReleasesSourceOptions } from "blume/sources/github-releases.ts";

/** GitHub releases as pages, called by their version and not by the name of the package. */
export function changelogSource(
  options: GithubReleasesSourceOptions,
  context: SourceContext = {
    cacheDir: join(process.cwd(), ".blume/cache", options.name),
    mode: "build",
    projectRoot: process.cwd(),
  },
): ContentSource {
  const releases = githubReleasesSource(options, context);
  return {
    ...releases,
    withContext: (next) => changelogSource(options, next),
    load: async () => {
      const result = await releases.load();
      return {
        ...result,
        entries: result.entries.map((entry) => {
          const { changelog } = entry.data as {
            changelog: { version: string };
          };
          const version = changelog.version.replace(/^.*@|^v/, "");
          const data = { ...entry.data, title: `Release ${version}` };
          return {
            ...entry,
            data,
            raw: `---\n${JSON.stringify(data)}\n---\n\n${entry.body.text}\n`,
          };
        }),
      };
    },
  };
}
