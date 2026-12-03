import {
  computeContainerArrangement,
  computeContainerGeometry,
  effectiveGridTopLeftToTokenCoords,
  findAdjacentOverflowSlot,
  findFreeSlotInInnerRect,
  getTokenEffectiveGridRect,
  mergeContainerLayoutConfig
} from "~utils/container-layout"
import { findItemIdFromDom } from "~utils/main/token"
import {
  addTagsToText,
  buildTokenTagPatchData,
  extractTagsFromText,
  getCharacterTagsParamText,
  getTokenTagSourceText,
  isTaggableTokenType,
  matchesTagQuery,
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
  BoardToken,
  BoardTokenType,
  ContainerArrangeResult,
  ContainerLayoutConfig,
  ContainerPlacementResult,
  HoveredTokenHit,
  ResolvedBoardStruct,
  ResolvedContainerStructHit,
  ResolvedPartItem,
  ResolvedStructPart,
  StructFieldDef,
  TagQueryOptions,
  TokenTagUpdateOp
} from "~utils/types"

import { getServices } from "../hijack"
import { notes } from "./notes"
import { tokens } from "./tokens"

export const STRUCT_NOTE_NAME = "#MBH_STRUCTS"
export const DEFAULT_GROUP_SCHEMA_ID = "schema_group"
const GRID_PX = 24

export function createDefaultGroupSchema(): BoardStructSchema {
  return {
    id: DEFAULT_GROUP_SCHEMA_ID,
    name: "그룹",
    description: "어떠한 토큰이든 자유롭게 묶어 함께 이동하는 기본 그룹 스키마",
    defaultSyncMovement: true,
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

const DEFAULT_SCHEMAS: BoardStructSchema[] = [createDefaultGroupSchema()]

export function normalizePartRefs(val: BoardStructPartValue | undefined): BoardStructPartRef[] {
  if (!val) return []
  const arr = Array.isArray(val) ? val : [val]
  return arr.filter((r): r is BoardStructPartRef => !!r && !!(r.tokenId || r.structId))
}

function createDefaultStore(): BoardStructStoreData {
  return {
    version: 1,
    schemas: JSON.parse(JSON.stringify(DEFAULT_SCHEMAS)),
    structs: [],
    registeredTags: []
  }
}

export function isRawTokenVisible(raw: any): boolean {
  if (!raw) return false
  // 스크린 패널(roomItem) 등의 visible 플래그 및 active(집어넣기/숨김) 플래그 체크
  if (raw.visible === false) return false
  if (raw.active === false) return false
  if (raw.invisible === true) return false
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

  const imageUrl = String(raw.imageUrl || raw.iconUrl || raw.coverImageUrl || "").trim() || undefined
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
        schemas:
          Array.isArray(parsed.schemas) && parsed.schemas.length > 0
            ? parsed.schemas
            : JSON.parse(JSON.stringify(DEFAULT_SCHEMAS)),
        structs: Array.isArray(parsed.structs) ? parsed.structs : [],
        registeredTags: Array.isArray(parsed.registeredTags) ? parsed.registeredTags : []
      }
    } catch (e) {
      console.warn("[MBH Structs] 시나리오 텍스트 파싱 실패, 기본값 사용:", e)
      return createDefaultStore()
    }
  },

  /**
   * 시나리오 텍스트(#MBH_STRUCTS 노트)에 구조체 데이터를 JSON으로 저장합니다.
   */
  saveStore: async (data: BoardStructStoreData): Promise<boolean> => {
    const { store, fsTools, db, roomId } = getServices()
    if (!roomId) throw new Error("방에 접속해 있지 않습니다.")

    const payloadText = JSON.stringify(
      {
        version: data.version || 1,
        schemas: data.schemas || [],
        structs: data.structs || [],
        registeredTags: Array.isArray(data.registeredTags) ? data.registeredTags : []
      },
      null,
      2
    )

    const existing = findStructNoteEntry()
    if (existing) {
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
        secret: true,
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
      for (const field of schema.fields) {
        if ((field.targetType || "token") !== "token") continue
        const refs = normalizePartRefs(st.parts?.[field.key])
        for (const r of refs) {
          if (!r.tokenId) continue
          if (!tokenOwnerMap.has(r.tokenId)) {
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
      field: StructFieldDef
    ): BoardToken[] => {
      const allowedSet =
        field.allowedTypes !== undefined ? new Set<BoardTokenType>(field.allowedTypes) : null
      return visibleTokens
        .filter((cand) => {
          if (cand.id === containerToken.id) return false
          if (containerTokenIds.has(cand.id)) return false
          if (!cand.visible) return false
          if (allowedSet && !allowedSet.has(cand.type)) return false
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
        if (filterSchemaId && owner.struct.schemaId !== filterSchemaId) continue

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

            const children = field.isContainer ? computeChildrenForContainer(liveToken, field) : []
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
    const fields = schema ? schema.fields : []

    const ids: string[] = []
    const seen = new Set<string>()
    for (const field of fields) {
      if ((field.targetType || "token") !== "token") continue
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
    options?: { itemIndex?: number; layoutOverride?: ContainerLayoutConfig }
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
        await tokens.patch(targetToken.id, { x: coords.x, y: coords.y })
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
      await tokens.patch(targetToken.id, { x: coords.x, y: coords.y })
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
   * 화면 좌표(clientX, clientY) 아래에 있는 코코포리아 보드 토큰과 화면 bounding rect를 반환합니다.
   */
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
