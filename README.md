# contractor-pass

**A time-boxed access pass for an AI contractor agent.** One command gives a [1Claw](https://1claw.co) agent
read access to **one** secret path for a limited time. While the pass is live the agent reads it (200). Once
`expires_at` passes, 1Claw answers **403** on its own: no cron job, no cleanup script, no revoke call. Everything
(pass created, secret read, read denied) is in 1Claw's audit log.

![contractor-pass demo](docs/demo.gif)

## Why I built this

_Build log #06._

- **Goal:** Give a contractor agent one secret for a fixed time, with no cleanup job to forget.
- **Snag:** I expected a token minted before the expiry to keep working until it timed out.
- **Fix:** A 1Claw policy with expires_at. It is checked on every read: 200 while the pass is live, 403 after, even on the same token. The grant and the denial are both in the audit log.
- **What I learned:** Put the expiry on the permission, not on the credential.

## How 1Claw is used

| What | File | 1Claw endpoint / feature |
|---|---|---|
| The contractor: one agent, 5-minute tokens, **no policy at all** until a pass is granted (`skip_default_policy`) | `src/pass.ts` `setup()` | `POST /v1/agents` |
| The pass: one read-only policy on one path with an expiry | `src/pass.ts` `grant()` | `POST /v1/vaults/:id/policies` with `expires_at` |
| The contractor reads while the pass is live, gets 403 after | `src/pass.ts` `login()`, `read()` | `POST /v1/auth/agent-token`, `GET /v1/vaults/:id/secrets/*` |
| The audit trail: pass created, secret read, read denied | `src/pass.ts` `auditTrail()` | `GET /v1/audit/events?actor_id=…` and `?resource_id=<policy>` (human key: agent tokens get 403 here) |
| Input checks on path and duration | `src/pass.ts` `checkPath()`, `parseDuration()` | n/a |

## Use

```bash
npm install
cp .env.example .env        # add your human 1Claw key and a vault id
npm run setup               # dummy secrets under contractor/, the contractor agent, its key into .env
npm run pass -- grant contractor contractor/handover --for 2h   # the pass: 10 s to 30 d
npm run pass -- check contractor/handover                       # as the contractor: 200 now, 403 after expiry
npm run pass -- audit --since 3h                                # what 1Claw logged
npm run demo                                                    # the whole story in one run (45 s pass)
```

Needs Node 22.18+ and a 1Claw account. Tests: `npm test` (mocked HTTP). Live check: `npm run smoke` (opt-in, about 15 calls).

## Demo

Real output (`npm run demo -- --for 20s`):

```
1. Grant contractor a pass: read on contractor/handover only, for 20 s
   policy 1e178657  expires_at 2026-12-13T19:08:54Z
2. The contractor works while the pass is live
   ✓ contractor/handover: 42 bytes (value not shown)
   ✗ contractor/payroll (no pass for it): HTTP 403 Agent token scopes do not cover this secret path.
3. Wait for the pass to run out (one 18 s wait, no polling), same token, same path
   ✗ contractor/handover: HTTP 403 Insufficient permissions: no policy grants 'read' on 'contractor/handover' to this agent.
4. 1Claw's audit log (human key)
   19:08:36  policy.create            you
   19:08:37  auth.agent_token         contractor
   19:08:37  secret.read              contractor  contractor/handover
   19:08:56  policy.denied            contractor  contractor/handover
```

## Notes (checked live)

- Policy `expires_at` **is enforced** on reads, including for a token the contractor already holds: the read was a 403 2 s after expiry (I did not test shorter gaps). A new login after expiry is refused too, with 403 "no scopes".
- The agent's token lists scopes taken from its policies at login, so a path with no pass at all is refused as "token scopes do not cover this path".
- The expired policy row stays in the vault until you delete it (`demo` deletes its own).
- The vault API is hosted by 1Claw; the secrets here are dummy text and values are never printed (only byte counts).

MIT license.
