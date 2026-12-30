import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import type { StatusBody } from "../../src/core/wire.ts";
import App from "./App";
import { askingFor, Latest, request, showProject, untilRequestsSettle } from "./api";
import Login from "./components/Login.tsx";
import { initialTheme, showTheme } from "./shared";
import { restoreFigureEdits } from "./useEdits";
import "./styles/app.css";

showTheme(initialTheme());
restoreFigureEdits();

const PREVIOUS_PROJECT_HOLD_MS = 800;
const HTTP_UNAUTHORIZED = 401;

type Start = { signedIn: boolean; status: StatusBody | null; generation: number };

const askStatus = (init?: RequestInit): ReturnType<typeof request<StatusBody>> =>
  request<StatusBody>("/api/status", init);

function ignoreHiddenWindowTransition(): void {}

function replaceShownProject(status: StatusBody, setStart: (next: StartUpdate) => void): void {
  const swap = (): Promise<void> => {
    showProject(status.project);
    flushSync(() =>
      setStart((previous) => ({
        signedIn: true,
        status,
        generation: (previous?.generation ?? 0) + 1,
      })),
    );
    return untilRequestsSettle(PREVIOUS_PROJECT_HOLD_MS);
  };
  if (!document.startViewTransition) return void swap();
  document.startViewTransition(swap).ready.catch(ignoreHiddenWindowTransition);
}

type StartUpdate = (previous: Start | null) => Start;

function Root(): ReactNode {
  const [start, setStart] = useState<Start | null>(null);
  const latest = useRef(new Latest());
  useEffect(() => {
    void askStatus().then((reply) => {
      if (reply.ok) showProject(reply.body.project);
      setStart({
        signedIn: reply.ok || reply.status !== HTTP_UNAUTHORIZED,
        status: reply.ok ? reply.body : null,
        generation: 0,
      });
    });
  }, []);
  const onProject = useCallback(async (project: string): Promise<void> => {
    const isLatest = latest.current.start();
    const reply = await askStatus(askingFor(project));
    if (!isLatest()) return;
    if (!reply.ok) return location.reload();
    replaceShownProject(reply.body, setStart);
  }, []);
  if (start === null) return null;
  return start.signedIn ? (
    <App key={start.generation} status={start.status} onProject={onProject} />
  ) : (
    <Login />
  );
}

const container = document.getElementById("root");
if (!container) throw new Error("index.html has no #root element");
createRoot(container).render(<Root />);
