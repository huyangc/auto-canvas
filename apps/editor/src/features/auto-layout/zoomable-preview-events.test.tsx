// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it } from "vitest";
import { ZoomablePreview } from "./zoomable-preview";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | undefined;
afterEach(async () => {
  await act(async () => root?.unmount());
  root = undefined;
  document.body.replaceChildren();
});

async function mount() {
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () =>
    root!.render(<ZoomablePreview src="data:image/svg+xml," alt="Cell" />),
  );
  return {
    viewport: host.querySelector<HTMLElement>(".zoomable-preview-viewport")!,
    readout: () => host.querySelector("output")!.textContent,
  };
}

async function wheel(target: HTMLElement, init: WheelEventInit) {
  const event = new WheelEvent("wheel", { cancelable: true, ...init });
  await act(async () => {
    target.dispatchEvent(event);
  });
  return event;
}

it("leaves plain wheel scrolling to the dialog", async () => {
  const { viewport, readout } = await mount();
  for (const deltaY of [-120, 120])
    expect((await wheel(viewport, { deltaY })).defaultPrevented).toBe(false);
  expect(readout()).toBe("100%");
});

it("zooms on Ctrl/Cmd + wheel and keeps it from the browser at the limits", async () => {
  const { viewport, readout } = await mount();
  // Zooming out at 100% would otherwise zoom the whole page.
  expect(
    (await wheel(viewport, { deltaY: 120, ctrlKey: true })).defaultPrevented,
  ).toBe(true);
  expect(readout()).toBe("100%");
  expect(
    (await wheel(viewport, { deltaY: -400, metaKey: true })).defaultPrevented,
  ).toBe(true);
  expect(readout()).not.toBe("100%");
  for (let i = 0; i < 20; i++)
    await wheel(viewport, { deltaY: -2000, ctrlKey: true });
  expect(readout()).toBe("2400%");
  expect(
    (await wheel(viewport, { deltaY: -400, ctrlKey: true })).defaultPrevented,
  ).toBe(true);
});

it("zooms on Safari pinch gestures", async () => {
  const { viewport, readout } = await mount();
  async function gesture(type: string, scale: number) {
    const event = Object.assign(new Event(type, { cancelable: true }), {
      scale,
      clientX: 0,
      clientY: 0,
    });
    await act(async () => {
      viewport.dispatchEvent(event);
    });
    return event.defaultPrevented;
  }
  expect(await gesture("gesturestart", 1)).toBe(true);
  expect(await gesture("gesturechange", 2)).toBe(true);
  expect(readout()).toBe("200%");
});

it("keeps unavailable zoom buttons focusable", async () => {
  const { viewport, readout } = await mount();
  const tools = viewport.parentElement!.querySelectorAll("button");
  const [zoomOut, zoomIn, fit] = [...tools];
  expect(zoomOut!.getAttribute("aria-disabled")).toBe("true");
  expect(fit!.getAttribute("aria-disabled")).toBe("true");
  await act(async () => zoomIn!.click());
  expect(readout()).toBe("150%");
  fit!.focus();
  await act(async () => fit!.click());
  expect(readout()).toBe("100%");
  // The button now reads as unavailable but keeps focus, and does nothing.
  expect(fit!.getAttribute("aria-disabled")).toBe("true");
  expect([...tools].every((b) => !b.disabled)).toBe(true);
  expect(document.activeElement).toBe(fit);
  await act(async () => zoomOut!.click());
  expect(readout()).toBe("100%");
});

it("pans with plain arrows only, leaving modified arrows to the browser", async () => {
  const { viewport } = await mount();
  const zoomIn = viewport.parentElement!.querySelectorAll("button")[1]!;
  await act(async () => zoomIn.click());
  const key = async (init: KeyboardEventInit) => {
    const event = new KeyboardEvent("keydown", {
      bubbles: true,
      cancelable: true,
      ...init,
    });
    await act(async () => {
      viewport.dispatchEvent(event);
    });
    return event.defaultPrevented;
  };
  expect(await key({ key: "ArrowDown" })).toBe(true);
  for (const modifier of ["metaKey", "ctrlKey", "altKey", "shiftKey"])
    expect(await key({ key: "ArrowDown", [modifier]: true })).toBe(false);
});
