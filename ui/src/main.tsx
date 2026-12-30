import { useCallback, useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import type { StatusBody } from "../../src/core/wire.ts";
import App from "./App";
import { request, Latest, untilRequestsSettle } from "./api";
import Login from "./components/Login.tsx";
import { initialTheme, showTheme } from "./shared";
import "./styles/app.css";

showTheme(initialTheme()); // before the sign-in screen too

/** How long the project left stays on screen while the one opened loads, in ms. */
const HOLD_MS = 800;

/** A company server answers 401 until the browser holds a personal key; a personal
 *  install never does, so the app opens straight away. This is the page's one GET
 *  /api/status: its body goes down to the app (null when the server did not answer it).
 *  It is asked again when the server shows another project: the page is not loaded again, a new App takes the place of the
 *  old one, and the browser keeps the old picture on screen until the new one has what it shows (a view transition). */
function Root() {
  const [start, setStart] = useState<{
    signedIn: boolean;
    status: StatusBody | null;
    n: number;
  } | null>(null);
  const latest = useRef(new Latest());
  useEffect(() => {
    request<StatusBody>("/api/status").then((r) =>
      setStart({ signedIn: r.ok || r.status !== 401, status: r.ok ? r.body : null, n: 0 }),
    );
  }, []);
  const onProject = useCallback(async () => {
    const live = latest.current.start();
    const r = await request<StatusBody>("/api/status");
    if (!live()) return;
    if (!r.ok) return location.reload(); // whatever is wrong, the page's own start says it
    const swap = () => {
      flushSync(() => setStart((s) => ({ signedIn: true, status: r.body, n: (s?.n ?? 0) + 1 })));
      return untilRequestsSettle(HOLD_MS);
    };
    if (!document.startViewTransition) return void swap();
    document.startViewTransition(swap).ready.catch(() => {}); // a hidden window has nothing to animate
  }, []);
  if (start === null) return null;
  return start.signedIn ? (
    <App key={start.n} status={start.status} onProject={onProject} />
  ) : (
    <Login />
  );
}

// biome-ignore lint/style/noNonNullAssertion: index.html always has #root
createRoot(document.getElementById("root")!).render(<Root />);
