// contractor-pass: give a contractor agent read access to ONE path for a limited time.
// The pass is a 1Claw policy with `expires_at`; once it lapses 1Claw answers 403 on its own.
import { createClient, type OneclawResponse } from "@1claw/sdk";

export const API = process.env.ONECLAW_BASE_URL || "https://api.1claw.co";
export const AGENT = "contractor";
export const SECRETS: Record<string, string> = {
  "contractor/handover": "Handover notes (dummy text, not real data)",
  "contractor/payroll": "Payroll sheet (dummy text, not real data)",
};

export type Client = ReturnType<typeof createClient>;
export const human = (apiKey: string): Client => createClient({ baseUrl: API, apiKey });
type Log = (line: string) => void;

export function must<T>(label: string, res: OneclawResponse<T>): T {
  if (res.error) {
    const hint = res.meta?.status === 402 ? " (quota or payment: stop, do not retry)" : "";
    throw new Error(`${label} failed (${res.meta?.status})${hint}: ${res.error.detail ?? res.error.message}`);
  }
  return res.data as T;
}

const UNITS: Record<string, number> = { s: 1, m: 60, h: 3600, d: 86400 };
/** "90s", "2h", "1d" -> seconds. Between 10 s and 30 days, so a typo can't mint a forever-pass. */
export function parseDuration(text: string): number {
  const m = /^(\d{1,6})([smhd])$/.exec(text);
  const seconds = m ? Number(m[1]) * UNITS[m[2]] : NaN;
  if (!(seconds >= 10 && seconds <= 30 * 86400)) throw new Error(`bad duration "${text}": use e.g. 90s, 2h, 1d (10 s to 30 d)`);
  return seconds;
}

/** One concrete secret path (or a prefix glob like contractor/docs/**): no "..", no bare wildcard, no leading slash. */
export function checkPath(path: string, allowGlob = true): string {
  const ok = /^[A-Za-z0-9._-]+(\/[A-Za-z0-9._*-]+)*$/.test(path) && !path.split("/").includes("..") && (allowGlob || !path.includes("*"));
  if (!ok) throw new Error(`bad path "${path}": use a secret path like contractor/handover${allowGlob ? " (glob only after a literal first segment)" : ""}`);
  return path;
}

/** Idempotent: dummy secrets, and ONE contractor agent with no policy at all. Returns its key only when it is new. */
export async function setup(h: Client, vaultId: string, log: Log = console.log): Promise<{ agentId: string; key?: string }> {
  const have = must("list secrets", await h.secrets.list(vaultId, "contractor/")).secrets.map((s) => s.path);
  for (const [path, value] of Object.entries(SECRETS)) {
    if (have.includes(path)) continue;
    must(`store ${path}`, await h.secrets.set(vaultId, path, value, { type: "note" }));
    log(`stored ${path}`);
  }
  const existing = must("list agents", await h.agents.list()).agents.find((a) => a.name === AGENT);
  if (existing) {
    log(`agent ${AGENT} already exists (${existing.id})`);
    return { agentId: existing.id };
  }
  const made = must("create agent", await h.agents.create({ name: AGENT, description: "contractor-pass: reads only while it holds a pass", vault_ids: [vaultId], token_ttl_seconds: 300, skip_default_policy: true } as never));
  log(`agent ${AGENT} created (${made.agent.id}) with no access until a pass is granted`);
  return { agentId: made.agent.id, key: made.api_key };
}

export type Pass = { policyId: string; agentId: string; path: string; expiresAt: string };

/** The pass itself: one read-only policy on one path with an expiry. */
export async function grant(h: Client, vaultId: string, agentName: string, path: string, seconds: number, now = new Date()): Promise<Pass> {
  checkPath(path);
  const agent = must("list agents", await h.agents.list()).agents.find((a) => a.name === agentName);
  if (!agent) throw new Error(`no agent named "${agentName}" (run: npm run setup)`);
  const expiresAt = new Date(now.getTime() + seconds * 1000).toISOString().replace(/\.\d+Z$/, "Z");
  const p = must("grant pass", await h.access.grantAgent(vaultId, agent.id, ["read"], { secretPathPattern: path, expires_at: expiresAt }));
  return { policyId: p.id, agentId: agent.id, path, expiresAt };
}

type Got = { status: number; detail: string; bytes?: number };
const json = async (res: Response) => (await res.json().catch(() => ({}))) as Record<string, unknown>;

/** The contractor side, over plain HTTP so every status is visible. A 402 stops the run. */
export async function login(key: string, fetchFn: typeof fetch = fetch): Promise<Got & { token?: string }> {
  const res = await fetchFn(`${API}/v1/auth/agent-token`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ api_key: key }) });
  if (res.status === 402) throw new Error("agent login: HTTP 402 (quota or payment). Stopping, do not retry.");
  const b = await json(res);
  return { status: res.status, detail: String(b.detail ?? b.title ?? ""), token: b.access_token as string | undefined };
}

export async function read(token: string, vaultId: string, path: string, fetchFn: typeof fetch = fetch): Promise<Got> {
  checkPath(path, false);
  const res = await fetchFn(`${API}/v1/vaults/${vaultId}/secrets/${path}`, { headers: { Authorization: `Bearer ${token}` } });
  if (res.status === 402) throw new Error(`read ${path}: HTTP 402 (quota or payment). Stopping, do not retry.`);
  const b = await json(res);
  // Only the size leaves this function: the value is never printed or returned.
  return res.ok ? { status: res.status, detail: "", bytes: Buffer.byteLength(String(b.value ?? "")) } : { status: res.status, detail: String(b.detail ?? b.title ?? "") };
}

export type Row = { at: string; action: string; by: string; note: string };

/** What 1Claw logged since `from`: the contractor's own events plus the create/delete of the given pass policies, oldest first. */
export async function auditTrail(h: Client, agentId: string, policyIds: string[], from: string): Promise<Row[]> {
  const results = await Promise.all([agentId, ...policyIds].map((id, i) => h.audit.query({ ...(i ? { resource_id: id } : { actor_id: id }), from, limit: 100 })));
  // Live events carry `timestamp` and `metadata`; the SDK types call them `created_at` and `details`. Accept both.
  type Ev = { id: string; action: string; actor_id: string; actor_type: string; timestamp?: string; created_at?: string; metadata?: Record<string, unknown>; details?: Record<string, unknown> };
  const seen = new Map<string, Ev>();
  for (const e of results.flatMap((r) => must("audit", r).events) as unknown as Ev[]) seen.set(e.id, e);
  const at = (e: Ev) => e.timestamp ?? e.created_at ?? "";
  return [...seen.values()]
    .sort((a, b) => at(a).localeCompare(at(b)))
    .map((e) => {
      const meta = e.metadata ?? e.details ?? {};
      return { at: at(e).slice(11, 19), action: e.action, by: e.actor_id === agentId ? AGENT : e.actor_type === "user" ? "you" : e.actor_type, note: String(meta.path ?? meta.secret_path ?? "") };
    });
}
