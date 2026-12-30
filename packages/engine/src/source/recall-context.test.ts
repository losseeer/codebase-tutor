import { describe, expect, it } from "vitest";

import type { LlmMessage } from "../application/port/llm-provider.js";
import { RECALL_CONTEXT_DEFINITION, foldedWithRefContent, recallSlice, type FoldedToolResult } from "./recall-context.js";
import { compactTurnContext } from "./tool-loop.js";

describe("recall_context 与带引用的折叠", () => {
  const original = "文件 a.ts（第 1-3 行）：\n" + "line-content-0123456789\n".repeat(50);
  const body = (ref: string): FoldedToolResult => ({ toolCallId: ref, toolName: "read_file", argsSummary: `{"path":"${ref}.ts"}`, content: original });

  it("占位带 ref、原工具与参数、字数与 recall_context 指引", () => {
    const text = foldedWithRefContent(original, "call-1", "read_file", '{"path":"a.ts"}');
    expect(text).toContain('ref="call-1"');
    expect(text).toContain("read_file");
    expect(text).toContain('recall_context(ref="call-1")');
    expect(text).toContain(`${original.length} 字符`);
    expect(text).toContain("不要用同样的参数再调一次原工具");
    expect(text.length).toBeLessThan(600);
  });

  it("recallSlice 按字符偏移分段取原文；offset 越界返回 ok=false 与提示", () => {
    const entry = body("r1");
    const first = recallSlice(entry, 0, 200);
    expect(first.ok).toBe(true);
    expect(first.text.endsWith(original.slice(0, 200))).toBe(true);
    expect(first.text).toContain(`offset=200`);
    const rest = recallSlice(entry, 200, 200);
    expect(rest.text.endsWith(original.slice(200, 400))).toBe(true);
    expect(recallSlice(entry, 999_999, 100)).toMatchObject({ ok: false });
    expect(recallSlice(entry, 999_999, 100).text).toContain("超出末尾");
  });

  it("compactTurnContext 有 archive 时归档原文并写 ref 占位；无 archive 保持旧折叠文案", () => {
    const store = new Map<string, FoldedToolResult>();
    const messages: LlmMessage[] = Array.from({ length: 5 }, (_, index) => [
      { role: "assistant" as const, content: "", toolCalls: [{ id: `c${index}`, name: "read_file", argumentsJson: JSON.stringify({ path: `f${index}.ts` }) }] },
      { role: "tool" as const, toolCallId: `c${index}`, content: original }
    ]).flat();
    compactTurnContext(messages, { window: 1_000, archive: { save: (e) => { store.set(e.toolCallId, e); return true; }, get: (id) => store.get(id) } });
    const tools = messages.filter((m) => m.role === "tool");
    expect(tools[0]!.content).toContain('recall_context(ref="c0")');
    expect(store.get("c0")!.content).toBe(original);
    expect(store.get("c1")!.content).toBe(original);
    // 最近两轮未折
    expect(tools[3]!.content).toBe(original);
    expect(tools[4]!.content).toBe(original);

    const legacy: LlmMessage[] = messages.map((m) => ({ ...m }));
    compactTurnContext(legacy, { window: 1_000 });
    // 已被折的不重复折；这里重新构造无 archive 的折叠验证兼容
    const plain: LlmMessage[] = Array.from({ length: 4 }, (_, index) => [
      { role: "assistant" as const, content: "", toolCalls: [{ id: `x${index}`, name: "read_file", argumentsJson: "{}" }] },
      { role: "tool" as const, toolCallId: `x${index}`, content: original }
    ]).flat();
    compactTurnContext(plain, { window: 1_000 });
    expect(plain[1]!.content).toContain("不要用同样的参数再调一次；要结构细节用 query_facts");
  });

  it("归档写入失败时不折叠该条，避免原文无处可查", () => {
    let attempts = 0;
    const messages: LlmMessage[] = Array.from({ length: 4 }, (_, index) => [
      { role: "assistant" as const, content: "", toolCalls: [{ id: `k${index}`, name: "read_file", argumentsJson: "{}" }] },
      { role: "tool" as const, toolCallId: `k${index}`, content: original }
    ]).flat();
    compactTurnContext(messages, { window: 1_000, archive: { save: () => { attempts += 1; return false; }, get: () => undefined } });
    expect(attempts, "确实有走到折叠归档的分支").toBeGreaterThan(0);
    expect(messages[1]!.content).toBe(original);
  });

  it("工具定义把取回委托给 ctx.recall，ref 未命中回 ok=false", async () => {
    const hit = await RECALL_CONTEXT_DEFINITION.invoke({ ref: "r1", offset: 5, maxChars: 50 }, { scope: "map", recall: (ref, offset, maxChars) => recallSlice(body(ref), offset, maxChars) });
    expect(hit.ok).toBe(true);
    expect(hit.text).toContain(original.slice(5, 55));
    const miss = await RECALL_CONTEXT_DEFINITION.invoke({ ref: "nope" }, { scope: "map", recall: () => ({ text: "找不到", ok: false }) });
    expect(miss.ok).toBe(false);
  });
});
