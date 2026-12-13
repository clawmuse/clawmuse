import { isPublicWebApp } from "@/constants/public-web-app";
import { useEarliestOnlineHostServerId } from "@/runtime/host-runtime";
import { useClawMuseAccount } from "./account-provider";

export function useShowPublicSignIn(): boolean {
  const { state } = useClawMuseAccount();
  const online = useEarliestOnlineHostServerId();
  return isPublicWebApp() && !state.account && (!state.initialized || !online);
}
