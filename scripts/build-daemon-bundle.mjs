#!/usr/bin/env node
// Build a self-contained ClawMuse standalone daemon bundle (`clawmuse-daemon-<version>-<platform>-<arch>.tar.gz`)
// and generate channel manifest JSON (`beta.json` and/or `latest.json`) for
// https://agent-relay.clawmuse.com/updates/daemon/.
//
// Run on the target OS/arch with the target Node major version (e.g. Node 22 on linux-x64):
//   node scripts/build-daemon-bundle.mjs --out /tmp/daemon-feed [--channel beta] [--also-latest] [--registry <url>]

import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";

const REPO_ROOT = path.resolve(import.meta.dirname, "..");
const WORKSPACE_PACKAGES = [
  "packages/highlight",
  "packages/relay",
  "packages/protocol",
  "packages/client",
  "packages/plugin",
  "packages/server",
  "packages/cli",
];

function run(cmd, args, options = {}) {
  const execCmd = process.platform === "win32" && cmd === "npm" ? "npm.cmd" : cmd;
  return execFileSync(execCmd, args, {
    cwd: options.cwd ?? REPO_ROOT,
    stdio: options.capture ? ["ignore", "pipe", "inherit"] : "inherit",
    encoding: "utf8",
    env: options.env ?? process.env,
  });
}

function sha256File(filePath) {
  const hash = createHash("sha256");
  hash.update(readFileSync(filePath));
  return hash.digest("hex");
}

function packWorkspaceTarballs(packDir) {
  const tarballs = [];
  for (const relPkg of WORKSPACE_PACKAGES) {
    const pkgDir = path.join(REPO_ROOT, relPkg);
    const output = run("npm", ["pack", "--pack-destination", packDir, "--ignore-scripts"], {
      cwd: pkgDir,
      capture: true,
    });
    const filename = output
      .trim()
      .split(/\r?\n/)
      .map((line) => line.trim())
      .findLast(Boolean);
    if (!filename || !filename.endsWith(".tgz")) {
      throw new Error(`Unexpected npm pack output for ${relPkg}: ${output}`);
    }
    tarballs.push(path.join(packDir, filename));
  }
  return tarballs;
}

function readExistingTargets(manifestPath, version) {
  if (!existsSync(manifestPath)) {
    return {};
  }
  try {
    const prev = JSON.parse(readFileSync(manifestPath, "utf8"));
    if (prev?.version === version && prev.targets && typeof prev.targets === "object") {
      return prev.targets;
    }
  } catch {
    // Ignore malformed existing manifest.
  }
  return {};
}

function writeChannelManifests({ outDir, channels, version, commit, targetKey, targetEntry }) {
  for (const ch of channels) {
    const manifestPath = path.join(outDir, `${ch}.json`);
    const existingTargets = readExistingTargets(manifestPath, version);
    const manifest = {
      schemaVersion: 1,
      channel: ch,
      version,
      publishedAt: new Date().toISOString(),
      commit,
      targets: {
        ...existingTargets,
        [targetKey]: targetEntry,
      },
    };
    writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  }
}

function main() {
  const { values } = parseArgs({
    options: {
      out: { type: "string" },
      channel: { type: "string" },
      "also-latest": { type: "boolean", default: false },
      registry: { type: "string" },
      "skip-build": { type: "boolean", default: false },
    },
    strict: true,
  });

  if (!values.out) {
    throw new Error("Missing required --out <output-dir>");
  }

  const outDir = path.resolve(values.out);
  const rootPkg = JSON.parse(readFileSync(path.join(REPO_ROOT, "package.json"), "utf8"));
  const version = rootPkg.version;
  const channel = values.channel ?? (version.includes("-") ? "beta" : "latest");
  if (channel !== "beta" && channel !== "latest") {
    throw new Error(`Invalid --channel "${channel}". Expected "beta" or "latest".`);
  }

  const commit = run("git", ["rev-parse", "HEAD"], { capture: true }).trim();
  const targetKey = `${process.platform}-${process.arch}`;
  const nodeMajor = Number.parseInt(process.versions.node.split(".")[0] ?? "", 10);

  if (!values["skip-build"]) {
    run("npm", ["run", "build:server-deps"]);
    run("npm", ["run", "build", "--workspace=@getpaseo/server"]);
    run("npm", ["run", "build", "--workspace=@getpaseo/cli"]);
  }

  const workDir = mkdtempSync(path.join(tmpdir(), "clawmuse-daemon-bundle-"));
  try {
    const packDir = path.join(workDir, "pack");
    const appDir = path.join(workDir, "app");
    mkdirSync(packDir, { recursive: true });
    mkdirSync(appDir, { recursive: true });

    const tarballs = packWorkspaceTarballs(packDir);
    writeFileSync(
      path.join(appDir, "package.json"),
      `${JSON.stringify({ name: "clawmuse-daemon", private: true, version }, null, 2)}\n`,
    );

    const installArgs = [
      "install",
      "--omit=dev",
      "--no-audit",
      "--no-fund",
      "--no-package-lock",
      ...tarballs,
    ];
    if (values.registry) {
      installArgs.push("--registry", values.registry);
    }
    run("npm", installArgs, { cwd: appDir });

    const workerEntry = path.join(
      appDir,
      "node_modules",
      "@getpaseo",
      "server",
      "dist",
      "server",
      "server",
      "daemon-worker.js",
    );
    if (!existsSync(workerEntry)) {
      throw new Error(`Missing expected daemon worker entry: ${workerEntry}`);
    }

    const releaseDir = path.join(outDir, "releases", version);
    mkdirSync(releaseDir, { recursive: true });
    const archiveName = `clawmuse-daemon-${version}-${targetKey}.tar.gz`;
    const archivePath = path.join(releaseDir, archiveName);
    const tarCmd = process.platform === "win32" ? "tar.exe" : "tar";
    run(tarCmd, ["-czf", archivePath, "-C", appDir, "node_modules"]);

    const targetEntry = {
      url: `releases/${version}/${archiveName}`,
      sha256: sha256File(archivePath),
      size: statSync(archivePath).size,
      nodeMajor,
    };

    const channels =
      values["also-latest"] && channel !== "latest" ? [channel, "latest"] : [channel];
    writeChannelManifests({ outDir, channels, version, commit, targetKey, targetEntry });

    console.log(
      JSON.stringify(
        {
          version,
          commit,
          targetKey,
          nodeMajor,
          archivePath,
          sha256: targetEntry.sha256,
          size: targetEntry.size,
          channels,
        },
        null,
        2,
      ),
    );
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
}

main();
