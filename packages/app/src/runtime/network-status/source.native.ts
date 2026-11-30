import type NetInfo from "@react-native-community/netinfo";
import type { NetInfoState } from "@react-native-community/netinfo";
import type { NetworkStatus, NetworkStatusSource, NetworkType } from "./model";

let netInfo: typeof NetInfo | null | undefined;

function loadNetInfo(): typeof NetInfo | null {
  if (netInfo !== undefined) return netInfo;
  // A development build made before the NetInfo dependency was added has no native
  // module; Metro treats a require inside try as optional. Without it the app keeps
  // its timer-based reconnect and foreground verification.
  try {
    const loaded: { default?: typeof NetInfo } = require("@react-native-community/netinfo");
    // Host connections verify their own reachability. NetInfo only supplies interface changes.
    loaded.default?.configure({ reachabilityShouldRun: () => false });
    netInfo = loaded.default ?? null;
  } catch (error) {
    console.warn("[network-status] NetInfo is unavailable", error);
    netInfo = null;
  }
  return netInfo;
}

function toNetworkType(type: string): NetworkType {
  switch (type) {
    case "wifi":
      return "wifi";
    case "cellular":
      return "cellular";
    case "ethernet":
      return "ethernet";
    case "none":
      return "none";
    case "unknown":
      return "unknown";
    default:
      return "other";
  }
}

function toNetworkStatus(state: NetInfoState): NetworkStatus {
  const online = state.isConnected !== false;
  return { online, type: online ? toNetworkType(state.type) : "none" };
}

export const networkStatusSource: NetworkStatusSource = {
  subscribe(listener) {
    const module = loadNetInfo();
    if (!module) return () => undefined;
    return module.addEventListener((state) => listener(toNetworkStatus(state)));
  },
};
