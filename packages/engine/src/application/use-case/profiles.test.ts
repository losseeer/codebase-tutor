import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { activateProfileUseCase, testProfileUseCase } from "./profiles.js";

describe("配置切换", () => {
  it("不存在的配置报 not-found", async () => {
    const result = await activateProfileUseCase("p_missing");
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.failure).toBe("not-found");
  });

  it("配置不完整时预检失败且不切换", async () => {
    const result = await activateProfileUseCase("p_none");
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.message).toContain("不存在");
    expect(deleteProfileUseCase("p_none").ok).toBe(false);
  });
});

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { captureCurrentProfileUseCase, deleteProfileUseCase, listProfilesUseCase, saveProfileUseCase } from "./profiles.js";
import { llmProfileStore, llmRuntime } from "../../infrastructure/composition-root.js";

describe("配置增删的一致性", () => {
  let dir = "";
  const saved = { profiles: process.env.TUTOR_LLM_PROFILES_FILE, settings: process.env.TUTOR_LLM_SETTINGS_FILE, meta: process.env.TUTOR_PROFILE_META_FILE };

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "tutor-profiles-"));
    process.env.TUTOR_LLM_PROFILES_FILE = join(dir, "profiles.json");
    process.env.TUTOR_LLM_SETTINGS_FILE = join(dir, "settings.json");
    process.env.TUTOR_PROFILE_META_FILE = join(dir, "profile-meta.json");
  });
  afterEach(() => {
    for (const [key, value] of [["TUTOR_LLM_PROFILES_FILE", saved.profiles], ["TUTOR_LLM_SETTINGS_FILE", saved.settings], ["TUTOR_PROFILE_META_FILE", saved.meta]] as const) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    rmSync(dir, { recursive: true, force: true });
  });

  it("重名被拒；删到最后一套也被拒", () => {
    expect(captureCurrentProfileUseCase("主力").ok).toBe(true);
    expect(captureCurrentProfileUseCase("主力")).toMatchObject({ ok: false, failure: "invalid" });
    expect(deleteProfileUseCase(listProfilesUseCase().profiles[0].id)).toMatchObject({ ok: false, failure: "invalid" });
  });

  it("删当前配置后 activeId 置空，运行时一并清空", () => {
    captureCurrentProfileUseCase("甲");
    const second = saveProfileUseCase({ name: "乙", provider: "openai-compatible", model: "m", baseUrl: "https://x/v1" });
    expect(second.ok).toBe(true);
    const active = listProfilesUseCase().activeId;
    llmRuntime.setLlmRuntimeSettings({ provider: "openai-compatible", model: "m", baseUrl: "https://x/v1", apiKey: "k" });

    expect(deleteProfileUseCase(active).ok).toBe(true);
    expect(listProfilesUseCase().activeId).toBe("");
    expect(llmRuntime.getLlmRuntimeSettings().model).toBe("");
    expect(llmProfileStore.readProfileFile().profiles.length).toBe(1);
  });
});

import { describeError } from "@codebase-tutor/platform";

describe("网络错误原因", () => {
  it("带出底层 cause 的 code 与说明；没有 cause 就用原消息", () => {
    const withCause = Object.assign(new Error("fetch failed"), { cause: { code: "ENOTFOUND", message: "getaddrinfo ENOTFOUND maas.example.com" } });
    expect(describeError(withCause)).toBe("fetch failed: getaddrinfo ENOTFOUND maas.example.com（ENOTFOUND）");
    expect(describeError(Object.assign(new Error("fetch failed"), { cause: { code: "ECONNREFUSED" } }))).toBe("fetch failed（ECONNREFUSED）");
    expect(describeError(new Error("fetch failed"))).toBe("fetch failed");
    expect(describeError(new Error("bad port"))).toContain("端口被禁止");
  });
});


describe("测试连接对固定参数模型的处理", () => {
  it("kimi-k3 预检：轻量探活不发思考字段、不套 16000 输出下限，正文被思考吃空也算连通", async () => {
    const dir = mkdtempSync(join(tmpdir(), "tutor-preflight-"));
    const savedLog = process.env.TUTOR_LLM_LOG;
    process.env.TUTOR_LLM_LOG = join(dir, "llm.log");
    let captured: Record<string, unknown> | undefined;
    vi.stubGlobal("fetch", vi.fn(async (_url: unknown, init?: RequestInit) => {
      captured = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return new Response(JSON.stringify({ choices: [{ message: { content: "", reasoning_content: "思考中" }, finish_reason: "length" }] }), { status: 200, headers: { "content-type": "application/json" } });
    }));
    try {
      const result = await testProfileUseCase({ provider: "openai-compatible", model: "kimi-k3", baseUrl: "https://kimi.example.com/v1", apiKey: "fixture-key" });
      expect(result, "端点已响应但正文被截断为空，仍应判连通").toEqual({ ok: true });
      expect(captured?.max_tokens, "探活直接发最小预算，不被 K3 的 16000 下限抬高").toBe(16);
      expect(captured?.temperature, "固定温度模型不能显式传 temperature").toBeUndefined();
      expect(captured?.thinking).toBeUndefined();
      expect(captured?.reasoning_effort).toBeUndefined();
    } finally {
      vi.unstubAllGlobals();
      if (savedLog === undefined) delete process.env.TUTOR_LLM_LOG;
      else process.env.TUTOR_LLM_LOG = savedLog;
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
