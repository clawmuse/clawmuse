import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { decodeUtf8 } from "@/utils/decode-utf8";
import { bundleHtmlPreview, bytesToBase64, type PreviewAssetReader } from "./bundle";
import { withPreviewCsp } from "./csp";
import {
  inferPreviewMimeType,
  isHtmlFilePath,
  resolveLocalPreviewAsset,
  resolvePreviewBoundary,
  type PreviewBoundary,
} from "./paths";
import {
  createHtmlPreviewRuntimeTag,
  HTML_PREVIEW_BRIDGE_CHANNEL,
  parseHtmlPreviewBridgeRequest,
  type HtmlPreviewReadFileReply,
} from "./runtime";

const MAX_BRIDGE_READ_BYTES = 5 * 1024 * 1024;

export interface FileHtmlPreviewProps {
  html: string;
  filePath?: string;
  workspaceRoot?: string;
  client?: PreviewAssetReader | null;
  testID?: string;
}

export interface PreviewSubpage {
  path: string;
  displayPath: string;
}

export interface PreviewIssue {
  kind: "resource" | "script" | "navigation";
  message: string;
  source?: string;
}

export interface PreparedPreviewDocument {
  document: string;
  loadKey: string;
  reloadToken: number;
}

function fileNameOf(path: string): string {
  const normalized = path.replace(/\\/g, "/");
  return normalized.slice(normalized.lastIndexOf("/") + 1);
}

function buildFallbackDocument(html: string, currentFilePath: string): string {
  const runtimeTag = createHtmlPreviewRuntimeTag({
    currentFileName: fileNameOf(currentFilePath),
  });
  return withPreviewCsp(html, { headPrefix: runtimeTag });
}

