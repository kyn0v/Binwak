<template>
  <view class="page" :style="[getThemeStyle(), pageStyle]">
    <view class="header" :style="headerStyle">
      <view class="header-top"><text class="title-art">Binwak🚶</text></view>

      <view class="header-row header-subtitle-row">
        <text class="title-subtitle">「Citywalk Bingo!」</text>
        <text v-if="isEditMode" class="edit-mode-badge">编辑中…</text>
      </view>

      <view class="header-row header-controls-row">
        <view class="board-controls-left">
          <view class="board-title-pill" @tap="goToBoards">
            <text class="board-title-text">{{ boardTitle }}</text>
            <text class="board-title-arrow">›</text>
          </view>
          <view v-if="showSyncPill" class="sync-pill" :class="{ 'sync-pill-error': Boolean(appStore.lastSyncError.value) }" @tap="onTapSyncPill">
            <text class="sync-pill-text">{{ syncPillLabel }}</text>
          </view>
        </view>
        <view v-if="appStore.activeBoard.value" class="edit-toggle-btn" :class="{ 'edit-toggle-active': isEditMode }" @tap="isEditMode = !isEditMode">
          <text class="edit-toggle-text">{{ isEditMode ? '完成' : '编辑' }}</text>
        </view>
      </view>

      <view v-if="isEditMode && appStore.activeBoard.value" class="edit-toolbar">
        <view class="edit-toolbar-row">
          <view class="tool-chip tool-chip-accent" @tap="onFillEmptyCells"><text class="tool-chip-text">🎲 随机填满空格</text></view>
          <view class="tool-chip" @tap="onRenameBoard"><text class="tool-chip-text">重命名</text></view>
          <view class="tool-chip tool-chip-danger" @tap="onResetBoard"><text class="tool-chip-danger-text">重置进度</text></view>
        </view>
        <view class="edit-toolbar-row">
          <view class="size-switcher">
            <view
              v-for="size in GRID_SIZE_OPTIONS"
              :key="size"
              class="size-chip"
              :class="{ 'size-chip-active': size === gridSize, 'size-chip-disabled': resizing }"
              @tap="onSwitchGridSize(size)"
            >
              <text class="size-chip-text">{{ size }}×{{ size }}</text>
            </view>
          </view>
          <view class="tool-chip tool-chip-done" @tap="isEditMode = false"><text class="tool-chip-done-text">完成编辑</text></view>
        </view>
      </view>

      <view v-if="!isEditMode && totalCount > 0" class="progress-row">
        <text class="progress-label"><text class="progress-current">{{ completedCount }}</text>/{{ totalCount }}</text>
        <view class="progress-track"><view class="progress-fill" :style="{ width: progressPercent + '%' }"></view></view>
        <text class="progress-status" :class="{ 'progress-status-done': bingoLineCount > 0 }">
          {{ bingoLineCount > 0 ? `已完成 ×${bingoLineCount} 🏆` : '进行中' }}
        </text>
      </view>
    </view>

    <view class="grid-area">
      <view v-if="!isLoading && !appStore.activeBoard.value" class="empty-board">
        <text class="empty-board-title">还没有 Bingo 卡片</text>
        <text class="empty-board-sub">创建一张新卡片，开启今天的城市漫步</text>
        <view class="empty-create-btn" @tap="onCreateFirstBoard">
          <text class="empty-create-text">{{ creatingBoard ? '创建中…' : '创建我的第一张卡片' }}</text>
        </view>
      </view>

      <view v-else class="grid" :style="gridStyle">
        <template v-if="isLoading">
          <view v-for="n in gridSize * gridSize" :key="`sk-${n}`" class="cell">
            <view class="cell-frame skeleton-cell"><view class="skeleton-shimmer"></view></view>
          </view>
        </template>

        <template v-else>
          <view v-for="cell in displayCells" :key="cell.position" class="cell" :id="`cell-${cell.position}`" @tap="handleCellTap(cell.position)">
            <view class="cell-frame" :class="{ 'cell-completed': cell.completed && !isEditMode && Boolean(cellPhotoSrc(cell)) }">
              <view class="cell-media">
                <image v-if="cellPhotoSrc(cell) && !isEditMode" :src="cellPhotoSrc(cell)" class="cell-photo" mode="aspectFill" />
                <view v-else-if="cellIllustSrc(cell) && !isEditMode" class="cell-illust-fit" :class="{ 'cell-illust-grayscale': !cell.completed }">
                  <image :src="cellIllustSrc(cell)" class="cell-illust-img" mode="aspectFit" />
                </view>
                <view v-else class="cell-placeholder"><text class="cell-text">{{ cell.title || '待设置' }}</text></view>
              </view>

              <view class="cell-border" :class="{ 'cell-border-edit': isEditMode }"></view>

              <view v-if="cellPhotoSrc(cell) && cell.title && !isEditMode" class="cell-label cell-label-photo">
                <text class="cell-label-text">{{ cell.title }}</text>
              </view>
              <view v-else-if="cellIllustSrc(cell) && cell.title && !isEditMode" class="cell-label cell-label-illust">
                <text class="cell-label-text cell-label-text-illust">{{ cell.title }}</text>
              </view>

              <view v-if="(cell.note || cell.locationName) && !isEditMode" class="cell-meta-dot"></view>
              <view v-if="cell.completed && !isEditMode && !cellPhotoSrc(cell)" class="cell-check"><text class="cell-check-icon">✓</text></view>
            </view>
          </view>
        </template>
      </view>
    </view>

    <view v-if="!isLoading && !isEditMode && appStore.activeBoard.value" class="bottom-bar">
      <view class="bottom-btn bottom-btn-secondary" @tap="openExportModal">
        <text class="bottom-btn-secondary-text">导出拍立得</text>
      </view>
      <button class="bottom-btn bottom-btn-primary" open-type="share">转发给朋友</button>
    </view>

    <CellCheckinModal
      class="checkin-modal-host"
      :visible="checkinPosition !== null"
      :cell="selectedCheckinCell"
      :busy="checkinBusy"
      @close="checkinPosition = null"
      @photo="onCaptureCellPhoto"
      @tick="onToggleCellTick"
      @note="onSaveCellNote"
      @unmark="onUnmarkCell"
    />

    <CellEditModal
      class="edit-modal-host"
      :visible="editPosition !== null"
      :cell="selectedEditCell"
      :uploading-artwork="uploadingArtwork"
      @close="editPosition = null"
      @save="onSaveCellTitle"
      @artwork="onUploadCellArtwork"
      @clearartwork="onClearCellArtwork"
    />

    <PolaroidExportModal
      class="export-modal-host"
      :visible="exportModalVisible"
      :preview-image-path="previewImagePath"
      :rendering="exportRendering"
      :show-brand-badge="appStore.showPolaroidBadge.value"
      :saving="savingToAlbum"
      @close="closeExportModal"
      @badge="onTogglePolaroidBadge"
      @save="onSavePolaroid"
    />

    <ShareTemplatePreviewModal
      class="share-preview-modal-host"
      :template-id="props.shareTemplateId"
      :share-token="props.shareToken"
      @close="emit('clearshare')"
      @imported="onSharedTemplateImported"
    />

    <BingoCelebration
      class="bingo-modal-host"
      :show="showBingo"
      :is-all-done="isAllDone"
      :bingo-line-count="bingoLineCount"
      :current-published-template-id="null"
      @dismiss="showBingo = false"
      @preview="onBingoExport"
      @share="onBingoExport"
    />

    <MilestoneToast :toast="milestoneToast" :exiting="milestoneExiting" />
  </view>
