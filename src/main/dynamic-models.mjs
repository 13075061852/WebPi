import fs from "node:fs";
import path from "node:path";

/**
 * Dynamic provider model discovery layered cleanly on top of the Pi SDK catalog.
 *
 * Design guarantees across Pi kernel upgrades:
 * 1. Built-in / pi.dev / models.json models ALWAYS take precedence over dynamic
 *    entries with the same ID — when a future Pi kernel ships official specs for
 *    a model (e.g. MiniMax-M4), the kernel entry wins automatically.
 * 2. Any new chat model returned by a configured provider's live /models API
 *    that is not yet in the kernel catalog is synthesized from the provider's
 *    flagship template (plus optional curated hints) and merged without dropping
 *    existing chat, image, or classifier models.
 * 3. Discovered models persist to a local cache file so offline startup and
 *    session model restore succeed immediately without blocking on the network.
 */

const CACHE_SCHEMA = 1;
const DEFAULT_TTL_MS = 30 * 60 * 1000;
const DEFAULT_TIMEOUT_MS = 8_000;
const MAX_CONCURRENCY = 4;
const MAX_GOOGLE_PAGES = 3;

const CUSTOM_EXTENSION_PROVIDERS = new Set(["stepfun", "naive"]);

// Providers that already use personalized catalogs, OAuth-only proprietary backends,
// regionless cloud gateways, or massive uncurated hubs unsuitable for blind listing.
const SKIP_DISCOVERY_PROVIDERS = new Set([
  "openrouter",
  "openai-codex",
  "github-copilot",
  "google-ai-ultra",
  "radius",
  "amazon-bedrock",
  "google-vertex",
  "azure",
  "cloudflare-ai-gateway",
  "cloudflare-workers-ai",
  "opencode",
  "opencode-go",
  "vercel-ai-gateway",
  "huggingface",
  "typesafe",
]);

const NON_CHAT_PREFIX_RE = /^(?:tts|asr|whisper|dall-e|gpt-image|sora|veo|imagen|lyria|chirp|speech|music|t2a|video|hailuo|minimax-h\d|embo|embed|text-embedding|bge-|rerank|moderation|omni-moderation|realtime|audio|transcribe|computer-use|ft:|batch|cogview|cogvideo|characterglm|aqa\b)/i;
const NON_CHAT_FRAGMENT_RE = /(?:embedding|rerank|moderation|whisper|\btts\b|\basr\b|speech|music|-audio\b|audio-preview|native-audio|realtime|transcribe|image-gen|image-preview|dall-e|imagen|\bveo\b|\bsora\b|video|vl-embed|-ocr$|-mt$|-gui\b|-router\b|voxtral|codex-mini-latest-audio|search-preview|search-api|-instruct$)/i;

// Provider-specific chat family filters for endpoints that mix chat with media/legacy models.
const PROVIDER_CHAT_ALLOW = {
  minimax: /^(?:minimax-m|abab)/i,
  "minimax-cn": /^(?:minimax-m|abab)/i,
  openai: /^(?:gpt-[4-9]|o[1-9]|codex|chatgpt-)/i,
  anthropic: /^claude-/i,
  google: /^gemini-/i,
  stepfun: /^step-(?!tts|asr|1x|video|audio|gui|router)/i,
  deepseek: /^deepseek-/i,
  moonshotai: /^(?:kimi|moonshot)/i,
  "moonshotai-cn": /^(?:kimi|moonshot)/i,
  "kimi-coding": /^(?:kimi|moonshot)/i,
  xai: /^grok-(?!.*(?:image|imagine|video))/i,
  zai: /^glm-/i,
  "zai-coding-cn": /^glm-/i,
  mistral: /^(?:mistral|ministral|codestral|devstral|magistral|pixtral|mixtral)/i,
  xiaomi: /^mimo/i,
  "xiaomi-token-plan-ams": /^mimo/i,
  "xiaomi-token-plan-cn": /^mimo/i,
  "xiaomi-token-plan-sgp": /^mimo/i,
  "qwen-token-plan": /^(?:qwen|qwq|qvq|kimi|glm|minimax|deepseek)/i,
  "qwen-token-plan-cn": /^(?:qwen|qwq|qvq|kimi|glm|minimax|deepseek)/i,
  "qwen-token-plan-individual": /^(?:qwen|qwq|qvq|kimi|glm|minimax|deepseek)/i,
  "qwen-token-plan-individual-cn": /^(?:qwen|qwq|qvq|kimi|glm|minimax|deepseek)/i,
};

