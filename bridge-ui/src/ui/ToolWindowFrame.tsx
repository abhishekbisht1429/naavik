/** The frame of tool windows (`toolWindows`): the main area in the
 * centre, the windows open at the corners on its sides, and the stripes of
 * their buttons. A window alone on its side takes the full height; two on
 * a side share it, the top corner's above the bottom corner's.
 *
 * Minimal, and opened on use: a stripe shows a window that is always there
 * (`contextual` false) or one the open page gives something to show
 * (`useToolWindowContent`); such a window opens by itself the first time it
 * has something, if its corner is free and the user has not closed it. */

import { ActionIcon, Box, Group, Menu, Text, Tooltip } from "@mantine/core";
import {
  type ComponentType,
  createContext,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from "react";
import { Group as PanelGroup, Panel, Separator } from "react-resizable-panels";

import {
  closed,
  type Corner,
  CORNER_NAMES,
  cornerOf,
  CORNERS,
  CORNERS_OF,
  moved,
  openedIfFree,
  readLayout,
  saveLayout,
  type Side,
  type ToolWindowLayout,
  toggled,
} from "./toolWindows";

export interface ToolWindow {
  id: string;
  title: string;
  /** What its stripe shows (its title is its name, and its tooltip). */
  icon: ComponentType<{ size?: number | string; stroke?: number | string }>;
  /** Where it docks until the user moves it. */
  corner: Corner;
  /** Shown only while a page gives it something to show; else always. */
  contextual?: boolean;
  /** What an always-there window shows. */
  render?: () => ReactNode;
}

/** What the open pages give the contextual windows to show, by window:
 * kept outside React state, so a page setting it re-renders only the
 * windows and stripes, never itself. */
class ContentStore {
  private content = new Map<string, ReactNode>();
  private listeners = new Set<() => void>();
  private version = 0;

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  snapshot = () => this.version;

  get(id: string): ReactNode | undefined {
    return this.content.get(id);
  }

  has(id: string): boolean {
    return this.content.has(id);
  }

  /** Set (or with undefined, clear) what `id` shows; whether it had nothing. */
  set(id: string, node: ReactNode | undefined): boolean {
    const hadNothing = !this.content.has(id);
    if (node === undefined) this.content.delete(id);
    else this.content.set(id, node);
    this.version += 1;
    for (const listener of this.listeners) listener();
    return hadNothing;
  }
}

interface FrameState {
  windows: ToolWindow[];
  layout: ToolWindowLayout;
  store: ContentStore;
  toggle: (id: string) => void;
  close: (corner: Corner) => void;
  move: (id: string, to: Corner) => void;
  openIfFree: (id: string) => void;
}

const Frame = createContext<FrameState | null>(null);

function useFrame(): FrameState {
  const frame = useContext(Frame);
  if (!frame) throw new Error("a tool window is used outside the ToolWindowFrame");
  return frame;
}

/** Give contextual window `id` something to show while the calling page
 * is open (undefined: nothing); it opens by itself the first time. */
export function useToolWindowContent(id: string, content: ReactNode | undefined): void {
  const { store, openIfFree } = useFrame();
  useEffect(() => {
    if (store.set(id, content) && content !== undefined) openIfFree(id);
  });
  useEffect(() => () => void store.set(id, undefined), [id, store]);
}

function useStoreVersion(store: ContentStore): number {
  return useSyncExternalStore(store.subscribe, store.snapshot);
}

function WindowBox({ window, corner }: { window: ToolWindow; corner: Corner }) {
  const { store, toggle, close, move } = useFrame();
  useStoreVersion(store);
  const body = window.contextual ? store.get(window.id) : window.render?.();
  const onKeyDown = (event: ReactKeyboardEvent<HTMLElement>) => {
    // Pressed in the window itself: a dialog opened from it (elsewhere in the document) closes alone.
    if (event.key === "Escape" && !event.defaultPrevented && event.currentTarget.contains(event.target as Node)) close(corner);
  };
  return (
    <Box
      role="region"
      aria-label={window.title}
      data-tool-window
      onKeyDown={onKeyDown}
      h="100%"
      style={{ display: "flex", flexDirection: "column", borderColor: "var(--mantine-color-default-border)" }}
    >
      <Group justify="space-between" px="sm" py={4} wrap="nowrap" style={{ borderBottom: "1px solid var(--mantine-color-default-border)" }}>
        <Text size="sm" fw={600}>
          {window.title}
        </Text>
        <Group gap={2} wrap="nowrap">
          <Menu position="bottom-end" withinPortal>
            <Menu.Target>
              <ActionIcon variant="subtle" size="sm" aria-label={`${window.title} options`}>
                ⋯
              </ActionIcon>
            </Menu.Target>
            <Menu.Dropdown>
              {CORNERS.filter((other) => other !== corner).map((other) => (
                <Menu.Item key={other} onClick={() => move(window.id, other)}>
                  Move to the {CORNER_NAMES[other]}
                </Menu.Item>
              ))}
            </Menu.Dropdown>
          </Menu>
          <ActionIcon variant="subtle" size="sm" aria-label={`Hide ${window.title}`} onClick={() => toggle(window.id)}>
            ×
          </ActionIcon>
        </Group>
      </Group>
      <Box p="sm" style={{ flex: 1, minHeight: 0, overflow: "auto" }}>
        {body}
      </Box>
    </Box>
  );
}

/** A side's window, or its two, split. */
function SideWindows({ side, windows }: { side: Side; windows: Record<Corner, ToolWindow | null> }) {
  const [top, bottom] = CORNERS_OF[side];
  const topWindow = windows[top];
  const bottomWindow = windows[bottom];
  return (
    <PanelGroup orientation="vertical" id={`naavik-${side}`}>
      {topWindow && (
        <Panel id={top} minSize="15%">
          <WindowBox key={topWindow.id} window={topWindow} corner={top} />
        </Panel>
      )}
      {topWindow && bottomWindow && <Separator aria-label={`Resize the ${side} windows`} style={{ height: 4, background: "var(--mantine-color-default-border)" }} />}
      {bottomWindow && (
        <Panel id={bottom} minSize="15%">
          <WindowBox key={bottomWindow.id} window={bottomWindow} corner={bottom} />
        </Panel>
      )}
    </PanelGroup>
  );
}

function Stripe({ side }: { side: Side }) {
  const { windows, layout, store, toggle } = useFrame();
  useStoreVersion(store);
  const shown = (corner: Corner) =>
    windows.filter((window) => cornerOf(layout, window.id, window.corner) === corner && (!window.contextual || store.has(window.id)));
  return (
    <Box
      component="nav"
      aria-label={`${side} tool windows`}
      w={40}
      py="xs"
      style={{
        display: "flex",
        flexDirection: "column",
        justifyContent: "space-between",
        alignItems: "center",
        [side === "left" ? "borderRight" : "borderLeft"]: "1px solid var(--mantine-color-default-border)",
      }}
    >
      {CORNERS_OF[side].map((corner) => (
        <Box key={corner} style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          {shown(corner).map((window) => {
            const open = layout.open[corner] === window.id;
            const number = windows.indexOf(window) + 1;
            return (
              <Tooltip key={window.id} label={`${window.title} (Alt+${number})`} position={side === "left" ? "right" : "left"} openDelay={300}>
                <ActionIcon
                  aria-label={window.title}
                  aria-pressed={open}
                  variant={open ? "light" : "subtle"}
                  color={open ? undefined : "gray"}
                  size="lg"
                  onClick={() => toggle(window.id)}
                >
                  <window.icon size={20} stroke={1.6} />
                </ActionIcon>
              </Tooltip>
            );
          })}
        </Box>
      ))}
    </Box>
  );
}

/** The frame: `windows` at the corners, `children` (the page) in the main
 * area, `header` above it all. */
export function ToolWindowFrame({ windows, header, children }: { windows: ToolWindow[]; header: ReactNode; children: ReactNode }) {
  const [layout, setLayout] = useState<ToolWindowLayout>(() => readLayout());
  const store = useMemo(() => new ContentStore(), []);
  const change = useCallback((next: (current: ToolWindowLayout) => ToolWindowLayout) => {
    setLayout((current) => {
      const updated = next(current);
      if (updated !== current) saveLayout(updated);
      return updated;
    });
  }, []);
  const byId = useMemo(() => new Map(windows.map((window) => [window.id, window])), [windows]);
  const cornerOfId = useCallback(
    (current: ToolWindowLayout, id: string) => cornerOf(current, id, byId.get(id)?.corner ?? "left-top"),
    [byId],
  );
  const frame = useMemo<FrameState>(
    () => ({
      windows,
      layout,
      store,
      toggle: (id) => change((current) => toggled(current, id, cornerOfId(current, id))),
      close: (corner) => change((current) => closed(current, corner)),
      move: (id, to) => change((current) => moved(current, id, cornerOfId(current, id), to)),
      openIfFree: (id) => change((current) => openedIfFree(current, id, cornerOfId(current, id))),
    }),
    [windows, layout, store, change, cornerOfId],
  );

  // Alt+1..9: the window of that number, as IntelliJ.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!event.altKey || event.ctrlKey || event.metaKey) return;
      // Behind a dialog, the windows stay as they are (it may be one's, with changes not saved).
      if (document.querySelector('[role="dialog"][aria-modal="true"]')) return;
      const number = Number.parseInt(event.key, 10);
      const window = windows[number - 1];
      if (!window || (window.contextual && !store.has(window.id))) return;
      event.preventDefault();
      frame.toggle(window.id);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [windows, store, frame]);

  // A window open at a corner it is no longer at, or one that has nothing
  // to show now, is not drawn (its place is kept until it has again).
  useStoreVersion(store);
  const openAt = (corner: Corner): ToolWindow | null => {
    const window = byId.get(layout.open[corner] ?? "");
    if (!window || cornerOf(layout, window.id, window.corner) !== corner) return null;
    return window.contextual && !store.has(window.id) ? null : window;
  };
  const shown = Object.fromEntries(CORNERS.map((corner) => [corner, openAt(corner)])) as Record<Corner, ToolWindow | null>;
  const isOpen = (side: Side) => CORNERS_OF[side].some((corner) => shown[corner]);

  return (
    <Frame.Provider value={frame}>
      <Box h="100vh" style={{ display: "flex", flexDirection: "column" }}>
        {header}
        <Box style={{ display: "flex", flex: 1, minHeight: 0 }}>
          <Stripe side="left" />
          <PanelGroup orientation="horizontal" id="naavik-frame" style={{ flex: 1, minWidth: 0 }}>
            {isOpen("left") && (
              <>
                <Panel id="left" defaultSize="24%" minSize="12%">
                  <SideWindows side="left" windows={shown} />
                </Panel>
                <Separator style={{ width: 4, background: "var(--mantine-color-default-border)" }} />
              </>
            )}
            <Panel id="centre" minSize="30%">
              {/* What is in it scrolls on its own (each page tab does). */}
              <Box component="main" h="100%" style={{ display: "flex", flexDirection: "column", overflow: "hidden" }}>
                {children}
              </Box>
            </Panel>
            {isOpen("right") && (
              <>
                <Separator style={{ width: 4, background: "var(--mantine-color-default-border)" }} />
                <Panel id="right" defaultSize="36%" minSize="15%">
                  <SideWindows side="right" windows={shown} />
                </Panel>
              </>
            )}
          </PanelGroup>
          <Stripe side="right" />
        </Box>
      </Box>
    </Frame.Provider>
  );
}
