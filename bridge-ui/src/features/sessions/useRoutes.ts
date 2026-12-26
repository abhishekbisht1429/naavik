/** The routes of a canvas's lines, kept by what the router read for them (a
 * `RoutingInput`, by what it says): asked again for an input that says the
 * same, nothing is routed. Routes the router has to find (`routedAgain`)
 * are found in a worker, so the page is never held up by them: until it
 * answers, the routes last drawn are given, with the input they were found
 * for (to stretch them from). Where there are no workers they are found in
 * place. */

import { useEffect, useMemo, useReducer, useState } from "react";

import { type RoutedWire, routedAgain, routesOf, type RoutingInput } from "./orthogonal";

/** Routes, and the input they were found for. */
export interface Routed {
  routes: Map<string, RoutedWire>;
  of: RoutingInput;
}

/** How many inputs' routes are kept (those of the cards pointed at in turn, say). */
const KEPT = 12;

class Routes {
  private readonly kept = new Map<string, Routed>();
  private last: Routed | null = null;
  private worker: Worker | null = null;
  /** The input (as text) the worker is routing. */
  private asked: string | null = null;
  private inPlace = typeof Worker === "undefined";

  /** The routes of `input` (`key`: what it says) when they are known or found at once; else those last given
   * (none before the first). */
  drawn(key: string, input: RoutingInput): Routed {
    let known = this.kept.get(key);
    if (known) this.kept.delete(key);
    else if (this.asked !== key && (this.inPlace || !routedAgain(input))) known = { routes: routesOf(input), of: input };
    if (known) this.keep(key, known);
    return (this.last = known ?? this.last ?? { routes: new Map(), of: input });
  }

  /** Has the worker route `input`, unless its routes are known or it is at them already; `done` once they are
   * known. What it was routing for another input is no longer wanted: dropped, unfinished. */
  ask(key: string, input: RoutingInput, done: () => void): void {
    if (this.asked === key) return;
    if (this.asked !== null) this.stop();
    if (this.inPlace || this.kept.has(key)) return;
    this.worker ??= new Worker(new URL("./routes.worker.ts", import.meta.url), { type: "module" });
    this.asked = key;
    this.worker.onmessage = (event: MessageEvent<Map<string, RoutedWire>>) => {
      this.asked = null;
      this.keep(key, { routes: event.data, of: input });
      done();
    };
    // A worker that cannot run (not loaded, say): routed in place from here on.
    this.worker.onerror = () => {
      this.stop();
      this.inPlace = true;
      done();
    };
    this.worker.postMessage(input);
  }

  stop(): void {
    if (this.worker) {
      this.worker.onmessage = null;
      this.worker.onerror = null;
      this.worker.terminate();
    }
    this.worker = null;
    this.asked = null;
  }

  /** The newest last; past `KEPT`, the oldest is forgotten. */
  private keep(key: string, routed: Routed): void {
    this.kept.set(key, routed);
    if (this.kept.size > KEPT) this.kept.delete(this.kept.keys().next().value!);
  }
}

/** The routes to draw for `input`: its own once known (the same object for as long as it says the same), till
 * then those of the input before it. */
export function useRoutes(input: RoutingInput): Routed {
  const [routes] = useState(() => new Routes());
  const [, answered] = useReducer((count: number) => count + 1, 0);
  const key = useMemo(() => JSON.stringify(input), [input]);
  useEffect(() => routes.ask(key, input, answered), [routes, key, input]);
  useEffect(() => () => routes.stop(), [routes]);
  return routes.drawn(key, input);
}
