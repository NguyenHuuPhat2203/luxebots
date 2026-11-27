import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import type { StatusBody } from "../../src/core/wire.ts";
import App from "./App";
import { call } from "./api";
import Login from "./components/Login.tsx";
import { initialTheme } from "./shared";
import "./styles/app.css";

document.documentElement.dataset.theme = initialTheme(); // before the sign-in screen too

/** A company server answers 401 until the browser holds a personal key; a personal
 *  install never does, so the app opens straight away. This is the page's one GET
 *  /api/status: its body goes down to the app (null when the server did not answer it). */
function Root() {
  const [start, setStart] = useState<{ signedIn: boolean; status: StatusBody | null } | null>(null);
  useEffect(() => {
    call<StatusBody>("/api/status").then((r) =>
      setStart({ signedIn: r.ok || r.status !== 401, status: r.ok ? r.body : null }),
    );
  }, []);
  return start === null ? null : start.signedIn ? <App status={start.status} /> : <Login />;
}

// biome-ignore lint/style/noNonNullAssertion: index.html always has #root
createRoot(document.getElementById("root")!).render(<Root />);
