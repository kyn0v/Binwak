<template>
  <view v-if="visible && cell" class="modal-root" @tap="emit('close')" @touchmove.stop.prevent>
    <view class="modal-backdrop"></view>
    <view class="sheet" @tap.stop>
      <view class="sheet-handle"></view>

      <view class="sheet-header">
        <view class="title-wrap">
          <text class="cell-title">{{ cell.title || '未命名格子' }}</text>
          <view class="status-pill" :class="{ 'status-done': cell.completed }">
            <text class="status-text">{{ statusLabel }}</text>
          </view>
        </view>
        <view class="close-btn" @tap="emit('close')">✕</view>
      </view>

      <scroll-view scroll-y class="sheet-body" @touchmove.stop>
        <view class="media-card">
          <image
            v-if="photoSrc"
            :src="photoSrc"
            class="media-photo"
            mode="aspectFill"
            @tap="previewCurrentPhoto"
          />
          <view v-else-if="illustrationSrc" class="media-illust-wrap">
            <image
              :src="illustrationSrc"
              class="media-illust"
              :class="{ 'media-illust-gray': !cell.completed }"
              mode="aspectFit"
            />
          </view>
          <view v-else class="media-empty">
            <text class="media-empty-icon">📷</text>
            <text class="media-empty-text">拍下这一刻，或者直接打勾记录</text>
          </view>
        </view>

        <view class="primary-actions">
          <view
            class="action-btn action-primary"
            :class="{ 'action-disabled': picking || busy }"
            @tap="onPickPhoto"
          >
            <text class="action-btn-text">{{ picking ? '处理中…' : (photoSrc ? '📷 更换照片' : '📷 打卡拍照') }}</text>
          </view>
          <view
            v-if="!cell.completed"
            class="action-btn action-secondary"
            :class="{ 'action-disabled': picking || busy }"
            @tap="onToggleTick"
          >
            <text class="action-secondary-text">✓ 无图直接打勾</text>
          </view>
        </view>

        <view class="form-section">
          <view class="field-header">
            <text class="field-label">简短笔记</text>
            <text class="field-count">{{ noteDraft.length }}/{{ NOTE_MAX_LEN }}</text>
          </view>
          <textarea
            v-model="noteDraft"
            class="note-textarea"
            :maxlength="NOTE_MAX_LEN"
            placeholder="记下这一刻发生了什么..."
            placeholder-class="input-placeholder"
            :auto-height="true"
          />
        </view>

        <view class="form-section">
          <view class="field-header">
            <text class="field-label">地点名（可选）</text>
            <text class="field-count">{{ locationDraft.length }}/{{ LOCATION_MAX_LEN }}</text>
          </view>
          <input
            v-model="locationDraft"
            class="location-input"
            :maxlength="LOCATION_MAX_LEN"
            placeholder="可选：地点名，如安福路"
            placeholder-class="input-placeholder"
            confirm-type="done"
          />
        </view>

        <view class="save-row">
          <view
            class="save-btn"
            :class="{ 'action-disabled': picking || busy }"
            @tap="onSaveNote"
          >
            <text class="save-btn-text">保存笔记与地点</text>
          </view>
        </view>

        <view v-if="cell.completed || photoSrc" class="danger-row">
          <view
            class="danger-btn"
            :class="{ 'action-disabled': picking || busy }"
            @tap="onUnmark"
          >
            <text class="danger-btn-text">{{ photoSrc ? '取消打卡 / 删除照片' : '取消打卡' }}</text>
          </view>
        </view>
      </scroll-view>
    </view>
  </view>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { LOCATION_MAX_LEN, NOTE_MAX_LEN } from '../../../../../shared/constants'
import { resolveApiUrl } from '@/services/api'
import type { CachedCell } from '@/stores'
import { chooseSquareImage, cropImageToSquare } from '../imageTools'

export interface CheckinMetaPayload {
  note: string
  locationName: string
}

const props = withDefaults(defineProps<{
  visible: boolean
  cell: CachedCell | null
  busy?: boolean
}>(), {
  busy: false,
})

