import React, { useMemo, useState } from "react"

import { ccf } from "~core/isolated/ccfolia-api"
import { resolveEffectiveAutoDelete } from "~utils/extension-objects"
import { showToast } from "~utils/isolated/toast"
import type { BoardStructPartRef, BoardToken } from "~utils/types"

import {
  DeleteObjectFooterCard,
  type SpecializedObjectEditorProps,
  StructTagsCard,
  TOKEN_TYPE_COLORS,
  TOKEN_TYPE_LABELS,
  tokenDisplayName
} from "./shared-ui"

function extractRefs(val: any): BoardStructPartRef[] {
  if (!val) return []
  const arr = Array.isArray(val) ? val : [val]
  return arr.filter((r): r is BoardStructPartRef => !!r && !!r.tokenId)
}

export function GroupEditorPanel(props: SpecializedObjectEditorProps) {
  const {
    struct,
    schema,
    storeData,
    allTokensWithHidden,
    tokenOwnerMap,
    isSaving,
    onUpdateDraft,
    onTransferAndBindTokens,
    onRequestBoardPick,
    onBulkManipulate,
    onSaveAsTemplate,
    onAddStructTags,
    onRemoveStructTag,
    onDeleteObject
  } = props

  const [quickAddTokenId, setQuickAddTokenId] = useState("")

  const fieldKey = schema?.fields[0]?.key || "tokens"
  const refs = useMemo(() => extractRefs(struct.parts?.[fieldKey]), [struct.parts, fieldKey])

  const tokenById = useMemo(() => {
    const m = new Map<string, BoardToken>()
    for (const tk of allTokensWithHidden) m.set(tk.id, tk)
    return m
  }, [allTokensWithHidden])

  const memberItems = useMemo(
    () =>
      refs.map((ref) => ({
        ref,
        liveToken: ref.tokenId ? tokenById.get(ref.tokenId) || null : null
      })),
    [refs, tokenById]
  )

  const liveMemberTokens = useMemo(
    () => memberItems.map((m) => m.liveToken).filter((t): t is BoardToken => !!t),
    [memberItems]
  )

  const isMarkerOnlyGroup = useMemo(
    () => refs.length > 0 && refs.every((r) => r.tokenType === "roomMarker"),
    [refs]
  )

  const hasAnyMarker = useMemo(
    () => refs.some((r) => r.tokenType === "roomMarker"),
    [refs]
  )

  const effectiveAutoDelete = resolveEffectiveAutoDelete(struct, schema)

  const addableCandidates = useMemo(() => {
    const currentSet = new Set(refs.map((r) => r.tokenId).filter(Boolean))
    return allTokensWithHidden.filter((t) => !currentSet.has(t.id))
  }, [allTokensWithHidden, refs])

  const handleAddBoardSelection = async () => {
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
      if (matched.length === 0) {
        showToast("ℹ️ 추가할 수 있는 보드 토큰을 찾지 못했습니다.")
        return
      }
      onTransferAndBindTokens(fieldKey, matched, "append")
    } catch (err: any) {
      showToast(`❗ 선택 토큰 불러오기 실패: ${err?.message || "오류"}`)
    }
  }

  const handleRemoveMember = (tokenId?: string) => {
    if (!tokenId) return
    onUpdateDraft(
      (s) => ({
        ...s,
        parts: {
          ...s.parts,
          [fieldKey]: extractRefs(s.parts?.[fieldKey]).filter((r) => r.tokenId !== tokenId)
        },
        updatedAt: Date.now()
      }),
      true
    )
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
      {/* 상단 헤더 */}
      <div
        className="mb-st-card"
        style={{
          background: "linear-gradient(135deg, rgba(56,189,248,.12), rgba(15,23,42,.55))",
          borderColor: "rgba(56,189,248,.32)"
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
            <span style={{ fontSize: "20px" }}>🔗</span>
            <div>
              <div style={{ fontSize: "11px", fontWeight: 700, color: "#7dd3fc" }}>
                그룹 확장 오브젝트
              </div>
              <div style={{ fontSize: "12px", color: "#94a3b8" }}>
                소속 토큰 {refs.length}개 · 함께 드래그 이동 및 일괄 제어
              </div>
            </div>
          </div>

          <button
            type="button"
            className="mb-st-btn mb-st-btn-pick"
            disabled={isSaving || refs.length === 0}
            onClick={() => void onSaveAsTemplate()}
            title="현재 그룹 배치를 재사용 가능한 템플릿으로 저장합니다."
          >
            📦 템플릿으로 저장
          </button>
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
            그룹 이름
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
            placeholder="예: 1페이즈 보스 세트, 마차 그룹"
          />
        </div>
      </div>

      {/* 그룹 동작 & 수명 옵션 */}
      <div className="mb-st-card" style={{ padding: "10px 12px", gap: "8px" }}>
        <div style={{ fontSize: "12.5px", fontWeight: 700, color: "#e2e8f0" }}>
          ⚙️ 동작 및 자동 정리 설정
        </div>

        <label
          style={{
            display: "flex",
            alignItems: "flex-start",
            gap: "8px",
            cursor: "pointer",
            padding: "7px 9px",
            borderRadius: "7px",
            background: struct.syncMovement ? "rgba(52,211,153,.09)" : "rgba(255,255,255,.02)",
            border: struct.syncMovement
              ? "1px solid rgba(52,211,153,.35)"
              : "1px solid rgba(255,255,255,.07)"
          }}
        >
          <input
            type="checkbox"
            style={{ marginTop: "2px" }}
            checked={!!struct.syncMovement}
            onChange={(e) =>
              onUpdateDraft((s) => ({
                ...s,
                syncMovement: e.target.checked,
                updatedAt: Date.now()
              }))
            }
          />
          <div>
            <div style={{ fontSize: "12.5px", fontWeight: 700, color: "#f1f5f9" }}>
              🔗 소속 토큰 전체 연동 이동
            </div>
            <div style={{ fontSize: "11px", color: "#94a3b8" }}>
              그룹 안의 토큰 하나를 드래그해 옮기면 나머지 토큰들도 동일한 거리만큼 함께 이동합니다.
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
                🧹 토큰 모두 삭제 시 자동 정리
              </div>
              <div style={{ fontSize: "10.5px", color: "#94a3b8", lineHeight: 1.35 }}>
                소속 토큰이 방에서 전부 지워지면 빈 그룹도 자동으로 삭제합니다. (단순 숨김은 유지)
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
                📌 장면 전환 마커 보존 (Persistent)
              </div>
              <div style={{ fontSize: "10.5px", color: "#94a3b8", lineHeight: 1.35 }}>
                {isMarkerOnlyGroup
                  ? "현재 마커 전용 그룹입니다. 다른 장면으로 넘어갔다 돌아올 그룹이면 켜두세요."
                  : hasAnyMarker
                    ? "혼합 그룹은 비마커 토큰이 남는 한 자동 유지됩니다."
                    : "마커 패널로만 구성된 그룹이 장면 전환 시 지워지지 않게 보호합니다."}
              </div>
            </div>
          </label>
        </div>
      </div>

      {/* 소속 토큰 추가 및 목록 */}
      <div className="mb-st-card" style={{ gap: "9px" }}>
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            flexWrap: "wrap",
            gap: "8px"
          }}
        >
          <span style={{ fontSize: "13px", fontWeight: 700, color: "#e2e8f0" }}>
            🧩 소속 토큰 ({refs.length}개)
          </span>

          {liveMemberTokens.length > 0 && (
            <div style={{ display: "flex", gap: "5px", flexWrap: "wrap" }}>
              <button
                type="button"
                className="mb-st-btn"
                style={{ padding: "3px 8px", fontSize: "11px" }}
                onClick={() => void onBulkManipulate(liveMemberTokens, "select", true)}
              >
                🎯 보드 전체 선택
              </button>
              <button
                type="button"
                className="mb-st-btn"
                style={{ padding: "3px 8px", fontSize: "11px" }}
                onClick={() => void onBulkManipulate(liveMemberTokens, "show")}
              >
                👁️ 보이기
              </button>
              <button
                type="button"
                className="mb-st-btn"
                style={{ padding: "3px 8px", fontSize: "11px" }}
                onClick={() => void onBulkManipulate(liveMemberTokens, "hide")}
              >
                🙈 숨기기
              </button>
              <button
                type="button"
                className="mb-st-btn"
                style={{ padding: "3px 8px", fontSize: "11px" }}
                onClick={() => void onBulkManipulate(liveMemberTokens, "lock")}
              >
                🔒 위치 고정
              </button>
              <button
                type="button"
                className="mb-st-btn"
                style={{ padding: "3px 8px", fontSize: "11px" }}
                onClick={() => void onBulkManipulate(liveMemberTokens, "unlock")}
              >
                🔓 고정 해제
              </button>
            </div>
          )}
        </div>

        {/* 빠른 추가 바 */}
        <div style={{ display: "flex", gap: "6px", flexWrap: "wrap", alignItems: "center" }}>
          <button
            type="button"
            className="mb-st-btn mb-st-btn-pick"
            onClick={() =>
              onRequestBoardPick(`'${struct.name}' 그룹에 추가할 토큰 선택`, (picked) => {
                onTransferAndBindTokens(fieldKey, [picked], "append")
              })
            }
          >
            🎯 보드 클릭으로 추가
          </button>

          <button
            type="button"
            className="mb-st-btn"
            onClick={() => void handleAddBoardSelection()}
            title="코코포리아 보드에서 현재 드래그 선택된 토큰들을 그룹에 편입합니다."
          >
            ➕ 보드 선택 토큰 가져오기
          </button>

          <select
            className="mb-st-select"
            style={{ flex: 1, minWidth: "180px", fontSize: "12px", padding: "5px 8px" }}
            value={quickAddTokenId}
            onChange={(e) => setQuickAddTokenId(e.target.value)}
          >
            <option value="">-- 목록에서 토큰 추가 ({addableCandidates.length}) --</option>
            {addableCandidates.map((tk) => {
              const otherOwner = tokenOwnerMap.get(tk.id)
              return (
                <option key={tk.id} value={tk.id}>
                  [{TOKEN_TYPE_LABELS[tk.type]}
                  {tk.visible === false ? "·숨김" : ""}] {tokenDisplayName(tk)}
                  {otherOwner && otherOwner.struct.id !== struct.id
                    ? ` (현재: ${otherOwner.struct.name})`
                    : ""}
                </option>
              )
            })}
          </select>

          <button
            type="button"
            className="mb-st-btn mb-st-btn-primary"
            style={{ padding: "5px 10px", fontSize: "12px" }}
            disabled={!quickAddTokenId}
            onClick={() => {
              const target = addableCandidates.find((t) => t.id === quickAddTokenId)
              if (!target) return
              onTransferAndBindTokens(fieldKey, [target], "append")
              setQuickAddTokenId("")
            }}
          >
            + 추가
          </button>
        </div>

        {/* 멤버 카드 리스트 */}
        {memberItems.length === 0 ? (
          <div
            style={{
              padding: "16px",
              borderRadius: "8px",
              border: "1.5px dashed rgba(255,255,255,.14)",
              textAlign: "center",
              fontSize: "12px",
              color: "#64748b"
            }}
          >
            소속된 토큰이 없습니다. 위 버튼으로 보드 토큰을 그룹에 추가해보세요.
          </div>
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
            {memberItems.map(({ ref, liveToken }, idx) => {
              const tType = liveToken?.type || ref.tokenType || "roomItem"
              const thumb = liveToken?.imageUrl || ref.lastImageUrl
              const isOffscene = !liveToken
              return (
                <div
                  key={ref.tokenId || idx}
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: "10px",
                    padding: "8px 10px",
                    borderRadius: "8px",
                    background: "rgba(15,23,42,.5)",
                    border: isOffscene
                      ? "1px solid rgba(245,158,11,.32)"
                      : "1px solid rgba(255,255,255,.08)"
                  }}
                >
                  <div style={{ display: "flex", alignItems: "center", gap: "9px", minWidth: 0 }}>
                    {thumb ? (
                      <img className="mb-st-thumb" src={thumb} alt="" />
                    ) : (
                      <div className="mb-st-thumb" />
                    )}
                    <div style={{ minWidth: 0 }}>
                      <div
                        style={{
                          display: "flex",
                          alignItems: "center",
                          gap: "6px",
                          flexWrap: "wrap"
                        }}
                      >
                        <span style={{ fontWeight: 700, fontSize: "13px", color: "#f8fafc" }}>
                          {liveToken ? tokenDisplayName(liveToken) : ref.lastLabel || ref.tokenId}
                        </span>
                        <span
                          className="mb-st-badge"
                          style={{
                            color: TOKEN_TYPE_COLORS[tType],
                            border: `1px solid ${TOKEN_TYPE_COLORS[tType]}55`
                          }}
                        >
                          {TOKEN_TYPE_LABELS[tType]}
                        </span>
                        {isOffscene ? (
                          <span className="mb-st-badge mb-st-badge-warn">장면 외 / 삭제됨</span>
                        ) : liveToken.visible === false ? (
                          <span className="mb-st-badge mb-st-badge-warn">숨김(집어넣기)</span>
                        ) : null}
                      </div>
                      {liveToken && (
                        <div style={{ fontSize: "11px", color: "#64748b", marginTop: "2px" }}>
                          좌표: ({Math.round(liveToken.x)}, {Math.round(liveToken.y)}) · 크기:{" "}
                          {liveToken.width}×{liveToken.height}
                        </div>
                      )}
                    </div>
                  </div>

                  <div style={{ display: "flex", gap: "5px", flexShrink: 0 }}>
                    {liveToken && liveToken.visible !== false && (
                      <button
                        type="button"
                        className="mb-st-btn"
                        style={{ padding: "4px 8px", fontSize: "11px" }}
                        onClick={() => void onBulkManipulate([liveToken], "select", true)}
                      >
                        🎯 선택
                      </button>
                    )}
                    <button
                      type="button"
                      className="mb-st-btn mb-st-btn-danger"
                      style={{ padding: "4px 8px", fontSize: "11px" }}
                      onClick={() => handleRemoveMember(ref.tokenId)}
                      title="이 토큰만 그룹에서 제외합니다 (토큰은 보드에 남음)"
                    >
                      제외
                    </button>
                  </div>
                </div>
              )
            })}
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
        objectLabel="그룹"
        tokenCount={refs.length}
        isSaving={isSaving}
        onUnlinkOnly={() => onDeleteObject("unlink_only")}
        onDeleteWithTokens={() => onDeleteObject("delete_tokens")}
      />
    </div>
  )
}
