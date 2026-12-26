import { execFile } from "node:child_process";
import type { Agent } from "node:http";
import { promisify } from "node:util";
import { EnvHttpProxyAgent, Pool, setGlobalDispatcher } from "undici";
import { HttpsProxyAgent } from "https-proxy-agent";

interface ProxyEnvironment {
  httpProxy: string;
  httpsProxy: string;
  noProxy: string;
}

let environment = readEnvironment(process.env, process.platform).environment;

function readEnvironment(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
): {
  environment: ProxyEnvironment;
  ignored: string[];
} {
  // process.env lookups are case-insensitive on Windows. Read each actual entry once.
  const values = new Map(
    Object.entries(env).map(([name, value]) => [
      platform === "win32" ? name.toLowerCase() : name,
      value,
    ]),
  );
  const ignored: string[] = [];
  function proxy(variable: string): string | undefined {
    const value = values.get(variable);
    if (value === undefined) return undefined;
    if (!value.trim()) return undefined;
    try {
      const url = new URL(value.includes("://") ? value : `http://${value}`);
      if (url.protocol !== "http:" && url.protocol !== "https:")
        throw new Error("Unsupported proxy protocol");
      decodeURIComponent(url.username);
      decodeURIComponent(url.password);
      return url.href;
    } catch {
      ignored.push(variable);
      return undefined;
    }
  }
  const httpProxy = proxy("http_proxy") ?? proxy("HTTP_PROXY") ?? "";
  return {
    environment: {
      httpProxy,
      httpsProxy: proxy("https_proxy") ?? proxy("HTTPS_PROXY") ?? httpProxy,
      noProxy: values.get("no_proxy") ?? values.get("NO_PROXY") ?? "",
    },
    ignored,
  };
}

function bypassList(noProxy: string): string {
  return noProxy.split(/[,\s]+/).includes("*") ? "*" : `${noProxy},localhost,127.0.0.1,[::1],::1`;
}

function proxyClient(origin: URL, options: object) {
  const pool = new Pool(origin, options);
  if (!origin.username && !origin.password) return pool;
  const credentials = `${decodeURIComponent(origin.username)}:${decodeURIComponent(origin.password)}`;
  const authorization = `Basic ${Buffer.from(credentials).toString("base64")}`;
  // This pool only sends CONNECT requests to this proxy, never requests to the origin.
  // undici's URL auth requires both fields; HTTP Basic also permits either field to be empty.
  return pool.compose(
    (dispatch) => (request, handler) =>
      dispatch(
        {
          ...request,
          headers: { ...request.headers, "proxy-authorization": authorization },
        },
        handler,
      ),
  );
}

/** Install once at startup; return ignored variable names for logging without exposing credentials. */
export function initializeEnvironmentProxy(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): string[] {
  const resolved = readEnvironment(env, platform);
  environment = resolved.environment;
  setGlobalDispatcher(
    new EnvHttpProxyAgent({
      httpProxy: environment.httpProxy,
      httpsProxy: environment.httpsProxy,
      noProxy: bypassList(environment.noProxy),
      clientFactory: proxyClient,
    }),
  );
  return resolved.ignored;
}

async function readMacProxySettings(): Promise<string> {
  if (process.platform !== "darwin") return "";
  try {
    const { stdout } = await promisify(execFile)("/usr/sbin/scutil", ["--proxy"], {
      timeout: 1000,
    });
    return stdout;
  } catch {
    return "";
  }
}

/** Only opted-in requests use the local HTTPS tunnel. Built-in plugins share the daemon's dispatcher. */
export function createSystemProxyFetch(readSettings = readMacProxySettings): typeof fetch {
  return async (input, init) => {
    if (environment.httpsProxy) return fetch(input, init);
    const settings = await readSettings();
    if (!/^\s*HTTPSEnable\s*:\s*1\s*$/m.test(settings)) return fetch(input, init);
    const host = settings.match(/^\s*HTTPSProxy\s*:\s*(\S+)\s*$/m)?.[1];
    const port = Number(settings.match(/^\s*HTTPSPort\s*:\s*(\d+)\s*$/m)?.[1]);
    if (
      (host !== "127.0.0.1" && host !== "localhost" && host !== "::1") ||
      !(port > 0 && port <= 65535)
    )
      return fetch(input, init);
    const exceptions = settings.match(/ExceptionsList\s*:\s*<array>\s*\{([^}]*)\}/)?.[1] ?? "";
    const bypass = Array.from(exceptions.matchAll(/^\s*\d+\s*:\s*(\S+)/gm), (match) => match[1]);
    const dispatcher = new EnvHttpProxyAgent({
      httpProxy: "",
      httpsProxy: `http://${host === "::1" ? "[::1]" : host}:${port}`,
      noProxy: bypassList([environment.noProxy, ...bypass].join(",")),
    });
    try {
      const options = { ...init, dispatcher };
      return await fetch(input, options);
    } finally {
      // Graceful close waits for the caller to consume the response body.
      void dispatcher.close();
    }
  };
}

/** ws uses Node HTTP agents rather than the fetch dispatcher. */
export function webSocketProxyAgent(address: string): Agent | undefined {
  const url = new URL(address);
  const hostname = url.hostname.toLowerCase();
  const port = url.port || (url.protocol === "wss:" ? "443" : "80");
  const entries = bypassList(environment.noProxy)
    .toLowerCase()
    .split(/[,\s]+/);
  if (
    entries.some((entry) => {
      if (entry === "*") return true;
      const match = entry.match(/^(.+):(\d+)$/);
      if (match && Number(match[2]) !== Number(port)) return false;
      const host = (match ? match[1]! : entry).replace(/^\*?\./, "");
      return host !== "" && (hostname === host || hostname.endsWith(`.${host}`));
    })
  )
    return undefined;
  const proxy = url.protocol === "wss:" ? environment.httpsProxy : environment.httpProxy;
  return proxy ? new HttpsProxyAgent(proxy) : undefined;
}
