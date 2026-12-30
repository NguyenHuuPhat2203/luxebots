import type { ReactNode } from "react";

export default function LogoMark({ size }: { size: number }): ReactNode {
  return <img src="/assets/icon.svg" width={size} height={size} alt="" />;
}
