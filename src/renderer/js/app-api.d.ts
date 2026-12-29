// Values returned through preload.cjs. Reuse the bridge payloads, without exposing
// PiBridge itself or importing any main-process code at runtime.
type AppBridge = import('../../main/pi-bridge.mjs').PiBridge;
type AppState = ReturnType<AppBridge['publicState']>;
type AppView = ReturnType<AppBridge['snapshotView']>;
type AppPiEvent = { type: string };
type AppPiImage = { type: 'image'; data: string; mimeType: string };
type AppImage = { name: string; data: string; mediaType: string };
type AppFile = { name: string; path: string; size: number };
type AppQueueItem = { sessionId: string; queue: string[]; index: number; revision: number };
type AppQueueImage = Omit<AppQueueItem, 'queue'> & { kind: 'steering' | 'followUp'; imageIndex: number };
// previewDocument's cache is untyped, so describe the two serializable results.
type AppDocument =
  | { ext: 'docx' | 'xlsx' | 'pptx'; bytes: Uint8Array }
  | { ext: 'pdf'; pages: number; image: string; textLayer: unknown };
type AppSession = { file: string; name: string; running: boolean; modified?: string | number; messageCount?: number };
type AppProject = {
  name: string; cwd: string; active: boolean; sessions: AppSession[]; missing?: boolean;
  kind?: 'project' | 'repository'; lastSession?: string | null; repository?: LocalRepository;
};
type ProjectActions = Parameters<NonNullable<RepositoryPanelOptions['renderLocalProjects']>>[3] & { onManage?: RepositoryAction };
type PackageActions = Omit<import('./package-panel.mjs').PackageBridge, 'openExternal'>;

interface AppApi extends PackageActions {
  rendererReady(): PanelReply<StartupProgress>;
  rendererFailed(error: string): PanelReply<void>;
  workspaceReady(error?: string): PanelReply<StartupProgress>;
  minimize(): void;
  maximize(): void;
  close(): void;
  previewMotion(paused: boolean, settle?: boolean): PanelReply;
  expandForPreview(): PanelReply<boolean>;
  onWinState(callback: (state: { maximized: boolean }) => void): () => void;
  onTreeChanged(callback: (change?: { structural?: boolean }) => void): () => void;
  onError(callback: (error: { message: string }) => void): () => void;
  onPiEvent(callback: (payload: {
    event: AppPiEvent; sessionId: string; serverId?: string; cwd?: string; seq?: number;
  }) => void): () => void;
  onState(callback: (state: AppState) => void): () => void;
  getState(): PanelReply<AppState>;
  snapshotView(recent?: boolean): PanelReply<AppView>;
  historyPage(sessionId: string, before: number): PanelReply<ReturnType<AppBridge['historyPage']>>;
  historyIndex(sessionId: string, before: number): PanelReply<ReturnType<AppBridge['historyIndex']>>;
  historyImages(sessionId: string, before: number): PanelReply<ReturnType<AppBridge['historyImages']>>;
  historyImage(sessionId: string, ref: { message: number; part: number } & (
    { inline?: number; toolCallId?: never } | { toolCallId: string; inline?: never }
  )): PanelReply<string>;
  modelQuota(provider: string, force?: boolean): PanelReply<Awaited<ReturnType<AppBridge['modelQuota']>>>;
  refreshModels(options: { force: boolean; providers?: string[] }): PanelReply<{
    models?: (PanelModel | { error: string })[]; addedIds?: string[]; refreshedProviders?: string[];
    errors?: Record<string, string>;
  }>;
  setThinking(level: string): PanelReply<AppState>;
  listResources(): PanelReply<ReturnType<AppBridge['listResources']>>;
  promoteQueued(item: AppQueueItem): PanelReply<AppState>;
  reorderQueued(item: AppQueueItem & { kind: 'steering' | 'followUp'; toIndex: number }): PanelReply<AppState>;
  subagentControl(request: { sessionId:string; toolCallId:string; jobId:string; action:'stop'|'instruct'|'retry'; text?:string }): PanelReply<unknown>;
  nextPrompt(request: { sessionId:string; seq:number; cancel?:boolean }): PanelReply<string>;
  removeQueued(item: AppQueueItem & { edit: boolean; kind: 'steering' | 'followUp' }):
    PanelReply<AppState & { queuedDraft?: { text: string; images: AppImage[] } }>;
  queueImage(item: AppQueueImage & { thumbnail?: boolean }): PanelReply<string>;
  compact(instructions: string, sessionId: string): PanelReply<{
    ok?: boolean; error?: string; tokensBefore?: number; estimatedTokensAfter?: number; summary?: string;
  }>;
  prompt(text: string, options: { preview?: { kind: string } | null; images?: AppPiImage[]; names?: string[] }, sessionId: string): PanelReply<AppState>;
  followUp(text: string, attachments: { names: string[]; images: AppPiImage[] } | undefined, sessionId: string): PanelReply<AppState>;
  abort(sessionId: string): PanelReply<AppState>;
  listSessions(): PanelReply<AppSession[]>;
  deleteSession(file: string): PanelReply<{ switched: boolean }>;
  openSession(file: string): PanelReply<AppState>;
  newSession(cwd?: string): PanelReply<AppState>;
  renameSession(file: string, name: string): PanelReply;
  pickProject(current: string): PanelReply<string | null>;
  useProject(dir: string): PanelReply<boolean>;
  projectAdd(dir: string): PanelReply<AppState>;
  projectsList(options?: { includeRepositories: boolean }): PanelReply<AppProject[]>;
  projectSwitch(cwd: string): PanelReply<AppState>;
  projectOpenFolder(cwd: string): PanelReply<boolean>;
  projectReorder(cwds: string[]): PanelReply;
  projectRename(cwd: string, name: string): PanelReply;
  projectRemove(cwd: string): PanelReply<{ switched: boolean; state: AppState }>;
  openPath(file: string): PanelReply<boolean>;
  copyImage(file: string): PanelReply<boolean>;
  copyFile(file: string): PanelReply<boolean>;
  readFile(file: string): PanelReply<{ path: string; content: string; truncated: boolean; size: number }>;
  artifactFiles(files: string[], options?: {
    imageHashes?: boolean; videoHashes?: boolean; mediaMetadata?: boolean; fileMetadata?: boolean; linkStatus?: boolean;
  }): PanelReply<(string | { file: string; bytes?: number; sha256?: string; status?: string })[]>;
  attachmentFiles(files: string[]): PanelReply<{ file: string; bytes?: number; missing?: boolean }[]>;
  pickAttachments(): PanelReply<{
    files: ((AppFile & { kind: 'file' }) | (AppImage & { kind: 'image' }))[]; skipped: string[];
  }>;
  droppedFileInfo(file: File): PanelReply<{ path: string; directory: boolean } | null>;
  importFiles(files: File[], root: string, target: string): PanelReply<{
    imported: string[]; failed: { name: string; error: string }[];
  }>;
  documentPreview(file: string, page?: number): PanelReply<AppDocument>;
  attachmentPreview(file: string, page?: number): PanelReply<
    (AppDocument & { mediaType?: never; url?: never; content?: never; truncated?: never })
    | { ext: string; mediaType: string; url: string; content?: never; truncated?: never }
    | { ext: string; content: string; truncated: boolean; mediaType?: never; url?: never }
  >;
}

