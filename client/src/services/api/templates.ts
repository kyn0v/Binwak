/**
 * Platform-agnostic Template snapshot & Plaza API service.
 */

import type {
  BoardDetail,
  CreateTemplateRequest,
  PublishQuotaResponse,
  Template,
  TemplateListItem,
  TemplateListParams,
  TemplateListResponse,
} from '../../../../shared/types'
import { requestJson } from './client'

function buildTemplateListQuery(params?: TemplateListParams): string {
  if (!params) {
    return ''
  }
  const parts: string[] = []
  if (params.category) {
    parts.push(`category=${encodeURIComponent(params.category)}`)
  }
  if (params.favorite) {
    parts.push('favorite=true')
  }
  if (params.keyword) {
    parts.push(`keyword=${encodeURIComponent(params.keyword)}`)
  }
  if (params.sort) {
    parts.push(`sort=${encodeURIComponent(params.sort)}`)
  }
  if (params.page !== undefined) {
    parts.push(`page=${encodeURIComponent(String(params.page))}`)
  }
  if (params.limit !== undefined) {
    parts.push(`limit=${encodeURIComponent(String(params.limit))}`)
  }
  return parts.length > 0 ? `?${parts.join('&')}` : ''
}

export function createTemplateSnapshot(req: CreateTemplateRequest): Promise<Template> {
  return requestJson<Template>('/api/templates', {
    method: 'POST',
    data: req,
  })
}

export function getTemplate(templateId: number, shareToken?: string): Promise<Template> {
  const qs = shareToken ? `?token=${encodeURIComponent(shareToken)}` : ''
  return requestJson<Template>(`/api/templates/${templateId}${qs}`)
}

export function useTemplate(
  templateId: number,
  title?: string,
  shareToken?: string,
): Promise<BoardDetail> {
  const payload: Record<string, string> = {}
  if (title !== undefined) payload.title = title
  if (shareToken) payload.token = shareToken
  return requestJson<BoardDetail>(`/api/templates/${templateId}/use`, {
    method: 'POST',
    data: Object.keys(payload).length > 0 ? payload : undefined,
  })
}

export function listTemplates(params?: TemplateListParams): Promise<TemplateListResponse> {
  const qs = buildTemplateListQuery(params)
  return requestJson<TemplateListResponse>(`/api/templates${qs}`)
}

export function listMyTemplates(): Promise<{ templates: TemplateListItem[]; total: number }> {
  return requestJson<{ templates: TemplateListItem[]; total: number }>('/api/templates/mine')
}

export async function toggleFavoriteTemplate(
  templateId: number,
): Promise<{ isFavorite: boolean; favoriteCount: number }> {
  const res = await requestJson<{
    isFavorite?: boolean
    favorite?: boolean
    favoriteCount: number
  }>(`/api/templates/${templateId}/favorite`, {
    method: 'POST',
  })

  return {
    isFavorite: res.isFavorite ?? res.favorite ?? false,
    favoriteCount: res.favoriteCount,
  }
}

export async function deleteTemplate(templateId: number): Promise<void> {
  await requestJson<void>(`/api/templates/${templateId}`, {
    method: 'DELETE',
  })
}

export function getPublishQuota(): Promise<PublishQuotaResponse> {
  return requestJson<PublishQuotaResponse>('/api/templates/publish-quota')
}
