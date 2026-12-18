<template>
  <view class="plaza-page">
    <!-- Header: title + tab + search (normal flex flow, pinned by layout order) -->
    <view
      class="plaza-header-stack"
      :style="{ paddingTop: props.capsuleTop + 'px' }"
    >
      <view class="plaza-header">
        <text class="plaza-title">模板广场</text>
        <text class="plaza-subtitle">发现有趣的 Bingo 挑战</text>
      </view>
      <!-- Top tabs: Discover / My favorites -->
      <view class="top-tabs">
        <view class="top-tab" :class="{ 'top-tab-active': topTab === 'discover' }" @tap="switchTopTab('discover')">
          <text>🧭 发现</text>
        </view>
        <view class="top-tab" :class="{ 'top-tab-active': topTab === 'favorites' }" @tap="switchTopTab('favorites')">
          <text>⭐ 我的收藏</text>
        </view>
      </view>
      <!-- Shared search box -->
      <view class="search-bar">
        <input
          class="search-input"
          type="text"
          placeholder="🔍 搜索模板..."
          :value="searchKeyword"
          @input="onSearchInput"
          @confirm="onSearchConfirm"
          confirm-type="search"
        />
        <view v-if="searchKeyword" class="search-clear" @tap="clearSearch">✕</view>
      </view>
    </view>

    <!-- Category tags: normal flow, horizontally scrollable -->
    <scroll-view
      class="category-tabs"
      scroll-x
      enable-flex
    >
      <view
        v-for="cat in categories"
        :key="cat.id ?? 'all'"
        class="category-tab"
        :class="{ 'category-active': currentCategory === cat.id }"
        @tap="selectCategory(cat.id)"
      >
        <text class="category-name">{{ cat.name }}</text>
      </view>
    </scroll-view>

    <!-- Sort bar: normal flow, discover tab only -->
    <view
      v-if="topTab === 'discover'"
      class="sort-bar"
      id="sort-bar"
    >
      <view class="sort-option" :class="{ 'sort-active': currentSort === 'recommend' }" @tap="currentSort = 'recommend'">综合</view>
      <view class="sort-option" :class="{ 'sort-active': currentSort === 'newest' }" @tap="currentSort = 'newest'">最新</view>
    </view>

    <!-- Content area: unified list for Discover & Favorites, fills remaining space and scrolls internally -->
    <scroll-view
      class="template-list"
      scroll-y
      :scroll-top="scrollTopVal"
      @scrolltolower="onReachBottom"
      @scroll="onScroll"
    >
      <!-- Loading skeleton -->
      <view v-if="isListLoading" class="skeleton-list">
        <view v-for="i in 3" :key="i" class="skeleton-card">
          <view class="skeleton-color-bar"></view>
          <view class="skeleton-title"></view>
          <view class="skeleton-tags">
            <view class="skeleton-tag" v-for="j in 5" :key="j"></view>
          </view>
          <view class="skeleton-footer"></view>
        </view>
      </view>
      <view v-else-if="displayedTemplates.length > 0" class="template-cards">
        <view v-for="tpl in displayedTemplates" :key="tpl.id" class="template-card" @tap="openTemplate(tpl.id)">
          <view class="card-color-bar" :style="{ background: getCategoryColor(tpl.category) }"></view>
          <view class="card-body">
            <view class="card-title-row">
              <text class="card-title">{{ tpl.title }}</text>
              <text v-if="tpl.isPinned" class="pin-badge">📌</text>
            </view>
            <text v-if="tpl.description" class="card-desc">{{ tpl.description }}</text>
            <view class="tag-cloud">
              <view
                v-for="(word, idx) in tpl.previewCells.slice(0, 8)"
                :key="idx"
                class="tag-pill"
                :style="{ background: tagColors[idx % tagColors.length] }"
              >
                <text class="tag-text">{{ word }}</text>
              </view>
              <view v-if="tpl.previewCells.length > 8" class="tag-more">
                <text class="tag-text">+{{ tpl.previewCells.length - 8 }}</text>
              </view>
            </view>
            <view class="card-footer">
              <view class="card-meta">
                <text class="meta-author">{{ tpl.authorName }}</text>
                <text class="meta-dot">·</text>
                <text class="meta-size">{{ tpl.gridSize }}×{{ tpl.gridSize }}</text>
              </view>
              <view class="card-stats">
                <view class="stat-item">
                  <text class="stat-icon">⭐</text>
                  <text class="stat-count">{{ tpl.favoriteCount || 0 }}</text>
                  <text class="stat-label">收藏</text>
                </view>
                <view class="stat-item">
                  <text class="stat-icon">👤</text>
                  <text class="stat-count">{{ tpl.useCount }}</text>
                  <text class="stat-label">使用</text>
                </view>
              </view>
            </view>
          </view>
        </view>
      </view>
      <view v-else-if="topTab === 'discover'" class="empty-state">
        <text class="empty-icon">📭</text>
        <text class="empty-text">{{ searchKeyword ? '没有找到匹配的模板' : '暂无模板' }}</text>
        <text class="empty-hint">{{ searchKeyword ? '试试其他关键词吧' : '快来发布第一个吧！' }}</text>
      </view>
      <view v-else class="empty-favorites">
        <text class="empty-fav-icon">⭐</text>
        <text class="empty-fav-text">{{ searchKeyword ? '没有找到匹配的收藏' : '还没有收藏的模板' }}</text>
        <text class="empty-fav-hint">{{ searchKeyword ? '试试其他关键词吧' : '浏览「发现」页面，点击模板后收藏' }}</text>
      </view>

      <view v-if="topTab === 'discover' && hasMore && displayedTemplates.length > 0" class="load-more">
        <text v-if="loadingMore">加载中...</text>
        <text v-else>上拉加载更多</text>
      </view>
      <view v-if="!isListLoading && displayedTemplates.length > 0 && (topTab === 'favorites' || !hasMore)" class="no-more">
        <text class="no-more-emoji">{{ topTab === 'favorites' ? '⭐' : '👟' }}</text>
        <text class="no-more-text">
          {{ topTab === 'favorites' ? '这就是你收藏的全部模板啦~' : '到底啦！关掉手机出去走走吧 🌤️' }}
        </text>
      </view>
      <view class="scroll-bottom-spacer"></view>
    </scroll-view>

    <!-- Template detail modal -->
    <view v-if="selectedTemplate" class="template-detail-overlay" @tap="closeDetail">
      <view class="template-detail-card" @tap.stop>
        <view class="detail-header">
          <text class="detail-title">{{ selectedTemplate.title }}</text>
          <view class="detail-close" @tap="closeDetail">✕</view>
        </view>

        <view v-if="selectedTemplate.description" class="detail-desc">
          {{ selectedTemplate.description }}
        </view>

        <!-- Full preview -->
        <view class="detail-preview" :class="`grid-${selectedTemplate.gridSize}`">
          <view
            v-for="(cell, idx) in selectedTemplate.cells"
            :key="idx"
            class="detail-cell"
          >
            <text>{{ cell.title || '·' }}</text>
          </view>
        </view>

        <view class="detail-meta">
          <text>{{ selectedTemplate.authorName }} · {{ selectedTemplate.gridSize }}×{{ selectedTemplate.gridSize }} 宫格</text>
          <text>{{ selectedTemplate.useCount }} 人已使用 · {{ selectedTemplate.favoriteCount }} 人收藏</text>
        </view>

        <view class="detail-actions">
          <button class="use-btn" @tap="onUseTemplate">使用</button>
          <text class="detail-fav-text" :class="{ 'detail-fav-active': selectedTemplate.isFavorite }" @tap="onToggleFavoriteDetail">
            {{ selectedTemplate.isFavorite ? '⭐ 已收藏' : '☆ 收藏' }}
          </text>
        </view>
      </view>
    </view>

    <!-- Back to top button -->
    <view v-if="showBackToTop" class="back-to-top" @tap="scrollToTop">
      <text class="back-to-top-icon">↑</text>
    </view>
  </view>
