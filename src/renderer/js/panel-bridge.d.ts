/// <reference path="./integrations.d.ts" />
/// <reference path="./media-api.d.ts" />
// The subset of preload.cjs consumed by the checked renderer panels.
// Opaque results are forwarded to other controllers without local inspection.
type PanelReply<T = unknown> = Promise<
  { ok: true; data: T; error?: never } | { ok: false; error: string; data?: never }
>;
type TreeEntry = { path: string; name: string } & (
  { dir: true; children?: TreeEntry[]; total?: number; version?: string; error?: string } | { dir: false; size?: number }
);
type ServerPort = { port: number; protocol: string; address: string; process: string; pid: string };
type ServerLatency = { id: string; status: 'ok' | 'timeout' | 'unreachable'; ms: number | null; checkedAt: number };
type ServerRow = {
  id: string; name: string; host: string; username: string; port: number; connected: boolean; auth: string;
};
type AuthProvider = {
  id: string; name: string; canOAuth: boolean; canApiKey: boolean; configured: boolean; subscription: boolean;
  accounts?: { id: string; label: string; type?: string; quota: unknown; plan?: string; savedAt?: number; credentialUnavailable?: boolean }[];
  currentId?: string; activeId?: string; hasStored?: boolean; apiKeyName?: string; quotaNotice?: string;
  quotaKind?: string; portalId?: string | null;
};
type PanelModel = { id: string; provider: string; name: string; reasoning: boolean; contextWindow: number; error?: never };
type BuiltinSkill = {
  name: string; title: string; description: string; enabled: boolean;
  category?: string; requires?: string; highlights?: string[]; summary?: string; example?: string; pending?: boolean;
};
type UsageTotals = {
  calls: number; totalTokens: number; input: number; output: number;
  cacheRead: number; cacheWrite: number; cost: number; unpriced: number;
};
type UsageSummary = {
  days: number; sessions: number; totals: UsageTotals; today: UsageTotals & { date: string };
  daily: (UsageTotals & { date: string })[];
  models: (UsageTotals & { key: string })[];
  projects: (UsageTotals & { cwd: string })[];
  sessionDetails: (UsageTotals & { cwd: string; name: string; modified: string; today: UsageTotals })[];
};

type TerminalHistoryStatus = {
  enabled: boolean; encrypted: boolean; blocked: boolean; legacy: boolean; error: string;
};
type TerminalSize = { id: string; cols: number; rows: number };
type TerminalSnapshot = TerminalSize & {
  name: string; project: string; cwd: string; exited?: boolean; commands?: string[]; output: string;
};
type WindowsPty = { backend: 'conpty'; buildNumber: number };
interface TerminalApi {
  ptyList(): PanelReply<{
    terminals: TerminalSnapshot[]; history: TerminalHistoryStatus; activeId?: string; open?: boolean; tiled?: boolean;
  }>;
  ptyStart(options: TerminalSize & { name: string }): PanelReply<{ id: string; cwd: string; pid: number; windowsPty?: WindowsPty }>;
  ptyView(view: { project: string; activeId?: string; open: boolean; tiled: boolean }): PanelReply<void>;
  ptyCommand(input: { id: string; command: string }): PanelReply<void>;
  ptyHistoryStatus(): PanelReply<TerminalHistoryStatus>;
  ptyHistoryRecording(enabled: boolean): PanelReply<TerminalHistoryStatus>;
  ptyHistoryClear(confirmed: true): PanelReply<TerminalHistoryStatus>;
  ptyWrite(input: { id: string; data: string }): PanelReply<void>;
  ptyResize(size: TerminalSize): PanelReply<void>;
  ptyKill(id: string): PanelReply<void>;
  ptyAck(ack: { id: string; size: number }): PanelReply<void>;
  onPtyOut(callback: (output: { id: string; data: string }) => void): () => void;
  onPtyExit(callback: (exit: { id: string; exitCode: number }) => void): () => void;
}

