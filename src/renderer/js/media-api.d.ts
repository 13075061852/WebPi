// Renderer-facing parts of the preload contracts in ipc/media-and-workspace.mjs.
type ProxyConfig = { mode: 'direct' | 'proxy'; port: number; system?: { flags: number; server?: string } };
type StoreProxyStatus = { supported: boolean; installed: boolean; enabled: boolean };
type DigitalProfile = { photoId: string | null; photoIds: string[]; voiceId: string | null };
type DigitalDraft = { script: string; action: string; scene: string; resolution: string; ratio: string };
type DigitalAsset = {
  id: string; name: string; mime: string; kind: 'photo' | 'voice'; duration: number | null;
  exists: boolean; available: boolean; previewURL: string; quality: string;
};
type DigitalState = { profile: DigitalProfile; draft: DigitalDraft; photos: DigitalAsset[]; voices: DigitalAsset[] };
type DigitalImport = { assets: DigitalAsset[]; errors: string[] } | (DigitalAsset & { data: string });

type VideoSelection = { model: string; duration: number; ratio: string; resolution: string };
type VideoNetwork = { provider: string; network: string };
type VideoRules = {
  ratios: string[]; resolutions: string[]; durations?: number[]; durationsByResolution?: Record<string, number[]>;
  minDuration?: number; maxDuration?: number; supportsFirstFrame?: boolean; requiresFirstFrame?: boolean;
};
type VideoSettings = VideoNetwork & VideoSelection & {
  enabled: boolean; defaultModel: string; hasApiKey: boolean;
  configs: Record<string, VideoNetwork & VideoSelection & { hasApiKey: boolean }>;
  providers: (VideoRules & {
    id: string; name: string; keyUrl: string; models: string[]; defaults: VideoSelection; modelOptions: Record<string, VideoRules>;
  })[];
};
type VideoQuote =
  | { available: true; total: number; rate: number; unit: 'second' | 'video'; currency: string; basis: string; message?: never; detail?: never }
  | { available: false; message: string; detail?: string };
type VideoPrice = { model: string; resolution: string } & VideoQuote;
type VideoConfirmation = VideoNetwork & VideoSelection & {
  id: string; callId: string; prompt: string; providerName: string; firstFrame: boolean;
  modelOptions: Record<string, VideoRules>; estimate?: VideoQuote; modelPrices?: VideoPrice[];
};
type PlaybackStatus = 'ready' | 'deleted' | 'expired' | 'unavailable' | 'unknown';
type VideoIdentity = { id: string; provider: string; cwd: string | null };
type VideoRecord = VideoIdentity & {
  providerName: string; model: string; resolution: string; duration: number; createdAt: string; status: string;
  file: string | null; url: string | null; localStatus: PlaybackStatus;
  actual: { amount: number; unit: string } | null; estimate: { total: number; currency: string } | null;
};

interface MediaApi {
  openExternal(url: string): PanelReply<boolean>;
  onWebsiteZoom(callback: (change: { guestId: number; direction: 'in' | 'out' }) => void): () => void;
  proxyGet(): PanelReply<ProxyConfig>;
  proxySet(config: { mode: ProxyConfig['mode']; port: string }): PanelReply<ProxyConfig>;
  proxyStoreStatus(): PanelReply<StoreProxyStatus>;
  proxyStoreRepair(): PanelReply<StoreProxyStatus>;
  connectivityTest(id: string): PanelReply<
    { status: 'available' | 'connected'; ms: number; code: number; error?: never } | { status: 'failed'; ms: number; error: string }
  >;
  digitalHumanState(): PanelReply<DigitalState>;
  digitalHumanImport(kind: 'voice' | 'photo'): PanelReply<DigitalImport | null>;
  digitalHumanRecording(bytes: Uint8Array): PanelReply<DigitalAsset & { data: string }>;
  digitalHumanAssetDelete(id: string): PanelReply<DigitalState>;
  digitalHumanAssetUpdate(input: { id: string; quality: 'ready'; duration: number }): PanelReply<DigitalState>;
  digitalHumanProfileSave(profile: DigitalProfile): PanelReply<DigitalState>;
  digitalHumanDraftSave(draft: DigitalDraft): PanelReply<DigitalState>;
  videoBalance(input: { provider?: string }): PanelReply<{
    provider: string; provider_name: string; model: string; enabled: boolean;
    available: boolean; message?: string; amount?: number; unit?: string;
  }>;
  videoSettings(): PanelReply<VideoSettings>;
  videoSave(input: (VideoNetwork & VideoSelection & { enabled: boolean; setDefault: boolean; apiKey: string })
    | { provider: string; clearKey: true }): PanelReply<VideoSettings>;
  videoTest(input: VideoNetwork): PanelReply<{ message: string }>;
  videoEstimate(input: VideoNetwork & VideoSelection & { inputImageCount?: number }): PanelReply<VideoQuote>;
  videoModelPrices(input: VideoNetwork & { resolution: string }): PanelReply<VideoPrice[]>;
  videoConfirm(input: { id: string; approved: boolean; options: VideoSelection }): PanelReply<boolean>;
  videoConfirmations(): PanelReply<VideoConfirmation[]>;
  videoHistory(): PanelReply<VideoRecord[]>;
  videoHistoryPlayback(input: VideoIdentity & { source: 'local' | 'remote' }): PanelReply<{ src: string | null; status: PlaybackStatus }>;
}

// Match form controls to their IDs in index.html. Other labels and containers only require HTMLElement.
type MediaElements = Record<string, HTMLElement>
  & Record<'proxyPort' | 'videoApiKey' | 'videoEnabled', HTMLInputElement>
  & Record<'proxyApply' | 'proxyReset' | 'proxyStoreRepair' | 'connectivityTest' | 'videoTest'
    | 'digitalHumanRecordStop' | 'digitalHumanRecordCancel' | 'digitalHumanGenerate', HTMLButtonElement>
  & Record<'videoModel' | 'videoResolution' | 'videoDuration' | 'videoRatio' | 'videoNetwork'
    | 'digitalHumanVoice' | 'digitalHumanResolution' | 'digitalHumanRatio', HTMLSelectElement>
  & Record<'digitalHumanScript' | 'digitalHumanScene' | 'digitalHumanAction', HTMLTextAreaElement>
  & Record<'proxyForm' | 'videoSettingsForm' | 'digitalHumanForm' | 'digitalHumanProfileForm', HTMLFormElement>
  & { videoKeyLink: HTMLAnchorElement; digitalHumanVoicePreview: HTMLAudioElement; digitalHumanConfiguredPhoto: HTMLImageElement };
type MediaLookup = <K extends string>(id: K) => MediaElements[K];
