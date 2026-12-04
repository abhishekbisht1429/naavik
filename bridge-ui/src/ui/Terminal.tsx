/** Raw program output in a terminal (xterm.js): terminal codes, colours
 * and carriage returns (progress bars) as the program meant them. Text
 * only: nothing it shows is read as HTML. */

import "@xterm/xterm/css/xterm.css";

import { Box } from "@mantine/core";
import { FitAddon } from "@xterm/addon-fit";
import { type ITheme, Terminal as XTerm } from "@xterm/xterm";
import { useEffect, useRef } from "react";

import { useShownScheme } from "./appearance";
import { withStyleNonce } from "./nonce";
import type { Output } from "./output";

/** Its colours in Neon (else xterm's own). */
const NEON: ITheme = {
  background: "#05060b", foreground: "#d6e6ff", cursor: "#22e6ff", selectionBackground: "#22e6ff55",
  black: "#16233d", red: "#ff5a72", green: "#3dff9e", yellow: "#ffcf5c", blue: "#4da3ff", magenta: "#ff5ad1", cyan: "#22e6ff", white: "#d6e6ff",
  brightBlack: "#6b80a8", brightRed: "#ff8296", brightGreen: "#8affc4", brightYellow: "#ffe08a", brightBlue: "#8cc4ff", brightMagenta: "#ff9be4", brightCyan: "#8af2ff", brightWhite: "#ffffff",
};

export function Terminal({ output, height = 420 }: { output: Output; height?: number }) {
  const element = useRef<HTMLDivElement>(null);
  const terminal = useRef<XTerm | null>(null);
  const shown = useRef({ generation: -1, next: 0 });

  useEffect(() => {
    const term = new XTerm({ convertEol: true, scrollback: 10_000, disableStdin: true, fontSize: 12 });
    const fit = new FitAddon();
    term.loadAddon(fit);
    // Its own style elements (theme, cell sizes) take the page's nonce.
    withStyleNonce(() => term.open(element.current!));
    terminal.current = term;
    const resize = new ResizeObserver(() => fit.fit());
    resize.observe(element.current!);
    return () => {
      resize.disconnect();
      term.dispose();
      terminal.current = null;
      shown.current = { generation: -1, next: 0 };
    };
  }, []);

  const neon = useShownScheme() === "neon";
  useEffect(() => {
    // Its theme is a style element too: with the page's nonce.
    withStyleNonce(() => {
      if (terminal.current) terminal.current.options.theme = neon ? NEON : {};
    });
  }, [neon]);

  useEffect(() => {
    const term = terminal.current;
    if (!term) return;
    // A hidden Activity restarts its stream while retaining component state.
    // The new stream starts at chunk zero even when its generation is the same.
    if (shown.current.generation !== output.generation || output.first + output.chunks.length < shown.current.next) {
      term.reset();
      shown.current = { generation: output.generation, next: 0 };
    }
    const from = Math.max(shown.current.next, output.first);
    for (const chunk of output.chunks.slice(from - output.first)) term.write(chunk);
    shown.current.next = output.first + output.chunks.length;
  }, [output]);

  return <Box ref={element} h={height} style={{ borderRadius: 4, overflow: "hidden" }} data-testid="terminal" />;
}
