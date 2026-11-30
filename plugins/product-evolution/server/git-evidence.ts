import { execFile as execFileCallback } from "node:child_process";
import { mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { promisify } from "node:util";
import type { EvolutionEvidence, EvolutionRule, EvolutionSkillDraft } from "../shared/contracts.js";

const execFile = promisify(execFileCallback);
const GIT_TIMEOUT_MS = 5_000;
const GIT_DELIVER_TIMEOUT_MS = 60_000;
const MAX_DIFF_PREVIEW_CHARS = 8_000;
const SAFE_SKILL_SLUG = /^[a-z0-9][a-z0-9-]{0,63}$/;

async function runGit(
  cwd: string,
  args: readonly string[],
  options?: { preserveLeadingWhitespace?: boolean; timeoutMs?: number },
): Promise<string | null> {
  try {
    const { stdout } = await execFile("git", [...args], {
      cwd,
      timeout: options?.timeoutMs ?? GIT_TIMEOUT_MS,
      maxBuffer: 2 * 1024 * 1024,
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
    });
    return options?.preserveLeadingWhitespace ? stdout.replace(/\r?\n$/, "") : stdout.trim();
  } catch {
    return null;
  }
}

async function runGitStrict(
  cwd: string,
  args: readonly string[],
  timeoutMs = GIT_DELIVER_TIMEOUT_MS,
): Promise<{ ok: true; stdout: string } | { ok: false; error: string }> {
  try {
    const { stdout } = await execFile("git", [...args], {
      cwd,
      timeout: timeoutMs,
      maxBuffer: 4 * 1024 * 1024,
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
    });
    return { ok: true, stdout: stdout.trim() };
  } catch (err) {
    const e = err as { stderr?: string; stdout?: string; message?: string };
    const detail = (e.stderr || e.stdout || e.message || "git command failed").trim();
    return { ok: false, error: detail.slice(0, 400) };
  }
}

export interface ResolvedProjectIdentity {
  projectKey: string;
  projectName: string;
  isGit: boolean;
}

/**
 * Resolves both regular checkouts and git worktrees to the main repository root
 * so evolved rules, telemetry, and feedback follow the project across worktrees.
 */
async function canonicalPath(target: string): Promise<string> {
  const abs = resolve(target);
  try {
    return await realpath(abs);
  } catch {
    // Walk up to the nearest existing ancestor so macOS symlinks like /tmp -> /private/tmp stay consistent even if the leaf directory was removed.
    const trailing: string[] = [];
    let current = abs;
    while (true) {
      const parent = dirname(current);
      if (parent === current) return abs;
      trailing.unshift(basename(current));
      current = parent;
      try {
        const resolvedParent = await realpath(current);
        return join(resolvedParent, ...trailing);
      } catch {
        // Keep walking up
      }
    }
  }
}

export async function resolveProjectIdentity(cwd: string): Promise<ResolvedProjectIdentity> {
  const normalizedCwd = await canonicalPath(cwd);
  const commonDirRaw = await runGit(normalizedCwd, ["rev-parse", "--git-common-dir"]);
  if (commonDirRaw) {
    const commonDir = await canonicalPath(
      isAbsolute(commonDirRaw) ? commonDirRaw : resolve(normalizedCwd, commonDirRaw),
    );
    if (basename(commonDir) === ".git") {
      const repoRoot = dirname(commonDir);
      return {
        projectKey: repoRoot,
        projectName: basename(repoRoot) || repoRoot,
        isGit: true,
      };
    }
    const topLevel = await runGit(normalizedCwd, ["rev-parse", "--show-toplevel"]);
    if (topLevel) {
      const resolvedTop = await canonicalPath(topLevel);
      return {
        projectKey: resolvedTop,
        projectName: basename(resolvedTop) || resolvedTop,
        isGit: true,
      };
    }
  }
  return {
    projectKey: normalizedCwd,
    projectName: basename(normalizedCwd) || normalizedCwd,
    isGit: false,
  };
}

export interface WorkspaceGitSnapshot {
  evidence: EvolutionEvidence;
  hasChanges: boolean;
  diffPreview: string;
}

export async function resolveDefaultBranch(projectRoot: string): Promise<string | null> {
  const headBranch = await runGit(projectRoot, ["rev-parse", "--abbrev-ref", "HEAD"]);
  if (headBranch && headBranch !== "HEAD") return headBranch;
  const originHead = await runGit(projectRoot, [
    "symbolic-ref",
    "--short",
    "refs/remotes/origin/HEAD",
  ]);
  if (originHead) return originHead.replace(/^origin\//, "");
  for (const candidate of ["main", "master"]) {
    const exists = await runGit(projectRoot, ["rev-parse", "--verify", `refs/heads/${candidate}`]);
    if (exists) return candidate;
  }
  return null;
}

function parsePorcelainChangedFiles(statusOutput: string | null): string[] {
  if (!statusOutput) return [];
  const changedFiles: string[] = [];
  for (const rawLine of statusOutput.split(/\r?\n/)) {
    if (!rawLine.trim()) continue;
    const filePart = rawLine.length > 3 ? rawLine.slice(3).trim() : rawLine.trim();
    const arrowIndex = filePart.lastIndexOf(" -> ");
    const normalizedFile = arrowIndex !== -1 ? filePart.slice(arrowIndex + 4).trim() : filePart;
    if (normalizedFile) changedFiles.push(normalizedFile);
  }
  return changedFiles;
}

async function collectBranchAheadChanges(
  cwd: string,
  branch: string | null,
  baseBranch: string | null,
): Promise<{ files: string[]; diffStat: string | null; diff: string }> {
  if (!baseBranch || !branch || branch === "HEAD" || branch === baseBranch) {
    return { files: [], diffStat: null, diff: "" };
  }
  const aheadCountRaw = await runGit(cwd, ["rev-list", "--count", `${baseBranch}..HEAD`]);
  const aheadCount = aheadCountRaw ? Number.parseInt(aheadCountRaw, 10) : 0;
  if (aheadCount <= 0) return { files: [], diffStat: null, diff: "" };

  const [branchFilesRaw, branchStat, branchDiff] = await Promise.all([
    runGit(cwd, ["diff", "--name-only", `${baseBranch}...HEAD`]),
    runGit(cwd, ["diff", "--stat", `${baseBranch}...HEAD`]),
    runGit(cwd, ["diff", `${baseBranch}...HEAD`]),
  ]);
  const files = (branchFilesRaw ?? "")
    .split(/\r?\n/)
    .map((file) => file.trim())
    .filter(Boolean);
  return { files, diffStat: branchStat || null, diff: (branchDiff ?? "").trim() };
}

export async function collectWorkspaceEvidence(
  cwd: string,
  options?: { baseBranch?: string | null },
): Promise<WorkspaceGitSnapshot> {
  const [branch, commitSha, statusOutput, diffStat, diffHead] = await Promise.all([
    runGit(cwd, ["rev-parse", "--abbrev-ref", "HEAD"]),
    runGit(cwd, ["rev-parse", "HEAD"]),
    runGit(cwd, ["status", "--porcelain=v1"], { preserveLeadingWhitespace: true }),
    runGit(cwd, ["diff", "--stat", "HEAD"]),
    runGit(cwd, ["diff", "HEAD"]),
  ]);

  const changedFiles = parsePorcelainChangedFiles(statusOutput);
  const baseBranch = options?.baseBranch?.trim() || null;
  const ahead = await collectBranchAheadChanges(cwd, branch, baseBranch);
  for (const file of ahead.files) {
    if (!changedFiles.includes(file)) changedFiles.push(file);
  }

  const effectiveDiffStat = diffStat || ahead.diffStat;
  const effectiveDiff = (diffHead ?? "").trim() || ahead.diff;
  const diffPreview =
    effectiveDiff.length > MAX_DIFF_PREVIEW_CHARS
      ? `${effectiveDiff.slice(0, MAX_DIFF_PREVIEW_CHARS - 1)}…`
      : effectiveDiff;

  const hasChanges = changedFiles.length > 0 || Boolean(effectiveDiffStat?.trim());

  return {
    hasChanges,
    diffPreview,
    evidence: {
      branch: branch || null,
      commitSha: commitSha || null,
      changedFiles: changedFiles.slice(0, 40),
      diffStat: effectiveDiffStat,
      previewUrl: null,
      checks: [],
      artifacts: [],
    },
  };
}

export type DeliverBranchResult =
  | {
      ok: true;
      targetBranch: string;
      sourceBranch: string;
      commitSha: string;
      pushed: boolean;
      hasRemote: boolean;
      mergedFromWorktree: boolean;
      mergedViaTempWorktree?: boolean;
    }
  | {
      ok: false;
      stage: "inspect" | "commit" | "merge" | "push";
      sourceBranch: string | null;
      targetBranch: string | null;
      error: string;
    };

function buildCommitMessage(title: string): string {
  const cleaned = title
    .replace(/^已修复\s*·\s*/, "")
    .replace(/[\r\n]+/g, " ")
    .trim();
  const concise = cleaned.length > 72 ? `${cleaned.slice(0, 71)}…` : cleaned;
  return concise ? `fix: ${concise}` : "fix: product evolution auto-fix";
}

async function ensureWorktreeCommitted(
  worktreeDir: string,
  commitTitle: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const dirty = await runGit(worktreeDir, ["status", "--porcelain=v1"], {
    preserveLeadingWhitespace: true,
  });
  if (!dirty?.trim()) return { ok: true };
  const staged = await runGitStrict(worktreeDir, ["add", "-A"]);
  if (!staged.ok) return { ok: false, error: `暂存改动失败：${staged.error}` };
  const committed = await runGitStrict(worktreeDir, [
    "commit",
    "-m",
    buildCommitMessage(commitTitle),
  ]);
  if (!committed.ok) return { ok: false, error: `自动提交失败：${committed.error}` };
  return { ok: true };
}

async function resolvePrimaryRemote(projectRoot: string): Promise<string | null> {
  const remotesRaw = await runGit(projectRoot, ["remote"]);
  const remotes = (remotesRaw ?? "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (remotes.length === 0) return null;
  return remotes.includes("origin") ? "origin" : remotes[0]!;
}

async function pushBranchToRemote(
  projectRoot: string,
  targetBranch: string,
  remoteName: string | null,
): Promise<{ ok: true; pushed: boolean; hasRemote: boolean } | { ok: false; error: string }> {
  if (!remoteName) {
    return { ok: true, pushed: false, hasRemote: false };
  }
  const upstream = await runGit(projectRoot, [
    "rev-parse",
    "--abbrev-ref",
    "--symbolic-full-name",
    "@{u}",
  ]);
  const pushArgs = upstream
    ? ["push", remoteName, targetBranch]
    : ["push", "-u", remoteName, targetBranch];
  const pushed = await runGitStrict(projectRoot, pushArgs);
  if (!pushed.ok) return { ok: false, error: `推送到远端失败：${pushed.error}` };
  return { ok: true, pushed: true, hasRemote: true };
}

async function deliverViaTemporaryWorktree(input: {
  rootPath: string;
  remoteName: string;
  sourceBranch: string;
  targetBranch: string;
}): Promise<DeliverBranchResult> {
  const { rootPath, remoteName, sourceBranch, targetBranch } = input;
  const remoteRef = `refs/remotes/${remoteName}/${targetBranch}`;
  const hasRemoteRef = Boolean(await runGit(rootPath, ["rev-parse", "--verify", remoteRef]));
  const baseRef = hasRemoteRef ? `${remoteName}/${targetBranch}` : targetBranch;
  const tempDir = await mkdtemp(join(tmpdir(), "clawmuse-evo-deliver-"));

  try {
    const added = await runGitStrict(rootPath, ["worktree", "add", "--detach", tempDir, baseRef]);
    if (!added.ok) {
      return {
        ok: false,
        stage: "merge",
        sourceBranch,
        targetBranch,
        error: `创建临时合并工作区失败：${added.error}`,
      };
    }

    const merged = await runGitStrict(tempDir, ["merge", "--no-edit", sourceBranch]);
    if (!merged.ok) {
      await runGitStrict(tempDir, ["merge", "--abort"]);
      return {
        ok: false,
        stage: "merge",
        sourceBranch,
        targetBranch,
        error: `合入远端 ${targetBranch} 时发生冲突，已中止合并并保留分支 ${sourceBranch}：${merged.error}`,
      };
    }

    const commitSha = (await runGit(tempDir, ["rev-parse", "HEAD"])) ?? "";
    const pushed = await runGitStrict(tempDir, [
      "push",
      remoteName,
      `HEAD:refs/heads/${targetBranch}`,
    ]);
    if (!pushed.ok) {
      return {
        ok: false,
        stage: "push",
        sourceBranch,
        targetBranch,
        error: `推送到远端失败：${pushed.error}`,
      };
    }

    return {
      ok: true,
      targetBranch,
      sourceBranch,
      commitSha,
      pushed: true,
      hasRemote: true,
      mergedFromWorktree: true,
      mergedViaTempWorktree: true,
    };
  } finally {
    await runGitStrict(rootPath, ["worktree", "remove", "--force", tempDir], GIT_TIMEOUT_MS);
    await rm(tempDir, { recursive: true, force: true }).catch(() => {});
  }
}

/**
 * Commits any remaining edits in the fix worktree, merges the feature branch into
 * the main repository's active branch (using a temporary detached worktree when
 * the main checkout has unrelated local edits), and pushes to the configured remote.
 */
export async function deliverWorktreeBranchToMain(input: {
  projectRoot: string;
  worktreeDir: string;
  commitTitle: string;
}): Promise<DeliverBranchResult> {
  const rootPath = await canonicalPath(input.projectRoot);
  const worktreePath = await canonicalPath(input.worktreeDir);
  const [sourceBranch, targetBranch, remoteName] = await Promise.all([
    runGit(worktreePath, ["rev-parse", "--abbrev-ref", "HEAD"]),
    resolveDefaultBranch(rootPath),
    resolvePrimaryRemote(rootPath),
  ]);
  if (!sourceBranch || sourceBranch === "HEAD" || !targetBranch) {
    return {
      ok: false,
      stage: "inspect",
      sourceBranch,
      targetBranch,
      error: "无法识别当前修复分支或主分支（可能处于分离 HEAD 状态）",
    };
  }

  const commitResult = await ensureWorktreeCommitted(worktreePath, input.commitTitle);
  if (!commitResult.ok) {
    return {
      ok: false,
      stage: "commit",
      sourceBranch,
      targetBranch,
      error: commitResult.error,
    };
  }

  if (remoteName) {
    await runGitStrict(rootPath, ["fetch", remoteName, targetBranch]);
  }

  const isSeparateBranch = worktreePath !== rootPath && sourceBranch !== targetBranch;
  if (isSeparateBranch) {
    const mainDirty = await runGit(rootPath, ["status", "--porcelain=v1"], {
      preserveLeadingWhitespace: true,
    });
    if (mainDirty?.trim()) {
      if (remoteName) {
        return deliverViaTemporaryWorktree({
          rootPath,
          remoteName,
          sourceBranch,
          targetBranch,
        });
      }
      return {
        ok: false,
        stage: "merge",
        sourceBranch,
        targetBranch,
        error: `主工作区存在未提交改动且未配置远端仓库，已保留修复提交在分支 ${sourceBranch}`,
      };
    }
    if (remoteName) {
      const remoteRef = `refs/remotes/${remoteName}/${targetBranch}`;
      if (await runGit(rootPath, ["rev-parse", "--verify", remoteRef])) {
        await runGitStrict(rootPath, ["merge", "--ff-only", `${remoteName}/${targetBranch}`]);
      }
    }
    const merged = await runGitStrict(rootPath, ["merge", "--no-edit", sourceBranch]);
    if (!merged.ok) {
      await runGitStrict(rootPath, ["merge", "--abort"]);
      return {
        ok: false,
        stage: "merge",
        sourceBranch,
        targetBranch,
        error: `合入 ${targetBranch} 时发生冲突，已中止合并并保留分支 ${sourceBranch}：${merged.error}`,
      };
    }
  }

  const commitSha = (await runGit(rootPath, ["rev-parse", "HEAD"])) ?? "";
  const pushResult = await pushBranchToRemote(rootPath, targetBranch, remoteName);
  if (!pushResult.ok) {
    return {
      ok: false,
      stage: "push",
      sourceBranch,
      targetBranch,
      error: pushResult.error,
    };
  }

  return {
    ok: true,
    targetBranch,
    sourceBranch,
    commitSha,
    pushed: pushResult.pushed,
    hasRemote: pushResult.hasRemote,
    mergedFromWorktree: isSeparateBranch,
    mergedViaTempWorktree: false,
  };
}

export async function deleteMergedLocalBranch(
  projectRoot: string,
  branch: string,
  options?: { force?: boolean },
): Promise<void> {
  if (!branch || branch === "HEAD") return;
  await runGitStrict(projectRoot, ["branch", options?.force ? "-D" : "-d", branch], GIT_TIMEOUT_MS);
}

async function readIfExists(filePath: string, maxChars = 4_000): Promise<string | null> {
  try {
    const info = await stat(filePath);
    if (!info.isFile()) return null;
    const text = await readFile(filePath, "utf8");
    const trimmed = text.trim();
    if (!trimmed) return null;
    return trimmed.length > maxChars ? `${trimmed.slice(0, maxChars - 1)}…` : trimmed;
  } catch {
    return null;
  }
}

export async function detectProjectContext(projectRoot: string): Promise<{
  journeys: string | null;
  packageScripts: string | null;
  agentsGuide: string | null;
}> {
  const [journeys, packageJsonRaw, agentsGuide] = await Promise.all([
    readIfExists(join(projectRoot, ".clawmuse", "journeys.md"), 4_000),
    readIfExists(join(projectRoot, "package.json"), 3_000),
    readIfExists(join(projectRoot, "AGENTS.md"), 2_500),
  ]);

  let packageScripts: string | null = null;
  if (packageJsonRaw) {
    try {
      const parsed = JSON.parse(packageJsonRaw) as {
        name?: string;
        scripts?: Record<string, string>;
      };
      if (parsed.scripts && Object.keys(parsed.scripts).length > 0) {
        packageScripts = Object.entries(parsed.scripts)
          .slice(0, 20)
          .map(([key, value]) => `- \`${key}\`: ${value}`)
          .join("\n");
      }
    } catch {
      packageScripts = null;
    }
  }

  return { journeys, packageScripts, agentsGuide };
}

export async function syncProjectRulesFile(
  projectRoot: string,
  rules: readonly EvolutionRule[],
): Promise<{ filePath: string; ruleCount: number }> {
  const targetDir = join(projectRoot, ".clawmuse");
  const filePath = join(targetDir, "evolution-rules.md");
  await mkdir(targetDir, { recursive: true });

  const enabled = rules.filter((rule) => rule.enabled);
  const lines: string[] = [
    "# ClawMuse 自进化项目规则",
    "",
    "> 由产品自进化引擎维护，自动同步给当前项目的所有编码 Agent。可随时通过插件回滚或调整。",
    "",
  ];
  if (enabled.length === 0) {
    lines.push("当前暂无启用的进化规则。");
  } else {
    for (const rule of enabled) {
      const scopeTag = rule.scope === "global" ? "全局" : "项目";
      lines.push(`## [${scopeTag} · ${rule.category}] ${rule.title}`);
      lines.push(rule.ruleText);
      if (rule.rationale.trim()) {
        lines.push(`- 依据：${rule.rationale.trim()}`);
      }
      lines.push("");
    }
  }
  await writeFile(filePath, `${lines.join("\n").trimEnd()}\n`, "utf8");
  return { filePath, ruleCount: enabled.length };
}

export function sanitizeSkillSlug(raw: string): string {
  const normalized = raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
  if (SAFE_SKILL_SLUG.test(normalized)) return normalized;
  return "evolved-skill";
}

export async function exportSkillFile(
  projectRoot: string,
  skill: EvolutionSkillDraft,
): Promise<string> {
  const slug = sanitizeSkillSlug(skill.slug || skill.title);
  const skillDir = join(projectRoot, ".agents", "skills", slug);
  const filePath = join(skillDir, "SKILL.md");
  await mkdir(skillDir, { recursive: true });
  await writeFile(filePath, `${skill.content.trimEnd()}\n`, "utf8");
  return filePath;
}
