import { findItemIdFromDom } from "~utils/main/token"
import type {
  BoardStructInstance,
  BoardStructSchema,
  BoardStructStoreData,
  BoardToken,
  BoardTokenType,
  HoveredTokenHit,
  ResolvedBoardStruct,
  ResolvedStructPart
} from "~utils/types"

import { getServices } from "../hijack"
import { notes } from "./notes"
import { tokens } from "./tokens"

export const STRUCT_NOTE_NAME = "#MBH_STRUCTS"
const GRID_PX = 24

const DEFAULT_SCHEMAS: BoardStructSchema[] = [
  {
    id: "schema_character_board",
    name: "캐릭터 대시보드",
    description: "캐릭터 초상화, SD 토큰, 버프/디버프/아이템 슬롯 묶음",
    fields: [
      {
        key: "portrait",
        label: "캐릭터 토큰",
        allowedTypes: ["roomCharacter"],
        isContainer: false
      },
      {
        key: "avatar",
        label: "SD 토큰",
        allowedTypes: ["roomItem", "roomMarker", "roomCharacter"],
        isContainer: false,
        optional: true
      },
      {
        key: "buff_slot",
        label: "버프 슬롯",
        allowedTypes: ["roomItem", "roomMarker"],
        isContainer: true,
        optional: true
      },
      {
        key: "debuff_slot",
        label: "디버프 슬롯",
        allowedTypes: ["roomItem", "roomMarker"],
        isContainer: true,
        optional: true
      },
      {
        key: "item_slot",
        label: "아이템 슬롯",
        allowedTypes: ["roomItem", "roomMarker"],
        isContainer: true,
        optional: true
      }
    ]
  }
]

function createDefaultStore(): BoardStructStoreData {
  return {
    version: 1,
    schemas: JSON.parse(JSON.stringify(DEFAULT_SCHEMAS)),
    structs: []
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
  const label = String(raw.name || raw.text || raw.memo || "").trim()
  const imageUrl = String(raw.imageUrl || raw.iconUrl || raw.coverImageUrl || "").trim() || undefined
  const memo = typeof raw.memo === "string" ? raw.memo : undefined
  const visible = isRawTokenVisible(raw)

  return {
    id,
    type,
    x,
    y,
    width,
    height,
    z,
    label,
    imageUrl,
    memo,
    active: raw.active,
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

  // 2) Fallback: 통일된 그리드 좌표계 기준 판정
  const cBounds = getTokenGridBounds(container)
  const b = getTokenGridBounds(cand)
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
   * 현재 보드 위에서 숨겨지지 않은(visible) 모든 토큰을 정규화된 BoardToken[] 배열로 반환합니다.
   * (장면 전환으로 사라진 마커 패널이나 숨김 처리된 스크린 토큰은 제외됩니다.)
   */
  getNormalizedTokens: (): BoardToken[] => {
    const rawTokens = tokens.getAll()
    return rawTokens
      .filter((raw) => isRawTokenVisible(raw))
      .map(normalizeToken)
      .filter((t) => t.id.length > 0 && t.visible !== false)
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
        structs: Array.isArray(parsed.structs) ? parsed.structs : []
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
        structs: data.structs || []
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

    // 구조체 파츠로 직접 바인딩된 모든 토큰 ID (컨테이너 내부 자식 집계 시 파츠 자기 자신/타 슬롯 제외용)
    const boundPartTokenIds = new Set<string>()
    for (const st of storeData.structs) {
      const schema = schemaById.get(st.schemaId)
      if (!schema) continue
      for (const field of schema.fields) {
        const ref = st.parts?.[field.key]
        if (ref?.tokenId) {
          boundPartTokenIds.add(ref.tokenId)
        }
      }
    }

    return storeData.structs.map((st: BoardStructInstance) => {
      const schema = schemaById.get(st.schemaId) || null
      const resolvedParts: Record<string, ResolvedStructPart> = {}

      const fields = schema ? schema.fields : []
      for (const field of fields) {
        const ref = st.parts?.[field.key] || null
        if (!ref || !ref.tokenId) {
          resolvedParts[field.key] = {
            field,
            status: "empty",
            ref: null,
            token: null,
            children: []
          }
          continue
        }

        const liveToken = tokensById.get(ref.tokenId) || null
        if (!liveToken) {
          // Redux에 원본 데이터가 존재하는데 숨김(visible: false / active: false) 처리된 경우 -> 구조체에서 제외
          const rawEntity = rawById.get(ref.tokenId)
          if (rawEntity && !isRawTokenVisible(rawEntity)) {
            resolvedParts[field.key] = {
              field,
              status: "empty",
              ref: null,
              token: null,
              children: []
            }
            continue
          }

          // 장면 전환으로 사라진 마커 패널 등은 offscene 상태로 유지
          resolvedParts[field.key] = {
            field,
            status: "offscene",
            ref,
            token: null,
            children: []
          }
          continue
        }

        let children: BoardToken[] = []
        if (field.isContainer) {
          children = visibleTokens
            .filter((cand) => {
              if (cand.id === liveToken.id) return false
              if (boundPartTokenIds.has(cand.id)) return false
              if (!cand.visible) return false
              return isChildInsideContainer(cand, liveToken, domRects)
            })
            .sort((a, b) => {
              const ga = getTokenGridBounds(a)
              const gb = getTokenGridBounds(b)
              return ga.left !== gb.left ? ga.left - gb.left : ga.top - gb.top
            })
        }

        resolvedParts[field.key] = {
          field,
          status: "active",
          ref,
          token: liveToken,
          children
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
   * 특정 구조체 1개를 현재 보드 상태와 결합하여 해석합니다.
   */
  resolveStruct: (structId: string): ResolvedBoardStruct | null => {
    const all = structs.resolveAll()
    return all.find((r) => r.struct.id === structId) || null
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
