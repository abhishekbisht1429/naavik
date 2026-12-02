/** How the control room looks, as chosen in this browser: the system's
 * colour scheme, light, dark, or Neon (the dark scheme with the colours and
 * glows of theme.css under `data-neon`; what is shown until one is chosen). */

import { ActionIcon, type MantineColorScheme, type MantineColorSchemeManager, Menu, useComputedColorScheme } from "@mantine/core";
import { IconBolt, IconDeviceDesktop, IconMoon, IconSun } from "@tabler/icons-react";
import { useLayoutEffect, useSyncExternalStore } from "react";

import type { Scheme } from "./palette";

export type Appearance = MantineColorScheme | "neon";

const CHOICES: [Appearance, string, typeof IconSun][] = [
  ["auto", "System", IconDeviceDesktop],
  ["light", "Light", IconSun],
  ["dark", "Dark", IconMoon],
  ["neon", "Neon", IconBolt],
];

const KEY = "naavik-theme";
const DEFAULT: Appearance = "neon";

/** The one value kept, read by every tab; written only when one is chosen. */
function stored(): Appearance {
  try {
    const kept = localStorage.getItem(KEY);
    return CHOICES.some(([choice]) => choice === kept) ? (kept as Appearance) : DEFAULT;
  } catch {
    return DEFAULT;
  }
}

/** The choice of a page that may keep none (its storage blocked). */
let unkept: Appearance | null = null;
const current = () => unkept ?? stored();
const listeners = new Set<() => void>();

function subscribe(listener: () => void): () => void {
  const changed = (event: StorageEvent) => (event.key === KEY || event.key === null) && listener();
  listeners.add(listener);
  window.addEventListener("storage", changed);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", changed);
  };
}

const schemeOf = (appearance: Appearance): MantineColorScheme => (appearance === "neon" ? "dark" : appearance);

/** Mantine's colour scheme is the appearance's. Mantine `set`s what another
 * tab told it: written back, two tabs would answer each other for ever, so
 * nothing is written here. */
export function appearanceManager(): MantineColorSchemeManager {
  let stop = () => {};
  return {
    get: () => schemeOf(current()),
    set: () => {},
    subscribe: (onUpdate) => {
      stop = subscribe(() => onUpdate(schemeOf(current())));
    },
    unsubscribe: () => stop(),
    clear: () => {},
  };
}

/** The appearance chosen, and choosing another. */
function useAppearance(): [Appearance, (appearance: Appearance) => void] {
  return [useSyncExternalStore(subscribe, current), (chosen) => {
    try {
      localStorage.setItem(KEY, chosen);
    } catch {
      unkept = chosen;
    }
    listeners.forEach((listener) => listener());
  }];
}

/** What is shown: light or dark (System: as the system says), or Neon. */
export function useShownScheme(): Scheme {
  const [appearance] = useAppearance();
  const computed = useComputedColorScheme("light");
  return appearance === "neon" ? "neon" : computed;
}

/** Chooses the appearance, and gives the page the one chosen. */
export function AppearanceMenu() {
  const [appearance, choose] = useAppearance();
  const neon = appearance === "neon";
  // Before the page is painted: no flash of plain dark.
  useLayoutEffect(() => {
    document.documentElement.toggleAttribute("data-neon", neon);
  }, [neon]);
  const Icon = CHOICES.find(([choice]) => choice === appearance)![2];
  return (
    <Menu position="bottom-end" withinPortal>
      <Menu.Target>
        <ActionIcon variant="subtle" color="gray" aria-label="Theme" title="Theme">
          <Icon size={16} />
        </ActionIcon>
      </Menu.Target>
      <Menu.Dropdown>
        <Menu.RadioGroup value={appearance} onChange={(value) => choose(value as Appearance)}>
          {CHOICES.map(([choice, label]) => (
            <Menu.RadioItem key={choice} value={choice} closeMenuOnClick>
              {label}
            </Menu.RadioItem>
          ))}
        </Menu.RadioGroup>
      </Menu.Dropdown>
    </Menu>
  );
}
