import React, { useEffect, useMemo, useState } from "react"

import { ccf } from "~core/isolated/ccfolia-api"
import {
  BUILTIN_CONTAINER_SCHEMA_ID,
  BUILTIN_DIAL_SCHEMA_ID,
  BUILTIN_FLOATING_TEXT_SCHEMA_ID,
  BUILTIN_GROUP_SCHEMA_ID,
  BUILTIN_INFINITE_BAG_SCHEMA_ID,
  BUILTIN_OVERLAY_SCHEMA_ID,
  BUILTIN_RECORDER_SCHEMA_ID,
  BUILTIN_SUBSCRIBER_SCHEMA_ID,
  EXTENSION_OBJECT_META_LIST,
  EXTENSION_OBJECT_META_MAP,
  isBuiltinLockedSchemaId
} from "~utils/extension-objects"
import { showToast } from "~utils/isolated/toast"
import type {
  BoardStructInstance,
  BoardStructSchema,
  BoardToken,
  ExtensionObjectKind,
  TagFilterExpression
} from "~utils/types"

import {
  collectAvailableTagsPool,
  TagFilterBuilder,
  TOKEN_TYPE_COLORS,
  TOKEN_TYPE_LABELS,
  tokenDisplayName
} from "./shared-ui"

function shortOptionLabel(tk: BoardToken): string {
  const raw = tokenDisplayName(tk)
  const clipped = raw.length > 34 ? `${raw.slice(0, 34)}...` : raw
  return `[${TOKEN_TYPE_LABELS[tk.type]}] ${clipped} (${Math.round(tk.x)}, ${Math.round(tk.y)})`
}

export interface CreateObjectCatalogProps {
  preselectedTokens: BoardToken[]
  allTokensWithHidden: BoardToken[]
  schemas: BoardStructSchema[]
  existingStructs: BoardStructInstance[]
  registeredTags?: string[]
  isSaving: boolean
  onCancel: () => void
  onRequestBoardPick: (label: string, onPick: (picked: BoardToken) => void) => void
  onCreateGroup: (params: {
    name: string
    tokens: BoardToken[]
    syncMovement: boolean
  }) => Promise<void>
  onCreateContainer: (params: {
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
    childTagFilter?: TagFilterExpression
  }) => Promise<void>
  onCreateCustomStruct: (params: {
    schemaId: string
    name: string
    preselectedTokens: BoardToken[]
  }) => void
  onCreateOverlay: (params: {
    name: string
    stickerToken?: BoardToken
    spawnNewSticker?: {
      type: "roomItem" | "roomMarker"
      width: number
      height: number
      x: number
      y: number
    }
    tagFilter?: TagFilterExpression
    targetLabelFilter: string
    copyClickAction: boolean
    offsetX: number
    offsetY: number
  }) => Promise<void>
  onCreateFloatingText: (params: {
    name: string
    panelToken?: BoardToken
    spawnNewPanel?: {
      width: number
      height: number
      x: number
      y: number
    }
    initialText: string
  }) => Promise<void>
  onCreateVariableObject: (params: {
    kind: "subscriber" | "recorder" | "dial"
    name: string
    panelToken?: BoardToken
    spawnNewPanel?: {
      type: "roomItem" | "roomMarker"
      width: number
      height: number
      x: number
      y: number
    }
    variableLabel: string
  }) => Promise<void>
  onCreateInfiniteBag: (params: {
    name: string
    mode: "single" | "pool"
    outputType: "roomItem" | "roomMarker"
    sourceToken?: BoardToken
    spawnNew?: {
      width: number
      height: number
      x: number
      y: number
      memo: string
    }
  }) => Promise<void>
  onOpenCustomSchemaTab: () => void
}

