/**
 * Platform-agnostic Board & Cell CRUD API service.
 */

import type {
  Board,
  BoardDetail,
  Cell,
  CreateBoardRequest,
  UpdateBoardRequest,
  UpdateCellsRequest,
} from '../../../../shared/types'
import { requestJson } from './client'

export function listBoards(): Promise<Board[]> {
  return requestJson<Board[]>('/api/boards')
}

export function getBoard(boardId: number): Promise<BoardDetail> {
  return requestJson<BoardDetail>(`/api/boards/${boardId}`)
}

export function createBoard(req: CreateBoardRequest = {}): Promise<BoardDetail> {
  return requestJson<BoardDetail>('/api/boards', {
    method: 'POST',
    data: req,
  })
}

export function updateBoard(boardId: number, req: UpdateBoardRequest): Promise<Board> {
  return requestJson<Board>(`/api/boards/${boardId}`, {
    method: 'PUT',
    data: req,
  })
}

export function cloneBoard(boardId: number, title?: string): Promise<BoardDetail> {
  return requestJson<BoardDetail>(`/api/boards/${boardId}/clone`, {
    method: 'POST',
    data: title !== undefined ? { title } : {},
  })
}

export function toggleFavoriteBoard(boardId: number): Promise<{ isFavorite: boolean }> {
  return requestJson<{ isFavorite: boolean }>(`/api/boards/${boardId}/favorite`, {
    method: 'PATCH',
  })
}

export async function deleteBoard(boardId: number): Promise<void> {
  await requestJson<void>(`/api/boards/${boardId}`, {
    method: 'DELETE',
  })
}

export function updateBoardCells(
  boardId: number,
  cells: UpdateCellsRequest['cells'],
): Promise<Cell[]> {
  return requestJson<Cell[]>(`/api/boards/${boardId}/cells`, {
    method: 'PUT',
    data: { cells },
  })
}

export async function deleteCellPhoto(boardId: number, position: number): Promise<Cell[]> {
  const res = await requestJson<Cell[] | { cells: Cell[] }>(
    `/api/boards/${boardId}/cells/${position}/photo`,
    { method: 'DELETE' },
  )
  return Array.isArray(res) ? res : res.cells
}
