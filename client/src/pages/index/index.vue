<template>
  <view class="main-container">
    <view v-if="pageReady" class="tab-content" :style="{ paddingBottom: tabbarHeight + 'px' }">
      <view v-show="currentTab === 'index'" class="tab-pane tab-pane-noscroll">
        <IndexTab
          ref="indexRef"
          class="index-tab-host"
          :capsule-top="capsuleTop"
          :capsule-right-rpx="capsuleRightRpx"
          :share-template-id="pendingShareTemplateId"
          :share-token="pendingShareToken"
          @clearshare="pendingShareTemplateId = null; pendingShareToken = null"
        />
      </view>
      <view v-if="ENABLE_PLAZA && currentTab === 'plaza'" class="tab-pane">
        <PlazaTab ref="plazaRef" class="plaza-tab-host" :capsule-top="capsuleTop" />
      </view>
      <view v-if="profileMounted" v-show="currentTab === 'profile'" class="tab-pane">
        <ProfileTab ref="profileRef" class="profile-tab-host" :capsule-top="capsuleTop" />
      </view>
    </view>

    <!-- Canvas elements at page level so createSelectorQuery can find them -->
    <canvas type="2d" id="bingoCanvas" class="offscreen-canvas"></canvas>
    <canvas type="2d" id="cropCanvas" class="offscreen-canvas"></canvas>
    <canvas type="2d" id="polaroidCanvas" class="offscreen-canvas"></canvas>

    <!-- Persistent TabBar — fixed to bottom, never affected by page scroll -->
    <view v-if="onboarded" class="custom-tabbar" :style="{ paddingBottom: safeAreaBottom + 'px' }">
      <view class="tabbar-inner">
        <view
          v-for="item in tabs"
          :key="item.id"
          class="tab-item"
          :class="{ 'tab-active': currentTab === item.id }"
          :style="{ width: (currentTab === item.id ? activeWidth : normalWidth) + 'px' }"
          @tap="switchTab(item.id)"
        >
          <image
            class="tab-icon"
            :src="currentTab === item.id ? item.iconActive : item.icon"
            mode="aspectFit"
          />
          <view v-if="currentTab === item.id" class="tab-label">{{ item.title }}</view>
        </view>
      </view>
    </view>

    <!-- First-launch onboarding overlay -->
    <WelcomeOverlay v-if="showOnboarding" @done="onOnboarded" />
  </view>
</template>

<script setup lang="ts">
import { onMounted, onUnmounted, ref } from 'vue'
import { onLoad, onShareAppMessage, onShow } from '@dcloudio/uni-app'
import { ENABLE_PLAZA } from '@/config/features'
import { STORAGE_KEYS } from '@/config/storageKeys'
import { getPlatform, type TemplateSharePayload } from '@/platform'
import {
  capsuleRightRpx as calcCapsuleRightRpx,
  tabbarHeight as calcTabbarHeight,
  tabWidths,
} from '@/utils/layout'
import WelcomeOverlay from '@/components/WelcomeOverlay.vue'
import IndexTab from './board.vue'
import PlazaTab from '../plaza/plaza.vue'
import ProfileTab from '../profile/profile.vue'

interface TabItem {
  id: 'index' | 'plaza' | 'profile'
  title: string
  icon: string
  iconActive: string
}

interface IndexTabExposed {
  onPageShow?: () => void
  getSharePayload?: () => Promise<TemplateSharePayload> | TemplateSharePayload
}

const DEFAULT_SHARE_PAYLOAD: TemplateSharePayload = {
  title: 'Binwak 城市漫步 Bingo',
  path: '/pages/index/index',
}

const tabs: TabItem[] = [
  {
    id: 'index',
    title: '挑战',
    icon: '/static/icons/tab_index.png',
    iconActive: '/static/icons/tab_index_active.png',
  },
  ...(ENABLE_PLAZA
    ? [
        {
          id: 'plaza' as const,
          title: '广场',
          icon: '/static/icons/tab_plaza.png',
          iconActive: '/static/icons/tab_plaza_active.png',
        },
      ]
    : []),
  {
    id: 'profile',
    title: '我的',
    icon: '/static/icons/tab_profile.png',
    iconActive: '/static/icons/tab_profile_active.png',
  },
]

const currentTab = ref<TabItem['id']>('index')
const profileMounted = ref(false)
const pageReady = ref(false)
const onboarded = ref(false)
const showOnboarding = ref(false)
const pendingShareTemplateId = ref<number | null>(null)
const pendingShareToken = ref<string | null>(null)

const safeAreaBottom = ref(0)
const capsuleTop = ref(0)
const capsuleRightRpx = ref(24)
const tabbarHeight = ref(120)
const activeWidth = ref(0)
const normalWidth = ref(0)

const indexRef = ref<IndexTabExposed | null>(null)
const plazaRef = ref<unknown>(null)
const profileRef = ref<unknown>(null)

