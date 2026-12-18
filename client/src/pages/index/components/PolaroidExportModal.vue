<template>
  <view v-if="visible" class="modal-root" @tap="emit('close')" @touchmove.stop.prevent>
    <view class="modal-backdrop"></view>
    <view class="modal-card" @tap.stop>
      <view class="modal-header">
        <text class="modal-title">导出拍立得</text>
        <view class="close-btn" @tap="emit('close')">✕</view>
      </view>

      <view class="preview-stage">
        <view v-if="rendering || !previewImagePath" class="preview-loading">
          <view class="spinner"></view>
          <text class="loading-text">正在渲染拍立得卡片…</text>
        </view>
        <image
          v-else
          :src="previewImagePath"
          class="preview-image"
          mode="aspectFit"
        />
      </view>

      <view class="toggle-row" @tap="onToggleBadge">
        <view class="toggle-info">
          <text class="toggle-label">显示角落 Binwak 印记</text>
          <text class="toggle-sub">关闭可导出更纯净的无印记版本</text>
        </view>
        <view class="switch-track" :class="{ 'switch-on': showBrandBadge }">
          <view class="switch-thumb"></view>
        </view>
      </view>

      <view class="action-row">
        <view
          class="action-btn save-btn"
          :class="{ disabled: rendering || !previewImagePath || saving }"
          @tap="onSave"
        >
          <text class="save-btn-text">{{ saving ? '保存中…' : '保存到相册' }}</text>
        </view>
        <button class="action-btn share-btn" open-type="share">
          微信转发同款词卡
        </button>
      </view>
    </view>
  </view>
</template>

<script setup lang="ts">
const props = withDefaults(defineProps<{
  visible: boolean
  previewImagePath: string
  rendering: boolean
  showBrandBadge: boolean
  saving?: boolean
}>(), {
  saving: false,
})

const emit = defineEmits<{
  close: []
  toggleBadge: [value: boolean]
  save: []
}>()

function onToggleBadge(): void {
  if (props.rendering) return
  emit('toggleBadge', !props.showBrandBadge)
}

function onSave(): void {
  if (props.rendering || !props.previewImagePath || props.saving) return
  emit('save')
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
  padding: 28rpx;
  box-sizing: border-box;
}

.modal-backdrop {
  position: absolute;
  inset: 0;
  background: rgba(15, 23, 42, 0.72);
}

.modal-card {
  position: relative;
  z-index: 1;
  width: 100%;
  max-width: 680rpx;
  background: #ffffff;
  border-radius: 28rpx;
  padding: 26rpx 28rpx 30rpx;
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  gap: 20rpx;
}

.modal-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
}

.modal-title {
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

.preview-stage {
  width: 100%;
  height: 680rpx;
  border-radius: 20rpx;
  background: #f4f3ef;
  display: flex;
  align-items: center;
  justify-content: center;
  overflow: hidden;
  padding: 16rpx;
  box-sizing: border-box;
}

.preview-image {
  width: 100%;
  height: 100%;
}

.preview-loading {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 18rpx;
}

.spinner {
  width: 52rpx;
  height: 52rpx;
  border-radius: 50%;
  border: 6rpx solid #e0ddd6;
  border-top-color: #333333;
  animation: spin 0.9s linear infinite;
}

@keyframes spin {
  to { transform: rotate(360deg); }
}

.loading-text {
  font-size: 24rpx;
  color: #777777;
}

.toggle-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16rpx;
  padding: 16rpx 20rpx;
  border-radius: 18rpx;
  background: #f8f8f6;
  border: 2rpx solid #eceae4;
}

.toggle-info {
  display: flex;
  flex-direction: column;
  gap: 4rpx;
}

.toggle-label {
  font-size: 26rpx;
  font-weight: 700;
  color: #222222;
}

.toggle-sub {
  font-size: 22rpx;
  color: #888888;
}

.switch-track {
  width: 80rpx;
  height: 44rpx;
  border-radius: 999rpx;
  background: #d8d8d8;
  position: relative;
  transition: background 0.2s ease;
  flex-shrink: 0;
}

.switch-on {
  background: #222222;
}

.switch-thumb {
  position: absolute;
  top: 4rpx;
  left: 4rpx;
  width: 36rpx;
  height: 36rpx;
  border-radius: 50%;
  background: #ffffff;
  transition: transform 0.2s ease;
}

.switch-on .switch-thumb {
  transform: translateX(36rpx);
}

.action-row {
  display: flex;
  gap: 16rpx;
}

.action-btn {
  flex: 1;
  height: 84rpx;
  border-radius: 999rpx;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 26rpx;
  font-weight: 700;
  margin: 0;
  padding: 0 16rpx;
  line-height: 84rpx;
  box-sizing: border-box;
}

.action-btn::after {
  border: none;
}

.save-btn {
  background: #222222;
}

.save-btn-text {
  font-size: 26rpx;
  font-weight: 700;
  color: #ffffff;
}

.share-btn {
  background: #f3f1ec;
  color: #222222;
  border: 2rpx solid #d8d2c6;
}

.disabled {
  opacity: 0.45;
}
</style>
