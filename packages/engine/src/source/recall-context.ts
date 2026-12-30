import type { ToolDefinition } from "./tools/types.js";

/** 折叠出上下文的单条工具结果原文。 */
export interface FoldedToolResult {
  toolCallId: string;
  toolName: string;
  argsSummary: string;
  content: string;
}

/** 原文归档通道：按会话绑定，只存本线程产生过的结果；写失败返回 false。 */
export interface ToolResultArchive {
  save: (entry: FoldedToolResult) => boolean;
  get: (toolCallId: string) => FoldedToolResult | undefined;
}

/** recall_context 单次返回的默认与最大字符数。 */
export const RECALL_DEFAULT_CHARS = 4_000;
export const RECALL_MAX_CHARS = 8_000;

/** 折叠后留在上下文里的占位说明：给出 ref、原工具与参数、原字数，指向 recall_context。 */
export function foldedWithRefContent(content: string, ref: string, toolName: string, argsSummary: string): string {
  const head = (content.split("\n")[0] ?? "").slice(0, 120);
  const lines = content.split("\n").filter((line) => line.trim()).length;
  return `${head}\n…（${toolName}${argsSummary ? ` ${argsSummary}` : ""} 的结果共 ${lines} 行、${content.length} 字符，已折叠省窗口，原文已存为 ref="${ref}"。需要细节时用 recall_context(ref="${ref}") 分段取回；不要用同样的参数再调一次原工具。）`;
}

/** 按字符区间切出归档原文的一段；offset 越界或 ref 不存在都显式说明。 */
export function recallSlice(entry: FoldedToolResult, offsetRaw?: number, maxCharsRaw?: number): { text: string; ok: boolean } {
  const offset = Math.max(0, Math.floor(offsetRaw ?? 0));
  const maxChars = Math.min(RECALL_MAX_CHARS, Math.max(200, Math.floor(maxCharsRaw ?? RECALL_DEFAULT_CHARS)));
  const total = entry.content.length;
  if (offset >= total) {
    return { text: `ref="${entry.toolCallId}" 共 ${total} 字符，offset=${offset} 已超出末尾，请改用更小的 offset。`, ok: false };
  }
  const end = Math.min(total, offset + maxChars);
  const more = end < total ? `（后面还有 ${total - end} 字符，继续读取用 offset=${end}）` : "（已到末尾）";
  return {
    text: `[已取回 ref="${entry.toolCallId}" 原文 · ${entry.toolName}${entry.argsSummary ? ` ${entry.argsSummary}` : ""} · 第 ${offset + 1}-${end} / ${total} 字符${more}]\n${entry.content.slice(offset, end)}`,
    ok: true
  };
}

export const RECALL_CONTEXT_DEFINITION: ToolDefinition = {
  name: "recall_context",
  summary: "按 ref 取回本会话之前折叠掉的工具结果原文，可按字符偏移分段读。",
  tags: ["context", "recall", "archive"],
  schema: {
    type: "object",
    properties: {
      ref: { type: "string", description: "折叠占位说明里给出的 ref（调用 id）" },
      offset: { type: "integer", minimum: 0, description: `起始字符位置（从 0 开始），默认 0` },
      maxChars: { type: "integer", minimum: 200, maximum: RECALL_MAX_CHARS, description: `本次最多取多少字符，默认 ${RECALL_DEFAULT_CHARS}，上限 ${RECALL_MAX_CHARS}` }
    },
    required: ["ref"]
  },
  exposure: "always",
  effect: "read",
  origin: { kind: "internal" },
  scope: "all",
  available: (ctx) => Boolean(ctx.recall),
  describe: (args) => ({ label: `取回折叠原文 ${(args as { ref?: string })?.ref ?? ""}`.trim() }),
  invoke: (args, ctx) => {
    const { ref } = args as { ref: string };
    const { offset, maxChars } = args as { offset?: number; maxChars?: number };
    if (!ctx.recall) return { text: "这一轮没有开放折叠原文的取回。", ok: false };
    const slice = ctx.recall(ref, offset, maxChars);
    return { text: slice.text, ok: slice.ok, detail: slice.ok ? "已取回折叠原文" : "取回未命中" };
  }
};