</template>

<script setup lang="ts">
import { ref, watch, computed, onMounted, onUnmounted } from 'vue'
import {
  ensureLoggedIn,
  getTemplate,
  listTemplates,
  toggleFavoriteTemplate,
  useTemplate,
} from '@/services/api'
import {
  MAX_TEMPLATE_LIST_LIMIT,
  TEMPLATE_CATEGORIES,
  TEMPLATE_CATEGORY_META,
} from '../../../../shared/constants'
import type {
  Template,
  TemplateCategory,
  TemplateListItem,
  TemplateListParams,
} from '../../../../shared/types'

const props = withDefaults(defineProps<{ capsuleTop?: number }>(), { capsuleTop: 0 })

// ── Top tabs ──
const topTab = ref<'discover' | 'favorites'>('discover')
const favTemplates = ref<TemplateListItem[]>([])
const favLoading = ref(false)
let discoverDirty = false

function switchTopTab(tab: 'discover' | 'favorites') {
  if (topTab.value === tab) return
  topTab.value = tab
  searchKeyword.value = ''
  if (tab === 'favorites') {
    void loadFavorites()
  } else if (discoverDirty) {
    discoverDirty = false
    void fetchTemplates(true)
  }
}

async function loadFavorites() {
  favLoading.value = true
  try {
    const res = await listTemplates({ favorite: true, limit: MAX_TEMPLATE_LIST_LIMIT })
    favTemplates.value = res.templates
  } catch (err) {
    console.error('加载收藏失败:', err)
  } finally {
    favLoading.value = false
  }
}

