/**
 * Shared helpers for uni-automator E2E tests.
 *
 * `program` and `uni` are injected as globals by the uni-automator jest
 * environment (@dcloudio/uni-automator/dist/environment.js).
 */

// uni-automator globals (declared for TS; provided at runtime by the env).
declare const program: any
// `wx` is available inside program.evaluate() (runs in the mp runtime).
declare const wx: any

import { ENABLE_PLAZA } from '../../src/config/features'
import type { TemplateListItem } from '../../../shared/types'

const ONBOARDED_KEY = 'binwak-onboarded'

export const FIXTURE_BOARD_TITLE = '测试卡片'
export const FIXTURE_GRID_SIZE = 4

export interface TabIndexMap {
  readonly index: number
  readonly plaza?: number
  readonly profile: number
}

/**
 * Bottom tab bar indices synchronized with `ENABLE_PLAZA` in `src/config/features.ts`.
 *
 * V2 default (`ENABLE_PLAZA = false`): 2 tabs (`index: 0`, `profile: 1`).
 * Plaza enabled (`ENABLE_PLAZA = true`): 3 tabs (`index: 0`, `plaza: 1`, `profile: 2`).
 */
export const TAB_INDEX: TabIndexMap = ENABLE_PLAZA
  ? { index: 0, plaza: 1, profile: 2 }
  : { index: 0, profile: 1 }

/**
 * Deterministic V2 local cache data for visual-regression and interaction runs.
 *
 * Visual snapshots must be reproducible, but the live app pulls dynamic data
 * (remote board contents, nickname, auth state). We clear auth/outbox keys and
 * seed a fixed `AccountReadCache` under `binwak-v2-cache/guest` so `appStore`
 * hydrates the exact same board and cells on every run when offline.
 */
export async function seedFixtures(): Promise<void> {
  const result = await program.evaluate((boardTitle: string, gridSize: number) => {
    const nowIso = '2026-06-01T00:00:00.000Z'
    const titles = [
      '瀑布', '搭档', '作画', '口罩',
      '古代人', '谐音梗', '厉害折扣', '花束',
      '跑者', '落单耳机', '摆拍', '野猫对视',
      'Nice Try', '球体', '一饮而尽', '好快的车',
    ]
    const cells = titles.map((title, position) => ({
      position,
      title,
      illustrationPath: '',
      imageName: '',
      completed: position % 3 === 0,
      note: '',
      locationName: '',
      // Mock a photo in the first cell so the board exercises the image-cell
      // render path. /static/logo.png is bundled, so it renders offline and
      // produces reproducible pixels (unlike a remote upload URL).
      ...(position === 0 ? { imageUrl: '/static/logo.png' } : {}),
    }))
    const readCache = {
      version: 2,
      activeBoardId: 1,
      boards: {
        '1': {
          id: 1,
          sourceTemplateId: null,
          title: boardTitle,
          gridSize,
          theme: 'mono',
          isFavorite: false,
          createdAt: nowIso,
          updatedAt: nowIso,
          cells,
        },
      },
      updatedAt: nowIso,
    }
    wx.removeStorageSync('binwak-auth-token')
    wx.removeStorageSync('binwak-auth-refresh-token')
    wx.removeStorageSync('binwak-principal-v2')
    wx.removeStorageSync('binwak-v2-outbox/guest')
    wx.setStorageSync('binwak-onboarded', 'true')
    wx.setStorageSync('binwak-v2-cache/guest', readCache)
    wx.setStorageSync('binwak-nickname', '测试用户')
    wx.setStorageSync('binwak-bingo-theme', 'mono')
    wx.setStorageSync('binwak-polaroid-show-badge', true)
    const verify = wx.getStorageSync('binwak-v2-cache/guest')
    return {
      completedCount: verify?.boards?.['1']?.cells?.filter((c: any) => c.completed).length,
    }
  }, FIXTURE_BOARD_TITLE, FIXTURE_GRID_SIZE)
  if (!result || result.completedCount !== 6) {
    throw new Error(`seedFixtures verification failed: ${JSON.stringify(result)}`)
  }
}

/**
 * Mark onboarding complete and land on the main (tab shell) page.
 *
 * The main page shows a brand-new user the in-page onboarding overlay, so seed
 * the onboarding flag first, then reLaunch and wait for the shell to settle.
 * Returns the current page instance.
 */
