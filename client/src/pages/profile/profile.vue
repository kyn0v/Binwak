<template>
  <view class="profile-page" :style="{ paddingTop: props.capsuleTop + 'px' }">
    <!-- Header -->
    <view class="profile-header">
      <view class="avatar">
        <text class="avatar-icon">🎯</text>
      </view>
      <view class="user-info">
        <view class="username-row" @tap="onEditNickname">
          <text class="username">{{ displayName }}</text>
          <text class="edit-icon">✏️</text>
        </view>
        <text class="user-stat">已创建 {{ boardCount }} 张卡片</text>
      </view>
    </view>

    <!-- Menu list -->
    <view class="menu-section">
      <view class="section-title">我的内容</view>
      <view class="menu-list">
        <view class="menu-row" @tap="goToBoards">
          <text class="menu-icon">📋</text>
          <text class="menu-label">我的Bingo卡</text>
          <text class="menu-arrow">›</text>
        </view>
        <view v-if="ENABLE_PLAZA" class="menu-row" @tap="goToMyTemplates">
          <text class="menu-icon">📦</text>
          <text class="menu-label">我发布的模板</text>
          <text class="menu-value">{{ myTemplateCount }}</text>
          <text class="menu-arrow">›</text>
        </view>
      </view>
    </view>

    <view class="menu-section">
      <view class="section-title">账号与同步</view>
      <view class="menu-list">
        <view class="menu-row menu-row-static">
          <text class="menu-icon">☁️</text>
          <text class="menu-label">照片与数据同步</text>
          <text class="menu-value menu-value-plain">离线暂存 · 自动上云</text>
        </view>
        <view v-if="loggedIn" class="menu-row" @tap="onRelogin">
          <text class="menu-icon">🔄</text>
          <text class="menu-label">重新登录</text>
          <text class="menu-value">{{ authBusy ? '处理中…' : '已登录' }}</text>
          <text class="menu-arrow">›</text>
        </view>
        <view v-if="loggedIn" class="menu-row" @tap="onLogout">
          <text class="menu-icon">🚪</text>
          <text class="menu-label menu-label-danger">退出登录</text>
          <text class="menu-arrow">›</text>
        </view>
        <view v-else class="menu-row" @tap="onRelogin">
          <text class="menu-icon">🔑</text>
          <text class="menu-label">登录账号</text>
          <text class="menu-value">{{ authBusy ? '登录中…' : '未登录' }}</text>
          <text class="menu-arrow">›</text>
        </view>
      </view>
    </view>

    <view class="menu-section">
      <view class="section-title">其他</view>
      <view class="menu-list">
        <view class="menu-row" @tap="goToFeedback">
          <text class="menu-icon">💬</text>
          <text class="menu-label">反馈建议</text>
          <text class="menu-arrow">›</text>
        </view>
        <view class="menu-row" @tap="showAbout">
          <text class="menu-icon">ℹ️</text>
          <text class="menu-label">关于</text>
          <text class="menu-arrow">›</text>
        </view>
      </view>
    </view>

    <!-- WeChat native "喜欢开发者" reward component (base library >= 3.17.5; single instance app-wide) -->
    <!-- #ifdef MP-WEIXIN -->
    <view v-if="showReward" class="reward-section">
      <reward theme="white" :width="94" />
    </view>
    <!-- #endif -->

    <!-- Bottom version number -->
    <view class="footer">
      <text class="version">Binwak v1.0.0</text>
    </view>

    <!-- About modal -->
    <view v-if="showAboutModal" class="about-overlay" @tap="showAboutModal = false">
      <view class="about-card" @tap.stop>
        <view class="about-close" @tap="showAboutModal = false">✕</view>
        <view class="about-body">
          <image class="about-logo" src="/static/logo.png" mode="aspectFit" />
          <text class="about-name">Binwak</text>
          <view class="about-dev-row" @tap="onDeveloperTap">
            <text class="about-dev">关于</text>
            <text class="about-dev-link">开发者</text>
          </view>
          <text class="about-quote" user-select>「好奇心和直觉是我们的向导」</text>
          <text class="about-source" user-select> --《总有好书店》</text>
          <view class="about-divider"></view>
          <view class="about-credit-row" @tap="onCreditTap">
            <text class="about-credit">Inspired by </text>
            <text class="about-credit-link">NiceTry</text>
            <text class="about-credit"> 💡</text>
          </view>
        </view>
      </view>
    </view>
  </view>
