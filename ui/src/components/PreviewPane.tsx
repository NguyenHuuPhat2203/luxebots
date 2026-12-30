import { type ChangeEvent, type FormEvent, type ReactNode, useState } from "react";
import { address } from "../preview_address.ts";
import "../styles/preview.css";

type PreviewPaneProps = {
  url: string;
  onMoved: (moved: { url: string }) => void;
};

type AddressBarProps = PreviewPaneProps & {
  addressError: string;
  setAddressError: (error: string) => void;
  onReload: () => void;
};

function AddressBar(props: AddressBarProps): ReactNode {
  const { url, onMoved, addressError, setAddressError, onReload } = props;
  const [text, setText] = useState(url);
  const appOrigin = location.origin;
  const load = (event: FormEvent): void => {
    event.preventDefault();
    const checked = address(text, appOrigin);
    if (!checked.ok) {
      setAddressError(checked.why);
      return;
    }
    setAddressError("");
    setText(checked.url);
    onMoved({ url: checked.url });
    onReload();
  };
  return (
    <form className="preview-bar" onSubmit={load}>
      <input
        type="text"
        aria-label="Address of the app"
        aria-invalid={addressError !== ""}
        aria-describedby={addressError === "" ? undefined : "pv-why"}
        placeholder="Address, for example localhost:5173"
        inputMode="url"
        autoComplete="off"
        spellCheck={false}
        value={text}
        onChange={(event: ChangeEvent<HTMLInputElement>): void => setText(event.target.value)}
      />
      <button type="button" disabled={url === ""} onClick={onReload}>
        Reload
      </button>
      {url !== "" && (
        <a className="preview-open" href={url} target="_blank" rel="noopener noreferrer">
          Open in a tab
        </a>
      )}
    </form>
  );
}

export default function PreviewPane({ url, onMoved }: PreviewPaneProps): ReactNode {
  const [addressError, setAddressError] = useState("");
  const [reloadCount, setReloadCount] = useState(0);
  return (
    <div className="preview">
      <AddressBar
        url={url}
        onMoved={onMoved}
        addressError={addressError}
        setAddressError={setAddressError}
        onReload={(): void => setReloadCount((count: number): number => count + 1)}
      />
      {addressError !== "" && (
        <p id="pv-why" className="preview-why" role="alert">
          {addressError}
        </p>
      )}
      {url === "" ? (
        <p className="work-none preview-none">
          Start the app and type its address above, or set <code>url</code> under{" "}
          <code>[staging]</code> in <code>.luxebots/checks.toml</code> to open it here every time.
        </p>
      ) : (
        <iframe
          key={reloadCount}
          title={`Preview of ${url}`}
          src={url}
          sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-modals"
          referrerPolicy="no-referrer"
        />
      )}
    </div>
  );
}
