<template>
  <view v-if="templateId !== null" class="modal-root" @tap="emit('close')" @touchmove.stop.prevent>
    <view class="modal-backdrop"></view>
    <view class="modal-card" @tap.stop>
      <view class="modal-header">
        <view class="header-meta">
          <text class="modal-badge">好友分享的同款词卡</text>
        </view>
        <view class="close-btn" @tap="emit('close')">✕</view>
      </view>

      <view v-if="loading" class="state-box">
        <view class="spinner"></view>
        <text class="state-text">正在加载分享词卡…</text>
      </view>

      <view v-else-if="errorMessage" class="state-box">
        <text class="error-text">{{ errorMessage }}</text>
        <view class="retry-btn" @tap="loadTemplate">
          <text class="retry-btn-text">重试</text>
        </view>
      </view>

      <template v-else-if="template">
        <view class="template-info">
          <text class="template-title">{{ template.title }}</text>
          <view class="template-sub-row">
            <text class="template-author">来自 @{{ template.authorName || '漫步同好' }}</text>
            <text class="template-size">{{ template.gridSize }}×{{ template.gridSize }}</text>
          </view>
        </view>

        <view
          class="preview-grid"
          :style="{ gridTemplateColumns: `repeat(${template.gridSize}, minmax(0, 1fr))` }"
        >
          <view
            v-for="cell in orderedCells"
            :key="cell.position"
            class="preview-cell"
          >
            <view class="preview-cell-inner">
              <image
                v-if="cell.imageUrl"
                :src="cell.imageUrl"
                class="preview-cell-art"
                mode="aspectFit"
              />
              <text
                class="preview-cell-title"
                :class="{ 'preview-cell-title-sub': Boolean(cell.imageUrl) }"
              >
                {{ cell.title || '—' }}
              </text>
            </view>
          </view>
        </view>

        <view class="footer-actions">
          <view class="btn btn-ghost" @tap="emit('close')">
            <text class="btn-ghost-text">暂不使用</text>
          </view>
          <view
            class="btn btn-primary"
            :class="{ disabled: importing }"
            @tap="onImport"
          >
            <text class="btn-primary-text">{{ importing ? '创建中…' : '用同款开玩' }}</text>
          </view>
        </view>
      </template>
    </view>
  </view>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type { Template } from '../../../../../shared/types'
import { getTemplate, resolveApiUrl } from '@/services/api'
import { useAppStore } from '@/stores'

const props = defineProps<{
  templateId: number | null
  shareToken?: string | null
}>()

const emit = defineEmits<{
  close: []
  imported: [boardId: number, title: string]
}>()

const appStore = useAppStore()
const loading = ref(false)
const importing = ref(false)
const errorMessage = ref('')
const template = ref<Template | null>(null)

const orderedCells = computed(() => {
  const current = template.value
  if (!current) return []
  const total = current.gridSize * current.gridSize
  const byPos = new Map(current.cells.map((cell) => [cell.position, cell]))
  return Array.from({ length: total }, (_, position) => {
    const found = byPos.get(position)
    const rawUrl = found?.imageUrl ?? ''
    const imageUrl = rawUrl && rawUrl.startsWith('/') && !rawUrl.startsWith('/static/')
      ? resolveApiUrl(rawUrl)
      : rawUrl
    return {
      position,
      title: found?.title ?? '',
      imageUrl,
    }
  })
})

async function loadTemplate(): Promise<void> {
  const id = props.templateId
  if (id === null || !Number.isSafeInteger(id) || id <= 0) {
    template.value = null
    errorMessage.value = ''
    return
  }

  loading.value = true
  errorMessage.value = ''
  try {
    template.value = await getTemplate(id, props.shareToken ?? undefined)
  } catch (err) {
    template.value = null
    errorMessage.value = err instanceof Error && err.message ? err.message : '无法加载该分享词卡'
  } finally {
    loading.value = false
  }
}

watch(
  () => [props.templateId, props.shareToken],
  () => {
    void loadTemplate()
  },
  { immediate: true },
)

