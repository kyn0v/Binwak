<template>
  <view class="page" :style="{ paddingTop: topInset + 'px' }">
    <view class="page-nav">
      <view class="nav-back" @tap="onBack">←</view>
      <text class="nav-title">我的卡片</text>
      <view class="nav-create-btn" @tap="openCreateModal"><text>+ 新建卡片</text></view>
    </view>

    <view v-if="ENABLE_PLAZA" class="tab-bar">
      <view class="tab-item" :class="{ 'tab-active': activeTab === 'boards' }" @tap="switchTab('boards')"><text>我的卡片</text></view>
      <view class="tab-item" :class="{ 'tab-active': activeTab === 'favorites' }" @tap="switchTab('favorites')"><text>收藏模板</text></view>
    </view>

    <!-- My boards -->
    <template v-if="!ENABLE_PLAZA || activeTab === 'boards'">
      <view class="search-bar">
        <input v-model="searchKeyword" class="search-input" type="text" placeholder="搜索卡片名称…" />
        <view v-if="searchKeyword" class="search-clear" @tap="searchKeyword = ''">✕</view>
      </view>

      <view class="toolbar">
        <view class="filter-chip" :class="{ 'filter-active': showFavoriteOnly }" @tap="showFavoriteOnly = !showFavoriteOnly">
          <text>{{ showFavoriteOnly ? '★ 仅看收藏' : '☆ 仅看收藏' }}</text>
        </view>
        <view v-if="emptyBoards.length > 0" class="cleanup-chip" @tap="openCleanupDialog">
          <text>清理空白卡 ({{ emptyBoards.length }})</text>
        </view>
      </view>

      <view v-if="loading && sortedBoards.length === 0" class="card-list">
        <view v-for="n in 3" :key="n" class="board-card skeleton-card">
          <view class="skeleton-line skeleton-title"></view>
          <view class="skeleton-line skeleton-meta"></view>
          <view class="skeleton-bar"></view>
        </view>
      </view>

      <view v-else-if="loadError && sortedBoards.length === 0" class="empty-box">
        <text class="empty-text">加载失败，请检查网络连接</text>
        <view class="pill-btn" @tap="loadBoards"><text>重试</text></view>
      </view>

      <view v-else-if="filteredBoards.length === 0" class="empty-box">
        <text class="empty-text">{{ emptyStateText }}</text>
        <view v-if="!showFavoriteOnly && !searchKeyword" class="pill-btn" @tap="openCreateModal"><text>+ 新建卡片</text></view>
      </view>

      <view v-else class="card-list">
        <view
          v-for="board in filteredBoards"
          :key="board.id"
          class="board-card"
          :class="{ 'board-card-active': board.id === activeBoardId }"
          @tap="openPreview(board)"
        >
          <view class="card-header">
            <view class="card-title-row">
              <text class="card-title">{{ board.title }}</text>
              <text v-if="board.id === activeBoardId" class="active-badge">当前</text>
            </view>
            <view class="fav-toggle" @tap.stop="onToggleFavorite(board.id)"><text>{{ board.isFavorite ? '★' : '☆' }}</text></view>
          </view>
          <text class="card-meta meta-text">
            {{ board.gridSize }}×{{ board.gridSize }} · {{ formatDate(board.createdAt) }} · {{ getStats(board).completedCount }}/{{ getStats(board).totalCount }} 已完成
          </text>
          <view class="progress-track"><view class="progress-fill" :style="{ width: progressPercent(board) + '%' }"></view></view>
        </view>
      </view>
    </template>

    <!-- Favorite templates (ENABLE_PLAZA only) -->
    <template v-else>
      <view v-if="favLoading" class="card-list">
        <view v-for="n in 3" :key="n" class="board-card skeleton-card">
          <view class="skeleton-line skeleton-title"></view>
          <view class="skeleton-line skeleton-meta"></view>
        </view>
      </view>
      <view v-else-if="favTemplates.length === 0" class="empty-box">
        <text class="empty-text">还没有收藏的模板，去广场看看吧</text>
        <view class="pill-btn" @tap="goToPlaza"><text>前往广场</text></view>
      </view>
      <view v-else class="card-list">
        <view v-for="tpl in favTemplates" :key="tpl.id" class="board-card" @tap="goToPlaza">
          <view class="card-header">
            <view class="card-title-row">
              <text class="card-title">{{ tpl.title }}</text>
              <text class="cat-badge">{{ categoryLabel(tpl.category) }}</text>
            </view>
            <text class="fav-mark">★</text>
          </view>
          <text class="card-meta meta-text">{{ tpl.gridSize }}×{{ tpl.gridSize }} · {{ tpl.authorName }} · {{ tpl.favoriteCount }} 收藏</text>
        </view>
      </view>
    </template>

    <NewBoardModal :visible="createModal.visible" :default-title="createModal.defaultTitle" :submitting="createModal.submitting" @close="createModal.visible = false" @confirm="onConfirmCreate" />
    <BoardPreviewSheet :board="previewSummary" :cells="preview.cells" :loading="preview.loading" @close="closePreview" @open="openBoardAndReturn" @rename="(id) => openNameDialog('rename', id)" @clone="(id) => openNameDialog('clone', id)" @toggle-favorite="onToggleFavorite" @delete="onDeleteBoard" />

    <!-- Rename / Clone dialog -->
    <view v-if="nameDialog.visible" class="dialog-overlay" @tap="nameDialog.visible = false">
      <view class="dialog-panel" @tap.stop>
        <text class="dialog-title">{{ nameDialog.mode === 'rename' ? '重命名卡片' : '克隆副本' }}</text>
        <input v-model="nameDialog.input" class="dialog-input" type="text" placeholder="请输入卡片名称" :maxlength="TITLE_MAX_LEN" />
        <view class="dialog-actions">
          <view class="dialog-btn ghost" @tap="nameDialog.visible = false"><text>取消</text></view>
          <view class="dialog-btn primary" @tap="onConfirmNameDialog"><text>确定</text></view>
        </view>
      </view>
    </view>

    <!-- Batch cleanup empty boards dialog -->
    <view v-if="cleanup.visible" class="dialog-overlay" @tap="cleanup.visible = false">
      <view class="dialog-panel" @tap.stop>
        <text class="dialog-title">清理空白卡片</text>
        <text class="cleanup-desc">以下 {{ emptyBoards.length }} 张卡片尚无打卡或照片，勾选要删除的：</text>
        <view class="cleanup-select-all" @tap="toggleSelectAllCleanup">
          <view class="checkbox" :class="{ checked: allCleanupSelected }">
            <text v-if="allCleanupSelected" class="check-icon">✓</text>
          </view>
          <text class="meta-text">全选 / 取消全选</text>
        </view>
        <scroll-view scroll-y class="cleanup-list">
          <view v-for="b in emptyBoards" :key="b.id" class="cleanup-item" @tap="toggleCleanupItem(b.id)">
            <view class="checkbox" :class="{ checked: cleanup.selected.has(b.id) }">
              <text v-if="cleanup.selected.has(b.id)" class="check-icon">✓</text>
            </view>
            <view class="cleanup-item-info">
              <text class="cleanup-item-title">{{ b.title }}</text>
              <text class="meta-text">{{ b.gridSize }}×{{ b.gridSize }} · {{ formatDate(b.createdAt) }}</text>
            </view>
          </view>
        </scroll-view>
        <view class="dialog-actions">
          <view class="dialog-btn ghost" @tap="cleanup.visible = false"><text>取消</text></view>
          <view class="dialog-btn danger" :class="{ 'dialog-btn-disabled': cleanup.selected.size === 0 || cleanup.busy }" @tap="onConfirmCleanup">
            <text>{{ cleanup.busy ? '清理中…' : `删除 ${cleanup.selected.size} 张` }}</text>
          </view>
        </view>
      </view>
    </view>
  </view>
