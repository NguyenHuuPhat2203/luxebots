import { type FormEvent, useState } from "react";
import { address, startAddress, storeKey } from "../preview";
import { useStored } from "../useStored";
import "../styles/preview.css";

/** The address typed in each repo's Browser pane and not loaded, kept while the page lives. */
const typed = new Map<string, string>();

/** The Browser pane where the page runs in a browser (the desktop app has a browser of its own there, `BrowserPane`): the app
 *  the developer builds, running on this machine, in a frame. The address is typed (Enter loads
 *  it) and only an app on this machine loads (`address`); it opens with the one this repo remembers, else the repo's own
 *  (`declared`, the `[staging] url` of its checks file). Reload loads the frame again, and the address opens in a tab of its
 *  own for what a frame cannot show. An address typed and not loaded is kept while the page lives, for the tab picked
 *  again. */
export default function PreviewPane(p: { repo: string; declared: string | null }) {
  const own = location.origin;
  const [url, setUrl] = useStored(
    storeKey(p.repo),
    (raw) => startAddress(raw, p.declared, own),
    String,
  );
  const [text, setText] = useState(() => typed.get(p.repo) ?? url);
  const type = (t: string) => {
    typed.set(p.repo, t);
    setText(t);
  };
  const [why, setWhy] = useState("");
  const [round, setRound] = useState(0); // a new frame each time the same address is loaded again

  const load = (e: FormEvent) => {
    e.preventDefault();
    const a = address(text, own);
    if (!a.ok) return setWhy(a.why);
    setWhy("");
    setText(a.url);
    setUrl(a.url);
    setRound((n) => n + 1);
    typed.delete(p.repo);
  };

  return (
    <div className="preview">
      <form className="pv-bar" onSubmit={load}>
        <input
          type="text"
          aria-label="Address of the app"
          aria-invalid={why !== ""}
          aria-describedby={why === "" ? undefined : "pv-why"}
          placeholder="Address, for example localhost:5173"
          inputMode="url"
          autoComplete="off"
          spellCheck={false}
          value={text}
          onChange={(e) => type(e.target.value)}
        />
        <button type="button" disabled={url === ""} onClick={() => setRound((n) => n + 1)}>
          Reload
        </button>
        {url !== "" && (
          <a className="pv-open" href={url} target="_blank" rel="noopener noreferrer">
            Open in a tab
          </a>
        )}
      </form>
      {why !== "" && (
        <p id="pv-why" className="pv-why" role="alert">
          {why}
        </p>
      )}
      {url === "" ? (
        <p className="work-none pv-none">
          Start the app and type its address above, or set <code>url</code> under{" "}
          <code>[staging]</code> in <code>.luxebots/checks.toml</code> to open it here every time.
        </p>
      ) : (
        <iframe
          key={round}
          title={`Preview of ${url}`}
          src={url}
          sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-modals"
          referrerPolicy="no-referrer"
        />
      )}
    </div>
  );
}
