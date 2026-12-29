/** Whether this browser draws on a canvas (jsdom, for one, does not). */
export function canvasDrawn(): boolean {
  return document.createElement("canvas").getContext("2d") !== null;
}

/** Whether this browser draws with WebGL (3-D figures). */
export function webglDrawn(): boolean {
  try {
    return document.createElement("canvas").getContext("webgl2") !== null;
  } catch {
    return false;
  }
}
