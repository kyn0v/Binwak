import { computed, effectScope, ref, shallowRef, type ComputedRef, type Ref } from 'vue'
import type {
  BoardDetail,
  UploadIllustrationResponse,
} from '../../../shared/types'
import { PRESET_PACKS } from '../../../shared/constants'
import { STORAGE_KEYS } from '@/config/storageKeys'
import { getPlatform, type TemplateSharePayload } from '@/platform'
import {
  cloneBoard,
  createBoard,
  createTemplateSnapshot,
  deleteBoard,
  deleteCellPhoto,
  ensureLoggedIn,
  getAccessToken,
  getBoard,
  getPrincipal,
  getProfile,
  listBoards,
  logout,
  onAuthChange,
  toggleFavoriteBoard,
  updateBoard,
  updateBoardCells,
  updateProfile,
  uploadCellIllustration,
  uploadCellPhoto,
  useTemplate,
} from '@/services/api'
import { createBoardStore, type BoardStore } from './boardStore'
import { loadReadCache, saveReadCache } from './readCache'
import type { CachedBoard, FlushResult, V2SyncApi } from './types'

const GUEST_ACCOUNT_KEY = 'guest'
const DEFAULT_THEME = 'mono'

export interface CreateNewBoardOptions {
  title?: string
  gridSize?: number
  presetPackId?: string
}

export interface P2PShareSnapshotResult {
  templateId: number
  sharePayload: TemplateSharePayload
}

export interface AppStore {
  loggedIn: Ref<boolean>
  isOffline: Ref<boolean>
  userId: Ref<number | null>
  nickname: Ref<string>
  theme: Ref<string>
  showPolaroidBadge: Ref<boolean>
  boardStore: BoardStore
  boards: ComputedRef<CachedBoard[]>
  activeBoard: ComputedRef<CachedBoard | null>
  activeBoardId: ComputedRef<number | null>
  bingoLines: ComputedRef<number>
  pendingSyncCount: ComputedRef<number>
  isSyncing: ComputedRef<boolean>
  lastSyncError: ComputedRef<string | null>
  bootstrap(): Promise<void>
  loginAndSync(): Promise<boolean>
  logoutAndReset(): void
  setTheme(nextTheme: string): void
  setNickname(nextNickname: string): Promise<string>
  setPolaroidBadge(show: boolean): void
  createNewBoard(options?: CreateNewBoardOptions): Promise<BoardDetail>
  createP2PShareSnapshot(): Promise<P2PShareSnapshotResult>
  importSharedTemplate(templateId: number, title?: string, shareToken?: string): Promise<BoardDetail>
  uploadArtworkForCell(position: number, tempFilePath: string): Promise<UploadIllustrationResponse>
  syncNow(): Promise<FlushResult>
  retryFailedSync(): Promise<FlushResult>
  deleteBoardById(boardId: number): Promise<void>
  cloneBoardById(boardId: number, title?: string): Promise<BoardDetail>
  toggleFavoriteById(boardId: number): Promise<{ isFavorite: boolean }>
  selectBoard(boardId: number): boolean
}

function accountKeyForUser(uid: number | null): string {
  return uid !== null && Number.isSafeInteger(uid) && uid > 0
    ? `user-${uid}`
    : GUEST_ACCOUNT_KEY
}

function safeStorageGet<T>(key: string): T | undefined {
  try {
    return getPlatform().storage.get<T>(key)
  } catch {
    return undefined
  }
}

function safeStorageSet(key: string, value: unknown): boolean {
  try {
    return getPlatform().storage.set(key, value)
  } catch {
    return false
  }
}

function safeStorageRemove(key: string): boolean {
  try {
    return getPlatform().storage.remove(key)
  } catch {
    return false
  }
}

function buildPresetWordsForGrid(packId: string, totalCells: number): string[] | null {
  const primary = PRESET_PACKS.find((pack) => pack.id === packId)
  if (!primary) return null

  const words: string[] = []
  const seen = new Set<string>()

  for (const word of primary.words) {
    const trimmed = word.trim()
    if (!trimmed || seen.has(trimmed)) continue
    seen.add(trimmed)
    words.push(trimmed)
    if (words.length >= totalCells) return words
  }

  for (const other of PRESET_PACKS) {
    if (other.id === primary.id) continue
    for (const word of other.words) {
      const trimmed = word.trim()
      if (!trimmed || seen.has(trimmed)) continue
      seen.add(trimmed)
      words.push(trimmed)
      if (words.length >= totalCells) return words
    }
  }

  return words
}

interface InternalAppStoreHandle {
  store: AppStore
  dispose(): void
}

