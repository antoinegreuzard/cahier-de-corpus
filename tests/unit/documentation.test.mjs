import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, globSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import GithubSlugger from "github-slugger";

const { scripts } = JSON.parse(readFileSync("package.json", "utf8"));
const pages = ["README.md", "CONTRIBUTING.md", ...globSync("docs/**/*.md")]
  .filter((path) => existsSync(path))
  .map((path) => [path, readFileSync(path, "utf8")]);
const anchors = (path) => {
  const slugger = new GithubSlugger();
  return readFileSync(path, "utf8")
    .replace(/^```[\s\S]*?^```/gm, "")
    .split("\n")
    .flatMap((line) => /^#{1,6} +(.+?)\s*$/.exec(line)?.[1] ?? [])
    .map((title) => slugger.slug(title.replace(/[`*]/g, "")));
};

test("documentation links lead to existing files and sections", () => {
  let checked = 0;
  for (const [page, text] of pages)
    for (const [, href] of text.matchAll(/\]\(([^)\s]+)\)/g)) {
      if (/^[a-z]+:/i.test(href)) continue;
      const [path, fragment] = href.split("#");
      const target = path ? join(dirname(page), decodeURI(path)) : page;
      assert.ok(existsSync(target), `${page} : ${href}`);
      if (fragment && target.endsWith(".md"))
        assert.ok(
          anchors(target).includes(decodeURIComponent(fragment)),
          `${page} : ${href}`,
        );
      checked++;
    }
  assert.ok(checked > 10);
});

test("documented npm commands exist", () => {
  const settings = readFileSync(".env.example", "utf8");
  for (const [page, text] of [...pages, [".env.example", settings]])
    for (const [, name] of text.matchAll(/npm run ([\w:-]+)/g))
      assert.ok(scripts[name], `${page} : npm run ${name}`);
  for (const [, name] of settings.matchAll(/^# ([\w-]+:[\w-]+) utilise/gm))
    assert.ok(scripts[name], `.env.example : ${name}`);
});
