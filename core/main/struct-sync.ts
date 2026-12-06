import { getTokenEffectiveGridRect } from "~utils/container-layout"
import {
  doesTargetMatchOverlayFilter,
  isStickerCompletelyOverlappingTarget,
  parseClickActionFirstLine,
  resolveEffectiveAutoDelete,
  resolveFloatingTextExtConfig,
  resolveOverlayExtConfig,
  resolveStructKind
} from "~utils/extension-objects"
import type { BoardStructSchema, BoardTokenType } from "~utils/types"

import {
  createCoMoveDragGhostController,
  type CoMoveGhostController,
  type CoMoveGhostPlan,
  type CoMoveGhostTarget
} from "./co-drag-ghost"
import {
  collectEmptyAutoDeleteStructIds,
  collectSceneMarkerIds,
  normalizePartRefs,
  purgeDeletedStructsAndRefs,
  structs
} from "./api/structs"
import { tokens } from "./api/tokens"

const GRID_PX = 24
const BATCH_WINDOW_MS = 40
const AUTO_DROP_DEBOUNCE_MS = 180
const EMPTY_SWEEP_DEBOUNCE_MS = 320
const PENDING_TTL_MS = 15000
const DROP_SUPPRESS_TTL_MS = 1500
const POS_EPSILON = 0.001

