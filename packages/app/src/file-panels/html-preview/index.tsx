import { useCallback, useMemo, useRef } from "react";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { WebView, type WebViewMessageEvent } from "react-native-webview";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { FilePanelLoading } from "../loading";
import { HtmlPreviewChrome } from "./chrome";
import { useHtmlPreviewNavigationGuard } from "./navigation";
import { serializeHtmlPreviewBridgeReply, type HtmlPreviewReadFileReply } from "./runtime";
import { useHtmlPreviewDocument, type FileHtmlPreviewProps } from "./use-preview-document";

// A preview is a viewer, not a browser. Only the document Paseo hands the WebView
// loads; navigations the page attempts afterwards are refused (local relative `.html`
// links go through the bridge instead), so an external link, a `location.href`
// assignment, or a meta refresh cannot pull a remote page into the pane. Storage and
// cache stay off so a page leaves nothing behind between opens.
//
// `originWhitelist: ["*"]` is what makes that guarantee hold. react-native-webview
// checks the whitelist *before* calling onShouldStartLoadWithRequest and hands
// anything that fails it to `Linking.openURL` — matching everything forces every
// scheme through the callback below.
const ORIGIN_WHITELIST = ["*"];

// Pinning an inert base URL ensures only inert URLs pass as "initial". `data:text/html`
// must NOT be allowed here: a page could navigate itself to a data document of its own
// with no injected policy.
const BASE_URL = "about:blank";

export function FileHtmlPreview({
  html,
  filePath,
  workspaceRoot,
  client,
  testID,
}: FileHtmlPreviewProps) {
  const { t } = useTranslation();
  const webViewRef = useRef<WebView | null>(null);
  const {
    prepared,
    loading,
    loadError,
    activeSubpage,
    canGoBack,
    issues,
    goBack,
    resetToRoot,
    reload,
    dismissIssues,
    handleBridgeMessage,
  } = useHtmlPreviewDocument({ html, filePath, workspaceRoot, client });

  const document = prepared?.document ?? "";
  const loadKey = prepared?.loadKey ?? "";
  const source = useMemo(() => ({ html: document, baseUrl: BASE_URL }), [document]);

  const allowOnlyInitialDocument = useHtmlPreviewNavigationGuard(loadKey);

  const sendReply = useCallback((reply: HtmlPreviewReadFileReply) => {
    const serialized = serializeHtmlPreviewBridgeReply(reply);
    webViewRef.current?.injectJavaScript(
      `window.__PASEO_HTML_PREVIEW_RECEIVE__ && window.__PASEO_HTML_PREVIEW_RECEIVE__(${serialized}); true;`,
    );
  }, []);

  const handleMessage = useCallback(
    (event: WebViewMessageEvent) => {
      void handleBridgeMessage(event.nativeEvent.data, sendReply);
    },
    [handleBridgeMessage, sendReply],
  );

  let body;
  if (loadError) {
    body = (
      <View style={styles.centerState}>
        <Text style={styles.errorText}>{loadError}</Text>
        <Button variant="outline" onPress={reload}>
          {t("common.actions.retry")}
        </Button>
      </View>
    );
  } else if (loading || !prepared) {
    body = <FilePanelLoading />;
  } else {
    body = (
      <WebView
        key={prepared.reloadToken}
        ref={webViewRef}
        testID={testID}
        style={styles.webview}
        source={source}
        originWhitelist={ORIGIN_WHITELIST}
        onShouldStartLoadWithRequest={allowOnlyInitialDocument}
        onMessage={handleMessage}
        allowsInlineMediaPlayback
        setSupportMultipleWindows={false}
        javaScriptCanOpenWindowsAutomatically={false}
        domStorageEnabled={false}
        thirdPartyCookiesEnabled={false}
        cacheEnabled={false}
        incognito
      />
    );
  }

  return (
    <View style={styles.container}>
      <HtmlPreviewChrome
        activeSubpage={activeSubpage}
        canGoBack={canGoBack}
        issues={issues}
        onGoBack={goBack}
        onResetToRoot={resetToRoot}
        onReload={reload}
        onDismissIssues={dismissIssues}
      />
      {body}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  container: {
    flex: 1,
    minHeight: 0,
  },
  webview: {
    flex: 1,
    backgroundColor: "white",
  },
  centerState: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    gap: theme.spacing[3],
    padding: theme.spacing[4],
  },
  errorText: {
    color: theme.colors.destructive,
    fontSize: theme.fontSize.base,
    textAlign: "center",
  },
}));
