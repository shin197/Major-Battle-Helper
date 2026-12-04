import React, { useMemo, useState } from "react"

import { quantizeAngle90 } from "~utils/container-layout"
import { resolveEffectiveAutoDelete } from "~utils/extension-objects"
import type { BoardStructPartRef, BoardToken, BoardTokenType, StructFieldDef } from "~utils/types"

import {
  ALL_TOKEN_TYPES,
  ContainerLayoutEditor,
  DeleteObjectFooterCard,
  formatContainerLayoutSummary,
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
    tokenOwnerMap,
    isSaving,
    arrangingKey,
    onUpdateDraft,
    onTransferAndBindTokens,
    onRequestBoardPick,
    onArrangeContainer,
    onBulkManipulate,
    onSaveAsTemplate,
    onAddStructTags,
    onRemoveStructTag,
    onDeleteObject
  } = props

  const [replaceTokenId, setReplaceTokenId] = useState("")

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

  const effectiveAutoDelete = resolveEffectiveAutoDelete(struct, schema)

  const allowedTypesList: BoardTokenType[] =
    struct.allowedChildTypes !== undefined
      ? struct.allowedChildTypes
      : panelField.allowedTypes !== undefined
        ? panelField.allowedTypes
        : ALL_TOKEN_TYPES

  const layoutCfg = struct.containerLayoutOverrides?.[fieldKey]

  const angleInfo = useMemo(() => {
    if (!livePanelToken) return null
    return quantizeAngle90(livePanelToken.angle)
  }, [livePanelToken?.angle])

  const panelCandidates = useMemo(
    () =>
      allTokensWithHidden.filter(
        (t) =>
          (t.type === "roomItem" || t.type === "roomMarker" || t.type === "roomCharacter") &&
          t.id !== panelRef?.tokenId
      ),
    [allTokensWithHidden, panelRef?.tokenId]
  )

  const busyKey = `${struct.id}:${fieldKey}:0`
  const isArranging = arrangingKey === busyKey

  const isMarkerPanel = (livePanelToken?.type || panelRef?.tokenType) === "roomMarker"

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
      {/* 상단 헤더 + 즉시 정렬 바 */}
      <div
        className="mb-st-card"
        style={{
          background: "linear-gradient(135deg, rgba(52,211,153,.13), rgba(15,23,42,.55))",
          borderColor: "rgba(52,211,153,.35)"
        }}
      >
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: "10px",
            flexWrap: "wrap"
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
            <span style={{ fontSize: "20px" }}>📥</span>
            <div>
              <div style={{ fontSize: "11px", fontWeight: 700, color: "#6ee7b7" }}>
                컨테이너 (스냅 트레이) 확장 오브젝트
              </div>
              <div style={{ fontSize: "12px", color: "#94a3b8" }}>
                내부 감지 토큰 {childrenTokens.length}개 · {formatContainerLayoutSummary(layoutCfg)}
              </div>
            </div>
          </div>

          <div style={{ display: "flex", gap: "6px", flexWrap: "wrap" }}>
            <button
              type="button"
              className="mb-st-btn mb-st-btn-primary"
              disabled={!livePanelToken || isArranging}
              onClick={() => void onArrangeContainer(panelField, 0)}
              title="현재 트레이 내부에 올라와 있는 토큰들을 규칙에 맞춰 즉시 정렬합니다."
            >
              {isArranging ? "정렬 중..." : "✨ 지금 내부 토큰 정렬"}
            </button>
            <button
              type="button"
              className="mb-st-btn mb-st-btn-pick"
              disabled={isSaving || !panelRef}
              onClick={() => void onSaveAsTemplate()}
            >
              📦 템플릿 저장
            </button>
          </div>
        </div>

        <div style={{ marginTop: "4px" }}>
          <label
            style={{
              display: "block",
              fontSize: "11.5px",
              color: "#94a3b8",
              marginBottom: "4px"
            }}
          >
            컨테이너(트레이) 이름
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
            placeholder="예: 메튜 버프 트레이, 손패 슬롯, 대기석"
          />
        </div>
      </div>

      {/* 기준 트레이 패널 카드 */}
      <div className="mb-st-card" style={{ gap: "8px" }}>
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            flexWrap: "wrap",
            gap: "6px"
          }}
        >
          <span style={{ fontSize: "12.5px", fontWeight: 700, color: "#e2e8f0" }}>
            🖼️ 트레이 기준 패널
          </span>

          <div style={{ display: "flex", gap: "6px", flexWrap: "wrap" }}>
            {livePanelToken && livePanelToken.visible !== false && (
              <button
                type="button"
                className="mb-st-btn"
                style={{ padding: "4px 9px", fontSize: "11.5px" }}
                onClick={() => void onBulkManipulate([livePanelToken], "select", true)}
              >
                🎯 보드에서 선택
              </button>
            )}
            <button
              type="button"
              className="mb-st-btn mb-st-btn-pick"
              style={{ padding: "4px 9px", fontSize: "11.5px" }}
              onClick={() =>
                onRequestBoardPick(`'${struct.name}'의 기준 트레이 패널 선택`, (picked) => {
                  onTransferAndBindTokens(fieldKey, [picked], "replace")
                })
              }
            >
              🎯 보드 클릭으로 패널 지정
            </button>
          </div>
        </div>

        {panelRef ? (
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: "10px",
              padding: "9px 11px",
              borderRadius: "8px",
              background: "rgba(15,23,42,.55)",
              border: livePanelToken
                ? "1px solid rgba(52,211,153,.32)"
                : "1px solid rgba(245,158,11,.35)"
            }}
          >
            <div style={{ display: "flex", alignItems: "center", gap: "10px", minWidth: 0 }}>
              {(livePanelToken?.imageUrl || panelRef.lastImageUrl) ? (
                <img
                  className="mb-st-thumb"
                  src={livePanelToken?.imageUrl || panelRef.lastImageUrl}
                  alt=""
                />
              ) : (
                <div className="mb-st-thumb" />
              )}
              <div style={{ minWidth: 0 }}>
                <div style={{ display: "flex", alignItems: "center", gap: "6px", flexWrap: "wrap" }}>
                  <span style={{ fontWeight: 700, fontSize: "13px", color: "#f8fafc" }}>
                    {livePanelToken
                      ? tokenDisplayName(livePanelToken)
                      : panelRef.lastLabel || panelRef.tokenId}
                  </span>
                  <span
                    className="mb-st-badge"
                    style={{
                      color:
                        TOKEN_TYPE_COLORS[livePanelToken?.type || panelRef.tokenType || "roomItem"]
                    }}
                  >
                    {TOKEN_TYPE_LABELS[livePanelToken?.type || panelRef.tokenType || "roomItem"]}
                  </span>
                  {angleInfo && (
                    <span className="mb-st-badge" style={{ color: "#93c5fd" }}>
                      회전 {angleInfo.quantized}°
                      {angleInfo.nonOrthogonalWarning
                        ? ` (원본 ${Math.round(livePanelToken?.angle || 0)}°)`
                        : ""}
                    </span>
                  )}
                  {!livePanelToken && (
                    <span className="mb-st-badge mb-st-badge-warn">장면 외 / 숨김</span>
                  )}
                </div>
                {livePanelToken && (
                  <div style={{ fontSize: "11px", color: "#94a3b8", marginTop: "2px" }}>
                    좌표: ({Math.round(livePanelToken.x)}, {Math.round(livePanelToken.y)}) · 크기:{" "}
                    {livePanelToken.width}×{livePanelToken.height}칸
                  </div>
                )}
              </div>
            </div>
          </div>
        ) : (
          <div
            style={{
              padding: "14px",
              borderRadius: "8px",
              border: "1.5px dashed rgba(255,255,255,.15)",
              textAlign: "center",
              fontSize: "12px",
              color: "#64748b"
            }}
          >
            아직 지정된 기준 패널이 없습니다. 보드에서 스크린 패널이나 마커 패널을 지정해주세요.
          </div>
        )}

        <div style={{ display: "flex", gap: "6px", alignItems: "center" }}>
          <select
            className="mb-st-select"
            style={{ flex: 1, fontSize: "12px", padding: "5px 8px" }}
            value={replaceTokenId}
            onChange={(e) => setReplaceTokenId(e.target.value)}
          >
            <option value="">-- 목록에서 다른 패널로 교체 ({panelCandidates.length}) --</option>
            {panelCandidates.map((tk) => {
              const owner = tokenOwnerMap.get(tk.id)
              return (
                <option key={tk.id} value={tk.id}>
                  [{TOKEN_TYPE_LABELS[tk.type]}] {tokenDisplayName(tk)} ({tk.width}×{tk.height})
                  {owner && owner.struct.id !== struct.id ? ` · 현재: ${owner.struct.name}` : ""}
                </option>
              )
            })}
          </select>
          <button
            type="button"
            className="mb-st-btn"
            style={{ padding: "5px 10px", fontSize: "12px" }}
            disabled={!replaceTokenId}
            onClick={() => {
              const picked = panelCandidates.find((t) => t.id === replaceTokenId)
              if (!picked) return
              onTransferAndBindTokens(fieldKey, [picked], "replace")
              setReplaceTokenId("")
            }}
          >
            교체
          </button>
        </div>
      </div>

      {/* 스냅 동작 & 수명 스위치 */}
      <div className="mb-st-card" style={{ padding: "10px 12px", gap: "8px" }}>
        <div style={{ fontSize: "12.5px", fontWeight: 700, color: "#e2e8f0" }}>
          ⚡ 스냅 자동화 및 수명 옵션
        </div>

        <label
          style={{
            display: "flex",
            alignItems: "flex-start",
            gap: "8px",
            cursor: "pointer",
            padding: "8px 10px",
            borderRadius: "7px",
            background: autoArrangeEnabled ? "rgba(16,185,129,.12)" : "rgba(255,255,255,.02)",
            border: autoArrangeEnabled
              ? "1px solid rgba(52,211,153,.42)"
              : "1px solid rgba(255,255,255,.08)"
          }}
        >
          <input
            type="checkbox"
            style={{ marginTop: "2px" }}
            checked={autoArrangeEnabled}
            onChange={(e) =>
              onUpdateDraft((s) => ({
                ...s,
                autoArrangeOnDrop: e.target.checked,
                updatedAt: Date.now()
              }))
            }
          />
          <div>
            <div style={{ fontSize: "12.5px", fontWeight: 700, color: "#ecfdf5" }}>
              ⚡ 토큰을 트레이 위에 놓을 때 즉시 자동 스냅 (Auto-Snap on Drop)
            </div>
            <div style={{ fontSize: "11px", color: "#94a3b8", lineHeight: 1.4 }}>
              허용된 토큰을 보드 위에서 이 트레이 안으로 드래그해 놓거나 생성하면(방장 클라이언트 기준), 버튼을 누르지 않아도 빈 격자 슬롯으로 자동 정렬합니다. (<code>거부</code> 정책 초과 시 원래 위치로 되돌림)
            </div>
          </div>
        </label>

        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "8px" }}>
          <label
            style={{
              display: "flex",
              alignItems: "flex-start",
              gap: "8px",
              cursor: "pointer",
              padding: "7px 9px",
              borderRadius: "7px",
              background: effectiveAutoDelete ? "rgba(59,130,246,.08)" : "rgba(255,255,255,.02)",
              border: effectiveAutoDelete
                ? "1px solid rgba(59,130,246,.32)"
                : "1px solid rgba(255,255,255,.07)"
            }}
          >
            <input
              type="checkbox"
              style={{ marginTop: "2px" }}
              checked={effectiveAutoDelete}
              onChange={(e) =>
                onUpdateDraft((s) => ({
                  ...s,
                  autoDeleteWhenEmpty: e.target.checked,
                  updatedAt: Date.now()
                }))
              }
            />
            <div>
              <div style={{ fontSize: "12px", fontWeight: 700, color: "#e2e8f0" }}>
                🧹 기준 패널 삭제 시 자동 정리
              </div>
              <div style={{ fontSize: "10.5px", color: "#94a3b8" }}>
                트레이 기준 패널이 보드에서 삭제되면 이 컨테이너 설정도 자동으로 지웁니다.
              </div>
            </div>
          </label>

          <label
            style={{
              display: "flex",
              alignItems: "flex-start",
              gap: "8px",
              cursor: "pointer",
              padding: "7px 9px",
              borderRadius: "7px",
              background: struct.persistent ? "rgba(245,158,11,.1)" : "rgba(255,255,255,.02)",
              border: struct.persistent
                ? "1px solid rgba(245,158,11,.38)"
                : "1px solid rgba(255,255,255,.07)"
            }}
          >
            <input
              type="checkbox"
              style={{ marginTop: "2px" }}
              checked={!!struct.persistent}
              onChange={(e) =>
                onUpdateDraft((s) => ({
                  ...s,
                  persistent: e.target.checked,
                  updatedAt: Date.now()
                }))
              }
            />
            <div>
              <div style={{ fontSize: "12px", fontWeight: 700, color: "#e2e8f0" }}>
                📌 장면 전환 시 보존 (Persistent)
              </div>
              <div style={{ fontSize: "10.5px", color: "#94a3b8" }}>
                {isMarkerPanel
                  ? "마커 패널 트레이입니다. 장면 전환 시 삭제되지 않게 보호하려면 체크하세요."
                  : "마커 패널을 트레이로 쓸 때 장면 전환 자동 삭제를 방지합니다."}
              </div>
            </div>
          </label>
        </div>
      </div>

      {/* 정밀 레이아웃 & 허용 자식 타입 */}
      <div className="mb-st-card" style={{ gap: "9px" }}>
        <div style={{ fontSize: "12.5px", fontWeight: 700, color: "#93c5fd" }}>
          📐 슬롯 배치 규칙 및 허용 토큰 종류
        </div>

        <div>
          <div style={{ fontSize: "11px", color: "#94a3b8", marginBottom: "5px" }}>
            트레이에 담을 허용 토큰 종류:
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
      </div>

      {/* 현재 트레이 내부 자식 토큰 미리보기 */}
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
            📦 현재 트레이 위에 감지된 토큰 ({childrenTokens.length}개)
          </span>
          {childrenTokens.length > 0 && (
            <button
              type="button"
              className="mb-st-btn"
              style={{ padding: "3px 8px", fontSize: "11px" }}
              onClick={() => void onBulkManipulate(childrenTokens, "select", true)}
            >
              🎯 내부 토큰 전체 선택
            </button>
          )}
        </div>

        {childrenTokens.length === 0 ? (
          <div style={{ fontSize: "11.5px", color: "#64748b", padding: "6px 2px" }}>
            현재 트레이 영역 위에 올라와 있는 허용 토큰이 없습니다.
          </div>
        ) : (
          <div style={{ display: "flex", flexWrap: "wrap", gap: "6px" }}>
            {childrenTokens.map((ch) => (
              <span
                key={ch.id}
                className="mb-st-badge"
                style={{
                  padding: "4px 8px",
                  gap: "6px",
                  background: "rgba(15,23,42,.65)",
                  border: `1px solid ${TOKEN_TYPE_COLORS[ch.type]}44`,
                  color: "#e2e8f0"
                }}
              >
                {ch.imageUrl && (
                  <img
                    src={ch.imageUrl}
                    alt=""
                    style={{ width: "16px", height: "16px", borderRadius: "3px", objectFit: "contain" }}
                  />
                )}
                <span>{tokenDisplayName(ch)}</span>
              </span>
            ))}
          </div>
        )}
      </div>

      {/* 태그 자동 동기화 */}
      <StructTagsCard
        struct={struct}
        isSaving={isSaving}
        onAddTags={onAddStructTags}
        onRemoveTag={onRemoveStructTag}
      />

      {/* 하단 해제/삭제 */}
      <DeleteObjectFooterCard
        objectLabel="컨테이너"
        tokenCount={panelRef ? 1 : 0}
        isSaving={isSaving}
        onUnlinkOnly={() => onDeleteObject("unlink_only")}
        onDeleteWithTokens={() => onDeleteObject("delete_tokens")}
      />
    </div>
  )
}