function createAppStoreInstance(): InternalAppStoreHandle {
  const syncApi: V2SyncApi = {
    listBoards,
    getBoard,
    updateBoard,
    updateBoardCells,
    deleteCellPhoto,
    uploadCellPhoto,
  }

  const initialPrincipal = getPrincipal()
  const initialUserId = initialPrincipal?.userId ?? null
  let currentAccountKey = accountKeyForUser(initialUserId)

  const loggedIn = ref<boolean>(Boolean(getAccessToken()) && initialUserId !== null)
  const isOffline = ref<boolean>(false)
  const userId = ref<number | null>(initialUserId)
  const nickname = ref<string>(safeStorageGet<string>(STORAGE_KEYS.NICKNAME) ?? '')
  const storedTheme = safeStorageGet<string>(STORAGE_KEYS.THEME)
  const theme = ref<string>(typeof storedTheme === 'string' && storedTheme.length > 0 ? storedTheme : DEFAULT_THEME)
  const storedShowBadge = safeStorageGet<boolean>(STORAGE_KEYS.POLAROID_SHOW_BADGE)
  const showPolaroidBadge = ref<boolean>(storedShowBadge !== false)

  function createScopedBoardStore(accountKey: string): {
    store: BoardStore
    scope: ReturnType<typeof effectScope>
  } {
    const scope = effectScope(true)
    const store = scope.run(() =>
      createBoardStore({
        accountKey,
        api: syncApi,
        platform: getPlatform(),
      }),
    )!
    return { store, scope }
  }

  let activeStoreHandle = createScopedBoardStore(currentAccountKey)
  const activeStore = shallowRef<BoardStore>(activeStoreHandle.store)

  let unsubscribeNetwork: (() => void) | null = null
  let unsubscribeAuth: (() => void) | null = null

  function switchAccountStore(nextUserId: number | null): void {
    const nextKey = accountKeyForUser(nextUserId)
    if (nextKey === currentAccountKey) return
    currentAccountKey = nextKey
    activeStoreHandle.scope.stop()
    activeStoreHandle = createScopedBoardStore(nextKey)
    activeStore.value = activeStoreHandle.store
    activeStore.value.hydrateFromCache()
  }

  const boardStore: BoardStore = {
    boards: computed({
      get: () => activeStore.value.boards.value,
      set: (value) => {
        activeStore.value.boards.value = value
      },
    }),
    activeBoardId: computed({
      get: () => activeStore.value.activeBoardId.value,
      set: (value) => {
        activeStore.value.activeBoardId.value = value
      },
    }),
    activeBoard: computed(() => activeStore.value.activeBoard.value),
    bingoLines: computed(() => activeStore.value.bingoLines.value),
    pendingSyncCount: computed({
      get: () => activeStore.value.pendingSyncCount.value,
      set: (value) => {
        activeStore.value.pendingSyncCount.value = value
      },
    }),
    isSyncing: computed({
      get: () => activeStore.value.isSyncing.value,
      set: (value) => {
        activeStore.value.isSyncing.value = value
      },
    }),
    lastSyncError: computed({
      get: () => activeStore.value.lastSyncError.value,
      set: (value) => {
        activeStore.value.lastSyncError.value = value
      },
    }),
    get outbox() {
      return activeStore.value.outbox
    },
    hydrateFromCache: () => activeStore.value.hydrateFromCache(),
    refreshFromServer: () => activeStore.value.refreshFromServer(),
    selectBoard: (boardId) => activeStore.value.selectBoard(boardId),
    updateCell: (position, patch) => activeStore.value.updateCell(position, patch),
    captureCellPhoto: (position, tempFilePath, meta) =>
      activeStore.value.captureCellPhoto(position, tempFilePath, meta),
    unmarkCell: (position) => activeStore.value.unmarkCell(position),
    updateActiveBoardMeta: (patch) => activeStore.value.updateActiveBoardMeta(patch),
    fillEmptyCellsFromPreset: (packId, random) =>
      activeStore.value.fillEmptyCellsFromPreset(packId, random),
    pickInspirationWord: (exclude, random) =>
      activeStore.value.pickInspirationWord(exclude, random),
    flushOutbox: () => activeStore.value.flushOutbox(),
    retryFailedSync: () => activeStore.value.retryFailedSync(),
    syncNow: () => activeStore.value.syncNow(),
  }

  const boards = computed<CachedBoard[]>(() => activeStore.value.boards.value)
  const activeBoard = computed<CachedBoard | null>(() => activeStore.value.activeBoard.value)
  const activeBoardId = computed<number | null>(() => activeStore.value.activeBoardId.value)
  const bingoLines = computed<number>(() => activeStore.value.bingoLines.value)
  const pendingSyncCount = computed<number>(() => activeStore.value.pendingSyncCount.value)
  const isSyncing = computed<boolean>(() => activeStore.value.isSyncing.value)
  const lastSyncError = computed<string | null>(() => activeStore.value.lastSyncError.value)

  async function syncPrincipalAndProfile(): Promise<void> {
    const principal = getPrincipal()
    if (principal) {
      userId.value = principal.userId
      switchAccountStore(principal.userId)
    }

    try {
      const profile = await getProfile()
      userId.value = profile.userId
      switchAccountStore(profile.userId)
      if (typeof profile.nickname === 'string') {
        nickname.value = profile.nickname
        safeStorageSet(STORAGE_KEYS.NICKNAME, profile.nickname)
      }
    } catch {
      // Keep cached nickname and principal if profile fetch fails transiently.
    }
  }

  async function ensureAuthAndSync(): Promise<boolean> {
    const ok = await ensureLoggedIn()
    if (!ok) {
      loggedIn.value = false
      return false
    }

    loggedIn.value = true
    await syncPrincipalAndProfile()
    await activeStore.value.syncNow()
    return true
  }

  function ensureListenersAttached(): void {
    if (!unsubscribeNetwork) {
      unsubscribeNetwork = getPlatform().network.onStatusChange((online) => {
        isOffline.value = !online
        if (!online) return

        if (loggedIn.value) {
          void activeStore.value.flushOutbox().catch(() => {})
        } else {
          void ensureAuthAndSync().catch(() => {})
        }
      })
    }

    if (!unsubscribeAuth) {
      unsubscribeAuth = onAuthChange(() => {
        const token = getAccessToken()
        const principal = getPrincipal()
        if (!token) {
          loggedIn.value = false
          userId.value = null
          switchAccountStore(null)
          return
        }
        if (principal) {
          userId.value = principal.userId
          switchAccountStore(principal.userId)
        }
        loggedIn.value = true
      })
    }
  }

  async function bootstrap(): Promise<void> {
    const token = getAccessToken()
    const principal = token ? getPrincipal() : null
    if (!token) {
      loggedIn.value = false
      userId.value = null
      switchAccountStore(null)
    } else if (principal) {
      userId.value = principal.userId
      switchAccountStore(principal.userId)
    }
    activeStore.value.hydrateFromCache()
    ensureListenersAttached()

    let online = true
    try {
      online = await getPlatform().network.isOnline()
    } catch {
      online = true
    }
    isOffline.value = !online

    if (!online) {
      return
    }

    try {
      await ensureAuthAndSync()
    } catch {
      // Never block or throw for offline / transient startup failures.
    }
  }

  async function loginAndSync(): Promise<boolean> {
    ensureListenersAttached()
    return ensureAuthAndSync()
  }

  function logoutAndReset(): void {
    logout()
    loggedIn.value = false
    userId.value = null
    nickname.value = ''
    safeStorageRemove(STORAGE_KEYS.NICKNAME)
    switchAccountStore(null)
  }

  function setTheme(nextTheme: string): void {
    const normalized = nextTheme.trim()
    if (!normalized) return
    theme.value = normalized
    safeStorageSet(STORAGE_KEYS.THEME, normalized)
  }

  async function setNickname(nextNickname: string): Promise<string> {
    const trimmed = nextNickname.trim()
    if (loggedIn.value) {
      const profile = await updateProfile({ nickname: trimmed })
      nickname.value = profile.nickname
      safeStorageSet(STORAGE_KEYS.NICKNAME, profile.nickname)
      return profile.nickname
    }
    nickname.value = trimmed
    safeStorageSet(STORAGE_KEYS.NICKNAME, trimmed)
    return trimmed
  }

  function setPolaroidBadge(show: boolean): void {
    showPolaroidBadge.value = show
    safeStorageSet(STORAGE_KEYS.POLAROID_SHOW_BADGE, show)
  }

  async function refreshAndSelectBoard(boardId: number): Promise<void> {
    await activeStore.value.refreshFromServer()
    activeStore.value.selectBoard(boardId)
    const selected = activeStore.value.activeBoard.value
    if (!selected || selected.cells.length === 0) {
      await activeStore.value.refreshFromServer()
    }
  }

  async function createNewBoard(options: CreateNewBoardOptions = {}): Promise<BoardDetail> {
    let created = await createBoard({
      title: options.title,
      gridSize: options.gridSize,
      theme: theme.value,
    })

    if (options.presetPackId) {
      const total = created.gridSize * created.gridSize
      const words = buildPresetWordsForGrid(options.presetPackId, total)
      if (words && words.length > 0) {
        const patches = Array.from({ length: total }, (_, position) => ({
          position,
          title: words[position] ?? '',
        }))
        const updatedCells = await updateBoardCells(created.id, patches)
        created = {
          ...created,
          cells: updatedCells,
        }
      }
    }

    await refreshAndSelectBoard(created.id)
    return created
  }

  async function createP2PShareSnapshot(): Promise<P2PShareSnapshotResult> {
    const board = activeStore.value.activeBoard.value
    if (!board) {
      throw new Error('当前没有可分享的卡片')
    }

    const total = board.gridSize * board.gridSize
    const cellByPosition = new Map(board.cells.map((cell) => [cell.position, cell]))
    const snapshotCells: Array<{
      position: number
      title: string
      illustrationPath?: string
    }> = []

    for (let position = 0; position < total; position += 1) {
      const cell = cellByPosition.get(position)
      const entry: { position: number; title: string; illustrationPath?: string } = {
        position,
        title: cell?.title ?? '',
      }
      if (cell?.illustrationPath) {
        entry.illustrationPath = cell.illustrationPath
      }
      snapshotCells.push(entry)
    }

    const template = await createTemplateSnapshot({
      title: board.title || 'Binwak',
      gridSize: board.gridSize,
      cells: snapshotCells,
      visibility: 'unlisted',
    })

    const sharePayload = getPlatform().share.buildTemplateSharePayload({
      templateId: template.id,
      title: template.title,
      shareToken: template.shareToken,
    })

    return {
      templateId: template.id,
      sharePayload,
    }
  }

  async function importSharedTemplate(
    templateId: number,
    title?: string,
    shareToken?: string,
  ): Promise<BoardDetail> {
    const created = await useTemplate(templateId, title, shareToken)
    await refreshAndSelectBoard(created.id)
    return created
  }

  async function uploadArtworkForCell(
    position: number,
    tempFilePath: string,
  ): Promise<UploadIllustrationResponse> {
    const uploaded = await uploadCellIllustration(tempFilePath)
    const enqueueResult = activeStore.value.updateCell(position, {
      illustrationPath: uploaded.illustrationPath,
    })

    if (enqueueResult.ok) {
      const storage = getPlatform().storage
      const cached = loadReadCache(currentAccountKey, storage)
      const cachedBoard =
        cached.activeBoardId !== null ? cached.boards[String(cached.activeBoardId)] : undefined
      const cachedCell = cachedBoard?.cells.find((cell) => cell.position === position)
      if (cachedCell) {
        cachedCell.illustrationUrl = uploaded.illustrationUrl
        saveReadCache(currentAccountKey, cached, storage)
        activeStore.value.hydrateFromCache()
      }
    }

    return uploaded
  }

  function syncNow(): Promise<FlushResult> {
    return activeStore.value.syncNow()
  }

  function retryFailedSync(): Promise<FlushResult> {
    return activeStore.value.retryFailedSync()
  }

  async function deleteBoardById(boardId: number): Promise<void> {
    await deleteBoard(boardId)
    await activeStore.value.refreshFromServer()
  }

  async function cloneBoardById(boardId: number, title?: string): Promise<BoardDetail> {
    const cloned = await cloneBoard(boardId, title)
    await refreshAndSelectBoard(cloned.id)
    return cloned
  }

  async function toggleFavoriteById(boardId: number): Promise<{ isFavorite: boolean }> {
    const result = await toggleFavoriteBoard(boardId)
    await activeStore.value.refreshFromServer()
    return result
  }

  function selectBoard(boardId: number): boolean {
    const selected = activeStore.value.selectBoard(boardId)
    if (selected) {
      const board = activeStore.value.activeBoard.value
      if ((!board || board.cells.length === 0) && !isOffline.value && loggedIn.value) {
        void activeStore.value.refreshFromServer().catch(() => {})
      }
    }
    return selected
  }

  return {
    store: {
      loggedIn,
      isOffline,
      userId,
      nickname,
      theme,
      showPolaroidBadge,
      boardStore,
      boards,
      activeBoard,
      activeBoardId,
      bingoLines,
      pendingSyncCount,
      isSyncing,
      lastSyncError,
      bootstrap,
      loginAndSync,
      logoutAndReset,
      setTheme,
      setNickname,
      setPolaroidBadge,
      createNewBoard,
      createP2PShareSnapshot,
      importSharedTemplate,
      uploadArtworkForCell,
      syncNow,
      retryFailedSync,
      deleteBoardById,
      cloneBoardById,
      toggleFavoriteById,
      selectBoard,
    },
    dispose() {
      activeStoreHandle.scope.stop()
      if (unsubscribeNetwork) {
        unsubscribeNetwork()
        unsubscribeNetwork = null
      }
      if (unsubscribeAuth) {
        unsubscribeAuth()
        unsubscribeAuth = null
      }
    },
  }
}

let singleton: InternalAppStoreHandle | null = null

export function useAppStore(): AppStore {
  if (singleton === null) {
    const scope = effectScope(true)
    const handle = scope.run(() => createAppStoreInstance())!
    singleton = {
      store: handle.store,
      dispose() {
        handle.dispose()
        scope.stop()
      },
    }
  }
  return singleton.store
}

export function resetAppStore(): void {
  if (singleton !== null) {
    singleton.dispose()
    singleton = null
  }
}
