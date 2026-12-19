<template>
  <view v-if="board" class="sheet-overlay" @tap="emit('close')">
    <view class="sheet-panel" @tap.stop>
      <view class="sheet-handle"></view>

      <view class="sheet-header">
        <view class="sheet-title-row">
          <text class="sheet-title">{{ board.title }}</text>
          <text v-if="board.isActive" class="active-badge">当前</text>
        </view>
        <view class="sheet-close" @tap="emit('close')">✕</view>
      </view>

      <view class="sheet-meta">
        <text class="meta-text">{{ board.gridSize }}×{{ board.gridSize }}</text>
        <text class="meta-dot">·</text>
        <text class="meta-text">{{ board.completedCount }} / {{ board.totalCount }} 已完成</text>
        <text class="meta-dot">·</text>
        <text class="meta-text">{{ progressPercent }}%</text>
      </view>

      <view class="progress-track">
        <view class="progress-fill" :style="{ width: progressPercent + '%' }"></view>
      </view>

      <view v-if="loading && cells.length === 0" class="grid-loading">
        <text class="meta-text">加载预览中…</text>
      </view>
      <view
        v-else
        class="mini-grid"
        :style="{ gridTemplateColumns: `repeat(${board.gridSize}, 1fr)` }"
      >
        <view
          v-for="cell in normalizedCells"
          :key="cell.position"
          class="mini-cell"
          :class="{ 'mini-cell-done': cell.completed }"
        >
          <image
            v-if="cell.photoUrl || cell.artworkUrl"
            :src="cell.photoUrl || cell.artworkUrl"
            class="mini-cell-img"
            mode="aspectFill"
          />
          <text v-else class="mini-cell-text">{{ cell.title || '·' }}</text>

          <view v-if="cell.completed" class="badge-done">✓</view>
          <view v-if="cell.hasNote" class="badge-note">✎</view>
        </view>
      </view>

      <view class="primary-btn" @tap="emit('open', board.id)">
        <text>打开挑战</text>
      </view>

      <view class="action-grid">
        <view class="secondary-btn" @tap="emit('rename', board.id)">
          <text>重命名</text>
        </view>
        <view class="secondary-btn" @tap="emit('clone', board.id)">
          <text>克隆副本</text>
        </view>
        <view class="secondary-btn" @tap="emit('favorite', board.id)">
          <text>{{ board.isFavorite ? '★ 取消收藏' : '☆ 收藏' }}</text>
        </view>
        <view class="secondary-btn danger-btn" @tap="onRequestDelete">
          <text>删除</text>
        </view>
      </view>
    </view>
  </view>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import type { CachedCell } from '@/stores'
import { resolveApiUrl } from '@/services/api'
import type { Cell } from '../../../../../shared/types'

export interface PreviewBoardSummary {
  id: number
  title: string
  gridSize: number
  isActive: boolean
  isFavorite: boolean
  completedCount: number
  totalCount: number
}

interface NormalizedPreviewCell {
  position: number
  title: string
  completed: boolean
  photoUrl?: string
  artworkUrl?: string
  hasNote: boolean
}

const props = defineProps<{
  board: PreviewBoardSummary | null
  cells: readonly (CachedCell | Cell)[]
  loading?: boolean
}>()

const emit = defineEmits<{
  (e: 'close'): void
  (e: 'open', boardId: number): void
  (e: 'rename', boardId: number): void
  (e: 'clone', boardId: number): void
  (e: 'favorite', boardId: number): void
  (e: 'delete', boardId: number): void
}>()

const progressPercent = computed(() => {
  const b = props.board
  if (!b || b.totalCount <= 0) return 0
  return Math.min(100, Math.round((b.completedCount / b.totalCount) * 100))
})

function resolveUploadUrl(directUrl?: string, key?: string): string | undefined {
  if (directUrl) {
    return directUrl.startsWith('/static/') ? directUrl : resolveApiUrl(directUrl)
  }
  if (!key || key.startsWith('photos/')) {
    return undefined
  }
  return resolveApiUrl(`/uploads/${key}`)
}

const normalizedCells = computed<NormalizedPreviewCell[]>(() => {
  const b = props.board
  if (!b) return []
  const total = b.gridSize * b.gridSize
  const byPos = new Map<number, CachedCell | Cell>()
  for (const cell of props.cells) {
    byPos.set(cell.position, cell)
  }
  return Array.from({ length: total }, (_, position) => {
    const c = byPos.get(position)
    if (!c) {
      return { position, title: '', completed: false, hasNote: false }
    }
    const localPhoto = 'localPhotoPath' in c ? c.localPhotoPath : undefined
    return {
      position,
      title: c.title,
      completed: c.completed,
      photoUrl: localPhoto || resolveUploadUrl(c.imageUrl, c.imageName),
      artworkUrl: resolveUploadUrl(c.illustrationUrl, c.illustrationPath),
      hasNote: Boolean(c.note && c.note.trim().length > 0),
    }
  })
})

