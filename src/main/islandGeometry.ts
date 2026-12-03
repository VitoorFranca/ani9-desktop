// Where the island goes: the notch of a screen, read from what macOS says
// about it, and the island's window, closed (the notch) or open. No Electron
// here, so it can be tested on its own.

/** The window while the island is open: room for its largest shape and its shadow. */
export const ISLAND_WINDOW = { width: 780, height: 400 };
/** On a screen without a notch, the strip at the top middle that opens the island. */
export const HOT_STRIP = { width: 200, height: 6 };

/** The notch of a screen, in points from its top left corner. */
export interface Notch {
  x: number;
  width: number;
  height: number;
}

/** A screen as macOS describes it (NSScreen): origin at the bottom left of the main screen. */
export interface NativeScreen {
  frame: [number, number, number, number];
  left: [number, number, number, number];
  right: [number, number, number, number];
}

/** The notch between the two top areas macOS leaves for the menu bar; null when there are none. */
export function notchOf(native: NativeScreen): Notch | null {
  const [frameX, , frameWidth] = native.frame;
  const [, , leftWidth, leftHeight] = native.left;
  const [rightX, , rightWidth] = native.right;
  if (leftWidth <= 0 || rightWidth <= 0 || leftHeight <= 0) return null;
  const x = leftWidth;
  const width = rightX - frameX - leftWidth;
  if (width <= 0 || width > frameWidth / 2) return null;
  return { x, width, height: leftHeight };
}

/** Which macOS screen is this Electron display: same size, and the same place once the origins are matched. */
export function matchScreen(
  display: { bounds: { x: number; y: number; width: number; height: number } },
  natives: NativeScreen[],
  mainHeight: number,
): NativeScreen | undefined {
  const { x, y, width, height } = display.bounds;
  return natives.find((native) => {
    const [fx, fy, fw, fh] = native.frame;
    return fx === x && fw === width && fh === height && mainHeight - (fy + fh) === y;
  });
}

/** Where the island's window goes on a screen, closed or open, centred on the notch (or the screen). */
export function islandBounds(
  display: { bounds: { x: number; y: number; width: number; height: number } },
  notch: Notch | null,
  shape: "closed" | "active",
): { x: number; y: number; width: number; height: number } {
  const centre = display.bounds.x + (notch ? notch.x + notch.width / 2 : display.bounds.width / 2);
  const size = shape === "active" ? ISLAND_WINDOW : notch ? { width: notch.width, height: notch.height } : HOT_STRIP;
  return { x: Math.round(centre - size.width / 2), y: display.bounds.y, width: size.width, height: size.height };
}
