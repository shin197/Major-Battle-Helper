import React, { useEffect, useMemo, useState } from "react"

import { ccf } from "~core/isolated/ccfolia-api"
import {
  BUILTIN_CONTAINER_SCHEMA_ID,
  BUILTIN_FLOATING_TEXT_SCHEMA_ID,
  BUILTIN_GROUP_SCHEMA_ID,
  BUILTIN_OVERLAY_SCHEMA_ID,
  EXTENSION_OBJECT_META_LIST,
  isBuiltinLockedSchemaId
} from "~utils/extension-objects"
import { showToast } from "~utils/isolated/toast"
import { parseTagInputList } from "~utils/tag-utils"
import type {
  BoardStructInstance,
  BoardStructSchema,
  BoardToken,
  ExtensionObjectKind
} from "~utils/types"

import { TOKEN_TYPE_COLORS, TOKEN_TYPE_LABELS, tokenDisplayName } from "./shared-ui"

export interface CreateObjectCatalogProps {
  preselectedTokens: BoardToken[]
  allTokensWithHidden: BoardToken[]
  schemas: BoardStructSchema[]
  existingStructs: BoardStructInstance[]
  isSaving: boolean
  onCancel: () => void
  onRequestBoardPick: (label: string, onPick: (picked: BoardToken) => void) => void
  onCreateGroup: (params: {
    name: string
    tokens: BoardToken[]
    syncMovement: boolean
    persistent: boolean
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
    targetTagFilter: string[]
    targetLabelFilter: string
    copyDescription: boolean
    copyClickAction: boolean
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
    editableByAnyone: boolean
  }) => Promise<void>
  onOpenCustomSchemaTab: () => void
}

