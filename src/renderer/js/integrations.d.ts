// Renderer-facing data from src/main/ipc/git-and-env.mjs.
type EnvironmentTool = {
  id: string; name: string; installed: boolean; version: string | null; path: string | null;
  problem?: 'path' | 'missing' | 'broken' | 'conflict' | null; error?: string | null; conflictPath?: string;
};
type EnvironmentProgress = { id: string | null; state: string; message: string; details?: string; blocked?: boolean; at: number };
type EnvironmentRepair = {
  id: number; status: 'running' | 'skipped' | 'success' | 'partial' | 'failed' | 'cancelled' | 'blocked';
  message: string; output: string;
};
type EnvironmentSnapshot = {
  platform: string; arch?: string; osRelease?: string; installing: boolean; revision: number;
  installer: { available: boolean; automaticAvailable?: boolean; helpUrl?: string; error?: string };
  tools: EnvironmentTool[]; progress: EnvironmentProgress[]; repair?: EnvironmentRepair | null;
};
type GitHubStatus = { available: boolean; accounts: string[]; selectedAccount: string; busy: boolean; error?: string };
type CloudflareStatus = { authorized: boolean; email: string; accounts: { id: string; name: string }[] };

type GitTarget = { account: string; fullName: string };
type GitRemoval = GitTarget & { expectedPath: string; expectedId: string };
type GitRepository = {
  fullName: string; name: string; description: string; localPath: string; defaultBranch: string;
  private: boolean; archived: boolean; canPush?: boolean; account?: string; displayName?: string;
};
type LocalRepository = GitRepository & GitTarget & { folderId: string };
type GitSummary = GitTarget & {
  localPath: string; branch: string; detached: boolean; ahead: number; behind: number; dirty: boolean;
  hasRepository: boolean; hasCommits: boolean; hasUpstream: boolean; conflicts: number;
  remoteBranchMissing?: boolean; remoteCheckedAt?: number; remoteError?: string; error?: string;
};
type GitStatus = GitSummary & {
  canPush?: boolean; remoteMatches?: boolean; missingLocalPath?: string; cloneDirectory?: string;
  files: { path: string; oldPath?: string; status: string }[]; pendingFiles?: string[];
};
type GitChange = { repository: GitRepository; status: GitStatus; cwd: string };
// The picker also accepts a plain repository from earlier bridges.
type GitCreated = { repository: GitRepository; status: null; cwd: null } | (GitRepository & { repository?: never; status?: never });
interface RepositoryApi {
  githubStatus(): PanelReply<GitHubStatus>;
  gitRepositories(input: { account: string; force?: boolean }): PanelReply<{ repositories: GitRepository[] }>;
  gitLocalRepositories(input?: { account?: string }): PanelReply<{ repositories: LocalRepository[] }>;
  gitLocalStatuses(input: { account?: string; refreshRemote: boolean }): PanelReply<{
    statuses: Record<string, GitSummary & { filesCount: number; files?: GitStatus['files']; folderId?: string }>;
  }>;
  gitRepositoryRenameLocal(input: GitTarget & { name: string }): PanelReply<{ displayName: string }>;
  gitRepositoryRemoveLocal(input: GitRemoval): PanelReply<{ removed: boolean; localPath: string; switched: boolean; state: AppState }>;
  gitRepositoryOpenFolder(input: GitTarget): PanelReply<boolean>;
  gitRepositoryStatus(input: GitTarget): PanelReply<GitStatus>;
  gitRepositoryRefreshStatus(input: GitTarget): PanelReply<GitStatus>;
  gitCloneDirectory(input: { directory: string; browse: boolean }): PanelReply<string | null>;
  gitRepositoryClone(input: GitTarget & { parent: string }): PanelReply<GitChange>;
  gitRepositoryUpdate(input: GitTarget): PanelReply<GitChange & { upToDate: boolean }>;
  gitRepositoryUpload(input: GitTarget & { cwd: string; files: string[]; message: string }): PanelReply<GitChange>;
  gitFilePreview(input: GitTarget & { file: string }): PanelReply<{ text: string; truncated?: boolean }>;
  gitCommitMessage(input: GitTarget & { files: string[] }): PanelReply<{ message: string }>;
  gitRepositoryCreate(input: { account: string; name: string; description: string; private: boolean }): PanelReply<GitCreated>;
}
interface IntegrationApi extends RepositoryApi {
  githubSelect(account: string): PanelReply<GitHubStatus>;
  githubLogin(): PanelReply<GitHubStatus>;
  githubLogout(account: string): PanelReply<GitHubStatus>;
  cloudflareStatus(): PanelReply<CloudflareStatus>;
  cloudflareLogin(): PanelReply<CloudflareStatus>;
  cloudflareLogout(): PanelReply<CloudflareStatus>;
  environmentStatus(): PanelReply<EnvironmentSnapshot>;
  environmentInstall(): PanelReply<EnvironmentSnapshot>;
  environmentRepair(): PanelReply<EnvironmentSnapshot & { repairSkipped?: boolean }>;
  environmentRepairStop(): PanelReply;
  onEnvironmentProgress(callback: (state: EnvironmentSnapshot) => void): () => void;
  onEnvironmentRepairProgress(callback: (event: NonNullable<ReturnType<typeof import('../../shared/ipc-contracts.mjs').repairProgress>>) => void): () => void;
}

type RepositoryAction = (repo: LocalRepository) => void;
type RepositoryPanelOptions = {
  root?: Document | HTMLElement; api?: RepositoryApi; context?: () => unknown;
  modalMotion?: Pick<ReturnType<typeof import('./modal-motion.mjs').createModalMotion>, 'open' | 'close'>;
  onOpenProject?: (cwd: string) => void | Promise<void>;
  onClone?: (cwd: string) => void | Promise<void>;
  onRemoveLocal?: (target: GitRemoval) => Promise<void>;
  onChanged?: (cwd: string) => void | Promise<void>;
  renderLocalProjects?: (container: HTMLElement, repositories: LocalRepository[], onManage: RepositoryAction, actions: {
    getStatus?: (repo: LocalRepository) => (GitSummary & { filesCount: number }) | null;
    onRefresh?: RepositoryAction; onOpenFolder?: RepositoryAction; onRemove?: RepositoryAction;
  }) => void | Promise<void>;
};
