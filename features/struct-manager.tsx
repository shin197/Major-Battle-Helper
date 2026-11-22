import React, { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { createRoot, type Root } from "react-dom/client"

import { ccf } from "~core/isolated/ccfolia-api"
import { showToast } from "~utils/isolated/toast"
import type {
  BoardStructInstance,
  BoardStructPartRef,
  BoardStructSchema,
  BoardStructStoreData,
  BoardToken,
  BoardTokenType,
  HoveredTokenHit,
  ResolvedBoardStruct,
  StructFieldDef
} from "~utils/types"

// ══════════════════════════════════════════════════════════════
// 상수 & 유틸
// ══════════════════════════════════════════════════════════════

const HEADER_BTN_ID = "mb-struct-header-btn"
const ROOT_CONTAINER_ID = "mb-struct-root"
const STYLE_ID = "mb-struct-styles"

const TOKEN_TYPE_LABELS: Record<BoardTokenType, string> = {
  roomCharacter: "캐릭터",
  roomItem: "스크린 패널",
  roomMarker: "마커 패널",
  roomDeck: "덱",
  roomDice: "주사위"
}

const TOKEN_TYPE_COLORS: Record<BoardTokenType, string> = {
  roomCharacter: "#38bdf8",
  roomItem: "#a78bfa",
  roomMarker: "#f59e0b",
  roomDeck: "#34d399",
  roomDice: "#f472b6"
}

const ALL_TOKEN_TYPES: BoardTokenType[] = [
  "roomCharacter",
  "roomItem",
  "roomMarker",
  "roomDeck",
  "roomDice"
]

// 퍼즐 모양 SVG (MUI 24x24 아이콘 규격)
const PUZZLE_SVG = `<svg class="MuiSvgIcon-root MuiSvgIcon-fontSizeMedium" focusable="false" aria-hidden="true" viewBox="0 0 24 24" width="24" height="24" fill="currentColor"><path d="M20.5 11H19V7c0-1.1-.9-2-2-2h-4V3.5C13 2.12 11.88 1 10.5 1S8 2.12 8 3.5V5H4c-1.1 0-1.99.9-1.99 2v3.8H3.5c1.49 0 2.7 1.21 2.7 2.7s-1.21 2.7-2.7 2.7H2V20c0 1.1.9 2 2 2h3.8v-1.5c0-1.49 1.21-2.7 2.7-2.7 1.49 0 2.7 1.21 2.7 2.7V22H17c1.1 0 2-.9 2-2v-4h1.5c1.38 0 2.5-1.12 2.5-2.5S21.88 11 20.5 11z"/></svg>`

function genId(prefix: string) {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`
}

function tokenDisplayName(t: BoardToken): string {
  if (t.label) return t.label
  return `${TOKEN_TYPE_LABELS[t.type] || t.type} (${t.id.slice(0, 6)})`
}

function toPartRef(t: BoardToken): BoardStructPartRef {
  return {
    tokenId: t.id,
    tokenType: t.type,
    lastLabel: tokenDisplayName(t),
    lastImageUrl: t.imageUrl
  }
}

function autoMapTokensToSchema(
  selectedTokens: BoardToken[],
  schema: BoardStructSchema
): Record<string, BoardStructPartRef | null> {
  const result: Record<string, BoardStructPartRef | null> = {}
  const used = new Set<string>()
  let charName = ""

  // 1차: 캐릭터 토큰 등 타입이 1종으로 제한된 필드를 우선 매칭
  for (const field of schema.fields) {
    if (field.allowedTypes && field.allowedTypes.length === 1) {
      const targetType = field.allowedTypes[0]
      const found = selectedTokens.find((t) => !used.has(t.id) && t.type === targetType)
      if (found) {
        result[field.key] = toPartRef(found)
        used.add(found.id)
        if (found.type === "roomCharacter" && found.label) {
          charName = found.label.trim()
        }
      }
    }
  }

  // 2차: 비컨테이너 필드(SD 토큰 등)에 캐릭터 이름과 같은 라벨의 토큰 우선 매칭
  if (charName) {
    for (const field of schema.fields) {
      if (result[field.key] || field.isContainer) continue
      const matchByName = selectedTokens.find((t) => {
        if (used.has(t.id)) return false
        if (field.allowedTypes && field.allowedTypes.length > 0 && !field.allowedTypes.includes(t.type)) {
          return false
        }
        return t.label.trim() === charName
      })
      if (matchByName) {
        result[field.key] = toPartRef(matchByName)
        used.add(matchByName.id)
      }
    }
  }

  // 3차: 남은 토큰들을 위->아래(y), 왼->오른(x) 순으로 정렬해 빈 필드에 순서대로 매칭
  const remaining = selectedTokens
    .filter((t) => !used.has(t.id))
    .sort((a, b) => (a.y !== b.y ? a.y - b.y : a.x - b.x))

  for (const field of schema.fields) {
    if (result[field.key]) continue
    const idx = remaining.findIndex((t) => {
      if (used.has(t.id)) return false
      if (!field.allowedTypes || field.allowedTypes.length === 0) return true
      return field.allowedTypes.includes(t.type)
    })
    if (idx >= 0) {
      const chosen = remaining[idx]
      result[field.key] = toPartRef(chosen)
      used.add(chosen.id)
    } else {
      result[field.key] = null
    }
  }

  return result
}

// ══════════════════════════════════════════════════════════════
// 스타일 주입
// ══════════════════════════════════════════════════════════════

const MODAL_CSS = `
#mb-struct-overlay{position:fixed;inset:0;z-index:20000;background:rgba(0,0,0,.68);backdrop-filter:blur(3px);display:flex;align-items:center;justify-content:center;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,"Noto Sans KR",sans-serif;color:#e5e7eb}
#mb-struct-dialog{width:920px;max-width:94vw;height:660px;max-height:88vh;background:#1a1d24;border:1px solid rgba(255,255,255,.1);border-radius:12px;display:flex;flex-direction:column;overflow:hidden;box-shadow:0 24px 70px rgba(0,0,0,.75)}
.mb-st-header{display:flex;align-items:center;justify-content:space-between;padding:12px 18px;background:#13161c;border-bottom:1px solid rgba(255,255,255,.08)}
.mb-st-title{display:flex;align-items:center;gap:8px;font-size:15px;font-weight:700;color:#93c5fd}
.mb-st-tabs{display:flex;gap:6px;margin-left:16px}
.mb-st-tab{background:transparent;border:1px solid transparent;color:#9ca3af;padding:5px 12px;border-radius:6px;font-size:13px;font-weight:600;cursor:pointer}
.mb-st-tab.active{background:rgba(59,130,246,.18);border-color:rgba(59,130,246,.45);color:#bfdbfe}
.mb-st-close{background:none;border:none;color:#9ca3af;font-size:20px;cursor:pointer;padding:2px 6px;border-radius:6px}
.mb-st-close:hover{background:rgba(255,255,255,.08);color:#fff}
.mb-st-body{flex:1;display:flex;min-height:0;overflow:hidden}
.mb-st-sidebar{width:240px;background:#14171e;border-right:1px solid rgba(255,255,255,.08);display:flex;flex-direction:column;padding:12px;gap:8px;overflow-y:auto}
.mb-st-main{flex:1;padding:16px 20px;overflow-y:auto;display:flex;flex-direction:column;gap:14px}
.mb-st-list-item{display:flex;flex-direction:column;gap:3px;padding:9px 11px;border-radius:8px;border:1px solid rgba(255,255,255,.06);background:rgba(255,255,255,.02);cursor:pointer;text-align:left;color:#e5e7eb}
.mb-st-list-item:hover{background:rgba(255,255,255,.06)}
.mb-st-list-item.active{background:rgba(59,130,246,.16);border-color:rgba(59,130,246,.5)}
.mb-st-btn{display:inline-flex;align-items:center;justify-content:center;gap:5px;padding:7px 12px;border-radius:7px;font-size:12.5px;font-weight:600;cursor:pointer;border:1px solid rgba(255,255,255,.12);background:#252a35;color:#e5e7eb;transition:background .15s}
.mb-st-btn:hover{background:#313847}
.mb-st-btn-primary{background:#2563eb;border-color:#3b82f6;color:#fff}
.mb-st-btn-primary:hover{background:#1d4ed8}
.mb-st-btn-danger{background:rgba(239,68,68,.15);border-color:rgba(239,68,68,.4);color:#fca5a5}
.mb-st-btn-danger:hover{background:rgba(239,68,68,.28)}
.mb-st-btn-pick{background:rgba(14,165,233,.15);border-color:rgba(56,189,248,.45);color:#7dd3fc}
.mb-st-btn-pick:hover{background:rgba(14,165,233,.28)}
.mb-st-input,.mb-st-select{background:#11141a;border:1px solid rgba(255,255,255,.14);border-radius:6px;padding:7px 10px;color:#f3f4f6;font-size:13px;outline:none;box-sizing:border-box}
.mb-st-input:focus,.mb-st-select:focus{border-color:#60a5fa}
.mb-st-card{background:#20242e;border:1px solid rgba(255,255,255,.08);border-radius:9px;padding:12px 14px;display:flex;flex-direction:column;gap:8px}
.mb-st-badge{display:inline-flex;align-items:center;padding:2px 7px;border-radius:999px;font-size:11px;font-weight:600;background:rgba(255,255,255,.08);color:#d1d5db}
.mb-st-badge-warn{background:rgba(245,158,11,.18);color:#fcd34d;border:1px solid rgba(245,158,11,.35)}
.mb-st-thumb{width:34px;height:34px;border-radius:6px;object-fit:contain;background:#0f1117;border:1px solid rgba(255,255,255,.1);flex-shrink:0}
.mb-st-footer{display:flex;align-items:center;justify-content:space-between;padding:10px 18px;background:#13161c;border-top:1px solid rgba(255,255,255,.08)}
#mb-struct-picker-banner{position:fixed;top:16px;left:50%;transform:translateX(-50%);z-index:20002;background:#0f172a;border:2px solid #38bdf8;color:#f8fafc;padding:10px 18px;border-radius:10px;display:flex;align-items:center;gap:14px;box-shadow:0 10px 35px rgba(0,0,0,.65);font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,"Noto Sans KR",sans-serif;font-size:13.5px;font-weight:600}
#mb-struct-hover-box{position:fixed;pointer-events:none;z-index:20001;border:2.5px solid #38bdf8;border-radius:6px;background:rgba(56,189,248,.12);box-shadow:0 0 16px rgba(56,189,248,.55);transition:all .04s linear}
#mb-struct-hover-tip{position:fixed;pointer-events:none;z-index:20002;background:rgba(15,23,42,.95);border:1px solid rgba(56,189,248,.55);color:#f8fafc;padding:7px 10px;border-radius:8px;display:flex;align-items:center;gap:8px;font-size:12px;box-shadow:0 6px 20px rgba(0,0,0,.55);max-width:280px}
`

function ensureStyles() {
  if (document.getElementById(STYLE_ID)) return
  const style = document.createElement("style")
  style.id = STYLE_ID
  style.textContent = MODAL_CSS
  document.head.appendChild(style)
}

// ══════════════════════════════════════════════════════════════
// 전역 모달 컨트롤러 브릿지
// ══════════════════════════════════════════════════════════════

type ModalOpenRequest =
  | { mode: "manager"; initialTab?: "structs" | "schemas" }
  | { mode: "register"; selectedObjects: Array<{ selectType: string; id: string }> }

let openModalHandler: ((req: ModalOpenRequest) => void) | null = null

export function openStructManagerModal(initialTab: "structs" | "schemas" = "structs") {
  ensureAppMounted()
  openModalHandler?.({ mode: "manager", initialTab })
}

export function openStructRegisterFromSelection(
  selectedObjects: Array<{ selectType: string; id: string }>
) {
  ensureAppMounted()
  openModalHandler?.({ mode: "register", selectedObjects })
}

// ══════════════════════════════════════════════════════════════
// React UI 컴포넌트
// ══════════════════════════════════════════════════════════════

interface PickerTarget {
  label: string
  onPick: (token: BoardToken) => void
}

interface PointerDragState {
  token: BoardToken
  startX: number
  startY: number
  x: number
  y: number
  active: boolean
}

function StructManagerApp() {
  const [isOpen, setIsOpen] = useState(false)
  const [viewMode, setViewMode] = useState<"manager" | "register">("manager")
  const [activeTab, setActiveTab] = useState<"structs" | "schemas">("structs")

  const [storeData, setStoreData] = useState<BoardStructStoreData>({
    version: 1,
    schemas: [],
    structs: []
  })
  const [resolvedMap, setResolvedMap] = useState<Record<string, ResolvedBoardStruct>>({})
  const [allTokens, setAllTokens] = useState<BoardToken[]>([])
  const [isLoading, setIsLoading] = useState(false)
  const [isSaving, setIsSaving] = useState(false)

  // Manager 탭 선택 상태
  const [selectedStructId, setSelectedStructId] = useState<string>("")
  const [selectedSchemaId, setSelectedSchemaId] = useState<string>("")

  // 다중 선택 등록 모드 상태
  const [regTokens, setRegTokens] = useState<BoardToken[]>([])
  const [regSchemaId, setRegSchemaId] = useState<string>("")
  const [regName, setRegName] = useState<string>("")
  const [regParts, setRegParts] = useState<Record<string, BoardStructPartRef | null>>({})
  const [dragState, setDragState] = useState<PointerDragState | null>(null)
  const [dragOverFieldKey, setDragOverFieldKey] = useState<string | null>(null)
  const dragStateRef = useRef<PointerDragState | null>(null)

  const assignRegTokenToField = useCallback((fieldKey: string, tk: BoardToken) => {
    setRegParts((prev) => {
      const next = { ...prev }
      for (const k of Object.keys(next)) {
        if (next[k]?.tokenId === tk.id) {
          next[k] = null
        }
      }
      next[fieldKey] = toPartRef(tk)
      return next
    })
  }, [])

  // 보드 픽커(호버링/클릭) 모드 상태
  const [pickerTarget, setPickerTarget] = useState<PickerTarget | null>(null)
  const [hoveredHit, setHoveredHit] = useState<HoveredTokenHit | null>(null)
  const hoveredHitRef = useRef<HoveredTokenHit | null>(null)
  const hoverBusyRef = useRef(false)
  const lastHoverTsRef = useRef(0)

  const refreshFromBoard = useCallback(async (overrideStore?: BoardStructStoreData) => {
    setIsLoading(true)
    try {
      const [loadedStore, tokensList] = await Promise.all([
        overrideStore ? Promise.resolve(overrideStore) : ccf.structs.loadStore(),
        ccf.structs.getNormalizedTokens()
      ])
      const resolved = await ccf.structs.resolveAll(loadedStore)
      const rMap: Record<string, ResolvedBoardStruct> = {}
      for (const r of resolved) rMap[r.struct.id] = r

      setStoreData(loadedStore)
      setAllTokens(tokensList)
      setResolvedMap(rMap)
      return { loadedStore, tokensList, rMap }
    } finally {
      setIsLoading(false)
    }
  }, [])

  // 전역 열기 요청 리스너 연결
  useEffect(() => {
    openModalHandler = async (req) => {
      setPickerTarget(null)
      setHoveredHit(null)
      setIsOpen(true)

      const res = await refreshFromBoard()
      if (!res) return
      const { loadedStore, tokensList } = res

      if (req.mode === "register") {
        const selectedIdSet = new Set(req.selectedObjects.map((o) => o.id))
        const matchedTokens = tokensList.filter((t) => selectedIdSet.has(t.id))
        const defaultSchema = loadedStore.schemas[0]

        const charToken = matchedTokens.find((t) => t.type === "roomCharacter")
        const suggestedName =
          charToken?.label ||
          matchedTokens.find((t) => t.label)?.label ||
          `구조체 ${loadedStore.structs.length + 1}`

        setRegTokens(matchedTokens)
        setRegName(suggestedName)
        if (defaultSchema) {
          setRegSchemaId(defaultSchema.id)
          setRegParts(autoMapTokensToSchema(matchedTokens, defaultSchema))
        } else {
          setRegSchemaId("")
          setRegParts({})
        }
        setViewMode("register")
      } else {
        setViewMode("manager")
        setActiveTab(req.initialTab || "structs")
        if (loadedStore.structs.length > 0) {
          setSelectedStructId((prev) =>
            loadedStore.structs.some((s) => s.id === prev) ? prev : loadedStore.structs[0].id
          )
        } else {
          setSelectedStructId("")
        }
        if (loadedStore.schemas.length > 0) {
          setSelectedSchemaId((prev) =>
            loadedStore.schemas.some((s) => s.id === prev) ? prev : loadedStore.schemas[0].id
          )
        }
      }
    }
    return () => {
      openModalHandler = null
    }
  }, [refreshFromBoard])

  // 보드 픽커 모드 이벤트 리스너 (호버링 하이라이트 + 클릭 확정 + ESC 취소)
  useEffect(() => {
    if (!pickerTarget) return

    const onMouseMove = (e: MouseEvent) => {
      const now = Date.now()
      if (hoverBusyRef.current || now - lastHoverTsRef.current < 45) return
      hoverBusyRef.current = true
      lastHoverTsRef.current = now

      ccf.structs
        .getTokenAtPoint(e.clientX, e.clientY)
        .then((hit) => {
          hoveredHitRef.current = hit
          setHoveredHit(hit)
        })
        .catch(() => {
          hoveredHitRef.current = null
          setHoveredHit(null)
        })
        .finally(() => {
          hoverBusyRef.current = false
        })
    }

    const onClick = async (e: MouseEvent) => {
      const targetEl = e.target as HTMLElement | null
      if (targetEl?.closest("#mb-struct-picker-banner")) return

      e.preventDefault()
      e.stopPropagation()
      e.stopImmediatePropagation()

      try {
        const hit =
          (await ccf.structs.getTokenAtPoint(e.clientX, e.clientY)) || hoveredHitRef.current
        if (!hit) {
          showToast("❗ 해당 위치에서 토큰을 찾지 못했습니다. 토큰 위를 클릭해주세요.")
          return
        }
        pickerTarget.onPick(hit.token)
        setPickerTarget(null)
        setHoveredHit(null)
        hoveredHitRef.current = null
      } catch (err) {
        console.error("[MBH Structs] 토큰 선택 오류:", err)
      }
    }

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault()
        setPickerTarget(null)
        setHoveredHit(null)
        hoveredHitRef.current = null
      }
    }

    window.addEventListener("mousemove", onMouseMove, true)
    window.addEventListener("click", onClick, true)
    window.addEventListener("keydown", onKeyDown, true)

    return () => {
      window.removeEventListener("mousemove", onMouseMove, true)
      window.removeEventListener("click", onClick, true)
      window.removeEventListener("keydown", onKeyDown, true)
    }
  }, [pickerTarget])

  // 포인터 기반 커스텀 드래그 앤 드롭 (HTML5 dragstart 간섭 회피)
  useEffect(() => {
    dragStateRef.current = dragState
  }, [dragState])

  useEffect(() => {
    if (!dragState) return

    const findSlotKeyAt = (x: number, y: number): string | null => {
      const els = document.elementsFromPoint(x, y) as HTMLElement[]
      for (const el of els) {
        const slotEl = el?.closest?.("[data-mb-drop-slot]") as HTMLElement | null
        if (slotEl) {
          return slotEl.getAttribute("data-mb-drop-slot")
        }
      }
      return null
    }

    const onPointerMove = (e: PointerEvent) => {
      const cur = dragStateRef.current
      if (!cur) return
      const dist = Math.hypot(e.clientX - cur.startX, e.clientY - cur.startY)
      const isActive = cur.active || dist > 4
      const next: PointerDragState = {
        ...cur,
        x: e.clientX,
        y: e.clientY,
        active: isActive
      }
      dragStateRef.current = next
      setDragState(next)

      if (isActive) {
        setDragOverFieldKey(findSlotKeyAt(e.clientX, e.clientY))
      }
    }

    const onPointerUp = (e: PointerEvent) => {
      const cur = dragStateRef.current
      if (cur && cur.active) {
        const dropKey = findSlotKeyAt(e.clientX, e.clientY)
        if (dropKey) {
          assignRegTokenToField(dropKey, cur.token)
        }
      }
      dragStateRef.current = null
      setDragState(null)
      setDragOverFieldKey(null)
    }

    window.addEventListener("pointermove", onPointerMove, true)
    window.addEventListener("pointerup", onPointerUp, true)
    window.addEventListener("pointercancel", onPointerUp, true)

    return () => {
      window.removeEventListener("pointermove", onPointerMove, true)
      window.removeEventListener("pointerup", onPointerUp, true)
      window.removeEventListener("pointercancel", onPointerUp, true)
    }
  }, [!!dragState, assignRegTokenToField])

  // 저장 헬퍼 (시나리오 텍스트 #MBH_STRUCTS에 기록)
  const persistStore = async (nextData: BoardStructStoreData, toastMsg?: string) => {
    setIsSaving(true)
    try {
      await ccf.structs.saveStore(nextData)
      await refreshFromBoard(nextData)
      if (toastMsg) showToast(toastMsg)
    } catch (err: any) {
      console.error("[MBH Structs] 저장 실패:", err)
      showToast(`❗ 저장 실패: ${err?.message || "알 수 없는 오류"}`)
    } finally {
      setIsSaving(false)
    }
  }

  // ── 구조체 CRUD 핸들러 ──
  const selectedStruct = useMemo(
    () => storeData.structs.find((s) => s.id === selectedStructId) || null,
    [storeData.structs, selectedStructId]
  )

  const selectedSchema = useMemo(
    () => storeData.schemas.find((s) => s.id === selectedSchemaId) || null,
    [storeData.schemas, selectedSchemaId]
  )

  const updateStructDraft = (
    structId: string,
    updater: (s: BoardStructInstance) => BoardStructInstance
  ) => {
    setStoreData((prev) => ({
      ...prev,
      structs: prev.structs.map((s) => (s.id === structId ? updater(s) : s))
    }))
  }

  const handleCreateStruct = () => {
    const defaultSchema = storeData.schemas[0]
    if (!defaultSchema) {
      showToast("❗ 먼저 스키마를 하나 이상 정의해주세요.")
      setActiveTab("schemas")
      return
    }
    const newStruct: BoardStructInstance = {
      id: genId("struct"),
      schemaId: defaultSchema.id,
      name: `새 구조체 ${storeData.structs.length + 1}`,
      parts: {},
      updatedAt: Date.now()
    }
    setStoreData((prev) => ({ ...prev, structs: [...prev.structs, newStruct] }))
    setSelectedStructId(newStruct.id)
  }

  const handleDeleteStruct = async (structId: string) => {
    if (!confirm("이 구조체를 삭제하시겠습니까?")) return
    const nextStructs = storeData.structs.filter((s) => s.id !== structId)
    const nextData = { ...storeData, structs: nextStructs }
    setSelectedStructId(nextStructs[0]?.id || "")
    await persistStore(nextData, "🗑️ 구조체가 삭제되었습니다.")
  }

  // ── 스키마 CRUD 핸들러 ──
  const updateSchemaDraft = (
    schemaId: string,
    updater: (sc: BoardStructSchema) => BoardStructSchema
  ) => {
    setStoreData((prev) => ({
      ...prev,
      schemas: prev.schemas.map((sc) => (sc.id === schemaId ? updater(sc) : sc))
    }))
  }

  const handleCreateSchema = () => {
    const newSchema: BoardStructSchema = {
      id: genId("schema"),
      name: `새 스키마 ${storeData.schemas.length + 1}`,
      description: "",
      fields: [{ key: "main", label: "대표 토큰", isContainer: false }]
    }
    setStoreData((prev) => ({ ...prev, schemas: [...prev.schemas, newSchema] }))
    setSelectedSchemaId(newSchema.id)
  }

  const handleDeleteSchema = async (schemaId: string) => {
    if (storeData.schemas.length <= 1) {
      showToast("❗ 최소 1개 이상의 스키마가 필요합니다.")
      return
    }
    if (!confirm("이 스키마를 삭제하시겠습니까?")) return
    const nextSchemas = storeData.schemas.filter((s) => s.id !== schemaId)
    const nextData = { ...storeData, schemas: nextSchemas }
    setSelectedSchemaId(nextSchemas[0]?.id || "")
    await persistStore(nextData, "🗑️ 스키마가 삭제되었습니다.")
  }

  // ── 다중 선택 등록 저장 핸들러 ──
  const handleConfirmRegister = async () => {
    if (!regSchemaId) {
      showToast("❗ 스키마를 선택해주세요.")
      return
    }
    const newStruct: BoardStructInstance = {
      id: genId("struct"),
      schemaId: regSchemaId,
      name: regName.trim() || "이름 없는 구조체",
      parts: regParts,
      updatedAt: Date.now()
    }
    const nextData: BoardStructStoreData = {
      ...storeData,
      structs: [...storeData.structs, newStruct]
    }
    await persistStore(nextData, `✅ '${newStruct.name}' 구조체가 시나리오 텍스트에 등록되었습니다.`)
    setSelectedStructId(newStruct.id)
    setViewMode("manager")
    setActiveTab("structs")
  }

  if (!isOpen) return null

  // ── 보드 픽커 모드 렌더링 (모달 숨김 + 호버 하이라이트 & 배너 표시) ──
  if (pickerTarget) {
    return (
      <>
        <div id="mb-struct-picker-banner">
          <span>🎯 {pickerTarget.label} — 보드에서 토큰을 클릭하세요 (ESC 취소)</span>
          <button
            className="mb-st-btn mb-st-btn-danger"
            onClick={() => {
              setPickerTarget(null)
              setHoveredHit(null)
              hoveredHitRef.current = null
            }}
          >
            취소
          </button>
        </div>

        {hoveredHit && (
          <>
            <div
              id="mb-struct-hover-box"
              style={{
                left: `${hoveredHit.rect.left}px`,
                top: `${hoveredHit.rect.top}px`,
                width: `${hoveredHit.rect.width}px`,
                height: `${hoveredHit.rect.height}px`
              }}
            />
            <div
              id="mb-struct-hover-tip"
              style={{
                left: `${Math.min(hoveredHit.rect.left, window.innerWidth - 290)}px`,
                top: `${Math.max(64, hoveredHit.rect.top - 48)}px`
              }}
            >
              {hoveredHit.token.imageUrl && (
                <img className="mb-st-thumb" src={hoveredHit.token.imageUrl} alt="" />
              )}
              <div style={{ display: "flex", flexDirection: "column", gap: "2px", minWidth: 0 }}>
                <div style={{ display: "flex", alignItems: "center", gap: "6px" }}>
                  <span
                    className="mb-st-badge"
                    style={{
                      color: TOKEN_TYPE_COLORS[hoveredHit.token.type],
                      border: `1px solid ${TOKEN_TYPE_COLORS[hoveredHit.token.type]}55`
                    }}
                  >
                    {TOKEN_TYPE_LABELS[hoveredHit.token.type]}
                  </span>
                  <span
                    style={{
                      fontWeight: 700,
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                      whiteSpace: "nowrap"
                    }}
                  >
                    {tokenDisplayName(hoveredHit.token)}
                  </span>
                </div>
                <span style={{ fontSize: "10.5px", color: "#94a3b8" }}>
                  ID: {hoveredHit.token.id.slice(0, 12)} · ({Math.round(hoveredHit.token.x)},{" "}
                  {Math.round(hoveredHit.token.y)})
                </span>
              </div>
            </div>
          </>
        )}
      </>
    )
  }

  // ── 다중 선택 → 구조체 등록 뷰 ──
  const activeRegSchema = storeData.schemas.find((s) => s.id === regSchemaId) || null

  return (
    <div id="mb-struct-overlay" onClick={(e) => e.target === e.currentTarget && setIsOpen(false)}>
      <div id="mb-struct-dialog">
        {/* Header */}
        <div className="mb-st-header">
          <div style={{ display: "flex", alignItems: "center" }}>
            <div className="mb-st-title">
              <span dangerouslySetInnerHTML={{ __html: PUZZLE_SVG }} style={{ display: "flex" }} />
              <span>{viewMode === "register" ? "선택한 토큰으로 구조체 등록" : "보드 구조체 관리"}</span>
            </div>

            {viewMode === "manager" && (
              <div className="mb-st-tabs">
                <button
                  className={`mb-st-tab ${activeTab === "structs" ? "active" : ""}`}
                  onClick={() => setActiveTab("structs")}
                >
                  구조체 ({storeData.structs.length})
                </button>
                <button
                  className={`mb-st-tab ${activeTab === "schemas" ? "active" : ""}`}
                  onClick={() => setActiveTab("schemas")}
                >
                  스키마 정의 ({storeData.schemas.length})
                </button>
              </div>
            )}
          </div>

          <button className="mb-st-close" onClick={() => setIsOpen(false)} title="닫기">
            ×
          </button>
        </div>

        {/* Body */}
        {viewMode === "register" ? (
          <div className="mb-st-body">
            {/* 왼쪽: 선택된 토큰 목록 (드래그 가능 카드) */}
            <div className="mb-st-sidebar" style={{ width: "270px" }}>
              <div style={{ fontSize: "12px", fontWeight: 700, color: "#94a3b8", marginBottom: "2px" }}>
                선택된 토큰 ({regTokens.length}개)
              </div>
              <div style={{ fontSize: "11px", color: "#64748b", marginBottom: "6px" }}>
                카드를 드래그해 오른쪽 슬롯에 놓으세요.
              </div>
              {regTokens.length === 0 ? (
                <div style={{ fontSize: "12px", color: "#64748b" }}>
                  선택된 토큰 정보를 불러오지 못했습니다.
                </div>
              ) : (
                regTokens.map((t) => {
                  const assignedField = activeRegSchema?.fields.find(
                    (f) => regParts[f.key]?.tokenId === t.id
                  )
                  const isDragging = dragState?.active && dragState.token.id === t.id
                  return (
                    <div
                      key={t.id}
                      draggable={false}
                      onPointerDown={(e) => {
                        if (e.button !== 0) return
                        e.preventDefault()
                        e.stopPropagation()
                        const initial: PointerDragState = {
                          token: t,
                          startX: e.clientX,
                          startY: e.clientY,
                          x: e.clientX,
                          y: e.clientY,
                          active: false
                        }
                        dragStateRef.current = initial
                        setDragState(initial)
                      }}
                      style={{
                        display: "flex",
                        alignItems: "center",
                        gap: "8px",
                        padding: "8px 9px",
                        borderRadius: "8px",
                        cursor: isDragging ? "grabbing" : "grab",
                        userSelect: "none",
                        touchAction: "none",
                        opacity: isDragging ? 0.45 : 1,
                        background: assignedField
                          ? "rgba(59,130,246,.12)"
                          : "rgba(255,255,255,.04)",
                        border: assignedField
                          ? "1px solid rgba(59,130,246,.45)"
                          : "1px solid rgba(255,255,255,.09)",
                        transition: "opacity .12s, background .12s, border-color .12s"
                      }}
                    >
                      <span style={{ color: "#64748b", fontSize: "13px" }}>⋮⋮</span>
                      {t.imageUrl ? (
                        <img className="mb-st-thumb" src={t.imageUrl} alt="" draggable={false} />
                      ) : (
                        <div className="mb-st-thumb" />
                      )}
                      <div style={{ minWidth: 0, flex: 1 }}>
                        <div
                          style={{
                            fontSize: "12.5px",
                            fontWeight: 600,
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                            whiteSpace: "nowrap"
                          }}
                        >
                          {tokenDisplayName(t)}
                        </div>
                        <div style={{ display: "flex", alignItems: "center", gap: "4px", marginTop: "3px", flexWrap: "wrap" }}>
                          <span
                            className="mb-st-badge"
                            style={{ color: TOKEN_TYPE_COLORS[t.type] }}
                          >
                            {TOKEN_TYPE_LABELS[t.type]}
                          </span>
                          {assignedField && (
                            <span
                              className="mb-st-badge"
                              style={{ background: "rgba(59,130,246,.25)", color: "#bfdbfe" }}
                            >
                              → {assignedField.label}
                            </span>
                          )}
                        </div>
                      </div>
                    </div>
                  )
                })
              )}
            </div>

            {/* 오른쪽: 스키마 선택 및 드롭 슬롯 매핑 */}
            <div className="mb-st-main">
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "12px" }}>
                <div>
                  <label style={{ display: "block", fontSize: "12px", color: "#94a3b8", marginBottom: "5px" }}>
                    구조체 이름
                  </label>
                  <input
                    className="mb-st-input"
                    style={{ width: "100%" }}
                    value={regName}
                    onChange={(e) => setRegName(e.target.value)}
                    placeholder="예: 메튜"
                  />
                </div>
                <div>
                  <label style={{ display: "block", fontSize: "12px", color: "#94a3b8", marginBottom: "5px" }}>
                    적용할 스키마
                  </label>
                  <select
                    className="mb-st-select"
                    style={{ width: "100%" }}
                    value={regSchemaId}
                    onChange={(e) => {
                      const nextId = e.target.value
                      setRegSchemaId(nextId)
                      const sc = storeData.schemas.find((s) => s.id === nextId)
                      if (sc) setRegParts(autoMapTokensToSchema(regTokens, sc))
                    }}
                  >
                    {storeData.schemas.map((sc) => (
                      <option key={sc.id} value={sc.id}>
                        {sc.name}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div style={{ fontSize: "12.5px", fontWeight: 700, color: "#cbd5e1", marginTop: "4px" }}>
                파츠별 슬롯 (왼쪽 토큰 카드를 드래그하여 슬롯에 놓으세요)
              </div>

              {activeRegSchema?.fields.map((field) => {
                const currentRef = regParts[field.key] || null
                const currentToken = currentRef
                  ? regTokens.find((t) => t.id === currentRef.tokenId) ||
                    allTokens.find((t) => t.id === currentRef.tokenId) ||
                    null
                  : null
                const isDragOver = dragOverFieldKey === field.key

                return (
                  <div
                    key={field.key}
                    data-mb-drop-slot={field.key}
                    className="mb-st-card"
                    style={{
                      border: isDragOver
                        ? "2px dashed #38bdf8"
                        : "1px solid rgba(255,255,255,.08)",
                      background: isDragOver ? "rgba(56,189,248,.14)" : "#20242e",
                      transition: "border-color .12s, background .12s"
                    }}
                  >
                    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px" }}>
                      <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                        <span style={{ fontWeight: 700, fontSize: "13.5px" }}>{field.label}</span>
                        <span className="mb-st-badge">{field.key}</span>
                        {field.isContainer && (
                          <span className="mb-st-badge" style={{ color: "#86efac" }}>
                            컨테이너
                          </span>
                        )}
                      </div>
                      <div style={{ display: "flex", gap: "6px" }}>
                        <button
                          className="mb-st-btn mb-st-btn-pick"
                          onClick={() =>
                            setPickerTarget({
                              label: `[${regName || "새 구조체"}]의 "${field.label}"`,
                              onPick: (picked) => {
                                assignRegTokenToField(field.key, picked)
                                if (!regTokens.some((rt) => rt.id === picked.id)) {
                                  setRegTokens((prev) => [...prev, picked])
                                }
                              }
                            })
                          }
                        >
                          🎯 보드에서 선택
                        </button>
                        {currentRef && (
                          <button
                            className="mb-st-btn"
                            onClick={() =>
                              setRegParts((prev) => ({ ...prev, [field.key]: null }))
                            }
                          >
                            비우기
                          </button>
                        )}
                      </div>
                    </div>

                    {/* 드롭 슬롯 영역 */}
                    {currentToken ? (
                      <div
                        style={{
                          display: "flex",
                          alignItems: "center",
                          gap: "10px",
                          padding: "8px 10px",
                          borderRadius: "7px",
                          background: "rgba(15,23,42,.55)",
                          border: "1px solid rgba(59,130,246,.35)"
                        }}
                      >
                        {currentToken.imageUrl ? (
                          <img className="mb-st-thumb" src={currentToken.imageUrl} alt="" draggable={false} />
                        ) : (
                          <div className="mb-st-thumb" />
                        )}
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <div style={{ display: "flex", alignItems: "center", gap: "6px" }}>
                            <span
                              className="mb-st-badge"
                              style={{ color: TOKEN_TYPE_COLORS[currentToken.type] }}
                            >
                              {TOKEN_TYPE_LABELS[currentToken.type]}
                            </span>
                            <span style={{ fontWeight: 600, fontSize: "13px" }}>
                              {tokenDisplayName(currentToken)}
                            </span>
                          </div>
                          <div style={{ fontSize: "11px", color: "#94a3b8", marginTop: "2px" }}>
                            다른 카드를 이곳에 드롭하면 교체됩니다.
                          </div>
                        </div>
                      </div>
                    ) : (
                      <div
                        style={{
                          padding: "12px",
                          borderRadius: "7px",
                          border: "1.5px dashed rgba(255,255,255,.15)",
                          background: "rgba(15,23,42,.35)",
                          textAlign: "center",
                          fontSize: "12px",
                          color: isDragOver ? "#7dd3fc" : "#64748b"
                        }}
                      >
                        {isDragOver
                          ? "여기에 놓아 슬롯에 지정"
                          : "왼쪽의 토큰 카드를 이곳으로 드래그해서 놓으세요"}
                      </div>
                    )}
                  </div>
                )
              })}
            </div>
          </div>
        ) : activeTab === "structs" ? (
          /* ── 탭 1: 구조체 관리 ── */
          <div className="mb-st-body">
            <div className="mb-st-sidebar">
              <button className="mb-st-btn mb-st-btn-primary" onClick={handleCreateStruct}>
                + 새 구조체
              </button>
              {storeData.structs.length === 0 && (
                <div style={{ fontSize: "12px", color: "#64748b", padding: "8px 4px", lineHeight: 1.5 }}>
                  등록된 구조체가 없습니다.
                  <br />
                  보드에서 토큰들을 드래그 선택 후 우클릭 → <b>구조체로 등록</b>으로 쉽게 추가할 수 있습니다.
                </div>
              )}
              {storeData.structs.map((st) => {
                const sc = storeData.schemas.find((s) => s.id === st.schemaId)
                const resolved = resolvedMap[st.id]
                const totalFields = sc?.fields.length || 0
                const boundCount = sc
                  ? sc.fields.filter((f) => !!st.parts?.[f.key]?.tokenId).length
                  : 0
                const offsceneCount = resolved
                  ? Object.values(resolved.parts).filter((p) => p.status === "offscene").length
                  : 0
                return (
                  <button
                    key={st.id}
                    className={`mb-st-list-item ${st.id === selectedStructId ? "active" : ""}`}
                    onClick={() => setSelectedStructId(st.id)}
                  >
                    <div style={{ fontWeight: 700, fontSize: "13.5px" }}>{st.name}</div>
                    <div style={{ display: "flex", alignItems: "center", gap: "6px", fontSize: "11px", color: "#94a3b8" }}>
                      <span>{sc?.name || "스키마 없음"}</span>
                      <span>
                        · {boundCount}/{totalFields}
                      </span>
                      {offsceneCount > 0 && (
                        <span className="mb-st-badge mb-st-badge-warn">장면 외 {offsceneCount}</span>
                      )}
                    </div>
                  </button>
                )
              })}
            </div>

            <div className="mb-st-main">
              {!selectedStruct ? (
                <div style={{ color: "#64748b", fontSize: "13px", margin: "auto" }}>
                  왼쪽에서 구조체를 선택하거나 새 구조체를 만들어주세요.
                </div>
              ) : (
                <>
                  <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr auto", gap: "10px", alignItems: "end" }}>
                    <div>
                      <label style={{ display: "block", fontSize: "12px", color: "#94a3b8", marginBottom: "5px" }}>
                        구조체 이름
                      </label>
                      <input
                        className="mb-st-input"
                        style={{ width: "100%" }}
                        value={selectedStruct.name}
                        onChange={(e) =>
                          updateStructDraft(selectedStruct.id, (s) => ({
                            ...s,
                            name: e.target.value,
                            updatedAt: Date.now()
                          }))
                        }
                      />
                    </div>
                    <div>
                      <label style={{ display: "block", fontSize: "12px", color: "#94a3b8", marginBottom: "5px" }}>
                        스키마
                      </label>
                      <select
                        className="mb-st-select"
                        style={{ width: "100%" }}
                        value={selectedStruct.schemaId}
                        onChange={(e) =>
                          updateStructDraft(selectedStruct.id, (s) => ({
                            ...s,
                            schemaId: e.target.value,
                            updatedAt: Date.now()
                          }))
                        }
                      >
                        {storeData.schemas.map((sc) => (
                          <option key={sc.id} value={sc.id}>
                            {sc.name}
                          </option>
                        ))}
                      </select>
                    </div>
                    <button
                      className="mb-st-btn mb-st-btn-danger"
                      onClick={() => handleDeleteStruct(selectedStruct.id)}
                    >
                      삭제
                    </button>
                  </div>

                  {/* 파츠 목록 */}
                  {(() => {
                    const sc = storeData.schemas.find((s) => s.id === selectedStruct.schemaId)
                    if (!sc) {
                      return (
                        <div style={{ color: "#f87171", fontSize: "13px" }}>
                          연결된 스키마를 찾을 수 없습니다.
                        </div>
                      )
                    }
                    const resolved = resolvedMap[selectedStruct.id]
                    return sc.fields.map((field) => {
                      const ref = selectedStruct.parts?.[field.key] || null
                      const liveToken = ref
                        ? allTokens.find((t) => t.id === ref.tokenId) || null
                        : null
                      const resolvedPart = resolved?.parts?.[field.key]
                      const isHiddenRemoved =
                        !!ref?.tokenId && !liveToken && resolvedPart?.status === "empty"
                      const isOffscene = !!ref?.tokenId && !liveToken && !isHiddenRemoved

                      return (
                        <div key={field.key} className="mb-st-card">
                          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px" }}>
                            <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                              <span style={{ fontWeight: 700, fontSize: "13.5px" }}>{field.label}</span>
                              <span className="mb-st-badge">{field.key}</span>
                              {field.isContainer && (
                                <span className="mb-st-badge" style={{ color: "#86efac" }}>
                                  컨테이너
                                </span>
                              )}
                            </div>

                            <div style={{ display: "flex", gap: "6px" }}>
                              <button
                                className="mb-st-btn mb-st-btn-pick"
                                onClick={() =>
                                  setPickerTarget({
                                    label: `[${selectedStruct.name}]의 "${field.label}"`,
                                    onPick: (picked) => {
                                      updateStructDraft(selectedStruct.id, (s) => ({
                                        ...s,
                                        parts: { ...s.parts, [field.key]: toPartRef(picked) },
                                        updatedAt: Date.now()
                                      }))
                                      showToast(
                                        `🎯 '${selectedStruct.name}' → ${field.label}에 '${tokenDisplayName(picked)}' 지정됨`
                                      )
                                    }
                                  })
                                }
                              >
                                🎯 보드에서 선택
                              </button>
                              {ref?.tokenId && (
                                <button
                                  className="mb-st-btn"
                                  onClick={() =>
                                    updateStructDraft(selectedStruct.id, (s) => ({
                                      ...s,
                                      parts: { ...s.parts, [field.key]: null },
                                      updatedAt: Date.now()
                                    }))
                                  }
                                >
                                  해제
                                </button>
                              )}
                            </div>
                          </div>

                          {/* 바인딩 상태 표시 */}
                          {!ref?.tokenId || isHiddenRemoved ? (
                            <div style={{ fontSize: "12.5px", color: "#64748b" }}>
                              미지정 — 우측 <b>보드에서 선택</b> 버튼을 눌러 토큰을 지정하세요.
                            </div>
                          ) : isOffscene ? (
                            <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
                              {ref.lastImageUrl && (
                                <img
                                  className="mb-st-thumb"
                                  src={ref.lastImageUrl}
                                  alt=""
                                  style={{ opacity: 0.5 }}
                                />
                              )}
                              <div style={{ display: "flex", flexDirection: "column", gap: "3px" }}>
                                <div style={{ display: "flex", alignItems: "center", gap: "6px" }}>
                                  <span className="mb-st-badge mb-st-badge-warn">
                                    ⚠ 현재 장면에 없음
                                  </span>
                                  {ref.tokenType && (
                                    <span
                                      className="mb-st-badge"
                                      style={{ color: TOKEN_TYPE_COLORS[ref.tokenType] }}
                                    >
                                      {TOKEN_TYPE_LABELS[ref.tokenType]}
                                    </span>
                                  )}
                                  <span style={{ fontSize: "13px", color: "#cbd5e1" }}>
                                    {ref.lastLabel || ref.tokenId}
                                  </span>
                                </div>
                                <div style={{ fontSize: "11px", color: "#94a3b8" }}>
                                  장면 전환으로 숨겨진 마커 패널이거나 삭제된 토큰입니다. (ID: {ref.tokenId.slice(0, 12)})
                                </div>
                              </div>
                            </div>
                          ) : (
                            <div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
                              <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
                                {liveToken?.imageUrl && (
                                  <img className="mb-st-thumb" src={liveToken.imageUrl} alt="" />
                                )}
                                <div style={{ display: "flex", flexDirection: "column", gap: "2px" }}>
                                  <div style={{ display: "flex", alignItems: "center", gap: "6px" }}>
                                    <span
                                      className="mb-st-badge"
                                      style={{ color: TOKEN_TYPE_COLORS[liveToken!.type] }}
                                    >
                                      {TOKEN_TYPE_LABELS[liveToken!.type]}
                                    </span>
                                    <span style={{ fontSize: "13px", fontWeight: 600 }}>
                                      {tokenDisplayName(liveToken!)}
                                    </span>
                                  </div>
                                  <span style={{ fontSize: "11px", color: "#94a3b8" }}>
                                    위치 ({Math.round(liveToken!.x)}, {Math.round(liveToken!.y)}) · 크기{" "}
                                    {liveToken!.width}×{liveToken!.height}
                                  </span>
                                </div>
                              </div>

                              {/* 컨테이너인 경우 현재 위에 놓인 자식 토큰 표시 */}
                              {field.isContainer && resolvedPart && (
                                <div
                                  style={{
                                    padding: "6px 9px",
                                    borderRadius: "6px",
                                    background: "rgba(15,23,42,.55)",
                                    fontSize: "11.5px",
                                    color: "#cbd5e1",
                                    display: "flex",
                                    flexWrap: "wrap",
                                    gap: "6px",
                                    alignItems: "center"
                                  }}
                                >
                                  <span style={{ color: "#94a3b8" }}>
                                    위에 놓인 토큰 ({resolvedPart.children.length}개):
                                  </span>
                                  {resolvedPart.children.length === 0 ? (
                                    <span style={{ color: "#64748b" }}>없음</span>
                                  ) : (
                                    resolvedPart.children.map((ch) => (
                                      <span
                                        key={ch.id}
                                        className="mb-st-badge"
                                        style={{
                                          display: "inline-flex",
                                          alignItems: "center",
                                          gap: "5px",
                                          padding: "3px 8px"
                                        }}
                                      >
                                        {ch.imageUrl && (
                                          <img
                                            src={ch.imageUrl}
                                            alt=""
                                            style={{
                                              width: "18px",
                                              height: "18px",
                                              borderRadius: "4px",
                                              objectFit: "contain",
                                              background: "#0f1117"
                                            }}
                                          />
                                        )}
                                        <span>{tokenDisplayName(ch)}</span>
                                      </span>
                                    ))
                                  )}
                                </div>
                              )}
                            </div>
                          )}
                        </div>
                      )
                    })
                  })()}
                </>
              )}
            </div>
          </div>
        ) : (
          /* ── 탭 2: 스키마 정의 ── */
          <div className="mb-st-body">
            <div className="mb-st-sidebar">
              <button className="mb-st-btn mb-st-btn-primary" onClick={handleCreateSchema}>
                + 새 스키마
              </button>
              {storeData.schemas.map((sc) => (
                <button
                  key={sc.id}
                  className={`mb-st-list-item ${sc.id === selectedSchemaId ? "active" : ""}`}
                  onClick={() => setSelectedSchemaId(sc.id)}
                >
                  <div style={{ fontWeight: 700, fontSize: "13.5px" }}>{sc.name}</div>
                  <div style={{ fontSize: "11px", color: "#94a3b8" }}>
                    필드 {sc.fields.length}개
                  </div>
                </button>
              ))}
            </div>

            <div className="mb-st-main">
              {!selectedSchema ? (
                <div style={{ color: "#64748b", fontSize: "13px", margin: "auto" }}>
                  왼쪽에서 스키마를 선택해주세요.
                </div>
              ) : (
                <>
                  <div style={{ display: "grid", gridTemplateColumns: "1fr auto", gap: "10px", alignItems: "end" }}>
                    <div>
                      <label style={{ display: "block", fontSize: "12px", color: "#94a3b8", marginBottom: "5px" }}>
                        스키마 이름
                      </label>
                      <input
                        className="mb-st-input"
                        style={{ width: "100%" }}
                        value={selectedSchema.name}
                        onChange={(e) =>
                          updateSchemaDraft(selectedSchema.id, (sc) => ({
                            ...sc,
                            name: e.target.value
                          }))
                        }
                      />
                    </div>
                    <button
                      className="mb-st-btn mb-st-btn-danger"
                      onClick={() => handleDeleteSchema(selectedSchema.id)}
                    >
                      스키마 삭제
                    </button>
                  </div>

                  <div>
                    <label style={{ display: "block", fontSize: "12px", color: "#94a3b8", marginBottom: "5px" }}>
                      설명 (선택)
                    </label>
                    <input
                      className="mb-st-input"
                      style={{ width: "100%" }}
                      value={selectedSchema.description || ""}
                      onChange={(e) =>
                        updateSchemaDraft(selectedSchema.id, (sc) => ({
                          ...sc,
                          description: e.target.value
                        }))
                      }
                      placeholder="예: 캐릭터 초상화, SD 토큰, 버프/디버프/아이템 슬롯 묶음"
                    />
                  </div>

                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginTop: "4px" }}>
                    <span style={{ fontSize: "13px", fontWeight: 700, color: "#cbd5e1" }}>
                      구성 필드 (파츠) 정의
                    </span>
                    <button
                      className="mb-st-btn"
                      onClick={() =>
                        updateSchemaDraft(selectedSchema.id, (sc) => ({
                          ...sc,
                          fields: [
                            ...sc.fields,
                            {
                              key: `part_${sc.fields.length + 1}`,
                              label: `파츠 ${sc.fields.length + 1}`,
                              isContainer: false
                            }
                          ]
                        }))
                      }
                    >
                      + 필드 추가
                    </button>
                  </div>

                  {selectedSchema.fields.map((field, idx) => {
                    const patchField = (patch: Partial<StructFieldDef>) => {
                      updateSchemaDraft(selectedSchema.id, (sc) => ({
                        ...sc,
                        fields: sc.fields.map((f, i) => (i === idx ? { ...f, ...patch } : f))
                      }))
                    }

                    return (
                      <div key={idx} className="mb-st-card">
                        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr auto", gap: "8px" }}>
                          <div>
                            <label style={{ display: "block", fontSize: "11px", color: "#94a3b8", marginBottom: "3px" }}>
                              표시 이름 (Label)
                            </label>
                            <input
                              className="mb-st-input"
                              style={{ width: "100%" }}
                              value={field.label}
                              onChange={(e) => patchField({ label: e.target.value })}
                              placeholder="예: 버프 슬롯"
                            />
                          </div>
                          <div>
                            <label style={{ display: "block", fontSize: "11px", color: "#94a3b8", marginBottom: "3px" }}>
                              식별 키 (Key)
                            </label>
                            <input
                              className="mb-st-input"
                              style={{ width: "100%" }}
                              value={field.key}
                              onChange={(e) => patchField({ key: e.target.value.replace(/\s+/g, "_") })}
                              placeholder="예: buff_slot"
                            />
                          </div>
                          <div style={{ display: "flex", alignItems: "end" }}>
                            <button
                              className="mb-st-btn mb-st-btn-danger"
                              onClick={() =>
                                updateSchemaDraft(selectedSchema.id, (sc) => ({
                                  ...sc,
                                  fields: sc.fields.filter((_, i) => i !== idx)
                                }))
                              }
                            >
                              삭제
                            </button>
                          </div>
                        </div>

                        <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "12px", fontSize: "12px" }}>
                          <label style={{ display: "flex", alignItems: "center", gap: "5px", cursor: "pointer", color: "#cbd5e1" }}>
                            <input
                              type="checkbox"
                              checked={!!field.isContainer}
                              onChange={(e) => patchField({ isContainer: e.target.checked })}
                            />
                            <span>컨테이너 슬롯 (위에 올려진 토큰 자동 집계)</span>
                          </label>

                          <div style={{ display: "flex", alignItems: "center", gap: "5px", marginLeft: "auto" }}>
                            <span style={{ color: "#94a3b8", fontSize: "11px" }}>허용 타입:</span>
                            {ALL_TOKEN_TYPES.map((tp) => {
                              const checked =
                                !field.allowedTypes ||
                                field.allowedTypes.length === 0 ||
                                field.allowedTypes.includes(tp)
                              return (
                                <label
                                  key={tp}
                                  style={{
                                    display: "inline-flex",
                                    alignItems: "center",
                                    gap: "3px",
                                    fontSize: "11px",
                                    cursor: "pointer",
                                    color: checked ? TOKEN_TYPE_COLORS[tp] : "#64748b"
                                  }}
                                >
                                  <input
                                    type="checkbox"
                                    checked={checked}
                                    onChange={(e) => {
                                      const base =
                                        !field.allowedTypes || field.allowedTypes.length === 0
                                          ? [...ALL_TOKEN_TYPES]
                                          : [...field.allowedTypes]
                                      const next = e.target.checked
                                        ? Array.from(new Set([...base, tp]))
                                        : base.filter((x) => x !== tp)
                                      patchField({
                                        allowedTypes:
                                          next.length === ALL_TOKEN_TYPES.length ? undefined : next
                                      })
                                    }}
                                  />
                                  <span>{TOKEN_TYPE_LABELS[tp]}</span>
                                </label>
                              )
                            })}
                          </div>
                        </div>
                      </div>
                    )
                  })}
                </>
              )}
            </div>
          </div>
        )}

        {/* Footer */}
        <div className="mb-st-footer">
          <span style={{ fontSize: "11.5px", color: "#94a3b8" }}>
            {isLoading
              ? "보드 상태를 불러오는 중..."
              : "저장 위치: 시나리오 텍스트 (#MBH_STRUCTS) · 장면 전환으로 숨겨진 마커도 안전하게 유지됩니다."}
          </span>
          <div style={{ display: "flex", gap: "8px" }}>
            {viewMode === "register" ? (
              <>
                <button className="mb-st-btn" onClick={() => setIsOpen(false)}>
                  취소
                </button>
                <button
                  className="mb-st-btn mb-st-btn-primary"
                  disabled={isSaving}
                  onClick={handleConfirmRegister}
                >
                  {isSaving ? "저장 중..." : "구조체 등록 및 저장"}
                </button>
              </>
            ) : (
              <>
                <button className="mb-st-btn" onClick={() => refreshFromBoard()}>
                  새로고침
                </button>
                <button
                  className="mb-st-btn mb-st-btn-primary"
                  disabled={isSaving}
                  onClick={() =>
                    persistStore(storeData, "✅ 구조체 설정이 시나리오 텍스트(#MBH_STRUCTS)에 저장되었습니다.")
                  }
                >
                  {isSaving ? "저장 중..." : "시나리오 텍스트에 저장"}
                </button>
              </>
            )}
          </div>
        </div>
      </div>

      {/* 포인터 드래그 중 커서를 따라다니는 플로팅 카드 */}
      {dragState?.active && (
        <div
          style={{
            position: "fixed",
            left: `${dragState.x + 12}px`,
            top: `${dragState.y + 12}px`,
            zIndex: 20010,
            pointerEvents: "none",
            display: "flex",
            alignItems: "center",
            gap: "8px",
            padding: "8px 11px",
            borderRadius: "8px",
            background: "rgba(15,23,42,.95)",
            border: "1.5px solid #38bdf8",
            boxShadow: "0 10px 28px rgba(0,0,0,.65)",
            color: "#f8fafc",
            maxWidth: "240px"
          }}
        >
          {dragState.token.imageUrl && (
            <img className="mb-st-thumb" src={dragState.token.imageUrl} alt="" />
          )}
          <div style={{ minWidth: 0 }}>
            <div
              style={{
                fontSize: "12.5px",
                fontWeight: 700,
                overflow: "hidden",
                textOverflow: "ellipsis",
                whiteSpace: "nowrap"
              }}
            >
              {tokenDisplayName(dragState.token)}
            </div>
            <span
              className="mb-st-badge"
              style={{ color: TOKEN_TYPE_COLORS[dragState.token.type], marginTop: "2px" }}
            >
              {TOKEN_TYPE_LABELS[dragState.token.type]}
            </span>
          </div>
        </div>
      )}
    </div>
  )
}

// ══════════════════════════════════════════════════════════════
// React 마운트 & 상단 바 버튼 주입
// ══════════════════════════════════════════════════════════════

let reactRoot: Root | null = null

function ensureAppMounted() {
  ensureStyles()
  let host = document.getElementById(ROOT_CONTAINER_ID)
  if (!host) {
    host = document.createElement("div")
    host.id = ROOT_CONTAINER_ID
    document.body.appendChild(host)
  }
  if (!reactRoot) {
    reactRoot = createRoot(host)
    reactRoot.render(<StructManagerApp />)
  }
}

function injectHeaderButton() {
  if (document.getElementById(HEADER_BTN_ID)) return

  const header =
    document.querySelector("#root > div > header") || document.querySelector("header")
  if (!header) return

  // 아바타 버튼 찾기 ([컷인 목록]과 아바타 버튼 사이에 삽입)
  const avatarEl =
    header.querySelector(".MuiAvatar-root") ||
    header.querySelector('button img[alt]') ||
    header.querySelector("button img")
  const avatarBtn = avatarEl?.closest("button") as HTMLButtonElement | null
  if (!avatarBtn || !avatarBtn.parentElement) return

  // 컷인 목록 버튼이 있으면 같은 컨테이너의 스타일 참조
  const siblingIconBtn = header.querySelector(
    'button[aria-label*="컷인"], button[aria-label*="カットイン"], button.MuiIconButton-root'
  ) as HTMLButtonElement | null

  const btn = document.createElement("button")
  btn.id = HEADER_BTN_ID
  btn.type = "button"
  btn.className =
    siblingIconBtn?.className ||
    "MuiButtonBase-root MuiIconButton-root MuiIconButton-colorInherit MuiIconButton-sizeMedium"
  btn.setAttribute("aria-label", "구조체 관리")
  btn.title = "구조체 관리"
  btn.innerHTML = PUZZLE_SVG
  btn.style.color = "inherit"

  btn.addEventListener("click", (e) => {
    e.preventDefault()
    e.stopPropagation()
    openStructManagerModal("structs")
  })

  // 아바타 버튼이 Tooltip용 span 등으로 감싸져 있다면 그 바깥 앞에 삽입
  const insertAnchor =
    avatarBtn.parentElement.tagName === "SPAN" && avatarBtn.parentElement.parentElement
      ? avatarBtn.parentElement
      : avatarBtn

  insertAnchor.parentElement?.insertBefore(btn, insertAnchor)
}

export function initStructManager() {
  ensureAppMounted()
  injectHeaderButton()

  const observer = new MutationObserver(() => {
    if (!document.getElementById(HEADER_BTN_ID)) {
      injectHeaderButton()
    }
  })
  observer.observe(document.body, { childList: true, subtree: true })
}
