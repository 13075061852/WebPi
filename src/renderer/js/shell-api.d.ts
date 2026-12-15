type StartupProgress = {
  elapsedMs: number; ready: boolean; revision: number; timings: Record<string, number>;
  steps: {
    id: 'interface' | 'core' | 'workspace'; label: string; detail: string;
    status: 'pending' | 'active' | 'complete' | 'error';
  }[];
};
type AppUpdateState = {
  status: 'idle' | 'checking' | 'current' | 'development' | 'available' | 'downloading'
    | 'ready' | 'skipped' | 'preparing' | 'waiting' | 'installing' | 'error';
  revision?: number; releaseNotes?: string;
  currentVersion?: string; version?: string | null; percent?: number;
  error?: string | null; tasks?: { name: string }[];
};
type ReleaseNote = { version: string; date: string; body: string; url: string };
interface ShellApi {
  splashDone(): PanelReply<StartupProgress>;
  startupState(): PanelReply<StartupProgress>;
  startupRetry(): PanelReply;
  onStartupProgress(callback: (state: StartupProgress) => void): () => void;
  appUpdateState(): PanelReply<AppUpdateState>;
  checkAppUpdate(): PanelReply<AppUpdateState | void>;
  downloadAppUpdate(): PanelReply<AppUpdateState | void>;
  installAppUpdate(version: string): PanelReply<AppUpdateState>;
  skipAppUpdate(version: string): PanelReply<AppUpdateState>;
  cancelAppUpdateInstall(): PanelReply<AppUpdateState>;
  onAppUpdate(callback: (state: AppUpdateState) => void): () => void;
  releaseHistory(force?: boolean): PanelReply<ReleaseNote[]>;
}
