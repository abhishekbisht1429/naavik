/** Raw program output in a terminal (xterm.js): terminal codes, colours
 * and carriage returns (progress bars) as the program meant them. Text
 * only: nothing it shows is read as HTML. */

import "@xterm/xterm/css/xterm.css";

import { Box } from "@mantine/core";
import { FitAddon } from "@xterm/addon-fit";
import { Terminal as XTerm } from "@xterm/xterm";
import { useEffect, useRef } from "react";

import { withStyleNonce } from "./nonce";
import type { Output } from "./output";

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

  useEffect(() => {
    const term = terminal.current;
    if (!term) return;
    if (shown.current.generation !== output.generation) {
      term.reset();
      shown.current = { generation: output.generation, next: 0 };
    }
    const from = Math.max(shown.current.next, output.first);
    for (const chunk of output.chunks.slice(from - output.first)) term.write(chunk);
    shown.current.next = output.first + output.chunks.length;
  }, [output]);

  return <Box ref={element} h={height} style={{ borderRadius: 4, overflow: "hidden" }} data-testid="terminal" />;
}
