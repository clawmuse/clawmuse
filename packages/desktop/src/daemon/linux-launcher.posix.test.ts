import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";

// The launcher reads Linux /proc state as well as POSIX command interfaces.
const it = test.runIf(process.platform === "linux");

const require = createRequire(import.meta.url);
const afterPack = require("../../scripts/after-pack.js").default;

function installStatusGrep(commands: string, noNewPrivs: boolean) {
  writeFileSync(join(commands, "status"), `NoNewPrivs:\t${noNewPrivs ? 1 : 0}\n`);
  writeFileSync(
    join(commands, "grep"),
    `#!/bin/sh
for arg do
  shift
  if [ "$arg" = /proc/self/status ]; then
    arg="$(dirname "$0")/status"
  fi
  set -- "$@" "$arg"
done
command -p grep "$@"
`,
  );
  chmodSync(join(commands, "grep"), 0o755);
}

it("reads the fixture status with an explicit grep pattern argument", () => {
  const commands = mkdtempSync(join(tmpdir(), "paseo-grep-"));
  try {
    for (const restricted of [false, true]) {
      installStatusGrep(commands, restricted);
      const result = spawnSync(join(commands, "grep"), [
        "-q",
        "-e",
        "^NoNewPrivs:[[:space:]]*0$",
        "/proc/self/status",
      ]);
      expect(result.status).toBe(restricted ? 1 : 0);
    }
  } finally {
    rmSync(commands, { recursive: true, force: true });
  }
});