interface Window {
  __haloTouchState?: { y: number; ph: 1 | 2 };
  __haloOs?: { v: number; dy: number; by: number };
  __haloOpenWebsite(sessionId: string, value: string): Promise<{ opened: boolean }>;
  __haloPreviewTarget(): {
    sessionId: string; visible: boolean; guestId: number | null; url: string;
    rect: { x: number; y: number; width: number; height: number };
  } | null;
  __haloPreviewActivity(value: { x: number; y: number } | null): void;
  __piDebug: { count: number; types: string[]; ignored: number };
  __haloDispatch(event: AppPiEvent, sessionId?: string, seq?: number): void;
  __haloRestoreView(view: AppView): Promise<void>;
  __renderUserMsg(text: string, images?: AppImage[]): void;
  __mdRender: typeof mdRender;
}

type AppTurn = HTMLDivElement & {
  __texts: string[]; __startedAt: number;
  __turnCost?: import('./turn-cost.mjs').TurnCost;
};
type AppWebview = import('electron').WebviewTag;
// Controls accessed by app.js and the panel factories receiving its lookup functions.
type AppElements = Record<string, HTMLElement>
  & Record<'#input', HTMLTextAreaElement>
  & Record<'#authSearch' | '#modelSearch' | '#previewAddress' | '#pvBody .website-toolbar input'
    | '#projectName' | '#conversationName' | '#wallpaperTransparency'
    | '#pkgSearchInput', HTMLInputElement>
  & Record<'button' | '#btnSend' | '#modelRefresh' | '#defModelRefresh' | '.queue-promote' | '.queue-remove, .queue-edit'
    | '.project-new' | '#projectRenameSave' | '#conversationRenameSave' | '.image-prev' | '.image-next'
    | '#pkgApply' | '#pkgPrev' | '#pkgNext' | '#pkgUpdateAll', HTMLButtonElement>
  & { '#wallpaperTransparencyValue': HTMLOutputElement; img: HTMLImageElement; '.think[open]': HTMLDetailsElement;
      '.starter-source': HTMLAnchorElement };