</template>

<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue'
import { useAppStore, type CachedBoard, type CachedCell } from '@/stores'
import { getBoard, listBoards, listTemplates, updateBoard } from '@/services/api'
import { ENABLE_PLAZA } from '@/config/features'
import { TEMPLATE_CATEGORY_META, TITLE_MAX_LEN } from '../../../../shared/constants'
import type { Cell, TemplateCategory, TemplateListItem } from '../../../../shared/types'
import BoardPreviewSheet, { type PreviewBoardSummary } from './components/BoardPreviewSheet.vue'
import NewBoardModal, { type NewBoardConfirmPayload } from './components/NewBoardModal.vue'

interface BoardStats { completedCount: number; totalCount: number; imageCount: number }

const topInset = (() => {
  try {
    const statusBar = uni.getWindowInfo()?.statusBarHeight ?? 20
    const menuBtn = uni.getMenuButtonBoundingClientRect()
    return menuBtn && menuBtn.height > 0 && menuBtn.top >= statusBar
      ? statusBar + menuBtn.height + (menuBtn.top - statusBar) * 2
      : statusBar + 44
  } catch {
    return 64
  }
})()

const appStore = useAppStore()
const activeBoardId = appStore.activeBoardId
const loading = ref(true)
const loadError = ref(false)
const activeTab = ref<'boards' | 'favorites'>('boards')
const searchKeyword = ref('')
const showFavoriteOnly = ref(false)
const boardStatsMap = ref<Map<number, BoardStats>>(new Map())
const favTemplates = ref<TemplateListItem[]>([])
const favLoading = ref(false)
const createModal = reactive({ visible: false, defaultTitle: '', submitting: false })
const preview = reactive<{ boardId: number | null; cells: readonly (CachedCell | Cell)[]; loading: boolean }>({
  boardId: null, cells: [], loading: false,
})
const nameDialog = reactive<{ visible: boolean; mode: 'rename' | 'clone'; targetId: number | null; input: string }>({
  visible: false, mode: 'rename', targetId: null, input: '',
})
const cleanup = reactive<{ visible: boolean; selected: Set<number>; busy: boolean }>({
  visible: false, selected: new Set(), busy: false,
})

