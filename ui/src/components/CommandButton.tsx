import type { ReactNode } from "react";
import type { CardAction } from "../shared.tsx";

type CommandButtonProps = {
  action: CardAction;
  command: string;
  commandKey: string;
  text: string;
  confirmText?: string;
  className?: string;
  title?: string;
  isDisabled?: boolean;
};

export default function CommandButton(props: CommandButtonProps): ReactNode {
  const { action, command, commandKey, text, confirmText, className, title, isDisabled } = props;
  const send = (): void => {
    if (confirmText !== undefined && !window.confirm(confirmText)) return;
    void action.run(command, commandKey);
  };
  return (
    <button
      type="button"
      className={className}
      title={title}
      disabled={!!action.busy || isDisabled}
      onClick={send}
    >
      {action.label(commandKey, text)}
    </button>
  );
}
