import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import Login from "./Login";
import { initialTheme } from "./shared";
import "./app.css";

document.documentElement.dataset.theme = initialTheme(); // before the sign-in screen too

/** A company server answers 401 until the browser holds a personal key; a personal
 *  install never does, so the app opens straight away. */
function Root() {
  const [signedIn, setSignedIn] = useState<boolean | null>(null);
  useEffect(() => void fetch("/api/status").then((r) => r.status !== 401, () => true).then(setSignedIn), []);
  return signedIn === null ? null : signedIn ? <App /> : <Login />;
}

// biome-ignore lint/style/noNonNullAssertion: index.html always has #root
createRoot(document.getElementById("root")!).render(<Root />);
