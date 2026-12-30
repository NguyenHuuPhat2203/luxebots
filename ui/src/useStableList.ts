import { useRef } from "react";

const hasSameItems = <Item>(first: readonly Item[], second: readonly Item[]): boolean =>
  first.length === second.length && first.every((item, index) => Object.is(item, second[index]));

export function useStableList<Item>(list: Item[]): Item[] {
  const kept = useRef(list);
  if (!hasSameItems(kept.current, list)) kept.current = list;
  return kept.current;
}
