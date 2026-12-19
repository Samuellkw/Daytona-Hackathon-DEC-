// Quick check that the Nosana attacker model is reachable. Run after setting
// NOSANA_API_KEY (+ BASE_URL/MODEL) in .env:  node --env-file=.env scripts/smoke/nosana.ts
import { cfg } from '../../src/config.ts';
import { chat } from '../../src/llm/client.ts';

if (!cfg.nosana.enabled) {
  console.log('NOSANA_API_KEY not set — skipping. (Pipeline still runs with the deterministic fallback.)');
  process.exit(0);
}
console.log(`Nosana: ${cfg.nosana.model} @ ${cfg.nosana.baseUrl}`);
const reply = await chat(cfg.nosana, [{ role: 'user', content: 'Reply with exactly: OK' }], { maxTokens: 20 });
console.log('reply:', JSON.stringify(reply.trim()));
console.log(reply.toUpperCase().includes('OK') ? '✅ Nosana reachable' : '⚠️ reached, unexpected reply');
