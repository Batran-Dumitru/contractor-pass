// Live check against the real 1Claw API: npm run smoke (needs .env from `npm run setup`). Opt-in via ONECLAW_SMOKE=1. About 15 calls.
import { test } from "node:test";
import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";
import { AGENT, grant, human, login, must, read } from "../src/pass.ts";

test("smoke: a pass reads OK now and is refused (403) once its expires_at passes", { skip: process.env.ONECLAW_SMOKE !== "1" }, async () => {
  const h = human(process.env.ONECLAW_API_KEY!);
  const vaultId = process.env.ONECLAW_VAULT_ID!;
  const pass = await grant(h, vaultId, AGENT, "contractor/handover", 20);
  try {
    const s = await login(process.env.ONECLAW_CONTRACTOR_KEY!);
    assert.equal(s.status, 200);
    assert.equal((await read(s.token!, vaultId, "contractor/handover")).status, 200);
    assert.equal((await read(s.token!, vaultId, "contractor/payroll")).status, 403);
    await sleep(Date.parse(pass.expiresAt) - Date.now() + 2000); // one wait, no polling
    assert.equal((await read(s.token!, vaultId, "contractor/handover")).status, 403);
  } finally {
    must("remove pass", await h.access.revoke(vaultId, pass.policyId));
  }
});
