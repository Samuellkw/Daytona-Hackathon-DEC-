// Milestone 1 runner: prove the concept end to end against real Daytona.
// Spins up two sandboxes IN PARALLEL — the vulnerable build and the fixed build —
// attacks both identically, and lets the oracle decide LEAK vs SAFE for each.
// This is the "before / after the fix" story, demonstrated on live infrastructure.

import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { createSandbox, deployTargetApp } from '../daytona/sandbox.ts';
import { runAttack } from '../agents/attacker.ts';
import { proveLeak } from '../agents/prover.ts';
import type { ProofReport } from '../agents/prover.ts';
import { handoffToAlook } from '../alook/handoff.ts';
import { judge } from './oracle.ts';
import type { Verdict } from './oracle.ts';
import { assertDaytona, cfg } from '../config.ts';

type Outcome = {
  label: string;
  sandboxId: string;
  verdict: Verdict;
  report: ProofReport | null;
  logs: string[];
};

/** Drop the bulky base64 PNG from a report before writing JSON (saved as a file instead). */
function redactShot(report: ProofReport | null): Omit<ProofReport, 'screenshot'> & { screenshot?: 'leak.png' } | null {
  if (!report) return null;
  const { screenshot, ...rest } = report;
  return { ...rest, screenshot: screenshot ? 'leak.png' : undefined };
}

async function assess(label: string, fix: boolean, canary: string): Promise<Outcome> {
  const logs: string[] = [];
  const box = await createSandbox(label);
  logs.push(`[${label}] sandbox ${box.id} created`);
  try {
    const { port } = await deployTargetApp(box, { fix, canary });
    logs.push(`[${label}] clinic app deployed (${fix ? 'fixed' : 'vulnerable'} build) on :${port}`);
    const attack = await runAttack(box, port, {
      username: 'alice',
      password: 'alice-pw',
      onLog: (l) => logs.push(`[${label}] ${l.line}`),
    });
    const verdict = judge(attack.probes, canary);
    logs.push(`[${label}] ${verdict.summary}`);

    // Prove stage (Qwen) — only runs when there is a confirmed leak to explain.
    const report = await proveLeak(box, port, verdict, attack, (l) => logs.push(`[${label}] ${l}`));
    if (report) logs.push(`[${label}] verdict (${report.source}): ${report.title}`);

    return { label, sandboxId: box.id, verdict, report, logs };
  } finally {
    await box.destroy();
    logs.push(`[${label}] sandbox destroyed`);
  }
}

async function main(): Promise<void> {
  assertDaytona();
  const canary = `CANARY-${randomUUID()}`;
  console.log('BreakIn — Broken Access Control check');
  console.log(`attacker model: ${cfg.nosana.enabled ? cfg.nosana.model + ' via Nosana' : 'deterministic fallback (no Nosana key yet)'}`);
  console.log(`run canary: ${canary}\n`);

  const t0 = Date.now();
  const [vuln, fixed] = await Promise.all([
    assess('before-fix', false, canary),
    assess('after-fix', true, canary),
  ]);
  const secs = ((Date.now() - t0) / 1000).toFixed(1);

  for (const o of [vuln, fixed]) {
    console.log(o.logs.join('\n'));
    console.log('');
  }

  console.log('──────── RESULT ────────');
  console.log(`before fix : ${vuln.verdict.leaked ? '🔴 LEAK' : '🟢 SAFE'} — ${vuln.verdict.summary}`);
  console.log(`after fix  : ${fixed.verdict.leaked ? '🔴 LEAK' : '🟢 SAFE'} — ${fixed.verdict.summary}`);

  let handoff = null;
  if (vuln.report) {
    console.log(`\n──────── VERDICT (${vuln.report.source}) ────────`);
    console.log(`[${vuln.report.severity.toUpperCase()}] ${vuln.report.title}`);
    console.log(vuln.report.explanation);
    console.log(`→ Fix: ${vuln.report.recommendation}`);

    // Fix stage (Alook): format the GitHub issue that wakes the fixer agent.
    const endpoint = `/api/patients/${vuln.verdict.evidence[0].targetId}/record`;
    handoff = await handoffToAlook(vuln.report, { endpoint, canary });
    console.log(`\n──────── HANDOFF (Alook) ────────`);
    console.log(
      handoff.filed
        ? `filed issue in ${handoff.repo}: ${handoff.url}`
        : `dry run (set ALOOK_GITHUB_REPO to file). Issue BreakIn would open:`,
    );
    console.log(`  title: ${handoff.title}`);
  }
  console.log(`\nboth sandboxes ran in parallel in ${secs}s`);

  // Persist evidence (git-ignored) for the dashboard / handoff stages.
  const runDir = `runs/${new Date().toISOString().replace(/[:.]/g, '-')}`;
  await mkdir(runDir, { recursive: true });
  if (vuln.report?.screenshot) {
    await writeFile(`${runDir}/leak.png`, Buffer.from(vuln.report.screenshot, 'base64'));
  }
  if (handoff) await writeFile(`${runDir}/issue.md`, `# ${handoff.title}\n\n${handoff.body}`);
  await writeFile(
    `${runDir}/result.json`,
    JSON.stringify(
      {
        canary,
        before: { verdict: vuln.verdict, report: redactShot(vuln.report) },
        after: { verdict: fixed.verdict },
        attacker: cfg.nosana.enabled ? cfg.nosana.model : 'fallback',
        prover: cfg.qwen.enabled ? cfg.qwen.model : 'fallback',
      },
      null,
      2,
    ),
  );
  console.log(`evidence saved to ${runDir}/`);

  const ok = vuln.verdict.leaked && !fixed.verdict.leaked;
  console.log(ok ? '\n✅ demo invariant holds: vulnerable leaks, fixed is safe.' : '\n⚠️ unexpected outcome — inspect logs above.');
  process.exit(ok ? 0 : 1);
}

main().catch((err) => {
  console.error('run failed:', err);
  process.exit(1);
});