</template>

<script setup lang="ts">
import { computed, onMounted, ref, watch, type Ref } from 'vue'
import { DEFAULT_GRID_SIZE, GRID_SIZE_OPTIONS, PRESET_PACKS, TITLE_MAX_LEN } from '../../../../shared/constants'
import type { TemplateSharePayload } from '@/platform'
import { resolveApiUrl, updateBoard } from '@/services/api'
import { useAppStore, type CachedCell } from '@/stores'
import { useCardStyle } from './cardStyles'
import type { CellLike } from './cardStyles/types'
import { useCanvasExport, preWarmLocalPaths } from './useCanvasExport'
import { useMilestoneToast } from './useMilestoneToast'
import { useTheme } from './useTheme'
import BingoCelebration from './BingoCelebration.vue'
import MilestoneToast from './MilestoneToast.vue'
import CellCheckinModal, { type CheckinMetaPayload } from './components/CellCheckinModal.vue'
import CellEditModal from './components/CellEditModal.vue'
import PolaroidExportModal from './components/PolaroidExportModal.vue'
import ShareTemplatePreviewModal from './components/ShareTemplatePreviewModal.vue'

const props = withDefaults(defineProps<{
  capsuleTop?: number
  capsuleRightRpx?: number
  shareTemplateId?: number | null
  shareToken?: string | null
}>(), { capsuleTop: 0, capsuleRightRpx: 24, shareTemplateId: null, shareToken: null })