// Optional public spec hints for newly released flagship models not yet in the bundled Pi kernel.
// Never overrides an official entry once the Pi kernel adds the same model ID.
const KNOWN_MODEL_HINTS = {
  "minimax:minimax-m4": {
    name: "MiniMax-M4",
    reasoning: true,
    input: ["text", "image"],
    contextWindow: 1_000_000,
    maxTokens: 262_144,
    cost: { input: 0.8, output: 3.1, cacheRead: 0.05, cacheWrite: 0 },
  },
  "minimax-cn:minimax-m4": {
    name: "MiniMax-M4",
    reasoning: true,
    input: ["text", "image"],
    contextWindow: 1_000_000,
    maxTokens: 262_144,
    cost: { input: 0.8, output: 3.1, cacheRead: 0.05, cacheWrite: 0 },
  },
  "minimax:minimax-m4-highspeed": {
    name: "MiniMax-M4-highspeed",
    reasoning: true,
    input: ["text", "image"],
    contextWindow: 1_000_000,
    maxTokens: 262_144,
  },
  "minimax-cn:minimax-m4-highspeed": {
    name: "MiniMax-M4-highspeed",
    reasoning: true,
    input: ["text", "image"],
    contextWindow: 1_000_000,
    maxTokens: 262_144,
  },
};

function trimTrailingSlash(url) {
  return String(url || "").trim().replace(/\/+$/, "");
}

function isChatModelEntry(model) {
  return model && (model.type === undefined || model.type === "chat");
}

/**
 * Determine whether a dynamically returned model ID represents a usable chat model.
 */
export function isChatModelId(providerId, id, raw = null) {
  const cleanId = String(id || "").trim();
  if (!cleanId || cleanId.length > 160 || /\s/.test(cleanId)) return false;

  // Respect explicit non-chat metadata when the provider reports it.
  if (raw && typeof raw === "object") {
    const type = typeof raw.type === "string" ? raw.type.toLowerCase() : "";
    if (type && !["chat", "model", "language", "text"].includes(type)) return false;
    if (Array.isArray(raw.supportedGenerationMethods) && !raw.supportedGenerationMethods.includes("generateContent")) {
      return false;
    }
  }

  if (NON_CHAT_PREFIX_RE.test(cleanId) || NON_CHAT_FRAGMENT_RE.test(cleanId)) return false;

  const allow = PROVIDER_CHAT_ALLOW[providerId];
  if (allow && !allow.test(cleanId)) return false;

  // Exclude OpenAI dated snapshots of legacy models or fine-tunes / audio variants.
  if (providerId === "openai" && /(?:^gpt-4-0314|^gpt-4-0613|^gpt-4-32k|preview-tts|-live$)/i.test(cleanId)) {
    return false;
  }

  return true;
}

/**
 * Build candidate model-listing endpoint requests for a provider.
 * Returns null if the provider should not be dynamically polled.
 */