const sortedBoards = computed(() =>
  [...appStore.boards.value].sort((a, b) => (b.updatedAt || b.createdAt).localeCompare(a.updatedAt || a.createdAt)),
)
const filteredBoards = computed(() => {
  const kw = searchKeyword.value.trim().toLowerCase()
  return sortedBoards.value.filter(
    (b) => (!showFavoriteOnly.value || b.isFavorite) && (!kw || b.title.toLowerCase().includes(kw)),
  )
})
const emptyStateText = computed(() =>
  showFavoriteOnly.value ? '还没有收藏的卡片' : searchKeyword.value.trim() ? '没有匹配的卡片' : '还没有 Bingo 卡片，新建一张开始漫步吧',
)
const emptyBoards = computed(() =>
  sortedBoards.value.filter((b) => {
    if (b.cells.length === 0 && !boardStatsMap.value.has(b.id)) return false
    const { completedCount, imageCount } = getStats(b)
    return completedCount === 0 && imageCount === 0
  }),
)
const allCleanupSelected = computed(
  () => emptyBoards.value.length > 0 && cleanup.selected.size === emptyBoards.value.length,
)
const previewSummary = computed<PreviewBoardSummary | null>(() => {
  if (preview.boardId === null) return null
  const b = appStore.boards.value.find((item) => item.id === preview.boardId)
  if (!b) return null
  const { completedCount, totalCount } = getStats(b)
  return {
    id: b.id, title: b.title, gridSize: b.gridSize, isActive: b.id === activeBoardId.value,
    isFavorite: b.isFavorite, completedCount, totalCount,
  }
})

const onBack = () => uni.navigateBack()
const goToPlaza = () => { uni.$emit('switch-tab', 'plaza'); uni.navigateBack() }
const categoryLabel = (c?: TemplateCategory) => (c && TEMPLATE_CATEGORY_META[c]?.label) || TEMPLATE_CATEGORY_META.other.label

function formatDate(dateStr: string): string {
  if (!dateStr) return ''
  const d = new Date(dateStr.replace(' ', 'T'))
  return Number.isNaN(d.getTime()) ? '' : `${d.getMonth() + 1}月${d.getDate()}日`
}

function getStats(board: CachedBoard): BoardStats {
  const totalCount = board.gridSize * board.gridSize
  if (board.cells.length > 0) {
    const completedCount = board.cells.filter((c) => c.completed).length
    const imageCount = board.cells.filter((c) => c.imageName || c.imageUrl || c.localPhotoPath).length
    return { completedCount, totalCount, imageCount }
  }
  return boardStatsMap.value.get(board.id) ?? { completedCount: 0, totalCount, imageCount: 0 }
}

const progressPercent = (board: CachedBoard): number => {
  const { completedCount, totalCount } = getStats(board)
  return totalCount > 0 ? Math.min(100, Math.round((completedCount / totalCount) * 100)) : 0
}

