import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import * as pluginServer from "@getpaseo/plugin/server";
import {
  credentialIdentity,
  CredentialMonitor,
  readCredentialFile,
  readCredentialState,
} from "./internal/credentials.js";

const dirs: string[] = [];
afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

function fixture(email = "first@example.com", access = "fixture-access") {
  return JSON.stringify({
    auth_method: "consumer",
    id_token_email: email,
    token: { access_token: access, refresh_token: "fixture-refresh" },
  });
}

it("uses stable account identity through access and refresh token renewal and decodes Keychain envelopes", () => {
  const expected = credentialIdentity(fixture());
  expect(expected.status).toBe("available");
  expect(credentialIdentity(fixture(" FIRST@example.com ", "renewed"))).toEqual(expected);
  expect(credentialIdentity(fixture("second@example.com"))).not.toEqual(expected);
  expect(
    credentialIdentity(`go-keyring-base64:${Buffer.from(fixture()).toString("base64")}`),
  ).toEqual(expected);
  expect(
    credentialIdentity(`go-keyring-encoded:${Buffer.from(fixture()).toString("hex")}`),
  ).toEqual(expected);
  expect(JSON.stringify(expected)).not.toContain("fixture-access");
  expect(JSON.stringify(expected)).not.toContain("first@example.com");
});

it("distinguishes missing tokens from unreadable data", () => {
  expect(credentialIdentity('{"id_token_email":"first@example.com","token":{}}')).toEqual({
    status: "signed-out",
  });
  expect(credentialIdentity("{incomplete")).toEqual({ status: "unavailable" });
  expect(credentialIdentity(JSON.stringify({ refresh_token: "fixture-refresh" })).status).toBe(
    "available",
  );
});

it("reads SSH fallback files and the explicit keyring-unavailable fallback", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "agy-credentials-"));
  dirs.push(dir);
  const env = { ANTIGRAVITY_EXECUTABLE_DATA_DIR: dir, SSH_CONNECTION: "fixture" };
  expect(await readCredentialFile(env)).toEqual({ status: "signed-out" });
  await writeFile(path.join(dir, "antigravity-oauth-token"), fixture());
  expect(await readCredentialState(env)).toEqual(credentialIdentity(fixture()));
  await mkdir(path.join(dir, "cache"));
  await writeFile(path.join(dir, "cache", "antigravity-keyring-unavailable"), "");
  expect(
    await readCredentialState({
      ANTIGRAVITY_EXECUTABLE_DATA_DIR: dir,
      DBUS_SESSION_BUS_ADDRESS: "fixture-unreachable",
    }),
  ).toEqual(credentialIdentity(fixture()));
});

it.runIf(process.platform === "linux")(
  "observes file account switches when D-Bus has no Secret Service",
  async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "agy-no-secret-service-"));
    dirs.push(dir);
    const nativeReader = vi.spyOn(pluginServer, "execCommand").mockResolvedValue({
      stdout: JSON.stringify({ status: "file-fallback" }),
      stderr: "",
    });
    const env = { ANTIGRAVITY_EXECUTABLE_DATA_DIR: dir, DBUS_SESSION_BUS_ADDRESS: "fixture-bus" };
    const changes: unknown[] = [];
    const monitor = new CredentialMonitor();
    const watch = monitor.watch(env, (state) => changes.push(state));
    try {
      await writeFile(path.join(dir, "antigravity-oauth-token"), fixture());
      expect(await watch.read()).toEqual(credentialIdentity(fixture()));
      await writeFile(path.join(dir, "antigravity-oauth-token"), fixture("second@example.com"));
      expect(await watch.read()).toEqual(credentialIdentity(fixture("second@example.com")));
      expect(changes).toEqual([credentialIdentity(fixture("second@example.com"))]);
      expect(nativeReader).toHaveBeenCalledTimes(2);
    } finally {
      watch.dispose();
    }
  },
);