export function resolveDiscoverySpec(provider) {
  const id = String(provider?.id || provider?.providerId || "").trim();
  if (!id || SKIP_DISCOVERY_PROVIDERS.has(id)) return null;

  const baseUrl = trimTrailingSlash(provider?.baseUrl);
  if (!baseUrl || !/^https?:\/\//i.test(baseUrl)) return null;

  if (id === "minimax" || id === "minimax-cn") {
    const endpoints = [];
    const originRoot = baseUrl.replace(/\/anthropic$/i, "");
    if (originRoot !== baseUrl) {
      endpoints.push({ url: `${originRoot}/v1/models`, authStyle: "bearer", kind: "openai" });
      endpoints.push({ url: `${baseUrl}/v1/models`, authStyle: "anthropic", kind: "anthropic" });
    } else if (/\/v\d+$/i.test(baseUrl)) {
      endpoints.push({ url: `${baseUrl}/models`, authStyle: "bearer", kind: "openai" });
    } else {
      endpoints.push({ url: `${baseUrl}/v1/models`, authStyle: "bearer", kind: "openai" });
      endpoints.push({ url: `${baseUrl}/anthropic/v1/models`, authStyle: "anthropic", kind: "anthropic" });
    }
    return { id, endpoints };
  }

  if (id === "anthropic") {
    const url = /\/v\d+$/i.test(baseUrl) ? `${baseUrl}/models` : `${baseUrl}/v1/models`;
    return { id, endpoints: [{ url, authStyle: "anthropic", kind: "anthropic" }] };
  }

  if (id === "google") {
    const url = `${baseUrl}/models`;
    return { id, endpoints: [{ url, authStyle: "google", kind: "google" }] };
  }

  if (id === "deepseek") {
    const endpoints = /\/v\d+$/i.test(baseUrl)
      ? [{ url: `${baseUrl}/models`, authStyle: "bearer", kind: "openai" }]
      : [
          { url: `${baseUrl}/v1/models`, authStyle: "bearer", kind: "openai" },
          { url: `${baseUrl}/models`, authStyle: "bearer", kind: "openai" },
        ];
    return { id, endpoints };
  }

  if (id === "mistral" || id === "fireworks") {
    const url = /\/v\d+$/i.test(baseUrl) ? `${baseUrl}/models` : `${baseUrl}/v1/models`;
    return { id, endpoints: [{ url, authStyle: "bearer", kind: "openai" }] };
  }

  // Generic OpenAI-compatible (and future Pi kernel) providers:
  // If baseUrl ends with a version segment (/v1, /v4, etc.) query /models directly;
  // otherwise try /v1/models then /models.
  if (/\/v\d+$/i.test(baseUrl)) {
    return { id, endpoints: [{ url: `${baseUrl}/models`, authStyle: "bearer", kind: "openai" }] };
  }

  return {
    id,
    endpoints: [
      { url: `${baseUrl}/v1/models`, authStyle: "bearer", kind: "openai" },
      { url: `${baseUrl}/models`, authStyle: "bearer", kind: "openai" },
    ],
  };
}

/**
 * Parse a provider /models response body into normalized model descriptors.
 */
export function parseModelListResponse(kind, payload) {
  if (!payload || typeof payload !== "object") return { items: [], nextPageToken: null };

  if (kind === "google") {
    const list = Array.isArray(payload.models) ? payload.models : [];
    const items = [];
    for (const entry of list) {
      if (!entry || typeof entry !== "object") continue;
      const rawName = String(entry.name || "").trim();
      const id = rawName.replace(/^models\//, "");
      if (!id) continue;
      items.push({
        id,
        name: typeof entry.displayName === "string" && entry.displayName.trim() ? entry.displayName.trim() : id,
        contextWindow: Number.isFinite(entry.inputTokenLimit) && entry.inputTokenLimit > 0 ? entry.inputTokenLimit : undefined,
        maxTokens: Number.isFinite(entry.outputTokenLimit) && entry.outputTokenLimit > 0 ? entry.outputTokenLimit : undefined,
        supportedGenerationMethods: Array.isArray(entry.supportedGenerationMethods) ? entry.supportedGenerationMethods : undefined,
      });
    }
    const nextPageToken = typeof payload.nextPageToken === "string" && payload.nextPageToken.trim() ? payload.nextPageToken.trim() : null;
    return { items, nextPageToken };
  }

  const list = Array.isArray(payload)
    ? payload
    : Array.isArray(payload.data)
      ? payload.data
      : Array.isArray(payload.models)
        ? payload.models
        : [];

  const items = [];
  for (const entry of list) {
    if (!entry || typeof entry !== "object") continue;
    const id = String(entry.id || entry.model || "").trim();
    if (!id) continue;
    const displayName = typeof entry.display_name === "string" && entry.display_name.trim()
      ? entry.display_name.trim()
      : typeof entry.name === "string" && entry.name.trim()
        ? entry.name.trim()
        : undefined;
    const contextWindow = Number(entry.context_length ?? entry.max_context_length ?? entry.contextWindow ?? 0);
    const maxTokens = Number(entry.max_output_tokens ?? entry.max_completion_tokens ?? entry.maxTokens ?? 0);
    items.push({
      id,
      name: displayName || id,
      type: typeof entry.type === "string" ? entry.type : undefined,
      contextWindow: Number.isFinite(contextWindow) && contextWindow > 0 ? contextWindow : undefined,
      maxTokens: Number.isFinite(maxTokens) && maxTokens > 0 ? maxTokens : undefined,
    });
  }

  return { items, nextPageToken: null };
}

function pickTemplateModel(baseChatModels) {
  if (!Array.isArray(baseChatModels) || !baseChatModels.length) return null;
  const score = (model) => {
    let s = 0;
    const id = String(model.id || "").toLowerCase();
    if (model.reasoning) s += 40;
    if (Array.isArray(model.input) && model.input.includes("image")) s += 20;
    if (!/(?:flash|mini|nano|lite|haiku|highspeed|instant|small|preview)/i.test(id)) s += 25;
    s += Math.min(30, Math.floor((model.contextWindow || 0) / 50_000));
    return s;
  };
  return [...baseChatModels].sort((a, b) => score(b) - score(a))[0];
}

function cloneCompatWithoutModelSpecifics(compat) {
  if (!compat || typeof compat !== "object") return undefined;
  const copy = { ...compat };
  // Avoid forcing model-specific adaptive thinking flags onto unknown future models.
  delete copy.forceAdaptiveThinking;
  return Object.keys(copy).length ? copy : undefined;
}

/**
 * Synthesize a complete Pi SDK chat model object for a dynamically discovered ID
 * that is not yet present in the provider's built-in catalog.
 */
export function synthesizeModelDefinition(providerId, discovered, baseChatModels, providerBaseUrl = "") {
  const template = pickTemplateModel(baseChatModels);
  const hint = KNOWN_MODEL_HINTS[`${providerId}:${String(discovered.id || "").toLowerCase()}`] || null;
  const api = template?.api || (providerId === "anthropic" || providerId.startsWith("minimax") ? "anthropic-messages" : providerId === "google" ? "google-generative-ai" : "openai-completions");
  const baseUrl = template?.baseUrl || trimTrailingSlash(providerBaseUrl);
  if (!baseUrl) return null;

  const model = {
    id: discovered.id,
    name: hint?.name || discovered.name || discovered.id,
    api,
    provider: providerId,
    baseUrl,
    reasoning: hint?.reasoning ?? template?.reasoning ?? false,
    input: hint?.input ? [...hint.input] : Array.isArray(template?.input) ? [...template.input] : ["text"],
    cost: hint?.cost ? { ...hint.cost } : { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: discovered.contextWindow || hint?.contextWindow || template?.contextWindow || 128_000,
    maxTokens: discovered.maxTokens || hint?.maxTokens || template?.maxTokens || 16_384,
    type: "chat",
  };

  if (template?.inputLimits) model.inputLimits = structuredClone(template.inputLimits);
  const compat = cloneCompatWithoutModelSpecifics(template?.compat);
  if (compat) model.compat = compat;

  return model;
}

function buildAuthHeaders(authStyle, apiKey, extraHeaders = null) {
  const headers = { accept: "application/json", ...(extraHeaders || {}) };
  if (authStyle === "anthropic") {
    headers["x-api-key"] = apiKey;
    headers["anthropic-version"] = "2023-06-01";
  } else if (authStyle === "google") {
    headers["x-goog-api-key"] = apiKey;
  } else {
    headers.authorization = `Bearer ${apiKey}`;
  }
  return headers;
}

function formatDiscoveryError(error) {
  const status = Number(error?.status || 0);
  if (status === 401 || status === 403) return `HTTP ${status} 鉴权失败（请检查 API Key 是否正确或对应站点是否正确）`;
  if (status === 404) return "HTTP 404 接口未开放模型列表";
  if (status >= 500) return `HTTP ${status} 服务端暂时不可用`;
  const msg = String(error?.message || error || "").trim();
  if (/abort|timeout/i.test(msg)) return "请求超时";
  return msg || "同步失败";
}

async function fetchEndpointModels(endpoint, apiKey, extraHeaders, { fetchImpl, signal, timeoutMs }) {
  const all = [];
  let pageToken = null;
  const maxPages = endpoint.kind === "google" ? MAX_GOOGLE_PAGES : 1;

  for (let page = 0; page < maxPages; page++) {
    const url = new URL(endpoint.url);
    if (endpoint.kind === "google") {
      url.searchParams.set("pageSize", "100");
      if (pageToken) url.searchParams.set("pageToken", pageToken);
    }
    const reqSignal = signal
      ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)])
      : AbortSignal.timeout(timeoutMs);
    const res = await fetchImpl(url.toString(), {
      method: "GET",
      headers: buildAuthHeaders(endpoint.authStyle, apiKey, extraHeaders),
      signal: reqSignal,
    });
    if (!res.ok) {
      const err = new Error(`HTTP ${res.status}`);
      err.status = res.status;
      throw err;
    }
    const body = await res.json();
    const parsed = parseModelListResponse(endpoint.kind, body);
    all.push(...parsed.items);
    if (!parsed.nextPageToken) break;
    pageToken = parsed.nextPageToken;
  }

  return all;
}