async function refreshServerStats(): Promise<void> {
  boardStatsMap.value = new Map(
    (await listBoards()).map((item) => [
      item.id,
      { completedCount: item.completedCount ?? 0, totalCount: item.totalCount ?? item.gridSize * item.gridSize, imageCount: item.imageCount ?? 0 },
    ]),
  )
}

async function loadBoards() {
  loading.value = true
  loadError.value = false
  try {
    await appStore.syncNow()
    await refreshServerStats()
  } catch {
    if (appStore.boards.value.length === 0) loadError.value = true
  } finally {
    loading.value = false
  }
}

async function switchTab(tab: 'boards' | 'favorites') {
  activeTab.value = tab
  if (tab !== 'favorites' || !ENABLE_PLAZA || favTemplates.value.length > 0) return
  favLoading.value = true
  try {
    favTemplates.value = (await listTemplates({ favorite: true, limit: 50 })).templates
  } catch {
    uni.showToast({ title: '加载收藏模板失败', icon: 'none' })
  } finally {
    favLoading.value = false
  }
}

function openCreateModal() {
  const titles = new Set(appStore.boards.value.map((b) => b.title))
  let idx = 1
  while (titles.has(`City Walk #${idx}`)) idx += 1
  createModal.defaultTitle = `City Walk #${idx}`
  createModal.visible = true
}

async function onConfirmCreate(payload: NewBoardConfirmPayload) {
  if (payload.title && appStore.boards.value.some((b) => b.title === payload.title)) {
    return uni.showToast({ title: '卡片名称已存在', icon: 'none' })
  }
  createModal.submitting = true
  try {
    const created = await appStore.createNewBoard(payload)
    createModal.visible = false
    uni.showToast({ title: '已创建新卡片', icon: 'success' })
    openBoardAndReturn(created.id)
  } catch {
    uni.showToast({ title: '创建失败，请重试', icon: 'none' })
  } finally {
    createModal.submitting = false
  }
}

async function openPreview(board: CachedBoard) {
  preview.boardId = board.id
  preview.cells = board.cells
  preview.loading = true
  try {
    const detail = await getBoard(board.id)
    if (preview.boardId === board.id) preview.cells = detail.cells
  } catch {
    // Keep cached cells when offline
  } finally {
    if (preview.boardId === board.id) preview.loading = false
  }
}

const closePreview = () => { preview.boardId = null; preview.cells = [] }
const openBoardAndReturn = (boardId: number) => {
  closePreview()
  appStore.selectBoard(boardId)
  uni.$emit('switch-tab', 'index')
  uni.navigateBack()
}

async function onToggleFavorite(boardId: number) {
  try {
    await appStore.toggleFavoriteById(boardId)
  } catch {
    uni.showToast({ title: '操作失败', icon: 'none' })
  }
}

function openNameDialog(mode: 'rename' | 'clone', boardId: number) {
  const board = appStore.boards.value.find((b) => b.id === boardId)
  if (!board) return
  nameDialog.mode = mode
  nameDialog.targetId = boardId
  if (mode === 'rename') {
    nameDialog.input = board.title
  } else {
    const base = board.title.replace(/_\d+$/, '')
    const existing = new Set(appStore.boards.value.map((b) => b.title))
    let suffix = 1
    while (existing.has(`${base}_${suffix}`)) suffix += 1
    nameDialog.input = `${base}_${suffix}`.slice(0, TITLE_MAX_LEN)
  }
  nameDialog.visible = true
}

async function onConfirmNameDialog() {
  const title = nameDialog.input.trim()
  const targetId = nameDialog.targetId
  if (!title || targetId === null) return
  const isRename = nameDialog.mode === 'rename'
  if (appStore.boards.value.some((b) => b.title === title && (!isRename || b.id !== targetId))) {
    return uni.showToast({ title: '卡片名称已存在', icon: 'none' })
  }
  nameDialog.visible = false
  uni.showLoading({ title: isRename ? '保存中…' : '克隆中…' })
  try {
    if (isRename) {
      await updateBoard(targetId, { title })
      await appStore.syncNow()
    } else {
      await appStore.cloneBoardById(targetId, title)
      await refreshServerStats().catch(() => {})
      closePreview()
    }
    uni.showToast({ title: isRename ? '已重命名' : '已克隆副本', icon: 'success' })
  } catch {
    uni.showToast({ title: isRename ? '重命名失败' : '克隆失败', icon: 'none' })
  } finally {
    uni.hideLoading()
  }
}

