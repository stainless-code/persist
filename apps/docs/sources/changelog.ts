import { join } from "node:path";

import type { ContentSource, SourceContext } from "blume/sources";
import { githubReleasesSource } from "blume/sources/github-releases.ts";
import type { GithubReleasesSourceOptions } from "blume/sources/github-releases.ts";

import { NOTES } from "../pages/_changelog/notes";

/** Thanking yourself reads odd. */
const MAINTAINER = "sutusebastian";

const HEADINGS: Record<string, string> = {
  "Major Changes": "Before you update",
  "Minor Changes": "New",
  "Patch Changes": "Fixed and improved",
};

/**
 * The notes of a release for its readers: what changed comes first, and the number of the
 * pull request last. Without the hash of the commit, and thanks only go to guests.
 */
export const forReaders = (body: string, owner: string): string =>
  body
    .replaceAll(
      /^(#{2,3}) (Major|Minor|Patch) Changes$/gmu,
      (_, level: string, kind: string) =>
        `${level} ${HEADINGS[`${kind} Changes`]}`,
    )
    .replaceAll(
      /^- (\[#\d+\]\([^)]+\))(?: \[`[0-9a-f]+`\]\([^)]+\))?(?: Thanks (.+?)!)? - (.+)$/gmu,
      (_, pull: string, guests: string | undefined, text: string) =>
        guests && !guests.toLowerCase().includes(`github.com/${owner}`)
          ? `- ${text} (${pull}, thanks to ${guests})`
          : `- ${text} (${pull})`,
    );

/**
 * The notes link to this site with its full address, as people read them on GitHub and npm
 * too. Blume leaves `/persist/…` of that. A link between pages has no `/persist`, and only
 * then the docs check can follow it.
 */
const toPages = (text: string): string =>
  text.replaceAll(/\]\(\/persist(?=[/)#])\/?/gu, "](/");

/** A release of another package from this repo, such as the devtools. */
const isOther = (tag: string): boolean =>
  /^@stainless-code\/(?!persist@)/u.test(tag);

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
        entries: result.entries.flatMap((entry) => {
          const { changelog } = entry.data as {
            changelog: { version: string };
          };
          if (isOther(changelog.version)) return [];
          const version = changelog.version.replace(/^.*@|^v/, "");
          const { before = [], headline } = NOTES[version] ?? {};
          const text = [
            ...(before.length > 0
              ? [
                  "## Before you update",
                  before.map((step) => `- ${step}`).join("\n"),
                ]
              : []),
            toPages(forReaders(entry.body.text, MAINTAINER)),
            "Every other release is in the [changelog](/changelog).",
          ].join("\n\n");
          const data = {
            ...entry.data,
            title: `Release ${version}`,
            mode: "center",
            ...(headline && {
              description: `${headline}.`,
              seo: { description: `Persist ${version}: ${headline}.` },
            }),
          };
          return {
            ...entry,
            data,
            body: { ...entry.body, text },
            raw: `---\n${JSON.stringify(data)}\n---\n\n${text}\n`,
          };
        }),
      };
    },
  };
}