it.runIf(process.platform === "linux")(
  "does not use a fallback file when the keyring is locked or temporarily unreadable",
  async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "agy-locked-keyring-"));
    dirs.push(dir);
    const nativeReader = vi.spyOn(pluginServer, "execCommand").mockResolvedValue({
      stdout: JSON.stringify({ status: "unavailable" }),
      stderr: "",
    });
    await writeFile(path.join(dir, "antigravity-oauth-token"), fixture());
    expect(
      await readCredentialState({
        ANTIGRAVITY_EXECUTABLE_DATA_DIR: dir,
        DBUS_SESSION_BUS_ADDRESS: "fixture-bus",
      }),
    ).toEqual({ status: "unavailable" });
    expect(nativeReader).toHaveBeenCalledOnce();
  },
);

it("reads unified session token files and keyring accounts for agy 1.6+", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "agy-unified-"));
  dirs.push(root);
  const geminiDir = path.join(root, ".gemini");
  const dataDir = path.join(geminiDir, "antigravity-cli");
  await mkdir(path.join(dataDir, "cache"), { recursive: true });

  const localEnv = {
    HOME: root,
    USERPROFILE: root,
    ...(process.platform === "linux" ? { DBUS_SESSION_BUS_ADDRESS: "fixture-bus" } : {}),
  };
  await writeFile(path.join(geminiDir, "antigravity-unified-session"), "");
  expect(await readCredentialFile(localEnv)).toEqual({ status: "signed-out" });

  // Legacy file alone does not satisfy a unified session.
  await writeFile(path.join(dataDir, "antigravity-oauth-token"), fixture("legacy@example.com"));
  expect(await readCredentialFile(localEnv)).toEqual({ status: "signed-out" });

  // Unified token file satisfies non-SSH file fallback (e.g. headless Linux without Secret Service).
  await writeFile(
    path.join(dataDir, "antigravity-oauth-token-unified"),
    fixture("unified@example.com"),
  );
  await writeFile(path.join(dataDir, "cache", "antigravity-keyring-unavailable"), "");
  expect(await readCredentialState(localEnv)).toEqual(
    credentialIdentity(fixture("unified@example.com")),
  );

  // SSH sessions use the per-data-dir unified marker, not ~/.gemini/antigravity-unified-session.
  const sshEnv = { ...localEnv, SSH_CONNECTION: "fixture" };
  expect(await readCredentialState(sshEnv)).toEqual(
    credentialIdentity(fixture("legacy@example.com")),
  );
  await writeFile(path.join(dataDir, "antigravity-oauth-token-unified-session"), "");
  expect(await readCredentialState(sshEnv)).toEqual(
    credentialIdentity(fixture("unified@example.com")),
  );
});

it("queries the unified keyring account when a unified session marker exists", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "agy-unified-keyring-"));
  dirs.push(root);
  const geminiDir = path.join(root, ".gemini");
  const dataDir = path.join(geminiDir, "antigravity-cli");
  await mkdir(dataDir, { recursive: true });
  await writeFile(path.join(geminiDir, "antigravity-unified-session"), "");

  const expected = credentialIdentity(fixture("keyring@example.com"));
  const nativeReader = vi.spyOn(pluginServer, "execCommand").mockResolvedValue({
    stdout:
      process.platform === "linux" ? JSON.stringify(expected) : fixture("keyring@example.com"),
    stderr: "",
  });

  const env = {
    HOME: root,
    USERPROFILE: root,
    ...(process.platform === "linux" ? { DBUS_SESSION_BUS_ADDRESS: "fixture-bus" } : {}),
  };
  expect(await readCredentialState(env)).toEqual(expected);
  expect(nativeReader).toHaveBeenCalledOnce();
  const [, args] = nativeReader.mock.calls[0]!;
  expect(args.join(" ")).toContain("antigravity-unified");
});

