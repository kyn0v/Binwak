<template>
  <view v-if="visible" class="modal-overlay" @tap="onCancel">
    <view class="modal-panel" @tap.stop>
      <view class="modal-header">
        <text class="modal-title">新建 Bingo 卡片</text>
        <view class="modal-close" @tap="onCancel">✕</view>
      </view>

      <view class="field-group">
        <view class="field-label-row">
          <text class="field-label">卡片标题</text>
          <text class="field-count">{{ title.length }}/{{ TITLE_MAX_LEN }}</text>
        </view>
        <input
          v-model="title"
          class="title-input"
          type="text"
          placeholder="可选，留空自动命名（如：周末城市漫步）"
          :maxlength="TITLE_MAX_LEN"
        />
      </view>

      <view class="field-group">
        <text class="field-label">网格大小</text>
        <view class="size-grid">
          <view
            v-for="size in GRID_SIZE_OPTIONS"
            :key="size"
            class="size-chip"
            :class="{ 'size-chip-active': gridSize === size }"
            @tap="gridSize = size"
          >
            <text class="size-chip-main">{{ size }}×{{ size }}</text>
            <text class="size-chip-sub">{{ size * size }} 格</text>
          </view>
        </view>
      </view>

      <view class="field-group">
        <text class="field-label">起始内容</text>
        <scroll-view scroll-y class="mode-list">
          <view
            class="mode-card"
            :class="{ 'mode-card-active': selectedPackId === '' }"
            @tap="selectedPackId = ''"
          >
            <view class="mode-radio" :class="{ 'mode-radio-active': selectedPackId === '' }">
              <view v-if="selectedPackId === ''" class="mode-radio-dot"></view>
            </view>
            <view class="mode-body">
              <text class="mode-name">空白卡片</text>
              <text class="mode-desc">从空白格子开始，自由编辑或随时抽取灵感词</text>
            </view>
          </view>

          <view
            v-for="pack in PRESET_PACKS"
            :key="pack.id"
            class="mode-card"
            :class="{ 'mode-card-active': selectedPackId === pack.id }"
            @tap="selectedPackId = pack.id"
          >
            <view class="mode-radio" :class="{ 'mode-radio-active': selectedPackId === pack.id }">
              <view v-if="selectedPackId === pack.id" class="mode-radio-dot"></view>
            </view>
            <view class="mode-body">
              <view class="mode-name-row">
                <text class="mode-name">{{ pack.name }}</text>
                <text class="mode-tag">{{ pack.words.length }} 词</text>
              </view>
              <text class="mode-desc">{{ pack.description }}</text>
            </view>
          </view>
        </scroll-view>
      </view>

      <view class="modal-actions">
        <view class="action-btn ghost" @tap="onCancel">
          <text>取消</text>
        </view>
        <view
          class="action-btn primary"
          :class="{ 'action-btn-disabled': submitting }"
          @tap="onConfirm"
        >
          <text>{{ submitting ? '创建中…' : '创建并开玩' }}</text>
        </view>
      </view>
    </view>
  </view>
</template>

<script setup lang="ts">
import { ref, watch } from 'vue'
import {
  DEFAULT_GRID_SIZE,
  GRID_SIZE_OPTIONS,
  PRESET_PACKS,
  TITLE_MAX_LEN,
  type GridSizeOption,
} from '../../../../../shared/constants'

export interface NewBoardConfirmPayload {
  title?: string
  gridSize: GridSizeOption
  presetPackId?: string
}

const props = defineProps<{
  visible: boolean
  defaultTitle?: string
  submitting?: boolean
}>()

const emit = defineEmits<{
  (e: 'confirm', payload: NewBoardConfirmPayload): void
  (e: 'close'): void
}>()

const title = ref('')
const gridSize = ref<GridSizeOption>(DEFAULT_GRID_SIZE)
const selectedPackId = ref('')

watch(
  () => props.visible,
  (isVisible) => {
    if (!isVisible) return
    title.value = props.defaultTitle ?? ''
    gridSize.value = DEFAULT_GRID_SIZE
    selectedPackId.value = ''
  },
  { immediate: true },
)

function onCancel() {
  if (props.submitting) return
  emit('close')
}

function onConfirm() {
  if (props.submitting) return
  const trimmed = title.value.trim()
  emit('confirm', {
    title: trimmed.length > 0 ? trimmed : undefined,
    gridSize: gridSize.value,
    presetPackId: selectedPackId.value || undefined,
  })
}
</script>

