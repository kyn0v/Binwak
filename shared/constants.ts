// ============================================
// Binwak — shared constants & pure helpers (platform-agnostic)
// ============================================

// ---------- Grid ----------
export const MIN_GRID_SIZE = 3
export const MAX_GRID_SIZE = 6
export const DEFAULT_GRID_SIZE = 5
export const GRID_SIZE_OPTIONS = [3, 4, 5, 6] as const

export type GridSizeOption = (typeof GRID_SIZE_OPTIONS)[number]

// ---------- Limits ----------
export const TITLE_MAX_LEN = 30
export const CELL_TITLE_MAX_LEN = 50
export const NOTE_MAX_LEN = 200
export const LOCATION_MAX_LEN = 60
export const DESCRIPTION_MAX_LEN = 200
export const MAX_BOARDS_PER_USER = 50
export const MAX_FEEDBACK_IMAGES = 3
export const MAX_TEMPLATE_LIST_LIMIT = 50

// ---------- Template categories ----------
export const TEMPLATE_CATEGORIES = ['creative', 'nicetry', 'other'] as const

export interface TemplateCategoryMeta {
  readonly label: string
  readonly accent: string
}

export const TEMPLATE_CATEGORY_META = {
  creative: { label: '脑洞大开', accent: '#F5A623' },
  nicetry: { label: 'Nice Try', accent: '#E85D75' },
  other: { label: '其他', accent: '#6B7280' },
} as const satisfies Record<(typeof TEMPLATE_CATEGORIES)[number], TemplateCategoryMeta>

// ---------- Preset word packs ----------
export const DEFAULT_WORDS: string[] = [
  '好运来',
  '路边野餐',
  '追风筝的人',
  '热气腾腾',
  '涂鸦',
  '倒影',
  '湿漉漉',
  '对称美',
  '以旧换新',
  '悄悄话',
  '单车骑行',
  '野花',
  'Hello World',
  '豆腐料理',
  '手工艺品',
  '日落',
  '看展',
  '水落石出',
  '老电影',
  '鸭听雷',
  '转角遇到',
  '老字号',
  '吃苦',
  '半价优惠',
  '大丈夫',
]

export const NICETRY_WORDS: readonly string[] = [
  '瀑布',
  '搭档',
  '作画',
  '口罩+帽子+眼镜+耳机',
  '古代人',
  '谐音梗',
  '厉害折扣',
  '花束',
  '跑者',
  '落单耳机',
  '摆拍',
  '野猫对视',
  '球体',
  '一饮而尽',
  '好快的车',
  '电量告急',
  '排什么呢',
  '哼歌',
  '拍手',
  '基本一致',
  '燃起来了',
  '淋雨',
  '好招牌',
  '好高的老人',
  'Nice Try',
]

export interface PresetWordPack {
  readonly id: string
  readonly name: string
  readonly description: string
  readonly words: readonly string[]
}

export const PRESET_PACKS: readonly PresetWordPack[] = [
  {
    id: 'nicetry',
    name: 'Nice Try 经典',
    description: '播客经典城市漫步词卡',
    words: NICETRY_WORDS,
  },
  {
    id: 'citywalk',
    name: '城市漫步灵感',
    description: '日常扫街观察词池',
    words: DEFAULT_WORDS,
  },
]

// ---------- Pure helpers ----------
export function countBingoLines(completed: readonly boolean[], gridSize: number): number {
  if (!Number.isInteger(gridSize) || gridSize < MIN_GRID_SIZE || gridSize > MAX_GRID_SIZE) {
    return 0
  }
  const total = gridSize * gridSize
  if (completed.length < total) {
    return 0
  }

  let count = 0

  for (let row = 0; row < gridSize; row += 1) {
    let complete = true
    const rowStart = row * gridSize
    for (let col = 0; col < gridSize; col += 1) {
      if (!completed[rowStart + col]) {
        complete = false
        break
      }
    }
    if (complete) count += 1
  }

  for (let col = 0; col < gridSize; col += 1) {
    let complete = true
    for (let row = 0; row < gridSize; row += 1) {
      if (!completed[row * gridSize + col]) {
        complete = false
        break
      }
    }
    if (complete) count += 1
  }

  let mainDiag = true
  for (let i = 0; i < gridSize; i += 1) {
    if (!completed[i * gridSize + i]) {
      mainDiag = false
      break
    }
  }
  if (mainDiag) count += 1

  let antiDiag = true
  for (let i = 0; i < gridSize; i += 1) {
    if (!completed[i * gridSize + (gridSize - 1 - i)]) {
      antiDiag = false
      break
    }
  }
  if (antiDiag) count += 1

  return count
}
