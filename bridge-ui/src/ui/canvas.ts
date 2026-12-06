/** Whether this browser draws on a canvas (jsdom, for one, does not). */
export function canvasDrawn(): boolean {
  return document.createElement("canvas").getContext("2d") !== null;
}
