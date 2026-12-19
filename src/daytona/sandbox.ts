// Thin wrapper over the Daytona v0 SDK for BreakIn.
// Creates a disposable sandbox, deploys the target app into it, and guarantees
// cleanup. Each attack strategy / app build gets its own isolated sandbox.

import { readFile } from 'node:fs/promises';
import { Daytona } from '@daytona/sdk';
import { assertDaytona } from '../config.ts';

export type ExecResult = { exitCode: number; output: string };

export type TargetSandbox = {
  id: string;
  exec: (cmd: string, timeoutSec?: number) => Promise<ExecResult>;
  previewUrl: (port: number) => Promise<string>;
  destroy: () => Promise<void>;
};

const client = () => {
  assertDaytona();
  // v0 namespace holds create/get/list/delete in SDK 2.x.
  return new Daytona().v0;
};

/** Create a fresh ephemeral sandbox. Boots in well under a second on this org. */
export async function createSandbox(label: string): Promise<TargetSandbox> {
  const daytona = client();
  const sandbox = await daytona.create({
    language: 'typescript',
    ephemeral: true,
    autoStopInterval: 10,
    labels: { app: 'breakin', role: label },
  });

  const exec = async (cmd: string, timeoutSec = 60): Promise<ExecResult> => {
    const r = await sandbox.process.executeCommand(cmd, undefined, undefined, timeoutSec);
    return { exitCode: r.exitCode ?? 0, output: r.result ?? '' };
  };

  return {
    id: sandbox.id,
    exec,
    previewUrl: async (port: number) => (await sandbox.getPreviewLink(port)).url,
    destroy: async () => {
      try {
        await sandbox.delete();
      } catch {
        /* best effort — ephemeral sandboxes also auto-stop */
      }
    },
  };
}

/**
 * Deploy the clinic target app into a sandbox and start it in the background.
 * `fix` selects the patched build; `canary` is the unique secret planted in
 * Bob's record for this run. Returns once the app answers /healthz.
 */
export async function deployTargetApp(
  box: TargetSandbox,
  opts: { fix: boolean; canary: string; port?: number; appPath?: string },
): Promise<{ port: number }> {
  const port = opts.port ?? 8080;
  const appPath = opts.appPath ?? new URL('../../target-app/server.js', import.meta.url).pathname;
  const source = await readFile(appPath, 'utf8');
  const b64 = Buffer.from(source, 'utf8').toString('base64');

  await box.exec(`echo ${b64} | base64 -d > /home/daytona/server.js`);
  const env = `PORT=${port} FIX=${opts.fix ? '1' : '0'} SECRET_CANARY='${opts.canary}'`;
  await box.exec(
    `${env} nohup node /home/daytona/server.js > /home/daytona/app.log 2>&1 & echo started`,
  );

  // Wait for health.
  for (let i = 0; i < 20; i++) {
    const r = await box.exec(`curl -s -m 3 -o /dev/null -w '%{http_code}' http://localhost:${port}/healthz`);
    if (r.output.trim() === '200') return { port };
    await new Promise((res) => setTimeout(res, 500));
  }
  const log = await box.exec('cat /home/daytona/app.log');
  throw new Error(`target app did not become healthy on :${port}\n${log.output}`);
}
