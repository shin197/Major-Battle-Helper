import {
  computeContainerArrangement,
  computeContainerGeometry,
  effectiveGridTopLeftToTokenCoords,
  findAdjacentOverflowSlot,
  findFreeSlotInInnerRect,
  getTokenEffectiveGridRect,
  mergeContainerLayoutConfig,
  roundGridCoord
} from "~utils/container-layout"
import {
  buildManagedInfiniteBagCardId,
  BUILTIN_CONTAINER_SCHEMA_ID,
  BUILTIN_DEQUE_SCHEMA_ID,
  BUILTIN_DIAL_SCHEMA_ID,
  BUILTIN_FLOATING_TEXT_SCHEMA_ID,
  BUILTIN_GROUP_SCHEMA_ID,
  BUILTIN_INFINITE_BAG_SCHEMA_ID,
  BUILTIN_OVERLAY_SCHEMA_ID,
  BUILTIN_RECORDER_SCHEMA_ID,
  BUILTIN_SUBSCRIBER_SCHEMA_ID,
  doesStructMatchTargetSchemaFilter,
  EXTENSION_OBJECT_META_MAP,
  genInfiniteBagTemplateId,
  isBuiltinLockedSchemaId,
  parseManagedInfiniteBagCardTemplateId,
  reconcileInfiniteBagDeckItems,
  resolveEffectiveAutoDelete,
  resolveInfiniteBagExtConfig,
  resolveOverlayExtConfig,
  resolveStructKind,
  sanitizeFloatingTextSingleLine
} from "~utils/extension-objects"
import { findItemIdFromDom } from "~utils/main/token"
import { generateRandomId } from "~utils/utils"
import {
  addTagsToText,
  buildTokenTagPatchData,
  evaluateTagFilterExpression,
  extractTagsFromText,
  getCharacterTagsParamText,
  getTokenTagSourceText,
  hasActiveTagFilter,
  isTaggableTokenType,
  matchesTagQuery,
  normalizeTagFilterExpression,
  normalizeTagName,
  removeTagsFromText,
  renameTagInText,
  stripTagsFromText
} from "~utils/tag-utils"
import type {
  BoardStructInstance,
  BoardStructPartRef,
  BoardStructPartValue,
  BoardStructSchema,
  BoardStructStoreData,
  BoardStructTemplate,
  BoardToken,
  BoardTokenType,
  CcfTokenBundle,
  CloneBundleStructItem,
  CloneBundleTokenItem,
  ContainerArrangeResult,
  ContainerLayoutConfig,
  ContainerPlacementResult,
  ExtensionObjectKind,
  HoveredTokenHit,
  InfiniteBagExtConfig,
  InfiniteBagItemTemplate,
  InfiniteBagMode,
  InfiniteBagOutputType,
  ResolvedBoardStruct,
  ResolvedContainerStructHit,
  ResolvedPartItem,
  ResolvedStructPart,
  SpawnCloneBundleResult,
  SpawnStructFromTemplateOptions,
  SpawnStructFromTemplateResult,
  StructFieldDef,
  StructTemplatePartSpec,
  StructTemplateTokenSnapshot,
  TagQueryOptions,
  TokenOwnerObjectHit,
  TokenTagUpdateOp
} from "~utils/types"

import { getServices } from "../hijack"
import {
  beginProgrammaticTokenCreateScope,
  expectProgrammaticTokenActive,
  expectProgrammaticTokenMove,
  markClonedTokenInteractionSuppressed,
  markEmptyClonedTrayOrigin,
  markProgrammaticTokenCreated
} from "../sync-expectations"
import { characters } from "./characters"
import { decks } from "./decks"
import { diceTokens } from "./dice-tokens"
import { notes } from "./notes"
import { tokens } from "./tokens"

export const STRUCT_NOTE_NAME = "#MBH_STRUCTS"
export const DEFAULT_GROUP_SCHEMA_ID = BUILTIN_GROUP_SCHEMA_ID
export const DEFAULT_CONTAINER_SCHEMA_ID = BUILTIN_CONTAINER_SCHEMA_ID
export const DEFAULT_OVERLAY_SCHEMA_ID = BUILTIN_OVERLAY_SCHEMA_ID
export const DEFAULT_FLOATING_TEXT_SCHEMA_ID = BUILTIN_FLOATING_TEXT_SCHEMA_ID
const GRID_PX = 24

export function createDefaultGroupSchema(): BoardStructSchema {
  return {
    id: DEFAULT_GROUP_SCHEMA_ID,
    name: "그룹",
    description: "어떠한 토큰이든 자유롭게 묶어 함께 이동하는 기본 그룹 스키마",
    builtinKind: "group",
    defaultSyncMovement: true,
    autoDeleteWhenEmpty: true,
    fields: [
      {
        key: "tokens",
        label: "소속 토큰",
        targetType: "token",
        isContainer: false,
        multiple: true
      }
    ]
  }
}

export function createDefaultContainerSchema(): BoardStructSchema {
  return {
    id: DEFAULT_CONTAINER_SCHEMA_ID,
    name: "트레이",
    description: "기준 패널 위에 토큰을 놓으면 격자 규칙에 따라 자동 정렬하는 트레이 내장 스키마",
    builtinKind: "container",
    defaultSyncMovement: false,
    autoDeleteWhenEmpty: true,
    fields: [
      {
        key: "panel",
        label: "트레이 기준 패널",
        targetType: "token",
        allowedTypes: ["roomItem", "roomMarker", "roomCharacter", "roomDeck", "roomDice"],
        isContainer: true,
        containerTargetType: "token",
        autoArrangeOnDrop: true,
        multiple: false
      }
    ]
  }
}

export function createDefaultOverlaySchema(): BoardStructSchema {
  return {
    id: DEFAULT_OVERLAY_SCHEMA_ID,
    name: "스티커 (오버레이)",
    description:
      "같은 종류의 토큰에 완전히 겹쳐 놓으면 자동 부착되어 함께 이동하고 설명란과 클릭 액션을 복사하는 스티커 스키마",
    builtinKind: "overlay",
    defaultSyncMovement: false,
    autoDeleteWhenEmpty: true,
    fields: [
      {
        key: "sticker",
        label: "스티커 토큰",
        targetType: "token",
        allowedTypes: ["roomItem", "roomMarker"],
        isContainer: false,
        multiple: false
      },
      {
        key: "target",
        label: "부착 타겟",
        targetType: "token",
        allowedTypes: ["roomItem", "roomMarker"],
        isContainer: false,
        multiple: false,
        optional: true
      }
    ]
  }
}

export function createDefaultFloatingTextSchema(): BoardStructSchema {
  return {
    id: DEFAULT_FLOATING_TEXT_SCHEMA_ID,
    name: "라벨",
    description:
      "스크린 토큰의 ownerName으로 모두에게 중앙 문구를 표시하는 내장 스키마",
    builtinKind: "floating_text",
    defaultSyncMovement: false,
    autoDeleteWhenEmpty: true,
    fields: [
      {
        key: "panel",
        label: "기준 스크린 토큰",
        targetType: "token",
        allowedTypes: ["roomItem"],
        isContainer: false,
        multiple: false
      }
    ]
  }
}

export function createDefaultSubscriberSchema(): BoardStructSchema {
  return {
    id: BUILTIN_SUBSCRIBER_SCHEMA_ID,
    name: "구독자",
    description: "변수나 스테이터스를 관측해 조건별로 토큰 상태를 자동 전환하는 내장 스키마",
    builtinKind: "subscriber",
    defaultSyncMovement: false,
    autoDeleteWhenEmpty: true,
    fields: [
      {
        key: "panel",
        label: "구독자 토큰",
        targetType: "token",
        allowedTypes: ["roomCharacter", "roomItem", "roomMarker"],
        isContainer: false,
        multiple: false
      }
    ]
  }
}

export function createDefaultRecorderSchema(): BoardStructSchema {
  return {
    id: BUILTIN_RECORDER_SCHEMA_ID,
    name: "기록자 토큰",
    description: "클릭 액션 입력값을 읽어 대상 변수를 변경하는 내장 스키마",
    builtinKind: "recorder",
    defaultSyncMovement: false,
    autoDeleteWhenEmpty: true,
    fields: [
      {
        key: "panel",
        label: "기록자 스크린 토큰",
        targetType: "token",
        allowedTypes: ["roomItem"],
        isContainer: false,
        multiple: false
      }
    ]
  }
}

export function createDefaultDialSchema(): BoardStructSchema {
  return {
    id: BUILTIN_DIAL_SCHEMA_ID,
    name: "다이얼",
    description: "R / Shift+R 회전을 스냅백 방식으로 감지해 변수를 증감시키는 내장 스키마",
    builtinKind: "dial",
    defaultSyncMovement: false,
    autoDeleteWhenEmpty: true,
    fields: [
      {
        key: "panel",
        label: "다이얼 패널",
        targetType: "token",
        allowedTypes: ["roomItem", "roomMarker"],
        isContainer: false,
        multiple: false
      }
    ]
  }
}

export function createDefaultInfiniteBagSchema(): BoardStructSchema {
  return {
    id: BUILTIN_INFINITE_BAG_SCHEMA_ID,
    name: "무한 가방",
    description: "덱 기반으로 원본 토큰 10장을 자동 유지하는 내장 스키마",
    builtinKind: "infinite_bag",
    defaultSyncMovement: false,
    autoDeleteWhenEmpty: true,
    fields: [
      {
        key: "panel",
        label: "기준 덱",
        targetType: "token",
        allowedTypes: ["roomDeck", "roomItem", "roomMarker"],
        isContainer: false,
        multiple: false
      }
    ]
  }
}

export function createDefaultDequeSchema(): BoardStructSchema {
  return {
    id: BUILTIN_DEQUE_SCHEMA_ID,
    name: "데크",
    description: "같은 크기의 토큰을 수납하고 상단 더미 드래그로 꺼내는 내장 스키마",
    builtinKind: "deque",
    defaultSyncMovement: false,
    autoDeleteWhenEmpty: true,
    fields: [
      {
        key: "panel",
        label: "데크 기준 패널",
        targetType: "token",
        allowedTypes: ["roomItem", "roomMarker"],
        isContainer: false,
        multiple: false
      }
    ]
  }
}

const DEFAULT_SCHEMAS: BoardStructSchema[] = [
  createDefaultGroupSchema(),
  createDefaultContainerSchema(),
  createDefaultOverlaySchema(),
  createDefaultFloatingTextSchema(),
  createDefaultSubscriberSchema(),
  createDefaultRecorderSchema(),
  createDefaultDialSchema(),
  createDefaultInfiniteBagSchema(),
  createDefaultDequeSchema()
]

export function ensureBuiltinSchemas(schemas: BoardStructSchema[]): BoardStructSchema[] {
  const map = new Map<string, BoardStructSchema>()
  for (const sc of schemas || []) {
    if (sc && sc.id) map.set(sc.id, sc)
  }
  const builtins = [
    createDefaultGroupSchema(),
    createDefaultContainerSchema(),
    createDefaultOverlaySchema(),
    createDefaultFloatingTextSchema(),
    createDefaultSubscriberSchema(),
    createDefaultRecorderSchema(),
    createDefaultDialSchema(),
    createDefaultInfiniteBagSchema(),
    createDefaultDequeSchema()
  ]
  const head: BoardStructSchema[] = []
  for (const b of builtins) {
    head.push(b)
    map.delete(b.id)
  }
  return [...head, ...Array.from(map.values())]
}

export function normalizePartRefs(val: BoardStructPartValue | undefined): BoardStructPartRef[] {
  if (!val) return []
  const arr = Array.isArray(val) ? val : [val]
  return arr.filter((r): r is BoardStructPartRef => !!r && !!(r.tokenId || r.structId))
}

/**
 * 지정된 구조체 ID들을 삭제하고, 다른 구조체의 targetType === "struct" 필드 내 댕글링 포인터를
 * 순환 참조 없이 연쇄 정리(Cascade)합니다.
 */
export function purgeDeletedStructsAndRefs(
  storeData: BoardStructStoreData,
  initialDeleteIds: Iterable<string>
): {
  nextStore: BoardStructStoreData
  deletedIds: string[]
  tagCleanupOps: TokenTagUpdateOp[]
} {
  const visitedDeleted = new Set<string>()
  const queue: string[] = []
  for (const id of initialDeleteIds) {
    if (id && !visitedDeleted.has(id)) {
      visitedDeleted.add(id)
      queue.push(id)
    }
  }

  if (queue.length === 0) {
    return { nextStore: storeData, deletedIds: [], tagCleanupOps: [] }
  }

  const schemaById = new Map<string, BoardStructSchema>()
  for (const sc of storeData.schemas || []) {
    schemaById.set(sc.id, sc)
  }

  const hadRefsBefore = new Set<string>()
  for (const st of storeData.structs || []) {
    const hasAny = Object.values(st.parts || {}).some(
      (val) => normalizePartRefs(val).length > 0
    )
    if (hasAny) hadRefsBefore.add(st.id)
  }

  let workingStructs = (storeData.structs || []).map((st) => ({
    ...st,
    parts: { ...(st.parts || {}) }
  }))

  while (queue.length > 0) {
    queue.length = 0
    const surviving = workingStructs.filter((st) => !visitedDeleted.has(st.id))

    for (const st of surviving) {
      const schema = schemaById.get(st.schemaId) || null
      let refRemoved = false

      for (const [key, val] of Object.entries(st.parts || {})) {
        const field = schema?.fields.find((f) => f.key === key)
        if (field && (field.targetType || "token") !== "struct") continue

        const refs = normalizePartRefs(val)
        if (!refs.some((r) => !!r.structId)) continue

        const filtered = refs.filter((r) => !r.structId || !visitedDeleted.has(r.structId))
        if (filtered.length !== refs.length) {
          refRemoved = true
          const isMultiple = field ? !!field.multiple : Array.isArray(val)
          st.parts[key] = isMultiple ? filtered : filtered[0] || null
        }
      }

      if (refRemoved) {
        st.updatedAt = Date.now()
        const remainingCount = Object.values(st.parts || {}).reduce(
          (sum, v) => sum + normalizePartRefs(v).length,
          0
        )
        const kind = resolveStructKind(st, schema)
        const minAliveRequired = kind === "group" ? 2 : 1
        if (
          remainingCount < minAliveRequired &&
          hadRefsBefore.has(st.id) &&
          resolveEffectiveAutoDelete(st, schema) &&
          !visitedDeleted.has(st.id)
        ) {
          visitedDeleted.add(st.id)
          queue.push(st.id)
        }
      }
    }

    workingStructs = surviving
  }

  // 삭제된 구조체들이 소유하던 태그를 계산 (생존 오브젝트가 동일 태그를 여전히 부여 중이면 유지)
  const collectTagsByToken = (list: BoardStructInstance[]): Map<string, Set<string>> => {
    const map = new Map<string, Set<string>>()
    for (const st of list) {
      const tags = (st.tags || []).map(normalizeTagName).filter(Boolean)
      if (tags.length === 0) continue
      const schema = schemaById.get(st.schemaId)
      const kind = resolveStructKind(st, schema)
      const fields = schema ? schema.fields : []
      for (const f of fields) {
        if ((f.targetType || "token") !== "token") continue
        if (kind === "overlay" && f.key === "target") continue
        for (const r of normalizePartRefs(st.parts?.[f.key])) {
          if (!r.tokenId) continue
          let set = map.get(r.tokenId)
          if (!set) {
            set = new Set<string>()
            map.set(r.tokenId, set)
          }
          for (const tg of tags) set.add(tg)
        }
      }
    }
    return map
  }

  const prevTagMap = collectTagsByToken(storeData.structs || [])
  const nextTagMap = collectTagsByToken(workingStructs)
  const tagCleanupOps: TokenTagUpdateOp[] = []

  for (const [tokenId, prevSet] of prevTagMap.entries()) {
    const nextSet = nextTagMap.get(tokenId) || new Set<string>()
    const tagsToRemove: string[] = []
    for (const tg of prevSet) {
      if (!nextSet.has(tg)) tagsToRemove.push(tg)
    }
    if (tagsToRemove.length > 0) {
      tagCleanupOps.push({ tokenId, tagsToRemove })
    }
  }

  return {
    nextStore: {
      ...storeData,
      structs: workingStructs
    },
    deletedIds: Array.from(visitedDeleted),
    tagCleanupOps
  }
}

