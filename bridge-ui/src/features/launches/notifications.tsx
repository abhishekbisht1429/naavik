/** Browser notifications of a launch's status: "Notify me" on a launch
 * keeps it watched in this browser (`localStorage`), and while a tab of the
 * control room is open, each change of its status (as the bridge says it)
 * shows a notification. Nothing is kept by the bridge; which statuses are
 * final is the domain's to say, so every change is told. */

import { Button, Tooltip } from "@mantine/core";
import { useEffect, useRef, useSyncExternalStore } from "react";

import { ActionGlyph } from "../../ui/actionIcons";
import { useMissionStatus } from "./status";

const KEY = "naavik.notify-missions";
const listeners = new Set<() => void>();

/** The watched missions as `localStorage` has them (the one place they are
 * kept): the same array while its text is unchanged, as React asks of a
 * snapshot. */
let kept: { text: string | null; missions: string[] } = { text: null, missions: [] };

function watchedNow(): string[] {
  const text = localStorage.getItem(KEY);
  if (text !== kept.text) {
    let missions: string[] = [];
    try {
      const parsed: unknown = JSON.parse(text ?? "[]");
      missions = Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string") : [];
    } catch {
      missions = [];
    }
    kept = { text, missions };
  }
  return kept.missions;
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  window.addEventListener("storage", listener);           // changed in another tab
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", listener);
  };
}

/** The missions watched in this browser. */
export function useWatchedMissions(): string[] {
  return useSyncExternalStore(subscribe, watchedNow);
}

function setWatched(mission: string, on: boolean) {
  const now = watchedNow();
  localStorage.setItem(KEY, JSON.stringify(on ? [...new Set([...now, mission])] : now.filter((item) => item !== mission)));
  listeners.forEach((listener) => listener());
}

/** Whether this browser can notify: "granted", "denied", "default" (not
 * asked yet), or "unsupported". */
export function notificationPermission(): NotificationPermission | "unsupported" {
  return typeof Notification === "undefined" ? "unsupported" : Notification.permission;
}

export function NotifyToggle({ mission }: { mission: string }) {
  const on = useWatchedMissions().includes(mission);
  const permission = notificationPermission();
  const blocked = permission === "unsupported" || permission === "denied";
  const toggle = async () => {
    if (!on && permission === "default" && (await Notification.requestPermission()) !== "granted") return;
    setWatched(mission, !on);
  };
  return (
    <Tooltip
      label={
        blocked
          ? "This browser does not allow the control room's notifications"
          : on
            ? "Notifying you here of each change of its status, while a control room tab is open"
            : "Be told here when its status changes"
      }
    >
      <Button size="xs" variant={on ? "filled" : "light"} leftSection={<ActionGlyph action="notify" />} aria-pressed={on} disabled={blocked && !on} onClick={() => void toggle()}>
        {on ? "Notifying" : "Notify me"}
      </Button>
    </Tooltip>
  );
}

function Watch({ mission }: { mission: string }) {
  const status = useMissionStatus(mission).data?.mission.status;
  const before = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (status === undefined) return;
    if (before.current !== undefined && before.current !== status && notificationPermission() === "granted") {
      const shown = new Notification(`${mission}: ${status}`, { body: `was ${before.current}`, tag: `naavik-${mission}` });
      shown.onclick = () => window.focus();
    }
    before.current = status;
  }, [mission, status]);
  return null;
}

/** Watches every mission watched in this browser (mounted once, in the
 * frame of every page). */
export function LaunchWatches() {
  return (
    <>
      {useWatchedMissions().map((mission) => (
        <Watch key={mission} mission={mission} />
      ))}
    </>
  );
}
