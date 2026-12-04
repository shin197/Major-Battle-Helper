import { getTokenEffectiveGridRect } from "~utils/container-layout"
import { resolveEffectiveAutoDelete } from "~utils/extension-objects"
import type { BoardStructSchema, BoardTokenType } from "~utils/types"

import {
  collectEmptyAutoDeleteStructIds,
  normalizePartRefs,
  purgeDeletedStructsAndRefs,
  structs
} from "./api/structs"
import { tokens } from "./api/tokens"

const GRID_PX = 24
const BATCH_WINDOW_MS = 32
const AUTO_DROP_DEBOUNCE_MS = 180
const EMPTY_SWEEP_DEBOUNCE_MS = 320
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

interface AutoArrangeContainerEntry {
  structId: string
  fieldKey: string
  containerTokenIds: string[]
  allowedTypes?: Set<BoardTokenType>
}

interface QueuedContainerDrop {
  structId: string
  fieldKey: string
  tokenId: string
  tokenType: BoardTokenType
  prevX?: number
  prevY?: number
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

function isSnapVisible(snap: RawTokenSnapshot): boolean {
  return snap.active && snap.visible && !snap.invisible
}

function getSnapEffectiveBounds(snap: RawTokenSnapshot) {
  const defaultSize = snap.type === "roomCharacter" ? (snap.size > 0 ? snap.size : 4) : 2
  return getTokenEffectiveGridRect({
    type: snap.type,
    x: snap.x,
    y: snap.y,
    width: snap.width > 0 ? snap.width : defaultSize,
    height: snap.height > 0 ? snap.height : defaultSize,
    angle: snap.angle
  })
}

function isSnapInsideContainer(cand: RawTokenSnapshot, container: RawTokenSnapshot): boolean {
  const cBounds = getSnapEffectiveBounds(container)
  const b = getSnapEffectiveBounds(cand)
  if (b.width > cBounds.width * 1.08 || b.height > cBounds.height * 1.08) {
    return false
  }
  return (
    b.cx >= cBounds.left &&
    b.cx <= cBounds.right &&
    b.cy >= cBounds.top &&
    b.cy <= cBounds.bottom
  )
}

function buildSyncIndex(): {
  groupsById: Map<string, SyncStructGroup>
  tokenToStructId: Map<string, string>
  autoContainers: AutoArrangeContainerEntry[]
  allContainerTokenIds: Set<string>
  hasAutoDelete: boolean
} {
  const storeData = structs.loadStore()
  const schemaById = new Map<string, BoardStructSchema>()
  for (const sc of storeData.schemas || []) {
    schemaById.set(sc.id, sc)
  }

  const groupsById = new Map<string, SyncStructGroup>()
  const tokenToStructId = new Map<string, string>()
  const autoContainers: AutoArrangeContainerEntry[] = []
  const allContainerTokenIds = new Set<string>()
  let hasAutoDelete = false

  for (const st of storeData.structs || []) {
    const schema = schemaById.get(st.schemaId) || null
    if (resolveEffectiveAutoDelete(st, schema)) {
      hasAutoDelete = true
    }
    if (!schema) continue

    const tokenIdSet = new Set<string>()
    for (const field of schema.fields) {
      if ((field.targetType || "token") !== "token") continue
      const refs = normalizePartRefs(st.parts?.[field.key])
      const fieldTokenIds: string[] = []
      for (const r of refs) {
        if (r.tokenId) {
          fieldTokenIds.push(r.tokenId)
          if (field.isContainer) {
            allContainerTokenIds.add(r.tokenId)
          }
          if (st.syncMovement) {
            tokenIdSet.add(r.tokenId)
            if (!tokenToStructId.has(r.tokenId)) {
              tokenToStructId.set(r.tokenId, st.id)
            }
          }
        }
      }

      if (field.isContainer && fieldTokenIds.length > 0) {
        const autoOn =
          typeof st.autoArrangeOnDrop === "boolean"
            ? st.autoArrangeOnDrop
            : !!field.autoArrangeOnDrop
        if (autoOn) {
          const effectiveAllowed =
            st.allowedChildTypes !== undefined ? st.allowedChildTypes : field.allowedTypes
          autoContainers.push({
            structId: st.id,
            fieldKey: field.key,
            containerTokenIds: fieldTokenIds,
            allowedTypes: effectiveAllowed ? new Set(effectiveAllowed) : undefined
          })
        }
      }
    }

    if (st.syncMovement && tokenIdSet.size > 1) {
      groupsById.set(st.id, {
        structId: st.id,
        tokenIds: Array.from(tokenIdSet)
      })
    }
  }

  return { groupsById, tokenToStructId, autoContainers, allContainerTokenIds, hasAutoDelete }
}

function isRoomOwnerInState(state: any, roomId: string): boolean {
  const myUid = state?.app?.user?.uid || state?.app?.state?.uid || null
  const ownerUid = state?.entities?.rooms?.entities?.[roomId]?.owner || null
  return !!myUid && !!ownerUid && myUid === ownerUid
}

function startStructMovementWatcher(store: any) {
  let snapshotMap = new Map<string, RawTokenSnapshot>()
  let seeded = false
  let lastRoomId: string | null = null

  let lastRoomNotesRef: any = null
  let cachedGroupsById = new Map<string, SyncStructGroup>()
  let cachedTokenToStructId = new Map<string, string>()
  let cachedAutoContainers: AutoArrangeContainerEntry[] = []
  let cachedContainerTokenIds = new Set<string>()
  let cachedHasAutoDelete = false

  let lastRoomItemsRef: any = null
  let lastRoomCharactersRef: any = null
  let lastRoomDecksRef: any = null
  let lastRoomDicesRef: any = null
  let lastRoomMarkersRef: any = null

  const pendingExpectations = new Map<string, PendingMoveExpectation[]>()
  const queuedMoves = new Map<string, DetectedMove>()
  const queuedDrops = new Map<string, QueuedContainerDrop>()
  let flushTimer: ReturnType<typeof setTimeout> | null = null
  let dropTimer: ReturnType<typeof setTimeout> | null = null
  let emptySweepTimer: ReturnType<typeof setTimeout> | null = null
  let emptySweepRunning = false

  const refreshSyncIndexIfNeeded = (state: any) => {
    const notesRef = state?.entities?.roomNotes?.entities || null
    if (notesRef === lastRoomNotesRef) return
    lastRoomNotesRef = notesRef
    const idx = buildSyncIndex()
    cachedGroupsById = idx.groupsById
    cachedTokenToStructId = idx.tokenToStructId
    cachedAutoContainers = idx.autoContainers
    cachedContainerTokenIds = idx.allContainerTokenIds
    cachedHasAutoDelete = idx.hasAutoDelete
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

  const flushQueuedDrops = async () => {
    dropTimer = null
    if (queuedDrops.size === 0) return
    const items = Array.from(queuedDrops.values())
    queuedDrops.clear()

    const state = store.getState()
    const roomId = state?.app?.state?.roomId
    if (!roomId || !isRoomOwnerInState(state, roomId)) return

    const now = Date.now()
    for (const drop of items) {
      try {
        const res = await structs.placeInContainer(drop.structId, drop.fieldKey, drop.tokenId)
        if (res.placed) {
          pushPendingExpectation(drop.tokenId, res.x, res.y, now)
        } else if (
          res.overflowed &&
          typeof drop.prevX === "number" &&
          typeof drop.prevY === "number"
        ) {
          // reject 정책 초과 시 드롭 이전 좌표로 되돌림
          pushPendingExpectation(drop.tokenId, drop.prevX, drop.prevY, now)
          await tokens.patch(drop.tokenId, { x: drop.prevX, y: drop.prevY })
        }
      } catch (err) {
        console.warn("[MBH Structs] 컨테이너 자동 스냅 실패:", err)
      }
    }
  }

  const runEmptyStructSweep = async () => {
    emptySweepTimer = null
    if (emptySweepRunning) return

    const state = store.getState()
    const roomId = state?.app?.state?.roomId
    if (!roomId || !isRoomOwnerInState(state, roomId)) return

    emptySweepRunning = true
    try {
      const latestSnaps = extractAllTokenSnapshots(state, roomId)
      const aliveIds = new Set<string>(latestSnaps.keys())
      const storeData = structs.loadStore()
      const emptyIds = collectEmptyAutoDeleteStructIds(storeData, aliveIds)
      if (emptyIds.length === 0) return

      const { nextStore, deletedIds, tagCleanupOps } = purgeDeletedStructsAndRefs(
        storeData,
        emptyIds
      )
      if (deletedIds.length === 0) return

      await structs.saveStore(nextStore)
      if (tagCleanupOps.length > 0) {
        await structs.updateTokensTags(tagCleanupOps)
      }
      window.dispatchEvent(
        new CustomEvent("mbh:structs-auto-changed", {
          detail: { deletedIds }
        })
      )
      window.postMessage(
        {
          source: "MBH_MAIN_EVENT",
          type: "mbh:structs-auto-changed",
          deletedIds
        },
        "*"
      )
    } catch (err) {
      console.warn("[MBH Structs] 빈 오브젝트 자동 정리 실패:", err)
    } finally {
      emptySweepRunning = false
    }
  }

  const scheduleEmptySweep = () => {
    if (emptySweepTimer) clearTimeout(emptySweepTimer)
    emptySweepTimer = setTimeout(() => {
      void runEmptyStructSweep()
    }, EMPTY_SWEEP_DEBOUNCE_MS)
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
      queuedDrops.clear()
      if (flushTimer) {
        clearTimeout(flushTimer)
        flushTimer = null
      }
      if (dropTimer) {
        clearTimeout(dropTimer)
        dropTimer = null
      }
      if (emptySweepTimer) {
        clearTimeout(emptySweepTimer)
        emptySweepTimer = null
      }
      seeded = false
    }

    refreshSyncIndexIfNeeded(state)

    if (
      cachedGroupsById.size === 0 &&
      cachedAutoContainers.length === 0 &&
      !cachedHasAutoDelete
    ) {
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

    const isOwner = isRoomOwnerInState(state, roomId)

    // 1) 토큰 소멸 감지 -> 빈 autoDeleteWhenEmpty 오브젝트 정리 예약
    if (isOwner && cachedHasAutoDelete) {
      let anyDeleted = false
      for (const prevId of snapshotMap.keys()) {
        if (!currentSnaps.has(prevId)) {
          anyDeleted = true
          break
        }
      }
      if (anyDeleted) {
        scheduleEmptySweep()
      }
    }

    const now = Date.now()
    let addedMove = false
    let addedDrop = false

    for (const [id, cur] of currentSnaps.entries()) {
      const prev = snapshotMap.get(id)

      // 새로 생성된 토큰이거나 위치가 변한 토큰에 대해 스냅 트레이(autoArrangeOnDrop) 진입 감지
      const isNewlyCreated = !prev
      const posChanged =
        !!prev &&
        (Math.abs(cur.x - prev.x) >= POS_EPSILON || Math.abs(cur.y - prev.y) >= POS_EPSILON)

      if (!isNewlyCreated && !posChanged) continue

      // 우리가 패치한 연동 이동/스냅의 에코 반영이면 무시
      if (consumePendingMatch(id, cur.x, cur.y, now)) {
        continue
      }

      const sizeChanged =
        !!prev &&
        (prev.width !== cur.width || prev.height !== cur.height || prev.size !== cur.size)
      const angleChanged = !!prev && prev.angle !== cur.angle
      const visibilityChanged =
        !!prev &&
        (prev.active !== cur.active ||
          prev.visible !== cur.visible ||
          prev.invisible !== cur.invisible)

      if (sizeChanged || angleChanged || visibilityChanged || !isSnapVisible(cur)) {
        continue
      }

      // 2) 스냅 트레이(autoArrangeOnDrop) 드롭 감지 (방장 단독 실행)
      if (isOwner && cachedAutoContainers.length > 0 && !cachedContainerTokenIds.has(id)) {
        for (const entry of cachedAutoContainers) {
          if (entry.allowedTypes && !entry.allowedTypes.has(cur.type)) continue
          let matchedContainer = false
          for (const cid of entry.containerTokenIds) {
            if (cid === id) continue
            const cSnap = currentSnaps.get(cid)
            if (!cSnap || !isSnapVisible(cSnap)) continue
            const prevCSnap = snapshotMap.get(cid)
            const containerAlsoMoved =
              !!prevCSnap &&
              (Math.abs(cSnap.x - prevCSnap.x) >= POS_EPSILON ||
                Math.abs(cSnap.y - prevCSnap.y) >= POS_EPSILON)
            if (containerAlsoMoved) continue
            if (isSnapInsideContainer(cur, cSnap)) {
              // 기존에도 같은 컨테이너 밖에 있다가 새로 들어왔거나, 컨테이너 안에서 수동 이동한 경우 스냅 예약
              queuedDrops.set(id, {
                structId: entry.structId,
                fieldKey: entry.fieldKey,
                tokenId: id,
                tokenType: cur.type,
                prevX: prev?.x,
                prevY: prev?.y
              })
              addedDrop = true
              matchedContainer = true
              break
            }
          }
          if (matchedContainer) break
        }
      }

      // 3) 구조체 연동 이동 감지
      if (!prev || !cachedTokenToStructId.has(id)) continue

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

    if (addedDrop) {
      if (dropTimer) clearTimeout(dropTimer)
      dropTimer = setTimeout(() => {
        void flushQueuedDrops()
      }, AUTO_DROP_DEBOUNCE_MS)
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
