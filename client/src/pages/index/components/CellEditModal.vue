<template>
  <view v-if="visible && cell" class="modal-root" @tap="emit('close')" @touchmove.stop.prevent>
    <view class="modal-backdrop"></view>
    <view class="panel" @tap.stop>
      <view class="panel-header">
        <text class="panel-title">编辑格子 #{{ cell.position + 1 }}</text>
        <view class="close-btn" @tap="emit('close')">✕</view>
      </view>

      <view class="section">
        <view class="field-header">
          <text class="field-label">挑战词</text>
          <text class="field-count">{{ titleDraft.length }}/{{ CELL_TITLE_MAX_LEN }}</text>
        </view>
        <view class="title-input-row">
          <input
            v-model="titleDraft"
            class="title-input"
            :maxlength="CELL_TITLE_MAX_LEN"
            placeholder="输入这一格的漫步挑战词..."
            placeholder-class="input-placeholder"
            confirm-type="done"
          />
          <view class="inspire-btn" @tap="onPickInspiration">
            <text class="inspire-btn-text">🎲 灵感词</text>
          </view>
        </view>
      </view>

      <view class="section">
        <view class="field-header">
          <text class="field-label">配图（UGC）</text>
          <text class="field-hint">上传后将自动进行内容审核</text>
        </view>
        <view class="artwork-row">
          <view class="artwork-preview">
            <image
              v-if="artworkPreviewSrc"
              :src="artworkPreviewSrc"
              class="artwork-image"
              mode="aspectFit"
            />
            <text v-else class="artwork-empty">无配图</text>
          </view>
          <view class="artwork-actions">
            <view
              class="art-btn art-btn-upload"
              :class="{ disabled: pickingArtwork || uploadingArtwork }"
              @tap="onChooseArtwork"
            >
              <text class="art-btn-text">
                {{ uploadingArtwork || pickingArtwork ? '上传中…' : (cell.illustrationUrl ? '更换配图' : '上传配图') }}
              </text>
            </view>
            <view
              v-if="cell.illustrationUrl || cell.illustrationPath"
              class="art-btn art-btn-clear"
              :class="{ disabled: pickingArtwork || uploadingArtwork }"
              @tap="onClearArtwork"
            >
              <text class="art-clear-text">清除配图</text>
            </view>
          </view>
        </view>
      </view>

      <view class="footer-actions">
        <view class="footer-btn footer-cancel" @tap="emit('close')">
          <text class="footer-cancel-text">取消</text>
        </view>
        <view class="footer-btn footer-save" @tap="onSave">
          <text class="footer-save-text">保存</text>
        </view>
      </view>
    </view>
  </view>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { CELL_TITLE_MAX_LEN, PRESET_PACKS } from '../../../../../shared/constants'
import { resolveApiUrl } from '@/services/api'
import { useAppStore, type CachedCell } from '@/stores'
import { chooseSquareImage, cropImageToSquare } from '../imageTools'

const props = withDefaults(defineProps<{
  visible: boolean
  cell: CachedCell | null
  uploadingArtwork?: boolean
}>(), {
  uploadingArtwork: false,
})

const emit = defineEmits<{
  close: []
  save: [title: string]
  artwork: [tempFilePath: string]
  clearartwork: []
}>()

const appStore = useAppStore()
const titleDraft = ref('')
const pickingArtwork = ref(false)

const artworkPreviewSrc = computed(() => {
  const url = props.cell?.illustrationUrl
  if (!url) return ''
  return url.startsWith('/') && !url.startsWith('/static/') ? resolveApiUrl(url) : url
})

watch(
  () => [props.visible, props.cell?.position, props.cell?.title] as const,
  ([visible]) => {
    if (!visible || !props.cell) return
    titleDraft.value = props.cell.title ?? ''
  },
  { immediate: true },
)

function isCancelError(err: unknown): boolean {
  const msg = typeof err === 'object' && err !== null && 'errMsg' in err
    ? String((err as { errMsg?: unknown }).errMsg ?? '')
    : String(err ?? '')
  return msg.toLowerCase().includes('cancel')
}

function onPickInspiration(): void {
  const current = titleDraft.value.trim()
  const fresh = appStore.boardStore.pickInspirationWord(current ? [current] : undefined)
  if (fresh) {
    titleDraft.value = fresh.slice(0, CELL_TITLE_MAX_LEN)
    return
  }

  // Fallback: pick any word from PRESET_PACKS different from the current draft
  const allWords = PRESET_PACKS.flatMap((pack) => pack.words).filter((word) => word !== current)
  if (allWords.length === 0) {
    uni.showToast({ title: '暂无更多灵感词', icon: 'none' })
    return
  }
  const picked = allWords[Math.floor(Math.random() * allWords.length)]
  if (picked) {
    titleDraft.value = picked.slice(0, CELL_TITLE_MAX_LEN)
  }
}