export function CreateObjectCatalog(props: CreateObjectCatalogProps) {
  const {
    preselectedTokens,
    allTokensWithHidden,
    schemas,
    existingStructs,
    isSaving,
    onCancel,
    onRequestBoardPick,
    onCreateGroup,
    onCreateContainer,
    onCreateOverlay,
    onCreateFloatingText,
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
    return "group"
  }, [preselectedTokens])

  const [selectedKind, setSelectedKind] = useState<ExtensionObjectKind>(defaultKind)

  // Group draft state
  const groupCount = existingStructs.filter((s) => s.schemaId === BUILTIN_GROUP_SCHEMA_ID).length
  const [groupName, setGroupName] = useState(`그룹 ${groupCount + 1}`)
  const [groupTokens, setGroupTokens] = useState<BoardToken[]>(preselectedTokens)
  const [groupSyncMove, setGroupSyncMove] = useState(true)
  const [groupPersistent, setGroupPersistent] = useState(false)
  const [groupDropdownId, setGroupDropdownId] = useState("")

  // Container draft state
  const containerCount = existingStructs.filter(
    (s) => s.schemaId === BUILTIN_CONTAINER_SCHEMA_ID || s.kind === "container"
  ).length
  const [containerName, setContainerName] = useState(`스냅 트레이 ${containerCount + 1}`)
  const [containerSourceMode, setContainerSourceMode] = useState<"existing" | "spawn_new">(
    preselectedTokens.length === 1 &&
      (preselectedTokens[0].type === "roomItem" ||
        preselectedTokens[0].type === "roomMarker" ||
        preselectedTokens[0].type === "roomCharacter")
      ? "existing"
      : "spawn_new"
  )
  const [containerToken, setContainerToken] = useState<BoardToken | null>(
    preselectedTokens.find(
      (t) => t.type === "roomItem" || t.type === "roomMarker" || t.type === "roomCharacter"
    ) || null
  )
  const [newPanelType, setNewPanelType] = useState<"roomItem" | "roomMarker">("roomMarker")
  const [newPanelW, setNewPanelW] = useState<number>(10)
  const [newPanelH, setNewPanelH] = useState<number>(6)
  const [newPanelX, setNewPanelX] = useState<number>(0)
  const [newPanelY, setNewPanelY] = useState<number>(0)
  const [containerAutoDrop, setContainerAutoDrop] = useState(true)
  const [containerOffsetTop, setContainerOffsetTop] = useState<number>(0)

  // Custom struct draft state
  const [customSchemaId, setCustomSchemaId] = useState<string>(customSchemas[0]?.id || "")
  const [customName, setCustomName] = useState<string>("")

  // Overlay (Sticker) draft state
  const overlayCount = existingStructs.filter(
    (s) => s.schemaId === BUILTIN_OVERLAY_SCHEMA_ID || s.kind === "overlay"
  ).length
  const [overlayName, setOverlayName] = useState(`스티커 ${overlayCount + 1}`)
  const [overlaySourceMode, setOverlaySourceMode] = useState<"existing" | "spawn_new">(
    preselectedTokens.length === 1 &&
      (preselectedTokens[0].type === "roomItem" || preselectedTokens[0].type === "roomMarker")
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
  const [overlayTagFilterInput, setOverlayTagFilterInput] = useState("")
  const [overlayLabelFilter, setOverlayLabelFilter] = useState("")
  const [overlayCopyDesc, setOverlayCopyDesc] = useState(true)
  const [overlayCopyAction, setOverlayCopyAction] = useState(true)

  // Floating Text draft state
  const floatingTextCount = existingStructs.filter(
    (s) => s.schemaId === BUILTIN_FLOATING_TEXT_SCHEMA_ID || s.kind === "floating_text"
  ).length
  const [ftName, setFtName] = useState(`플로팅 텍스트 ${floatingTextCount + 1}`)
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
  const [ftEditableByAnyone, setFtEditableByAnyone] = useState<boolean>(false)

  useEffect(() => {
    setSelectedKind(defaultKind)
    setGroupTokens(preselectedTokens)
    const firstPanel = preselectedTokens.find(
      (t) => t.type === "roomItem" || t.type === "roomMarker" || t.type === "roomCharacter"
    )
    if (firstPanel) {
      setContainerToken(firstPanel)
      setContainerSourceMode("existing")
      if (firstPanel.label) {
        setContainerName(`${firstPanel.label} 트레이`)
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
        setFtName(`${firstRoomItem.label} 텍스트`)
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
        showToast("ℹ️ 현재 코코포리아 보드에서 선택된 토큰이 없습니다.")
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
      showToast("❗ 보드 선택 상태를 읽지 못했습니다.")
    }
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "12px" }}>
      {/* 헤더 */}
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: "8px"
        }}
      >
        <div>
          <div style={{ fontSize: "15px", fontWeight: 800, color: "#f8fafc" }}>
            ✨ 새 확장 오브젝트 만들기
          </div>
          <div style={{ fontSize: "11.5px", color: "#94a3b8", marginTop: "2px" }}>
            원하는 확장 오브젝트 종류를 고르면 복잡한 스키마 설정 없이 전용 화면에서 바로 생성·편집할 수 있습니다.
          </div>
        </div>
        <button type="button" className="mb-st-btn" onClick={onCancel}>
          ← 목록으로 돌아가기
        </button>
      </div>

      {/* 즉시 사용 가능한 오브젝트 카드 선택 */}
      <div
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(3, 1fr)",
          gap: "8px"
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
                padding: "11px 12px",
                borderRadius: "9px",
                cursor: "pointer",
                background: active ? "rgba(37,99,235,.18)" : "#20242e",
                border: active ? `1.5px solid ${meta.color}` : "1px solid rgba(255,255,255,.09)",
                color: "#f1f5f9",
                display: "flex",
                flexDirection: "column",
                gap: "5px",
                transition: "all .14s"
              }}
            >
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                <span style={{ fontSize: "18px" }}>{meta.icon}</span>
                {active && (
                  <span
                    className="mb-st-badge"
                    style={{ background: "rgba(59,130,246,.3)", color: "#bfdbfe" }}
                  >
                    선택됨
                  </span>
                )}
              </div>
              <div style={{ fontWeight: 700, fontSize: "13px", color: meta.color }}>
                {meta.label}
              </div>
              <div style={{ fontSize: "11px", color: "#94a3b8", lineHeight: 1.4 }}>
                {meta.description}
              </div>
            </button>
          )
        })}
      </div>

      {/* 선택된 종류별 빠른 생성 폼 */}
      {selectedKind === "group" && (
        <div className="mb-st-card" style={{ gap: "10px", borderColor: "rgba(56,189,248,.38)" }}>
          <div style={{ fontSize: "13.5px", fontWeight: 700, color: "#7dd3fc" }}>
            🔗 새 그룹 빠른 생성
          </div>

          <div style={{ display: "grid", gridTemplateColumns: "1fr auto auto", gap: "10px", alignItems: "end" }}>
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
              <span>🔗 연동 이동</span>
            </label>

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
              title="마커 전용 그룹일 때 장면 전환으로 마커가 사라져도 보존합니다."
            >
              <input
                type="checkbox"
                checked={groupPersistent}
                onChange={(e) => setGroupPersistent(e.target.checked)}
              />
              <span>📌 마커 장면 보존</span>
            </label>
          </div>

          <div style={{ display: "flex", gap: "6px", flexWrap: "wrap", alignItems: "center" }}>
            <button
              type="button"
              className="mb-st-btn mb-st-btn-pick"
              onClick={() =>
                onRequestBoardPick("새 그룹에 포함할 보드 토큰 클릭", (picked) => {
                  setGroupTokens((prev) =>
                    prev.some((t) => t.id === picked.id) ? prev : [...prev, picked]
                  )
                })
              }
            >
              🎯 보드 클릭으로 토큰 추가
            </button>
            <button
              type="button"
              className="mb-st-btn"
              onClick={() => void handleImportBoardSelectionForGroup()}
            >
              ➕ 현재 보드 선택 토큰 불러오기
            </button>

            <select
              className="mb-st-select"
              style={{ flex: 1, minWidth: "180px", fontSize: "12px", padding: "5px 8px" }}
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
              <option value="">+ 목록에서 토큰 선택 추가...</option>
              {allTokensWithHidden
                .filter((t) => !groupTokens.some((g) => g.id === t.id))
                .map((tk) => (
                  <option key={tk.id} value={tk.id}>
                    [{TOKEN_TYPE_LABELS[tk.type]}] {tokenDisplayName(tk)}
                  </option>
                ))}
            </select>
          </div>

          <div style={{ display: "flex", flexWrap: "wrap", gap: "6px" }}>
            {groupTokens.length === 0 ? (
              <span style={{ fontSize: "12px", color: "#64748b" }}>
                선택된 토큰 없음 — 최소 1개 이상의 토큰을 선택해주세요.
              </span>
            ) : (
              groupTokens.map((tk) => (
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
              ))
            )}
          </div>

          <div style={{ display: "flex", justifyContent: "flex-end", gap: "8px", marginTop: "4px" }}>
            <button
              type="button"
              className="mb-st-btn mb-st-btn-primary"
              disabled={isSaving || groupTokens.length === 0}
              onClick={() =>
                void onCreateGroup({
                  name: groupName.trim() || `그룹 ${groupCount + 1}`,
                  tokens: groupTokens,
                  syncMovement: groupSyncMove,
                  persistent: groupPersistent
                })
              }
            >
              🚀 그룹 생성 ({groupTokens.length}개 토큰)
            </button>
          </div>
        </div>
      )}

      {selectedKind === "container" && (
        <div className="mb-st-card" style={{ gap: "10px", borderColor: "rgba(52,211,153,.38)" }}>
          <div style={{ fontSize: "13.5px", fontWeight: 700, color: "#6ee7b7" }}>
            📥 새 컨테이너 (스냅 트레이) 빠른 생성
          </div>

          <div style={{ display: "grid", gridTemplateColumns: "1.4fr 1fr", gap: "10px" }}>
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
                상단 헤더 비움 여백 (칸)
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

          {/* 기준 패널 선택 방식 */}
          <div style={{ display: "flex", gap: "6px" }}>
            <button
              type="button"
              className="mb-st-btn"
              style={{
                flex: 1,
                borderColor:
                  containerSourceMode === "spawn_new" ? "rgba(52,211,153,.55)" : undefined,
                background:
                  containerSourceMode === "spawn_new" ? "rgba(16,185,129,.16)" : undefined,
                color: containerSourceMode === "spawn_new" ? "#a7f3d0" : undefined
              }}
              onClick={() => setContainerSourceMode("spawn_new")}
            >
              ✨ 새 빈 트레이 패널을 보드에 즉시 생성
            </button>
            <button
              type="button"
              className="mb-st-btn"
              style={{
                flex: 1,
                borderColor:
                  containerSourceMode === "existing" ? "rgba(56,189,248,.55)" : undefined,
                background:
                  containerSourceMode === "existing" ? "rgba(56,189,248,.16)" : undefined,
                color: containerSourceMode === "existing" ? "#bae6fd" : undefined
              }}
              onClick={() => setContainerSourceMode("existing")}
            >
              🎯 보드에 있는 기존 패널 지정
            </button>
          </div>

          {containerSourceMode === "spawn_new" ? (
            <div
              style={{
                display: "grid",
                gridTemplateColumns: "1.2fr repeat(4, 1fr)",
                gap: "8px",
                padding: "9px 10px",
                borderRadius: "7px",
                background: "rgba(15,23,42,.5)",
                border: "1px solid rgba(255,255,255,.07)"
              }}
            >
              <div>
                <label style={{ display: "block", fontSize: "10.5px", color: "#94a3b8", marginBottom: "3px" }}>
                  생성할 패널 종류
                </label>
                <select
                  className="mb-st-select"
                  style={{ width: "100%", fontSize: "12px", padding: "5px 6px" }}
                  value={newPanelType}
                  onChange={(e) => setNewPanelType(e.target.value as "roomItem" | "roomMarker")}
                >
                  <option value="roomMarker">마커 패널</option>
                  <option value="roomItem">스크린 패널</option>
                </select>
              </div>
              <div>
                <label style={{ display: "block", fontSize: "10.5px", color: "#94a3b8", marginBottom: "3px" }}>
                  가로 (칸)
                </label>
                <input
                  type="number"
                  min={2}
                  className="mb-st-input"
                  style={{ width: "100%", fontSize: "12px", padding: "5px 6px" }}
                  value={newPanelW}
                  onChange={(e) => setNewPanelW(Math.max(1, Number(e.target.value) || 8))}
                />
              </div>
              <div>
                <label style={{ display: "block", fontSize: "10.5px", color: "#94a3b8", marginBottom: "3px" }}>
                  세로 (칸)
                </label>
                <input
                  type="number"
                  min={2}
                  className="mb-st-input"
                  style={{ width: "100%", fontSize: "12px", padding: "5px 6px" }}
                  value={newPanelH}
                  onChange={(e) => setNewPanelH(Math.max(1, Number(e.target.value) || 4))}
                />
              </div>
              <div>
                <label style={{ display: "block", fontSize: "10.5px", color: "#94a3b8", marginBottom: "3px" }}>
                  배치 X
                </label>
                <input
                  type="number"
                  className="mb-st-input"
                  style={{ width: "100%", fontSize: "12px", padding: "5px 6px" }}
                  value={newPanelX}
                  onChange={(e) => setNewPanelX(Number(e.target.value) || 0)}
                />
              </div>
              <div>
                <label style={{ display: "block", fontSize: "10.5px", color: "#94a3b8", marginBottom: "3px" }}>
                  배치 Y
                </label>
                <input
                  type="number"
                  className="mb-st-input"
                  style={{ width: "100%", fontSize: "12px", padding: "5px 6px" }}
                  value={newPanelY}
                  onChange={(e) => setNewPanelY(Number(e.target.value) || 0)}
                />
              </div>
            </div>
          ) : (
            <div style={{ display: "flex", gap: "8px", alignItems: "center", flexWrap: "wrap" }}>
              <button
                type="button"
                className="mb-st-btn mb-st-btn-pick"
                onClick={() =>
                  onRequestBoardPick("컨테이너로 사용할 보드 패널 클릭", (picked) => {
                    setContainerToken(picked)
                  })
                }
              >
                🎯 보드에서 클릭 선택
              </button>
              <select
                className="mb-st-select"
                style={{ flex: 1, minWidth: "200px", fontSize: "12px", padding: "6px 8px" }}
                value={containerToken?.id || ""}
                onChange={(e) => {
                  const found = allTokensWithHidden.find((t) => t.id === e.target.value) || null
                  setContainerToken(found)
                }}
              >
                <option value="">-- 보드 패널 목록에서 선택 --</option>
                {allTokensWithHidden
                  .filter(
                    (t) =>
                      t.type === "roomItem" ||
                      t.type === "roomMarker" ||
                      t.type === "roomCharacter"
                  )
                  .map((tk) => (
                    <option key={tk.id} value={tk.id}>
                      [{TOKEN_TYPE_LABELS[tk.type]}] {tokenDisplayName(tk)} ({tk.width}×{tk.height})
                    </option>
                  ))}
              </select>
            </div>
          )}

          <label style={{ display: "inline-flex", alignItems: "center", gap: "7px", fontSize: "12px", cursor: "pointer" }}>
            <input
              type="checkbox"
              checked={containerAutoDrop}
              onChange={(e) => setContainerAutoDrop(e.target.checked)}
            />
            <span>⚡ 토큰을 올려놓을 때 즉시 자동 스냅 정렬 활성화</span>
          </label>

          <div style={{ display: "flex", justifyContent: "flex-end", gap: "8px" }}>
            <button
              type="button"
              className="mb-st-btn mb-st-btn-primary"
              disabled={isSaving || (containerSourceMode === "existing" && !containerToken)}
              onClick={() =>
                void onCreateContainer({
                  name: containerName.trim() || `스냅 트레이 ${containerCount + 1}`,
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
                  autoArrangeOnDrop: containerAutoDrop,
                  offsetTop: containerOffsetTop
                })
              }
            >
              🚀 컨테이너 생성 및 편집 열기
            </button>
          </div>
        </div>
      )}

      {selectedKind === "overlay" && (
        <div className="mb-st-card" style={{ gap: "10px" }}>
          <div style={{ fontSize: "13.5px", fontWeight: 700, color: "#c084fc" }}>
            ✨ 스티커 (오버레이 토큰) 빠른 생성
          </div>

          <div>
            <label
              style={{ display: "block", fontSize: "11.5px", color: "#94a3b8", marginBottom: "4px" }}
            >
              스티커 이름
            </label>
            <input
              className="mb-st-input"
              style={{ width: "100%" }}
              value={overlayName}
              onChange={(e) => setOverlayName(e.target.value)}
            />
          </div>

          <div style={{ display: "flex", gap: "8px" }}>
            <button
              type="button"
              className="mb-st-btn"
              style={{
                flex: 1,
                background:
                  overlaySourceMode === "spawn_new" ? "rgba(192,132,252,.18)" : undefined,
                borderColor: overlaySourceMode === "spawn_new" ? "#c084fc" : undefined
              }}
              onClick={() => setOverlaySourceMode("spawn_new")}
            >
              ✨ 보드에 새 스티커 토큰 소환
            </button>
            <button
              type="button"
              className="mb-st-btn"
              style={{
                flex: 1,
                background:
                  overlaySourceMode === "existing" ? "rgba(56,189,248,.18)" : undefined,
                borderColor: overlaySourceMode === "existing" ? "#38bdf8" : undefined
              }}
              onClick={() => setOverlaySourceMode("existing")}
            >
              🎯 기존 스크린/마커 패널 지정
            </button>
          </div>

          {overlaySourceMode === "spawn_new" ? (
            <div
              style={{
                display: "grid",
                gridTemplateColumns: "1.4fr 1fr 1fr 1fr 1fr",
                gap: "8px",
                padding: "9px",
                borderRadius: "8px",
                background: "rgba(15,23,42,.5)",
                border: "1px solid rgba(255,255,255,.08)"
              }}
            >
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
                  <option value="roomItem">스크린 토큰 (스크린에 부착)</option>
                  <option value="roomMarker">마커 패널 (마커에 부착)</option>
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
            <div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
              <div style={{ display: "flex", gap: "6px", alignItems: "center" }}>
                <select
                  className="mb-st-select"
                  style={{ flex: 1, fontSize: "12px" }}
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
                        [{TOKEN_TYPE_LABELS[tk.type]}] {tokenDisplayName(tk)} (
                        {Math.round(tk.x)}, {Math.round(tk.y)})
                      </option>
                    ))}
                </select>
                <button
                  type="button"
                  className="mb-st-btn mb-st-btn-pick"
                  onClick={() =>
                    onRequestBoardPick("스티커 본체로 사용할 스크린/마커 클릭", (picked) => {
                      if (picked.type !== "roomItem" && picked.type !== "roomMarker") {
                        showToast("❗ 스크린 패널 또는 마커 패널만 스티커로 지정할 수 있습니다.")
                        return
                      }
                      setOverlayToken(picked)
                    })
                  }
                >
                  🎯 보드에서 클릭
                </button>
              </div>
              {overlayToken && (
                <div style={{ fontSize: "11.5px", color: "#e9d5ff" }}>
                  선택됨: <b>{tokenDisplayName(overlayToken)}</b> (
                  {TOKEN_TYPE_LABELS[overlayToken.type]})
                </div>
              )}
            </div>
          )}

          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "8px" }}>
            <div>
              <label style={{ display: "block", fontSize: "11.5px", color: "#94a3b8", marginBottom: "4px" }}>
                허용 타겟 태그 필터 (선택)
              </label>
              <input
                className="mb-st-input"
                style={{ width: "100%", fontSize: "12px" }}
                value={overlayTagFilterInput}
                onChange={(e) => setOverlayTagFilterInput(e.target.value)}
                placeholder="예: #카드 #유닛 (비우면 전체 허용)"
              />
            </div>
            <div>
              <label style={{ display: "block", fontSize: "11.5px", color: "#94a3b8", marginBottom: "4px" }}>
                허용 타겟 키워드 (선택)
              </label>
              <input
                className="mb-st-input"
                style={{ width: "100%", fontSize: "12px" }}
                value={overlayLabelFilter}
                onChange={(e) => setOverlayLabelFilter(e.target.value)}
                placeholder="예: 보스"
              />
            </div>
          </div>

          <div style={{ display: "flex", gap: "12px", flexWrap: "wrap", fontSize: "12px" }}>
            <label style={{ display: "flex", alignItems: "center", gap: "6px", cursor: "pointer" }}>
              <input
                type="checkbox"
                checked={overlayCopyDesc}
                onChange={(e) => setOverlayCopyDesc(e.target.checked)}
              />
              <span>📝 타겟 설명란(memo/text) 복사</span>
            </label>
            <label style={{ display: "flex", alignItems: "center", gap: "6px", cursor: "pointer" }}>
              <input
                type="checkbox"
                checked={overlayCopyAction}
                onChange={(e) => setOverlayCopyAction(e.target.checked)}
              />
              <span>⚡ 타겟 클릭 액션(clickAction) 복사</span>
            </label>
          </div>

          <div style={{ display: "flex", justifyContent: "flex-end", gap: "8px", marginTop: "4px" }}>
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
                  targetTagFilter: parseTagInputList(overlayTagFilterInput),
                  targetLabelFilter: overlayLabelFilter.trim(),
                  copyDescription: overlayCopyDesc,
                  copyClickAction: overlayCopyAction
                })
              }
            >
              🚀 스티커 생성 및 편집 열기
            </button>
          </div>
        </div>
      )}

      {selectedKind === "floating_text" && (
        <div className="mb-st-card" style={{ gap: "10px", borderColor: "rgba(253,224,71,.38)" }}>
          <div style={{ fontSize: "13.5px", fontWeight: 700, color: "#fde047" }}>
            💬 새 플로팅 텍스트 빠른 생성 (스크린 토큰 전용)
          </div>
          <div style={{ fontSize: "11.5px", color: "#94a3b8", lineHeight: 1.45 }}>
            스크린 토큰의 <code>owner: null</code> + <code>ownerName</code> 원리를 이용해 바닐라 플레이어 전원에게 앞면과 중앙 오버레이 텍스트를 함께 표시합니다.
          </div>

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
                초기 오버레이 텍스트 (ownerName, 한 줄)
              </label>
              <input
                className="mb-st-input"
                style={{ width: "100%" }}
                value={ftInitialText}
                onChange={(e) => setFtInitialText(e.target.value)}
                placeholder="예: 안녕하세요 저는 사람입니다."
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
              ✨ 새 스크린 토큰을 보드에 즉시 생성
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
              🎯 기존 스크린 토큰에 연결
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
            <div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
              <div style={{ display: "flex", gap: "6px", alignItems: "center" }}>
                <select
                  className="mb-st-select"
                  style={{ flex: 1, fontSize: "12px" }}
                  value={ftToken?.id || ""}
                  onChange={(e) => {
                    const found = allTokensWithHidden.find((t) => t.id === e.target.value) || null
                    setFtToken(found)
                    if (found?.ownerName && !ftInitialText) {
                      setFtInitialText(found.ownerName)
                    }
                  }}
                >
                  <option value="">-- 플로팅 텍스트를 띄울 스크린 토큰 선택 --</option>
                  {allTokensWithHidden
                    .filter((t) => t.type === "roomItem")
                    .map((tk) => (
                      <option key={tk.id} value={tk.id}>
                        [{TOKEN_TYPE_LABELS[tk.type]}] {tokenDisplayName(tk)} (
                        {Math.round(tk.x)}, {Math.round(tk.y)})
                        {tk.ownerName ? ` · 💬"${tk.ownerName}"` : ""}
                      </option>
                    ))}
                </select>
                <button
                  type="button"
                  className="mb-st-btn mb-st-btn-pick"
                  onClick={() =>
                    onRequestBoardPick("플로팅 텍스트로 사용할 스크린 토큰 클릭", (picked) => {
                      if (picked.type !== "roomItem") {
                        showToast("❗ 플로팅 텍스트는 스크린 토큰만 지정할 수 있습니다.")
                        return
                      }
                      setFtToken(picked)
                      if (picked.ownerName && !ftInitialText) {
                        setFtInitialText(picked.ownerName)
                      }
                    })
                  }
                >
                  🎯 보드에서 클릭
                </button>
              </div>
              {ftToken && (
                <div style={{ fontSize: "11.5px", color: "#fef08a" }}>
                  선택됨: <b>{tokenDisplayName(ftToken)}</b> ({TOKEN_TYPE_LABELS[ftToken.type]})
                </div>
              )}
            </div>
          )}

          <label
            style={{
              display: "flex",
              alignItems: "flex-start",
              gap: "8px",
              cursor: "pointer",
              padding: "8px 10px",
              borderRadius: "7px",
              background: "rgba(56,189,248,.08)",
              border: "1px solid rgba(56,189,248,.25)",
              fontSize: "12px"
            }}
          >
            <input
              type="checkbox"
              style={{ marginTop: "2px" }}
              checked={ftEditableByAnyone}
              onChange={(e) => setFtEditableByAnyone(e.target.checked)}
            />
            <div>
              <div style={{ fontWeight: 700, color: "#7dd3fc" }}>
                🌐 모두가 편집가능 (클릭 액션 메시지 첫 줄로 누구나 문구 수정)
              </div>
              <div style={{ fontSize: "11px", color: "#94a3b8", marginTop: "2px", lineHeight: 1.4 }}>
                활성화 시 <code>clickAction</code>(<code>type: &apos;message&apos;</code>)의 첫 번째 줄을 파싱해{" "}
                <code>ownerName</code>으로 자동 교체한 직후 <code>clickAction.text</code>를 빈 문자열로 비웁니다.
              </div>
            </div>
          </label>

          <div style={{ display: "flex", justifyContent: "flex-end", gap: "8px", marginTop: "4px" }}>
            <button type="button" className="mb-st-btn" onClick={onCancel}>
              취소
            </button>
            <button
              type="button"
              className="mb-st-btn mb-st-btn-primary"
              disabled={isSaving || (ftSourceMode === "existing" && !ftToken)}
              onClick={() =>
                void onCreateFloatingText({
                  name: ftName.trim() || `플로팅 텍스트 ${floatingTextCount + 1}`,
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
                  initialText: ftInitialText,
                  editableByAnyone: ftEditableByAnyone
                })
              }
            >
              🚀 플로팅 텍스트 생성 및 편집 열기
            </button>
          </div>
        </div>
      )}

      {selectedKind === "custom" && (
        <div className="mb-st-card" style={{ gap: "10px" }}>
          <div style={{ fontSize: "13.5px", fontWeight: 700, color: "#cbd5e1" }}>
            ⚙️ 커스텀 스키마 기반 구조체 생성
          </div>
          {customSchemas.length === 0 ? (
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "10px" }}>
              <span style={{ fontSize: "12px", color: "#94a3b8" }}>
                아직 사용자 정의 커스텀 스키마가 없습니다. 고급 탭에서 새 스키마를 먼저 정의할 수 있습니다.
              </span>
              <button type="button" className="mb-st-btn mb-st-btn-primary" onClick={onOpenCustomSchemaTab}>
                ⚙️ 커스텀 스키마 탭 열기
              </button>
            </div>
          ) : (
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr auto", gap: "8px", alignItems: "end" }}>
              <div>
                <label style={{ display: "block", fontSize: "11.5px", color: "#94a3b8", marginBottom: "4px" }}>
                  적용할 커스텀 스키마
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
                  placeholder="비워두면 자동 이름 부여"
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

      {/* 후속 구현 예정 확장 오브젝트 슬롯 안내 */}
      <div className="mb-st-card" style={{ background: "rgba(15,23,42,.38)", gap: "8px" }}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
          <span style={{ fontSize: "12px", fontWeight: 700, color: "#94a3b8" }}>
            🧱 후속 세부 구현 예정 확장 오브젝트 슬롯 ({upcomingMetas.length}종)
          </span>
          <span style={{ fontSize: "11px", color: "#64748b" }}>
            바닐라 덱·스크린 토큰·이미지 변환 출력 호환 구조 준비 완료
          </span>
        </div>

        <div style={{ display: "grid", gridTemplateColumns: "repeat(2, 1fr)", gap: "7px" }}>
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
                gap: "3px"
              }}
            >
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                <span style={{ fontSize: "12.5px", fontWeight: 700, color: meta.color }}>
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