const emit = defineEmits<{ clearshare: [] }>()

const appStore = useAppStore()
const { theme, getThemeStyle } = useTheme()
const { getCardStyle } = useCardStyle()
const { milestoneToast, milestoneExiting, showMilestone, showProgressToast, resetProgressMilestones } = useMilestoneToast()

const isLoading = ref(true)
const isEditMode = ref(false)
const creatingBoard = ref(false)
const resizing = ref(false)
const showBingo = ref(false)
const checkinPosition = ref<number | null>(null)
const checkinBusy = ref(false)
const editPosition = ref<number | null>(null)
const uploadingArtwork = ref(false)
const exportModalVisible = ref(false)
const exportRendering = ref(false)
const savingToAlbum = ref(false)

let lastBoardId: number | null = null
let lastBingoLines = 0
let cachedShare: { signature: string; payload: TemplateSharePayload } | null = null

const gridSize = computed(() => appStore.activeBoard.value?.gridSize ?? DEFAULT_GRID_SIZE)
const boardTitle = computed(() => appStore.activeBoard.value?.title || 'Binwak')
const bingoLineCount = computed(() => appStore.bingoLines.value)

const displayCells = computed<CachedCell[]>(() => {
  const total = gridSize.value * gridSize.value
  const byPos = new Map((appStore.activeBoard.value?.cells ?? []).map((cell) => [cell.position, cell]))
  return Array.from({ length: total }, (_, position) => byPos.get(position) ?? {
    position, title: '', illustrationPath: '', imageName: '', completed: false, note: '', locationName: '',
  })
})

const totalCount = computed(() => (appStore.activeBoard.value ? displayCells.value.length : 0))
const completedCount = computed(() => displayCells.value.filter((cell) => cell.completed).length)
const isAllDone = computed(() => totalCount.value > 0 && completedCount.value === totalCount.value)
const progressPercent = computed(() => (totalCount.value === 0 ? 0 : Math.min(100, Math.round((completedCount.value / totalCount.value) * 100))))
const selectedCheckinCell = computed(() => (checkinPosition.value === null ? null : (displayCells.value[checkinPosition.value] ?? null)))
const selectedEditCell = computed(() => (editPosition.value === null ? null : (displayCells.value[editPosition.value] ?? null)))

const showSyncPill = computed(() =>
  appStore.pendingSyncCount.value > 0 || appStore.isSyncing.value || Boolean(appStore.lastSyncError.value) || appStore.isOffline.value,
)
const syncPillLabel = computed(() => {
  if (appStore.isSyncing.value) return '同步中…'
  if (appStore.lastSyncError.value) return `⚠️ 待重试 (${appStore.pendingSyncCount.value || 1})`
  if (appStore.pendingSyncCount.value > 0) return `⏳ 待同步 ${appStore.pendingSyncCount.value}`
  return '⚡ 离线'
})

const gridLayoutStyle = computed(() => {
  const n = gridSize.value
  return {
    gap: n <= 3 ? 14 : n <= 4 ? 10 : n <= 5 ? 8 : 6,
    sidePad: n <= 3 ? 32 : n <= 4 ? 24 : n <= 5 ? 16 : 12,
    cellText: n <= 3 ? 28 : n <= 4 ? 24 : n <= 5 ? 20 : 18,
    labelText: n <= 3 ? 22 : n <= 4 ? 20 : n <= 5 ? 18 : 16,
    illustPad: n <= 3 ? 10 : n <= 4 ? 8 : n <= 5 ? 6 : 4,
  }
})
const pageStyle = computed(() => ({ padding: `0 ${gridLayoutStyle.value.sidePad}rpx 0` }))
const headerStyle = computed(() => ({ paddingTop: `${props.capsuleTop}px` }))
const gridStyle = computed(() => {
  const { gap, cellText, labelText, illustPad } = gridLayoutStyle.value
  return {
    'grid-template-columns': `repeat(${gridSize.value}, minmax(0, 1fr))`,
    gap: `${gap}rpx`,
    '--cell-text-size': `${cellText}rpx`,
    '--label-text-size': `${labelText}rpx`,
    '--illust-pad': `${illustPad}rpx`,
  }
})