export async function gotoMain(): Promise<any> {
  await program.evaluate((key: string) => {
    try { wx.setStorageSync(key, 'true') } catch (e) {}
  }, ONBOARDED_KEY)
  await program.reLaunch('/pages/index/index')
  // mp-weixin needs a generous settle window after reLaunch.
  const page = await program.currentPage()
  await page.waitFor(4000)
  return program.currentPage()
}

/**
 * Switch the bottom tab by tapping the real TabBar item.
 * Use `TAB_INDEX` (`index`, optional `plaza`, `profile`) instead of hardcoded indices.
 */
export async function switchTab(page: any, idx: number): Promise<void> {
  const items = await page.$$('.tab-item')
  if (!items[idx]) throw new Error(`tab-item[${idx}] not found (got ${items.length})`)
  await items[idx].tap()
  await page.waitFor(2500)
}

/**
 * Query inside a WeChat custom component boundary (e.g. `index-tab`, `profile-tab`,
 * `cell-checkin-modal`). On `mp-weixin`, `page.$('.cls')` does not pierce custom
 * component shadow trees, whereas on H5 the component tag does not exist in DOM,
 * so falling back to `root` keeps the same helper working on both targets.
 */
export async function getComponent(root: any, ...tags: string[]): Promise<any> {
  let scope = root
  for (const tag of tags) {
    const child = await scope.$(tag)
    if (child) scope = child
  }
  return scope
}

export async function queryIn(root: any, tags: string[], selector: string): Promise<any> {
  const scope = await getComponent(root, ...tags)
  return scope.$(selector)
}

export async function queryAllIn(root: any, tags: string[], selector: string): Promise<any[]> {
  const scope = await getComponent(root, ...tags)
  return scope.$$(selector)
}

/**
 * Seed a V2 board that is one cell short of a Bingo line, so completing cell 3
 * (last cell of the first row) via CellCheckinModal triggers BingoCelebration.
 *
 * Row 0 has positions 0, 1, 2 completed and position 3 incomplete (`bingoLines = 0`),
 * so completing cell 3 increments `bingoLines` from 0 → 1 and opens `.bingo-overlay`.
 */
export async function seedBingoReadyBoard(): Promise<void> {
  const result = await program.evaluate((boardTitle: string, gridSize: number) => {
    const nowIso = '2026-06-01T00:00:00.000Z'
    const titles = [
      '瀑布', '搭档', '作画', '口罩',
      '古代人', '谐音梗', '厉害折扣', '花束',
      '跑者', '落单耳机', '摆拍', '野猫对视',
      'Nice Try', '球体', '一饮而尽', '好快的车',
    ]
    const cells = titles.map((title, position) => ({
      position,
      title,
      illustrationPath: '',
      imageName: '',
      // First row all but the last cell completed → one tick away from a line.
      completed: position === 0 || position === 1 || position === 2,
      note: '',
      locationName: '',
    }))
    const readCache = {
      version: 2,
      activeBoardId: 1,
      boards: {
        '1': {
          id: 1,
          sourceTemplateId: null,
          title: boardTitle,
          gridSize,
          theme: 'mono',
          isFavorite: false,
          createdAt: nowIso,
          updatedAt: nowIso,
          cells,
        },
      },
      updatedAt: nowIso,
    }
    wx.removeStorageSync('binwak-auth-token')
    wx.removeStorageSync('binwak-auth-refresh-token')
    wx.removeStorageSync('binwak-principal-v2')
    wx.removeStorageSync('binwak-v2-outbox/guest')
    wx.setStorageSync('binwak-onboarded', 'true')
    wx.setStorageSync('binwak-v2-cache/guest', readCache)
    wx.setStorageSync('binwak-nickname', '测试用户')
    wx.setStorageSync('binwak-bingo-theme', 'mono')
    wx.setStorageSync('binwak-polaroid-show-badge', true)
    const verify = wx.getStorageSync('binwak-v2-cache/guest')
    return {
      completedCount: verify?.boards?.['1']?.cells?.filter((c: any) => c.completed).length,
      cell3Completed: verify?.boards?.['1']?.cells?.[3]?.completed,
    }
  }, FIXTURE_BOARD_TITLE, FIXTURE_GRID_SIZE)
  if (!result || result.completedCount !== 3 || result.cell3Completed !== false) {
    throw new Error(`seedBingoReadyBoard verification failed: ${JSON.stringify(result)}`)
  }
}

