import type { LineNote } from "./change_view.ts";
import type { Editor, MonacoModule } from "./editor_buffers.ts";

type Decorations = ReturnType<Editor["createDecorationsCollection"]>;
export type NoteDots = { ids: string[]; drawn: Decorations };
export type PlacedNote = { id: string; lineNumber: number };

export const placedNotes = (places: string): PlacedNote[] =>
  places
    .split(",")
    .filter(Boolean)
    .map((place: string): PlacedNote => {
      const colon = place.lastIndexOf(":");
      return { id: place.slice(0, colon), lineNumber: Number(place.slice(colon + 1)) };
    });

export function drawNoteDots(
  kit: MonacoModule,
  dots: NoteDots,
  notes: readonly PlacedNote[],
): void {
  dots.ids = notes.map((note) => note.id);
  dots.drawn.set(
    notes.map((note) => ({
      range: new kit.Range(note.lineNumber, 1, note.lineNumber, 1),
      options: {
        isWholeLine: true,
        className: "file-noted",
        glyphMarginClassName: "file-dot",
        stickiness: kit.editor.TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges,
      },
    })),
  );
}

export function movedNotes(
  dots: NoteDots | null,
  notes: readonly LineNote[],
  lineText: (line: number) => string,
): LineNote[] | null {
  const ids = dots?.ids ?? [];
  const ranges = dots?.drawn.getRanges() ?? [];
  const lineById = new Map(ranges.map((range, index) => [ids[index], range.startLineNumber]));
  if (lineById.size === 0) return null;
  return notes.map((note) => {
    const line = lineById.get(note.id);
    return line ? { ...note, lineNumber: line, rowIndex: line - 1, quote: lineText(line) } : note;
  });
}

export function plusAt(kit: MonacoModule, line: number): Parameters<Decorations["set"]>[0][number] {
  return {
    range: new kit.Range(line, 1, line, 1),
    options: {
      glyphMarginClassName: "file-plus",
      stickiness: kit.editor.TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges,
      glyphMarginHoverMessage: { value: "Write a note on this line for the agent" },
    },
  };
}
