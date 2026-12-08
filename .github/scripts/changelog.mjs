// Add the "Highlights" section of GitHub release notes to CHANGELOG.md.
// Usage: node changelog.mjs <file> <repo> <json-array-of-releases>   (env UPDATE=1: replace an existing entry)
// Each release: { tag_name, published_at, body, prerelease, draft }. Pass several oldest first.
import { existsSync, readFileSync, writeFileSync } from "node:fs";

const [file, repo, json] = process.argv.slice(2);
const releases = JSON.parse(json);
const update = process.env.UPDATE === "1";
const HEADER = `# Changelog

Highlights of every release. The full notes are on the [GitHub releases](https://github.com/${repo}/releases) page.
This file is updated automatically from the release notes.

`;

/** The text under the "## Highlights" heading of the release notes, or "" if there is none. */
export function highlights(body) {
    const text = (body ?? "").replace(/<!--[\s\S]*?-->/g, "").replace(/\r\n/g, "\n");
    const m = text.match(/^##[ \t]+Highlights[ \t]*\n([\s\S]*?)(?=^#{1,2}[ \t]|(?![\s\S]))/im);
    return m ? m[1].trim() : "";
}

/** `(#57)` in a markdown file is not auto-linked by GitHub, so link it. */
export function linkRefs(text, repo) {
    return text.replace(/(?<![\w/\[])#(\d+)\b/g, `[#$1](https://github.com/${repo}/pull/$1)`);
}

export function entry(r, repo) {
    const date = (r.published_at ?? "").slice(0, 10);
    const url = `https://github.com/${repo}/releases/tag/${r.tag_name}`;
    const hl = highlights(r.body);
    const body = hl ? `${linkRefs(hl, repo)}\n\n[Full release notes](${url})` : `See the [release notes](${url}).`;
    return `## [${r.tag_name}](${url}) - ${date}\n\n${body}\n\n`;
}

const ENTRY_RE = /^## \[([^\]]+)\]\([^)]*\) - (\d{4}-\d{2}-\d{2})/gm;

let content = existsSync(file) ? readFileSync(file, "utf8") : HEADER;
const touched = [];
for (const r of releases) {
    if (r.draft || r.prerelease || r.tag_name.includes("0.0.0")) continue;
    const e = entry(r, repo);
    const entries = [...content.matchAll(ENTRY_RE)];
    const idx = entries.findIndex((m) => m[1] === r.tag_name);
    if (idx !== -1) {
        if (!update) continue;
        const start = entries[idx].index;
        const end = entries[idx + 1]?.index ?? content.length;
        content = content.slice(0, start) + e + content.slice(end);
        touched.push(`${r.tag_name} (replaced)`);
        continue;
    }
    const date = (r.published_at ?? "").slice(0, 10);
    // keep the file newest first: insert before the first entry that is strictly older
    const older = entries.find((m) => m[2] < date);
    content = older ? content.slice(0, older.index) + e + content.slice(older.index) : content.trimEnd() + "\n\n" + e;
    touched.push(r.tag_name);
}
if (touched.length) writeFileSync(file, content.trimEnd() + "\n");
console.log(touched.length ? `changed: ${touched.join(", ")}` : "nothing to change");
