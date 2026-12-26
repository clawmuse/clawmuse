import os from "node:os";
import path from "node:path";

function readFlagValue(
  args: readonly string[] | undefined,
  names: readonly string[],
): string | undefined {
  if (!args) return undefined;
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]!;
    for (const name of names) {
      if (arg === name) {
        const next = args[i + 1];
        if (next && !next.startsWith("-")) return next;
      }
      if (arg.startsWith(`${name}=`)) return arg.slice(name.length + 1);
    }
  }
  return undefined;
}

export function resolveAntigravityDataDir(
  env: Readonly<Record<string, string | undefined>>,
  args?: readonly string[],
): string {
  const flag = readFlagValue(args, ["--app-data-dir", "--app_data_dir"])?.trim();
  if (flag) return path.resolve(flag);

  const explicit = env.ANTIGRAVITY_EXECUTABLE_DATA_DIR?.trim();
  if (explicit) return path.resolve(explicit);

  const home = env.HOME?.trim() || env.USERPROFILE?.trim() || os.homedir();
  const relDir = env.ANTIGRAVITY_CONFIG_REL_DIR?.trim() || "antigravity-cli";
  return path.resolve(home, ".gemini", relDir);
}

export function resolveConversationTranscriptPath(dataDir: string, conversationId: string): string {
  return path.join(
    dataDir,
    "brain",
    conversationId,
    ".system_generated",
    "logs",
    "transcript.jsonl",
  );
}

export function resolveConversationDatabasePath(dataDir: string, conversationId: string): string {
  return path.join(dataDir, "conversations", `${conversationId}.db`);
}

export function unrefTimer(timer: unknown): void {
  if (
    typeof timer === "object" &&
    timer !== null &&
    "unref" in timer &&
    typeof timer.unref === "function"
  ) {
    timer.unref();
  }
}
