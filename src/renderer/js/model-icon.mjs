// Lobe Icons (@lobehub/icons-static-svg 1.107.0), MIT, see assets/model-icons/LICENSE.txt.
// Use the serving provider, even when a gateway offers another vendor's model.
const icons = new Map();
for (const [file, providers] of Object.entries({
  'bedrock-color': 'amazon-bedrock',
  'ling-color': 'ant-ling',
  'claude-color': 'anthropic claude',
  'azure-color': 'azure azure-openai',
  'baseten': 'baseten',
  'cerebras-color': 'cerebras',
  'cloudflare-color': 'cloudflare cloudflare-ai-gateway cloudflare-workers-ai',
  'deepseek-color': 'deepseek',
  'fireworks-color': 'fireworks fireworks-ai',
  'githubcopilot': 'github-copilot copilot',
  'gemini-color': 'google gemini google-gemini-cli',
  'google-color': 'google-ai-ultra',
  'vertexai-color': 'google-vertex',
  'groq': 'groq',
  'huggingface-color': 'huggingface',
  'kimi-color': 'kimi kimi-coding kimi-code',
  'meta-color': 'meta',
  'minimax-color': 'minimax minimax-cn',
  'mistral-color': 'mistral',
  'moonshot': 'moonshotai moonshotai-cn moonshot',
  'nvidia-color': 'nvidia',
  'openai': 'openai openai-codex chatgpt codex',
  'opencode': 'opencode opencode-go',
  'openrouter-color': 'openrouter',
  'qwen-color': 'qwen qwen-token-plan qwen-token-plan-cn qwen-token-plan-individual qwen-token-plan-individual-cn',
  'together-color': 'together',
  'vercel': 'vercel-ai-gateway vercel',
  'xai': 'xai grok',
  'xiaomimimo': 'xiaomi xiaomi-token-plan-ams xiaomi-token-plan-cn xiaomi-token-plan-sgp mimo',
  'zai': 'zai zai-coding-cn z.ai',
  'stepfun-color': 'stepfun',
  'ollama': 'ollama',
  'lmstudio': 'lmstudio lm-studio',
  'siliconcloud-color': 'siliconflow siliconcloud',
  'zhipu-color': 'zhipu zhipuai',
  'doubao-color': 'doubao',
  'volcengine-color': 'volcengine',
  'bailian-color': 'dashscope bailian',
  // Site marks from https://pi.dev/favicon.svg (fixed light variant) and https://typesafe.ai/.
  'pi': 'radius',
  'typesafe': 'typesafe',
})) {
  for (const id of providers.split(' ')) icons.set(id, file);
}

export function modelIcon(provider) {
  const label = String(provider || '').trim();
  const file = icons.get(label.toLowerCase().replace(/[ _]+/g, '-'));
  const icon = document.createElement('span');
  icon.className = 'model-icon';
  icon.setAttribute('aria-hidden', 'true');
  const fallback = () => {
    icon.classList.add('initial');
    icon.textContent = (label.match(/[\p{L}\p{N}]/u)?.[0] || '?').toUpperCase();
  };
  if (file) {
    const image = document.createElement('img');
    image.alt = '';
    image.className = file.endsWith('-color') || file === 'typesafe' ? file : 'mono';
    image.onerror = fallback;
    const ext = file === 'typesafe' ? '.png' : '.svg';
    image.src = new URL('../../../assets/model-icons/' + file + ext, import.meta.url).href;
    icon.append(image);
  } else fallback();
  return icon;
}
