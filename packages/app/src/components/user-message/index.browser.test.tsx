import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { within } from "@testing-library/dom";
import { UnistylesRuntime } from "react-native-unistyles";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n as testI18n } from "@/i18n/i18next";
import { darkClawmuseTheme, lightClawmuseTheme, lightTheme } from "@/styles/theme";
import { MessagePreview } from "./index";
import { createUserMessageExpansion, type UserMessageExpansion } from "./expansion";
import { UserMessageExpansionContext } from "./expansion-context";

// Render real SVG gradient tags so EdgeFade's withUnistyles-resolved stopColor is observable.
vi.mock("react-native-svg", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react-native-svg")>()),
  default: ({ children }: { children?: React.ReactNode }) =>
    React.createElement("svg", null, children),
  Defs: ({ children }: { children?: React.ReactNode }) =>
    React.createElement("defs", null, children),
  LinearGradient: ({ children }: { children?: React.ReactNode }) =>
    React.createElement("linearGradient", null, children),
  Rect: () => React.createElement("rect"),
  Stop: ({
    offset,
    stopColor,
    stopOpacity,
  }: {
    offset?: number;
    stopColor?: string;
    stopOpacity?: number;
  }) => React.createElement("stop", { offset, stopColor, stopOpacity }),
}));

// Load translations so the toggle exposes its real accessible name.
void testI18n;

function normalizeColor(value: string): string {
  const probe = document.createElement("div");
  probe.style.color = value;
  document.body.appendChild(probe);
  const computed = getComputedStyle(probe).color;
  probe.remove();
  return computed;
}

// App sources compile against the classic JSX runtime, which expects React on the global.
beforeEach(() => vi.stubGlobal("React", React));

let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  container = document.createElement("div");
  container.style.width = "400px";
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => {
    root.unmount();
    UnistylesRuntime.setTheme("light");
  });
  container.remove();
});

const longText = Array.from({ length: 60 }, (_, line) => `Line ${line + 1}`).join("\n");
const preLine = { whiteSpace: "pre-line" } as const;
const view = () => within(container);

function renderMessage(expansion: UserMessageExpansion) {
  act(() =>
    root.render(
      <UserMessageExpansionContext.Provider value={expansion}>
        <MessagePreview itemId="message-1">
          <span style={preLine}>{longText}</span>
        </MessagePreview>
      </UserMessageExpansionContext.Provider>,
    ),
  );
}

async function waitForLayout() {
  await act(async () => {
    for (let frame = 0; frame < 2; frame += 1) {
      await new Promise((resolve) => requestAnimationFrame(resolve));
    }
  });
}

describe("long user message preview", () => {
  it("commits the control with the mount, so the first frame is the settled one", async () => {
    renderMessage(createUserMessageExpansion());

    // Nothing has painted yet: whatever is in the DOM now is the first frame.
    expect(view().getByRole("button", { name: "Show more" })).toBeTruthy();
    const firstFrameHeight = container.getBoundingClientRect().height;

    await waitForLayout();
    expect(view().getByRole("button", { name: "Show more" })).toBeTruthy();
    expect(container.getBoundingClientRect().height).toBe(firstFrameHeight);
  });

  it("paints the user's expanded choice when the row remounts", async () => {
    const expansion = createUserMessageExpansion();
    renderMessage(expansion);
    act(() => view().getByRole("button", { name: "Show more" }).click());
    await waitForLayout();
    const expandedHeight = container.getBoundingClientRect().height;

    act(() => root.render(null));
    renderMessage(expansion);

    expect(view().getByRole("button", { name: "Show less" })).toBeTruthy();
    expect(container.getBoundingClientRect().height).toBe(expandedHeight);
  });
});

it("lays out the collapsed row at its final height before measuring the prompt", () => {
  let firstHeight = 0;
  const expansion = createUserMessageExpansion();
  function Body() {
    React.useLayoutEffect(() => {
      firstHeight = container.getBoundingClientRect().height;
    }, []);
    return <span style={preLine}>{longText}</span>;
  }
  act(() =>
    root.render(
      <UserMessageExpansionContext.Provider value={expansion}>
        <MessagePreview itemId="message-1">
          <Body />
        </MessagePreview>
      </UserMessageExpansionContext.Provider>,
    ),
  );
  expect(view().getByRole("button", { name: "Show more" })).toBeTruthy();
  expect(container.getBoundingClientRect().height).toBe(firstHeight);
});

