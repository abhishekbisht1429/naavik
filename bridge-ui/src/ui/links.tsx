/** Mantine's anchor, button, icon button and nav link as the router's links, so every
 * link's address and params are checked against the routes (TanStack
 * Router's pattern for Mantine: a plain component first, then the link). */

import {
  ActionIcon,
  type ActionIconProps,
  Anchor,
  type AnchorProps,
  Button,
  type ButtonProps,
  NavLink,
  type NavLinkProps,
} from "@mantine/core";
import { createLink, type LinkComponent } from "@tanstack/react-router";
import type { AnchorHTMLAttributes, Ref } from "react";

import { ActionGlyph } from "./actionIcons";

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

const LinkedAnchor = createLink(MantineAnchor);
const LinkedButton = createLink(MantineButton);
const LinkedNavLink = createLink(MantineNavLink);
const LinkedActionIcon = createLink(MantineActionIcon);

export const AnchorLink: LinkComponent<typeof MantineAnchor> = (props) => <LinkedAnchor {...props} />;
export const ButtonLink: LinkComponent<typeof MantineButton> = (props) => <LinkedButton {...props} />;
export const NavLinkLink: LinkComponent<typeof MantineNavLink> = (props) => <LinkedNavLink {...props} />;
/** An icon as a link: give it an `aria-label`, also shown on hover. */
export const ActionIconLink: LinkComponent<typeof MantineActionIcon> = (props) => <LinkedActionIcon {...props} />;
/** A link up to the page this one belongs to (a mission's campaign, an experiment's launch, ...),
 * above the page's title: give it what it goes back to ("Back to campaign vit"). */
export const BackLink: LinkComponent<typeof MantineButton> = (props) => (
  <LinkedButton variant="subtle" size="compact-xs" w="fit-content" leftSection={<ActionGlyph action="back" />} {...props} />
);