/**
 * entities.roomScenes 내 모든 장면의 markers 객체 키(markerId)를 전수조사하여 반환합니다.
 * - 마커는 _id를 따르지 않고 markers 딕셔너리의 키 자체가 마커 ID입니다.
 * - 어느 장면이든 해당 마커 키가 존재하면 장면 전환으로 복구 가능하므로 영속(persistent) 상태로 간주합니다.
 */
export function collectSceneMarkerIds(reduxState?: any): Set<string> {
  const result = new Set<string>()
  try {
    const state = reduxState ?? getServices().store?.getState()
    const scenesDict = state?.entities?.roomScenes?.entities
    if (!scenesDict || typeof scenesDict !== "object") return result
    for (const scene of Object.values<any>(scenesDict)) {
      const markers = scene?.markers
      if (!markers || typeof markers !== "object") continue
      for (const [markerKey, markerVal] of Object.entries(markers)) {
        if (markerKey && markerVal) {
          result.add(markerKey)
        }
      }
    }
  } catch {
    // ignore scene read errors
  }
  return result
}

/**
 * 현재 방 Redux 엔티티(existingRawTokenIds)와 모든 장면의 마커(sceneMarkerIds)를 기준으로
 * 정리 대상 구조체 ID 목록을 산출합니다.
 * - 마커 토큰이 현재 보드에 없더라도 어느 장면(roomScenes)에든 등록되어 있으면 생존한 것으로 간주합니다.
 * - 그룹(group)은 생존 멤버가 1개 이하(<= 1)로 줄어들면 즉시 정리됩니다.
 */
export function collectEmptyAutoDeleteStructIds(
  storeData: BoardStructStoreData,
  existingRawTokenIds: Set<string>,
  sceneMarkerIds?: Set<string>
): string[] {
  const effectiveSceneMarkers = sceneMarkerIds ?? collectSceneMarkerIds()
  const isRefTokenAlive = (r: BoardStructPartRef): boolean => {
    if (!r.tokenId) return false
    if (existingRawTokenIds.has(r.tokenId)) return true
    if ((r.tokenType === "roomMarker" || !r.tokenType) && effectiveSceneMarkers.has(r.tokenId)) {
      return true
    }
    return false
  }

  const schemaById = new Map<string, BoardStructSchema>()
  for (const sc of storeData.schemas || []) {
    schemaById.set(sc.id, sc)
  }
  const existingStructIds = new Set<string>((storeData.structs || []).map((s) => s.id))
  const emptyIds: string[] = []

  for (const st of storeData.structs || []) {
    const schema = schemaById.get(st.schemaId) || null
    if (!resolveEffectiveAutoDelete(st, schema)) continue
    const kind = resolveStructKind(st, schema)

    if (kind === "overlay") {
      const stickerRefs = normalizePartRefs(st.parts?.sticker).filter((r) => !!r.tokenId)
      if (stickerRefs.length === 0) continue
      const hasAliveSticker = stickerRefs.some(isRefTokenAlive)
      if (!hasAliveSticker) {
        emptyIds.push(st.id)
      }
      continue
    }

    const allRefs: BoardStructPartRef[] = []
    if (schema) {
      for (const f of schema.fields) {
        allRefs.push(...normalizePartRefs(st.parts?.[f.key]))
      }
    } else {
      for (const val of Object.values(st.parts || {})) {
        allRefs.push(...normalizePartRefs(val))
      }
    }

    if (allRefs.length === 0) continue

    const tokenRefs = allRefs.filter((r) => !!r.tokenId)
    const structRefs = allRefs.filter((r) => !!r.structId)

    const aliveTokenCount = tokenRefs.filter(isRefTokenAlive).length
    const aliveStructCount = structRefs.filter(
      (r) => !!r.structId && existingStructIds.has(r.structId)
    ).length
    const totalAliveCount = aliveTokenCount + aliveStructCount

    if (kind === "group") {
      if (totalAliveCount <= 1) {
        emptyIds.push(st.id)
      }
    } else if (totalAliveCount === 0) {
      emptyIds.push(st.id)
    }
  }

  return emptyIds
}

function createDefaultStore(): BoardStructStoreData {
  return {
    version: 1,
    schemas: JSON.parse(JSON.stringify(DEFAULT_SCHEMAS)),
    structs: [],
    registeredTags: [],
    templates: []
  }
}

export function isRawTokenVisible(raw: any): boolean {
  if (!raw) return false
  // active(집어넣기/숨김) 및 visible 플래그 체크 (character의 invisible은 보드 표시 여부와 무관)
  if (raw.visible === false) return false
  if (raw.active === false) return false
  return true
}

export function normalizeToken(raw: any): BoardToken {
  const type = (raw._type || "roomItem") as BoardTokenType
  const id = String(raw.id || raw._id || "")
  const charSize = typeof raw.size === "number" && raw.size > 0 ? raw.size : 4
  const width =
    typeof raw.width === "number" && raw.width > 0
      ? raw.width
      : type === "roomCharacter"
        ? charSize
        : 2
  const height =
    typeof raw.height === "number" && raw.height > 0
      ? raw.height
      : type === "roomCharacter"
        ? charSize
        : 2
  const x = typeof raw.x === "number" ? raw.x : 0
  const y = typeof raw.y === "number" ? raw.y : 0
  const z = typeof raw.z === "number" ? raw.z : typeof raw.zIndex === "number" ? raw.zIndex : 0

  const memo = typeof raw.memo === "string" ? raw.memo : undefined
  const text = typeof raw.text === "string" ? raw.text : undefined

  // 스크린 패널(memo), 마커 패널(text), 캐릭터(params["@tags"])에서 [#태그] 추출
  const tagSource = getTokenTagSourceText({
    type,
    memo,
    text,
    params: raw.params
  })
  const tags = isTaggableTokenType(type) ? extractTagsFromText(tagSource) : []

  const rawLabel = String(raw.name || raw.text || raw.memo || "").trim()
  const strippedLabel = isTaggableTokenType(type) ? stripTagsFromText(rawLabel) : rawLabel
  const label = strippedLabel || rawLabel

  let firstDeckItemImg = ""
  if (type === "roomDeck" && raw.items && typeof raw.items === "object") {
    for (const card of Object.values<any>(raw.items)) {
      if (card && typeof card.imageUrl === "string" && card.imageUrl.trim()) {
        firstDeckItemImg = card.imageUrl.trim()
        break
      }
    }
  }
  const imageUrl =
    String(raw.imageUrl || raw.iconUrl || raw.coverImageUrl || firstDeckItemImg || "").trim() ||
    undefined
  const visible = isRawTokenVisible(raw)

  return {
    id,
    type,
    x,
    y,
    width,
    height,
    z,
    angle: typeof raw.angle === "number" ? raw.angle : undefined,
    label,
    imageUrl,
    memo,
    text,
    tags,
    locked: typeof raw.locked === "boolean" ? raw.locked : undefined,
    freezed: typeof raw.freezed === "boolean" ? raw.freezed : undefined,
    active: raw.active,
    hideStatus: typeof raw.hideStatus === "boolean" ? raw.hideStatus : undefined,
    owner: raw.owner ?? null,
    ownerName: typeof raw.ownerName === "string" ? raw.ownerName : null,
    closed: typeof raw.closed === "boolean" ? raw.closed : undefined,
    clickAction: raw.clickAction && typeof raw.clickAction === "object" ? raw.clickAction : null,
    visible
  }
}

/**
 * 모든 토큰의 영역을 동일한 그리드(1칸 = 24px) 단위 좌표계로 변환합니다.
 * - roomCharacter: x, y가 픽셀 단위이므로 24로 나누어 그리드 좌표로 변환
 * - roomItem / roomMarker / roomDeck / roomDice: x, y, width, height 모두 그리드 단위
 */
function getTokenGridBounds(t: BoardToken) {
  const w = t.width || (t.type === "roomCharacter" ? 4 : 2)
  const h = t.height || (t.type === "roomCharacter" ? 4 : 2)
  const left = t.type === "roomCharacter" ? t.x / GRID_PX : t.x
  const top = t.type === "roomCharacter" ? t.y / GRID_PX : t.y
  return {
    left,
    top,
    right: left + w,
    bottom: top + h,
    width: w,
    height: h,
    cx: left + w / 2,
    cy: top + h / 2
  }
}

/**
 * 현재 화면 DOM에 실제로 렌더링된 보드 토큰들의 화면 좌표(DOMRect) 맵을 구축합니다.
 */
function buildRenderedDomRectMap(): Map<string, DOMRect> {
  const map = new Map<string, DOMRect>()
  try {
    const panels = document.querySelectorAll<HTMLElement>('[aria-roledescription="draggable"]')
    panels.forEach((el) => {
      const id = findItemIdFromDom(el)
      if (!id) return
      const r = el.getBoundingClientRect()
      if (r.width > 0 && r.height > 0) {
        map.set(id, r)
      }
    })
  } catch {
    // ignore DOM query errors
  }
  return map
}

