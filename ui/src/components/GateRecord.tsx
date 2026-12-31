import { memo, type ReactNode, useState } from "react";
import type { SlipKind } from "../../../src/core/wire.ts";
import { slipBrief } from "../slips.ts";
import { GateShots, gateScreenshots } from "./GateShots.tsx";
import Icon from "./Icon.tsx";

type GateRecordProps = {
  kind: SlipKind;
  gate: string | null;
  text: string;
  data?: object | null;
  id?: number;
};

function GateRecord({ kind, gate, text, data, id }: GateRecordProps): ReactNode {
  const [isOpen, setIsOpen] = useState(false);
  const screenshots = gateScreenshots(gate, data);
  return (
    <div className="receipt" data-row={id}>
      <button type="button" aria-expanded={isOpen} onClick={(): void => setIsOpen(!isOpen)}>
        <Icon name="file-pen" />
        {slipBrief({ kind, gate, data })}
        <Icon name="chevron-right" />
      </button>
      {isOpen && (
        <>
          <pre>{text}</pre>
          {screenshots && <GateShots screenshots={screenshots} />}
        </>
      )}
    </div>
  );
}

export default memo(GateRecord);
