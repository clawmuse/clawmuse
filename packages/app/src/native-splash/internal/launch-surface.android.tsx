import { useEffect, useState, useSyncExternalStore } from "react";
import { Image } from "react-native";
import Animated, { useAnimatedStyle, useSharedValue, withTiming } from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";
import { StyleSheet } from "react-native-unistyles";
import * as SplashScreen from "expo-splash-screen";
import { iconBackground } from "@/components/icons/brand-symbol.generated";

// Android hands its splash to the app in a way the app cannot time: the system can show one app
// frame before its copy of the splash draws, and a frame the app draws first can be empty. So the
// native splash leaves as soon as React commits this screen, which looks the same as the splash,
// and this screen covers the app until launch is done.

// Match the 200dp native launch asset, including its transparent margins.
const EXIT_MS = 200;

let launchDone = false;
const listeners = new Set<() => void>();

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function isLaunchDone(): boolean {
  return launchDone;
}

/** Android: this screen covers the app until launch is done, then fades out. */
export const launchSurface = {
  keep(): void {
    void SplashScreen.preventAutoHideAsync().catch(() => undefined);
    // The system's copy of the splash fades over this screen, which looks the same.
    SplashScreen.setOptions({ duration: 150, fade: true });
  },
  leave(): void {
    if (launchDone) return;
    launchDone = true;
    for (const listener of listeners) listener();
  },
};

export function LaunchScreen() {
  const leaving = useSyncExternalStore(subscribe, isLaunchDone);
  const [gone, setGone] = useState(false);
  const opacity = useSharedValue(1);
  const fadeStyle = useAnimatedStyle(() => ({ opacity: opacity.value }));

  useEffect(() => {
    SplashScreen.hide();
  }, []);

  useEffect(() => {
    if (!leaving) return;
    opacity.value = withTiming(0, { duration: EXIT_MS }, (finished) => {
      if (finished) scheduleOnRN(setGone, true);
    });
  }, [leaving, opacity]);

  if (gone) return null;
  return (
    <Animated.View pointerEvents={leaving ? "none" : "auto"} style={[styles.screen, fadeStyle]}>
      <Image
        source={require("../../../assets/images/splash-icon.png")}
        style={styles.logo}
        resizeMode="contain"
      />
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  screen: {
    backgroundColor: iconBackground,
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    alignItems: "center",
    justifyContent: "center",
  },
  logo: { width: 200, height: 200 },
});