<style scoped>
.modal-overlay {
  position: fixed;
  inset: 0;
  background: rgba(15, 23, 42, 0.48);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 32rpx;
  z-index: 220;
  box-sizing: border-box;
}

.modal-panel {
  width: 100%;
  max-width: 660rpx;
  max-height: 86vh;
  background: #ffffff;
  border-radius: 28rpx;
  padding: 32rpx;
  display: flex;
  flex-direction: column;
  gap: 24rpx;
  box-sizing: border-box;
  box-shadow: 0 20rpx 50rpx rgba(0, 0, 0, 0.14);
  animation: modal-pop 0.22s cubic-bezier(0.22, 1, 0.36, 1) forwards;
}

@keyframes modal-pop {
  0% {
    transform: scale(0.92);
    opacity: 0;
  }
  100% {
    transform: scale(1);
    opacity: 1;
  }
}

.modal-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
}

.modal-title {
  font-size: 34rpx;
  font-weight: 700;
  color: #222222;
}

.modal-close {
  width: 56rpx;
  height: 56rpx;
  border-radius: 50%;
  background: #f3f4f6;
  color: #666666;
  font-size: 26rpx;
  display: flex;
  align-items: center;
  justify-content: center;
}

.field-group {
  display: flex;
  flex-direction: column;
  gap: 12rpx;
}

.field-label-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
}

.field-label {
  font-size: 26rpx;
  font-weight: 600;
  color: #333333;
}

.field-count {
  font-size: 22rpx;
  color: #999999;
}

.title-input {
  width: 100%;
  height: 80rpx;
  padding: 0 24rpx;
  border-radius: 16rpx;
  border: 2rpx solid #e0e0e0;
  background: #fafafa;
  font-size: 28rpx;
  color: #222222;
  box-sizing: border-box;
}

.size-grid {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: 12rpx;
}

.size-chip {
  padding: 16rpx 8rpx;
  border-radius: 16rpx;
  border: 2rpx solid #e5e5e5;
  background: #fafafa;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 4rpx;
}

.size-chip-active {
  background: #222222;
  border-color: #222222;
}

.size-chip-main {
  font-size: 26rpx;
  font-weight: 700;
  color: #222222;
}

.size-chip-sub {
  font-size: 20rpx;
  color: #888888;
}

.size-chip-active .size-chip-main {
  color: #ffffff;
}

.size-chip-active .size-chip-sub {
  color: rgba(255, 255, 255, 0.72);
}

.mode-list {
  max-height: 360rpx;
  display: flex;
  flex-direction: column;
}

.mode-card {
  display: flex;
  align-items: flex-start;
  gap: 16rpx;
  padding: 20rpx;
  margin-bottom: 12rpx;
  border-radius: 16rpx;
  border: 2rpx solid #e5e5e5;
  background: #fafafa;
}

.mode-card:last-child {
  margin-bottom: 0;
}

.mode-card-active {
  border-color: #222222;
  background: #f5f5f5;
}

.mode-radio {
  width: 34rpx;
  height: 34rpx;
  margin-top: 4rpx;
  border-radius: 50%;
  border: 3rpx solid #cccccc;
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  box-sizing: border-box;
}

.mode-radio-active {
  border-color: #222222;
}

.mode-radio-dot {
  width: 16rpx;
  height: 16rpx;
  border-radius: 50%;
  background: #222222;
}

.mode-body {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 6rpx;
}

.mode-name-row {
  display: flex;
  align-items: center;
  gap: 10rpx;
}

.mode-name {
  font-size: 28rpx;
  font-weight: 600;
  color: #222222;
}

.mode-tag {
  font-size: 20rpx;
  color: #666666;
  background: #e9e9e9;
  padding: 2rpx 12rpx;
  border-radius: 999rpx;
}

.mode-desc {
  font-size: 22rpx;
  color: #777777;
  line-height: 1.4;
}

.modal-actions {
  display: flex;
  gap: 16rpx;
  padding-top: 4rpx;
}

.action-btn {
  flex: 1;
  height: 80rpx;
  border-radius: 999rpx;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 28rpx;
  font-weight: 600;
}

.action-btn.ghost {
  background: #f5f5f5;
  color: #333333;
  border: 2rpx solid #e0e0e0;
}

.action-btn.primary {
  background: linear-gradient(135deg, #222222 0%, #444444 100%);
  color: #ffffff;
}

.action-btn-disabled {
  opacity: 0.55;
}
</style>
