export function focusOnMount(element: HTMLElement | null): void {
  element?.focus();
}

export function focusIfEmpty(element: HTMLTextAreaElement | null): void {
  if (element?.value === "") element.focus();
}