async function launch(
  options: {
    namespaces?: boolean;
    helper?: string;
    mount?: string;
    noNewPrivs?: boolean;
    env?: NodeJS.ProcessEnv;
    args?: string[];
    symlink?: boolean;
    rerun?: boolean;
    inaccessibleCwd?: boolean;
  } = {},
) {
  const root = mkdtempSync(join(tmpdir(), "paseo-launcher-"));
  try {
    const app = join(root, "app with spaces");
    const commands = join(root, "commands");
    const home = join(root, "user home");
    const cwd = join(root, "launch directory");
    mkdirSync(app);
    mkdirSync(commands);
    mkdirSync(home);
    mkdirSync(cwd);
    writeFileSync(
      join(app, "ClawMuse"),
      `#!${process.execPath}\nconsole.log(JSON.stringify({ args: process.argv.slice(2), cwd: process.cwd() }));\n`,
    );
    chmodSync(join(app, "ClawMuse"), 0o755);
    // The command interface represents the host's userns policy, independent of CI's host.
    writeFileSync(join(commands, "unshare"), `#!/bin/sh\nexit ${options.namespaces ? 0 : 1}\n`);
    chmodSync(join(commands, "unshare"), 0o755);
    installStatusGrep(commands, options.noNewPrivs ?? false);
    for (const [name, output] of Object.entries({
      stat: options.helper ?? "1000:755",
      findmnt: options.mount ?? "rw",
    })) {
      writeFileSync(join(commands, name), `#!/bin/sh\nprintf '%s\\n' '${output}'\n`);
      chmodSync(join(commands, name), 0o755);
    }
    writeFileSync(join(app, "chrome-sandbox"), "helper");
    chmodSync(join(app, "chrome-sandbox"), 0o755);
    // electron-builder names the bundle and the executable after the build configuration.
    const packContext = () => ({
      appOutDir: app,
      electronPlatformName: "linux",
      arch: 1,
      packager: { appInfo: { productFilename: "ClawMuse" }, executableName: "ClawMuse" },
    });
    await afterPack(packContext());
    if (options.rerun) await afterPack(packContext());
    const executablePath = options.symlink ? join(root, "paseo") : join(app, "ClawMuse");
    if (options.symlink) symlinkSync(join(app, "ClawMuse"), executablePath);
    const args = options.args ?? ["path with spaces", "$(touch never)", "semi;colon", "*.txt"];
    const command = options.inaccessibleCwd ? "/bin/sh" : executablePath;
    const commandArgs = options.inaccessibleCwd
      ? ["-c", 'chmod 000 . && exec "$@"', "launcher-test", executablePath, ...args]
      : args;
    const result = spawnSync(command, commandArgs, {
      encoding: "utf8",
      cwd,
      env: {
        ...process.env,
        HOME: home,
        FORCE_COLOR: undefined,
        PATH: `${commands}:${process.env.PATH}`,
        APPIMAGE: "/tmp/ClawMuse.AppImage",
        PASEO_DESKTOP_SMOKE: "0",
        ...options.env,
      },
    });
    chmodSync(cwd, 0o755);
    expect(result.status, result.stderr).toBe(0);
    return {
      ...JSON.parse(result.stdout),
      stderr: result.stderr,
      input: args,
      home,
      launchCwd: cwd,
    };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

it("launches a portable app with the fallback on argv when user namespaces are denied", async () => {
  const result = await launch();
  expect(result.args).toEqual(["--no-sandbox", ...result.input]);
  expect(result.stderr).toContain("[linux-sandbox] disabled");
});

test.runIf(process.platform === "linux" && process.getuid?.() !== 0)(
  "recovers a non-traversable inherited cwd before launching desktop plugins",
  async () => {
    const result = await launch({ inaccessibleCwd: true });
    expect(result.cwd).toBe(result.home);
    expect(result.args).toEqual(["--no-sandbox", ...result.input]);
  },
);

it("preserves an accessible launch directory", async () => {
  const result = await launch();
  expect(result.cwd).toBe(result.launchCwd);
});

it("preserves the working directory for Node CLI entrypoints", async () => {
  const result = await launch({ env: { ELECTRON_RUN_AS_NODE: "1" } });
  expect(result.cwd).toBe(result.launchCwd);
});

it("keeps sandboxing for AppImage when the real user can create namespaces", async () => {
  const result = await launch({ namespaces: true });
  expect(result.args).toEqual(result.input);
  expect(result.stderr).toContain("[linux-sandbox] enabled: user namespaces available");
});

it("keeps sandboxing via the installed root-owned helper when userns is denied", async () => {
  const result = await launch({ helper: "0:4755", env: { APPIMAGE: "" } });
  expect(result.args).toEqual(result.input);
  expect(result.stderr).toContain("[linux-sandbox] enabled: root-owned SUID helper available");
});

it("rejects the root-owned helper when NoNewPrivs prevents gaining privileges", async () => {
  const result = await launch({
    helper: "0:4755",
    noNewPrivs: true,
    env: { APPIMAGE: "" },
  });
  expect(result.args).toEqual(["--no-sandbox", ...result.input]);
  expect(result.stderr).toContain("no usable SUID helper");
});

it("does not trust 4755 on a nosuid mount", async () => {
  const result = await launch({ helper: "0:4755", mount: "rw,nosuid,nodev" });
  expect(result.args).toEqual(["--no-sandbox", ...result.input]);
});

it("preserves sandbox flags and all Node entrypoint arguments without probing", async () => {
  const result = await launch({ env: { ELECTRON_RUN_AS_NODE: "1" }, args: ["--version"] });
  expect(result.args).toEqual(["--version"]);
  expect(result.stderr).toBe("");
});

it("reports an explicit user override without injecting a duplicate", async () => {
  const result = await launch({ namespaces: true, args: ["--no-sandbox", "--version"] });
  expect(result.args).toEqual(result.input);
  expect(result.stderr).toContain("[linux-sandbox] disabled: requested by --no-sandbox");
});

it("resolves symlink launches and keeps the real executable intact on repeated packaging", async () => {
  const result = await launch({ symlink: true, rerun: true });
  expect(result.args).toEqual(["--no-sandbox", ...result.input]);
});

it("does not depend on APPIMAGE being present for an extracted portable app", async () => {
  const result = await launch({ env: { APPIMAGE: "" } });
  expect(result.args).toEqual(["--no-sandbox", ...result.input]);
});

it("applies a debugging environment sandbox override before Chromium starts", async () => {
  const result = await launch({
    namespaces: true,
    env: { PASEO_ELECTRON_FLAGS: "--disable-gpu\t--no-sandbox" },
  });
  expect(result.args).toEqual(["--no-sandbox", ...result.input]);
  expect(result.stderr).toContain("requested by PASEO_ELECTRON_FLAGS");
});