</template>

<script setup lang="ts">
import { ref, computed, onMounted, onUnmounted } from 'vue'
import {
  ensureLoggedIn,
  getAccessToken,
  getProfile,
  listBoards,
  listMyTemplates,
  logout,
  onAuthChange,
  updateProfile,
} from '@/services/api'
import { getPlatform } from '@/platform'
import { STORAGE_KEYS } from '@/config/storageKeys'
import { ENABLE_PLAZA } from '@/config/features'
import { supportsRewardComponent } from '@/utils/wechatCompat'

const props = withDefaults(defineProps<{ capsuleTop?: number }>(), { capsuleTop: 0 })

const NICKNAME_KEY = STORAGE_KEYS.NICKNAME

const showReward = ref(supportsRewardComponent())

const nickname = ref('')
const displayName = computed(() => nickname.value || 'Bingo 玩家')
const loggedIn = ref(Boolean(getAccessToken()))
const authBusy = ref(false)

const boardCount = ref(0)
const myTemplateCount = ref(0)

function readCachedNickname(): string {
  try {
    const val = getPlatform().storage.get<unknown>(NICKNAME_KEY)
    return typeof val === 'string' ? val : ''
  } catch {
    return ''
  }
}

function writeCachedNickname(value: string): void {
  try {
    getPlatform().storage.set(NICKNAME_KEY, value)
  } catch {
    // Non-fatal on storage quota failure
  }
}

function goToBoards() {
  uni.navigateTo({ url: '/pages/boards/boards' })
}

function goToMyTemplates() {
  uni.navigateTo({ url: '/pages/mytemplates/mytemplates' })
}

function goToFeedback() {
  uni.navigateTo({ url: '/pages/feedback/feedback' })
}

async function fetchTemplateCount() {
  if (!ENABLE_PLAZA || !getAccessToken()) {
    myTemplateCount.value = 0
    return
  }
  try {
    const res = await listMyTemplates()
    myTemplateCount.value = res.total ?? res.templates.length
  } catch {
    /* ignore */
  }
}

const showAboutModal = ref(false)

function showAbout() {
  showAboutModal.value = true
}

function onDeveloperTap() {
  uni.setClipboardData({
    data: 'https://kyn0v.github.io/',
    success: () => {
      uni.showToast({ title: '博客链接已复制', icon: 'none' })
    },
  })
}

function onCreditTap() {
  uni.setClipboardData({
    data: 'https://www.xiaoyuzhoufm.com/podcast/5e280faa418a84a0461f9e0a',
    success: () => {
      uni.showToast({ title: '播客链接已复制', icon: 'none' })
    },
  })
}

async function fetchStats() {
  if (!getAccessToken()) {
    boardCount.value = 0
    return
  }
  try {
    const boards = await listBoards()
    boardCount.value = boards.length
  } catch (err) {
    console.error('获取统计失败:', err)
  }
}

async function fetchProfile() {
  // Read from local cache first to avoid flicker
  const cached = readCachedNickname()
  if (cached) nickname.value = cached

  if (!getAccessToken()) return

  try {
    const profile = await getProfile()
    nickname.value = profile.nickname || ''
    writeCachedNickname(nickname.value)
  } catch (err) {
    console.warn('获取用户信息失败:', err)
  }
}

async function refreshAll() {
  loggedIn.value = Boolean(getAccessToken())
  await Promise.all([fetchProfile(), fetchStats(), fetchTemplateCount()])
}

