export type Placed<Item> = { place: string; item: Item };

export function placed<Item>(items: readonly Item[]): Placed<Item>[] {
  return items.map((item: Item, index: number): Placed<Item> => ({ place: `${index}`, item }));
}

export function focusOnMount(element: HTMLElement | null): void {
  element?.focus();
}
