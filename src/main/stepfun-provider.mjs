// https://platform.stepfun.com/docs/zh/api-reference/chat/chat-completion-create
// https://platform.stepfun.com/docs/zh/llm/modeloverview
// https://platform.stepfun.ai/docs/en/pricing/details
const STEPFUN_BASE_COMPAT = {
  supportsStore: false,
  supportsDeveloperRole: false,
  maxTokensField: 'max_tokens',
  supportsLongCacheRetention: false,
};

export function registerStepfunProvider(runtime) {
  runtime.registerProvider('stepfun', {
    name: 'StepFun',
    baseUrl: 'https://api.stepfun.com/v1',
    api: 'openai-completions',
    apiKey: '${STEPFUN_API_KEY}',
    models: [
      {
        id: 'step-5',
        name: 'Step 5',
        reasoning: true,
        input: ['text', 'image'],
        contextWindow: 1000000,
        maxTokens: 65536,
        cost: { input: 1.00, output: 2.70, cacheRead: 0.10, cacheWrite: 0 },
        compat: { ...STEPFUN_BASE_COMPAT, supportsReasoningEffort: true },
        thinkingLevelMap: { minimal: null, low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh', max: 'max' },
      },
      {
        id: 'step-5-preview',
        name: 'Step 5 Preview',
        reasoning: true,
        input: ['text', 'image'],
        contextWindow: 1000000,
        maxTokens: 65536,
        cost: { input: 1.00, output: 2.70, cacheRead: 0.10, cacheWrite: 0 },
        compat: { ...STEPFUN_BASE_COMPAT, supportsReasoningEffort: true },
        thinkingLevelMap: { minimal: null, low: 'low', medium: 'medium', high: 'high' },
      },
      {
        id: 'step-3.7-flash',
        name: 'Step 3.7 Flash',
        reasoning: true,
        input: ['text', 'image'],
        contextWindow: 262144,
        maxTokens: 65536,
        cost: { input: 0.20, output: 1.15, cacheRead: 0.04, cacheWrite: 0 },
        compat: { ...STEPFUN_BASE_COMPAT, supportsReasoningEffort: true },
        thinkingLevelMap: { minimal: null, low: 'low', medium: 'medium', high: 'high' },
      },
      {
        id: 'step-3.5-flash',
        name: 'Step 3.5 Flash',
        reasoning: true,
        input: ['text'],
        contextWindow: 262144,
        maxTokens: 65536,
        cost: { input: 0.10, output: 0.30, cacheRead: 0.02, cacheWrite: 0 },
        compat: { ...STEPFUN_BASE_COMPAT, supportsReasoningEffort: false },
      },
      {
        id: 'step-3.5-flash-2603',
        name: 'Step 3.5 Flash 2603',
        reasoning: true,
        input: ['text'],
        contextWindow: 262144,
        maxTokens: 65536,
        cost: { input: 0.10, output: 0.30, cacheRead: 0.02, cacheWrite: 0 },
        compat: { ...STEPFUN_BASE_COMPAT, supportsReasoningEffort: true },
        thinkingLevelMap: { minimal: null, low: 'low', medium: null, high: 'high' },
      },
      {
        id: 'step-1o-turbo-vision',
        name: 'Step-1o Turbo Vision',
        reasoning: false,
        input: ['text', 'image'],
        contextWindow: 32768,
        maxTokens: 8192,
        cost: { input: 0.36, output: 1.15, cacheRead: 0.07, cacheWrite: 0 },
        compat: { ...STEPFUN_BASE_COMPAT, supportsReasoningEffort: false },
      },
    ],
  });
}