// ── Categories & colors ──
const CATEGORY_ICONS: Record<TemplateCategory, string> = {
  creative: '🧠',
  nicetry: '🎙️',
  other: '✨',
}

const categories: Array<{ id: TemplateCategory | null; name: string }> = [
  { id: null, name: '全部' },
  ...TEMPLATE_CATEGORIES.map((id) => ({
    id,
    name: `${CATEGORY_ICONS[id]} ${TEMPLATE_CATEGORY_META[id].label}`,
  })),
]

function isTemplateCategory(value: string | undefined): value is TemplateCategory {
  return value !== undefined && value in TEMPLATE_CATEGORY_META
}

function getCategoryColor(cat?: string): string {
  const key: TemplateCategory = isTemplateCategory(cat) ? cat : 'other'
  return TEMPLATE_CATEGORY_META[key].accent
}

// Random pastel color palette for tag cloud
const tagColors = [
  '#FEE2E2', '#DBEAFE', '#D1FAE5', '#FEF3C7',
  '#EDE9FE', '#FCE7F3', '#E0F2FE', '#F3E8FF',
]

// ── State ──
const currentCategory = ref<TemplateCategory | null>(null)
const currentSort = ref<'recommend' | 'newest'>('recommend')
const searchKeyword = ref('')
let searchTimer: ReturnType<typeof setTimeout> | null = null

const templates = ref<TemplateListItem[]>([])
const loading = ref(false)
const loadingMore = ref(false)
const hasMore = ref(true)
const page = ref(1)
const limit = 10

// Back to top
const showBackToTop = ref(false)
const scrollTopVal = ref(0)
let lastScrollTop = 0

// My favorites: local category & keyword filter
const filteredFavTemplates = computed(() => {
  let result = favTemplates.value
  if (currentCategory.value) {
    result = result.filter((t) => t.category === currentCategory.value)
  }
  const kw = searchKeyword.value.trim().toLowerCase()
  if (kw) {
    result = result.filter(
      (t) =>
        t.title.toLowerCase().includes(kw) ||
        (t.description || '').toLowerCase().includes(kw) ||
        t.previewCells.some((w) => w.toLowerCase().includes(kw)),
    )
  }
  return result
})

const displayedTemplates = computed(() =>
  topTab.value === 'discover' ? templates.value : filteredFavTemplates.value,
)

const isListLoading = computed(() =>
  topTab.value === 'discover' ? loading.value && templates.value.length === 0 : favLoading.value,
)

function onScroll(e: { detail?: { scrollTop?: number } }) {
  const top = e.detail?.scrollTop || 0
  showBackToTop.value = top > 600
  lastScrollTop = top
}

function scrollToTop() {
  // scroll-view needs value change to trigger scroll
  scrollTopVal.value = lastScrollTop
  setTimeout(() => { scrollTopVal.value = 0 }, 20)
}

const selectedTemplate = ref<Template | null>(null)

// ── Search ──
function extractInputValue(e: unknown): string {
  if (typeof e === 'object' && e !== null && 'detail' in e) {
    const detail = (e as { detail: unknown }).detail
    if (typeof detail === 'object' && detail !== null && 'value' in detail) {
      const value = (detail as { value: unknown }).value
      if (typeof value === 'string') return value
    }
  }
  return ''
}

function onSearchInput(e: unknown) {
  const val = extractInputValue(e)
  searchKeyword.value = val
  if (topTab.value !== 'discover') return
  if (searchTimer) clearTimeout(searchTimer)
  searchTimer = setTimeout(() => {
    void fetchTemplates(true)
  }, 500)
}

