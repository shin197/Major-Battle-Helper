import type { BoardStructSchema, BoardTokenType } from "~utils/types"

import { normalizePartRefs, structs } from "./api/structs"
import { tokens } from "./api/tokens"

const GRID_PX = 24
const BATCH_WINDOW_MS = 32
const PENDING_TTL_MS = 3000
const POS_EPSILON = 0.001

interface RawTokenSnapshot {
  id: string
  type: BoardTokenType
  x: number
  y: number
  width: number
  height: number
  size: number
  angle: number
  active: boolean
  visible: boolean
  invisible: boolean
}

interface PendingMoveExpectation {
  x: number
  y: number
  expiresAt: number
}

interface DetectedMove {
  id: string
  type: BoardTokenType
  dxPx: number
  dyPx: number
}

interface SyncStructGroup {
  structId: string
  tokenIds: string[]
}

function toFiniteNumber(val: unknown, fallback = 0): number {
  return typeof val === "number" && Number.isFinite(val) ? val : fallback
}

function toSnapshot(id: string, type: BoardTokenType, raw: any): RawTokenSnapshot {
  return {
    id,
    type,
    x: toFiniteNumber(raw.x, 0),
    y: toFiniteNumber(raw.y, 0),
    width: toFiniteNumber(raw.width, toFiniteNumber(raw.size, 0)),
    height: toFiniteNumber(raw.height, toFiniteNumber(raw.size, 0)),
    size: toFiniteNumber(raw.size, 0),
    angle: toFiniteNumber(raw.angle, 0),
    active: raw.active !== false,
    visible: raw.visible !== false,
    invisible: raw.invisible === true
  }
}

function extractAllTokenSnapshots(state: any, roomId: string): Map<string, RawTokenSnapshot> {
  const map = new Map<string, RawTokenSnapshot>()
  const entities = state?.entities
  if (!entities) return map

  const collectDict = (dict: Record<string, any> | undefined, type: BoardTokenType, keyAsId = false) => {
    if (!dict) return
    for (const [key, raw] of Object.entries<any>(dict)) {
      if (!raw) continue
      const id = keyAsId ? key : String(raw.id || raw._id || key || "")
      if (!id) continue
      map.set(id, toSnapshot(id, type, raw))
    }
  }

  collectDict(entities.roomItems?.entities, "roomItem")
  collectDict(entities.roomCharacters?.entities, "roomCharacter")
  collectDict(entities.roomDecks?.entities, "roomDeck")
  collectDict(entities.roomDices?.entities, "roomDice")
  collectDict(entities.rooms?.entities?.[roomId]?.markers, "roomMarker", true)

  return map
}

function buildSyncIndex(): {
  groupsById: Map<string, SyncStructGroup>
  tokenToStructId: Map<string, string>
} {
  const storeData = structs.loadStore()
  const schemaById = new Map<string, BoardStructSchema>()
  for (const sc of storeData.schemas || []) {
    schemaById.set(sc.id, sc)
  }

  const groupsById = new Map<string, SyncStructGroup>()
  const tokenToStructId = new Map<string, string>()

  for (const st of storeData.structs || []) {
    if (!st.syncMovement) continue
    const schema = schemaById.get(st.schemaId)
    if (!schema) continue

    const tokenIdSet = new Set<string>()
    for (const field of schema.fields) {
      if ((field.targetType || "token") !== "token") continue
      const refs = normalizePartRefs(st.parts?.[field.key])
      for (const r of refs) {
        if (r.tokenId) {
          tokenIdSet.add(r.tokenId)
          if (!tokenToStructId.has(r.tokenId)) {
            tokenToStructId.set(r.tokenId, st.id)
          }
        }
      }
    }

    if (tokenIdSet.size > 1) {
      groupsById.set(st.id, {
        structId: st.id,
        tokenIds: Array.from(tokenIdSet)
      })
    }
  }

  return { groupsById, tokenToStructId }
}

