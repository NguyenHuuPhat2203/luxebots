/**
 * The diagrams of `docs/diagrams/` keep the conventions of `docs/architecture/core.md`
 * ("Quy ước của sơ đồ") that a machine can check: the index lists them all, each is one
 * self-contained page sized to its viewBox, and the source files it names exist.
 */
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

const ROOT = path.resolve(import.meta.dirname, "..");
const DIAGRAMS = path.join(ROOT, "docs", "diagrams");
const DOCS = path.join(ROOT, "docs", "architecture");
const slugs = readdirSync(DIAGRAMS)
  .filter((f) => f.endsWith(".html"))
  .map((f) => f.slice(0, -".html".length))
  .sort();
const page = (slug: string): string => readFileSync(path.join(DIAGRAMS, `${slug}.html`), "utf8");

/** The diagrams a markdown text links to. */
function linked(markdown: string): string[] {
  return [...markdown.matchAll(/\]\(\.\.\/diagrams\/([\w-]+)\.html\)/g)].map((m) => m[1] as string);
}

test("test_the_index_in_core_md_lists_every_diagram_and_no_doc_links_to_one_that_is_gone", () => {
  const core = readFileSync(path.join(DOCS, "core.md"), "utf8");
  assert.deepEqual([...new Set(linked(core))].sort(), slugs);
  for (const doc of readdirSync(DOCS).filter((f) => f.endsWith(".md"))) {
    const gone = linked(readFileSync(path.join(DOCS, doc), "utf8")).filter(
      (s) => !slugs.includes(s),
    );
    assert.deepEqual(gone, [], `${doc} links to a diagram that does not exist`);
  }
});

test("test_each_diagram_is_one_self_contained_vietnamese_page_sized_to_its_viewbox", () => {
  for (const slug of slugs) {
    const html = page(slug);
    assert.ok(!html.includes("\r"), `${slug}: every file is LF`);
    assert.ok(html.includes('<html lang="vi">'), `${slug}: lang`);
    assert.ok(!/<script\b/i.test(html), `${slug}: no script`);
    const remote = [...html.matchAll(/\b(?:href|src)="(https?:[^"]+)"/g)]
      .map((m) => m[1] as string)
      .filter((url) => !url.startsWith("https://fonts.googleapis.com/"));
    assert.deepEqual(remote, [], `${slug}: nothing remote but the fonts`);

    const svg = /<svg\b[^>]*>/.exec(html)?.[0] ?? "";
    const width = Number(/viewBox="0 0 (\d+) \d+"/.exec(svg)?.[1]);
    assert.ok(width === 960 || width === 1280, `${slug}: viewBox width ${width}`);
    assert.ok(html.includes(`min-width: ${width}px`), `${slug}: min-width is the viewBox width`);
    const frame = Number(/\.frame \{ max-width: (\d+)px/.exec(html)?.[1]);
    assert.ok(frame >= width, `${slug}: the frame (${frame}px) is narrower than the drawing`);

    assert.ok(svg.includes('role="img"'), `${slug}: role`);
    assert.ok(svg.includes(`aria-labelledby="${slug}-title ${slug}-desc"`), `${slug}: labels`);
    const title = html.indexOf(`<title id="${slug}-title">`);
    const desc = html.indexOf(`<desc id="${slug}-desc">`);
    assert.ok(title > 0 && desc > title, `${slug}: <title> then <desc>`);
    assert.ok(html.includes(">CHÚ GIẢI<"), `${slug}: the legend strip`);
  }
});

test("test_every_source_file_a_diagram_names_exists", () => {
  const bases = [path.join(ROOT, "src"), ROOT, path.join(ROOT, "web", "src")];
  const missing: string[] = [];
  for (const slug of slugs) {
    const shown = [...page(slug).matchAll(/<text\b[^>]*>([^<]+)<\/text>/g)].map(
      (m) => m[1] as string,
    );
    const files = new Set(shown.flatMap((t) => t.match(/[A-Za-z_][\w./-]*\.tsx?\b/g) ?? []));
    for (const file of files) {
      if (!bases.some((base) => existsSync(path.join(base, file))))
        missing.push(`${slug}: ${file}`);
    }
  }
  assert.deepEqual(missing, [], "redraw the diagram, or name the file by its path from src/");
});
