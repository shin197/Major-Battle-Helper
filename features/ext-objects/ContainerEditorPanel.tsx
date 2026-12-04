import React, { useMemo, useState } from "react"

import { quantizeAngle90 } from "~utils/container-layout"
import type { BoardStructPartRef, BoardToken, BoardTokenType, StructFieldDef } from "~utils/types"

import {
  ALL_TOKEN_TYPES,
  ContainerLayoutEditor,
  DeleteObjectFooterCard,
  formatContainerLayoutSummary,
  hasAnyLayoutConfig,
  type SpecializedObjectEditorProps,
  StructTagsCard,
  TOKEN_TYPE_COLORS,
  TOKEN_TYPE_LABELS,
  tokenDisplayName
} from "./shared-ui"

function extractFirstRef(val: any): BoardStructPartRef | null {
  if (!val) return null
  const arr = Array.isArray(val) ? val : [val]
  return arr.find((r): r is BoardStructPartRef => !!r && !!r.tokenId) || null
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
    allTokensWithHidden,
    isSaving,
    arrangingKey,
    onUpdateDraft,
    onArrangeContainer,
    onBulkManipulate,
    onSaveAsTemplate,
    onAddStructTags,
    onRemoveStructTag,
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

      {/* 스냅 설정 & 허용 토큰 종류 */}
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
            {showLayoutDetail ? "▾ 여백·정렬 세부 접기" : `▸ 여백·정렬 설정 (${formatContainerLayoutSummary(layoutCfg)})`}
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

      {/* 현재 트레이 내부 토큰 */}
      {childrenTokens.length > 0 && (
        <div className="mb-st-card" style={{ gap: "7px" }}>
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
          <div style={{ display: "flex", flexWrap: "wrap", gap: "5px" }}>
            {childrenTokens.map((ch) => (
              <span
                key={ch.id}
                className="mb-st-badge"
                style={{
                  padding: "3px 8px",
                  border: `1px solid ${TOKEN_TYPE_COLORS[ch.type]}55`,
                  color: "#e2e8f0"
                }}
              >
                {tokenDisplayName(ch)}
              </span>
            ))}
          </div>
        </div>
      )}

      {/* 태그 */}
      <StructTagsCard
        struct={struct}
        isSaving={isSaving}
        onAddTags={onAddStructTags}
        onRemoveTag={onRemoveStructTag}
      />

      {/* 연결 해제 */}
      <DeleteObjectFooterCard
        objectLabel="컨테이너"
        isSaving={isSaving}
        onUnlinkOnly={() => onDeleteObject("unlink_only")}
      />
    </div>
  )
}