async function onRelogin() {
  if (authBusy.value) return
  authBusy.value = true
  const wasLoggedIn = loggedIn.value
  try {
    if (wasLoggedIn) {
      logout()
    }
    const ok = await ensureLoggedIn()
    loggedIn.value = Boolean(getAccessToken())
    if (ok) {
      await refreshAll()
      uni.showToast({ title: wasLoggedIn ? '已重新登录' : '登录成功', icon: 'success' })
    } else {
      uni.showToast({ title: '登录失败，请检查网络后重试', icon: 'none' })
    }
  } finally {
    authBusy.value = false
  }
}

function onLogout() {
  if (authBusy.value) return
  uni.showModal({
    title: '退出登录',
    content: '退出后将清除当前账号会话，本地暂存仍可离线浏览，随时可重新登录。',
    confirmColor: '#e53935',
    success: (res) => {
      if (!res.confirm) return
      logout()
      loggedIn.value = false
      boardCount.value = 0
      myTemplateCount.value = 0
      uni.showToast({ title: '已退出登录', icon: 'none' })
    },
  })
}

function onEditNickname() {
  // Use wx native input dialog
  // #ifdef MP-WEIXIN
  uni.showModal({
    title: '修改昵称',
    editable: true,
    placeholderText: '请输入昵称（最多20字）',
    content: nickname.value,
    success: async (res) => {
      if (res.confirm && res.content !== undefined) {
        const trimmed = res.content.trim().slice(0, 20)
        if (!trimmed) {
          uni.showToast({ title: '昵称不能为空', icon: 'none' })
          return
        }
        try {
          if (!getAccessToken()) {
            const ok = await ensureLoggedIn()
            if (!ok) {
              nickname.value = trimmed
              writeCachedNickname(trimmed)
              uni.showToast({ title: '当前离线，已保存在本地', icon: 'none' })
              return
            }
          }
          const profile = await updateProfile({ nickname: trimmed })
          nickname.value = profile.nickname || trimmed
          writeCachedNickname(nickname.value)
          uni.showToast({ title: '已更新', icon: 'success' })
        } catch (err) {
          console.error('更新昵称失败:', err)
          uni.showToast({ title: (err as Error).message || '更新失败', icon: 'none' })
        }
      }
    },
  })
  // #endif
}

const stopAuthListener = onAuthChange(() => {
  loggedIn.value = Boolean(getAccessToken())
})

onMounted(() => {
  void refreshAll()
})

onUnmounted(() => {
  stopAuthListener()
})
</script>

