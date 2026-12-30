import { type ChangeEvent, type ReactNode, useCallback, useRef, useState } from "react";
import type { CopyTo, CopyView } from "../../../src/core/wire.ts";
import { exportHref } from "../chat_list.ts";
import { useDismiss, useMenuKeys } from "../shared.tsx";
import { waysOf } from "../slips.ts";
import Icon from "./Icon.tsx";

const DISCARD_COPY_QUESTION =
  "Throw away this task's copy of the code? What you did not bring into your folder or push is lost.";

const CHAT_COMMANDS = [
  { label: "New session", text: "/new" },
  { label: "Compact", text: "/compact" },
  {
    label: "Clear history",
    text: "/clear",
    sure: "Clear this chat's history and context? Its cost stays.",
  },
  { label: "Save as skill", text: "/learn" },
] as const;

type ExportFormat = "md" | "html";

type ChatHeadProps = {
  title: string;
  about: string;
  selected: string;
  onStop: (() => void) | null;
  admin: boolean;
  onSend: (text: string) => void;
  copy: CopyView | null;
  onCopy: (destination: CopyTo | "discard") => void;
};

type ExportChoice = {
  isExporting: boolean;
  setExporting: (isExporting: boolean) => void;
  format: ExportFormat;
  setFormat: (format: ExportFormat) => void;
  keepSecrets: boolean;
  setKeepSecrets: (keepSecrets: boolean) => void;
};

type ChatMenu = ExportChoice & {
  isOpen: boolean;
  setOpen: (isOpen: boolean) => void;
  close: () => void;
};

function useChatMenu(menuButton: { readonly current: HTMLButtonElement | null }): ChatMenu {
  const [isOpen, setOpen] = useState(false);
  const [isExporting, setExporting] = useState(false);
  const [format, setFormat] = useState<ExportFormat>("md");
  const [keepSecrets, setKeepSecrets] = useState(false);
  const close = useCallback((): void => {
    setOpen(false);
    setExporting(false);
    setKeepSecrets(false);
    menuButton.current?.focus();
  }, [menuButton]);
  return {
    isOpen,
    setOpen,
    close,
    isExporting,
    setExporting,
    format,
    setFormat,
    keepSecrets,
    setKeepSecrets,
  };
}

export default function ChatHead({
  title,
  about,
  selected,
  onStop,
  admin,
  onSend,
  copy,
  onCopy,
}: ChatHeadProps): ReactNode {
  const menuRoot = useRef<HTMLDivElement>(null);
  const menuButton = useRef<HTMLButtonElement>(null);
  const menu = useChatMenu(menuButton);
  useDismiss(menu.isOpen, menuRoot, menu.close);
  const menuKeys = useMenuKeys(menu.isOpen, menu.close);
  return (
    <div className="chat-head">
      <div className="chat-title">
        <h1 title={title}>{title}</h1>
        <small title={copy?.dir}>{about}</small>
      </div>
      {copy?.pr && (
        <a className="chat-pull-request" href={copy.pr.url} target="_blank" rel="noreferrer">
          <Icon name="git-branch" />
          {copy.pr.ref}
        </a>
      )}
      {onStop && (
        <button type="button" onClick={onStop}>
          Stop
        </button>
      )}
      <div className="popover" ref={menuRoot}>
        <button
          ref={menuButton}
          type="button"
          className="icon-button"
          title="More"
          aria-label="Chat menu"
          aria-haspopup="menu"
          aria-expanded={menu.isOpen}
          onClick={(): void => menu.setOpen(!menu.isOpen)}
        >
          <Icon name="ellipsis" />
        </button>
        {menu.isOpen && (
          <div className="popover-panel menu" role="menu" aria-label="This chat" {...menuKeys}>
            <ul className="popover-list" role="none">
              <CopyItems copy={copy} onCopy={onCopy} close={menu.close} />
              <CommandItems onSend={onSend} close={menu.close} />
              <ExportItems menu={menu} selected={selected} admin={admin} />
            </ul>
          </div>
        )}
      </div>
    </div>
  );
}

type CopyItemsProps = Pick<ChatHeadProps, "copy" | "onCopy"> & { close: () => void };

function CopyItems({ copy, onCopy, close }: CopyItemsProps): ReactNode {
  if (!copy) return null;
  return (
    <>
      {waysOf(copy).map((way) => (
        <li key={way.to} role="none">
          <button
            type="button"
            role="menuitem"
            onClick={(): void => {
              close();
              onCopy(way.to);
            }}
          >
            <span>{way.label}</span>
          </button>
        </li>
      ))}
      <li role="none">
        <button
          type="button"
          role="menuitem"
          onClick={(): void => {
            close();
            if (confirm(DISCARD_COPY_QUESTION)) onCopy("discard");
          }}
        >
          <span>Discard this copy</span>
        </button>
      </li>
    </>
  );
}

type CommandItemsProps = Pick<ChatHeadProps, "onSend"> & { close: () => void };

function CommandItems({ onSend, close }: CommandItemsProps): ReactNode {
  return CHAT_COMMANDS.map((command) => (
    <li key={command.text} role="none">
      <button
        type="button"
        role="menuitem"
        onClick={(): void => {
          close();
          if (!("sure" in command) || confirm(command.sure)) onSend(command.text);
        }}
      >
        <span>{command.label}</span>
        <small>{command.text}</small>
      </button>
    </li>
  ));
}

type ExportItemsProps = { menu: ChatMenu; selected: string; admin: boolean };

function ExportItems({ menu, selected, admin }: ExportItemsProps): ReactNode {
  const { isExporting, setExporting } = menu;
  return (
    <>
      <li role="none">
        <button
          type="button"
          role="menuitem"
          aria-expanded={isExporting}
          onClick={(): void => setExporting(!isExporting)}
        >
          <span>Export…</span>
          <small>/export</small>
        </button>
      </li>
      {isExporting && <ExportForm menu={menu} selected={selected} admin={admin} />}
    </>
  );
}

function ExportForm({ menu, selected, admin }: ExportItemsProps): ReactNode {
  const { format, setFormat, keepSecrets, setKeepSecrets, close } = menu;
  return (
    <li className="export" role="none">
      <label>
        Format
        <select
          value={format}
          onChange={(event: ChangeEvent<HTMLSelectElement>): void =>
            setFormat(event.target.value === "html" ? "html" : "md")
          }
        >
          <option value="md">Markdown</option>
          <option value="html">HTML page</option>
        </select>
      </label>
      {admin && (
        <label className="check">
          <input
            type="checkbox"
            checked={keepSecrets}
            onChange={(event: ChangeEvent<HTMLInputElement>): void =>
              setKeepSecrets(event.target.checked)
            }
          />
          Keep secrets and personal data
        </label>
      )}
      {keepSecrets && (
        <p className="export-warning" role="alert">
          Not redacted: the file may hold keys, tokens, addresses and phone numbers. Keep it to
          yourself.
        </p>
      )}
      <a
        role="menuitem"
        href={exportHref(selected, format, keepSecrets)}
        download
        onClick={(): void => void setTimeout(close)}
      >
        Download
      </a>
      <small>
        Redaction lowers the risk, it is no guarantee: read the file before you share it.
      </small>
    </li>
  );
}
