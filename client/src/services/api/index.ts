export {
  ApiError,
  clearSession,
  getAccessToken,
  getApiBaseUrl,
  getAuthEpoch,
  getPrincipal,
  getRefreshToken,
  getServiceId,
  onAuthChange,
  refreshAccessToken,
  requestJson,
  resetApiClientState,
  resolveApiUrl,
  setPrincipal,
  setSessionTokens,
  uploadMedia,
  type ApiErrorOptions,
  type RequestJsonOptions,
  type SessionPrincipal,
  type SetSessionTokensOptions,
  type UploadMediaOptions,
} from './client'

export {
  ensureLoggedIn,
  getProfile,
  loginWithPlatform,
  logout,
  updateProfile,
  type LoginResult,
} from './auth'

export {
  cloneBoard,
  createBoard,
  deleteBoard,
  deleteCellPhoto,
  getBoard,
  listBoards,
  toggleFavoriteBoard,
  updateBoard,
  updateBoardCells,
} from './boards'

export {
  uploadCellIllustration,
  uploadCellPhoto,
} from './uploads'

export {
  createTemplateSnapshot,
  deleteTemplate,
  getPublishQuota,
  getTemplate,
  listMyTemplates,
  listTemplates,
  toggleFavoriteTemplate,
  useTemplate,
} from './templates'

export {
  checkContent,
  createFeedback,
  listMyFeedback,
} from './feedback'
