import assert from "node:assert/strict";
import { test } from "node:test";
import { spotOf } from "../../ui/src/change_view.ts";
import {
  type FileTreeNode,
  fileRef,
  parentFolders,
  rowsOf,
  searchFiles,
  treeOf,
} from "../../ui/src/file_tree.ts";

const drawn = (nodes: readonly FileTreeNode[], pad = ""): string[] =>
  nodes.flatMap((node) => [
    `${pad}${node.name}${node.kids ? "/" : ""}`,
    ...drawn(node.kids ?? [], `${pad}  `),
  ]);

test("test_the_files_are_a_tree_with_folders_first_and_lone_folders_on_one_row", () => {
  const files = [
    "b.txt",
    "A.md",
    "src/main/java/App.java",
    "src/main/java/Db.java",
    "lib/x/one.ts",
  ];
  const tree = treeOf([...files, "lib/file10.ts", "lib/file2.ts"]);
  assert.deepEqual(drawn(tree), [
    "lib/",
    "  x/",
    "    one.ts",
    "  file2.ts",
    "  file10.ts",
    "src/main/java/",
    "  App.java",
    "  Db.java",
    "A.md",
    "b.txt",
  ]);
  assert.equal(tree[1].path, "src/main/java");
  assert.deepEqual(parentFolders("src/main/java/App.java"), ["src", "src/main", "src/main/java"]);
  assert.deepEqual(parentFolders("A.md"), []);
  assert.deepEqual(treeOf([]), []);
  assert.deepEqual(drawn(treeOf(["only/one/a.ts"])), ["only/one/", "  a.ts"]);
});

test("test_a_file_is_found_by_words_of_its_path_and_its_lines_take_notes_by_their_number", () => {
  const files = ["cart/index.ts", "src/cart.test.ts", "src/cart.ts", "src/pay.ts"];
  assert.deepEqual(searchFiles(files, "CART"), [
    "src/cart.ts",
    "src/cart.test.ts",
    "cart/index.ts",
  ]);
  assert.deepEqual(searchFiles(files, "src  ay"), ["src/pay.ts"]);
  assert.deepEqual(searchFiles(files, "zz"), []);
  const rows = rowsOf("one\r\n\nthree\n");
  assert.deepEqual(
    rows.map((row) => [spotOf(row), row.text]),
    [
      ["now:1", " one"],
      ["now:2", " "],
      ["now:3", " three"],
    ],
  );
  assert.deepEqual(rowsOf(""), []);
  assert.equal(rowsOf("no end").length, 1);
});

test("test_only_code_that_reads_as_a_file_of_the_repo_is_a_link_to_one", () => {
  for (const [said, wanted] of [
    ["src/cart.js", { file: "src/cart.js" }],
    ["src/cart.js:20", { file: "src/cart.js", line: 20 }],
    ["cart.js:12-20", { file: "cart.js", line: 12 }],
    ["./a/b.test.ts:3:9", { file: "a/b.test.ts", line: 3 }],
    ["src\\repo\\files.ts", { file: "src/repo/files.ts" }],
    [".luxebots/checks.toml", { file: ".luxebots/checks.toml" }],
    ["tệp/đây.md", { file: "tệp/đây.md" }],
    ["cart.js", null],
    ["Math.floor", null],
    ["src/cart", null],
    ["npm run a/b.js", null],
    ["https://a.dev/x.js", null],
    ["/etc/hosts.txt", null],
    ["src/*.ts", null],
    ["", null],
  ] as const)
    assert.deepEqual(fileRef(said), wanted, said);
});