function onSearchConfirm() {
  if (searchTimer) clearTimeout(searchTimer)
  if (topTab.value === 'discover') {
    void fetchTemplates(true)
  }
}

function clearSearch() {
  searchKeyword.value = ''
  if (topTab.value === 'discover') {
    void fetchTemplates(true)
  }
}

// ── Fetch template list ──
async function fetchTemplates(reset = false) {
  if (reset) {
    page.value = 1
    hasMore.value = true
  }

  if (page.value === 1) {
    loading.value = true
  } else {
    loadingMore.value = true
  }

  try {
    const params: TemplateListParams = {
      sort: currentSort.value,
      page: page.value,
      limit,
    }

    if (currentCategory.value) {
      params.category = currentCategory.value
    }

    if (searchKeyword.value.trim()) {
      params.keyword = searchKeyword.value.trim()
    }

    const res = await listTemplates(params)

    if (reset) {
      templates.value = res.templates
    } else {
      templates.value.push(...res.templates)
    }

    const loadedCount = templates.value.length
    hasMore.value = res.templates.length > 0 && loadedCount < res.total
  } catch (err) {
    console.error('获取模板列表失败:', err)
    uni.showToast({ title: (err as Error).message || '加载失败', icon: 'none' })
  } finally {
    loading.value = false
    loadingMore.value = false
  }
}

function selectCategory(catId: TemplateCategory | null) {
  currentCategory.value = catId
}

function onReachBottom() {
  if (topTab.value !== 'discover') return
  loadMore()
}

function loadMore() {
  if (loadingMore.value || !hasMore.value) return
  page.value++
  void fetchTemplates()
}

// ── Template detail ──
async function openTemplate(id: number) {
  try {
    uni.showLoading({ title: '加载中...' })
    const tpl = await getTemplate(id)
    selectedTemplate.value = tpl
  } catch (err) {
    console.error('获取模板详情失败:', err)
    uni.showToast({ title: (err as Error).message || '加载失败', icon: 'none' })
  } finally {
    uni.hideLoading()
  }
}

function closeDetail() {
  selectedTemplate.value = null
}

async function onToggleFavoriteDetail() {
  if (!selectedTemplate.value) return
  const tpl = selectedTemplate.value
  const oldFavorite = tpl.isFavorite
  const oldCount = tpl.favoriteCount
  tpl.isFavorite = !tpl.isFavorite
  tpl.favoriteCount += tpl.isFavorite ? 1 : -1

  try {
    const res = await toggleFavoriteTemplate(tpl.id)
    tpl.isFavorite = res.isFavorite
    tpl.favoriteCount = res.favoriteCount
    // Sync back to list
    const listItem = templates.value.find((t) => t.id === tpl.id)
    if (listItem) {
      listItem.isFavorite = res.isFavorite
      listItem.favoriteCount = res.favoriteCount
    }
    if (!res.isFavorite) {
      favTemplates.value = favTemplates.value.filter((t) => t.id !== tpl.id)
    }
  } catch (err) {
    tpl.isFavorite = oldFavorite
    tpl.favoriteCount = oldCount
    uni.showToast({ title: (err as Error).message || '操作失败', icon: 'none' })
  }
}

async function onUseTemplate() {
  if (!selectedTemplate.value) return
  const templateId = selectedTemplate.value.id
  const templateTitle = selectedTemplate.value.title
  const templateWords = selectedTemplate.value.cells
    .map((c) => c.title)
    .filter((word): word is string => Boolean(word))

  // Prompt for board name
  const now = new Date()
  const defaultName = `${templateTitle} ${now.getMonth() + 1}/${now.getDate()}`
  const boardName = await new Promise<string | null>((resolve) => {
    uni.showModal({
      title: '命名 Bingo 卡',
      editable: true,
      placeholderText: '请输入卡片名称',
      content: defaultName,
      success: (res) => resolve(res.confirm ? (res.content?.trim() || defaultName) : null),
      fail: () => resolve(null),
    })
  })
  if (!boardName) return

  const loggedIn = await ensureLoggedIn()
  if (!loggedIn) {
    uni.showToast({ title: '请先登录', icon: 'none' })
    return
  }

  try {
    uni.showLoading({ title: '创建中...' })
    const created = await useTemplate(templateId, boardName)
    uni.hideLoading()

    closeDetail()
    uni.$emit('template-applied', {
      boardId: created.id,
      title: created.title,
      oldTitle: '',
      oldBoardId: null,
      templateWords,
    })

    setTimeout(() => { uni.$emit('switch-tab', 'index') }, 300)
  } catch (err) {
    uni.hideLoading()
    console.error('使用模板失败:', err)
    uni.showToast({ title: (err as Error).message || '创建失败', icon: 'none' })
  }
}

