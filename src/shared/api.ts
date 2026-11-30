import type {
  AccountInfo,
  Blame,
  Branch,
  Commit,
  SyncState,
  CommitDetails,
  ConflictFile,
  ConflictHunk,
  ConflictSuggestion,
  DeletedAdvice,
  Config,
  DiffSide,
  Explanation,
  FileChange,
  FileCommit,
  FileDiff,
  FixRequest,
  FixResult,
  ForgeInfo,
  ForgeKind,
  GeneratedMessage,
  GraphScope,
  InteractiveRebaseRequest,
  LineAction,
  MergeAdvice,
  MergePreview,
  MergeRequest,
  OperationInfo,
  OpOutcome,
  PostStep,
  RebasePlan,
  RebaseProposal,
  RepoEntry,
  RepoSettingsPatch,
  RepoStatus,
  RepoSummary,
  ResetMode,
  Review,
  ReviewRequest,
  ReviewScope,
  Settings,
  Stash,
  Tag,
  UndoState
} from './types'

export interface Api {
  getConfig(): Promise<Config>
  addRepos(): Promise<RepoEntry[]>
  removeRepo(path: string): Promise<void>
  setOpenTabs(paths: string[]): Promise<void>
  updateSettings(patch: Partial<Settings>): Promise<void> // only the settings the app edits (see applySettings)
  updateRepoSettings(path: string, patch: RepoSettingsPatch): Promise<void> // see applyRepoSettings
  summaries(): Promise<RepoSummary[]>
  status(repo: string): Promise<RepoStatus>
  log(repo: string, scope: GraphScope, days?: number): Promise<Commit[]> // days: active branches only; 0 or omitted = every branch
  sync(repo: string): Promise<SyncState> // commits not pushed and not pulled, for the graph
  branches(repo: string): Promise<Branch[]>
  tags(repo: string): Promise<Tag[]>
  commitDetails(repo: string, sha: string): Promise<CommitDetails>
  commitDiff(repo: string, sha: string, path: string, oldPath?: string | null): Promise<FileDiff | null> // oldPath: renamed in that commit
  fileHistory(repo: string, path: string, rev: string | null, follow: boolean): Promise<FileCommit[]> // rev null: from HEAD
  blame(repo: string, rev: string | null, path: string): Promise<Blame> // rev null: HEAD
  copyText(text: string): Promise<void>
  diff(repo: string, path: string, side: DiffSide): Promise<FileDiff | null>
  stage(repo: string, paths: string[]): Promise<void>
  unstage(repo: string, paths: string[]): Promise<void>
  discard(repo: string, files: FileChange[]): Promise<boolean> // false: could not be journaled, history cleared
  applyLines(repo: string, file: FileDiff, hunk: number, lines: number[] | null, action: LineAction): Promise<void>
  commit(repo: string, message: string, amend: boolean): Promise<void>
  lastMessage(repo: string): Promise<string>
  generateMessage(repo: string): Promise<GeneratedMessage>
  explainCommit(repo: string, sha: string): Promise<Explanation>
  stashMessage(repo: string): Promise<string>
  adviseMerge(repo: string, source: string, target: string): Promise<MergeAdvice>
  mergeMessage(repo: string, source: string, target: string): Promise<string>
  fetch(repo: string): Promise<void>
  fetchAll(): Promise<void>
  pull(repo: string): Promise<OpOutcome>
  push(repo: string, force?: boolean): Promise<void> // force: --force-with-lease --force-if-includes
  switchBranch(repo: string, name: string, remote: boolean): Promise<OpOutcome>
  checkoutCommit(repo: string, sha: string): Promise<void>
  createBranch(repo: string, name: string, at: string, checkout: boolean): Promise<void>
  deleteBranch(repo: string, name: string, force: boolean): Promise<void>
  deleteGoneBranches(repo: string, names: string[]): Promise<string[]>
  createTag(repo: string, name: string, at: string, message: string): Promise<void>
  cherryPick(repo: string, sha: string): Promise<OpOutcome>
  revert(repo: string, sha: string): Promise<OpOutcome>
  reset(repo: string, sha: string, mode: ResetMode): Promise<void>
  continueOperation(repo: string): Promise<OpOutcome>
  abortOperation(repo: string): Promise<void>
  skipOperation(repo: string): Promise<OpOutcome>
  operationInfo(repo: string): Promise<OperationInfo>
  conflictFile(repo: string, path: string): Promise<ConflictFile>
  resolveFile(repo: string, path: string, content: string, source: string): Promise<void>
  resolveSide(repo: string, path: string, side: 'ours' | 'theirs'): Promise<void>
  handOver(repo: string): Promise<void> // opens Claude Code in a terminal with the conflict's context
  suggestConflict(repo: string, path: string, hunks: ConflictHunk[]): Promise<(ConflictSuggestion | null)[]>
  adviseDeleted(repo: string, path: string): Promise<DeletedAdvice>
  rebaseCommits(repo: string, branch: string, upstream: string): Promise<RebasePlan>
  interactiveRebase(repo: string, req: InteractiveRebaseRequest): Promise<OpOutcome>
  dropCommit(repo: string, sha: string, autostash: boolean): Promise<OpOutcome>
  proposeRebase(repo: string, branch: string, upstream: string): Promise<RebaseProposal>
  mergePreview(repo: string, source: string, target: string): Promise<MergePreview>
  integrate(repo: string, req: MergeRequest): Promise<OpOutcome>
  stashes(repo: string): Promise<Stash[]>
  stashPush(repo: string, message: string, includeUntracked: boolean): Promise<void>
  stashApply(repo: string, sha: string, pop: boolean): Promise<OpOutcome>
  stashDrop(repo: string, sha: string): Promise<void>
  stashBranch(repo: string, sha: string, name: string): Promise<OpOutcome>
  stashConflicts(repo: string, sha: string): Promise<string[]>
  openInCode(repo: string): Promise<void>
  openTerminal(repo: string): Promise<void>
  undoState(repo: string): Promise<UndoState>
  undo(repo: string): Promise<string> // resolves to the message to show
  redo(repo: string): Promise<string>
  setWatched(repos: string[]): Promise<void>
  accounts(): Promise<AccountInfo[]>
  saveAccount(host: string, kind: ForgeKind, url: string, token: string): Promise<AccountInfo> // tests the token, stores it only when it works
  testAccount(host: string): Promise<AccountInfo>
  removeAccount(host: string): Promise<void>
  forgeInfo(repo: string, branch: string): Promise<ForgeInfo | null> // null: the branch's remote is not on a forge
  postReviewStep(repo: string, branch: string, head: string, draft: boolean, step: PostStep): Promise<void>
  reviewScope(repo: string, branch: string, base: string, worktree: boolean): Promise<ReviewScope>
  startReview(repo: string, req: ReviewRequest): Promise<Review> // asks Claude; nothing is written
  prepareFixes(repo: string, branch: string, fixes: FixRequest[]): Promise<FixResult> // unstaged changes, one undo step
  readWorkingFile(repo: string, path: string): Promise<{ text: string } | { reason: string }> // reason: why it cannot be edited
  saveWorkingFile(repo: string, path: string, text: string, base: string): Promise<void> // base: what the editor opened; refused when the disk differs. One undo step
  workingFileReason(repo: string, path: string): Promise<string | null> // null: it can be edited
  fileAtSide(repo: string, path: string, at: string): Promise<{ text: string } | { reason: string }> // at: 'worktree', 'index' or a commit; reason: why it is not shown whole
  headDiff(repo: string, path: string): Promise<FileDiff | null> // the file's changes against HEAD, whatever is staged
  setUnsavedEdits(has: boolean): Promise<void> // an editor holds unsaved edits: closing the window asks the renderer first
  closeWindow(): Promise<void> // closes the window without asking again
  onRepoChanged(cb: (repo: string) => void): () => void
  onCloseRequested(cb: () => void): () => void // the window was asked to close while edits are unsaved
}

