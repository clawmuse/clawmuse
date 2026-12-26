import { useClawMuseDeviceLabel } from "./device-label";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Text, View } from "react-native";
import { useTranslation } from "react-i18next";
import { useRouter } from "expo-router";
import {
  AlertCircle,
  ChevronRight,
  Laptop,
  RotateCw,
  Trash2,
  UserRound,
} from "@/components/icons/app-icons";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { Button } from "@/components/ui/button";
import { mapLayout, SWITCH_HEIGHT } from "@/components/ui/control-geometry";
import { ExternalLink } from "@/components/ui/external-link";
import { Field, FormTextInput } from "@/components/ui/form-field";
import { mutedIconColorMapping } from "@/components/ui/icon-color";
import { LoadingSpinner } from "@/components/ui/loading-spinner";
import { PressHighlight } from "@/components/ui/press-highlight";
import type { EditingTextInputHandle } from "@/components/ui/text-input";
import { useIsCompactFormFactor } from "@/constants/layout";
import { shouldUseDesktopDaemon } from "@/desktop/daemon/desktop-daemon";
import { resolveHostIcon } from "@/hosts/appearance";
import { HostIconGlyph } from "@/hosts/host-icon-glyph";
import { PRIVACY_URL, TERMS_URL } from "@/privacy/legal";
import { useHosts, useHostRuntimeIsConnected } from "@/runtime/host-runtime";
import { densityText } from "@/styles/density";
import { settingsStyles } from "@/styles/settings";
import { ICON_SIZE, type Theme } from "@/styles/theme";
import { confirmDialog } from "@/utils/confirm-dialog";
import { buildHostRootRoute } from "@/utils/host-routes";
import { AccountAuthFormModel } from "./account-auth-form-model";
import { useClawMuseAccount } from "./account-provider";
import { CloudSpacePanel } from "./cloud-panel";
import { accountSupported } from "./transport";

const ThemedAlertCircle = withUnistyles(AlertCircle);
const ThemedChevron = withUnistyles(ChevronRight);
const ThemedLaptop = withUnistyles(Laptop);
const ThemedLoadingSpinner = withUnistyles(LoadingSpinner);
const ThemedUserRound = withUnistyles(UserRound);

const dangerIconColorMapping = (theme: Theme) => ({ color: theme.colors.statusDanger });
const hoveredIconColorMapping = (theme: Theme) => ({ color: theme.colors.foreground });

function AccountAvatarBadge() {
  return (
    <View style={styles.avatarBadge}>
      <ThemedUserRound size={ICON_SIZE.md} uniProps={mutedIconColorMapping} />
    </View>
  );
}

const HIDDEN_FROM_ASSISTIVE_TECH = {
  accessibilityElementsHidden: true,
  importantForAccessibility: "no-hide-descendants",
  "aria-hidden": true,
} as const;

export function ClawMuseAccountPanel({
  showTitle = true,
  omitTestID = false,
}: {
  showTitle?: boolean;
  omitTestID?: boolean;
}) {
  if (!accountSupported) {
    return <AccountUnavailableView showTitle={showTitle} />;
  }
  return (
    <View style={styles.panel} testID={omitTestID ? undefined : "clawmuse-account"}>
      <AccountPanelBody showTitle={showTitle} />
    </View>
  );
}

function AccountUnavailableView({ showTitle }: { showTitle: boolean }) {
  const { t } = useTranslation();
  const isCompact = useIsCompactFormFactor();
  return (
    <View style={styles.panel} testID="clawmuse-account-update-required">
      {showTitle ? (
        <Text style={[styles.panelTitle, isCompact ? styles.panelTitleCompact : null]}>
          {t("clawmuseAccount.title")}
        </Text>
      ) : null}
      <View style={[settingsStyles.card, styles.cardBody]}>
        <Text style={styles.hint}>{t("clawmuseAccount.unavailable")}</Text>
      </View>
    </View>
  );
}

