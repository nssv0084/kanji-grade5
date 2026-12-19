import { AdminSetUserPasswordCommand, CognitoIdentityProviderClient, ListUsersInGroupCommand } from "@aws-sdk/client-cognito-identity-provider";
import { afterEach, describe, expect, it, vi } from "vitest";
import { resetChildPassword, temporaryPassword } from "../src/lib/children";

afterEach(() => vi.restoreAllMocks());

function mockCognito() {
  const sent: unknown[] = [];
  vi.spyOn(CognitoIdentityProviderClient.prototype, "send").mockImplementation(async (cmd: unknown) => {
    sent.push(cmd);
    if (cmd instanceof ListUsersInGroupCommand)
      return { Users: [{ Username: "child-login", Attributes: [{ Name: "sub", Value: "sub-1" }] }] };
    return {};
  });
  return sent;
}

describe("仮パスワードの再発行", () => {
  it("[ACC-05] [ACC-06] 仮パスワードは8文字で数字を含み、見まちがえやすい字を使わない", () => {
    const seen = new Set<string>();
    for (let i = 0; i < 200; i++) {
      const p = temporaryPassword();
      expect(p).toMatch(/^[a-z]{4}[2-9]{4}$/);
      expect(p).not.toMatch(/[ilo01]/);
      seen.add(p);
    }
    // 毎回ちがう値になる
    expect(seen.size).toBeGreaterThan(190);
  });

  it("[ACC-05] 再発行は sub ではなくユーザー名で Cognito に指定する", async () => {
    const sent = mockCognito();
    const password = await resetChildPassword("sub-1");
    const set = sent.find((c) => c instanceof AdminSetUserPasswordCommand) as AdminSetUserPasswordCommand;
    expect(set.input).toMatchObject({ Username: "child-login", Password: password, Permanent: false });
  });

  it("[ACC-05] 子どもの一覧にいない相手は再発行しない", async () => {
    const sent = mockCognito();
    await expect(resetChildPassword("someone-else")).rejects.toMatchObject({ status: 404 });
    expect(sent.some((c) => c instanceof AdminSetUserPasswordCommand)).toBe(false);
  });
});
