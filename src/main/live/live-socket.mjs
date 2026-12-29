import { VoiceSocket } from './live-network.mjs';
import { liveApiKey, liveWorkspace } from './live-settings.mjs';

// Bailian recognition and synthesis have separate connections to the same endpoint.
export function createLiveSocket({ workspaceId, apiKey }, network = 'smart') {
  const host = `${liveWorkspace(workspaceId)}.cn-beijing.maas.aliyuncs.com`;
  const url = `wss://${host}/api-ws/v1/inference`;
  return new VoiceSocket(url, {
    maxPayload: 1024 * 1024,
    headers: { Authorization: `Bearer ${liveApiKey(apiKey)}` },
  }, network);
}
