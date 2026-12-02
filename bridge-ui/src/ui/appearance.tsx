/** How the control room looks, as chosen in this browser: the system's
 * colour scheme, light, dark, or Neon (the dark scheme with the colours and
 * glows of theme.css under `data-neon`). */

import { ActionIcon, type MantineColorScheme, Menu, useComputedColorScheme, useMantineColorScheme } from "@mantine/core";
import { useLocalStorage } from "@mantine/hooks";
import { IconBolt, IconDeviceDesktop, IconMoon, IconSun } from "@tabler/icons-react";
import { useLayoutEffect } from "react";

import type { Scheme } from "./palette";

export type Appearance = MantineColorScheme | "neon";

const CHOICES: [Appearance, string, typeof IconSun][] = [
  ["auto", "System", IconDeviceDesktop],
  ["light", "Light", IconSun],
  ["dark", "Dark", IconMoon],
  ["neon", "Neon", IconBolt],
];

/** The appearance chosen, and choosing another. */
function useAppearance(): [Appearance, (appearance: Appearance) => void] {
  const { colorScheme, setColorScheme } = useMantineColorScheme();
  const [neon, setNeon] = useLocalStorage({ key: "naavik-neon", defaultValue: false, getInitialValueInEffect: false });
  const appearance = neon && colorScheme === "dark" ? "neon" : colorScheme;
  return [appearance, (chosen) => {
    setNeon(chosen === "neon");
    setColorScheme(chosen === "neon" ? "dark" : chosen);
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
