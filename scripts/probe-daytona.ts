// Checks what this Daytona account's sandboxes can do. Always deletes the sandbox.
import { Daytona } from '@daytona/sdk'

const daytona = new Daytona().v0
const t0 = Date.now()
const sandbox = await daytona.create({ language: 'typescript', ephemeral: true, autoStopInterval: 5 })
console.log(`created in ${Date.now() - t0}ms  cpu=${sandbox.cpu} mem=${sandbox.memory} disk=${sandbox.disk}`)
try {
  const checks: Record<string, string> = {
    system: 'id; node --version; python3 --version; git --version',
    browsers: 'which chromium chromium-browser google-chrome firefox; ls ~/.cache/ms-playwright 2>&1; true',
    playwright: 'npm ls -g --depth=0 2>/dev/null; pip list 2>/dev/null | grep -i playwright; true',
    network: 'for u in https://registry.npmjs.org https://github.com https://cdn.playwright.dev https://deb.debian.org https://example.com; do (c=$(curl -s -o /dev/null -m 8 -w "%{http_code}" $u); echo "$u $c") & done; wait',
  }
  await Promise.all(
    Object.entries(checks).map(async ([name, cmd]) => {
      const r = await sandbox.process.executeCommand(cmd, undefined, undefined, 60)
      console.log(`\n[${name}] exit=${r.exitCode}\n${r.result}`)
    }),
  )
} finally {
  await sandbox.delete()
  console.log('\nsandbox deleted')
}