async function onChooseArtwork(): Promise<void> {
  if (pickingArtwork.value || props.uploadingArtwork) return
  pickingArtwork.value = true
  try {
    const rawPath = await chooseSquareImage()
    if (!rawPath) return
    const croppedPath = await cropImageToSquare(rawPath)
    emit('artwork', croppedPath)
  } catch (err) {
    if (!isCancelError(err)) {
      uni.showToast({ title: '选择或裁剪配图失败', icon: 'none' })
    }
  } finally {
    pickingArtwork.value = false
  }
}

function onClearArtwork(): void {
  if (pickingArtwork.value || props.uploadingArtwork) return
  emit('clearartwork')
}

function onSave(): void {
  emit('save', titleDraft.value.trim().slice(0, CELL_TITLE_MAX_LEN))
}
</script>

<style scoped>
.modal-root {
  position: fixed;
  inset: 0;
  z-index: 1000;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 32rpx;
  box-sizing: border-box;
}

.modal-backdrop {
  position: absolute;
  inset: 0;
  background: rgba(15, 23, 42, 0.45);
}

.panel {
  position: relative;
  z-index: 1;
  width: 100%;
  max-width: 660rpx;
  background: #ffffff;
  border-radius: 28rpx;
  padding: 28rpx 32rpx 32rpx;
  box-sizing: border-box;
  box-shadow: 0 16rpx 48rpx rgba(0, 0, 0, 0.16);
}

.panel-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 24rpx;
}

.panel-title {
  font-size: 32rpx;
  font-weight: 800;
  color: #222222;
}

.close-btn {
  width: 52rpx;
  height: 52rpx;
  border-radius: 50%;
  background: #f4f4f4;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 26rpx;
  color: #666666;
}

.section {
  margin-bottom: 26rpx;
}

.field-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 12rpx;
}

.field-label {
  font-size: 24rpx;
  font-weight: 700;
  color: #444444;
}

.field-count,
.field-hint {
  font-size: 22rpx;
  color: #999999;
}

.title-input-row {
  display: flex;
  align-items: center;
  gap: 12rpx;
}

.title-input {
  flex: 1;
  height: 80rpx;
  padding: 0 20rpx;
  border-radius: 16rpx;
  background: #f8f8f8;
  border: 2rpx solid #e6e6e6;
  font-size: 28rpx;
  color: #222222;
  box-sizing: border-box;
}

.input-placeholder {
  color: #aaaaaa;
}

.inspire-btn {
  flex-shrink: 0;
  height: 80rpx;
  padding: 0 22rpx;
  border-radius: 16rpx;
  background: #f3f1ec;
  border: 2rpx solid #dfd9ce;
  display: flex;
  align-items: center;
  justify-content: center;
}

.inspire-btn-text {
  font-size: 24rpx;
  font-weight: 700;
  color: #3a3228;
}

.artwork-row {
  display: flex;
  align-items: center;
  gap: 20rpx;
}

.artwork-preview {
  width: 148rpx;
  height: 148rpx;
  border-radius: 16rpx;
  background: #f7f7f7;
  border: 2rpx dashed #d8d8d8;
  display: flex;
  align-items: center;
  justify-content: center;
  overflow: hidden;
  flex-shrink: 0;
}

.artwork-image {
  width: 100%;
  height: 100%;
}

.artwork-empty {
  font-size: 22rpx;
  color: #aaaaaa;
}

.artwork-actions {
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: 14rpx;
}

.art-btn {
  height: 68rpx;
  border-radius: 999rpx;
  display: flex;
  align-items: center;
  justify-content: center;
}

.art-btn-upload {
  background: #f4f4f4;
  border: 2rpx solid #d4d4d4;
}

.art-btn-text {
  font-size: 24rpx;
  font-weight: 700;
  color: #222222;
}

.art-btn-clear {
  background: rgba(177, 75, 60, 0.08);
  border: 2rpx solid rgba(177, 75, 60, 0.25);
}

.art-clear-text {
  font-size: 24rpx;
  font-weight: 600;
  color: #b14b3c;
}

.disabled {
  opacity: 0.5;
}

.footer-actions {
  display: flex;
  gap: 16rpx;
  margin-top: 8rpx;
}

.footer-btn {
  flex: 1;
  height: 82rpx;
  border-radius: 999rpx;
  display: flex;
  align-items: center;
  justify-content: center;
}

.footer-cancel {
  background: #f5f5f5;
  border: 2rpx solid #e0e0e0;
}

.footer-cancel-text {
  font-size: 28rpx;
  font-weight: 600;
  color: #555555;
}

.footer-save {
  background: #222222;
}

.footer-save-text {
  font-size: 28rpx;
  font-weight: 700;
  color: #ffffff;
}
</style>
