// https://platform.naive.ai/docs/api-quick-start?lang=zh
export function registerNaiveProvider(runtime) {
  runtime.registerProvider('naive', {
    name: 'NaiveAI',
    baseUrl: 'https://api.naive.ai',
    api: 'anthropic-messages',
    apiKey: '${NAIVE_API_KEY}',
    authHeader: true,
    models: [
      { id: 'naive-n0.5-flash', name: 'Naive N0.5 Flash', reasoning: true },
      { id: 'naive-n0.5-lite', name: 'Naive N0.5 Lite', reasoning: false },
    ].map(model => ({
      ...model,
      input: ['text'],
      contextWindow: 1000000,
      // Conservative per-request output budget; the docs specify no output cap.
      maxTokens: 8192,
      cost: { input: 0.10, output: 0.40, cacheRead: 0.01, cacheWrite: 0.125 },
    })),
  });
}
