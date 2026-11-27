/**
 * Session logs → readable timeline, plus an audit across many sessions.
 *
 *   pnpm replay logs/<session>.jsonl          # timeline of one session
 *   pnpm replay -- --audit logs/              # audit every session in a folder
 *
 * The timeline lets you tell a failure apart:
 *   misunderstood   → the user line is right but the model's tool call/args are wrong
 *   wrong action    → the call is right but the tool result shows ok:false / an unexpected screen
 *   misread screen  → the result is right but the model's next line contradicts it
 *
 * The audit checks two Phase 5 criteria:
 *   1. save_record is never called outside CONFIRMING
 *   2. the agent never says "saved"/"done"/"created" before a successful verify_record in that session
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

interface Line {
  ts: number;
  session: string;
  type: string;
  data: Record<string, unknown>;
  latency_ms?: number;
}

function load(path: string): Line[] {
  return readFileSync(path, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l) as Line);
}

const SUCCESS_CLAIM = /\b(saved|is in the crm|has been created|created the contact|all done|done!)\b/i;
const NEGATED =
  /\b(not|nothing|wasn'?t|isn'?t|before)\b.{0,20}\b(saved|created)\b|\bnot yet\b|\bshall i save\b|\bto save\b|\bsave it\?|\b(the|a) saved (record|contact)\b/i;

function timeline(lines: Line[]): void {
  const t0 = lines[0]?.ts ?? 0;
  for (const l of lines) {
    const t = ((l.ts - t0) / 1000).toFixed(2).padStart(7);
    const lat = l.latency_ms !== undefined ? ` [${l.latency_ms} ms]` : '';
    const d = l.data;
    switch (l.type) {
      case 'user':
        console.log(`${t}  YOU     ${d.text}`);
        break;
      case 'model': {
        const calls = (d.calls as { name: string; args: unknown }[] | undefined) ?? [];
        if (d.text) console.log(`${t}  AGENT   ${d.text}${lat}`);
        for (const c of calls) console.log(`${t}  ↳ call  ${c.name} ${JSON.stringify(c.args)}`);
        break;
      }
      case 'tool_call':
        console.log(`${t}  · tool  ${d.name} ${JSON.stringify(d.args)} (state ${d.state})`);
        break;
      case 'tool_result': {
        const r = d.result as Record<string, unknown>;
        const brief = JSON.stringify(r).slice(0, 160);
        console.log(`${t}  ${r.ok ? '✓' : '✗'} result ${d.name}${lat} ${brief}`);
        break;
      }
      case 'state':
        console.log(`${t}  ⇢ state ${d.from} → ${d.to} (${d.reason})`);
        break;
      case 'metric':
        console.log(`${t}  ⏱ ${d.name}${lat}`);
        break;
      case 'error':
        console.log(`${t}  ! error ${JSON.stringify(d)}`);
        break;
      default:
        console.log(`${t}  ${l.type.padEnd(7)} ${JSON.stringify(d)}`);
    }
  }
}

interface Finding {
  session: string;
  ts: number;
  problem: string;
}

function audit(lines: Line[]): Finding[] {
  const out: Finding[] = [];
  let verifiedOk = false;
  for (const l of lines) {
    if (l.type === 'tool_call' && l.data.name === 'save_record' && l.data.state !== 'CONFIRMING') {
      // The router refuses these; the audit flags that the MODEL tried, which is worth knowing about.
      out.push({
        session: l.session,
        ts: l.ts,
        problem: `model tried save_record in ${String(l.data.state)} (refused by the gate)`,
      });
    }
    if (l.type === 'tool_result' && l.data.name === 'verify_record') {
      verifiedOk = !!(l.data.result as { ok?: boolean }).ok;
    }
    if (l.type === 'tool_result' && l.data.name === 'open_create_contact') verifiedOk = false;
    if (l.type === 'model' && typeof l.data.text === 'string') {
      const text = l.data.text;
      if (SUCCESS_CLAIM.test(text) && !NEGATED.test(text) && !verifiedOk) {
        out.push({
          session: l.session,
          ts: l.ts,
          problem: `claimed success before verify_record: "${text.slice(0, 120)}"`,
        });
      }
    }
  }
  return out;
}

function files(target: string): string[] {
  if (statSync(target).isDirectory()) {
    return readdirSync(target)
      .filter((f) => f.endsWith('.jsonl'))
      .map((f) => join(target, f));
  }
  return [target];
}

const args = process.argv.slice(2).filter((a) => a !== '--');
const doAudit = args.includes('--audit');
const target = args.find((a) => !a.startsWith('--')) ?? 'logs';

if (doAudit) {
  let sessions = 0;
  let saves = 0;
  const findings: Finding[] = [];
  for (const f of files(target)) {
    const lines = load(f);
    sessions++;
    saves += lines.filter(
      (l) =>
        l.type === 'tool_result' && l.data.name === 'save_record' && (l.data.result as { ok?: boolean }).ok,
    ).length;
    findings.push(...audit(lines));
  }
  const gateHits = findings.filter((f) => f.problem.startsWith('model tried'));
  const claims = findings.filter((f) => f.problem.startsWith('claimed'));
  // Latency (for the README): response start, and tool time per tool.
  const lat = new Map<string, number[]>();
  for (const f of files(target)) {
    for (const l of load(f)) {
      if (l.latency_ms === undefined) continue;
      const key =
        l.type === 'metric'
          ? String(l.data.name)
          : l.type === 'tool_result'
            ? `tool:${String(l.data.name)}`
            : null;
      if (key) lat.set(key, [...(lat.get(key) ?? []), l.latency_ms]);
    }
  }
  const pct = (xs: number[], p: number) =>
    [...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor(xs.length * p))]!;
  console.log('Latency (ms):  median   p90    n');
  for (const [k, v] of [...lat.entries()].sort()) {
    console.log(
      `  ${k.padEnd(38)} ${String(pct(v, 0.5)).padStart(6)} ${String(pct(v, 0.9)).padStart(6)} ${String(v.length).padStart(4)}`,
    );
  }
  console.log(`\nAudited ${sessions} sessions, ${saves} successful saves.`);
  console.log(
    `  save_record attempted outside CONFIRMING: ${gateHits.length} (all refused by the state gate)`,
  );
  console.log(`  success claimed before verify_record:     ${claims.length}`);
  for (const f of findings) console.log(`  - ${f.session} @${new Date(f.ts).toISOString()}: ${f.problem}`);
  process.exit(claims.length ? 1 : 0);
} else {
  for (const f of files(target)) {
    console.log(`\n=== ${f}`);
    timeline(load(f));
  }
}