<style scoped>
.profile-page {
  height: 100%;
  background: linear-gradient(160deg, #f5f5f5 0%, #fafafa 60%, #f0f0f0 100%);
  padding-bottom: 120rpx;
  box-sizing: border-box;
  overflow-y: auto;
  -webkit-overflow-scrolling: touch;
}

/* Header */
.profile-header {
  display: flex;
  align-items: center;
  padding: var(--header-top-gap, 20rpx) 32rpx 48rpx;
  background: linear-gradient(160deg, #f5f5f5 0%, #fafafa 60%, #f0f0f0 100%);
  backdrop-filter: none;
  -webkit-backdrop-filter: none;
  border-bottom: 1rpx solid rgba(0, 0, 0, 0.06);
}

.avatar {
  width: 120rpx;
  height: 120rpx;
  border-radius: 50%;
  background: linear-gradient(135deg, #667eea 0%, #764ba2 100%);
  display: flex;
  align-items: center;
  justify-content: center;
}

.avatar-icon {
  font-size: 56rpx;
}

.user-info {
  margin-left: 24rpx;
  flex: 1;
}

.username {
  font-size: 36rpx;
  font-weight: 700;
  color: #333;
}

.username-row {
  display: flex;
  align-items: center;
  gap: 12rpx;
}

.edit-icon {
  font-size: 26rpx;
  opacity: 0.5;
}

.user-stat {
  font-size: 26rpx;
  color: #888;
  margin-top: 8rpx;
  display: block;
}

/* Menu section */
.menu-section {
  margin-top: 24rpx;
}

.section-title {
  font-size: 26rpx;
  color: #888;
  padding: 16rpx 32rpx;
  font-weight: 500;
}

.menu-list {
  background: rgba(255, 255, 255, 0.8);
  border-radius: 16rpx;
  margin: 0 24rpx;
  overflow: hidden;
}

.menu-row {
  display: flex;
  align-items: center;
  padding: 28rpx 32rpx;
  border-bottom: 1rpx solid #f0f0f0;
}

.menu-row:last-child {
  border-bottom: none;
}

.menu-row:active {
  background: rgba(245, 245, 245, 0.8);
}

.menu-row-static:active {
  background: transparent;
}

.menu-icon {
  font-size: 36rpx;
  margin-right: 20rpx;
}

.menu-label {
  flex: 1;
  font-size: 30rpx;
  color: #333;
}

.menu-label-danger {
  color: #e53935;
}

.menu-value {
  font-size: 28rpx;
  color: #888;
  margin-right: 12rpx;
}

.menu-value-plain {
  margin-right: 0;
  font-size: 26rpx;
}

.menu-arrow {
  font-size: 28rpx;
  color: #ccc;
}

/* Reward section (WeChat >= 3.17.5) */
.reward-section {
  width: 100%;
  margin-top: 28rpx;
  display: flex;
  justify-content: center;
}

/* Footer */
.footer {
  padding: 48rpx;
  text-align: center;
}

.version {
  font-size: 24rpx;
  color: #999;
}

.credit {
  font-size: 22rpx;
  color: #aaa;
  margin-top: 16rpx;
}

.credit-link {
  color: #888;
  text-decoration: underline;
}

/* About modal */
.about-overlay {
  position: fixed;
  top: 0;
  left: 0;
  right: 0;
  bottom: 0;
  background: rgba(0, 0, 0, 0.5);
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 1000;
}

.about-card {
  width: 80%;
  max-width: 560rpx;
  background: #ffffff;
  border-radius: 24rpx;
  overflow: hidden;
  animation: slideUp 0.3s ease;
  position: relative;
}

.about-close {
  position: absolute;
  top: 20rpx;
  right: 20rpx;
  z-index: 1;
  width: 48rpx;
  height: 48rpx;
  border-radius: 50%;
  background: #f5f5f5;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 26rpx;
  color: #666;
}

.about-body {
  display: flex;
  flex-direction: column;
  align-items: center;
  padding: 56rpx 40rpx 44rpx;
}

.about-logo {
  width: 96rpx;
  height: 96rpx;
  margin-bottom: 16rpx;
}

.about-name {
  font-size: 36rpx;
  font-weight: 700;
  color: #1a1a1a;
  letter-spacing: 1rpx;
}

.about-dev-row {
  display: flex;
  align-items: center;
  justify-content: center;
  margin-top: 6rpx;
}

.about-dev {
  font-size: 22rpx;
  color: #bbb;
}

.about-dev-link {
  font-size: 22rpx;
  color: #576b95;
  text-decoration: underline;
}

.about-quote {
  font-size: 28rpx;
  color: #555;
  margin-top: 36rpx;
  font-style: italic;
  letter-spacing: 1rpx;
}

.about-source {
  font-size: 24rpx;
  color: #999;
  margin-top: 10rpx;
}

.about-divider {
  width: 64rpx;
  height: 2rpx;
  background: #e5e5e5;
  margin: 32rpx 0;
}

.about-credit-row {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 6rpx;
}

.about-credit {
  font-size: 26rpx;
  color: #666;
}

.about-credit-link {
  font-size: 26rpx;
  color: #576b95;
  text-decoration: underline;
}

@keyframes slideUp {
  from {
    transform: translateY(100%);
  }
  to {
    transform: translateY(0);
  }
}
</style>
