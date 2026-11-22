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

export function normalizeToken(raw: any): BoardToken {
  const type = (raw._type || "roomItem") as BoardTokenType
  const id = String(raw.id || raw._id || "")
  const width = typeof raw.width === "number" ? raw.width : type === "roomCharacter" ? 4 : 2
  const height = typeof raw.height === "number" ? raw.height : type === "roomCharacter" ? 4 : 2
  const x = typeof raw.x === "number" ? raw.x : 0
  const y = typeof raw.y === "number" ? raw.y : 0
  const z = typeof raw.z === "number" ? raw.z : typeof raw.zIndex === "number" ? raw.zIndex : 0
  const label = String(raw.name || raw.text || raw.memo || "").trim()
  const imageUrl = String(raw.imageUrl || raw.iconUrl || raw.coverImageUrl || "").trim() || undefined
  const memo = typeof raw.memo === "string" ? raw.memo : undefined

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
    active: raw.active
  }
}

function getTokenBoundsPx(t: BoardToken) {
  const wPx = (t.width || 2) * GRID_PX
  const hPx = (t.height || 2) * GRID_PX
  return {
    left: t.x,
    top: t.y,
    right: t.x + wPx,
    bottom: t.y + hPx,
    cx: t.x + wPx / 2,
    cy: t.y + hPx / 2
  }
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
   * 현재 보드 위 모든 토큰을 정규화된 BoardToken[] 배열로 반환합니다.
   * (장면 전환으로 사라진 마커 패널은 포함되지 않습니다.)
   */
  getNormalizedTokens: (): BoardToken[] => {
    const rawTokens = tokens.getAll()
    return rawTokens
      .map(normalizeToken)
      .filter((t) => t.id.length > 0)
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

      // 마크다운 코드펜스(```json ... ```)로 감싸져 있어도 파싱 가능하도록 처리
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
   * 노트가 없으면 자동으로 새 시나리오 텍스트를 생성한 뒤 저장합니다.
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

    // 노트가 없으면 기존 ID 스냅샷을 찍고 addRoomNote 호출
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

    // Fallback: Firestore 직접 생성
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
   * 장면 전환으로 마커 패널이 사라졌더라도 offscene 상태로 안전하게 반환합니다.
   */
  resolveAll: (overrideData?: BoardStructStoreData): ResolvedBoardStruct[] => {
    const storeData = overrideData || structs.loadStore()
    const allTokens = structs.getNormalizedTokens()
    const tokensById = new Map<string, BoardToken>()
    for (const t of allTokens) {
      tokensById.set(t.id, t)
    }

    const schemaById = new Map<string, BoardStructSchema>()
    for (const s of storeData.schemas) {
      schemaById.set(s.id, s)
    }

    // 구조체 파츠로 바인딩된 모든 토큰 ID (컨테이너 children 계산 시 컨테이너 자기 자신/타 슬롯 제외용)
    const containerTokenIds = new Set<string>()
    for (const st of storeData.structs) {
      const schema = schemaById.get(st.schemaId)
      if (!schema) continue
      for (const field of schema.fields) {
        const ref = st.parts?.[field.key]
        if (field.isContainer && ref?.tokenId) {
          containerTokenIds.add(ref.tokenId)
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
          const cBounds = getTokenBoundsPx(liveToken)
          children = allTokens.filter((cand) => {
            if (cand.id === liveToken.id) return false
            if (containerTokenIds.has(cand.id)) return false
            const b = getTokenBoundsPx(cand)
            return (
              b.cx >= cBounds.left &&
              b.cx <= cBounds.right &&
              b.cy >= cBounds.top &&
              b.cy <= cBounds.bottom
            )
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
   * 보드 픽커(호버링/클릭 선택) 모드에서 사용됩니다.
   */
  getTokenAtPoint: (clientX: number, clientY: number): HoveredTokenHit | null => {
    const elements = document.elementsFromPoint(clientX, clientY) as HTMLElement[]
    for (const el of elements) {
      if (!el) continue
      // 확장 프로그램 자체 오버레이/UI 요소는 무시
      if (el.closest?.("#mb-struct-root, #mb-struct-picker-banner, #mb-struct-hover-box")) {
        continue
      }

      const itemId = findItemIdFromDom(el)
      if (!itemId) continue

      const raw = tokens.getById(itemId)
      if (!raw) continue

      // React Fiber 기준 같은 itemId를 공유하는 가장 바깥쪽 토큰 DOM 컨테이너를 찾아 정확한 외곽선 계산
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
