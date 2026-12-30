import { type ComponentType, createElement, lazy, type ReactNode, useState } from "react";

export type Deferred<Props> = ((props: Props) => ReactNode) & { preload: () => Promise<void> };

function ignore(): void {}

type LatchedProps<Props> = { pick: () => ComponentType<Props>; props: Props };

function Latched<Props extends object>({ pick, props }: LatchedProps<Props>): ReactNode {
  const [Chosen] = useState(pick);
  return createElement(Chosen, props);
}

export function deferred<Props extends object>(
  load: () => Promise<ComponentType<Props>>,
): Deferred<Props> {
  let loaded: ComponentType<Props> | null = null;
  const fetchModule = async (): Promise<{ default: ComponentType<Props> }> => {
    loaded = await load();
    return { default: loaded };
  };
  const Lazy = lazy(fetchModule) as unknown as ComponentType<Props>;
  const pick = (): ComponentType<Props> => loaded ?? Lazy;
  const show = (props: Props): ReactNode => createElement(Latched<Props>, { pick, props });
  const preload = (): Promise<void> => fetchModule().then(ignore, ignore);
  return Object.assign(show, { preload });
}