/**
 * Force uni.showActionSheet to resolve with a fixed tapIndex, so tests can drive
 * the cell-completion flow without interacting with the native ActionSheet.
 * tapIndex 1 on an incomplete cell = "✅ 仅标记完成". Call restoreActionSheet()
 * after.
 */
export async function mockActionSheet(tapIndex = 1): Promise<void> {
  await program.mockUniMethod('showActionSheet', { tapIndex })
}

export async function restoreActionSheet(): Promise<void> {
  await program.restoreUniMethod('showActionSheet')
}

/**
 * Deterministic plaza template list. Shape matches `TemplateListItem` so the
 * cards render exactly as they would from the live `/api/templates` response.
 */
export const PLAZA_TEMPLATES_FIXTURE: TemplateListItem[] = [
  {
    id: 101, title: 'Citywalk 经典挑战', description: '随手记录城市角落',
    gridSize: 5, category: 'nicetry', isPinned: false, favoriteCount: 1, isFavorite: false,
    authorName: 'Binwak', useCount: 2,
    previewCells: ['瀑布', '搭档', '作画', '口罩+帽子+眼镜', '古代人', '谐音梗', '厉害折扣', '花束', '彩蛋'],
    createdAt: '2026-06-01T00:00:00.000Z',
  },
  {
    id: 102, title: '脑洞大开 Bingo Vol.3', description: 'Binwak 初始挑战',
    gridSize: 5, category: 'creative', isPinned: true, favoriteCount: 1, isFavorite: false,
    authorName: 'Binwak', useCount: 0,
    previewCells: ['不可撤销', '维修中', '摇子', '冰可乐', '票', '洗脑循环', '无酒精', '香の物', '加更'],
    createdAt: '2026-05-20T00:00:00.000Z',
  },
  {
    id: 103, title: 'Nice Try Bingo II', description: 'Citywalk 经典挑战',
    gridSize: 5, category: 'nicetry', isPinned: false, favoriteCount: 0, isFavorite: false,
    authorName: 'Binwak', useCount: 2,
    previewCells: ['不可以', 'PIZZA', '穿衣服的狗', '抄近路', '可爱情侣', '红白黑组合', '二刀流', '招财猫', '惊喜'],
    createdAt: '2026-05-10T00:00:00.000Z',
  },
]

/**
 * Mock `/api/templates` so the plaza renders real cards instead of an empty
 * list in the offline test runtime. The plaza only issues `getTemplates`
 * requests while it is the active tab, so a static success result is safe here.
 * Mock AFTER landing on main (so app-start login behaves normally) and BEFORE
 * switching to the plaza tab (so its onMounted fetch hits the mock). Pair with
 * restorePlazaTemplates() in afterAll.
 */
export async function mockPlazaTemplates(): Promise<void> {
  await program.mockUniMethod('request', {
    statusCode: 200,
    header: {},
    data: {
      success: true,
      data: {
        templates: PLAZA_TEMPLATES_FIXTURE,
        total: PLAZA_TEMPLATES_FIXTURE.length,
        page: 1,
        limit: 10,
      },
    },
  })
}

export async function restorePlazaTemplates(): Promise<void> {
  await program.restoreUniMethod('request')
}

/**
 * Capture a full-screen screenshot as a Buffer for visual-regression matching.
 *
 * uni-automator's `program.screenshot()` returns a base64 PNG when no `path` is
 * given; we wrap it into a Buffer that jest-image-snapshot accepts.
 */
export async function screenshotBuffer(): Promise<Buffer> {
  const base64 = await program.screenshot()
  return Buffer.from(base64, 'base64')
}

/** Default jest-image-snapshot options: small tolerance to absorb antialiasing. */
export const imageSnapshotOptions = {
  // Per-pixel color tolerance, and an overall mismatch budget, to absorb
  // sub-pixel antialiasing differences across runs/machines.
  failureThreshold: 0.02,
  failureThresholdType: 'percent' as const,
  comparisonMethod: 'ssim' as const,
}
