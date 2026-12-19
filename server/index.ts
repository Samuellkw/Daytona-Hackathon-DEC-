// BreakIn dashboard server: serves the UI and streams a live pipeline run over SSE.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { createSandbox, deployTargetApp } from '../src/daytona/sandbox.ts';
import { runAttack } from '../src/agents/attacker.ts';
import { proveLeak } from '../src/agents/prover.ts';
import { handoffToAlook } from '../src/alook/handoff.ts';
import { judge } from '../src/engine/oracle.ts';
import { cfg } from '../src/config.ts';

const PORT = Number(process.env.DASHBOARD_PORT || 4173);
type Emit = (event: string, data: unknown) => void;

async function runPipeline(emit: Emit, opts: { repo?: string } = {}): Promise<void> {
  const canary = `CANARY-${randomUUID()}`;
  const t0 = Date.now();
  emit('meta', {
    attacker: cfg.nosana.enabled ? cfg.nosana.model + ' (Nosana)' : 'deterministic fallback (no Nosana key)',
    prover: cfg.qwen.enabled ? cfg.qwen.model + ' (Qwen)' : 'deterministic fallback (no Qwen key)',
  });

  // 1 CONTAIN (Daytona)
  emit('stage', { id: 'contain', status: 'running' });
  const box = await createSandbox('before');
  emit('log', `Daytona sandbox ${box.id.slice(0, 8)} booted`);
  const { port } = await deployTargetApp(box, { fix: false, canary });
  emit('log', `vulnerable build deployed on :${port}`);
  emit('stage', { id: 'contain', status: 'done', detail: box.id.slice(0, 8) });

  // 2 ATTACK (Nosana)
  emit('stage', { id: 'attack', status: 'running' });
  const attack = await runAttack(box, port, {
    username: 'alice',
    password: 'alice-pw',
    onLog: (l) => emit('log', l.line),
  });
  const verdict = judge(attack.probes, canary);
  emit('stage', { id: 'attack', status: verdict.leaked ? 'done' : 'fail', detail: verdict.leaked ? 'leak found' : 'no leak' });

  // 3 PROVE (Qwen)
  emit('stage', { id: 'prove', status: 'running' });
  const report = await proveLeak(box, port, verdict, attack, (l) => emit('log', l));
  if (report?.screenshot) emit('screenshot', { dataUrl: `data:image/png;base64,${report.screenshot}` });
  if (report) emit('verdict', { ...report, screenshot: undefined });
  emit('stage', { id: 'prove', status: 'done', detail: report?.source });
  await box.destroy();

  // 4 FIX (Alook) — file the real GitHub issue when a repo is given; that issue
  // is what wakes the Alook fixer agent. Non-fatal if filing fails.
  emit('stage', { id: 'fix', status: 'running' });
  const endpoint = `/api/patients/${verdict.evidence[0]?.targetId ?? 2}/record`;
  let handoff = null;
  if (report) {
    try {
      handoff = await handoffToAlook(report, { endpoint, canary, dryRun: !opts.repo });
      if (handoff.filed) emit('log', `Alook trigger: opened ${handoff.url} — fixer agent will pick it up`);
    } catch (err) {
      emit('log', `issue filing failed (${(err as Error).message.slice(0, 80)}) — drafted locally instead`);
      handoff = await handoffToAlook(report, { endpoint, canary, dryRun: true });
    }
    emit('issue', { title: handoff.title, body: handoff.body, filed: handoff.filed, repo: handoff.repo, url: handoff.url });
  }
  emit('stage', { id: 'fix', status: 'done', detail: handoff?.filed ? 'issue filed → Alook' : 'issue drafted' });

  // 5 RETEST (Daytona + Nosana)
  emit('stage', { id: 'retest', status: 'running' });
  const box2 = await createSandbox('after');
  emit('log', `Daytona sandbox ${box2.id.slice(0, 8)} booted for retest`);
  const r2 = await deployTargetApp(box2, { fix: true, canary });
  const attack2 = await runAttack(box2, r2.port, { username: 'alice', password: 'alice-pw', onLog: (l) => emit('log', l.line) });
  const verdict2 = judge(attack2.probes, canary);
  await box2.destroy();
  emit('stage', { id: 'retest', status: verdict2.leaked ? 'fail' : 'done', detail: verdict2.leaked ? 'still leaking' : 'blocked (403)' });

  emit('result', {
    before: verdict.leaked ? 'LEAK' : 'SAFE',
    after: verdict2.leaked ? 'LEAK' : 'SAFE',
    seconds: ((Date.now() - t0) / 1000).toFixed(1),
    ok: verdict.leaked && !verdict2.leaked,
  });
  emit('done', {});
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url || '/', `http://localhost:${PORT}`);
  if (url.pathname === '/' || url.pathname === '/index.html') {
    const html = await readFile(new URL('../web/index.html', import.meta.url), 'utf8');
    res.writeHead(200, { 'content-type': 'text/html' });
    return res.end(html);
  }
  if (url.pathname === '/api/run') {
    res.writeHead(200, {
      'content-type': 'text/event-stream',
      'cache-control': 'no-cache',
      connection: 'keep-alive',
    });
    const emit: Emit = (event, data) => res.write(`data: ${JSON.stringify({ event, data })}\n\n`);
    const repo = url.searchParams.get('repo')?.trim();
    if (repo) (cfg as { alookGithubRepo: string }).alookGithubRepo = repo;
    try {
      await runPipeline(emit, { repo: repo || undefined });
    } catch (err) {
      emit('error', { message: (err as Error).message });
    } finally {
      res.end();
    }
    return;
  }
  res.writeHead(404);
  res.end('not found');
});

server.listen(PORT, () => console.log(`BreakIn dashboard → http://localhost:${PORT}`));