const exportCells = computed<CellLike[]>(() => displayCells.value.map((c) => ({
  position: c.position, title: c.title, localPath: c.localPhotoPath, imagePath: resolveRenderUrl(c.imageUrl),
  illustrationUrl: resolveRenderUrl(c.illustrationUrl), completed: c.completed, note: c.note, locationName: c.locationName,
})))
const exportShowArtwork = computed(() => true)

const { previewImagePath, previewCard, closePreview, previewToSave } = useCanvasExport(
  gridSize,
  exportCells,
  theme,
  boardTitle,
  getCardStyle,
  async () => {
    const idx = appStore.boards.value.findIndex((b) => b.id === appStore.activeBoardId.value)
    return idx >= 0 ? idx + 1 : null
  },
  exportShowArtwork,
  appStore.showPolaroidBadge,
)

function toast(title: string, icon: 'none' | 'success' = 'none'): void {
  uni.showToast({ title, icon })
}
function notifyEnqueueFailure(reason: 'queue_full' | 'no_active_board' | 'cell_not_found'): void {
  switch (reason) {
    case 'queue_full':
      toast('待同步队列已满，请先联网同步')
      return
    case 'no_active_board':
      toast('当前没有可用卡片，请先创建或选择卡片')
      return
    case 'cell_not_found':
      toast('格子不存在，请刷新后重试')
      return
    default: {
      const _exhaustive: never = reason
      return _exhaustive
    }
  }
}
function resolveRenderUrl(url?: string): string {
  if (!url) return ''
  if (url.startsWith('/') && !url.startsWith('/static/')) {
    return resolveApiUrl(url)
  }
  return url
}
function cellPhotoSrc(cell: CachedCell): string {
  return cell.localPhotoPath || resolveRenderUrl(cell.imageUrl)
}
function cellIllustSrc(cell: CachedCell): string {
  return resolveRenderUrl(cell.illustrationUrl)
}
function goToBoards(): void {
  uni.navigateTo({ url: '/pages/boards/boards' })
}
async function withBusy(flag: Ref<boolean>, fn: () => Promise<void>): Promise<void> {
  if (flag.value) return
  flag.value = true
  try { await fn() } finally { flag.value = false }
}

async function onTapSyncPill(): Promise<void> {
  if (appStore.isSyncing.value) return
  try {
    const res = appStore.lastSyncError.value ? await appStore.retryFailedSync() : await appStore.syncNow()
    if (res.stoppedOnOffline) toast('当前处于离线状态')
    else if (res.stoppedOnAuth) await appStore.loginAndSync()
    else if (res.failed > 0) toast('部分数据同步失败，请稍后重试')
    else showMilestone('☁️', '同步完成')
  } catch {
    toast('同步失败，请检查网络')
  }
}

function handleCellTap(position: number): void {
  if (!appStore.activeBoard.value) return
  if (isEditMode.value) editPosition.value = position
  else checkinPosition.value = position
}

function onCaptureCellPhoto(tempFilePath: string, meta: CheckinMetaPayload): void {
  const pos = checkinPosition.value
  if (pos === null) return
  void withBusy(checkinBusy, async () => {
    try {
      const res = await appStore.boardStore.captureCellPhoto(pos, tempFilePath, meta)
      if (!res.ok) { notifyEnqueueFailure(res.reason); return }
      checkinPosition.value = null
      showProgressToast(completedCount.value, totalCount.value)
    } catch (err) {
      toast(err instanceof Error && err.message ? err.message : '保存照片失败')
    }
  })
}

function onToggleCellTick(meta: CheckinMetaPayload): void {
  const pos = checkinPosition.value
  if (pos === null || checkinBusy.value || !selectedCheckinCell.value) return
  const res = appStore.boardStore.updateCell(pos, {
    completed: !selectedCheckinCell.value.completed, note: meta.note, locationName: meta.locationName,
  })
  if (!res.ok) { notifyEnqueueFailure(res.reason); return }
  checkinPosition.value = null
  showProgressToast(completedCount.value, totalCount.value)
}