function AccountPanelBody({ showTitle }: { showTitle: boolean }) {
  const { t } = useTranslation();
  const { state } = useClawMuseAccount();
  const isCompact = useIsCompactFormFactor();
  return (
    <View style={styles.bodyStack}>
      {showTitle && state.account ? (
        <Text style={[styles.panelTitle, isCompact ? styles.panelTitleCompact : null]}>
          {t("clawmuseAccount.title")}
        </Text>
      ) : null}
      {state.account && state.error ? <AccountErrorBanner message={state.error} /> : null}
      {state.account ? (
        <SignedInAccountView email={state.account.email} />
      ) : (
        <>
          <AccountAuthForm showCardTitle={showTitle} />
          <AccountLegalLinks />
        </>
      )}
      <AccountDeletionNotice />
    </View>
  );
}

function AccountErrorBanner({ message }: { message: string }) {
  return (
    <View style={styles.errorBanner}>
      <ThemedAlertCircle size={ICON_SIZE.sm} uniProps={dangerIconColorMapping} />
      <Text
        style={styles.errorBannerText}
        accessibilityRole="alert"
        accessibilityLiveRegion="polite"
        testID="clawmuse-account-error"
      >
        {message}
      </Text>
    </View>
  );
}

function SignedInAccountView({ email }: { email: string }) {
  const { t } = useTranslation();
  const { model, state } = useClawMuseAccount();
  return (
    <View style={styles.signedInStack}>
      <View style={settingsStyles.card}>
        <View style={[settingsStyles.row, styles.accountIdentityRow]}>
          <AccountAvatarBadge />
          <View style={settingsStyles.rowContent}>
            <Text style={settingsStyles.rowTitle} numberOfLines={1}>
              {email}
            </Text>
          </View>
          <Button
            variant="outline"
            size="sm"
            loading={state.pendingAction === "signOut"}
            disabled={state.busy}
            onPress={model.signOut}
            testID="clawmuse-sign-out"
          >
            {t("clawmuseAccount.signOut")}
          </Button>
        </View>
      </View>
      <CloudSpacePanel />
      <AccountDevicesSection />
      <DeleteAccountControl />
    </View>
  );
}

function AccountDevicesSection() {
  const { t } = useTranslation();
  const { model, state } = useClawMuseAccount();
  const isCompact = useIsCompactFormFactor();
  const showConnectLocal = shouldUseDesktopDaemon();
  return (
    <View style={styles.devicesGroup}>
      <View style={styles.devicesHeader}>
        <View style={styles.devicesTitleRow}>
          <Text
            style={[
              settingsStyles.sectionHeaderTitle,
              isCompact ? settingsStyles.sectionHeaderTitleCompact : null,
            ]}
          >
            {t("devices.title")}
          </Text>
          {state.devices.length > 0 ? (
            <Text style={styles.devicesCount}>{state.devices.length}</Text>
          ) : null}
        </View>
        <View style={styles.devicesHeaderActions}>
          {showConnectLocal ? (
            <Button
              variant="ghost"
              size="sm"
              leftIcon={Laptop}
              loading={state.pendingAction === "connectLocal"}
              disabled={state.busy}
              onPress={model.connectLocal}
            >
              {t("clawmuseAccount.connectLocal")}
            </Button>
          ) : null}
          <Button
            variant="ghost"
            size="sm"
            leftIcon={RotateCw}
            loading={state.pendingAction === "refresh"}
            disabled={state.busy}
            onPress={model.refresh}
            testID="clawmuse-refresh-devices"
          >
            {t("clawmuseAccount.refreshDevices")}
          </Button>
        </View>
      </View>
      <View style={settingsStyles.card}>
        {state.devices.length > 0 ? (
          state.devices.map((device, index) => (
            <DeviceRow
              key={device.serverId}
              bordered={index > 0}
              serverId={device.serverId}
              label={device.label}
              requiresAuthorization={
                device.offer.v === 2 && device.offer.requiresAuthorization === true
              }
              accountAuthorization={device.accountAuthorization === true}
            />
          ))
        ) : (
          <EmptyDevicesRow />
        )}
      </View>
    </View>
  );
}

function EmptyDevicesRow() {
  const { t } = useTranslation();
  return (
    <View style={styles.emptyDevicesRow}>
      <ThemedLaptop size={ICON_SIZE.md} uniProps={mutedIconColorMapping} />
      <Text style={[styles.hint, styles.emptyDevicesText]}>{t("clawmuseAccount.noDevices")}</Text>
    </View>
  );
}

