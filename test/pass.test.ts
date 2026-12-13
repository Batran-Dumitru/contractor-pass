import { test } from "node:test";
import assert from "node:assert/strict";
import { AGENT, auditTrail, checkPath, grant, login, parseDuration, read, setup } from "../src/pass.ts";

const VAULT = "27eac323-9e2c-480c-bf48-230ea4d9cafa";
const ok = (data: unknown) => ({ data, error: null, meta: { status: 200 } });
const err = (status: number) => ({ data: null, error: { message: "error", detail: "nope" }, meta: { status } });

function fakeHuman(over: { secrets?: string[]; agent?: boolean; set402?: boolean; events?: { actor: unknown[]; vault: unknown[] } } = {}) {
  const calls: { name: string; args: unknown[] }[] = [];
  const rec = (name: string, fn: (...a: never[]) => unknown) => async (...args: never[]) => {
    calls.push({ name, args });
    return fn(...args);
  };
  const c = {
    secrets: {
      list: rec("secrets.list", () => ok({ secrets: (over.secrets ?? []).map((path) => ({ path })) })),
      set: rec("secrets.set", () => (over.set402 ? err(402) : ok({ id: "s" }))),
    },
    agents: {
      list: rec("agents.list", () => ok({ agents: over.agent ? [{ id: "a-1", name: AGENT }] : [] })),
      create: rec("agents.create", () => ok({ agent: { id: "a-1" }, api_key: "agent-key" })),
    },
    access: { grantAgent: rec("access.grantAgent", () => ok({ id: "pol-1" })) },
    audit: { query: rec("audit.query", (q: { actor_id?: string }) => ok({ events: q.actor_id ? over.events?.actor ?? [] : over.events?.vault ?? [] })) },
  };
  return { client: c as never, calls };
}

test("parseDuration accepts s/m/h/d within 10 s to 30 d, rejects the rest", () => {
  assert.equal(parseDuration("90s"), 90);
  assert.equal(parseDuration("2h"), 7200);
  assert.equal(parseDuration("1d"), 86400);
  for (const bad of ["", "2", "h", "5s", "-2h", "2 h", "2hours", "31d", "0m", "1e9s"]) assert.throws(() => parseDuration(bad), /bad duration/, bad);
});

test("checkPath allows a secret path or a glob under a literal segment, rejects traversal and bare wildcards", () => {
  assert.equal(checkPath("contractor/handover"), "contractor/handover");
  assert.equal(checkPath("contractor/docs/**"), "contractor/docs/**");
  for (const bad of ["", "**", "*", "/contractor/x", "contractor/../keys/x", "../x", "a b", "a//b", "contractor/x?y"]) assert.throws(() => checkPath(bad), /bad path/, bad);
  assert.throws(() => checkPath("contractor/*", false), /bad path/);
});

test("setup stores only the missing secrets and creates the agent with NO default policy", async () => {
  const { client, calls } = fakeHuman({ secrets: ["contractor/handover"] });
  assert.deepEqual(await setup(client, VAULT, () => {}), { agentId: "a-1", key: "agent-key" });
  assert.deepEqual(calls.filter((c) => c.name === "secrets.set").map((c) => c.args[1]), ["contractor/payroll"]);
  const body = calls.find((c) => c.name === "agents.create")!.args[0] as Record<string, unknown>;
  assert.deepEqual([body.vault_ids, body.skip_default_policy, body.token_ttl_seconds], [[VAULT], true, 300]);
  assert.ok(!calls.some((c) => c.name === "access.grantAgent"));
});

test("setup again reuses the agent and returns no key", async () => {
  const { client, calls } = fakeHuman({ secrets: ["contractor/handover", "contractor/payroll"], agent: true });
  assert.deepEqual(await setup(client, VAULT, () => {}), { agentId: "a-1" });
  assert.ok(!calls.some((c) => c.name === "agents.create" || c.name === "secrets.set"));
});