async function discoverProviderModels(spec, apiKey, extraHeaders, opts) {
  let lastError = null;
  for (const endpoint of spec.endpoints) {
    try {
      const items = await fetchEndpointModels(endpoint, apiKey, extraHeaders, opts);
      const deduped = new Map();
      for (const item of items) {
        if (!isChatModelId(spec.id, item.id, item)) continue;
        if (!deduped.has(item.id)) {
          deduped.set(item.id, {
            id: item.id,
            ...(item.name && item.name !== item.id ? { name: item.name } : {}),
            ...(item.contextWindow ? { contextWindow: item.contextWindow } : {}),
            ...(item.maxTokens ? { maxTokens: item.maxTokens } : {}),
          });
        }
      }
      return [...deduped.values()];
    } catch (error) {
      lastError = error;
      if (opts.signal?.aborted) throw error;
    }
  }
  throw lastError || new Error("Model discovery failed");
}

function listProvidersFromRuntime(runtime) {
  const raw = runtime?.getProviders?.();
  return Array.isArray(raw) ? raw : Object.values(raw || {});
}

function getProviderModels(runtime, providerId) {
  if (typeof runtime?.getAllModels === "function") return runtime.getAllModels(providerId) || [];
  if (typeof runtime?.getModels === "function") return runtime.getModels(providerId) || [];
  return [];
}