function parsePositiveInt(raw: unknown): number | null {
  if (raw === undefined || raw === null) return null
  const parsed = Number.parseInt(String(raw), 10)
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null
}

function switchTab(id: string): void {
  if (id === 'plaza' && !ENABLE_PLAZA) return
  if (id !== 'index' && id !== 'plaza' && id !== 'profile') return
  if (id === currentTab.value) return
  currentTab.value = id
  if (id === 'profile') {
    profileMounted.value = true
  }
}

const onSwitchTab = (id: string) => {
  switchTab(id)
}
uni.$on('switch-tab', onSwitchTab)
onUnmounted(() => {
  uni.$off('switch-tab', onSwitchTab)
})

onLoad((options) => {
  const storage = getPlatform().storage
  onboarded.value = Boolean(storage.get(STORAGE_KEYS.ONBOARDED))
  const shareTemplateId = parsePositiveInt(options?.shareTemplateId)
  if (shareTemplateId !== null) {
    pendingShareTemplateId.value = shareTemplateId
    const rawToken = typeof options?.shareToken === 'string' ? options.shareToken.trim() : ''
    pendingShareToken.value = rawToken || null
    currentTab.value = 'index'
  }
})

onShow(() => {
  if (pageReady.value) {
    indexRef.value?.onPageShow?.()
  }
})

onShareAppMessage(() => {
  const payloadOrPromise = indexRef.value?.getSharePayload?.()
  if (!payloadOrPromise) {
    return { ...DEFAULT_SHARE_PAYLOAD }
  }
  return {
    ...DEFAULT_SHARE_PAYLOAD,
    promise: Promise.resolve(payloadOrPromise).catch(() => ({ ...DEFAULT_SHARE_PAYLOAD })),
  }
})

function onOnboarded(): void {
  getPlatform().storage.set(STORAGE_KEYS.ONBOARDED, 'true')
  showOnboarding.value = false
  onboarded.value = true
  pageReady.value = true
}

onMounted(() => {
  try {
    const windowInfo = uni.getWindowInfo()
    const menuBtn = uni.getMenuButtonBoundingClientRect()
    capsuleTop.value = menuBtn.top
    capsuleRightRpx.value = calcCapsuleRightRpx(windowInfo.windowWidth, menuBtn)
    safeAreaBottom.value = windowInfo.safeAreaInsets?.bottom || 0
    tabbarHeight.value = calcTabbarHeight(windowInfo.windowWidth, safeAreaBottom.value)
    const widths = tabWidths(windowInfo.windowWidth, tabs.length)
    normalWidth.value = widths.normalWidth
    activeWidth.value = widths.activeWidth
  } catch {
    safeAreaBottom.value = 0
    tabbarHeight.value = 120
    capsuleRightRpx.value = 24
    const widths = tabWidths(375, tabs.length)
    normalWidth.value = widths.normalWidth
    activeWidth.value = widths.activeWidth
  }

  if (onboarded.value) {
    pageReady.value = true
  } else {
    showOnboarding.value = true
  }
})
</script>

<style scoped>
.main-container {
  display: flex;
  flex-direction: column;
  height: 100vh;
  overflow: hidden;
  background: transparent;
}

.tab-content {
  flex: 1;
  overflow: hidden;
  box-sizing: border-box;
}

.tab-pane {
  height: 100%;
  overflow-y: auto;
}

.tab-pane-noscroll {
  overflow-y: hidden;
}

.offscreen-canvas {
  position: fixed;
  left: -9999px;
  top: -9999px;
  width: 1500px;
  height: 1500px;
  pointer-events: none;
}

/* ── Persistent TabBar ── */
.custom-tabbar {
  position: fixed;
  bottom: 0;
  left: 0;
  right: 0;
  background: #ffffff;
  border-top: 1rpx solid #f0ede8;
  z-index: 999;
}

.tabbar-inner {
  display: flex;
  align-items: center;
  padding: 16rpx 48rpx;
}

.tab-item {
  display: flex;
  align-items: center;
  justify-content: center;
  height: 76rpx;
  border-radius: 200rpx;
  background: transparent;
  transition: width 0.5s cubic-bezier(0.34, 1.56, 0.64, 1),
              background-color 0.35s ease;
}

.tab-item.tab-active {
  background-color: #f5f2ee;
}

.tab-icon {
  width: 36rpx;
  height: 36rpx;
  flex-shrink: 0;
  transition: transform 0.45s cubic-bezier(0.34, 1.56, 0.64, 1);
}

.tab-active .tab-icon {
  transform: scale(1.15);
}

.tab-label {
  margin-left: 12rpx;
  font-size: 20rpx;
  font-weight: 700;
  color: #5a4a3a;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  animation: labelIn 0.4s cubic-bezier(0.34, 1.56, 0.64, 1);
}

@keyframes labelIn {
  0% { opacity: 0; transform: translateX(-6rpx) scale(0.9); }
  100% { opacity: 1; transform: translateX(0) scale(1); }
}
</style>
