/** An action on the bridge followed in its own place: its button (`OperationAction`, prepared and confirmed as
 * ever, or started once prepared where it asks so) becomes the operation's progress once it runs (`OperationProgress`), with its whole panel a click away.
 * What it started is kept while the page is open (`useKept`), so a button in a dropdown or a tab shows it again
 * when it is opened again. */

import { Drawer } from "@mantine/core";
import { useState } from "react";

import type { OperationKind } from "../../api/hooks";
import { useKept } from "../../ui/kept";
import { useOpenedFrom } from "../../ui/openedFrom";
import { OperationAction, type OperationActionProps } from "./OperationAction";
import { OperationPanel, OperationProgress } from "./OperationPanel";

export function OperationInPlace<K extends OperationKind>(props: Omit<OperationActionProps<K>, "onStarted">) {
  const [operation, setOperation] = useKept<string | null>(`operationInPlace:${props.kind}:${JSON.stringify(props.request)}`, null);
  const [details, setDetails] = useState(false);
  const opened = useOpenedFrom();
  if (operation === null) return <OperationAction {...props} onStarted={setOperation} />;
  return (
    <>
      {opened.marker}
      <OperationProgress operation={operation} label={props.label} onDetails={() => setDetails(true)}
        onAgain={() => setOperation(null)} onSucceeded={props.onSucceeded} />
      <Drawer opened={details} onClose={() => setDetails(false)} position="right" size="lg" title={props.label} {...opened.box}>
        <OperationPanel operation={operation} />
      </Drawer>
    </>
  );
}
