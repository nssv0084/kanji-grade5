import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { costMicroUsd, DEFAULT_SETTINGS, PRICES } from "../../shared/generation/cost";

const create = vi.hoisted(() => vi.fn());
const recordUsage = vi.hoisted(() => vi.fn());
vi.mock("@anthropic-ai/sdk", () => ({
  default: class {
    beta = { messages: { create } };
  },
}));
vi.mock("@aws-sdk/client-secrets-manager", () => ({
  SecretsManagerClient: class {
    send = async () => ({ SecretString: ["sk", "ant", "dummy"].join("-") });
  },
  GetSecretValueCommand: class {},
}));
vi.mock("../src/lib/usage", () => ({ recordUsage }));

import { askStructured, RefusalError } from "../src/lib/claude";

const usage = { input_tokens: 10, output_tokens: 5 };
const reply = (stop_reason: string, ...texts: string[]) => ({
  model: "claude-opus-5-6",
  stop_reason,
  usage,
  content: texts.map((text) => ({ type: "text", text })),
});
const ask = () => askStructured({ model: "claude-opus-5-6", system: "s", prompt: "p", schema: z.object({ a: z.number() }), purpose: "test" });

beforeEach(() => {
  create.mockReset();
  recordUsage.mockReset().mockResolvedValue(0);
});

describe("AI の応答の読み取り", () => {
  it("[GEN-02] 決まった形の応答を読み取る", async () => {
    create.mockResolvedValue(reply("end_turn", '{"a":1}'));
    await expect(ask()).resolves.toEqual({ a: 1 });
    expect(create.mock.calls[0][0]).toMatchObject({ model: "claude-opus-5-6", output_config: { effort: "medium", format: { type: "json_schema" } } });
  });

  it.each([
    ["形に合わずに止まった", reply("schema_enforcement_failed", '{"a":')],
    ["形に合わずに止まった（JSON としては読める）", reply("schema_enforcement_failed", '{"a":1}')],
    ["長すぎて切れた", reply("max_tokens", '{"a":')],
    ["中身がない", reply("end_turn")],
    ["JSON が壊れている", reply("end_turn", '{"a":')],
    ["形が違う", reply("end_turn", '{"a":"x"}')],
  ])("[COST-01] 失敗した応答も、費用を記録してからエラーにする: %s", async (_name, res) => {
    create.mockResolvedValue(res);
    await expect(ask()).rejects.toThrow();
    expect(recordUsage).toHaveBeenCalledExactlyOnceWith("test", "claude-opus-5-6", "claude-opus-5-6", usage);
  });

  it("[COST-01] 断られた応答も費用を記録し、断られたと分かるエラーにする", async () => {
    create.mockResolvedValue(reply("refusal"));
    await expect(ask()).rejects.toBeInstanceOf(RefusalError);
    expect(recordUsage).toHaveBeenCalledOnce();
  });
});

describe("モデルの料金", () => {
  it("[COST-01] 初期値のモデルと、断られたときに回る先のモデルの料金がある", () => {
    const { generationModel, verificationModel, gradingModel } = DEFAULT_SETTINGS;
    for (const m of [generationModel, verificationModel, gradingModel, "claude-opus-5-5", "claude-opus-5", "claude-opus-4-8"]) expect(PRICES[m], m).toBeDefined();
    expect(costMicroUsd("claude-opus-5-6", { input_tokens: 1_000_000, output_tokens: 1_000_000 })).toBe(24_000_000);
  });
});
