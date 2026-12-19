// ============================================
// Binwak — shared types (client + server)
// ============================================

import type { TEMPLATE_CATEGORIES } from './constants'

// ---------- Defaults ----------
export { DEFAULT_WORDS } from './constants'

// ---------- User ----------
export interface User {
  id: number
  openid: string
  nickname: string
  createdAt: string
  updatedAt: string
}

// ---------- Board ----------
export interface Board {
  id: number
  userId: number
  sourceTemplateId?: number | null
  title: string
  gridSize: number // 3 | 4 | 5 | 6
  theme: string // mono
  isActive: boolean
  isFavorite?: boolean
  publishedTemplateId?: number | null
  completedCount?: number
  totalCount?: number
  imageCount?: number
  createdAt: string
  updatedAt: string
}

export interface Cell {
  position: number // 0 ~ gridSize²-1
  title: string
  imageName: string // file path on server
  imageUrl?: string // accessible URL from current storage driver
  illustrationPath?: string // illustration path on OSS
  illustrationUrl?: string // illustration accessible URL
  completed: boolean
  completedAt?: string
  note?: string
  locationName?: string
}

export interface BoardDetail extends Board {
  cells: Cell[]
}

// ---------- Word bank ----------
export interface WordBankItem {
  id: number
  word: string
  sortOrder: number
}

// ---------- Illustration ----------
export interface Illustration {
  id: number
  word: string
  imagePath: string   // OSS key
  imageUrl?: string   // resolved URL
  createdAt: string
}

// ---------- API request/response ----------

// POST /api/auth/login
export interface LoginRequest {
  code: string
}

export interface LoginResponse {
  refreshToken: string
  token: string
  isNewUser: boolean
  nickname: string
}

// GET /api/auth/profile
export interface ProfileResponse {
  userId: number
  nickname: string
  imageStorage: 'local' | 'cloud'
}

// PUT /api/auth/profile
export interface UpdateProfileRequest {
  nickname?: string
  imageStorage?: 'local' | 'cloud'
}

// POST /api/boards
export interface CreateBoardRequest {
  title?: string
  gridSize?: number
  theme?: string
}

// PUT /api/boards/:id
export interface UpdateBoardRequest {
  title?: string
  gridSize?: number
  theme?: string
}

// PUT /api/boards/:id/cells
export interface UpdateCellsRequest {
  cells: {
    position: number
    title: string
    illustrationPath?: string
    completed?: boolean
    note?: string
    locationName?: string
    clearPhoto?: boolean
  }[]
}

// POST /api/wordbank/batch
export interface UpdateWordBankRequest {
  words: string[]
}

// POST /api/upload
export interface UploadResponse {
  fileName: string
  url: string
}

// POST /api/upload/illustration
export interface UploadIllustrationResponse {
  illustrationPath: string
  illustrationUrl: string
}

// Generic API response wrapper
export interface ApiResponse<T = unknown> {
  success: boolean
  data?: T
  error?: string
}

// ---------- Template plaza ----------
export type TemplateCategory = (typeof TEMPLATE_CATEGORIES)[number]
export type TemplateVisibility = 'unlisted' | 'public'

export interface Template {
  id: number
  userId: number
  title: string
  description?: string
  /** Grid edge length (3-6), total cells = gridSize² */
  gridSize: number
  cells: Array<{ position: number; title: string; imageUrl?: string; illustrationPath?: string }>
  category?: TemplateCategory
  visibility?: TemplateVisibility
  shareToken?: string
  isPinned: boolean
  favoriteCount: number
  isFavorite: boolean
  authorName: string
  useCount: number
  status: 'active' | 'hidden' | 'deleted'
  createdAt: string
  updatedAt: string
}

export interface TemplateListItem {
  id: number
  title: string
  description?: string
  gridSize: number
  category?: TemplateCategory
  visibility?: TemplateVisibility
  isPinned: boolean
  favoriteCount: number
  isFavorite: boolean
  authorName: string
  useCount: number
  previewCells: string[] // first few cell titles for preview
  createdAt: string
}

// POST /api/templates
export interface CreateTemplateRequest {
  title: string
  description?: string
  /** Grid edge length (3-6), cells array must have gridSize² elements */
  gridSize: number
  cells: Array<{ position: number; title: string; imageUrl?: string; illustrationPath?: string }>
  category?: TemplateCategory
  visibility?: TemplateVisibility
}

// PUT /api/templates/:id
export interface UpdateTemplateRequest {
  title?: string
  description?: string
  cells?: Array<{ position: number; title: string }>
  category?: TemplateCategory
}

// GET /api/templates
export interface TemplateListQuery {
  category?: TemplateCategory
  featured?: boolean
  keyword?: string
  sort?: 'popular' | 'newest'
  page?: number
  limit?: number
}

export interface TemplateListParams {
  category?: TemplateCategory
  favorite?: boolean
  keyword?: string
  sort?: 'recommend' | 'popular' | 'newest'
  page?: number
  limit?: number
}

export interface TemplateListResponse {
  templates: TemplateListItem[]
  total: number
  page: number
  limit: number
}

// GET /api/templates/publish-quota
export interface PublishQuotaResponse {
  dailyLimit: number
  dailyUsed: number
  dailyRemaining: number
  totalLimit: number
  totalUsed: number
}

// ---------- User feedback (via GitHub Issues) ----------
export type FeedbackType = 'bug' | 'feature'

export interface CreateFeedbackRequest {
  type: FeedbackType
  title: string
  content: string
  images?: string[]
}

export interface CreateFeedbackResponse {
  issueUrl: string
  issueNumber: number
}

export interface FeedbackIssueItem {
  number: number
  title: string
  url: string
  state: string
  createdAt: string
}