test("setup stops on 402 without retrying", async () => {
  const { client, calls } = fakeHuman({ set402: true });
  await assert.rejects(setup(client, VAULT, () => {}), /402.*do not retry/);
  assert.equal(calls.filter((c) => c.name === "secrets.set").length, 1);
});

test("grant makes ONE read-only policy on the path, with expires_at", async () => {
  const { client, calls } = fakeHuman({ agent: true });
  const pass = await grant(client, VAULT, AGENT, "contractor/handover", 7200, new Date("2026-12-13T10:00:00.456Z"));
  assert.deepEqual(pass, { policyId: "pol-1", agentId: "a-1", path: "contractor/handover", expiresAt: "2026-12-13T12:00:00Z" });
  const grants = calls.filter((c) => c.name === "access.grantAgent");
  assert.equal(grants.length, 1);
  assert.deepEqual(grants[0].args, [VAULT, "a-1", ["read"], { secretPathPattern: "contractor/handover", expires_at: "2026-12-13T12:00:00Z" }]);
});

test("grant refuses a bad path or an unknown agent before any policy is written", async () => {
  const { client, calls } = fakeHuman({ agent: true });
  await assert.rejects(grant(client, VAULT, AGENT, "**", 60), /bad path/);
  await assert.rejects(grant(client, VAULT, "nobody", "contractor/handover", 60), /no agent named/);
  assert.ok(!calls.some((c) => c.name === "access.grantAgent"));
});

const reply = (status: number, body: unknown) => (async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;

test("read returns only the size of a value, and the status and reason of a refusal", async () => {
  const got = await read("t", VAULT, "contractor/handover", reply(200, { value: "handover secret text" }));
  assert.deepEqual(got, { status: 200, detail: "", bytes: 20 });
  assert.ok(!JSON.stringify(got).includes("secret text"));
  assert.deepEqual(await read("t", VAULT, "contractor/handover", reply(403, { detail: "Insufficient permissions" })), { status: 403, detail: "Insufficient permissions" });
  await assert.rejects(read("t", VAULT, "contractor/handover", reply(402, {})), /402/);
  await assert.rejects(read("t", VAULT, "../x", reply(200, {})), /bad path/);
});

test("login returns the token or the refusal, and stops on 402", async () => {
  assert.equal((await login("k", reply(200, { access_token: "jwt" }))).token, "jwt");
  assert.deepEqual(await login("k", reply(401, { detail: "Invalid credentials" })), { status: 401, detail: "Invalid credentials", token: undefined });
  await assert.rejects(login("k", reply(402, {})), /402/);
});

test("auditTrail merges the contractor's events and the pass policy's events, drops duplicates, oldest first", async () => {
  const ev = (id: string, action: string, actor_id: string, at: string, metadata = {}) => ({ id, action, actor_id, actor_type: actor_id === "u-1" ? "user" : "agent", metadata, timestamp: `2026-12-13T${at}.123456Z` });
  const { client, calls } = fakeHuman({ events: {
    actor: [ev("3", "policy.denied", "a-1", "10:00:09", { path: "contractor/handover" }), ev("2", "secret.read", "a-1", "10:00:05", { path: "contractor/handover" })],
    vault: [ev("1", "policy.create", "u-1", "10:00:01"), ev("2", "secret.read", "a-1", "10:00:05", { path: "contractor/handover" })],
  } });
  const rows = await auditTrail(client, "a-1", ["pol-1"], "2026-12-13T10:00:00Z");
  assert.deepEqual(rows.map((r) => [r.at, r.action, r.by, r.note]), [
    ["10:00:01", "policy.create", "you", ""],
    ["10:00:05", "secret.read", "contractor", "contractor/handover"],
    ["10:00:09", "policy.denied", "contractor", "contractor/handover"],
  ]);
  assert.deepEqual(calls.filter((c) => c.name === "audit.query").map((c) => Object.keys(c.args[0] as object).filter((k) => k.endsWith("_id"))), [["actor_id"], ["resource_id"]]);
});