function AccountAuthForm({ showCardTitle }: { showCardTitle: boolean }) {
  const { t } = useTranslation();
  const { model: account, state: accountState } = useClawMuseAccount();
  const [form] = useState(() => new AccountAuthFormModel(account));
  useEffect(() => () => form.close(), [form]);
  const state = useSyncExternalStore(form.subscribe, form.getState);
  const passwordInput = useRef<EditingTextInputHandle>(null);
  const router = useRouter();
  const register = state.mode === "register";
  const recover = state.mode === "recover";
  const busy = state.busy || accountState.busy;
  const error = state.error ?? accountState.error;
  const submit = useCallback(async () => {
    await form.submit();
    passwordInput.current?.reset();
    const result = account.getState();
    if (
      result.account &&
      result.devices.length === 1 &&
      !(result.devices[0]!.offer.v === 2 && result.devices[0]!.offer.requiresAuthorization) &&
      !result.error
    ) {
      router.replace(buildHostRootRoute(result.devices[0]!.serverId));
    }
  }, [form, account, router]);
  const toggleMode = useCallback(() => {
    form.setMode(form.getState().mode === "login" ? "register" : "login");
  }, [form]);
  const recoverPassword = useCallback(() => form.setMode("recover"), [form]);
  const focusPassword = useCallback(() => passwordInput.current?.focus(), []);

  return (
    <View style={[settingsStyles.card, styles.authCard]}>
      {showCardTitle ? (
        <Text style={styles.authCardTitle}>{t("clawmuseAccount.title")}</Text>
      ) : null}
      <Text style={styles.hint}>
        {t(recover ? "clawmuseAccount.resetIntro" : "clawmuseAccount.intro")}
      </Text>
      <Field
        label={t("clawmuseAccount.email")}
        error={state.emailError ? t(`clawmuseAccount.${state.emailError}`) : undefined}
        testID="clawmuse-email-field"
      >
        <FormTextInput
          initialValue={state.email}
          onChangeText={form.setEmail}
          onBlur={form.blurEmail}
          invalid={Boolean(state.emailError)}
          keyboardType="email-address"
          autoCapitalize="none"
          autoComplete="email"
          placeholder={t("clawmuseAccount.emailPlaceholder")}
          returnKeyType={recover ? "send" : "next"}
          onSubmitEditing={recover ? submit : focusPassword}
          editable={!busy}
          testID="clawmuse-email"
        />
      </Field>
      {!recover ? (
        <Field
          label={t("clawmuseAccount.password")}
          hint={register ? t("clawmuseAccount.passwordHint") : undefined}
          error={state.passwordError ? t(`clawmuseAccount.${state.passwordError}`) : undefined}
          testID="clawmuse-password-field"
        >
          <FormTextInput
            ref={passwordInput}
            initialValue=""
            resetKey={state.mode}
            onChangeText={form.setPassword}
            onBlur={form.blurPassword}
            invalid={Boolean(state.passwordError)}
            secureTextEntry
            autoCapitalize="none"
            autoComplete={register ? "new-password" : "current-password"}
            placeholder={t("clawmuseAccount.passwordPlaceholder")}
            returnKeyType="go"
            onSubmitEditing={submit}
            editable={!busy}
            testID="clawmuse-password"
          />
        </Field>
      ) : null}
      {error ? (
        <Text
          style={styles.error}
          accessibilityRole="alert"
          accessibilityLiveRegion="polite"
          testID="clawmuse-auth-error"
        >
          {error}
        </Text>
      ) : null}
      {state.resetSent || state.verificationSent ? (
        <Text
          style={styles.hint}
          accessibilityRole="alert"
          testID={state.verificationSent ? "clawmuse-verification-sent" : "clawmuse-reset-sent"}
        >
          {t(
            state.verificationSent
              ? "clawmuseAccount.verificationSent"
              : "clawmuseAccount.resetSent",
          )}
        </Text>
      ) : (
        <Button
          variant="default"
          loading={busy}
          disabled={busy || !state.canSubmit}
          onPress={submit}
          testID={recover ? "clawmuse-send-reset" : "clawmuse-sign-in"}
        >
          {
            {
              login: t("clawmuseAccount.signInConnect"),
              register: t("clawmuseAccount.registerConnect"),
              recover: t("clawmuseAccount.sendResetLink"),
            }[state.mode]
          }
        </Button>
      )}
      <AuthModeLinks
        mode={state.mode}
        busy={busy}
        onRecoverPassword={recoverPassword}
        onToggleMode={toggleMode}
      />
    </View>
  );
}

