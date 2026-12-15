/** @param {string} provider */
export const isSubscriptionProvider = (provider) => /^(openai-codex|github-copilot|google-gemini-cli|google-antigravity)$/.test(provider || '');

// Rates come from the active Pi model catalog, in USD per million tokens.
/**
 * @typedef {Partial<Record<'input'|'output'|'cacheRead'|'cacheWrite',number>>} Rates
 * @param {{cost?: Rates & {tiers?: (Rates & {inputTokensAbove:number})[]}} | null} model
 * @param {Rates & {cacheWrite1h?: number}} usage
 */
export function estimateSubscriptionCost(model, usage) {
  if (!model?.cost || !usage) return null;
  const fields = /** @type {const} */ (['input', 'output', 'cacheRead', 'cacheWrite']);
  const tokens = fields.map((key) => Number(usage[key] || 0));
  if (tokens.some((n) => !Number.isFinite(n) || n < 0)) return null;
  const [input, output, cacheRead, cacheWrite] = tokens;
  const totalInput = input + cacheRead + cacheWrite;
  const tiers = Array.isArray(model.cost.tiers) ? model.cost.tiers : [];
  const rates = tiers.filter((tier) => Number.isFinite(tier.inputTokensAbove) && totalInput > tier.inputTokensAbove)
    .sort((a, b) => b.inputTokensAbove - a.inputTokensAbove)[0] || model.cost;
  const values = fields.map((key) => Number(rates[key]));
  if (values.some((n) => !Number.isFinite(n) || n < 0) || !values.some((n) => n > 0)) return null;
  const [inputRate, outputRate, cacheReadRate, cacheWriteRate] = values;
  const longWrite = Math.min(cacheWrite, Math.max(0, Number(usage.cacheWrite1h) || 0));
  return (input * inputRate + output * outputRate + cacheRead * cacheReadRate +
    (cacheWrite - longWrite) * cacheWriteRate + longWrite * inputRate * 2) / 1e6;
}
