import { useCallback, useEffect, useRef, useState } from "react";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { FilePanelLoading } from "../loading";
import { HtmlPreviewChrome } from "./chrome";
import type { HtmlPreviewReadFileReply } from "./runtime";
import { useHtmlPreviewDocument, type FileHtmlPreviewProps } from "./use-preview-document";

// `allow-scripts` alone: the file gets an opaque origin, so a prototype can run its own
// scripts (React/Babel/Excalidraw/charts) without reaching Paseo's DOM, cookies, or real
// storage, and cannot navigate the top window or open popups.
//
// A sandboxed frame may still navigate *itself* (`navigate-to` was dropped from CSP3); that
// caveat is bounded to the opaque origin and documented in SECURITY.md.
const SANDBOX = "allow-scripts";

// Chromium enforces a 2 MiB URL length limit on `data:` iframe navigation. Stay on `data:`
// URLs below this threshold so native `#fragment` navigation (`:target`, `hashchange`, scroll)
// works inside `sandbox="allow-scripts"`, and fall back to a `blob:` URL for oversized
// bundled prototypes.
const MAX_DATA_URL_LENGTH = 1_500_000;

const iframeStyle = {
  flex: 1,
  minHeight: 0,
  width: "100%",
  border: "none",
  backgroundColor: "white",
} as const;

export function FileHtmlPreview({
  html,
  filePath,
  workspaceRoot,
  client,
  testID,
}: FileHtmlPreviewProps) {
  const { t } = useTranslation();
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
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

  const [frameSrc, setFrameSrc] = useState<string | null>(null);
  const loadKey = prepared?.loadKey ?? null;
  const documentHtml = prepared?.document ?? null;
  useEffect(() => {
    if (documentHtml === null || loadKey === null) {
      setFrameSrc(null);
      return;
    }
    const dataUrl = `data:text/html;charset=utf-8,${encodeURIComponent(documentHtml)}`;
    if (dataUrl.length <= MAX_DATA_URL_LENGTH) {
      setFrameSrc(dataUrl);
      return;
    }
    const blobUrl = URL.createObjectURL(
      new Blob([documentHtml], { type: "text/html;charset=utf-8" }),
    );
    setFrameSrc(blobUrl);
    return () => URL.revokeObjectURL(blobUrl);
  }, [documentHtml, loadKey]);

  const sendReply = useCallback((reply: HtmlPreviewReadFileReply) => {
    iframeRef.current?.contentWindow?.postMessage(reply, "*");
  }, []);

  useEffect(() => {
    function onMessage(event: MessageEvent) {
      if (!iframeRef.current || event.source !== iframeRef.current.contentWindow) return;
      void handleBridgeMessage(event.data, sendReply);
    }
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [handleBridgeMessage, sendReply]);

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
  } else if (loading || !frameSrc) {
    body = <FilePanelLoading />;
  } else {
    // Each document loads in a new frame. The Source view keeps this preview mounted and hidden,
    // and it gets a changed document in the same render that shows it again. Chromium can leave a
    // reused frame blank when it navigates at that moment.
    body = (
      <iframe
        key={`${prepared?.reloadToken ?? 0}:${frameSrc}`}
        ref={iframeRef}
        data-testid={testID}
        title={t("panels.file.filePanels.builtin.html")}
        src={frameSrc}
        sandbox={SANDBOX}
        referrerPolicy="no-referrer"
        style={iframeStyle}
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