async function onImport(): Promise<void> {
  if (!template.value || importing.value) return
  importing.value = true
  try {
    if (!appStore.loggedIn.value) {
      const ok = await appStore.loginAndSync()
      if (!ok) {
        uni.showToast({ title: '请先联网登录后导入', icon: 'none' })
        return
      }
    }
    const created = await appStore.importSharedTemplate(
      template.value.id,
      undefined,
      props.shareToken ?? undefined,
    )
    emit('imported', created.id, created.title)
  } catch (err) {
    uni.showToast({
      title: err instanceof Error && err.message ? err.message : '导入失败，请稍后重试',
      icon: 'none',
    })
  } finally {
    importing.value = false
  }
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
  background: rgba(15, 23, 42, 0.55);
}

.modal-card {
  position: relative;
  z-index: 1;
  width: 100%;
  max-width: 680rpx;
  background: #ffffff;
  border-radius: 28rpx;
  padding: 28rpx 30rpx 32rpx;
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

.modal-badge {
  font-size: 22rpx;
  font-weight: 700;
  color: #5a4a3a;
  background: #f5f2ee;
  padding: 8rpx 18rpx;
  border-radius: 999rpx;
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

.state-box {
  min-height: 360rpx;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 20rpx;
}

.spinner {
  width: 48rpx;
  height: 48rpx;
  border-radius: 50%;
  border: 6rpx solid #e4e4e4;
  border-top-color: #222222;
  animation: spin 0.9s linear infinite;
}

@keyframes spin {
  to { transform: rotate(360deg); }
}

.state-text,
.error-text {
  font-size: 26rpx;
  color: #666666;
  text-align: center;
}

.retry-btn {
  padding: 14rpx 36rpx;
  border-radius: 999rpx;
  background: #222222;
}

.retry-btn-text {
  font-size: 24rpx;
  font-weight: 700;
  color: #ffffff;
}

.template-info {
  display: flex;
  flex-direction: column;
  gap: 8rpx;
}

.template-title {
  font-size: 36rpx;
  font-weight: 900;
  color: #222222;
}

.template-sub-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
}

.template-author {
  font-size: 24rpx;
  color: #777777;
}

.template-size {
  font-size: 22rpx;
  font-weight: 700;
  color: #555555;
  background: #f2f2f2;
  padding: 4rpx 14rpx;
  border-radius: 8rpx;
}

.preview-grid {
  display: grid;
  gap: 8rpx;
  width: 100%;
  background: #f7f6f2;
  padding: 14rpx;
  border-radius: 20rpx;
  box-sizing: border-box;
}

.preview-cell {
  position: relative;
  padding-top: 100%;
}

.preview-cell-inner {
  position: absolute;
  inset: 0;
  border-radius: 10rpx;
  background: #ffffff;
  border: 2rpx solid #e4e2dc;
  padding: 6rpx;
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 4rpx;
  overflow: hidden;
}

.preview-cell-art {
  width: 68%;
  height: 58%;
}

.preview-cell-title {
  font-size: 18rpx;
  font-weight: 700;
  color: #333333;
  text-align: center;
  line-height: 1.2;
  overflow: hidden;
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  word-break: break-all;
}

.preview-cell-title-sub {
  font-size: 16rpx;
  -webkit-line-clamp: 1;
}

.footer-actions {
  display: flex;
  gap: 16rpx;
  margin-top: 4rpx;
}

.btn {
  flex: 1;
  height: 84rpx;
  border-radius: 999rpx;
  display: flex;
  align-items: center;
  justify-content: center;
}

.btn-ghost {
  background: #f4f4f4;
  border: 2rpx solid #e0e0e0;
}

.btn-ghost-text {
  font-size: 26rpx;
  font-weight: 600;
  color: #555555;
}

.btn-primary {
  background: #222222;
}

.btn-primary-text {
  font-size: 28rpx;
  font-weight: 700;
  color: #ffffff;
}

.disabled {
  opacity: 0.5;
}
</style>
