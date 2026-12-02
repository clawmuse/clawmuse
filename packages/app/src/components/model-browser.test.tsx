/**
 * @vitest-environment jsdom
 */
import React from "react";
import { render } from "@testing-library/react";
import { I18nextProvider } from "react-i18next";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SheetHeaderView } from "@/components/adaptive-modal-sheet";
import { i18n } from "@/i18n/i18next";
import type { ProviderSelectorProvider } from "@/provider-selection/provider-selection";

const sheetScrollViewSpy = vi.hoisted(() => vi.fn());
const sheetFlatListSpy = vi.hoisted(() => vi.fn());

vi.mock("@/components/ui/scroll-view", async () => {
  const ReactModule = await import("react");
  const { ScrollView, FlatList } = await import("react-native");
  return {
    ScrollView: ReactModule.forwardRef((props: React.ComponentProps<typeof ScrollView>, ref) => {
      sheetScrollViewSpy(props);
      return ReactModule.createElement(ScrollView, {
        ...props,
        ref: ref as never,
      });
    }),
    FlatList: ReactModule.forwardRef(
      (props: React.ComponentProps<typeof FlatList<unknown>>, ref) => {
        sheetFlatListSpy(props);
        return ReactModule.createElement(FlatList<unknown>, {
          ...props,
          ref: ref as never,
        });
      },
    ),
  };
});

vi.mock("@/constants/platform", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/constants/platform")>();
  return {
    ...actual,
    isNative: true,
    isWeb: false,
  };
});

vi.mock("@/constants/layout", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/constants/layout")>();
  return {
    ...actual,
    useIsCompactFormFactor: () => true,
  };
});

import { ModelBrowser, useModelBrowser } from "./model-browser";

const PROVIDERS: ProviderSelectorProvider[] = [
  {
    id: "claude",
    label: "Claude",
    modelSelection: {
      kind: "models",
      rows: [
        {
          provider: "claude",
          providerLabel: "Claude",
          modelId: "claude-sonnet",
          modelLabel: "Claude Sonnet",
          description: "claude-sonnet",
          favoriteKey: "claude:claude-sonnet",
        },
      ],
    },
  },
  {
    id: "codex",
    label: "Codex",
    modelSelection: {
      kind: "loading",
    },
  },
  {
    id: "antigravity",
    label: "Antigravity",
    modelSelection: {
      kind: "error",
      message: "Catalog failed",
    },
  },
];

function noop() {}

function Harness({
  selectedProvider = "",
  scrolling = "sheet",
}: {
  selectedProvider?: string;
  scrolling?: "sheet" | "independent";
}) {
  const state = useModelBrowser({
    providers: PROVIDERS,
    selectedProvider,
    selectedModel: "",
    isLoading: false,
  });
  const { selectProviderTab } = state;
  React.useEffect(() => {
    if (selectedProvider) selectProviderTab(selectedProvider);
  }, [selectedProvider, selectProviderTab]);
  return (
    <>
      <SheetHeaderView header={state.header} onClose={noop} testID="model-browser-header" />
      <ModelBrowser state={state} onSelect={noop} scrolling={scrolling} />
    </>
  );
}

beforeEach(() => {
  vi.stubGlobal("React", React);
  sheetScrollViewSpy.mockClear();
  sheetFlatListSpy.mockClear();
});

describe("ModelBrowser sheet", () => {
  it("shows the all-models title and provider states in Chinese", () => {
    const view = render(
      <I18nextProvider i18n={i18n.cloneInstance({ lng: "zh-CN" })}>
        <Harness />
      </I18nextProvider>,
    );

    expect(view.getByTestId("model-browser-header").textContent).toBe("选择模型");
    expect(view.getByTestId("model-provider-claude").textContent).toContain("1 个模型");
    expect(view.getByTestId("model-provider-antigravity").textContent).toContain("错误");
  });

  it("renders providers and model rows through the sheet-aware scroll views", () => {
    render(<Harness selectedProvider="claude" scrolling="sheet" />);

    expect(
      sheetScrollViewSpy.mock.calls.some(([props]) => props.testID === "compact-provider-list"),
    ).toBe(true);
    expect(sheetFlatListSpy).toHaveBeenCalled();
  });

  it("wraps loading and error provider states in the sheet-aware vertical ScrollView", () => {
    render(<Harness selectedProvider="codex" scrolling="sheet" />);
    expect(sheetScrollViewSpy.mock.calls.some(([props]) => !props.horizontal)).toBe(true);

    sheetScrollViewSpy.mockClear();
    render(<Harness selectedProvider="antigravity" scrolling="sheet" />);
    expect(sheetScrollViewSpy.mock.calls.some(([props]) => !props.horizontal)).toBe(true);
  });
});