function onSaveCellNote(meta: CheckinMetaPayload): void {
  const pos = checkinPosition.value
  if (pos === null || checkinBusy.value) return
  const res = appStore.boardStore.updateCell(pos, { note: meta.note, locationName: meta.locationName })
  if (!res.ok) {
    notifyEnqueueFailure(res.reason)
    return
  }
  checkinPosition.value = null
  toast('已保存', 'success')
}

function onUnmarkCell(): void {
  const pos = checkinPosition.value
  if (pos === null) return
  void withBusy(checkinBusy, async () => {
    const res = await appStore.boardStore.unmarkCell(pos)
    if (!res.ok) { notifyEnqueueFailure(res.reason); return }
    checkinPosition.value = null
    toast('已取消打卡')
  })
}

function onSaveCellTitle(title: string): void {
  if (editPosition.value === null) return
  const res = appStore.boardStore.updateCell(editPosition.value, { title })
  if (!res.ok) { notifyEnqueueFailure(res.reason); return }
  editPosition.value = null
}

function onUploadCellArtwork(tempFilePath: string): void {
  const pos = editPosition.value
  if (pos === null) return
  void withBusy(uploadingArtwork, async () => {
    try {
      await appStore.uploadArtworkForCell(pos, tempFilePath)
      toast('配图已更新', 'success')
    } catch (err) {
      toast(err instanceof Error && err.message ? err.message : '上传配图失败')
    }
  })
}

function onClearCellArtwork(): void {
  if (editPosition.value === null) return
  const res = appStore.boardStore.updateCell(editPosition.value, { illustrationPath: '' })
  if (!res.ok) { notifyEnqueueFailure(res.reason); return }
  toast('已清除配图')
}

function onFillEmptyCells(): void {
  uni.showActionSheet({
    itemList: PRESET_PACKS.map((pack) => pack.name),
    success: (res) => {
      const pack = PRESET_PACKS[res.tapIndex]
      if (!pack) return
      const { filledCount, failedCount } = appStore.boardStore.fillEmptyCellsFromPreset(pack.id)
      if (filledCount > 0) showMilestone('🎲', `已填充 ${filledCount} 个灵感词`)
      else if (failedCount > 0) notifyEnqueueFailure('queue_full')
      else toast('没有需要填充的空格')
    },
  })
}

function onRenameBoard(): void {
  uni.showModal({
    title: '修改卡片名称',
    editable: true,
    placeholderText: `最多 ${TITLE_MAX_LEN} 字`,
    content: boardTitle.value,
    success: (res) => {
      if (!res.confirm) return
      const next = (res.content ?? '').trim().slice(0, TITLE_MAX_LEN)
      if (next) {
        const updateRes = appStore.boardStore.updateActiveBoardMeta({ title: next })
        if (!updateRes.ok) notifyEnqueueFailure(updateRes.reason)
      }
    },
  })
}

function onSwitchGridSize(nextSize: number): void {
  const board = appStore.activeBoard.value
  if (!board || nextSize === board.gridSize) return
  void withBusy(resizing, async () => {
    try {
      await updateBoard(board.id, { gridSize: nextSize })
      await appStore.boardStore.refreshFromServer()
      resetProgressMilestones()
      lastBingoLines = appStore.bingoLines.value
      showMilestone('🔄', `已切换为 ${nextSize}×${nextSize}`)
    } catch (err) {
      toast(err instanceof Error && err.message ? err.message : '切换尺寸失败，请联网重试')
    }
  })
}

function onResetBoard(): void {
  const targets = displayCells.value.filter((c) => c.completed || c.localPhotoPath || c.imageUrl || c.imageName)
  if (targets.length === 0) { toast('当前没有打卡进度'); return }
  uni.showModal({
    title: '重置进度',
    content: '将清空本卡全部打卡状态与照片，词卡内容会保留。确定继续吗？',
    confirmText: '重置',
    confirmColor: '#b14b3c',
    success: async (res) => {
      if (!res.confirm) return
      for (const cell of targets) await appStore.boardStore.unmarkCell(cell.position)
      resetProgressMilestones()
      lastBingoLines = 0
      showMilestone('🧹', '已重置打卡进度')
    },
  })
}

