import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"
import { createPortal } from "react-dom"

import { quantizeAngle90 } from "~utils/container-layout"
import type { BoardStructPartRef, BoardToken, BoardTokenType, StructFieldDef } from "~utils/types"

import {
  ALL_TOKEN_TYPES,
  collectAvailableTagsPool,
  ContainerLayoutEditor,
  DeleteObjectFooterCard,
  formatContainerLayoutSummary,
  hasAnyLayoutConfig,
  type SpecializedObjectEditorProps,
  TagFilterBuilder,
  TOKEN_TYPE_COLORS,
  TOKEN_TYPE_LABELS,
  tokenDisplayName
} from "./shared-ui"

function extractFirstRef(val: any): BoardStructPartRef | null {
  if (!val) return null
  const arr = Array.isArray(val) ? val : [val]
  return arr.find((r): r is BoardStructPartRef => !!r && !!r.tokenId) || null
}

function getTokenMemoPreview(tk: BoardToken): string {
  if (tk.type === "roomMarker") {
    return (tk.text || "").trim()
  }
  return (tk.memo || "").trim()
}

const FALLBACK_PANEL_FIELD: StructFieldDef = {
  key: "panel",
  label: "트레이 기준 패널",
  targetType: "token",
  isContainer: true,
  containerTargetType: "token",
  autoArrangeOnDrop: true,
  multiple: false
}

