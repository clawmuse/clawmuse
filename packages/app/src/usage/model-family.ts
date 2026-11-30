export type UsageModelFamilyId =
  | "gemini"
  | "gpt"
  | "claude"
  | "qwen"
  | "deepseek"
  | "glm"
  | "kimi"
  | "minimax"
  | "grok"
  | "llama"
  | "other";

export interface UsageModelFamilyInfo {
  id: UsageModelFamilyId;
  label: string;
  color: string;
  gradient?: readonly string[];
}

const PAREN_EFFORT_SUFFIX_PATTERN =
  /\s*\((?:minimal|low|medium|high|xhigh|extra[\s-]?high|max|thinking)(?:[\s,/]+(?:minimal|low|medium|high|xhigh|extra[\s-]?high|max|thinking))*\)\s*$/iu;

const HYPHEN_EFFORT_SUFFIX_PATTERN = /-(?:minimal|low|medium|high|xhigh|thinking)$/iu;

export const GEMINI_BRAND_GRADIENT: readonly string[] = [
  "#1BA1E3",
  "#4285F4",
  "#9B72CB",
  "#F06292",
];

interface FamilyRule {
  id: Exclude<UsageModelFamilyId, "other">;
  label: string;
  color: string;
  gradient?: readonly string[];
  pattern: RegExp;
}

// Official brand colors for high visual distinction across light and dark themes.
const MODEL_FAMILY_RULES: readonly FamilyRule[] = [
  {
    id: "claude",
    label: "Claude",
    color: "#D97757",
    pattern: /\b(?:claude[\d.]*|opus|sonnet|haiku|fable)\b/iu,
  },
  {
    id: "gemini",
    label: "Gemini",
    color: "#4285F4",
    gradient: GEMINI_BRAND_GRADIENT,
    pattern: /\b(?:gemini[\d.]*|orchestrator|antigravity)\b/iu,
  },
  {
    id: "gpt",
    label: "GPT",
    color: "#10A37F",
    pattern: /\b(?:gpt[\d.]*|chatgpt|codex|openai|o[134](?:-(?:mini|pro|preview))?)\b/iu,
  },
  {
    id: "qwen",
    label: "Qwen",
    color: "#7B5CFF",
    gradient: ["#5B39EF", "#9E5CF2"],
    pattern: /\b(?:qwen[\d.]*|qwq[\d.]*)\b/iu,
  },
  {
    id: "deepseek",
    label: "DeepSeek",
    color: "#4D6BFE",
    pattern: /\bdeepseek[a-z0-9]*\b/iu,
  },
  {
    id: "glm",
    label: "GLM",
    color: "#0EA5E9",
    pattern: /\b(?:chat)?glm[\d.]*\b/iu,
  },
  {
    id: "kimi",
    label: "Kimi",
    color: "#AC33F2",
    pattern: /\b(?:kimi[\d.]*|moonshot)\b/iu,
  },
  {
    id: "minimax",
    label: "MiniMax",
    color: "#FF4D6D",
    gradient: ["#FF5530", "#EA5EC1"],
    pattern: /\b(?:minimax[\d.]*|abab[\d.]*)\b/iu,
  },
  {
    id: "grok",
    label: "Grok",
    color: "#F59E0B",
    pattern: /\bgrok[\d.]*\b/iu,
  },
  {
    id: "llama",
    label: "Llama",
    color: "#0081FB",
    pattern: /\bllama[\d.]*\b/iu,
  },
];

export function stripModelEffortSuffix(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) return name;
  const withoutParen = trimmed.replace(PAREN_EFFORT_SUFFIX_PATTERN, "").trim();
  const normalized = withoutParen.replace(HYPHEN_EFFORT_SUFFIX_PATTERN, "").trim();
  return normalized || trimmed;
}

export function resolveModelFamily(name: string, isZh: boolean): UsageModelFamilyInfo {
  const normalized = stripModelEffortSuffix(name);
  for (const rule of MODEL_FAMILY_RULES) {
    if (rule.pattern.test(normalized)) {
      return {
        id: rule.id,
        label: rule.label,
        color: rule.color,
        ...(rule.gradient ? { gradient: rule.gradient } : {}),
      };
    }
  }
  return {
    id: "other",
    label: isZh ? "其他" : "Other",
    color: "#EAB308",
  };
}
