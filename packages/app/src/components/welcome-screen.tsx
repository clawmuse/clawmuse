import { useCallback, useEffect, useRef, useState } from "react";
import { Text, View, ScrollView, type LayoutChangeEvent } from "react-native";
import { useRouter } from "expo-router";
import { useTranslation } from "react-i18next";
import { StyleSheet } from "react-native-unistyles";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useEarliestOnlineHostServerId, useHosts } from "@/runtime/host-runtime";
import {
  SavedHostConnectionNotice,
  SavedHostRecoveryNotice,
  useSavedHostConnections,
} from "@/components/saved-host-connection-notice";
import { isPublicWebApp } from "@/constants/public-web-app";
import { useClawMuseAccount } from "@/clawmuse/account-provider";
import { ClawMuseAccountPanel } from "@/clawmuse/account-panel";
import { ClawMuseLogo } from "@/components/icons/clawmuse-logo";
import { resolveAppVersion } from "@/utils/app-version";
import { formatVersionWithPrefix } from "@/desktop/updates/desktop-updates";
import { buildClientHostSettingsRoute, buildOpenProjectRoute } from "@/utils/host-routes";
import { densityText } from "@/styles/density";
import { welcomeContentJustification } from "@/components/welcome-host-failures";

export function WelcomeScreen() {
  const { t } = useTranslation();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const hosts = useHosts();
  const onlineId = useEarliestOnlineHostServerId();
  const { state } = useClawMuseAccount();
  const waitingForAccount = isPublicWebApp() && !state.initialized && !state.account;
  const failures = useSavedHostConnections(hosts);
  const manageHost = useCallback(
    (serverId: string) => router.push(buildClientHostSettingsRoute(serverId)),
    [router],
  );
  const [justifyContent, setJustifyContent] = useState<"center" | "flex-start">("center");
  const viewportHeight = useRef(0);
  const contentHeight = useRef(0);
  const verticalInsets = insets.top + insets.bottom;
  const syncJustification = useCallback(() => {
    const next = welcomeContentJustification({
      viewportHeight: Math.max(0, viewportHeight.current - verticalInsets),
      contentHeight: contentHeight.current,
    });
    setJustifyContent((current) => (current === next ? current : next));
  }, [verticalInsets]);
  useEffect(() => {
    syncJustification();
  }, [syncJustification]);
  const handleViewportLayout = useCallback(
    (event: LayoutChangeEvent) => {
      viewportHeight.current = event.nativeEvent.layout.height;
      syncJustification();
    },
    [syncJustification],
  );
  const handleContentLayout = useCallback(
    (event: LayoutChangeEvent) => {
      contentHeight.current = event.nativeEvent.layout.height;
      syncJustification();
    },
    [syncJustification],
  );
  useEffect(() => {
    if (onlineId && !waitingForAccount) router.replace(buildOpenProjectRoute());
  }, [onlineId, waitingForAccount, router]);
  return (
    <ScrollView
      style={styles.root}
      contentContainerStyle={[
        styles.container,
        { paddingTop: insets.top, paddingBottom: insets.bottom, justifyContent },
      ]}
      onLayout={handleViewportLayout}
      testID="welcome-screen"
      keyboardShouldPersistTaps="handled"
    >
      <View style={styles.content} onLayout={handleContentLayout}>
        {state.account ? (
          <>
            <ClawMuseLogo size={80} />
            <Text style={styles.title}>ClawMuse</Text>
            <Text style={styles.subtitle}>{t("onboarding.tagline")}</Text>
          </>
        ) : (
          <View style={styles.signInHeader}>
            <ClawMuseLogo size={36} />
            <Text accessibilityRole="header" style={styles.title}>
              {t("clawmuseAccount.signIn")}
            </Text>
          </View>
        )}
        <ClawMuseAccountPanel showTitle={!!state.account} />
        {state.account &&
          failures.map((failure) => (
            <SavedHostConnectionNotice
              key={failure.serverId}
              failure={failure}
              testID={`welcome-host-failure-${failure.serverId}`}
            />
          ))}
        {!state.account &&
          state.initialized &&
          hosts.map((host) => (
            <SavedHostRecoveryNotice
              key={host.serverId}
              host={host}
              manageOnly
              onManageHost={manageHost}
            />
          ))}
        <Text style={styles.subtitle}>{formatVersionWithPrefix(resolveAppVersion())}</Text>
      </View>
    </ScrollView>
  );
}
const styles = StyleSheet.create((theme) => ({
  root: { flex: 1, backgroundColor: theme.colors.surface0 },
  container: { flexGrow: 1, alignItems: "center" },
  content: {
    width: "100%",
    maxWidth: 468,
    padding: theme.spacing[6],
    gap: theme.spacing[6],
    alignItems: "center",
  },
  signInHeader: {
    width: "100%",
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[3],
  },
  title: {
    color: theme.colors.foreground,
    ...densityText(theme, "title"),
    fontSize: { xs: densityText(theme, "title").fontSize.xs, md: theme.fontSize["2xl"] },
    fontWeight: { xs: theme.fontWeight.semibold, md: theme.fontWeight.medium },
  },
  subtitle: { color: theme.colors.foregroundMuted, ...densityText(theme, "footnote") },
}));