watch([currentCategory, currentSort], () => {
  if (topTab.value === 'discover') {
    void fetchTemplates(true)
  } else {
    discoverDirty = true
  }
})

onMounted(() => {
  void fetchTemplates(true)
})

onUnmounted(() => {
  if (searchTimer) clearTimeout(searchTimer)
})
</script>

<style scoped>
.plaza-page {
  height: 100%;
  background: #f5f5f5;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  box-sizing: border-box;
  width: 100%;
}

.plaza-header-stack {
  flex: 0 0 auto;
  background: #f5f5f5;
  border-bottom: 1rpx solid rgba(0, 0, 0, 0.06);
}

.plaza-header {
  padding: var(--header-top-gap, 20rpx) 32rpx 16rpx;
  background: transparent;
}

.plaza-title {
  font-size: 44rpx;
  font-weight: 800;
  color: #333;
  display: block;
}

.plaza-subtitle {
  font-size: 26rpx;
  color: #888;
  margin-top: 8rpx;
  display: block;
}

/* Top tabs: Discover / My favorites */
.top-tabs {
  display: flex;
  gap: 0;
  padding: 12rpx 32rpx 0;
  background: transparent;
}

.top-tab {
  flex: 1;
  text-align: center;
  padding: 18rpx 0;
  font-size: 28rpx;
  color: #888;
  border-bottom: 4rpx solid transparent;
  transition: all 0.2s;
}

.top-tab-active {
  color: #333;
  font-weight: 700;
  border-bottom-color: #333;
}

/* Empty favorites */
.empty-favorites {
  display: flex;
  flex-direction: column;
  align-items: center;
  padding: 120rpx 48rpx;
  text-align: center;
}

.empty-fav-icon {
  font-size: 80rpx;
  margin-bottom: 24rpx;
}

.empty-fav-text {
  font-size: 32rpx;
  color: #333;
  font-weight: 600;
  margin-bottom: 12rpx;
}

.empty-fav-hint {
  font-size: 26rpx;
  color: #999;
}

/* Search bar */
.search-bar {
  position: relative;
  padding: 12rpx 32rpx 12rpx;
  background: transparent;
}

.search-input {
  width: 100%;
  height: 72rpx;
  background: rgba(255, 255, 255, 0.8);
  border-radius: 36rpx;
  padding: 0 80rpx 0 32rpx;
  font-size: 28rpx;
  color: #333;
  box-sizing: border-box;
  box-shadow: 0 2rpx 8rpx rgba(0, 0, 0, 0.04);
}

.search-clear {
  position: absolute;
  right: 48rpx;
  top: 50%;
  transform: translateY(-50%);
  width: 48rpx;
  height: 48rpx;
  border-radius: 50%;
  background: #e5e5e5;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 24rpx;
  color: #666;
}

/* Category tabs */
.category-tabs {
  flex: 0 0 auto;
  white-space: nowrap;
  padding: 2rpx 24rpx;
  background: #f5f5f5;
}

.category-tab {
  display: inline-flex;
  align-items: center;
  padding: 8rpx 20rpx;
  margin-right: 16rpx;
  border-radius: 32rpx;
  background: rgba(255, 255, 255, 0.8);
  border: 2rpx solid transparent;
  transition: all 0.2s;
}

.category-tab.category-active {
  background: #333;
  color: #fff;
}

.category-name {
  font-size: 26rpx;
  font-weight: 500;
}

/* Sort bar */
.sort-bar {
  flex: 0 0 auto;
  display: flex;
  padding: 12rpx 32rpx;
  gap: 24rpx;
  background: #f5f5f5;
  border-bottom: 1rpx solid rgba(0, 0, 0, 0.06);
}

.sort-option {
  font-size: 26rpx;
  color: #888;
  padding: 8rpx 0;
  border-bottom: 3rpx solid transparent;
}

.sort-option.sort-active {
  color: #333;
  font-weight: 600;
  border-bottom-color: #333;
}

