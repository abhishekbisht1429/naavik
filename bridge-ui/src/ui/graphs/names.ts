/** Where a graph drawing writes names: each in turn takes the first of its places that is free, those that give way
 * only there; so names never pile up where the drawing is crowded (zoomed out). Used by the canvas renderer for its
 * dots' names and the names of rings too small to hold theirs along their arc. */

/** A box on the drawing, in pixels from its top left corner. */
export interface Box {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

/** A name to write: what it names, where it may go (in the order tried), and whether it gives way (written only where
 * it is free) or not (written where it is first asked when nowhere is). */
export interface NameAsked<T> {
  of: T;
  places: Box[];
  givesWay: boolean;
}

export function overlaps(a: Box, b: Box): boolean {
  return !(a.right < b.left || a.left > b.right || a.bottom < b.top || a.top > b.bottom);
}

/** Where each name asked is written, in the order asked: at the first of its places inside the drawing (`drawing`'s
 * size) and clear of what is `taken` and of every name written before it; one that does not give way, at its first
 * place when none is free; one that gives way, nowhere then. */
export function placeNames<T>(asked: readonly NameAsked<T>[], taken: readonly Box[], drawing: { width: number; height: number }): { of: T; at: Box }[] {
  const used = [...taken];
  const written: { of: T; at: Box }[] = [];
  const inside = (place: Box) => place.left >= 0 && place.right <= drawing.width && place.top >= 0 && place.bottom <= drawing.height;
  for (const name of asked) {
    const free = name.places.find((place) => inside(place) && used.every((box) => !overlaps(place, box)));
    const at = free ?? (name.givesWay ? undefined : name.places[0]);
    if (!at) continue;
    used.push(at);
    written.push({ of: name.of, at });
  }
  return written;
}

/** Whether a ring `radius` across (on the drawing) may have its name `width` wide written above it: the name is at
 * most twice as wide as the ring, so it is plainly the ring's; zoomed out, rings shrink and their names go. */
export function nameFitsAbove(width: number, radius: number): boolean {
  return width <= 4 * radius;
}
