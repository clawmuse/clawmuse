import { useCallback, useEffect, useSyncExternalStore } from "react";
import { useDesktopSettings } from "@/desktop/settings/desktop-settings";
import {
  shouldShowDesktopUpdateSection,
  type DesktopAppUpdateCheckIntent,
} from "@/desktop/updates/desktop-updates";
import {
  applyDesktopRendererOtaUpdate,
  checkDesktopRendererOtaUpdate,
  confirmDesktopRendererOtaBoot,
  EMPTY_RENDERER_OTA_STATUS,
  getDesktopRendererOtaStatus,
  rollbackDesktopRendererOtaUpdate,
  subscribeDesktopRendererOtaStatus,
  type DesktopRendererOtaStatus,
} from "@/desktop/updates/renderer-ota";

interface RendererOtaStoreSnapshot {
  status: DesktopRendererOtaStatus;
  isApplying: boolean;
  isRollingBack: boolean;
}

const listeners = new Set<() => void>();
let currentSnapshot: RendererOtaStoreSnapshot = {
  status: EMPTY_RENDERER_OTA_STATUS,
  isApplying: false,
  isRollingBack: false,
};
let subscriberCount = 0;
let unlistenEvent: (() => void) | null = null;
let bootConfirmed = false;

function setSnapshot(updater: (prev: RendererOtaStoreSnapshot) => RendererOtaStoreSnapshot): void {
  const next = updater(currentSnapshot);
  if (next === currentSnapshot) return;
  currentSnapshot = next;
  for (const listener of listeners) {
    listener();
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getSnapshot(): RendererOtaStoreSnapshot {
  return currentSnapshot;
}

function retainStatusSubscription(): () => void {
  subscriberCount += 1;
  if (subscriberCount === 1) {
    let active = true;
    void getDesktopRendererOtaStatus()
      .then((status) => {
        if (active) setSnapshot((prev) => ({ ...prev, status }));
        return undefined;
      })
      .catch(() => {});

    if (!bootConfirmed) {
      bootConfirmed = true;
      void confirmDesktopRendererOtaBoot()
        .then((status) => {
          if (active) setSnapshot((prev) => ({ ...prev, status }));
          return undefined;
        })
        .catch(() => {});
    }

    const teardown = () => {
      active = false;
    };
    unlistenEvent = teardown;
    void subscribeDesktopRendererOtaStatus((status) => {
      if (active) setSnapshot((prev) => ({ ...prev, status }));
    })
      .then((cleanup) => {
        if (active) {
          unlistenEvent = () => {
            active = false;
            cleanup();
          };
        } else {
          cleanup();
        }
        return undefined;
      })
      .catch(() => {});
  }

  return () => {
    subscriberCount = Math.max(0, subscriberCount - 1);
    if (subscriberCount === 0) {
      unlistenEvent?.();
      unlistenEvent = null;
    }
  };
}

export interface UseDesktopRendererOtaReturn {
  isDesktopApp: boolean;
  status: DesktopRendererOtaStatus;
  isApplying: boolean;
  isRollingBack: boolean;
  checkForUpdate: (options?: {
    intent?: DesktopAppUpdateCheckIntent;
  }) => Promise<DesktopRendererOtaStatus | null>;
  applyUpdate: () => Promise<DesktopRendererOtaStatus | null>;
  rollbackUpdate: () => Promise<DesktopRendererOtaStatus | null>;
}

export function useDesktopRendererOta(): UseDesktopRendererOtaReturn {
  const isDesktopApp = shouldShowDesktopUpdateSection();
  const { settings: desktopSettings } = useDesktopSettings();
  const releaseChannel = desktopSettings.releaseChannel;
  const snapshot = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);

  useEffect(() => {
    if (!isDesktopApp) return undefined;
    return retainStatusSubscription();
  }, [isDesktopApp]);

  const checkForUpdate = useCallback(
    async (options: { intent?: DesktopAppUpdateCheckIntent } = {}) => {
      if (!isDesktopApp) return null;
      const status = await checkDesktopRendererOtaUpdate({
        releaseChannel,
        intent: options.intent ?? "manual",
      });
      setSnapshot((prev) => ({ ...prev, status }));
      return status;
    },
    [isDesktopApp, releaseChannel],
  );

  const applyUpdate = useCallback(async () => {
    if (!isDesktopApp) return null;
    setSnapshot((prev) => ({ ...prev, isApplying: true }));
    try {
      const status = await applyDesktopRendererOtaUpdate();
      setSnapshot((prev) => ({ ...prev, status, isApplying: false }));
      return status;
    } catch (error) {
      setSnapshot((prev) => ({ ...prev, isApplying: false }));
      throw error;
    }
  }, [isDesktopApp]);

  const rollbackUpdate = useCallback(async () => {
    if (!isDesktopApp) return null;
    setSnapshot((prev) => ({ ...prev, isRollingBack: true }));
    try {
      const status = await rollbackDesktopRendererOtaUpdate();
      setSnapshot((prev) => ({ ...prev, status, isRollingBack: false }));
      return status;
    } catch (error) {
      setSnapshot((prev) => ({ ...prev, isRollingBack: false }));
      throw error;
    }
  }, [isDesktopApp]);

  return {
    isDesktopApp,
    status: snapshot.status,
    isApplying: snapshot.isApplying,
    isRollingBack: snapshot.isRollingBack,
    checkForUpdate,
    applyUpdate,
    rollbackUpdate,
  };
}