it.runIf(process.platform === "darwin")(
  "reports a login keychain excluded from the search list without retiring the session",
  async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "agy-keychain-search-list-"));
    dirs.push(root);
    const geminiDir = path.join(root, ".gemini");
    const dataDir = path.join(geminiDir, "antigravity-cli");
    await mkdir(dataDir, { recursive: true });
    await writeFile(path.join(geminiDir, "antigravity-unified-session"), "");

    const loginKeychain = path.join(root, "Library/Keychains/login.keychain-db");
    let loginKeychainInSearchList = true;
    const read = vi.spyOn(pluginServer, "execCommand").mockImplementation(async (_file, args) => {
      if (args?.includes(loginKeychain)) {
        expect(args).not.toContain("-wa");
        return { stdout: "item metadata", stderr: "" };
      }
      if (loginKeychainInSearchList) return { stdout: fixture(), stderr: "" };
      throw Object.assign(new Error("item not found"), { code: 44 });
    });
    const log = vi.spyOn(console, "warn").mockImplementation(() => {});
    const changed = vi.fn();
    const monitor = new CredentialMonitor();
    const watch = monitor.watch({ HOME: root, ANTIGRAVITY_EXECUTABLE_DATA_DIR: dataDir }, changed);
    try {
      expect(await watch.read()).toEqual(credentialIdentity(fixture()));
      loginKeychainInSearchList = false;
      expect(await watch.read()).toEqual({ status: "unavailable" });
      await watch.read();
      expect(log).toHaveBeenCalledExactlyOnceWith(
        "[antigravity] macOS credential lookup",
        '{"previous":"credential-found","observation":"login-keychain-outside-search-list"}',
      );
      expect(read).toHaveBeenCalledWith(
        "/usr/bin/security",
        ["find-generic-password", "-s", "gemini", "-a", "antigravity-unified", loginKeychain],
        expect.any(Object),
      );
      loginKeychainInSearchList = true;
      expect(await watch.read()).toEqual(credentialIdentity(fixture()));
      expect(log).toHaveBeenLastCalledWith(
        "[antigravity] macOS credential lookup",
        '{"previous":"login-keychain-outside-search-list","observation":"credential-found"}',
      );
      expect(changed).not.toHaveBeenCalled();
    } finally {
      watch.dispose();
    }
  },
);

it.runIf(process.platform === "darwin")(
  "still detects genuine sign-out when the item is absent from the login keychain too",
  async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "agy-keychain-signout-"));
    dirs.push(root);
    const geminiDir = path.join(root, ".gemini");
    const dataDir = path.join(geminiDir, "antigravity-cli");
    await mkdir(dataDir, { recursive: true });
    await writeFile(path.join(geminiDir, "antigravity-unified-session"), "");

    let signedIn = true;
    vi.spyOn(pluginServer, "execCommand").mockImplementation(async (_file, args) => {
      if (signedIn && args?.includes("-wa")) return { stdout: fixture(), stderr: "" };
      throw Object.assign(new Error("item not found"), { code: 44 });
    });
    const log = vi.spyOn(console, "warn").mockImplementation(() => {});
    const changed = vi.fn();
    const monitor = new CredentialMonitor();
    const watch = monitor.watch({ HOME: root, ANTIGRAVITY_EXECUTABLE_DATA_DIR: dataDir }, changed);
    try {
      expect(await watch.read()).toEqual(credentialIdentity(fixture()));
      signedIn = false;
      expect(await watch.read()).toEqual({ status: "signed-out" });
      expect(changed).toHaveBeenCalledExactlyOnceWith({ status: "signed-out" });
      expect(log).toHaveBeenCalledExactlyOnceWith(
        "[antigravity] macOS credential lookup",
        '{"previous":"credential-found","observation":"credential-missing"}',
      );
    } finally {
      watch.dispose();
    }
  },
);

it("shares polls and keeps the last known identity through read errors, and disposes the final subscription", async () => {
  vi.useFakeTimers();
  let state = credentialIdentity(fixture());
  let reads = 0;
  const monitor = new CredentialMonitor({
    intervalMs: 100,
    read: async () => {
      reads++;
      return state;
    },
  });
  let changes = 0;
  const one = monitor.watch({}, () => {
    changes++;
  });
  const two = monitor.watch({}, () => {
    changes++;
  });
  await Promise.all([one.read(), two.read()]);
  expect(reads).toBe(1);
  state = { status: "unavailable" };
  await vi.advanceTimersByTimeAsync(100);
  state = credentialIdentity(fixture());
  await vi.advanceTimersByTimeAsync(100);
  expect(changes).toBe(0);
  one.dispose();
  state = credentialIdentity(fixture("second@example.com"));
  await vi.advanceTimersByTimeAsync(100);
  expect(changes).toBe(1);
  two.dispose();
  const finalReads = reads;
  await vi.advanceTimersByTimeAsync(500);
  expect(reads).toBe(finalReads);
});
