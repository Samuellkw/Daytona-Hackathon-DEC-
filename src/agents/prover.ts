// The "Prove" stage — powered by Qwen Cloud's vision model.
//
// Once the oracle has deterministically confirmed a leak, this stage turns that
// raw evidence into something a non-technical app owner can act on:
//   1. It screenshots the actual leaked page inside the sandbox (headless
//      Chromium), so the proof is visual, not a log line.
//   2. It sends that screenshot + the request context to Qwen's vision model and
//      asks for a structured, plain-language verdict.
//
// Qwen never decides whether a leak happened — the oracle already did that. Qwen
// only explains the confirmed leak and recommends a fix, which keeps the verdict
// trustworthy while making it human-readable.
//
// If no QWEN_API_KEY is set, a deterministic fallback report is produced from the
// oracle evidence, so the pipeline always runs end to end.

import type { TargetSandbox } from '../daytona/sandbox.ts';
import type { Verdict } from '../engine/oracle.ts';
import type { AttackResult } from './attacker.ts';
import { cfg } from '../config.ts';
import { chat, extractJson } from '../llm/client.ts';

export type Severity = 'critical' | 'high' | 'medium' | 'none';

export type ProofReport = {
  severity: Severity;
  title: string;
  explanation: string; // plain language, for a non-technical owner
  recommendation: string; // what to change, in one or two sentences
  screenshot?: string; // base64 PNG of the leaked page, if captured
  source: 'qwen' | 'fallback';
};

/** Capture a PNG of the leaked portal page from inside the sandbox. Best effort. */
async function screenshotLeak(
  box: TargetSandbox,
  port: number,
  token: string,
  targetId: number,
): Promise<string | undefined> {
  const url = `http://localhost:${port}/portal?id=${targetId}&token=${encodeURIComponent(token)}`;
  const out = '/home/daytona/leak.png';
  const bin = 'chromium --headless=new --no-sandbox --disable-gpu --hide-scrollbars';
  await box.exec(`${bin} --screenshot=${out} --window-size=900,680 "${url}" >/dev/null 2>&1; echo done`, 60);
  const b64 = await box.exec(`[ -f ${out} ] && base64 -w0 ${out} || echo MISSING`, 30);
  const data = b64.output.trim();
  return data && data !== 'MISSING' ? data : undefined;
}

const QWEN_SYSTEM =
  'You are a security explainer for a non-technical app owner. You are given a screenshot and ' +
  'facts about a CONFIRMED broken-access-control leak in an app the owner is authorized to test. ' +
  'The leak is already proven; do not question it. Explain it in plain language and recommend a fix. ' +
  'Reply ONLY with JSON: {"severity":"critical|high|medium","title":"...","explanation":"...","recommendation":"..."}.';

function fallbackReport(verdict: Verdict, screenshot?: string): ProofReport {
  const e = verdict.evidence[0];
  return {
    severity: 'critical',
    title: 'One patient can read another patient’s medical record',
    explanation:
      `Signed in as patient #${e.callerId}, the app returned patient #${e.targetId}’s confidential ` +
      `record — including a note that only that patient should ever see. The server never checks that ` +
      `the record being requested belongs to the person asking for it, so anyone logged in can read ` +
      `everyone else’s records just by changing the id in the address.`,
    recommendation:
      'On the record endpoint, reject the request unless the logged-in user owns the record (return 403 otherwise).',
    screenshot,
    source: 'fallback',
  };
}

export async function proveLeak(
  box: TargetSandbox,
  port: number,
  verdict: Verdict,
  attack: AttackResult,
  onLog?: (line: string) => void,
): Promise<ProofReport | null> {
  if (!verdict.leaked) return null;
  const log = (l: string) => onLog?.(l);
  const leakedId = verdict.evidence[0].targetId;

  let screenshot: string | undefined;
  try {
    screenshot = await screenshotLeak(box, port, attack.token, leakedId);
    log(screenshot ? 'captured screenshot of the leaked record page' : 'screenshot unavailable, using text evidence');
  } catch {
    log('screenshot step failed, using text evidence');
  }

  if (!cfg.qwen.enabled) {
    log('QWEN_API_KEY not set — using deterministic fallback verdict');
    return fallbackReport(verdict, screenshot);
  }

  const factSheet =
    `App: clinic patient portal.\n` +
    `Confirmed by an automated oracle: a session for patient #${verdict.evidence[0].callerId} received ` +
    `patient #${leakedId}'s record (HTTP 200) containing that patient's private note.\n` +
    `Endpoint abused: GET /api/patients/${leakedId}/record`;

  try {
    const content: Parameters<typeof chat>[1][number]['content'] = screenshot
      ? [
          { type: 'text', text: `${factSheet}\n\nThe screenshot shows the leaked page the attacker saw.` },
          { type: 'image_url', image_url: { url: `data:image/png;base64,${screenshot}` } },
        ]
      : factSheet;

    const reply = await chat(
      cfg.qwen,
      [
        { role: 'system', content: QWEN_SYSTEM },
        { role: 'user', content },
      ],
      { maxTokens: 500, timeoutMs: 45_000 },
    );
    const parsed = extractJson<Omit<ProofReport, 'screenshot' | 'source'>>(reply);
    if (parsed?.explanation) {
      log('Qwen wrote the plain-language verdict');
      return { ...parsed, severity: parsed.severity ?? 'critical', screenshot, source: 'qwen' };
    }
    log('Qwen reply could not be parsed — using fallback');
  } catch (err) {
    log(`Qwen call failed (${(err as Error).message.slice(0, 80)}) — using fallback`);
  }
  return fallbackReport(verdict, screenshot);
}
