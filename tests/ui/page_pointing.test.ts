import assert from "node:assert/strict";
import { test } from "node:test";
import type { Pic } from "../../ui/src/composer.ts";
import { EMPTY_DRAFT, picturesFor, withPointedNote, withShot } from "../../ui/src/page_pointing.ts";

const part = { what: "button", selector: "#pay", html: "<button>", width: 1, height: 1, url: "u" };
const picture = (name: string): Pic => ({ mediaType: "image/jpeg", data: "", name });

test("test_an_empty_note_makes_room_and_a_shot_covered_by_a_newer_one_is_dropped", () => {
  const empty = withPointedNote(EMPTY_DRAFT, part, "a");
  const replaced = withPointedNote(empty, part, "b");
  assert.deepEqual(
    replaced.notes.map((note) => [note.id, note.number]),
    [["b", 1]],
  );
  const first = withShot(replaced, { pic: picture("first"), ids: ["b"] });
  const both = withShot(first, { pic: picture("second"), ids: ["b", "c"] });
  assert.deepEqual(
    picturesFor(both, both.notes).map((pic) => pic.name),
    ["second"],
  );
  assert.deepEqual(picturesFor(both, []), []);
});
