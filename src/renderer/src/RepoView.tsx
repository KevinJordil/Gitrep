import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import type { Branch, Commit, DeletedAdvice, ForgeInfo, GraphScope, OperationInfo, RepoEntry, RepoSettingsPatch, RepoStatus, ResetMode, ReviewPrompt, Settings, Stash, SyncState, Tag, UndoState } from '../../shared/types'
import { api } from './api'
import { ChangesPanel } from './ChangesPanel'
import { CommitMenu, type CommitAction, type RefItem } from './CommitMenu'
import { CommitPanel } from './CommitPanel'
import { ConflictView, OperationPanel } from './ConflictView'
import { ConfirmDialog, PromptDialog } from './Dialog'
import { DiffView } from './DiffView'
import type { DropBranch } from './dnd'
import { FileHistory } from './FileHistory'
import { FileMenu, type FileMenuTarget } from './FileMenu'
import { errorText } from './format'
import { Graph } from './Graph'
import { ancestorsOf, layoutGraph, type GraphNode } from './graphLayout'
import { Icon, type IconName } from './icons'
import { InteractiveRebase } from './InteractiveRebase'
import { MergeMenu } from './MergeMenu'
import type { FileView, Focus, RunOp, RunOutcome, Selection } from './model'
import { OperationBanner } from './OperationBanner'
import type { AccountSuggestion } from './AccountsDialog'
import { FORGE_NAME, newUi, requestLabel, requestWord, type ReviewMode, type ReviewSession, type ReviewUi } from './review'
import { PromptsDialog } from './PromptsDialog'
import { ReviewDialog, ReviewMenuItems } from './ReviewDialog'
import { ReviewBanner, ReviewView } from './ReviewView'
import { applySuggestions, blocksOf, hunkOf, newDraft, textOf, type Draft } from './resolve'
import { toggleHide, toggleOnly } from '../../shared/branches'
import { Sidebar } from './Sidebar'
import { clampPane } from './panes'
import { Splitter } from './Splitter'
import { StashDialog, StashPanel, StashView } from './Stash'
import { useToast } from './toast'
import { unsavedOf, useLeaveGuard } from './unsaved'

const ALL: GraphScope = { only: null, hidden: [] }
const WIP = 'WIP' // sha of the work-in-progress graph row (never a real sha)
const CONFLICTS = 'Stopped on conflicts: resolve each file, then click Continue'
const CLAUDE_PARALLEL = 4 // Limit: conflicted files sent to Claude at once

interface Props {
  path: string
  active: boolean
  settings: Settings
  onSettings: (patch: Partial<Settings>) => Promise<boolean> // false when the save failed
  entry?: RepoEntry
  onRepoSettings: (path: string, patch: RepoSettingsPatch) => Promise<boolean>
  accountsVersion: number // changes when an account is saved or removed
  onAccounts: (suggest: AccountSuggestion | null) => void
}