function onCreateFirstBoard(): void {
  void withBusy(creatingBoard, async () => {
    try {
      if (!appStore.loggedIn.value) {
        if (!(await appStore.loginAndSync())) { toast('请联网后创建卡片'); return }
        if (appStore.activeBoard.value) return
      }
      await appStore.createNewBoard({ title: '城市漫步 Bingo', gridSize: DEFAULT_GRID_SIZE, presetPackId: PRESET_PACKS[0]?.id })
      showMilestone('🎉', '已创建新卡片')
    } catch {
      toast('创建失败，请稍后重试')
    }
  })
}

function renderExportPreview(): void {
  void withBusy(exportRendering, () => previewCard())
}
function openExportModal(): void {
  exportModalVisible.value = true
  renderExportPreview()
}
function closeExportModal(): void {
  exportModalVisible.value = false
  closePreview()
}
function onTogglePolaroidBadge(nextVal: boolean): void {
  appStore.setPolaroidBadge(nextVal)
  renderExportPreview()
}
function onSavePolaroid(): void {
  void withBusy(savingToAlbum, () => previewToSave())
}
function onBingoExport(): void {
  showBingo.value = false
  openExportModal()
}
function onSharedTemplateImported(_boardId: number, title: string): void {
  emit('clearshare')
  resetProgressMilestones()
  lastBingoLines = 0
  showMilestone('🎉', `已导入「${title}」`)
}

async function getSharePayload(): Promise<TemplateSharePayload> {
  const fallback: TemplateSharePayload = { title: boardTitle.value || 'Binwak 城市漫步 Bingo', path: '/pages/index/index' }
  const board = appStore.activeBoard.value
  if (!board) return fallback
  const sig = `${board.id}:${board.gridSize}:${board.title}:${displayCells.value.map((c) => `${c.position}:${c.title}:${c.illustrationPath}`).join('|')}`
  if (cachedShare?.signature === sig) return cachedShare.payload
  try {
    const result = await appStore.createP2PShareSnapshot()
    cachedShare = { signature: sig, payload: result.sharePayload }
    return result.sharePayload
  } catch {
    return fallback
  }
}

function onPageShow(): void {
  appStore.boardStore.hydrateFromCache()
  if (appStore.loggedIn.value && !appStore.isOffline.value) void appStore.syncNow().catch(() => {})
}

defineExpose({ onPageShow, getSharePayload })

watch([() => appStore.activeBoardId.value, () => appStore.bingoLines.value], ([boardId, lines]) => {
  if (boardId !== lastBoardId) {
    lastBoardId = boardId
    lastBingoLines = lines
    resetProgressMilestones()
    return
  }
  if (!isLoading.value && lines > lastBingoLines && lines > 0) showBingo.value = true
  lastBingoLines = lines
})

watch(displayCells, (cells) => {
  const urls = cells
    .flatMap((c) => [cellIllustSrc(c), resolveRenderUrl(c.imageUrl)])
    .filter((u): u is string => Boolean(u))
  if (urls.length > 0) preWarmLocalPaths(urls)
})

onMounted(async () => {
  appStore.boardStore.hydrateFromCache()
  if (appStore.activeBoard.value) {
    lastBoardId = appStore.activeBoardId.value
    lastBingoLines = appStore.bingoLines.value
    isLoading.value = false
  }
  try {
    await appStore.bootstrap()
    lastBoardId = appStore.activeBoardId.value
    lastBingoLines = appStore.bingoLines.value
  } finally {
    isLoading.value = false
  }
})
</script>

