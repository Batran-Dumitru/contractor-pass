import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { AGENT, auditTrail, checkPath, grant, human, login, must, parseDuration, read, setup, type Client } from "./pass.ts";

function need(name: string, prefix = ""): string {
  const v = process.env[name];
  if (!v?.startsWith(prefix)) throw new Error(`Set ${name}${prefix && ` (${prefix}...)`} in .env (see .env.example)`);
  return v;
}

/** Sets one KEY=value line in .env without printing the value. */
function saveEnv(name: string, value: string) {
  const lines = (existsSync(".env") ? readFileSync(".env", "utf8") : "").split("\n").filter((l) => l && !l.startsWith(`${name}=`));
  writeFileSync(".env", [...lines, `${name}=${value}`].join("\n") + "\n", { mode: 0o600 });
}

// 1Claw refusals can run to several sentences; the first one says it.
const says = (r: { status: number; detail: string }) => `HTTP ${r.status}${r.detail ? ` ${r.detail.split(/(?<=\.)\s/)[0]}` : ""}`;
const flag = (args: string[], name: string, dflt: string) => args[args.indexOf(name) + 1] && args.includes(name) ? args[args.indexOf(name) + 1] : dflt;

async function session(vaultId: string) {
  const s = await login(need("ONECLAW_CONTRACTOR_KEY", "ocv_"));
  if (!s.token) throw new Error(`contractor login: ${says(s)}`);
  return { token: s.token, vaultId };
}

async function trail(h: Client, vaultId: string, from: string, policyIds?: string[]) {
  const agent = must("list agents", await h.agents.list()).agents.find((a) => a.name === AGENT);
  if (!agent) throw new Error(`no agent named "${AGENT}" (run: npm run setup)`);
  const ids = policyIds ?? must("list policies", await h.access.listGrants(vaultId)).policies.filter((p) => p.principal_id === agent.id).map((p) => p.id);
  for (const r of await auditTrail(h, agent.id, ids, from)) console.log(`   ${r.at}  ${r.action.padEnd(24)} ${r.by.padEnd(11)} ${r.note}`);
}

async function demo(seconds: number) {
  const h = human(need("ONECLAW_API_KEY", "1ck_"));
  const vaultId = need("ONECLAW_VAULT_ID");
  const path = "contractor/handover";
  const started = new Date(Date.now() - 2000).toISOString();

  console.log(`1. Grant ${AGENT} a pass: read on ${path} only, for ${seconds} s`);
  const pass = await grant(h, vaultId, AGENT, path, seconds);
  console.log(`   policy ${pass.policyId.slice(0, 8)}  expires_at ${pass.expiresAt}`);
  try {
    console.log("2. The contractor works while the pass is live");
    const { token } = await session(vaultId);
    const ok = await read(token, vaultId, path);
    console.log(ok.bytes !== undefined ? `   ✓ ${path}: ${ok.bytes} bytes (value not shown)` : `   ✗ ${path}: ${says(ok)}`);
    console.log(`   ✗ contractor/payroll (no pass for it): ${says(await read(token, vaultId, "contractor/payroll"))}`);

    const wait = Date.parse(pass.expiresAt) - Date.now() + 2000;
    console.log(`3. Wait for the pass to run out (one ${Math.ceil(wait / 1000)} s wait, no polling), same token, same path`);
    await sleep(Math.max(0, wait));
    console.log(`   ✗ ${path}: ${says(await read(token, vaultId, path))}`);

    await sleep(1500); // one pause so the last audit events are written
    console.log("4. 1Claw's audit log (human key)");
    await trail(h, vaultId, started, [pass.policyId]);
  } finally {
    await h.access.revoke(vaultId, pass.policyId); // always: a crashed run must not leave a pass behind
    console.log("   (pass policy removed)");
  }
}

async function main([cmd, ...args]: string[]) {
  if (cmd === "setup") {
    const r = await setup(human(need("ONECLAW_API_KEY", "1ck_")), need("ONECLAW_VAULT_ID"));
    if (r.key) saveEnv("ONECLAW_CONTRACTOR_KEY", r.key);
    console.log("Ready: npm run demo");
  } else if (cmd === "grant") {
    const [agent, path] = args;
    if (!agent || !path) throw new Error("usage: grant <agent> <path> --for 2h");
    const pass = await grant(human(need("ONECLAW_API_KEY", "1ck_")), need("ONECLAW_VAULT_ID"), agent, path, parseDuration(flag(args, "--for", "2h")));
    console.log(`${agent} may read ${pass.path} until ${pass.expiresAt} (policy ${pass.policyId})`);
  } else if (cmd === "check") {
    const path = checkPath(args[0] ?? "", false);
    const vaultId = need("ONECLAW_VAULT_ID");
    const r = await read((await session(vaultId)).token, vaultId, path);
    console.log(r.bytes !== undefined ? `${path}: ${r.bytes} bytes (value not shown)` : `${path}: ${says(r)}`);
    process.exitCode = r.bytes !== undefined ? 0 : 2;
  } else if (cmd === "audit") {
    await trail(human(need("ONECLAW_API_KEY", "1ck_")), need("ONECLAW_VAULT_ID"), new Date(Date.now() - parseDuration(flag(args, "--since", "1h")) * 1000).toISOString());
  } else if (cmd === "demo") {
    await demo(parseDuration(flag(args, "--for", "45s")));
  } else {
    console.log("usage: setup | grant <agent> <path> --for 2h | check <path> | audit [--since 1h] | demo [--for 45s]");
    process.exitCode = cmd ? 1 : 0;
  }
}

main(process.argv.slice(2)).catch((e) => {
  console.error(`contractor-pass: ${e.message}`);
  process.exit(1);
});