it("tracks wrapping and replacement without reserving control space for short text", async () => {
  const expansion = createUserMessageExpansion();
  function render(text: string) {
    act(() =>
      root.render(
        <UserMessageExpansionContext.Provider value={expansion}>
          <MessagePreview itemId="message-1">
            <span>{text}</span>
          </MessagePreview>
        </UserMessageExpansionContext.Provider>,
      ),
    );
  }
  render("word ".repeat(80));
  expect(view().queryByRole("button")).toBeNull();
  container.style.width = "90px";
  await waitForLayout();
  act(() => view().getByRole("button", { name: "Show more" }).click());
  act(() => view().getByRole("button", { name: "Show less" }).click());
  expect(view().getByRole("button", { name: "Show more" })).toBeTruthy();
  render("short");
  await waitForLayout();
  expect(view().queryByRole("button")).toBeNull();
  expect(container.clientHeight).toBe(view().getByText("short").offsetHeight);
});

it("matches the collapsed fade and footer surface to surfaceUserMessage across themes", () => {
  const expansion = createUserMessageExpansion();
  renderMessage(expansion);

  const control = container.querySelector<HTMLElement>(
    '[data-testid="user-message-preview-control"]',
  );
  const fade = container.querySelector<HTMLElement>('[data-testid="user-message-preview-fade"]');
  const footer = container.querySelector<HTMLElement>(
    '[data-testid="user-message-preview-footer"]',
  );
  expect(control).not.toBeNull();
  expect(fade).not.toBeNull();
  expect(footer).not.toBeNull();

  // Keep the fade inside its positioned parent rather than overhanging above it (Android clips overhangs).
  expect(fade!.getBoundingClientRect().top).toBeGreaterThanOrEqual(
    control!.getBoundingClientRect().top,
  );

  // Footer background uses surfaceUserMessage rather than surface3.
  expect(getComputedStyle(footer!).backgroundColor).toBe(
    normalizeColor(lightTheme.colors.surfaceUserMessage),
  );
  expect(getComputedStyle(footer!).backgroundColor).not.toBe(
    normalizeColor(lightTheme.colors.surface3),
  );

  const readStopColors = () =>
    Array.from(fade!.querySelectorAll("stop"), (stop) => ({
      offset: Number(stop.getAttribute("offset")),
      color: normalizeColor(stop.getAttribute("stop-color") ?? ""),
      opacity: Number(stop.getAttribute("stop-opacity")),
    }));

  const lightStops = readStopColors();
  expect(lightStops.length).toBe(3);
  expect(
    lightStops.every((stop) => stop.color === normalizeColor(lightTheme.colors.surfaceUserMessage)),
  ).toBe(true);
  // Middle stop holds a solid cushion before dissolving so clipped text does not touch the toggle.
  expect(lightStops[1].offset).toBeGreaterThan(0);
  expect(lightStops[1].opacity).toBe(1);

  act(() => UnistylesRuntime.setTheme("lightClawmuse"));
  expect(
    readStopColors().every(
      (stop) => stop.color === normalizeColor(lightClawmuseTheme.colors.surfaceUserMessage),
    ),
  ).toBe(true);
  expect(
    readStopColors().every(
      (stop) => stop.color === normalizeColor(lightClawmuseTheme.colors.surface3),
    ),
  ).toBe(false);

  act(() => UnistylesRuntime.setTheme("darkClawmuse"));
  expect(
    readStopColors().every(
      (stop) => stop.color === normalizeColor(darkClawmuseTheme.colors.surfaceUserMessage),
    ),
  ).toBe(true);

  act(() => view().getByRole("button", { name: "Show more" }).click());
  expect(container.querySelector('[data-testid="user-message-preview-fade"]')).toBeNull();
  expect(view().getByRole("button", { name: "Show less" })).toBeTruthy();
});
