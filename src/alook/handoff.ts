// The "Fix" stage — handoff to Alook.
//
// Alook has no public REST API for an external app to post into a workspace.
// Its supported programmatic entry point is a GitHub webhook "Trigger": when an
// issue is opened in a connected repo, Alook wakes a fixer agent (Claude Code /
// Codex / Cursor) running on a teammate's machine. That agent drafts the fix as a
// pull request, and a human approves it in the Alook shared workspace.
//
// So BreakIn's handoff = open a well-structured GitHub issue describing the proven
// leak and the fix criteria. Opening the issue is what drives the whole Alook flow.
//
// This module formats that issue and (only when a repo is configured and dryRun is
// off) files it with the `gh` CLI. By default it is a dry run: it returns the exact
// issue it WOULD file, so nothing outward-facing happens without an explicit repo.

import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { ProofReport } from '../agents/prover.ts';
import { cfg } from '../config.ts';

const run = promisify(execFile);

export type Handoff = {
  filed: boolean;
  repo: string | null;
  title: string;
  body: string;
  url?: string;
};

export function formatIssue(report: ProofReport, ctx: { endpoint: string; canary: string }): {
  title: string;
  body: string;
} {
  const title = `[BreakIn] ${report.severity.toUpperCase()}: ${report.title}`;
  const body = [
    `## ${report.title}`,
    ``,
    `**Severity:** ${report.severity}`,
    `**Found by:** BreakIn (automated broken-access-control test, authorized)`,
    `**Verdict source:** ${report.source === 'qwen' ? 'Qwen Cloud vision model' : 'deterministic fallback'}`,
    ``,
    `### What happened`,
    report.explanation,
    ``,
    `### Evidence`,
    `- Endpoint abused: \`${ctx.endpoint}\``,
    `- A unique canary planted in the victim's record was returned to a different user's session.`,
    `- Screenshot of the leaked page is attached to the BreakIn run (\`runs/<ts>/leak.png\`).`,
    ``,
    `### Recommended fix`,
    report.recommendation,
    ``,
    `### Done when (BreakIn will re-test)`,
    `- [ ] A non-owner receives **403** from \`${ctx.endpoint}\``,
    `- [ ] The owner can still read their own record (**200**)`,
    `- [ ] BreakIn re-run shows **before 🔴 / after 🟢**`,
    ``,
    `---`,
    `_Alook fixer agent: please open a PR implementing the fix above. A human will review and approve in the shared workspace before merge._`,
  ].join('\n');
  return { title, body };
}

export async function handoffToAlook(
  report: ProofReport,
  ctx: { endpoint: string; canary: string; dryRun?: boolean },
): Promise<Handoff> {
  const { title, body } = formatIssue(report, ctx);
  const repo = cfg.alookGithubRepo || null;
  const dryRun = ctx.dryRun ?? !repo;

  if (dryRun || !repo) {
    return { filed: false, repo, title, body };
  }

  // Real filing: requires `gh` auth with access to the configured repo. The new
  // issue fires the repo's webhook → Alook Trigger → fixer agent.
  const { stdout } = await run('gh', [
    'issue',
    'create',
    '--repo',
    repo,
    '--title',
    title,
    '--body',
    body,
  ]);
  return { filed: true, repo, title, body, url: stdout.trim() };
}