/**
 * Create a persistent dynamic model manager that discovers new models from
 * configured providers' live /models APIs and overlays them onto any ModelRuntime.
 */
export function createDynamicModelManager({
  cacheFile = null,
  fetchImpl = globalThis.fetch,
  ttlMs = DEFAULT_TTL_MS,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  logger = null,
} = {}) {
  let cache = { schema: CACHE_SCHEMA, providers: {} };
  /** @type {WeakMap<object, Map<string, Set<string>>>} */
  const appliedOverlays = new WeakMap();
  /** @type {Promise<object>|null} */
  let refreshInFlight = null;

  function loadCache() {
    if (!cacheFile) return;
    try {
      const parsed = JSON.parse(fs.readFileSync(cacheFile, "utf8"));
      if (parsed && parsed.schema === CACHE_SCHEMA && parsed.providers && typeof parsed.providers === "object") {
        cache = { schema: CACHE_SCHEMA, providers: { ...parsed.providers } };
      }
    } catch { /* Missing or corrupted cache starts empty. */ }
  }

  function saveCache() {
    if (!cacheFile) return;
    try {
      fs.mkdirSync(path.dirname(cacheFile), { recursive: true });
      const tmp = `${cacheFile}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(cache, null, 2), { mode: 0o600 });
      fs.renameSync(tmp, cacheFile);
    } catch (error) {
      logger?.info?.("[dynamic-models] save cache failed:", error?.message || error);
    }
  }

  loadCache();

  function overlayMapFor(runtime) {
    let map = appliedOverlays.get(runtime);
    if (!map) {
      map = new Map();
      appliedOverlays.set(runtime, map);
    }
    return map;
  }

  /**
   * Apply cached dynamic models onto a ModelRuntime instance without overwriting
   * any model already shipped by the Pi kernel, pi.dev catalog, or models.json.
   */
  function applyToRuntime(runtime, targetProviders = null) {
    if (!runtime || typeof runtime.registerProvider !== "function") return { added: 0, changed: false };
    const overlays = overlayMapFor(runtime);
    const providers = listProvidersFromRuntime(runtime);
    const byId = new Map(providers.map((p) => [p.id || p.providerId, p]));

    const candidateIds = targetProviders
      ? [...new Set(targetProviders)]
      : [...new Set([...Object.keys(cache.providers), ...overlays.keys()])];

    let totalAdded = 0;
    let changed = false;

    for (const providerId of candidateIds) {
      const provider = byId.get(providerId);
      if (!provider) continue;

      const prevAdded = overlays.get(providerId) || new Set();
      const isCustom = CUSTOM_EXTENSION_PROVIDERS.has(providerId);

      // For built-in providers that we previously overlaid, unregister first so we read
      // the freshest built-in + pi.dev remote catalog + models.json list before re-merging.
      if (!isCustom && prevAdded.size > 0 && typeof runtime.unregisterProvider === "function") {
        try {
          runtime.unregisterProvider(providerId);
        } catch { /* Keep going with current provider snapshot. */ }
      }

      const rawBaseModels = getProviderModels(runtime, providerId);
      const baseModels = isCustom && prevAdded.size > 0
        ? rawBaseModels.filter((m) => !(isChatModelEntry(m) && prevAdded.has(m.id)))
        : [...rawBaseModels];

      const baseChatModels = baseModels.filter(isChatModelEntry);
      const existingChatIds = new Set(baseChatModels.map((m) => m.id));

      const cachedEntries = Array.isArray(cache.providers[providerId]?.models)
        ? cache.providers[providerId].models
        : [];

      const additions = [];
      for (const entry of cachedEntries) {
        if (!entry?.id || existingChatIds.has(entry.id)) continue;
        if (!isChatModelId(providerId, entry.id, entry)) continue;
        const synthesized = synthesizeModelDefinition(providerId, entry, baseChatModels, provider.baseUrl);
        if (!synthesized) continue;
        existingChatIds.add(synthesized.id);
        additions.push(synthesized);
      }

      const nextAdded = new Set(additions.map((m) => m.id));
      const sameOverlay = prevAdded.size === nextAdded.size && [...prevAdded].every((id) => nextAdded.has(id));

      if (additions.length > 0) {
        try {
          runtime.registerProvider(providerId, { models: [...baseModels, ...additions] });
          overlays.set(providerId, nextAdded);
          totalAdded += additions.length;
          if (!sameOverlay) changed = true;
        } catch (error) {
          logger?.info?.(`[dynamic-models] register ${providerId} failed:`, error?.message || error);
          overlays.delete(providerId);
        }
      } else {
        if (isCustom && prevAdded.size > 0) {
          try {
            runtime.registerProvider(providerId, { models: baseModels });
          } catch {}
        }
        overlays.delete(providerId);
        if (prevAdded.size > 0) changed = true;
      }
    }

    return { added: totalAdded, changed };
  }

  async function resolveProviderKey(runtime, providerId) {
    if (typeof runtime?.getAuth !== "function") return null;
    try {
      const resolved = await runtime.getAuth(providerId);
      const apiKey = resolved?.auth?.apiKey;
      if (!apiKey || typeof apiKey !== "string") return null;
      return { apiKey, headers: resolved?.auth?.headers || null };
    } catch {
      return null;
    }
  }

  /**
   * Poll live /models endpoints for configured providers, update persistent cache,
   * and apply newly discovered models onto the target runtime(s).
   */
  async function refresh(runtime, {
    providers: onlyProviders = null,
    force = false,
    signal = null,
    runtimes = null,
  } = {}) {
    if (!runtime || typeof fetchImpl !== "function") {
      return { refreshedProviders: [], addedIds: [], errors: {} };
    }
    if (!force && process.env.PI_OFFLINE !== undefined) {
      return { refreshedProviders: [], addedIds: [], errors: {} };
    }
    if (refreshInFlight && !onlyProviders && !force) return refreshInFlight;

    const run = (async () => {
      const available = await runtime.getAvailable().catch(() => []);
      const configuredIds = new Set(available.map((m) => m.provider));
      // Also include any explicitly requested providers (e.g. right after login).
      if (Array.isArray(onlyProviders)) {
        for (const id of onlyProviders) if (id) configuredIds.add(id);
      }

      const providerList = listProvidersFromRuntime(runtime);
      const targets = [];
      const now = Date.now();

      for (const provider of providerList) {
        const id = provider.id || provider.providerId;
        if (!id || !configuredIds.has(id)) continue;
        if (Array.isArray(onlyProviders) && !onlyProviders.includes(id)) continue;
        const spec = resolveDiscoverySpec(provider);
        if (!spec) continue;
        const cached = cache.providers[id];
        if (!force && cached?.checkedAt && now - cached.checkedAt < ttlMs) continue;
        targets.push(spec);
      }

      const refreshedProviders = [];
      const errors = {};
      const addedIds = [];
      let cacheDirty = false;

      const worker = async (queue) => {
        while (queue.length && !signal?.aborted) {
          const spec = queue.shift();
          const auth = await resolveProviderKey(runtime, spec.id);
          if (!auth?.apiKey) continue;
          try {
            const discovered = await discoverProviderModels(spec, auth.apiKey, auth.headers, {
              fetchImpl,
              signal,
              timeoutMs,
            });
            const prevIds = new Set((cache.providers[spec.id]?.models || []).map((m) => m.id));
            const baseChatIds = new Set(
              getProviderModels(runtime, spec.id)
                .filter(isChatModelEntry)
                .filter((m) => !(overlayMapFor(runtime).get(spec.id)?.has(m.id)))
                .map((m) => m.id),
            );
            for (const item of discovered) {
              if (!baseChatIds.has(item.id) && !prevIds.has(item.id)) {
                addedIds.push(`${spec.id}/${item.id}`);
              }
            }
            cache.providers[spec.id] = { checkedAt: Date.now(), models: discovered };
            refreshedProviders.push(spec.id);
            cacheDirty = true;
          } catch (error) {
            errors[spec.id] = formatDiscoveryError(error);
            // Record a brief backoff timestamp only if we already have cached entries,
            // so transient errors don't wipe out previously discovered models.
            if (cache.providers[spec.id]) {
              cache.providers[spec.id] = { ...cache.providers[spec.id], checkedAt: Date.now() };
              cacheDirty = true;
            }
            logger?.info?.(`[dynamic-models] ${spec.id} discovery skipped:`, errors[spec.id]);
          }
        }
      };

      if (targets.length) {
        const queue = [...targets];
        const workers = Array.from({ length: Math.min(MAX_CONCURRENCY, queue.length) }, () => worker(queue));
        await Promise.all(workers);
      }

      if (cacheDirty) saveCache();

      const allRuntimes = new Set([runtime, ...(Array.isArray(runtimes) ? runtimes : [])].filter(Boolean));
      const touched = refreshedProviders.length ? refreshedProviders : onlyProviders;
      if (touched?.length || force) {
        for (const rt of allRuntimes) {
          applyToRuntime(rt, touched?.length ? touched : null);
        }
      }

      return { refreshedProviders, addedIds, errors };
    })();

    if (!onlyProviders && !force) {
      refreshInFlight = run;
      run.finally(() => { if (refreshInFlight === run) refreshInFlight = null; });
    }
    return run;
  }

  function hasStaleProviders(runtime) {
    if (!runtime || process.env.PI_OFFLINE !== undefined) return false;
    const now = Date.now();
    const providers = listProvidersFromRuntime(runtime);
    const snapshot = runtime.snapshot?.configuredProviders;
    if (!snapshot || !snapshot.size) return false;
    for (const provider of providers) {
      const id = provider.id || provider.providerId;
      if (!id || !snapshot.has(id)) continue;
      if (!resolveDiscoverySpec(provider)) continue;
      const checkedAt = cache.providers[id]?.checkedAt || 0;
      if (!checkedAt || now - checkedAt >= ttlMs) return true;
    }
    return false;
  }

  function clearProvider(providerId) {
    if (!providerId || !cache.providers[providerId]) return;
    delete cache.providers[providerId];
    saveCache();
  }

  function getSnapshot() {
    return structuredClone(cache);
  }

  return {
    applyToRuntime,
    refresh,
    hasStaleProviders,
    clearProvider,
    getSnapshot,
  };
}