<style scoped>
.page { background: var(--page-bg); height: 100%; box-sizing: border-box; display: flex; flex-direction: column; font-family: 'PingFang SC', 'SF Pro Display', 'Helvetica Neue', 'Inter', sans-serif; color: var(--text-color); overflow: hidden; }
.header { display: flex; flex-direction: column; flex-shrink: 0; gap: 8rpx; padding: 0 20rpx 18rpx; background: rgba(255, 255, 255, 0.35); backdrop-filter: blur(16px); border-bottom: 1rpx solid rgba(0, 0, 0, 0.06); }
.header-top { display: flex; align-items: center; }
.title-art { font-size: 44rpx; font-weight: 900; color: var(--text-color); letter-spacing: 3rpx; margin-top: 12rpx; white-space: nowrap; }
.header-row { display: flex; align-items: center; justify-content: space-between; gap: 12rpx; }
.header-subtitle-row { margin-top: -4rpx; }
.title-subtitle { font-size: 24rpx; color: var(--hint-color); opacity: 0.7; letter-spacing: 2rpx; }
.edit-mode-badge { font-size: 22rpx; font-weight: 700; color: var(--accent-color); }
.header-controls-row { margin-top: 6rpx; }
.board-controls-left { display: flex; align-items: center; gap: 10rpx; min-width: 0; flex: 1; }
.board-title-pill { display: inline-flex; align-items: center; gap: 8rpx; max-width: 380rpx; padding: 8rpx 16rpx; border-radius: 14rpx; background: rgba(255, 255, 255, 0.75); border: 1rpx solid rgba(0, 0, 0, 0.1); }
.board-title-text { font-size: 26rpx; font-weight: 700; color: var(--text-color); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.board-title-arrow { font-size: 26rpx; color: var(--hint-color); line-height: 1; }
.sync-pill { display: inline-flex; align-items: center; padding: 6rpx 14rpx; border-radius: 999rpx; background: rgba(230, 126, 34, 0.12); border: 1rpx solid rgba(230, 126, 34, 0.35); flex-shrink: 0; }
.sync-pill-error { background: rgba(177, 75, 60, 0.12); border-color: rgba(177, 75, 60, 0.4); }
.sync-pill-text { font-size: 20rpx; font-weight: 600; color: #b45309; }
.sync-pill-error .sync-pill-text { color: #b14b3c; }
.edit-toggle-btn { padding: 8rpx 22rpx; border-radius: 999rpx; background: var(--cell-bg); border: 2rpx solid var(--border-color); flex-shrink: 0; }
.edit-toggle-active, .tool-chip-done, .size-chip-active { background: var(--btn-bg); border-color: var(--btn-bg); }
.edit-toggle-text { font-size: 24rpx; font-weight: 700; color: var(--text-color); }
.edit-toggle-active .edit-toggle-text, .tool-chip-done-text, .size-chip-active .size-chip-text { color: var(--btn-color); }
.edit-toolbar { display: flex; flex-direction: column; gap: 12rpx; margin-top: 8rpx; padding-top: 12rpx; border-top: 1rpx dashed rgba(0, 0, 0, 0.08); }
.edit-toolbar-row { display: flex; align-items: center; justify-content: space-between; gap: 10rpx; }
.tool-chip { padding: 10rpx 18rpx; border-radius: 999rpx; background: var(--cell-bg); border: 2rpx solid var(--border-color); display: inline-flex; align-items: center; justify-content: center; }
.tool-chip-accent { background: #f5f2ee; border-color: #dcd4c6; }
.tool-chip-danger { background: rgba(177, 75, 60, 0.08); border-color: rgba(177, 75, 60, 0.3); }
.tool-chip-text, .size-chip-text { font-size: 22rpx; font-weight: 700; color: var(--text-color); }
.tool-chip-danger-text { font-size: 22rpx; font-weight: 600; color: #b14b3c; }
.tool-chip-done-text { font-size: 22rpx; font-weight: 700; }
.size-switcher { display: flex; align-items: center; gap: 8rpx; }
.size-chip { padding: 8rpx 16rpx; border-radius: 12rpx; background: var(--cell-bg); border: 2rpx solid var(--border-color); }
.size-chip-disabled { opacity: 0.5; }
.progress-row { display: flex; align-items: center; gap: 14rpx; padding-top: 6rpx; }
.progress-label, .progress-status { font-size: 22rpx; color: var(--hint-color); white-space: nowrap; }
.progress-current { font-size: 26rpx; font-weight: 800; color: var(--text-color); }
.progress-track { flex: 1; height: 10rpx; background: rgba(0, 0, 0, 0.08); border-radius: 8rpx; overflow: hidden; }
.progress-fill { height: 100%; background: linear-gradient(90deg, #3b4cc0 0%, #4c6ef5 100%); border-radius: 8rpx; transition: width 0.35s ease; }
.progress-status-done { color: var(--text-color); font-weight: 700; }
.grid-area { flex: 1; display: flex; flex-direction: column; padding-top: 20rpx; min-height: 0; }
.empty-board { flex: 1; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 16rpx; }
.empty-board-title { font-size: 32rpx; font-weight: 800; color: var(--text-color); }
.empty-board-sub { font-size: 24rpx; color: var(--hint-color); }
.empty-create-btn { margin-top: 12rpx; padding: 18rpx 40rpx; border-radius: 999rpx; background: var(--btn-bg); }
.empty-create-text { font-size: 26rpx; font-weight: 700; color: var(--btn-color); }
.grid { display: grid; align-content: start; }
.cell { position: relative; padding-top: 100%; transition: transform 0.18s cubic-bezier(0.34, 1.56, 0.64, 1); }
.cell:active { transform: scale(0.95); }
.cell-frame { position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; background: var(--cell-bg); border-radius: var(--cell-border-radius); overflow: hidden; }
.cell-completed { background: var(--completed-cell-bg); box-shadow: 0 4rpx 14rpx rgba(0, 0, 0, 0.08); }
.cell-media { position: absolute; inset: 0; overflow: hidden; z-index: 1; }
.cell-photo, .cell-illust-img { width: 100%; height: 100%; display: block; }
.cell-illust-fit { position: absolute; top: 6%; left: 8%; right: 8%; bottom: 24%; display: flex; align-items: center; justify-content: center; }
.cell-illust-grayscale { filter: grayscale(100%); -webkit-filter: grayscale(100%); }
.cell-placeholder { position: absolute; inset: 0; padding: 8rpx; display: flex; align-items: center; justify-content: center; text-align: center; }
.cell-text { font-size: var(--cell-text-size, 24rpx); color: var(--text-color); font-weight: 800; line-height: 1.25; word-break: break-all; overflow: hidden; display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 3; }
.cell-border { position: absolute; inset: 0; border: var(--cell-border-width) var(--cell-border-style) var(--border-color); border-radius: var(--cell-border-radius); box-sizing: border-box; pointer-events: none; z-index: 2; }
.cell-border-edit { border-style: dashed; border-color: var(--accent-color); border-width: 4rpx; }
.cell-label { position: absolute; bottom: 0; left: 0; right: 0; z-index: 2; display: flex; align-items: center; justify-content: center; padding: var(--illust-pad, 6rpx) 6rpx; pointer-events: none; }
.cell-label-photo { background: var(--check-color); opacity: 0.88; }
.cell-label-illust { background: rgba(255, 255, 255, 0.72); }
.cell-label-text { font-size: var(--label-text-size, 18rpx); font-weight: 800; color: #ffffff; text-align: center; line-height: 1.2; overflow: hidden; display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; word-break: break-all; }
.cell-label-text-illust { color: var(--text-color); }
.cell-meta-dot { position: absolute; top: 8rpx; left: 8rpx; width: 12rpx; height: 12rpx; border-radius: 50%; background: #f59e0b; border: 2rpx solid #ffffff; z-index: 3; pointer-events: none; }
.cell-check { position: absolute; top: 6rpx; right: 6rpx; width: 26rpx; height: 26rpx; border-radius: 50%; background: var(--check-color); border: 2rpx solid #ffffff; display: flex; align-items: center; justify-content: center; z-index: 3; pointer-events: none; }
.cell-check-icon { font-size: 16rpx; font-weight: 700; color: #ffffff; line-height: 1; }
.skeleton-cell { background: var(--skeleton-bg, #e0e0e0); }
.skeleton-shimmer { position: absolute; top: 0; left: -100%; width: 100%; height: 100%; background: linear-gradient(90deg, transparent 0%, rgba(255, 255, 255, 0.35) 50%, transparent 100%); animation: shimmer 1.5s ease infinite; }
@keyframes shimmer { 0% { left: -100%; } 100% { left: 200%; } }
.bottom-bar { flex-shrink: 0; display: flex; gap: 16rpx; padding: 18rpx 8rpx 22rpx; }
.bottom-btn { flex: 1; height: 80rpx; line-height: 80rpx; border-radius: 999rpx; display: flex; align-items: center; justify-content: center; font-size: 26rpx; font-weight: 700; margin: 0; padding: 0; box-sizing: border-box; }
.bottom-btn::after { border: none; }
.bottom-btn-secondary { background: var(--ghost-bg); border: 2rpx solid var(--ghost-border); }
.bottom-btn-secondary-text { font-size: 26rpx; font-weight: 700; color: var(--ghost-color); }
.bottom-btn-primary { background: var(--btn-gradient, var(--btn-bg)); color: var(--btn-color); }
</style>
