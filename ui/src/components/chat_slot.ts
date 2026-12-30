import type { ComponentProps } from "react";
import { humanName } from "../format";
import type { AppModel } from "../useAppModel";
import type ChatPane from "./ChatPane.tsx";

type ChatProps = ComponentProps<typeof ChatPane>;

function composerProps({ workspace, conversation, settings }: AppModel): ChatProps["composer"] {
  return {
    pick: conversation.pick,
    onPick: conversation.setPick,
    hasText: conversation.hasComposerText,
    onTyping: conversation.setHasComposerText,
    onOpen: settings.open,
    setup: workspace.initial?.setup ?? null,
  };
}

function startProps({ workspace, conversation, settings }: AppModel): ChatProps["start"] {
  const { status, personal, admin, channel } = workspace;
  const canCopy = status?.canUseCopies ?? false;
  return {
    name: humanName(status?.user ?? "", status?.email ?? ""),
    mode: conversation.mode,
    onMode: personal ? conversation.setMode : null,
    place: conversation.place,
    onPlace: canCopy ? conversation.setPlace : null,
    teamOn: status?.isTeamEnabled ?? true,
    onTurnOn: admin ? () => void conversation.turnTeamOn() : null,
    signedOut: status?.loggedIn === false && admin,
    onSignIn: channel ? null : () => settings.setSheet("account"),
    approval: status?.approval ?? null,
    onApproval: personal && admin && !channel ? workspace.pickApproval : null,
  };
}

export function chatSlot(app: AppModel): ChatProps {
  const { workspace, conversation, layout } = app;
  return {
    feed: workspace.feed,
    nav: workspace.nav,
    panes: layout.chatPaneLayout,
    view: conversation.view,
    dock: conversation.dock,
    sending: conversation.sending,
    admin: workspace.admin,
    composer: composerProps(app),
    start: startProps(app),
    machine: workspace.hasFiles,
  };
}