/* Template list — fills remaining flex space and scrolls internally */
.template-list {
  flex: 1 1 0;
  min-height: 0;
  height: 0;
  padding: 8rpx 24rpx 0;
  box-sizing: border-box;
  width: 100%;
}

.template-cards {
  display: flex;
  flex-direction: column;
  gap: 24rpx;
  box-sizing: border-box;
  width: 100%;
}

/* Template card — single column big card */
.template-card {
  background: #ffffff;
  border-radius: 24rpx;
  overflow: hidden;
  box-shadow: 0 4rpx 24rpx rgba(0, 0, 0, 0.06);
  box-sizing: border-box;
  width: 100%;
}

.card-color-bar {
  height: 8rpx;
  width: 100%;
}

.card-body {
  padding: 24rpx 28rpx;
}

.card-title-row {
  display: flex;
  align-items: center;
  gap: 12rpx;
}

.card-title {
  font-size: 34rpx;
  font-weight: 700;
  color: #222;
  flex: 1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.pin-badge {
  font-size: 28rpx;
  flex-shrink: 0;
}

.card-desc {
  font-size: 26rpx;
  color: #777;
  margin-top: 10rpx;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  line-height: 1.5;
}

/* Tag cloud */
.tag-cloud {
  display: flex;
  flex-wrap: wrap;
  gap: 12rpx;
  margin-top: 20rpx;
}

.tag-pill {
  padding: 8rpx 20rpx;
  border-radius: 20rpx;
  max-width: 180rpx;
}

.tag-text {
  font-size: 24rpx;
  color: #555;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  display: block;
}

.tag-more {
  padding: 8rpx 20rpx;
  border-radius: 20rpx;
  background: #f0f0f0;
}

/* Footer */
.card-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-top: 20rpx;
  padding-top: 16rpx;
  border-top: 1rpx solid #f5f5f5;
}

.card-meta {
  display: flex;
  align-items: center;
  gap: 8rpx;
  font-size: 24rpx;
  color: #999;
}