async function onDeleteBoard(boardId: number) {
  uni.showLoading({ title: '删除中…' })
  try {
    await appStore.deleteBoardById(boardId)
    if (preview.boardId === boardId) closePreview()
    await refreshServerStats().catch(() => {})
    uni.showToast({ title: '已删除', icon: 'success' })
  } catch {
    uni.showToast({ title: '删除失败', icon: 'none' })
  } finally {
    uni.hideLoading()
  }
}

const openCleanupDialog = () => { cleanup.selected = new Set(emptyBoards.value.map((b) => b.id)); cleanup.visible = true }
const toggleSelectAllCleanup = () => {
  cleanup.selected = allCleanupSelected.value ? new Set() : new Set(emptyBoards.value.map((b) => b.id))
}
const toggleCleanupItem = (id: number) => {
  const next = new Set(cleanup.selected)
  next.has(id) ? next.delete(id) : next.add(id)
  cleanup.selected = next
}

async function onConfirmCleanup() {
  if (cleanup.busy || cleanup.selected.size === 0) return
  const selected = [...cleanup.selected]
  const currentId = activeBoardId.value
  const ordered = [...selected.filter((id) => id !== currentId), ...selected.filter((id) => id === currentId)]
  cleanup.busy = true
  let deleted = 0
  try {
    for (const id of ordered) {
      try { await appStore.deleteBoardById(id); deleted += 1 } catch { /* continue */ }
    }
    await refreshServerStats().catch(() => {})
    cleanup.visible = false
    uni.showToast({ title: deleted > 0 ? `已清理 ${deleted} 张空白卡` : '清理失败', icon: deleted > 0 ? 'success' : 'none' })
  } finally {
    cleanup.busy = false
  }
}

onMounted(() => void loadBoards())
</script>