export type InvokeMethod = Exclude<keyof Api, 'onRepoChanged' | 'onCloseRequested'>

export const API_METHODS = [
  'getConfig',
  'addRepos',
  'removeRepo',
  'setOpenTabs',
  'summaries',
  'status',
  'log',
  'sync',
  'branches',
  'tags',
  'commitDetails',
  'commitDiff',
  'fileHistory',
  'blame',
  'copyText',
  'diff',
  'stage',
  'unstage',
  'discard',
  'applyLines',
  'commit',
  'lastMessage',
  'generateMessage',
  'explainCommit',
  'stashMessage',
  'adviseMerge',
  'mergeMessage',
  'fetch',
  'fetchAll',
  'pull',
  'push',
  'switchBranch',
  'checkoutCommit',
  'createBranch',
  'deleteBranch',
  'deleteGoneBranches',
  'createTag',
  'cherryPick',
  'revert',
  'reset',
  'continueOperation',
  'abortOperation',
  'skipOperation',
  'operationInfo',
  'conflictFile',
  'resolveFile',
  'resolveSide',
  'handOver',
  'suggestConflict',
  'adviseDeleted',
  'rebaseCommits',
  'interactiveRebase',
  'dropCommit',
  'proposeRebase',
  'mergePreview',
  'integrate',
  'stashes',
  'stashPush',
  'stashApply',
  'stashDrop',
  'stashBranch',
  'stashConflicts',
  'openInCode',
  'openTerminal',
  'undoState',
  'undo',
  'redo',
  'setWatched',
  'updateSettings',
  'updateRepoSettings',
  'accounts',
  'saveAccount',
  'testAccount',
  'removeAccount',
  'forgeInfo',
  'postReviewStep',
  'reviewScope',
  'startReview',
  'prepareFixes',
  'readWorkingFile',
  'saveWorkingFile',
  'workingFileReason',
  'fileAtSide',
  'headDiff',
  'setUnsavedEdits',
  'closeWindow'
] as const satisfies readonly InvokeMethod[]

// Compile-time guard: every invoke method must be listed above.
export const API_COMPLETE: [Exclude<InvokeMethod, (typeof API_METHODS)[number]>] extends [never] ? true : false = true

export type IpcResult = { ok: true; value: unknown } | { ok: false; error: string }