function onRequestDelete() {
  const b = props.board
  if (!b) return
  const content = b.isActive
    ? `「${b.title}」是当前使用中的卡片，删除后将自动切换到其他卡片。确定删除吗？此操作不可撤销。`
    : `确定要删除「${b.title}」吗？此操作不可撤销。`
  uni.showModal({
    title: '删除卡片',
    content,
    confirmText: '删除',
    confirmColor: '#b14b3c',
    success: (res) => {
      if (res.confirm) {
        emit('delete', b.id)
      }
    },
  })
}
</script>

<style scoped>
.sheet-overlay {
  position: fixed;
  inset: 0;
  background: rgba(15, 23, 42, 0.5);
  z-index: 200;
  display: flex;
  align-items: flex-end;
  justify-content: center;
}

.sheet-panel {
  width: 100%;
  max-height: 86vh;
  background: #ffffff;
  border-radius: 32rpx 32rpx 0 0;
  padding: 18rpx 32rpx calc(40rpx + env(safe-area-inset-bottom));
  display: flex;
  flex-direction: column;
  gap: 18rpx;
  box-sizing: border-box;
  overflow-y: auto;
  animation: sheet-up 0.24s cubic-bezier(0.22, 1, 0.36, 1) forwards;
}

@keyframes sheet-up {
  0% {
    transform: translateY(100%);
  }
  100% {
    transform: translateY(0);
  }
}

.sheet-handle {
  width: 64rpx;
  height: 8rpx;
  border-radius: 999rpx;
  background: #dddddd;
  margin: 0 auto 4rpx;
}

.sheet-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16rpx;
}

.sheet-title-row {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 12rpx;
}

.sheet-title {
  font-size: 34rpx;
  font-weight: 700;
  color: #222222;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.active-badge {
  font-size: 20rpx;
  font-weight: 600;
  color: #ffffff;
  background: #222222;
  padding: 4rpx 14rpx;
  border-radius: 999rpx;
  flex-shrink: 0;
}

.sheet-close {
  width: 56rpx;
  height: 56rpx;
  border-radius: 50%;
  background: #f3f4f6;
  color: #666666;
  font-size: 26rpx;
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}

.sheet-meta {
  display: flex;
  align-items: center;
  gap: 10rpx;
}

.meta-text {
  font-size: 24rpx;
  color: #777777;
}

.meta-dot {
  font-size: 20rpx;
  color: #bbbbbb;
}

.progress-track {
  height: 10rpx;
  border-radius: 999rpx;
  background: #ececec;
  overflow: hidden;
}

.progress-fill {
  height: 100%;
  border-radius: 999rpx;
  background: linear-gradient(90deg, #333333 0%, #555555 100%);
  transition: width 0.25s ease;
}

.grid-loading {
  padding: 56rpx 0;
  text-align: center;
}

.mini-grid {
  display: grid;
  gap: 8rpx;
  padding: 6rpx 0;
}

.mini-cell {
  aspect-ratio: 1;
  border-radius: 10rpx;
  background: #f7f7f7;
  border: 2rpx solid #e6e6e6;
  display: flex;
  align-items: center;
  justify-content: center;
  position: relative;
  overflow: hidden;
}

.mini-cell-done {
  border-color: #333333;
  background: #eeeeee;
}

.mini-cell-img {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
}

.mini-cell-text {
  font-size: 18rpx;
  line-height: 1.25;
  color: #333333;
  text-align: center;
  padding: 6rpx;
  overflow: hidden;
  text-overflow: ellipsis;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
}

.badge-done {
  position: absolute;
  top: 4rpx;
  right: 4rpx;
  width: 26rpx;
  height: 26rpx;
  border-radius: 50%;
  background: rgba(52, 199, 89, 0.92);
  color: #ffffff;
  font-size: 16rpx;
  font-weight: 700;
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 2;
}

.badge-note {
  position: absolute;
  left: 4rpx;
  bottom: 4rpx;
  width: 24rpx;
  height: 24rpx;
  border-radius: 6rpx;
  background: rgba(34, 34, 34, 0.72);
  color: #ffffff;
  font-size: 15rpx;
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 2;
}

.primary-btn {
  height: 84rpx;
  border-radius: 999rpx;
  background: linear-gradient(135deg, #222222 0%, #444444 100%);
  color: #ffffff;
  font-size: 30rpx;
  font-weight: 600;
  display: flex;
  align-items: center;
  justify-content: center;
  margin-top: 6rpx;
}

.primary-btn:active {
  opacity: 0.9;
}

.action-grid {
  display: grid;
  grid-template-columns: repeat(2, 1fr);
  gap: 14rpx;
}

.secondary-btn {
  height: 76rpx;
  border-radius: 18rpx;
  background: #f5f5f5;
  border: 2rpx solid #e5e5e5;
  color: #222222;
  font-size: 26rpx;
  font-weight: 600;
  display: flex;
  align-items: center;
  justify-content: center;
}

.secondary-btn:active {
  background: #ececec;
}

.danger-btn {
  color: #b14b3c;
  background: rgba(177, 75, 60, 0.06);
  border-color: rgba(177, 75, 60, 0.24);
}
</style>
