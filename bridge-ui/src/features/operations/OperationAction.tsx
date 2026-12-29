/** An action on the bridge, done only as it was shown: the button
 * prepares it, a dialog shows what it would do, Confirm runs it, and a
 * drawer follows it to its end. One that destroys nothing, is small and
 * can be repeated may start once prepared (`withoutConfirming`): its
 * dialog is shown only when something is wrong with its plan. */

import { Button, type ButtonProps, Drawer, Group, Modal, Stack, Tooltip } from "@mantine/core";
import { type ReactNode, useState } from "react";

import type { OperationKind, OperationRequest } from "../../api/hooks";
import { ActionGlyph } from "../../ui/actionIcons";
import { useOpenedFrom } from "../../ui/openedFrom";
import { OperationPanel } from "./OperationPanel";
import { type OnStarted, PreparedConfirm, PreparedPlan, usePrepared } from "./prepared";

export interface OperationActionProps<K extends OperationKind> {
  kind: K;
  request: OperationRequest<K>;
  label: string;
  color?: ButtonProps["color"];
  variant?: ButtonProps["variant"];
  size?: ButtonProps["size"];
  /** Not offered now (what it would act on has problems). */
  disabled?: boolean;
  disabledReason?: string;
  /** Drawn instead of the button: asks for more first, then prepares. */
  trigger?: (prepare: (request: OperationRequest<K>) => void, preparing: boolean) => ReactNode;
  /** Called when the operation it started has succeeded. */
  onSucceeded?: () => void;
  /** Called with the operation it started, which it then does not follow itself (no drawer): `OperationInPlace`. */
  onStarted?: (operation: string) => void;
  /** It starts once prepared, with no dialog to confirm, when nothing is wrong with its plan (no warning, something
   * to do); the dialog shows the plan when something is, or when it did not start. Only for what destroys nothing,
   * spends nothing and can be repeated (a fetch of metrics). */
  withoutConfirming?: boolean;
}

export function OperationAction<K extends OperationKind>({
  kind,
  request,
  label,
  color,
  variant = "light",
  size,
  disabled = false,
  disabledReason,
  trigger,
  onSucceeded,
  onStarted,
  withoutConfirming = false,
}: OperationActionProps<K>) {
  const prepared = usePrepared(kind);
  // Its boxes over what it was opened from, a popover or a menu too.
  const opened = useOpenedFrom();
  const [following, setFollowing] = useState<{ operation: string; fetched: boolean } | null>(null);
  const close = prepared.reset;
  const started: OnStarted = (operation, fetched) => {
    close();
    if (onStarted && !fetched) onStarted(operation);
    else setFollowing({ operation, fetched });
  };
  const ask = (asked: OperationRequest<K> = request) => prepared.ask(asked, withoutConfirming ? started : undefined);
  // Prepared with nothing wrong and starting by itself: nothing to show, until it did not start.
  const starting = withoutConfirming && prepared.clean && !prepared.run.error;
  const preparing = prepared.preparing || starting;
  return (
    <>
      {opened.marker}
      {trigger ? trigger(ask, preparing) : (
        <Tooltip label={disabledReason} disabled={!disabled || !disabledReason}>
          <span style={{ display: "inline-flex" }}>
            <Button color={color} variant={variant} leftSection={<ActionGlyph action={kind} />}
              size={size} onClick={() => ask()} loading={preparing} disabled={disabled}>
              {label}
            </Button>
          </span>
        </Tooltip>
      )}
      <Modal opened={prepared.answered && !starting} onClose={close} title={label} size="lg" {...opened.box}>
        <Stack>
          <PreparedPlan state={prepared} />
          <Group justify="flex-end">
            <Button variant="default" onClick={close}>
              Close
            </Button>
            <PreparedConfirm state={prepared} color={color} onStarted={started} />
          </Group>
        </Stack>
      </Modal>
      <Drawer opened={following !== null} onClose={() => setFollowing(null)} position="right" size="lg" {...opened.box}
        title={following?.fetched ? "Download datasets" : label}>
        {following && <OperationPanel operation={following.operation} onSucceeded={following.fetched ? undefined : onSucceeded} />}
      </Drawer>
    </>
  );
}