export function CreateObjectCatalog(props: CreateObjectCatalogProps) {
  const {
    preselectedTokens,
    allTokensWithHidden,
    schemas,
    existingStructs,
    registeredTags,
    isSaving,
    onCancel,
    onRequestBoardPick,
    onCreateGroup,
    onCreateContainer,
    onCreateOverlay,
    onCreateFloatingText,
    onCreateVariableObject,
    onCreateInfiniteBag,
    onCreateCustomStruct,
    onOpenCustomSchemaTab
  } = props

  const customSchemas = useMemo(
    () => schemas.filter((sc) => !isBuiltinLockedSchemaId(sc.id)),
    [schemas]
  )

  const defaultKind: ExtensionObjectKind = useMemo(() => {
    if (preselectedTokens.length >= 2) return "group"
    if (
      preselectedTokens.length === 1 &&
      (preselectedTokens[0].type === "roomItem" || preselectedTokens[0].type === "roomMarker")
    ) {
      return "container"
    }
    return "container"
  }, [preselectedTokens])

  const [selectedKind, setSelectedKind] = useState<ExtensionObjectKind>(defaultKind)

  // Group draft
  const groupCount = existingStructs.filter((s) => s.schemaId === BUILTIN_GROUP_SCHEMA_ID).length
  const [groupName, setGroupName] = useState(`그룹 ${groupCount + 1}`)
  const [groupTokens, setGroupTokens] = useState<BoardToken[]>(preselectedTokens)
  const [groupSyncMove, setGroupSyncMove] = useState(true)
  const [groupDropdownId, setGroupDropdownId] = useState("")

  // Container draft
  const containerCount = existingStructs.filter(
    (s) => s.schemaId === BUILTIN_CONTAINER_SCHEMA_ID || s.kind === "container"
  ).length
  const [containerName, setContainerName] = useState(`트레이 ${containerCount + 1}`)
  const [containerSourceMode, setContainerSourceMode] = useState<"existing" | "spawn_new">(
    preselectedTokens.some((t) => t.type === "roomItem" || t.type === "roomMarker")
      ? "existing"
      : "spawn_new"
  )
  const [containerToken, setContainerToken] = useState<BoardToken | null>(
    preselectedTokens.find((t) => t.type === "roomItem" || t.type === "roomMarker") || null
  )
  const [newPanelType, setNewPanelType] = useState<"roomItem" | "roomMarker">("roomMarker")
  const [newPanelW, setNewPanelW] = useState<number>(10)
  const [newPanelH, setNewPanelH] = useState<number>(6)
  const [newPanelX, setNewPanelX] = useState<number>(0)
  const [newPanelY, setNewPanelY] = useState<number>(0)
  const [containerOffsetTop, setContainerOffsetTop] = useState<number>(0)
  const [containerTagFilter, setContainerTagFilter] = useState<TagFilterExpression | undefined>(
    undefined
  )

  // Custom struct draft
  const [customSchemaId, setCustomSchemaId] = useState<string>(customSchemas[0]?.id || "")
  const [customName, setCustomName] = useState<string>("")

  // Overlay (Sticker) draft
  const overlayCount = existingStructs.filter(
    (s) => s.schemaId === BUILTIN_OVERLAY_SCHEMA_ID || s.kind === "overlay"
  ).length
  const [overlayName, setOverlayName] = useState(`스티커 ${overlayCount + 1}`)
  const [overlaySourceMode, setOverlaySourceMode] = useState<"existing" | "spawn_new">(
    preselectedTokens.some((t) => t.type === "roomItem" || t.type === "roomMarker")
      ? "existing"
      : "spawn_new"
  )
  const [overlayToken, setOverlayToken] = useState<BoardToken | null>(
    preselectedTokens.find((t) => t.type === "roomItem" || t.type === "roomMarker") || null
  )
  const [overlaySpawnType, setOverlaySpawnType] = useState<"roomItem" | "roomMarker">("roomItem")
  const [overlaySpawnW, setOverlaySpawnW] = useState<number>(2)
  const [overlaySpawnH, setOverlaySpawnH] = useState<number>(2)
  const [overlaySpawnX, setOverlaySpawnX] = useState<number>(0)
  const [overlaySpawnY, setOverlaySpawnY] = useState<number>(0)
  const [overlayTagFilter, setOverlayTagFilter] = useState<TagFilterExpression | undefined>(
    undefined
  )
  const [overlayLabelFilter, setOverlayLabelFilter] = useState("")
  const [overlayCopyAction, setOverlayCopyAction] = useState(true)
  const [overlayOffsetX, setOverlayOffsetX] = useState<number>(0)
  const [overlayOffsetY, setOverlayOffsetY] = useState<number>(0)

  // Floating Text draft
  const floatingTextCount = existingStructs.filter(
    (s) => s.schemaId === BUILTIN_FLOATING_TEXT_SCHEMA_ID || s.kind === "floating_text"
  ).length
  const [ftName, setFtName] = useState(`라벨 ${floatingTextCount + 1}`)
  const [ftSourceMode, setFtSourceMode] = useState<"existing" | "spawn_new">(
    preselectedTokens.some((t) => t.type === "roomItem") ? "existing" : "spawn_new"
  )
  const [ftToken, setFtToken] = useState<BoardToken | null>(
    preselectedTokens.find((t) => t.type === "roomItem") || null
  )
  const [ftSpawnW, setFtSpawnW] = useState<number>(4)
  const [ftSpawnH, setFtSpawnH] = useState<number>(2)
  const [ftSpawnX, setFtSpawnX] = useState<number>(0)
  const [ftSpawnY, setFtSpawnY] = useState<number>(0)
  const [ftInitialText, setFtInitialText] = useState<string>(
    preselectedTokens.find((t) => t.type === "roomItem")?.ownerName || ""
  )

  // Variable objects (subscriber / recorder / dial) draft
  const [varObjName, setVarObjName] = useState<string>("")
  const [varObjSourceMode, setVarObjSourceMode] = useState<"existing" | "spawn_new">("existing")
  const [varObjToken, setVarObjToken] = useState<BoardToken | null>(null)
  const [varObjSpawnType, setVarObjSpawnType] = useState<"roomItem" | "roomMarker">("roomItem")
  const [varObjSpawnW, setVarObjSpawnW] = useState<number>(3)
  const [varObjSpawnH, setVarObjSpawnH] = useState<number>(3)
  const [varObjSpawnX, setVarObjSpawnX] = useState<number>(0)
  const [varObjSpawnY, setVarObjSpawnY] = useState<number>(0)
  const [varObjVarLabel, setVarObjVarLabel] = useState<string>("")

  // Infinite Bag draft
  const infiniteBagCount = existingStructs.filter(
    (s) => s.schemaId === BUILTIN_INFINITE_BAG_SCHEMA_ID || s.kind === "infinite_bag"
  ).length
  const [bagName, setBagName] = useState<string>(`무한 가방 ${infiniteBagCount + 1}`)
  const [bagMode, setBagMode] = useState<"single" | "pool">("single")
  const firstPreselectedBagToken =
    preselectedTokens.find((t) => t.type === "roomItem" || t.type === "roomMarker") || null
  const [bagOutputType, setBagOutputType] = useState<"roomItem" | "roomMarker">(
    firstPreselectedBagToken?.type === "roomMarker" ? "roomMarker" : "roomItem"
  )
  const [bagSourceMode, setBagSourceMode] = useState<"existing" | "spawn_new">(
    firstPreselectedBagToken ? "existing" : "spawn_new"
  )
  const [bagToken, setBagToken] = useState<BoardToken | null>(firstPreselectedBagToken)
  const [bagSpawnW, setBagSpawnW] = useState<number>(2)
  const [bagSpawnH, setBagSpawnH] = useState<number>(2)
  const [bagSpawnX, setBagSpawnX] = useState<number>(0)
  const [bagSpawnY, setBagSpawnY] = useState<number>(0)
  const [bagSpawnMemo, setBagSpawnMemo] = useState<string>("")

  useEffect(() => {
    if (
      selectedKind !== "subscriber" &&
      selectedKind !== "recorder" &&
      selectedKind !== "dial"
    ) {
      return
    }
    const meta = EXTENSION_OBJECT_META_MAP[selectedKind]
    const schemaId =
      selectedKind === "subscriber"
        ? BUILTIN_SUBSCRIBER_SCHEMA_ID
        : selectedKind === "recorder"
          ? BUILTIN_RECORDER_SCHEMA_ID
          : BUILTIN_DIAL_SCHEMA_ID
    const count = existingStructs.filter(
      (s) => s.schemaId === schemaId || s.kind === selectedKind
    ).length
    const allowed = new Set(meta.supportedTokenTypes)
    const preMatch = preselectedTokens.find((t) => allowed.has(t.type)) || null
    setVarObjToken(preMatch)
    setVarObjSourceMode(preMatch ? "existing" : "spawn_new")
    setVarObjSpawnType("roomItem")
    setVarObjName(
      preMatch?.label ? `${preMatch.label} ${meta.shortLabel}` : `${meta.shortLabel} ${count + 1}`
    )
  }, [selectedKind, existingStructs, preselectedTokens])

  const availableTags = useMemo(
    () => collectAvailableTagsPool(registeredTags, existingStructs, allTokensWithHidden),
    [registeredTags, existingStructs, allTokensWithHidden]
  )

  useEffect(() => {
    setSelectedKind(defaultKind)
    setGroupTokens(preselectedTokens)
    const firstPanel = preselectedTokens.find(
      (t) => t.type === "roomItem" || t.type === "roomMarker"
    )
    if (firstPanel) {
      setContainerToken(firstPanel)
      setContainerSourceMode("existing")
      setOverlayToken(firstPanel)
      setOverlaySourceMode("existing")
      if (firstPanel.label) {
        setContainerName(`${firstPanel.label} 트레이`)
        setOverlayName(`${firstPanel.label} 스티커`)
      }
    }
    const firstRoomItem = preselectedTokens.find((t) => t.type === "roomItem")
    if (firstRoomItem) {
      setFtToken(firstRoomItem)
      setFtSourceMode("existing")
      if (firstRoomItem.ownerName) {
        setFtInitialText(firstRoomItem.ownerName)
      }
      if (firstRoomItem.label) {
        setFtName(`${firstRoomItem.label} 라벨`)
      }
    }
    if (firstPanel) {
      setBagToken(firstPanel)
      setBagSourceMode("existing")
      setBagOutputType(firstPanel.type === "roomMarker" ? "roomMarker" : "roomItem")
      if (firstPanel.label) {
        setBagName(`${firstPanel.label} 무한 가방`)
      }
    }
  }, [defaultKind, preselectedTokens])

  useEffect(() => {
    if (!customSchemaId && customSchemas.length > 0) {
      setCustomSchemaId(customSchemas[0].id)
    }
  }, [customSchemas, customSchemaId])

  const readyMetas = useMemo(
    () => EXTENSION_OBJECT_META_LIST.filter((m) => m.implemented),
    []
  )
  const upcomingMetas = useMemo(
    () => EXTENSION_OBJECT_META_LIST.filter((m) => !m.implemented),
    []
  )

  const handleImportBoardSelectionForGroup = async () => {
    try {
      const state = await ccf.getReduxState()
      const selectedObjects: Array<{ selectType: string; id: string }> =
        state?.app?.state?.selectedObjects || []
      if (selectedObjects.length === 0) {
        showToast("\u{2139}\u{FE0F} 현재 보드에서 선택된 토큰이 없습니다.")
        return
      }
      const idSet = new Set(selectedObjects.map((o) => o.id))
      const matched = allTokensWithHidden.filter((t) => idSet.has(t.id))
      setGroupTokens((prev) => {
        const map = new Map(prev.map((x) => [x.id, x]))
        for (const m of matched) map.set(m.id, m)
        return Array.from(map.values())
      })
    } catch {
      showToast("\u{2757} 보드 선택 상태를 읽지 못했습니다.")
    }
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "12px", minWidth: 0 }}>
      {/* 헤더 */}
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: "8px"
        }}
      >
        <div style={{ fontSize: "15px", fontWeight: 800, color: "#f8fafc" }}>
          새 확장 오브젝트 만들기
        </div>
        <button type="button" className="mb-st-btn" onClick={onCancel}>
          ← 목록으로
        </button>
      </div>

      {/* 오브젝트 종류 선택 카드 */}
      <div
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(3, 1fr)",
          gap: "8px",
          minWidth: 0
        }}
      >
        {readyMetas.map((meta) => {
          const active = selectedKind === meta.kind
          return (
            <button
              key={meta.kind}
              type="button"
              onClick={() => setSelectedKind(meta.kind)}
              style={{
                textAlign: "left",
                padding: "10px 12px",
                borderRadius: "9px",
                cursor: "pointer",
                background: active ? "rgba(37,99,235,.18)" : "#20242e",
                border: active ? `1.5px solid ${meta.color}` : "1px solid rgba(255,255,255,.09)",
                color: "#f1f5f9",
                display: "flex",
                flexDirection: "column",
                gap: "4px",
                minWidth: 0,
                transition: "all .14s"
              }}
            >
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "6px" }}>
                <span style={{ fontWeight: 700, fontSize: "13px", color: meta.color }}>
                  {meta.icon} {meta.label}
                </span>
                {active && (
                  <span
                    className="mb-st-badge"
                    style={{ background: "rgba(59,130,246,.3)", color: "#bfdbfe", fontSize: "10px" }}
                  >
                    선택됨
                  </span>
                )}
              </div>
              <div style={{ fontSize: "11px", color: "#94a3b8", lineHeight: 1.35 }}>
                {meta.description}
              </div>
            </button>
          )
        })}
      </div>

      {/* 그룹 생성 폼 */}
      {selectedKind === "group" && (
        <div className="mb-st-card" style={{ gap: "10px", borderColor: "rgba(56,189,248,.38)" }}>
          <div style={{ display: "grid", gridTemplateColumns: "1fr auto", gap: "10px", alignItems: "end" }}>
            <div>
              <label style={{ display: "block", fontSize: "11.5px", color: "#94a3b8", marginBottom: "4px" }}>
                그룹 이름
              </label>
              <input
                className="mb-st-input"
                style={{ width: "100%" }}
                value={groupName}
                onChange={(e) => setGroupName(e.target.value)}
                placeholder="예: 마차 세트"
              />
            </div>

            <label
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: "6px",
                fontSize: "12px",
                cursor: "pointer",
                padding: "7px 10px",
                borderRadius: "7px",
                background: "rgba(255,255,255,.04)",
                border: "1px solid rgba(255,255,255,.1)"
              }}
            >
              <input
                type="checkbox"
                checked={groupSyncMove}
                onChange={(e) => setGroupSyncMove(e.target.checked)}
              />
              <span>{"\u{1F6D7}"} 연동 이동</span>
            </label>
          </div>

          <div style={{ display: "flex", gap: "6px", flexWrap: "wrap", alignItems: "center", minWidth: 0 }}>
            <button
              type="button"
              className="mb-st-btn mb-st-btn-pick"
              onClick={() =>
                onRequestBoardPick("그룹에 추가할 보드 토큰 클릭", (picked) => {
                  setGroupTokens((prev) =>
                    prev.some((t) => t.id === picked.id) ? prev : [...prev, picked]
                  )
                })
              }
            >
              {"\u{1F3AF}"} 보드 클릭 추가
            </button>
            <button
              type="button"
              className="mb-st-btn"
              onClick={() => void handleImportBoardSelectionForGroup()}
            >
              + 현재 보드 선택 불러오기
            </button>

            <select
              className="mb-st-select"
              style={{ flex: 1, width: 0, minWidth: "140px", fontSize: "12px", padding: "5px 8px" }}
              value={groupDropdownId}
              onChange={(e) => {
                const tid = e.target.value
                setGroupDropdownId("")
                const found = allTokensWithHidden.find((t) => t.id === tid)
                if (found && !groupTokens.some((x) => x.id === found.id)) {
                  setGroupTokens((prev) => [...prev, found])
                }
              }}
            >
              <option value="">+ 목록에서 토큰 추가...</option>
              {allTokensWithHidden
                .filter((t) => !groupTokens.some((g) => g.id === t.id))
                .map((tk) => (
                  <option key={tk.id} value={tk.id}>
                    {shortOptionLabel(tk)}
                  </option>
                ))}
            </select>
          </div>

          <div style={{ display: "flex", flexWrap: "wrap", gap: "6px" }}>
            {groupTokens.length < 2 && (
              <span style={{ fontSize: "12px", color: "#94a3b8", width: "100%" }}>
                그룹을 만들려면 2개 이상의 토큰을 선택해주세요. (현재 {groupTokens.length}개)
              </span>
            )}
            {groupTokens.map((tk) => (
              <span
                key={tk.id}
                className="mb-st-badge"
                style={{
                  padding: "4px 9px",
                  gap: "6px",
                  background: "rgba(15,23,42,.7)",
                  border: `1px solid ${TOKEN_TYPE_COLORS[tk.type]}55`,
                  color: "#f1f5f9"
                }}
              >
                <span style={{ color: TOKEN_TYPE_COLORS[tk.type] }}>
                  [{TOKEN_TYPE_LABELS[tk.type]}]
                </span>
                <span>{tokenDisplayName(tk)}</span>
                <button
                  type="button"
                  onClick={() => setGroupTokens((prev) => prev.filter((x) => x.id !== tk.id))}
                  style={{
                    background: "none",
                    border: "none",
                    color: "#fca5a5",
                    cursor: "pointer",
                    padding: 0,
                    fontSize: "12px"
                  }}
                >
                  ×
                </button>
              </span>
            ))}
          </div>

          <div style={{ display: "flex", justifyContent: "flex-end", gap: "8px" }}>
            <button type="button" className="mb-st-btn" onClick={onCancel}>
              취소
            </button>
            <button
              type="button"
              className="mb-st-btn mb-st-btn-primary"
              disabled={isSaving || groupTokens.length < 2}
              onClick={() =>
                void onCreateGroup({
                  name: groupName.trim() || `그룹 ${groupCount + 1}`,
                  tokens: groupTokens,
                  syncMovement: groupSyncMove
                })
              }
            >
              그룹 생성 ({groupTokens.length}개)
            </button>
          </div>
        </div>
      )}

      {/* 트레이 생성 폼 */}
      {selectedKind === "container" && (
        <div className="mb-st-card" style={{ gap: "10px", borderColor: "rgba(52,211,153,.38)" }}>
          <div style={{ display: "grid", gridTemplateColumns: "1.5fr 1fr", gap: "10px" }}>
            <div>
              <label style={{ display: "block", fontSize: "11.5px", color: "#94a3b8", marginBottom: "4px" }}>
                트레이 이름
              </label>
              <input
                className="mb-st-input"
                style={{ width: "100%" }}
                value={containerName}
                onChange={(e) => setContainerName(e.target.value)}
                placeholder="예: 버프 슬롯 트레이"
              />
            </div>
            <div>
              <label style={{ display: "block", fontSize: "11.5px", color: "#94a3b8", marginBottom: "4px" }}>
                상단 여백 (칸)
              </label>
              <input
                type="number"
                min={0}
                step={0.5}
                className="mb-st-input"
                style={{ width: "100%" }}
                value={containerOffsetTop}
                onChange={(e) => setContainerOffsetTop(Math.max(0, Number(e.target.value) || 0))}
              />
            </div>
          </div>

          <div style={{ display: "flex", gap: "6px" }}>
            <button
              type="button"
              className="mb-st-btn"
              style={{
                flex: 1,
                borderColor: containerSourceMode === "spawn_new" ? "rgba(52,211,153,.55)" : undefined,
                background: containerSourceMode === "spawn_new" ? "rgba(16,185,129,.16)" : undefined,
                color: containerSourceMode === "spawn_new" ? "#a7f3d0" : undefined
              }}
              onClick={() => setContainerSourceMode("spawn_new")}
            >
              {"\u{2728}"} 새 트레이 패널을 보드에 즉시 생성
            </button>
            <button
              type="button"
              className="mb-st-btn"
              style={{
                flex: 1,
                borderColor: containerSourceMode === "existing" ? "rgba(52,211,153,.55)" : undefined,
                background: containerSourceMode === "existing" ? "rgba(16,185,129,.16)" : undefined,
                color: containerSourceMode === "existing" ? "#a7f3d0" : undefined
              }}
              onClick={() => setContainerSourceMode("existing")}
            >
              {"\u{1F3AF}"} 기존 패널에 연결
            </button>
          </div>

          {containerSourceMode === "spawn_new" ? (
            <div style={{ display: "grid", gridTemplateColumns: "1.3fr repeat(4, 1fr)", gap: "8px" }}>
              <div>
                <label style={{ display: "block", fontSize: "11px", color: "#94a3b8", marginBottom: "3px" }}>
                  패널 종류
                </label>
                <select
                  className="mb-st-select"
                  style={{ width: "100%", fontSize: "12px" }}
                  value={newPanelType}
                  onChange={(e) => setNewPanelType(e.target.value as "roomItem" | "roomMarker")}
                >
                  <option value="roomMarker">마커 패널</option>
                  <option value="roomItem">스크린 패널</option>
                </select>
              </div>
              <div>
                <label style={{ display: "block", fontSize: "11px", color: "#94a3b8", marginBottom: "3px" }}>
                  가로(칸)
                </label>
                <input
                  type="number"
                  min={1}
                  className="mb-st-input"
                  style={{ width: "100%" }}
                  value={newPanelW}
                  onChange={(e) => setNewPanelW(Math.max(1, Number(e.target.value) || 10))}
                />
              </div>
              <div>
                <label style={{ display: "block", fontSize: "11px", color: "#94a3b8", marginBottom: "3px" }}>
                  세로(칸)
                </label>
                <input
                  type="number"
                  min={1}
                  className="mb-st-input"
                  style={{ width: "100%" }}
                  value={newPanelH}
                  onChange={(e) => setNewPanelH(Math.max(1, Number(e.target.value) || 6))}
                />
              </div>
              <div>
                <label style={{ display: "block", fontSize: "11px", color: "#94a3b8", marginBottom: "3px" }}>
                  X 좌표
                </label>
                <input
                  type="number"
                  className="mb-st-input"
                  style={{ width: "100%" }}
                  value={newPanelX}
                  onChange={(e) => setNewPanelX(Number(e.target.value) || 0)}
                />
              </div>
              <div>
                <label style={{ display: "block", fontSize: "11px", color: "#94a3b8", marginBottom: "3px" }}>
                  Y 좌표
                </label>
                <input
                  type="number"
                  className="mb-st-input"
                  style={{ width: "100%" }}
                  value={newPanelY}
                  onChange={(e) => setNewPanelY(Number(e.target.value) || 0)}
                />
              </div>
            </div>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: "6px", minWidth: 0 }}>
              <div style={{ display: "flex", gap: "6px", alignItems: "center", minWidth: 0 }}>
                <select
                  className="mb-st-select"
                  style={{ flex: 1, width: 0, fontSize: "12px" }}
                  value={containerToken?.id || ""}
                  onChange={(e) => {
                    const found = allTokensWithHidden.find((t) => t.id === e.target.value) || null
                    setContainerToken(found)
                  }}
                >
                  <option value="">-- 트레이 기준 패널 선택 (스크린/마커) --</option>
                  {allTokensWithHidden
                    .filter((t) => t.type === "roomItem" || t.type === "roomMarker")
                    .map((tk) => (
                      <option key={tk.id} value={tk.id}>
                        {shortOptionLabel(tk)}
                      </option>
                    ))}
                </select>
                <button
                  type="button"
                  className="mb-st-btn mb-st-btn-pick"
                  onClick={() =>
                    onRequestBoardPick("트레이 기준 패널(스크린/마커) 클릭", (picked) => {
                      if (picked.type !== "roomItem" && picked.type !== "roomMarker") {
                        showToast("\u{2757} 스크린 패널 또는 마커 패널만 트레이로 지정할 수 있습니다.")
                        return
                      }
                      setContainerToken(picked)
                    })
                  }
                >
                  {"\u{1F3AF}"} 보드에서 클릭
                </button>
              </div>
              {containerToken && (
                <div style={{ fontSize: "11.5px", color: "#a7f3d0" }}>
                  선택됨: <b>{tokenDisplayName(containerToken)}</b> ({TOKEN_TYPE_LABELS[containerToken.type]})
                </div>
              )}
            </div>
          )}

          <TagFilterBuilder
            label="수용할 토큰 태그 필터 (선택)"
            value={containerTagFilter}
            availableTags={availableTags}
            onChange={setContainerTagFilter}
          />

          <div style={{ display: "flex", justifyContent: "flex-end", gap: "8px" }}>
            <button type="button" className="mb-st-btn" onClick={onCancel}>
              취소
            </button>
            <button
              type="button"
              className="mb-st-btn mb-st-btn-primary"
              disabled={isSaving || (containerSourceMode === "existing" && !containerToken)}
              onClick={() =>
                void onCreateContainer({
                  name: containerName.trim() || `트레이 ${containerCount + 1}`,
                  panelToken: containerSourceMode === "existing" ? containerToken || undefined : undefined,
                  spawnNewPanel:
                    containerSourceMode === "spawn_new"
                      ? {
                        type: newPanelType,
                        width: newPanelW,
                        height: newPanelH,
                        x: newPanelX,
                        y: newPanelY
                      }
                      : undefined,
                  autoArrangeOnDrop: true,
                  offsetTop: containerOffsetTop,
                  childTagFilter: containerTagFilter
                })
              }
            >
              {containerSourceMode === "spawn_new" ? "이미지 선택 후 트레이 생성..." : "트레이 생성"}
            </button>
          </div>
        </div>
      )}

      {/* 스티커 생성 폼 */}
      {selectedKind === "overlay" && (
        <div className="mb-st-card" style={{ gap: "10px", borderColor: "rgba(192,132,252,.38)" }}>
          <div>
            <label style={{ display: "block", fontSize: "11.5px", color: "#94a3b8", marginBottom: "4px" }}>
              스티커 이름
            </label>
            <input
              className="mb-st-input"
              style={{ width: "100%" }}
              value={overlayName}
              onChange={(e) => setOverlayName(e.target.value)}
              placeholder="예: 기절 마커 스티커"
            />
          </div>

          <div style={{ display: "flex", gap: "6px" }}>
            <button
              type="button"
              className="mb-st-btn"
              style={{
                flex: 1,
                borderColor: overlaySourceMode === "spawn_new" ? "rgba(192,132,252,.55)" : undefined,
                background: overlaySourceMode === "spawn_new" ? "rgba(168,85,247,.16)" : undefined,
                color: overlaySourceMode === "spawn_new" ? "#e9d5ff" : undefined
              }}
              onClick={() => setOverlaySourceMode("spawn_new")}
            >
              {"\u{2728}"} 새 스티커 토큰을 보드에 즉시 생성
            </button>
            <button
              type="button"
              className="mb-st-btn"
              style={{
                flex: 1,
                borderColor: overlaySourceMode === "existing" ? "rgba(192,132,252,.55)" : undefined,
                background: overlaySourceMode === "existing" ? "rgba(168,85,247,.16)" : undefined,
                color: overlaySourceMode === "existing" ? "#e9d5ff" : undefined
              }}
              onClick={() => setOverlaySourceMode("existing")}
            >
              {"\u{1F3AF}"} 기존 토큰에 연결
            </button>
          </div>

          {overlaySourceMode === "spawn_new" ? (
            <div style={{ display: "grid", gridTemplateColumns: "1.4fr repeat(4, 1fr)", gap: "8px" }}>
              <div>
                <label style={{ display: "block", fontSize: "11px", color: "#94a3b8", marginBottom: "3px" }}>
                  스티커 종류
                </label>
                <select
                  className="mb-st-select"
                  style={{ width: "100%", fontSize: "12px" }}
                  value={overlaySpawnType}
                  onChange={(e) =>
                    setOverlaySpawnType(e.target.value as "roomItem" | "roomMarker")
                  }
                >
                  <option value="roomItem">스크린 패널</option>
                  <option value="roomMarker">마커 패널</option>
                </select>
              </div>
              <div>
                <label style={{ display: "block", fontSize: "11px", color: "#94a3b8", marginBottom: "3px" }}>
                  가로(칸)
                </label>
                <input
                  type="number"
                  min={1}
                  className="mb-st-input"
                  style={{ width: "100%" }}
                  value={overlaySpawnW}
                  onChange={(e) => setOverlaySpawnW(Math.max(1, Number(e.target.value) || 2))}
                />
              </div>
              <div>
                <label style={{ display: "block", fontSize: "11px", color: "#94a3b8", marginBottom: "3px" }}>
                  세로(칸)
                </label>
                <input
                  type="number"
                  min={1}
                  className="mb-st-input"
                  style={{ width: "100%" }}
                  value={overlaySpawnH}
                  onChange={(e) => setOverlaySpawnH(Math.max(1, Number(e.target.value) || 2))}
                />
              </div>
              <div>
                <label style={{ display: "block", fontSize: "11px", color: "#94a3b8", marginBottom: "3px" }}>
                  X 좌표
                </label>
                <input
                  type="number"
                  className="mb-st-input"
                  style={{ width: "100%" }}
                  value={overlaySpawnX}
                  onChange={(e) => setOverlaySpawnX(Number(e.target.value) || 0)}
                />
              </div>
              <div>
                <label style={{ display: "block", fontSize: "11px", color: "#94a3b8", marginBottom: "3px" }}>
                  Y 좌표
                </label>
                <input
                  type="number"
                  className="mb-st-input"
                  style={{ width: "100%" }}
                  value={overlaySpawnY}
                  onChange={(e) => setOverlaySpawnY(Number(e.target.value) || 0)}
                />
              </div>
            </div>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: "6px", minWidth: 0 }}>
              <div style={{ display: "flex", gap: "6px", alignItems: "center", minWidth: 0 }}>
                <select
                  className="mb-st-select"
                  style={{ flex: 1, width: 0, fontSize: "12px" }}
                  value={overlayToken?.id || ""}
                  onChange={(e) => {
                    const found = allTokensWithHidden.find((t) => t.id === e.target.value) || null
                    setOverlayToken(found)
                  }}
                >
                  <option value="">-- 스티커 본체로 쓸 스크린/마커 선택 --</option>
                  {allTokensWithHidden
                    .filter((t) => t.type === "roomItem" || t.type === "roomMarker")
                    .map((tk) => (
                      <option key={tk.id} value={tk.id}>
                        {shortOptionLabel(tk)}
                      </option>
                    ))}
                </select>
                <button
                  type="button"
                  className="mb-st-btn mb-st-btn-pick"
                  onClick={() =>
                    onRequestBoardPick("스티커 본체로 사용할 스크린/마커 클릭", (picked) => {
                      if (picked.type !== "roomItem" && picked.type !== "roomMarker") {
                        showToast("\u{2757} 스크린 패널 또는 마커 패널만 스티커로 지정할 수 있습니다.")
                        return
                      }
                      setOverlayToken(picked)
                    })
                  }
                >
                  {"\u{1F3AF}"} 보드에서 클릭
                </button>
              </div>
              {overlayToken && (
                <div style={{ fontSize: "11.5px", color: "#e9d5ff" }}>
                  선택됨: <b>{tokenDisplayName(overlayToken)}</b> ({TOKEN_TYPE_LABELS[overlayToken.type]})
                </div>
              )}
            </div>
          )}

          <TagFilterBuilder
            label="자동 부착 허용 태그 필터 (선택)"
            value={overlayTagFilter}
            availableTags={availableTags}
            onChange={setOverlayTagFilter}
          />

          <div style={{ display: "grid", gridTemplateColumns: "1.4fr 1fr 1fr", gap: "8px" }}>
            <div>
              <label style={{ display: "block", fontSize: "11.5px", color: "#94a3b8", marginBottom: "4px" }}>
                타겟 이름 필터 (선택)
              </label>
              <input
                className="mb-st-input"
                style={{ width: "100%", fontSize: "12px" }}
                value={overlayLabelFilter}
                onChange={(e) => setOverlayLabelFilter(e.target.value)}
                placeholder="예: 보스"
              />
            </div>
            <div>
              <label style={{ display: "block", fontSize: "11.5px", color: "#94a3b8", marginBottom: "4px" }}>
                타겟 오프셋 X (칸)
              </label>
              <input
                type="number"
                step={0.5}
                className="mb-st-input"
                style={{ width: "100%", fontSize: "12px" }}
                value={overlayOffsetX}
                onChange={(e) => setOverlayOffsetX(Number(e.target.value) || 0)}
              />
            </div>
            <div>
              <label style={{ display: "block", fontSize: "11.5px", color: "#94a3b8", marginBottom: "4px" }}>
                타겟 오프셋 Y (칸)
              </label>
              <input
                type="number"
                step={0.5}
                className="mb-st-input"
                style={{ width: "100%", fontSize: "12px" }}
                value={overlayOffsetY}
                onChange={(e) => setOverlayOffsetY(Number(e.target.value) || 0)}
              />
            </div>
          </div>

          <label style={{ display: "inline-flex", alignItems: "center", gap: "6px", cursor: "pointer", fontSize: "12px" }}>
            <input
              type="checkbox"
              checked={overlayCopyAction}
              onChange={(e) => setOverlayCopyAction(e.target.checked)}
            />
            <span>타겟 클릭 액션 복사</span>
          </label>

          <div style={{ display: "flex", justifyContent: "flex-end", gap: "8px" }}>
            <button type="button" className="mb-st-btn" onClick={onCancel}>
              취소
            </button>
            <button
              type="button"
              className="mb-st-btn mb-st-btn-primary"
              disabled={isSaving || (overlaySourceMode === "existing" && !overlayToken)}
              onClick={() =>
                void onCreateOverlay({
                  name: overlayName.trim() || `스티커 ${overlayCount + 1}`,
                  stickerToken: overlaySourceMode === "existing" ? overlayToken || undefined : undefined,
                  spawnNewSticker:
                    overlaySourceMode === "spawn_new"
                      ? {
                        type: overlaySpawnType,
                        width: overlaySpawnW,
                        height: overlaySpawnH,
                        x: overlaySpawnX,
                        y: overlaySpawnY
                      }
                      : undefined,
                  tagFilter: overlayTagFilter,
                  targetLabelFilter: overlayLabelFilter.trim(),
                  copyClickAction: overlayCopyAction,
                  offsetX: overlayOffsetX,
                  offsetY: overlayOffsetY
                })
              }
            >
              {overlaySourceMode === "spawn_new" ? "이미지 선택 후 스티커 생성..." : "스티커 생성"}
            </button>
          </div>
        </div>
      )}

      {/* 라벨 생성 폼 */}
      {selectedKind === "floating_text" && (
        <div className="mb-st-card" style={{ gap: "10px", borderColor: "rgba(253,224,71,.38)" }}>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1.4fr", gap: "10px" }}>
            <div>
              <label style={{ display: "block", fontSize: "11.5px", color: "#94a3b8", marginBottom: "4px" }}>
                오브젝트 이름
              </label>
              <input
                className="mb-st-input"
                style={{ width: "100%" }}
                value={ftName}
                onChange={(e) => setFtName(e.target.value)}
                placeholder="예: 구역 이름표"
              />
            </div>
            <div>
              <label style={{ display: "block", fontSize: "11.5px", color: "#94a3b8", marginBottom: "4px" }}>
                초기 라벨 문구 (한 줄)
              </label>
              <input
                className="mb-st-input"
                style={{ width: "100%" }}
                value={ftInitialText}
                onChange={(e) => setFtInitialText(e.target.value)}
                placeholder="비워두면 생성 후 편집 가능"
              />
            </div>
          </div>

          <div style={{ display: "flex", gap: "6px" }}>
            <button
              type="button"
              className="mb-st-btn"
              style={{
                flex: 1,
                borderColor: ftSourceMode === "spawn_new" ? "rgba(253,224,71,.55)" : undefined,
                background: ftSourceMode === "spawn_new" ? "rgba(234,179,8,.16)" : undefined,
                color: ftSourceMode === "spawn_new" ? "#fef08a" : undefined
              }}
              onClick={() => setFtSourceMode("spawn_new")}
            >
              {"\u{2728}"} 새 스크린 토큰을 보드에 즉시 생성
            </button>
            <button
              type="button"
              className="mb-st-btn"
              style={{
                flex: 1,
                borderColor: ftSourceMode === "existing" ? "rgba(253,224,71,.55)" : undefined,
                background: ftSourceMode === "existing" ? "rgba(234,179,8,.16)" : undefined,
                color: ftSourceMode === "existing" ? "#fef08a" : undefined
              }}
              onClick={() => setFtSourceMode("existing")}
            >
              {"\u{1F3AF}"} 기존 스크린 토큰에 연결
            </button>
          </div>

          {ftSourceMode === "spawn_new" ? (
            <div style={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: "8px" }}>
              <div>
                <label style={{ display: "block", fontSize: "11px", color: "#94a3b8", marginBottom: "3px" }}>
                  가로(칸)
                </label>
                <input
                  type="number"
                  min={1}
                  className="mb-st-input"
                  style={{ width: "100%" }}
                  value={ftSpawnW}
                  onChange={(e) => setFtSpawnW(Math.max(1, Number(e.target.value) || 4))}
                />
              </div>
              <div>
                <label style={{ display: "block", fontSize: "11px", color: "#94a3b8", marginBottom: "3px" }}>
                  세로(칸)
                </label>
                <input
                  type="number"
                  min={1}
                  className="mb-st-input"
                  style={{ width: "100%" }}
                  value={ftSpawnH}
                  onChange={(e) => setFtSpawnH(Math.max(1, Number(e.target.value) || 2))}
                />
              </div>
              <div>
                <label style={{ display: "block", fontSize: "11px", color: "#94a3b8", marginBottom: "3px" }}>
                  X 좌표
                </label>
                <input
                  type="number"
                  className="mb-st-input"
                  style={{ width: "100%" }}
                  value={ftSpawnX}
                  onChange={(e) => setFtSpawnX(Number(e.target.value) || 0)}
                />
              </div>
              <div>
                <label style={{ display: "block", fontSize: "11px", color: "#94a3b8", marginBottom: "3px" }}>
                  Y 좌표
                </label>
                <input
                  type="number"
                  className="mb-st-input"
                  style={{ width: "100%" }}
                  value={ftSpawnY}
                  onChange={(e) => setFtSpawnY(Number(e.target.value) || 0)}
                />
              </div>
            </div>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: "6px", minWidth: 0 }}>
              <div style={{ display: "flex", gap: "6px", alignItems: "center", minWidth: 0 }}>
                <select
                  className="mb-st-select"
                  style={{ flex: 1, width: 0, fontSize: "12px" }}
                  value={ftToken?.id || ""}
                  onChange={(e) => {
                    const found = allTokensWithHidden.find((t) => t.id === e.target.value) || null
                    setFtToken(found)
                    if (found?.ownerName && !ftInitialText) {
                      setFtInitialText(found.ownerName)
                    }
                  }}
                >
                  <option value="">-- 라벨을 띄울 스크린 토큰 선택 --</option>
                  {allTokensWithHidden
                    .filter((t) => t.type === "roomItem")
                    .map((tk) => (
                      <option key={tk.id} value={tk.id}>
                        {shortOptionLabel(tk)}
                      </option>
                    ))}
                </select>
                <button
                  type="button"
                  className="mb-st-btn mb-st-btn-pick"
                  onClick={() =>
                    onRequestBoardPick("라벨로 사용할 스크린 토큰 클릭", (picked) => {
                      if (picked.type !== "roomItem") {
                        showToast("\u{2757} 라벨은 스크린 토큰만 지정할 수 있습니다.")
                        return
                      }
                      setFtToken(picked)
                      if (picked.ownerName && !ftInitialText) {
                        setFtInitialText(picked.ownerName)
                      }
                    })
                  }
                >
                  {"\u{1F3AF}"} 보드에서 클릭
                </button>
              </div>
              {ftToken && (
                <div style={{ fontSize: "11.5px", color: "#fef08a" }}>
                  선택됨: <b>{tokenDisplayName(ftToken)}</b> ({TOKEN_TYPE_LABELS[ftToken.type]})
                </div>
              )}
            </div>
          )}

          <div style={{ display: "flex", justifyContent: "flex-end", gap: "8px" }}>
            <button type="button" className="mb-st-btn" onClick={onCancel}>
              취소
            </button>
            <button
              type="button"
              className="mb-st-btn mb-st-btn-primary"
              disabled={isSaving || (ftSourceMode === "existing" && !ftToken)}
              onClick={() =>
                void onCreateFloatingText({
                  name: ftName.trim() || `라벨 ${floatingTextCount + 1}`,
                  panelToken: ftSourceMode === "existing" ? ftToken || undefined : undefined,
                  spawnNewPanel:
                    ftSourceMode === "spawn_new"
                      ? {
                        width: ftSpawnW,
                        height: ftSpawnH,
                        x: ftSpawnX,
                        y: ftSpawnY
                      }
                      : undefined,
                  initialText: ftInitialText
                })
              }
            >
              {ftSourceMode === "spawn_new" ? "이미지 선택 후 라벨 생성..." : "라벨 생성"}
            </button>
          </div>
        </div>
      )}

      {/* 구독자 / 기록자 / 다이얼 생성 폼 */}
      {(selectedKind === "subscriber" ||
        selectedKind === "recorder" ||
        selectedKind === "dial") && (() => {
        const vKind = selectedKind as "subscriber" | "recorder" | "dial"
        const vMeta = EXTENSION_OBJECT_META_MAP[vKind]
        const allowedSet = new Set(vMeta.supportedTokenTypes)
        const candidateTokens = allTokensWithHidden.filter((t) => allowedSet.has(t.type))
        return (
          <div className="mb-st-card" style={{ borderColor: `${vMeta.color}55`, gap: "10px" }}>
            <div style={{ fontSize: "13px", fontWeight: 700, color: vMeta.color }}>
              {vMeta.icon} {vMeta.label} 생성
            </div>

            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "8px" }}>
              <div>
                <label style={{ display: "block", fontSize: "11.5px", color: "#94a3b8", marginBottom: "4px" }}>
                  오브젝트 이름
                </label>
                <input
                  className="mb-st-input"
                  style={{ width: "100%" }}
                  value={varObjName}
                  onChange={(e) => setVarObjName(e.target.value)}
                  placeholder={`${vMeta.shortLabel} 이름`}
                />
              </div>

              <div>
                <label style={{ display: "block", fontSize: "11.5px", color: "#94a3b8", marginBottom: "4px" }}>
                  연결할 방 변수 이름 (선택, 생성 후 캐릭터 스탯 등으로 변경 가능)
                </label>
                <input
                  className="mb-st-input"
                  style={{ width: "100%" }}
                  value={varObjVarLabel}
                  onChange={(e) => setVarObjVarLabel(e.target.value)}
                  placeholder="예: clock_1, 라운드"
                />
              </div>
            </div>

            <div style={{ display: "flex", gap: "8px" }}>
              <button
                type="button"
                className={`mb-st-btn ${varObjSourceMode === "existing" ? "mb-st-btn-primary" : ""}`}
                onClick={() => setVarObjSourceMode("existing")}
              >
                기존 보드 토큰 선택
              </button>
              <button
                type="button"
                className={`mb-st-btn ${varObjSourceMode === "spawn_new" ? "mb-st-btn-primary" : ""}`}
                onClick={() => setVarObjSourceMode("spawn_new")}
              >
                새 패널 토큰 소환
              </button>
            </div>

            {varObjSourceMode === "existing" ? (
              <div style={{ display: "flex", gap: "6px", alignItems: "center" }}>
                <select
                  className="mb-st-select"
                  style={{ flex: 1 }}
                  value={varObjToken?.id || ""}
                  onChange={(e) => {
                    const hit = candidateTokens.find((t) => t.id === e.target.value) || null
                    setVarObjToken(hit)
                  }}
                >
                  <option value="">-- 대상 토큰 선택 --</option>
                  {candidateTokens.map((tk) => (
                    <option key={tk.id} value={tk.id}>
                      {shortOptionLabel(tk)}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  className="mb-st-btn"
                  onClick={() =>
                    onRequestBoardPick(`${vMeta.shortLabel} 기준 토큰을 클릭하세요`, (picked) => {
                      if (!allowedSet.has(picked.type)) {
                        showToast(`\u{2757} 이 종류의 토큰은 ${vMeta.shortLabel}에 사용할 수 없습니다.`)
                        return
                      }
                      setVarObjToken(picked)
                    })
                  }
                >
                  보드에서 클릭 선택
                </button>
              </div>
            ) : (
              <div
                style={{
                  display: "grid",
                  gridTemplateColumns: vKind === "recorder" ? "repeat(4, 1fr)" : "130px repeat(4, 1fr)",
                  gap: "8px"
                }}
              >
                {vKind !== "recorder" && (
                  <div>
                    <label style={{ display: "block", fontSize: "11px", color: "#94a3b8", marginBottom: "3px" }}>
                      패널 종류
                    </label>
                    <select
                      className="mb-st-select"
                      style={{ width: "100%" }}
                      value={varObjSpawnType}
                      onChange={(e) =>
                        setVarObjSpawnType(e.target.value === "roomMarker" ? "roomMarker" : "roomItem")
                      }
                    >
                      <option value="roomItem">스크린 패널</option>
                      <option value="roomMarker">마커 패널</option>
                    </select>
                  </div>
                )}
                <div>
                  <label style={{ display: "block", fontSize: "11px", color: "#94a3b8", marginBottom: "3px" }}>
                    가로(칸)
                  </label>
                  <input
                    type="number"
                    min={1}
                    className="mb-st-input"
                    style={{ width: "100%" }}
                    value={varObjSpawnW}
                    onChange={(e) => setVarObjSpawnW(Math.max(1, Number(e.target.value) || 2))}
                  />
                </div>
                <div>
                  <label style={{ display: "block", fontSize: "11px", color: "#94a3b8", marginBottom: "3px" }}>
                    세로(칸)
                  </label>
                  <input
                    type="number"
                    min={1}
                    className="mb-st-input"
                    style={{ width: "100%" }}
                    value={varObjSpawnH}
                    onChange={(e) => setVarObjSpawnH(Math.max(1, Number(e.target.value) || 2))}
                  />
                </div>
                <div>
                  <label style={{ display: "block", fontSize: "11px", color: "#94a3b8", marginBottom: "3px" }}>
                    X 좌표
                  </label>
                  <input
                    type="number"
                    className="mb-st-input"
                    style={{ width: "100%" }}
                    value={varObjSpawnX}
                    onChange={(e) => setVarObjSpawnX(Number(e.target.value) || 0)}
                  />
                </div>
                <div>
                  <label style={{ display: "block", fontSize: "11px", color: "#94a3b8", marginBottom: "3px" }}>
                    Y 좌표
                  </label>
                  <input
                    type="number"
                    className="mb-st-input"
                    style={{ width: "100%" }}
                    value={varObjSpawnY}
                    onChange={(e) => setVarObjSpawnY(Number(e.target.value) || 0)}
                  />
                </div>
              </div>
            )}

            <div style={{ display: "flex", justifyContent: "flex-end", gap: "8px" }}>
              <button type="button" className="mb-st-btn" onClick={onCancel}>
                취소
              </button>
              <button
                type="button"
                className="mb-st-btn mb-st-btn-primary"
                disabled={isSaving || (varObjSourceMode === "existing" && !varObjToken)}
                onClick={() =>
                  void onCreateVariableObject({
                    kind: vKind,
                    name: varObjName.trim() || vMeta.shortLabel,
                    panelToken: varObjSourceMode === "existing" ? varObjToken || undefined : undefined,
                    spawnNewPanel:
                      varObjSourceMode === "spawn_new"
                        ? {
                            type: vKind === "recorder" ? "roomItem" : varObjSpawnType,
                            width: varObjSpawnW,
                            height: varObjSpawnH,
                            x: varObjSpawnX,
                            y: varObjSpawnY
                          }
                        : undefined,
                    variableLabel: varObjVarLabel
                  })
                }
              >
                {varObjSourceMode === "spawn_new"
                  ? `이미지 선택 후 ${vMeta.shortLabel} 생성...`
                  : `${vMeta.shortLabel} 생성`}
              </button>
            </div>
          </div>
        )
      })()}

      {/* 무한 가방 생성 폼 */}
      {selectedKind === "infinite_bag" && (() => {
        const bagCandidates = allTokensWithHidden.filter(
          (t) => t.type === "roomItem" || t.type === "roomMarker"
        )
        return (
          <div
            className="mb-st-card"
            style={{ borderColor: "rgba(245, 158, 11, 0.4)", gap: "10px" }}
          >
            <div style={{ fontSize: "13px", fontWeight: 700, color: "#fbbf24" }}>
              {"\u{1F392}"} 새 무한 가방 만들기
            </div>

            <div style={{ display: "grid", gridTemplateColumns: "1.2fr 1fr 1fr", gap: "8px" }}>
              <div>
                <label style={{ display: "block", fontSize: "11.5px", color: "#94a3b8", marginBottom: "4px" }}>
                  오브젝트 이름
                </label>
                <input
                  className="mb-st-input"
                  style={{ width: "100%" }}
                  value={bagName}
                  onChange={(e) => setBagName(e.target.value)}
                  placeholder="예: 보급품 가방, 상태이상 마커"
                />
              </div>

              <div>
                <label style={{ display: "block", fontSize: "11.5px", color: "#94a3b8", marginBottom: "4px" }}>
                  초기 동작 모드
                </label>
                <select
                  className="mb-st-select"
                  style={{ width: "100%" }}
                  value={bagMode}
                  onChange={(e) => setBagMode(e.target.value === "pool" ? "pool" : "single")}
                >
                  <option value="single">단일 모드 (10장 고정 유지)</option>
                  <option value="pool">풀(Pool) 모드 (각 1장 · 생성 후 추가 등록)</option>
                </select>
              </div>

              <div>
                <label style={{ display: "block", fontSize: "11.5px", color: "#94a3b8", marginBottom: "4px" }}>
                  배출 토큰 형식
                </label>
                <select
                  className="mb-st-select"
                  style={{ width: "100%" }}
                  value={bagOutputType}
                  onChange={(e) =>
                    setBagOutputType(e.target.value === "roomMarker" ? "roomMarker" : "roomItem")
                  }
                >
                  <option value="roomItem">스크린 패널 (기본)</option>
                  <option value="roomMarker">마커 패널 (뽑기 즉시 변환)</option>
                </select>
              </div>
            </div>

            <div style={{ display: "flex", gap: "8px" }}>
              <button
                type="button"
                className={`mb-st-btn ${bagSourceMode === "existing" ? "mb-st-btn-primary" : ""}`}
                onClick={() => setBagSourceMode("existing")}
              >
                보드의 스크린/마커 패널을 덱으로 변환
              </button>
              <button
                type="button"
                className={`mb-st-btn ${bagSourceMode === "spawn_new" ? "mb-st-btn-primary" : ""}`}
                onClick={() => setBagSourceMode("spawn_new")}
              >
                새 이미지로 가방(덱) 소환
              </button>
            </div>

            {bagSourceMode === "existing" ? (
              <div style={{ display: "flex", gap: "6px", alignItems: "center" }}>
                <select
                  className="mb-st-select"
                  style={{ flex: 1, minWidth: 0 }}
                  value={bagToken?.id || ""}
                  onChange={(e) => {
                    const found = bagCandidates.find((t) => t.id === e.target.value) || null
                    setBagToken(found)
                    if (found) {
                      setBagOutputType(found.type === "roomMarker" ? "roomMarker" : "roomItem")
                    }
                    if (found?.label) {
                      setBagName(`${found.label} 무한 가방`)
                    }
                  }}
                >
                  <option value="">-- 변환할 스크린/마커 토큰 선택 --</option>
                  {bagCandidates.map((tk) => (
                    <option key={tk.id} value={tk.id}>
                      {shortOptionLabel(tk)}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  className="mb-st-btn mb-st-btn-pick"
                  onClick={() =>
                    onRequestBoardPick("무한 가방으로 변환할 스크린/마커 토큰 클릭", (picked) => {
                      if (picked.type !== "roomItem" && picked.type !== "roomMarker") {
                        showToast("\u{2757} 스크린 패널 또는 마커 패널만 무한 가방으로 변환할 수 있습니다.")
                        return
                      }
                      setBagToken(picked)
                      setBagOutputType(picked.type === "roomMarker" ? "roomMarker" : "roomItem")
                      if (picked.label) setBagName(`${picked.label} 무한 가방`)
                    })
                  }
                >
                  {"\u{1F3AF}"} 보드 클릭
                </button>
              </div>
            ) : (
              <div style={{ display: "grid", gridTemplateColumns: "repeat(4, 80px) 1fr", gap: "8px" }}>
                <div>
                  <label style={{ display: "block", fontSize: "11px", color: "#94a3b8", marginBottom: "3px" }}>
                    가로(칸)
                  </label>
                  <input
                    type="number"
                    min={1}
                    className="mb-st-input"
                    style={{ width: "100%" }}
                    value={bagSpawnW}
                    onChange={(e) => setBagSpawnW(Math.max(1, Number(e.target.value) || 2))}
                  />
                </div>
                <div>
                  <label style={{ display: "block", fontSize: "11px", color: "#94a3b8", marginBottom: "3px" }}>
                    세로(칸)
                  </label>
                  <input
                    type="number"
                    min={1}
                    className="mb-st-input"
                    style={{ width: "100%" }}
                    value={bagSpawnH}
                    onChange={(e) => setBagSpawnH(Math.max(1, Number(e.target.value) || 2))}
                  />
                </div>
                <div>
                  <label style={{ display: "block", fontSize: "11px", color: "#94a3b8", marginBottom: "3px" }}>
                    X 좌표
                  </label>
                  <input
                    type="number"
                    className="mb-st-input"
                    style={{ width: "100%" }}
                    value={bagSpawnX}
                    onChange={(e) => setBagSpawnX(Number(e.target.value) || 0)}
                  />
                </div>
                <div>
                  <label style={{ display: "block", fontSize: "11px", color: "#94a3b8", marginBottom: "3px" }}>
                    Y 좌표
                  </label>
                  <input
                    type="number"
                    className="mb-st-input"
                    style={{ width: "100%" }}
                    value={bagSpawnY}
                    onChange={(e) => setBagSpawnY(Number(e.target.value) || 0)}
                  />
                </div>
                <div>
                  <label style={{ display: "block", fontSize: "11px", color: "#94a3b8", marginBottom: "3px" }}>
                    내용물 메모 (선택)
                  </label>
                  <input
                    className="mb-st-input"
                    style={{ width: "100%" }}
                    value={bagSpawnMemo}
                    onChange={(e) => setBagSpawnMemo(e.target.value)}
                    placeholder="뽑힌 토큰에 들어갈 메모"
                  />
                </div>
              </div>
            )}

            <div style={{ display: "flex", justifyContent: "flex-end", gap: "8px" }}>
              <button type="button" className="mb-st-btn" onClick={onCancel}>
                취소
              </button>
              <button
                type="button"
                className="mb-st-btn mb-st-btn-primary"
                disabled={isSaving || (bagSourceMode === "existing" && !bagToken)}
                onClick={() =>
                  void onCreateInfiniteBag({
                    name: bagName.trim() || "무한 가방",
                    mode: bagMode,
                    outputType: bagOutputType,
                    sourceToken: bagSourceMode === "existing" ? bagToken || undefined : undefined,
                    spawnNew:
                      bagSourceMode === "spawn_new"
                        ? {
                            width: bagSpawnW,
                            height: bagSpawnH,
                            x: bagSpawnX,
                            y: bagSpawnY,
                            memo: bagSpawnMemo
                          }
                        : undefined
                  })
                }
              >
                {bagSourceMode === "spawn_new"
                  ? "이미지 선택 후 무한 가방 생성..."
                  : "덱 변환 및 무한 가방 생성"}
              </button>
            </div>
          </div>
        )
      })()}

      {/* 커스텀 구조체 생성 폼 */}
      {selectedKind === "custom" && (
        <div className="mb-st-card" style={{ gap: "10px" }}>
          {customSchemas.length === 0 ? (
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "10px" }}>
              <span style={{ fontSize: "12px", color: "#94a3b8" }}>
                등록된 커스텀 스키마가 없습니다.
              </span>
              <button type="button" className="mb-st-btn mb-st-btn-primary" onClick={onOpenCustomSchemaTab}>
                커스텀 스키마 탭 열기
              </button>
            </div>
          ) : (
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr auto", gap: "8px", alignItems: "end" }}>
              <div>
                <label style={{ display: "block", fontSize: "11.5px", color: "#94a3b8", marginBottom: "4px" }}>
                  커스텀 스키마
                </label>
                <select
                  className="mb-st-select"
                  style={{ width: "100%" }}
                  value={customSchemaId}
                  onChange={(e) => setCustomSchemaId(e.target.value)}
                >
                  {customSchemas.map((sc) => (
                    <option key={sc.id} value={sc.id}>
                      {sc.name} (필드 {sc.fields.length}개)
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label style={{ display: "block", fontSize: "11.5px", color: "#94a3b8", marginBottom: "4px" }}>
                  구조체 이름
                </label>
                <input
                  className="mb-st-input"
                  style={{ width: "100%" }}
                  value={customName}
                  onChange={(e) => setCustomName(e.target.value)}
                  placeholder="비워두면 자동 부여"
                />
              </div>
              <button
                type="button"
                className="mb-st-btn mb-st-btn-primary"
                onClick={() =>
                  onCreateCustomStruct({
                    schemaId: customSchemaId,
                    name: customName.trim(),
                    preselectedTokens
                  })
                }
              >
                생성 및 파츠 매핑 →
              </button>
            </div>
          )}
        </div>
      )}

      {/* 추후 구현 예정 확장 오브젝트 안내 카드 (유지) */}
      <div className="mb-st-card" style={{ background: "rgba(15,23,42,.38)", gap: "8px" }}>
        <div style={{ fontSize: "12px", fontWeight: 700, color: "#94a3b8" }}>
          추후 구현 예정 확장 오브젝트 ({upcomingMetas.length}종)
        </div>

        <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: "7px", minWidth: 0 }}>
          {upcomingMetas.map((meta) => (
            <div
              key={meta.kind}
              style={{
                padding: "8px 10px",
                borderRadius: "7px",
                background: "rgba(255,255,255,.025)",
                border: "1px dashed rgba(255,255,255,.1)",
                opacity: 0.82,
                display: "flex",
                flexDirection: "column",
                gap: "3px",
                minWidth: 0
              }}
            >
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "4px" }}>
                <span style={{ fontSize: "12px", fontWeight: 700, color: meta.color }}>
                  {meta.icon} {meta.label}
                </span>
                <span className="mb-st-badge" style={{ fontSize: "10px", color: "#94a3b8" }}>
                  예정
                </span>
              </div>
              <div style={{ fontSize: "11px", color: "#64748b", lineHeight: 1.35 }}>
                {meta.description}
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}