function AuthModeLinks({
  mode,
  busy,
  onRecoverPassword,
  onToggleMode,
}: {
  mode: "login" | "register" | "recover";
  busy: boolean;
  onRecoverPassword: () => void;
  onToggleMode: () => void;
}) {
  const { t } = useTranslation();
  const isLogin = mode === "login";
  return (
    <View style={[styles.authLinksRow, !isLogin && styles.authLinksRowCentered]}>
      {isLogin ? (
        <Button
          variant="ghost"
          size="sm"
          disabled={busy}
          onPress={onRecoverPassword}
          testID="clawmuse-forgot-password"
        >
          {t("clawmuseAccount.forgotPassword")}
        </Button>
      ) : null}
      <Button
        variant="ghost"
        size="sm"
        disabled={busy}
        onPress={onToggleMode}
        testID="clawmuse-switch-auth-mode"
      >
        {
          {
            login: t("clawmuseAccount.createAccount"),
            register: t("clawmuseAccount.switchToSignIn"),
            recover: t("clawmuseAccount.backToSignIn"),
          }[mode]
        }
      </Button>
    </View>
  );
}

function AccountDeletionNotice() {
  const { t } = useTranslation();
  const { state } = useClawMuseAccount();
  return state.deleted ? (
    <Text style={styles.hint} accessibilityRole="alert">
      {t("clawmuseAccount.deleteSuccess")}
    </Text>
  ) : null;
}

function AccountLegalLinks() {
  const { t } = useTranslation();
  const [error, setError] = useState<string | null>(null);
  const handleLinkError = useCallback(
    (failure: unknown) => {
      setError(failure instanceof Error ? failure.message : t("privacy.unavailable"));
    },
    [t],
  );
  return (
    <View style={styles.legalNotice} testID="clawmuse-login-notice">
      <Text style={styles.hint}>{t("clawmuseAccount.legalNotice")}</Text>
      <View style={styles.legalLinks}>
        <ExternalLink href={TERMS_URL} label={t("privacy.terms")} onError={handleLinkError} />
        <ExternalLink href={PRIVACY_URL} label={t("privacy.policy")} onError={handleLinkError} />
      </View>
      {error ? (
        <Text style={styles.error} accessibilityRole="alert">
          {error}
        </Text>
      ) : null}
    </View>
  );
}

