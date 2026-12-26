import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { relative as relativePath } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { load } from "js-yaml";
import { runInNewContext } from "node:vm";
import {
  resolveMacSigning,
  isMacCodePath,
  verifyMacDistribution,
} from "../packages/desktop/scripts/mac-signing.mjs";

import { PUBLISH_WORKSPACES } from "./publish-release-packages.mjs";

const repoRoot = new URL("../", import.meta.url);
const ciWorkflowPath = new URL(".github/workflows/ci.yml", repoRoot);
const dockerWorkflowPath = new URL(".github/workflows/docker.yml", repoRoot);
const dockerfilePath = new URL("docker/base/Dockerfile", repoRoot);
const nixWorkflowPath = new URL(".github/workflows/nix.yml", repoRoot);
const desktopPackagesWorkflowPath = new URL(".github/workflows/desktop-packages.yml", repoRoot);
const filtersPath = new URL(".github/ci-paths.yml", repoRoot);
const serverTsconfigPath = new URL("packages/server/tsconfig.server.json", repoRoot);
const desktopPackagePath = new URL("packages/desktop/package.json", repoRoot);

function usesCnbVscode(pipeline) {
  return pipeline.services?.some((service) => service === "vscode" || service.name === "vscode");
}

function loadWorkflowYaml(relativeWorkflowPath) {
  return load(readFileSync(new URL(relativeWorkflowPath, repoRoot), "utf8"));
}

test("CNB never skips checks or packages through duplicate VSCode pipelines", () => {
  const config = load(readFileSync(new URL(".cnb.yml", repoRoot), "utf8"));
  for (const [ref, events] of Object.entries(config)) {
    for (const [event, pipelines] of Object.entries(events)) {
      assert.ok(
        pipelines.filter(usesCnbVscode).length <= 1,
        `${ref}/${event}: CNB permits only one VSCode pipeline per build`,
      );
    }
  }
});

test("CNB only attaches the VSCode service to events that permit it", () => {
  const config = load(readFileSync(new URL(".cnb.yml", repoRoot), "utf8"));
  const permitted = new Set(["push", "branch.create", "vscode", "web_trigger", "api_trigger"]);
  for (const [ref, events] of Object.entries(config)) {
    for (const [event, pipelines] of Object.entries(events)) {
      if (!pipelines.some(usesCnbVscode)) continue;
      assert.ok(
        permitted.has(event) ||
          event.startsWith("api_trigger_") ||
          event.startsWith("web_trigger_"),
        `${ref}/${event}: CNB rejects the VSCode service for this event before any stage runs`,
      );
    }
  }
});

const gatedCiJobs = new Map([
  ["quality", { name: "quality", contracts: ["format", "quality", "relay", "sdk", "nix_hash"] }],
  ["sdk-tests-windows", { name: "sdk-tests (self-hosted Windows)", contract: "sdk" }],
  ["typecheck", { name: "typecheck", contract: "quality" }],
  ["website-tests", { name: "website-tests", contract: "website" }],
  ["server-tests-ubuntu", { name: "server-tests (ubuntu-latest)", contracts: ["server", "hub"] }],
  [
    "server-tests-macos",
    { name: "server-tests (self-hosted macOS, file observation)", contract: "server" },
  ],
  ["desktop-tests-ubuntu", { name: "desktop-tests (ubuntu-latest)", contract: "desktop" }],
  ["app-tests", { name: "app-tests", contract: "app" }],
  ["web-bundle", { name: "web-bundle", contract: "browser" }],
  ["playwright-1", { name: "playwright (shard 1/8)", contract: "browser" }],
  ["playwright-2", { name: "playwright (shard 2/8)", contract: "browser" }],
  ["playwright-3", { name: "playwright (shard 3/8)", contract: "browser" }],
  ["playwright-4", { name: "playwright (shard 4/8)", contract: "browser" }],
  ["playwright-5", { name: "playwright (shard 5/8)", contract: "browser" }],
  ["playwright-6", { name: "playwright (shard 6/8)", contract: "browser" }],
  ["playwright-7", { name: "playwright (shard 7/8)", contract: "browser" }],
  ["playwright-8", { name: "playwright (shard 8/8)", contract: "browser" }],
  ["cli-tests-1", { name: "cli-tests (shard 1/3)", contract: "cli" }],
  ["cli-tests-2", { name: "cli-tests (shard 2/3)", contract: "cli" }],
  ["cli-tests-3", { name: "cli-tests (shard 3/3)", contract: "cli" }],
]);

function jobBlocks(source) {
  const jobs = new Map();
  let currentJob;

  for (const line of (source.split("\njobs:\n")[1] ?? source).split("\n")) {
    const jobMatch = /^  ([a-z0-9_-]+):\s*$/.exec(line);
    if (jobMatch) {
      currentJob = jobMatch[1];
      jobs.set(currentJob, []);
      continue;
    }
    if (currentJob) jobs.get(currentJob).push(line);
  }
  return jobs;
}

function loadFilters(path) {
  const filters = {};
  let currentFilter;

  for (const line of readFileSync(path, "utf8").split("\n")) {
    const filterMatch = /^([a-z_]+):\s*$/.exec(line);
    if (filterMatch) {
      currentFilter = filterMatch[1];
      filters[currentFilter] = [];
      continue;
    }
    const patternMatch = /^  - "([^"]+)"\s*$/.exec(line);
    if (currentFilter && patternMatch) filters[currentFilter].push(patternMatch[1]);
  }
  return filters;
}

function filesUnder(relativeDirectory, predicate) {
  const directory = new URL(`${relativeDirectory}/`, repoRoot);
  return readdirSync(directory, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) =>
      [relativeDirectory, relativePath(fileURLToPath(directory), entry.parentPath), entry.name]
        .filter(Boolean)
        .join("/")
        .replaceAll("\\", "/"),
    )
    .filter(predicate)
    .sort();
}

// Evaluates a workflow's own cancel-in-progress expression for a given trigger.
function cancelsInProgress(workflowPath, { ref, event = "push", inputs = {} }) {
  const source = readFileSync(workflowPath, "utf8");
  const expression = /^concurrency:\n  group: .+\n  cancel-in-progress: \$\{\{ (.+) \}\}$/m.exec(
    source,
  );
  assert.ok(expression, `${workflowPath.pathname} decides cancellation per run`);
  return runInNewContext(expression[1], {
    github: { ref, event_name: event },
    inputs,
    startsWith: (value, prefix) => value.startsWith(prefix),
  });
}

test("gated checks are statically named jobs with real job-level gating", () => {
  const workflowSource = readFileSync(ciWorkflowPath, "utf8");
  const jobs = jobBlocks(workflowSource);
  const trigger = workflowSource.split("jobs:", 1)[0];

  assert.match(trigger, /^\s+merge_group:\s*$/m);
  assert.match(trigger, /^  workflow_dispatch:\s*$/m);
  assert.doesNotMatch(trigger, /^  push:/m);
  assert.doesNotMatch(workflowSource, /strategy:\s*\n\s+matrix:/);
  assert.doesNotMatch(workflowSource, /RUN_TESTS|Skip unaffected|No .* changes detected/);

  for (const [jobId, expected] of gatedCiJobs) {
    const job = jobs.get(jobId)?.join("\n");
    assert.ok(job, `missing static job ${jobId}`);
    assert.match(job, new RegExp(`^    name: ${expected.name.replace(/[()]/g, "\\$&")}$`, "m"));
    assert.match(job, /needs\.changes\.outputs\.full != 'false'/);
    for (const contract of expected.contracts ?? [expected.contract]) {
      assert.match(job, new RegExp(`needs\\.changes\\.outputs\\.${contract} != 'false'`));
    }
  }
});

test("CI injects OpenRouter as its only provider inference secret", () => {
  const source = readFileSync(ciWorkflowPath, "utf8");
  const providerSecrets = new Set(
    [...source.matchAll(/secrets\.([A-Z0-9_]+)/g)]
      .map((match) => match[1])
      .filter((name) => /ANTHROPIC|CLAUDE|OPENAI|OPENROUTER|CODEX|GEMINI/.test(name)),
  );
  assert.deepEqual([...providerSecrets], ["OPENROUTER_API_KEY"]);
});

test("pull-request checks run for every base branch, including stacked PRs", () => {
  for (const workflowPath of [ciWorkflowPath, desktopPackagesWorkflowPath]) {
    const trigger = readFileSync(workflowPath, "utf8").split("jobs:", 1)[0];
    const pullRequest = trigger.match(/^  pull_request:\n((?:    .*\n)*)/m);
    assert.ok(pullRequest, `${workflowPath.pathname} runs on pull requests`);
    assert.doesNotMatch(pullRequest[1], /branches/);
  }
});

