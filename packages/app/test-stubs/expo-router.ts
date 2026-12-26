import React from "react";
import { LocalRouteParamsContext } from "expo-router/build/Route";

const RouterPassthrough = ({ children }: { children?: React.ReactNode }) => children;

const noop = () => {};
const unsubscribe = () => noop;
const navigation = { addListener: unsubscribe };
const navigationContainerRef = {
  current: null,
  isReady: () => false,
  getRootState: () => undefined,
  getState: () => undefined,
  addListener: unsubscribe,
};

function decodeParam(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function decodeParams(raw: object | undefined): Record<string, string | string[]> {
  if (!raw) return {};
  const result: Record<string, string | string[]> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (Array.isArray(value)) {
      result[key] = value.map((entry) =>
        typeof entry === "string" ? decodeParam(entry) : String(entry),
      );
    } else if (typeof value === "string") {
      result[key] = decodeParam(value);
    }
  }
  return result;
}

const createRouterStub = () => ({
  back: noop,
  canGoBack: () => false,
  dismissTo: noop,
  navigate: noop,
  push: noop,
  replace: noop,
  setParams: noop,
});

const runtime = {
  ExpoRoot: () => null,
  Redirect: () => null,
  Stack: Object.assign(RouterPassthrough, {
    Screen: () => null,
    Protected: RouterPassthrough,
  }),
  router: createRouterStub(),
  useGlobalSearchParams: () => ({}),
  useLocalSearchParams: () => decodeParams(React.useContext(LocalRouteParamsContext)),
  useNavigation: () => navigation,
  useNavigationContainerRef: () => navigationContainerRef,
  usePathname: () => "/",
  useRootNavigationState: () => ({ key: "root" }),
  useRouter: createRouterStub,
};

export const {
  ExpoRoot,
  Redirect,
  Stack,
  router,
  useGlobalSearchParams,
  useLocalSearchParams,
  useNavigation,
  useNavigationContainerRef,
  usePathname,
  useRootNavigationState,
  useRouter,
} = runtime;
