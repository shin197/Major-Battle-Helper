import { getTokenEffectiveGridRect } from "~utils/container-layout"
import {
  doesTargetMatchOverlayFilter,
  isStickerCompletelyOverlappingTarget,
  parseClickActionFirstLine,
  reconcileInfiniteBagDeckItems,
  resolveDialExtConfig,
  resolveEffectiveAutoDelete,
  resolveInfiniteBagExtConfig,
  resolveOverlayExtConfig,
  resolveRecorderExtConfig,
  resolveStructKind
} from "~utils/extension-objects"
import {
  evaluateTagFilterExpression,
  extractTagsFromText,
  getTokenTagSourceText,
  isTaggableTokenType
} from "~utils/tag-utils"
import type {
  BoardStructInstance,
  BoardStructSchema,
  BoardTokenType,
  CcfoliaParam,
  TagFilterExpression
} from "~utils/types"

import {
  createCoMoveDragGhostController,
  type CoMoveGhostController,
  type CoMoveGhostPlan,
  type CoMoveGhostTarget
} from "./co-drag-ghost"
import {
  clearAllSyncExpectations,
  clearEmptyClonedTrayOriginIfMoved,
  consumeExpectedTokenActive,
  consumeExpectedTokenAngle,
  consumeExpectedTokenMove,
  deleteExpectedTokenMove,
  expectProgrammaticTokenActive,
  expectProgrammaticTokenAngle,
  expectProgrammaticTokenMove,
  getLatestExpectedTokenBase,
  isClonedTokenInteractionSuppressed,
  isProgrammaticCreatedToken,
  isProgrammaticTokenCreateActive,
  markClonedTokenInteractionSuppressed,
  markProgrammaticTokenCreated,
  shouldSuppressClonedTrayChildCapture
} from "./sync-expectations"
import {
  collectEmptyAutoDeleteStructIds,
  collectSceneMarkerIds,
  expandCloneGraph,
  normalizePartRefs,
  purgeDeletedStructsAndRefs,
  structs
} from "./api/structs"
import { decks } from "./api/decks"
import { tokens } from "./api/tokens"
import {
  computeDialNextValue,
  computeRecorderNextValue,
  computeSubscriberTokenDiff,
  readVariableValueFromState,
  writeMutableVariableTarget
} from "./variable-sync"

const GRID_PX = 24
const BATCH_WINDOW_MS = 40
const AUTO_DROP_DEBOUNCE_MS = 180
const EMPTY_SWEEP_DEBOUNCE_MS = 320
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
  params?: CcfoliaParam[]
  tags: string[]
  clickAction?: any
  clickActionJson: string
  imageUrl: string
  coverImageUrl: string
  color: string
  deckId: string
  statusJson: string
  paramsJson: string
}

interface DetectedMove {
  id: string
  type: BoardTokenType
  dxPx: number
  dyPx: number
  capturedPeers?: Set<string>
}

interface SyncStructGroup {
  structId: string
  tokenIds: string[]
}

interface ContainerSyncEntry {
  structId: string
  fieldKey: string
  containerTokenIds: string[]
  allowedTypes?: Set<BoardTokenType>
  tagFilter?: TagFilterExpression
  autoArrangeOnDrop: boolean
}

interface OverlaySyncEntry {
  structId: string
  stickerId: string
  stickerType: BoardTokenType
  targetId: string | null
  extConfig?: Record<string, any>
}

interface SubscriberSyncEntry {
  structId: string
  tokenId: string
  extConfig?: Record<string, any>
}

interface RecorderSyncEntry {
  structId: string
  tokenId: string
  extConfig?: Record<string, any>
}

interface DialSyncEntry {
  structId: string
  tokenId: string
  extConfig?: Record<string, any>
}