function isChildInsideContainer(
  cand: BoardToken,
  container: BoardToken,
  domRects: Map<string, DOMRect>
): boolean {
  // 1) 두 토큰 모두 화면 DOM에 렌더링되어 있다면 실제 화면 BoundingRect 기준으로 정확히 판정
  const cRect = domRects.get(container.id)
  const candRect = domRects.get(cand.id)
  if (cRect && candRect) {
    // 컨테이너보다 큰 배경 패널 등은 자식 요소가 될 수 없음
    if (candRect.width > cRect.width * 1.08 || candRect.height > cRect.height * 1.08) {
      return false
    }
    const cx = candRect.left + candRect.width / 2
    const cy = candRect.top + candRect.height / 2
    return cx >= cRect.left && cx <= cRect.right && cy >= cRect.top && cy <= cRect.bottom
  }

  // 2) Fallback: 통일된 그리드 좌표계 기준 판정 (90° 회전 중심 피벗 반영)
  const cBounds = getTokenEffectiveGridRect(container)
  const b = getTokenEffectiveGridRect(cand)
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

function findStructNoteEntry(): { id: string; note: any } | null {
  const { store } = getServices()
  const state = store.getState()
  const notesDict = state.entities?.roomNotes?.entities || {}
  for (const [id, note] of Object.entries<any>(notesDict)) {
    if (!note) continue
    const name = String(note.name || "").trim()
    if (name === STRUCT_NOTE_NAME || name.includes(STRUCT_NOTE_NAME)) {
      return { id: note._id || note.id || id, note }
    }
  }
  return null
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function genEntityId(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`
}

function stripUndefined(obj: Record<string, any>): Record<string, any> {
  const out: Record<string, any> = {}
  for (const [k, v] of Object.entries(obj)) {
    if (v !== undefined) out[k] = v
  }
  return out
}

function deepClone<T>(val: T): T {
  return JSON.parse(JSON.stringify(val))
}

function extractTemplateTokenPayload(raw: any, type: BoardTokenType): Record<string, any> {
  if (type === "roomItem") {
    return stripUndefined({
      name: typeof raw.name === "string" ? raw.name : undefined,
      memo: typeof raw.memo === "string" ? raw.memo : "",
      imageUrl: typeof raw.imageUrl === "string" ? raw.imageUrl : undefined,
      coverImageUrl: typeof raw.coverImageUrl === "string" ? raw.coverImageUrl : undefined,
      locked: typeof raw.locked === "boolean" ? raw.locked : false,
      freezed: typeof raw.freezed === "boolean" ? raw.freezed : false,
      visible: typeof raw.visible === "boolean" ? raw.visible : true,
      closed: typeof raw.closed === "boolean" ? raw.closed : false,
      active: typeof raw.active === "boolean" ? raw.active : true,
      owner: raw.owner ?? null,
      ownerName: typeof raw.ownerName === "string" ? raw.ownerName : null,
      clickAction:
        raw.clickAction && typeof raw.clickAction === "object"
          ? deepClone(raw.clickAction)
          : undefined
    })
  }
  if (type === "roomMarker") {
    return stripUndefined({
      text: typeof raw.text === "string" ? raw.text : "",
      message: typeof raw.message === "string" ? raw.message : undefined,
      imageUrl: typeof raw.imageUrl === "string" ? raw.imageUrl : undefined,
      locked: typeof raw.locked === "boolean" ? raw.locked : false,
      freezed: typeof raw.freezed === "boolean" ? raw.freezed : false,
      color: typeof raw.color === "string" ? raw.color : undefined
    })
  }
  if (type === "roomCharacter") {
    return stripUndefined({
      name: typeof raw.name === "string" ? raw.name : "",
      memo: typeof raw.memo === "string" ? raw.memo : "",
      color: typeof raw.color === "string" ? raw.color : "#888888",
      iconUrl: typeof raw.iconUrl === "string" ? raw.iconUrl : undefined,
      size: typeof raw.size === "number" && raw.size > 0 ? raw.size : 4,
      status: Array.isArray(raw.status) ? deepClone(raw.status) : [],
      params: Array.isArray(raw.params) ? deepClone(raw.params) : [],
      faces: Array.isArray(raw.faces) ? deepClone(raw.faces) : [],
      commands: typeof raw.commands === "string" ? raw.commands : "",
      initiative: typeof raw.initiative === "number" ? raw.initiative : 0,
      secret: typeof raw.secret === "boolean" ? raw.secret : false,
      invisible: typeof raw.invisible === "boolean" ? raw.invisible : false,
      hideStatus: typeof raw.hideStatus === "boolean" ? raw.hideStatus : false,
      active: typeof raw.active === "boolean" ? raw.active : true,
      externalUrl: typeof raw.externalUrl === "string" ? raw.externalUrl : undefined
    })
  }
  if (type === "roomDeck") {
    return stripUndefined({
      coverImageUrl:
        typeof raw.coverImageUrl === "string" ? raw.coverImageUrl : null,
      locked: typeof raw.locked === "boolean" ? raw.locked : false,
      freezed: typeof raw.freezed === "boolean" ? raw.freezed : false,
      zIndex: typeof raw.zIndex === "number" ? raw.zIndex : 5,
      items:
        raw.items && typeof raw.items === "object" ? deepClone(raw.items) : {}
    })
  }
  return stripUndefined({
    name: typeof raw.name === "string" ? raw.name : undefined,
    imageUrl: typeof raw.imageUrl === "string" ? raw.imageUrl : undefined
  })
}

function rawTokenToGridCoords(raw: any): { gx: number; gy: number } {
  const type = (raw?._type || "roomItem") as BoardTokenType
  const rx = typeof raw?.x === "number" && Number.isFinite(raw.x) ? raw.x : 0
  const ry = typeof raw?.y === "number" && Number.isFinite(raw.y) ? raw.y : 0
  return type === "roomCharacter"
    ? { gx: rx / GRID_PX, gy: ry / GRID_PX }
    : { gx: rx, gy: ry }
}

function makeClonedStructName(baseName: string, existingNames: Set<string>): string {
  const trimmed = (baseName || "").trim() || "오브젝트"
  const stem = trimmed.replace(/\s*\(\d+\)\s*$/, "").trim() || trimmed
  let n = 2
  while (existingNames.has(`${stem} (${n})`)) {
    n++
  }
  const next = `${stem} (${n})`
  existingNames.add(next)
  return next
}

function resolveBuiltinSchemaIdForKind(kind: ExtensionObjectKind, fallbackSchemaId: string): string {
  if (kind === "group") return BUILTIN_GROUP_SCHEMA_ID
  if (kind === "container") return BUILTIN_CONTAINER_SCHEMA_ID
  if (kind === "overlay") return BUILTIN_OVERLAY_SCHEMA_ID
  if (kind === "floating_text") return BUILTIN_FLOATING_TEXT_SCHEMA_ID
  if (kind === "subscriber") return BUILTIN_SUBSCRIBER_SCHEMA_ID
  if (kind === "recorder") return BUILTIN_RECORDER_SCHEMA_ID
  if (kind === "dial") return BUILTIN_DIAL_SCHEMA_ID
  if (kind === "infinite_bag") return BUILTIN_INFINITE_BAG_SCHEMA_ID
  if (kind === "deque") return BUILTIN_DEQUE_SCHEMA_ID
  return fallbackSchemaId
}

export function expandCloneGraph(
  seedTokenIds: string[],
  storeData: BoardStructStoreData,
  rawTokenMap: Map<string, any>
): {
  tokenIds: string[]
  structs: BoardStructInstance[]
} {
  const tokenIdSet = new Set<string>()
  for (const sid of seedTokenIds || []) {
    const raw = sid ? rawTokenMap.get(sid) : null
    if (raw && isRawTokenVisible(raw)) {
      tokenIdSet.add(sid)
    }
  }

  const schemaById = new Map<string, BoardStructSchema>()
  for (const sc of storeData.schemas || []) {
    if (sc?.id) schemaById.set(sc.id, sc)
  }

  const structIdSet = new Set<string>()
  let changed = true

  while (changed) {
    changed = false
    for (const st of storeData.structs || []) {
      if (!st?.id) continue
      const schema = schemaById.get(st.schemaId) || null
      const kind = resolveStructKind(st, schema)

      // Rule: custom 및 미구현 종류는 복제 확장 대상에서 제외
      if (kind === "group") {
        const aliveMemberIds = normalizePartRefs(st.parts?.tokens)
          .map((r) => r.tokenId)
          .filter((tid): tid is string => {
            if (!tid) return false
            const raw = rawTokenMap.get(tid)
            return !!raw && isRawTokenVisible(raw)
          })

        if (aliveMemberIds.length >= 2 && aliveMemberIds.some((tid) => tokenIdSet.has(tid))) {
          if (!structIdSet.has(st.id)) {
            structIdSet.add(st.id)
            changed = true
          }
          for (const tid of aliveMemberIds) {
            if (!tokenIdSet.has(tid)) {
              tokenIdSet.add(tid)
              changed = true
            }
          }
        }
      } else if (kind === "overlay") {
        const stickerId = normalizePartRefs(st.parts?.sticker)[0]?.tokenId || ""
        const stickerRaw = stickerId ? rawTokenMap.get(stickerId) : null
        if (!stickerId || !stickerRaw || !isRawTokenVisible(stickerRaw)) continue

        const rawTargetId = normalizePartRefs(st.parts?.target)[0]?.tokenId || ""
        const targetRaw = rawTargetId ? rawTokenMap.get(rawTargetId) : null
        const targetId =
          rawTargetId && targetRaw && isRawTokenVisible(targetRaw) ? rawTargetId : null

        if (targetId) {
          // 스티커 복제 또는 부착된 타겟 토큰 복제 모두 양쪽을 함께 복제
          if (tokenIdSet.has(stickerId) || tokenIdSet.has(targetId)) {
            if (!structIdSet.has(st.id)) {
              structIdSet.add(st.id)
              changed = true
            }
            if (!tokenIdSet.has(stickerId)) {
              tokenIdSet.add(stickerId)
              changed = true
            }
            if (!tokenIdSet.has(targetId)) {
              tokenIdSet.add(targetId)
              changed = true
            }
          }
        } else if (tokenIdSet.has(stickerId)) {
          if (!structIdSet.has(st.id)) {
            structIdSet.add(st.id)
            changed = true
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
        const panelId = normalizePartRefs(st.parts?.panel)[0]?.tokenId || ""
        if (panelId && tokenIdSet.has(panelId)) {
          if (!structIdSet.has(st.id)) {
            structIdSet.add(st.id)
            changed = true
          }
        }
      }
    }
  }

  const matchedStructs = (storeData.structs || []).filter((st) => structIdSet.has(st.id))
  return {
    tokenIds: Array.from(tokenIdSet),
    structs: matchedStructs
  }
}

function buildCloneBundleInternal(
  seedTokenIds: string[],
  customOrigin?: { gx: number; gy: number }
): CcfTokenBundle {
  const allRaw = tokens.getAll()
  const rawTokenMap = new Map<string, any>()
  for (const t of allRaw) {
    const id = String(t?.id || t?._id || "")
    if (id) rawTokenMap.set(id, t)
  }

  const storeData = structs.loadStore()
  const expanded = expandCloneGraph(seedTokenIds, storeData, rawTokenMap)
  if (expanded.tokenIds.length === 0) {
    return { kind: "ccfTokenBundle", items: [], structs: [] }
  }

  let originX = 0
  let originY = 0
  if (customOrigin) {
    originX = customOrigin.gx
    originY = customOrigin.gy
  } else {
    let minX = Infinity
    let maxX = -Infinity
    let minY = Infinity
    let maxY = -Infinity
    for (const tid of expanded.tokenIds) {
      const raw = rawTokenMap.get(tid)
      if (!raw) continue
      const { gx, gy } = rawTokenToGridCoords(raw)
      if (gx < minX) minX = gx
      if (gx > maxX) maxX = gx
      if (gy < minY) minY = gy
      if (gy > maxY) maxY = gy
    }
    originX = Math.round((minX + maxX) / 2)
    originY = Math.round((minY + maxY) / 2)
  }

  const items: CloneBundleTokenItem[] = []
  for (const tid of expanded.tokenIds) {
    const raw = rawTokenMap.get(tid)
    if (!raw) continue
    const kind = (raw._type || "roomItem") as BoardTokenType
    if (
      kind !== "roomCharacter" &&
      kind !== "roomItem" &&
      kind !== "roomMarker" &&
      kind !== "roomDeck" &&
      kind !== "roomDice"
    ) {
      continue
    }
    const {
      id: _ignoreId,
      _id: _ignoreUnderscoreId,
      _type: _ignoreType,
      owner: _ignoreOwner,
      createdAt: _ignoreCreated,
      updatedAt: _ignoreUpdated,
      speaking: _ignoreSpeaking,
      ...cleanData
    } = raw

    const { gx, gy } = rawTokenToGridCoords(raw)
    items.push({
      sourceTokenId: tid,
      kind,
      data: deepClone(cleanData),
      dx: Math.round((gx - originX) * 1000) / 1000,
      dy: Math.round((gy - originY) * 1000) / 1000
    })
  }

  const schemaById = new Map<string, BoardStructSchema>()
  for (const sc of storeData.schemas || []) {
    if (sc?.id) schemaById.set(sc.id, sc)
  }

  const bundleStructs: CloneBundleStructItem[] = expanded.structs.map((st) => {
    const kind = resolveStructKind(st, schemaById.get(st.schemaId) || null)
    return stripUndefined({
      sourceStructId: st.id,
      schemaId: resolveBuiltinSchemaIdForKind(kind, st.schemaId),
      kind,
      name: st.name,
      parts: deepClone(st.parts || {}),
      tags: Array.isArray(st.tags) && st.tags.length > 0 ? [...st.tags] : undefined,
      syncMovement: st.syncMovement,
      persistent: st.persistent,
      autoDeleteWhenEmpty: st.autoDeleteWhenEmpty,
      autoArrangeOnDrop: st.autoArrangeOnDrop,
      allowedChildTypes: Array.isArray(st.allowedChildTypes)
        ? [...st.allowedChildTypes]
        : undefined,
      childTagFilter: hasActiveTagFilter(st.childTagFilter)
        ? normalizeTagFilterExpression(st.childTagFilter)
        : undefined,
      containerLayoutOverrides:
        st.containerLayoutOverrides && Object.keys(st.containerLayoutOverrides).length > 0
          ? deepClone(st.containerLayoutOverrides)
          : undefined,
      extConfig:
        st.extConfig && Object.keys(st.extConfig).length > 0
          ? deepClone(st.extConfig)
          : undefined
    }) as CloneBundleStructItem
  })

  return {
    kind: "ccfTokenBundle",
    items,
    structs: bundleStructs
  }
}

async function executeCloneSpawn(options: {
  bundle: CcfTokenBundle
  originX: number
  originY: number
  preExistingMap?: Map<string, string>
  markClonedTraysAtOrigin?: boolean
}): Promise<SpawnCloneBundleResult> {
  const { bundle, originX, originY, preExistingMap, markClonedTraysAtOrigin } = options
  const rawItems = Array.isArray(bundle?.items) ? bundle.items : []
  const rawStructs = Array.isArray(bundle?.structs) ? bundle.structs : []

  if (rawItems.length === 0) {
    return {
      createdTokenIds: [],
      createdStructIds: [],
      createdTokenCount: 0,
      createdStructCount: 0
    }
  }

  const stickerSourceIds = new Set<string>()
  for (const st of rawStructs) {
    if (st?.kind === "overlay") {
      const sid = normalizePartRefs(st.parts?.sticker)[0]?.tokenId
      if (sid) stickerSourceIds.add(sid)
    }
  }

  // Z-순서 보존: 낮은 z 우선, 동일 z에서는 타겟 토큰을 스티커보다 먼저 배치하여 스티커가 항상 위에 오도록 보장
  const sortedItems = [...rawItems].sort((a, b) => {
    const za = typeof a.data?.z === "number" ? a.data.z : 0
    const zb = typeof b.data?.z === "number" ? b.data.z : 0
    if (za !== zb) return za - zb
    const sa = a.sourceTokenId && stickerSourceIds.has(a.sourceTokenId) ? 1 : 0
    const sb = b.sourceTokenId && stickerSourceIds.has(b.sourceTokenId) ? 1 : 0
    return sa - sb
  })

  const endCreateScope = beginProgrammaticTokenCreateScope()
  const idMap = new Map<string, string>()
  const spawnedCoordsByNewId = new Map<string, { gx: number; gy: number }>()
  const createdTokenIds: string[] = []
  const postPatchUpdates: Array<{ id: string; _type: string; data: Record<string, any> }> = []

  try {
    const now = Date.now()

    for (let idx = 0; idx < sortedItems.length; idx++) {
      const item = sortedItems[idx]
      const sourceKey = item.sourceTokenId || `__anon_${idx}`
      const data = item.data || {}
      const gx = roundGridCoord(originX + (typeof item.dx === "number" ? item.dx : 0))
      const gy = roundGridCoord(originY + (typeof item.dy === "number" ? item.dy : 0))

      if (preExistingMap && item.sourceTokenId && preExistingMap.has(item.sourceTokenId)) {
        const existingNewId = preExistingMap.get(item.sourceTokenId)!
        idMap.set(sourceKey, existingNewId)
        spawnedCoordsByNewId.set(existingNewId, { gx, gy })
        markProgrammaticTokenCreated(existingNewId, now)
        markClonedTokenInteractionSuppressed(existingNewId, 3000, now)

        if (item.kind === "roomItem" || item.kind === "roomMarker") {
          const preservedZ =
            typeof data.z === "number" && Number.isFinite(data.z) ? data.z : 0
          const patchData: Record<string, any> = { z: preservedZ }
          // 바닐라 복제 시 ownerName(라벨 표시 텍스트)이 누락/초기화되는 경우를 방지해 원본 값 보정
          if (
            item.kind === "roomItem" &&
            data.closed !== true &&
            data.ownerName !== undefined
          ) {
            patchData.owner = null
            patchData.ownerName = data.ownerName
          }
          postPatchUpdates.push({
            id: existingNewId,
            _type: item.kind,
            data: patchData
          })
        }
        continue
      }

      if (item.kind === "roomItem") {
        const preservedZ =
          typeof data.z === "number" && Number.isFinite(data.z) ? data.z : 0
        const itemPayload = stripUndefined({
          ...data,
          x: gx,
          y: gy,
          width: typeof data.width === "number" && data.width > 0 ? data.width : 2,
          height: typeof data.height === "number" && data.height > 0 ? data.height : 2,
          z: preservedZ,
          angle: typeof data.angle === "number" ? data.angle : 0,
          locked: typeof data.locked === "boolean" ? data.locked : false,
          freezed: typeof data.freezed === "boolean" ? data.freezed : false,
          visible: data.visible !== false,
          closed: !!data.closed,
          active: data.active !== false,
          owner: data.closed ? undefined : null,
          ownerName:
            data.ownerName === null || typeof data.ownerName === "string"
              ? data.ownerName
              : null,
          clickAction:
            data.clickAction && typeof data.clickAction === "object"
              ? deepClone(data.clickAction)
              : null
        })
        const newId = await tokens.create("roomItem", itemPayload)
        if (newId) {
          createdTokenIds.push(newId)
          idMap.set(sourceKey, newId)
          spawnedCoordsByNewId.set(newId, { gx, gy })
          markProgrammaticTokenCreated(newId)
          markClonedTokenInteractionSuppressed(newId)
          expectProgrammaticTokenMove(newId, gx, gy)
          postPatchUpdates.push({
            id: newId,
            _type: "roomItem",
            data: itemPayload
          })
        }
      } else if (item.kind === "roomMarker") {
        const preservedZ =
          typeof data.z === "number" && Number.isFinite(data.z) ? data.z : 0
        const markerPayload = stripUndefined({
          ...data,
          x: gx,
          y: gy,
          width: typeof data.width === "number" && data.width > 0 ? data.width : 2,
          height: typeof data.height === "number" && data.height > 0 ? data.height : 2,
          z: preservedZ,
          angle: typeof data.angle === "number" ? data.angle : 0,
          text: typeof data.text === "string" ? data.text : "",
          locked: typeof data.locked === "boolean" ? data.locked : false,
          freezed: typeof data.freezed === "boolean" ? data.freezed : false,
          clickAction:
            data.clickAction && typeof data.clickAction === "object"
              ? deepClone(data.clickAction)
              : null
        })
        const newId = await tokens.create("roomMarker", markerPayload)
        if (newId) {
          createdTokenIds.push(newId)
          idMap.set(sourceKey, newId)
          spawnedCoordsByNewId.set(newId, { gx, gy })
          markProgrammaticTokenCreated(newId)
          markClonedTokenInteractionSuppressed(newId)
          expectProgrammaticTokenMove(newId, gx, gy)
          postPatchUpdates.push({
            id: newId,
            _type: "roomMarker",
            data: markerPayload
          })
        }
      } else if (item.kind === "roomCharacter") {
        const px = Math.round(gx * GRID_PX)
        const py = Math.round(gy * GRID_PX)
        const charPayload = stripUndefined({
          ...data,
          x: px,
          y: py,
          active: true,
          speaking: false,
          status: Array.isArray(data.status) ? deepClone(data.status) : [],
          params: Array.isArray(data.params) ? deepClone(data.params) : [],
          faces: Array.isArray(data.faces) ? deepClone(data.faces) : []
        })
        const newId = await characters.create(charPayload)
        if (newId) {
          createdTokenIds.push(newId)
          idMap.set(sourceKey, newId)
          spawnedCoordsByNewId.set(newId, { gx, gy })
          markProgrammaticTokenCreated(newId)
          markClonedTokenInteractionSuppressed(newId)
          expectProgrammaticTokenMove(newId, px, py)
          postPatchUpdates.push({
            id: newId,
            _type: "roomCharacter",
            data: stripUndefined({
              x: px,
              y: py,
              size: charPayload.size,
              angle: typeof data.angle === "number" ? data.angle : 0,
              status: charPayload.status,
              params: charPayload.params
            })
          })
        }
      } else if (item.kind === "roomDeck") {
        const clonedItemsMap: Record<string, { imageUrl: string; memo: string }> = {}
        if (data.items && typeof data.items === "object") {
          for (const [oldCardId, rawCard] of Object.entries<any>(data.items)) {
            if (!rawCard || typeof rawCard !== "object") continue
            const tplId = parseManagedInfiniteBagCardTemplateId(oldCardId)
            let nextCardId = tplId
              ? buildManagedInfiniteBagCardId(tplId)
              : generateRandomId()
            while (clonedItemsMap[nextCardId]) {
              nextCardId = tplId
                ? buildManagedInfiniteBagCardId(tplId)
                : generateRandomId()
            }
            clonedItemsMap[nextCardId] = {
              imageUrl: typeof rawCard.imageUrl === "string" ? rawCard.imageUrl : "",
              memo: typeof rawCard.memo === "string" ? rawCard.memo : ""
            }
          }
        }
        const deckPayload = {
          ...data,
          x: gx,
          y: gy
        }
        const newId = await decks.create(deckPayload, [], clonedItemsMap)
        if (newId) {
          createdTokenIds.push(newId)
          idMap.set(sourceKey, newId)
          spawnedCoordsByNewId.set(newId, { gx, gy })
          markProgrammaticTokenCreated(newId)
          markClonedTokenInteractionSuppressed(newId)
          expectProgrammaticTokenMove(newId, gx, gy)
        }
      } else if (item.kind === "roomDice") {
        const dicePayload = {
          ...data,
          x: gx,
          y: gy
        }
        const newId = await diceTokens.create(dicePayload)
        if (newId) {
          createdTokenIds.push(newId)
          idMap.set(sourceKey, newId)
          spawnedCoordsByNewId.set(newId, { gx, gy })
          markProgrammaticTokenCreated(newId)
          markClonedTokenInteractionSuppressed(newId)
          expectProgrammaticTokenMove(newId, gx, gy)
        }
      }
    }

    let preExistingMovedAway = false
    if (preExistingMap && preExistingMap.size === 1) {
      const existingNewId = Array.from(preExistingMap.values())[0]
      const initialPos = spawnedCoordsByNewId.get(existingNewId)
      const liveDup = existingNewId ? tokens.getById(existingNewId) : null
      if (initialPos && liveDup) {
        const liveGrid = rawTokenToGridCoords(liveDup)
        const shiftGx = liveGrid.gx - initialPos.gx
        const shiftGy = liveGrid.gy - initialPos.gy
        if (Math.abs(shiftGx) >= 0.001 || Math.abs(shiftGy) >= 0.001) {
          preExistingMovedAway = true
          spawnedCoordsByNewId.set(existingNewId, liveGrid)
          const createdSet = new Set(createdTokenIds)
          for (const upd of postPatchUpdates) {
            if (!createdSet.has(upd.id)) continue
            const prevPos = spawnedCoordsByNewId.get(upd.id)
            if (!prevPos) continue
            const nextGx = roundGridCoord(prevPos.gx + shiftGx)
            const nextGy = roundGridCoord(prevPos.gy + shiftGy)
            spawnedCoordsByNewId.set(upd.id, { gx: nextGx, gy: nextGy })
            if (upd._type === "roomCharacter") {
              const px = Math.round(nextGx * GRID_PX)
              const py = Math.round(nextGy * GRID_PX)
              upd.data.x = px
              upd.data.y = py
              expectProgrammaticTokenMove(upd.id, px, py)
            } else {
              upd.data.x = nextGx
              upd.data.y = nextGy
              expectProgrammaticTokenMove(upd.id, nextGx, nextGy)
            }
          }
        }
      }
    }

    if (postPatchUpdates.length > 0) {
      await sleep(25)
      await tokens.patchBulk(postPatchUpdates)
    }

    const createdStructIds: string[] = []
    if (rawStructs.length > 0) {
      const latestStore = structs.loadStore()
      const existingNames = new Set<string>(
        (latestStore.structs || []).map((s) => (s?.name || "").trim()).filter(Boolean)
      )
      const newStructInstances: BoardStructInstance[] = []

      for (const st of rawStructs) {
        if (!st || st.kind === "custom") continue

        const remappedParts: Record<string, BoardStructPartValue> = {}
        for (const [fieldKey, partVal] of Object.entries(st.parts || {})) {
          const isArr = Array.isArray(partVal)
          const refs = normalizePartRefs(partVal)
          const mappedRefs: BoardStructPartRef[] = []
          for (const ref of refs) {
            if (!ref.tokenId) continue
            const mappedTokenId = idMap.get(ref.tokenId)
            if (!mappedTokenId) continue
            const liveToken = tokens.getById(mappedTokenId)
            const liveLabel =
              liveToken?._type === "roomCharacter" && typeof liveToken.name === "string"
                ? liveToken.name.trim()
                : ref.lastLabel
            mappedRefs.push(
              stripUndefined({
                ...ref,
                tokenId: mappedTokenId,
                lastLabel: liveLabel
              }) as BoardStructPartRef
            )
          }
          remappedParts[fieldKey] = isArr ? mappedRefs : mappedRefs[0] || null
        }

        // 유효성 검증: 필수 토큰 슬롯이 매핑되지 않았으면 구조체를 생성하지 않음
        let nextExtConfig =
          st.extConfig && Object.keys(st.extConfig).length > 0
            ? deepClone(st.extConfig)
            : undefined

        if (st.kind === "group") {
          if (normalizePartRefs(remappedParts.tokens).length < 2) continue
        } else if (
          st.kind === "container" ||
          st.kind === "floating_text" ||
          st.kind === "subscriber" ||
          st.kind === "recorder" ||
          st.kind === "dial" ||
          st.kind === "infinite_bag"
        ) {
          const panelId = normalizePartRefs(remappedParts.panel)[0]?.tokenId
          if (!panelId) continue
          if (st.kind === "container" && markClonedTraysAtOrigin && !preExistingMovedAway) {
            const pos = spawnedCoordsByNewId.get(panelId)
            if (pos) {
              markEmptyClonedTrayOrigin(panelId, pos.gx, pos.gy)
            }
          }
          // 자기 자신이나 함께 복제된 토큰/캐릭터를 관측·조작하던 경우 새 복제 ID로 자동 재매핑
          if (nextExtConfig?.target && typeof nextExtConfig.target === "object") {
            const oldCharId = nextExtConfig.target.characterId
            if (typeof oldCharId === "string" && idMap.has(oldCharId)) {
              nextExtConfig.target.characterId = idMap.get(oldCharId)
            }
            const oldTokId = nextExtConfig.target.tokenId
            if (typeof oldTokId === "string" && idMap.has(oldTokId)) {
              nextExtConfig.target.tokenId = idMap.get(oldTokId)
            }
          }
        } else if (st.kind === "overlay") {
          const stickerId = normalizePartRefs(remappedParts.sticker)[0]?.tokenId
          if (!stickerId) continue
        } else {
          continue
        }

        const newStructId = genEntityId("struct")
        const nextStruct: BoardStructInstance = stripUndefined({
          id: newStructId,
          schemaId: resolveBuiltinSchemaIdForKind(st.kind, st.schemaId),
          kind: st.kind,
          name: makeClonedStructName(st.name, existingNames),
          parts: remappedParts,
          tags: Array.isArray(st.tags) && st.tags.length > 0 ? [...st.tags] : undefined,
          syncMovement: st.syncMovement,
          persistent: st.persistent,
          autoDeleteWhenEmpty: st.autoDeleteWhenEmpty,
          autoArrangeOnDrop: st.autoArrangeOnDrop,
          allowedChildTypes: Array.isArray(st.allowedChildTypes)
            ? [...st.allowedChildTypes]
            : undefined,
          childTagFilter: hasActiveTagFilter(st.childTagFilter)
            ? normalizeTagFilterExpression(st.childTagFilter)
            : undefined,
          containerLayoutOverrides:
            st.containerLayoutOverrides && Object.keys(st.containerLayoutOverrides).length > 0
              ? deepClone(st.containerLayoutOverrides)
              : undefined,
          extConfig: nextExtConfig,
          updatedAt: Date.now()
        }) as BoardStructInstance

        newStructInstances.push(nextStruct)
        createdStructIds.push(newStructId)
      }

      if (newStructInstances.length > 0) {
        await structs.saveStore({
          ...latestStore,
          structs: [...(latestStore.structs || []), ...newStructInstances]
        })
        window.dispatchEvent(
          new CustomEvent("mbh:structs-auto-changed", {
            detail: { clonedStructIds: createdStructIds }
          })
        )
        window.postMessage(
          {
            source: "MBH_MAIN_EVENT",
            type: "mbh:structs-auto-changed",
            clonedStructIds: createdStructIds
          },
          "*"
        )
      }
    }

    return {
      createdTokenIds,
      createdStructIds,
      createdTokenCount: createdTokenIds.length,
      createdStructCount: createdStructIds.length
    }
  } finally {
    endCreateScope()
  }
}

export const structs = {
  /**
   * 현재 보드 위의 토큰을 정규화된 BoardToken[] 배열로 반환합니다.
   * - includeHidden === true 인 경우 숨김(active: false) 상태인 스크린 패널 등도 함께 반환합니다. (태그 관리 UI의 일괄 나타나기/숨기기 지원)
   */
  getNormalizedTokens: (includeHidden?: boolean): BoardToken[] => {
    const rawTokens = tokens.getAll()
    return rawTokens
      .filter((raw) => (includeHidden ? true : isRawTokenVisible(raw)))
      .map(normalizeToken)
      .filter((t) => t.id.length > 0 && (includeHidden ? true : t.visible !== false))
  },

  /**
   * 시나리오 텍스트(#MBH_STRUCTS 노트)에서 구조체 스키마 및 인스턴스 데이터를 읽어옵니다.
   */
  loadStore: (): BoardStructStoreData => {
    try {
      const entry = findStructNoteEntry()
      if (!entry || !entry.note?.text) {
        return createDefaultStore()
      }

      const rawText = String(entry.note.text).trim()
      if (!rawText) return createDefaultStore()

      const stripped = rawText
        .replace(/^```(?:json)?\s*/i, "")
        .replace(/\s*```$/, "")
        .trim()

      const parsed = JSON.parse(stripped) as Partial<BoardStructStoreData>
      return {
        version: typeof parsed.version === "number" ? parsed.version : 1,
        schemas: ensureBuiltinSchemas(Array.isArray(parsed.schemas) ? parsed.schemas : []),
        structs: Array.isArray(parsed.structs) ? parsed.structs : [],
        registeredTags: Array.isArray(parsed.registeredTags) ? parsed.registeredTags : [],
        templates: Array.isArray(parsed.templates) ? parsed.templates : []
      }
    } catch (e) {
      console.warn("[MBH Structs] 시나리오 텍스트 파싱 실패, 기본값 사용:", e)
      return createDefaultStore()
    }
  },

  /**
   * 시나리오 텍스트(#MBH_STRUCTS 노트)에 구조체 데이터를 JSON으로 저장합니다.
   * - 내장 스키마(그룹·컨테이너·스티커·플로팅 텍스트)는 저장하지 않고 커스텀 스키마만 기록합니다.
   */
  saveStore: async (data: BoardStructStoreData): Promise<boolean> => {
    const { store, fsTools, db, roomId } = getServices()
    if (!roomId) throw new Error("방에 접속해 있지 않습니다.")

    const customSchemasOnly = (data.schemas || []).filter(
      (sc) => sc && !isBuiltinLockedSchemaId(sc.id)
    )

    const payloadText = JSON.stringify(
      {
        version: data.version || 1,
        schemas: customSchemasOnly,
        structs: data.structs || [],
        registeredTags: Array.isArray(data.registeredTags) ? data.registeredTags : [],
        templates: Array.isArray(data.templates) ? data.templates : []
      },
      null,
      2
    )

    const existing = findStructNoteEntry()
    if (existing) {
      if (
        String(existing.note?.name || "").trim() === STRUCT_NOTE_NAME &&
        String(existing.note?.text || "") === payloadText
      ) {
        return true
      }
      await notes.updateRoomNote(existing.id, {
        name: STRUCT_NOTE_NAME,
        text: payloadText
      })
      return true
    }

    const beforeIds = new Set(
      Object.keys(store.getState().entities?.roomNotes?.entities || {})
    )

    await notes.addRoomNote()

    let createdNoteId: string | null = null
    for (let attempt = 0; attempt < 20; attempt++) {
      await sleep(100)
      const currentDict = store.getState().entities?.roomNotes?.entities || {}
      for (const [id, note] of Object.entries<any>(currentDict)) {
        if (!beforeIds.has(id)) {
          createdNoteId = note?._id || note?.id || id
          break
        }
      }
      if (createdNoteId) break
    }

    if (createdNoteId) {
      await notes.updateRoomNote(createdNoteId, {
        name: STRUCT_NOTE_NAME,
        text: payloadText
      })
      return true
    }

    if (fsTools?.addDoc && fsTools?.collection && db) {
      const uid = store.getState().app?.state?.uid || ""
      await fsTools.addDoc(fsTools.collection(db, "rooms", roomId, "notes"), {
        name: STRUCT_NOTE_NAME,
        text: payloadText,
        owner: uid,
        createdAt: Date.now(),
        updatedAt: Date.now()
      })
      return true
    }

    throw new Error("시나리오 텍스트(#MBH_STRUCTS) 노트를 생성하지 못했습니다.")
  },

  /**
   * 모든 구조체를 현재 보드 토큰 상태와 결합하여 해석합니다.
   * - 숨김(visible: false / active: false) 처리된 스크린 토큰은 컨테이너 내부 및 구조체에서 즉시 제외됩니다.
   * - 장면 전환으로 마커 패널이 사라진 경우에만 offscene 상태로 보존합니다.
   */
  resolveAll: (overrideData?: BoardStructStoreData): ResolvedBoardStruct[] => {
    const storeData = overrideData || structs.loadStore()
    const rawAll = tokens.getAll()
    const rawById = new Map<string, any>()
    for (const r of rawAll) {
      const rid = String(r.id || r._id || "")
      if (rid) rawById.set(rid, r)
    }

    const visibleTokens = rawAll
      .filter((r) => isRawTokenVisible(r))
      .map(normalizeToken)
      .filter((t) => t.id.length > 0)

    const tokensById = new Map<string, BoardToken>()
    for (const t of visibleTokens) {
      tokensById.set(t.id, t)
    }

    const domRects = buildRenderedDomRectMap()

    const schemaById = new Map<string, BoardStructSchema>()
    for (const s of storeData.schemas) {
      schemaById.set(s.id, s)
    }

    const structById = new Map<string, BoardStructInstance>()
    for (const st of storeData.structs) {
      structById.set(st.id, st)
    }

    // 단일 소유권 역추적 인덱스: tokenId -> 소유 구조체 & 필드 (1 토큰 = 최대 1 구조체)
    const tokenOwnerMap = new Map<
      string,
      { struct: BoardStructInstance; schema: BoardStructSchema | null; field: StructFieldDef }
    >()
    // 컨테이너 슬롯(isContainer: true)으로 바인딩된 모든 토큰 ID
    const containerTokenIds = new Set<string>()
    for (const st of storeData.structs) {
      const schema = schemaById.get(st.schemaId) || null
      if (!schema) continue
      const kind = resolveStructKind(st, schema)
      const isAttach = !!EXTENSION_OBJECT_META_MAP[kind]?.isAttachment
      for (const field of schema.fields) {
        if ((field.targetType || "token") !== "token") continue
        const refs = normalizePartRefs(st.parts?.[field.key])
        for (const r of refs) {
          if (!r.tokenId) continue
          if (!isAttach && !tokenOwnerMap.has(r.tokenId)) {
            tokenOwnerMap.set(r.tokenId, { struct: st, schema, field })
          }
          if (field.isContainer) {
            containerTokenIds.add(r.tokenId)
          }
        }
      }
    }

    const computeChildrenForContainer = (
      containerToken: BoardToken,
      field: StructFieldDef,
      st: BoardStructInstance
    ): BoardToken[] => {
      const effectiveAllowed =
        st.allowedChildTypes !== undefined ? st.allowedChildTypes : field.allowedTypes
      const allowedSet =
        effectiveAllowed !== undefined ? new Set<BoardTokenType>(effectiveAllowed) : null
      return visibleTokens
        .filter((cand) => {
          if (cand.id === containerToken.id) return false
          if (containerTokenIds.has(cand.id)) return false
          if (!cand.visible) return false
          if (allowedSet && !allowedSet.has(cand.type)) return false
          if (!evaluateTagFilterExpression(cand.tags, st.childTagFilter)) return false
          return isChildInsideContainer(cand, containerToken, domRects)
        })
        .sort((a, b) => {
          const ga = getTokenGridBounds(a)
          const gb = getTokenGridBounds(b)
          return ga.left !== gb.left ? ga.left - gb.left : ga.top - gb.top
        })
    }

    const computeChildStructs = (
      children: BoardToken[],
      field: StructFieldDef
    ): ResolvedContainerStructHit[] => {
      const byStructId = new Map<string, ResolvedContainerStructHit>()
      const filterSchemaId =
        field.containerTargetType === "struct" ? field.containerTargetSchemaId || "" : ""

      for (const ch of children) {
        const owner = tokenOwnerMap.get(ch.id)
        if (!owner) continue
        if (
          filterSchemaId &&
          !doesStructMatchTargetSchemaFilter(owner.struct, owner.schema, filterSchemaId)
        ) {
          continue
        }

        let hit = byStructId.get(owner.struct.id)
        if (!hit) {
          hit = {
            struct: owner.struct,
            schema: owner.schema,
            matchedTokens: []
          }
          byStructId.set(owner.struct.id, hit)
        }
        hit.matchedTokens.push(ch)
      }
      return Array.from(byStructId.values())
    }

    return storeData.structs.map((st: BoardStructInstance) => {
      const schema = schemaById.get(st.schemaId) || null
      const resolvedParts: Record<string, ResolvedStructPart> = {}

      const fields = schema ? schema.fields : []
      for (const field of fields) {
        const rawRefs = normalizePartRefs(st.parts?.[field.key])
        const targetType = field.targetType || "token"

        if (rawRefs.length === 0) {
          resolvedParts[field.key] = {
            field,
            status: "empty",
            ref: null,
            token: null,
            children: [],
            childStructs: [],
            items: []
          }
          continue
        }

        const resolvedItems: ResolvedPartItem[] = []

        if (targetType === "struct") {
          for (const ref of rawRefs) {
            if (!ref.structId) continue
            const targetStruct = structById.get(ref.structId) || null
            if (!targetStruct) continue
            resolvedItems.push({
              status: "active",
              ref,
              token: null,
              linkedStruct: targetStruct,
              children: [],
              childStructs: []
            })
          }
        } else {
          for (const ref of rawRefs) {
            if (!ref.tokenId) continue
            const liveToken = tokensById.get(ref.tokenId) || null
            if (!liveToken) {
              // Redux에 원본 데이터가 존재하는데 숨김(visible: false / active: false) 처리된 경우 -> 구조체에서 제외
              const rawEntity = rawById.get(ref.tokenId)
              if (rawEntity && !isRawTokenVisible(rawEntity)) {
                continue
              }
              // 장면 전환으로 사라진 마커 패널 등은 offscene 상태로 유지
              resolvedItems.push({
                status: "offscene",
                ref,
                token: null,
                children: [],
                childStructs: []
              })
              continue
            }

            const children = field.isContainer
              ? computeChildrenForContainer(liveToken, field, st)
              : []
            const childStructs = field.isContainer ? computeChildStructs(children, field) : []
            resolvedItems.push({
              status: "active",
              ref,
              token: liveToken,
              children,
              childStructs
            })
          }
        }

        if (resolvedItems.length === 0) {
          resolvedParts[field.key] = {
            field,
            status: "empty",
            ref: null,
            token: null,
            children: [],
            childStructs: [],
            items: []
          }
          continue
        }

        const firstActive = resolvedItems.find((it) => it.status === "active") || resolvedItems[0]
        const allChildren: BoardToken[] = []
        const seenChildIds = new Set<string>()
        const mergedChildStructsMap = new Map<string, ResolvedContainerStructHit>()

        for (const it of resolvedItems) {
          for (const ch of it.children) {
            if (!seenChildIds.has(ch.id)) {
              seenChildIds.add(ch.id)
              allChildren.push(ch)
            }
          }
          for (const hit of it.childStructs) {
            const existing = mergedChildStructsMap.get(hit.struct.id)
            if (!existing) {
              mergedChildStructsMap.set(hit.struct.id, {
                struct: hit.struct,
                schema: hit.schema,
                matchedTokens: [...hit.matchedTokens]
              })
            } else {
              for (const mt of hit.matchedTokens) {
                if (!existing.matchedTokens.some((x) => x.id === mt.id)) {
                  existing.matchedTokens.push(mt)
                }
              }
            }
          }
        }

        resolvedParts[field.key] = {
          field,
          status: resolvedItems.some((it) => it.status === "active") ? "active" : "offscene",
          ref: firstActive.ref,
          token: firstActive.token,
          children: allChildren,
          childStructs: Array.from(mergedChildStructsMap.values()),
          items: resolvedItems
        }
      }

      return {
        struct: st,
        schema,
        parts: resolvedParts
      }
    })
  },

  /**
   * 특정 보드 토큰이 현재 어느 구조체/필드에 소속되어 있는지 역추적합니다. (1:1 단일 소유권)
   */
  findTokenOwner: (
    tokenId: string,
    overrideData?: BoardStructStoreData
  ): { struct: BoardStructInstance; schema: BoardStructSchema | null; field: StructFieldDef } | null => {
    const storeData = overrideData || structs.loadStore()
    const schemaById = new Map<string, BoardStructSchema>()
    for (const s of storeData.schemas) schemaById.set(s.id, s)

    for (const st of storeData.structs) {
      const schema = schemaById.get(st.schemaId) || null
      if (!schema) continue
      for (const field of schema.fields) {
        if ((field.targetType || "token") !== "token") continue
        const refs = normalizePartRefs(st.parts?.[field.key])
        if (refs.some((r) => r.tokenId === tokenId)) {
          return { struct: st, schema, field }
        }
      }
    }
    return null
  },

  /**
   * 특정 구조체 1개를 현재 보드 상태와 결합하여 해석합니다.
   */
  resolveStruct: (structId: string): ResolvedBoardStruct | null => {
    const all = structs.resolveAll()
    return all.find((r) => r.struct.id === structId) || null
  },

  /**
   * 구조체에 직접 소속된 보드 토큰 ID 목록을 반환합니다.
   * (컨테이너 슬롯 내부의 임시 자식 토큰이나 참조 구조체는 제외)
   */
  getStructOwnedTokenIds: (
    structId: string,
    overrideData?: BoardStructStoreData
  ): string[] => {
    const storeData = overrideData || structs.loadStore()
    const st = storeData.structs.find((s) => s.id === structId)
    if (!st) return []
    const schema = storeData.schemas.find((sc) => sc.id === st.schemaId)
    const kind = resolveStructKind(st, schema)
    const fields = schema ? schema.fields : []

    const ids: string[] = []
    const seen = new Set<string>()
    for (const field of fields) {
      if ((field.targetType || "token") !== "token") continue
      if (kind === "overlay" && field.key === "target") continue
      for (const ref of normalizePartRefs(st.parts?.[field.key])) {
        if (ref.tokenId && !seen.has(ref.tokenId)) {
          seen.add(ref.tokenId)
          ids.push(ref.tokenId)
        }
      }
    }
    return ids
  },

  /**
   * 다중 태그 조건(AND/OR/제외)으로 보드 토큰(스크린/마커/캐릭터 포함)을 검색합니다.
   */
  findTokensByTags: (
    query: TagQueryOptions,
    options?: { includeHidden?: boolean; requireAnyTag?: boolean }
  ): BoardToken[] => {
    const all = structs.getNormalizedTokens(options?.includeHidden ?? true)
    return all.filter((tk) => {
      if (options?.requireAnyTag && (tk.tags?.length ?? 0) === 0) {
        return false
      }
      return matchesTagQuery(tk.tags, query)
    })
  },

  /**
   * 다중 태그 조건(AND/OR/제외)으로 구조체를 검색합니다.
   */
  findStructsByTags: (
    query: TagQueryOptions,
    options?: { requireAnyTag?: boolean }
  ): ResolvedBoardStruct[] => {
    const all = structs.resolveAll()
    return all.filter((res) => {
      const normalized = (res.struct.tags || []).map(normalizeTagName).filter(Boolean)
      if (options?.requireAnyTag && normalized.length === 0) {
        return false
      }
      return matchesTagQuery(normalized, query)
    })
  },

  /**
   * 최신 Redux 상태를 기준으로 대상 토큰들(roomItem, roomMarker, roomCharacter)의 태그를 안전하게 일괄 갱신합니다.
   */
  updateTokensTags: async (
    ops: TokenTagUpdateOp[]
  ): Promise<{ updatedCount: number }> => {
    if (!Array.isArray(ops) || ops.length === 0) {
      return { updatedCount: 0 }
    }

    const patchUpdates: Array<{ id: string; _type: string; data: Record<string, any> }> = []

    for (const op of ops) {
      if (!op?.tokenId) continue
      const raw = tokens.getById(op.tokenId)
      if (!raw || !isTaggableTokenType(raw._type)) continue

      const curText = getTokenTagSourceText({
        _type: raw._type,
        memo: raw.memo,
        text: raw.text,
        params: raw.params
      })
      let nextText = curText

      if (op.rename) {
        nextText = renameTagInText(nextText, op.rename.oldTag, op.rename.newTag)
      }
      if (op.tagsToAdd && op.tagsToAdd.length > 0) {
        nextText = addTagsToText(nextText, op.tagsToAdd)
      }
      if (op.tagsToRemove && op.tagsToRemove.length > 0) {
        nextText = removeTagsFromText(nextText, op.tagsToRemove)
      }

      if (nextText !== curText) {
        const patchData = buildTokenTagPatchData(raw._type, nextText, raw.params)
        if (patchData) {
          patchUpdates.push({
            id: raw.id || raw._id || op.tokenId,
            _type: raw._type,
            data: patchData
          })
        }
      }
    }

    if (patchUpdates.length > 0) {
      await tokens.patchBulk(patchUpdates)

      // // Firestore batch.commit() 직후 Redux 스냅샷 반영까지 짧게 대기하여 호출부 refresh가 구버전을 읽지 않도록 보장
      // const isSynced = () =>
      //   patchUpdates.every((u) => {
      //     const cur = tokens.getById(u.id)
      //     if (!cur) return true
      //     if (u._type === "roomItem") return cur.memo === u.data.memo
      //     if (u._type === "roomMarker") return cur.text === u.data.text
      //     if (u._type === "roomCharacter") {
      //       return (
      //         getCharacterTagsParamText(cur.params) ===
      //         getCharacterTagsParamText(u.data.params)
      //       )
      //     }
      //     return true
      //   })

      // for (let i = 0; i < 16 && !isSynced(); i++) {
      //   await new Promise((resolve) => setTimeout(resolve, 25))
      // }
    }

    return { updatedCount: patchUpdates.length }
  },

  /**
   * 구조체의 태그 변경분을 직접 소속 파츠 토큰(@tags, memo, text)에 단방향 동기화합니다.
   */
  syncStructTagsToTokens: async (
    structId: string,
    options: {
      tagsToAdd?: string[]
      tagsToRemove?: string[]
      targetTokenIds?: string[]
    }
  ): Promise<{ updatedCount: number }> => {
    const tokenIds = Array.isArray(options?.targetTokenIds)
      ? Array.from(new Set(options.targetTokenIds.filter(Boolean)))
      : structs.getStructOwnedTokenIds(structId)

    if (tokenIds.length === 0) return { updatedCount: 0 }

    const ops: TokenTagUpdateOp[] = tokenIds.map((tokenId) => ({
      tokenId,
      tagsToAdd: options.tagsToAdd,
      tagsToRemove: options.tagsToRemove
    }))

    return structs.updateTokensTags(ops)
  },

  /**
   * 지정된 컨테이너 슬롯 내부(90° 회전·여백·간격·최대 개수 반영)의 빈 칸에 토큰을 자동 배치합니다.
   */
  placeInContainer: async (
    structId: string,
    fieldKey: string,
    tokenId: string,
    options?: { itemIndex?: number; layoutOverride?: ContainerLayoutConfig; dryRun?: boolean }
  ): Promise<ContainerPlacementResult> => {
    const resolved = structs.resolveStruct(structId)
    if (!resolved) {
      return {
        placed: false,
        x: 0,
        y: 0,
        overflowed: false,
        reason: "대상 구조체를 찾을 수 없습니다.",
        quantizedAngle: 0
      }
    }

    const part = resolved.parts[fieldKey]
    if (!part || !part.field.isContainer) {
      return {
        placed: false,
        x: 0,
        y: 0,
        overflowed: false,
        reason: `'${fieldKey}' 필드는 컨테이너 슬롯이 아닙니다.`,
        quantizedAngle: 0
      }
    }

    const idx = typeof options?.itemIndex === "number" ? options.itemIndex : 0
    const activeItems = part.items.filter((it) => it.status === "active" && it.token)
    const targetItem =
      part.items[idx]?.status === "active" && part.items[idx]?.token
        ? part.items[idx]
        : activeItems[0]

    if (!targetItem?.token) {
      return {
        placed: false,
        x: 0,
        y: 0,
        overflowed: false,
        reason: "활성화된 컨테이너 토큰이 없습니다.",
        quantizedAngle: 0
      }
    }

    const rawTarget = tokens.getById(tokenId)
    if (!rawTarget) {
      return {
        placed: false,
        x: 0,
        y: 0,
        overflowed: false,
        reason: "배치할 토큰을 찾을 수 없습니다.",
        quantizedAngle: 0
      }
    }

    const targetToken = normalizeToken(rawTarget)
    const cfg = mergeContainerLayoutConfig(
      part.field.containerLayout,
      resolved.struct.containerLayoutOverrides?.[fieldKey],
      options?.layoutOverride
    )

    const geom = computeContainerGeometry(targetItem.token, cfg)
    const targetEff = getTokenEffectiveGridRect(targetToken)
    const otherChildren = targetItem.children.filter((c) => c.id !== targetToken.id)
    const exceededMaxItems = cfg.maxItems > 0 && otherChildren.length >= cfg.maxItems

    if (!exceededMaxItems) {
      const occupiedInside = otherChildren.map((ch) => getTokenEffectiveGridRect(ch))
      const slot = findFreeSlotInInnerRect(geom, targetEff.width, targetEff.height, occupiedInside)
      if (slot) {
        const coords = effectiveGridTopLeftToTokenCoords(targetToken, slot.left, slot.top)
        if (
          !options?.dryRun &&
          (Math.abs(targetToken.x - coords.x) >= 0.001 ||
            Math.abs(targetToken.y - coords.y) >= 0.001)
        ) {
          await tokens.patch(targetToken.id, { x: coords.x, y: coords.y })
        }
        return {
          placed: true,
          x: coords.x,
          y: coords.y,
          overflowed: false,
          quantizedAngle: geom.quantizedAngle,
          ...(geom.nonOrthogonalWarning ? { nonOrthogonalWarning: true } : {})
        }
      }
    }

    const reason = exceededMaxItems
      ? `컨테이너 최대 수용 개수(${cfg.maxItems}개)를 초과했습니다.`
      : "컨테이너 내부에 빈 슬롯 공간이 부족합니다."

    if (cfg.overflowPolicy === "adjacent") {
      const visibleOthers = structs
        .getNormalizedTokens(false)
        .filter((t) => t.id !== targetToken.id && t.id !== targetItem.token!.id)
        .map((t) => getTokenEffectiveGridRect(t))
      const adjSlot = findAdjacentOverflowSlot(
        geom,
        targetEff.width,
        targetEff.height,
        visibleOthers
      )
      const coords = effectiveGridTopLeftToTokenCoords(targetToken, adjSlot.left, adjSlot.top)
      if (
        !options?.dryRun &&
        (Math.abs(targetToken.x - coords.x) >= 0.001 ||
          Math.abs(targetToken.y - coords.y) >= 0.001)
      ) {
        await tokens.patch(targetToken.id, { x: coords.x, y: coords.y })
      }
      return {
        placed: true,
        x: coords.x,
        y: coords.y,
        overflowed: true,
        reason,
        quantizedAngle: geom.quantizedAngle,
        ...(geom.nonOrthogonalWarning ? { nonOrthogonalWarning: true } : {})
      }
    }

    return {
      placed: false,
      x: targetToken.x,
      y: targetToken.y,
      overflowed: true,
      reason,
      quantizedAngle: geom.quantizedAngle,
      ...(geom.nonOrthogonalWarning ? { nonOrthogonalWarning: true } : {})
    }
  },

  /**
   * 컨테이너 내부의 모든 자식 토큰을 여백·간격·진행 방향·90° 회전에 맞춰 일괄 재정렬합니다.
   */
  arrangeContainer: async (
    structId: string,
    fieldKey: string,
    options?: { itemIndex?: number; layoutOverride?: ContainerLayoutConfig }
  ): Promise<ContainerArrangeResult> => {
    const resolved = structs.resolveStruct(structId)
    if (!resolved) {
      return { arrangedCount: 0, overflowCount: 0, quantizedAngle: 0 }
    }

    const part = resolved.parts[fieldKey]
    if (!part || !part.field.isContainer) {
      return { arrangedCount: 0, overflowCount: 0, quantizedAngle: 0 }
    }

    const idx = typeof options?.itemIndex === "number" ? options.itemIndex : 0
    const activeItems = part.items.filter((it) => it.status === "active" && it.token)
    const targetItem =
      part.items[idx]?.status === "active" && part.items[idx]?.token
        ? part.items[idx]
        : activeItems[0]

    if (!targetItem?.token) {
      return { arrangedCount: 0, overflowCount: 0, quantizedAngle: 0 }
    }

    const cfg = mergeContainerLayoutConfig(
      part.field.containerLayout,
      resolved.struct.containerLayoutOverrides?.[fieldKey],
      options?.layoutOverride
    )

    const result = computeContainerArrangement(targetItem.token, targetItem.children, cfg)

    const updates = result.placements
      .filter((p) => p.token.x !== p.x || p.token.y !== p.y)
      .map((p) => ({
        id: p.token.id,
        _type: p.token.type,
        data: { x: p.x, y: p.y }
      }))

    if (updates.length > 0) {
      await tokens.patchBulk(updates)
    }

    return {
      arrangedCount: result.arrangedCount,
      overflowCount: result.overflowCount,
      quantizedAngle: result.geom.quantizedAngle,
      ...(result.geom.nonOrthogonalWarning ? { nonOrthogonalWarning: true } : {})
    }
  },

  /**
   * 기존 구조체의 현재 보드 토큰 구성을 원점(minX, minY) 대비 상대 좌표 스냅샷으로 저장해 템플릿을 생성합니다.
   */
  saveStructAsTemplate: async (
    structId: string,
    templateName?: string
  ): Promise<BoardStructTemplate> => {
    const storeData = structs.loadStore()
    const st = storeData.structs.find((s) => s.id === structId)
    if (!st) {
      throw new Error(`구조체 '${structId}'를 찾을 수 없습니다.`)
    }

    const schema = storeData.schemas.find((sc) => sc.id === st.schemaId) || null
    const fieldKeys: string[] = schema
      ? schema.fields
        .filter((f) => (f.targetType || "token") === "token")
        .map((f) => f.key)
      : Object.keys(st.parts || {})

    interface RawEntry {
      fieldKey: string
      type: BoardTokenType
      gx: number
      gy: number
      width: number
      height: number
      z: number
      angle?: number
      payload: Record<string, any>
    }

    const entriesByField = new Map<string, RawEntry[]>()
    const allEntries: RawEntry[] = []

    for (const fieldKey of fieldKeys) {
      const refs = normalizePartRefs(st.parts?.[fieldKey])
      const list: RawEntry[] = []
      for (const ref of refs) {
        if (!ref.tokenId) continue
        const raw = tokens.getById(ref.tokenId)
        if (!raw) continue

        const type = (raw._type || ref.tokenType || "roomItem") as BoardTokenType
        const charSize = typeof raw.size === "number" && raw.size > 0 ? raw.size : 4
        const width =
          typeof raw.width === "number" && raw.width > 0
            ? raw.width
            : type === "roomCharacter"
              ? charSize
              : 2
        const height =
          typeof raw.height === "number" && raw.height > 0
            ? raw.height
            : type === "roomCharacter"
              ? charSize
              : 2
        const rawX = typeof raw.x === "number" ? raw.x : 0
        const rawY = typeof raw.y === "number" ? raw.y : 0
        const gx = type === "roomCharacter" ? rawX / GRID_PX : rawX
        const gy = type === "roomCharacter" ? rawY / GRID_PX : rawY
        const z =
          typeof raw.z === "number" ? raw.z : typeof raw.zIndex === "number" ? raw.zIndex : 0
        const angle = typeof raw.angle === "number" ? raw.angle : undefined

        const entry: RawEntry = {
          fieldKey,
          type,
          gx,
          gy,
          width,
          height,
          z,
          angle,
          payload: extractTemplateTokenPayload(raw, type)
        }
        list.push(entry)
        allEntries.push(entry)
      }
      entriesByField.set(fieldKey, list)
    }

    const minX = allEntries.length > 0 ? Math.min(...allEntries.map((e) => e.gx)) : 0
    const minY = allEntries.length > 0 ? Math.min(...allEntries.map((e) => e.gy)) : 0

    const parts: StructTemplatePartSpec[] = fieldKeys.map((fieldKey) => {
      const list = entriesByField.get(fieldKey) || []
      const hasChar = list.some((e) => e.type === "roomCharacter")
      const hasCloneable = list.some(
        (e) => e.type === "roomItem" || e.type === "roomMarker" || e.type === "roomDeck"
      )
      const spawnMode: StructTemplatePartSpec["spawnMode"] = hasChar
        ? "character_prompt"
        : hasCloneable
          ? "clone"
          : "skip"

      const snapshots: StructTemplateTokenSnapshot[] = list.map((e) =>
        stripUndefined({
          type: e.type,
          dx: roundGridCoord(e.gx - minX),
          dy: roundGridCoord(e.gy - minY),
          width: e.width,
          height: e.height,
          z: e.z,
          angle: e.angle,
          payload: e.payload
        }) as StructTemplateTokenSnapshot
      )

      return {
        fieldKey,
        spawnMode,
        tokens: snapshots
      }
    })

    const template: BoardStructTemplate = stripUndefined({
      id: genEntityId("tpl"),
      name: (templateName || "").trim() || st.name,
      schemaId: st.schemaId,
      kind: st.kind,
      tags: Array.isArray(st.tags) && st.tags.length > 0 ? [...st.tags] : undefined,
      syncMovement: st.syncMovement,
      allowedChildTypes: Array.isArray(st.allowedChildTypes) ? [...st.allowedChildTypes] : undefined,
      childTagFilter: hasActiveTagFilter(st.childTagFilter)
        ? normalizeTagFilterExpression(st.childTagFilter)
        : undefined,
      extConfig:
        st.extConfig && Object.keys(st.extConfig).length > 0
          ? deepClone(st.extConfig)
          : undefined,
      containerLayoutOverrides:
        st.containerLayoutOverrides && Object.keys(st.containerLayoutOverrides).length > 0
          ? deepClone(st.containerLayoutOverrides)
          : undefined,
      parts,
      createdAt: Date.now()
    }) as BoardStructTemplate

    const nextStore: BoardStructStoreData = {
      ...storeData,
      templates: [...(storeData.templates || []), template]
    }
    await structs.saveStore(nextStore)

    return template
  },

  /**
   * 저장된 구조체 템플릿을 지정한 원점(originX, originY, 그리드 단위) 기준으로 보드에 묶음 소환하고
   * 새 BoardStructInstance를 #MBH_STRUCTS에 자동 등록 및 태그 동기화합니다.
   */
  spawnStructFromTemplate: async (
    templateId: string,
    options: SpawnStructFromTemplateOptions
  ): Promise<SpawnStructFromTemplateResult> => {
    const storeData = structs.loadStore()
    const tpl = (storeData.templates || []).find((t) => t.id === templateId)
    if (!tpl) {
      throw new Error(`템플릿 '${templateId}'를 찾을 수 없습니다.`)
    }

    const schema = storeData.schemas.find((sc) => sc.id === tpl.schemaId) || null
    const originX = typeof options?.originX === "number" && Number.isFinite(options.originX) ? options.originX : 0
    const originY = typeof options?.originY === "number" && Number.isFinite(options.originY) ? options.originY : 0

    const newParts: Record<string, BoardStructPartValue> = {}
    const createdTokenIds: string[] = []
    const linkedTokenIds: string[] = []
    const postPatchUpdates: Array<{ id: string; _type: string; data: Record<string, any> }> = []

    for (const partSpec of tpl.parts) {
      const field = schema?.fields.find((f) => f.key === partSpec.fieldKey)
      const isMultiple = !!field?.multiple || partSpec.tokens.length > 1

      if (partSpec.spawnMode === "skip" || partSpec.tokens.length === 0) {
        newParts[partSpec.fieldKey] = isMultiple ? [] : null
        continue
      }

      const partRefs: BoardStructPartRef[] = []

      for (const snap of partSpec.tokens) {
        const gx = roundGridCoord(originX + (typeof snap.dx === "number" ? snap.dx : 0))
        const gy = roundGridCoord(originY + (typeof snap.dy === "number" ? snap.dy : 0))
        const payload = snap.payload || {}

        if (snap.type === "roomCharacter") {
          const choice = options?.characterChoices?.[partSpec.fieldKey] || {
            mode: partSpec.spawnMode === "clone" ? "clone_new" : "leave_empty"
          }

          if (choice.mode === "leave_empty") {
            continue
          }

          if (choice.mode === "link_existing") {
            const existingId = choice.existingCharacterId
            if (!existingId) continue
            const existingChar = characters.getById(existingId) || tokens.getById(existingId)
            if (!existingChar) continue

            linkedTokenIds.push(existingId)
            if (choice.moveExistingToSlot) {
              postPatchUpdates.push({
                id: existingId,
                _type: "roomCharacter",
                data: {
                  x: Math.round(gx * GRID_PX),
                  y: Math.round(gy * GRID_PX)
                }
              })
            }

            partRefs.push({
              tokenId: existingId,
              tokenType: "roomCharacter",
              lastLabel: String(existingChar.name || payload.name || "").trim(),
              lastImageUrl: existingChar.iconUrl || payload.iconUrl
            })
            continue
          }

          if (choice.mode === "clone_new") {
            const charCreateData = stripUndefined({
              name: typeof payload.name === "string" ? payload.name : "",
              memo: typeof payload.memo === "string" ? payload.memo : "",
              color: typeof payload.color === "string" ? payload.color : "#888888",
              iconUrl: typeof payload.iconUrl === "string" ? payload.iconUrl : undefined,
              size: typeof payload.size === "number" && payload.size > 0 ? payload.size : snap.width || 4,
              status: Array.isArray(payload.status) ? deepClone(payload.status) : [],
              params: Array.isArray(payload.params) ? deepClone(payload.params) : [],
              faces: Array.isArray(payload.faces) ? deepClone(payload.faces) : [],
              commands: typeof payload.commands === "string" ? payload.commands : "",
              initiative: typeof payload.initiative === "number" ? payload.initiative : 0,
              secret: typeof payload.secret === "boolean" ? payload.secret : false,
              invisible: typeof payload.invisible === "boolean" ? payload.invisible : false,
              hideStatus: typeof payload.hideStatus === "boolean" ? payload.hideStatus : false,
              active: typeof payload.active === "boolean" ? payload.active : true,
              externalUrl: typeof payload.externalUrl === "string" ? payload.externalUrl : undefined,
              x: Math.round(gx * GRID_PX),
              y: Math.round(gy * GRID_PX),
              angle: typeof snap.angle === "number" ? snap.angle : 0
            })

            const newCharId = await characters.create(charCreateData)
            if (newCharId) {
              createdTokenIds.push(newCharId)
              postPatchUpdates.push({
                id: newCharId,
                _type: "roomCharacter",
                data: stripUndefined({
                  x: Math.round(gx * GRID_PX),
                  y: Math.round(gy * GRID_PX),
                  size: charCreateData.size,
                  angle: charCreateData.angle,
                  status: charCreateData.status,
                  params: charCreateData.params
                })
              })
              partRefs.push({
                tokenId: newCharId,
                tokenType: "roomCharacter",
                lastLabel: charCreateData.name || "",
                lastImageUrl: charCreateData.iconUrl
              })
            }
            continue
          }
        } else if (snap.type === "roomItem") {
          const itemPayload = stripUndefined({
            x: gx,
            y: gy,
            width: snap.width || 2,
            height: snap.height || 2,
            z: typeof snap.z === "number" ? snap.z : 0,
            angle: typeof snap.angle === "number" ? snap.angle : 0,
            name: typeof payload.name === "string" ? payload.name : undefined,
            memo: typeof payload.memo === "string" ? payload.memo : "",
            imageUrl: typeof payload.imageUrl === "string" ? payload.imageUrl : undefined,
            coverImageUrl: typeof payload.coverImageUrl === "string" ? payload.coverImageUrl : undefined,
            locked: typeof payload.locked === "boolean" ? payload.locked : false,
            freezed: typeof payload.freezed === "boolean" ? payload.freezed : false,
            visible: typeof payload.visible === "boolean" ? payload.visible : true,
            closed: typeof payload.closed === "boolean" ? payload.closed : false,
            active: typeof payload.active === "boolean" ? payload.active : true,
            owner: payload.owner !== undefined ? payload.owner : undefined,
            ownerName:
              payload.ownerName === null || typeof payload.ownerName === "string"
                ? payload.ownerName
                : undefined,
            clickAction:
              payload.clickAction && typeof payload.clickAction === "object"
                ? deepClone(payload.clickAction)
                : undefined
          })

          const newItemId = await tokens.create("roomItem", itemPayload)
          if (newItemId) {
            createdTokenIds.push(newItemId)
            postPatchUpdates.push({
              id: newItemId,
              _type: "roomItem",
              data: itemPayload
            })
            const rawLabel = String(payload.memo || payload.name || "").trim()
            partRefs.push({
              tokenId: newItemId,
              tokenType: "roomItem",
              lastLabel: stripTagsFromText(rawLabel) || rawLabel,
              lastImageUrl: payload.imageUrl || payload.coverImageUrl
            })
          }
        } else if (snap.type === "roomMarker") {
          const markerPayload = stripUndefined({
            x: gx,
            y: gy,
            width: snap.width || 2,
            height: snap.height || 2,
            z: typeof snap.z === "number" ? snap.z : 0,
            angle: typeof snap.angle === "number" ? snap.angle : 0,
            text: typeof payload.text === "string" ? payload.text : "",
            message: typeof payload.message === "string" ? payload.message : undefined,
            imageUrl: typeof payload.imageUrl === "string" ? payload.imageUrl : undefined,
            locked: typeof payload.locked === "boolean" ? payload.locked : false,
            freezed: typeof payload.freezed === "boolean" ? payload.freezed : false,
            color: typeof payload.color === "string" ? payload.color : undefined
          })

          const newMarkerId = await tokens.create("roomMarker", markerPayload)
          if (newMarkerId) {
            createdTokenIds.push(newMarkerId)
            postPatchUpdates.push({
              id: newMarkerId,
              _type: "roomMarker",
              data: markerPayload
            })
            const rawLabel = String(payload.text || "").trim()
            partRefs.push({
              tokenId: newMarkerId,
              tokenType: "roomMarker",
              lastLabel: stripTagsFromText(rawLabel) || rawLabel,
              lastImageUrl: payload.imageUrl
            })
          }
        } else if (snap.type === "roomDeck") {
          const isBagTpl =
            tpl.kind === "infinite_bag" || tpl.schemaId === BUILTIN_INFINITE_BAG_SCHEMA_ID
          let customItemsMap: Record<string, { imageUrl: string; memo: string }> = {}
          if (isBagTpl) {
            customItemsMap = reconcileInfiniteBagDeckItems({}, tpl.extConfig).nextItems
          } else if (payload.items && typeof payload.items === "object") {
            for (const rawCard of Object.values<any>(payload.items)) {
              if (!rawCard || typeof rawCard !== "object") continue
              customItemsMap[generateRandomId()] = {
                imageUrl: typeof rawCard.imageUrl === "string" ? rawCard.imageUrl : "",
                memo: typeof rawCard.memo === "string" ? rawCard.memo : ""
              }
            }
          }
          const deckPayload = {
            x: gx,
            y: gy,
            width: snap.width || 2,
            height: snap.height || 2,
            zIndex: typeof payload.zIndex === "number" ? payload.zIndex : typeof snap.z === "number" ? snap.z : 5,
            locked: typeof payload.locked === "boolean" ? payload.locked : false,
            freezed: typeof payload.freezed === "boolean" ? payload.freezed : false,
            coverImageUrl:
              typeof payload.coverImageUrl === "string" ? payload.coverImageUrl : null
          }
          const newDeckId = await decks.create(deckPayload, [], customItemsMap)
          if (newDeckId) {
            createdTokenIds.push(newDeckId)
            const firstImg =
              deckPayload.coverImageUrl ||
              Object.values(customItemsMap)[0]?.imageUrl ||
              undefined
            partRefs.push({
              tokenId: newDeckId,
              tokenType: "roomDeck",
              lastLabel: tpl.name,
              lastImageUrl: firstImg
            })
          }
        }
      }

      newParts[partSpec.fieldKey] = isMultiple ? partRefs : partRefs[0] || null
    }

    if (postPatchUpdates.length > 0) {
      await tokens.patchBulk(postPatchUpdates)
    }

    const sameSchemaCount = storeData.structs.filter((s) => s.schemaId === tpl.schemaId).length
    const newStruct: BoardStructInstance = stripUndefined({
      id: genEntityId("struct"),
      schemaId: tpl.schemaId,
      kind: tpl.kind,
      name: (options?.name || "").trim() || `${tpl.name} ${sameSchemaCount + 1}`,
      parts: newParts,
      tags: Array.isArray(tpl.tags) && tpl.tags.length > 0 ? [...tpl.tags] : undefined,
      syncMovement: tpl.syncMovement,
      allowedChildTypes: Array.isArray(tpl.allowedChildTypes)
        ? [...tpl.allowedChildTypes]
        : undefined,
      childTagFilter: hasActiveTagFilter(tpl.childTagFilter)
        ? normalizeTagFilterExpression(tpl.childTagFilter)
        : undefined,
      extConfig:
        tpl.extConfig && Object.keys(tpl.extConfig).length > 0
          ? deepClone(tpl.extConfig)
          : undefined,
      containerLayoutOverrides:
        tpl.containerLayoutOverrides && Object.keys(tpl.containerLayoutOverrides).length > 0
          ? deepClone(tpl.containerLayoutOverrides)
          : undefined,
      updatedAt: Date.now()
    }) as BoardStructInstance

    const nextStore: BoardStructStoreData = {
      ...storeData,
      structs: [...storeData.structs, newStruct]
    }
    await structs.saveStore(nextStore)

    // 템플릿에 태그가 있고 applyTags !== false인 경우 즉시 구조체->소속 파츠 단방향 태그 동기화 적용
    const allTargetIds = Array.from(new Set([...createdTokenIds, ...linkedTokenIds]))
    if (tpl.tags && tpl.tags.length > 0 && options?.applyTags !== false && allTargetIds.length > 0) {
      // 새로 생성된 토큰이 Redux 스냅샷에 반영될 때까지 짧게 대기
      for (let attempt = 0; attempt < 15; attempt++) {
        const allReady = allTargetIds.every((id) => !!tokens.getById(id))
        if (allReady) break
        await sleep(40)
      }
      await structs.syncStructTagsToTokens(newStruct.id, {
        tagsToAdd: tpl.tags,
        targetTokenIds: allTargetIds
      })
    }

    return {
      structId: newStruct.id,
      createdTokenIds,
      linkedTokenIds
    }
  },

  /**
   * 특정 보드 토큰(item / marker / character / deck / dice)을 소유하거나 부착 중인 확장 오브젝트 목록을 반환합니다.
   */
  findOwnerObjectsOfToken: (tokenId: string): TokenOwnerObjectHit[] => {
    if (!tokenId) return []
    const storeData = structs.loadStore()
    const schemaById = new Map<string, BoardStructSchema>()
    for (const sc of storeData.schemas || []) {
      schemaById.set(sc.id, sc)
    }

    const hits: TokenOwnerObjectHit[] = []
    for (const st of storeData.structs || []) {
      const schema = schemaById.get(st.schemaId) || null
      const kind = resolveStructKind(st, schema)
      const fields = schema ? schema.fields : []
      for (const field of fields) {
        if ((field.targetType || "token") !== "token") continue
        if (kind === "overlay" && field.key === "target") continue
        const refs = normalizePartRefs(st.parts?.[field.key])
        if (refs.some((r) => r.tokenId === tokenId)) {
          hits.push({
            structId: st.id,
            name: st.name,
            kind,
            schemaId: st.schemaId,
            fieldKey: field.key,
            isContainer: !!field.isContainer
          })
          break
        }
      }
    }
    return hits
  },

  /**
   * 확장 오브젝트를 삭제(연결만 해제 또는 소속 토큰까지 함께 삭제)하고 댕글링 포인터 및 구조체 태그를 정리합니다.
   */
  deleteStructWithMode: async (
    structId: string,
    mode: "unlink_only" | "delete_tokens" = "unlink_only"
  ): Promise<{ deletedStructIds: string[]; deletedTokenCount: number }> => {
    const storeData = structs.loadStore()
    const target = storeData.structs.find((s) => s.id === structId)
    if (!target) {
      return { deletedStructIds: [], deletedTokenCount: 0 }
    }

    const ownedTokenIds = structs.getStructOwnedTokenIds(structId, storeData)
    const { nextStore, deletedIds, tagCleanupOps } = purgeDeletedStructsAndRefs(storeData, [
      structId
    ])

    await structs.saveStore(nextStore)

    let deletedTokenCount = 0
    if (mode === "delete_tokens" && ownedTokenIds.length > 0) {
      for (const tid of ownedTokenIds) {
        const raw = tokens.getById(tid)
        if (!raw) continue
        try {
          if (raw._type === "roomCharacter") {
            await characters.delete(tid)
          } else {
            await tokens.delete(tid)
          }
          deletedTokenCount++
        } catch (err) {
          console.warn(`[MBH Structs] 소속 토큰 삭제 실패(${tid}):`, err)
        }
      }
    } else {
      // 플로팅 텍스트 연결 해제 시 기준 스크린 토큰의 ownerName과 clickAction을 null로 초기화
      const deletedSet = new Set(deletedIds)
      for (const deletedSt of storeData.structs) {
        if (!deletedSet.has(deletedSt.id)) continue
        const sc = storeData.schemas.find((x) => x.id === deletedSt.schemaId) || null
        if (resolveStructKind(deletedSt, sc) !== "floating_text") continue
        const panelRef = normalizePartRefs(deletedSt.parts?.panel)[0]
        if (!panelRef?.tokenId) continue
        const rawPanel = tokens.getById(panelRef.tokenId)
        if (rawPanel && rawPanel._type === "roomItem") {
          try {
            await tokens.patch(panelRef.tokenId, {
              ownerName: null,
              clickAction: null
            })
          } catch (err) {
            console.warn(`[MBH Structs] 플로팅 텍스트 해제 초기화 실패(${panelRef.tokenId}):`, err)
          }
        }
      }

      if (tagCleanupOps.length > 0) {
        await structs.updateTokensTags(tagCleanupOps)
      }
    }

    return {
      deletedStructIds: deletedIds,
      deletedTokenCount
    }
  },

  /**
   * 스티커(overlay)를 대상 토큰에 부착하거나 해제하고, 부착 시 설명란(memo/text)과 clickAction을 복사합니다.
   */
  attachOverlayToTarget: async (
    overlayStructId: string,
    targetTokenId: string | null
  ): Promise<{ attached: boolean; targetId: string | null; reason?: string }> => {
    const storeData = structs.loadStore()
    const st = storeData.structs.find((s) => s.id === overlayStructId)
    if (!st) {
      return { attached: false, targetId: null, reason: "대상 스티커 오브젝트를 찾을 수 없습니다." }
    }
    const schema = storeData.schemas.find((sc) => sc.id === st.schemaId) || null
    if (resolveStructKind(st, schema) !== "overlay") {
      return { attached: false, targetId: null, reason: "스티커(overlay) 오브젝트가 아닙니다." }
    }

    if (!targetTokenId) {
      const nextStore: BoardStructStoreData = {
        ...storeData,
        structs: storeData.structs.map((s) =>
          s.id === overlayStructId
            ? { ...s, parts: { ...(s.parts || {}), target: null }, updatedAt: Date.now() }
            : s
        )
      }
      await structs.saveStore(nextStore)
      return { attached: false, targetId: null }
    }

    const stickerRef = normalizePartRefs(st.parts?.sticker)[0]
    if (!stickerRef?.tokenId) {
      return { attached: false, targetId: null, reason: "스티커 본체 토큰이 지정되어 있지 않습니다." }
    }
    if (stickerRef.tokenId === targetTokenId) {
      return { attached: false, targetId: null, reason: "자기 자신에게는 부착할 수 없습니다." }
    }

    // 스티커끼리 부착 금지
    const allStickerIds = new Set<string>()
    for (const item of storeData.structs) {
      const sc = storeData.schemas.find((x) => x.id === item.schemaId) || null
      if (resolveStructKind(item, sc) !== "overlay") continue
      for (const r of normalizePartRefs(item.parts?.sticker)) {
        if (r.tokenId) allStickerIds.add(r.tokenId)
      }
    }
    if (allStickerIds.has(targetTokenId)) {
      return { attached: false, targetId: null, reason: "스티커끼리는 서로 부착할 수 없습니다." }
    }

    const rawSticker = tokens.getById(stickerRef.tokenId)
    const rawTarget = tokens.getById(targetTokenId)
    if (!rawSticker || !rawTarget) {
      return { attached: false, targetId: null, reason: "보드에서 스티커 또는 타겟 토큰을 찾지 못했습니다." }
    }
    if (
      (rawSticker._type !== "roomItem" && rawSticker._type !== "roomMarker") ||
      rawSticker._type !== rawTarget._type
    ) {
      return {
        attached: false,
        targetId: null,
        reason: "스크린 스티커는 스크린 토큰에, 마커 스티커는 마커 패널에만 부착할 수 있습니다."
      }
    }

    const normTarget = normalizeToken(rawTarget)
    const targetRef: BoardStructPartRef = {
      tokenId: targetTokenId,
      tokenType: rawTarget._type,
      lastLabel: normTarget.label || targetTokenId.slice(0, 6),
      lastImageUrl: normTarget.imageUrl
    }

    const nextStore: BoardStructStoreData = {
      ...storeData,
      structs: storeData.structs.map((s) =>
        s.id === overlayStructId
          ? { ...s, parts: { ...(s.parts || {}), target: targetRef }, updatedAt: Date.now() }
          : s
      )
    }
    await structs.saveStore(nextStore)

    const cfg = resolveOverlayExtConfig(st.extConfig)
    const patchData: Record<string, any> = {}

    // 타겟 기준 오프셋 위치 스냅
    const nextX = Math.round(((rawTarget.x ?? 0) + cfg.offsetX) * 1000) / 1000
    const nextY = Math.round(((rawTarget.y ?? 0) + cfg.offsetY) * 1000) / 1000
    if (
      Math.abs((rawSticker.x ?? 0) - nextX) >= 0.001 ||
      Math.abs((rawSticker.y ?? 0) - nextY) >= 0.001
    ) {
      expectProgrammaticTokenMove(stickerRef.tokenId, nextX, nextY)
      patchData.x = nextX
      patchData.y = nextY
    }

    // 타겟의 active(화면에 표시 여부) 따라가기
    if (rawSticker._type === "roomItem") {
      const targetActive = rawTarget.active !== false
      const stickerActive = rawSticker.active !== false
      if (stickerActive !== targetActive) {
        expectProgrammaticTokenActive(stickerRef.tokenId, targetActive)
        patchData.active = targetActive
      }
    }

    if (cfg.copyDescription) {
      if (rawSticker._type === "roomItem") {
        const nextMemo = typeof rawTarget.memo === "string" ? rawTarget.memo : ""
        if ((rawSticker.memo ?? "") !== nextMemo) patchData.memo = nextMemo
      } else if (rawSticker._type === "roomMarker") {
        const nextText = typeof rawTarget.text === "string" ? rawTarget.text : ""
        if ((rawSticker.text ?? "") !== nextText) patchData.text = nextText
      }
    }
    if (cfg.copyClickAction) {
      const nextAction = rawTarget.clickAction !== undefined ? rawTarget.clickAction : null
      const curAction = rawSticker.clickAction !== undefined ? rawSticker.clickAction : null
      const sameAction =
        curAction === nextAction ||
        (curAction != null &&
          nextAction != null &&
          JSON.stringify(curAction) === JSON.stringify(nextAction))
      if (!sameAction) {
        patchData.clickAction = nextAction
      }
    }
    if (Object.keys(patchData).length > 0) {
      await tokens.patch(stickerRef.tokenId, patchData)
    }

    return { attached: true, targetId: targetTokenId }
  },

  /**
   * 부착된 스티커에 타겟 기준 오프셋(offsetX, offsetY)을 즉시 보드 좌표로 반영합니다.
   */
  applyOverlayOffset: async (
    overlayStructId: string,
    offsetX: number,
    offsetY: number
  ): Promise<{ moved: boolean }> => {
    const storeData = structs.loadStore()
    const st = storeData.structs.find((s) => s.id === overlayStructId)
    if (!st) return { moved: false }
    const stickerRef = normalizePartRefs(st.parts?.sticker)[0]
    const targetRef = normalizePartRefs(st.parts?.target)[0]
    if (!stickerRef?.tokenId || !targetRef?.tokenId) return { moved: false }

    const rawSticker = tokens.getById(stickerRef.tokenId)
    const rawTarget = tokens.getById(targetRef.tokenId)
    if (!rawSticker || !rawTarget) return { moved: false }

    const safeOx = Number.isFinite(offsetX) ? offsetX : 0
    const safeOy = Number.isFinite(offsetY) ? offsetY : 0
    const nextX = Math.round(((rawTarget.x ?? 0) + safeOx) * 1000) / 1000
    const nextY = Math.round(((rawTarget.y ?? 0) + safeOy) * 1000) / 1000
    if (
      Math.abs((rawSticker.x ?? 0) - nextX) < 0.001 &&
      Math.abs((rawSticker.y ?? 0) - nextY) < 0.001
    ) {
      return { moved: false }
    }

    expectProgrammaticTokenMove(stickerRef.tokenId, nextX, nextY)
    await tokens.patch(stickerRef.tokenId, { x: nextX, y: nextY })
    return { moved: true }
  },

  /**
   * 라벨(floating_text) 오브젝트의 기준 스크린 토큰에 owner: null, 단일 줄 ownerName,
   * 그리고 모두가 편집 가능하도록 clickAction(type === "message")을 적용합니다.
   */
  setFloatingText: async (
    structId: string,
    text: string | null
  ): Promise<{ ok: boolean; ownerName: string | null; reason?: string }> => {
    const storeData = structs.loadStore()
    const st = storeData.structs.find((s) => s.id === structId)
    if (!st) {
      return { ok: false, ownerName: null, reason: "라벨 오브젝트를 찾을 수 없습니다." }
    }
    const schema = storeData.schemas.find((sc) => sc.id === st.schemaId) || null
    if (resolveStructKind(st, schema) !== "floating_text") {
      return { ok: false, ownerName: null, reason: "라벨 오브젝트가 아닙니다." }
    }

    const panelRef = normalizePartRefs(st.parts?.panel)[0]
    if (!panelRef?.tokenId) {
      return { ok: false, ownerName: null, reason: "기준 스크린 토큰이 지정되어 있지 않습니다." }
    }
    const raw = tokens.getById(panelRef.tokenId)
    if (!raw || raw._type !== "roomItem") {
      return { ok: false, ownerName: null, reason: "보드에서 기준 스크린 토큰을 찾지 못했습니다." }
    }

    const clean = sanitizeFloatingTextSingleLine(text)
    const nextOwnerName = clean.length > 0 ? clean : null
    const patchData: Record<string, any> = {
      owner: null,
      ownerName: nextOwnerName
    }
    if (raw.closed === true) {
      patchData.closed = false
    }
    if (!raw.clickAction || typeof raw.clickAction !== "object" || raw.clickAction.type !== "message") {
      patchData.clickAction = { type: "message", text: "" }
    }

    await tokens.patch(panelRef.tokenId, patchData)
    return { ok: true, ownerName: nextOwnerName }
  },

  /**
   * 스크린 패널 <-> 마커 패널 전환으로 토큰 ID와 타입이 변경될 때 구조체 참조를 안전하게 이관합니다.
   */
  migrateConvertedTokens: async (
    conversions: Array<{
      oldId: string
      newId: string
      newType: "roomItem" | "roomMarker"
      label?: string
      imageUrl?: string
    }>
  ): Promise<void> => {
    if (!Array.isArray(conversions) || conversions.length === 0) return

    const convMap = new Map(conversions.map((c) => [c.oldId, c]))
    const storeData = structs.loadStore()
    if (!storeData.structs || storeData.structs.length === 0) return

    const schemaById = new Map<string, BoardStructSchema>()
    for (const sc of storeData.schemas || []) {
      schemaById.set(sc.id, sc)
    }

    let changed = false
    const updatedStructs = storeData.structs.map((st) => {
      const schema = schemaById.get(st.schemaId) || null
      const kind = resolveStructKind(st, schema)
      const nextParts: Record<string, BoardStructPartValue> = { ...(st.parts || {}) }
      let stChanged = false

      for (const [fieldKey, val] of Object.entries(nextParts)) {
        const field = schema?.fields.find((f) => f.key === fieldKey)
        if (field && (field.targetType || "token") !== "token") continue

        const refs = normalizePartRefs(val)
        if (!refs.some((r) => !!r.tokenId && convMap.has(r.tokenId))) continue

        const nextRefs: BoardStructPartRef[] = []
        for (const r of refs) {
          const conv = r.tokenId ? convMap.get(r.tokenId) : undefined
          if (!conv) {
            nextRefs.push(r)
            continue
          }

          stChanged = true
          // 라벨(floating_text) 및 기록자(recorder)는 스크린 토큰 전용이므로 마커 전환 시 연결 해제
          if ((kind === "floating_text" || kind === "recorder") && conv.newType !== "roomItem") {
            continue
          }
          if (field?.allowedTypes && !field.allowedTypes.includes(conv.newType)) {
            continue
          }

          nextRefs.push({
            ...r,
            tokenId: conv.newId,
            tokenType: conv.newType,
            ...(conv.label !== undefined ? { lastLabel: conv.label } : {}),
            ...(conv.imageUrl !== undefined ? { lastImageUrl: conv.imageUrl } : {})
          })
        }

        const isMultiple = field ? !!field.multiple : Array.isArray(val)
        nextParts[fieldKey] = isMultiple ? nextRefs : nextRefs[0] || null
      }

      // 스티커(overlay)는 스티커 본체와 부착 타겟의 타입이 같아야 하므로 불일치 시 부착 해제
      if (stChanged && kind === "overlay") {
        const stickerRef = normalizePartRefs(nextParts.sticker)[0]
        const targetRef = normalizePartRefs(nextParts.target)[0]
        if (
          stickerRef?.tokenType &&
          targetRef?.tokenType &&
          stickerRef.tokenType !== targetRef.tokenType
        ) {
          nextParts.target = null
        }
      }

      if (!stChanged) return st
      changed = true
      return {
        ...st,
        parts: nextParts,
        updatedAt: Date.now()
      }
    })

    if (!changed) return

    const workingStore: BoardStructStoreData = {
      ...storeData,
      structs: updatedStructs
    }
    const { store: stState, roomId } = getServices()
    const state = stState.getState()
    const aliveIds = new Set<string>(
      tokens.getAll().map((t: any) => t.id || t._id).filter(Boolean)
    )
    for (const c of conversions) {
      aliveIds.add(c.newId)
    }
    const sceneMarkerIds = collectSceneMarkerIds(state)
    const emptyIds = collectEmptyAutoDeleteStructIds(workingStore, aliveIds, sceneMarkerIds)
    const { nextStore } = purgeDeletedStructsAndRefs(workingStore, emptyIds)
    await structs.saveStore(nextStore)

    window.dispatchEvent(new CustomEvent("mbh:structs-auto-changed", { detail: { migrated: true } }))
    window.postMessage(
      { source: "MBH_MAIN_EVENT", type: "mbh:structs-auto-changed", migrated: true },
      "*"
    )
  },

  /**
   * 화면 좌표(clientX, clientY) 아래에 있는 코코포리아 보드 토큰과 화면 bounding rect를 반환합니다.
   */
  /**
   * 선택된 시드 토큰들로부터 오브젝트별 복제 확장 규칙을 적용한 클립보드 번들(ccfTokenBundle)을 생성합니다.
   */
  prepareCloneBundle: (seedTokenIds: string[]): CcfTokenBundle => {
    return buildCloneBundleInternal(seedTokenIds)
  },

  /**
   * 클립보드 번들(ccfTokenBundle)의 토큰들과 소속 확장 오브젝트들을 지정한 그리드 기준점(origin)에 원자적으로 복제 생성합니다. (방 간 복사 지원)
   */
  spawnCloneBundle: async (
    bundle: CcfTokenBundle,
    origin: { x: number; y: number }
  ): Promise<SpawnCloneBundleResult> => {
    const ox = typeof origin?.x === "number" && Number.isFinite(origin.x) ? origin.x : 0
    const oy = typeof origin?.y === "number" && Number.isFinite(origin.y) ? origin.y : 0
    return executeCloneSpawn({
      bundle,
      originX: ox,
      originY: oy
    })
  },

  /**
   * 바닐라 코코포리아 '복제' 액션으로 단일 토큰(duplicatedTokenId)이 이미 생성된 직후,
   * 원본 토큰(sourceTokenId)의 확장 오브젝트 규칙에 따라 나머지 피어 토큰과 새 확장 오브젝트를 완성합니다.
   */
  replicateVanillaDuplicate: async (
    sourceTokenId: string,
    duplicatedTokenId: string
  ): Promise<SpawnCloneBundleResult> => {
    const srcRaw = tokens.getById(sourceTokenId)
    const dupRaw = tokens.getById(duplicatedTokenId)
    if (!srcRaw || !dupRaw) {
      return {
        createdTokenIds: [],
        createdStructIds: [],
        createdTokenCount: 0,
        createdStructCount: 0
      }
    }

    const srcGrid = rawTokenToGridCoords(srcRaw)
    const dupGrid = rawTokenToGridCoords(dupRaw)
    const bundle = buildCloneBundleInternal([sourceTokenId], srcGrid)

    // 복제할 확장 오브젝트가 전혀 없는 경우(일반 토큰 또는 커스텀 스키마 단독 멤버) 아무것도 하지 않음
    if (!bundle.structs || bundle.structs.length === 0) {
      return {
        createdTokenIds: [],
        createdStructIds: [],
        createdTokenCount: 0,
        createdStructCount: 0
      }
    }

    const isSameOrigin =
      Math.abs(dupGrid.gx - srcGrid.gx) < 0.001 &&
      Math.abs(dupGrid.gy - srcGrid.gy) < 0.001

    return executeCloneSpawn({
      bundle,
      originX: dupGrid.gx,
      originY: dupGrid.gy,
      preExistingMap: new Map<string, string>([[sourceTokenId, duplicatedTokenId]]),
      markClonedTraysAtOrigin: isSameOrigin
    })
  },

  /**
   * 기존 스크린/마커 패널(roomItem | roomMarker)을 덱(roomDeck)으로 변환하거나 새 무한 가방용 덱을 생성합니다.
   * - sourceTokenId가 주어지면 해당 토큰과 동일한 위치·크기·잠금 상태의 덱을 생성하고 원본 토큰을 삭제합니다.
   */
  createInfiniteBagDeck: async (params: {
    sourceTokenId?: string
    spawnNew?: {
      x: number
      y: number
      width: number
      height: number
      imageUrl: string
      memo?: string
      coverImageUrl?: string | null
    }
    mode?: InfiniteBagMode
    outputType?: InfiniteBagOutputType
    extraTemplates?: Array<{ imageUrl: string; memo?: string }>
  }): Promise<{
    deckId: string
    width: number
    height: number
    imageUrl: string
    coverImageUrl: string | null
    label: string
    extConfig: InfiniteBagExtConfig
  }> => {
    let x = 0
    let y = 0
    let width = 2
    let height = 2
    let zIndex = 5
    let locked = false
    let freezed = false
    let firstImageUrl = ""
    let firstMemo = ""
    let coverImageUrl: string | null = null
    let sourceIdToDelete: string | null = null
    let detectedOutputType: InfiniteBagOutputType = "roomItem"

    if (params.sourceTokenId) {
      const raw = tokens.getById(params.sourceTokenId)
      if (!raw) {
        throw new Error("대상 토큰을 찾을 수 없습니다.")
      }
      if (raw._type !== "roomItem" && raw._type !== "roomMarker") {
        throw new Error("스크린 패널 또는 마커 패널만 무한 가방으로 변환할 수 있습니다.")
      }
      x = typeof raw.x === "number" && Number.isFinite(raw.x) ? raw.x : 0
      y = typeof raw.y === "number" && Number.isFinite(raw.y) ? raw.y : 0
      width = typeof raw.width === "number" && raw.width > 0 ? raw.width : 2
      height = typeof raw.height === "number" && raw.height > 0 ? raw.height : 2
      zIndex = typeof raw.z === "number" ? raw.z : 5
      locked = !!raw.locked
      freezed = !!raw.freezed
      firstImageUrl = typeof raw.imageUrl === "string" ? raw.imageUrl : ""
      if (raw._type === "roomMarker") {
        firstMemo = typeof raw.text === "string" ? raw.text : ""
        coverImageUrl = firstImageUrl || null
        detectedOutputType = "roomMarker"
      } else {
        firstMemo = typeof raw.memo === "string" ? raw.memo : ""
        coverImageUrl =
          typeof raw.coverImageUrl === "string" && raw.coverImageUrl.trim()
            ? raw.coverImageUrl
            : firstImageUrl || null
        detectedOutputType = "roomItem"
      }
      sourceIdToDelete = params.sourceTokenId
    } else if (params.spawnNew) {
      const sp = params.spawnNew
      x = typeof sp.x === "number" && Number.isFinite(sp.x) ? sp.x : 0
      y = typeof sp.y === "number" && Number.isFinite(sp.y) ? sp.y : 0
      width = typeof sp.width === "number" && sp.width > 0 ? sp.width : 2
      height = typeof sp.height === "number" && sp.height > 0 ? sp.height : 2
      firstImageUrl = typeof sp.imageUrl === "string" ? sp.imageUrl : ""
      firstMemo = typeof sp.memo === "string" ? sp.memo : ""
      coverImageUrl =
        sp.coverImageUrl !== undefined
          ? sp.coverImageUrl
          : firstImageUrl || null
    } else {
      throw new Error("무한 가방 생성을 위한 기준 토큰 또는 소환 정보가 필요합니다.")
    }

    const mode: InfiniteBagMode = params.mode === "pool" ? "pool" : "single"
    const outputType: InfiniteBagOutputType =
      params.outputType === "roomMarker" || params.outputType === "roomItem"
        ? params.outputType
        : detectedOutputType
    const templates: InfiniteBagItemTemplate[] = [
      {
        id: genInfiniteBagTemplateId(),
        imageUrl: firstImageUrl,
        memo: firstMemo
      }
    ]
    if (mode === "pool" && Array.isArray(params.extraTemplates)) {
      for (const ex of params.extraTemplates) {
        if (!ex) continue
        templates.push({
          id: genInfiniteBagTemplateId(),
          imageUrl: typeof ex.imageUrl === "string" ? ex.imageUrl : "",
          memo: typeof ex.memo === "string" ? ex.memo : ""
        })
      }
    }

    const extConfig: InfiniteBagExtConfig = {
      mode,
      outputType,
      width,
      height,
      templates
    }
    const initialItems = reconcileInfiniteBagDeckItems({}, extConfig).nextItems
    const deckId = await decks.create(
      {
        x,
        y,
        width,
        height,
        zIndex,
        locked,
        freezed,
        coverImageUrl
      },
      [],
      initialItems
    )
    if (!deckId) {
      throw new Error("무한 가방 덱을 생성하지 못했습니다.")
    }

    if (sourceIdToDelete) {
      await tokens.delete(sourceIdToDelete)
    }

    const cleanLabel = stripTagsFromText(firstMemo) || firstMemo.trim()
    return {
      deckId,
      width,
      height,
      imageUrl: firstImageUrl,
      coverImageUrl,
      label: cleanLabel,
      extConfig
    }
  },

  /**
   * 지정된 무한 가방(structId)의 extConfig에 맞추어 덱 카드 목록을 즉시 재동기화합니다.
   */
  reconcileInfiniteBag: async (
    structId: string,
    overrideExtConfig?: Record<string, any>
  ): Promise<{ updated: boolean; cardCount: number }> => {
    const storeData = structs.loadStore()
    const st = storeData.structs.find((s) => s.id === structId)
    if (!st) return { updated: false, cardCount: 0 }
    const panelRef = normalizePartRefs(st.parts?.panel)[0]
    if (!panelRef?.tokenId) return { updated: false, cardCount: 0 }
    const rawDeck = decks.getById(panelRef.tokenId)
    if (!rawDeck) return { updated: false, cardCount: 0 }

    const cfg = resolveInfiniteBagExtConfig(overrideExtConfig ?? st.extConfig)
    const res = reconcileInfiniteBagDeckItems(rawDeck.items || {}, cfg)
    const cardCount = Object.keys(res.nextItems).length
    if (!res.changed) {
      return { updated: false, cardCount }
    }
    await decks.update(panelRef.tokenId, {
      items: res.nextItems,
      updatedAt: Date.now()
    })
    return { updated: true, cardCount }
  },

  getTokenAtPoint: (clientX: number, clientY: number): HoveredTokenHit | null => {
    const elements = document.elementsFromPoint(clientX, clientY) as HTMLElement[]
    for (const el of elements) {
      if (!el) continue
      if (el.closest?.("#mb-struct-root, #mb-struct-picker-banner, #mb-struct-hover-box")) {
        continue
      }

      const itemId = findItemIdFromDom(el)
      if (!itemId) continue

      const raw = tokens.getById(itemId)
      if (!raw || !isRawTokenVisible(raw)) continue

      let boxEl: HTMLElement = el
      let cur: HTMLElement | null = el.parentElement
      while (cur && cur !== document.body) {
        const parentId = findItemIdFromDom(cur)
        if (parentId !== itemId) break
        const r = cur.getBoundingClientRect()
        if (r.width > 0 && r.height > 0 && r.width < window.innerWidth * 0.9) {
          boxEl = cur
        }
        cur = cur.parentElement
      }

      const rect = boxEl.getBoundingClientRect()
      return {
        token: normalizeToken(raw),
        rect: {
          left: rect.left,
          top: rect.top,
          width: rect.width,
          height: rect.height
        }
      }
    }
    return null
  }
}