interface RawTokenSnapshot {
  id: string
  type: BoardTokenType
  x: number
  y: number
  z: number
  width: number
  height: number
  size: number
  angle: number
  active: boolean
  visible: boolean
  invisible: boolean
  locked: boolean
  closed: boolean
  owner: string | null
  ownerName: string | null
  label: string
  memo?: string
  text?: string
  clickAction?: any
  clickActionJson: string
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

interface OverlaySyncEntry {
  structId: string
  stickerId: string
  stickerType: BoardTokenType
  targetId: string | null
  extConfig?: Record<string, any>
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

function serializeClickAction(val: any): string {
  if (val === undefined || val === null || val === "") return ""
  if (typeof val === "string" || typeof val === "number" || typeof val === "boolean") {
    return String(val)
  }
  try {
    return JSON.stringify(val)
  } catch {
    return ""
  }
}

function toSnapshot(id: string, type: BoardTokenType, raw: any): RawTokenSnapshot {
  const clickAction = raw.clickAction !== undefined ? raw.clickAction : null
  return {
    id,
    type,
    x: toFiniteNumber(raw.x, 0),
    y: toFiniteNumber(raw.y, 0),
    z: toFiniteNumber(raw.z, toFiniteNumber(raw.zIndex, 0)),
    width: toFiniteNumber(raw.width, toFiniteNumber(raw.size, 0)),
    height: toFiniteNumber(raw.height, toFiniteNumber(raw.size, 0)),
    size: toFiniteNumber(raw.size, 0),
    angle: toFiniteNumber(raw.angle, 0),
    active: raw.active !== false,
    visible: raw.visible !== false,
    invisible: raw.invisible === true,
    locked: raw.locked === true,
    closed: raw.closed === true,
    owner: raw.owner ?? null,
    ownerName: typeof raw.ownerName === "string" ? raw.ownerName : null,
    label: String(raw.name || raw.text || raw.memo || "").trim(),
    memo: typeof raw.memo === "string" ? raw.memo : undefined,
    text: typeof raw.text === "string" ? raw.text : undefined,
    clickAction,
    clickActionJson: serializeClickAction(clickAction)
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
  tokenToStructIds: Map<string, string[]>
  autoContainers: AutoArrangeContainerEntry[]
  allContainerTokenIds: Set<string>
  overlayByStickerId: Map<string, OverlaySyncEntry>
  overlaysByTargetId: Map<string, OverlaySyncEntry[]>
  allStickerTokenIds: Set<string>
  floatingTextEditableTokenIds: Set<string>
  hasAutoDelete: boolean
} {
  const storeData = structs.loadStore()
  const schemaById = new Map<string, BoardStructSchema>()
  for (const sc of storeData.schemas || []) {
    schemaById.set(sc.id, sc)
  }

  const groupsById = new Map<string, SyncStructGroup>()
  const tokenToStructIds = new Map<string, string[]>()
  const autoContainers: AutoArrangeContainerEntry[] = []
  const allContainerTokenIds = new Set<string>()
  const overlayByStickerId = new Map<string, OverlaySyncEntry>()
  const overlaysByTargetId = new Map<string, OverlaySyncEntry[]>()
  const allStickerTokenIds = new Set<string>()
  const floatingTextEditableTokenIds = new Set<string>()
  let hasAutoDelete = false

  for (const st of storeData.structs || []) {
    const schema = schemaById.get(st.schemaId) || null
    if (resolveEffectiveAutoDelete(st, schema)) {
      hasAutoDelete = true
    }
    if (!schema) continue

    const kind = resolveStructKind(st, schema)
    if (kind === "floating_text") {
      const cfg = resolveFloatingTextExtConfig(st.extConfig)
      if (cfg.editableByAnyone) {
        const panelRef = normalizePartRefs(st.parts?.panel)[0]
        if (panelRef?.tokenId) {
          floatingTextEditableTokenIds.add(panelRef.tokenId)
        }
      }
      continue
    }
    if (kind === "overlay") {
      const stickerRef = normalizePartRefs(st.parts?.sticker)[0]
      const targetRef = normalizePartRefs(st.parts?.target)[0]
      if (stickerRef?.tokenId) {
        const entry: OverlaySyncEntry = {
          structId: st.id,
          stickerId: stickerRef.tokenId,
          stickerType: stickerRef.tokenType || "roomItem",
          targetId: targetRef?.tokenId || null,
          extConfig: st.extConfig
        }
        allStickerTokenIds.add(stickerRef.tokenId)
        overlayByStickerId.set(stickerRef.tokenId, entry)
        if (entry.targetId) {
          const list = overlaysByTargetId.get(entry.targetId) || []
          list.push(entry)
          overlaysByTargetId.set(entry.targetId, list)
        }
      }
      continue
    }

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
            const arr = tokenToStructIds.get(r.tokenId) || []
            if (!arr.includes(st.id)) {
              arr.push(st.id)
              tokenToStructIds.set(r.tokenId, arr)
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

  return {
    groupsById,
    tokenToStructIds,
    autoContainers,
    allContainerTokenIds,
    overlayByStickerId,
    overlaysByTargetId,
    allStickerTokenIds,
    floatingTextEditableTokenIds,
    hasAutoDelete
  }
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
  let cachedTokenToStructIds = new Map<string, string[]>()
  let cachedAutoContainers: AutoArrangeContainerEntry[] = []
  let cachedContainerTokenIds = new Set<string>()
  let cachedOverlayByStickerId = new Map<string, OverlaySyncEntry>()
  let cachedOverlaysByTargetId = new Map<string, OverlaySyncEntry[]>()
  let cachedStickerTokenIds = new Set<string>()
  let cachedFloatingTextEditableIds = new Set<string>()
  let cachedHasAutoDelete = false

  let lastRoomItemsRef: any = null
  let lastRoomCharactersRef: any = null
  let lastRoomDecksRef: any = null
  let lastRoomDicesRef: any = null
  let lastRoomMarkersRef: any = null
  let lastRoomScenesRef: any = null

  const pendingExpectations = new Map<string, PendingMoveExpectation[]>()
  const dropSuppressedUntil = new Map<string, number>()
  const inFlightFloatingTextActions = new Map<string, { json: string; expiresAt: number }>()
  const queuedMoves = new Map<string, DetectedMove>()
  const queuedDrops = new Map<string, QueuedContainerDrop>()
  const queuedOverlayAttaches = new Map<string, string>() // overlayStructId -> targetTokenId
  let flushTimer: ReturnType<typeof setTimeout> | null = null
  let moveFlushRunning = false
  let dropTimer: ReturnType<typeof setTimeout> | null = null
  let dropFlushRunning = false
  let overlayAttachTimer: ReturnType<typeof setTimeout> | null = null
  let emptySweepTimer: ReturnType<typeof setTimeout> | null = null
  let emptySweepRunning = false
  let ghostController: CoMoveGhostController | null = null

  // 동일 브라우저에 같은 방을 여러 탭으로 열었을 때 단 하나의 활성 탭만 Firestore 쓰기를 수행하도록 Web Locks 리더 선출
  let heldLeaderRoomId: string | null = null
  let isTabLeader = true
  let releaseTabLeader: (() => void) | null = null
  let leaderReqSeq = 0

  const requestRoomLeaderLock = (roomId: string, steal: boolean) => {
    if (typeof navigator === "undefined" || !navigator.locks?.request) {
      isTabLeader = true
      return
    }
    const seq = ++leaderReqSeq
    if (releaseTabLeader) {
      releaseTabLeader()
      releaseTabLeader = null
    }
    if (!steal) {
      isTabLeader = false
    }
    navigator.locks
      .request(`mbh_struct_sync_${roomId}`, { steal }, () => {
        if (heldLeaderRoomId !== roomId || seq !== leaderReqSeq) {
          return Promise.resolve()
        }
        isTabLeader = true
        return new Promise<void>((resolve) => {
          releaseTabLeader = () => {
            if (seq === leaderReqSeq) {
              isTabLeader = false
            }
            resolve()
          }
        })
      })
      .then(() => {
        // 다른 포그라운드 탭이 락을 steal해 해제된 경우 백그라운드 대기열로 재진입
        if (heldLeaderRoomId === roomId && seq === leaderReqSeq) {
          isTabLeader = false
          requestRoomLeaderLock(roomId, false)
        }
      })
      .catch(() => {
        if (heldLeaderRoomId === roomId) isTabLeader = true
      })
  }

  const ensureRoomLeaderLock = (roomId: string) => {
    if (heldLeaderRoomId === roomId) return
    heldLeaderRoomId = roomId
    const isVisible = typeof document !== "undefined" && document.visibilityState === "visible"
    requestRoomLeaderLock(roomId, isVisible)
  }

  const promoteSelfIfVisible = () => {
    if (
      heldLeaderRoomId &&
      !isTabLeader &&
      typeof document !== "undefined" &&
      document.visibilityState === "visible"
    ) {
      requestRoomLeaderLock(heldLeaderRoomId, true)
    }
  }
  window.addEventListener("focus", promoteSelfIfVisible)
  document.addEventListener("visibilitychange", promoteSelfIfVisible)

  const canWriteInRoom = (state: any, roomId: string): boolean => {
    return isRoomOwnerInState(state, roomId) && isTabLeader
  }

  const refreshSyncIndexIfNeeded = (state: any): boolean => {
    const notesRef = state?.entities?.roomNotes?.entities || null
    if (notesRef === lastRoomNotesRef) return false
    lastRoomNotesRef = notesRef
    const idx = buildSyncIndex()
    cachedGroupsById = idx.groupsById
    cachedTokenToStructIds = idx.tokenToStructIds
    cachedAutoContainers = idx.autoContainers
    cachedContainerTokenIds = idx.allContainerTokenIds
    cachedOverlayByStickerId = idx.overlayByStickerId
    cachedOverlaysByTargetId = idx.overlaysByTargetId
    cachedStickerTokenIds = idx.allStickerTokenIds
    cachedFloatingTextEditableIds = idx.floatingTextEditableTokenIds
    cachedHasAutoDelete = idx.hasAutoDelete
    return true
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
    const existing = (pendingExpectations.get(tokenId) || [])
      .filter((item) => item.expiresAt > now)
      .slice(-12)
    existing.push({ x, y, expiresAt: now + PENDING_TTL_MS })
    pendingExpectations.set(tokenId, existing)
  }

  const collectCoMovePeers = (seedId: string): Set<string> => {
    const visited = new Set<string>([seedId])
    const queue = [seedId]
    while (queue.length > 0) {
      const curId = queue.shift()!
      // 1) 구조체 연동 이동 그룹 멤버
      for (const sid of cachedTokenToStructIds.get(curId) || []) {
        const grp = cachedGroupsById.get(sid)
        if (!grp) continue
        for (const mid of grp.tokenIds) {
          if (!visited.has(mid)) {
            visited.add(mid)
            queue.push(mid)
          }
        }
      }
      // 2) 스티커 -> 부착된 타겟
      const asSticker = cachedOverlayByStickerId.get(curId)
      if (asSticker?.targetId && !visited.has(asSticker.targetId)) {
        visited.add(asSticker.targetId)
        queue.push(asSticker.targetId)
      }
      // 3) 타겟 -> 부착된 모든 스티커들
      for (const attached of cachedOverlaysByTargetId.get(curId) || []) {
        if (!visited.has(attached.stickerId)) {
          visited.add(attached.stickerId)
          queue.push(attached.stickerId)
        }
      }
    }
    visited.delete(seedId)
    return visited
  }

  const flushQueuedMoves = async () => {
    flushTimer = null
    if (moveFlushRunning || queuedMoves.size === 0) return

    const state = store.getState()
    const roomId = state?.app?.state?.roomId
    if (!roomId || !canWriteInRoom(state, roomId)) {
      queuedMoves.clear()
      return
    }

    const moves = Array.from(queuedMoves.values())
    queuedMoves.clear()

    refreshSyncIndexIfNeeded(state)
    if (
      cachedGroupsById.size === 0 &&
      cachedOverlayByStickerId.size === 0 &&
      cachedOverlaysByTargetId.size === 0
    ) {
      return
    }

    moveFlushRunning = true
    try {
      const currentSnaps = extractAllTokenSnapshots(state, roomId)
      const now = Date.now()

      // 동일 배치에서 이동한 토큰 맵 (이미 사용자가 함께 이동시킨 토큰은 재이동 제외)
      const movedById = new Map<string, DetectedMove>()
      for (const mv of moves) {
        const existing = movedById.get(mv.id)
        if (existing) {
          existing.dxPx += mv.dxPx
          existing.dyPx += mv.dyPx
        } else {
          movedById.set(mv.id, { ...mv })
        }
      }

      const patchUpdates: Array<{ id: string; _type: string; data: Record<string, any> }> = []
      const scheduledMemberIds = new Set<string>(movedById.keys())

      for (const [seedId, mv] of movedById.entries()) {
        const peers = collectCoMovePeers(seedId)
        for (const memberId of peers) {
          if (scheduledMemberIds.has(memberId)) continue

          const snap = currentSnaps.get(memberId)
          if (!snap || !snap.active || !snap.visible) continue

          const pendingBase = getPendingBase(memberId, now)
          const baseX = pendingBase ? pendingBase.x : snap.x
          const baseY = pendingBase ? pendingBase.y : snap.y

          const targetX =
            snap.type === "roomCharacter"
              ? Math.round(baseX + mv.dxPx)
              : Math.round((baseX + mv.dxPx / GRID_PX) * 1000) / 1000
          const targetY =
            snap.type === "roomCharacter"
              ? Math.round(baseY + mv.dyPx)
              : Math.round((baseY + mv.dyPx / GRID_PX) * 1000) / 1000

          if (
            Math.abs(targetX - snap.x) < POS_EPSILON &&
            Math.abs(targetY - snap.y) < POS_EPSILON
          ) {
            continue
          }

          scheduledMemberIds.add(memberId)
          pushPendingExpectation(memberId, targetX, targetY, now)
          patchUpdates.push({
            id: memberId,
            _type: snap.type,
            data: { x: targetX, y: targetY }
          })
        }
      }

      if (patchUpdates.length > 0) {
        await tokens.patchBulk(patchUpdates)
      }
    } catch (err) {
      console.warn("[MBH Structs] 구조체/스티커 연동 이동 반영 실패:", err)
    } finally {
      moveFlushRunning = false
      if (queuedMoves.size > 0 && !flushTimer) {
        flushTimer = setTimeout(() => {
          void flushQueuedMoves()
        }, BATCH_WINDOW_MS)
      } else {
        ghostController?.notifyCoMoveFlushed()
      }
    }
  }

  const flushQueuedDrops = async () => {
    dropTimer = null
    if (dropFlushRunning || queuedDrops.size === 0) return

    const state = store.getState()
    const roomId = state?.app?.state?.roomId
    if (!roomId || !canWriteInRoom(state, roomId)) {
      queuedDrops.clear()
      return
    }

    const items = Array.from(queuedDrops.values())
    queuedDrops.clear()

    dropFlushRunning = true
    try {
      refreshSyncIndexIfNeeded(state)
      const currentSnaps = extractAllTokenSnapshots(state, roomId)
      const now = Date.now()
      const handledTokenIds = new Set<string>()
      const bulkSnapUpdates: Array<{ id: string; _type: string; data: Record<string, any> }> = []

      for (const drop of items) {
        if (handledTokenIds.has(drop.tokenId)) continue
        const leadSnap = currentSnaps.get(drop.tokenId)
        if (!leadSnap) continue

        try {
          const res = await structs.placeInContainer(
            drop.structId,
            drop.fieldKey,
            drop.tokenId,
            { dryRun: true }
          )

          let finalX: number | null = null
          let finalY: number | null = null
          if (res.placed) {
            finalX = res.x
            finalY = res.y
          } else if (
            res.overflowed &&
            typeof drop.prevX === "number" &&
            typeof drop.prevY === "number"
          ) {
            finalX = drop.prevX
            finalY = drop.prevY
          }

          if (finalX === null || finalY === null) continue

          const dxPx =
            leadSnap.type === "roomCharacter"
              ? finalX - leadSnap.x
              : (finalX - leadSnap.x) * GRID_PX
          const dyPx =
            leadSnap.type === "roomCharacter"
              ? finalY - leadSnap.y
              : (finalY - leadSnap.y) * GRID_PX

          const peers = collectCoMovePeers(drop.tokenId)
          handledTokenIds.add(drop.tokenId)
          dropSuppressedUntil.set(drop.tokenId, now + DROP_SUPPRESS_TTL_MS)
          for (const pid of peers) {
            handledTokenIds.add(pid)
            dropSuppressedUntil.set(pid, now + DROP_SUPPRESS_TTL_MS)
          }

          if (Math.abs(dxPx) < 0.5 && Math.abs(dyPx) < 0.5) {
            continue
          }

          // 기준 토큰과 연동 그룹/스티커 멤버들을 단일 강체(Rigid Body)로 함께 스냅하고 에코를 선행 등록
          pushPendingExpectation(drop.tokenId, finalX, finalY, now)
          bulkSnapUpdates.push({
            id: drop.tokenId,
            _type: leadSnap.type,
            data: { x: finalX, y: finalY }
          })

          for (const pid of peers) {
            const pSnap = currentSnaps.get(pid)
            if (!pSnap || !pSnap.active || !pSnap.visible) continue
            const pTargetX =
              pSnap.type === "roomCharacter"
                ? Math.round(pSnap.x + dxPx)
                : Math.round((pSnap.x + dxPx / GRID_PX) * 1000) / 1000
            const pTargetY =
              pSnap.type === "roomCharacter"
                ? Math.round(pSnap.y + dyPx)
                : Math.round((pSnap.y + dyPx / GRID_PX) * 1000) / 1000

            if (
              Math.abs(pTargetX - pSnap.x) < POS_EPSILON &&
              Math.abs(pTargetY - pSnap.y) < POS_EPSILON
            ) {
              continue
            }
            pushPendingExpectation(pid, pTargetX, pTargetY, now)
            bulkSnapUpdates.push({
              id: pid,
              _type: pSnap.type,
              data: { x: pTargetX, y: pTargetY }
            })
          }
        } catch (err) {
          console.warn("[MBH Structs] 컨테이너 자동 스냅 계산 실패:", err)
        }
      }

      if (bulkSnapUpdates.length > 0) {
        await tokens.patchBulk(bulkSnapUpdates)
      }
    } catch (err) {
      console.warn("[MBH Structs] 컨테이너 일괄 스냅 반영 실패:", err)
    } finally {
      dropFlushRunning = false
    }
  }

  const flushQueuedOverlayAttaches = async () => {
    overlayAttachTimer = null
    if (queuedOverlayAttaches.size === 0) return
    const items = Array.from(queuedOverlayAttaches.entries())
    queuedOverlayAttaches.clear()

    const state = store.getState()
    const roomId = state?.app?.state?.roomId
    if (!roomId || !canWriteInRoom(state, roomId)) return

    let anyAttached = false
    for (const [overlayStructId, targetTokenId] of items) {
      try {
        const res = await structs.attachOverlayToTarget(overlayStructId, targetTokenId)
        if (res.attached) anyAttached = true
      } catch (err) {
        console.warn("[MBH Overlay] 스티커 자동 부착 실패:", err)
      }
    }
    if (anyAttached) {
      window.dispatchEvent(new CustomEvent("mbh:structs-auto-changed", { detail: { attached: true } }))
      window.postMessage(
        { source: "MBH_MAIN_EVENT", type: "mbh:structs-auto-changed", attached: true },
        "*"
      )
    }
  }

  const runEmptyStructSweep = async () => {
    emptySweepTimer = null
    if (emptySweepRunning) return

    const state = store.getState()
    const roomId = state?.app?.state?.roomId
    if (!roomId || !canWriteInRoom(state, roomId)) return

    emptySweepRunning = true
    try {
      const latestSnaps = extractAllTokenSnapshots(state, roomId)
      const aliveIds = new Set<string>(latestSnaps.keys())
      const sceneMarkerIds = collectSceneMarkerIds(state)
      const storeData = structs.loadStore()
      const emptyIds = collectEmptyAutoDeleteStructIds(storeData, aliveIds, sceneMarkerIds)
      const { nextStore, deletedIds, tagCleanupOps } = purgeDeletedStructsAndRefs(
        storeData,
        emptyIds
      )

      // 타겟 토큰이 완전히 삭제된(현재 보드와 모든 장면 어디에도 없는) 스티커(overlay)의 타겟 참조 자동 해제
      let detachedOverlay = false
      const schemaById = new Map<string, BoardStructSchema>()
      for (const sc of nextStore.schemas || []) schemaById.set(sc.id, sc)
      const cleanedStructs = nextStore.structs.map((st) => {
        const sc = schemaById.get(st.schemaId) || null
        if (resolveStructKind(st, sc) !== "overlay") return st
        const targetRef = normalizePartRefs(st.parts?.target)[0]
        const targetStillExists =
          !!targetRef?.tokenId &&
          (aliveIds.has(targetRef.tokenId) ||
            ((targetRef.tokenType === "roomMarker" || !targetRef.tokenType) &&
              sceneMarkerIds.has(targetRef.tokenId)))
        if (targetRef?.tokenId && !targetStillExists) {
          detachedOverlay = true
          return {
            ...st,
            parts: { ...(st.parts || {}), target: null },
            updatedAt: Date.now()
          }
        }
        return st
      })

      if (deletedIds.length === 0 && !detachedOverlay) return

      const finalStore = detachedOverlay ? { ...nextStore, structs: cleanedStructs } : nextStore
      await structs.saveStore(finalStore)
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
    ensureRoomLeaderLock(roomId)

    const roomItemsRef = state?.entities?.roomItems?.entities || null
    const roomCharactersRef = state?.entities?.roomCharacters?.entities || null
    const roomDecksRef = state?.entities?.roomDecks?.entities || null
    const roomDicesRef = state?.entities?.roomDices?.entities || null
    const roomMarkersRef = state?.entities?.rooms?.entities?.[roomId]?.markers || null
    const roomScenesRef = state?.entities?.roomScenes?.entities || null

    if (roomId !== lastRoomId) {
      lastRoomId = roomId
      lastRoomNotesRef = null
      ghostController?.reset()
      pendingExpectations.clear()
      dropSuppressedUntil.clear()
      queuedMoves.clear()
      queuedDrops.clear()
      queuedOverlayAttaches.clear()
      if (flushTimer) {
        clearTimeout(flushTimer)
        flushTimer = null
      }
      if (dropTimer) {
        clearTimeout(dropTimer)
        dropTimer = null
      }
      if (overlayAttachTimer) {
        clearTimeout(overlayAttachTimer)
        overlayAttachTimer = null
      }
      if (emptySweepTimer) {
        clearTimeout(emptySweepTimer)
        emptySweepTimer = null
      }
      seeded = false
    }

    const notesChanged = refreshSyncIndexIfNeeded(state)

    if (
      cachedGroupsById.size === 0 &&
      cachedAutoContainers.length === 0 &&
      cachedOverlayByStickerId.size === 0 &&
      cachedOverlaysByTargetId.size === 0 &&
      cachedFloatingTextEditableIds.size === 0 &&
      !cachedHasAutoDelete
    ) {
      seeded = false
      snapshotMap.clear()
      lastRoomItemsRef = roomItemsRef
      lastRoomCharactersRef = roomCharactersRef
      lastRoomDecksRef = roomDecksRef
      lastRoomDicesRef = roomDicesRef
      lastRoomMarkersRef = roomMarkersRef
      lastRoomScenesRef = roomScenesRef
      return
    }

    const scenesChanged = seeded && roomScenesRef !== lastRoomScenesRef
    const tokensUnchanged =
      seeded &&
      roomItemsRef === lastRoomItemsRef &&
      roomCharactersRef === lastRoomCharactersRef &&
      roomDecksRef === lastRoomDecksRef &&
      roomDicesRef === lastRoomDicesRef &&
      roomMarkersRef === lastRoomMarkersRef

    if (tokensUnchanged && !notesChanged && !scenesChanged) {
      return
    }

    lastRoomItemsRef = roomItemsRef
    lastRoomCharactersRef = roomCharactersRef
    lastRoomDecksRef = roomDecksRef
    lastRoomDicesRef = roomDicesRef
    lastRoomMarkersRef = roomMarkersRef
    lastRoomScenesRef = roomScenesRef

    const flushEditableFloatingTexts = (snaps: Map<string, RawTokenSnapshot>, nowTs: number) => {
      if (cachedFloatingTextEditableIds.size === 0) return
      const patches: Array<{ id: string; _type: string; data: Record<string, any> }> = []
      const patchedTokenIds: string[] = []

      for (const tokenId of cachedFloatingTextEditableIds) {
        const snap = snaps.get(tokenId)
        if (!snap || snap.type !== "roomItem") {
          inFlightFloatingTextActions.delete(tokenId)
          continue
        }
        const ca = snap.clickAction
        const hasPendingMessage =
          !!ca &&
          typeof ca === "object" &&
          ca.type === "message" &&
          typeof ca.text === "string" &&
          ca.text.length > 0

        if (!hasPendingMessage) {
          inFlightFloatingTextActions.delete(tokenId)
          continue
        }

        const inflight = inFlightFloatingTextActions.get(tokenId)
        if (inflight && inflight.json === snap.clickActionJson && inflight.expiresAt > nowTs) {
          continue
        }

        inFlightFloatingTextActions.set(tokenId, {
          json: snap.clickActionJson,
          expiresAt: nowTs + 10000
        })

        const firstLine = parseClickActionFirstLine(ca.text)
        const nextOwnerName = firstLine.length > 0 ? firstLine : null
        const patchData: Record<string, any> = {
          owner: null,
          ownerName: nextOwnerName,
          clickAction: {
            ...ca,
            type: "message",
            text: ""
          }
        }
        if (snap.closed) {
          patchData.closed = false
        }

        patches.push({
          id: tokenId,
          _type: "roomItem",
          data: patchData
        })
        patchedTokenIds.push(tokenId)
      }

      if (patches.length > 0) {
        void tokens
          .patchBulk(patches)
          .then(() => {
            window.postMessage(
              {
                type: "MBH_MAIN_EVENT",
                event: "mbh:structs-auto-changed",
                reason: "floating_text_edited",
                tokenIds: patchedTokenIds
              },
              "*"
            )
          })
          .catch((err) => {
            for (const tid of patchedTokenIds) {
              inFlightFloatingTextActions.delete(tid)
            }
            console.warn("[MBH FloatingText] clickAction 텍스트 반영 실패:", err)
          })
      }
    }

    const currentSnaps = extractAllTokenSnapshots(state, roomId)
    if (!seeded) {
      snapshotMap = currentSnaps
      seeded = true
      if (canWriteInRoom(state, roomId)) {
        flushEditableFloatingTexts(currentSnaps, Date.now())
      }
      return
    }

    const canWrite = canWriteInRoom(state, roomId)
    if (!canWrite) {
      // 비방장 또는 보조 탭에서는 스냅샷만 최신으로 갱신하고 서버 쓰기는 일절 수행하지 않음
      snapshotMap = currentSnaps
      return
    }

    const now = Date.now()
    flushEditableFloatingTexts(currentSnaps, now)

    // 1) 토큰 소멸 또는 장면(roomScenes) 변경 감지 -> 빈 오브젝트 자동 정리 예약
    if (cachedHasAutoDelete) {
      let anyDeleted = scenesChanged
      if (!anyDeleted) {
        for (const prevId of snapshotMap.keys()) {
          if (!currentSnaps.has(prevId)) {
            anyDeleted = true
            break
          }
        }
      }
      if (anyDeleted) {
        scheduleEmptySweep()
      }
    }

    let addedMove = false
    let addedDrop = false
    let addedOverlayAttach = false
    const overlayPropPatches: Array<{ id: string; _type: string; data: Record<string, any> }> = []

    for (const [id, cur] of currentSnaps.entries()) {
      const prev = snapshotMap.get(id)

      // 1-B) 스티커 타겟의 설명란(memo/text) 또는 clickAction 변경 시 부착된 스티커로 단방향 동기화
      if (prev && cachedOverlaysByTargetId.has(id)) {
        const memoChanged = (cur.memo ?? "") !== (prev.memo ?? "")
        const textChanged = (cur.text ?? "") !== (prev.text ?? "")
        const actionChanged = cur.clickActionJson !== prev.clickActionJson
        if (memoChanged || textChanged || actionChanged) {
          for (const ov of cachedOverlaysByTargetId.get(id) || []) {
            const stickerSnap = currentSnaps.get(ov.stickerId)
            if (!stickerSnap || stickerSnap.type !== cur.type) continue
            const cfg = resolveOverlayExtConfig(ov.extConfig)
            const patchData: Record<string, any> = {}
            if (cfg.copyDescription) {
              if (cur.type === "roomItem" && (stickerSnap.memo ?? "") !== (cur.memo ?? "")) {
                patchData.memo = cur.memo ?? ""
              } else if (cur.type === "roomMarker" && (stickerSnap.text ?? "") !== (cur.text ?? "")) {
                patchData.text = cur.text ?? ""
              }
            }
            if (cfg.copyClickAction && stickerSnap.clickActionJson !== cur.clickActionJson) {
              patchData.clickAction = cur.clickAction ?? null
            }
            if (Object.keys(patchData).length > 0) {
              overlayPropPatches.push({
                id: ov.stickerId,
                _type: stickerSnap.type,
                data: patchData
              })
            }
          }
        }
      }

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

      // 2-A) 미부착 스티커(overlay)의 완전 겹침 자동 부착 감지 (방장 단독 실행)
      const overlayEntry = cachedOverlayByStickerId.get(id)
      if (
        overlayEntry &&
        !overlayEntry.targetId &&
        (cur.type === "roomItem" || cur.type === "roomMarker")
      ) {
        const stickerBounds = getSnapEffectiveBounds(cur)
        let bestTarget: { id: string; z: number; area: number } | null = null

        for (const [candId, cand] of currentSnaps.entries()) {
          if (candId === id) continue
          if (!isSnapVisible(cand)) continue
          // 스티커끼리는 서로 부착 불가
          if (cachedStickerTokenIds.has(candId)) continue
          if (!doesTargetMatchOverlayFilter(cand, cur.type, overlayEntry.extConfig)) continue
          const candBounds = getSnapEffectiveBounds(cand)
          if (!isStickerCompletelyOverlappingTarget(stickerBounds, candBounds)) continue

          const area = candBounds.width * candBounds.height
          if (
            !bestTarget ||
            cand.z > bestTarget.z ||
            (cand.z === bestTarget.z && area < bestTarget.area)
          ) {
            bestTarget = { id: candId, z: cand.z, area }
          }
        }

        if (bestTarget) {
          queuedOverlayAttaches.set(overlayEntry.structId, bestTarget.id)
          addedOverlayAttach = true
        }
      }

      // 2-B) 스냅 트레이(autoArrangeOnDrop) 드롭 감지 (방장 리더 단독 실행, 스티커 및 방금 스냅된 강체 제외)
      const suppressedExpiry = dropSuppressedUntil.get(id) || 0
      if (suppressedExpiry > 0 && suppressedExpiry <= now) {
        dropSuppressedUntil.delete(id)
      }
      if (
        suppressedExpiry <= now &&
        cachedAutoContainers.length > 0 &&
        !cachedContainerTokenIds.has(id) &&
        !cachedStickerTokenIds.has(id)
      ) {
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

      // 3) 구조체 & 스티커 연동 이동 감지
      const hasGroupMove = cachedTokenToStructIds.has(id)
      const hasAttachedTarget = !!overlayEntry?.targetId
      const hasAttachedStickers = cachedOverlaysByTargetId.has(id)
      if (!prev || (!hasGroupMove && !hasAttachedTarget && !hasAttachedStickers)) continue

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

    if (overlayPropPatches.length > 0) {
      void tokens.patchBulk(overlayPropPatches).catch((err) => {
        console.warn("[MBH Overlay] 타겟 속성 동기화 실패:", err)
      })
    }

    if (addedMove) {
      ghostController?.notifyCoMoveQueued()
      if (!flushTimer) {
        flushTimer = setTimeout(() => {
          void flushQueuedMoves()
        }, BATCH_WINDOW_MS)
      }
    }

    if (addedDrop) {
      if (dropTimer) clearTimeout(dropTimer)
      dropTimer = setTimeout(() => {
        void flushQueuedDrops()
      }, AUTO_DROP_DEBOUNCE_MS)
    }

    if (addedOverlayAttach) {
      if (overlayAttachTimer) clearTimeout(overlayAttachTimer)
      overlayAttachTimer = setTimeout(() => {
        void flushQueuedOverlayAttaches()
      }, AUTO_DROP_DEBOUNCE_MS)
    }
  }

  const resolveTokenIdFromDom = (domId: string): string | null => {
    if (!domId) return null
    const state = store.getState()
    const roomId = state?.app?.state?.roomId
    if (!roomId) return null
    const snaps = extractAllTokenSnapshots(state, roomId)
    if (snaps.has(domId)) return domId
    for (const tid of snaps.keys()) {
      if (tid.length >= 6 && (domId.includes(tid) || tid.includes(domId))) {
        return tid
      }
    }
    return null
  }

  const getCoMoveGhostPlan = (
    leaderId: string,
    bulkSelectedDomIds: Set<string>
  ): CoMoveGhostPlan => {
    const state = store.getState()
    const roomId = state?.app?.state?.roomId
    if (!roomId) return { ghostTargets: [], leaderLocked: false }

    refreshSyncIndexIfNeeded(state)
    if (
      cachedGroupsById.size === 0 &&
      cachedOverlayByStickerId.size === 0 &&
      cachedOverlaysByTargetId.size === 0
    ) {
      return { ghostTargets: [], leaderLocked: false }
    }

    const snaps = extractAllTokenSnapshots(state, roomId)
    const leaderSnap = snaps.get(leaderId)
    if (!leaderSnap || !isSnapVisible(leaderSnap) || leaderSnap.locked) {
      return { ghostTargets: [], leaderLocked: !!leaderSnap?.locked }
    }

    const multiSelectedIds = new Set<string>(bulkSelectedDomIds)
    const reduxSelected = state?.app?.state?.selectedObjects
    if (Array.isArray(reduxSelected)) {
      for (const obj of reduxSelected) {
        const oid = typeof obj?.id === "string" ? obj.id : ""
        if (oid) multiSelectedIds.add(oid)
      }
    }
    for (const oid of Array.from(multiSelectedIds)) {
      const s = snaps.get(oid)
      if (!s || !isSnapVisible(s) || s.locked) {
        multiSelectedIds.delete(oid)
      }
    }

    const nativelyDraggedIds = new Set<string>([leaderId])
    if (multiSelectedIds.has(leaderId)) {
      for (const mid of multiSelectedIds) {
        nativelyDraggedIds.add(mid)
      }
    }

    const ghostIdSet = new Set<string>()
    for (const draggedId of nativelyDraggedIds) {
      const peers = collectCoMovePeers(draggedId)
      for (const pid of peers) {
        if (nativelyDraggedIds.has(pid)) continue //  || multiSelectedIds.has(pid)
        ghostIdSet.add(pid)
      }
    }

    const ghostTargets: CoMoveGhostTarget[] = []
    for (const pid of ghostIdSet) {
      const snap = snaps.get(pid)
      if (!snap || !snap.active || !snap.visible) continue
      ghostTargets.push({ id: pid, z: snap.z })
    }
    ghostTargets.sort((a, b) => a.z - b.z)

    return { ghostTargets, leaderLocked: false }
  }

  ghostController = createCoMoveDragGhostController({
    getCoMoveGhostPlan,
    resolveTokenIdFromDom,
    canWriteNow: () => {
      const state = store.getState()
      const roomId = state?.app?.state?.roomId
      return !!roomId && canWriteInRoom(state, roomId)
    }
  })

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