export function ContainerEditorPanel(props: SpecializedObjectEditorProps) {
  const {
    struct,
    schema,
    resolved,
    storeData,
    allTokensWithHidden,
    isSaving,
    arrangingKey,
    onUpdateDraft,
    onArrangeContainer,
    onBulkManipulate,
    onSaveAsTemplate,
    onDeleteObject
  } = props

  const panelField = useMemo(
    () => schema?.fields.find((f) => f.isContainer) || schema?.fields[0] || FALLBACK_PANEL_FIELD,
    [schema]
  )
  const fieldKey = panelField.key
  const panelRef = useMemo(
    () => extractFirstRef(struct.parts?.[fieldKey]),
    [struct.parts, fieldKey]
  )

  const livePanelToken = useMemo(() => {
    if (!panelRef?.tokenId) return null
    return allTokensWithHidden.find((t) => t.id === panelRef.tokenId) || null
  }, [allTokensWithHidden, panelRef])

  const resolvedPart = resolved?.parts?.[fieldKey]
  const childrenTokens: BoardToken[] = resolvedPart?.children || []

  const availableTags = useMemo(
    () =>
      collectAvailableTagsPool(
        storeData.registeredTags,
        storeData.structs,
        allTokensWithHidden
      ),
    [storeData.registeredTags, storeData.structs, allTokensWithHidden]
  )

  const autoArrangeEnabled =
    typeof struct.autoArrangeOnDrop === "boolean"
      ? struct.autoArrangeOnDrop
      : panelField.autoArrangeOnDrop !== false

  const allowedTypesList: BoardTokenType[] =
    struct.allowedChildTypes !== undefined
      ? struct.allowedChildTypes
      : panelField.allowedTypes !== undefined
        ? panelField.allowedTypes
        : ALL_TOKEN_TYPES

  const layoutCfg = struct.containerLayoutOverrides?.[fieldKey]
  const [showLayoutDetail, setShowLayoutDetail] = useState<boolean>(() =>
    hasAnyLayoutConfig(layoutCfg)
  )
  const [hoveredChildState, setHoveredChildState] = useState<{
    id: string
    rect: { left: number; top: number; bottom: number; right: number; width: number }
  } | null>(null)
  const tooltipRef = useRef<HTMLDivElement | null>(null)
  const [tooltipPos, setTooltipPos] = useState<{ left: number; top: number } | null>(null)

  const hoveredChild = useMemo(
    () =>
      hoveredChildState
        ? childrenTokens.find((c) => c.id === hoveredChildState.id) || null
        : null,
    [childrenTokens, hoveredChildState]
  )

  const openChildHover = (id: string, el: HTMLElement) => {
    const r = el.getBoundingClientRect()
    setHoveredChildState({
      id,
      rect: { left: r.left, top: r.top, bottom: r.bottom, right: r.right, width: r.width }
    })
  }

  useEffect(() => {
    if (!hoveredChildState) return
    const handleScroll = () => setHoveredChildState(null)
    window.addEventListener("scroll", handleScroll, true)
    return () => window.removeEventListener("scroll", handleScroll, true)
  }, [hoveredChildState])

  useLayoutEffect(() => {
    if (!hoveredChild || !hoveredChildState || !tooltipRef.current) {
      setTooltipPos(null)
      return
    }
    const tipRect = tooltipRef.current.getBoundingClientRect()
    const anchor = hoveredChildState.rect
    const pad = 8
    const gap = 8

    let left = anchor.left
    if (left + tipRect.width > window.innerWidth - pad) {
      left = Math.max(pad, window.innerWidth - tipRect.width - pad)
    }
    left = Math.max(pad, left)

    let top = anchor.bottom + gap
    if (top + tipRect.height > window.innerHeight - pad) {
      const aboveTop = anchor.top - tipRect.height - gap
      top = aboveTop >= pad ? aboveTop : Math.max(pad, window.innerHeight - tipRect.height - pad)
    }

    setTooltipPos({ left: Math.round(left), top: Math.round(top) })
  }, [hoveredChild, hoveredChildState])

  const angleInfo = useMemo(() => {
    if (!livePanelToken) return null
    return quantizeAngle90(livePanelToken.angle)
  }, [livePanelToken?.angle])

  const busyKey = `${struct.id}:${fieldKey}:0`
  const isArranging = arrangingKey === busyKey

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "10px", minWidth: 0 }}>
      {/* 헤더: 트레이 이름 + 즉시 정렬 + 템플릿 저장 */}
      <div
        style={{
          display: "grid",
          gridTemplateColumns: "1fr auto auto",
          gap: "8px",
          alignItems: "end"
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
            트레이 이름
          </label>
          <input
            className="mb-st-input"
            style={{ width: "100%" }}
            value={struct.name}
            onChange={(e) =>
              onUpdateDraft((s) => ({
                ...s,
                name: e.target.value,
                updatedAt: Date.now()
              }))
            }
          />
        </div>

        <button
          type="button"
          className="mb-st-btn mb-st-btn-primary"
          disabled={!livePanelToken || isArranging}
          onClick={() => void onArrangeContainer(panelField, 0)}
        >
          {isArranging ? "정렬 중..." : "\u{2728} 내부 토큰 정렬"}
        </button>

        <button
          type="button"
          className="mb-st-btn mb-st-btn-pick"
          disabled={isSaving || !panelRef}
          onClick={() => void onSaveAsTemplate()}
        >
          {"\u{1F4E6}"} 템플릿 저장
        </button>
      </div>

      {/* 귀속된 기준 패널 (변경 불가, 읽기 전용) */}
      <div className="mb-st-card" style={{ gap: "8px" }}>
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: "8px"
          }}
        >
          <span style={{ fontSize: "12.5px", fontWeight: 700, color: "#e2e8f0" }}>
            기준 패널
          </span>

          {livePanelToken && livePanelToken.visible !== false && (
            <button
              type="button"
              className="mb-st-btn"
              style={{ padding: "4px 9px", fontSize: "11.5px" }}
              onClick={() => void onBulkManipulate([livePanelToken], "select", true)}
            >
              {"\u{1F3AF}"} 보드에서 선택
            </button>
          )}
        </div>

        {panelRef ? (
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: "10px",
              padding: "8px 10px",
              borderRadius: "8px",
              background: "rgba(15,23,42,.55)",
              border: livePanelToken
                ? "1px solid rgba(52,211,153,.3)"
                : "1px solid rgba(245,158,11,.35)",
              minWidth: 0
            }}
          >
            {livePanelToken?.imageUrl || panelRef.lastImageUrl ? (
              <img
                className="mb-st-thumb"
                src={livePanelToken?.imageUrl || panelRef.lastImageUrl}
                alt=""
              />
            ) : (
              <div className="mb-st-thumb" />
            )}
            <div style={{ minWidth: 0, flex: 1 }}>
              <div style={{ display: "flex", alignItems: "center", gap: "6px", flexWrap: "wrap" }}>
                <span
                  style={{
                    fontWeight: 700,
                    fontSize: "13px",
                    color: "#f8fafc",
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                    whiteSpace: "nowrap"
                  }}
                >
                  {livePanelToken ? tokenDisplayName(livePanelToken) : panelRef.lastLabel || panelRef.tokenId}
                </span>
                <span
                  className="mb-st-badge"
                  style={{
                    color: TOKEN_TYPE_COLORS[livePanelToken?.type || panelRef.tokenType || "roomItem"]
                  }}
                >
                  {TOKEN_TYPE_LABELS[livePanelToken?.type || panelRef.tokenType || "roomItem"]}
                </span>
                {angleInfo && angleInfo.quantized !== 0 && (
                  <span className="mb-st-badge" style={{ color: "#93c5fd" }}>
                    회전 {angleInfo.quantized}°
                  </span>
                )}
                {!livePanelToken && (
                  <span className="mb-st-badge mb-st-badge-warn">장면 외 / 숨김</span>
                )}
              </div>
              {livePanelToken && (
                <div style={{ fontSize: "11px", color: "#94a3b8", marginTop: "2px" }}>
                  좌표 ({Math.round(livePanelToken.x)}, {Math.round(livePanelToken.y)}) · 크기{" "}
                  {livePanelToken.width}×{livePanelToken.height}칸
                </div>
              )}
            </div>
          </div>
        ) : (
          <div style={{ fontSize: "12px", color: "#94a3b8" }}>기준 패널 정보 없음</div>
        )}
      </div>

      {/* 스냅 설정 & 허용 토큰 종류 & 태그 필터 */}
      <div className="mb-st-card" style={{ gap: "10px" }}>
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            flexWrap: "wrap",
            gap: "8px"
          }}
        >
          <label
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: "7px",
              fontSize: "12.5px",
              fontWeight: 700,
              color: "#ecfdf5",
              cursor: "pointer"
            }}
          >
            <input
              type="checkbox"
              checked={autoArrangeEnabled}
              onChange={(e) =>
                onUpdateDraft((s) => ({
                  ...s,
                  autoArrangeOnDrop: e.target.checked,
                  updatedAt: Date.now()
                }))
              }
            />
            <span>{"\u{26A1}"} 드롭 시 자동 스냅 정렬</span>
          </label>

          <button
            type="button"
            className="mb-st-btn"
            style={{ padding: "4px 9px", fontSize: "11.5px" }}
            onClick={() => setShowLayoutDetail((v) => !v)}
          >
            {showLayoutDetail
              ? "▾ 여백·정렬 세부 접기"
              : `▸ 여백·정렬 설정 (${formatContainerLayoutSummary(layoutCfg)})`}
          </button>
        </div>

        <div>
          <div style={{ fontSize: "11px", color: "#94a3b8", marginBottom: "5px" }}>
            수용할 토큰 종류
          </div>
          <div style={{ display: "flex", flexWrap: "wrap", gap: "6px" }}>
            {ALL_TOKEN_TYPES.map((tp) => {
              const checked = allowedTypesList.includes(tp)
              return (
                <label
                  key={tp}
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    gap: "5px",
                    padding: "4px 9px",
                    borderRadius: "999px",
                    fontSize: "11.5px",
                    cursor: "pointer",
                    background: checked ? "rgba(59,130,246,.18)" : "rgba(255,255,255,.04)",
                    border: checked
                      ? `1px solid ${TOKEN_TYPE_COLORS[tp]}88`
                      : "1px solid rgba(255,255,255,.1)",
                    color: checked ? TOKEN_TYPE_COLORS[tp] : "#64748b"
                  }}
                >
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={(e) => {
                      const next = e.target.checked
                        ? Array.from(new Set([...allowedTypesList, tp]))
                        : allowedTypesList.filter((x) => x !== tp)
                      onUpdateDraft(
                        (s) => ({
                          ...s,
                          allowedChildTypes:
                            next.length === ALL_TOKEN_TYPES.length ? undefined : next,
                          updatedAt: Date.now()
                        }),
                        true
                      )
                    }}
                  />
                  <span>{TOKEN_TYPE_LABELS[tp]}</span>
                </label>
              )
            })}
          </div>
        </div>

        <TagFilterBuilder
          label="수용할 토큰 태그 필터"
          value={struct.childTagFilter}
          availableTags={availableTags}
          onChange={(nextExpr) =>
            onUpdateDraft(
              (s) => ({
                ...s,
                childTagFilter: nextExpr,
                updatedAt: Date.now()
              }),
              true
            )
          }
        />

        {showLayoutDetail && (
          <ContainerLayoutEditor
            value={layoutCfg}
            fallback={panelField.containerLayout}
            onChange={(nextCfg) =>
              onUpdateDraft((s) => {
                const nextOverrides = { ...(s.containerLayoutOverrides || {}) }
                if (nextCfg) nextOverrides[fieldKey] = nextCfg
                else delete nextOverrides[fieldKey]
                return {
                  ...s,
                  containerLayoutOverrides:
                    Object.keys(nextOverrides).length > 0 ? nextOverrides : undefined,
                  updatedAt: Date.now()
                }
              })
            }
            onReset={() =>
              onUpdateDraft((s) => {
                const nextOverrides = { ...(s.containerLayoutOverrides || {}) }
                delete nextOverrides[fieldKey]
                return {
                  ...s,
                  containerLayoutOverrides:
                    Object.keys(nextOverrides).length > 0 ? nextOverrides : undefined,
                  updatedAt: Date.now()
                }
              })
            }
          />
        )}
      </div>

      {/* 현재 트레이 내부 토큰: 이미지 썸네일 그리드 + 호버 메모 미리보기 */}
      {childrenTokens.length > 0 && (
        <div className="mb-st-card" style={{ gap: "8px" }}>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
            <span style={{ fontSize: "12px", fontWeight: 700, color: "#cbd5e1" }}>
              현재 올라와 있는 토큰 ({childrenTokens.length}개)
            </span>
            <button
              type="button"
              className="mb-st-btn"
              style={{ padding: "3px 8px", fontSize: "11px" }}
              onClick={() => void onBulkManipulate(childrenTokens, "select", true)}
            >
              {"\u{1F3AF}"} 내부 토큰 전체 선택
            </button>
          </div>

          <div style={{ display: "flex", flexWrap: "wrap", gap: "7px" }}>
            {childrenTokens.map((ch) => {
              const isHovered = hoveredChild?.id === ch.id
              return (
                <button
                  key={ch.id}
                  type="button"
                  onMouseEnter={(e) => openChildHover(ch.id, e.currentTarget)}
                  onMouseLeave={() =>
                    setHoveredChildState((cur) => (cur?.id === ch.id ? null : cur))
                  }
                  onFocus={(e) => openChildHover(ch.id, e.currentTarget)}
                  onBlur={() =>
                    setHoveredChildState((cur) => (cur?.id === ch.id ? null : cur))
                  }
                  onClick={() => {
                    setHoveredChildState(null)
                    void onBulkManipulate([ch], "select", true)
                  }}
                  style={{
                    width: "46px",
                    height: "46px",
                    padding: 0,
                    borderRadius: "8px",
                    overflow: "hidden",
                    cursor: "pointer",
                    position: "relative",
                    background: "rgba(15,23,42,.8)",
                    border: isHovered
                      ? `2px solid ${TOKEN_TYPE_COLORS[ch.type]}`
                      : `1px solid ${TOKEN_TYPE_COLORS[ch.type]}66`,
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center",
                    flexShrink: 0,
                    boxShadow: isHovered ? "0 4px 12px rgba(0,0,0,.4)" : "none"
                  }}
                >
                  {ch.imageUrl ? (
                    <img
                      src={ch.imageUrl}
                      alt={tokenDisplayName(ch)}
                      draggable={false}
                      style={{
                        width: "100%",
                        height: "100%",
                        objectFit: "cover",
                        display: "block"
                      }}
                    />
                  ) : (
                    <span
                      style={{
                        fontSize: "10px",
                        fontWeight: 700,
                        color: TOKEN_TYPE_COLORS[ch.type],
                        padding: "2px",
                        textAlign: "center",
                        lineHeight: 1.15,
                        wordBreak: "break-all"
                      }}
                    >
                      {tokenDisplayName(ch).slice(0, 6)}
                    </span>
                  )}
                </button>
              )
            })}
          </div>

          {hoveredChild &&
            hoveredChildState &&
            createPortal(
              <div
                ref={tooltipRef}
                role="tooltip"
                style={{
                  position: "fixed",
                  left: tooltipPos ? `${tooltipPos.left}px` : `${Math.max(8, hoveredChildState.rect.left)}px`,
                  top: tooltipPos ? `${tooltipPos.top}px` : `${hoveredChildState.rect.bottom + 8}px`,
                  visibility: tooltipPos ? "visible" : "hidden",
                  zIndex: 20010,
                  pointerEvents: "none",
                  width: "max-content",
                  maxWidth: "300px",
                  padding: "8px 10px",
                  borderRadius: "8px",
                  background: "rgba(15,23,42,.96)",
                  border: `1px solid ${TOKEN_TYPE_COLORS[hoveredChild.type]}66`,
                  boxShadow: "0 10px 28px rgba(0,0,0,.65)",
                  fontFamily:
                    '-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,"Noto Sans KR",sans-serif',
                  color: "#e5e7eb",
                  display: "flex",
                  flexDirection: "column",
                  gap: "4px",
                  boxSizing: "border-box"
                }}
              >
                <div style={{ display: "flex", alignItems: "center", gap: "6px", flexWrap: "wrap" }}>
                  <span
                    style={{
                      display: "inline-flex",
                      alignItems: "center",
                      padding: "2px 7px",
                      borderRadius: "999px",
                      fontSize: "10.5px",
                      fontWeight: 600,
                      background: "rgba(255,255,255,.08)",
                      color: TOKEN_TYPE_COLORS[hoveredChild.type]
                    }}
                  >
                    {TOKEN_TYPE_LABELS[hoveredChild.type]}
                  </span>
                  <span
                    style={{
                      fontSize: "12px",
                      fontWeight: 700,
                      color: "#f8fafc",
                      wordBreak: "break-word"
                    }}
                  >
                    {tokenDisplayName(hoveredChild)}
                  </span>
                </div>
                <div
                  style={{
                    fontSize: "11.5px",
                    color: getTokenMemoPreview(hoveredChild) ? "#cbd5e1" : "#64748b",
                    whiteSpace: "pre-wrap",
                    wordBreak: "break-word",
                    overflowWrap: "anywhere",
                    lineHeight: 1.4,
                    maxHeight: "160px",
                    overflow: "hidden"
                  }}
                >
                  {getTokenMemoPreview(hoveredChild) || "메모 없음"}
                </div>
              </div>,
              document.body
            )}
        </div>
      )}

      {/* 연결 해제 */}
      <DeleteObjectFooterCard
        objectLabel="트레이"
        isSaving={isSaving}
        onUnlinkOnly={() => onDeleteObject("unlink_only")}
      />
    </div>
  )
}
