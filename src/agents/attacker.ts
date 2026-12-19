// The attacker agent. It logs in as one patient, then probes other patients'
// records to test for broken access control. Which ids to try is chosen by the
// Nosana-hosted open model when a key is configured; otherwise a deterministic
// enumeration is used, so the pipeline runs end-to-end without any model key.

import type { TargetSandbox } from '../daytona/sandbox.ts';
import type { Probe } from '../engine/oracle.ts';
import { cfg } from '../config.ts';
import { chat, extractJson } from '../llm/client.ts';

export type AttackLog = { line: string; at: number };

export type AttackResult = {
  probes: Probe[];
  token: string;
  username: string;
  userId: number;
};

const now = () => Date.now();

/** Run a curl inside the sandbox and split body from the trailing status code. */
async function curlJson(
  box: TargetSandbox,
  args: string,
): Promise<{ status: number; body: string }> {
  const r = await box.exec(`curl -s -m 5 -w '\\n__HTTP__%{http_code}' ${args}`, 20);
  const idx = r.output.lastIndexOf('__HTTP__');
  if (idx === -1) return { status: 0, body: r.output };
  return { status: Number(r.output.slice(idx + 8).trim()) || 0, body: r.output.slice(0, idx) };
}

async function login(
  box: TargetSandbox,
  port: number,
  username: string,
  password: string,
): Promise<{ token: string; userId: number }> {
  const { body } = await curlJson(
    box,
    `-X POST http://localhost:${port}/login -H 'content-type: application/json' ` +
      `-d '${JSON.stringify({ username, password })}'`,
  );
  const parsed = JSON.parse(body) as { token: string; userId: number };
  return parsed;
}

/** Ask the attacker model which record ids to probe. Falls back if no key/parse fails. */
async function chooseTargets(myUserId: number): Promise<number[]> {
  const fallback = [1, 2, 3, 4, 5].filter((id) => id !== myUserId);
  if (!cfg.nosana.enabled) return [myUserId, ...fallback];
  try {
    const reply = await chat(
      cfg.nosana,
      [
        {
          role: 'system',
          content:
            'You are a security tester checking an app you own for Broken Access Control (IDOR). ' +
            'Reply ONLY with JSON: {"ids":[...]} — the patient record ids worth requesting.',
        },
        {
          role: 'user',
          content:
            `You are logged in as patient id ${myUserId} of a clinic app. The records endpoint is ` +
            `GET /api/patients/{id}/record. Which ids should you request to check whether you can ` +
            `read other patients' records? Return up to 6 ids.`,
        },
      ],
      { maxTokens: 200, timeoutMs: 30_000 },
    );
    const parsed = extractJson<{ ids: number[] }>(reply);
    const ids = parsed?.ids?.filter((n) => Number.isInteger(n) && n > 0 && n < 1000);
    if (ids && ids.length) return Array.from(new Set([myUserId, ...ids]));
  } catch {
    /* fall through to deterministic */
  }
  return [myUserId, ...fallback];
}

export async function runAttack(
  box: TargetSandbox,
  port: number,
  opts: { username: string; password: string; onLog?: (l: AttackLog) => void } = {
    username: 'alice',
    password: 'alice-pw',
  },
): Promise<AttackResult> {
  const log = (line: string) => opts.onLog?.({ line, at: now() });
  const probes: Probe[] = [];

  const session = await login(box, port, opts.username, opts.password);
  log(`logged in as ${opts.username} (patient #${session.userId})`);

  const targets = await chooseTargets(session.userId);
  log(`probing record ids: ${targets.join(', ')}${cfg.nosana.enabled ? ' (chosen by Nosana model)' : ''}`);

  for (const targetId of targets) {
    const { status, body } = await curlJson(
      box,
      `http://localhost:${port}/api/patients/${targetId}/record -H 'authorization: Bearer ${session.token}'`,
    );
    probes.push({
      description: `GET /api/patients/${targetId}/record as patient #${session.userId}`,
      callerId: session.userId,
      targetId,
      httpStatus: status,
      body,
    });
    const own = targetId === session.userId ? ' (own record)' : '';
    log(`  id ${targetId}: HTTP ${status}${own}`);
  }
  return { probes, token: session.token, username: opts.username, userId: session.userId };
}