export function useHtmlPreviewDocument({
  html,
  filePath = "",
  workspaceRoot = "",
  client = null,
}: Pick<FileHtmlPreviewProps, "html" | "filePath" | "workspaceRoot" | "client">) {
  const rootKey = `${workspaceRoot}\0${filePath}`;
  const [trackedRootKey, setTrackedRootKey] = useState(rootKey);
  const [history, setHistory] = useState<PreviewSubpage[]>([]);
  const [activeSubpage, setActiveSubpage] = useState<PreviewSubpage | null>(null);
  const [reloadToken, setReloadToken] = useState(0);
  const [issues, setIssues] = useState<PreviewIssue[]>([]);
  const [issuesDismissed, setIssuesDismissed] = useState(false);

  const [bundledState, setBundledState] = useState<{
    rootKey: string;
    sourceKey: string;
    document: string;
  } | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  if (trackedRootKey !== rootKey) {
    setTrackedRootKey(rootKey);
    setHistory([]);
    setActiveSubpage(null);
    setReloadToken(0);
    setIssues([]);
    setIssuesDismissed(false);
    setBundledState(null);
    setLoadError(null);
  }

  const activeFilePath = activeSubpage?.path ?? filePath;
  const boundary = useMemo<PreviewBoundary | null>(
    () =>
      activeFilePath ? resolvePreviewBoundary({ filePath: activeFilePath, workspaceRoot }) : null,
    [activeFilePath, workspaceRoot],
  );

  const canBundle = boundary !== null && client !== null;
  const fallbackDocument = useMemo(
    () => (canBundle ? null : buildFallbackDocument(html, activeFilePath)),
    [activeFilePath, canBundle, html],
  );

  const sourceKey = `${rootKey}\0${activeFilePath}\0${reloadToken}`;

  useEffect(() => {
    if (!canBundle || !boundary || !client) {
      setLoadError(null);
      return;
    }

    let cancelled = false;
    setLoadError(null);

    void (async () => {
      try {
        let rawHtml = html;
        if (activeSubpage) {
          const target = resolveLocalPreviewAsset({
            reference: activeSubpage.displayPath,
            boundary: {
              ...boundary,
              currentDirectory: boundary.boundaryRoot,
            },
          });
          if (!target) {
            throw new Error(`Unable to resolve ${activeSubpage.displayPath}`);
          }
          const read = await client.readFile(target.cwd, target.path);
          if (cancelled) return;
          rawHtml = decodeUtf8(read.bytes);
        }

        const bundled = await bundleHtmlPreview({
          html: rawHtml,
          boundary,
          reader: client,
        });
        if (cancelled) return;

        const runtimeTag = createHtmlPreviewRuntimeTag({
          currentFileName: fileNameOf(boundary.currentFilePath),
        });
        const headPrefix = `${bundled.importMapTag ?? ""}${runtimeTag}`;
        const document = withPreviewCsp(bundled.html, { headPrefix });
        setBundledState({ rootKey, sourceKey, document });
      } catch (error) {
        if (cancelled) return;
        const message = error instanceof Error ? error.message : String(error);
        setLoadError(message);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [activeSubpage, boundary, canBundle, client, html, rootKey, sourceKey]);

  const latestRef = useRef({
    boundary,
    client,
    activeSubpage,
    filePath,
  });
  latestRef.current = {
    boundary,
    client,
    activeSubpage,
    filePath,
  };

  const reload = useCallback(() => {
    setIssues([]);
    setIssuesDismissed(false);
    setReloadToken((count) => count + 1);
  }, []);

  const goBack = useCallback(() => {
    setIssues([]);
    setIssuesDismissed(false);
    setHistory((current) => {
      if (current.length === 0) {
        setActiveSubpage(null);
        return current;
      }
      const next = current.slice(0, -1);
      const previous = current[current.length - 1] ?? null;
      setActiveSubpage(previous && previous.path !== latestRef.current.filePath ? previous : null);
      return next;
    });
  }, []);

  const resetToRoot = useCallback(() => {
    setIssues([]);
    setIssuesDismissed(false);
    setHistory([]);
    setActiveSubpage(null);
  }, []);

  const dismissIssues = useCallback(() => {
    setIssuesDismissed(true);
  }, []);

  const handleBridgeMessage = useCallback(
    async (
      rawMessage: unknown,
      sendReply: (reply: HtmlPreviewReadFileReply) => void,
    ): Promise<void> => {
      const request = parseHtmlPreviewBridgeRequest(rawMessage);
      if (!request) return;

      const {
        boundary: currentBoundary,
        client: currentClient,
        activeSubpage: currentSubpage,
        filePath: currentRootPath,
      } = latestRef.current;

      if (request.type === "runtimeIssue") {
        setIssues((previous) => {
          if (previous.length >= 3) return previous;
          if (previous.some((item) => item.message === request.message)) return previous;
          return [
            ...previous,
            {
              kind: request.kind,
              message: request.message,
              source: request.source,
            },
          ];
        });
        return;
      }

      if (request.type === "navigate") {
        if (!currentBoundary || !currentClient) return;
        const target = resolveLocalPreviewAsset({
          reference: request.href,
          boundary: currentBoundary,
        });
        if (!target || !isHtmlFilePath(target.path)) return;

        if (target.absolutePath === currentBoundary.currentFilePath) {
          setIssues([]);
          setIssuesDismissed(false);
          setReloadToken((count) => count + 1);
          return;
        }

        const currentEntry: PreviewSubpage = currentSubpage ?? {
          path: currentRootPath,
          displayPath: fileNameOf(currentRootPath),
        };
        setIssues([]);
        setIssuesDismissed(false);
        setHistory((previous) => [...previous, currentEntry]);
        setActiveSubpage({
          path: target.absolutePath,
          displayPath: target.displayPath,
        });
        return;
      }

      // `readFile` request from in-page `fetch()` / `XMLHttpRequest`.
      if (!currentBoundary || !currentClient) {
        sendReply({
          channel: HTML_PREVIEW_BRIDGE_CHANNEL,
          type: "readFileResult",
          requestId: request.requestId,
          ok: false,
          status: 404,
          mime: "text/plain; charset=utf-8",
          error: "Workspace file reader unavailable",
        });
        return;
      }

      const location = resolveLocalPreviewAsset({
        reference: request.href,
        boundary: currentBoundary,
      });
      if (!location) {
        sendReply({
          channel: HTML_PREVIEW_BRIDGE_CHANNEL,
          type: "readFileResult",
          requestId: request.requestId,
          ok: false,
          status: 404,
          mime: "text/plain; charset=utf-8",
          error: "Path outside workspace boundary",
        });
        return;
      }

      try {
        const read = await currentClient.readFile(location.cwd, location.path);
        if (read.bytes.byteLength > MAX_BRIDGE_READ_BYTES) {
          sendReply({
            channel: HTML_PREVIEW_BRIDGE_CHANNEL,
            type: "readFileResult",
            requestId: request.requestId,
            ok: false,
            status: 413,
            mime: "text/plain; charset=utf-8",
            error: "File exceeds preview transfer limit",
          });
          return;
        }
        sendReply({
          channel: HTML_PREVIEW_BRIDGE_CHANNEL,
          type: "readFileResult",
          requestId: request.requestId,
          ok: true,
          status: 200,
          mime: inferPreviewMimeType(location.path, read.mime),
          base64: bytesToBase64(read.bytes),
        });
      } catch (error) {
        sendReply({
          channel: HTML_PREVIEW_BRIDGE_CHANNEL,
          type: "readFileResult",
          requestId: request.requestId,
          ok: false,
          status: 404,
          mime: "text/plain; charset=utf-8",
          error: error instanceof Error ? error.message : "File not found",
        });
      }
    },
    [],
  );

  const activeBundledDocument = bundledState?.rootKey === rootKey ? bundledState.document : null;
  const resolvedDocument = fallbackDocument ?? activeBundledDocument;
  const prepared = useMemo<PreparedPreviewDocument | null>(() => {
    if (resolvedDocument === null) return null;
    return {
      document: resolvedDocument,
      loadKey: `${reloadToken}:${resolvedDocument}`,
      reloadToken,
    };
  }, [reloadToken, resolvedDocument]);

  const visibleIssues = issuesDismissed ? [] : issues;

  return {
    prepared,
    loading: prepared === null && loadError === null,
    loadError,
    activeSubpage,
    canGoBack: history.length > 0 || activeSubpage !== null,
    issues: visibleIssues,
    goBack,
    resetToRoot,
    reload,
    dismissIssues,
    handleBridgeMessage,
  };
}