// Only the surface used from the lazily loaded, vendored xterm build.
interface TerminalFit { fit(): void }
interface TerminalWidget {
  cols: number; rows: number;
  options: { windowsPty?: WindowsPty; theme: Record<string, string> };
  buffer: { active: { cursorY: number; getLine(row: number): {
    isWrapped: boolean; length: number;
    getCell(col: number): {getWidth(): number; getChars(): string} | undefined;
  } | undefined } };
  open(mount: HTMLElement): void;
  focus(): void;
  dispose(): void;
  loadAddon(addon: TerminalFit): void;
  registerLinkProvider(provider: ReturnType<typeof import('./terminal/terminal-links.mjs').createTerminalLinkProvider>): void;
  onData(callback: (data: string) => void): void;
  attachCustomKeyEventHandler(handler: (event: KeyboardEvent) => boolean): void;
}

interface Window {
  initTerminals(getCwd: () => string, toast: (message: string, kind: string) => void, openPreview: (url: string) => unknown): void;
  Terminal: new (options: {
    cols?: number; rows?: number; fontFamily: string; fontSize: number; lineHeight: number; cursorStyle: 'bar';
    cursorBlink: boolean; scrollback: number; theme: Record<string, string>; allowTransparency: boolean;
    allowProposedApi: boolean; linkHandler: { activate(event: MouseEvent, url: string): void };
  }) => TerminalWidget;
  FitAddon: { FitAddon: new () => TerminalFit };
  readonly halo: AppApi & TerminalApi & ShellApi & IntegrationApi & MediaApi & {
    readTree(options?: { dir?: string; offset?: number; limit?: number; reveal?: string; query?: string }): PanelReply<{ root: string; tree: TreeEntry[]; total: number; version?: string }>;
    createEntry(options: { parent: string | null; name: string; kind: 'file' | 'dir' }): PanelReply<{ path: string }>;
    deleteEntry(target: string): PanelReply<{ deleted: string }>;
    authProviders(): PanelReply<AuthProvider[]>;
    authRespond(value: string): PanelReply;
    authCancel(): PanelReply;
    authLogin(provider: string, type: 'oauth' | 'api_key'): PanelReply;
    authLogout(provider: string): PanelReply;
    authAccountSwitch(provider: string, id: string): PanelReply<{ label: string; quota: unknown }>;
    authAccountCapture(provider: string, label?: string): PanelReply<{ label: string }>;
    authAccountRemove(provider: string, id: string): PanelReply;
    authAccountRename(provider: string, id: string, label: string): PanelReply;
    authAccountQuotas(provider: string): PanelReply<{ id: string; quota: unknown }[]>;
    setModel(provider: string, id: string): PanelReply;
    listModels(): PanelReply<(PanelModel | { error: string })[]>;
    defaultModelGet(): PanelReply<string>;
    defaultModelSet(key: string): PanelReply;
    pkgBuiltin(): PanelReply<BuiltinSkill[]>;
    pkgBuiltinToggle(name: string, enabled: boolean): PanelReply<BuiltinSkill[]>;
    usageSummary(days: number): PanelReply<UsageSummary>;
    serverList(): PanelReply<{
      items: ServerRow[]; selected: string | null;
      conversations: { file: string; name: string; serverId: string; running: boolean }[];
    }>;
    serverPorts(id: string): PanelReply<{ items: ServerPort[]; updated: number }>;
    serverPreview(id: string, item: ServerPort): PanelReply<string>;
    previewTouch(enabled: boolean): PanelReply;
    serverNewSession(id: string): PanelReply;
    serverSelect(id: string): PanelReply;
    serverDisconnect(id: string): PanelReply;
    serverRemove(id: string): PanelReply;
    serverSave(fields: Record<string, FormDataEntryValue>): PanelReply;
    serverReorder(ids: string[]): PanelReply;
    serverLatencies(force?: boolean): PanelReply<ServerLatency[]>;
    serverLatency(id: string): PanelReply<ServerLatency>;
  };
}
