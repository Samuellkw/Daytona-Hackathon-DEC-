// Central config, read from the environment (loaded via `node --env-file=.env`).

export type ProviderConfig = {
  apiKey: string;
  baseUrl: string;
  model: string;
  enabled: boolean;
};

const provider = (prefix: string, defBase: string, defModel: string): ProviderConfig => {
  const apiKey = (process.env[`${prefix}_API_KEY`] || '').trim();
  return {
    apiKey,
    baseUrl: (process.env[`${prefix}_BASE_URL`] || defBase).trim(),
    model: (process.env[`${prefix}_MODEL`] || defModel).trim(),
    enabled: apiKey.length > 0,
  };
};

export const cfg = {
  daytonaApiKey: (process.env.DAYTONA_API_KEY || '').trim(),
  nosana: provider('NOSANA', 'https://inference.nosana.com/v1', 'gemma4:e2b'),
  qwen: provider('QWEN', 'https://ap-southeast-1.maas.qwencloudapi.com/compatible-mode/v1', 'qwen3.7-plus'),
  alookGithubRepo: (process.env.ALOOK_GITHUB_REPO || '').trim(),
};

export function assertDaytona(): void {
  if (!cfg.daytonaApiKey) {
    throw new Error('DAYTONA_API_KEY is not set. Copy .env.example to .env and fill it in.');
  }
}