test("superseded CI and packaging runs cancel everywhere except main", () => {
  assert.match(
    readFileSync(ciWorkflowPath, "utf8"),
    /^concurrency:\n  group: ci-\$\{\{ github\.workflow \}\}-\$\{\{ github\.ref \}\}$/m,
    "CI groups runs by ref",
  );
  for (const workflowPath of [ciWorkflowPath, dockerWorkflowPath, desktopPackagesWorkflowPath]) {
    const cancels = (ref) => cancelsInProgress(workflowPath, { ref });
    // A run cancelled mid-flight leaves CANCELLED checks, which paint the main commit red.
    assert.equal(cancels("refs/heads/main"), false, workflowPath.pathname);
    assert.equal(cancels("refs/pull/1/merge"), true, workflowPath.pathname);
    assert.equal(cancels("refs/heads/release/1.0"), true, workflowPath.pathname);
  }
  for (const workflowPath of [ciWorkflowPath, dockerWorkflowPath, nixWorkflowPath]) {
    const source = readFileSync(workflowPath, "utf8");
    assert.doesNotMatch(
      source,
      /\$\{\{\s*always\(\)/,
      "always() keeps jobs alive after concurrency cancellation; use !cancelled() for fail-open gating",
    );
  }
});

test("published npm packages declare and ship the repository license", () => {
  const rootManifest = JSON.parse(readFileSync(new URL("package.json", repoRoot), "utf8"));
  assert.match(rootManifest.scripts["release:publish"], /scripts\/publish-release-packages\.mjs/);
  assert.match(rootManifest.scripts["release:ship"], /^npm run release:push$/);
  assert.match(rootManifest.scripts["release:ship:beta"], /^npm run release:push$/);
  const workspaceArgs = PUBLISH_WORKSPACES.map((workspace) => `--workspace=${workspace}`);
  const packed = JSON.parse(
    execFileSync("npm", ["pack", "--dry-run", "--ignore-scripts", "--json", ...workspaceArgs], {
      cwd: repoRoot,
      encoding: "utf8",
    }),
  );
  const manifests = new Map(
    rootManifest.workspaces.map((workspace) => {
      const directory = new URL(`${workspace}/`, repoRoot);
      const manifest = JSON.parse(readFileSync(new URL("package.json", directory), "utf8"));
      return [manifest.name, { directory, manifest }];
    }),
  );
  const licenses = packed.map(({ name, files }) => ({
    name,
    license: manifests.get(name).manifest.license,
    files: files.filter((file) => file.path === "LICENSE").map((file) => file.path),
  }));
  assert.deepEqual(
    licenses,
    PUBLISH_WORKSPACES.map((workspace) => ({
      name: workspace,
      license: "Apache-2.0",
      files: ["LICENSE"],
    })),
  );
  const repositoryLicense = readFileSync(new URL("LICENSE", repoRoot), "utf8");
  for (const { name } of packed) {
    const { directory } = manifests.get(name);
    assert.equal(readFileSync(new URL("LICENSE", directory), "utf8"), repositoryLicense, name);
  }
});

test("focused contracts stay inside existing required checks", () => {
  const jobs = jobBlocks(readFileSync(ciWorkflowPath, "utf8"));
  const changes = jobs.get("changes")?.join("\n") ?? "";
  const server = jobs.get("server-tests-ubuntu")?.join("\n") ?? "";
  const desktop = jobs.get("desktop-tests-ubuntu")?.join("\n") ?? "";

  assert.match(changes, /scripts\/daemon-launch-contract\.test\.mjs/);
  assert.doesNotMatch(changes, /Install dependencies|npm run build/);

  assert.match(server, /test:hub-cli-contract/);
  assert.match(server, /npm run test --workspace=@getpaseo\/server/);
  assert.ok(!jobs.has("hub-cli-contract"));

  assert.match(desktop, /PASEO_WEB_PLATFORM=electron npx expo export --platform web/);
  assert.match(desktop, /E2E_WEB_DIST_DIR: packages\/app\/dist/);
  assert.match(desktop, /test:e2e:renderer/);
  assert.match(desktop, /test:e2e:browser-tabs/);
  assert.match(desktop, /npm run test --workspace=@getpaseo\/desktop/);
  assert.ok(!jobs.has("desktop-browser-bridge"));
  assert.ok(!jobs.has("playwright-desktop"));
});

test("ordinary CI keeps app tests without prebuilding Android modules", () => {
  const source = readFileSync(ciWorkflowPath, "utf8");
  const app = jobBlocks(source).get("app-tests").join("\n");
  assert.match(app, /npm run build:app-deps/);
  assert.match(app, /npm run test --workspace=@getpaseo\/app/);
  assert.doesNotMatch(source, /test:android|expo prebuild|gradlew|actions\/setup-java/);
});

test("server builds exclude test utilities at every domain depth", () => {
  const tsconfig = JSON.parse(readFileSync(serverTsconfigPath, "utf8"));
  assert.ok(tsconfig.exclude.includes("src/server/**/test-utils/**"));
  assert.ok(!tsconfig.exclude.includes("src/server/test-utils/**"));
});

test("PR routing declares stable behavior ownership", () => {
  const filters = loadFilters(filtersPath);
  assert.deepEqual(filters, {
    routing: [".github/ci-paths.yml"],
    workspace: [
      ".mise.toml",
      ".tool-versions",
      "package.json",
      "package-lock.json",
      "patches/**",
      "scripts/**",
      "tsconfig.json",
      "tsconfig.base.json",
      "vitest.config.ts",
    ],
    ci: [".github/actions/**", ".github/workflows/ci.yml"],
    format: [
      ".agents/**/*.{cjs,css,html,js,json,jsonc,jsx,md,mjs,ts,tsx,yaml,yml}",
      ".github/**/*.{cjs,css,html,js,json,jsonc,jsx,md,mjs,ts,tsx,yaml,yml}",
      "**/*.{cjs,css,html,js,json,jsonc,jsx,md,mjs,ts,tsx,yaml,yml}",
      "packages/expo-two-way-audio/**",
    ],
    quality: ["**/*.{cjs,js,json,jsx,mjs,ts,tsx}", "packages/expo-two-way-audio/**"],
    hub: ["packages/cli/src/commands/hub/**", "packages/server/src/server/hub/**"],
    server: ["plugins/**", "packages/server/**", "packages/app/e2e/support/fixtures/recording.*"],
    desktop: [
      "packages/desktop/**",
      "packages/app/src/desktop/**",
      "packages/app/src/**/*.electron.{ts,tsx}",
      "packages/server/src/server/browser-tools/**",
      "packages/app/e2e/support/**",
      "packages/app/*config.{cjs,js,ts}",
      "packages/app/package.json",
    ],
    app: [
      "packages/app/**",
      "packages/expo-two-way-audio/**",
      "packages/react-native-enriched-markdown/**",
    ],
    sdk: [
      "packages/plugin/**",
      "plugin-examples/**",
      "public-docs/plugins/**",
      "skills/paseo-plugin/**",
      "packages/client/**",
      "packages/highlight/**",
      "packages/protocol/**",
      "packages/workflows/**",
    ],
    nix_hash: [
      "package-lock.json",
      "nix/**",
      "flake.lock",
      "scripts/fix-lockfile.mjs",
      "scripts/update-nix.sh",
    ],
    browser: [
      "packages/server/src/server/agent/provider-snapshot-manager.ts",
      "packages/server/src/server/session/provider/provider-catalog-session.ts",
      "packages/client/src/compat/normalize-provider-models.ts",
      "packages/protocol/src/client-capabilities.ts",
      "packages/server/src/server/agent/provider-registry.ts",
      "packages/server/src/server/agent/agent-sdk-types.ts",
      "packages/server/src/server/agent/providers/codex-app-server-agent.ts",
      "packages/server/src/server/agent/providers/claude/agent.ts",
      "packages/server/src/server/agent/plugin-provider.ts",
      "packages/server/src/server/plugins/{index,managed-source,plugin-process,plugin-process-protocol,runtime}.ts",
      "packages/server/src/executable-resolution/**",
      "packages/plugin/src/server/provider.ts",
      "packages/app/src/!(desktop)/**",
      "packages/app/e2e/browser/**",
      "packages/app/e2e/support/**",
      "packages/app/assets/**",
      "packages/app/public/**",
      "packages/app/index.ts",
      "packages/app/*config.{cjs,js,ts}",
      "packages/app/package.json",
      "packages/react-native-enriched-markdown/**",
    ],
    relay: ["packages/relay/**"],
    website: [
      "packages/website/**",
      "packages/protocol/**",
      "public-docs/**",
      "CHANGELOG.md",
      "CHANGELOG.zh-CN.md",
      "README*.md",
      "assets/brand/**",
      "packages/app/assets/images/editor-apps/finder.png",
    ],
    cli: ["packages/cli/**", "packages/server/**", "packages/plugin/**", "plugins/**"],
  });
});

test("cross-package invariants live in the suite that owns them", () => {
  const cliTests = filesUnder("packages/cli", (path) => path.endsWith(".test.ts"));
  assert.ok(cliTests.length > 0);
  for (const path of cliTests) {
    assert.doesNotMatch(
      readFileSync(new URL(path, repoRoot), "utf8"),
      /server\/src\/server\/test-utils/,
      path,
    );
  }

  const protocolWireCompatibility = new URL(
    "packages/protocol/src/messages.wire-compat.test.ts",
    repoRoot,
  );
  assert.match(readFileSync(protocolWireCompatibility, "utf8"), /wire schema compatibility/);
});

test("browser and desktop tests have exclusive, directory-owned suites", () => {
  const filters = loadFilters(filtersPath);
  const browserSpecs = filesUnder("packages/app/e2e", (path) => path.endsWith(".spec.ts"));
  const desktopSpecs = filesUnder("packages/desktop/e2e", (path) => path.endsWith(".spec.ts"));

  assert.ok(browserSpecs.length > 0);
  assert.ok(desktopSpecs.length > 0);
  assert.ok(browserSpecs.every((path) => path.startsWith("packages/app/e2e/browser/")));
  assert.ok(desktopSpecs.every((path) => path.startsWith("packages/desktop/e2e/")));

  const desktopPackage = JSON.parse(readFileSync(desktopPackagePath, "utf8"));
  assert.match(desktopPackage.scripts.test, /--exclude ["']e2e\/\*\*["']/);

  for (const path of browserSpecs) {
    assert.doesNotMatch(
      readFileSync(new URL(path, repoRoot), "utf8"),
      /paseoDesktop|injectDesktopBridge/,
    );
  }
  for (const path of desktopSpecs) {
    assert.ok(path.startsWith("packages/desktop/e2e/"));
  }

  const routingSource = readFileSync(filtersPath, "utf8");
  assert.doesNotMatch(routingSource, /desktop_bridge|playwright_desktop|browser-\*|browser-\*\//);
  assert.deepEqual(filters.desktop, [
    "packages/desktop/**",
    "packages/app/src/desktop/**",
    "packages/app/src/**/*.electron.{ts,tsx}",
    "packages/server/src/server/browser-tools/**",
    "packages/app/e2e/support/**",
    "packages/app/*config.{cjs,js,ts}",
    "packages/app/package.json",
  ]);
  assert.deepEqual(filters.browser, [
    "packages/server/src/server/agent/provider-snapshot-manager.ts",
    "packages/server/src/server/session/provider/provider-catalog-session.ts",
    "packages/client/src/compat/normalize-provider-models.ts",
    "packages/protocol/src/client-capabilities.ts",
    "packages/server/src/server/agent/provider-registry.ts",
    "packages/server/src/server/agent/agent-sdk-types.ts",
    "packages/server/src/server/agent/providers/codex-app-server-agent.ts",
    "packages/server/src/server/agent/providers/claude/agent.ts",
    "packages/server/src/server/agent/plugin-provider.ts",
    "packages/server/src/server/plugins/{index,managed-source,plugin-process,plugin-process-protocol,runtime}.ts",
    "packages/server/src/executable-resolution/**",
    "packages/plugin/src/server/provider.ts",
    "packages/app/src/!(desktop)/**",
    "packages/app/e2e/browser/**",
    "packages/app/e2e/support/**",
    "packages/app/assets/**",
    "packages/app/public/**",
    "packages/app/index.ts",
    "packages/app/*config.{cjs,js,ts}",
    "packages/app/package.json",
    "packages/react-native-enriched-markdown/**",
  ]);
});

test("Docker image installs the daemon closure traced from the lockfile tree", () => {
  const dockerfile = readFileSync(dockerfilePath, "utf8").replace(/\\\n/g, " ");
  const stages = dockerfile.split(/^FROM /m).slice(1);
  const finalStage = stages.at(-1);

  assert.doesNotMatch(dockerfile, /npm install\b/, "no install resolves dependencies afresh");
  assert.doesNotMatch(dockerfile, /npm pack\b|paseo-packs/, "no workspace tarballs");
  assert.match(dockerfile, /^RUN .*\bnpm ci\b/m, "dependencies come from package-lock.json");
  assert.match(
    dockerfile,
    /scripts\/trace-daemon\.mjs/,
    "the closure is traced like the Nix package",
  );
  const closureStage = stages.find((stage) => /\bAS closure\b/.test(stage.split("\n", 1)[0]));
  assert.ok(closureStage, "a closure stage assembles the runtime tree");
  assert.doesNotMatch(
    closureStage.split("\n", 1)[0],
    /--platform=\$BUILDPLATFORM/,
    "native packages resolve for the target architecture",
  );
  assert.doesNotMatch(finalStage, /\bnpm\b/, "the final stage never talks to the npm registry");
  assert.match(finalStage, /COPY --from=\S+ \/opt\/paseo \/opt\/paseo/);
  assert.match(finalStage, /\/usr\/local\/bin\/paseo\b/, "paseo is on PATH");
});

test("Docker checks build every published platform on a native runner without publishing", () => {
  const source = readFileSync(dockerWorkflowPath, "utf8");
  const jobs = jobBlocks(source);
  const build = jobs.get("build").join("\n");
  const publish = jobs.get("publish").join("\n");
  const platforms = /^  PLATFORMS: (.+)$/m.exec(source)[1].split(",");
  const targets = [...build.matchAll(/- platform: (\S+)\s+runner: (\S+)/g)];
  assert.deepEqual(
    targets.map(([, platform]) => platform),
    platforms,
  );
  for (const [, platform, runner] of targets) {
    assert.equal(runner.endsWith("-arm"), platform === "linux/arm64");
  }
  assert.match(build, /runs-on: \$\{\{ matrix.runner \}\}/);
  assert.match(build, /platforms: \$\{\{ matrix.platform \}\}/);
  assert.match(build, /fail-fast: false/);
  assert.match(build, /push: false/);
  assert.doesNotMatch(build, /setup-qemu|packages: write|push: true/);
  assert.match(publish, /platforms: \$\{\{ env.PLATFORMS \}\}/);
  assert.match(publish, /push: true/);
});

test("packaging avoids pull-request runners and Nix stays manual", () => {
  for (const workflowPath of [dockerWorkflowPath, nixWorkflowPath]) {
    const source = readFileSync(workflowPath, "utf8");
    const trigger = source.split("jobs:", 1)[0];
    if (workflowPath === nixWorkflowPath) {
      assert.match(trigger, /^  workflow_dispatch:\s*$/m);
      assert.doesNotMatch(trigger, /^  push:/m);
    } else {
      // Docker's upstream definition is retained; the workflow is disabled in GitHub.
      assert.match(trigger, /push:\s*\n\s+branches: \[main\]/);
    }
    assert.doesNotMatch(trigger, /pull_request/);
    assert.doesNotMatch(source, /dorny\/paths-filter/);
  }
  const docker = readFileSync(dockerWorkflowPath, "utf8");
  const dockerTrigger = docker.split("jobs:", 1)[0];
  assert.match(dockerTrigger, /push:\s*\n\s+branches: \[main\]/);
  assert.doesNotMatch(dockerTrigger, /pull_request/);
  assert.doesNotMatch(docker, /dorny\/paths-filter/);
  assert.match(
    docker,
    /group: docker-\$\{\{ github\.workflow \}\}-\$\{\{ github\.event_name == 'workflow_dispatch' && inputs\.publish == 'true' && format\('publish-\{0\}', inputs\.paseo_version \|\| github\.run_id\) \|\| github\.ref \}\}/,
    "manual Docker release retries use their own concurrency group so main pushes never cancel them",
  );
  assert.equal(
    cancelsInProgress(dockerWorkflowPath, { ref: "refs/tags/v1.0.0" }),
    false,
    "tag publishes finish",
  );
  const dispatch = (publish) =>
    cancelsInProgress(dockerWorkflowPath, {
      ref: "refs/heads/release/1.0",
      event: "workflow_dispatch",
      inputs: { publish },
    });
  assert.equal(dispatch("true"), false, "manual publishes finish");
  assert.equal(dispatch("false"), true, "a newer manual check supersedes the running one");
});

test("desktop packaging smokes only pull requests that touch packaging", () => {
  const source = readFileSync(new URL(".github/workflows/desktop-packages.yml", repoRoot), "utf8");
  const trigger = source.split("jobs:", 1)[0];
  assert.doesNotMatch(trigger, /^  push:/m);
  assert.match(trigger, /pull_request:\s*\n\s+paths:/);
  assert.match(trigger, /- "packages\/desktop\/\*\*"/);
  assert.doesNotMatch(source, /dorny\/paths-filter/);
  for (const action of ["actions/checkout", "actions/setup-node", "actions/upload-artifact"]) {
    assert.match(source, new RegExp(`${action}@[0-9a-f]{40} # v\\d+\\.\\d+\\.\\d+`));
  }
});

test("stable iOS releases upload once and distribute to external testers before App Store review", () => {
  const source = readFileSync(
    new URL("packages/app/.eas/workflows/release-mobile.yml", repoRoot),
    "utf8",
  );
  const jobs = jobBlocks(source);
  const uploads = [...jobs.entries()].filter(
    ([, lines]) =>
      lines.some((line) => /^    type: (submit|testflight)$/.test(line)) &&
      lines.some((line) => line.includes("needs.build_ios.outputs.build_id")),
  );
  assert.equal(uploads.length, 1, "the iOS binary must be uploaded exactly once");
  const [distributionId, distributionLines] = uploads[0];
  const distribution = distributionLines.join("\n");
  assert.match(distribution, /^    type: testflight$/m);
  assert.match(distribution, /external_groups:\s*\n\s+- Paseo Beta/);
  assert.match(distribution, /^      submit_beta_review: true$/m);
  assert.match(distribution, /^      wait_processing_timeout_seconds: 3600$/m);

  const review = jobs.get("submit_ios_for_review").join("\n");
  assert.match(review, new RegExp(`needs: \\[build_ios, ${distributionId}\\]`));
  assert.match(review, /APP_VERSION="\$\{\{ needs\.build_ios\.outputs\.app_version \}\}"/);
  assert.match(
    review,
    /APP_BUILD_VERSION="\$\{\{ needs\.build_ios\.outputs\.app_build_version \}\}"/,
  );
  assert.match(review, /REPLACE_IN_REVIEW="false"/);
  assert.match(review, /bundle exec fastlane ios submit_review/);
});

test("iOS App Store review queue EAS workflows and Fastlane lanes stay wired and tested", () => {
  const resubmit = readFileSync(
    new URL("packages/app/.eas/workflows/resubmit-ios-review.yml", repoRoot),
    "utf8",
  );
  assert.match(
    resubmit,
    /replace_in_review:\s*\n\s+type: boolean\s*\n\s+required: false\s*\n\s+default: false/,
  );
  assert.match(resubmit, /export REPLACE_IN_REVIEW="\$\{\{ inputs\.replace_in_review \}\}"/);
  assert.match(resubmit, /bundle exec fastlane ios submit_review/);

  const status = readFileSync(
    new URL("packages/app/.eas/workflows/ios-review-status.yml", repoRoot),
    "utf8",
  );
  assert.match(status, /^  workflow_dispatch: \{\}$/m);
  assert.match(status, /bundle exec fastlane ios review_status/);

  const cancel = readFileSync(
    new URL("packages/app/.eas/workflows/cancel-ios-review.yml", repoRoot),
    "utf8",
  );
  assert.match(cancel, /expected_version:\s*\n\s+type: string\s*\n\s+required: false/);
  assert.match(cancel, /export EXPECTED_VERSION="\$\{\{ inputs\.expected_version \}\}"/);
  assert.match(cancel, /bundle exec fastlane ios cancel_review/);

  // Validate all EAS workflow YAML files with Ruby's built-in Psych YAML parser,
  // check Ruby syntax on Fastlane files, and run the Ruby unit test suite.
  for (const easWorkflowPath of [
    "packages/app/.eas/workflows/release-mobile.yml",
    "packages/app/.eas/workflows/nightly-ios.yml",
    "packages/app/.eas/workflows/resubmit-ios-review.yml",
    "packages/app/.eas/workflows/ios-review-status.yml",
    "packages/app/.eas/workflows/cancel-ios-review.yml",
  ]) {
    const parsed = loadWorkflowYaml(easWorkflowPath);
    assert.ok(
      parsed && typeof parsed === "object" && parsed.jobs && typeof parsed.jobs === "object",
      `Invalid YAML: ${easWorkflowPath}`,
    );
  }

  for (const rubyFile of [
    "packages/app/fastlane/Fastfile",
    "packages/app/fastlane/ios_review.rb",
    "packages/app/fastlane/ios_review_test.rb",
  ]) {
    const syntax = spawnSync("ruby", ["-c", rubyFile], { cwd: repoRoot, encoding: "utf8" });
    assert.equal(syntax.status, 0, syntax.stderr || syntax.stdout);
  }

  const unitTests = spawnSync("ruby", ["packages/app/fastlane/ios_review_test.rb"], {
    cwd: repoRoot,
    encoding: "utf8",
  });
  assert.equal(unitTests.status, 0, `${unitTests.stdout}\n${unitTests.stderr}`);
});

test("website tests run in their own website-gated job without blocking typecheck", () => {
  const jobs = jobBlocks(readFileSync(ciWorkflowPath, "utf8"));
  const typecheck = jobs.get("typecheck").join("\n");
  const website = jobs.get("website-tests").join("\n");

  assert.match(typecheck, /^    runs-on: ubuntu-latest$/m);
  assert.doesNotMatch(typecheck, /playwright|website-browser-debs|packages\/website/);

  assert.match(website, /^    runs-on: ubuntu-24\.04$/m);
  assert.match(website, /run: npm run build:protocol$/m);
  assert.match(website, /run: npx vitest run packages\/website\/src --bail=1$/m);
  assert.match(website, /npx playwright install --with-deps chromium webkit/);
  assert.match(website, /run: npm run test:e2e --workspace=@getpaseo\/website$/m);
  assert.match(website, /name: website-playwright-results/);
});

test("eight Playwright shards share three-worker coverage", () => {
  const source = readFileSync(ciWorkflowPath, "utf8");
  const jobs = jobBlocks(source);
  assert.equal(jobs.size, gatedCiJobs.size + 1, "only routed checks and the changes job exist");
  const webBundle = jobs.get("web-bundle")?.join("\n") ?? "";
  assert.match(webBundle, /^    needs: changes$/m);
  assert.match(
    webBundle,
    /cd packages\/app && PASEO_WEB_PROFILING=1 npx expo export --platform web/,
  );
  assert.match(webBundle, /name: e2e-build-outputs/);
  for (let shard = 1; shard <= 8; shard++) {
    const job = jobs.get(`playwright-${shard}`).join("\n");
    assert.match(job, /^    needs: \[changes, web-bundle\]$/m);
    assert.doesNotMatch(
      job,
      /needs\.web-bundle\.result == 'success'/,
      "required Playwright checks must fail rather than skip when web-bundle fails",
    );
    assert.match(job, new RegExp(`PLAYWRIGHT_SHARD: "${shard}/8"`));
    assert.match(job, new RegExp(`PLAYWRIGHT_ARTIFACT: "${shard}"`));
    assert.match(
      job,
      shard === 1 ? /steps: &playwright_test_steps/ : /steps: \*playwright_test_steps/,
    );
  }
  const shared = jobs.get("playwright-1").join("\n");
  assert.match(shared, /if: \$\{\{ needs\.web-bundle\.result != 'success' \}\}/);
  assert.match(shared, /E2E_WORKERS: "3"/);
  assert.match(shared, /E2E_WEB_DIST_DIR: packages\/app\/dist/);
  const weights = /PWTEST_SHARD_WEIGHTS: "([\d:]+)"/.exec(shared)[1].split(":").map(Number);
  assert.equal(weights.length, 8);
  assert.ok(weights.every((weight) => weight > 0));
  assert.match(shared, /npm run test:e2e --workspace=@getpaseo\/app -- --shard=/);

  // No fan-in result job: a gate needs its own runner and under contention it
  // queued 8m08s behind the last shard. Required checks name the shards directly.
  assert.equal(jobs.has("playwright"), false);
});

test("quality preserves commands and routes each domain independently after failures", () => {
  const jobs = jobBlocks(readFileSync(ciWorkflowPath, "utf8"));
  const quality = jobs.get("quality").join("\n");
  assert.doesNotMatch(quality, /^\s+continue-on-error:/m);
  const commands = {
    format: ["npm run format:check"],
    quality: [
      "npm exec --no -- lockfile-lint --path package-lock.json --type npm --allowed-hosts npm --allowed-urls https://github.com/getpaseo/zod-aot/releases/download/v0.21.9-paseo.1/zod-aot-0.21.9-paseo.1.tgz --validate-https --validate-integrity",
      "npm run lint",
      "node --test scripts/oxlint/paseo-plugin.test.mjs",
    ],
    relay: ["npm run build:relay", "npm run test --workspace=@getpaseo/relay"],
    sdk: [
      "npm run build:relay && npm run build:client",
      "npm run build:plugin",
      "npm run test --workspace=@getpaseo/plugin",
      "npm run test --workspace=@getpaseo/protocol",
      "npm run test --workspace=@getpaseo/client",
      "npm run test --workspace=@getpaseo/highlight",
      "npm run build:workflows",
      "npm run test --workspace=@getpaseo/workflows",
      "npm run typecheck:examples --workspace=@getpaseo/client",
    ],
    nix_hash: ["./scripts/update-nix.sh --check"],
  };
  const checks = [...quality.matchAll(/        if: \$\{\{ (.+) \}\}\n        run: (.+)/g)];
  assert.deepEqual(
    checks.map(([, , command]) => command),
    Object.values(commands).flat(),
  );
  const domains = Object.keys(commands);
  function accepts(expression, outputs, { cancelled = false, installed = true } = {}) {
    // Prior checks have failed: success() is false. Explicit !cancelled() must
    // override Actions' default success condition so later domains still run.
    assert.match(expression, /!cancelled\(\)/);
    return runInNewContext(expression, {
      needs: { changes: { outputs } },
      steps: { install: { outcome: installed ? "success" : "failure" } },
      cancelled: () => cancelled,
      success: () => false,
    });
  }
  const disabled = { full: "false", ...Object.fromEntries(domains.map((key) => [key, "false"])) };
  const jobCondition = /    if: \$\{\{ (.+) \}\}/.exec(quality)[1];
  assert.equal(accepts(jobCondition, disabled), false);
  for (const selected of domains) {
    const outputs = { ...disabled, [selected]: "true" };
    assert.equal(accepts(jobCondition, outputs), true);
    for (const [, expression, command] of checks) {
      assert.equal(accepts(expression, outputs), commands[selected].includes(command), command);
    }
  }
  for (const [, expression] of checks) {
    assert.equal(accepts(expression, { ...disabled, full: "true" }), true);
    assert.equal(accepts(expression, {}), true, "missing routing outputs fail open");
    assert.equal(accepts(expression, {}, { cancelled: true }), false);
    assert.equal(accepts(expression, {}, { installed: false }), false);
  }
  assert.equal(accepts(jobCondition, {}, { cancelled: true }), false);
});

test("iOS cloud builds require explicit selection and budget confirmation", () => {
  const workflow = load(
    readFileSync(new URL(".github/workflows/ios-testflight.yml", repoRoot), "utf8"),
  );
  assert.deepEqual(Object.keys(workflow.on), ["workflow_dispatch"]);
  const inputs = workflow.on.workflow_dispatch.inputs;
  assert.equal(
    workflow.jobs.testflight.steps.find((step) => step.uses?.startsWith("actions/checkout@"))?.with
      ?.ref,
    "${{ github.ref_name }}",
    "manual builds must use the requested release ref, not a pinned historical inspection build",
  );
  assert.equal(inputs.build_host.default, "self-hosted");
  assert.equal(inputs.cloud_mode.default, "simulator");
  assert.equal(inputs.free_budget_confirmed.default, false);
  assert.equal(workflow.jobs.cloud["runs-on"], "macos-26");
  assert.equal(workflow.jobs.cloud["timeout-minutes"], 45);
  for (const build_host of [undefined, "self-hosted", "github"]) {
    for (const free_budget_confirmed of [undefined, false, true]) {
      const context = { inputs: { build_host, free_budget_confirmed } };
      const evaluate = (condition) =>
        Boolean(runInNewContext(condition.slice(3, -2).trim(), context));
      assert.equal(
        evaluate(workflow.jobs.cloud.if),
        build_host === "github" && free_budget_confirmed === true,
      );
      assert.equal(evaluate(workflow.jobs.testflight.if), build_host !== "github");
    }
  }
  const upload = workflow.jobs.cloud.steps.find((step) =>
    step.run?.includes("release-ios-local.sh"),
  );
  for (const cloud_mode of ["simulator", "testflight"]) {
    for (const preflight_only of [false, true]) {
      assert.equal(
        runInNewContext(upload.if.slice(3, -2).trim(), {
          inputs: { cloud_mode, preflight_only },
        }),
        cloud_mode === "testflight" && !preflight_only,
      );
    }
  }
});

test("CI avoids hosted Windows and macOS runners", () => {
  for (const workflowPath of [
    ciWorkflowPath,
    new URL(".github/workflows/desktop-packages.yml", repoRoot),
  ]) {
    const jobs = jobBlocks(readFileSync(workflowPath, "utf8"));
    for (const [jobId, lines] of jobs) {
      const runner = lines.find((line) => line.startsWith("    runs-on:"));
      assert.ok(runner, `${jobId} declares its runner`);
      assert.doesNotMatch(runner, /(?:windows|macos)-/i);
    }
  }
  const jobs = jobBlocks(readFileSync(ciWorkflowPath, "utf8"));
  for (const jobId of [
    "server-tests-windows",
    "server-integration-windows",
    "desktop-tests-windows",
  ]) {
    assert.equal(jobs.has(jobId), false);
  }
  const macos = jobs.get("server-tests-macos").join("\n");
  assert.match(macos, /^    runs-on: \[self-hosted, macOS, ARM64, clawmuse-mac\]$/m);
  assert.match(macos, /src\/server\/file-observer/);
  assert.match(macos, /workspace-git-service\.observation\.integration\.test\.ts/);
});

test("Ubuntu server checks preserve unit, integration and Hub routing", () => {
  const source = readFileSync(ciWorkflowPath, "utf8");
  const jobs = jobBlocks(source);
  const ubuntu = jobs.get("server-tests-ubuntu").join("\n");
  assert.match(ubuntu, /run: npm run test --workspace=@getpaseo\/server/);
  assert.match(ubuntu, /^    needs: changes$/m);
  assert.match(ubuntu, /^    runs-on: ubuntu-latest$/m);
  assert.doesNotMatch(ubuntu, /continue-on-error|maxWorkers|--exclude/);
  for (const step of [
    "server_capacity",
    "server_checkout",
    "server_node",
    "server_fetch",
    "server_install",
    "server_agent_clis",
    "server_build",
  ]) {
    assert.match(ubuntu, new RegExp(`&${step}\\b`));
  }
  assert.match(ubuntu, /env: &server_test_env/);
  assert.match(ubuntu, /run: npm run test --workspace=@getpaseo\/builtin-plugins/);
  assert.match(ubuntu, /run: npm run test:hub-cli-contract --workspace=@getpaseo\/server/);

  const scripts = JSON.parse(
    readFileSync(new URL("packages/server/package.json", repoRoot), "utf8"),
  ).scripts;
  assert.equal(scripts.test, "npm run test:unit && npm run test:integration");
  assert.equal(scripts["test:unit"], 'vitest run --fileParallelism --exclude "**/*.e2e.test.ts"');
  const invocations = scripts["test:integration"].split(" && ");
  // Each vitest start costs about half a minute on Windows, so the
  // name-filtered files share one invocation and one combined filter.
  assert.equal(invocations.length, 2);
  assert.ok(invocations.every((command) => command.startsWith("vitest run --fileParallelism ")));
  assert.doesNotMatch(invocations[0], / -t /);
  assert.equal(
    invocations[1],
    'vitest run --fileParallelism src/server/agent/providers/omp/history.e2e.test.ts src/server/daemon-e2e/git-operations.e2e.test.ts src/server/session.create-agent-worktree-autoarchive.e2e.test.ts src/server/agent/providers/opencode-bridge.local.e2e.test.ts src/server/daemon-e2e/relay-transport.e2e.test.ts src/server/agent/agent-mcp.e2e.test.ts src/server/plugins/agent-tools.e2e.test.ts -t "agent MCP protocol negotiation|merges into|creates a worktree and auto-archives both|versioned runtime|oversized attachments|connected hosts|password-protected daemon refuses|replays selected OMP history|changes the launch wrap|negotiates protected endpoint security"',
  );
  const serverConfig = readFileSync(new URL("packages/server/vitest.config.ts", repoRoot), "utf8");
  assert.doesNotMatch(serverConfig, /maxWorkers:\s*1\b/);

  function condition(job) {
    return /    if: \$\{\{ (.+) \}\}/.exec(job)[1];
  }
  function selected(expression, outputs, cancelled = false) {
    return runInNewContext(expression, {
      needs: { changes: { outputs } },
      cancelled: () => cancelled,
    });
  }
  const serverCondition = condition(ubuntu);
  const serverStep = /      - name: Run server tests\n        if: \$\{\{ (.+) \}\}/.exec(ubuntu)[1];
  const hubStep =
    /      - &server_hub_contract\n        name: Run Hub CLI\/daemon contract\n        if: \$\{\{ (.+) \}\}/.exec(
      ubuntu,
    )[1];
  const pluginStep =
    /      - &server_plugin_tests\n        name: Run built-in plugin tests\n        if: \$\{\{ (.+) \}\}/.exec(
      ubuntu,
    )[1];
  for (const [outputs, serverJob, serverTests, hub] of [
    [{ full: "true", server: "false", hub: "false" }, true, true, false],
    [{ full: "false", server: "true", hub: "false" }, true, true, false],
    [{ full: "false", server: "false", hub: "true" }, true, false, true],
    [{ full: "false", server: "false", hub: "false" }, false, false, false],
    [{}, true, true, false],
  ]) {
    assert.equal(selected(serverCondition, outputs), serverJob);
    assert.equal(selected(serverStep, outputs), serverTests);
    assert.equal(selected(pluginStep, outputs), serverTests);
    assert.equal(selected(hubStep, outputs), hub);
    assert.equal(selected(serverCondition, outputs, true), false);
  }
});

test("platform desktop beta refs build only their selected platform", () => {
  const mac = load(
    readFileSync(new URL(".github/workflows/mac-desktop-release.yml", repoRoot), "utf8"),
  );
  assert.ok(mac.on.push.tags.includes("desktop-macos-v*"));
  assert.ok(!mac.on.push.tags.includes("desktop-linux-v*"));
  assert.ok(!mac.on.push.tags.includes("desktop-windows-v*"));
  assert.deepEqual(mac.jobs.build["runs-on"], ["self-hosted", "macOS", "ARM64", "clawmuse-ios"]);
  const cnb = load(readFileSync(new URL(".cnb.yml", repoRoot), "utf8"));
  for (const platform of ["linux", "windows"]) {
    const pipelines = cnb[`release-build/desktop-${platform}-v*`].push;
    assert.equal(pipelines.length, 1);
    const scripts = new Set(pipelines[0].stages.map((stage) => stage.script));
    assert.ok(scripts.has(`bash scripts/cnb/desktop-release.sh ${platform}`));
    const other = platform === "linux" ? "windows" : "linux";
    assert.ok(!scripts.has(`bash scripts/cnb/desktop-release.sh ${other}`));
  }
  assert.ok(!Object.hasOwn(cnb, "release-build/desktop-macos-v*"));
});

test("Mac platform releases stamp the desktop and bundled daemon with the same version", () => {
  const workflow = load(
    readFileSync(new URL(".github/workflows/mac-desktop-release.yml", repoRoot), "utf8"),
  );
  const step = workflow.jobs.build.steps.find((entry) =>
    entry.run?.includes("pkg.version = process.env.DESKTOP_VERSION"),
  );
  assert.ok(step);
  const root = mkdtempSync(join(tmpdir(), "mac-release-version-"));
  try {
    const packages = ["desktop", "server", "cli", "app"];
    mkdirSync(join(root, "scripts"));
    writeFileSync(
      join(root, "scripts/sync-workspace-versions.mjs"),
      readFileSync(new URL("scripts/sync-workspace-versions.mjs", repoRoot)),
    );
    writeFileSync(
      join(root, "scripts/independent-version-workspaces.mjs"),
      readFileSync(new URL("scripts/independent-version-workspaces.mjs", repoRoot)),
    );
    writeFileSync(
      join(root, "package.json"),
      JSON.stringify({ version: "1.5.5", workspaces: packages.map((name) => `packages/${name}`) }),
    );
    for (const name of packages) {
      mkdirSync(join(root, "packages", name), { recursive: true });
      writeFileSync(
        join(root, "packages", name, "package.json"),
        JSON.stringify({ name: `@getpaseo/${name}`, version: "1.5.5" }),
      );
    }
    execFileSync("bash", ["-e", "-c", step.run], {
      cwd: root,
      env: {
        ...process.env,
        DESKTOP_VERSION: "1.5.6-beta.2",
        DESKTOP_PACKAGE_PATH: "packages/desktop",
      },
    });
    for (const name of packages) {
      const pkg = JSON.parse(readFileSync(join(root, "packages", name, "package.json"), "utf8"));
      assert.equal(pkg.version, "1.5.6-beta.2", name);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("Mac credential inspection cannot start a build or upload", () => {
  const workflow = load(
    readFileSync(new URL(".github/workflows/mac-desktop-release.yml", repoRoot), "utf8"),
  );
  assert.equal(workflow.on.workflow_dispatch.inputs.credentials_only.type, "boolean");
  for (const credentials_only of [true, false, undefined]) {
    const context = {
      github: { event: { repository: { private: true } } },
      inputs: { credentials_only },
    };
    const evaluate = (condition) => runInNewContext(condition.slice(3, -2).trim(), context);
    assert.equal(evaluate(workflow.jobs.credentials.if), credentials_only === true);
    assert.equal(evaluate(workflow.jobs.build.if), credentials_only !== true);
  }
  const inspect = workflow.jobs.credentials.steps;
  assert.equal(inspect.length, 3);
  assert.equal(
    inspect.at(-1).run,
    "node packages/desktop/scripts/mac-credentials.mjs --probe-signing",
  );
});

test("Mac signing retains Mach-O binaries and bundles without signing binary resources", () => {
  const directory = mkdtempSync(`${tmpdir()}/clawmuse-code-signing-`);
  try {
    const bundle = `${directory}/ClawMuse.app`;
    mkdirSync(bundle);
    assert.equal(isMacCodePath(bundle), true);
    for (const magic of [
      0xfeedface, 0xfeedfacf, 0xcefaedfe, 0xcffaedfe, 0xcafebabe, 0xcafebabf, 0xbebafeca,
      0xbfbafeca,
    ]) {
      const file = `${directory}/native-${magic}.node`;
      const header = Buffer.alloc(8);
      header.writeUInt32BE(magic, 0);
      if ([0xbebafeca, 0xbfbafeca].includes(magic)) header.writeUInt32LE(1, 4);
      else header.writeUInt32BE(1, 4);
      writeFileSync(file, header);
      assert.equal(isMacCodePath(file), true);
    }
    for (const [name, bytes] of [
      ["image.png", Buffer.from("89504e470d0a1a0a", "hex")],
      ["locale.pak", Buffer.alloc(32)],
      ["empty", Buffer.alloc(0)],
      ["Example.class", Buffer.from("cafebabe00000040", "hex")],
      ["script", Buffer.from("#!/bin/sh\n")],
    ]) {
      const file = `${directory}/${name}`;
      writeFileSync(file, bytes);
      assert.equal(isMacCodePath(file), false, name);
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("Mac packaging signs every build, including betas, with Developer ID", () => {
  const workflow = load(
    readFileSync(new URL(".github/workflows/mac-desktop-release.yml", repoRoot), "utf8"),
  );
  const build = workflow.jobs.build.steps.find((step) =>
    step.run?.includes("npm run build:desktop"),
  );
  assert.ok(!build.run.includes("macos-signing-env"));
  assert.match(build.run, /native-dependencies\.mjs macos[\s\S]+--mac --arm64 --x64/);
  assert.match(build.run, /-verify_arch/);
  assert.match(build.run, /mac-signing\.mjs\n/);
  const config = load(
    readFileSync(new URL("packages/desktop/electron-builder.yml", repoRoot), "utf8"),
  );
  assert.equal(config.mac.notarize, true);
  assert.equal(config.mac.forceCodeSigning, true);
  assert.throws(() => resolveMacSigning({ env: {} }), /Developer ID/);
  assert.ok(config.mac.publish.url.endsWith("/desktop/macos/"));
  for (const file of [config.mac.entitlements, config.mac.entitlementsInherit]) {
    const entitlements = readFileSync(new URL(`packages/desktop/${file}`, repoRoot), "utf8");
    assert.match(
      entitlements,
      /<key>com\.apple\.security\.cs\.disable-library-validation<\/key>\s*<true\/>/,
    );
  }
});

const macReleaseEnv = {
  APPLE_SIGN_IDENTITY: "Developer ID Application: ClawMuse Test (ABCDEFGHIJ)",
  APPLE_TEAM_ID: "ABCDEFGHIJ",
  APPLE_KEYCHAIN_PROFILE: "clawmuse-notary",
};

test("Mac builds require an explicit Developer ID and notarization credentials", () => {
  assert.throws(() => resolveMacSigning({ env: {} }), /Developer ID/);
  assert.throws(
    () =>
      resolveMacSigning({
        env: {
          ...macReleaseEnv,
          APPLE_SIGN_IDENTITY: "Apple Distribution: ClawMuse Test (ABCDEFGHIJ)",
        },
      }),
    /Developer ID/,
  );
  assert.throws(
    () =>
      resolveMacSigning({
        env: { ...macReleaseEnv, APPLE_TEAM_ID: "WRONGTEAM1" },
      }),
    /APPLE_TEAM_ID/,
  );
  assert.throws(
    () =>
      resolveMacSigning({
        env: { ...macReleaseEnv, APPLE_KEYCHAIN_PROFILE: "" },
      }),
    /notarization credentials/,
  );
  assert.deepEqual(resolveMacSigning({ env: macReleaseEnv }), {
    identity: "ClawMuse Test (ABCDEFGHIJ)",
    forceCodeSigning: true,
    notarize: true,
  });
});

test("Mac notarization accepts complete credential sets and rejects incomplete higher-priority ones", () => {
  for (const credentials of [
    { APPLE_ID: "developer@example.com", APPLE_APP_SPECIFIC_PASSWORD: "test-password" },
    {
      APPLE_API_KEY: "/tmp/AuthKey_TEST.p8",
      APPLE_API_KEY_ID: "TESTKEY123",
      APPLE_API_ISSUER: "test-issuer",
    },
  ]) {
    const env = { ...macReleaseEnv, APPLE_KEYCHAIN_PROFILE: "", ...credentials };
    assert.equal(resolveMacSigning({ env }).notarize, true);
  }
  for (const credentials of [
    { APPLE_ID: "developer@example.com" },
    { APPLE_API_KEY_ID: "TESTKEY123" },
  ]) {
    assert.throws(
      () => resolveMacSigning({ env: { ...macReleaseEnv, ...credentials } }),
      /notarization requires/,
    );
  }
});

function macVerificationHarness({ signature, assessment, failTool } = {}) {
  const calls = [];
  const run = (command, args) => {
    calls.push({ command, args });
    if (command === failTool) throw new Error("Verification failed");
    if (args.includes("--display"))
      return (
        signature ??
        `Authority=${macReleaseEnv.APPLE_SIGN_IDENTITY}\nTeamIdentifier=ABCDEFGHIJ\nCodeDirectory flags=0x10000(runtime)`
      );
    if (command === "/usr/sbin/spctl")
      return assessment ?? "accepted\nsource=Notarized Developer ID";
    return "";
  };
  return { calls, run };
}

test("Mac artifact gate requires the matching signed, stapled, Gatekeeper-approved app", () => {
  const harness = macVerificationHarness();
  verifyMacDistribution({
    appPath: "/Applications/ClawMuse.app",
    env: macReleaseEnv,
    run: harness.run,
  });
  assert.deepEqual(
    harness.calls.map(({ command }) => command),
    ["/usr/bin/codesign", "/usr/bin/codesign", "/usr/bin/xcrun", "/usr/sbin/spctl"],
  );
  assert.deepEqual(harness.calls[2].args, ["stapler", "validate", "/Applications/ClawMuse.app"]);
  for (const options of [
    { signature: "Signature=adhoc\nTeamIdentifier=not set" },
    {
      signature: `Authority=${macReleaseEnv.APPLE_SIGN_IDENTITY}\nTeamIdentifier=WRONGTEAM1\nflags=0x10000(runtime)`,
    },
    {
      signature: `Authority=${macReleaseEnv.APPLE_SIGN_IDENTITY}\nTeamIdentifier=ABCDEFGHIJ\nflags=0x0`,
    },
    { failTool: "/usr/bin/xcrun" },
    { assessment: "accepted\nsource=Developer ID" },
  ]) {
    const rejected = macVerificationHarness(options);
    assert.throws(() =>
      verifyMacDistribution({
        appPath: "/Applications/ClawMuse.app",
        env: macReleaseEnv,
        run: rejected.run,
      }),
    );
  }
});

test("Mac beta verification requires the same Developer ID gate as stable", () => {
  const harness = macVerificationHarness();
  assert.throws(
    () =>
      verifyMacDistribution({ appPath: "/Applications/ClawMuse.app", env: {}, run: harness.run }),
    /Developer ID/,
  );
  assert.deepEqual(harness.calls, []);
});

test("electron-builder loads Developer ID signed beta and stable configurations", () => {
  const script = `
    const assert = require('node:assert/strict');
    Object.defineProperty(process, 'platform', { value: 'darwin' });
    const { getConfig } = require('app-builder-lib/out/util/config/config.js');
    require(process.cwd() + '/packages/desktop/package.json').version = '0.13.0-beta.7';
    getConfig(process.cwd() + '/packages/desktop', 'electron-builder.config.cjs').then(
      () => assert.fail('beta config must require Developer ID'),
      (error) => assert.match(error.message, /Developer ID/),
    ).then(async () => {
      Object.assign(process.env, ${JSON.stringify(macReleaseEnv)});
      for (const version of ['0.13.0-beta.7', '0.13.0']) {
        require(process.cwd() + '/packages/desktop/package.json').version = version;
        const config = await getConfig(process.cwd() + '/packages/desktop', 'electron-builder.config.cjs');
        assert.equal(config.mac.identity, 'ClawMuse Test (ABCDEFGHIJ)', version);
        assert.equal(config.mac.notarize, true, version);
        assert.equal(config.mac.forceCodeSigning, true, version);
        assert.equal(typeof config.mac.sign, 'function', version);
        assert.equal(config.dmg.sign, true, version);
        assert.equal(config.mac.publish.url, 'https://agent-relay.clawmuse.com/updates/desktop/macos/');
      }
      require(process.cwd() + '/packages/desktop/package.json').version = '1.5.5+1108';
      const dated = await getConfig(process.cwd() + '/packages/desktop', 'electron-builder.config.cjs');
      assert.equal(dated.mac.bundleShortVersion, '1.5.5');
      assert.equal(dated.mac.bundleVersion, '1108');
      assert.equal(dated.mac.extendInfo.ClawMuseReleaseVersion, '1.5.5+1108');
      assert.equal(dated.buildVersion, '1.5.5.1108');
      assert.equal(dated.mac.notarize, true);
      // Exercise the actual metadata normalization path, not only the config object.
      const { Packager } = require('app-builder-lib/out/packager.js');
      const packager = new Packager({
        projectDir: process.cwd() + '/packages/desktop',
        config: 'electron-builder.config.cjs',
      });
      await packager.validateConfig();
      const { AppInfo } = require('app-builder-lib/out/appInfo.js');
      const info = new AppInfo(packager, null);
      assert.equal(info.version, '1.5.5+1108');
      assert.equal(info.channel, null);
      const { expandMacro } = require('app-builder-lib/out/util/macroExpander.js');
      assert.equal(expandMacro(dated.mac.artifactName, 'arm64', info, { ext: 'zip' }),
        'ClawMuse-1.5.5+1108-arm64.zip');
    }).catch(error => { console.error(error); process.exitCode = 1; });
  `;
  execFileSync(process.execPath, ["-e", script], {
    cwd: repoRoot,
    env: { ...process.env, CLAWMUSE_DESKTOP_VARIANT: "release" },
    stdio: "pipe",
  });
});

test("release preflight rejects the historical node:test/Vitest mismatch before builds", async () => {
  const { checkDesktopTestRunners } = await import("./cnb/preflight.mjs");
  const directory = mkdtempSync(new URL("clawmuse-preflight-", `file://${tmpdir()}/`));
  try {
    const file = `${directory}/package-desktop.test.mjs`;
    writeFileSync(file, 'import test from "node:test"; test("pack", () => {});');
    assert.throws(() => checkDesktopTestRunners([file]), /node:test.*Vitest/);
    writeFileSync(file, 'import { test } from "vitest"; test("pack", () => {});');
    assert.doesNotThrow(() => checkDesktopTestRunners([file]));
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("parallel gates preserve every suite and reject failed, skipped or incomplete children", async () => {
  const { childPipeline, gateGroups, inspectChild, websiteBrowserRuntime } =
    await import("./cnb/gates.mjs");
  const lock = JSON.parse(readFileSync(new URL("package-lock.json", repoRoot), "utf8"));
  assert.equal(
    websiteBrowserRuntime.playwrightVersion,
    lock.packages["node_modules/playwright"].version,
  );
  assert.match(websiteBrowserRuntime.image, /@sha256:[a-f0-9]{64}$/);
  assert.deepEqual(inspectChild({ status: "error" }, []), { state: "running", stages: [] });
  const commands = Object.values(gateGroups)
    .flat()
    .map((stage) => stage.script)
    .sort();
  assert.deepEqual(
    commands,
    ["quality", "website", "server", "app", "sdk", "cli", "desktop", "e2e 1/2", "e2e 2/2"]
      .map((suite) => `bash scripts/cnb/ci.sh ${suite}`)
      .sort(),
  );
  for (const group of Object.keys(gateGroups)) {
    const plan = childPipeline({ group, source: "a".repeat(40), branch: "ci/cnb-test" });
    const [pipeline] = plan["ci/cnb-test"].api_trigger;
    assert.equal(pipeline.runner.cpus, group.startsWith("browser") ? 32 : 16);
    assert.deepEqual(pipeline.services, ["docker"]);
    const fallback = childPipeline({
      group,
      source: "a".repeat(40),
      branch: "ci/cnb-test",
      pool: "dev",
    })["ci/cnb-test"].api_trigger[0];
    assert.deepEqual(fallback.stages, pipeline.stages);
    assert.deepEqual(fallback.services, [
      "docker",
      { name: "vscode", options: { keepAliveTimeout: "1m" } },
    ]);
    for (const stage of pipeline.stages) {
      assert.equal(
        stage.image,
        /^bash scripts\/cnb\/ci\.sh (website$|app$|e2e )/.test(stage.script)
          ? websiteBrowserRuntime.image
          : "node:22-bookworm",
      );
    }
    const stages = pipeline.stages.map((stage) => ({
      name: stage.name,
      status: "success",
      duration: 1,
    }));
    const status = { status: "pending", pipelinesStatus: { p: { stages } } };
    assert.equal(inspectChild(status, pipeline.stages).state, "passed");
    stages.at(-1).status = "skipped";
    assert.equal(inspectChild(status, pipeline.stages).state, "failed");
    stages.at(-1).status = "start";
    assert.equal(inspectChild(status, pipeline.stages).state, "running");
    stages.pop();
    assert.throws(() => inspectChild(status, pipeline.stages), /coverage/);
  }
});

test("completed ordinary CNB builds allow skipped optional debug detection", async () => {
  const { inspectChild } = await import("./cnb/gates.mjs");
  const stages = [
    { name: "Prepare", status: "success" },
    { name: "desktop unit + xvfb e2e", status: "success" },
    { name: "BeforeEnd", status: "success" },
    { name: "DebugDetection", status: "skipped" },
    { name: "End", status: "success" },
  ];
  const status = { status: "success", pipelinesStatus: { p: { stages } } };
  const expected = [{ name: "desktop unit + xvfb e2e" }];
  assert.equal(inspectChild(status, expected).state, "passed");
  stages[3].status = "error";
  assert.equal(inspectChild(status, expected).state, "failed");
  stages[3].status = "skipped";
  stages[1].status = "skipped";
  assert.equal(inspectChild(status, expected).state, "failed");
  // Dev-pool vscode teardown can briefly report canceled/skipped after every user stage succeeded.
  const devTeardown = {
    status: "canceled",
    pipelinesStatus: {
      p: {
        stages: [
          { name: "Prepare", status: "success" },
          { name: "desktop unit + xvfb e2e", status: "success" },
          { name: "BeforeEnd", status: "canceled" },
          { name: "DebugDetection", status: "skipped" },
          { name: "End", status: "skipped" },
        ],
      },
    },
  };
  assert.equal(inspectChild(devTeardown, expected).state, "passed");
});

test("native dependency preflight catches missing target packages and corrupted archives", async () => {
  const { nativeDependencyPlan, verifyNativeArchive } =
    await import("./cnb/native-dependencies.mjs");
  const lock = JSON.parse(readFileSync(new URL("package-lock.json", repoRoot), "utf8"));
  const linux = nativeDependencyPlan(lock, "linux");
  assert.deepEqual(
    linux.map((item) => item.name),
    [
      "@esbuild/linux-x64",
      "@esbuild/linux-arm64",
      "sherpa-onnx-linux-x64",
      "sherpa-onnx-linux-arm64",
    ],
  );
  assert.throws(() => verifyNativeArchive(Buffer.from("corrupt"), linux[0]), /integrity mismatch/);
  delete lock.packages["node_modules/sherpa-onnx-linux-arm64"];
  assert.throws(() => nativeDependencyPlan(lock, "linux"), /sherpa-onnx-linux-arm64/);
  assert.deepEqual(
    nativeDependencyPlan(lock, "macos").map((item) => item.name),
    [
      "@esbuild/darwin-x64",
      "@esbuild/darwin-arm64",
      "sherpa-onnx-darwin-x64",
      "sherpa-onnx-darwin-arm64",
      "@msgpackr-extract/msgpackr-extract-darwin-x64",
      "@msgpackr-extract/msgpackr-extract-darwin-arm64",
    ],
  );
  assert.deepEqual(
    nativeDependencyPlan(lock, "windows").map((item) => item.name),
    ["@esbuild/win32-x64", "@esbuild/win32-arm64", "sherpa-onnx-win-x64"],
  );
});

test("parallel coordinator waits for independent results and resumes without duplicate builds", async () => {
  const { runGates } = await import("./cnb/parallel-gates.mjs");
  const directory = mkdtempSync(`${tmpdir()}/clawmuse-gates-`);
  const builds = new Map();
  let starts = 0;
  let failures = true;
  let reads = 0;
  async function request(endpoint, body) {
    if (endpoint === "start") {
      const plan = JSON.parse(body.config)[body.branch].api_trigger[0];
      const sn = `build-${++starts}`;
      builds.set(sn, plan);
      return { success: true, sn };
    }
    const logRequest = endpoint.startsWith("logs/stage/");
    const sn = endpoint.split("/")[logRequest ? 2 : 1];
    const plan = builds.get(sn);
    if (logRequest) {
      const failed = failures && plan.name === "ci-browser1";
      const status = failed ? "failed" : "flaky";
      return {
        content: [
          `[runner] CNB_BROWSER_CASE ${JSON.stringify({ status, file: "usage.spec.ts", line: 3, title: "shows periods" })}`,
          `[runner] CNB_BROWSER_SUMMARY ${JSON.stringify({ status: failed ? "failed" : "passed", failed: Number(failed), flaky: Number(!failed), incomplete: 0 })}`,
        ],
      };
    }
    reads++;
    // All children must be started before status collection can finish.
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(starts, 5);
    const stages = plan.stages.map((stage, index) => ({
      id: `stage-${index}`,
      name: stage.name,
      status: "success",
      duration: 5,
    }));
    if (failures && plan.name === "ci-browser1") stages.at(-1).status = "error";
    return { status: "pending", pipelinesStatus: { p: { stages } } };
  }
  const options = {
    source: "a".repeat(40),
    branch: "ci/cnb-test",
    repo: "test/repo",
    token: "test",
    directory,
    request,
    pollMs: 1,
  };
  try {
    await assert.rejects(runGates(options), /Parallel gates failed/);
    assert.equal(reads, 5);
    const failed = JSON.parse(readFileSync(`${directory}/parallel-gates.json`, "utf8"));
    assert.equal(failed.passed, false);
    assert.equal(failed.groups.browser2.state, "passed");
    assert.equal(failed.groups.browser1.browserResults.summary.failed, 1);
    assert.equal(failed.groups.browser2.browserResults.summary.flaky, 1);
    failures = false;
    const resumed = await runGates(options);
    assert.equal(resumed.passed, true);
    assert.equal(resumed.groups.browser1.browserResults.summary.failed, 0);
    assert.equal(starts, 5);
    await assert.rejects(runGates({ ...options, source: "b".repeat(40) }), /another source/);
    assert.equal(starts, 5);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("release promotion requires every successful stage at the candidate SHA and plan", async () => {
  const { assertCandidateGates } =
    await import("../.agents/skills/fabu/scripts/candidate-refs.mjs");
  const { planGateBuilds } = await import("./cnb/gates.mjs");
  const source = "a".repeat(40);
  const branch = "release-candidate/v1.7.0-beta.1";
  const { configs, planHash } = planGateBuilds({ source, branch });
  const groups = Object.fromEntries(
    Object.entries(configs).map(([group, plan]) => [
      group,
      {
        sn: `cnb-${group}`,
        state: "passed",
        stages: plan[branch].api_trigger[0].stages.map(({ name }) => ({ name, status: "success" })),
      },
    ]),
  );
  const report = {
    source,
    branch,
    repo: "ppb/clawmuse",
    planHash,
    groups,
    passed: true,
    finishedAt: new Date().toISOString(),
    errors: [],
  };
  assert.doesNotThrow(() => assertCandidateGates(report, source, branch));
  assert.throws(() => assertCandidateGates(report, "b".repeat(40), branch), /candidate SHA/);
  groups.browser2.stages.at(-1).status = "skipped";
  assert.throws(() => assertCandidateGates(report, source, branch), /browser2/);
  groups.browser2.stages.at(-1).status = "success";
  delete groups.browser2;
  assert.throws(() => assertCandidateGates(report, source, branch), /Required CI/);
});

test("mobile fast release promotion validates local mobile checks and rejects desktop or web targets", async () => {
  const { assertMobileFastGates } =
    await import("../.agents/skills/fabu/scripts/candidate-refs.mjs");
  const source = "c".repeat(40);
  const branch = "release-candidate/v1.7.0-beta.1";
  const report = {
    kind: "mobile-fast-gates",
    source,
    branch,
    platforms: ["ios"],
    passed: true,
    finishedAt: new Date().toISOString(),
    checks: [
      { name: "preflight", status: "success" },
      { name: "format", status: "success" },
      { name: "lint", status: "success" },
      { name: "typecheck", status: "success" },
      { name: "ios-fastlane-tests", status: "success" },
    ],
  };
  assert.doesNotThrow(() => assertMobileFastGates(report, source, branch, ["ios"]));
  assert.throws(
    () => assertMobileFastGates(report, source, branch, ["ios", "macos"]),
    /only cover/,
  );
  assert.throws(() => assertMobileFastGates(report, source, branch, ["web"]), /only cover/);
  assert.throws(() => assertMobileFastGates(report, "d".repeat(40), branch, ["ios"]), /not passed/);
  report.checks.pop();
  assert.throws(() => assertMobileFastGates(report, source, branch, ["ios"]), /ios-fastlane-tests/);
  assert.doesNotThrow(() => assertMobileFastGates(report, source, branch, ["android"]));
});

test("browser summaries flag losses from truncated or interrupted runs", async () => {
  const { readBrowserResults } = await import("./cnb/browser-results.mjs");
  const missed = { status: "incomplete", file: "usage.spec.ts", line: 3, title: "shows periods" };
  const summary = { status: "interrupted", failed: 0, flaky: 0, incomplete: 1 };
  const item = `[runner] CNB_BROWSER_CASE ${JSON.stringify(missed)}`;
  const total = `[runner] CNB_BROWSER_SUMMARY ${JSON.stringify(summary)}`;
  assert.deepEqual(readBrowserResults({ content: [item, total] }), {
    complete: true,
    summary,
    cases: [missed],
  });
  assert.equal(readBrowserResults({ content: total }).complete, false);
  assert.equal(readBrowserResults({ content: item }).complete, false);
});

test("desktop release creates release-manifests before entering it and uses the xcrun retry script", () => {
  const workflow = readFileSync(new URL(".github/workflows/desktop-release.yml", repoRoot), "utf8");
  assert.match(workflow, /scripts\/macos-xcrun-retry\.sh/);
  assert.match(workflow, /mkdir -p release-manifests\s*\n\s+cd release-manifests/);
});

test("desktop release stamps an 18-hour rollout on a tag push and by default on a manual run", () => {
  const workflow = readFileSync(new URL(".github/workflows/desktop-release.yml", repoRoot), "utf8");
  const manualRunDefault = /\n {6}rollout_hours:\n(?: {8}.*\n)*? {8}default: "(\d+)"/.exec(
    workflow,
  );
  const tagPushDefault =
    /\n {2}ROLLOUT_HOURS: \$\{\{.*inputs\.rollout_hours \|\| '(\d+)' \}\}/.exec(workflow);

  assert.equal(manualRunDefault?.[1], "18");
  assert.equal(tagPushDefault?.[1], "18");
});

test("macOS release xcrun wrapper retries transient stapling and notarization failures without rebuilding", async (t) => {
  const wrapperSource = readFileSync(new URL("scripts/macos-xcrun-retry.sh", repoRoot), "utf8");
  const networkLostError =
    'Error Domain=NSURLErrorDomain Code=-1005 "The network connection was lost."';
  const notaryTimeoutWithId =
    'Error: HTTPError(statusCode: nil, error: Error Domain=NSURLErrorDomain Code=-1001 "The request timed out." UserInfo={NSErrorFailingURLStringKey=https://appstoreconnect.apple.com/notary/v2/submissions/ee2872f3-65d9-49f7-b2b5-adcdfe2db6ba?})';
  const notaryOfflineWithId =
    'Error: HTTPError(statusCode: nil, error: Error Domain=NSURLErrorDomain Code=-1009 "The Internet connection appears to be offline." UserInfo={NSErrorFailingURLStringKey=https://appstoreconnect.apple.com/notary/v2/submissions/ee2872f3-65d9-49f7-b2b5-adcdfe2db6ba?})';
  const notaryUploadTimeout =
    'Error: HTTPError(statusCode: nil, error: Error Domain=NSURLErrorDomain Code=-1001 "The request timed out.")';
  const acceptedJson = JSON.stringify({
    id: "ee2872f3-65d9-49f7-b2b5-adcdfe2db6ba",
    message: "Successfully received submission info",
    status: "Accepted",
  });
  const invalidJson = JSON.stringify({
    id: "ee2872f3-65d9-49f7-b2b5-adcdfe2db6ba",
    message: "Submission invalid",
    status: "Invalid",
  });

  const cases = [
    {
      name: "stapler success",
      steps: [{ code: 0, output: "stapled" }],
      args: ["stapler", "staple", "-v", "Paseo signed.app"],
      expected: 0,
      expectedCalls: [["stapler", "staple", "-v", "Paseo signed.app"]],
      expectPattern: /stapled/,
    },
    {
      name: "stapler transient then success",
      steps: [
        { code: 68, output: networkLostError },
        { code: 0, output: "stapled" },
      ],
      args: ["stapler", "staple", "-v", "Paseo signed.app"],
      expected: 0,
      expectedCalls: [
        ["stapler", "staple", "-v", "Paseo signed.app"],
        ["stapler", "staple", "-v", "Paseo signed.app"],
      ],
      expectPattern: /stapled/,
    },
    {
      name: "stapler exhausted network retries",
      steps: [
        { code: 68, output: networkLostError },
        { code: 68, output: networkLostError },
        { code: 68, output: networkLostError },
        { code: 68, output: networkLostError },
      ],
      args: ["stapler", "staple", "-v", "Paseo signed.app"],
      expected: 68,
      expectedCalls: Array.from({ length: 4 }, () => [
        "stapler",
        "staple",
        "-v",
        "Paseo signed.app",
      ]),
      expectPattern: /network connection was lost/,
    },
    {
      name: "stapler non-network error is not retried",
      steps: [{ code: 68, output: "ticket not found" }],
      args: ["stapler", "staple", "-v", "Paseo signed.app"],
      expected: 68,
      expectedCalls: [["stapler", "staple", "-v", "Paseo signed.app"]],
      expectPattern: /ticket not found/,
    },
    {
      name: "notarytool switches to wait when polling fails after upload and emits clean JSON",
      steps: [
        { code: 1, output: notaryTimeoutWithId },
        { code: 1, output: notaryOfflineWithId },
        { code: 0, output: acceptedJson },
      ],
      args: [
        "notarytool",
        "submit",
        "/tmp/Paseo.zip",
        "--apple-id",
        "id",
        "--password",
        "pw",
        "--team-id",
        "team",
        "--wait",
        "--output-format",
        "json",
      ],
      expected: 0,
      expectedCalls: [
        [
          "notarytool",
          "submit",
          "/tmp/Paseo.zip",
          "--apple-id",
          "id",
          "--password",
          "pw",
          "--team-id",
          "team",
          "--wait",
          "--output-format",
          "json",
        ],
        [
          "notarytool",
          "wait",
          "ee2872f3-65d9-49f7-b2b5-adcdfe2db6ba",
          "--apple-id",
          "id",
          "--password",
          "pw",
          "--team-id",
          "team",
          "--output-format",
          "json",
        ],
        [
          "notarytool",
          "wait",
          "ee2872f3-65d9-49f7-b2b5-adcdfe2db6ba",
          "--apple-id",
          "id",
          "--password",
          "pw",
          "--team-id",
          "team",
          "--output-format",
          "json",
        ],
      ],
      expectCleanJson: true,
    },
    {
      name: "notarytool retries submit when upload fails before submission ID exists",
      steps: [
        { code: 1, output: notaryUploadTimeout },
        { code: 0, output: acceptedJson },
      ],
      args: [
        "notarytool",
        "submit",
        "/tmp/Paseo.zip",
        "--apple-id",
        "id",
        "--wait",
        "--output-format",
        "json",
      ],
      expected: 0,
      expectedCalls: [
        [
          "notarytool",
          "submit",
          "/tmp/Paseo.zip",
          "--apple-id",
          "id",
          "--wait",
          "--output-format",
          "json",
        ],
        [
          "notarytool",
          "submit",
          "/tmp/Paseo.zip",
          "--apple-id",
          "id",
          "--wait",
          "--output-format",
          "json",
        ],
      ],
      expectCleanJson: true,
    },
    {
      name: "notarytool deterministic Invalid rejection is never retried",
      steps: [{ code: 0, output: invalidJson }],
      args: [
        "notarytool",
        "submit",
        "/tmp/Paseo.zip",
        "--apple-id",
        "id",
        "--wait",
        "--output-format",
        "json",
      ],
      expected: 0,
      expectedCalls: [
        [
          "notarytool",
          "submit",
          "/tmp/Paseo.zip",
          "--apple-id",
          "id",
          "--wait",
          "--output-format",
          "json",
        ],
      ],
      expectCleanJson: true,
    },
    {
      name: "notarytool bad credentials error is never retried",
      steps: [{ code: 1, output: "Error: HTTP status code: 401. Invalid credentials." }],
      args: [
        "notarytool",
        "submit",
        "/tmp/Paseo.zip",
        "--apple-id",
        "id",
        "--wait",
        "--output-format",
        "json",
      ],
      expected: 1,
      expectedCalls: [
        [
          "notarytool",
          "submit",
          "/tmp/Paseo.zip",
          "--apple-id",
          "id",
          "--wait",
          "--output-format",
          "json",
        ],
      ],
      expectPattern: /Invalid credentials/,
    },
  ];
  for (const scenario of cases) {
    await t.test(scenario.name, () => {
      const directory = mkdtempSync(join(tmpdir(), "xcrun-retry-"));
      try {
        const statePath = join(directory, "state.json");
        const realXcrun = join(directory, "real-xcrun");
        const wrapperPath = join(directory, "xcrun");
        writeFileSync(wrapperPath, wrapperSource, { mode: 0o755 });
        writeFileSync(join(directory, "sleep"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
        writeFileSync(statePath, JSON.stringify({ steps: scenario.steps, calls: [] }));
        writeFileSync(
          realXcrun,
          `#!/usr/bin/env node
const fs = require("node:fs");
const state = JSON.parse(fs.readFileSync(process.env.XCRUN_STATE, "utf8"));
state.calls.push(process.argv.slice(2));
const next = state.steps.shift();
fs.writeFileSync(process.env.XCRUN_STATE, JSON.stringify(state));
if (!next) process.exit(99);
process.stdout.write(next.output + "\\n");
process.exit(next.code);
`,
          { mode: 0o755 },
        );
        const result = spawnSync("bash", [wrapperPath, ...scenario.args], {
          encoding: "utf8",
          env: {
            ...process.env,
            PASEO_REAL_XCRUN: realXcrun,
            XCRUN_STATE: statePath,
            PATH: `${directory}:${process.env.PATH}`,
          },
          timeout: 5000,
        });
        assert.equal(result.status, scenario.expected, result.stdout + result.stderr);
        const state = JSON.parse(readFileSync(statePath, "utf8"));
        assert.deepEqual(state.calls, scenario.expectedCalls);
        if (scenario.expectCleanJson) {
          // @electron/notarize merges stdout and stderr before calling JSON.parse.
          const parsed = JSON.parse((result.stdout + result.stderr).trim());
          assert.equal(parsed.id, "ee2872f3-65d9-49f7-b2b5-adcdfe2db6ba");
        }
        if (scenario.expectPattern) {
          assert.match(result.stdout + result.stderr, scenario.expectPattern);
        }
      } finally {
        rmSync(directory, { recursive: true, force: true });
      }
    });
  }
});

// GitHub retires macOS 14 on 2026-11-02; brownouts already reject these jobs.
test("workflows avoid retired macOS 14 runners", () => {
  for (const path of filesUnder(".github/workflows", (candidate) => /\.ya?ml$/.test(candidate))) {
    const activeYaml = readFileSync(new URL(path, repoRoot), "utf8").replace(/^\s*#.*$/gm, "");
    assert.doesNotMatch(activeYaml, /macos-14(?:-large|-xlarge)?\b/, path);
  }
});

test("macOS jobs use self-hosted runners while avoiding retired macos-14", () => {
  for (const [workflow, jobId] of [
    [ciWorkflowPath, "server-tests-macos"],
    [nixWorkflowPath, "build-desktop-darwin"],
  ]) {
    assert.match(
      jobBlocks(readFileSync(workflow, "utf8")).get(jobId).join("\n"),
      /^    runs-on: \[self-hosted, macOS, ARM64, clawmuse-mac\]$/m,
    );
  }
  const release = readFileSync(new URL(".github/workflows/desktop-release.yml", repoRoot), "utf8");
  assert.match(
    release,
    /runner: \[self-hosted, macOS, ARM64, clawmuse-mac\]\n\s+electron_arch: arm64/,
  );
});

test("Nix desktop packaging resolves the workspace-local builder", () => {
  const source = readFileSync(new URL("nix/desktop-package.nix", repoRoot), "utf8");
  const invocation = source.match(/^\s+([^\n]*electron-builder) \\\n/m)?.[1];
  assert.ok(invocation, "Nix invokes the desktop packaging tool");
  const directory = mkdtempSync(join(tmpdir(), "nix-builder-resolution-"));
  try {
    const desktop = join(directory, "packages/desktop");
    mkdirSync(join(desktop, "node_modules/.bin"), { recursive: true });
    mkdirSync(join(desktop, "node_modules/electron-builder"));
    writeFileSync(
      join(desktop, "node_modules/electron-builder/package.json"),
      JSON.stringify({
        name: "electron-builder",
        version: "1.0.0",
        bin: { "electron-builder": "../.bin/electron-builder" },
      }),
    );
    writeFileSync(
      join(directory, "package.json"),
      JSON.stringify({ private: true, workspaces: ["packages/desktop"] }),
    );
    writeFileSync(
      join(desktop, "package.json"),
      JSON.stringify({
        name: "desktop-fixture",
        private: true,
        devDependencies: { "electron-builder": "1.0.0" },
      }),
    );
    writeFileSync(
      join(desktop, "node_modules/.bin/electron-builder"),
      '#!/bin/sh\nprintf "workspace-builder\\n"\n',
      { mode: 0o755 },
    );
    const result = spawnSync("sh", ["-c", `${invocation} --version`], {
      cwd: desktop,
      encoding: "utf8",
    });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout.trim(), "workspace-builder");
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("macOS desktop release forwards CLAWMUSE_DESKTOP_ALLOW_BEHIND_MAIN to source check", () => {
  const workflow = load(
    readFileSync(new URL(".github/workflows/mac-desktop-release.yml", repoRoot), "utf8"),
  );
  const step = workflow.jobs.build.steps.find((item) => item.name === "核对发布标签与源码");
  assert.ok(step, "expected source-check step in mac-desktop-release.yml");
  assert.equal(
    step.env?.CLAWMUSE_DESKTOP_ALLOW_BEHIND_MAIN,
    "${{ vars.CLAWMUSE_DESKTOP_ALLOW_BEHIND_MAIN }}",
  );
});

test("local candidate gate coordinator runs preflight and checkReleaseSource before triggering CNB", () => {
  const source = readFileSync(
    new URL(".agents/skills/fabu/scripts/local-gates.mjs", repoRoot),
    "utf8",
  );
  const preflightPos = source.indexOf("preflight()");
  const checkSourcePos = source.indexOf("checkReleaseSource(");
  const runGatesPos = source.indexOf("await runGates(");
  assert.ok(preflightPos > 0, "local-gates.mjs must run preflight()");
  assert.ok(checkSourcePos > preflightPos, "local-gates.mjs must run checkReleaseSource()");
  assert.ok(runGatesPos > checkSourcePos, "checks must run before triggering CNB gates");
});

test("GitHub Actions in upstream workflows are pinned to full commit SHAs", () => {
  const clawmuseWorkflows = new Set([
    ".github/workflows/clawmuse-android-installer.yml",
    ".github/workflows/ios-testflight.yml",
    ".github/workflows/mac-ci.yml",
    ".github/workflows/mac-desktop-release.yml",
    ".github/workflows/website-deploy.yml",
  ]);
  for (const path of filesUnder(".github/workflows", (candidate) => candidate.endsWith(".yml"))) {
    if (clawmuseWorkflows.has(path)) continue;
    const source = readFileSync(new URL(path, repoRoot), "utf8");
    for (const match of source.matchAll(/^\s*(?:-\s*)?uses:\s*(\S+)/gm)) {
      if (match[1].startsWith("./")) continue;
      assert.match(match[1], /@[0-9a-f]{40}$/, `${path}: ${match[1]}`);
    }
  }
});

test("npm release uses pinned actions and OIDC without credentials or cache", () => {
  const workflow = readFileSync(new URL(".github/workflows/npm-release.yml", repoRoot), "utf8");
  assert.match(workflow, /tags:\s*\n\s*- ["']v\*["']/);
  assert.match(workflow, /contents: read/);
  assert.match(workflow, /id-token: write/);
  assert.match(workflow, /runs-on: ubuntu-latest/);
  assert.match(workflow, /package-manager-cache: false/);
  assert.doesNotMatch(workflow, /NPM_TOKEN|NODE_AUTH_TOKEN|registry-url:|cache: ["']npm/);
  assert.match(workflow, /npm@11\.21\.0/);
  assert.match(workflow, /publish-release-packages\.mjs --tag "\$GITHUB_REF_NAME"/);
  for (const line of workflow.match(/^\s*-?\s*uses:.*$/gm))
    assert.match(line, /@[a-f0-9]{40}\s+# /);
});

test("release workflows attest binaries and publish separate checksums", () => {
  for (const [file, checksum] of [
    ["desktop-release.yml", "SHA256SUMS-desktop"],
    ["android-apk-release.yml", "SHA256SUMS-android.txt"],
  ]) {
    const workflow = readFileSync(new URL(`.github/workflows/${file}`, repoRoot), "utf8");
    assert.match(workflow, /attestations: write/);
    assert.match(workflow, /id-token: write/);
    assert.match(workflow, /actions\/attest-build-provenance@[a-f0-9]{40}\s+# /);
    assert.ok(workflow.includes(checksum));
    assert.match(workflow, /sha256/i);
  }
});

test("each desktop release job attests and checksums its uploaded assets", () => {
  const workflow = readFileSync(new URL(".github/workflows/desktop-release.yml", repoRoot), "utf8");
  const jobs = jobBlocks(workflow);
  for (const [job, suffix] of [
    ["publish-macos", "macos-"],
    ["publish-linux", "linux"],
    ["publish-windows", "windows"],
  ]) {
    const source = jobs.get(job).join("\n");
    assert.match(source, /id-token: write/);
    assert.match(source, /attestations: write/);
    assert.match(source, /actions\/attest-build-provenance@[a-f0-9]{40}/);
    assert.ok(source.includes(`SHA256SUMS-desktop-${suffix}`));
    assert.match(source, /release-checksums\.mjs/);
    assert.match(source, /upload-release-assets\.mjs/);
  }
  for (const extension of ["dmg", "zip", "exe", "AppImage", "deb", "rpm", "tar.gz"]) {
    assert.ok(workflow.includes(`release/*.${extension}`));
  }
});

test("release attestation jobs require checkout to match the workflow commit", () => {
  for (const [file, names] of [
    ["desktop-release.yml", ["publish-macos", "publish-linux", "publish-windows"]],
    ["android-apk-release.yml", ["publish-android-apk"]],
  ]) {
    const jobs = jobBlocks(readFileSync(new URL(`.github/workflows/${file}`, repoRoot), "utf8"));
    for (const name of names) {
      const job = jobs.get(name).join("\n");
      assert.match(job, /git rev-parse HEAD/);
      assert.match(job, /GITHUB_SHA/);
      assert.ok(job.indexOf("git rev-parse HEAD") < job.indexOf("attest-build-provenance"));
    }
  }
});

test("android release jobs check out the explicit tag ref and verify it before running release scripts", () => {
  const workflowSource = readFileSync(
    new URL(".github/workflows/android-apk-release.yml", repoRoot),
    "utf8",
  );
  const jobs = jobBlocks(workflowSource);
  const ensureRelease = jobs.get("ensure-release").join("\n");
  assert.match(
    ensureRelease,
    /^\s+ref: \$\{\{ startsWith\(env\.SOURCE_TAG, 'refs\/tags\/'\) && env\.SOURCE_TAG \|\| format\('refs\/tags\/\{0\}', env\.SOURCE_TAG\) \}\}$/m,
    "ensure-release",
  );
  const publishAndroid = jobs.get("publish-android-apk").join("\n");
  assert.match(publishAndroid, /^\s+ref: \$\{\{ env\.CHECKOUT_REF \}\}$/m, "publish-android-apk");
  assert.match(
    workflowSource,
    /^\s+CHECKOUT_REF: \$\{\{ github\.event_name == 'workflow_dispatch' && \(github\.event\.inputs\.checkout_ref \|\| \(startsWith\(github\.event\.inputs\.tag, 'refs\/tags\/'\) && github\.event\.inputs\.tag \|\| format\('refs\/tags\/\{0\}', github\.event\.inputs\.tag\)\)\) \|\| github\.ref \}\}$/m,
  );

  const verifyStep = ensureRelease.indexOf("Verify checkout is the release tag");
  assert.ok(verifyStep >= 0, "ensure-release verifies the checkout");
  const verifyScript = ensureRelease.slice(
    verifyStep,
    ensureRelease.indexOf("- name:", verifyStep + 1),
  );
  assert.match(verifyScript, /git rev-parse HEAD/);
  assert.ok(verifyScript.includes('git rev-parse "refs/tags/${SOURCE_TAG#refs/tags/}^{commit}"'));
  assert.ok(verifyStep < ensureRelease.indexOf("emit-release-env.mjs"));
});

test("npm publication serializes releases and runs checksum tests in CI", () => {
  const workflow = readFileSync(new URL(".github/workflows/npm-release.yml", repoRoot), "utf8");
  assert.match(workflow, /concurrency:\s*\n\s*group: npm-release\s*\n\s*queue: max/);
  const ci = readFileSync(ciWorkflowPath, "utf8");
  assert.match(ci, /Validate CI contracts\n\s*run:.*scripts\/release-checksums\.test\.mjs/);
});

test("desktop rollout validates the release tag before changing manifests", () => {
  const jobs = jobBlocks(
    readFileSync(new URL(".github/workflows/desktop-release.yml", repoRoot), "utf8"),
  );
  for (const name of ["publish-macos", "publish-linux", "publish-windows", "finalize-rollout"]) {
    const source = jobs.get(name).join("\n");
    assert.match(source, /git rev-parse.*SOURCE_TAG/);
    assert.ok(
      source.indexOf("git rev-parse") <
        (name === "finalize-rollout"
          ? source.indexOf("gh release delete-asset")
          : source.indexOf("attest-build-provenance")),
    );
  }
});

test("desktop attestation runs after release asset upload", () => {
  const jobs = jobBlocks(
    readFileSync(new URL(".github/workflows/desktop-release.yml", repoRoot), "utf8"),
  );
  for (const name of ["publish-macos", "publish-linux", "publish-windows"]) {
    const source = jobs.get(name).join("\n");
    assert.ok(
      source.indexOf("upload-release-assets.mjs") < source.indexOf("attest-build-provenance"),
    );
    assert.match(source, /SOURCE_TAG#refs\/tags\//);
  }
});

test("npm release offers a main-only canary with trusted publishing", () => {
  const workflow = readFileSync(new URL(".github/workflows/npm-release.yml", repoRoot), "utf8");
  assert.match(workflow, /workflow_dispatch:/);
  assert.match(
    workflow,
    /if: github\.event_name == 'workflow_dispatch'[\s\S]*?REF: \${{ github\.ref }}[\s\S]*?run: test "\$REF" = refs\/heads\/main/,
  );
  assert.match(workflow, /default: "@getpaseo\/highlight"/);
  assert.match(workflow, /dry_run:[\s\S]*?default: false/);
  assert.match(workflow, /--tag canary/);
  assert.match(workflow, /id-token: write/);
  assert.match(workflow, /contents: read/);
  assert.match(workflow, /package-manager-cache: false/);
  assert.doesNotMatch(workflow, /NPM_TOKEN/);
  const actions = [...workflow.matchAll(/uses:\s*([^\s#]+)/g)];
  assert.ok(actions.length > 0);
  for (const [, action] of actions) assert.match(action, /@[a-f0-9]{40}$/);
});

test("no Nix workflow can write to the repository or self-heal the hash", () => {
  assert.equal(
    existsSync(new URL(".github/workflows/nix-update-hash.yml", repoRoot)),
    false,
    ".github/workflows/nix-update-hash.yml must not exist",
  );

  const nixWorkflows = [];
  for (const path of filesUnder(".github/workflows", (candidate) => /\.ya?ml$/.test(candidate))) {
    const source = readFileSync(new URL(path, repoRoot), "utf8");
    if (!/\bnix build\b/.test(source)) continue;
    nixWorkflows.push(path);

    const topLevel = source.split(/\njobs:\r?\n/, 1)[0];
    const permBlock = topLevel.match(/^permissions:\s*\n((?:[ \t]+[^\n]+\n?)*)/m);
    assert.ok(permBlock, `${path} must declare top-level permissions`);
    const permLines = permBlock[1]
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean);
    assert.deepEqual(permLines, ["contents: read"], `${path} must have contents: read only`);
    assert.doesNotMatch(source, /^[ \t]+permissions:/m, `${path} must not override permissions`);
    assert.doesNotMatch(source, /actions\/create-github-app-token/, path);
    assert.doesNotMatch(source, /\bgit\s+push\b/, path);
  }
  assert.ok(nixWorkflows.length > 0, "expected at least one Nix build workflow");

  const nixWorkflow = readFileSync(nixWorkflowPath, "utf8");
  assert.doesNotMatch(nixWorkflow, /update-nix\.sh|fix-lockfile\.mjs|actions\/setup-node/);
});

test("ci.yml verifies nix/npm-deps.hash when Nix inputs change", () => {
  const ci = readFileSync(ciWorkflowPath, "utf8");
  const quality = jobBlocks(ci).get("quality").join("\n");
  assert.match(quality, /uses: cachix\/install-nix-action@[0-9a-f]{40}/);
  assert.match(quality, /run: \.\/scripts\/update-nix\.sh --check$/m);
  const nixInstallStep = quality.match(
    /- name: Install Nix\n\s+if: \$\{\{ (.+) \}\}\n\s+uses: cachix\/install-nix-action/,
  );
  assert.ok(nixInstallStep, "quality installs Nix for nix_hash");
  assert.match(nixInstallStep[1], /needs\.changes\.outputs\.nix_hash != 'false'/);
});

test("every installable lockfile entry can be fetched by Nix", () => {
  const lockfile = JSON.parse(readFileSync(new URL("package-lock.json", repoRoot), "utf8"));
  const incomplete = [];
  for (const [key, entry] of Object.entries(lockfile.packages ?? {})) {
    if (!key.includes("node_modules/") || entry.link || entry.inBundle) continue;
    const hasHttpUrl = typeof entry.resolved === "string" && /^https?:\/\//.test(entry.resolved);
    const hasIntegrity = typeof entry.integrity === "string" && entry.integrity.length > 0;
    if (!hasHttpUrl || !hasIntegrity) {
      incomplete.push(key);
    }
  }
  assert.equal(
    incomplete.length,
    0,
    `package-lock.json entries cannot be fetched by Nix (${incomplete.join(", ")}). Run: node scripts/fix-lockfile.mjs`,
  );
});

test("update-nix.sh --check reports the exact expected hash when stale without mutating the lockfile", () => {
  const scriptSource = readFileSync(new URL("scripts/update-nix.sh", repoRoot), "utf8");
  const directory = mkdtempSync(join(tmpdir(), "update-nix-check-"));
  try {
    mkdirSync(join(directory, "scripts"), { recursive: true });
    mkdirSync(join(directory, "nix"), { recursive: true });
    mkdirSync(join(directory, "bin"), { recursive: true });

    writeFileSync(join(directory, "scripts/update-nix.sh"), scriptSource, { mode: 0o755 });
    writeFileSync(
      join(directory, "scripts/fix-lockfile.mjs"),
      'throw new Error("fix-lockfile.mjs must not run in --check mode");\n',
    );
    writeFileSync(
      join(directory, "flake.lock"),
      JSON.stringify({
        nodes: { nixpkgs: { locked: { owner: "NixOS", repo: "nixpkgs", rev: "abc" } } },
      }),
    );
    const lockContent = JSON.stringify({ lockfileVersion: 3, packages: {} }) + "\n";
    writeFileSync(join(directory, "package-lock.json"), lockContent);
    writeFileSync(join(directory, "bin/nix"), '#!/bin/sh\nprintf "sha256-expectedHash123=\\n"\n', {
      mode: 0o755,
    });

    const env = { ...process.env, PATH: `${join(directory, "bin")}:${process.env.PATH}` };
    const scriptPath = join(directory, "scripts/update-nix.sh");

    writeFileSync(join(directory, "nix/npm-deps.hash"), "sha256-staleHash000=\n");
    const stale = spawnSync("bash", [scriptPath, "--check"], { encoding: "utf8", env });
    assert.notEqual(stale.status, 0);
    assert.match(stale.stdout + stale.stderr, /sha256-staleHash000=/);
    assert.match(stale.stdout + stale.stderr, /sha256-expectedHash123=/);
    assert.match(stale.stdout + stale.stderr, /\.\/scripts\/update-nix\.sh/);
    assert.equal(readFileSync(join(directory, "package-lock.json"), "utf8"), lockContent);

    writeFileSync(join(directory, "nix/npm-deps.hash"), "sha256-expectedHash123=\n");
    const fresh = spawnSync("bash", [scriptPath, "--check"], { encoding: "utf8", env });
    assert.equal(fresh.status, 0, fresh.stdout + fresh.stderr);
    assert.equal(readFileSync(join(directory, "package-lock.json"), "utf8"), lockContent);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("nightly workflow builds signed GPUI macOS and Linux x64 in parallel with Electron", () => {
  const workflowSource = readFileSync(new URL(".github/workflows/nightly.yml", repoRoot), "utf8");
  const parsed = loadWorkflowYaml(".github/workflows/nightly.yml");
  assert.equal(parsed.name, "Nightly");
  assert.deepEqual(parsed.permissions, { contents: "read" });
  assert.equal(parsed.concurrency["cancel-in-progress"], false);
  for (const line of workflowSource.match(/^\s*-?\s*uses:.*$/gm)) {
    assert.match(line, /@[a-f0-9]{40}\s+# /);
  }

  const linuxDepsStep = parsed.jobs["gpui-linux"].steps.find(
    (step) => step.name === "Install Linux GPUI build dependencies",
  );
  assert.ok(linuxDepsStep, "linux deps step exists");
  assert.equal(linuxDepsStep.run, "bash scripts/install-gpui-linux-deps.sh");
  const linuxDeps = readFileSync(new URL("scripts/install-gpui-linux-deps.sh", repoRoot), "utf8");
  assert.match(linuxDeps, /\blibfontconfig-dev\b/);
  assert.match(linuxDeps, /\blibfreetype-dev\b/);

  for (const [jobName, platformDir, buildStepName] of [
    ["gpui-macos", "macos", "Build macOS GPUI app bundle"],
    ["gpui-linux", "linux", "Build, package, and smoke-check Linux x64 GPUI archive"],
  ]) {
    const job = parsed.jobs[jobName];
    assert.deepEqual(job.permissions, { contents: "read" });
    assert.equal(job.needs, "plan");
    const checkoutStep = job.steps.find((step) => step.uses?.startsWith("actions/checkout@"));
    assert.equal(checkoutStep?.with?.ref, "${{ needs.plan.outputs.commit }}");
    const verifyShaStep = job.steps.find(
      (step) => step.name === "Verify checked-out Nightly commit",
    );
    assert.ok(verifyShaStep, `${jobName} verifies checked-out commit`);
    const cacheStep = job.steps.find((step) => step.name === "Cache Cargo and GPUI target");
    assert.ok(cacheStep, `${jobName} cache step exists`);
    assert.match(cacheStep.with.path, new RegExp(`\\.artifacts/gpui/${platformDir}/native-deps`));
    const clearCmakeStep = job.steps.find(
      (step) => step.name === "Clear restored CMake cache before configure",
    );
    assert.ok(clearCmakeStep, `${jobName} clears restored CMakeCache.txt`);
    const buildStep = job.steps.find((step) => step.name === buildStepName);
    assert.equal(
      buildStep?.env?.RN_GPUI_NATIVE_DEPS_CACHE,
      `\${{ github.workspace }}/.artifacts/gpui/${platformDir}/native-deps`,
    );
  }

  const macosJob = parsed.jobs["gpui-macos"];
  assert.match(
    macosJob.outputs.signed_notarized,
    /steps\.signing_secrets\.outputs\.enabled == 'true' && steps\.sign_notarize\.outcome == 'success'/,
  );
  assert.equal(macosJob.outputs.artifact_id, "${{ steps.upload_macos.outputs.artifact-id }}");
  assert.equal(
    parsed.jobs["gpui-linux"].outputs.artifact_id,
    "${{ steps.upload_linux.outputs.artifact-id }}",
  );

  const planJob = parsed.jobs.plan;
  const saveStep = planJob.steps.find((step) => step.name === "Save the draft release");
  assert.ok(saveStep, "save draft release step exists");
  assert.match(saveStep.run, /node scripts\/nightly-release\.mjs find-release/);
  assert.doesNotMatch(saveStep.run, /gh api[^\n]*--jq[^\n]*--arg/);

  const publishJob = parsed.jobs.publish;
  assert.deepEqual(publishJob.needs, [
    "plan",
    "desktop",
    "gpui-macos",
    "gpui-linux",
    "npm",
    "android",
    "ios",
  ]);
  assert.match(publishJob.if, /!cancelled\(\)/);
  const downloads = publishJob.steps.filter((step) =>
    step.uses?.startsWith("actions/download-artifact@"),
  );
  assert.deepEqual(
    downloads.map((step) => step.with["artifact-ids"]),
    ["${{ needs.gpui-macos.outputs.artifact_id }}", "${{ needs.gpui-linux.outputs.artifact_id }}"],
  );
  assert.equal(downloads[0]["continue-on-error"], true);
  assert.equal(downloads[1]["continue-on-error"], true);
  assert.match(downloads[0].if, /needs\.gpui-macos\.outputs\.signed_notarized == 'true'/);
});

test("Nightly iOS passes nightly.json via workflow artifact under least-privilege permissions and gives ASC processing a 60-minute budget", () => {
  const nightlyParsed = loadWorkflowYaml(".github/workflows/nightly.yml");

  const planJob = nightlyParsed.jobs.plan;
  const uploadStateStep = planJob.steps.find((step) =>
    step.uses?.startsWith("actions/upload-artifact@"),
  );
  assert.ok(uploadStateStep, "plan uploads nightly.json as a workflow artifact");
  assert.equal(uploadStateStep.with.path, "nightly/nightly.json");
  assert.equal(uploadStateStep["continue-on-error"], true);
  assert.match(uploadStateStep.if, /steps\.mode\.outputs\.publish == 'true'/);
  assert.match(uploadStateStep.if, /steps\.plan\.outputs\.action == 'build'/);
  assert.match(uploadStateStep.if, /' ios '/);
  assert.ok(planJob.outputs.state_artifact_name, "plan exposes state_artifact_name output");
  assert.equal(planJob.outputs.release_lookup, undefined);

  const iosJob = nightlyParsed.jobs.ios;
  assert.equal(iosJob["timeout-minutes"], 90);
  assert.deepEqual(iosJob.permissions, { contents: "read", packages: "read" });
  const downloadStateStep = iosJob.steps.find((step) =>
    step.uses?.startsWith("actions/download-artifact@"),
  );
  assert.ok(downloadStateStep, "ios downloads nightly.json via workflow artifact");
  assert.equal(downloadStateStep.if, "needs.plan.outputs.action == 'build'");
  assert.equal(downloadStateStep.with.name, "${{ needs.plan.outputs.state_artifact_name }}");
  assert.equal(downloadStateStep.with.path, "nightly");
  for (const step of iosJob.steps) {
    if (typeof step.run === "string") {
      assert.doesNotMatch(
        step.run,
        /gh release download/,
        "ios job must not download nightly.json from a draft release under contents: read",
      );
    }
  }

  const easNightlyParsed = loadWorkflowYaml("packages/app/.eas/workflows/nightly-ios.yml");
  assert.equal(easNightlyParsed.jobs.distribute_ios.params.wait_processing_timeout_seconds, 3600);
  assert.ok(easNightlyParsed.jobs.check_review.outputs.status);
  assert.ok(easNightlyParsed.jobs.check_review.outputs.target_build_number);
  assert.equal(easNightlyParsed.jobs.check_review.outputs.should_build, undefined);
  assert.equal(easNightlyParsed.jobs.check_review.outputs.should_distribute_existing, undefined);

  const distributeExisting = easNightlyParsed.jobs.distribute_existing_ios;
  assert.ok(distributeExisting, "nightly-ios.yml defines distribute_existing_ios recovery job");
  assert.deepEqual(distributeExisting.needs, ["check_review"]);
  assert.equal(
    distributeExisting.env?.APP_BUILD_VERSION,
    "${{ needs.check_review.outputs.target_build_number }}",
  );
  assert.equal(distributeExisting.env?.TESTFLIGHT_CHANGELOG, "${{ inputs.changelog }}");
  const distributeRunStep = distributeExisting.steps.find((step) =>
    step.run?.includes("distribute_existing_nightly_build"),
  );
  assert.ok(distributeRunStep, "distribute_existing_ios invokes Fastlane recovery lane");
  assert.doesNotMatch(distributeRunStep.run, /\$\{\{\s*inputs\.changelog\s*\}\}/);

  const verifyJob = easNightlyParsed.jobs.verify_beta_state;
  assert.deepEqual(verifyJob.after, [
    "check_review",
    "build_ios",
    "distribute_ios",
    "distribute_existing_ios",
  ]);
  assert.equal(verifyJob.needs, undefined);
  for (const [jobId, job] of Object.entries(easNightlyParsed.jobs)) {
    if (typeof job.if === "string") {
      assert.ok(
        job.if.length <= 250,
        `EAS workflow job ${jobId} if condition exceeds 250-char schema limit (${job.if.length})`,
      );
    }
  }
});
