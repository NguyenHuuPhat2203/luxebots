import { Component, type ReactNode, Suspense } from "react";

type StatusBoxProps = { box: string; text: string };

function StatusBox({ box, text }: StatusBoxProps): ReactNode {
  const line = (
    <p className="work-none file-none" role="status">
      {text}
    </p>
  );
  return box === "" ? line : <div className={box}>{line}</div>;
}

type LoadGuardProps = { box: string; children: ReactNode };

class LoadGuard extends Component<LoadGuardProps, { hasFailed: boolean }> {
  state: { hasFailed: boolean } = { hasFailed: false };

  static getDerivedStateFromError(): { hasFailed: boolean } {
    return { hasFailed: true };
  }

  render(): ReactNode {
    if (!this.state.hasFailed) return this.props.children;
    return <StatusBox box={this.props.box} text="This did not load. Reload the page." />;
  }
}

type LaterProps = { box?: string; isSilent?: boolean; children: ReactNode };

export default function Later({ box = "", isSilent = false, children }: LaterProps): ReactNode {
  return (
    <LoadGuard box={box}>
      <Suspense fallback={isSilent ? null : <StatusBox box={box} text="Loading…" />}>
        {children}
      </Suspense>
    </LoadGuard>
  );
}