function DeleteAccountControl() {
  const { t } = useTranslation();
  const { model, state } = useClawMuseAccount();
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [deletePassword, setDeletePassword] = useState("");
  const deletePasswordInput = useRef<EditingTextInputHandle>(null);
  const deleteAccount = useCallback(async () => {
    setError(null);
    try {
      if (
        !(await confirmDialog({
          title: t("clawmuseAccount.deleteConfirm"),
          message: t("clawmuseAccount.deleteWarning"),
          confirmLabel: t("clawmuseAccount.deleteAccount"),
          cancelLabel: t("clawmuseAccount.deleteCancel"),
          destructive: true,
        }))
      ) {
        return;
      }
      await model.deleteAccount(deletePassword);
      setDeletePassword("");
      deletePasswordInput.current?.reset();
      if (model.getState().deleted) setDeleting(false);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : t("privacy.unavailable"));
    }
  }, [deletePassword, model, t]);
  const open = useCallback(() => setDeleting(true), []);
  const cancel = useCallback(() => {
    setDeleting(false);
    setError(null);
    setDeletePassword("");
  }, []);

  if (!deleting) {
    return (
      <View style={styles.deleteFooter}>
        <Button
          variant="ghost"
          size="sm"
          disabled={state.busy}
          onPress={open}
          testID="clawmuse-delete-account"
        >
          {t("clawmuseAccount.deleteAccount")}
        </Button>
      </View>
    );
  }

  return (
    <View style={[settingsStyles.card, styles.cardBody]}>
      <Text style={settingsStyles.rowTitle}>{t("clawmuseAccount.deleteAccount")}</Text>
      <Text style={styles.hint}>{t("clawmuseAccount.deleteWarning")}</Text>
      {error ? (
        <Text style={styles.error} accessibilityRole="alert">
          {error}
        </Text>
      ) : null}
      <Field label={t("clawmuseAccount.deletePassword")}>
        <FormTextInput
          ref={deletePasswordInput}
          initialValue=""
          onChangeText={setDeletePassword}
          editable={!state.busy}
          secureTextEntry
          autoCapitalize="none"
          autoComplete="current-password"
          testID="clawmuse-delete-password"
        />
      </Field>
      <View style={styles.deleteActions}>
        <Button variant="ghost" disabled={state.busy} onPress={cancel}>
          {t("clawmuseAccount.deleteCancel")}
        </Button>
        <Button
          variant="outline"
          disabled={state.busy || !deletePassword}
          loading={state.pendingAction === "deleteAccount"}
          onPress={deleteAccount}
          testID="clawmuse-delete-confirm"
        >
          {t(
            state.pendingAction === "deleteAccount"
              ? "clawmuseAccount.deleteDeleting"
              : "clawmuseAccount.deleteAccount",
          )}
        </Button>
      </View>
    </View>
  );
}

function resolveDotStyle(connected: boolean, needsPairing: boolean) {
  if (connected) return styles.dotConnected;
  if (needsPairing) return styles.dotWarning;
  return styles.dotWaiting;
}

function DeviceLeading({
  connected,
  needsPairing,
  serverId,
}: {
  connected: boolean;
  needsPairing: boolean;
  serverId: string;
}) {
  const hosts = useHosts();
  const savedHost = hosts.find((host) => host.serverId === serverId);
  const resolvedIcon = savedHost ? resolveHostIcon({ appearance: savedHost.appearance }) : "server";
  const hostColor = savedHost?.appearance.color ?? "none";

  return (
    <View style={[styles.deviceLeading, styles.passThrough]} {...HIDDEN_FROM_ASSISTIVE_TECH}>
      <View style={[styles.statusDot, resolveDotStyle(connected, needsPairing)]} />
      <HostIconGlyph icon={resolvedIcon} color={hostColor} size={ICON_SIZE.md} />
    </View>
  );
}

function DeviceTrailingStatus({
  connected,
  refreshingDevice,
  stackStatusBelow,
  statusText,
}: {
  connected: boolean;
  refreshingDevice: boolean;
  stackStatusBelow: boolean;
  statusText: string;
}) {
  if (refreshingDevice) {
    return (
      <View
        style={[styles.deviceTrailingStatus, styles.passThrough]}
        {...HIDDEN_FROM_ASSISTIVE_TECH}
      >
        <ThemedLoadingSpinner size={14} uniProps={mutedIconColorMapping} />
      </View>
    );
  }
  if (stackStatusBelow) return null;
  return (
    <View style={[styles.deviceTrailingStatus, styles.passThrough]} {...HIDDEN_FROM_ASSISTIVE_TECH}>
      <Text
        style={[styles.deviceStatusText, connected && styles.deviceStatusConnected]}
        numberOfLines={1}
      >
        {statusText}
      </Text>
    </View>
  );
}

function resolveDeviceStatusKey(connected: boolean, needsPairing: boolean): string {
  if (needsPairing) return "remoteAccess.accountHostUpdateRequired";
  return connected ? "clawmuseAccount.connected" : "clawmuseAccount.waiting";
}

