/**
 * @vitest-environment jsdom
 */
import React from "react";
import { cleanup, render } from "@testing-library/react";
import { I18nextProvider } from "react-i18next";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SheetHeaderView } from "@/components/adaptive-modal-sheet";
import { i18n, loadLocale } from "@/i18n/i18next";
import type { ProviderSelectorProvider } from "@/provider-selection/provider-selection";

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

function Harness({ selectedProvider = "" }: { selectedProvider?: string }) {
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
      <ModelBrowser state={state} onSelect={noop} />
    </>
  );
}

beforeEach(() => {
  vi.stubGlobal("React", React);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("ModelBrowser sheet", () => {
  it("shows the all-models title and provider states in Chinese", async () => {
    await loadLocale("zh-CN");
    const zhI18n = i18n.cloneInstance();
    await zhI18n.changeLanguage("zh-CN");
    const view = render(
      <I18nextProvider i18n={zhI18n}>
        <Harness />
      </I18nextProvider>,
    );

    expect(view.getByTestId("model-browser-header").textContent).toBe("选择模型");
    expect(view.getByTestId("model-provider-claude").textContent).toContain("1 个模型");
    expect(view.getByTestId("model-provider-antigravity").textContent).toContain("错误");
  });

  it("renders the provider list and the selected provider's model list", () => {
    const view = render(<Harness />);
    expect(view.getByTestId("compact-provider-list")).toBeDefined();

    view.rerender(<Harness selectedProvider="claude" />);
    expect(view.getByTestId("compact-model-list")).toBeDefined();
  });

  it("shows loading and error details for the selected provider", () => {
    const view = render(<Harness selectedProvider="codex" />);
    expect(view.getByText(i18n.t("modelSelector.loadingShort"))).toBeDefined();

    view.rerender(<Harness selectedProvider="antigravity" />);
    expect(view.getByText("Catalog failed")).toBeDefined();
  });
});
