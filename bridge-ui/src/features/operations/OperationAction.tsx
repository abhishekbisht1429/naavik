/** An action on the bridge, done only as it was shown: the button
 * prepares it, a dialog shows what it would do, Confirm runs it, and a
 * drawer follows it to its end. */

import { Button, type ButtonProps, Drawer, Group, Modal, Stack, Tooltip } from "@mantine/core";
import { type ReactNode, useState } from "react";

import type { OperationKind, OperationRequest } from "../../api/hooks";
import { ActionGlyph } from "../../ui/actionIcons";
import { OperationPanel } from "./OperationPanel";
import { PreparedConfirm, PreparedPlan, usePrepared } from "./prepared";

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
}: OperationActionProps<K>) {
  const prepared = usePrepared(kind);
  const [following, setFollowing] = useState<{ operation: string; fetched: boolean } | null>(null);
  const close = prepared.reset;
  const ask = (asked: OperationRequest<K> = request) => prepared.ask(asked);
  return (
    <>
      {trigger ? trigger(ask, prepared.preparing) : (
        <Tooltip label={disabledReason} disabled={!disabled || !disabledReason}>
          <span style={{ display: "inline-flex" }}>
            <Button color={color} variant={variant} leftSection={<ActionGlyph action={kind} />}
              size={size} onClick={() => ask()} loading={prepared.preparing} disabled={disabled}>
              {label}
            </Button>
          </span>
        </Tooltip>
      )}
      <Modal opened={prepared.answered} onClose={close} title={label} size="lg">
        <Stack>
          <PreparedPlan state={prepared} />
          <Group justify="flex-end">
            <Button variant="default" onClick={close}>
              Close
            </Button>
            <PreparedConfirm state={prepared} color={color} onStarted={(operation, fetched) => {
              close();
              if (onStarted && !fetched) onStarted(operation);
              else setFollowing({ operation, fetched });
            }} />
          </Group>
        </Stack>
      </Modal>
      <Drawer opened={following !== null} onClose={() => setFollowing(null)} position="right" size="lg"
        title={following?.fetched ? "Download datasets" : label}>
        {following && <OperationPanel operation={following.operation} onSucceeded={following.fetched ? undefined : onSucceeded} />}
      </Drawer>
    </>
  );
}