const emit = defineEmits<{
  close: []
  photo: [tempFilePath: string, meta: CheckinMetaPayload]
  tick: [meta: CheckinMetaPayload]
  note: [meta: CheckinMetaPayload]
  unmark: []
}>()

const noteDraft = ref('')
const locationDraft = ref('')
const picking = ref(false)

function resolveRenderUrl(url?: string): string {
  if (!url) return ''
  if (url.startsWith('/') && !url.startsWith('/static/')) {
    return resolveApiUrl(url)
  }
  return url
}

const photoSrc = computed(() => props.cell?.localPhotoPath || resolveRenderUrl(props.cell?.imageUrl))
const illustrationSrc = computed(() => resolveRenderUrl(props.cell?.illustrationUrl))

const statusLabel = computed(() => {
  if (!props.cell) return ''
  if (props.cell.pendingUpload) return '已打卡 · 待上传'
  return props.cell.completed ? '已完成' : '待打卡'
})

watch(
  () => [props.visible, props.cell?.position, props.cell?.note, props.cell?.locationName] as const,
  ([visible]) => {
    if (!visible || !props.cell) return
    noteDraft.value = props.cell.note ?? ''
    locationDraft.value = props.cell.locationName ?? ''
  },
  { immediate: true },
)

function buildMeta(): CheckinMetaPayload {
  return {
    note: noteDraft.value.trim().slice(0, NOTE_MAX_LEN),
    locationName: locationDraft.value.trim().slice(0, LOCATION_MAX_LEN),
  }
}

function isCancelError(err: unknown): boolean {
  const msg = typeof err === 'object' && err !== null && 'errMsg' in err
    ? String((err as { errMsg?: unknown }).errMsg ?? '')
    : String(err ?? '')
  return msg.toLowerCase().includes('cancel')
}

async function onPickPhoto(): Promise<void> {
  if (picking.value || props.busy) return
  picking.value = true
  try {
    const pickedPath = await chooseSquareImage()
    if (!pickedPath) return
    const croppedPath = await cropImageToSquare(pickedPath)
    emit('photo', croppedPath, buildMeta())
  } catch (err) {
    if (!isCancelError(err)) {
      uni.showToast({ title: '选择或裁剪照片失败', icon: 'none' })
    }
  } finally {
    picking.value = false
  }
}

function onToggleTick(): void {
  if (picking.value || props.busy) return
  emit('tick', buildMeta())
}

function onSaveNote(): void {
  if (picking.value || props.busy) return
  emit('note', buildMeta())
}

function onUnmark(): void {
  if (picking.value || props.busy) return
  emit('unmark')
}

function previewCurrentPhoto(): void {
  if (!photoSrc.value) return
  uni.previewImage({ urls: [photoSrc.value], current: photoSrc.value })
}
</script>

<style scoped>
.modal-root {
  position: fixed;
  inset: 0;
  z-index: 1000;
  display: flex;
  align-items: flex-end;
  justify-content: center;
}

.modal-backdrop {
  position: absolute;
  inset: 0;
  background: rgba(15, 23, 42, 0.45);
}

.sheet {
  position: relative;
  z-index: 1;
  width: 100%;
  max-height: 86vh;
  background: #ffffff;
  border-radius: 32rpx 32rpx 0 0;
  padding: 16rpx 32rpx calc(32rpx + env(safe-area-inset-bottom));
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  animation: sheet-up 0.24s cubic-bezier(0.22, 1, 0.36, 1) forwards;
}

@keyframes sheet-up {
  from { transform: translateY(100%); }
  to { transform: translateY(0); }
}

.sheet-handle {
  width: 72rpx;
  height: 8rpx;
  border-radius: 999rpx;
  background: #e2e2e2;
  margin: 0 auto 20rpx;
  flex-shrink: 0;
}

.sheet-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16rpx;
  margin-bottom: 20rpx;
  flex-shrink: 0;
}

.title-wrap {
  display: flex;
  align-items: center;
  gap: 14rpx;
  flex: 1;
  min-width: 0;
}

