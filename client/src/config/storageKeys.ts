/** Centralized localStorage key management */

export const STORAGE_KEYS = {
  // Auth
  AUTH_TOKEN: 'binwak-auth-token',
  REFRESH_TOKEN: 'binwak-auth-refresh-token',

  // Preferences
  THEME: 'binwak-bingo-theme',
  POLAROID_SHOW_BADGE: 'binwak-polaroid-show-badge',

  // UI state
  ONBOARDED: 'binwak-onboarded',
  NICKNAME: 'binwak-nickname',
} as const
