import { brand } from "@/brand.generated";
import { getDesktopHost } from "@/desktop/host";
import { ACCOUNT_SESSION_KEY } from "./account-storage";

const desktop = getDesktopHost();

// Electron keeps its session behind the main-process bridge and safeStorage; an Electron build
// without the bridge stays unsupported rather than falling back to plaintext localStorage.
export const accountSupported = desktop ? !!desktop.clawmuseAccount : true;

export async function accountRequest(
  path: string,
  body?: unknown,
): Promise<{ status: number; data: unknown }> {
  if (desktop) {
    const bridge = desktop.clawmuseAccount;
    if (!bridge) throw new Error("请使用 ClawMuse 桌面端或手机 App 登录");
    return bridge({ path, ...(body === undefined ? {} : { body }) });
  }
  return browserRequest(path, body);
}

async function readResponseJson(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch (error) {
    if (response.ok) throw error;
    return null;
  }
}

/** The Hub serves the browser client a bearer session only; cookies are never sent. */
async function browserRequest(
  path: string,
  body?: unknown,
): Promise<{ status: number; data: unknown }> {
  const token = localStorage.getItem(ACCOUNT_SESSION_KEY);
  if (path === "/get-session" && !token) return { status: 200, data: null };
  if (path === "/sign-out") localStorage.removeItem(ACCOUNT_SESSION_KEY);
  const response = await fetch(`${brand.hubOrigin}/api/auth${path}`, {
    credentials: "omit",
    method: body === undefined ? "GET" : "POST",
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(path === "/delete-user" ? 90000 : 20000),
    redirect: "error",
  });
  const next = response.headers.get("set-auth-token");
  if (response.ok && next) localStorage.setItem(ACCOUNT_SESSION_KEY, next);
  if (response.status === 401 || ((path === "/sign-out" || path === "/delete-user") && response.ok))
    localStorage.removeItem(ACCOUNT_SESSION_KEY);
  return { status: response.status, data: await readResponseJson(response) };
}
