// Look up links by ID only. Never build a browser URL from an auth prompt,
// user-supplied model URL, account identifier or key.
const plan = 'https://mimo.mi.com/platform/console/plan-manage';
const keys = new Map(Object.entries({
  'amazon-bedrock': 'https://console.aws.amazon.com/bedrock',
  'ant-ling': 'https://chat.ant-ling.com/platform/api',
  anthropic: 'https://platform.claude.com/keys/api-keys',
  azure: 'https://ai.azure.com/',
  baseten: 'https://app.baseten.co/settings/api_keys',
  cerebras: 'https://cloud.cerebras.ai/',
  'cloudflare-ai-gateway': 'https://dash.cloudflare.com/profile/api-tokens',
  'cloudflare-workers-ai': 'https://dash.cloudflare.com/profile/api-tokens',
  deepseek: 'https://platform.deepseek.com/api_keys',
  fireworks: 'https://app.fireworks.ai/settings/users/api-keys',
  'github-copilot': 'https://github.com/settings/personal-access-tokens/new',
  google: 'https://aistudio.google.com/apikey',
  'google-vertex': 'https://console.cloud.google.com/apis/credentials',
  groq: 'https://console.groq.com/keys',
  huggingface: 'https://huggingface.co/settings/tokens',
  'kimi-coding': 'https://www.kimi.com/code/console',
  meta: 'https://dev.meta.ai/api-keys',
  minimax: 'https://platform.minimax.io/console/keys',
  'minimax-cn': 'https://platform.minimax.cn/console/keys',
  mistral: 'https://console.mistral.ai/api-keys',
  moonshotai: 'https://platform.kimi.ai/console/api-keys',
  'moonshotai-cn': 'https://platform.kimi.com/console/api-keys',
  naive: 'https://platform.naive.ai/keys?lang=zh',
  nvidia: 'https://build.nvidia.com/settings/api-keys',
  openai: 'https://platform.openai.com/api-keys',
  opencode: 'https://opencode.ai/console',
  'opencode-go': 'https://opencode.ai/console',
  openrouter: 'https://openrouter.ai/settings/keys',
  'qwen-token-plan': 'https://home.qwencloud.com/analytics/token-plan/team-config',
  'qwen-token-plan-cn': 'https://bailian.console.aliyun.com/cn-beijing/subscription/uac-admin/organization/members/list',
  'qwen-token-plan-individual': 'https://home.qwencloud.com/api-keys',
  'qwen-token-plan-individual-cn': 'https://bailian.console.aliyun.com/cn-beijing/subscription/token-plan/personal',
  radius: 'https://radius.earendil.com/o/-/api-keys',
  stepfun: 'https://platform.stepfun.com/interface-key',
  together: 'https://api.together.ai/settings/projects/~current/api-keys',
  typesafe: 'https://console.typesafe.ai/keys',
  'vercel-ai-gateway': 'https://vercel.com/d?title=AI+Gateway+API+Keys&to=%2F%5Bteam%5D%2F~%2Fai-gateway%2Fapi-keys',
  xai: 'https://console.x.ai/team/default/api-keys',
  xiaomi: 'https://mimo.mi.com/platform/console/api-keys',
  'xiaomi-token-plan-ams': plan,
  'xiaomi-token-plan-cn': plan,
  'xiaomi-token-plan-sgp': plan,
  zai: 'https://z.ai/manage-apikey/apikey-list',
  'zai-coding-cn': 'https://bigmodel.cn/apikey/coding-plan-per',
  aimlapi: 'https://aimlapi.com/app/keys',
  novita: 'https://novita.ai/settings/key-management',
}));

const secondary = new Map([
  ['minimax', ['订阅 Key', 'https://platform.minimax.io/console/plan']],
  ['minimax-cn', ['订阅 Key', 'https://platform.minimax.cn/console/plan']],
  ['kimi-coding', ['国际站', 'https://www.kimi.ai/code/console']],
  ['zai', ['团队版', 'https://z.ai/manage-apikey/coding-plan/team/my-plan']],
  ['zai-coding-cn', ['团队版', 'https://bigmodel.cn/apikey/coding-plan-team']],
]);

export function keyLinks(id) {
  const url = keys.get(id);
  if (!url) return [];
  const links = [{ label: '获取 API Key', url }];
  const extra = secondary.get(id);
  if (extra) links.push({ label: extra[0], url: extra[1] });
  return links;
}

const usage = new Map(Object.entries({
  naive: 'https://platform.naive.ai/usage?lang=zh',
  anthropic: 'https://platform.claude.com/spending/billing',
  fireworks: 'https://app.fireworks.ai/account/billing',
  xai: 'https://console.x.ai/team/default/settings/billing',
  together: 'https://api.together.ai/settings/organization/~current/billing',
  radius: 'https://radius.earendil.com/o/-/billing',
  openai: 'https://platform.openai.com/usage',
  openrouter: 'https://openrouter.ai/credits',
  huggingface: 'https://huggingface.co/settings/billing',
  longcat: 'https://longcat.chat/platform/usage?tab=token',
  'qwen-token-plan': 'https://home.qwencloud.com/analytics/token-plan/team',
  'qwen-token-plan-cn': 'https://bailian.console.aliyun.com/cn-beijing/subscription/uac-admin/organization/usage',
  'qwen-token-plan-individual': 'https://home.qwencloud.com/analytics/token-plan/individual',
  'qwen-token-plan-individual-cn': 'https://bailian.console.aliyun.com/cn-beijing/subscription/token-plan/personal/usage-detail',
  'xiaomi-token-plan-ams': plan,
  'xiaomi-token-plan-cn': plan,
  'xiaomi-token-plan-sgp': plan,
  minimax: 'https://platform.minimax.io/console/plan',
  'minimax-cn': 'https://platform.minimax.cn/console/plan',
}));

export function usageLink(id, accountType) {
  if (accountType !== 'api_key' && ['anthropic', 'openai', 'xai'].includes(id)) return undefined;
  return usage.get(id);
}