.meta-author {
  max-width: 180rpx;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.meta-dot {
  color: #ccc;
}

.card-stats {
  display: flex;
  align-items: center;
  gap: 24rpx;
}

.stat-use {
  display: flex;
  align-items: center;
  gap: 6rpx;
}

.stat-item {
  display: flex;
  align-items: center;
  gap: 4rpx;
}

.stat-icon {
  font-size: 22rpx;
}

.stat-count {
  font-size: 22rpx;
  color: #999;
}

.stat-label {
  font-size: 18rpx;
  color: #bbb;
}

.use-count {
  font-size: 24rpx;
  color: #999;
}

.use-icon {
  font-size: 24rpx;
}

/* Skeleton */
.skeleton-list {
  display: flex;
  flex-direction: column;
  gap: 24rpx;
}

.skeleton-card {
  background: rgba(255, 255, 255, 0.8);
  border-radius: 24rpx;
  overflow: hidden;
}

.skeleton-color-bar {
  height: 8rpx;
  background: linear-gradient(90deg, #f0f0f0 25%, #e8e8e8 50%, #f0f0f0 75%);
  background-size: 200% 100%;
  animation: shimmer 1.5s infinite;
}

.skeleton-title {
  height: 36rpx;
  margin: 24rpx 28rpx 0;
  width: 60%;
  border-radius: 8rpx;
  background: linear-gradient(90deg, #f0f0f0 25%, #e8e8e8 50%, #f0f0f0 75%);
  background-size: 200% 100%;
  animation: shimmer 1.5s infinite;
}

.skeleton-tags {
  display: flex;
  flex-wrap: wrap;
  gap: 12rpx;
  padding: 20rpx 28rpx 0;
}

.skeleton-tag {
  width: 120rpx;
  height: 40rpx;
  border-radius: 20rpx;
  background: linear-gradient(90deg, #f0f0f0 25%, #e8e8e8 50%, #f0f0f0 75%);
  background-size: 200% 100%;
  animation: shimmer 1.5s infinite;
}

.skeleton-footer {
  height: 28rpx;
  margin: 20rpx 28rpx 24rpx;
  width: 40%;
  border-radius: 8rpx;
  background: linear-gradient(90deg, #f0f0f0 25%, #e8e8e8 50%, #f0f0f0 75%);
  background-size: 200% 100%;
  animation: shimmer 1.5s infinite;
}

@keyframes shimmer {
  0% { background-position: 200% 0; }
  100% { background-position: -200% 0; }
}

/* Empty state */
.empty-state {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  padding: 80rpx 40rpx;
}

.empty-icon {
  font-size: 80rpx;
  margin-bottom: 20rpx;
}

.empty-text {
  font-size: 32rpx;
  color: #666;
  font-weight: 500;
}

.empty-hint {
  font-size: 26rpx;
  color: #999;
  margin-top: 8rpx;
}

/* Load more */
.load-more {
  text-align: center;
  padding: 32rpx;
  color: #999;
  font-size: 26rpx;
}

.no-more {
  display: flex;
  flex-direction: column;
  align-items: center;
  padding: 40rpx 32rpx 16rpx;
}

.no-more-emoji {
  font-size: 48rpx;
  margin-bottom: 12rpx;
}

.no-more-text {
  font-size: 24rpx;
  color: #bbb;
}

.scroll-bottom-spacer {
  height: 32rpx;
}

/* Template detail overlay */
.template-detail-overlay {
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
  padding: 40rpx;
}

.template-detail-card {
  background: #ffffff;
  border-radius: 24rpx;
  width: 100%;
  max-width: 640rpx;
  max-height: 90vh;
  overflow-y: auto;
  animation: slideUp 0.3s ease;
}

@keyframes slideUp {
  from {
    opacity: 0;
    transform: translateY(40rpx);
  }
  to {
    opacity: 1;
    transform: translateY(0);
  }
}

.detail-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 32rpx;
  border-bottom: 1rpx solid #eee;
}

.detail-title {
  font-size: 36rpx;
  font-weight: 700;
  color: #333;
}

.detail-close {
  width: 56rpx;
  height: 56rpx;
  border-radius: 50%;
  background: #f5f5f5;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 28rpx;
  color: #666;
}

.detail-desc {
  padding: 24rpx 32rpx 0;
  font-size: 28rpx;
  color: #666;
  line-height: 1.6;
}

.detail-preview {
  display: grid;
  gap: 8rpx;
  padding: 24rpx 32rpx;
}

.detail-preview.grid-3 {
  grid-template-columns: repeat(3, 1fr);
}

.detail-preview.grid-4 {
  grid-template-columns: repeat(4, 1fr);
}

.detail-preview.grid-5 {
  grid-template-columns: repeat(5, 1fr);
}

.detail-preview.grid-6 {
  grid-template-columns: repeat(6, 1fr);
}

.detail-preview.grid-7 {
  grid-template-columns: repeat(7, 1fr);
}

.detail-cell {
  aspect-ratio: 1;
  background: #f8f6f3;
  border-radius: 8rpx;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 22rpx;
  color: #333;
  text-align: center;
  padding: 8rpx;
  word-break: break-all;
}

.detail-meta {
  display: flex;
  flex-direction: column;
  gap: 8rpx;
  padding: 0 32rpx 24rpx;
  font-size: 26rpx;
  color: #888;
}

.detail-actions {
  padding: 24rpx 32rpx 32rpx;
  display: flex;
  align-items: center;
  gap: 24rpx;
}

.detail-fav-text {
  font-size: 28rpx;
  color: #999;
  flex-shrink: 0;
  line-height: 1;
}

.detail-fav-text.detail-fav-active {
  color: #b45309;
}

.use-btn {
  flex: 1;
  height: 72rpx;
  line-height: 72rpx;
  background: #333;
  color: #fff;
  font-size: 30rpx;
  font-weight: 600;
  border-radius: 36rpx;
  border: none;
  display: flex;
  align-items: center;
  justify-content: center;
}

.use-btn:active {
  opacity: 0.8;
}

/* Back to top */
.back-to-top {
  position: fixed;
  right: 32rpx;
  bottom: 180rpx;
  width: 72rpx;
  height: 72rpx;
  border-radius: 50%;
  background: rgba(255, 255, 255, 0.92);
  box-shadow: 0 4rpx 16rpx rgba(0, 0, 0, 0.12);
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 50;
  animation: fade-in 0.2s ease;
}
.back-to-top:active {
  transform: scale(0.9);
}
.back-to-top-icon {
  font-size: 28rpx;
  font-weight: 700;
  color: #555;
}
@keyframes fade-in {
  from { opacity: 0; transform: scale(0.8); }
  to { opacity: 1; transform: scale(1); }
}
</style>