interface InfiniteBagSyncEntry {
  structId: string
  deckId: string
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
  const memo = typeof raw.memo === "string" ? raw.memo : undefined
  const text = typeof raw.text === "string" ? raw.text : undefined
  const params = Array.isArray(raw.params) ? raw.params : undefined
  const tags = isTaggableTokenType(type)
    ? extractTagsFromText(getTokenTagSourceText({ type, memo, text, params }))
    : []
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
    memo,
    text,
    params,
    tags,
    clickAction,
    clickActionJson: serializeClickAction(clickAction),
    imageUrl: String(raw.imageUrl || raw.iconUrl || ""),
    coverImageUrl: String(raw.coverImageUrl || ""),
    color: String(raw.color || ""),
    deckId: String(raw.deckId || ""),
    statusJson: Array.isArray(raw.status) ? serializeClickAction(raw.status) : "",
    paramsJson: params ? serializeClickAction(params) : ""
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
  return snap.active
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
  autoContainers: ContainerSyncEntry[]
  containersByPanelId: Map<string, ContainerSyncEntry[]>
  allContainerTokenIds: Set<string>
  overlayByStickerId: Map<string, OverlaySyncEntry>
  overlaysByTargetId: Map<string, OverlaySyncEntry[]>
  allStickerTokenIds: Set<string>
  floatingTextEditableTokenIds: Set<string>
  subscribers: SubscriberSyncEntry[]
  recordersByTokenId: Map<string, RecorderSyncEntry>
  dialsByTokenId: Map<string, DialSyncEntry>
  infiniteBagsByDeckId: Map<string, InfiniteBagSyncEntry>
  cloneableTokenIds: Set<string>
  hasAutoDelete: boolean
} {
  const storeData = structs.loadStore()
  const schemaById = new Map<string, BoardStructSchema>()
  for (const sc of storeData.schemas || []) {
    schemaById.set(sc.id, sc)
  }
  const structById = new Map<string, BoardStructInstance>()
  for (const st of storeData.structs || []) {
    structById.set(st.id, st)
  }

  const collectRecursiveStructTokenIds = (
    stId: string,
    visitedStructs = new Set<string>()
  ): string[] => {
    if (!stId || visitedStructs.has(stId)) return []
    visitedStructs.add(stId)
    const st = structById.get(stId)
    if (!st) return []
    const sc = schemaById.get(st.schemaId) || null
    if (!sc) return []
    const kind = resolveStructKind(st, sc)

    const out: string[] = []
    for (const field of sc.fields) {
      const targetType = field.targetType || "token"
      if (kind === "overlay" && field.key === "target") continue
      const refs = normalizePartRefs(st.parts?.[field.key])
      if (targetType === "struct") {
        for (const r of refs) {
          if (r.structId) {
            out.push(...collectRecursiveStructTokenIds(r.structId, visitedStructs))
          }
        }
      } else {
        for (const r of refs) {
          if (r.tokenId) out.push(r.tokenId)
        }
      }
    }
    return out
  }

  const groupsById = new Map<string, SyncStructGroup>()
  const tokenToStructIds = new Map<string, string[]>()
  const autoContainers: ContainerSyncEntry[] = []
  const containersByPanelId = new Map<string, ContainerSyncEntry[]>()
  const allContainerTokenIds = new Set<string>()
  const overlayByStickerId = new Map<string, OverlaySyncEntry>()
  const overlaysByTargetId = new Map<string, OverlaySyncEntry[]>()
  const allStickerTokenIds = new Set<string>()
  const floatingTextEditableTokenIds = new Set<string>()
  const subscribers: SubscriberSyncEntry[] = []
  const recordersByTokenId = new Map<string, RecorderSyncEntry>()
  const dialsByTokenId = new Map<string, DialSyncEntry>()
  const infiniteBagsByDeckId = new Map<string, InfiniteBagSyncEntry>()
  const cloneableTokenIds = new Set<string>()
  let hasAutoDelete = false

  for (const st of storeData.structs || []) {
    const schema = schemaById.get(st.schemaId) || null
    if (resolveEffectiveAutoDelete(st, schema)) {
      hasAutoDelete = true
    }
    if (!schema) continue

    const kind = resolveStructKind(st, schema)
    if (kind === "group") {
      const groupRefs = normalizePartRefs(st.parts?.tokens)
      if (groupRefs.length >= 2) {
        for (const r of groupRefs) {
          if (r.tokenId) cloneableTokenIds.add(r.tokenId)
        }
      }
    } else if (
      kind === "container" ||
      kind === "floating_text" ||
      kind === "subscriber" ||
      kind === "recorder" ||
      kind === "dial" ||
      kind === "infinite_bag"
    ) {
      const panelRef = normalizePartRefs(st.parts?.panel)[0]
      if (panelRef?.tokenId) cloneableTokenIds.add(panelRef.tokenId)
    } else if (kind === "overlay") {
      const stickerRef = normalizePartRefs(st.parts?.sticker)[0]
      const targetRef = normalizePartRefs(st.parts?.target)[0]
      if (stickerRef?.tokenId) cloneableTokenIds.add(stickerRef.tokenId)
      if (stickerRef?.tokenId && targetRef?.tokenId) cloneableTokenIds.add(targetRef.tokenId)
    }

    if (kind === "floating_text") {
      const panelRef = normalizePartRefs(st.parts?.panel)[0]
      if (panelRef?.tokenId) {
        floatingTextEditableTokenIds.add(panelRef.tokenId)
      }
      continue
    }
    if (kind === "subscriber") {
      const panelRef = normalizePartRefs(st.parts?.panel)[0]
      if (panelRef?.tokenId) {
        subscribers.push({
          structId: st.id,
          tokenId: panelRef.tokenId,
          extConfig: st.extConfig
        })
      }
      continue
    }
    if (kind === "recorder") {
      const panelRef = normalizePartRefs(st.parts?.panel)[0]
      if (panelRef?.tokenId) {
        recordersByTokenId.set(panelRef.tokenId, {
          structId: st.id,
          tokenId: panelRef.tokenId,
          extConfig: st.extConfig
        })
      }
      continue
    }
    if (kind === "dial") {
      const panelRef = normalizePartRefs(st.parts?.panel)[0]
      if (panelRef?.tokenId) {
        dialsByTokenId.set(panelRef.tokenId, {
          structId: st.id,
          tokenId: panelRef.tokenId,
          extConfig: st.extConfig
        })
      }
      continue
    }
    if (kind === "infinite_bag") {
      const panelRef = normalizePartRefs(st.parts?.panel)[0]
      if (panelRef?.tokenId) {
        infiniteBagsByDeckId.set(panelRef.tokenId, {
          structId: st.id,
          deckId: panelRef.tokenId,
          extConfig: st.extConfig
        })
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

    for (const field of schema.fields) {
      if ((field.targetType || "token") !== "token" || !field.isContainer) continue
      const refs = normalizePartRefs(st.parts?.[field.key])
      const fieldTokenIds: string[] = []
      for (const r of refs) {
        if (r.tokenId) {
          fieldTokenIds.push(r.tokenId)
          allContainerTokenIds.add(r.tokenId)
        }
      }
      if (fieldTokenIds.length > 0) {
        const autoOn =
          typeof st.autoArrangeOnDrop === "boolean"
            ? st.autoArrangeOnDrop
            : !!field.autoArrangeOnDrop
        const effectiveAllowed =
          st.allowedChildTypes !== undefined ? st.allowedChildTypes : field.allowedTypes
        const entry: ContainerSyncEntry = {
          structId: st.id,
          fieldKey: field.key,
          containerTokenIds: fieldTokenIds,
          allowedTypes: effectiveAllowed ? new Set(effectiveAllowed) : undefined,
          tagFilter: st.childTagFilter,
          autoArrangeOnDrop: autoOn
        }
        if (autoOn) {
          autoContainers.push(entry)
        }
        for (const cid of fieldTokenIds) {
          const list = containersByPanelId.get(cid) || []
          list.push(entry)
          containersByPanelId.set(cid, list)
        }
      }
    }

    if (st.syncMovement && kind !== "container") {
      const tokenIdSet = new Set<string>(collectRecursiveStructTokenIds(st.id))
      if (tokenIdSet.size > 1) {
        for (const tid of tokenIdSet) {
          const arr = tokenToStructIds.get(tid) || []
          if (!arr.includes(st.id)) {
            arr.push(st.id)
            tokenToStructIds.set(tid, arr)
          }
        }
        groupsById.set(st.id, {
          structId: st.id,
          tokenIds: Array.from(tokenIdSet)
        })
      }
    }
  }

  return {
    groupsById,
    tokenToStructIds,
    autoContainers,
    containersByPanelId,
    allContainerTokenIds,
    overlayByStickerId,
    overlaysByTargetId,
    allStickerTokenIds,
    floatingTextEditableTokenIds,
    subscribers,
    recordersByTokenId,
    dialsByTokenId,
    infiniteBagsByDeckId,
    cloneableTokenIds,
    hasAutoDelete
  }
}

function stripTrailingCopyNumber(name: string): string {
  return (name || "").trim().replace(/(?:\s*\(\d+\))+\s*$/, "").trim()
}

function isVanillaDuplicateCandidateMatch(
  cur: RawTokenSnapshot,
  cand: RawTokenSnapshot
): boolean {
  if (cand.id === cur.id || !isSnapVisible(cand) || cand.type !== cur.type) return false
  if (
    Math.abs(cur.x - cand.x) >= POS_EPSILON ||
    Math.abs(cur.y - cand.y) >= POS_EPSILON
  ) {
    return false
  }

  if (cur.type === "roomItem") {
    return (
      cur.imageUrl === cand.imageUrl &&
      cur.coverImageUrl === cand.coverImageUrl &&
      cur.width === cand.width &&
      cur.height === cand.height &&
      Math.abs(cur.angle - cand.angle) < POS_EPSILON &&
      (cur.memo ?? "") === (cand.memo ?? "") &&
      cur.closed === cand.closed &&
      cur.clickActionJson === cand.clickActionJson &&
      cur.deckId === cand.deckId
    )
  }

  if (cur.type === "roomMarker") {
    return (
      cur.imageUrl === cand.imageUrl &&
      cur.width === cand.width &&
      cur.height === cand.height &&
      Math.abs(cur.angle - cand.angle) < POS_EPSILON &&
      (cur.text ?? "") === (cand.text ?? "") &&
      cur.color === cand.color &&
      cur.clickActionJson === cand.clickActionJson
    )
  }

  if (cur.type === "roomCharacter") {
    // 바닐라 캐릭터 '복제'는 원본과 같은 위치에 생성되며 이름 끝에 (0), (1) 등 숫자 접미사가 붙음
    // (반면 바닐라 캐릭터 복사/붙여넣기는 접미사 없이 동일 이름으로 (-12*size, -12*size)에 배치됨)
    if (!/\(\d+\)\s*$/.test(cur.label)) return false
    if (cur.label.trim() === cand.label.trim()) return false
    if (stripTrailingCopyNumber(cur.label) !== stripTrailingCopyNumber(cand.label)) {
      return false
    }
    return (
      cur.size === cand.size &&
      Math.abs(cur.angle - cand.angle) < POS_EPSILON &&
      cur.imageUrl === cand.imageUrl &&
      cur.statusJson === cand.statusJson &&
      cur.paramsJson === cand.paramsJson
    )
  }

  // roomDeck, roomDice는 바닐라 코코포리아 '복제' 동작 규격이 정의되지 않아 트리거 감지 대상에서 보류
  return false
}

function buildCloneEquivalenceSignature(
  candId: string,
  prevSnaps: Map<string, RawTokenSnapshot>,
  cloneableTokenIds: Set<string>
): string {
  if (!cloneableTokenIds.has(candId)) return "__PLAIN__"
  const rawLikeMap = new Map<string, any>()
  for (const [tid, s] of prevSnaps.entries()) {
    rawLikeMap.set(tid, {
      id: tid,
      _type: s.type,
      active: s.active,
      visible: s.visible
    })
  }
  const storeData = structs.loadStore()
  const expanded = expandCloneGraph([candId], storeData, rawLikeMap)
  if (expanded.structs.length === 0) return "__PLAIN__"

  const schemaById = new Map<string, BoardStructSchema>()
  for (const sc of storeData.schemas || []) {
    if (sc?.id) schemaById.set(sc.id, sc)
  }

  const structSigs = expanded.structs
    .map((st) => {
      const kind = resolveStructKind(st, schemaById.get(st.schemaId) || null)
      return `${kind}:${serializeClickAction(st.extConfig || null)}:${serializeClickAction(
        st.containerLayoutOverrides || null
      )}:${Boolean(st.syncMovement)}:${Boolean(st.autoArrangeOnDrop)}`
    })
    .sort()

  const tokenSigs = expanded.tokenIds
    .map((tid) => {
      const s = prevSnaps.get(tid)
      if (!s) return ""
      const baseName = s.type === "roomCharacter" ? stripTrailingCopyNumber(s.label) : s.label
      return `${s.type}@${s.x},${s.y},${s.width}x${s.height},${s.angle}:${s.imageUrl}:${baseName}`
    })
    .filter(Boolean)
    .sort()

  return `${structSigs.join("|")}##${tokenSigs.join("|")}`
}

function detectVanillaDuplicateSource(
  cur: RawTokenSnapshot,
  prevSnaps: Map<string, RawTokenSnapshot>,
  cloneableTokenIds: Set<string>
): string | null {
  if (
    cur.type !== "roomItem" &&
    cur.type !== "roomMarker" &&
    cur.type !== "roomCharacter"
  ) {
    return null
  }

  const matched: RawTokenSnapshot[] = []
  for (const cand of prevSnaps.values()) {
    if (isVanillaDuplicateCandidateMatch(cur, cand)) {
      matched.push(cand)
    }
  }
  if (matched.length === 0) return null

  let maxZ = -Infinity
  for (const c of matched) {
    if (c.z > maxZ) maxZ = c.z
  }
  const topCands = matched.filter((c) => Math.abs(c.z - maxZ) < POS_EPSILON)

  if (topCands.length > 1) {
    const firstSig = buildCloneEquivalenceSignature(
      topCands[0].id,
      prevSnaps,
      cloneableTokenIds
    )
    for (let i = 1; i < topCands.length; i++) {
      const sig = buildCloneEquivalenceSignature(
        topCands[i].id,
        prevSnaps,
        cloneableTokenIds
      )
      if (sig !== firstSig) {
        console.warn(
          "[MBH Clone] 동일 좌표·Z축에 서로 다른 구조의 원본 후보가 겹쳐 있어 바닐라 복제 확장을 보류합니다.",
          { duplicatedId: cur.id, candidateIds: topCands.map((c) => c.id) }
        )
        return null
      }
    }
  }

  const chosen = topCands[topCands.length - 1]
  if (!cloneableTokenIds.has(chosen.id)) {
    return null
  }
  return chosen.id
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
  let cachedAutoContainers: ContainerSyncEntry[] = []
  let cachedContainersByPanelId = new Map<string, ContainerSyncEntry[]>()
  let cachedContainerTokenIds = new Set<string>()
  let cachedOverlayByStickerId = new Map<string, OverlaySyncEntry>()
  let cachedOverlaysByTargetId = new Map<string, OverlaySyncEntry[]>()
  let cachedStickerTokenIds = new Set<string>()
  let cachedFloatingTextEditableIds = new Set<string>()
  let cachedSubscribers: SubscriberSyncEntry[] = []
  let cachedRecordersByTokenId = new Map<string, RecorderSyncEntry>()
  let cachedDialsByTokenId = new Map<string, DialSyncEntry>()
  let cachedInfiniteBagsByDeckId = new Map<string, InfiniteBagSyncEntry>()
  let cachedCloneableTokenIds = new Set<string>()
  let cachedHasAutoDelete = false

  let lastRoomItemsRef: any = null
  let lastRoomCharactersRef: any = null
  let lastRoomDecksRef: any = null
  let lastRoomDicesRef: any = null
  let lastRoomMarkersRef: any = null
  let lastRoomScenesRef: any = null
  let lastRoomVariablesRef: any = null

  const dropSuppressedUntil = new Map<string, number>()
  const processedVanillaCloneIds = new Set<string>()
  let vanillaCloneChain: Promise<void> = Promise.resolve()

  const enqueueVanillaDuplicateReplication = (
    sourceTokenId: string,
    duplicatedTokenId: string
  ) => {
    vanillaCloneChain = vanillaCloneChain
      .catch(() => {})
      .then(async () => {
        try {
          await structs.replicateVanillaDuplicate(sourceTokenId, duplicatedTokenId)
        } catch (err) {
          console.warn("[MBH Clone] 바닐라 복제 후속 확장 오브젝트 생성 실패:", err)
        }
      })
  }
  const inFlightFloatingTextActions = new Map<string, { json: string; expiresAt: number }>()
  const inFlightRecorderActions = new Map<string, { json: string; expiresAt: number }>()
  const inFlightTargetNumericCache = new Map<string, { val: number; expiresAt: number }>()
  const subscriberRateGuard = new Map<string, { count: number; windowStart: number }>()
  const inFlightBagSyncDeckIds = new Set<string>()
  const pendingBagRecheckDeckIds = new Set<string>()
  const ejectedForeignCardExpiry = new Map<string, number>()
  const recentlyDeletedRoomItems = new Map<string, { snap: RawTokenSnapshot; deletedAt: number }>()
  const convertedBagDrawnIds = new Set<string>()
  let markerBagConvertChain: Promise<void> = Promise.resolve()
  let variableMutationChain: Promise<void> = Promise.resolve()

  const makeTargetKey = (t: {
    source: string
    characterId?: string
    statusField?: string
    label: string
  }) => `${t.source}:${t.characterId || ""}:${t.statusField || "value"}:${t.label}`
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
    cachedContainersByPanelId = idx.containersByPanelId
    cachedContainerTokenIds = idx.allContainerTokenIds
    cachedOverlayByStickerId = idx.overlayByStickerId
    cachedOverlaysByTargetId = idx.overlaysByTargetId
    cachedStickerTokenIds = idx.allStickerTokenIds
    cachedFloatingTextEditableIds = idx.floatingTextEditableTokenIds
    cachedSubscribers = idx.subscribers
    cachedRecordersByTokenId = idx.recordersByTokenId
    cachedDialsByTokenId = idx.dialsByTokenId
    cachedInfiniteBagsByDeckId = idx.infiniteBagsByDeckId
    cachedCloneableTokenIds = idx.cloneableTokenIds
    cachedHasAutoDelete = idx.hasAutoDelete
    return true
  }

  const collectTrayContainedTokenIds = (
    trayId: string,
    snapsContext: Map<string, RawTokenSnapshot>,
    now?: number
  ): string[] => {
    const entries = cachedContainersByPanelId.get(trayId)
    if (!entries || entries.length === 0) return []
    const traySnap = snapsContext.get(trayId)
    if (!traySnap || !isSnapVisible(traySnap)) return []
    if (shouldSuppressClonedTrayChildCapture(trayId, traySnap.x, traySnap.y, now)) {
      return []
    }

    const matched: string[] = []
    for (const [candId, rawCand] of snapsContext.entries()) {
      if (candId === trayId) continue
      // 보이지 않는 토큰(active: false) 및 다른 트레이 본체는 제외
      if (!isSnapVisible(rawCand)) continue
      if (cachedContainerTokenIds.has(candId)) continue

      const pending = typeof now === "number" ? getLatestExpectedTokenBase(candId, now) : null
      const effectiveCand = pending ? { ...rawCand, x: pending.x, y: pending.y } : rawCand
      if (!isSnapInsideContainer(effectiveCand, traySnap)) continue

      const passesAny = entries.some(
        (entry) =>
          (!entry.allowedTypes || entry.allowedTypes.has(rawCand.type)) &&
          evaluateTagFilterExpression(rawCand.tags, entry.tagFilter)
      )
      if (passesAny) {
        matched.push(candId)
      }
    }
    return matched
  }

  const collectCoMovePeers = (
    seedId: string,
    traySnapsContext?: Map<string, RawTokenSnapshot>,
    now?: number
  ): Set<string> => {
    const visited = new Set<string>([seedId])
    const queue = [seedId]
    while (queue.length > 0) {
      const curId = queue.shift()!
      // 1) 구조체 연동 이동 그룹 멤버 (커스텀 구조체의 하위 확장 오브젝트 포함)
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
      // 4) 트레이 기준 패널 -> 위에 올라와 있는 활성(active: true) 토큰들 (단방향: 트레이 이동 시 자식 동반)
      if (traySnapsContext && cachedContainersByPanelId.has(curId)) {
        for (const childId of collectTrayContainedTokenIds(curId, traySnapsContext, now)) {
          if (!visited.has(childId)) {
            visited.add(childId)
            queue.push(childId)
          }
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
      cachedContainersByPanelId.size === 0 &&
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
          if (mv.capturedPeers) {
            existing.capturedPeers = existing.capturedPeers || new Set<string>()
            for (const p of mv.capturedPeers) existing.capturedPeers.add(p)
          }
        } else {
          movedById.set(mv.id, {
            ...mv,
            capturedPeers: mv.capturedPeers ? new Set(mv.capturedPeers) : undefined
          })
        }
      }

      const patchUpdates: Array<{ id: string; _type: string; data: Record<string, any> }> = []
      const scheduledMemberIds = new Set<string>(movedById.keys())

      for (const [seedId, mv] of movedById.entries()) {
        const peers = collectCoMovePeers(seedId)
        if (mv.capturedPeers) {
          for (const cp of mv.capturedPeers) peers.add(cp)
        }
        for (const memberId of peers) {
          if (scheduledMemberIds.has(memberId)) continue

          const snap = currentSnaps.get(memberId)
          if (!snap) continue

          const pendingBase = getLatestExpectedTokenBase(memberId, now)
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
          dropSuppressedUntil.set(memberId, now + DROP_SUPPRESS_TTL_MS)
          expectProgrammaticTokenMove(memberId, targetX, targetY, now)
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

          const peers = collectCoMovePeers(drop.tokenId, currentSnaps, now)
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
          expectProgrammaticTokenMove(drop.tokenId, finalX, finalY, now)
          bulkSnapUpdates.push({
            id: drop.tokenId,
            _type: leadSnap.type,
            data: { x: finalX, y: finalY }
          })

          for (const pid of peers) {
            const pSnap = currentSnaps.get(pid)
            if (!pSnap) continue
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
            expectProgrammaticTokenMove(pid, pTargetX, pTargetY, now)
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
    const roomVariablesRef = state?.entities?.rooms?.entities?.[roomId]?.variables || null

    if (roomId !== lastRoomId) {
      lastRoomId = roomId
      lastRoomNotesRef = null
      ghostController?.reset()
      clearAllSyncExpectations()
      dropSuppressedUntil.clear()
      processedVanillaCloneIds.clear()
      inFlightRecorderActions.clear()
      inFlightTargetNumericCache.clear()
      subscriberRateGuard.clear()
      inFlightBagSyncDeckIds.clear()
      pendingBagRecheckDeckIds.clear()
      ejectedForeignCardExpiry.clear()
      recentlyDeletedRoomItems.clear()
      convertedBagDrawnIds.clear()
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
      cachedContainersByPanelId.size === 0 &&
      cachedOverlayByStickerId.size === 0 &&
      cachedOverlaysByTargetId.size === 0 &&
      cachedFloatingTextEditableIds.size === 0 &&
      cachedSubscribers.length === 0 &&
      cachedRecordersByTokenId.size === 0 &&
      cachedDialsByTokenId.size === 0 &&
      cachedInfiniteBagsByDeckId.size === 0 &&
      cachedCloneableTokenIds.size === 0 &&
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
      lastRoomVariablesRef = roomVariablesRef
      return
    }

    const scenesChanged = seeded && roomScenesRef !== lastRoomScenesRef
    const variablesChanged = seeded && roomVariablesRef !== lastRoomVariablesRef
    const tokensUnchanged =
      seeded &&
      roomItemsRef === lastRoomItemsRef &&
      roomCharactersRef === lastRoomCharactersRef &&
      roomDecksRef === lastRoomDecksRef &&
      roomDicesRef === lastRoomDicesRef &&
      roomMarkersRef === lastRoomMarkersRef

    if (tokensUnchanged && !notesChanged && !scenesChanged && !variablesChanged) {
      return
    }

    lastRoomItemsRef = roomItemsRef
    lastRoomCharactersRef = roomCharactersRef
    lastRoomDecksRef = roomDecksRef
    lastRoomDicesRef = roomDicesRef
    lastRoomMarkersRef = roomMarkersRef
    lastRoomScenesRef = roomScenesRef
    lastRoomVariablesRef = roomVariablesRef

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

    const flushRecordersAndDisplayLabels = (snaps: Map<string, RawTokenSnapshot>, nowTs: number) => {
      if (cachedRecordersByTokenId.size === 0 && cachedDialsByTokenId.size === 0) return
      const patches: Array<{ id: string; _type: string; data: Record<string, any> }> = []

      for (const [tokenId, entry] of cachedRecordersByTokenId.entries()) {
        const snap = snaps.get(tokenId)
        if (!snap || snap.type !== "roomItem") {
          inFlightRecorderActions.delete(tokenId)
          continue
        }
        const cfg = resolveRecorderExtConfig(entry.extConfig)
        const ca = snap.clickAction
        const hasPendingMessage =
          !!ca &&
          typeof ca === "object" &&
          ca.type === "message" &&
          typeof ca.text === "string" &&
          ca.text.length > 0

        if (hasPendingMessage) {
          const inflight = inFlightRecorderActions.get(tokenId)
          if (inflight && inflight.json === snap.clickActionJson && inflight.expiresAt > nowTs) {
            continue
          }
          inFlightRecorderActions.set(tokenId, {
            json: snap.clickActionJson,
            expiresAt: nowTs + 10000
          })

          const firstLine = parseClickActionFirstLine(ca.text)
          const tKey = makeTargetKey(cfg.target)
          const cachedPending = inFlightTargetNumericCache.get(tKey)
          const baseVal =
            cachedPending && cachedPending.expiresAt > nowTs
              ? cachedPending.val
              : readVariableValueFromState(state, roomId, cfg.target, snaps)

          const parsedNext = computeRecorderNextValue(baseVal, firstLine, entry.extConfig)
          if (parsedNext && parsedNext.numValue !== null) {
            inFlightTargetNumericCache.set(tKey, {
              val: parsedNext.numValue,
              expiresAt: nowTs + 1200
            })
          }

          const patchData: Record<string, any> = {
            owner: null,
            clickAction: {
              ...ca,
              type: "message",
              text: ""
            }
          }
          if (snap.closed) patchData.closed = false
          if (cfg.displayValueOnToken && cfg.target.label && parsedNext) {
            patchData.ownerName = `${cfg.target.label}: ${parsedNext.strValue}`
          }
          patches.push({ id: tokenId, _type: "roomItem", data: patchData })

          if (parsedNext && cfg.target.label) {
            variableMutationChain = variableMutationChain
              .catch(() => {})
              .then(async () => {
                try {
                  await writeMutableVariableTarget(store.getState(), cfg.target, parsedNext)
                } catch (err) {
                  console.warn("[MBH Recorder] 변수 반영 실패:", err)
                }
              })
          }
          continue
        }

        inFlightRecorderActions.delete(tokenId)
        if (cfg.displayValueOnToken && cfg.target.label) {
          const curVal = readVariableValueFromState(state, roomId, cfg.target, snaps)
          const desiredLabel = `${cfg.target.label}: ${curVal ?? "-"}`
          if (snap.owner !== null || snap.ownerName !== desiredLabel) {
            patches.push({
              id: tokenId,
              _type: "roomItem",
              data: { owner: null, ownerName: desiredLabel }
            })
          }
        }
      }

      for (const [tokenId, entry] of cachedDialsByTokenId.entries()) {
        const snap = snaps.get(tokenId)
        if (!snap || snap.type !== "roomItem") continue
        const cfg = resolveDialExtConfig(entry.extConfig)
        if (cfg.displayValueOnToken && cfg.target.label) {
          const curVal = readVariableValueFromState(state, roomId, cfg.target, snaps)
          const desiredLabel = `${cfg.target.label}: ${curVal ?? 0}`
          if (snap.owner !== null || snap.ownerName !== desiredLabel) {
            patches.push({
              id: tokenId,
              _type: "roomItem",
              data: { owner: null, ownerName: desiredLabel }
            })
          }
        }
      }

      if (patches.length > 0) {
        void tokens.patchBulk(patches).catch((err) => {
          console.warn("[MBH Recorder/Dial] 토큰 상태 갱신 실패:", err)
        })
      }
    }

    const flushSubscribers = (snaps: Map<string, RawTokenSnapshot>, nowTs: number) => {
      if (cachedSubscribers.length === 0) return
      const patches: Array<{ id: string; _type: string; data: Record<string, any> }> = []

      for (const entry of cachedSubscribers) {
        const snap = snaps.get(entry.tokenId)
        if (!snap) continue
        const actualVal = readVariableValueFromState(
          state,
          roomId,
          entry.extConfig?.target,
          snaps
        )
        const diff = computeSubscriberTokenDiff(snap, actualVal, entry.extConfig)
        if (!diff) continue

        // 순환 참조 방지(Rate Limit): 동일 토큰에 1.2초 내 5회 초과 패치 시 차단
        const rate = subscriberRateGuard.get(snap.id)
        if (rate && nowTs - rate.windowStart < 1200) {
          if (rate.count >= 5) {
            if (rate.count === 5) {
              rate.count++
              console.warn(
                `[MBH Subscriber] 토큰(${snap.id})에 연속 상태 전환 루프가 감지되어 일시 차단합니다.`
              )
            }
            continue
          }
          rate.count++
        } else {
          subscriberRateGuard.set(snap.id, { count: 1, windowStart: nowTs })
        }

        if (typeof diff.angle === "number") {
          expectProgrammaticTokenAngle(snap.id, diff.angle, nowTs)
        }
        if (typeof diff.active === "boolean") {
          expectProgrammaticTokenActive(snap.id, diff.active, nowTs)
        }
        patches.push({
          id: snap.id,
          _type: snap.type,
          data: diff
        })
      }

      if (patches.length > 0) {
        void tokens.patchBulk(patches).catch((err) => {
          console.warn("[MBH Subscriber] 상태 반영 실패:", err)
        })
      }
    }

    const syncSingleInfiniteBag = (deckId: string) => {
      if (inFlightBagSyncDeckIds.has(deckId)) {
        pendingBagRecheckDeckIds.add(deckId)
        return
      }
      const latestState = store.getState()
      const latestRoomId = latestState?.app?.state?.roomId
      if (!latestRoomId || !canWriteInRoom(latestState, latestRoomId)) return

      const entry = cachedInfiniteBagsByDeckId.get(deckId)
      const rawDeck = latestState?.entities?.roomDecks?.entities?.[deckId]
      if (!entry || !rawDeck) return

      const cfg = resolveInfiniteBagExtConfig(entry.extConfig)
      const res = reconcileInfiniteBagDeckItems(rawDeck.items || {}, cfg)
      if (!res.changed) return

      inFlightBagSyncDeckIds.add(deckId)
      const ts = Date.now()
      for (const [eKey, exp] of Array.from(ejectedForeignCardExpiry.entries())) {
        if (exp <= ts) ejectedForeignCardExpiry.delete(eKey)
      }
      for (const [dId, rec] of Array.from(recentlyDeletedRoomItems.entries())) {
        if (ts - rec.deletedAt > 3000) recentlyDeletedRoomItems.delete(dId)
      }

      const toEject: Array<{ cardId: string; imageUrl: string; memo: string }> = []
      for (const rej of res.rejectedCards) {
        const dedupKey = `${deckId}::${rej.cardId}`
        if (ejectedForeignCardExpiry.has(dedupKey)) continue
        ejectedForeignCardExpiry.set(dedupKey, ts + 15000)
        toEject.push(rej)
      }

      const deckX = typeof rawDeck.x === "number" && Number.isFinite(rawDeck.x) ? rawDeck.x : 0
      const deckY = typeof rawDeck.y === "number" && Number.isFinite(rawDeck.y) ? rawDeck.y : 0
      const deckW =
        typeof rawDeck.width === "number" && rawDeck.width > 0 ? rawDeck.width : cfg.width
      const deckH =
        typeof rawDeck.height === "number" && rawDeck.height > 0 ? rawDeck.height : cfg.height
      const deckZ =
        typeof rawDeck.zIndex === "number" && Number.isFinite(rawDeck.zIndex) ? rawDeck.zIndex : 5
      const deckCover =
        typeof rawDeck.coverImageUrl === "string" && rawDeck.coverImageUrl.trim()
          ? rawDeck.coverImageUrl
          : null

      void (async () => {
        try {
          await decks.update(deckId, {
            items: res.nextItems,
            updatedAt: Date.now()
          })
          for (const rej of toEject) {
            let matchedSnap: RawTokenSnapshot | null = null
            for (const [delId, rec] of recentlyDeletedRoomItems.entries()) {
              if (
                rec.snap.imageUrl === rej.imageUrl &&
                (rec.snap.memo ?? "") === rej.memo
              ) {
                matchedSnap = rec.snap
                recentlyDeletedRoomItems.delete(delId)
                break
              }
            }

            const ejectedPayload: Record<string, any> = {
              x: deckX,
              y: deckY,
              width: matchedSnap && matchedSnap.width > 0 ? matchedSnap.width : deckW,
              height: matchedSnap && matchedSnap.height > 0 ? matchedSnap.height : deckH,
              z: deckZ,
              angle: matchedSnap ? matchedSnap.angle : 0,
              imageUrl: rej.imageUrl || "",
              memo: rej.memo || "",
              coverImageUrl: matchedSnap
                ? matchedSnap.coverImageUrl || null
                : deckCover,
              locked: false,
              freezed: false,
              visible: true,
              closed: false,
              active: true,
              owner: null,
              ownerName: matchedSnap ? matchedSnap.ownerName : null,
              clickAction: matchedSnap?.clickAction ?? null
            }

            const createdId = await tokens.create("roomItem", ejectedPayload)
            if (createdId) {
              expectProgrammaticTokenMove(createdId, deckX, deckY)
              if (
                ejectedPayload.angle !== 0 ||
                ejectedPayload.ownerName !== null ||
                ejectedPayload.clickAction !== null
              ) {
                await tokens.patch(createdId, ejectedPayload)
              }
            }
          }
        } catch (err) {
          console.warn(`[MBH InfiniteBag] 덱(${deckId}) 리필/배출 동기화 실패:`, err)
        } finally {
          inFlightBagSyncDeckIds.delete(deckId)
          if (pendingBagRecheckDeckIds.delete(deckId)) {
            syncSingleInfiniteBag(deckId)
          }
        }
      })()
    }

    const flushInfiniteBags = () => {
      if (cachedInfiniteBagsByDeckId.size === 0) return
      for (const deckId of cachedInfiniteBagsByDeckId.keys()) {
        syncSingleInfiniteBag(deckId)
      }
    }

    const currentSnaps = extractAllTokenSnapshots(state, roomId)
    if (!seeded) {
      snapshotMap = currentSnaps
      seeded = true
      if (canWriteInRoom(state, roomId)) {
        const initNow = Date.now()
        flushEditableFloatingTexts(currentSnaps, initNow)
        flushRecordersAndDisplayLabels(currentSnaps, initNow)
        flushSubscribers(currentSnaps, initNow)
        flushInfiniteBags()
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
    if (cachedInfiniteBagsByDeckId.size > 0) {
      for (const [prevId, prevSnap] of snapshotMap.entries()) {
        if (
          prevSnap.type === "roomItem" &&
          !currentSnaps.has(prevId) &&
          !convertedBagDrawnIds.has(prevId)
        ) {
          recentlyDeletedRoomItems.set(prevId, { snap: prevSnap, deletedAt: now })
        }
      }
    }
    flushEditableFloatingTexts(currentSnaps, now)
    flushRecordersAndDisplayLabels(currentSnaps, now)
    flushSubscribers(currentSnaps, now)
    flushInfiniteBags()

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
    const scheduledOverlayActiveIds = new Set<string>()
    let newlyCreatedMarkerCount = 0
    for (const [nid, ncur] of currentSnaps.entries()) {
      if (!snapshotMap.has(nid)) {
        if (isProgrammaticTokenCreateActive()) {
          markProgrammaticTokenCreated(nid, now)
        } else if (ncur.type === "roomMarker" && isSnapVisible(ncur)) {
          newlyCreatedMarkerCount++
        }
      }
    }

    for (const [id, cur] of currentSnaps.entries()) {
      const prev = snapshotMap.get(id)

      // 0) 마커 출력형 무한 가방(outputType === "roomMarker")에서 뽑힌 카드 감지 -> 공개 마커 패널로 즉시 변환
      if (
        !prev &&
        cur.type === "roomItem" &&
        cur.deckId &&
        !convertedBagDrawnIds.has(id) &&
        !isProgrammaticCreatedToken(id, now)
      ) {
        const bagEntry = cachedInfiniteBagsByDeckId.get(cur.deckId)
        if (bagEntry) {
          const bagCfg = resolveInfiniteBagExtConfig(bagEntry.extConfig)
          if (bagCfg.outputType === "roomMarker") {
            convertedBagDrawnIds.add(id)
            markProgrammaticTokenCreated(id, now)
            const rawDrawn = state?.entities?.roomItems?.entities?.[id]
            const markerPayload: Record<string, any> = {
              x: cur.x,
              y: cur.y,
              width: cur.width > 0 ? cur.width : bagCfg.width,
              height: cur.height > 0 ? cur.height : bagCfg.height,
              z: cur.z,
              text: typeof cur.memo === "string" ? cur.memo : "",
              imageUrl: cur.imageUrl ? cur.imageUrl : null,
              locked: false,
              freezed: rawDrawn?.freezed === true
            }
            markerBagConvertChain = markerBagConvertChain
              .catch(() => {})
              .then(async () => {
                try {
                  const newMarkerId = await tokens.create("roomMarker", markerPayload)
                  if (newMarkerId) {
                    await tokens
                      .patchBulk([{ id: newMarkerId, _type: "roomMarker", data: markerPayload }])
                      .catch(() => {})
                    await tokens.delete(id)
                  }
                } catch (err) {
                  convertedBagDrawnIds.delete(id)
                  console.warn(`[MBH InfiniteBag] 뽑힌 토큰(${id}) 마커 변환 실패:`, err)
                }
              })
            continue
          }
        }
      }

      // 1-A) 스티커 <-> 부착 타겟 간 양방향 active(화면에 표시 여부) 동기화
      if (
        prev &&
        prev.active !== cur.active &&
        !consumeExpectedTokenActive(id, cur.active, now) &&
        (cachedOverlayByStickerId.has(id) || cachedOverlaysByTargetId.has(id))
      ) {
        const visited = new Map<string, { dx: number; dy: number }>([[id, { dx: 0, dy: 0 }]])
        const q: string[] = [id]
        while (q.length > 0) {
          const curNode = q.shift()!
          const curRel = visited.get(curNode)!
          const asSt = cachedOverlayByStickerId.get(curNode)
          if (asSt?.targetId && !visited.has(asSt.targetId)) {
            const cfg = resolveOverlayExtConfig(asSt.extConfig)
            visited.set(asSt.targetId, {
              dx: curRel.dx - cfg.offsetX,
              dy: curRel.dy - cfg.offsetY
            })
            q.push(asSt.targetId)
          }
          for (const att of cachedOverlaysByTargetId.get(curNode) || []) {
            if (!visited.has(att.stickerId)) {
              const cfg = resolveOverlayExtConfig(att.extConfig)
              visited.set(att.stickerId, {
                dx: curRel.dx + cfg.offsetX,
                dy: curRel.dy + cfg.offsetY
              })
              q.push(att.stickerId)
            }
          }
        }

        for (const [peerId, rel] of visited.entries()) {
          if (peerId === id || scheduledOverlayActiveIds.has(peerId)) continue
          const peerSnap = currentSnaps.get(peerId)
          if (!peerSnap || (peerSnap.type !== "roomItem" && peerSnap.type !== "roomCharacter")) {
            continue
          }
          if (peerSnap.active !== cur.active) {
            scheduledOverlayActiveIds.add(peerId)
            expectProgrammaticTokenActive(peerId, cur.active, now)
            const patchData: Record<string, any> = { active: cur.active }
            if (cur.active && cur.type === "roomItem" && peerSnap.type === "roomItem") {
              const nextX = Math.round((cur.x + rel.dx) * 1000) / 1000
              const nextY = Math.round((cur.y + rel.dy) * 1000) / 1000
              if (
                Math.abs(peerSnap.x - nextX) >= POS_EPSILON ||
                Math.abs(peerSnap.y - nextY) >= POS_EPSILON
              ) {
                expectProgrammaticTokenMove(peerId, nextX, nextY, now)
                patchData.x = nextX
                patchData.y = nextY
              }
            }
            overlayPropPatches.push({
              id: peerId,
              _type: peerSnap.type,
              data: patchData
            })
          }
        }
      }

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

      // 1-B2) 다이얼(dial) 회전 감지 -> 변수 증감 및 기준 각도(baseAngle) 스냅백
      const dialEntry = cachedDialsByTokenId.get(id)
      const angleExpected =
        dialEntry && prev && Math.abs(cur.angle - prev.angle) >= POS_EPSILON
          ? consumeExpectedTokenAngle(id, cur.angle, now)
          : false
      if (angleExpected && dialEntry) {
        window.dispatchEvent(
          new CustomEvent("mbh:dial-snapped-back", {
            detail: { id, angle: cur.angle }
          })
        )
      }
      if (
        dialEntry &&
        prev &&
        Math.abs(cur.angle - prev.angle) >= POS_EPSILON &&
        !angleExpected
      ) {
        const cfg = resolveDialExtConfig(dialEntry.extConfig)
        if (cfg.target.label) {
          const tKey = makeTargetKey(cfg.target)
          const cachedPending = inFlightTargetNumericCache.get(tKey)
          const baseVal =
            cachedPending && cachedPending.expiresAt > now
              ? cachedPending.val
              : readVariableValueFromState(state, roomId, cfg.target, currentSnaps)

          const dialRes = computeDialNextValue(
            baseVal,
            prev.angle,
            cur.angle,
            dialEntry.extConfig
          )
          if (dialRes) {
            inFlightTargetNumericCache.set(tKey, {
              val: dialRes.nextValue,
              expiresAt: now + 1200
            })
            const nextMutation = {
              kind: "number" as const,
              numValue: dialRes.nextValue,
              strValue: String(dialRes.nextValue)
            }
            variableMutationChain = variableMutationChain
              .catch(() => {})
              .then(async () => {
                try {
                  await writeMutableVariableTarget(
                    store.getState(),
                    cfg.target,
                    nextMutation
                  )
                } catch (err) {
                  console.warn("[MBH Dial] 회전 변수 갱신 실패:", err)
                }
              })
          }
        }

        if (Math.abs(cur.angle - cfg.baseAngle) >= POS_EPSILON) {
          expectProgrammaticTokenAngle(id, cfg.baseAngle, now)
          const snapPatch: Record<string, any> = { angle: cfg.baseAngle }
          if (cur.type === "roomItem" && cur.owner !== null) {
            snapPatch.owner = null
          }
          overlayPropPatches.push({
            id,
            _type: cur.type,
            data: snapPatch
          })
          window.dispatchEvent(
            new CustomEvent("mbh:dial-snapped-back", {
              detail: { id, angle: cfg.baseAngle }
            })
          )
        }
      }

      // 새로 생성된 토큰이거나 위치가 변한 토큰에 대해 스냅 트레이(autoArrangeOnDrop) 진입 감지
      const isNewlyCreated = !prev
      const posChanged =
        !!prev &&
        (Math.abs(cur.x - prev.x) >= POS_EPSILON || Math.abs(cur.y - prev.y) >= POS_EPSILON)

      if (!isNewlyCreated && !posChanged) continue

      // 우리가 패치한 연동 이동/스냅의 에코 반영이면 무시
      if (consumeExpectedTokenMove(id, cur.x, cur.y, now)) {
        continue
      }

      const sizeChanged =
        !!prev &&
        (prev.width !== cur.width || prev.height !== cur.height || prev.size !== cur.size)
      const angleChanged = !!prev && prev.angle !== cur.angle
      const visibilityChanged =
        !!prev &&
        prev.active !== cur.active

      if (sizeChanged || angleChanged || visibilityChanged || !isSnapVisible(cur)) {
        continue
      }

      // 1-C) 바닐라 코코포리아 '복제' 액션 감지 및 확장 오브젝트 자동 복제 (방장 리더 단독 실행)
      if (
        isNewlyCreated &&
        !scenesChanged &&
        cachedCloneableTokenIds.size > 0 &&
        !processedVanillaCloneIds.has(id) &&
        !isProgrammaticTokenCreateActive() &&
        !isProgrammaticCreatedToken(id, now) &&
        !(cur.type === "roomMarker" && newlyCreatedMarkerCount > 1)
      ) {
        processedVanillaCloneIds.add(id)
        const sourceId = detectVanillaDuplicateSource(
          cur,
          snapshotMap,
          cachedCloneableTokenIds
        )
        if (sourceId) {
          markProgrammaticTokenCreated(id, now)
          markClonedTokenInteractionSuppressed(id, 4000, now)
          enqueueVanillaDuplicateReplication(sourceId, id)
          continue
        }
      }

      const cloneInteractionSuppressed = isClonedTokenInteractionSuppressed(id, now)

      // 2-A) 미부착 스티커(overlay)의 완전 겹침 자동 부착 감지 (방장 단독 실행)
      const overlayEntry = cachedOverlayByStickerId.get(id)
      if (
        !cloneInteractionSuppressed &&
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
        !cloneInteractionSuppressed &&
        suppressedExpiry <= now &&
        cachedAutoContainers.length > 0 &&
        !cachedContainerTokenIds.has(id) &&
        !cachedStickerTokenIds.has(id)
      ) {
        for (const entry of cachedAutoContainers) {
          if (entry.allowedTypes && !entry.allowedTypes.has(cur.type)) continue
          if (!evaluateTagFilterExpression(cur.tags, entry.tagFilter)) continue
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

      // 3) 구조체, 트레이 & 스티커 연동 이동 감지
      const hasGroupMove = cachedTokenToStructIds.has(id)
      const hasTrayMove = cachedContainersByPanelId.has(id)
      const hasAttachedTarget = !!overlayEntry?.targetId
      const hasAttachedStickers = cachedOverlaysByTargetId.has(id)
      if (!prev || (!hasGroupMove && !hasTrayMove && !hasAttachedTarget && !hasAttachedStickers)) {
        continue
      }

      const dxPx = cur.type === "roomCharacter" ? cur.x - prev.x : (cur.x - prev.x) * GRID_PX
      const dyPx = cur.type === "roomCharacter" ? cur.y - prev.y : (cur.y - prev.y) * GRID_PX
      if (Math.abs(dxPx) < 0.5 && Math.abs(dyPx) < 0.5) continue

      // 트레이 이동 직전 스냅샷(snapshotMap)을 기준으로 올라와 있던 활성 자식 토큰 및 하위 피어를 즉시 캡처
      const capturedPeers = collectCoMovePeers(id, snapshotMap, now)
      if (hasTrayMove) {
        clearEmptyClonedTrayOriginIfMoved(id, cur.x, cur.y)
      }
      if (capturedPeers.size === 0 && !hasGroupMove && !hasAttachedTarget && !hasAttachedStickers) {
        continue
      }

      deleteExpectedTokenMove(id)
      const prevQueued = queuedMoves.get(id)
      if (prevQueued) {
        prevQueued.dxPx += dxPx
        prevQueued.dyPx += dyPx
        if (capturedPeers.size > 0) {
          prevQueued.capturedPeers = prevQueued.capturedPeers || new Set<string>()
          for (const cp of capturedPeers) prevQueued.capturedPeers.add(cp)
        }
      } else {
        queuedMoves.set(id, {
          id,
          type: cur.type,
          dxPx,
          dyPx,
          capturedPeers: capturedPeers.size > 0 ? capturedPeers : undefined
        })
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
      cachedContainersByPanelId.size === 0 &&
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
      const peers = collectCoMovePeers(draggedId, snaps)
      for (const pid of peers) {
        if (nativelyDraggedIds.has(pid)) continue
        ghostIdSet.add(pid)
      }
    }

    const ghostTargets: CoMoveGhostTarget[] = []
    for (const pid of ghostIdSet) {
      const snap = snaps.get(pid)
      if (!snap || !snap.active) continue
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
