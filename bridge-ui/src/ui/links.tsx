/** Mantine's anchor, button, icon button, nav link and menu item as the router's links, so every
 * link's address and params are checked against the routes (TanStack
 * Router's pattern for Mantine: a plain component first, then the link). */

import {
  ActionIcon,
  type ActionIconProps,
  Anchor,
  type AnchorProps,
  Button,
  type ButtonProps,
  Group,
  Menu,
  type MenuItemProps,
  NavLink,
  type NavLinkProps,
} from "@mantine/core";
import { createLink, type LinkComponent, useRouter } from "@tanstack/react-router";
import { type AnchorHTMLAttributes, type MouseEvent, type ReactNode, type Ref, useContext } from "react";

import { ActionGlyph } from "./actionIcons";
import { TrailBackContext } from "./trailBack";

type Native = Omit<AnchorHTMLAttributes<HTMLAnchorElement>, "color" | "style">;

function MantineAnchor(props: AnchorProps & Native & { ref?: Ref<HTMLAnchorElement> }) {
  return <Anchor {...props} />;
}
function MantineButton(props: ButtonProps & Native & { ref?: Ref<HTMLAnchorElement> }) {
  return <Button component="a" {...props} />;
}
function MantineActionIcon(props: ActionIconProps & Native & { ref?: Ref<HTMLAnchorElement> }) {
  return <ActionIcon component="a" {...props} />;
}
function MantineNavLink(props: NavLinkProps & Native & { ref?: Ref<HTMLAnchorElement> }) {
  return <NavLink component="a" {...props} />;
}
function MantineMenuItem(props: MenuItemProps & Native & { ref?: Ref<HTMLAnchorElement> }) {
  return <Menu.Item component="a" {...props} />;
}

const LinkedAnchor = createLink(MantineAnchor);
const LinkedButton = createLink(MantineButton);
const LinkedNavLink = createLink(MantineNavLink);
const LinkedActionIcon = createLink(MantineActionIcon);
const LinkedMenuItem = createLink(MantineMenuItem);

export const AnchorLink: LinkComponent<typeof MantineAnchor> = (props) => <LinkedAnchor {...props} />;
export const ButtonLink: LinkComponent<typeof MantineButton> = (props) => <LinkedButton {...props} />;
export const NavLinkLink: LinkComponent<typeof MantineNavLink> = (props) => <LinkedNavLink {...props} />;
/** A menu's item as a link (in a `Menu.Dropdown`): it closes the menu as any item does. */
export const MenuItemLink: LinkComponent<typeof MantineMenuItem> = (props) => <LinkedMenuItem {...props} />;
/** An icon as a link: give it an `aria-label`, also shown on hover. */
export const ActionIconLink: LinkComponent<typeof MantineActionIcon> = (props) => <LinkedActionIcon {...props} />;
/** What a link that shows its page where it is (in a panel, a dialog) on a plain click is given: the page tabs
 * leave such a click to it (`data-opens-here`). With Cmd or Ctrl held, or the middle button, its address opens
 * in a tab, as any link's. */
export function opensHere(show: () => void) {
  return {
    "data-opens-here": "",
    onClick: (event: MouseEvent) => {
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      show();
    },
  };
}
function MantineBackButton({ parentNamed: _, ...props }: ButtonProps & Native & { ref?: Ref<HTMLAnchorElement>; parentNamed?: boolean }) {
  return <Button component="a" {...props} />;
}
const LinkedBackButton = createLink(MantineBackButton);
const pathOf = (href: string) => decodeURIComponent(new URL(href, "http://control.room").pathname);

/** A page's way back, above its title: give it what the page belongs to (a mission's campaign, an experiment's
 * launch, ...) and its name ("Back to campaign vit"). In a tab it goes back where the tab's trail came from instead,
 * named as the trail names it, as a click on that page of the trail does; when that isn't the page's parent, an
 * "Up to …" link to the parent comes with it, unless `parentNamed` says the page links its parent elsewhere (in its
 * header, or a list a tool window shows). */
export const BackLink: LinkComponent<typeof MantineBackButton> = (props) => {
  const back = useContext(TrailBackContext);
  const router = useRouter();
  const look = { variant: "subtle", size: "compact-xs", w: "fit-content", leftSection: <ActionGlyph action="back" /> } as const;
  if (!back) return <LinkedBackButton {...look} {...props} />;
  const { children: _, parentNamed, ...link } = props as typeof props & { parentNamed?: boolean };
  const parent = router.buildLocation(link as never).href;
  const toTrail = <GoTo href={back.href} glyph="back" here>Back to {back.name}</GoTo>;
  if (parentNamed || pathOf(parent) === pathOf(back.href)) return toTrail;
  return (
    <Group gap={4}>
      {toTrail}
      <GoTo href={parent} glyph="up">Up to {back.nameOf(parent)}</GoTo>
    </Group>
  );
};

/** A back link's button to a page given by its address, shown in the tab as a link to it would be; `here`: always in
 * this tab, also when the page is open in another (as a click on the trail). */
function GoTo({ href, glyph, here = false, children }: { href: string; glyph: "back" | "up"; here?: boolean; children: ReactNode }) {
  const router = useRouter();
  return (
    <Button component="a" href={href} variant="subtle" size="compact-xs" w="fit-content" leftSection={<ActionGlyph action={glyph} />}
      data-opens-here={here ? "" : undefined}
      onClick={(event: MouseEvent) => {
        if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        void router.navigate({ href });
      }}>
      {children}
    </Button>
  );
}
