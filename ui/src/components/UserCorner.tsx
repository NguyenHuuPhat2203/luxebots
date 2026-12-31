import type { ReactNode, RefObject } from "react";
import type { RateLimit } from "../../../src/core/wire.ts";
import { request } from "../api.ts";
import { quotaLeft } from "../format.ts";
import { AppSettings } from "./deferred_views.ts";
import Avatar from "./Avatar.tsx";
import Icon from "./Icon.tsx";

const MAX_BADGE_COUNT: number = 9;
const FACE_SIZE_PX: number = 34;

const preloadSettings = (): void => void AppSettings.preload();

type ChatAppsBadge = { waiting: number; open: boolean; onOpen: () => void };

type UserCornerProps = {
  name: string;
  signedInUser: string;
  rate: RateLimit | null;
  isCollapsed: boolean;
  isChannel: boolean;
  apps: ChatAppsBadge | null;
  gear: RefObject<HTMLButtonElement | null>;
  hasUpdate: boolean;
  isSheetOpen: boolean;
  onSettings: () => void;
};

export default function UserCorner({
  name,
  signedInUser,
  rate,
  isCollapsed,
  isChannel,
  apps,
  gear,
  hasUpdate,
  isSheetOpen,
  onSettings,
}: UserCornerProps): ReactNode {
  const settingsText = hasUpdate ? "Settings: an update is out" : "Settings";
  if (isCollapsed && isChannel) return null;
  return (
    <div className={isCollapsed ? "user-corner small" : "user-corner"}>
      {!isCollapsed && (
        <>
          <Identity name={name} quota={quotaLeft(rate)} isChannel={isChannel} />
          {signedInUser && <SignOutButton />}
          {apps && <ConnectionsButton apps={apps} />}
        </>
      )}
      {!isChannel && (
        <button
          type="button"
          className="icon-button"
          ref={gear}
          title={settingsText}
          aria-label={settingsText}
          aria-expanded={isSheetOpen}
          onClick={onSettings}
          onPointerEnter={preloadSettings}
          onFocus={preloadSettings}
        >
          <Icon name="settings" />
          {hasUpdate && <b className="badge">1</b>}
        </button>
      )}
    </div>
  );
}

type IdentityProps = { name: string; quota: string | null | undefined; isChannel: boolean };

function Identity({ name, quota, isChannel }: IdentityProps): ReactNode {
  return (
    <>
      <span className="who" aria-hidden>
        <Avatar name={name || "You"} size={FACE_SIZE_PX} color="var(--accent)" />
      </span>
      <span className="user-corner-name">
        <b>{name || "You"}</b>
        {quota && <small>{quota}</small>}
        {isChannel && <small>Settings are in the luxebots app</small>}
      </span>
    </>
  );
}

function SignOutButton(): ReactNode {
  return (
    <button
      type="button"
      className="icon-button"
      title="Sign out"
      aria-label="Sign out"
      onClick={(): void =>
        void request("/api/session", { method: "DELETE" }).then((): void => location.reload())
      }
    >
      <Icon name="log-out" />
    </button>
  );
}

function ConnectionsButton({ apps }: { apps: ChatAppsBadge }): ReactNode {
  return (
    <button
      type="button"
      className="icon-button"
      title="Connect the chat apps and the inbox"
      aria-label={apps.waiting ? `Connections, ${apps.waiting} waiting` : "Connections"}
      aria-expanded={apps.open}
      onClick={apps.onOpen}
      onPointerEnter={preloadSettings}
      onFocus={preloadSettings}
    >
      <Icon name="plug" />
      {apps.waiting > 0 && (
        <b className="badge">
          {apps.waiting > MAX_BADGE_COUNT ? `${MAX_BADGE_COUNT}+` : apps.waiting}
        </b>
      )}
    </button>
  );
}
