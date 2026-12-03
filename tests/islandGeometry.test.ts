import { describe, expect, it } from "vitest";
import {
  HOT_STRIP,
  ISLAND_WINDOW,
  islandBounds,
  matchScreen,
  notchOf,
  type NativeScreen,
} from "../src/main/islandGeometry.js";

// A MacBook Air 13" (1470 × 956 points), as macOS describes it: the notch is
// the gap between the two top areas left for the menu bar.
const air: NativeScreen = { frame: [0, 0, 1470, 956], left: [0, 924, 646, 32], right: [825, 924, 645, 32] };
// A monitor above it, with no notch: macOS gives it empty top areas.
const monitor: NativeScreen = { frame: [-200, 956, 1920, 1080], left: [0, 0, 0, 0], right: [0, 0, 0, 0] };

describe("notchOf", () => {
  it("finds the notch between the two top areas", () => {
    expect(notchOf(air)).toEqual({ x: 646, width: 179, height: 32 });
  });

  it("finds none on a screen without one", () => {
    expect(notchOf(monitor)).toBeNull();
  });
});

describe("matchScreen", () => {
  it("matches Electron's display to macOS's screen, whose origin is at the bottom", () => {
    expect(matchScreen({ bounds: { x: 0, y: 0, width: 1470, height: 956 } }, [monitor, air], 956)).toBe(air);
    expect(matchScreen({ bounds: { x: -200, y: -1080, width: 1920, height: 1080 } }, [air, monitor], 956)).toBe(
      monitor,
    );
  });

  it("finds nothing for a screen macOS did not list", () => {
    expect(matchScreen({ bounds: { x: 3000, y: 0, width: 1470, height: 956 } }, [air], 956)).toBeUndefined();
  });
});

describe("islandBounds", () => {
  const display = { bounds: { x: 0, y: 0, width: 1470, height: 956 } };
  const notch = { x: 646, width: 179, height: 32 };

  it("is only the notch when closed", () => {
    expect(islandBounds(display, notch, "closed")).toEqual({ x: 646, y: 0, width: 179, height: 32 });
  });

  it("is a large window centred on the notch when open", () => {
    const open = islandBounds(display, notch, "active");
    expect(open).toEqual({ x: Math.round(735.5 - ISLAND_WINDOW.width / 2), y: 0, ...ISLAND_WINDOW });
  });

  it("is a thin strip at the top middle of a screen without a notch", () => {
    const other = { bounds: { x: -200, y: -1080, width: 1920, height: 1080 } };
    expect(islandBounds(other, null, "closed")).toEqual({
      x: -200 + 960 - HOT_STRIP.width / 2,
      y: -1080,
      ...HOT_STRIP,
    });
  });
});