function startStructMovementWatcher(store: any) {
  let snapshotMap = new Map<string, RawTokenSnapshot>()
  let seeded = false
  let lastRoomId: string | null = null

  let lastRoomNotesRef: any = null
  let cachedGroupsById = new Map<string, SyncStructGroup>()
  let cachedTokenToStructId = new Map<string, string>()

  let lastRoomItemsRef: any = null
  let lastRoomCharactersRef: any = null
  let lastRoomDecksRef: any = null
  let lastRoomDicesRef: any = null
  let lastRoomMarkersRef: any = null

  const pendingExpectations = new Map<string, PendingMoveExpectation[]>()
  const queuedMoves = new Map<string, DetectedMove>()
  let flushTimer: ReturnType<typeof setTimeout> | null = null

  const refreshSyncIndexIfNeeded = (state: any) => {
    const notesRef = state?.entities?.roomNotes?.entities || null
    if (notesRef === lastRoomNotesRef) return
    lastRoomNotesRef = notesRef
    const idx = buildSyncIndex()
    cachedGroupsById = idx.groupsById
    cachedTokenToStructId = idx.tokenToStructId
  }

  const consumePendingMatch = (tokenId: string, x: number, y: number, now: number): boolean => {
    const list = pendingExpectations.get(tokenId)
    if (!list || list.length === 0) return false

    const activeList = list.filter((item) => item.expiresAt > now)
    const matchIdx = activeList.findIndex(
      (item) => Math.abs(item.x - x) < POS_EPSILON && Math.abs(item.y - y) < POS_EPSILON
    )

    if (matchIdx === -1) {
      if (activeList.length === 0) pendingExpectations.delete(tokenId)
      else pendingExpectations.set(tokenId, activeList)
      return false
    }

    // 일치한 기대 좌표와 그 이전 에코는 소비하고 이후 큐잉된 기대 좌표만 유지
    const remaining = activeList.slice(matchIdx + 1)
    if (remaining.length === 0) pendingExpectations.delete(tokenId)
    else pendingExpectations.set(tokenId, remaining)
    return true
  }

  const getPendingBase = (tokenId: string, now: number): { x: number; y: number } | null => {
    const list = pendingExpectations.get(tokenId)
    if (!list || list.length === 0) return null
    const activeList = list.filter((item) => item.expiresAt > now)
    if (activeList.length === 0) {
      pendingExpectations.delete(tokenId)
      return null
    }
    pendingExpectations.set(tokenId, activeList)
    const latest = activeList[activeList.length - 1]
    return { x: latest.x, y: latest.y }
  }

  const pushPendingExpectation = (tokenId: string, x: number, y: number, now: number) => {
    const existing = (pendingExpectations.get(tokenId) || []).filter((item) => item.expiresAt > now)
    existing.push({ x, y, expiresAt: now + PENDING_TTL_MS })
    pendingExpectations.set(tokenId, existing)
  }

  const flushQueuedMoves = async () => {
    flushTimer = null
    if (queuedMoves.size === 0) return

    const moves = Array.from(queuedMoves.values())
    queuedMoves.clear()

    const state = store.getState()
    const roomId = state?.app?.state?.roomId
    if (!roomId) return

    refreshSyncIndexIfNeeded(state)
    if (cachedGroupsById.size === 0) return

    const currentSnaps = extractAllTokenSnapshots(state, roomId)
    const now = Date.now()

    // 동일 배치에서 이동한 토큰을 구조체별로 묶어 중복/이중 이동 방지
    const movesByStruct = new Map<string, Map<string, DetectedMove>>()
    for (const mv of moves) {
      const structId = cachedTokenToStructId.get(mv.id)
      if (!structId) continue
      let structMoves = movesByStruct.get(structId)
      if (!structMoves) {
        structMoves = new Map<string, DetectedMove>()
        movesByStruct.set(structId, structMoves)
      }
      const existing = structMoves.get(mv.id)
      if (existing) {
        existing.dxPx += mv.dxPx
        existing.dyPx += mv.dyPx
      } else {
        structMoves.set(mv.id, { ...mv })
      }
    }

    const patchUpdates: Array<{ id: string; _type: string; data: Record<string, any> }> = []

    for (const [structId, structMoves] of movesByStruct.entries()) {
      const group = cachedGroupsById.get(structId)
      if (!group) continue

      const firstMove = structMoves.values().next().value as DetectedMove | undefined
      if (!firstMove) continue
      const { dxPx, dyPx } = firstMove

      for (const memberId of group.tokenIds) {
        if (structMoves.has(memberId)) continue

        const snap = currentSnaps.get(memberId)
        if (!snap || !snap.active || !snap.visible) continue

        const pendingBase = getPendingBase(memberId, now)
        const baseX = pendingBase ? pendingBase.x : snap.x
        const baseY = pendingBase ? pendingBase.y : snap.y

        const targetX =
          snap.type === "roomCharacter"
            ? Math.round(baseX + dxPx)
            : Math.round((baseX + dxPx / GRID_PX) * 1000) / 1000
        const targetY =
          snap.type === "roomCharacter"
            ? Math.round(baseY + dyPx)
            : Math.round((baseY + dyPx / GRID_PX) * 1000) / 1000

        if (Math.abs(targetX - snap.x) < POS_EPSILON && Math.abs(targetY - snap.y) < POS_EPSILON) {
          continue
        }

        pushPendingExpectation(memberId, targetX, targetY, now)
        patchUpdates.push({
          id: memberId,
          _type: snap.type,
          data: { x: targetX, y: targetY }
        })
      }
    }

    if (patchUpdates.length > 0) {
      try {
        await tokens.patchBulk(patchUpdates)
      } catch (err) {
        console.warn("[MBH Structs] 구조체 연동 이동 반영 실패:", err)
      }
    }
  }

  const onStoreChange = () => {
    const state = store.getState()
    const roomId = state?.app?.state?.roomId
    if (!roomId) return

    const roomItemsRef = state?.entities?.roomItems?.entities || null
    const roomCharactersRef = state?.entities?.roomCharacters?.entities || null
    const roomDecksRef = state?.entities?.roomDecks?.entities || null
    const roomDicesRef = state?.entities?.roomDices?.entities || null
    const roomMarkersRef = state?.entities?.rooms?.entities?.[roomId]?.markers || null
    const roomNotesRef = state?.entities?.roomNotes?.entities || null

    if (roomId !== lastRoomId) {
      lastRoomId = roomId
      lastRoomNotesRef = null
      pendingExpectations.clear()
      queuedMoves.clear()
      if (flushTimer) {
        clearTimeout(flushTimer)
        flushTimer = null
      }
      seeded = false
    }

    refreshSyncIndexIfNeeded(state)

    if (cachedGroupsById.size === 0) {
      seeded = false
      snapshotMap.clear()
      lastRoomItemsRef = roomItemsRef
      lastRoomCharactersRef = roomCharactersRef
      lastRoomDecksRef = roomDecksRef
      lastRoomDicesRef = roomDicesRef
      lastRoomMarkersRef = roomMarkersRef
      return
    }

    const tokensUnchanged =
      seeded &&
      roomItemsRef === lastRoomItemsRef &&
      roomCharactersRef === lastRoomCharactersRef &&
      roomDecksRef === lastRoomDecksRef &&
      roomDicesRef === lastRoomDicesRef &&
      roomMarkersRef === lastRoomMarkersRef

    if (tokensUnchanged && roomNotesRef === lastRoomNotesRef) {
      return
    }

    lastRoomItemsRef = roomItemsRef
    lastRoomCharactersRef = roomCharactersRef
    lastRoomDecksRef = roomDecksRef
    lastRoomDicesRef = roomDicesRef
    lastRoomMarkersRef = roomMarkersRef

    const currentSnaps = extractAllTokenSnapshots(state, roomId)
    if (!seeded) {
      snapshotMap = currentSnaps
      seeded = true
      return
    }

    const now = Date.now()
    let addedMove = false

    for (const [id, cur] of currentSnaps.entries()) {
      const prev = snapshotMap.get(id)
      if (!prev) continue

      const posChanged =
        Math.abs(cur.x - prev.x) >= POS_EPSILON || Math.abs(cur.y - prev.y) >= POS_EPSILON
      if (!posChanged) continue

      // 우리가 패치한 연동 이동의 에코 반영이면 무시
      if (consumePendingMatch(id, cur.x, cur.y, now)) {
        continue
      }

      // 회전, 크기 조정, 숨기기/나타내기 변경 시에는 연동 이동하지 않음
      const sizeChanged =
        prev.width !== cur.width || prev.height !== cur.height || prev.size !== cur.size
      const angleChanged = prev.angle !== cur.angle
      const visibilityChanged =
        prev.active !== cur.active ||
        prev.visible !== cur.visible ||
        prev.invisible !== cur.invisible

      if (sizeChanged || angleChanged || visibilityChanged || !cur.active || !cur.visible) {
        continue
      }

      if (!cachedTokenToStructId.has(id)) continue

      const dxPx = cur.type === "roomCharacter" ? cur.x - prev.x : (cur.x - prev.x) * GRID_PX
      const dyPx = cur.type === "roomCharacter" ? cur.y - prev.y : (cur.y - prev.y) * GRID_PX
      if (Math.abs(dxPx) < 0.5 && Math.abs(dyPx) < 0.5) continue

      pendingExpectations.delete(id)
      const prevQueued = queuedMoves.get(id)
      if (prevQueued) {
        prevQueued.dxPx += dxPx
        prevQueued.dyPx += dyPx
      } else {
        queuedMoves.set(id, { id, type: cur.type, dxPx, dyPx })
      }
      addedMove = true
    }

    snapshotMap = currentSnaps

    if (addedMove && !flushTimer) {
      flushTimer = setTimeout(() => {
        void flushQueuedMoves()
      }, BATCH_WINDOW_MS)
    }
  }

  onStoreChange()
  store.subscribe(onStoreChange)
}

export function initStructGroupMovement() {
  const wait = () => {
    if (window.__MY_REDUX?.getState && window.__MY_REDUX?.subscribe) {
      startStructMovementWatcher(window.__MY_REDUX)
    } else {
      setTimeout(wait, 100)
    }
  }
  wait()
}
