// Quick check that the Qwen Cloud vision model is reachable. Sends a tiny image
// plus text. Run after setting QWEN_API_KEY in .env:
//   node --env-file=.env scripts/smoke/qwen.ts
import { cfg } from '../../src/config.ts';
import { chat } from '../../src/llm/client.ts';

if (!cfg.qwen.enabled) {
  console.log('QWEN_API_KEY not set — skipping. (Add it to enable the plain-language vision verdict.)');
  process.exit(0);
}
// 1x1 red PNG as a data URL — just proves the image path is accepted.
const redPixel =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
console.log(`Qwen: ${cfg.qwen.model} @ ${cfg.qwen.baseUrl}`);
const reply = await chat(
  cfg.qwen,
  [
    {
      role: 'user',
      content: [
        { type: 'text', text: 'What colour is this image? One word.' },
        { type: 'image_url', image_url: { url: redPixel } },
      ],
    },
  ],
  { maxTokens: 20 },
);
console.log('reply:', JSON.stringify(reply.trim()));
console.log(reply ? '✅ Qwen reachable (vision path accepted)' : '⚠️ empty reply');
