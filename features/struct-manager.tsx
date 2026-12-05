import React, { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { createRoot, type Root } from "react-dom/client"

import { ccf } from "~core/isolated/ccfolia-api"
import {
  BUILTIN_CONTAINER_SCHEMA_ID,
  BUILTIN_FLOATING_TEXT_SCHEMA_ID,
  BUILTIN_GROUP_SCHEMA_ID,
  BUILTIN_OVERLAY_SCHEMA_ID,
  EXTENSION_OBJECT_META_MAP,
  isBuiltinLockedSchemaId,
  resolveEffectiveAutoDelete,
  resolveFloatingTextExtConfig,
  resolveStructKind,
  sanitizeFloatingTextSingleLine
} from "~utils/extension-objects"
import { isFeatureEnabledSync } from "~utils/feature-manager"
import { showToast } from "~utils/isolated/toast"
import {
  addTagsToText,
  buildTokenTagPatchData,
  formatTagBracket,
  getTokenTagSourceText,
  isTaggableTokenType,
  matchesTagQuery,
  normalizeTagName,
  parseTagInputList,
  removeTagsFromText,
  renameTagInText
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
  ContainerLayoutConfig,
  ExtensionObjectKind,
  HoveredTokenHit,
  ResolvedBoardStruct,
  StructFieldDef,
  TemplateCharacterSpawnChoice,
  TokenTagUpdateOp
} from "~utils/types"

import { CreateObjectCatalog } from "./ext-objects/CreateObjectCatalog"
import { SPECIALIZED_OBJECT_EDITORS } from "./ext-objects/object-registry"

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

const GROUP_SCHEMA_ID = BUILTIN_GROUP_SCHEMA_ID

function isLockedSchema(schemaId?: string | null): boolean {
  return isBuiltinLockedSchemaId(schemaId)
}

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

function toStructPartRef(s: BoardStructInstance): BoardStructPartRef {
  return {
    structId: s.id,
    lastLabel: s.name
  }
}

function normalizePartRefs(val: BoardStructPartValue | undefined): BoardStructPartRef[] {
  if (!val) return []
  const arr = Array.isArray(val) ? val : [val]
  return arr.filter((r): r is BoardStructPartRef => !!r && !!(r.tokenId || r.structId))
}

function packPartValue(refs: BoardStructPartRef[], isMultiple?: boolean): BoardStructPartValue {
  if (isMultiple) {
    return refs
  }
  return refs[0] || null
}

/**
 * 스키마 편집 시 해당 스키마를 사용하는 모든 구조체의 parts 데이터를 새 스키마 정의에 맞게 동기화/정규화합니다.
 */
function syncStructsWithSchema(
  structsList: BoardStructInstance[],
  updatedSchema: BoardStructSchema
): BoardStructInstance[] {
  return structsList.map((st) => {
    if (st.schemaId !== updatedSchema.id) return st
    const nextParts: Record<string, BoardStructPartValue> = {}
    for (const field of updatedSchema.fields) {
      const targetType = field.targetType || "token"
      const rawRefs = normalizePartRefs(st.parts?.[field.key]).filter((r) =>
        targetType === "struct" ? !!r.structId : !!r.tokenId
      )
      nextParts[field.key] = packPartValue(rawRefs, field.multiple)
    }
    return {
      ...st,
      parts: nextParts
    }
  })
}

/**
 * 순환 참조 방지: currentStructId 자기 자신과, currentStructId를 직/간접적으로 참조하는 모든 상위(조상) 구조체 ID 집합을 반환합니다.
 */
function getForbiddenTargetStructIds(
  currentStructId: string | null,
  allStructs: BoardStructInstance[]
): Set<string> {
  const forbidden = new Set<string>()
  if (!currentStructId) return forbidden
  forbidden.add(currentStructId)

  // childId -> Set<parentStructId> 역방향 참조 그래프 구축
  const parentsOf = new Map<string, Set<string>>()
  for (const st of allStructs) {
    for (const val of Object.values(st.parts || {})) {
      for (const ref of normalizePartRefs(val)) {
        if (ref.structId) {
          let set = parentsOf.get(ref.structId)
          if (!set) {
            set = new Set<string>()
            parentsOf.set(ref.structId, set)
          }
          set.add(st.id)
        }
      }
    }
  }

  // BFS로 조상 구조체 탐색
  const queue: string[] = [currentStructId]
  while (queue.length > 0) {
    const cur = queue.shift()!
    const parents = parentsOf.get(cur)
    if (!parents) continue
    for (const pId of parents) {
      if (!forbidden.has(pId)) {
        forbidden.add(pId)
        queue.push(pId)
      }
    }
  }

  return forbidden
}

function findTokenOwnerInList(
  structsList: BoardStructInstance[],
  schemasList: BoardStructSchema[],
  tokenId: string
): { struct: BoardStructInstance; schema: BoardStructSchema | null; field: StructFieldDef } | null {
  const schemaById = new Map<string, BoardStructSchema>()
  for (const s of schemasList) schemaById.set(s.id, s)

  for (const st of structsList) {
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
}

function stripTokenIdsFromStructs(
  structsList: BoardStructInstance[],
  schemasList: BoardStructSchema[],
  tokenIdsToRemove: Set<string>
): BoardStructInstance[] {
  if (tokenIdsToRemove.size === 0) return structsList
  const schemaById = new Map<string, BoardStructSchema>()
  for (const s of schemasList) schemaById.set(s.id, s)

  return structsList.map((st) => {
    const schema = schemaById.get(st.schemaId)
    const kind = resolveStructKind(st, schema)
    let changed = false
    const nextParts: Record<string, BoardStructPartValue> = { ...(st.parts || {}) }

    for (const [key, val] of Object.entries(nextParts)) {
      const field = schema?.fields.find((f) => f.key === key)
      if (field && field.targetType === "struct") continue
      if (kind === "overlay" && key === "target") continue
      const refs = normalizePartRefs(val)
      const filtered = refs.filter((r) => !r.tokenId || !tokenIdsToRemove.has(r.tokenId))
      if (filtered.length !== refs.length) {
        changed = true
        nextParts[key] = packPartValue(filtered, field?.multiple ?? Array.isArray(val))
      }
    }

    return changed ? { ...st, parts: nextParts, updatedAt: Date.now() } : st
  })
}

function filterSurvivingStructsAfterStrip(
  structsList: BoardStructInstance[],
  schemasList: BoardStructSchema[]
): BoardStructInstance[] {
  const schemaById = new Map(schemasList.map((s) => [s.id, s]))
  return structsList.filter((st) => {
    const sc = schemaById.get(st.schemaId) || null
    if (!resolveEffectiveAutoDelete(st, sc)) return true
    const kind = resolveStructKind(st, sc)
    if (kind === "overlay") {
      return normalizePartRefs(st.parts?.sticker).length > 0
    }
    const totalRefs = Object.values(st.parts || {}).reduce(
      (sum, val) => sum + normalizePartRefs(val).length,
      0
    )
    if (kind === "group") {
      return totalRefs >= 2
    }
    return totalRefs >= 1
  })
}

function autoMapTokensToSchema(
  selectedTokens: BoardToken[],
  schema: BoardStructSchema,
  existingStructs: BoardStructInstance[] = [],
  existingSchemas: BoardStructSchema[] = []
): Record<string, BoardStructPartValue> {
  const result: Record<string, BoardStructPartValue> = {}
  const used = new Set<string>()
  let charName = ""

  // 이미 다른 구조체가 소유 중인 토큰은 자동 매핑에서 제외 (수동 드래그/선택 시 소유권 이전 확인)
  const ownedIds = new Set<string>()
  for (const t of selectedTokens) {
    if (findTokenOwnerInList(existingStructs, existingSchemas, t.id)) {
      ownedIds.add(t.id)
    }
  }
  const availableTokens = selectedTokens.filter((t) => !ownedIds.has(t.id))

  // 구조체 참조 필드는 빈 값으로 초기화
  for (const field of schema.fields) {
    if (field.targetType === "struct") {
      result[field.key] = field.multiple ? [] : null
    }
  }

  const tokenFields = schema.fields.filter((f) => (f.targetType || "token") === "token")

  // 1차: 캐릭터 대표 토큰 필드('캐릭터' / portrait) 우선 매칭
  for (const field of tokenFields) {
    if (field.multiple || field.isContainer) continue
    const looksLikeCharacter =
      field.key === "portrait" ||
      field.label.includes("캐릭터") ||
      field.label.toLowerCase().includes("character")
    if (!looksLikeCharacter) continue

    const found = availableTokens.find((t) => !used.has(t.id) && t.type === "roomCharacter")
    if (found) {
      result[field.key] = toPartRef(found)
      used.add(found.id)
      if (found.label) charName = found.label.trim()
    }
  }

  // 2차: 단일 비컨테이너 필드(SD 토큰 등)에 캐릭터 이름과 같은 라벨의 토큰 우선 매칭
  if (charName) {
    for (const field of tokenFields) {
      if (field.multiple || result[field.key] || field.isContainer) continue
      const matchByName = availableTokens.find(
        (t) => !used.has(t.id) && t.label.trim() === charName
      )
      if (matchByName) {
        result[field.key] = toPartRef(matchByName)
        used.add(matchByName.id)
      }
    }
  }

  // 3차: 남은 토큰들을 위->아래(y), 왼->오른(x) 순으로 정렬
  const remaining = availableTokens
    .filter((t) => !used.has(t.id))
    .sort((a, b) => (a.y !== b.y ? a.y - b.y : a.x - b.x))

  const pickNextForField = (field: StructFieldDef): BoardToken | null => {
    const candidates = remaining.filter((t) => !used.has(t.id))
    if (candidates.length === 0) return null
    if (field.isContainer) {
      // 컨테이너 슬롯 자체는 패널(스크린/마커)을 우선 배정
      return (
        candidates.find((t) => t.type === "roomItem" || t.type === "roomMarker") || candidates[0]
      )
    }
    return candidates[0]
  }

  // 3-1차: 단일 토큰 필드부터 순서대로 매칭
  for (const field of tokenFields) {
    if (field.multiple || result[field.key]) continue
    const chosen = pickNextForField(field)
    if (chosen) {
      result[field.key] = toPartRef(chosen)
      used.add(chosen.id)
    } else {
      result[field.key] = null
    }
  }

  // 3-2차: 다중 파츠(multiple: true) 토큰 필드에 남은 토큰 배정
  for (const field of tokenFields) {
    if (!field.multiple) continue
    const matched: BoardStructPartRef[] = []
    for (const t of remaining) {
      if (used.has(t.id)) continue
      if (field.isContainer && t.type !== "roomItem" && t.type !== "roomMarker") {
        continue
      }
      matched.push(toPartRef(t))
      used.add(t.id)
    }
    result[field.key] = matched
  }

  return result
}

// ══════════════════════════════════════════════════════════════
// 스타일 주입
// ══════════════════════════════════════════════════════════════

const MODAL_CSS = `
#mb-struct-overlay{position:fixed;inset:0;z-index:20000;background:rgba(0,0,0,.3);display:flex;align-items:center;justify-content:center;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,"Noto Sans KR",sans-serif;color:#e5e7eb;box-sizing:border-box}
#mb-struct-overlay *,#mb-struct-overlay *::before,#mb-struct-overlay *::after{box-sizing:border-box}
#mb-struct-dialog{width:950px;max-width:95vw;height:680px;max-height:90vh;background:#1a1d24;border:1px solid rgba(255,255,255,.1);border-radius:12px;display:flex;flex-direction:column;overflow:hidden;box-shadow:0 24px 70px rgba(0,0,0,.75)}
.mb-st-header{display:flex;align-items:center;justify-content:space-between;padding:12px 18px;background:#13161c;border-bottom:1px solid rgba(255,255,255,.08)}
.mb-st-title{display:flex;align-items:center;gap:8px;font-size:15px;font-weight:700;color:#93c5fd}
.mb-st-tabs{display:flex;gap:6px;margin-left:16px}
.mb-st-tab{background:transparent;border:1px solid transparent;color:#9ca3af;padding:5px 12px;border-radius:6px;font-size:13px;font-weight:600;cursor:pointer}
.mb-st-tab.active{background:rgba(59,130,246,.18);border-color:rgba(59,130,246,.45);color:#bfdbfe}
.mb-st-close{background:none;border:none;color:#9ca3af;font-size:20px;cursor:pointer;padding:2px 6px;border-radius:6px}
.mb-st-close:hover{background:rgba(255,255,255,.08);color:#fff}
.mb-st-body{flex:1;display:flex;min-height:0;min-width:0;overflow:hidden}
.mb-st-sidebar{width:265px;flex-shrink:0;background:#14171e;border-right:1px solid rgba(255,255,255,.08);display:flex;flex-direction:column;padding:12px;gap:8px;overflow-y:scroll;overflow-x:hidden}
.mb-st-main{flex:1;min-width:0;padding:16px 20px;overflow-y:auto;overflow-x:hidden;display:flex;flex-direction:column;gap:14px}
.mb-st-list-item{display:flex;flex-direction:column;gap:3px;padding:9px 11px;border-radius:8px;border:1px solid rgba(255,255,255,.06);background:rgba(255,255,255,.02);cursor:pointer;text-align:left;color:#e5e7eb;width:100%;max-width:100%;min-width:0}
.mb-st-list-item:hover{background:rgba(255,255,255,.06)}
.mb-st-list-item.active{background:rgba(59,130,246,.16);border-color:rgba(59,130,246,.5)}
.mb-st-btn{display:inline-flex;align-items:center;justify-content:center;gap:5px;padding:7px 12px;border-radius:7px;font-size:12.5px;font-weight:600;cursor:pointer;border:1px solid rgba(255,255,255,.12);background:#252a35;color:#e5e7eb;transition:background .15s;flex-shrink:0}
.mb-st-btn:hover{background:#313847}
.mb-st-btn-primary{background:#2563eb;border-color:#3b82f6;color:#fff}
.mb-st-btn-primary:hover{background:#1d4ed8}
.mb-st-btn-danger{background:rgba(239,68,68,.15);border-color:rgba(239,68,68,.4);color:#fca5a5}
.mb-st-btn-danger:hover{background:rgba(239,68,68,.28)}
.mb-st-btn-pick{background:rgba(14,165,233,.15);border-color:rgba(56,189,248,.45);color:#7dd3fc}
.mb-st-btn-pick:hover{background:rgba(14,165,233,.28)}
.mb-st-input,.mb-st-select{background:#11141a;border:1px solid rgba(255,255,255,.14);border-radius:6px;padding:7px 10px;color:#f3f4f6;font-size:13px;outline:none;box-sizing:border-box;min-width:0;max-width:100%}
.mb-st-select{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.mb-st-input:focus,.mb-st-select:focus{border-color:#60a5fa}
.mb-st-input:disabled,.mb-st-select:disabled{opacity:.62;cursor:not-allowed}
.mb-st-card{background:#20242e;border:1px solid rgba(255,255,255,.08);border-radius:9px;padding:12px 14px;display:flex;flex-direction:column;gap:8px;min-width:0;max-width:100%}
.mb-st-badge{display:inline-flex;align-items:center;padding:2px 7px;border-radius:999px;font-size:11px;font-weight:600;background:rgba(255,255,255,.08);color:#d1d5db}
.mb-st-badge-warn{background:rgba(245,158,11,.18);color:#fcd34d;border:1px solid rgba(245,158,11,.35)}
.mb-st-thumb{width:34px;height:34px;border-radius:6px;object-fit:contain;background:#0f1117;border:1px solid rgba(255,255,255,.1);flex-shrink:0}
.mb-st-footer{display:flex;align-items:center;justify-content:space-between;padding:10px 18px;background:#13161c;border-top:1px solid rgba(255,255,255,.08)}
.mb-st-group-header{display:flex;align-items:center;justify-content:space-between;padding:6px 4px 3px 4px;font-size:11.5px;font-weight:700;color:#93c5fd;border-bottom:1px solid rgba(255,255,255,.07);margin-top:4px}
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

type ManagerTab = "structs" | "schemas" | "templates" | "tags"

type ModalOpenRequest =
  | { mode: "manager"; initialTab?: ManagerTab; targetStructId?: string }
  | { mode: "create-ext-object"; selectedObjects?: Array<{ selectType: string; id: string }> }
  | { mode: "register"; selectedObjects: Array<{ selectType: string; id: string }> }
  | { mode: "batch-tags"; selectedObjects: Array<{ selectType: string; id: string }> }

let openModalHandler: ((req: ModalOpenRequest) => void) | null = null

export function openStructManagerModal(initialTab: ManagerTab = "structs") {
  if (!isFeatureEnabledSync("struct-manager", true)) return
  ensureAppMounted()
  openModalHandler?.({ mode: "manager", initialTab })
}

export function openExtensionObjectEditor(structId: string) {
  if (!isFeatureEnabledSync("struct-manager", true)) return
  ensureAppMounted()
  openModalHandler?.({ mode: "manager", initialTab: "structs", targetStructId: structId })
}

export function openExtensionObjectCreator(
  selectedObjects: Array<{ selectType: string; id: string }> = []
) {
  if (!isFeatureEnabledSync("struct-manager", true)) return
  ensureAppMounted()
  openModalHandler?.({ mode: "create-ext-object", selectedObjects })
}

export function openStructRegisterFromSelection(
  selectedObjects: Array<{ selectType: string; id: string }>
) {
  if (!isFeatureEnabledSync("struct-manager", true)) return
  ensureAppMounted()
  openModalHandler?.({ mode: "register", selectedObjects })
}

export function openTagBatchFromSelection(
  selectedObjects: Array<{ selectType: string; id: string }>
) {
  if (!isFeatureEnabledSync("struct-manager", true)) return
  ensureAppMounted()
  openModalHandler?.({ mode: "batch-tags", selectedObjects })
}

export async function quickGroupFromSelection(
  selectedObjects: Array<{ selectType: string; id: string }>
) {
  if (!isFeatureEnabledSync("struct-manager", true)) return

  const selectedIdSet = new Set(selectedObjects.map((o) => o.id).filter(Boolean))
  if (selectedIdSet.size < 2) {
    showToast("\u{2757} 그룹은 2개 이상의 토큰을 선택해야 만들 수 있습니다.")
    return
  }

  try {
    const [storeData, visibleTokens] = await Promise.all([
      ccf.structs.loadStore(),
      ccf.structs.getNormalizedTokens(false)
    ])

    const matchedTokens = visibleTokens.filter((t) => selectedIdSet.has(t.id))
    if (matchedTokens.length < 2) {
      showToast("\u{2757} 보드에서 선택된 토큰이 2개 미만입니다.")
      return
    }

    // 기존 '그룹' 스키마 탐색 (구버전 시나리오 노트에는 없을 수 있으므로 자동 보완)
    let nextSchemas = [...storeData.schemas]
    let groupSchema =
      nextSchemas.find((s) => s.id === "schema_group") ||
      nextSchemas.find((s) => s.name.trim() === "그룹")

    if (!groupSchema) {
      groupSchema = {
        id: "schema_group",
        name: "그룹",
        description: "토큰들을 묶어서 이동시킬 수 있습니다.",
        builtinKind: "group",
        autoDeleteWhenEmpty: true,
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
      nextSchemas = [groupSchema, ...nextSchemas]
    }

    // 동일 토큰 집합이 이미 하나의 '그룹' 구조체에 정확히 묶여 있는 경우 중복 생성 방지
    const ownerHits = matchedTokens
      .map((tk) => ({
        token: tk,
        owner: findTokenOwnerInList(storeData.structs, nextSchemas, tk.id)
      }))
      .filter(
        (x): x is { token: BoardToken; owner: NonNullable<ReturnType<typeof findTokenOwnerInList>> } =>
          !!x.owner
      )

    if (ownerHits.length === matchedTokens.length) {
      const uniqueOwnerIds = new Set(ownerHits.map((x) => x.owner.struct.id))
      if (uniqueOwnerIds.size === 1) {
        const existingGroup = ownerHits[0].owner.struct
        if (existingGroup.schemaId === groupSchema.id) {
          const existingTokenCount = normalizePartRefs(
            Object.values(existingGroup.parts || {}).flatMap((v) => normalizePartRefs(v))
          ).filter((r) => !!r.tokenId).length

          if (existingTokenCount === matchedTokens.length) {
            if (!existingGroup.syncMovement) {
              const updatedData: BoardStructStoreData = {
                ...storeData,
                schemas: nextSchemas,
                structs: storeData.structs.map((st) =>
                  st.id === existingGroup.id
                    ? { ...st, syncMovement: true, updatedAt: Date.now() }
                    : st
                )
              }
              await ccf.structs.saveStore(updatedData)
              showToast(`\u{1F6D7} '${existingGroup.name}'의 단체 이동을 활성화했습니다.`)
            } else {
              showToast(`\u{2139}\u{FE0F} 이미 '${existingGroup.name}' 그룹으로 묶여 있습니다.`)
            }
            return
          }
        }
      }
    }

    // 1:1 소유권 충돌 시 기존 구조체 해제 확인
    if (ownerHits.length > 0) {
      const conflictStructNames = Array.from(
        new Set(ownerHits.map((x) => `'${x.owner.struct.name}'`))
      ).join(", ")
      const ok = confirm(
        `선택한 토큰 중 ${ownerHits.length}개가 이미 다른 구조체(${conflictStructNames})에 소속되어 있습니다.\n\n기존 구조체에서 연결을 해제하고 새 그룹으로 묶으시겠습니까?`
      )
      if (!ok) return
    }

    const claimedTokenIds = new Set(matchedTokens.map((t) => t.id))
    const strippedStructs = filterSurvivingStructsAfterStrip(
      stripTokenIdsFromStructs(storeData.structs, nextSchemas, claimedTokenIds),
      nextSchemas
    )

    const hasTokenField = groupSchema.fields.some((f) => (f.targetType || "token") === "token")
    const parts = hasTokenField
      ? autoMapTokensToSchema(matchedTokens, groupSchema, strippedStructs, nextSchemas)
      : { tokens: matchedTokens.map(toPartRef) }

    const sameSchemaCount = strippedStructs.filter((s) => s.schemaId === groupSchema!.id).length
    const newStruct: BoardStructInstance = {
      id: genId("struct"),
      schemaId: groupSchema.id,
      kind: "group",
      name: `${groupSchema.name} ${sameSchemaCount + 1}`,
      parts,
      syncMovement: groupSchema.defaultSyncMovement !== false,
      autoDeleteWhenEmpty: true,
      updatedAt: Date.now()
    }

    const nextData: BoardStructStoreData = {
      ...storeData,
      schemas: nextSchemas,
      structs: [...strippedStructs, newStruct]
    }

    await ccf.structs.saveStore(nextData)
    showToast(
      `\u{1F6D7} '${newStruct.name}' 그룹으로 묶었습니다. (토큰 ${matchedTokens.length}개)`
    )
  } catch (err: any) {
    console.error("[MBH Structs] 그룹으로 묶기 실패:", err)
    showToast(`\u{2757} 그룹 등록 실패: ${err?.message || "알 수 없는 오류"}`)
  }
}

export async function quickCreateObjectFromSingleToken(
  tokenId: string,
  kind: "container" | "floating_text" | "overlay"
) {
  if (!isFeatureEnabledSync("struct-manager", true)) return
  try {
    const [storeData, fullTokens] = await Promise.all([
      ccf.structs.loadStore(),
      ccf.structs.getNormalizedTokens(true)
    ])
    const tk = fullTokens.find((t) => t.id === tokenId)
    if (!tk) {
      showToast("\u{2757} 보드에서 대상 토큰을 찾지 못했습니다.")
      return
    }

    if (kind === "floating_text" && tk.type !== "roomItem") {
      showToast("\u{2757} 라벨은 스크린 패널에만 적용할 수 있습니다.")
      return
    }
    if (
      (kind === "container" || kind === "overlay") &&
      tk.type !== "roomItem" &&
      tk.type !== "roomMarker"
    ) {
      showToast("\u{2757} 스크린 패널 또는 마커 패널만 사용할 수 있습니다.")
      return
    }

    const existingOwner = findTokenOwnerInList(storeData.structs, storeData.schemas, tk.id)
    if (existingOwner) {
      const ok = confirm(
        `'${tokenDisplayName(tk)}' 토큰은 이미 '${existingOwner.struct.name}'에 소속되어 있습니다.\n기존 연결을 해제하고 새로 만드시겠습니까?`
      )
      if (!ok) return
    }

    if (kind === "floating_text") {
      const patchData: Record<string, any> = { owner: null }
      if (tk.closed === true) patchData.closed = false
      await ccf.tokens.patch(tk.id, patchData)
    }

    const strippedStructs = filterSurvivingStructsAfterStrip(
      stripTokenIdsFromStructs(storeData.structs, storeData.schemas, new Set([tk.id])),
      storeData.schemas
    )

    const countOfKind = strippedStructs.filter((s) => {
      const sc = storeData.schemas.find((x) => x.id === s.schemaId)
      return resolveStructKind(s, sc) === kind
    }).length

    let newStruct: BoardStructInstance
    if (kind === "container") {
      newStruct = {
        id: genId("struct"),
        schemaId: BUILTIN_CONTAINER_SCHEMA_ID,
        kind: "container",
        name: tk.label ? `${tk.label} 트레이` : `트레이 ${countOfKind + 1}`,
        parts: { panel: toPartRef(tk) },
        syncMovement: true,
        autoDeleteWhenEmpty: true,
        autoArrangeOnDrop: true,
        updatedAt: Date.now()
      }
    } else if (kind === "floating_text") {
      newStruct = {
        id: genId("struct"),
        schemaId: BUILTIN_FLOATING_TEXT_SCHEMA_ID,
        kind: "floating_text",
        name: tk.label ? `${tk.label} 라벨` : `라벨 ${countOfKind + 1}`,
        parts: { panel: toPartRef(tk) },
        syncMovement: false,
        autoDeleteWhenEmpty: true,
        extConfig: { editableByAnyone: false },
        updatedAt: Date.now()
      }
    } else {
      newStruct = {
        id: genId("struct"),
        schemaId: BUILTIN_OVERLAY_SCHEMA_ID,
        kind: "overlay",
        name: tk.label ? `${tk.label} 스티커` : `스티커 ${countOfKind + 1}`,
        parts: { sticker: toPartRef(tk), target: null },
        syncMovement: false,
        autoDeleteWhenEmpty: true,
        extConfig: {
          targetTagFilter: [],
          targetLabelFilter: "",
          copyDescription: true,
          copyClickAction: true
        },
        updatedAt: Date.now()
      }
    }

    const nextData: BoardStructStoreData = {
      ...storeData,
      structs: [...strippedStructs, newStruct]
    }
    await ccf.structs.saveStore(nextData)
    const meta = EXTENSION_OBJECT_META_MAP[kind]
    showToast(`${meta.icon} '${newStruct.name}' 생성 완료`)
    openExtensionObjectEditor(newStruct.id)
  } catch (err: any) {
    console.error("[MBH ExtObj] 빠른 생성 실패:", err)
    showToast(`\u{2757} 생성 실패: ${err?.message || "오류"}`)
  }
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

function hasAnyLayoutConfig(cfg?: ContainerLayoutConfig): boolean {
  if (!cfg) return false
  return Object.values(cfg).some((v) => v !== undefined)
}

function cleanLayoutConfig(cfg: ContainerLayoutConfig): ContainerLayoutConfig | undefined {
  const out: ContainerLayoutConfig = {}
  if (typeof cfg.maxItems === "number" && Number.isFinite(cfg.maxItems) && cfg.maxItems > 0) {
    out.maxItems = Math.floor(cfg.maxItems)
  }
  const setNonNeg = (key: "offsetTop" | "offsetLeft" | "offsetRight" | "offsetBottom" | "gapX" | "gapY") => {
    const v = cfg[key]
    if (typeof v === "number" && Number.isFinite(v) && v >= 0) {
      out[key] = v
    }
  }
  setNonNeg("offsetTop")
  setNonNeg("offsetLeft")
  setNonNeg("offsetRight")
  setNonNeg("offsetBottom")
  setNonNeg("gapX")
  setNonNeg("gapY")
  if (cfg.flow === "row" || cfg.flow === "col") out.flow = cfg.flow
  if (cfg.overflowPolicy === "reject" || cfg.overflowPolicy === "adjacent") {
    out.overflowPolicy = cfg.overflowPolicy
  }
  return Object.keys(out).length > 0 ? out : undefined
}

function formatContainerLayoutSummary(cfg?: ContainerLayoutConfig): string {
  if (!cfg || !hasAnyLayoutConfig(cfg)) return "기본값 (무제한 · 여백 0 · 가로)"
  const parts: string[] = []
  if (cfg.maxItems && cfg.maxItems > 0) parts.push(`최대 ${cfg.maxItems}`)
  const margins = [
    cfg.offsetTop ? `상${cfg.offsetTop}` : "",
    cfg.offsetLeft ? `좌${cfg.offsetLeft}` : "",
    cfg.offsetRight ? `우${cfg.offsetRight}` : "",
    cfg.offsetBottom ? `하${cfg.offsetBottom}` : ""
  ].filter(Boolean)
  if (margins.length > 0) parts.push(`여백 ${margins.join("/")}`)
  if (cfg.gapX || cfg.gapY) parts.push(`간격 ${cfg.gapX ?? 0}×${cfg.gapY ?? 0}`)
  if (cfg.flow === "col") parts.push("세로 우선")
  if (cfg.overflowPolicy === "adjacent") parts.push("바깥 인접배치")
  return parts.length > 0 ? parts.join(" · ") : "기본값 (무제한 · 여백 0 · 가로)"
}

interface ContainerLayoutEditorProps {
  value?: ContainerLayoutConfig
  fallback?: ContainerLayoutConfig
  disabled?: boolean
  onChange: (next: ContainerLayoutConfig | undefined) => void
  onReset?: () => void
}

function ContainerLayoutEditor({
  value,
  fallback,
  disabled,
  onChange,
  onReset
}: ContainerLayoutEditorProps) {
  const cur = value || {}
  const updateNum = (
    key: "maxItems" | "offsetTop" | "offsetLeft" | "offsetRight" | "offsetBottom" | "gapX" | "gapY",
    raw: string
  ) => {
    const trimmed = raw.trim()
    const next: ContainerLayoutConfig = { ...cur }
    if (trimmed === "") {
      delete next[key]
    } else {
      const parsed = Number(trimmed)
      if (!Number.isFinite(parsed) || parsed < 0) return
      next[key] = key === "maxItems" ? Math.floor(parsed) : parsed
    }
    onChange(cleanLayoutConfig(next))
  }

  const updateStr = (key: "flow" | "overflowPolicy", val: string) => {
    const next: ContainerLayoutConfig = { ...cur }
    if (!val) {
      delete next[key]
    } else if (key === "flow") {
      next.flow = val as "row" | "col"
    } else {
      next.overflowPolicy = val as "reject" | "adjacent"
    }
    onChange(cleanLayoutConfig(next))
  }

  const labelStyle: React.CSSProperties = {
    display: "block",
    fontSize: "10.5px",
    color: "#94a3b8",
    marginBottom: "3px"
  }
  const inputStyle: React.CSSProperties = {
    width: "100%",
    fontSize: "12px",
    padding: "4px 6px"
  }

  return (
    <div
      style={{
        display: "flex",
        flexDirection: "column",
        gap: "8px",
        padding: "8px 10px",
        borderRadius: "6px",
        background: "rgba(15,23,42,.55)",
        border: "1px solid rgba(96,165,250,.25)"
      }}
    >
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1.2fr", gap: "8px" }}>
        <div>
          <label style={labelStyle}>최대 수용 개수 (0=무제한)</label>
          <input
            type="number"
            min={0}
            step={1}
            className="mb-st-input"
            style={inputStyle}
            disabled={disabled}
            value={cur.maxItems ?? ""}
            placeholder={fallback?.maxItems ? `기본 ${fallback.maxItems}` : "무제한"}
            onChange={(e) => updateNum("maxItems", e.target.value)}
          />
        </div>
        <div>
          <label style={labelStyle}>채움 진행 방향 (0° 기준)</label>
          <select
            className="mb-st-select"
            style={inputStyle}
            disabled={disabled}
            value={cur.flow || ""}
            onChange={(e) => updateStr("flow", e.target.value)}
          >
            <option value="">
              {fallback?.flow === "col" ? "기본값 (세로 우선)" : "가로 우선 (row)"}
            </option>
            <option value="row">가로 우선 (row)</option>
            <option value="col">세로 우선 (col)</option>
          </select>
        </div>
        <div>
          <label style={labelStyle}>공간/개수 초과 정책</label>
          <select
            className="mb-st-select"
            style={inputStyle}
            disabled={disabled}
            value={cur.overflowPolicy || ""}
            onChange={(e) => updateStr("overflowPolicy", e.target.value)}
          >
            <option value="">
              {fallback?.overflowPolicy === "adjacent"
                ? "기본값 (바깥 인접배치)"
                : "배치 거부 (reject)"}
            </option>
            <option value="reject">배치 거부 (reject)</option>
            <option value="adjacent">컨테이너 바깥 인접배치 (adjacent)</option>
          </select>
        </div>
      </div>

      <div style={{ display: "grid", gridTemplateColumns: "repeat(6, 1fr)", gap: "6px" }}>
        <div>
          <label style={labelStyle}>상단 여백</label>
          <input
            type="number"
            min={0}
            step={0.5}
            className="mb-st-input"
            style={inputStyle}
            disabled={disabled}
            value={cur.offsetTop ?? ""}
            placeholder={String(fallback?.offsetTop ?? 0)}
            onChange={(e) => updateNum("offsetTop", e.target.value)}
          />
        </div>
        <div>
          <label style={labelStyle}>좌측 여백</label>
          <input
            type="number"
            min={0}
            step={0.5}
            className="mb-st-input"
            style={inputStyle}
            disabled={disabled}
            value={cur.offsetLeft ?? ""}
            placeholder={String(fallback?.offsetLeft ?? 0)}
            onChange={(e) => updateNum("offsetLeft", e.target.value)}
          />
        </div>
        <div>
          <label style={labelStyle}>우측 여백</label>
          <input
            type="number"
            min={0}
            step={0.5}
            className="mb-st-input"
            style={inputStyle}
            disabled={disabled}
            value={cur.offsetRight ?? ""}
            placeholder={String(fallback?.offsetRight ?? 0)}
            onChange={(e) => updateNum("offsetRight", e.target.value)}
          />
        </div>
        <div>
          <label style={labelStyle}>하단 여백</label>
          <input
            type="number"
            min={0}
            step={0.5}
            className="mb-st-input"
            style={inputStyle}
            disabled={disabled}
            value={cur.offsetBottom ?? ""}
            placeholder={String(fallback?.offsetBottom ?? 0)}
            onChange={(e) => updateNum("offsetBottom", e.target.value)}
          />
        </div>
        <div>
          <label style={labelStyle}>간격 X</label>
          <input
            type="number"
            min={0}
            step={0.5}
            className="mb-st-input"
            style={inputStyle}
            disabled={disabled}
            value={cur.gapX ?? ""}
            placeholder={String(fallback?.gapX ?? 0)}
            onChange={(e) => updateNum("gapX", e.target.value)}
          />
        </div>
        <div>
          <label style={labelStyle}>간격 Y</label>
          <input
            type="number"
            min={0}
            step={0.5}
            className="mb-st-input"
            style={inputStyle}
            disabled={disabled}
            value={cur.gapY ?? ""}
            placeholder={String(fallback?.gapY ?? 0)}
            onChange={(e) => updateNum("gapY", e.target.value)}
          />
        </div>
      </div>

      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: "8px",
          fontSize: "10.5px",
          color: "#94a3b8"
        }}
      >
        <span>
          단위: 그리드(1칸=24px, 소수점 허용) · 90° 단위 회전 시 여백과 진행 축이 자동 보정됩니다.
        </span>
        {onReset && hasAnyLayoutConfig(value) && !disabled && (
          <button
            type="button"
            className="mb-st-btn"
            style={{ padding: "2px 8px", fontSize: "11px" }}
            onClick={onReset}
          >
            초기화
          </button>
        )}
      </div>
    </div>
  )
}

function StructManagerApp() {
  const [isOpen, setIsOpen] = useState(false)
  const [viewMode, setViewMode] = useState<"manager" | "register" | "batch-tags">("manager")
  const [activeTab, setActiveTab] = useState<ManagerTab>("structs")

  const [storeData, setStoreData] = useState<BoardStructStoreData>({
    version: 1,
    schemas: [],
    structs: [],
    registeredTags: [],
    templates: []
  })
  const [resolvedMap, setResolvedMap] = useState<Record<string, ResolvedBoardStruct>>({})
  const [allTokens, setAllTokens] = useState<BoardToken[]>([])
  const [allTokensWithHidden, setAllTokensWithHidden] = useState<BoardToken[]>([])
  const [isLoading, setIsLoading] = useState(false)
  const [isSaving, setIsSaving] = useState(false)

  // Manager 탭 선택 및 확장 오브젝트 필터/생성 상태
  const [selectedStructId, setSelectedStructId] = useState<string>("")
  const [selectedSchemaId, setSelectedSchemaId] = useState<string>("")
  const [selectedTemplateId, setSelectedTemplateId] = useState<string>("")
  const [schemaFilterId, setSchemaFilterId] = useState<string>("ALL")
  const [extKindFilter, setExtKindFilter] = useState<"ALL" | ExtensionObjectKind>("ALL")
  const [extSearchQuery, setExtSearchQuery] = useState<string>("")
  const [isCreatingExtObject, setIsCreatingExtObject] = useState<boolean>(false)
  const [creatorPreselectedTokens, setCreatorPreselectedTokens] = useState<BoardToken[]>([])

  // Stage 2: 컨테이너 레이아웃 에디터 펼침 상태
  const [expandedSchemaLayoutKeys, setExpandedSchemaLayoutKeys] = useState<Record<string, boolean>>({})
  const [expandedStructLayoutKeys, setExpandedStructLayoutKeys] = useState<Record<string, boolean>>({})
  const [arrangingKey, setArrangingKey] = useState<string | null>(null)

  // Stage 3: 템플릿 소환 패널 상태
  const [spawnName, setSpawnName] = useState<string>("")
  const [spawnOriginX, setSpawnOriginX] = useState<number>(0)
  const [spawnOriginY, setSpawnOriginY] = useState<number>(0)
  const [spawnApplyTags, setSpawnApplyTags] = useState<boolean>(true)
  const [spawnCharChoices, setSpawnCharChoices] = useState<
    Record<string, TemplateCharacterSpawnChoice>
  >({})
  const [isSpawning, setIsSpawning] = useState<boolean>(false)

  // 태그 관리 탭 & 우클릭 태그 일괄 편집 상태
  const [selectedTag, setSelectedTag] = useState<string>("")
  const [newTagInput, setNewTagInput] = useState<string>("")
  const [attachTokenId, setAttachTokenId] = useState<string>("")
  const [inlineTokenTagInputs, setInlineTokenTagInputs] = useState<Record<string, string>>({})
  const [structTagInput, setStructTagInput] = useState<string>("")
  const [multiQueryMode, setMultiQueryMode] = useState<"all" | "any">("all")
  const [multiIncludeTags, setMultiIncludeTags] = useState<string[]>([])
  const [multiExcludeTags, setMultiExcludeTags] = useState<string[]>([])
  const [batchSelectedObjects, setBatchSelectedObjects] = useState<
    Array<{ selectType: string; id: string }>
  >([])
  const [batchTagInput, setBatchTagInput] = useState<string>("")
  const savedStoreRef = useRef<BoardStructStoreData | null>(null)

  // 다중 선택 등록 모드 상태
  const [regTokens, setRegTokens] = useState<BoardToken[]>([])
  const [regSchemaId, setRegSchemaId] = useState<string>("")
  const [regName, setRegName] = useState<string>("")
  const [regParts, setRegParts] = useState<Record<string, BoardStructPartValue>>({})
  const [regSyncMovement, setRegSyncMovement] = useState<boolean>(false)
  const [dragState, setDragState] = useState<PointerDragState | null>(null)
  const [dragOverFieldKey, setDragOverFieldKey] = useState<string | null>(null)
  const dragStateRef = useRef<PointerDragState | null>(null)
  const regConfirmedTransfersRef = useRef<Set<string>>(new Set())

  // 1:1 토큰 소유권 역추적 맵 (tokenId -> { struct, schema, field })
  const tokenOwnerMap = useMemo(() => {
    const map = new Map<
      string,
      { struct: BoardStructInstance; schema: BoardStructSchema | null; field: StructFieldDef }
    >()
    const schemaById = new Map<string, BoardStructSchema>()
    for (const s of storeData.schemas) schemaById.set(s.id, s)

    for (const st of storeData.structs) {
      const schema = schemaById.get(st.schemaId) || null
      if (!schema) continue
      const kind = resolveStructKind(st, schema)
      for (const field of schema.fields) {
        if ((field.targetType || "token") !== "token") continue
        if (kind === "overlay" && field.key === "target") continue
        for (const r of normalizePartRefs(st.parts?.[field.key])) {
          if (r.tokenId && !map.has(r.tokenId)) {
            map.set(r.tokenId, { struct: st, schema, field })
          }
        }
      }
    }
    return map
  }, [storeData.structs, storeData.schemas])

  const activeRegSchema = useMemo(
    () => storeData.schemas.find((s) => s.id === regSchemaId) || null,
    [storeData.schemas, regSchemaId]
  )

  const assignRegTokenToField = useCallback(
    (fieldKey: string, tk: BoardToken) => {
      const targetField = activeRegSchema?.fields.find((f) => f.key === fieldKey)
      if (!targetField || targetField.targetType === "struct") return

      const existingOwner = tokenOwnerMap.get(tk.id)
      if (existingOwner && !regConfirmedTransfersRef.current.has(tk.id)) {
        const ok = confirm(
          `'${tokenDisplayName(tk)}' 토큰은 이미 구조체 '${existingOwner.struct.name}'의 '${existingOwner.field.label}'에 소속되어 있습니다.\n\n기존 구조체에서 연결을 해제하고 새 구조체로 소유권을 이전하시겠습니까?`
        )
        if (!ok) return
        regConfirmedTransfersRef.current.add(tk.id)
      }

      setRegParts((prev) => {
        const next: Record<string, BoardStructPartValue> = { ...prev }
        // 다른 필드에서 이미 이 토큰이 배정되어 있었다면 제거
        for (const f of activeRegSchema?.fields || []) {
          if ((f.targetType || "token") !== "token") continue
          if (f.key === fieldKey && targetField.multiple) continue
          const filtered = normalizePartRefs(next[f.key]).filter((r) => r.tokenId !== tk.id)
          next[f.key] = packPartValue(filtered, f.multiple)
        }

        if (targetField.multiple) {
          const existing = normalizePartRefs(next[fieldKey])
          if (!existing.some((r) => r.tokenId === tk.id)) {
            next[fieldKey] = [...existing, toPartRef(tk)]
          }
        } else {
          next[fieldKey] = toPartRef(tk)
        }
        return next
      })
    },
    [activeRegSchema, tokenOwnerMap]
  )

  // 보드 픽커(호버링/클릭) 및 네이티브 이미지 픽커 대기 상태
  const [pickerTarget, setPickerTarget] = useState<PickerTarget | null>(null)
  const [isImagePicking, setIsImagePicking] = useState(false)
  const [hoveredHit, setHoveredHit] = useState<HoveredTokenHit | null>(null)
  const hoveredHitRef = useRef<HoveredTokenHit | null>(null)
  const hoverBusyRef = useRef(false)
  const lastHoverTsRef = useRef(0)

  const pickImageWhileHidingModal = useCallback(async (): Promise<string | null> => {
    setIsImagePicking(true)
    try {
      return await ccf.app.openImagePicker()
    } finally {
      setIsImagePicking(false)
    }
  }, [])

  const refreshFromBoard = useCallback(async (overrideStore?: BoardStructStoreData) => {
    setIsLoading(true)
    try {
      const [loadedStore, tokensList, fullTokensList] = await Promise.all([
        overrideStore ? Promise.resolve(overrideStore) : ccf.structs.loadStore(),
        ccf.structs.getNormalizedTokens(false),
        ccf.structs.getNormalizedTokens(true)
      ])
      const resolved = await ccf.structs.resolveAll(loadedStore)
      const rMap: Record<string, ResolvedBoardStruct> = {}
      for (const r of resolved) rMap[r.struct.id] = r

      setStoreData(loadedStore)
      if (!overrideStore) {
        savedStoreRef.current = JSON.parse(JSON.stringify(loadedStore))
      }
      setAllTokens(tokensList)
      setAllTokensWithHidden(fullTokensList)
      setResolvedMap(rMap)
      return { loadedStore, tokensList, fullTokensList, rMap }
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
      const { loadedStore, tokensList, fullTokensList } = res

      if (req.mode === "create-ext-object") {
        const selectedIdSet = new Set((req.selectedObjects || []).map((o) => o.id).filter(Boolean))
        const matchedTokens = fullTokensList.filter((t) => selectedIdSet.has(t.id))
        setCreatorPreselectedTokens(matchedTokens)
        setIsCreatingExtObject(true)
        setViewMode("manager")
        setActiveTab("structs")
        const customSc = loadedStore.schemas.filter((s) => !isLockedSchema(s.id))
        setSelectedSchemaId((prev) =>
          customSc.some((s) => s.id === prev) ? prev : customSc[0]?.id || ""
        )
        const loadedTemplates = loadedStore.templates || []
        if (loadedTemplates.length > 0) {
          setSelectedTemplateId((prev) =>
            loadedTemplates.some((t) => t.id === prev) ? prev : loadedTemplates[0].id
          )
        }
      } else if (req.mode === "register") {
        setIsCreatingExtObject(false)
        regConfirmedTransfersRef.current.clear()
        const selectedIdSet = new Set(req.selectedObjects.map((o) => o.id))
        const matchedTokens = tokensList.filter((t) => selectedIdSet.has(t.id))
        const customSchemasOnly = loadedStore.schemas.filter((s) => !isBuiltinLockedSchemaId(s.id))
        const defaultSchema = customSchemasOnly[0]

        const charToken = matchedTokens.find((t) => t.type === "roomCharacter")
        const suggestedName =
          charToken?.label ||
          matchedTokens.find((t) => t.label)?.label ||
          `구조체 ${loadedStore.structs.length + 1}`

        setRegTokens(matchedTokens)
        setRegName(suggestedName)
        setRegSyncMovement(!!defaultSchema?.defaultSyncMovement)
        if (defaultSchema) {
          setRegSchemaId(defaultSchema.id)
          setRegParts(
            autoMapTokensToSchema(
              matchedTokens,
              defaultSchema,
              loadedStore.structs,
              loadedStore.schemas
            )
          )
        } else {
          setRegSchemaId("")
          setRegParts({})
        }
        setViewMode("register")
      } else if (req.mode === "batch-tags") {
        setIsCreatingExtObject(false)
        setBatchSelectedObjects(req.selectedObjects)
        setBatchTagInput("")
        setViewMode("batch-tags")
      } else {
        setIsCreatingExtObject(false)
        setCreatorPreselectedTokens([])
        setViewMode("manager")
        setActiveTab(req.initialTab || "structs")
        if (req.targetStructId && loadedStore.structs.some((s) => s.id === req.targetStructId)) {
          setSelectedStructId(req.targetStructId)
          setExtKindFilter("ALL")
        } else if (loadedStore.structs.length > 0) {
          setSelectedStructId((prev) =>
            loadedStore.structs.some((s) => s.id === prev) ? prev : loadedStore.structs[0].id
          )
        } else {
          setSelectedStructId("")
        }
        const customSc = loadedStore.schemas.filter((s) => !isLockedSchema(s.id))
        setSelectedSchemaId((prev) =>
          customSc.some((s) => s.id === prev) ? prev : customSc[0]?.id || ""
        )
        const loadedTemplates = loadedStore.templates || []
        if (loadedTemplates.length > 0) {
          setSelectedTemplateId((prev) =>
            loadedTemplates.some((t) => t.id === prev) ? prev : loadedTemplates[0].id
          )
        } else {
          setSelectedTemplateId("")
        }
      }
    }
    return () => {
      openModalHandler = null
    }
  }, [refreshFromBoard])

  // 보드에서 토큰 삭제 등으로 빈 확장 오브젝트가 자동 정리되었을 때 모달 상태 동기화
  useEffect(() => {
    if (!isOpen) return
    const onWindowMsg = (ev: MessageEvent) => {
      if (ev.source !== window) return
      if (ev.data?.source === "MBH_MAIN_EVENT" && ev.data?.type === "mbh:structs-auto-changed") {
        void refreshFromBoard()
      }
    }
    window.addEventListener("message", onWindowMsg)
    return () => {
      window.removeEventListener("message", onWindowMsg)
    }
  }, [isOpen, refreshFromBoard])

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
          showToast("\u{2757} 해당 위치에서 토큰을 찾지 못했습니다. 토큰 위를 클릭해주세요.")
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

  const collectOwnedStructTagsByToken = (
    data: BoardStructStoreData
  ): Map<string, Set<string>> => {
    const map = new Map<string, Set<string>>()
    const schemaById = new Map(data.schemas.map((sc) => [sc.id, sc]))
    for (const st of data.structs) {
      const tags = (st.tags || []).map(normalizeTagName).filter(Boolean)
      if (tags.length === 0) continue
      const schema = schemaById.get(st.schemaId)
      const kind = resolveStructKind(st, schema)
      const fields = schema ? schema.fields : []
      for (const field of fields) {
        if ((field.targetType || "token") !== "token") continue
        if (kind === "overlay" && field.key === "target") continue
        for (const ref of normalizePartRefs(st.parts?.[field.key])) {
          if (!ref.tokenId) continue
          let set = map.get(ref.tokenId)
          if (!set) {
            set = new Set<string>()
            map.set(ref.tokenId, set)
          }
          for (const tg of tags) set.add(tg)
        }
      }
    }
    return map
  }

  // 저장 헬퍼 (시나리오 텍스트 #MBH_STRUCTS에 기록 + 구조체→직접 소속 파츠 단방향 태그 동기화)
  const persistStore = async (nextData: BoardStructStoreData, toastMsg?: string) => {
    setIsSaving(true)
    try {
      const prevSnapshot = savedStoreRef.current
      await ccf.structs.saveStore(nextData)

      // '모두가 편집가능'이 켜진 플로팅 텍스트 중 아직 clickAction.type === 'message'가 아닌 토큰은 자동 준비
      const ftInitPatches: Array<{ id: string; _type: string; data: Record<string, any> }> = []
      for (const st of nextData.structs || []) {
        const sc = (nextData.schemas || []).find((x) => x.id === st.schemaId) || null
        if (resolveStructKind(st, sc) !== "floating_text") continue
        if (!resolveFloatingTextExtConfig(st.extConfig).editableByAnyone) continue
        const pRef = normalizePartRefs(st.parts?.panel)[0]
        if (!pRef?.tokenId) continue
        const liveTk = allTokensWithHidden.find((t) => t.id === pRef.tokenId)
        if (liveTk && liveTk.type === "roomItem" && liveTk.clickAction?.type !== "message") {
          ftInitPatches.push({
            id: liveTk.id,
            _type: "roomItem",
            data: { clickAction: { type: "message", text: "" } }
          })
        }
      }
      if (ftInitPatches.length > 0) {
        await ccf.tokens.patchBulk(ftInitPatches)
      }

      if (prevSnapshot) {
        const prevMap = collectOwnedStructTagsByToken(prevSnapshot)
        const nextMap = collectOwnedStructTagsByToken(nextData)
        const allTouchedTokenIds = new Set<string>([
          ...prevMap.keys(),
          ...nextMap.keys()
        ])
        const syncOps: TokenTagUpdateOp[] = []

        for (const tokenId of allTouchedTokenIds) {
          const oldSet = prevMap.get(tokenId) || new Set<string>()
          const newSet = nextMap.get(tokenId) || new Set<string>()
          const tagsToAdd: string[] = []
          const tagsToRemove: string[] = []

          for (const tg of newSet) {
            if (!oldSet.has(tg)) tagsToAdd.push(tg)
          }
          for (const tg of oldSet) {
            if (!newSet.has(tg)) tagsToRemove.push(tg)
          }
          if (tagsToAdd.length > 0 || tagsToRemove.length > 0) {
            syncOps.push({ tokenId, tagsToAdd, tagsToRemove })
          }
        }

        if (syncOps.length > 0) {
          await ccf.structs.updateTokensTags(syncOps)
        }
      }

      savedStoreRef.current = JSON.parse(JSON.stringify(nextData))
      await refreshFromBoard(nextData)
      if (toastMsg) showToast(toastMsg)
    } catch (err: any) {
      console.error("[MBH Structs] 저장 실패:", err)
      showToast(`\u{2757} 저장 실패: ${err?.message || "알 수 없는 오류"}`)
    } finally {
      setIsSaving(false)
    }
  }

  // ── 구조체 CRUD 핸들러 ──
  const selectedStruct = useMemo(
    () => storeData.structs.find((s) => s.id === selectedStructId) || null,
    [storeData.structs, selectedStructId]
  )

  const customSchemasOnly = useMemo(
    () => storeData.schemas.filter((s) => !isLockedSchema(s.id)),
    [storeData.schemas]
  )

  const selectedSchema = useMemo(
    () => customSchemasOnly.find((s) => s.id === selectedSchemaId) || customSchemasOnly[0] || null,
    [customSchemasOnly, selectedSchemaId]
  )

  const templatesList = useMemo(() => storeData.templates || [], [storeData.templates])

  const selectedTemplate = useMemo(
    () => templatesList.find((t) => t.id === selectedTemplateId) || null,
    [templatesList, selectedTemplateId]
  )

  const roomCharacters = useMemo(
    () => allTokensWithHidden.filter((t) => t.type === "roomCharacter"),
    [allTokensWithHidden]
  )

  // 템플릿 선택 변경 시 소환 패널 기본값 초기화
  useEffect(() => {
    if (!selectedTemplate) return
    const sameSchemaCount = storeData.structs.filter(
      (s) => s.schemaId === selectedTemplate.schemaId
    ).length
    setSpawnName(`${selectedTemplate.name} ${sameSchemaCount + 1}`)
    setSpawnApplyTags(true)

    const initialChoices: Record<string, TemplateCharacterSpawnChoice> = {}
    const firstCharId = roomCharacters[0]?.id
    for (const partSpec of selectedTemplate.parts) {
      const hasChar =
        partSpec.spawnMode === "character_prompt" ||
        partSpec.tokens.some((tk) => tk.type === "roomCharacter")
      if (!hasChar) continue
      initialChoices[partSpec.fieldKey] = firstCharId
        ? {
          mode: "link_existing",
          existingCharacterId: firstCharId,
          moveExistingToSlot: true
        }
        : {
          mode: "clone_new"
        }
    }
    setSpawnCharChoices(initialChoices)
  }, [selectedTemplate?.id])

  const handleArrangeContainer = async (
    st: BoardStructInstance,
    field: StructFieldDef,
    itemIndex: number
  ) => {
    const busyKey = `${st.id}:${field.key}:${itemIndex}`
    setArrangingKey(busyKey)
    try {
      // 스키마 초안 + 인스턴스 오버라이드 초안을 병합해 즉시 테스트/적용 가능하도록 전달
      const mergedDraftOverride: ContainerLayoutConfig = {
        ...(field.containerLayout || {}),
        ...(st.containerLayoutOverrides?.[field.key] || {})
      }
      const res = await ccf.structs.arrangeContainer(st.id, field.key, {
        itemIndex,
        layoutOverride: hasAnyLayoutConfig(mergedDraftOverride) ? mergedDraftOverride : undefined
      })
      await refreshFromBoard(storeData)
      if (res.arrangedCount === 0 && res.overflowCount === 0) {
        showToast("\u{2139}\u{FE0F} 컨테이너 내부에 정렬할 자식 토큰이 없습니다.")
      } else {
        const overflowText = res.overflowCount > 0 ? ` · 초과 ${res.overflowCount}개` : ""
        const warnText = res.nonOrthogonalWarning
          ? " · \u{26A0}\u{FE0F} 비직각 회전은 가까운 90° 기준으로 계산됨"
          : ""
        showToast(`\u{2728} ${res.arrangedCount}개 토큰 정렬 완료 (${res.quantizedAngle}°)${overflowText}${warnText}`)
      }
    } catch (err: any) {
      console.error("[MBH Structs] 컨테이너 자동 정렬 실패:", err)
      showToast(`\u{2757} 자동 정렬 실패: ${err?.message || "알 수 없는 오류"}`)
    } finally {
      setArrangingKey(null)
    }
  }

  const handleSaveStructAsTemplate = async (st: BoardStructInstance) => {
    const input = window.prompt(
      `'${st.name}' 구조체를 템플릿으로 저장합니다.\n템플릿 이름을 입력하세요:`,
      st.name
    )
    if (input === null) return
    const trimmed = input.trim()
    if (!trimmed) {
      showToast("\u{2757} 템플릿 이름을 입력해주세요.")
      return
    }
    setIsSaving(true)
    try {
      // 미저장 초안이거나 새 구조체인 경우 먼저 저장하여 최신 상태를 스냅샷
      const isPersisted = savedStoreRef.current?.structs.some((s) => s.id === st.id)
      if (!isPersisted || JSON.stringify(savedStoreRef.current) !== JSON.stringify(storeData)) {
        await ccf.structs.saveStore(storeData)
      }
      const created = await ccf.structs.saveStructAsTemplate(st.id, trimmed)
      await refreshFromBoard()
      setSelectedTemplateId(created.id)
      showToast(`\u{1F4E6} '${created.name}' 템플릿으로 저장했습니다! ([템플릿] 탭에서 소환 가능)`)
    } catch (err: any) {
      console.error("[MBH Structs] 템플릿 저장 실패:", err)
      showToast(`\u{2757} 템플릿 저장 실패: ${err?.message || "알 수 없는 오류"}`)
    } finally {
      setIsSaving(false)
    }
  }

  const handleDeleteTemplate = async (tpl: BoardStructTemplate) => {
    if (!confirm(`'${tpl.name}' 템플릿을 삭제하시겠습니까?`)) return
    const nextTemplates = (storeData.templates || []).filter((t) => t.id !== tpl.id)
    const nextData: BoardStructStoreData = {
      ...storeData,
      templates: nextTemplates
    }
    setSelectedTemplateId(nextTemplates[0]?.id || "")
    await persistStore(nextData, `\u{1F5D1}\u{FE0F} '${tpl.name}' 템플릿이 삭제되었습니다.`)
  }

  const handleSpawnTemplate = async (tpl: BoardStructTemplate) => {
    setIsSpawning(true)
    try {
      const res = await ccf.structs.spawnStructFromTemplate(tpl.id, {
        name: spawnName.trim() || undefined,
        originX: Number.isFinite(spawnOriginX) ? spawnOriginX : 0,
        originY: Number.isFinite(spawnOriginY) ? spawnOriginY : 0,
        characterChoices: spawnCharChoices,
        applyTags: spawnApplyTags
      })
      await refreshFromBoard()
      setSelectedStructId(res.structId)
      setActiveTab("structs")
      showToast(
        `\u{1F680} '${spawnName.trim() || tpl.name}' 보드 소환 완료! (신규 토큰 ${res.createdTokenIds.length}개 · 캐릭터 연결 ${res.linkedTokenIds.length}개)`
      )
    } catch (err: any) {
      console.error("[MBH Structs] 템플릿 소환 실패:", err)
      showToast(`\u{2757} 템플릿 소환 실패: ${err?.message || "알 수 없는 오류"}`)
    } finally {
      setIsSpawning(false)
    }
  }

  const syncResolvedDraft = useCallback(async (nextData: BoardStructStoreData) => {
    try {
      const resolved = await ccf.structs.resolveAll(nextData)
      const rMap: Record<string, ResolvedBoardStruct> = {}
      for (const r of resolved) rMap[r.struct.id] = r
      setResolvedMap(rMap)
    } catch {
      // ignore transient errors
    }
  }, [])

  const updateStructDraft = (
    structId: string,
    updater: (s: BoardStructInstance) => BoardStructInstance,
    reResolve = false
  ) => {
    setStoreData((prev) => {
      const next = {
        ...prev,
        structs: prev.structs.map((s) => (s.id === structId ? updater(s) : s))
      }
      if (reResolve) void syncResolvedDraft(next)
      return next
    })
  }

  const hasUnsavedChanges = useMemo(() => {
    if (!savedStoreRef.current) return false
    return JSON.stringify(savedStoreRef.current) !== JSON.stringify(storeData)
  }, [storeData])

  const handleTransferAndBindTokens = (
    structId: string,
    fieldKey: string,
    tokensToBind: BoardToken[],
    mode: "append" | "replace"
  ) => {
    if (tokensToBind.length === 0) return

    const conflicts = tokensToBind
      .map((tk) => ({ tk, owner: tokenOwnerMap.get(tk.id) }))
      .filter((x) => x.owner && x.owner.struct.id !== structId)

    if (conflicts.length > 0) {
      const names = Array.from(new Set(conflicts.map((c) => `'${c.owner!.struct.name}'`))).join(", ")
      const ok = confirm(
        `선택한 토큰 중 ${conflicts.length}개가 이미 다른 오브젝트(${names})에 소속되어 있습니다.\n\n기존 오브젝트에서 연결을 해제하고 현재 오브젝트로 이전하시겠습니까?`
      )
      if (!ok) return
    }

    const claimedIds = new Set(tokensToBind.map((t) => t.id))
    setStoreData((prev) => {
      const targetSt = prev.structs.find((s) => s.id === structId)
      if (!targetSt) return prev
      const targetSc = prev.schemas.find((sc) => sc.id === targetSt.schemaId) || null
      const fieldDef = targetSc?.fields.find((f) => f.key === fieldKey)
      const isMulti = fieldDef ? !!fieldDef.multiple : mode === "append"

      const strippedOtherStructs = filterSurvivingStructsAfterStrip(
        stripTokenIdsFromStructs(
          prev.structs.filter((s) => s.id !== structId),
          prev.schemas,
          claimedIds
        ),
        prev.schemas
      )

      const updatedTarget: BoardStructInstance = (() => {
        const nextParts: Record<string, BoardStructPartValue> = { ...(targetSt.parts || {}) }
        // 동일 오브젝트 내 다른 슬롯에서 중복 제거
        for (const [k, val] of Object.entries(nextParts)) {
          if (k === fieldKey && mode === "append") continue
          const f = targetSc?.fields.find((fd) => fd.key === k)
          if (f && (f.targetType || "token") !== "token") continue
          const filtered = normalizePartRefs(val).filter((r) => !r.tokenId || !claimedIds.has(r.tokenId))
          nextParts[k] = packPartValue(filtered, f ? !!f.multiple : Array.isArray(val))
        }

        if (mode === "append" && isMulti) {
          const existing = normalizePartRefs(nextParts[fieldKey])
          const existingIds = new Set(existing.map((r) => r.tokenId).filter(Boolean))
          const appended = [
            ...existing,
            ...tokensToBind.filter((t) => !existingIds.has(t.id)).map(toPartRef)
          ]
          nextParts[fieldKey] = appended
        } else {
          nextParts[fieldKey] = isMulti
            ? tokensToBind.map(toPartRef)
            : tokensToBind[0]
              ? toPartRef(tokensToBind[0])
              : null
        }

        return {
          ...targetSt,
          parts: nextParts,
          updatedAt: Date.now()
        }
      })()

      const otherMap = new Map(strippedOtherStructs.map((s) => [s.id, s]))
      const nextStructs = prev.structs
        .map((s) => (s.id === structId ? updatedTarget : otherMap.get(s.id)))
        .filter((s): s is BoardStructInstance => !!s)

      const next = { ...prev, structs: nextStructs }
      void syncResolvedDraft(next)
      return next
    })
  }

  const handleDeleteExtensionObject = async (
    structId: string,
    mode: "unlink_only" | "delete_tokens"
  ) => {
    const target = storeData.structs.find((s) => s.id === structId)
    if (!target) return

    const confirmMsg =
      mode === "delete_tokens"
        ? `'${target.name}' 오브젝트와 소속된 보드 토큰들을 모두 삭제하시겠습니까?\n(삭제된 보드 토큰은 되돌리기 어렵습니다.)`
        : `'${target.name}' 오브젝트 연결을 해제하시겠습니까?\n(보드 위의 토큰들은 삭제되지 않고 그대로 유지됩니다.)`

    if (!confirm(confirmMsg)) return

    setIsSaving(true)
    try {
      // 미저장 초안이 있는 경우 먼저 다른 구조체의 초안을 보존하기 위해 현재 스토어 기준으로 삭제 실행
      const res = await ccf.structs.deleteStructWithMode(structId, mode)
      const refreshed = await refreshFromBoard()
      const remaining = refreshed?.loadedStore.structs || []
      setSelectedStructId(remaining[0]?.id || "")
      if (mode === "delete_tokens") {
        showToast(
          `\u{1F5D1}\u{FE0F} '${target.name}' 및 소속 보드 토큰 ${res.deletedTokenCount}개를 삭제했습니다.`
        )
      } else {
        showToast(`\u{1F513} '${target.name}' 연결을 해제했습니다.`)
      }
    } catch (err: any) {
      console.error("[MBH ExtObj] 삭제 실패:", err)
      showToast(`\u{2757} 삭제 실패: ${err?.message || "알 수 없는 오류"}`)
    } finally {
      setIsSaving(false)
    }
  }

  const handleQuickCreateGroup = async (params: {
    name: string
    tokens: BoardToken[]
    syncMovement: boolean
  }) => {
    if (params.tokens.length < 2) {
      showToast("\u{2757} 그룹은 2개 이상의 토큰을 선택해야 만들 수 있습니다.")
      return
    }
    const conflicts = params.tokens
      .map((tk) => ({ tk, owner: tokenOwnerMap.get(tk.id) }))
      .filter((x) => !!x.owner)

    if (conflicts.length > 0) {
      const names = Array.from(new Set(conflicts.map((c) => `'${c.owner!.struct.name}'`))).join(", ")
      const ok = confirm(
        `선택한 토큰 중 ${conflicts.length}개가 이미 다른 오브젝트(${names})에 소속되어 있습니다.\n\n기존 오브젝트에서 연결을 해제하고 새 그룹으로 묶으시겠습니까?`
      )
      if (!ok) return
    }

    const claimedIds = new Set(params.tokens.map((t) => t.id))
    const strippedStructs = filterSurvivingStructsAfterStrip(
      stripTokenIdsFromStructs(storeData.structs, storeData.schemas, claimedIds),
      storeData.schemas
    )

    const newStruct: BoardStructInstance = {
      id: genId("struct"),
      schemaId: BUILTIN_GROUP_SCHEMA_ID,
      kind: "group",
      name: params.name,
      parts: {
        tokens: params.tokens.map(toPartRef)
      },
      syncMovement: params.syncMovement,
      autoDeleteWhenEmpty: true,
      updatedAt: Date.now()
    }

    const nextData: BoardStructStoreData = {
      ...storeData,
      structs: [...strippedStructs, newStruct]
    }
    setIsCreatingExtObject(false)
    setCreatorPreselectedTokens([])
    setSelectedStructId(newStruct.id)
    await persistStore(
      nextData,
      `\u{1F6D7} '${newStruct.name}' 그룹이 생성되었습니다. (토큰 ${params.tokens.length}개)`
    )
  }

  const handleQuickCreateContainer = async (params: {
    name: string
    panelToken?: BoardToken
    spawnNewPanel?: {
      type: "roomItem" | "roomMarker"
      width: number
      height: number
      x: number
      y: number
    }
    autoArrangeOnDrop: boolean
    offsetTop: number
  }) => {
    let targetRef: BoardStructPartRef | null = null
    let claimedId: string | null = null

    if (params.panelToken) {
      if (params.panelToken.type !== "roomItem" && params.panelToken.type !== "roomMarker") {
        showToast("\u{2757} 트레이는 스크린 패널 또는 마커 패널만 사용할 수 있습니다.")
        return
      }
      const conflict = tokenOwnerMap.get(params.panelToken.id)
      if (conflict) {
        const ok = confirm(
          `'${tokenDisplayName(params.panelToken)}' 패널은 이미 '${conflict.struct.name}'에 소속되어 있습니다.\n\n기존 오브젝트에서 연결을 해제하고 이 트레이의 기준 패널로 사용하시겠습니까?`
        )
        if (!ok) return
      }
      targetRef = toPartRef(params.panelToken)
      claimedId = params.panelToken.id
    } else if (params.spawnNewPanel) {
      const pickedImageUrl = await pickImageWhileHidingModal()
      if (!pickedImageUrl) {
        return
      }
      setIsSaving(true)
      try {
        const sp = params.spawnNewPanel
        if (sp.type === "roomItem") {
          const itemPayload = {
            x: sp.x,
            y: sp.y,
            width: sp.width,
            height: sp.height,
            z: 0,
            angle: 0,
            memo: params.name,
            imageUrl: pickedImageUrl,
            locked: true,
            freezed: true,
            visible: true,
            closed: false,
            active: true,
            owner: null
          }
          const createdId = await ccf.tokens.createRoomItem(itemPayload)
          if (!createdId) throw new Error("스크린 패널 생성에 실패했습니다.")
          targetRef = {
            tokenId: createdId,
            tokenType: "roomItem",
            lastLabel: params.name,
            lastImageUrl: pickedImageUrl
          }
        } else {
          const markerPayload = {
            x: sp.x,
            y: sp.y,
            width: sp.width,
            height: sp.height,
            z: 0,
            angle: 0,
            text: params.name,
            imageUrl: pickedImageUrl,
            locked: true,
            freezed: true
          }
          const createdId = await ccf.tokens.create("roomMarker", markerPayload)
          if (!createdId) throw new Error("마커 패널 생성에 실패했습니다.")
          await ccf.tokens.patchBulk([{ id: createdId, _type: "roomMarker", data: markerPayload }])
          targetRef = {
            tokenId: createdId,
            tokenType: "roomMarker",
            lastLabel: params.name,
            lastImageUrl: pickedImageUrl
          }
        }
      } catch (err: any) {
        setIsSaving(false)
        console.error("[MBH ExtObj] 컨테이너 패널 소환 실패:", err)
        showToast(`\u{2757} 패널 소환 실패: ${err?.message || "알 수 없는 오류"}`)
        return
      }
    }

    if (!targetRef) {
      setIsSaving(false)
      showToast("\u{2757} 트레이 기준 패널을 지정해주세요.")
      return
    }

    const strippedStructs = claimedId
      ? filterSurvivingStructsAfterStrip(
        stripTokenIdsFromStructs(storeData.structs, storeData.schemas, new Set([claimedId])),
        storeData.schemas
      )
      : storeData.structs

    const overrides: Record<string, ContainerLayoutConfig> | undefined =
      params.offsetTop > 0 ? { panel: { offsetTop: params.offsetTop } } : undefined

    const newStruct: BoardStructInstance = {
      id: genId("struct"),
      schemaId: BUILTIN_CONTAINER_SCHEMA_ID,
      kind: "container",
      name: params.name,
      parts: {
        panel: targetRef
      },
      syncMovement: true,
      autoDeleteWhenEmpty: true,
      autoArrangeOnDrop: params.autoArrangeOnDrop,
      ...(overrides ? { containerLayoutOverrides: overrides } : {}),
      updatedAt: Date.now()
    }

    const nextData: BoardStructStoreData = {
      ...storeData,
      structs: [...strippedStructs, newStruct]
    }
    setIsCreatingExtObject(false)
    setCreatorPreselectedTokens([])
    setSelectedStructId(newStruct.id)
    await persistStore(nextData, `\u{1F4E5} '${newStruct.name}' 트레이가 생성되었습니다.`)
  }

  const handleQuickCreateOverlay = async (params: {
    name: string
    stickerToken?: BoardToken
    spawnNewSticker?: {
      type: "roomItem" | "roomMarker"
      width: number
      height: number
      x: number
      y: number
    }
    targetTagFilter: string[]
    targetLabelFilter: string
    copyClickAction: boolean
  }) => {
    let stickerRef: BoardStructPartRef | null = null
    let claimedId: string | null = null

    if (params.stickerToken) {
      const conflict = tokenOwnerMap.get(params.stickerToken.id)
      if (conflict) {
        const ok = confirm(
          `'${tokenDisplayName(params.stickerToken)}' 토큰은 이미 '${conflict.struct.name}'에 소속되어 있습니다.\n\n기존 오브젝트에서 연결을 해제하고 스티커 본체로 사용하시겠습니까?`
        )
        if (!ok) return
      }
      stickerRef = toPartRef(params.stickerToken)
      claimedId = params.stickerToken.id
    } else if (params.spawnNewSticker) {
      const pickedImageUrl = await pickImageWhileHidingModal()
      if (!pickedImageUrl) {
        return
      }
      setIsSaving(true)
      try {
        const sp = params.spawnNewSticker
        if (sp.type === "roomItem") {
          const itemPayload = {
            x: sp.x,
            y: sp.y,
            width: sp.width,
            height: sp.height,
            z: 10,
            angle: 0,
            memo: params.name,
            imageUrl: pickedImageUrl,
            locked: false,
            freezed: false,
            visible: true,
            closed: false,
            active: true,
            owner: null
          }
          const createdId = await ccf.tokens.createRoomItem(itemPayload)
          if (!createdId) throw new Error("스티커 스크린 패널 생성에 실패했습니다.")
          stickerRef = {
            tokenId: createdId,
            tokenType: "roomItem",
            lastLabel: params.name,
            lastImageUrl: pickedImageUrl
          }
        } else {
          const markerPayload = {
            x: sp.x,
            y: sp.y,
            width: sp.width,
            height: sp.height,
            z: 10,
            angle: 0,
            text: params.name,
            imageUrl: pickedImageUrl,
            locked: false,
            freezed: false
          }
          const createdId = await ccf.tokens.create("roomMarker", markerPayload)
          if (!createdId) throw new Error("스티커 마커 패널 생성에 실패했습니다.")
          await ccf.tokens.patchBulk([{ id: createdId, _type: "roomMarker", data: markerPayload }])
          stickerRef = {
            tokenId: createdId,
            tokenType: "roomMarker",
            lastLabel: params.name,
            lastImageUrl: pickedImageUrl
          }
        }
      } catch (err: any) {
        setIsSaving(false)
        console.error("[MBH ExtObj] 스티커 토큰 소환 실패:", err)
        showToast(`\u{2757} 스티커 소환 실패: ${err?.message || "알 수 없는 오류"}`)
        return
      }
    }

    if (!stickerRef) {
      setIsSaving(false)
      showToast("\u{2757} 스티커 본체 토큰을 지정해주세요.")
      return
    }

    const strippedStructs = claimedId
      ? filterSurvivingStructsAfterStrip(
        stripTokenIdsFromStructs(storeData.structs, storeData.schemas, new Set([claimedId])),
        storeData.schemas
      )
      : storeData.structs

    const newStruct: BoardStructInstance = {
      id: genId("struct"),
      schemaId: BUILTIN_OVERLAY_SCHEMA_ID,
      kind: "overlay",
      name: params.name,
      parts: {
        sticker: stickerRef,
        target: null
      },
      syncMovement: false,
      autoDeleteWhenEmpty: true,
      extConfig: {
        targetTagFilter: params.targetTagFilter,
        targetLabelFilter: params.targetLabelFilter,
        copyDescription: true,
        copyClickAction: params.copyClickAction
      },
      updatedAt: Date.now()
    }

    const nextData: BoardStructStoreData = {
      ...storeData,
      structs: [...strippedStructs, newStruct]
    }
    setIsCreatingExtObject(false)
    setCreatorPreselectedTokens([])
    setSelectedStructId(newStruct.id)
    await persistStore(nextData, `\u{1F516} '${newStruct.name}' 스티커가 생성되었습니다.`)
  }

  const handleQuickCreateFloatingText = async (params: {
    name: string
    panelToken?: BoardToken
    spawnNewPanel?: {
      width: number
      height: number
      x: number
      y: number
    }
    initialText: string
    editableByAnyone: boolean
  }) => {
    let panelRef: BoardStructPartRef | null = null
    let claimedId: string | null = null
    const cleanText = sanitizeFloatingTextSingleLine(params.initialText)
    const nextOwnerName = cleanText.length > 0 ? cleanText : null

    if (params.panelToken) {
      if (params.panelToken.type !== "roomItem") {
        showToast("\u{2757} 라벨은 스크린 토큰만 기반으로 할 수 있습니다.")
        return
      }
      const conflict = tokenOwnerMap.get(params.panelToken.id)
      if (conflict) {
        const ok = confirm(
          `'${tokenDisplayName(params.panelToken)}' 토큰은 이미 '${conflict.struct.name}'에 소속되어 있습니다.\n\n기존 오브젝트에서 연결을 해제하고 라벨로 사용하시겠습니까?`
        )
        if (!ok) return
      }
      setIsSaving(true)
      try {
        const patchData: Record<string, any> = {
          owner: null,
          ownerName: nextOwnerName
        }
        if (params.panelToken.closed === true) {
          patchData.closed = false
        }
        if (
          params.editableByAnyone &&
          (!params.panelToken.clickAction || params.panelToken.clickAction.type !== "message")
        ) {
          patchData.clickAction = { type: "message", text: "" }
        }
        await ccf.tokens.patch(params.panelToken.id, patchData)
        panelRef = toPartRef(params.panelToken)
        claimedId = params.panelToken.id
      } catch (err: any) {
        setIsSaving(false)
        console.error("[MBH ExtObj] 플로팅 텍스트 기존 토큰 초기화 실패:", err)
        showToast(`\u{2757} 토큰 설정 실패: ${err?.message || "알 수 없는 오류"}`)
        return
      }
    } else if (params.spawnNewPanel) {
      const pickedImageUrl = await pickImageWhileHidingModal()
      if (!pickedImageUrl) {
        return
      }
      setIsSaving(true)
      try {
        const sp = params.spawnNewPanel
        const itemPayload: Record<string, any> = {
          x: sp.x,
          y: sp.y,
          width: sp.width,
          height: sp.height,
          z: 0,
          angle: 0,
          memo: params.name,
          imageUrl: pickedImageUrl,
          locked: false,
          freezed: false,
          visible: true,
          closed: false,
          active: true,
          owner: null,
          ownerName: nextOwnerName,
          ...(params.editableByAnyone ? { clickAction: { type: "message", text: "" } } : {})
        }
        const createdId = await ccf.tokens.createRoomItem(itemPayload)
        if (!createdId) throw new Error("스크린 토큰 생성에 실패했습니다.")
        panelRef = {
          tokenId: createdId,
          tokenType: "roomItem",
          lastLabel: params.name,
          lastImageUrl: pickedImageUrl
        }
      } catch (err: any) {
        setIsSaving(false)
        console.error("[MBH ExtObj] 플로팅 텍스트 스크린 토큰 소환 실패:", err)
        showToast(`\u{2757} 스크린 토큰 소환 실패: ${err?.message || "알 수 없는 오류"}`)
        return
      }
    }

    if (!panelRef) {
      setIsSaving(false)
      showToast("\u{2757} 기준 스크린 토큰을 지정해주세요.")
      return
    }

    const strippedStructs = claimedId
      ? filterSurvivingStructsAfterStrip(
        stripTokenIdsFromStructs(storeData.structs, storeData.schemas, new Set([claimedId])),
        storeData.schemas
      )
      : storeData.structs

    const newStruct: BoardStructInstance = {
      id: genId("struct"),
      schemaId: BUILTIN_FLOATING_TEXT_SCHEMA_ID,
      kind: "floating_text",
      name: params.name,
      parts: {
        panel: panelRef
      },
      syncMovement: false,
      autoDeleteWhenEmpty: true,
      extConfig: {
        editableByAnyone: params.editableByAnyone
      },
      updatedAt: Date.now()
    }

    const nextData: BoardStructStoreData = {
      ...storeData,
      structs: [...strippedStructs, newStruct]
    }
    setIsCreatingExtObject(false)
    setCreatorPreselectedTokens([])
    setSelectedStructId(newStruct.id)
    await persistStore(
      nextData,
      `\u{1F4AC} '${newStruct.name}' 라벨이 생성되었습니다.`
    )
  }

  const handleQuickCreateCustomStruct = (params: {
    schemaId: string
    name: string
    preselectedTokens: BoardToken[]
  }) => {
    const targetSchema = storeData.schemas.find((s) => s.id === params.schemaId)
    if (!targetSchema) {
      showToast("\u{2757} 선택한 커스텀 스키마를 찾을 수 없습니다.")
      return
    }
    const mappedParts =
      params.preselectedTokens.length > 0
        ? autoMapTokensToSchema(
          params.preselectedTokens,
          targetSchema,
          storeData.structs,
          storeData.schemas
        )
        : {}

    const newStruct: BoardStructInstance = {
      id: genId("struct"),
      schemaId: targetSchema.id,
      kind: "custom",
      name: params.name,
      parts: mappedParts,
      syncMovement: !!targetSchema.defaultSyncMovement,
      updatedAt: Date.now()
    }
    const next = { ...storeData, structs: [...storeData.structs, newStruct] }
    setStoreData(next)
    void syncResolvedDraft(next)
    setIsCreatingExtObject(false)
    setCreatorPreselectedTokens([])
    setSelectedStructId(newStruct.id)
    showToast(
      `\u{2699}\u{FE0F} '${newStruct.name}' 초안이 생성되었습니다. 파츠를 확인한 뒤 [변경사항 저장]을 눌러주세요.`
    )
  }

  const handleCreateStruct = (preferredSchemaId?: string) => {
    if (!preferredSchemaId) {
      setCreatorPreselectedTokens([])
      setIsCreatingExtObject(true)
      return
    }
    const targetSchema =
      (preferredSchemaId && storeData.schemas.find((s) => s.id === preferredSchemaId)) ||
      (schemaFilterId !== "ALL" && storeData.schemas.find((s) => s.id === schemaFilterId)) ||
      storeData.schemas[0]

    if (!targetSchema) {
      showToast("\u{2757} 먼저 스키마를 하나 이상 정의해주세요.")
      setActiveTab("schemas")
      return
    }
    const sameSchemaCount = storeData.structs.filter((s) => s.schemaId === targetSchema.id).length
    const kind = targetSchema.builtinKind || "custom"
    const newStruct: BoardStructInstance = {
      id: genId("struct"),
      schemaId: targetSchema.id,
      kind,
      name: `${targetSchema.name} ${sameSchemaCount + 1}`,
      parts: {},
      syncMovement: !!targetSchema.defaultSyncMovement,
      ...(kind === "container" ? { autoArrangeOnDrop: true, autoDeleteWhenEmpty: true } : {}),
      ...(kind === "group" ? { autoDeleteWhenEmpty: true } : {}),
      updatedAt: Date.now()
    }
    setIsCreatingExtObject(false)
    setStoreData((prev) => ({ ...prev, structs: [...prev.structs, newStruct] }))
    setSelectedStructId(newStruct.id)
  }

  const handleDeleteStruct = async (structId: string) => {
    if (!confirm("이 구조체를 삭제하시겠습니까?")) return
    const nextStructs = storeData.structs
      .filter((s) => s.id !== structId)
      .map((st) => {
        // 삭제된 구조체를 참조하고 있던 다른 구조체 필드에서 참조 제거
        const cleanedParts: Record<string, BoardStructPartValue> = {}
        for (const [k, val] of Object.entries(st.parts || {})) {
          if (Array.isArray(val)) {
            cleanedParts[k] = val.filter((r) => r.structId !== structId)
          } else if (val && val.structId === structId) {
            cleanedParts[k] = null
          } else {
            cleanedParts[k] = val
          }
        }
        return { ...st, parts: cleanedParts }
      })
    const nextData = { ...storeData, structs: nextStructs }
    setSelectedStructId(nextStructs[0]?.id || "")
    await persistStore(nextData, "\u{1F5D1}\u{FE0F} 구조체가 삭제되었습니다.")
  }

  // ── 스키마 CRUD 핸들러 (편집 시 해당 스키마의 모든 구조체에 자동 반영 / 삭제 시 해당 스키마의 모든 구조체 일괄 삭제) ──
  const updateSchemaDraft = (
    schemaId: string,
    updater: (sc: BoardStructSchema) => BoardStructSchema,
    reResolve = false
  ) => {
    if (isLockedSchema(schemaId)) return
    setStoreData((prev) => {
      let updatedSchema: BoardStructSchema | null = null
      const nextSchemas = prev.schemas.map((sc) => {
        if (sc.id === schemaId) {
          updatedSchema = updater(sc)
          return updatedSchema
        }
        return sc
      })
      const nextStructs = updatedSchema
        ? syncStructsWithSchema(prev.structs, updatedSchema)
        : prev.structs
      const next = {
        ...prev,
        schemas: nextSchemas,
        structs: nextStructs
      }
      if (reResolve) void syncResolvedDraft(next)
      return next
    })
  }

  const handleCreateSchema = () => {
    const newSchema: BoardStructSchema = {
      id: genId("schema"),
      name: `새 스키마 ${customSchemasOnly.length + 1}`,
      description: "",
      fields: [
        {
          key: genId("field"),
          label: "대표 토큰",
          targetType: "token",
          isContainer: false,
          multiple: false
        }
      ]
    }
    setStoreData((prev) => ({ ...prev, schemas: [...prev.schemas, newSchema] }))
    setSelectedSchemaId(newSchema.id)
  }

  const handleDeleteSchema = async (schemaId: string) => {
    if (isLockedSchema(schemaId)) {
      showToast("\u{2757} 기본 제공 확장 오브젝트 스키마('그룹', '컨테이너')는 삭제할 수 없습니다.")
      return
    }
    const targetSchema = storeData.schemas.find((s) => s.id === schemaId)
    const affectedStructs = storeData.structs.filter((s) => s.schemaId === schemaId)
    const confirmMsg =
      affectedStructs.length > 0
        ? `'${targetSchema?.name || "이 스키마"}' 스키마를 삭제하면 해당 스키마를 가진 구조체 ${affectedStructs.length}개도 함께 삭제됩니다.\n계속하시겠습니까?`
        : `'${targetSchema?.name || "이 스키마"}' 스키마를 삭제하시겠습니까?`

    if (!confirm(confirmMsg)) return

    const deletedStructIds = new Set(affectedStructs.map((s) => s.id))
    const nextSchemas = storeData.schemas
      .filter((s) => s.id !== schemaId)
      .map((sc) => ({
        ...sc,
        fields: sc.fields.map((f) => ({
          ...f,
          targetSchemaId: f.targetSchemaId === schemaId ? "" : f.targetSchemaId,
          containerTargetSchemaId:
            f.containerTargetSchemaId === schemaId ? "" : f.containerTargetSchemaId
        }))
      }))

    const nextStructs = storeData.structs
      .filter((s) => s.schemaId !== schemaId)
      .map((st) => {
        const cleanedParts: Record<string, BoardStructPartValue> = {}
        for (const [k, val] of Object.entries(st.parts || {})) {
          if (Array.isArray(val)) {
            cleanedParts[k] = val.filter((r) => !r.structId || !deletedStructIds.has(r.structId))
          } else if (val && val.structId && deletedStructIds.has(val.structId)) {
            cleanedParts[k] = null
          } else {
            cleanedParts[k] = val
          }
        }
        return { ...st, parts: cleanedParts }
      })

    const nextData: BoardStructStoreData = {
      ...storeData,
      schemas: nextSchemas,
      structs: nextStructs
    }
    setSelectedSchemaId(nextSchemas[0]?.id || "")
    if (schemaFilterId === schemaId) setSchemaFilterId("ALL")
    if (selectedStruct && selectedStruct.schemaId === schemaId) {
      setSelectedStructId(nextStructs[0]?.id || "")
    }
    await persistStore(
      nextData,
      affectedStructs.length > 0
        ? `\u{1F5D1}\u{FE0F} 스키마와 해당 구조체 ${affectedStructs.length}개가 삭제되었습니다.`
        : "\u{1F5D1}\u{FE0F} 스키마가 삭제되었습니다."
    )
  }

  // ── 다중 선택 등록 저장 핸들러 (1:1 단일 소유권 적용) ──
  const handleConfirmRegister = async () => {
    if (!regSchemaId) {
      showToast("\u{2757} 스키마를 선택해주세요.")
      return
    }
    const newStruct: BoardStructInstance = {
      id: genId("struct"),
      schemaId: regSchemaId,
      name: regName.trim() || "이름 없는 구조체",
      parts: regParts,
      syncMovement: regSyncMovement,
      updatedAt: Date.now()
    }

    // 새 구조체에 배정된 모든 보드 토큰 ID를 기존 구조체에서 해제 (1:1 소유권 보장)
    const claimedTokenIds = new Set<string>()
    for (const val of Object.values(regParts || {})) {
      for (const r of normalizePartRefs(val)) {
        if (r.tokenId) claimedTokenIds.add(r.tokenId)
      }
    }
    const cleanedExistingStructs = stripTokenIdsFromStructs(
      storeData.structs,
      storeData.schemas,
      claimedTokenIds
    )

    const nextData: BoardStructStoreData = {
      ...storeData,
      structs: [...cleanedExistingStructs, newStruct]
    }
    await persistStore(nextData, `\u{2705} '${newStruct.name}' 구조체가 시나리오 텍스트에 등록되었습니다.`)
    setSelectedStructId(newStruct.id)
    setViewMode("manager")
    setActiveTab("structs")
  }

  // 현재 편집 중인 구조체에서 선택 불가능한(자기 자신 + 상위 조상) 구조체 ID 집합
  const forbiddenForSelectedStruct = useMemo(
    () => getForbiddenTargetStructIds(selectedStruct?.id || null, storeData.structs),
    [selectedStruct?.id, storeData.structs]
  )

  // ── 태그 시스템 집계 및 조작 핸들러 ──
  // 태그를 붙일 수 있는 모든 토큰 (스크린 패널, 마커 패널, 캐릭터 — 숨김 포함)
  const taggableTokens = useMemo(
    () => allTokensWithHidden.filter((t) => isTaggableTokenType(t.type)),
    [allTokensWithHidden]
  )

  // 태그별 소속 토큰 & 구조체 맵 (등록된 태그 + 토큰 + 구조체 통합)
  const tokensByTag = useMemo(() => {
    const map = new Map<string, BoardToken[]>()
    for (const regTag of storeData.registeredTags || []) {
      const norm = normalizeTagName(regTag)
      if (norm && !map.has(norm)) map.set(norm, [])
    }
    for (const st of storeData.structs) {
      for (const tg of st.tags || []) {
        const norm = normalizeTagName(tg)
        if (norm && !map.has(norm)) map.set(norm, [])
      }
    }
    for (const tk of taggableTokens) {
      for (const tg of tk.tags || []) {
        const norm = normalizeTagName(tg)
        if (!norm) continue
        const arr = map.get(norm)
        if (arr) arr.push(tk)
        else map.set(norm, [tk])
      }
    }
    return map
  }, [storeData.registeredTags, storeData.structs, taggableTokens])

  const structsByTag = useMemo(() => {
    const map = new Map<string, BoardStructInstance[]>()
    for (const st of storeData.structs) {
      for (const tg of st.tags || []) {
        const norm = normalizeTagName(tg)
        if (!norm) continue
        const arr = map.get(norm)
        if (arr) arr.push(st)
        else map.set(norm, [st])
      }
    }
    return map
  }, [storeData.structs])

  const allTagNames = useMemo(() => Array.from(tokensByTag.keys()), [tokensByTag])

  const allTaggedTokens = useMemo(
    () => taggableTokens.filter((t) => (t.tags?.length || 0) > 0),
    [taggableTokens]
  )

  const allTaggedStructs = useMemo(
    () => storeData.structs.filter((s) => (s.tags?.length || 0) > 0),
    [storeData.structs]
  )

  // 선택된 태그가 유효하지 않을 때 자동 보정
  useEffect(() => {
    if (selectedTag === "__ALL__" || selectedTag === "__QUERY__") return
    if (selectedTag && tokensByTag.has(selectedTag)) return
    if (allTagNames.length > 0) {
      setSelectedTag(allTagNames[0])
    } else {
      setSelectedTag("__ALL__")
    }
  }, [allTagNames, selectedTag, tokensByTag])

  const activeTagTokens = useMemo(() => {
    if (selectedTag === "__ALL__") return allTaggedTokens
    if (selectedTag === "__QUERY__") {
      if (multiIncludeTags.length === 0 && multiExcludeTags.length === 0) {
        return []
      }
      return taggableTokens.filter((tk) =>
        matchesTagQuery(tk.tags, {
          include: multiIncludeTags,
          mode: multiQueryMode,
          exclude: multiExcludeTags
        })
      )
    }
    return tokensByTag.get(selectedTag) || []
  }, [
    selectedTag,
    allTaggedTokens,
    taggableTokens,
    tokensByTag,
    multiIncludeTags,
    multiExcludeTags,
    multiQueryMode
  ])

  const activeTagStructs = useMemo(() => {
    if (selectedTag === "__ALL__") return allTaggedStructs
    if (selectedTag === "__QUERY__") {
      if (multiIncludeTags.length === 0 && multiExcludeTags.length === 0) {
        return []
      }
      return storeData.structs.filter((st) =>
        matchesTagQuery(st.tags, {
          include: multiIncludeTags,
          mode: multiQueryMode,
          exclude: multiExcludeTags
        })
      )
    }
    return structsByTag.get(selectedTag) || []
  }, [
    selectedTag,
    allTaggedStructs,
    storeData.structs,
    structsByTag,
    multiIncludeTags,
    multiExcludeTags,
    multiQueryMode
  ])

  const getStructMemberTokens = useCallback(
    (struct: BoardStructInstance): BoardToken[] => {
      const schema = storeData.schemas.find((sc) => sc.id === struct.schemaId)
      const fields = schema ? schema.fields : []
      const idSet = new Set<string>()
      for (const f of fields) {
        if ((f.targetType || "token") !== "token") continue
        for (const r of normalizePartRefs(struct.parts?.[f.key])) {
          if (r.tokenId) idSet.add(r.tokenId)
        }
      }
      return allTokensWithHidden.filter((t) => idSet.has(t.id))
    },
    [storeData.schemas, allTokensWithHidden]
  )

  // 우클릭 다중 선택 태그 일괄 편집 대상 토큰들
  const batchTargetInfo = useMemo(() => {
    const idSet = new Set(batchSelectedObjects.map((o) => o.id))
    const matchedAll = allTokensWithHidden.filter((t) => idSet.has(t.id))
    const taggable = matchedAll.filter((t) => isTaggableTokenType(t.type))
    const excludedCount = batchSelectedObjects.length - taggable.length

    const tagCounts = new Map<string, number>()
    for (const tk of taggable) {
      for (const tg of tk.tags || []) {
        tagCounts.set(tg, (tagCounts.get(tg) || 0) + 1)
      }
    }
    const sharedTags = Array.from(tagCounts.entries())
      .map(([tag, count]) => ({ tag, count, total: taggable.length }))
      .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag))

    return { taggable, excludedCount, sharedTags }
  }, [batchSelectedObjects, allTokensWithHidden])

  // 대상 토큰들에 태그 일괄 추가 (최신 Redux 상태 기반 @tags / memo / text 자동 분기)
  const handleAddTagsToTokens = useCallback(
    async (targets: BoardToken[], rawInputOrTags: string | string[]) => {
      const tags = Array.isArray(rawInputOrTags)
        ? rawInputOrTags.flatMap((x) => parseTagInputList(x))
        : parseTagInputList(rawInputOrTags)
      if (tags.length === 0) {
        showToast("\u{2757} 추가할 태그를 입력해주세요. (예: #버프)")
        return false
      }

      const validTargets = targets.filter((t) => isTaggableTokenType(t.type))
      if (validTargets.length === 0) {
        showToast("\u{2757} 태그를 붙일 수 있는 토큰(스크린, 마커, 캐릭터)이 없습니다.")
        return false
      }

      const curReg = new Set((storeData.registeredTags || []).map(normalizeTagName).filter(Boolean))
      let regChanged = false
      for (const tg of tags) {
        if (!curReg.has(tg)) {
          curReg.add(tg)
          regChanged = true
        }
      }
      const nextStore = regChanged
        ? { ...storeData, registeredTags: Array.from(curReg) }
        : storeData

      try {
        const ops: TokenTagUpdateOp[] = validTargets.map((tk) => ({
          tokenId: tk.id,
          tagsToAdd: tags
        }))
        const { updatedCount } = await ccf.structs.updateTokensTags(ops)

        if (regChanged) {
          await ccf.structs.saveStore(nextStore).catch(() => { })
          savedStoreRef.current = JSON.parse(JSON.stringify(nextStore))
        }
        await refreshFromBoard(nextStore)

        if (updatedCount === 0) {
          showToast(`\u{2139}\u{FE0F} 선택한 토큰에 이미 해당 태그(${tags.join(", ")})가 모두 존재합니다.`)
        } else {
          showToast(
            `\u{2705} ${updatedCount}개 대상에 태그(${tags.map(formatTagBracket).join(" ")})를 추가했습니다.`
          )
        }
        return true
      } catch (err: any) {
        console.error("[MBH Tags] 태그 추가 실패:", err)
        showToast(`\u{2757} 태그 추가 중 오류가 발생했습니다.`)
        return false
      }
    },
    [storeData, refreshFromBoard]
  )

  // 대상 토큰들에서 태그 일괄 제거
  const handleRemoveTagsFromTokens = useCallback(
    async (targets: BoardToken[], rawInputOrTags: string | string[]) => {
      const tags = Array.isArray(rawInputOrTags)
        ? rawInputOrTags.flatMap((x) => parseTagInputList(x))
        : parseTagInputList(rawInputOrTags)
      if (tags.length === 0) {
        showToast("\u{2757} 제거할 태그를 입력하거나 선택해주세요.")
        return false
      }

      const validTargets = targets.filter((t) => isTaggableTokenType(t.type))
      if (validTargets.length === 0) return false

      try {
        const ops: TokenTagUpdateOp[] = validTargets.map((tk) => ({
          tokenId: tk.id,
          tagsToRemove: tags
        }))
        const { updatedCount } = await ccf.structs.updateTokensTags(ops)
        if (updatedCount === 0) {
          showToast(`\u{2139}\u{FE0F} 선택한 토큰 중 해당 태그(${tags.join(", ")})를 가진 대상이 없습니다.`)
          return false
        }
        await refreshFromBoard(storeData)
        showToast(
          `\u{1F5D1}\u{FE0F} ${updatedCount}개 대상에서 태그(${tags.map(formatTagBracket).join(" ")})를 제거했습니다.`
        )
        return true
      } catch (err: any) {
        console.error("[MBH Tags] 태그 제거 실패:", err)
        showToast(`\u{2757} 태그 제거 중 오류가 발생했습니다.`)
        return false
      }
    },
    [storeData, refreshFromBoard]
  )

  // 구조체 자체 태그 추가/제거 (즉시 저장 + 직접 소속 파츠에 단방향 동기화)
  const handleAddStructTags = async (structId: string, rawInput: string) => {
    const tags = parseTagInputList(rawInput)
    if (tags.length === 0) {
      showToast("\u{2757} 추가할 태그를 입력해주세요. (예: #아군)")
      return
    }
    const curReg = new Set((storeData.registeredTags || []).map(normalizeTagName).filter(Boolean))
    for (const tg of tags) curReg.add(tg)

    const nextStructs = storeData.structs.map((st) => {
      if (st.id !== structId) return st
      const merged = Array.from(
        new Set([...(st.tags || []).map(normalizeTagName).filter(Boolean), ...tags])
      )
      return { ...st, tags: merged, updatedAt: Date.now() }
    })

    setStructTagInput("")
    await persistStore(
      { ...storeData, registeredTags: Array.from(curReg), structs: nextStructs },
      `\u{1F3F7}\u{FE0F} 구조체 태그(${tags.map(formatTagBracket).join(" ")}) 추가 및 소속 파츠 동기화 완료`
    )
  }

  const handleRemoveStructTag = async (structId: string, tagToRemove: string) => {
    const norm = normalizeTagName(tagToRemove)
    const nextStructs = storeData.structs.map((st) => {
      if (st.id !== structId) return st
      return {
        ...st,
        tags: (st.tags || []).map(normalizeTagName).filter((t) => t && t !== norm),
        updatedAt: Date.now()
      }
    })
    await persistStore(
      { ...storeData, structs: nextStructs },
      `\u{1F5D1}\u{FE0F} 구조체 태그(${norm}) 제거 및 소속 파츠 동기화 완료`
    )
  }

  // 태그 관리 탭에서 새 태그 등록
  const handleRegisterNewTag = async () => {
    const parsed = parseTagInputList(newTagInput)
    if (parsed.length === 0) {
      showToast("\u{2757} 등록할 태그 이름을 입력해주세요. (예: #버프, #2페이즈)")
      return
    }
    const existingSet = new Set(
      (storeData.registeredTags || []).map(normalizeTagName).filter(Boolean)
    )
    for (const tg of parsed) existingSet.add(tg)

    const nextStore: BoardStructStoreData = {
      ...storeData,
      registeredTags: Array.from(existingSet)
    }
    setNewTagInput("")
    setSelectedTag(parsed[0])
    await persistStore(
      nextStore,
      `\u{1F3F7}\u{FE0F} 태그(${parsed.map(formatTagBracket).join(" ")})가 등록되었습니다.`
    )
  }

  // 태그 이름 일괄 변경 (모든 토큰 + 구조체 + 등록 목록 치환)
  const handleRenameTagEverywhere = async (oldTag: string) => {
    const input = window.prompt(
      `'${oldTag}' 태그의 새 이름을 입력하세요.\n(이 태그를 가진 모든 토큰·캐릭터·구조체에서 일괄 변경됩니다.)`,
      oldTag
    )
    if (!input || !input.trim()) return
    const newTag = normalizeTagName(input)
    if (!newTag || newTag === oldTag) return

    const affected = tokensByTag.get(oldTag) || []
    const ops: TokenTagUpdateOp[] = affected.map((tk) => ({
      tokenId: tk.id,
      rename: { oldTag, newTag }
    }))

    const nextReg = Array.from(
      new Set(
        (storeData.registeredTags || [])
          .map(normalizeTagName)
          .filter(Boolean)
          .map((t) => (t === oldTag ? newTag : t))
      )
    )
    if (!nextReg.includes(newTag)) nextReg.push(newTag)

    const nextStructs = storeData.structs.map((st) => {
      if (!st.tags?.length) return st
      const replaced = Array.from(
        new Set(
          st.tags
            .map(normalizeTagName)
            .filter(Boolean)
            .map((t) => (t === oldTag ? newTag : t))
        )
      )
      return { ...st, tags: replaced }
    })

    const nextStore: BoardStructStoreData = {
      ...storeData,
      registeredTags: nextReg,
      structs: nextStructs
    }

    try {
      const { updatedCount } = await ccf.structs.updateTokensTags(ops)
      await ccf.structs.saveStore(nextStore).catch(() => { })
      savedStoreRef.current = JSON.parse(JSON.stringify(nextStore))
      setSelectedTag(newTag)
      await refreshFromBoard(nextStore)
      showToast(`\u{2705} '${oldTag}' 태그를 '${newTag}'(으)로 변경했습니다. (대상 ${updatedCount}개 반영)`)
    } catch (err) {
      console.error("[MBH Tags] 태그 이름 변경 오류:", err)
      showToast("\u{2757} 태그 이름 변경 중 오류가 발생했습니다.")
    }
  }

  // 특정 태그 완전히 삭제 (모든 토큰 + 구조체 + 등록 목록에서 제거)
  const handleDeleteTagEverywhere = async (targetTag: string) => {
    const affected = tokensByTag.get(targetTag) || []
    const affectedStructs = structsByTag.get(targetTag) || []
    const msg =
      affected.length + affectedStructs.length > 0
        ? `'${targetTag}' 태그를 보유한 모든 토큰(${affected.length}개)·구조체(${affectedStructs.length}개)에서 태그를 제거하고 삭제하시겠습니까?`
        : `'${targetTag}' 태그를 목록에서 삭제하시겠습니까?`
    if (!confirm(msg)) return

    const ops: TokenTagUpdateOp[] = affected.map((tk) => ({
      tokenId: tk.id,
      tagsToRemove: [targetTag]
    }))

    const nextReg = (storeData.registeredTags || [])
      .map(normalizeTagName)
      .filter((t) => t && t !== targetTag)

    const nextStructs = storeData.structs.map((st) => ({
      ...st,
      tags: (st.tags || []).map(normalizeTagName).filter((t) => t && t !== targetTag)
    }))

    const nextStore: BoardStructStoreData = {
      ...storeData,
      registeredTags: nextReg,
      structs: nextStructs
    }

    try {
      if (ops.length > 0) {
        await ccf.structs.updateTokensTags(ops)
      }
      await ccf.structs.saveStore(nextStore).catch(() => { })
      savedStoreRef.current = JSON.parse(JSON.stringify(nextStore))
      await refreshFromBoard(nextStore)
      showToast(`\u{1F5D1}\u{FE0F} '${targetTag}' 태그를 삭제했습니다.`)
    } catch (err) {
      console.error("[MBH Tags] 태그 삭제 오류:", err)
      showToast("\u{2757} 태그 삭제 중 오류가 발생했습니다.")
    }
  }

  // 태그를 가진 토큰/캐릭터들 대상 일괄 조작 (선택하기, 나타나기, 숨기기, 위치/크기 고정·해제, 일괄 삭제)
  const handleBulkManipulateTokens = useCallback(
    async (
      targets: BoardToken[],
      action: "select" | "show" | "hide" | "lock" | "unlock" | "freeze" | "unfreeze" | "delete",
      closeModalOnSelect = true
    ) => {
      if (targets.length === 0) {
        showToast("\u{2757} 조작할 대상 토큰이 없습니다.")
        return
      }

      if (action === "select") {
        const visibleTargets = targets.filter((t) => t.visible !== false)
        if (visibleTargets.length === 0) {
          showToast(
            "\u{2757} 현재 보드 위에 표시 중인 토큰이 없습니다. (숨겨진 대상은 먼저 '나타나기'를 실행해주세요)"
          )
          return
        }
        const mapSelectType = (type: BoardTokenType): string => {
          if (type === "roomItem") return "item"
          if (type === "roomCharacter") return "character"
          if (type === "roomDeck") return "deck"
          if (type === "roomDice") return "dice"
          return "marker"
        }
        const objectsToSelect = visibleTargets.map((t) => ({
          selectType: mapSelectType(t.type),
          id: t.id
        }))
        await ccf.setSelectedObjects(objectsToSelect)
        showToast(`\u{1F3AF} ${objectsToSelect.length}개의 대상을 보드에서 선택했습니다.`)
        if (closeModalOnSelect) {
          setIsOpen(false)
        }
        return
      }

      if (action === "show" || action === "hide") {
        const showHideTargets = targets.filter(
          (t) => t.type === "roomItem" || t.type === "roomCharacter"
        )
        if (showHideTargets.length === 0) {
          showToast("\u{2757} 숨기기/나타나기는 스크린 패널 또는 캐릭터에만 적용됩니다.")
          return
        }
        const nextActive = action === "show"
        const updates = showHideTargets.map((t) => ({
          id: t.id,
          _type: t.type,
          data: { active: nextActive }
        }))
        await ccf.tokens.patchBulk(updates)
        await refreshFromBoard(storeData)
        showToast(
          nextActive
            ? `\u{1F441}\u{FE0F} ${updates.length}개(스크린/캐릭터)를 보드에 나타냈습니다.`
            : `\u{1F648} ${updates.length}개(스크린/캐릭터)를 보드에서 숨겼습니다.`
        )
        return
      }

      if (action === "lock" || action === "unlock") {
        const lockTargets = targets.filter((t) => t.type !== "roomCharacter")
        if (lockTargets.length === 0) {
          showToast("\u{2757} 위치 고정이 가능한 토큰(스크린/마커)이 없습니다.")
          return
        }
        const nextLocked = action === "lock"
        const updates = lockTargets.map((t) => ({
          id: t.id,
          _type: t.type,
          data: { locked: nextLocked }
        }))
        await ccf.tokens.patchBulk(updates)
        await refreshFromBoard(storeData)
        showToast(
          nextLocked
            ? `\u{1F512} ${updates.length}개의 토큰 위치를 고정했습니다.`
            : `\u{1F513} ${updates.length}개의 토큰 위치 고정을 해제했습니다.`
        )
        return
      }

      if (action === "freeze" || action === "unfreeze") {
        const freezeTargets = targets.filter(
          (t) => t.type === "roomItem" || t.type === "roomMarker"
        )
        if (freezeTargets.length === 0) {
          showToast("\u{2757} 크기 고정이 가능한 토큰(스크린/마커)이 없습니다.")
          return
        }
        const nextFreezed = action === "freeze"
        const updates = freezeTargets.map((t) => ({
          id: t.id,
          _type: t.type,
          data: { freezed: nextFreezed }
        }))
        await ccf.tokens.patchBulk(updates)
        await refreshFromBoard(storeData)
        showToast(
          nextFreezed
            ? `\u{1F4D0} ${updates.length}개의 토큰 크기를 고정했습니다.`
            : `\u{1F513} ${updates.length}개의 토큰 크기 고정을 해제했습니다.`
        )
        return
      }

      if (action === "delete") {
        if (
          !confirm(
            `대상 ${targets.length}개를 보드/방에서 완전히 삭제하시겠습니까?\n(이 작업은 되돌리기 어렵습니다.)`
          )
        ) {
          return
        }
        let deletedCount = 0
        for (const tk of targets) {
          try {
            if (tk.type === "roomCharacter") {
              await ccf.characters.delete(tk.id)
            } else {
              await ccf.tokens.delete(tk.id)
            }
            deletedCount++
          } catch (err) {
            console.warn(`[MBH Tags] 토큰 삭제 실패(${tk.id}):`, err)
          }
        }
        await refreshFromBoard(storeData)
        showToast(`\u{1F5D1}\u{FE0F} ${deletedCount}개의 대상을 삭제했습니다.`)
        return
      }
    },
    [storeData, refreshFromBoard]
  )

  if (!isOpen) return null

  return (
    <>
      {/* ── 보드 픽커 모드 배너 & 하이라이트 (모달 언마운트 없이 오버레이만 숨김) ── */}
      {pickerTarget && (
        <>
          <div id="mb-struct-picker-banner">
            <span>
              {"\u{1F3AF}"} {pickerTarget.label} — 보드에서 토큰을 클릭하세요 (ESC 취소)
            </span>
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
                  {(() => {
                    const hoverOwner = tokenOwnerMap.get(hoveredHit.token.id)
                    if (!hoverOwner) return null
                    return (
                      <span style={{ fontSize: "10.5px", color: "#fcd34d", fontWeight: 600 }}>
                        {"\u{1F9E9}"} 현재 소속: {hoverOwner.struct.name} ({hoverOwner.field.label})
                      </span>
                    )
                  })()}
                </div>
              </div>
            </>
          )}
        </>
      )}

      <div
        id="mb-struct-overlay"
        style={{ display: pickerTarget || isImagePicking ? "none" : "flex" }}
        onClick={(e) => e.target === e.currentTarget && setIsOpen(false)}
      >
        <div id="mb-struct-dialog">
          {/* Header */}
          <div className="mb-st-header">
            <div style={{ display: "flex", alignItems: "center" }}>
              <div className="mb-st-title">
                <span dangerouslySetInnerHTML={{ __html: PUZZLE_SVG }} style={{ display: "flex" }} />
                <span>
                  {viewMode === "register"
                    ? "선택한 토큰으로 커스텀 구조체 등록"
                    : viewMode === "batch-tags"
                      ? "선택한 토큰 태그 일괄 추가 / 제거"
                      : "확장 오브젝트 & 보드 관리"}
                </span>
              </div>

              {viewMode === "manager" && (
                <div className="mb-st-tabs">
                  <button
                    className={`mb-st-tab ${activeTab === "structs" ? "active" : ""}`}
                    onClick={() => setActiveTab("structs")}
                  >
                    {"\u{1F9E9}"} 확장 오브젝트 ({storeData.structs.length})
                  </button>
                  <button
                    className={`mb-st-tab ${activeTab === "templates" ? "active" : ""}`}
                    onClick={() => {
                      setIsCreatingExtObject(false)
                      setActiveTab("templates")
                    }}
                  >
                    {"\u{1F4E6}"} 템플릿 ({templatesList.length})
                  </button>
                  <button
                    className={`mb-st-tab ${activeTab === "tags" ? "active" : ""}`}
                    onClick={() => {
                      setIsCreatingExtObject(false)
                      setActiveTab("tags")
                    }}
                  >
                    {"\u{1F3F7}\u{FE0F}"} 태그 관리 ({allTagNames.length})
                  </button>
                  <button
                    className={`mb-st-tab ${activeTab === "schemas" ? "active" : ""}`}
                    onClick={() => {
                      setIsCreatingExtObject(false)
                      setActiveTab("schemas")
                    }}
                  >
                    {"\u{2699}\u{FE0F}"} 커스텀 스키마 ({storeData.schemas.filter((s) => !isLockedSchema(s.id)).length})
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
                    const assignedField = activeRegSchema?.fields.find((f) =>
                      normalizePartRefs(regParts[f.key]).some((r) => r.tokenId === t.id)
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
                          <div
                            style={{
                              display: "flex",
                              alignItems: "center",
                              gap: "4px",
                              marginTop: "3px",
                              flexWrap: "wrap"
                            }}
                          >
                            <span
                              className="mb-st-badge"
                              style={{ color: TOKEN_TYPE_COLORS[t.type] }}
                            >
                              {TOKEN_TYPE_LABELS[t.type]}
                            </span>
                            {(() => {
                              const existingOwner = tokenOwnerMap.get(t.id)
                              if (!existingOwner) return null
                              return (
                                <span
                                  className="mb-st-badge mb-st-badge-warn"
                                  title={`이미 '${existingOwner.struct.name}'의 '${existingOwner.field.label}'에 소속되어 있습니다.`}
                                >
                                  소속: {existingOwner.struct.name}
                                </span>
                              )
                            })()}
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
                        if (sc) {
                          setRegSyncMovement(!!sc.defaultSyncMovement)
                          setRegParts(
                            autoMapTokensToSchema(
                              regTokens,
                              sc,
                              storeData.structs,
                              storeData.schemas
                            )
                          )
                        }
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

                <label
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: "8px",
                    padding: "8px 11px",
                    borderRadius: "8px",
                    cursor: "pointer",
                    background: regSyncMovement ? "rgba(52,211,153,.09)" : "rgba(255,255,255,.03)",
                    border: regSyncMovement
                      ? "1px solid rgba(52,211,153,.35)"
                      : "1px solid rgba(255,255,255,.08)",
                    fontSize: "12.5px",
                    color: "#e5e7eb"
                  }}
                >
                  <input
                    type="checkbox"
                    checked={regSyncMovement}
                    onChange={(e) => setRegSyncMovement(e.target.checked)}
                  />
                  <span>
                    <b>{"\u{1F6D7}"} 구조체 전체 연동 이동</b>{" "}
                    <span style={{ color: "#94a3b8", fontSize: "11.5px" }}>
                      — 소속 토큰 중 하나를 이동하면(다른 플레이어 포함) 전체가 함께 이동합니다.
                    </span>
                  </span>
                </label>

                <div style={{ fontSize: "12.5px", fontWeight: 700, color: "#cbd5e1", marginTop: "4px" }}>
                  파츠별 슬롯 (왼쪽 토큰 카드를 드래그하여 슬롯에 놓거나 구조체를 선택하세요)
                </div>

                {activeRegSchema?.fields.map((field) => {
                  const targetType = field.targetType || "token"
                  const currentRefs = normalizePartRefs(regParts[field.key])
                  const isDragOver = targetType === "token" && dragOverFieldKey === field.key

                  // 구조체 참조 필드인 경우 후보 구조체 목록
                  const eligibleStructs =
                    targetType === "struct"
                      ? storeData.structs.filter(
                        (st) => !field.targetSchemaId || st.schemaId === field.targetSchemaId
                      )
                      : []

                  return (
                    <div
                      key={field.key}
                      data-mb-drop-slot={targetType === "token" ? field.key : undefined}
                      className="mb-st-card"
                      style={{
                        border: isDragOver
                          ? "2px dashed #38bdf8"
                          : "1px solid rgba(255,255,255,.08)",
                        background: isDragOver ? "rgba(56,189,248,.14)" : "#20242e",
                        transition: "border-color .12s, background .12s"
                      }}
                    >
                      <div
                        style={{
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "space-between",
                          gap: "8px"
                        }}
                      >
                        <div style={{ display: "flex", alignItems: "center", gap: "6px", flexWrap: "wrap" }}>
                          <span style={{ fontWeight: 700, fontSize: "13.5px" }}>{field.label}</span>
                          {targetType === "struct" ? (
                            <span className="mb-st-badge" style={{ color: "#c084fc" }}>
                              구조체 참조
                            </span>
                          ) : (
                            field.isContainer && (
                              <span className="mb-st-badge" style={{ color: "#86efac" }}>
                                컨테이너
                              </span>
                            )
                          )}
                          {field.multiple && (
                            <span className="mb-st-badge" style={{ color: "#38bdf8" }}>
                              다중 파츠 ({currentRefs.length}개)
                            </span>
                          )}
                        </div>

                        {targetType === "token" && (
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
                              {"\u{1F3AF}"} {field.multiple ? "보드에서 추가" : "보드에서 선택"}
                            </button>
                            {currentRefs.length > 0 && (
                              <button
                                className="mb-st-btn"
                                onClick={() =>
                                  setRegParts((prev) => ({
                                    ...prev,
                                    [field.key]: field.multiple ? [] : null
                                  }))
                                }
                              >
                                비우기
                              </button>
                            )}
                          </div>
                        )}
                      </div>

                      {targetType === "struct" ? (
                        /* 구조체 참조 선택 UI */
                        field.multiple ? (
                          <div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
                            <select
                              className="mb-st-select"
                              value=""
                              onChange={(e) => {
                                const pickedId = e.target.value
                                if (!pickedId) return
                                const targetSt = storeData.structs.find((s) => s.id === pickedId)
                                if (!targetSt) return
                                setRegParts((prev) => {
                                  const cur = normalizePartRefs(prev[field.key])
                                  if (cur.some((r) => r.structId === pickedId)) return prev
                                  return {
                                    ...prev,
                                    [field.key]: [...cur, toStructPartRef(targetSt)]
                                  }
                                })
                              }}
                            >
                              <option value="">+ 구조체 추가 선택...</option>
                              {eligibleStructs
                                .filter((st) => !currentRefs.some((r) => r.structId === st.id))
                                .map((st) => {
                                  const sc = storeData.schemas.find((s) => s.id === st.schemaId)
                                  return (
                                    <option key={st.id} value={st.id}>
                                      [{sc?.name || "스키마"}] {st.name}
                                    </option>
                                  )
                                })}
                            </select>
                            {currentRefs.length > 0 && (
                              <div style={{ display: "flex", flexWrap: "wrap", gap: "6px" }}>
                                {currentRefs.map((r) => {
                                  const st = storeData.structs.find((s) => s.id === r.structId)
                                  return (
                                    <span
                                      key={r.structId}
                                      className="mb-st-badge"
                                      style={{
                                        padding: "4px 9px",
                                        gap: "6px",
                                        background: "rgba(192,132,252,.16)",
                                        color: "#e9d5ff",
                                        border: "1px solid rgba(192,132,252,.4)"
                                      }}
                                    >
                                      <span>{"\u{1F9E9}"} {st?.name || r.lastLabel || r.structId}</span>
                                      <button
                                        style={{
                                          background: "none",
                                          border: "none",
                                          color: "#fca5a5",
                                          cursor: "pointer",
                                          padding: 0,
                                          fontSize: "12px"
                                        }}
                                        onClick={() =>
                                          setRegParts((prev) => ({
                                            ...prev,
                                            [field.key]: normalizePartRefs(prev[field.key]).filter(
                                              (x) => x.structId !== r.structId
                                            )
                                          }))
                                        }
                                      >
                                        ×
                                      </button>
                                    </span>
                                  )
                                })}
                              </div>
                            )}
                          </div>
                        ) : (
                          <select
                            className="mb-st-select"
                            value={currentRefs[0]?.structId || ""}
                            onChange={(e) => {
                              const pickedId = e.target.value
                              const targetSt = storeData.structs.find((s) => s.id === pickedId)
                              setRegParts((prev) => ({
                                ...prev,
                                [field.key]: targetSt ? toStructPartRef(targetSt) : null
                              }))
                            }}
                          >
                            <option value="">-- 연결할 구조체 선택 --</option>
                            {eligibleStructs.map((st) => {
                              const sc = storeData.schemas.find((s) => s.id === st.schemaId)
                              return (
                                <option key={st.id} value={st.id}>
                                  [{sc?.name || "스키마"}] {st.name}
                                </option>
                              )
                            })}
                          </select>
                        )
                      ) : /* 보드 토큰 드롭 슬롯 영역 */
                        currentRefs.length > 0 ? (
                          <div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
                            {currentRefs.map((ref, rIdx) => {
                              const tk =
                                regTokens.find((t) => t.id === ref.tokenId) ||
                                allTokens.find((t) => t.id === ref.tokenId) ||
                                null
                              return (
                                <div
                                  key={ref.tokenId || rIdx}
                                  style={{
                                    display: "flex",
                                    alignItems: "center",
                                    gap: "10px",
                                    padding: "7px 10px",
                                    borderRadius: "7px",
                                    background: "rgba(15,23,42,.55)",
                                    border: "1px solid rgba(59,130,246,.35)"
                                  }}
                                >
                                  {tk?.imageUrl ? (
                                    <img
                                      className="mb-st-thumb"
                                      src={tk.imageUrl}
                                      alt=""
                                      draggable={false}
                                    />
                                  ) : (
                                    <div className="mb-st-thumb" />
                                  )}
                                  <div style={{ flex: 1, minWidth: 0 }}>
                                    <div style={{ display: "flex", alignItems: "center", gap: "6px" }}>
                                      {tk && (
                                        <span
                                          className="mb-st-badge"
                                          style={{ color: TOKEN_TYPE_COLORS[tk.type] }}
                                        >
                                          {TOKEN_TYPE_LABELS[tk.type]}
                                        </span>
                                      )}
                                      <span style={{ fontWeight: 600, fontSize: "13px" }}>
                                        {tk ? tokenDisplayName(tk) : ref.lastLabel || ref.tokenId}
                                      </span>
                                    </div>
                                  </div>
                                  {field.multiple && (
                                    <button
                                      className="mb-st-btn"
                                      style={{ padding: "3px 8px", fontSize: "11px" }}
                                      onClick={() =>
                                        setRegParts((prev) => ({
                                          ...prev,
                                          [field.key]: normalizePartRefs(prev[field.key]).filter(
                                            (x) => x.tokenId !== ref.tokenId
                                          )
                                        }))
                                      }
                                    >
                                      제거
                                    </button>
                                  )}
                                </div>
                              )
                            })}
                            <div style={{ fontSize: "11px", color: "#94a3b8" }}>
                              {field.multiple
                                ? "다른 카드를 이곳에 드롭하면 목록에 추가됩니다."
                                : "다른 카드를 이곳에 드롭하면 교체됩니다."}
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
          ) : viewMode === "manager" && activeTab === "structs" ? (
            /* ── 탭 1: 확장 오브젝트 관리 (종류별 전용 편집기 + 카탈로그 생성기) ── */
            <div className="mb-st-body">
              <div className="mb-st-sidebar">
                <button
                  type="button"
                  className="mb-st-btn mb-st-btn-primary"
                  style={{
                    width: "100%",
                    justifyContent: "center",
                    padding: "8px 10px",
                    fontWeight: 700,
                    fontSize: "12.5px"
                  }}
                  onClick={() => {
                    setCreatorPreselectedTokens([])
                    setIsCreatingExtObject(true)
                  }}
                >
                  + 새 확장 오브젝트 만들기
                </button>

                {/* 종류별 빠른 필터 칩 */}
                <div style={{ display: "flex", flexWrap: "wrap", gap: "4px" }}>
                  {(
                    [
                      { key: "ALL", label: `전체 (${storeData.structs.length})` },
                      {
                        key: "group",
                        label: `\u{1F6D7} 그룹 (${storeData.structs.filter((s) => {
                          const sc = storeData.schemas.find((x) => x.id === s.schemaId)
                          return resolveStructKind(s, sc) === "group"
                        }).length
                          })`
                      },
                      {
                        key: "container",
                        label: `\u{1F4E5} 트레이 (${storeData.structs.filter((s) => {
                          const sc = storeData.schemas.find((x) => x.id === s.schemaId)
                          return resolveStructKind(s, sc) === "container"
                        }).length
                          })`
                      },
                      {
                        key: "overlay",
                        label: `\u{2728} 스티커 (${storeData.structs.filter((s) => {
                          const sc = storeData.schemas.find((x) => x.id === s.schemaId)
                          return resolveStructKind(s, sc) === "overlay"
                        }).length
                          })`
                      },
                      {
                        key: "floating_text",
                        label: `\u{1F4AC} 라벨 (${storeData.structs.filter((s) => {
                          const sc = storeData.schemas.find((x) => x.id === s.schemaId)
                          return resolveStructKind(s, sc) === "floating_text"
                        }).length
                          })`
                      },
                      {
                        key: "custom",
                        label: `\u{2699}\u{FE0F} 커스텀 (${storeData.structs.filter((s) => {
                          const sc = storeData.schemas.find((x) => x.id === s.schemaId)
                          return resolveStructKind(s, sc) === "custom"
                        }).length
                          })`
                      }
                    ] as Array<{ key: "ALL" | ExtensionObjectKind; label: string }>
                  ).map((chip) => {
                    const active = extKindFilter === chip.key
                    return (
                      <button
                        key={chip.key}
                        type="button"
                        className="mb-st-btn"
                        style={{
                          padding: "3px 8px",
                          fontSize: "11px",
                          background: active ? "rgba(59,130,246,.22)" : "rgba(255,255,255,.03)",
                          borderColor: active ? "#60a5fa" : "rgba(255,255,255,.1)",
                          color: active ? "#bfdbfe" : "#94a3b8"
                        }}
                        onClick={() => setExtKindFilter(chip.key)}
                      >
                        {chip.label}
                      </button>
                    )
                  })}
                </div>

                {storeData.structs.length > 0 && (
                  <input
                    className="mb-st-input"
                    style={{ width: "100%", padding: "5px 8px", fontSize: "11.5px" }}
                    value={extSearchQuery}
                    onChange={(e) => setExtSearchQuery(e.target.value)}
                    placeholder="오브젝트 이름 검색..."
                  />
                )}

                {storeData.structs.length === 0 && (
                  <div
                    style={{
                      fontSize: "12px",
                      color: "#94a3b8",
                      padding: "10px 8px",
                      lineHeight: 1.55,
                      borderRadius: "8px",
                      background: "rgba(255,255,255,.02)",
                      border: "1px dashed rgba(255,255,255,.1)"
                    }}
                  >
                    등록된 확장 오브젝트가 없습니다.
                    <br />
                    위 <b>+ 새 확장 오브젝트 만들기</b>를 누르거나 보드에서 토큰을 우클릭해 바로 만들 수 있습니다.
                  </div>
                )}

                {/* 확장 오브젝트 카드 목록 */}
                {(() => {
                  const q = extSearchQuery.trim().toLowerCase()
                  const filteredStructs = storeData.structs.filter((st) => {
                    const sc = storeData.schemas.find((x) => x.id === st.schemaId)
                    const kind = resolveStructKind(st, sc)
                    if (extKindFilter !== "ALL" && kind !== extKindFilter) return false
                    if (q && !st.name.toLowerCase().includes(q)) return false
                    return true
                  })

                  if (storeData.structs.length > 0 && filteredStructs.length === 0) {
                    return (
                      <div style={{ fontSize: "11.5px", color: "#64748b", padding: "6px 4px" }}>
                        조건에 맞는 오브젝트가 없습니다.
                      </div>
                    )
                  }

                  return filteredStructs.map((st) => {
                    const sc = storeData.schemas.find((x) => x.id === st.schemaId) || null
                    const kind = resolveStructKind(st, sc)
                    const meta = EXTENSION_OBJECT_META_MAP[kind] || EXTENSION_OBJECT_META_MAP.custom
                    const resolved = resolvedMap[st.id]
                    const memberTokens = getStructMemberTokens(st)
                    const offsceneCount = resolved
                      ? Object.values(resolved.parts).filter((p) => p.status === "offscene").length
                      : 0
                    const isActiveItem = !isCreatingExtObject && st.id === selectedStructId

                    return (
                      <div
                        key={st.id}
                        className={`mb-st-list-item ${isActiveItem ? "active" : ""}`}
                        style={{ cursor: "pointer" }}
                        onClick={() => {
                          setIsCreatingExtObject(false)
                          setSelectedStructId(st.id)
                        }}
                      >
                        <div
                          style={{
                            display: "flex",
                            alignItems: "center",
                            justifyContent: "space-between",
                            gap: "6px"
                          }}
                        >
                          <div
                            style={{
                              display: "flex",
                              alignItems: "center",
                              gap: "5px",
                              minWidth: 0
                            }}
                          >
                            <span style={{ fontSize: "13.5px", flexShrink: 0 }}>{meta.icon}</span>
                            <span
                              style={{
                                fontWeight: 700,
                                fontSize: "13px",
                                overflow: "hidden",
                                textOverflow: "ellipsis",
                                whiteSpace: "nowrap"
                              }}
                            >
                              {st.name}
                            </span>
                          </div>

                          <div
                            style={{ display: "flex", gap: "3px", flexShrink: 0 }}
                            onClick={(e) => e.stopPropagation()}
                          >
                            {memberTokens.length > 0 && (
                              <button
                                type="button"
                                className="mb-st-btn"
                                style={{ padding: "1px 5px", fontSize: "10.5px" }}
                                title="보드에서 소속 토큰 선택하기"
                                onClick={() =>
                                  void handleBulkManipulateTokens(memberTokens, "select", true)
                                }
                              >
                                {"\u{1F3AF}"}
                              </button>
                            )}
                            <button
                              type="button"
                              className="mb-st-btn"
                              style={{
                                padding: "1px 6px",
                                fontSize: "10.5px",
                                color: "#fde68a",
                                borderColor: "rgba(251,191,36,.35)"
                              }}
                              title="보드 토큰은 남기고 오브젝트 연결 해제"
                              disabled={isSaving}
                              onClick={() => void handleDeleteExtensionObject(st.id, "unlink_only")}
                            >
                              해제
                            </button>
                          </div>
                        </div>

                        <div
                          style={{
                            display: "flex",
                            alignItems: "center",
                            flexWrap: "wrap",
                            gap: "5px",
                            fontSize: "10.5px",
                            color: "#94a3b8"
                          }}
                        >
                          <span
                            className="mb-st-badge"
                            style={{
                              color: meta.color,
                              background: `${meta.color}18`,
                              border: `1px solid ${meta.color}44`,
                              fontSize: "10px",
                              padding: "1px 5px"
                            }}
                          >
                            {kind === "custom" && sc ? sc.name : meta.shortLabel}
                          </span>
                          <span>토큰 {memberTokens.length}개</span>
                          {st.syncMovement && (
                            <span style={{ color: "#34d399" }} title="연동 이동 켜짐">
                              {"\u{1F517}"}이동
                            </span>
                          )}
                          {kind === "container" && st.autoArrangeOnDrop !== false && (
                            <span style={{ color: "#fbbf24" }} title="드롭 시 자동 스냅 켜짐">
                              {"\u{1F9F2}"}자동스냅
                            </span>
                          )}
                          {kind === "floating_text" &&
                            resolveFloatingTextExtConfig(st.extConfig).editableByAnyone && (
                              <span
                                style={{ color: "#7dd3fc" }}
                                title="모두가 편집가능 (clickAction.message 첫 줄 동기화)"
                              >
                                {"\u{1F310}"}모두편집
                              </span>
                            )}
                          {offsceneCount > 0 && (
                            <span className="mb-st-badge mb-st-badge-warn">장면 외 {offsceneCount}</span>
                          )}
                        </div>
                      </div>
                    )
                  })
                })()}
              </div>

              <div className="mb-st-main">
                {hasUnsavedChanges && !isCreatingExtObject && (
                  <div
                    style={{
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: "10px",
                      padding: "8px 12px",
                      borderRadius: "8px",
                      background: "rgba(250,204,21,.1)",
                      border: "1px solid rgba(250,204,21,.4)",
                      fontSize: "12px",
                      color: "#fef08a"
                    }}
                  >
                    <span>
                      {"\u{26A0}\u{FE0F}"} <b>저장되지 않은 변경사항</b>이 있습니다. 보드 동기화에 반영하려면 저장해주세요.
                    </span>
                    <button
                      type="button"
                      className="mb-st-btn mb-st-btn-primary"
                      style={{ padding: "4px 10px", fontSize: "11.5px", whiteSpace: "nowrap" }}
                      disabled={isSaving}
                      onClick={() =>
                        void persistStore(
                          storeData,
                          "\u{2705} 확장 오브젝트 설정이 저장되었습니다."
                        )
                      }
                    >
                      {isSaving ? "저장 중..." : "\u{1F4BE} 지금 저장"}
                    </button>
                  </div>
                )}

                {isCreatingExtObject ? (
                  <CreateObjectCatalog
                    preselectedTokens={creatorPreselectedTokens}
                    allTokensWithHidden={allTokensWithHidden}
                    schemas={storeData.schemas}
                    existingStructs={storeData.structs}
                    isSaving={isSaving}
                    onCancel={() => {
                      setIsCreatingExtObject(false)
                      setCreatorPreselectedTokens([])
                    }}
                    onRequestBoardPick={(label, onPick) => setPickerTarget({ label, onPick })}
                    onCreateGroup={handleQuickCreateGroup}
                    onCreateContainer={handleQuickCreateContainer}
                    onCreateOverlay={handleQuickCreateOverlay}
                    onCreateFloatingText={handleQuickCreateFloatingText}
                    onCreateCustomStruct={handleQuickCreateCustomStruct}
                    onOpenCustomSchemaTab={() => {
                      setIsCreatingExtObject(false)
                      setActiveTab("schemas")
                    }}
                  />
                ) : !selectedStruct ? (
                  <div
                    style={{
                      display: "flex",
                      flexDirection: "column",
                      alignItems: "center",
                      gap: "10px",
                      color: "#94a3b8",
                      fontSize: "13px",
                      margin: "auto",
                      textAlign: "center"
                    }}
                  >
                    <div>왼쪽 목록에서 확장 오브젝트를 선택하거나 새로 만들어보세요.</div>
                    <button
                      type="button"
                      className="mb-st-btn mb-st-btn-primary"
                      onClick={() => {
                        setCreatorPreselectedTokens([])
                        setIsCreatingExtObject(true)
                      }}
                    >
                      {"\u{1F9E9}"} + 새 확장 오브젝트 만들기
                    </button>
                  </div>
                ) : (() => {
                  const activeObjSchema =
                    storeData.schemas.find((sc) => sc.id === selectedStruct.schemaId) || null
                  const activeObjKind = resolveStructKind(selectedStruct, activeObjSchema)
                  const SpecializedEditor = SPECIALIZED_OBJECT_EDITORS[activeObjKind]

                  if (SpecializedEditor) {
                    return (
                      <SpecializedEditor
                        struct={selectedStruct}
                        schema={activeObjSchema}
                        resolved={resolvedMap[selectedStruct.id]}
                        storeData={storeData}
                        allTokens={allTokens}
                        allTokensWithHidden={allTokensWithHidden}
                        tokenOwnerMap={tokenOwnerMap}
                        isSaving={isSaving}
                        arrangingKey={arrangingKey}
                        onUpdateDraft={(updater, reResolve) =>
                          updateStructDraft(selectedStruct.id, updater, reResolve)
                        }
                        onTransferAndBindTokens={(fieldKey, tks, mode) =>
                          handleTransferAndBindTokens(selectedStruct.id, fieldKey, tks, mode)
                        }
                        onRequestBoardPick={(label, onPick) => setPickerTarget({ label, onPick })}
                        onArrangeContainer={(field, itemIndex) =>
                          handleArrangeContainer(selectedStruct, field, itemIndex)
                        }
                        onBulkManipulate={handleBulkManipulateTokens}
                        onSaveAsTemplate={() => handleSaveStructAsTemplate(selectedStruct)}
                        onAddStructTags={(rawInput) =>
                          handleAddStructTags(selectedStruct.id, rawInput)
                        }
                        onRemoveStructTag={(tag) => handleRemoveStructTag(selectedStruct.id, tag)}
                        onDeleteObject={(mode) =>
                          handleDeleteExtensionObject(selectedStruct.id, mode)
                        }
                      />
                    )
                  }

                  const customEffectiveAutoDelete = resolveEffectiveAutoDelete(
                    selectedStruct,
                    activeObjSchema
                  )
                  const customMemberCount = getStructMemberTokens(selectedStruct).length

                  return (
                    <>
                      <div
                        style={{
                          display: "grid",
                          gridTemplateColumns: "1fr 1fr auto",
                          gap: "10px",
                          alignItems: "end"
                        }}
                      >
                        <div>
                          <label
                            style={{
                              display: "block",
                              fontSize: "12px",
                              color: "#94a3b8",
                              marginBottom: "5px"
                            }}
                          >
                            오브젝트 이름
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
                          <label
                            style={{
                              display: "block",
                              fontSize: "12px",
                              color: "#94a3b8",
                              marginBottom: "5px"
                            }}
                          >
                            커스텀 스키마
                          </label>
                          <select
                            className="mb-st-select"
                            style={{ width: "100%" }}
                            value={selectedStruct.schemaId}
                            onChange={(e) => {
                              const nextSc = storeData.schemas.find((x) => x.id === e.target.value)
                              updateStructDraft(
                                selectedStruct.id,
                                (s) => ({
                                  ...s,
                                  schemaId: e.target.value,
                                  kind: nextSc?.builtinKind || "custom",
                                  updatedAt: Date.now()
                                }),
                                true
                              )
                            }}
                          >
                            {customSchemasOnly.map((sc) => (
                              <option key={sc.id} value={sc.id}>
                                {sc.name}
                              </option>
                            ))}
                          </select>
                        </div>
                        <div style={{ display: "flex", gap: "6px", flexWrap: "wrap" }}>
                          <button
                            className="mb-st-btn mb-st-btn-pick"
                            disabled={isSaving}
                            onClick={() => void handleSaveStructAsTemplate(selectedStruct)}
                          >
                            {"\u{1F4E6}"} 템플릿 저장
                          </button>
                          <button
                            className="mb-st-btn"
                            style={{ borderColor: "rgba(251,191,36,.4)", color: "#fde68a" }}
                            disabled={isSaving}
                            onClick={() =>
                              void handleDeleteExtensionObject(selectedStruct.id, "unlink_only")
                            }
                          >
                            {"\u{1F513}"} 연결 해제
                          </button>
                        </div>
                      </div>

                      {/* 커스텀 구조체 옵션 */}
                      <div style={{ display: "flex", gap: "12px", flexWrap: "wrap" }}>
                        <label
                          style={{
                            display: "inline-flex",
                            alignItems: "center",
                            gap: "7px",
                            padding: "7px 11px",
                            borderRadius: "8px",
                            cursor: "pointer",
                            fontSize: "12.5px",
                            background: selectedStruct.syncMovement
                              ? "rgba(52,211,153,.1)"
                              : "rgba(255,255,255,.03)",
                            border: selectedStruct.syncMovement
                              ? "1px solid rgba(52,211,153,.35)"
                              : "1px solid rgba(255,255,255,.08)"
                          }}
                        >
                          <input
                            type="checkbox"
                            checked={!!selectedStruct.syncMovement}
                            onChange={(e) =>
                              updateStructDraft(selectedStruct.id, (s) => ({
                                ...s,
                                syncMovement: e.target.checked,
                                updatedAt: Date.now()
                              }))
                            }
                          />
                          <span>{"\u{1F517}"} 연동 이동</span>
                        </label>

                        <label
                          style={{
                            display: "inline-flex",
                            alignItems: "center",
                            gap: "7px",
                            padding: "7px 11px",
                            borderRadius: "8px",
                            cursor: "pointer",
                            fontSize: "12.5px",
                            background: customEffectiveAutoDelete
                              ? "rgba(56,189,248,.1)"
                              : "rgba(255,255,255,.03)",
                            border: customEffectiveAutoDelete
                              ? "1px solid rgba(56,189,248,.3)"
                              : "1px solid rgba(255,255,255,.08)"
                          }}
                        >
                          <input
                            type="checkbox"
                            checked={customEffectiveAutoDelete}
                            onChange={(e) =>
                              updateStructDraft(selectedStruct.id, (s) => ({
                                ...s,
                                autoDeleteWhenEmpty: e.target.checked,
                                updatedAt: Date.now()
                              }))
                            }
                          />
                          <span>소속 토큰 모두 삭제 시 자동 정리</span>
                        </label>
                      </div>

                      {/* 구조체 태그 관리 (직접 소속 파츠 단방향 자동 동기화) */}
                      <div className="mb-st-card" style={{ padding: "10px 12px" }}>
                        <div
                          style={{
                            display: "flex",
                            alignItems: "center",
                            justifyContent: "space-between",
                            gap: "8px",
                            flexWrap: "wrap"
                          }}
                        >
                          <span style={{ fontSize: "13px", fontWeight: 700, color: "#93c5fd" }}>
                            {"\u{1F3F7}\u{FE0F}"} 구조체 태그 (소속 파츠 자동 동기화)
                          </span>
                          <span style={{ fontSize: "11px", color: "#94a3b8" }}>
                            추가·제거 시 직접 소속된 파츠(@tags/memo/text)에 즉시 반영됩니다.
                          </span>
                        </div>

                        <div style={{ display: "flex", flexWrap: "wrap", gap: "5px", alignItems: "center" }}>
                          {(selectedStruct.tags || []).length === 0 ? (
                            <span style={{ fontSize: "11.5px", color: "#64748b" }}>
                              부여된 구조체 태그가 없습니다.
                            </span>
                          ) : (
                            (selectedStruct.tags || []).map((tg) => (
                              <span
                                key={tg}
                                className="mb-st-badge"
                                style={{
                                  background: "rgba(56,189,248,.18)",
                                  border: "1px solid rgba(56,189,248,.45)",
                                  color: "#bae6fd",
                                  gap: "5px"
                                }}
                              >
                                <span>{tg}</span>
                                <button
                                  type="button"
                                  onClick={() => void handleRemoveStructTag(selectedStruct.id, tg)}
                                  title={`구조체와 소속 파츠에서 '${tg}' 제거`}
                                  style={{
                                    background: "none",
                                    border: "none",
                                    color: "#fca5a5",
                                    cursor: "pointer",
                                    padding: "0 2px",
                                    fontSize: "12px",
                                    lineHeight: 1
                                  }}
                                >
                                  ×
                                </button>
                              </span>
                            ))
                          )}
                        </div>

                        <div style={{ display: "flex", gap: "6px", alignItems: "center" }}>
                          <input
                            className="mb-st-input"
                            style={{ flex: 1, fontSize: "12px", padding: "5px 8px" }}
                            value={structTagInput}
                            onChange={(e) => setStructTagInput(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === "Enter" && structTagInput.trim()) {
                                e.preventDefault()
                                void handleAddStructTags(selectedStruct.id, structTagInput)
                              }
                            }}
                            placeholder="#태그 추가 후 Enter (예: #아군, #보스)"
                          />
                          <button
                            className="mb-st-btn mb-st-btn-primary"
                            style={{ padding: "5px 10px", fontSize: "12px" }}
                            disabled={isSaving || !structTagInput.trim()}
                            onClick={() => void handleAddStructTags(selectedStruct.id, structTagInput)}
                          >
                            + 동기화 추가
                          </button>
                        </div>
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
                          const targetType = field.targetType || "token"
                          const refs = normalizePartRefs(selectedStruct.parts?.[field.key])
                          const resolvedPart = resolved?.parts?.[field.key]

                          // 구조체 참조 필드인 경우: 자기 자신 및 상위 참조(조상) 구조체를 드롭다운에서 제외
                          const eligibleTargetStructs =
                            targetType === "struct"
                              ? storeData.structs.filter((st) => {
                                if (forbiddenForSelectedStruct.has(st.id)) return false
                                if (field.targetSchemaId && st.schemaId !== field.targetSchemaId) {
                                  return false
                                }
                                return true
                              })
                              : []

                          return (
                            <div key={field.key} className="mb-st-card">
                              <div
                                style={{
                                  display: "flex",
                                  alignItems: "center",
                                  justifyContent: "space-between",
                                  gap: "8px"
                                }}
                              >
                                <div
                                  style={{
                                    display: "flex",
                                    alignItems: "center",
                                    gap: "6px",
                                    flexWrap: "wrap"
                                  }}
                                >
                                  <span style={{ fontWeight: 700, fontSize: "13.5px" }}>
                                    {field.label}
                                  </span>
                                  {targetType === "struct" ? (
                                    <span className="mb-st-badge" style={{ color: "#c084fc" }}>
                                      구조체 참조
                                    </span>
                                  ) : (
                                    field.isContainer && (
                                      <>
                                        <span className="mb-st-badge" style={{ color: "#86efac" }}>
                                          컨테이너
                                        </span>
                                        {field.containerTargetType === "struct" && (
                                          <span className="mb-st-badge" style={{ color: "#c084fc" }}>
                                            역추적:{" "}
                                            {field.containerTargetSchemaId
                                              ? storeData.schemas.find(
                                                (s) => s.id === field.containerTargetSchemaId
                                              )?.name || "지정 스키마"
                                              : "전체 스키마"}
                                          </span>
                                        )}
                                      </>
                                    )
                                  )}
                                  {field.multiple && (
                                    <span className="mb-st-badge" style={{ color: "#38bdf8" }}>
                                      다중 파츠 ({refs.length}개)
                                    </span>
                                  )}
                                </div>

                                {targetType === "token" && (
                                  <div style={{ display: "flex", gap: "6px" }}>
                                    <button
                                      className="mb-st-btn mb-st-btn-pick"
                                      onClick={() =>
                                        setPickerTarget({
                                          label: `[${selectedStruct.name}]의 "${field.label}"`,
                                          onPick: (picked) => {
                                            const existingOwner = findTokenOwnerInList(
                                              storeData.structs,
                                              storeData.schemas,
                                              picked.id
                                            )
                                            if (
                                              existingOwner &&
                                              existingOwner.struct.id !== selectedStruct.id
                                            ) {
                                              const ok = confirm(
                                                `'${tokenDisplayName(picked)}' 토큰은 이미 구조체 '${existingOwner.struct.name}'의 '${existingOwner.field.label}'에 소속되어 있습니다.\n\n기존 구조체에서 연결을 해제하고 '${selectedStruct.name}'의 '${field.label}'(으)로 소유권을 이전하시겠습니까?`
                                              )
                                              if (!ok) {
                                                showToast("소유권 이전이 취소되었습니다.")
                                                return
                                              }
                                            }

                                            setStoreData((prev) => {
                                              // 1:1 소유권 보장: 기존 소유 구조체 및 동일 구조체 내 다른 필드에서 먼저 제거
                                              const stripped = stripTokenIdsFromStructs(
                                                prev.structs,
                                                prev.schemas,
                                                new Set([picked.id])
                                              )
                                              const next: BoardStructStoreData = {
                                                ...prev,
                                                structs: stripped.map((s) => {
                                                  if (s.id !== selectedStruct.id) return s
                                                  const cur = normalizePartRefs(s.parts?.[field.key])
                                                  const nextVal = field.multiple
                                                    ? cur.some((r) => r.tokenId === picked.id)
                                                      ? cur
                                                      : [...cur, toPartRef(picked)]
                                                    : toPartRef(picked)
                                                  return {
                                                    ...s,
                                                    parts: { ...s.parts, [field.key]: nextVal },
                                                    updatedAt: Date.now()
                                                  }
                                                })
                                              }
                                              void syncResolvedDraft(next)
                                              return next
                                            })
                                            showToast(
                                              existingOwner &&
                                                existingOwner.struct.id !== selectedStruct.id
                                                ? `\u{1F504} '${existingOwner.struct.name}' → '${selectedStruct.name}' (${field.label})로 소유권 이전됨`
                                                : `\u{1F3AF} '${selectedStruct.name}' → ${field.label}에 '${tokenDisplayName(picked)}' 지정됨`
                                            )
                                          }
                                        })
                                      }
                                    >
                                      {"\u{1F3AF}"} {field.multiple ? "보드에서 추가" : "보드에서 선택"}
                                    </button>
                                    {refs.length > 0 && (
                                      <button
                                        className="mb-st-btn"
                                        onClick={() =>
                                          updateStructDraft(
                                            selectedStruct.id,
                                            (s) => ({
                                              ...s,
                                              parts: {
                                                ...s.parts,
                                                [field.key]: field.multiple ? [] : null
                                              },
                                              updatedAt: Date.now()
                                            }),
                                            true
                                          )
                                        }
                                      >
                                        {field.multiple ? "전체 해제" : "해제"}
                                      </button>
                                    )}
                                  </div>
                                )}
                              </div>

                              {/* 구조체 참조 필드 렌더링 */}
                              {targetType === "struct" ? (
                                field.multiple ? (
                                  <div style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
                                    <select
                                      className="mb-st-select"
                                      value=""
                                      onChange={(e) => {
                                        const pickedId = e.target.value
                                        if (!pickedId) return
                                        const targetSt = storeData.structs.find(
                                          (s) => s.id === pickedId
                                        )
                                        if (!targetSt) return
                                        updateStructDraft(selectedStruct.id, (s) => {
                                          const cur = normalizePartRefs(s.parts?.[field.key])
                                          if (cur.some((r) => r.structId === pickedId)) return s
                                          return {
                                            ...s,
                                            parts: {
                                              ...s.parts,
                                              [field.key]: [...cur, toStructPartRef(targetSt)]
                                            },
                                            updatedAt: Date.now()
                                          }
                                        })
                                      }}
                                    >
                                      <option value="">
                                        + 참조할 구조체 추가 (자기 자신 및 상위 참조 제외)...
                                      </option>
                                      {eligibleTargetStructs
                                        .filter((st) => !refs.some((r) => r.structId === st.id))
                                        .map((st) => {
                                          const tSc = storeData.schemas.find(
                                            (s) => s.id === st.schemaId
                                          )
                                          return (
                                            <option key={st.id} value={st.id}>
                                              [{tSc?.name || "스키마"}] {st.name}
                                            </option>
                                          )
                                        })}
                                    </select>

                                    {refs.length === 0 ? (
                                      <div style={{ fontSize: "12px", color: "#64748b" }}>
                                        연결된 구조체가 없습니다.
                                      </div>
                                    ) : (
                                      <div style={{ display: "flex", flexWrap: "wrap", gap: "6px" }}>
                                        {refs.map((r) => {
                                          const targetSt = storeData.structs.find(
                                            (s) => s.id === r.structId
                                          )
                                          const tSc = storeData.schemas.find(
                                            (s) => s.id === targetSt?.schemaId
                                          )
                                          return (
                                            <div
                                              key={r.structId}
                                              style={{
                                                display: "inline-flex",
                                                alignItems: "center",
                                                gap: "8px",
                                                padding: "5px 10px",
                                                borderRadius: "7px",
                                                background: "rgba(192,132,252,.14)",
                                                border: "1px solid rgba(192,132,252,.38)",
                                                fontSize: "12.5px"
                                              }}
                                            >
                                              <span
                                                style={{ cursor: "pointer", fontWeight: 600 }}
                                                title="클릭하여 해당 구조체로 이동"
                                                onClick={() =>
                                                  targetSt && setSelectedStructId(targetSt.id)
                                                }
                                              >
                                                {"\u{1F9E9}"} {targetSt?.name || r.lastLabel || "삭제된 구조체"}
                                                {tSc && (
                                                  <span
                                                    style={{
                                                      color: "#c4b5fd",
                                                      fontSize: "11px",
                                                      marginLeft: "5px"
                                                    }}
                                                  >
                                                    ({tSc.name})
                                                  </span>
                                                )}
                                              </span>
                                              <button
                                                style={{
                                                  background: "none",
                                                  border: "none",
                                                  color: "#fca5a5",
                                                  cursor: "pointer",
                                                  fontSize: "13px",
                                                  padding: 0
                                                }}
                                                onClick={() =>
                                                  updateStructDraft(selectedStruct.id, (s) => ({
                                                    ...s,
                                                    parts: {
                                                      ...s.parts,
                                                      [field.key]: normalizePartRefs(
                                                        s.parts?.[field.key]
                                                      ).filter((x) => x.structId !== r.structId)
                                                    },
                                                    updatedAt: Date.now()
                                                  }))
                                                }
                                              >
                                                ×
                                              </button>
                                            </div>
                                          )
                                        })}
                                      </div>
                                    )}
                                  </div>
                                ) : (
                                  <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                                    <select
                                      className="mb-st-select"
                                      style={{ flex: 1 }}
                                      value={refs[0]?.structId || ""}
                                      onChange={(e) => {
                                        const pickedId = e.target.value
                                        const targetSt = storeData.structs.find(
                                          (s) => s.id === pickedId
                                        )
                                        updateStructDraft(selectedStruct.id, (s) => ({
                                          ...s,
                                          parts: {
                                            ...s.parts,
                                            [field.key]: targetSt ? toStructPartRef(targetSt) : null
                                          },
                                          updatedAt: Date.now()
                                        }))
                                      }}
                                    >
                                      <option value="">
                                        -- 참조할 구조체 선택 (자기 자신 및 상위 참조 제외) --
                                      </option>
                                      {eligibleTargetStructs.map((st) => {
                                        const tSc = storeData.schemas.find((s) => s.id === st.schemaId)
                                        return (
                                          <option key={st.id} value={st.id}>
                                            [{tSc?.name || "스키마"}] {st.name}
                                          </option>
                                        )
                                      })}
                                    </select>
                                    {refs[0]?.structId && (
                                      <button
                                        className="mb-st-btn"
                                        onClick={() => setSelectedStructId(refs[0].structId!)}
                                      >
                                        이동 →
                                      </button>
                                    )}
                                  </div>
                                )
                              ) : /* 보드 토큰 필드 바인딩 상태 표시 (단일 & 다중 통합) */
                                refs.length === 0 ||
                                  (resolvedPart && resolvedPart.items.length === 0) ? (
                                  <div style={{ fontSize: "12.5px", color: "#64748b" }}>
                                    미지정 — 우측{" "}
                                    <b>{field.multiple ? "보드에서 추가" : "보드에서 선택"}</b> 버튼을 눌러
                                    토큰을 지정하세요.
                                  </div>
                                ) : (
                                  <div style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
                                    {(resolvedPart?.items || []).map((item, itemIdx) => {
                                      const ref = item.ref
                                      const liveToken = item.token
                                      const isOffscene = item.status === "offscene" || !liveToken

                                      return (
                                        <div
                                          key={ref.tokenId || itemIdx}
                                          style={{
                                            display: "flex",
                                            flexDirection: "column",
                                            gap: "6px",
                                            padding: field.multiple ? "8px 10px" : "0",
                                            borderRadius: field.multiple ? "7px" : "0",
                                            background: field.multiple
                                              ? "rgba(15,23,42,.4)"
                                              : "transparent",
                                            border: field.multiple
                                              ? "1px solid rgba(255,255,255,.06)"
                                              : "none"
                                          }}
                                        >
                                          <div
                                            style={{
                                              display: "flex",
                                              alignItems: "center",
                                              justifyContent: "space-between",
                                              gap: "10px"
                                            }}
                                          >
                                            {isOffscene ? (
                                              <div
                                                style={{
                                                  display: "flex",
                                                  alignItems: "center",
                                                  gap: "10px"
                                                }}
                                              >
                                                {ref.lastImageUrl && (
                                                  <img
                                                    className="mb-st-thumb"
                                                    src={ref.lastImageUrl}
                                                    alt=""
                                                    style={{ opacity: 0.5 }}
                                                  />
                                                )}
                                                <div
                                                  style={{
                                                    display: "flex",
                                                    flexDirection: "column",
                                                    gap: "3px"
                                                  }}
                                                >
                                                  <div
                                                    style={{
                                                      display: "flex",
                                                      alignItems: "center",
                                                      gap: "6px"
                                                    }}
                                                  >
                                                    <span className="mb-st-badge mb-st-badge-warn">
                                                      {"\u{26A0}"} 현재 장면에 없음
                                                    </span>
                                                    {ref.tokenType && (
                                                      <span
                                                        className="mb-st-badge"
                                                        style={{
                                                          color: TOKEN_TYPE_COLORS[ref.tokenType]
                                                        }}
                                                      >
                                                        {TOKEN_TYPE_LABELS[ref.tokenType]}
                                                      </span>
                                                    )}
                                                    <span style={{ fontSize: "13px", color: "#cbd5e1" }}>
                                                      {ref.lastLabel || ref.tokenId}
                                                    </span>
                                                  </div>
                                                  <div style={{ fontSize: "11px", color: "#94a3b8" }}>
                                                    장면 전환으로 숨겨진 마커 패널이거나 삭제된
                                                    토큰입니다. (ID: {ref.tokenId?.slice(0, 12)})
                                                  </div>
                                                </div>
                                              </div>
                                            ) : (
                                              <div
                                                style={{
                                                  display: "flex",
                                                  alignItems: "center",
                                                  gap: "10px"
                                                }}
                                              >
                                                {liveToken.imageUrl && (
                                                  <img
                                                    className="mb-st-thumb"
                                                    src={liveToken.imageUrl}
                                                    alt=""
                                                  />
                                                )}
                                                <div
                                                  style={{
                                                    display: "flex",
                                                    flexDirection: "column",
                                                    gap: "2px"
                                                  }}
                                                >
                                                  <div
                                                    style={{
                                                      display: "flex",
                                                      alignItems: "center",
                                                      gap: "6px"
                                                    }}
                                                  >
                                                    <span
                                                      className="mb-st-badge"
                                                      style={{
                                                        color: TOKEN_TYPE_COLORS[liveToken.type]
                                                      }}
                                                    >
                                                      {TOKEN_TYPE_LABELS[liveToken.type]}
                                                    </span>
                                                    <span style={{ fontSize: "13px", fontWeight: 600 }}>
                                                      {tokenDisplayName(liveToken)}
                                                    </span>
                                                  </div>
                                                  <span style={{ fontSize: "11px", color: "#94a3b8" }}>
                                                    위치 ({Math.round(liveToken.x)},{" "}
                                                    {Math.round(liveToken.y)}) · 크기 {liveToken.width}×
                                                    {liveToken.height}
                                                  </span>
                                                </div>
                                              </div>
                                            )}

                                            {field.multiple && (
                                              <button
                                                className="mb-st-btn"
                                                style={{ padding: "4px 8px", fontSize: "11px" }}
                                                onClick={() =>
                                                  updateStructDraft(
                                                    selectedStruct.id,
                                                    (s) => ({
                                                      ...s,
                                                      parts: {
                                                        ...s.parts,
                                                        [field.key]: normalizePartRefs(
                                                          s.parts?.[field.key]
                                                        ).filter((x) => x.tokenId !== ref.tokenId)
                                                      },
                                                      updatedAt: Date.now()
                                                    }),
                                                    true
                                                  )
                                                }
                                              >
                                                제거
                                              </button>
                                            )}
                                          </div>

                                          {/* 컨테이너인 경우 자동 정렬/오버라이드 및 현재 위에 놓인 자식 요소 표시 */}
                                          {field.isContainer && !isOffscene && (
                                            <div
                                              style={{
                                                padding: "7px 10px",
                                                borderRadius: "6px",
                                                background: "rgba(15,23,42,.55)",
                                                fontSize: "11.5px",
                                                color: "#cbd5e1",
                                                display: "flex",
                                                flexDirection: "column",
                                                gap: "6px"
                                              }}
                                            >
                                              {(() => {
                                                const overrideKey = `${selectedStruct.id}:${field.key}`
                                                const instanceOverride =
                                                  selectedStruct.containerLayoutOverrides?.[field.key]
                                                const hasOverride = hasAnyLayoutConfig(instanceOverride)
                                                const isOverrideOpen =
                                                  !!expandedStructLayoutKeys[overrideKey]
                                                const busyKey = `${selectedStruct.id}:${field.key}:${itemIdx}`
                                                const isArranging = arrangingKey === busyKey
                                                const effectiveLayout: ContainerLayoutConfig = {
                                                  ...(field.containerLayout || {}),
                                                  ...(instanceOverride || {})
                                                }
                                                return (
                                                  <>
                                                    <div
                                                      style={{
                                                        display: "flex",
                                                        alignItems: "center",
                                                        justifyContent: "space-between",
                                                        gap: "8px",
                                                        flexWrap: "wrap",
                                                        paddingBottom: "5px",
                                                        borderBottom: "1px solid rgba(255,255,255,.06)"
                                                      }}
                                                    >
                                                      <span style={{ fontSize: "11px", color: "#94a3b8" }}>
                                                        {"\u{1F4D0}"} 레이아웃:{" "}
                                                        <span style={{ color: "#cbd5e1" }}>
                                                          {formatContainerLayoutSummary(effectiveLayout)}
                                                        </span>
                                                        {hasOverride && (
                                                          <span
                                                            className="mb-st-badge"
                                                            style={{
                                                              marginLeft: "6px",
                                                              fontSize: "10px",
                                                              color: "#fcd34d",
                                                              background: "rgba(245,158,11,.15)",
                                                              border: "1px solid rgba(245,158,11,.35)"
                                                            }}
                                                          >
                                                            오버라이드 적용
                                                          </span>
                                                        )}
                                                      </span>
                                                      <div style={{ display: "flex", gap: "5px" }}>
                                                        <button
                                                          type="button"
                                                          className="mb-st-btn mb-st-btn-pick"
                                                          style={{ padding: "3px 8px", fontSize: "11px" }}
                                                          disabled={isArranging}
                                                          onClick={() =>
                                                            void handleArrangeContainer(
                                                              selectedStruct,
                                                              field,
                                                              itemIdx
                                                            )
                                                          }
                                                          title="컨테이너 내부 자식 토큰들을 여백·간격·90° 회전에 맞춰 자동 정렬합니다."
                                                        >
                                                          {isArranging ? "정렬 중..." : "\u{2728} 자동 정렬"}
                                                        </button>
                                                        <button
                                                          type="button"
                                                          className="mb-st-btn"
                                                          style={{
                                                            padding: "3px 8px",
                                                            fontSize: "11px",
                                                            borderColor: hasOverride
                                                              ? "rgba(245,158,11,.45)"
                                                              : undefined
                                                          }}
                                                          onClick={() =>
                                                            setExpandedStructLayoutKeys((prev) => ({
                                                              ...prev,
                                                              [overrideKey]: !prev[overrideKey]
                                                            }))
                                                          }
                                                        >
                                                          {"\u{2699}"} 레이아웃 {isOverrideOpen ? "접기" : "오버라이드"}
                                                        </button>
                                                      </div>
                                                    </div>

                                                    {isOverrideOpen && (
                                                      <ContainerLayoutEditor
                                                        value={instanceOverride}
                                                        fallback={field.containerLayout}
                                                        onChange={(nextCfg) =>
                                                          updateStructDraft(selectedStruct.id, (s) => {
                                                            const nextOverrides = {
                                                              ...(s.containerLayoutOverrides || {})
                                                            }
                                                            if (nextCfg) {
                                                              nextOverrides[field.key] = nextCfg
                                                            } else {
                                                              delete nextOverrides[field.key]
                                                            }
                                                            return {
                                                              ...s,
                                                              containerLayoutOverrides:
                                                                Object.keys(nextOverrides).length > 0
                                                                  ? nextOverrides
                                                                  : undefined,
                                                              updatedAt: Date.now()
                                                            }
                                                          })
                                                        }
                                                        onReset={() =>
                                                          updateStructDraft(selectedStruct.id, (s) => {
                                                            const nextOverrides = {
                                                              ...(s.containerLayoutOverrides || {})
                                                            }
                                                            delete nextOverrides[field.key]
                                                            return {
                                                              ...s,
                                                              containerLayoutOverrides:
                                                                Object.keys(nextOverrides).length > 0
                                                                  ? nextOverrides
                                                                  : undefined,
                                                              updatedAt: Date.now()
                                                            }
                                                          })
                                                        }
                                                      />
                                                    )}
                                                  </>
                                                )
                                              })()}
                                              {field.containerTargetType === "struct" ? (
                                                <>
                                                  <div
                                                    style={{
                                                      display: "flex",
                                                      flexWrap: "wrap",
                                                      gap: "6px",
                                                      alignItems: "center"
                                                    }}
                                                  >
                                                    <span style={{ color: "#c4b5fd", fontWeight: 600 }}>
                                                      역추적된 구조체 ({item.childStructs.length}개):
                                                    </span>
                                                    {item.childStructs.length === 0 ? (
                                                      <span style={{ color: "#64748b" }}>없음</span>
                                                    ) : (
                                                      item.childStructs.map((hit) => (
                                                        <button
                                                          key={hit.struct.id}
                                                          type="button"
                                                          onClick={() =>
                                                            setSelectedStructId(hit.struct.id)
                                                          }
                                                          title="클릭하여 해당 구조체로 이동"
                                                          style={{
                                                            display: "inline-flex",
                                                            alignItems: "center",
                                                            gap: "5px",
                                                            padding: "3px 9px",
                                                            borderRadius: "999px",
                                                            background: "rgba(192,132,252,.18)",
                                                            border: "1px solid rgba(192,132,252,.45)",
                                                            color: "#e9d5ff",
                                                            fontSize: "11.5px",
                                                            fontWeight: 600,
                                                            cursor: "pointer"
                                                          }}
                                                        >
                                                          <span>{"\u{1F9E9}"} {hit.struct.name}</span>
                                                          {hit.schema && (
                                                            <span
                                                              style={{
                                                                color: "#c4b5fd",
                                                                fontSize: "10.5px",
                                                                fontWeight: 500
                                                              }}
                                                            >
                                                              ({hit.schema.name})
                                                            </span>
                                                          )}
                                                          <span
                                                            style={{
                                                              color: "#94a3b8",
                                                              fontSize: "10.5px",
                                                              fontWeight: 400
                                                            }}
                                                          >
                                                            ·{" "}
                                                            {hit.matchedTokens
                                                              .map((mt) => tokenDisplayName(mt))
                                                              .join(", ")}
                                                          </span>
                                                        </button>
                                                      ))
                                                    )}
                                                  </div>
                                                  {(() => {
                                                    const matchedTokenIds = new Set<string>()
                                                    for (const hit of item.childStructs) {
                                                      for (const mt of hit.matchedTokens) {
                                                        matchedTokenIds.add(mt.id)
                                                      }
                                                    }
                                                    const unmatchedCount = item.children.filter(
                                                      (ch) => !matchedTokenIds.has(ch.id)
                                                    ).length
                                                    if (unmatchedCount === 0) return null
                                                    return (
                                                      <div style={{ fontSize: "10.5px", color: "#64748b" }}>
                                                        (구조체 미소속 또는 스키마 필터 제외 토큰{" "}
                                                        {unmatchedCount}개 감지됨)
                                                      </div>
                                                    )
                                                  })()}
                                                </>
                                              ) : (
                                                <div
                                                  style={{
                                                    display: "flex",
                                                    flexWrap: "wrap",
                                                    gap: "6px",
                                                    alignItems: "center"
                                                  }}
                                                >
                                                  <span style={{ color: "#94a3b8" }}>
                                                    위에 놓인 토큰 ({item.children.length}개):
                                                  </span>
                                                  {item.children.length === 0 ? (
                                                    <span style={{ color: "#64748b" }}>없음</span>
                                                  ) : (
                                                    item.children.map((ch) => {
                                                      const owner = tokenOwnerMap.get(ch.id)
                                                      return (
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
                                                          {owner && (
                                                            <span
                                                              onClick={() =>
                                                                setSelectedStructId(owner.struct.id)
                                                              }
                                                              title={`소속 구조체 '${owner.struct.name}'로 이동`}
                                                              style={{
                                                                color: "#c4b5fd",
                                                                fontSize: "10.5px",
                                                                cursor: "pointer",
                                                                marginLeft: "2px"
                                                              }}
                                                            >
                                                              ({"\u{1F9E9}"} {owner.struct.name})
                                                            </span>
                                                          )}
                                                        </span>
                                                      )
                                                    })
                                                  )}
                                                </div>
                                              )}
                                            </div>
                                          )}
                                        </div>
                                      )
                                    })}
                                  </div>
                                )}
                            </div>
                          )
                        })
                      })()}
                    </>
                  )
                })()}
              </div>
            </div>
          ) : viewMode === "manager" && activeTab === "schemas" ? (
            /* ── 탭 2: 커스텀 스키마 정의 (내장 고정 스키마는 목록 및 저장에서 제외) ── */
            <div className="mb-st-body">
              <div className="mb-st-sidebar">
                <button className="mb-st-btn mb-st-btn-primary" onClick={handleCreateSchema}>
                  + 새 커스텀 스키마
                </button>
                {customSchemasOnly.length === 0 ? (
                  <div style={{ fontSize: "12px", color: "#94a3b8", padding: "8px 4px", lineHeight: 1.5 }}>
                    등록된 커스텀 스키마가 없습니다.
                  </div>
                ) : (
                  customSchemasOnly.map((sc) => {
                    const usedCount = storeData.structs.filter((s) => s.schemaId === sc.id).length
                    return (
                      <button
                        key={sc.id}
                        className={`mb-st-list-item ${sc.id === selectedSchema?.id ? "active" : ""}`}
                        onClick={() => setSelectedSchemaId(sc.id)}
                      >
                        <div style={{ display: "flex", alignItems: "center", gap: "6px" }}>
                          <span
                            style={{
                              fontWeight: 700,
                              fontSize: "13.5px",
                              overflow: "hidden",
                              textOverflow: "ellipsis",
                              whiteSpace: "nowrap"
                            }}
                          >
                            {sc.name}
                          </span>
                        </div>
                        <div style={{ fontSize: "11px", color: "#94a3b8" }}>
                          필드 {sc.fields.length}개 · 사용 {usedCount}개
                        </div>
                      </button>
                    )
                  })
                )}
              </div>

              <div className="mb-st-main">
                {!selectedSchema ? (
                  <div style={{ color: "#64748b", fontSize: "13px", margin: "auto" }}>
                    왼쪽에서 [+ 새 커스텀 스키마]를 눌러 추가해주세요.
                  </div>
                ) : (() => {
                  const schemaLocked = false
                  return (
                    <>
                      <div
                        style={{
                          display: "grid",
                          gridTemplateColumns: "1fr auto",
                          gap: "10px",
                          alignItems: "end"
                        }}
                      >
                        <div>
                          <label
                            style={{
                              display: "block",
                              fontSize: "12px",
                              color: "#94a3b8",
                              marginBottom: "5px"
                            }}
                          >
                            스키마 이름
                          </label>
                          <input
                            className="mb-st-input"
                            style={{ width: "100%" }}
                            disabled={schemaLocked}
                            value={selectedSchema.name}
                            onChange={(e) =>
                              updateSchemaDraft(selectedSchema.id, (sc) => ({
                                ...sc,
                                name: e.target.value
                              }))
                            }
                          />
                        </div>
                        {!schemaLocked && (
                          <button
                            className="mb-st-btn mb-st-btn-danger"
                            onClick={() => handleDeleteSchema(selectedSchema.id)}
                          >
                            스키마 삭제
                          </button>
                        )}
                      </div>

                      <div>
                        <label
                          style={{
                            display: "block",
                            fontSize: "12px",
                            color: "#94a3b8",
                            marginBottom: "5px"
                          }}
                        >
                          설명 (선택)
                        </label>
                        <input
                          className="mb-st-input"
                          style={{ width: "100%" }}
                          disabled={schemaLocked}
                          value={selectedSchema.description || ""}
                          onChange={(e) =>
                            updateSchemaDraft(selectedSchema.id, (sc) => ({
                              ...sc,
                              description: e.target.value
                            }))
                          }
                          placeholder="예: 어떠한 토큰이든 자유롭게 묶어 함께 이동하는 그룹"
                        />
                      </div>

                      <label
                        style={{
                          display: "flex",
                          alignItems: "center",
                          gap: "8px",
                          padding: "8px 11px",
                          borderRadius: "8px",
                          cursor: schemaLocked ? "not-allowed" : "pointer",
                          opacity: schemaLocked ? 0.72 : 1,
                          background: selectedSchema.defaultSyncMovement
                            ? "rgba(52,211,153,.09)"
                            : "rgba(255,255,255,.03)",
                          border: selectedSchema.defaultSyncMovement
                            ? "1px solid rgba(52,211,153,.35)"
                            : "1px solid rgba(255,255,255,.08)",
                          fontSize: "12.5px",
                          color: "#e5e7eb"
                        }}
                      >
                        <input
                          type="checkbox"
                          disabled={schemaLocked}
                          checked={!!selectedSchema.defaultSyncMovement}
                          onChange={(e) =>
                            updateSchemaDraft(selectedSchema.id, (sc) => ({
                              ...sc,
                              defaultSyncMovement: e.target.checked
                            }))
                          }
                        />
                        <span>
                          <b>{"\u{1F517}"} 이 스키마로 생성 시 단체 이동 기본 활성화</b>{" "}
                          <span style={{ color: "#94a3b8", fontSize: "11.5px" }}>
                            (개별 구조체에서 언제든 켜거나 끌 수 있습니다)
                          </span>
                        </span>
                      </label>

                      <label
                        style={{
                          display: "flex",
                          alignItems: "center",
                          gap: "8px",
                          padding: "8px 11px",
                          borderRadius: "8px",
                          cursor: schemaLocked ? "not-allowed" : "pointer",
                          opacity: schemaLocked ? 0.72 : 1,
                          background: selectedSchema.autoDeleteWhenEmpty
                            ? "rgba(56,189,248,.09)"
                            : "rgba(255,255,255,.03)",
                          border: selectedSchema.autoDeleteWhenEmpty
                            ? "1px solid rgba(56,189,248,.35)"
                            : "1px solid rgba(255,255,255,.08)",
                          fontSize: "12.5px",
                          color: "#e5e7eb"
                        }}
                      >
                        <input
                          type="checkbox"
                          disabled={schemaLocked}
                          checked={!!selectedSchema.autoDeleteWhenEmpty}
                          onChange={(e) =>
                            updateSchemaDraft(selectedSchema.id, (sc) => ({
                              ...sc,
                              autoDeleteWhenEmpty: e.target.checked
                            }))
                          }
                        />
                        <span>
                          <b>{"\u{1F9F9}"} 소속 파츠가 모두 보드에서 삭제되면 구조체도 자동 삭제</b>{" "}
                          <span style={{ color: "#94a3b8", fontSize: "11.5px" }}>
                            (빈 유령 구조체가 남지 않도록 자동 정리 · 개별 오브젝트에서 변경 가능)
                          </span>
                        </span>
                      </label>

                      <div
                        style={{
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "space-between",
                          marginTop: "4px"
                        }}
                      >
                        <span style={{ fontSize: "13px", fontWeight: 700, color: "#cbd5e1" }}>
                          {schemaLocked
                            ? "구성 필드 (파츠) — 기본 그룹 스키마는 읽기 전용입니다"
                            : "구성 필드 (파츠) 정의 — 편집 시 해당 스키마의 모든 구조체에 자동 반영됩니다"}
                        </span>
                        {!schemaLocked && (
                          <button
                            className="mb-st-btn"
                            onClick={() =>
                              updateSchemaDraft(selectedSchema.id, (sc) => ({
                                ...sc,
                                fields: [
                                  ...sc.fields,
                                  {
                                    key: genId("field"),
                                    label: `파츠 ${sc.fields.length + 1}`,
                                    targetType: "token",
                                    isContainer: false,
                                    multiple: false
                                  }
                                ]
                              }))
                            }
                          >
                            + 필드 추가
                          </button>
                        )}
                      </div>

                      {selectedSchema.fields.map((field, idx) => {
                        const targetType = field.targetType || "token"
                        const patchField = (patch: Partial<StructFieldDef>, reResolve = false) => {
                          if (schemaLocked) return
                          updateSchemaDraft(
                            selectedSchema.id,
                            (sc) => ({
                              ...sc,
                              fields: sc.fields.map((f, i) => (i === idx ? { ...f, ...patch } : f))
                            }),
                            reResolve
                          )
                        }

                        return (
                          <div key={field.key || idx} className="mb-st-card">
                            <div
                              style={{
                                display: "grid",
                                gridTemplateColumns: schemaLocked ? "1.3fr 1fr" : "1.3fr 1fr auto",
                                gap: "8px",
                                alignItems: "end"
                              }}
                            >
                              <div>
                                <label
                                  style={{
                                    display: "block",
                                    fontSize: "11px",
                                    color: "#94a3b8",
                                    marginBottom: "3px"
                                  }}
                                >
                                  필드 이름
                                </label>
                                <input
                                  className="mb-st-input"
                                  style={{ width: "100%" }}
                                  disabled={schemaLocked}
                                  value={field.label}
                                  onChange={(e) => patchField({ label: e.target.value })}
                                  placeholder="예: 버프 슬롯, 지형 패널, 소속 진영"
                                />
                              </div>

                              <div>
                                <label
                                  style={{
                                    display: "block",
                                    fontSize: "11px",
                                    color: "#94a3b8",
                                    marginBottom: "3px"
                                  }}
                                >
                                  필드 종류 (토큰 | 구조체)
                                </label>
                                <select
                                  className="mb-st-select"
                                  style={{ width: "100%" }}
                                  disabled={schemaLocked}
                                  value={targetType}
                                  onChange={(e) => {
                                    const nextType = e.target.value as "token" | "struct"
                                    patchField(
                                      {
                                        targetType: nextType,
                                        isContainer: nextType === "token" ? field.isContainer : false
                                      },
                                      true
                                    )
                                  }}
                                >
                                  <option value="token">보드 토큰</option>
                                  <option value="struct">구조체 참조</option>
                                </select>
                              </div>

                              {!schemaLocked && (
                                <button
                                  className="mb-st-btn mb-st-btn-danger"
                                  onClick={() =>
                                    updateSchemaDraft(
                                      selectedSchema.id,
                                      (sc) => ({
                                        ...sc,
                                        fields: sc.fields.filter((_, i) => i !== idx)
                                      }),
                                      true
                                    )
                                  }
                                >
                                  삭제
                                </button>
                              )}
                            </div>

                            <div
                              style={{
                                display: "flex",
                                flexWrap: "wrap",
                                alignItems: "center",
                                gap: "14px",
                                fontSize: "12px",
                                marginTop: "2px",
                                opacity: schemaLocked ? 0.72 : 1
                              }}
                            >
                              <label
                                style={{
                                  display: "flex",
                                  alignItems: "center",
                                  gap: "5px",
                                  cursor: schemaLocked ? "not-allowed" : "pointer",
                                  color: "#cbd5e1"
                                }}
                              >
                                <input
                                  type="checkbox"
                                  disabled={schemaLocked}
                                  checked={!!field.multiple}
                                  onChange={(e) => patchField({ multiple: e.target.checked }, true)}
                                />
                                <span>다중 파츠 허용 (여러 개 등록)</span>
                              </label>

                              {targetType === "token" ? (
                                <label
                                  style={{
                                    display: "flex",
                                    alignItems: "center",
                                    gap: "5px",
                                    cursor: schemaLocked ? "not-allowed" : "pointer",
                                    color: "#cbd5e1"
                                  }}
                                >
                                  <input
                                    type="checkbox"
                                    disabled={schemaLocked}
                                    checked={!!field.isContainer}
                                    onChange={(e) =>
                                      patchField(
                                        {
                                          isContainer: e.target.checked,
                                          containerTargetType: e.target.checked
                                            ? field.containerTargetType || "token"
                                            : undefined
                                        },
                                        true
                                      )
                                    }
                                  />
                                  <span>컨테이너 슬롯 (위에 올려진 요소 자동 집계)</span>
                                </label>
                              ) : (
                                <div
                                  style={{
                                    display: "flex",
                                    alignItems: "center",
                                    gap: "8px",
                                    marginLeft: "auto"
                                  }}
                                >
                                  <span style={{ color: "#94a3b8", fontSize: "11.5px" }}>
                                    허용할 구조체 스키마:
                                  </span>
                                  <select
                                    className="mb-st-select"
                                    style={{ fontSize: "12px", padding: "4px 8px" }}
                                    disabled={schemaLocked}
                                    value={field.targetSchemaId || ""}
                                    onChange={(e) =>
                                      patchField({ targetSchemaId: e.target.value || undefined }, true)
                                    }
                                  >
                                    <option value="">모든 스키마 허용</option>
                                    {storeData.schemas.map((sc) => (
                                      <option key={sc.id} value={sc.id}>
                                        {sc.name}
                                      </option>
                                    ))}
                                  </select>
                                </div>
                              )}
                            </div>

                            {/* 컨테이너 전용 옵션: 집계 대상(토큰 | 구조체 역추적), 스키마 필터, 감지 허용 보드 토큰 타입 */}
                            {targetType === "token" && field.isContainer && (
                              <div
                                style={{
                                  padding: "10px 12px",
                                  borderRadius: "7px",
                                  background: "rgba(15,23,42,.5)",
                                  border: "1px solid rgba(134,239,172,.22)",
                                  display: "flex",
                                  flexDirection: "column",
                                  gap: "8px",
                                  fontSize: "12px"
                                }}
                              >
                                <div
                                  style={{
                                    display: "flex",
                                    flexWrap: "wrap",
                                    alignItems: "center",
                                    gap: "10px"
                                  }}
                                >
                                  <span style={{ color: "#86efac", fontWeight: 700, fontSize: "11.5px" }}>
                                    컨테이너 집계 설정:
                                  </span>
                                  <select
                                    className="mb-st-select"
                                    style={{ fontSize: "12px", padding: "4px 8px" }}
                                    disabled={schemaLocked}
                                    value={field.containerTargetType || "token"}
                                    onChange={(e) =>
                                      patchField(
                                        {
                                          containerTargetType: e.target.value as "token" | "struct"
                                        },
                                        true
                                      )
                                    }
                                  >
                                    <option value="token">보드 토큰 (올려진 토큰 직접 집계)</option>
                                    <option value="struct">소속 구조체 (역추적하여 구조체로 집계)</option>
                                  </select>

                                  {field.containerTargetType === "struct" && (
                                    <div style={{ display: "flex", alignItems: "center", gap: "6px" }}>
                                      <span style={{ color: "#94a3b8", fontSize: "11.5px" }}>
                                        스키마 필터:
                                      </span>
                                      <select
                                        className="mb-st-select"
                                        style={{ fontSize: "12px", padding: "4px 8px" }}
                                        disabled={schemaLocked}
                                        value={field.containerTargetSchemaId || ""}
                                        onChange={(e) =>
                                          patchField(
                                            {
                                              containerTargetSchemaId: e.target.value || undefined
                                            },
                                            true
                                          )
                                        }
                                      >
                                        <option value="">전체 스키마</option>
                                        {storeData.schemas.map((sc) => (
                                          <option key={sc.id} value={sc.id}>
                                            {sc.name}
                                          </option>
                                        ))}
                                      </select>
                                    </div>
                                  )}
                                </div>

                                <div
                                  style={{
                                    display: "flex",
                                    alignItems: "center",
                                    gap: "8px",
                                    flexWrap: "wrap"
                                  }}
                                >
                                  <span style={{ color: "#94a3b8", fontSize: "11px" }}>
                                    내부 감지 허용 토큰 타입:
                                  </span>
                                  {ALL_TOKEN_TYPES.map((tp) => {
                                    const checked =
                                      field.allowedTypes === undefined
                                        ? true
                                        : field.allowedTypes.includes(tp)
                                    return (
                                      <label
                                        key={tp}
                                        style={{
                                          display: "inline-flex",
                                          alignItems: "center",
                                          gap: "4px",
                                          fontSize: "11.5px",
                                          cursor: schemaLocked ? "not-allowed" : "pointer",
                                          color: checked ? TOKEN_TYPE_COLORS[tp] : "#64748b"
                                        }}
                                      >
                                        <input
                                          type="checkbox"
                                          disabled={schemaLocked}
                                          checked={checked}
                                          onChange={(e) => {
                                            const base =
                                              field.allowedTypes === undefined
                                                ? [...ALL_TOKEN_TYPES]
                                                : [...field.allowedTypes]
                                            const next = e.target.checked
                                              ? Array.from(new Set([...base, tp]))
                                              : base.filter((x) => x !== tp)
                                            patchField(
                                              {
                                                allowedTypes:
                                                  next.length === ALL_TOKEN_TYPES.length
                                                    ? undefined
                                                    : next
                                              },
                                              true
                                            )
                                          }}
                                        />
                                        <span>{TOKEN_TYPE_LABELS[tp]}</span>
                                      </label>
                                    )
                                  })}
                                </div>

                                {/* 컨테이너 정밀 레이아웃 기본 규칙 (접기/펼치기) */}
                                {(() => {
                                  const layoutKey = `${selectedSchema.id}:${field.key}`
                                  const isExpanded = !!expandedSchemaLayoutKeys[layoutKey]
                                  const hasCustom = hasAnyLayoutConfig(field.containerLayout)
                                  return (
                                    <div
                                      style={{
                                        borderTop: "1px solid rgba(255,255,255,.07)",
                                        paddingTop: "7px",
                                        display: "flex",
                                        flexDirection: "column",
                                        gap: "7px"
                                      }}
                                    >
                                      <div
                                        style={{
                                          display: "flex",
                                          alignItems: "center",
                                          justifyContent: "space-between",
                                          gap: "8px"
                                        }}
                                      >
                                        <button
                                          type="button"
                                          onClick={() =>
                                            setExpandedSchemaLayoutKeys((prev) => ({
                                              ...prev,
                                              [layoutKey]: !prev[layoutKey]
                                            }))
                                          }
                                          style={{
                                            background: "none",
                                            border: "none",
                                            padding: 0,
                                            color: "#93c5fd",
                                            fontSize: "11.5px",
                                            fontWeight: 700,
                                            cursor: "pointer",
                                            display: "inline-flex",
                                            alignItems: "center",
                                            gap: "5px"
                                          }}
                                        >
                                          <span>{isExpanded ? "▾" : "▸"}</span>
                                          <span>{"\u{1F4D0}"} 정밀 레이아웃 설정 (자동 배치·회전·여백)</span>
                                        </button>
                                        <span
                                          className="mb-st-badge"
                                          style={{
                                            fontSize: "10.5px",
                                            color: hasCustom ? "#bfdbfe" : "#94a3b8",
                                            background: hasCustom
                                              ? "rgba(59,130,246,.16)"
                                              : "rgba(255,255,255,.05)"
                                          }}
                                        >
                                          {formatContainerLayoutSummary(field.containerLayout)}
                                        </span>
                                      </div>

                                      {isExpanded && (
                                        <ContainerLayoutEditor
                                          value={field.containerLayout}
                                          disabled={schemaLocked}
                                          onChange={(nextCfg) =>
                                            patchField({ containerLayout: nextCfg })
                                          }
                                          onReset={() => patchField({ containerLayout: undefined })}
                                        />
                                      )}
                                    </div>
                                  )
                                })()}
                              </div>
                            )}
                          </div>
                        )
                      })}
                    </>
                  )
                })()}
              </div>
            </div>
          ) : viewMode === "manager" && activeTab === "templates" ? (
            /* ── 탭 3: 구조체 템플릿 / 프리셋 복제 스포너 ── */
            <div className="mb-st-body">
              <div className="mb-st-sidebar">
                <div style={{ fontSize: "12px", fontWeight: 700, color: "#93c5fd", padding: "2px 4px" }}>
                  저장된 템플릿 ({templatesList.length})
                </div>
                {templatesList.length === 0 ? (
                  <div
                    style={{
                      fontSize: "12px",
                      color: "#64748b",
                      padding: "8px 4px",
                      lineHeight: 1.55
                    }}
                  >
                    저장된 템플릿이 없습니다.
                    <br />
                    <b>[구조체]</b> 탭에서 원하는 구조체를 선택한 뒤{" "}
                    <b>{"\u{1F4E6}"} 템플릿으로 저장</b> 버튼을 눌러 프리셋을 만들어 보세요.
                  </div>
                ) : (
                  templatesList.map((tpl) => {
                    const sc = storeData.schemas.find((s) => s.id === tpl.schemaId)
                    const totalTokens = tpl.parts.reduce((acc, p) => acc + p.tokens.length, 0)
                    const hasCharPart = tpl.parts.some(
                      (p) =>
                        p.spawnMode === "character_prompt" ||
                        p.tokens.some((tk) => tk.type === "roomCharacter")
                    )
                    return (
                      <button
                        key={tpl.id}
                        className={`mb-st-list-item ${tpl.id === selectedTemplateId ? "active" : ""
                          }`}
                        onClick={() => setSelectedTemplateId(tpl.id)}
                      >
                        <div style={{ fontWeight: 700, fontSize: "13px" }}>{"\u{1F4E6}"} {tpl.name}</div>
                        <div
                          style={{
                            display: "flex",
                            alignItems: "center",
                            gap: "5px",
                            flexWrap: "wrap",
                            fontSize: "11px",
                            color: "#94a3b8"
                          }}
                        >
                          <span>{sc?.name || "스키마"}</span>
                          <span>· 토큰 {totalTokens}개</span>
                          {hasCharPart && (
                            <span
                              className="mb-st-badge"
                              style={{
                                fontSize: "10px",
                                color: "#38bdf8",
                                background: "rgba(56,189,248,.14)"
                              }}
                            >
                              캐릭터 포함
                            </span>
                          )}
                        </div>
                        {tpl.tags && tpl.tags.length > 0 && (
                          <div style={{ display: "flex", flexWrap: "wrap", gap: "3px", marginTop: "2px" }}>
                            {tpl.tags.map((tg) => (
                              <span
                                key={tg}
                                className="mb-st-badge"
                                style={{ fontSize: "10px", padding: "1px 6px", color: "#bae6fd" }}
                              >
                                {tg}
                              </span>
                            ))}
                          </div>
                        )}
                      </button>
                    )
                  })
                )}
              </div>

              <div className="mb-st-main">
                {!selectedTemplate ? (
                  <div style={{ color: "#64748b", fontSize: "13px", margin: "auto", textAlign: "center", lineHeight: 1.6 }}>
                    왼쪽에서 템플릿을 선택하거나,
                    <br />
                    <b>[구조체]</b> 탭에서 <b>{"\u{1F4E6}"} 템플릿으로 저장</b>으로 새 프리셋을 만들어주세요.
                  </div>
                ) : (() => {
                  const tplSchema =
                    storeData.schemas.find((s) => s.id === selectedTemplate.schemaId) || null
                  const charPartSpecs = selectedTemplate.parts.filter(
                    (p) =>
                      p.spawnMode === "character_prompt" ||
                      p.tokens.some((tk) => tk.type === "roomCharacter")
                  )
                  return (
                    <>
                      {/* 템플릿 헤더 */}
                      <div
                        style={{
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "space-between",
                          gap: "10px",
                          flexWrap: "wrap"
                        }}
                      >
                        <div style={{ display: "flex", flexDirection: "column", gap: "4px" }}>
                          <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
                            <span style={{ fontSize: "16px", fontWeight: 700, color: "#f3f4f6" }}>
                              {"\u{1F4E6}"} {selectedTemplate.name}
                            </span>
                            <span className="mb-st-badge" style={{ color: "#93c5fd" }}>
                              스키마: {tplSchema?.name || selectedTemplate.schemaId}
                            </span>
                            {selectedTemplate.syncMovement && (
                              <span
                                className="mb-st-badge"
                                style={{
                                  color: "#34d399",
                                  background: "rgba(52,211,153,.14)",
                                  border: "1px solid rgba(52,211,153,.35)"
                                }}
                              >
                                {"\u{1F517}"} 연동 이동
                              </span>
                            )}
                          </div>
                          <div style={{ fontSize: "11px", color: "#94a3b8" }}>
                            생성 시각: {new Date(selectedTemplate.createdAt).toLocaleString()}
                            {selectedTemplate.tags && selectedTemplate.tags.length > 0 && (
                              <span style={{ marginLeft: "8px", color: "#bae6fd" }}>
                                · 태그: {selectedTemplate.tags.join(" ")}
                              </span>
                            )}
                          </div>
                        </div>

                        <button
                          className="mb-st-btn mb-st-btn-danger"
                          onClick={() => void handleDeleteTemplate(selectedTemplate)}
                        >
                          템플릿 삭제
                        </button>
                      </div>

                      {/* 보드 소환 패널 */}
                      <div
                        className="mb-st-card"
                        style={{
                          borderColor: "rgba(59,130,246,.38)",
                          background: "rgba(30,41,59,.55)"
                        }}
                      >
                        <div
                          style={{
                            display: "flex",
                            alignItems: "center",
                            justifyContent: "space-between",
                            gap: "8px"
                          }}
                        >
                          <span style={{ fontSize: "13.5px", fontWeight: 700, color: "#93c5fd" }}>
                            {"\u{1F680}"} 보드에 묶음 소환 & 자동 구조체 등록
                          </span>
                          <span style={{ fontSize: "11px", color: "#94a3b8" }}>
                            원점 (X, Y) 기준 상대 좌표(그리드 단위)로 배치됩니다.
                          </span>
                        </div>

                        <div
                          style={{
                            display: "grid",
                            gridTemplateColumns: "1.6fr 0.7fr 0.7fr",
                            gap: "10px"
                          }}
                        >
                          <div>
                            <label
                              style={{
                                display: "block",
                                fontSize: "11.5px",
                                color: "#94a3b8",
                                marginBottom: "4px"
                              }}
                            >
                              새 구조체 이름
                            </label>
                            <input
                              className="mb-st-input"
                              style={{ width: "100%" }}
                              value={spawnName}
                              onChange={(e) => setSpawnName(e.target.value)}
                              placeholder={selectedTemplate.name}
                            />
                          </div>
                          <div>
                            <label
                              style={{
                                display: "block",
                                fontSize: "11.5px",
                                color: "#94a3b8",
                                marginBottom: "4px"
                              }}
                            >
                              원점 X (그리드)
                            </label>
                            <input
                              type="number"
                              step={1}
                              className="mb-st-input"
                              style={{ width: "100%" }}
                              value={spawnOriginX}
                              onChange={(e) => setSpawnOriginX(Number(e.target.value) || 0)}
                            />
                          </div>
                          <div>
                            <label
                              style={{
                                display: "block",
                                fontSize: "11.5px",
                                color: "#94a3b8",
                                marginBottom: "4px"
                              }}
                            >
                              원점 Y (그리드)
                            </label>
                            <input
                              type="number"
                              step={1}
                              className="mb-st-input"
                              style={{ width: "100%" }}
                              value={spawnOriginY}
                              onChange={(e) => setSpawnOriginY(Number(e.target.value) || 0)}
                            />
                          </div>
                        </div>

                        {selectedTemplate.tags && selectedTemplate.tags.length > 0 && (
                          <label
                            style={{
                              display: "inline-flex",
                              alignItems: "center",
                              gap: "7px",
                              fontSize: "12px",
                              color: "#cbd5e1",
                              cursor: "pointer"
                            }}
                          >
                            <input
                              type="checkbox"
                              checked={spawnApplyTags}
                              onChange={(e) => setSpawnApplyTags(e.target.checked)}
                            />
                            <span>
                              소환 직후 템플릿 태그(<b>{selectedTemplate.tags.join(", ")}</b>) 자동 동기화 적용
                            </span>
                          </label>
                        )}

                        {/* 캐릭터 파츠별 3모드 선택 */}
                        {charPartSpecs.length > 0 && (
                          <div style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
                            <div style={{ fontSize: "12px", fontWeight: 700, color: "#7dd3fc" }}>
                              캐릭터 파츠 처리 방식 ({charPartSpecs.length}개)
                            </div>
                            {charPartSpecs.map((partSpec) => {
                              const fieldDef = tplSchema?.fields.find(
                                (f) => f.key === partSpec.fieldKey
                              )
                              const charSnap = partSpec.tokens.find(
                                (tk) => tk.type === "roomCharacter"
                              )
                              const choice: TemplateCharacterSpawnChoice = spawnCharChoices[
                                partSpec.fieldKey
                              ] || {
                                mode: "leave_empty"
                              }

                              const updateChoice = (patch: Partial<TemplateCharacterSpawnChoice>) => {
                                setSpawnCharChoices((prev) => ({
                                  ...prev,
                                  [partSpec.fieldKey]: {
                                    ...(prev[partSpec.fieldKey] || { mode: "leave_empty" }),
                                    ...patch
                                  }
                                }))
                              }

                              return (
                                <div
                                  key={partSpec.fieldKey}
                                  style={{
                                    padding: "9px 11px",
                                    borderRadius: "7px",
                                    background: "rgba(15,23,42,.55)",
                                    border: "1px solid rgba(56,189,248,.28)",
                                    display: "flex",
                                    flexDirection: "column",
                                    gap: "8px"
                                  }}
                                >
                                  <div
                                    style={{
                                      display: "flex",
                                      alignItems: "center",
                                      justifyContent: "space-between",
                                      gap: "8px",
                                      flexWrap: "wrap"
                                    }}
                                  >
                                    <div style={{ display: "flex", alignItems: "center", gap: "7px" }}>
                                      {charSnap?.payload?.iconUrl && (
                                        <img
                                          className="mb-st-thumb"
                                          style={{ width: "24px", height: "24px" }}
                                          src={charSnap.payload.iconUrl}
                                          alt=""
                                        />
                                      )}
                                      <span style={{ fontWeight: 700, fontSize: "12.5px" }}>
                                        {fieldDef?.label || partSpec.fieldKey}
                                      </span>
                                      {charSnap?.payload?.name && (
                                        <span style={{ fontSize: "11.5px", color: "#94a3b8" }}>
                                          (스냅샷: {charSnap.payload.name})
                                        </span>
                                      )}
                                    </div>

                                    <select
                                      className="mb-st-select"
                                      style={{ fontSize: "12px", padding: "4px 8px" }}
                                      value={choice.mode}
                                      onChange={(e) => {
                                        const nextMode = e.target
                                          .value as TemplateCharacterSpawnChoice["mode"]
                                        updateChoice({
                                          mode: nextMode,
                                          existingCharacterId:
                                            nextMode === "link_existing"
                                              ? choice.existingCharacterId || roomCharacters[0]?.id
                                              : choice.existingCharacterId,
                                          moveExistingToSlot:
                                            nextMode === "link_existing"
                                              ? choice.moveExistingToSlot ?? true
                                              : choice.moveExistingToSlot
                                        })
                                      }}
                                    >
                                      <option value="link_existing">기존 캐릭터 연결</option>
                                      <option value="clone_new">새 캐릭터로 복제</option>
                                      <option value="leave_empty">비움 (패널만 소환)</option>
                                    </select>
                                  </div>

                                  {choice.mode === "link_existing" && (
                                    <div
                                      style={{
                                        display: "flex",
                                        alignItems: "center",
                                        gap: "10px",
                                        flexWrap: "wrap"
                                      }}
                                    >
                                      <select
                                        className="mb-st-select"
                                        style={{ flex: 1, minWidth: "180px", fontSize: "12px", padding: "5px 8px" }}
                                        value={choice.existingCharacterId || ""}
                                        onChange={(e) =>
                                          updateChoice({ existingCharacterId: e.target.value })
                                        }
                                      >
                                        {roomCharacters.length === 0 ? (
                                          <option value="">방에 캐릭터가 없습니다</option>
                                        ) : (
                                          roomCharacters.map((ch) => (
                                            <option key={ch.id} value={ch.id}>
                                              {tokenDisplayName(ch)}
                                              {ch.visible === false ? " (숨김)" : ""}
                                            </option>
                                          ))
                                        )}
                                      </select>
                                      <label
                                        style={{
                                          display: "inline-flex",
                                          alignItems: "center",
                                          gap: "5px",
                                          fontSize: "11.5px",
                                          color: "#cbd5e1",
                                          cursor: "pointer"
                                        }}
                                      >
                                        <input
                                          type="checkbox"
                                          checked={choice.moveExistingToSlot !== false}
                                          onChange={(e) =>
                                            updateChoice({ moveExistingToSlot: e.target.checked })
                                          }
                                        />
                                        <span>템플릿 슬롯 위치로 이동</span>
                                      </label>
                                    </div>
                                  )}

                                  {choice.mode === "clone_new" && (
                                    <div style={{ fontSize: "11px", color: "#94a3b8" }}>
                                      템플릿 저장 당시의 스테이터스·파라미터·표정·채팅 팔레트로 새 캐릭터를 생성해 연결합니다.
                                    </div>
                                  )}

                                  {choice.mode === "leave_empty" && (
                                    <div style={{ fontSize: "11px", color: "#94a3b8" }}>
                                      캐릭터 슬롯을 비워둔 채 스크린/마커 패널만 복제하고 구조체로 등록합니다.
                                    </div>
                                  )}
                                </div>
                              )
                            })}
                          </div>
                        )}

                        <div style={{ display: "flex", justifyContent: "flex-end", marginTop: "2px" }}>
                          <button
                            className="mb-st-btn mb-st-btn-primary"
                            style={{ padding: "8px 16px", fontSize: "13px" }}
                            disabled={isSpawning}
                            onClick={() => void handleSpawnTemplate(selectedTemplate)}
                          >
                            {isSpawning ? "보드에 소환 중..." : "\u{1F680} 보드에 소환"}
                          </button>
                        </div>
                      </div>

                      {/* 포함된 파츠 스냅샷 미리보기 */}
                      <div className="mb-st-card">
                        <div style={{ fontSize: "13px", fontWeight: 700, color: "#cbd5e1" }}>
                          포함된 파츠 미리보기 ({selectedTemplate.parts.length}개 필드)
                        </div>
                        {selectedTemplate.parts.length === 0 ? (
                          <div style={{ fontSize: "12px", color: "#64748b" }}>
                            저장된 파츠 스냅샷이 없습니다.
                          </div>
                        ) : (
                          <div style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
                            {selectedTemplate.parts.map((partSpec) => {
                              const fieldDef = tplSchema?.fields.find(
                                (f) => f.key === partSpec.fieldKey
                              )
                              return (
                                <div
                                  key={partSpec.fieldKey}
                                  style={{
                                    padding: "8px 10px",
                                    borderRadius: "7px",
                                    background: "rgba(15,23,42,.45)",
                                    border: "1px solid rgba(255,255,255,.06)",
                                    display: "flex",
                                    flexDirection: "column",
                                    gap: "6px"
                                  }}
                                >
                                  <div style={{ display: "flex", alignItems: "center", gap: "6px" }}>
                                    <span style={{ fontWeight: 700, fontSize: "12.5px" }}>
                                      {fieldDef?.label || partSpec.fieldKey}
                                    </span>
                                    <span className="mb-st-badge" style={{ fontSize: "10.5px" }}>
                                      {partSpec.spawnMode === "character_prompt"
                                        ? "캐릭터 선택"
                                        : partSpec.spawnMode === "clone"
                                          ? "토큰 복제"
                                          : "건너뜀"}
                                    </span>
                                    <span style={{ fontSize: "11px", color: "#94a3b8" }}>
                                      ({partSpec.tokens.length}개)
                                    </span>
                                  </div>

                                  {partSpec.tokens.length === 0 ? (
                                    <div style={{ fontSize: "11px", color: "#64748b" }}>비어 있음</div>
                                  ) : (
                                    <div style={{ display: "flex", flexDirection: "column", gap: "5px" }}>
                                      {partSpec.tokens.map((snap, sIdx) => {
                                        const thumbUrl =
                                          snap.payload?.imageUrl ||
                                          snap.payload?.iconUrl ||
                                          snap.payload?.coverImageUrl
                                        const label =
                                          String(
                                            snap.payload?.name ||
                                            snap.payload?.text ||
                                            snap.payload?.memo ||
                                            ""
                                          ).trim() || TOKEN_TYPE_LABELS[snap.type]
                                        return (
                                          <div
                                            key={sIdx}
                                            style={{
                                              display: "flex",
                                              alignItems: "center",
                                              gap: "8px",
                                              fontSize: "12px"
                                            }}
                                          >
                                            {thumbUrl ? (
                                              <img
                                                className="mb-st-thumb"
                                                style={{ width: "26px", height: "26px" }}
                                                src={thumbUrl}
                                                alt=""
                                              />
                                            ) : (
                                              <div
                                                className="mb-st-thumb"
                                                style={{ width: "26px", height: "26px" }}
                                              />
                                            )}
                                            <span
                                              className="mb-st-badge"
                                              style={{ color: TOKEN_TYPE_COLORS[snap.type] }}
                                            >
                                              {TOKEN_TYPE_LABELS[snap.type]}
                                            </span>
                                            <span
                                              style={{
                                                fontWeight: 600,
                                                overflow: "hidden",
                                                textOverflow: "ellipsis",
                                                whiteSpace: "nowrap",
                                                flex: 1
                                              }}
                                            >
                                              {label}
                                            </span>
                                            <span style={{ fontSize: "11px", color: "#94a3b8" }}>
                                              상대 ({snap.dx}, {snap.dy}) · {snap.width}×{snap.height}
                                              {snap.angle ? ` · ${snap.angle}°` : ""}
                                            </span>
                                          </div>
                                        )
                                      })}
                                    </div>
                                  )}
                                </div>
                              )
                            })}
                          </div>
                        )}
                      </div>
                    </>
                  )
                })()}
              </div>
            </div>
          ) : viewMode === "batch-tags" ? (
            /* ── 우클릭 다중 선택: 태그 일괄 추가 / 제거 모드 ── */
            <div className="mb-st-body">
              {/* 좌측: 선택된 대상 토큰 목록 */}
              <div className="mb-st-sidebar" style={{ width: "295px" }}>
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                  <span style={{ fontSize: "12.5px", fontWeight: 700, color: "#93c5fd" }}>
                    태그 대상 토큰 ({batchTargetInfo.taggable.length}개)
                  </span>
                  <span style={{ fontSize: "11px", color: "#94a3b8" }}>스크린 · 마커 · 캐릭터</span>
                </div>

                {batchTargetInfo.excludedCount > 0 && (
                  <div
                    style={{
                      fontSize: "11px",
                      color: "#fcd34d",
                      background: "rgba(245,158,11,.12)",
                      border: "1px solid rgba(245,158,11,.3)",
                      borderRadius: "6px",
                      padding: "6px 8px",
                      lineHeight: 1.4
                    }}
                  >
                    {"\u{2139}\u{FE0F}"} 태그를 붙일 수 없는 토큰(덱/주사위) {batchTargetInfo.excludedCount}개는
                    대상에서 제외되었습니다.
                  </div>
                )}

                {batchTargetInfo.taggable.length > 0 && (
                  <div
                    style={{
                      display: "flex",
                      flexWrap: "wrap",
                      gap: "5px",
                      paddingBottom: "6px",
                      borderBottom: "1px solid rgba(255,255,255,.08)"
                    }}
                  >
                    <button
                      className="mb-st-btn"
                      style={{ fontSize: "11px", padding: "4px 8px" }}
                      onClick={() => handleBulkManipulateTokens(batchTargetInfo.taggable, "show")}
                    >
                      {"\u{1F441}\u{FE0F}"} 모두 나타나기
                    </button>
                    <button
                      className="mb-st-btn"
                      style={{ fontSize: "11px", padding: "4px 8px" }}
                      onClick={() => handleBulkManipulateTokens(batchTargetInfo.taggable, "hide")}
                    >
                      {"\u{1F648}"} 모두 숨기기
                    </button>
                    <button
                      className="mb-st-btn"
                      style={{ fontSize: "11px", padding: "4px 8px" }}
                      onClick={() => handleBulkManipulateTokens(batchTargetInfo.taggable, "lock")}
                    >
                      {"\u{1F512}"} 위치 고정
                    </button>
                    <button
                      className="mb-st-btn"
                      style={{ fontSize: "11px", padding: "4px 8px" }}
                      onClick={() => handleBulkManipulateTokens(batchTargetInfo.taggable, "unlock")}
                    >
                      {"\u{1F513}"} 고정 해제
                    </button>
                  </div>
                )}

                {batchTargetInfo.taggable.length === 0 ? (
                  <div style={{ fontSize: "12px", color: "#64748b", marginTop: "8px" }}>
                    선택된 토큰 중 태그를 붙일 수 있는 스크린 패널이나 마커 패널이 없습니다.
                  </div>
                ) : (
                  batchTargetInfo.taggable.map((tk) => (
                    <div
                      key={tk.id}
                      style={{
                        display: "flex",
                        flexDirection: "column",
                        gap: "6px",
                        padding: "8px 10px",
                        borderRadius: "8px",
                        background: "rgba(255,255,255,.03)",
                        border: "1px solid rgba(255,255,255,.08)"
                      }}
                    >
                      <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                        {tk.imageUrl && <img className="mb-st-thumb" src={tk.imageUrl} alt="" />}
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <div
                            style={{
                              fontSize: "12.5px",
                              fontWeight: 600,
                              overflow: "hidden",
                              textOverflow: "ellipsis",
                              whiteSpace: "nowrap"
                            }}
                          >
                            {tokenDisplayName(tk)}
                          </div>
                          <div style={{ display: "flex", alignItems: "center", gap: "5px", marginTop: "2px" }}>
                            <span
                              className="mb-st-badge"
                              style={{
                                fontSize: "10px",
                                color: TOKEN_TYPE_COLORS[tk.type],
                                border: `1px solid ${TOKEN_TYPE_COLORS[tk.type]}55`
                              }}
                            >
                              {TOKEN_TYPE_LABELS[tk.type]}
                            </span>
                            <span style={{ fontSize: "10px", color: "#64748b" }}>
                              {tk.type === "roomItem"
                                ? "memo"
                                : tk.type === "roomCharacter"
                                  ? "@tags"
                                  : "text"}
                            </span>
                          </div>
                        </div>
                      </div>

                      {/* 개별 토큰 보유 태그 칩 */}
                      <div style={{ display: "flex", flexWrap: "wrap", gap: "4px" }}>
                        {(tk.tags || []).length === 0 ? (
                          <span style={{ fontSize: "11px", color: "#64748b" }}>부착된 태그 없음</span>
                        ) : (
                          (tk.tags || []).map((tg) => (
                            <span
                              key={tg}
                              className="mb-st-badge"
                              style={{
                                background: "rgba(56,189,248,.15)",
                                border: "1px solid rgba(56,189,248,.4)",
                                color: "#bae6fd",
                                gap: "4px"
                              }}
                            >
                              <span>{tg}</span>
                              <button
                                type="button"
                                title={`이 토큰에서 '${tg}' 태그 제거`}
                                onClick={() => handleRemoveTagsFromTokens([tk], [tg])}
                                style={{
                                  background: "none",
                                  border: "none",
                                  color: "#fca5a5",
                                  cursor: "pointer",
                                  padding: "0 2px",
                                  fontSize: "12px",
                                  lineHeight: 1
                                }}
                              >
                                ×
                              </button>
                            </span>
                          ))
                        )}
                      </div>
                    </div>
                  ))
                )}
              </div>

              {/* 우측: 일괄 태그 추가 / 제거 컨트롤 */}
              <div className="mb-st-main">
                <div className="mb-st-card">
                  <div style={{ fontSize: "13.5px", fontWeight: 700, color: "#93c5fd" }}>
                    {"\u{1F3F7}\u{FE0F}"} 태그 일괄 추가 / 제거
                  </div>
                  <div style={{ fontSize: "11.5px", color: "#94a3b8" }}>
                    입력한 태그가 선택된 스크린 패널(<code>memo</code>), 마커 패널(<code>text</code>), 캐릭터(
                    <code>@tags</code>)에 <code>[#태그]</code> 형식으로 일괄 추가되거나 제거됩니다. (쉼표 또는 공백으로 여러 개 동시 입력 가능)
                  </div>
                  <div style={{ display: "flex", gap: "8px", marginTop: "4px" }}>
                    <input
                      className="mb-st-input"
                      style={{ flex: 1 }}
                      value={batchTagInput}
                      onChange={(e) => setBatchTagInput(e.target.value)}
                      onKeyDown={async (e) => {
                        if (e.key === "Enter" && batchTagInput.trim()) {
                          e.preventDefault()
                          const ok = await handleAddTagsToTokens(
                            batchTargetInfo.taggable,
                            batchTagInput
                          )
                          if (ok) setBatchTagInput("")
                        }
                      }}
                      placeholder="예: #버프, #화상 (또는 버프 화상)"
                    />
                    <button
                      className="mb-st-btn mb-st-btn-primary"
                      onClick={async () => {
                        const ok = await handleAddTagsToTokens(
                          batchTargetInfo.taggable,
                          batchTagInput
                        )
                        if (ok) setBatchTagInput("")
                      }}
                    >
                      + 전체에 추가
                    </button>
                    <button
                      className="mb-st-btn mb-st-btn-danger"
                      onClick={async () => {
                        const ok = await handleRemoveTagsFromTokens(
                          batchTargetInfo.taggable,
                          batchTagInput
                        )
                        if (ok) setBatchTagInput("")
                      }}
                    >
                      − 전체에서 제거
                    </button>
                  </div>
                </div>

                {/* 현재 선택된 토큰들이 보유한 태그 일괄 제어 */}
                <div className="mb-st-card">
                  <div style={{ fontSize: "13px", fontWeight: 700, color: "#e2e8f0" }}>
                    현재 선택된 토큰들이 보유한 태그 ({batchTargetInfo.sharedTags.length}종)
                  </div>
                  {batchTargetInfo.sharedTags.length === 0 ? (
                    <div style={{ fontSize: "12px", color: "#64748b", padding: "6px 0" }}>
                      현재 선택된 토큰들에 부착된 태그가 없습니다. 위 입력창이나 아래 추천 태그에서 추가해보세요.
                    </div>
                  ) : (
                    <div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
                      {batchTargetInfo.sharedTags.map(({ tag, count, total }) => {
                        const isAll = count === total
                        return (
                          <div
                            key={tag}
                            style={{
                              display: "flex",
                              alignItems: "center",
                              justifyContent: "space-between",
                              padding: "8px 12px",
                              borderRadius: "7px",
                              background: "rgba(15,23,42,.55)",
                              border: "1px solid rgba(255,255,255,.08)"
                            }}
                          >
                            <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                              <span
                                className="mb-st-badge"
                                style={{
                                  background: "rgba(56,189,248,.18)",
                                  border: "1px solid rgba(56,189,248,.45)",
                                  color: "#e0f2fe",
                                  fontSize: "12.5px",
                                  padding: "3px 10px"
                                }}
                              >
                                {"\u{1F3F7}\u{FE0F}"} {tag}
                              </span>
                              <span style={{ fontSize: "11.5px", color: "#64748b" }}>
                                ({formatTagBracket(tag)})
                              </span>
                              <span
                                className="mb-st-badge"
                                style={{
                                  background: isAll
                                    ? "rgba(16,185,129,.18)"
                                    : "rgba(245,158,11,.18)",
                                  color: isAll ? "#6ee7b7" : "#fcd34d"
                                }}
                              >
                                {isAll ? `전체 보유 (${count}/${total})` : `일부 보유 (${count}/${total})`}
                              </span>
                            </div>

                            <div style={{ display: "flex", gap: "6px" }}>
                              {!isAll && (
                                <button
                                  className="mb-st-btn mb-st-btn-pick"
                                  style={{ padding: "4px 10px", fontSize: "11.5px" }}
                                  onClick={() =>
                                    handleAddTagsToTokens(batchTargetInfo.taggable, [tag])
                                  }
                                >
                                  + 전원 부착
                                </button>
                              )}
                              <button
                                className="mb-st-btn mb-st-btn-danger"
                                style={{ padding: "4px 10px", fontSize: "11.5px" }}
                                onClick={() =>
                                  handleRemoveTagsFromTokens(batchTargetInfo.taggable, [tag])
                                }
                              >
                                − 전원 제거
                              </button>
                            </div>
                          </div>
                        )
                      })}
                    </div>
                  )}
                </div>

                {/* 방에 등록된 기존 태그 빠른 클릭 팔레트 */}
                <div className="mb-st-card">
                  <div style={{ fontSize: "13px", fontWeight: 700, color: "#e2e8f0" }}>
                    방에 존재하는 태그 빠른 부착 ({allTagNames.length}개)
                  </div>
                  {allTagNames.length === 0 ? (
                    <div style={{ fontSize: "12px", color: "#64748b" }}>
                      아직 방에 등록되거나 발견된 태그가 없습니다.
                    </div>
                  ) : (
                    <div style={{ display: "flex", flexWrap: "wrap", gap: "6px" }}>
                      {allTagNames.map((tg) => (
                        <button
                          key={tg}
                          type="button"
                          className="mb-st-btn"
                          style={{
                            padding: "5px 10px",
                            fontSize: "12px",
                            background: "rgba(59,130,246,.14)",
                            borderColor: "rgba(59,130,246,.4)",
                            color: "#bfdbfe"
                          }}
                          onClick={() => handleAddTagsToTokens(batchTargetInfo.taggable, [tg])}
                          title={`선택된 모든 토큰에 '${tg}' 태그 추가`}
                        >
                          + {tg}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            </div>
          ) : (
            /* ── 탭 3: 태그 관리 (태그 생성/삭제, 토큰 부착/해제, 태그별 토큰 일괄 조작) ── */
            <div className="mb-st-body">
              {/* 좌측 사이드바: 새 태그 등록 + 태그 목록 */}
              <div className="mb-st-sidebar">
                <div style={{ display: "flex", gap: "5px" }}>
                  <input
                    className="mb-st-input"
                    style={{ flex: 1, fontSize: "12px", padding: "6px 8px" }}
                    value={newTagInput}
                    onChange={(e) => setNewTagInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault()
                        void handleRegisterNewTag()
                      }
                    }}
                    placeholder="#새태그 입력 (예: #버프)"
                  />
                  <button
                    className="mb-st-btn mb-st-btn-primary"
                    style={{ padding: "6px 10px", whiteSpace: "nowrap" }}
                    onClick={handleRegisterNewTag}
                  >
                    + 추가
                  </button>
                </div>

                <button
                  className={`mb-st-list-item ${selectedTag === "__ALL__" ? "active" : ""}`}
                  onClick={() => setSelectedTag("__ALL__")}
                >
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                    <span style={{ fontWeight: 700, fontSize: "13px", color: "#e2e8f0" }}>
                      {"\u{1F4CB}"} 태그 보유 전체
                    </span>
                    <span className="mb-st-badge">{allTaggedTokens.length}개</span>
                  </div>
                  <div style={{ fontSize: "11px", color: "#94a3b8" }}>
                    토큰·캐릭터 {allTaggedTokens.length}개 · 구조체 {allTaggedStructs.length}개
                  </div>
                </button>

                <button
                  className={`mb-st-list-item ${selectedTag === "__QUERY__" ? "active" : ""}`}
                  onClick={() => setSelectedTag("__QUERY__")}
                >
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                    <span style={{ fontWeight: 700, fontSize: "13px", color: "#a5f3fc" }}>
                      {"\u{1F50D}"} 다중 태그 조합 쿼리
                    </span>
                    <span className="mb-st-badge">
                      {multiQueryMode === "all" ? "AND" : "OR"}
                    </span>
                  </div>
                  <div style={{ fontSize: "11px", color: "#94a3b8" }}>
                    포함 {multiIncludeTags.length} · 제외 {multiExcludeTags.length}
                  </div>
                </button>

                <div className="mb-st-group-header">
                  <span>태그 목록 ({allTagNames.length})</span>
                </div>

                {allTagNames.length === 0 ? (
                  <div style={{ fontSize: "12px", color: "#64748b", padding: "10px 4px", lineHeight: 1.5 }}>
                    등록된 태그가 없습니다. 위 입력창에서 새 태그를 추가하거나, 스크린 패널(<code>memo</code>), 마커 패널(<code>text</code>), 캐릭터 파라미터(<code>@tags</code>)에 <code>[#태그]</code>를 입력해보세요.
                  </div>
                ) : (
                  allTagNames.map((tg) => {
                    const list = tokensByTag.get(tg) || []
                    const stList = structsByTag.get(tg) || []
                    const visCnt = list.filter((t) => t.visible !== false).length
                    const hidCnt = list.length - visCnt
                    return (
                      <button
                        key={tg}
                        className={`mb-st-list-item ${selectedTag === tg ? "active" : ""}`}
                        onClick={() => setSelectedTag(tg)}
                      >
                        <div
                          style={{
                            display: "flex",
                            alignItems: "center",
                            justifyContent: "space-between",
                            gap: "6px"
                          }}
                        >
                          <span
                            style={{
                              fontWeight: 700,
                              fontSize: "13.5px",
                              color: "#7dd3fc",
                              overflow: "hidden",
                              textOverflow: "ellipsis",
                              whiteSpace: "nowrap"
                            }}
                          >
                            {"\u{1F3F7}\u{FE0F}"} {tg}
                          </span>
                          <span className="mb-st-badge">
                            {list.length}
                            {stList.length > 0 ? `+\u{1F9E9}${stList.length}` : ""}
                          </span>
                        </div>
                        <div style={{ fontSize: "11px", color: "#94a3b8" }}>
                          표기: <code>{formatTagBracket(tg)}</code> · 표시 {visCnt}개
                          {hidCnt > 0 ? ` / 숨김 ${hidCnt}개` : ""}
                        </div>
                      </button>
                    )
                  })
                )}
              </div>

              {/* 우측 메인: 선택된 태그 / 다중 쿼리의 일괄 조작 및 소속 토큰·구조체 관리 */}
              <div className="mb-st-main">
                {selectedTag === "__QUERY__" ? (
                  /* 다중 태그 조합 쿼리 빌더 */
                  <div className="mb-st-card">
                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        flexWrap: "wrap",
                        gap: "8px"
                      }}
                    >
                      <div>
                        <div style={{ fontSize: "15px", fontWeight: 700, color: "#a5f3fc" }}>
                          {"\u{1F50D}"} 다중 태그 조합 검색 (AND / OR / 제외)
                        </div>
                        <div style={{ fontSize: "11.5px", color: "#94a3b8", marginTop: "2px" }}>
                          여러 태그 조건을 조합해 토큰·캐릭터·구조체를 한꺼번에 조회하고 조작합니다.
                        </div>
                      </div>
                      <div style={{ display: "flex", gap: "5px" }}>
                        <button
                          className={`mb-st-btn ${multiQueryMode === "all" ? "mb-st-btn-primary" : ""}`}
                          style={{ fontSize: "11.5px", padding: "4px 9px" }}
                          onClick={() => setMultiQueryMode("all")}
                        >
                          AND (모두 포함)
                        </button>
                        <button
                          className={`mb-st-btn ${multiQueryMode === "any" ? "mb-st-btn-primary" : ""}`}
                          style={{ fontSize: "11.5px", padding: "4px 9px" }}
                          onClick={() => setMultiQueryMode("any")}
                        >
                          OR (하나라도 포함)
                        </button>
                        {(multiIncludeTags.length > 0 || multiExcludeTags.length > 0) && (
                          <button
                            className="mb-st-btn"
                            style={{ fontSize: "11.5px", padding: "4px 9px" }}
                            onClick={() => {
                              setMultiIncludeTags([])
                              setMultiExcludeTags([])
                            }}
                          >
                            조건 비우기
                          </button>
                        )}
                      </div>
                    </div>

                    <div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
                      <div style={{ fontSize: "11.5px", fontWeight: 700, color: "#7dd3fc" }}>
                        포함할 태그 ({multiIncludeTags.length}개 선택):
                      </div>
                      <div style={{ display: "flex", flexWrap: "wrap", gap: "5px" }}>
                        {allTagNames.map((tg) => {
                          const on = multiIncludeTags.includes(tg)
                          return (
                            <button
                              key={`inc_${tg}`}
                              type="button"
                              className="mb-st-btn"
                              style={{
                                padding: "3px 8px",
                                fontSize: "11.5px",
                                background: on ? "rgba(56,189,248,.22)" : undefined,
                                borderColor: on ? "rgba(56,189,248,.6)" : undefined,
                                color: on ? "#bae6fd" : undefined
                              }}
                              onClick={() =>
                                setMultiIncludeTags((prev) =>
                                  prev.includes(tg) ? prev.filter((x) => x !== tg) : [...prev, tg]
                                )
                              }
                            >
                              {tg}
                            </button>
                          )
                        })}
                      </div>

                      <div style={{ fontSize: "11.5px", fontWeight: 700, color: "#fca5a5", marginTop: "4px" }}>
                        제외할 태그 ({multiExcludeTags.length}개 선택):
                      </div>
                      <div style={{ display: "flex", flexWrap: "wrap", gap: "5px" }}>
                        {allTagNames.map((tg) => {
                          const on = multiExcludeTags.includes(tg)
                          return (
                            <button
                              key={`exc_${tg}`}
                              type="button"
                              className="mb-st-btn"
                              style={{
                                padding: "3px 8px",
                                fontSize: "11.5px",
                                background: on ? "rgba(239,68,68,.22)" : undefined,
                                borderColor: on ? "rgba(239,68,68,.55)" : undefined,
                                color: on ? "#fecaca" : undefined
                              }}
                              onClick={() =>
                                setMultiExcludeTags((prev) =>
                                  prev.includes(tg) ? prev.filter((x) => x !== tg) : [...prev, tg]
                                )
                              }
                            >
                              {tg}
                            </button>
                          )
                        })}
                      </div>
                    </div>
                  </div>
                ) : selectedTag && selectedTag !== "__ALL__" ? (
                  <>
                    {/* 1. 선택된 태그 헤더 */}
                    <div
                      className="mb-st-card"
                      style={{
                        flexDirection: "row",
                        alignItems: "center",
                        justifyContent: "space-between"
                      }}
                    >
                      <div style={{ display: "flex", flexDirection: "column", gap: "4px" }}>
                        <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
                          <span style={{ fontSize: "18px", fontWeight: 800, color: "#38bdf8" }}>
                            {"\u{1F3F7}\u{FE0F}"} {selectedTag}
                          </span>
                          <span
                            className="mb-st-badge"
                            style={{
                              background: "rgba(56,189,248,.14)",
                              border: "1px solid rgba(56,189,248,.35)",
                              color: "#bae6fd",
                              fontFamily: "monospace",
                              fontSize: "12px"
                            }}
                          >
                            {formatTagBracket(selectedTag)}
                          </span>
                        </div>
                        <span style={{ fontSize: "11.5px", color: "#94a3b8" }}>
                          스크린(<code>memo</code>), 마커(<code>text</code>), 캐릭터(<code>@tags</code>) 및 구조체에{" "}
                          <code>{formatTagBracket(selectedTag)}</code>가 포함된 대상입니다.
                        </span>
                      </div>

                      <div style={{ display: "flex", gap: "6px" }}>
                        <button
                          className="mb-st-btn"
                          onClick={() => handleRenameTagEverywhere(selectedTag)}
                        >
                          {"\u{270F}\u{FE0F}"} 이름 변경
                        </button>
                        <button
                          className="mb-st-btn mb-st-btn-danger"
                          onClick={() => handleDeleteTagEverywhere(selectedTag)}
                        >
                          {"\u{1F5D1}\u{FE0F}"} 태그 삭제
                        </button>
                      </div>
                    </div>

                    {/* 3. 토큰/캐릭터에 이 태그 부착하기 */}
                    {(() => {
                      const untaggedCandidates = taggableTokens.filter(
                        (t) => !(t.tags || []).includes(selectedTag)
                      )
                      return (
                        <div className="mb-st-card">
                          <div style={{ fontSize: "12.5px", fontWeight: 700, color: "#e2e8f0" }}>
                            {"\u{2795}"} 대상에 '{selectedTag}' 태그 부착하기
                          </div>
                          <div style={{ display: "flex", gap: "8px", alignItems: "center", flexWrap: "wrap" }}>
                            <button
                              className="mb-st-btn mb-st-btn-pick"
                              onClick={() =>
                                setPickerTarget({
                                  label: `'${selectedTag}' 태그를 붙일 스크린/마커/캐릭터 선택`,
                                  onPick: (picked) => {
                                    if (!isTaggableTokenType(picked.type)) {
                                      showToast(
                                        `\u{2757} '${TOKEN_TYPE_LABELS[picked.type]}'에는 태그를 붙일 수 없습니다. (스크린/마커/캐릭터만 가능)`
                                      )
                                      return
                                    }
                                    void handleAddTagsToTokens([picked], [selectedTag])
                                  }
                                })
                              }
                            >
                              {"\u{1F3AF}"} 보드에서 클릭하여 태그 부착
                            </button>

                            <select
                              className="mb-st-select"
                              style={{ flex: 1, minWidth: "200px" }}
                              value={attachTokenId}
                              onChange={(e) => setAttachTokenId(e.target.value)}
                            >
                              <option value="">
                                -- 목록에서 대상 선택 ({untaggedCandidates.length}개 가능) --
                              </option>
                              {untaggedCandidates.map((tk) => (
                                <option key={tk.id} value={tk.id}>
                                  [{TOKEN_TYPE_LABELS[tk.type]}
                                  {tk.visible === false ? " · 숨김" : ""}] {tokenDisplayName(tk)}
                                </option>
                              ))}
                            </select>

                            <button
                              className="mb-st-btn mb-st-btn-primary"
                              disabled={!attachTokenId}
                              onClick={async () => {
                                const target = taggableTokens.find((t) => t.id === attachTokenId)
                                if (!target) return
                                await handleAddTagsToTokens([target], [selectedTag])
                                setAttachTokenId("")
                              }}
                            >
                              + 부착
                            </button>
                          </div>
                        </div>
                      )
                    })()}
                  </>
                ) : (
                  /* 전체 태그 보유 토큰 보기 헤더 */
                  <div className="mb-st-card">
                    <div>
                      <div style={{ fontSize: "15px", fontWeight: 700, color: "#93c5fd" }}>
                        {"\u{1F4CB}"} 태그 보유 대상 전체 ({allTaggedTokens.length}개 토큰 · {allTaggedStructs.length}개 구조체)
                      </div>
                      <div style={{ fontSize: "11.5px", color: "#94a3b8", marginTop: "2px" }}>
                        스크린(<code>memo</code>), 마커(<code>text</code>), 캐릭터(<code>@tags</code>) 또는 구조체에 1개 이상의{" "}
                        <code>[#태그]</code>가 포함된 모든 대상입니다.
                      </div>
                    </div>
                  </div>
                )}

                {/* 통합 일괄 조작 패널 (단일 태그 / 전체 / 다중 쿼리 모두 지원) */}
                {(() => {
                  const screenPanels = activeTagTokens.filter((t) => t.type === "roomItem")
                  const markerPanels = activeTagTokens.filter((t) => t.type === "roomMarker")
                  const charTokens = activeTagTokens.filter((t) => t.type === "roomCharacter")
                  const visibleCount = activeTagTokens.filter((t) => t.visible !== false).length
                  const showHideCandidates = activeTagTokens.filter(
                    (t) => t.type === "roomItem" || t.type === "roomCharacter"
                  )
                  const hiddenShowHideCount = showHideCandidates.filter((t) => t.visible === false).length
                  const visibleShowHideCount = showHideCandidates.length - hiddenShowHideCount

                  return (
                    <div className="mb-st-card">
                      <div
                        style={{
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "space-between",
                          flexWrap: "wrap",
                          gap: "6px"
                        }}
                      >
                        <span style={{ fontSize: "13px", fontWeight: 700, color: "#93c5fd" }}>
                          {"\u{26A1}"} 조건 일치 대상 일괄 조작
                        </span>
                        <span style={{ fontSize: "11.5px", color: "#94a3b8" }}>
                          토큰 {activeTagTokens.length}개 (스크린 {screenPanels.length} · 마커 {markerPanels.length} · 캐릭터{" "}
                          {charTokens.length}) · 구조체 {activeTagStructs.length}개
                        </span>
                      </div>

                      <div style={{ display: "flex", flexWrap: "wrap", gap: "7px", marginTop: "2px" }}>
                        <button
                          className="mb-st-btn mb-st-btn-primary"
                          disabled={visibleCount === 0}
                          onClick={() => handleBulkManipulateTokens(activeTagTokens, "select", true)}
                        >
                          {"\u{1F3AF}"} 보드 선택 ({visibleCount})
                        </button>
                        <button
                          className="mb-st-btn"
                          disabled={showHideCandidates.length === 0}
                          onClick={() => handleBulkManipulateTokens(activeTagTokens, "show")}
                          style={{
                            borderColor:
                              hiddenShowHideCount > 0
                                ? "rgba(16,185,129,.5)"
                                : "rgba(255,255,255,.12)",
                            color: hiddenShowHideCount > 0 ? "#6ee7b7" : "#e5e7eb"
                          }}
                        >
                          {"\u{1F441}\u{FE0F}"} 나타나기 ({hiddenShowHideCount})
                        </button>
                        <button
                          className="mb-st-btn"
                          disabled={showHideCandidates.length === 0}
                          onClick={() => handleBulkManipulateTokens(activeTagTokens, "hide")}
                        >
                          {"\u{1F648}"} 숨기기 ({visibleShowHideCount})
                        </button>
                        <button
                          className="mb-st-btn"
                          disabled={activeTagTokens.length === 0}
                          onClick={() => handleBulkManipulateTokens(activeTagTokens, "lock")}
                        >
                          {"\u{1F512}"} 위치 고정
                        </button>
                        <button
                          className="mb-st-btn"
                          disabled={activeTagTokens.length === 0}
                          onClick={() => handleBulkManipulateTokens(activeTagTokens, "unlock")}
                        >
                          {"\u{1F513}"} 위치 해제
                        </button>
                        <button
                          className="mb-st-btn"
                          disabled={activeTagTokens.length === 0}
                          onClick={() => handleBulkManipulateTokens(activeTagTokens, "freeze")}
                        >
                          {"\u{1F4D0}"} 크기 고정
                        </button>
                        <button
                          className="mb-st-btn"
                          disabled={activeTagTokens.length === 0}
                          onClick={() => handleBulkManipulateTokens(activeTagTokens, "unfreeze")}
                        >
                          {"\u{1F513}"} 크기 해제
                        </button>
                        <button
                          className="mb-st-btn mb-st-btn-danger"
                          disabled={activeTagTokens.length === 0}
                          onClick={() => handleBulkManipulateTokens(activeTagTokens, "delete")}
                        >
                          {"\u{1F5D1}\u{FE0F}"} 일괄 삭제
                        </button>
                      </div>
                    </div>
                  )
                })()}

                {/* 일치하는 구조체 목록 */}
                {activeTagStructs.length > 0 && (
                  <div className="mb-st-card">
                    <div style={{ fontSize: "13px", fontWeight: 700, color: "#c4b5fd" }}>
                      {"\u{1F9E9}"} 일치하는 구조체 ({activeTagStructs.length}개)
                    </div>
                    <div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
                      {activeTagStructs.map((st) => {
                        const sc = storeData.schemas.find((s) => s.id === st.schemaId)
                        const members = getStructMemberTokens(st)
                        return (
                          <div
                            key={st.id}
                            style={{
                              display: "flex",
                              alignItems: "center",
                              justifyContent: "space-between",
                              gap: "8px",
                              padding: "8px 10px",
                              borderRadius: "7px",
                              background: "rgba(139,92,246,.08)",
                              border: "1px solid rgba(167,139,250,.28)",
                              flexWrap: "wrap"
                            }}
                          >
                            <div style={{ display: "flex", alignItems: "center", gap: "6px", flexWrap: "wrap" }}>
                              <span style={{ fontWeight: 700, color: "#f5f3ff" }}>
                                {"\u{1F9E9}"} {st.name}
                              </span>
                              {sc && <span className="mb-st-badge">{sc.name}</span>}
                              <span className="mb-st-badge">소속 파츠 {members.length}개</span>
                              {(st.tags || []).map((t) => (
                                <span key={t} className="mb-st-badge" style={{ color: "#bae6fd" }}>
                                  {t}
                                </span>
                              ))}
                            </div>
                            <div style={{ display: "flex", gap: "5px" }}>
                              <button
                                className="mb-st-btn"
                                style={{ padding: "3px 7px", fontSize: "11px" }}
                                disabled={members.length === 0}
                                onClick={() => handleBulkManipulateTokens(members, "select", true)}
                              >
                                {"\u{1F3AF}"} 파츠 선택
                              </button>
                              <button
                                className="mb-st-btn"
                                style={{ padding: "3px 7px", fontSize: "11px" }}
                                disabled={members.length === 0}
                                onClick={() => handleBulkManipulateTokens(members, "show")}
                              >
                                {"\u{1F441}\u{FE0F}"} 나타나기
                              </button>
                              <button
                                className="mb-st-btn"
                                style={{ padding: "3px 7px", fontSize: "11px" }}
                                disabled={members.length === 0}
                                onClick={() => handleBulkManipulateTokens(members, "hide")}
                              >
                                {"\u{1F648}"} 숨기기
                              </button>
                            </div>
                          </div>
                        )
                      })}
                    </div>
                  </div>
                )}

                {/* 4. 소속 토큰 리스트 (개별 태그 추가/제거 및 개별 조작 가능) */}
                <div className="mb-st-card">
                  <div style={{ fontSize: "13px", fontWeight: 700, color: "#e2e8f0" }}>
                    소속 토큰 목록 ({activeTagTokens.length}개)
                  </div>

                  {activeTagTokens.length === 0 ? (
                    <div style={{ fontSize: "12.5px", color: "#64748b", padding: "16px 4px", textAlign: "center" }}>
                      이 조건에 해당하는 토큰이 없습니다. 위에서 보드 클릭 또는 목록 선택으로 토큰에 태그를 부착해보세요.
                    </div>
                  ) : (
                    <div style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
                      {activeTagTokens.map((tk) => {
                        const inlineInput = inlineTokenTagInputs[tk.id] || ""
                        return (
                          <div
                            key={tk.id}
                            style={{
                              display: "flex",
                              flexDirection: "column",
                              gap: "8px",
                              padding: "10px 12px",
                              borderRadius: "8px",
                              background: "rgba(15,23,42,.55)",
                              border: "1px solid rgba(255,255,255,.08)"
                            }}
                          >
                            <div
                              style={{
                                display: "flex",
                                alignItems: "center",
                                justifyContent: "space-between",
                                gap: "10px"
                              }}
                            >
                              <div style={{ display: "flex", alignItems: "center", gap: "10px", minWidth: 0 }}>
                                {tk.imageUrl && <img className="mb-st-thumb" src={tk.imageUrl} alt="" />}
                                <div style={{ minWidth: 0 }}>
                                  <div
                                    style={{
                                      display: "flex",
                                      alignItems: "center",
                                      gap: "6px",
                                      flexWrap: "wrap"
                                    }}
                                  >
                                    <span
                                      style={{
                                        fontSize: "13.5px",
                                        fontWeight: 700,
                                        color: "#f8fafc"
                                      }}
                                    >
                                      {tokenDisplayName(tk)}
                                    </span>
                                    <span
                                      className="mb-st-badge"
                                      style={{
                                        color: TOKEN_TYPE_COLORS[tk.type],
                                        border: `1px solid ${TOKEN_TYPE_COLORS[tk.type]}55`
                                      }}
                                    >
                                      {TOKEN_TYPE_LABELS[tk.type]}
                                    </span>
                                    <span
                                      className="mb-st-badge"
                                      style={{
                                        background:
                                          tk.visible !== false
                                            ? "rgba(16,185,129,.16)"
                                            : "rgba(245,158,11,.18)",
                                        color: tk.visible !== false ? "#6ee7b7" : "#fcd34d"
                                      }}
                                    >
                                      {tk.visible !== false ? "표시 중" : "숨김(집어넣기)"}
                                    </span>
                                    {tk.locked && (
                                      <span className="mb-st-badge" title="위치 고정됨">
                                        {"\u{1F512}"} 위치고정
                                      </span>
                                    )}
                                    {tk.freezed && (
                                      <span className="mb-st-badge" title="크기 고정됨">
                                        {"\u{1F4D0}"} 크기고정
                                      </span>
                                    )}
                                  </div>
                                  <div style={{ fontSize: "11px", color: "#64748b", marginTop: "2px" }}>
                                    ID: {tk.id.slice(0, 10)} · 좌표: ({Math.round(tk.x)}, {Math.round(tk.y)}) ·{" "}
                                    {tk.type === "roomItem"
                                      ? "memo 필드"
                                      : tk.type === "roomCharacter"
                                        ? "@tags 파라미터"
                                        : "text 필드"}
                                  </div>
                                </div>
                              </div>

                              {/* 개별 토큰 빠른 조작 버튼 */}
                              <div style={{ display: "flex", gap: "5px", flexShrink: 0 }}>
                                {tk.visible !== false && (
                                  <button
                                    className="mb-st-btn"
                                    style={{ padding: "4px 8px", fontSize: "11.5px" }}
                                    onClick={() => handleBulkManipulateTokens([tk], "select", true)}
                                    title="보드에서 이 토큰 선택"
                                  >
                                    {"\u{1F3AF}"} 선택
                                  </button>
                                )}
                                {(tk.type === "roomItem" || tk.type === "roomCharacter") && (
                                  <button
                                    className="mb-st-btn"
                                    style={{ padding: "4px 8px", fontSize: "11.5px" }}
                                    onClick={() =>
                                      handleBulkManipulateTokens(
                                        [tk],
                                        tk.visible === false ? "show" : "hide"
                                      )
                                    }
                                  >
                                    {tk.visible === false ? "\u{1F441}\u{FE0F} 나타나기" : "\u{1F648} 숨기기"}
                                  </button>
                                )}
                                {selectedTag && selectedTag !== "__ALL__" && selectedTag !== "__QUERY__" && (
                                  <button
                                    className="mb-st-btn mb-st-btn-danger"
                                    style={{ padding: "4px 8px", fontSize: "11.5px" }}
                                    onClick={() => handleRemoveTagsFromTokens([tk], [selectedTag])}
                                    title={`이 토큰에서 '${selectedTag}' 태그 해제`}
                                  >
                                    태그 해제
                                  </button>
                                )}
                              </div>
                            </div>

                            {/* 보유 태그 칩 목록 & 인라인 태그 추가 */}
                            <div
                              style={{
                                display: "flex",
                                alignItems: "center",
                                flexWrap: "wrap",
                                gap: "5px"
                              }}
                            >
                              {(tk.tags || []).map((tg) => (
                                <span
                                  key={tg}
                                  className="mb-st-badge"
                                  style={{
                                    background:
                                      tg === selectedTag
                                        ? "rgba(56,189,248,.24)"
                                        : "rgba(255,255,255,.08)",
                                    border:
                                      tg === selectedTag
                                        ? "1px solid rgba(56,189,248,.55)"
                                        : "1px solid rgba(255,255,255,.14)",
                                    color: tg === selectedTag ? "#e0f2fe" : "#d1d5db",
                                    gap: "5px",
                                    cursor: "pointer"
                                  }}
                                  onClick={() => setSelectedTag(tg)}
                                  title={`클릭하여 '${tg}' 태그로 이동`}
                                >
                                  <span>{"\u{1F3F7}\u{FE0F}"} {tg}</span>
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation()
                                      void handleRemoveTagsFromTokens([tk], [tg])
                                    }}
                                    title={`'${tg}' 태그 제거`}
                                    style={{
                                      background: "none",
                                      border: "none",
                                      color: "#fca5a5",
                                      cursor: "pointer",
                                      padding: "0 2px",
                                      fontSize: "12px",
                                      lineHeight: 1
                                    }}
                                  >
                                    ×
                                  </button>
                                </span>
                              ))}

                              <div style={{ display: "inline-flex", alignItems: "center", gap: "4px", marginLeft: "4px" }}>
                                <input
                                  className="mb-st-input"
                                  style={{ width: "110px", padding: "3px 7px", fontSize: "11px" }}
                                  value={inlineInput}
                                  onChange={(e) =>
                                    setInlineTokenTagInputs((prev) => ({
                                      ...prev,
                                      [tk.id]: e.target.value
                                    }))
                                  }
                                  onKeyDown={async (e) => {
                                    if (e.key === "Enter" && inlineInput.trim()) {
                                      e.preventDefault()
                                      await handleAddTagsToTokens([tk], inlineInput)
                                      setInlineTokenTagInputs((prev) => ({ ...prev, [tk.id]: "" }))
                                    }
                                  }}
                                  placeholder="+ 태그 추가..."
                                />
                                {inlineInput.trim() && (
                                  <button
                                    className="mb-st-btn mb-st-btn-primary"
                                    style={{ padding: "3px 7px", fontSize: "11px" }}
                                    onClick={async () => {
                                      await handleAddTagsToTokens([tk], inlineInput)
                                      setInlineTokenTagInputs((prev) => ({ ...prev, [tk.id]: "" }))
                                    }}
                                  >
                                    추가
                                  </button>
                                )}
                              </div>
                            </div>
                          </div>
                        )
                      })}
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}

          {/* Footer */}
          <div className="mb-st-footer">
            <span style={{ fontSize: "11.5px", color: "#94a3b8" }}>
              {isLoading
                ? "보드 상태를 불러오는 중..."
                : viewMode === "batch-tags" || activeTab === "tags"
                  ? "태그는 스크린 패널의 memo, 마커 패널의 text에 [#태그] 형식으로 즉시 반영됩니다."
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
              ) : viewMode === "batch-tags" ? (
                <>
                  <button
                    className="mb-st-btn"
                    onClick={() => {
                      setViewMode("manager")
                      setActiveTab("tags")
                    }}
                  >
                    전체 태그 관리 탭으로 이동
                  </button>
                  <button
                    className="mb-st-btn mb-st-btn-primary"
                    onClick={() => setIsOpen(false)}
                  >
                    완료 (닫기)
                  </button>
                </>
              ) : (
                <>
                  <button className="mb-st-btn" onClick={() => refreshFromBoard()}>
                    새로고침
                  </button>
                  <button
                    className="mb-st-btn mb-st-btn-primary"
                    style={
                      hasUnsavedChanges
                        ? {
                          boxShadow: "0 0 0 2px rgba(250,204,21,.55)",
                          borderColor: "#facc15"
                        }
                        : undefined
                    }
                    disabled={isSaving}
                    onClick={() =>
                      persistStore(
                        storeData,
                        "\u{2705} 확장 오브젝트 및 태그 설정이 시나리오 텍스트(#MBH_STRUCTS)에 저장되었습니다."
                      )
                    }
                  >
                    {isSaving
                      ? "저장 중..."
                      : hasUnsavedChanges
                        ? "\u{1F4BE} 변경사항 저장 (미저장)"
                        : "시나리오 텍스트에 저장"}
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
    </>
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
  btn.setAttribute("aria-label", "확장 오브젝트 관리")
  btn.title = "확장 오브젝트 & 보드 관리"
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