export function RepoView({ path, active, settings, entry, onSettings, onRepoSettings, accountsVersion, onAccounts }: Props) {
  const { activeDays } = settings
  // The saved pane widths, clamped to the current window so the center keeps its minimum (the saved values are left as they are).
  const [winW, setWinW] = useState(window.innerWidth)
  useEffect(() => {
    const onResize = () => setWinW(window.innerWidth)
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])
  const sideW = clampPane('sidebar', settings.sidebarWidth, settings.rightWidth, winW)
  const rightW = clampPane('right', settings.rightWidth, sideW, winW)
  const notify = useToast()
  const [status, setStatus] = useState<RepoStatus | null>(null)
  const [log, setLog] = useState<Commit[]>([])
  const [sync, setSync] = useState<SyncState>({ outgoing: [], incoming: [], upstream: null })
  const [branches, setBranches] = useState<Branch[]>([])
  const [tags, setTags] = useState<Tag[]>([])
  const [stashes, setStashes] = useState<Stash[]>([])
  const [undo, setUndo] = useState<UndoState>({ undo: null, redo: null })
  const [focus, setFocus] = useState<Focus>({ kind: 'wip' })
  const [scope, setScope] = useState<GraphScope>(ALL)
  const [selection, setSelection] = useState<Selection | null>(null)
  const [menu, setMenu] = useState<{ commit: Commit; x: number; y: number; branchActions?: { name: string; items: RefItem[] } } | null>(null)
  const [fileMenu, setFileMenu] = useState<FileMenuTarget | null>(null)
  const [dialog, setDialog] = useState<ReactNode>(null)
  const [drop, setDrop] = useState<{ source: Branch; target: Branch; x: number; y: number } | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [info, setInfo] = useState<OperationInfo | null>(null)
  const [drafts, setDrafts] = useState<Record<string, Draft>>({}) // conflict resolutions in progress, by path
  const draftsRef = useRef(drafts)
  draftsRef.current = drafts
  const [advice, setAdvice] = useState<Record<string, DeletedAdvice>>({}) // Claude's keep-or-delete call on files one side deleted, by path
  const [asking, setAsking] = useState(false)
  const [reviewing, setReviewing] = useState<{ branch: string; mode?: ReviewMode } | null>(null) // the open start dialog
  const [session, setSession] = useState<ReviewSession | null>(null)
  const [ui, setUi] = useState<ReviewUi | null>(null) // what the review screen remembers while another view is shown
  const [rerunning, setRerunning] = useState(false)
  const sessionRef = useRef(session)
  sessionRef.current = session
  const uiRef = useRef(ui)
  uiRef.current = ui
  // Applied at once to the ref too: a posting loop reads it before the next render.
  const updateUi = (f: (u: ReviewUi) => ReviewUi) => {
    if (!uiRef.current) return
    uiRef.current = f(uiRef.current)
    setUi(uiRef.current)
  }
  const [editingPrompts, setEditingPrompts] = useState(false)
  const [forges, setForges] = useState<Record<string, ForgeInfo | null>>({}) // what each looked-up branch has open on its forge
  const [version, setVersion] = useState(0)
  const lastError = useRef('')
  const lastStatus = useRef('')

  const report = useCallback(
    (e: unknown) => {
      const text = errorText(e)
      if (text !== lastError.current) notify('error', text)
      lastError.current = text
    },
    [notify]
  )

  // force: reload even when the status JSON is unchanged (an open diff may be stale). Polls do not force.
  const refreshStatus = useCallback(async (force = false) => {
    try {
      const s = await api.status(path)
      lastError.current = ''
      const json = JSON.stringify(s)
      if (!force && json === lastStatus.current) return
      lastStatus.current = json
      setStatus(s)
      setVersion((v) => v + 1)
    } catch (e) {
      report(e)
    }
  }, [path, report])

  const request = useRef(0)
  // Keeps the previous object when the new one is JSON-equal, so memoized children do not re-render.
  const same = <T,>(next: T) => (prev: T) => (JSON.stringify(prev) === JSON.stringify(next) ? prev : next)

  const refreshAll = useCallback(async () => {
    const id = ++request.current
    await refreshStatus(true)
    try {
      const [l, y, b, t, s, u] = await Promise.all([api.log(path, scope, activeDays), api.sync(path), api.branches(path), api.tags(path), api.stashes(path), api.undoState(path)])
      if (id !== request.current) return // a newer load started; its result wins
      setLog(same(l))
      setSync(same(y))
      setBranches(same(b))
      setTags(same(t))
      setStashes(same(s))
      setUndo(same(u))
    } catch (e) {
      report(e)
    }
  }, [path, scope, activeDays, refreshStatus, report])

  // A deleted branch must not stay isolated or hidden.
  useEffect(() => {
    if (!branches.length) return
    const names = new Set(branches.map((b) => b.name))
    setScope((s) => {
      const only = s.only && names.has(s.only) ? s.only : null
      const current = branches.find((b) => b.current)?.name
      const hidden = s.hidden.filter((h) => names.has(h) && h !== current)
      return only === s.only && hidden.length === s.hidden.length ? s : { only, hidden }
    })
  }, [branches])

  // A popped or dropped stash leaves the view.
  useEffect(() => {
    if (focus.kind === 'stash' && !stashes.some((s) => s.sha === focus.sha)) setFocus({ kind: 'wip' })
  }, [focus, stashes])

  // While git is stopped: who is on each side, the rebase steps. Drafts of files that are no longer conflicted go.
  const stopped = !!status && (!!status.operation || status.conflicted.length > 0)
  useEffect(() => {
    if (!status) return
    const live = new Set(status.conflicted.map((f) => f.path))
    setDrafts((all) => (Object.keys(all).every((p) => live.has(p)) ? all : Object.fromEntries(Object.entries(all).filter(([p]) => live.has(p)))))
    setAdvice((all) => (Object.keys(all).every((p) => live.has(p)) ? all : Object.fromEntries(Object.entries(all).filter(([p]) => live.has(p)))))
    if (!stopped) {
      setInfo(null)
      setFocus((f) => (f.kind === 'conflicts' ? { kind: 'wip' } : f)) // the operation is over
      return
    }
    let alive = true
    api.operationInfo(path).then((i) => alive && setInfo((old) => (JSON.stringify(old) === JSON.stringify(i) ? old : i)), report)
    return () => {
      alive = false
    }
  }, [path, status, stopped, report])

  useEffect(() => {
    if (active) void refreshAll()
  }, [active, refreshAll])

  useEffect(() => {
    if (!active) return
    const timer = setInterval(() => {
      if (document.hasFocus()) void refreshStatus()
    }, 5000)
    const off = api.onRepoChanged((r) => {
      if (r === path) void refreshAll()
    })
    const onFocus = () => void refreshAll()
    window.addEventListener('focus', onFocus)
    return () => {
      clearInterval(timer)
      off()
      window.removeEventListener('focus', onFocus)
    }
  }, [active, path, refreshAll, refreshStatus])

  // Keep the open diff on the file when it moves between staged and unstaged; close it when the file is clean.
  useEffect(() => {
    if (!selection || !status || selection.commit) return
    const inStaged = status.staged.find((f) => f.path === selection.path)
    const inUnstaged = status.unstaged.find((f) => f.path === selection.path)
    const here = selection.side === 'staged' ? inStaged : inUnstaged
    if (here) return
    if (selection.side !== 'staged' && inStaged) setSelection({ path: selection.path, side: 'staged' })
    else if (selection.side === 'staged' && inUnstaged) setSelection({ path: selection.path, side: inUnstaged.status === '?' ? 'untracked' : 'unstaged' })
    else if (unsavedOf(path)?.path === selection.path) return // an editor with unsaved edits stays open on a file git no longer lists
    else setSelection(null)
  }, [status, selection, path])

  // Only what changed is sent; each call reports its own failure.
  const saveInstructions = async (global?: string, repo?: string) =>
    (global === undefined || (await onSettings({ commitInstructions: global }))) && (repo === undefined || (await onRepoSettings(path, { commitInstructions: repo })))

  const run = useCallback<RunOp>(
    async (label, fn, done) => {
      setBusy(label)
      try {
        await fn()
        if (done) notify('info', done)
        return true
      } catch (e) {
        notify('error', errorText(e))
        return false
      } finally {
        setBusy(null)
        void refreshAll()
      }
    },
    [notify, refreshAll]
  )

  // Leaving the open file (another file, another focus) asks about unsaved edits first.
  const { guard, dialog: leaveDialog } = useLeaveGuard()
  const focusOn = useCallback(
    (f: Focus) =>
      guard(path, () => {
        setFocus(f)
        setSelection(null)
      }),
    [guard, path]
  )
  const select = useCallback(
    (s: Selection | null) => (s && selection && s.path === selection.path && !s.commit && !selection.commit ? setSelection(s) : guard(path, () => setSelection(s))),
    [guard, path, selection]
  )
  const onDraft = useCallback((p: string, d: Draft) => setDrafts((all) => ({ ...all, [p]: d })), [])
  const onAdvice = useCallback((p: string, a: DeletedAdvice) => setAdvice((all) => ({ ...all, [p]: a })), [])

  // Asks Claude for every conflicted text file (proposals go in the drafts) and every file one side deleted (keep or
  // delete), for review. Nothing is written.
  const resolveAll = useCallback(async () => {
    setAsking(true)
    const failed: string[] = []
    let proposed = 0
    try {
      // A few files at a time: each one is a separate Claude process, mostly waiting.
      const files = (await api.status(path)).conflicted
      let next = 0
      const worker = async () => {
        while (next < files.length) {
          const f = files[next++]
          try {
            const file = await api.conflictFile(path, f.path)
            if (file.kind === 'deleted') {
              const a = await api.adviseDeleted(path, f.path)
              setAdvice((all) => ({ ...all, [f.path]: a }))
              proposed++
            }
            if (file.kind !== 'text') continue
            const old = draftsRef.current[f.path]
            const d = old?.source === file.text ? old : newDraft(file.text)
            const blocks = blocksOf(d)
            if (!blocks.length) continue
            const proposals = await api.suggestConflict(path, f.path, blocks.map((b) => hunkOf(d, b)))
            // Edited while Claude was thinking: keep the user's version.
            setDrafts((all) => (all[f.path] && textOf(all[f.path]) !== textOf(d) ? all : { ...all, [f.path]: applySuggestions(d, proposals) }))
            proposed++
          } catch (e) {
            failed.push(errorText(e))
          }
        }
      }
      await Promise.all(Array.from({ length: CLAUDE_PARALLEL }, worker))
    } catch (e) {
      failed.push(errorText(e))
    } finally {
      setAsking(false)
    }
    if (proposed) notify('info', `Claude proposed a resolution for ${proposed} file${proposed === 1 ? '' : 's'}: review each result, then mark it as resolved`)
    if (failed.length) notify('error', failed.join('\n'))
  }, [path, notify])

  // On conflicts, open the conflict view (and ask Claude when the drop menu said so).
  const runOutcome = useCallback<RunOutcome>(
    async (label, fn, done, prepare = false) => {
      let conflicts = false
      const ok = await run(label, async () => {
        conflicts = (await fn()) === 'conflicts'
        if (conflicts) focusOn({ kind: 'conflicts' })
        notify('info', conflicts ? CONFLICTS : done)
      })
      if (conflicts && prepare) void resolveAll()
      return ok
    },
    [run, notify, focusOn, resolveAll]
  )
  // The toast says what was undone and offers the opposite move.
  const replay = useCallback(
    (dir: 'undo' | 'redo'): void => {
      const open = unsavedOf(path)
      if (open) return notify('error', `Save or discard your edits to ${open.path} first.`)
      void run(dir, async () => {
        const back = dir === 'undo' ? 'redo' : 'undo'
        notify('info', await api[dir](path), { label: back === 'redo' ? 'Redo' : 'Undo', run: () => replay(back) })
      })
    },
    [path, run, notify]
  )

  // Ctrl+Z, Ctrl+Shift+Z and Ctrl+Y in the active tab, except while typing or in a dialog.
  useEffect(() => {
    if (!active) return
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey) return
      const key = e.key.toLowerCase()
      const dir = key === 'z' ? (e.shiftKey ? 'redo' : 'undo') : key === 'y' && !e.shiftKey ? 'redo' : null
      if (!dir || focus.kind === 'rebase' || (e.target as HTMLElement).closest?.('input, textarea, select, [contenteditable], dialog') || document.querySelector('dialog[open], [role="dialog"], [role="menu"]')) return
      e.preventDefault()
      if (!busy && undo[dir]) replay(dir)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [active, busy, undo, replay, focus.kind])

  const openMenu = useCallback((commit: Commit, x: number, y: number) => setMenu({ commit, x, y }), [])
  const switchTo = useCallback(
    (b: Branch) => void runOutcome('switch', () => api.switchBranch(path, b.name, b.remote), `Switched to branch ${b.remote ? b.name.replace(/^[^/]+\//, '') : b.name}`),
    [runOutcome, path]
  )
  // The graph's commit menu on the tip of a sidebar branch, with the branch actions of its row on top.
  const openBranchMenu = (b: Branch, x: number, y: number) => {
    const current = branches.find((o) => o.current && !o.remote)
    const isolated = scope.only === b.name
    const hidden = scope.hidden.includes(b.name)
    const items: RefItem[] = [
      { label: `Switch to ${b.name}`, run: () => switchTo(b), disabled: b.current },
      { label: `Merge or rebase ${b.name} into ${current?.name ?? 'the current branch'}…`, run: () => current && openDrop(b, current, x, y), disabled: !current || current.name === b.name },
      { label: isolated ? 'Show all branches' : `Show only ${b.name}`, run: () => setScope(toggleOnly(scope, b.name)) },
      { label: hidden ? `Show ${b.name}` : `Hide ${b.name}`, run: () => setScope(toggleHide(scope, b.name)), disabled: b.current },
      { label: 'Review with Claude…', run: () => openReview(b.name), claude: true },
      ...(b.remote ? [] : [{ label: `Delete ${b.name}`, run: () => deleteBranch(b), disabled: b.current, danger: true }])
    ]
    const commit = log.find((c) => c.sha === b.sha) ?? { sha: b.sha, parents: [], author: '', email: '', date: b.date, committed: b.date, subject: b.name, refs: [] }
    focusOn({ kind: 'commit', sha: b.sha })
    setMenu({ commit, x, y, branchActions: { name: b.name, items } })
  }
  const closeMenu = useCallback(() => setMenu(null), [])
  const openFileMenu = useCallback((p: string, rev: string | null, x: number, y: number, folders?: 'stage' | 'unstage', untracked?: boolean) => setFileMenu({ path: p, rev, x, y, folders, untracked }), [])
  const closeFileMenu = useCallback(() => setFileMenu(null), [])
  const openFile = useCallback((p: string, rev: string | null, view: FileView) => focusOn({ kind: 'file', path: p, rev, view }), [focusOn])
  // "Review MR !n" follows "Review with Claude…" once the branch's request is known.
  const withRequest = (name: string, items: RefItem[]): RefItem[] => {
    const f = forges[name]
    if (!f?.request || !f.kind) return items
    const i = items.findIndex((it) => it.claude)
    const mr: RefItem = { label: `Review ${requestWord(f)} ${requestLabel(f)}`, hint: FORGE_NAME[f.kind], run: () => openReview(name, 'request'), claude: true }
    return i < 0 ? items : [...items.slice(0, i + 1), mr, ...items.slice(i + 1)]
  }
  const openDrop = useCallback<DropBranch>((source, target, x, y) => setDrop({ source, target, x, y }), [])
  const closeDrop = useCallback(() => setDrop(null), [])
  // A rebase that stopped on conflicts has already moved to the conflict view: leave it there.
  const closeRebase = useCallback(() => setFocus((f) => (f.kind === 'rebase' ? { kind: 'wip' } : f)), [])
  const closeDialog = () => setDialog(null)

  const newBranch = (at: string, label: string) =>
    setDialog(
      <PromptDialog
        title={`Create a branch at ${label}`}
        label="Branch name"
        submit="Create branch"
        checkbox="Check out the new branch"
        onSubmit={(name, _long, checkout) => run('branch', () => api.createBranch(path, name, at, checkout), `Branch ${name} created`)}
        onClose={closeDialog}
      />
    )

  const onCommitAction = (c: Commit, a: CommitAction) => {
    const short = c.sha.slice(0, 7)
    const target = status?.branch ?? 'HEAD'
    if (a === 'checkout') void run('checkout', () => api.checkoutCommit(path, c.sha), `Checked out ${short} (detached HEAD)`)
    else if (a === 'branch') newBranch(c.sha, short)
    else if (a === 'tag')
      setDialog(
        <PromptDialog
          title={`Create a tag at ${short}`}
          label="Tag name"
          submit="Create tag"
          textarea="Message (optional, makes an annotated tag)"
          onSubmit={(name, message) => run('tag', () => api.createTag(path, name, c.sha, message), `Tag ${name} created`)}
          onClose={closeDialog}
        />
      )
    else if (a === 'cherry-pick') void runOutcome('cherry-pick', () => api.cherryPick(path, c.sha), `Cherry-picked ${short} onto ${target}`)
    else if (a === 'revert') void runOutcome('revert', () => api.revert(path, c.sha), `Reverted ${short}`)
    else if (a === 'copy') api.copyText(c.sha).then(() => notify('info', `Copied ${short}`), (e: unknown) => notify('error', errorText(e)))
    else if (a === 'explain') focusOn({ kind: 'commit', sha: c.sha, explain: Date.now() })
    else if (a === 'drop') {
      const dirty = status ? new Set([...status.staged, ...status.unstaged.filter((f) => f.status !== '?')].map((f) => f.path)).size : 0
      setDialog(
        <ConfirmDialog
          title={`Drop ${short} from ${target}?`}
          body={`${c.subject}\n\nIts changes are removed from the branch. Undo (Ctrl+Z) brings it back.`}
          submit="Drop commit"
          checkbox={dirty > 0 ? `Stash the ${dirty} local change${dirty > 1 ? 's' : ''}, then re-apply them after` : undefined}
          onSubmit={(stash) => void runOutcome('drop', () => api.dropCommit(path, c.sha, dirty > 0 && stash), `Dropped ${short}`)}
          onClose={closeDialog}
        />
      )
    } else if (a === 'rebase-i') focusOn({ kind: 'rebase', branch: target, upstream: c.sha })
    else {
      const mode = a.slice('reset-'.length) as ResetMode
      if (mode === 'hard' && !window.confirm(`Reset ${target} to ${short} and discard all uncommitted changes? Undo (Ctrl+Z) brings them back while GitRep is open.`)) return
      void run('reset', () => api.reset(path, c.sha, mode), `${target} reset to ${short} (${mode})`)
    }
  }

  const openReview = (branch: string, mode?: ReviewMode) => {
    if (uiRef.current?.post.posting) {
      focusOn({ kind: 'review' })
      notify('info', 'Comments are being posted: wait for them to finish before starting another review.')
    } else if (session && session.review.branch === branch) focusOn({ kind: 'review' })
    else setReviewing({ branch, mode })
  }
  const saveReviewPrompts = async (prompts?: ReviewPrompt[], own?: ReviewPrompt | null) =>
    (prompts === undefined || (await onSettings({ reviewPrompts: prompts }))) && (own === undefined || (await onRepoSettings(path, { reviewPrompt: own })))
  // The branch at a commit, for the graph menu: a local one first.
  const tipOf = (sha: string) => (branches.find((b) => !b.remote && b.sha === sha) ?? branches.find((b) => b.sha === sha))?.name
  const menuTip = menu && !menu.branchActions ? tipOf(menu.commit.sha) : undefined
  const startReview = (s: ReviewSession) => {
    setReviewing(null)
    setSession(s)
    setUi(newUi(s.review))
    focusOn({ kind: 'review' })
  }
  const exitReview = () => {
    setSession(null)
    focusOn({ kind: 'wip' })
  }
  // A new account (added from the post panel) or forge choice: the open review looks its request up again, keeping the edits.
  // A result that arrives after the inputs changed is dropped, and while comments are being posted a failed or empty lookup never replaces the request they go to.
  const reviewBranch = session?.review.branch
  const forgeHostsKey = JSON.stringify(settings.forgeHosts) // a settings save makes a new object: only a real change starts over
  useEffect(() => {
    if (!reviewBranch) return
    let live = true
    api.forgeInfo(path, reviewBranch).then(
      (forge) => live && setSession((s) => (s && s.review.branch === reviewBranch && !(uiRef.current?.post.steps && !forge?.request) ? { ...s, forge } : s)),
      () => undefined
    )
    return () => {
      live = false
    }
  }, [path, reviewBranch, accountsVersion, forgeHostsKey])
  const rerun = async () => {
    if (!session || uiRef.current?.post.posting) return
    setRerunning(true)
    try {
      const review = await api.startReview(path, session.request)
      // Exited or restarted meanwhile: the answer is dropped.
      if (sessionRef.current?.started === session.started) {
        setSession({ ...session, started: Date.now(), review })
        setUi(newUi(review))
      }
    } catch (e) {
      notify('error', errorText(e))
    } finally {
      setRerunning(false)
    }
  }

  // Forge lookups: the current branch as soon as it is known, a branch when its menu opens. A new account or forge choice starts over.
  // A lookup started before the forge choices or accounts changed never writes (generation counter).
  const forgeGen = useRef(0)
  const lookup = useCallback(
    (branch: string) => {
      const gen = forgeGen.current
      return api.forgeInfo(path, branch).then((f) => gen === forgeGen.current && setForges((all) => ({ ...all, [branch]: f })), () => undefined)
    },
    [path]
  )
  const current = status?.branch ?? null
  useEffect(() => {
    forgeGen.current++
    setForges((all) => (current && all[current] ? { [current]: all[current] } : {})) // the badge stays while the lookup runs
    if (active && current) void lookup(current)
  }, [active, current, lookup, forgeHostsKey, accountsVersion])
  const menuBranch = menu?.branchActions?.name ?? menuTip
  useEffect(() => {
    if (menuBranch) void lookup(menuBranch)
  }, [menuBranch, lookup])
  const requests = useMemo(() => Object.fromEntries(Object.entries(forges).flatMap(([b, f]) => (f?.request ? [[b, requestLabel(f)]] : []))), [forges])

  const changes = status ? status.staged.length + status.unstaged.length + status.conflicted.length : 0
  const hasWip = changes > 0
  const head = status?.head ?? null
  const nodes = useMemo<GraphNode[]>(() => {
    const unsynced = new Set([...sync.outgoing, ...sync.incoming])
    const list = log.map((c): GraphNode => (unsynced.has(c.sha) ? { sha: c.sha, parents: c.parents, dashed: true } : c))
    return hasWip ? [{ sha: WIP, parents: head ? [head] : [], wip: true }, ...list] : list
  }, [log, sync, hasWip, head])
  const rows = useMemo(() => layoutGraph(nodes), [nodes])
  const colors = useMemo(() => new Map(nodes.map((n, i) => [n.sha, rows[i].color])), [nodes, rows])
  const ancestors = useMemo(() => ancestorsOf(head, log), [head, log])
  const dropReason = (c: Commit) =>
    !status?.branch ? 'Not on a branch'
    : status.operation || status.conflicted.length > 0 ? 'Finish the operation in progress first'
    : c.sha !== head && !ancestors.has(c.sha) ? 'Not on the current branch'
    : c.parents.length > 1 ? 'Merge commits cannot be dropped'
    : c.parents.length === 0 ? 'The first commit cannot be dropped'
    : !sync.outgoing.includes(c.sha) ? 'Already pushed: use Revert instead'
    : null
  const remoteNames = useMemo(() => new Set(branches.filter((b) => b.remote).map((b) => b.name)), [branches])
  const staged = status?.staged.length ?? 0
  const wipLabel = hasWip ? `${changes} modified file${changes === 1 ? '' : 's'}${staged ? ` · ${staged} staged` : ''}` : null
  const branchLabel = status ? (status.branch ?? `Detached HEAD (${status.head?.slice(0, 7) ?? '?'})`) : '…'
  const inReview = focus.kind === 'review' && !!session
  const stash = focus.kind === 'stash' ? stashes.find((s) => s.sha === focus.sha) : undefined
  const inConflicts = focus.kind === 'conflicts' && stopped && !!info
  const conflicted = status?.conflicted ?? []
  const conflictPath = focus.kind === 'conflicts' ? (conflicted.find((f) => f.path === focus.path) ?? conflicted[0])?.path ?? null : null
  const stashBranch = (s: Stash) =>
    setDialog(
      <PromptDialog
        title={`Create a branch from "${s.message}"`}
        label="Branch name"
        submit="Create branch"
        onSubmit={(name) => runOutcome('branch', () => api.stashBranch(path, s.sha, name), `Branch ${name} created from the stash`)}
        onClose={closeDialog}
      />
    )
  const openCode = () => api.openInCode(path).catch((e: unknown) => notify('error', errorText(e)))
  // git refuses to delete a branch that is not merged: ask, then force.
  const deleteBranch = (b: Branch) =>
    void run('delete', async () => {
      try {
        await api.deleteBranch(path, b.name, false)
      } catch (e) {
        if (!errorText(e).includes('not fully merged')) throw e
        if (!window.confirm(`${b.name} is not fully merged. Delete it anyway? Ctrl+Z can restore it while GitRep is open.`)) return
        await api.deleteBranch(path, b.name, true)
      }
      notify('info', `Branch ${b.name} deleted`)
    })
  const cleanUp = (gone: Branch[]) => {
    const names = gone.map((b) => b.name)
    const left = branches.find((b) => b.current && b.gone)
    setDialog(
      <ConfirmDialog
        title={`Delete ${names.length} branch${names.length === 1 ? '' : 'es'} gone from the remote?`}
        body={`${names.join('\n')}\n\nTheir remote branch was deleted, usually once merged. Commits only on them go too. Undo (Ctrl+Z) restores them while GitRep is open.${left ? `\n\n${left.name} is checked out: switch to another branch to clean it up.` : ''}`}
        submit="Delete branches"
        onSubmit={() =>
          void run('delete', async () => {
            const deleted = await api.deleteGoneBranches(path, names)
            notify('info', `Deleted ${deleted.length} branch${deleted.length === 1 ? '' : 'es'}`)
          })
        }
        onClose={closeDialog}
      />
    )
  }
  // After a rewrite (interactive rebase, amend) git rejects the push as non-fast-forward: ask, then push with a lease.
  const push = () =>
    void run('push', async () => {
      try {
        await api.push(path)
      } catch (e) {
        if (!errorText(e).includes('non-fast-forward')) throw e
        if (!window.confirm(`${status?.branch ?? 'This branch'} has diverged from its remote. Force push with lease?`)) return
        await api.push(path, true)
      }
      notify('info', 'Push complete')
    })

  return (
    <>
      <div className="toolbar">
        <span className="branch-pill">
          <Icon name="branch" size={16} stroke={2} />
          {branchLabel}
        </span>
        <ToolButton icon="undo" label="Undo" title={undo.undo ? `Undo ${undo.undo}` : 'Nothing to undo'} busy={busy === 'undo'} disabled={!!busy || !undo.undo} onClick={() => replay('undo')} />
        <ToolButton icon="redo" label="Redo" title={undo.redo ? `Redo ${undo.redo}` : 'Nothing to redo'} busy={busy === 'redo'} disabled={!!busy || !undo.redo} onClick={() => replay('redo')} />
        <div className="tsep" />
        <ToolButton icon="fetch" label="Fetch" busy={busy === 'fetch'} disabled={!!busy} onClick={() => void run('fetch', () => api.fetch(path), 'Fetch complete')} />
        <ToolButton icon="pull" label="Pull" count={status?.behind ? `↓${status.behind}` : ''} busy={busy === 'pull'} disabled={!!busy} onClick={() => void runOutcome('pull', () => api.pull(path), 'Pull complete')} />
        <ToolButton icon="push" label="Push" count={status?.ahead ? `↑${status.ahead}` : ''} busy={busy === 'push'} disabled={!!busy} onClick={push} />
        <div className="tsep" />
        <ToolButton icon="branch" label="Branch" busy={busy === 'branch'} disabled={!!busy || !head} onClick={() => head && newBranch(head, status?.branch ?? head.slice(0, 7))} />
        <ToolButton icon="stash" label="Stash" busy={busy === 'stash'} disabled={!!busy || !hasWip || !head} onClick={() => status && setDialog(<StashDialog repo={path} status={status} run={run} onClose={closeDialog} />)} />
        <ToolButton icon="pop" label="Pop" busy={busy === 'pop'} disabled={!!busy || !stashes.length} onClick={() => void runOutcome('pop', () => api.stashApply(path, stashes[0].sha, true), 'Stash applied and dropped')} />
        <div className="tsep" />
        <button className={`tbtn review ${inReview ? 'on' : ''}`} title={session ? 'Back to the review' : 'Review the current branch with Claude'} disabled={!session && !status?.branch} onClick={() => (session ? focusOn({ kind: 'review' }) : status?.branch && openReview(status.branch))}>
          <Icon name="sparkle" />
          <span>Review</span>
          {current && requests[current] && <span className="mr">{requests[current]}</span>}
        </button>
        <div className="grow" />
        <button className="tbtn boxed" onClick={() => void openCode()}>
          <Icon name="code" /> VS Code
        </button>
        <button className="tbtn boxed" onClick={() => api.openTerminal(path).catch((e) => notify('error', errorText(e)))}>
          <Icon name="terminal" /> Terminal
        </button>
      </div>
      {status && (
        <OperationBanner
          repo={path}
          status={status}
          info={info}
          busy={busy}
          asking={asking}
          inView={inConflicts && !selection}
          run={run}
          runOutcome={runOutcome}
          onShow={() => focusOn({ kind: 'conflicts' })}
          onResolveAll={() => void resolveAll()}
        />
      )}
      {inReview && session && <ReviewBanner session={session} rerunning={rerunning} posting={!!ui?.post.posting} onRerun={() => void rerun()} onMode={(mode) => setSession({ ...session, mode })} onExit={exitReview} />}
      <div className="panes" style={{ '--side-w': `${sideW}px`, '--right-w': `${rightW}px` } as CSSProperties}>
        <Splitter pane="sidebar" width={sideW} other={rightW} onSave={(w) => onSettings({ sidebarWidth: w })} />
        <Splitter pane="right" width={rightW} other={sideW} onSave={(w) => onSettings({ rightWidth: w })} />
        {inReview && session && ui ? (
          <ReviewView key={session.started} repo={path} session={session} status={status} remote={!!branches.find((b) => b.name === session.review.branch)?.remote} undoLabel={undo.undo} ui={ui} setUi={updateUi} current={() => uiRef.current} run={run} onShowChanges={exitReview} onAccounts={onAccounts} />
        ) : (
        <Sidebar
          branches={branches}
          tags={tags}
          stashes={stashes}
          colors={colors}
          focus={focus}
          scope={scope}
          activeDays={activeDays}
          onFocus={focusOn}
          onScope={setScope}
          onDrop={openDrop}
          onDelete={deleteBranch}
          onCleanUp={cleanUp}
          requests={requests}
          onMenu={openBranchMenu}
          onSwitch={switchTo}
        />
        )}
        {inReview ? null : focus.kind === 'rebase' ? (
          // Takes the center and the right panel.
          <InteractiveRebase key={`${focus.branch}:${focus.upstream}`} repo={path} branch={focus.branch} upstream={focus.upstream} status={status} busy={busy} runOutcome={runOutcome} onClose={closeRebase} />
        ) : focus.kind === 'file' ? (
          // Takes the center and the right panel too.
          <FileHistory key={`${focus.path}:${focus.rev}:${focus.view}`} repo={path} path={focus.path} rev={focus.rev} view={focus.view} version={version} run={run} onFocus={focusOn} />
        ) : (
          <section className="center">
            {selection ? (
              <DiffView key={`${selection.path}:${selection.commit ?? ''}`} repo={path} selection={selection} version={version} onBack={() => select(null)} run={run} onChanged={() => void refreshAll()} gone={!!status && !selection.commit && ![...status.staged, ...status.unstaged].some((f) => f.path === selection.path)} onFile={openFile} />
            ) : stash ? (
              <StashView key={stash.sha} repo={path} stash={stash} version={version} run={run} onBack={() => focusOn({ kind: 'wip' })} />
            ) : inConflicts && info ? (
              <ConflictView repo={path} path={conflictPath} info={info} draft={conflictPath ? drafts[conflictPath] : undefined} advice={conflictPath ? advice[conflictPath] : undefined} version={version} busy={busy} run={run} onDraft={onDraft} onAdvice={onAdvice} />
            ) : (
              <Graph
                repoName={path.split('/').pop() ?? path}
                active={active}
                commits={log}
                sync={sync}
                rows={rows}
                wip={wipLabel}
                head={head}
                focus={focus}
                branches={branches}
                scope={scope}
                activeDays={activeDays}
                remoteNames={remoteNames}
                columns={settings.graphColumns}
                onColumns={(graphColumns) => onSettings({ graphColumns })}
                onFocus={focusOn}
                onScope={setScope}
                onActiveDays={(days) => onSettings({ activeDays: days })}
                onMenu={openMenu}
                onDrop={openDrop}
                onSwitch={switchTo}
              />
            )}
          </section>
        )}
        {inReview || focus.kind === 'rebase' || focus.kind === 'file' ? null : stash ? (
          <StashPanel key={stash.sha} repo={path} stash={stash} branch={status?.branch ?? null} busy={busy} run={run} runOutcome={runOutcome} onNewBranch={() => stashBranch(stash)} />
        ) : inConflicts && status && info ? (
          <OperationPanel repo={path} status={status} info={info} path={conflictPath} busy={busy} runOutcome={runOutcome} onPath={(p) => focusOn({ kind: 'conflicts', path: p })} onSelect={select} />
        ) : focus.kind === 'commit' ? (
          <CommitPanel key={`${focus.sha}:${focus.explain ?? ''}`} repo={path} sha={focus.sha} autoExplain={!!focus.explain} selection={selection} colors={colors} remoteNames={remoteNames} onSelect={select} onFocus={focusOn} onFileMenu={openFileMenu} />
        ) : (
          <ChangesPanel repo={path} name={entry?.name ?? path} instructions={{ global: settings.commitInstructions, repo: entry?.commitInstructions ?? '' }} onInstructions={(g, r) => saveInstructions(g, r)} status={status} selection={selection} onSelect={select} onConflict={(p) => focusOn({ kind: 'conflicts', path: p })} onFileMenu={openFileMenu} run={run} busy={busy} />
        )}
      </div>
      {menu && <CommitMenu commit={menu.commit} branchActions={menu.branchActions && { name: menu.branchActions.name, items: withRequest(menu.branchActions.name, menu.branchActions.items) }} x={menu.x} y={menu.y} branch={status?.branch ?? null} head={head} canRebase={!!status?.branch && ancestors.has(menu.commit.sha)} dropReason={dropReason(menu.commit)} onAction={(a) => onCommitAction(menu.commit, a)} onClose={closeMenu} extra={menuTip && <ReviewMenuItems hint={menuTip} forge={forges[menuTip]} onReview={(mode) => { closeMenu(); openReview(menuTip, mode) }} />} />}
      {leaveDialog}
      {fileMenu && <FileMenu target={fileMenu} onOpen={(view) => openFile(fileMenu.path, fileMenu.rev, view)} onFolder={(folder, action) => void run(action, () => (action === 'stage' ? api.stage(path, [folder]) : api.unstage(path, [folder])))} onClose={closeFileMenu} />}
      {drop && <MergeMenu key={`${drop.source.name}>${drop.target.name}`} repo={path} source={drop.source} target={drop.target} status={status} x={drop.x} y={drop.y} runOutcome={runOutcome} onInteractive={() => focusOn({ kind: 'rebase', branch: drop.target.name, upstream: drop.source.name })} onClose={closeDrop} />}
      {reviewing && <ReviewDialog repo={path} repoName={entry?.name ?? path} branch={reviewing.branch} mode={reviewing.mode} branches={branches} settings={settings} entry={entry} onStart={startReview} onEditPrompts={() => setEditingPrompts(true)} onSettings={onSettings} accountsVersion={accountsVersion} posting={!!ui?.post.posting} onAccounts={onAccounts} onClose={() => setReviewing(null)} />}
      {editingPrompts && <PromptsDialog repoName={entry?.name ?? path} prompts={settings.reviewPrompts} own={entry?.reviewPrompt ?? null} onSave={saveReviewPrompts} onClose={() => setEditingPrompts(false)} />}
      {dialog}
    </>
  )
}

interface ToolButtonProps {
  icon: IconName
  label: string
  title?: string
  count?: string
  busy: boolean
  disabled: boolean
  onClick: () => void
}

function ToolButton({ icon, label, title, count, busy, disabled, onClick }: ToolButtonProps) {
  return (
    <button className="tbtn" title={title} disabled={disabled} onClick={onClick}>
      {busy ? <span className="spin" /> : <Icon name={icon} />}
      <span>{label}</span>
      {count ? <span className="count">{count}</span> : null}
    </button>
  )
}
