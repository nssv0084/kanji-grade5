import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import { GetSecretValueCommand, SecretsManagerClient } from "@aws-sdk/client-secrets-manager";
import type { z } from "zod";
import { recordUsage } from "./usage";

// Anthropic API の呼び出し（GEN-02: Bedrock は使わない）。キーは Secrets Manager から読む

let client: Anthropic | undefined;

async function getClient(): Promise<Anthropic> {
  if (!client) {
    const res = await new SecretsManagerClient({}).send(new GetSecretValueCommand({ SecretId: process.env.ANTHROPIC_SECRET_ID }));
    if (!res.SecretString) throw new Error("Anthropic の API キーが登録されていません（Secrets Manager の kanji/anthropic-api-key）");
    client = new Anthropic({ apiKey: res.SecretString });
  }
  return client;
}

export class RefusalError extends Error {}

/**
 * 決まった形（zod のスキーマ）の JSON を返してもらう。費用は応答を確かめる前に記録する（COST-01）。
 * 安全上の理由で断られたときは、サーバー側で別のモデルに回す（fallbacks: "default"）
 */
export async function askStructured<T>(args: {
  model: string;
  system: string;
  prompt: string;
  schema: z.ZodType<T>;
  purpose: string;
  effort?: "low" | "medium" | "high";
  /** JPEG の画像（base64）。プロンプトの前に、この順で渡す */
  images?: string[];
}): Promise<T> {
  const c = await getClient();
  const content = [
    ...(args.images ?? []).map((data) => ({ type: "image" as const, source: { type: "base64" as const, media_type: "image/jpeg" as const, data } })),
    { type: "text" as const, text: args.prompt },
  ];
  const format = betaZodOutputFormat(args.schema);
  // parse() は壊れた JSON で例外を投げ、費用を記録できないため、create() で受けて記録してから読み取る
  const res = await c.beta.messages.create({
    model: args.model,
    max_tokens: 16000,
    system: args.system,
    messages: [{ role: "user", content }],
    output_config: { format, effort: args.effort ?? "medium" },
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
  });
  await recordUsage(args.purpose, res.model || args.model, args.model, res.usage);
  if (res.stop_reason === "refusal") throw new RefusalError("AI が応答を断りました");
  if (res.stop_reason !== "end_turn") throw new Error(`AI の応答が途中で止まりました（${res.stop_reason}）`);
  const text = res.content.flatMap((b) => (b.type === "text" ? [b.text] : [])).at(-1);
  if (!text) throw new Error("AI の応答が決まった形になっていません");
  return format.parse(text);
}