.cell-title {
  font-size: 34rpx;
  font-weight: 800;
  color: #222222;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.status-pill {
  flex-shrink: 0;
  padding: 6rpx 16rpx;
  border-radius: 999rpx;
  background: #f2f2f2;
}

.status-done {
  background: rgba(52, 199, 89, 0.14);
}

.status-text {
  font-size: 22rpx;
  font-weight: 600;
  color: #666666;
}

.status-done .status-text {
  color: #218c3d;
}

.close-btn {
  width: 56rpx;
  height: 56rpx;
  border-radius: 50%;
  background: #f5f5f5;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 28rpx;
  color: #666666;
  flex-shrink: 0;
}

.sheet-body {
  max-height: 70vh;
}

.media-card {
  width: 100%;
  height: 360rpx;
  border-radius: 20rpx;
  background: #f7f7f7;
  border: 2rpx solid #ececec;
  overflow: hidden;
  margin-bottom: 24rpx;
  display: flex;
  align-items: center;
  justify-content: center;
}

.media-photo {
  width: 100%;
  height: 100%;
}

.media-illust-wrap {
  width: 100%;
  height: 100%;
  padding: 24rpx;
  box-sizing: border-box;
  display: flex;
  align-items: center;
  justify-content: center;
}

.media-illust {
  width: 100%;
  height: 100%;
}

.media-illust-gray {
  filter: grayscale(100%);
  -webkit-filter: grayscale(100%);
}

.media-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 12rpx;
}

.media-empty-icon {
  font-size: 56rpx;
}

.media-empty-text {
  font-size: 24rpx;
  color: #999999;
}

.primary-actions {
  display: flex;
  gap: 16rpx;
  margin-bottom: 24rpx;
}

.action-btn {
  flex: 1;
  height: 84rpx;
  border-radius: 999rpx;
  display: flex;
  align-items: center;
  justify-content: center;
}

.action-primary {
  background: #222222;
}

.action-btn-text {
  font-size: 28rpx;
  font-weight: 700;
  color: #ffffff;
}

.action-secondary {
  background: #f4f4f4;
  border: 2rpx solid #dcdcdc;
}

.action-secondary-text {
  font-size: 26rpx;
  font-weight: 700;
  color: #333333;
}

.action-disabled {
  opacity: 0.5;
}

.form-section {
  margin-bottom: 20rpx;
}

.field-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 10rpx;
}

.field-label {
  font-size: 24rpx;
  font-weight: 700;
  color: #444444;
}

.field-count {
  font-size: 22rpx;
  color: #999999;
}

.note-textarea {
  width: 100%;
  min-height: 120rpx;
  padding: 18rpx 20rpx;
  border-radius: 16rpx;
  background: #f8f8f8;
  border: 2rpx solid #e8e8e8;
  font-size: 26rpx;
  color: #222222;
  line-height: 1.5;
  box-sizing: border-box;
}

.location-input {
  width: 100%;
  height: 76rpx;
  padding: 0 20rpx;
  border-radius: 16rpx;
  background: #f8f8f8;
  border: 2rpx solid #e8e8e8;
  font-size: 26rpx;
  color: #222222;
  box-sizing: border-box;
}

.input-placeholder {
  color: #aaaaaa;
}

.save-row {
  margin-top: 8rpx;
}

.save-btn {
  width: 100%;
  height: 80rpx;
  border-radius: 999rpx;
  background: #f5f5f5;
  border: 2rpx solid #d4d4d4;
  display: flex;
  align-items: center;
  justify-content: center;
}

.save-btn-text {
  font-size: 26rpx;
  font-weight: 700;
  color: #222222;
}

.danger-row {
  margin-top: 16rpx;
  padding-bottom: 8rpx;
}

.danger-btn {
  width: 100%;
  height: 76rpx;
  border-radius: 999rpx;
  background: rgba(177, 75, 60, 0.08);
  border: 2rpx solid rgba(177, 75, 60, 0.25);
  display: flex;
  align-items: center;
  justify-content: center;
}

.danger-btn-text {
  font-size: 26rpx;
  font-weight: 600;
  color: #b14b3c;
}
</style>