function DeviceRow({
  bordered,
  serverId,
  label,
  requiresAuthorization,
  accountAuthorization,
}: {
  bordered: boolean;
  serverId: string;
  label: string;
  requiresAuthorization: boolean;
  accountAuthorization: boolean;
}) {
  const hosts = useHosts();
  const connected = useHostRuntimeIsConnected(serverId);
  const savedHost = hosts.find((host) => host.serverId === serverId);
  const needsPairing = Boolean(
    requiresAuthorization &&
    !accountAuthorization &&
    !connected &&
    !savedHost?.controllerCredential,
  );
  const deviceLabel = useClawMuseDeviceLabel();
  const isCompact = useIsCompactFormFactor();
  const { t } = useTranslation();
  const { model, state } = useClawMuseAccount();
  const router = useRouter();
  const [pointerOver, setPointerOver] = useState(false);
  const handlePointerEnter = useCallback(() => setPointerOver(true), []);
  const handlePointerLeave = useCallback(() => setPointerOver(false), []);

  const statusText = t(resolveDeviceStatusKey(connected, needsPairing));
  const name = deviceLabel(serverId, label);
  const rowDisabled = !savedHost && state.busy;
  const hovered = pointerOver && !rowDisabled;
  const refreshingDevice = !savedHost && state.pendingAction === "refresh";
  const stackStatusBelow = needsPairing || isCompact;

  const openHost = useCallback(() => router.push(buildHostRootRoute(serverId)), [router, serverId]);
  const remove = useCallback(() => model.removeDevice(serverId), [model, serverId]);

  return (
    <View
      style={[
        styles.deviceRow,
        bordered && settingsStyles.rowBorder,
        hovered && styles.deviceRowHovered,
      ]}
      onPointerEnter={handlePointerEnter}
      onPointerLeave={handlePointerLeave}
      testID={`clawmuse-device-row-${serverId}`}
    >
      <PressHighlight
        accessibilityRole="button"
        accessibilityLabel={`${name}, ${statusText}`}
        disabled={rowDisabled}
        onPress={savedHost ? openHost : model.refresh}
        style={styles.rowPressTarget}
        highlightStyle={styles.deviceRowPressed}
        testID={`clawmuse-device-open-${serverId}`}
      />
      <DeviceLeading connected={connected} needsPairing={needsPairing} serverId={serverId} />
      <View style={[styles.deviceContent, styles.passThrough]}>
        <Text style={settingsStyles.rowTitle} numberOfLines={1} {...HIDDEN_FROM_ASSISTIVE_TECH}>
          {name}
        </Text>
        {stackStatusBelow ? (
          <Text
            style={[settingsStyles.rowHint, connected && styles.deviceStatusConnected]}
            numberOfLines={needsPairing ? undefined : 1}
          >
            {statusText}
          </Text>
        ) : null}
      </View>
      <DeviceTrailingStatus
        connected={connected}
        refreshingDevice={refreshingDevice}
        stackStatusBelow={stackStatusBelow}
        statusText={statusText}
      />
      <Button
        variant="ghost"
        size="sm"
        leftIcon={Trash2}
        disabled={state.busy}
        loading={state.pendingAction === `removeDevice:${serverId}`}
        onPress={remove}
        accessibilityLabel={t("clawmuseAccount.removeDevice", { device: name })}
        testID={`clawmuse-remove-device-${serverId}`}
      />
      {savedHost ? (
        <View style={[styles.chevron, styles.passThrough]} {...HIDDEN_FROM_ASSISTIVE_TECH}>
          <ThemedChevron
            size={ICON_SIZE.sm}
            uniProps={hovered ? hoveredIconColorMapping : mutedIconColorMapping}
          />
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  panel: {
    width: "100%",
  },
  bodyStack: {
    width: "100%",
    gap: theme.spacing[4],
  },
  signedInStack: {
    width: "100%",
    gap: theme.spacing[4],
  },
  panelTitle: {
    color: theme.colors.foreground,
    ...densityText(theme, "title"),
    fontWeight: theme.fontWeight.medium,
  },
  panelTitleCompact: {
    fontWeight: theme.fontWeight.semibold,
  },
  cardBody: {
    padding: theme.spacing[4],
    gap: theme.spacing[3],
  },
  authCard: {
    padding: theme.spacing[4],
    gap: theme.spacing[4],
  },
  authCardTitle: {
    color: theme.colors.foreground,
    ...densityText(theme, "label"),
    fontWeight: theme.fontWeight.medium,
  },
  authLinksRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "space-between",
    gap: theme.spacing[2],
    marginHorizontal: -theme.spacing[2],
  },
  authLinksRowCentered: {
    justifyContent: "center",
  },
  accountIdentityRow: {
    gap: theme.spacing[3],
  },
  avatarBadge: {
    width: 32,
    height: 32,
    borderRadius: theme.borderRadius.full,
    backgroundColor: theme.colors.surface2,
    borderWidth: 1,
    borderColor: theme.colors.border,
    alignItems: "center",
    justifyContent: "center",
  },
  errorBanner: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
    paddingVertical: theme.spacing[2],
    paddingHorizontal: theme.spacing[3],
    borderRadius: theme.borderRadius.lg,
    borderWidth: 1,
    borderColor: theme.colors.statusDanger,
    backgroundColor: theme.colors.statusDangerTint,
  },
  errorBannerText: {
    flex: 1,
    minWidth: 0,
    color: theme.colors.statusDanger,
    ...densityText(theme, "footnote"),
  },
  error: {
    color: theme.colors.statusDanger,
    ...densityText(theme, "footnote"),
  },
  hint: {
    color: theme.colors.foregroundMuted,
    ...densityText(theme, "footnote"),
  },
  devicesGroup: {
    gap: theme.spacing[2],
  },
  devicesHeader: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "space-between",
    gap: theme.spacing[2],
    marginLeft: theme.spacing[1],
  },
  devicesTitleRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1.5],
  },
  devicesCount: {
    color: theme.colors.foregroundExtraMuted,
    ...densityText(theme, "footnote"),
    fontVariant: ["tabular-nums"],
  },
  devicesHeaderActions: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: theme.spacing[1],
    marginRight: -theme.spacing[2],
  },
  emptyDevicesRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[3],
    paddingVertical: theme.spacing[4],
    paddingHorizontal: theme.spacing[4],
  },
  emptyDevicesText: {
    flex: 1,
    minWidth: 0,
  },
  deviceRow: {
    position: "relative",
    flexDirection: "row",
    alignItems: "center",
    paddingVertical: theme.spacing[3.5],
    paddingHorizontal: theme.spacing[4],
    minHeight: mapLayout(SWITCH_HEIGHT, (height) => height + theme.spacing[4] * 2),
    gap: theme.spacing[2],
  },
  deviceRowHovered: {
    backgroundColor: theme.colors.surface2,
  },
  deviceRowPressed: {
    backgroundColor: theme.colors.surface3,
  },
  rowPressTarget: {
    ...StyleSheet.absoluteFill,
  },
  passThrough: {
    pointerEvents: "none",
  },
  deviceLeading: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
    marginRight: theme.spacing[1],
  },
  statusDot: {
    width: 8,
    height: 8,
    borderRadius: theme.borderRadius.full,
  },
  dotConnected: {
    backgroundColor: theme.colors.statusDotSuccess,
  },
  dotWarning: {
    backgroundColor: theme.colors.statusDotWarning,
  },
  dotWaiting: {
    borderWidth: 1.5,
    borderColor: theme.colors.foregroundExtraMuted,
    backgroundColor: "transparent",
  },
  deviceContent: {
    flex: 1,
    minWidth: 0,
    marginRight: theme.spacing[2],
  },
  deviceTrailingStatus: {
    flexDirection: "row",
    alignItems: "center",
    flexShrink: 0,
  },
  deviceStatusText: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  deviceStatusConnected: {
    color: theme.colors.statusSuccess,
  },
  // Optical: seats the chevron's ink on the card's trailing rail (matches SettingsRowHeader).
  chevron: {
    marginRight: -theme.spacing[1],
  },
  legalNotice: {
    paddingHorizontal: theme.spacing[1],
    gap: theme.spacing[1.5],
  },
  legalLinks: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: theme.spacing[3],
  },
  deleteFooter: {
    alignItems: "flex-start",
    marginLeft: -theme.spacing[2],
  },
  deleteActions: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "flex-end",
    gap: theme.spacing[2],
  },
}));