<style scoped>
.page { min-height: 100vh; padding: 0 32rpx 48rpx; box-sizing: border-box; background: linear-gradient(160deg, #f5f5f5 0%, #fafafa 60%, #f0f0f0 100%); color: #222; }
.page-nav { display: flex; align-items: center; height: 88rpx; gap: 12rpx; margin-bottom: 16rpx; }
.nav-back { width: 64rpx; height: 64rpx; display: flex; align-items: center; justify-content: center; font-size: 38rpx; }
.nav-title { flex: 1; font-size: 34rpx; font-weight: 700; }
.nav-create-btn { padding: 12rpx 24rpx; border-radius: 999rpx; background: #222; color: #fff; font-size: 24rpx; font-weight: 600; }
.tab-bar { display: flex; gap: 16rpx; margin-bottom: 20rpx; }
.tab-item { flex: 1; text-align: center; padding: 16rpx 0; border-radius: 16rpx; background: #ebebeb; font-size: 28rpx; color: #777; }
.tab-active { background: #222; color: #fff; font-weight: 600; }
.search-bar { position: relative; margin-bottom: 18rpx; }
.search-input { width: 100%; height: 74rpx; background: #fff; border: 2rpx solid #e0e0e0; border-radius: 38rpx; padding: 0 76rpx 0 30rpx; font-size: 26rpx; box-sizing: border-box; }
.search-clear { position: absolute; right: 14rpx; top: 50%; transform: translateY(-50%); width: 44rpx; height: 44rpx; border-radius: 50%; background: #e5e5e5; color: #666; font-size: 22rpx; display: flex; align-items: center; justify-content: center; }
.toolbar { display: flex; align-items: center; flex-wrap: wrap; gap: 14rpx; margin-bottom: 22rpx; }
.filter-chip, .cleanup-chip { padding: 10rpx 22rpx; border-radius: 999rpx; font-size: 24rpx; background: #fff; border: 2rpx solid #e0e0e0; color: #666; }
.filter-active { background: #fff8e1; border-color: #e8923f; color: #d97b1e; font-weight: 600; }
.cleanup-chip { color: #b14b3c; border-color: rgba(177, 75, 60, 0.28); }
.card-list { display: flex; flex-direction: column; gap: 20rpx; }
.board-card { background: #fff; border-radius: 22rpx; padding: 24rpx; border: 2rpx solid #e6e6e6; box-shadow: 0 4rpx 14rpx rgba(0, 0, 0, 0.03); }
.board-card-active { border-color: #222; box-shadow: 0 6rpx 20rpx rgba(0, 0, 0, 0.07); }
.card-header { display: flex; align-items: center; justify-content: space-between; gap: 12rpx; margin-bottom: 12rpx; }
.card-title-row { flex: 1; min-width: 0; display: flex; align-items: center; gap: 12rpx; }
.card-title { font-size: 30rpx; font-weight: 700; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.active-badge { font-size: 20rpx; font-weight: 600; color: #fff; background: #222; padding: 4rpx 14rpx; border-radius: 999rpx; flex-shrink: 0; }
.cat-badge { font-size: 20rpx; color: #fff; background: #e8923f; padding: 4rpx 14rpx; border-radius: 999rpx; flex-shrink: 0; }
.fav-toggle, .fav-mark { width: 56rpx; height: 56rpx; display: flex; align-items: center; justify-content: center; font-size: 34rpx; color: #e8923f; flex-shrink: 0; }
.card-meta { display: block; margin-bottom: 14rpx; }
.meta-text { font-size: 22rpx; color: #888; }
.progress-track { height: 10rpx; background: #ececec; border-radius: 999rpx; overflow: hidden; }
.progress-fill { height: 100%; background: linear-gradient(90deg, #333 0%, #555 100%); border-radius: 999rpx; transition: width 0.3s ease; }
.skeleton-card { pointer-events: none; }
.skeleton-line { height: 24rpx; background: #e5e5e5; border-radius: 8rpx; margin-bottom: 14rpx; }
.skeleton-title { width: 48%; height: 30rpx; }
.skeleton-meta { width: 66%; }
.skeleton-bar { height: 10rpx; background: #e5e5e5; border-radius: 999rpx; }
.empty-box { padding: 120rpx 32rpx; display: flex; flex-direction: column; align-items: center; gap: 24rpx; text-align: center; }
.empty-text { font-size: 26rpx; color: #888; }
.pill-btn { padding: 16rpx 40rpx; border-radius: 999rpx; background: #222; color: #fff; font-size: 26rpx; font-weight: 600; }
.dialog-overlay { position: fixed; inset: 0; background: rgba(15, 23, 42, 0.45); display: flex; align-items: center; justify-content: center; padding: 32rpx; z-index: 240; box-sizing: border-box; }
.dialog-panel { width: 100%; max-width: 620rpx; background: #fff; border-radius: 26rpx; padding: 32rpx; display: flex; flex-direction: column; gap: 20rpx; box-sizing: border-box; }
.dialog-title { font-size: 32rpx; font-weight: 700; text-align: center; }
.dialog-input { height: 78rpx; padding: 0 22rpx; border-radius: 16rpx; border: 2rpx solid #e0e0e0; background: #fafafa; font-size: 28rpx; }
.dialog-actions { display: flex; gap: 16rpx; padding-top: 4rpx; }
.dialog-btn { flex: 1; height: 76rpx; border-radius: 999rpx; display: flex; align-items: center; justify-content: center; font-size: 26rpx; font-weight: 600; }
.dialog-btn.ghost { background: #f4f4f4; color: #333; border: 2rpx solid #e0e0e0; }
.dialog-btn.primary { background: #222; color: #fff; }
.dialog-btn.danger { background: #b14b3c; color: #fff; }
.dialog-btn-disabled { opacity: 0.45; }
.cleanup-desc { font-size: 24rpx; color: #777; }
.cleanup-select-all { display: flex; align-items: center; gap: 12rpx; }
.cleanup-list { max-height: 320rpx; border: 2rpx solid #ececec; border-radius: 16rpx; }
.cleanup-item { display: flex; align-items: center; gap: 16rpx; padding: 16rpx 20rpx; border-bottom: 1rpx solid #f0f0f0; }
.cleanup-item:last-child { border-bottom: none; }
.cleanup-item-info { flex: 1; min-width: 0; display: flex; justify-content: space-between; align-items: center; gap: 12rpx; }
.cleanup-item-title { font-size: 26rpx; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.checkbox { width: 34rpx; height: 34rpx; border-radius: 8rpx; border: 2rpx solid #ccc; display: flex; align-items: center; justify-content: center; flex-shrink: 0; }
.checkbox.checked { background: #222; border-color: #222; }
.check-icon { font-size: 20rpx; color: #fff; font-weight: 700; }
</style>
