import React, { useMemo, useState } from "react"

import { ccf } from "~core/isolated/ccfolia-api"
import { showToast } from "~utils/isolated/toast"
import type { BoardStructPartRef, BoardToken } from "~utils/types"

import {
  shortTokenOptionLabel,
  type SpecializedObjectEditorProps,
  StructTagsCard,
  TOKEN_TYPE_COLORS,
  TOKEN_TYPE_LABELS,
  tokenDisplayName,
  UNLINK_BTN_LABEL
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
    allTokensWithHidden,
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
        showToast("\u{2139}\u{FE0F} 현재 보드에서 선택된 토큰이 없습니다.")
        return
      }
      const idSet = new Set(selectedObjects.map((o) => o.id))
      const matched = allTokensWithHidden.filter((t) => idSet.has(t.id))
      if (matched.length === 0) {
        showToast("\u{2139}\u{FE0F} 추가할 수 있는 보드 토큰을 찾지 못했습니다.")
        return
      }
      onTransferAndBindTokens(fieldKey, matched, "append")
    } catch (err: any) {
      showToast(`\u{2757} 선택 토큰 불러오기 실패: ${err?.message || "오류"}`)
    }
  }

  const handleRemoveMember = (tokenId?: string) => {
    if (!tokenId) return
    if (refs.length <= 2) {
      void onDeleteObject("unlink_only")
      return
    }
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
    <div style={{ display: "flex", flexDirection: "column", gap: "10px", minWidth: 0 }}>
      {/* 상단 바: 그룹 이름 + 연동 이동 + 템플릿 + 해제 */}
      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: "8px",
          flexWrap: "wrap",
          minWidth: 0
        }}
      >
        <input
          className="mb-st-input"
          style={{ flex: "1 1 160px", minWidth: 0 }}
          placeholder="그룹 이름"
          value={struct.name}
          onChange={(e) =>
            onUpdateDraft((s) => ({
              ...s,
              name: e.target.value,
              updatedAt: Date.now()
            }))
          }
        />

        <label
          style={{
            display: "inline-flex",
            alignItems: "center",
            gap: "6px",
            padding: "6px 10px",
            borderRadius: "7px",
            fontSize: "12px",
            cursor: "pointer",
            background: struct.syncMovement ? "rgba(52,211,153,.12)" : "rgba(255,255,255,.03)",
            border: struct.syncMovement
              ? "1px solid rgba(52,211,153,.4)"
              : "1px solid rgba(255,255,255,.1)",
            flexShrink: 0
          }}
        >
          <input
            type="checkbox"
            checked={!!struct.syncMovement}
            onChange={(e) =>
              onUpdateDraft((s) => ({
                ...s,
                syncMovement: e.target.checked,
                updatedAt: Date.now()
              }))
            }
          />
          <span>{"\u{1F6D7}"} 연동 이동</span>
        </label>

        <button
          type="button"
          className="mb-st-btn mb-st-btn-pick"
          style={{ padding: "6px 10px", fontSize: "12px" }}
          disabled={isSaving || refs.length < 2}
          title="현재 그룹 구성을 템플릿으로 저장"
          onClick={() => void onSaveAsTemplate()}
        >
          {"\u{1F4E6}"} 템플릿
        </button>

        <button
          type="button"
          className="mb-st-btn"
          style={{
            padding: "6px 10px",
            fontSize: "12px",
            borderColor: "rgba(251,191,36,.4)",
            color: "#fde68a"
          }}
          disabled={isSaving}
          title="보드 토큰은 남기고 그룹 등록을 해제합니다."
          onClick={() => void onDeleteObject("unlink_only")}
        >
          {UNLINK_BTN_LABEL}
        </button>
      </div>

      {/* 소속 토큰 카드 */}
      <div className="mb-st-card" style={{ gap: "9px" }}>
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            flexWrap: "wrap",
            gap: "6px"
          }}
        >
          <span style={{ fontSize: "13px", fontWeight: 700, color: "#e2e8f0" }}>
            소속 토큰 ({refs.length}개)
          </span>

          {liveMemberTokens.length > 0 && (
            <div style={{ display: "flex", flexWrap: "wrap", gap: "5px" }}>
              <button
                type="button"
                className="mb-st-btn"
                style={{ padding: "4px 8px", fontSize: "11.5px" }}
                onClick={() => void onBulkManipulate(liveMemberTokens, "select", true)}
              >
                {"\u{1F3AF}"} 전체 선택
              </button>
              <button
                type="button"
                className="mb-st-btn"
                style={{ padding: "4px 8px", fontSize: "11.5px" }}
                onClick={() => void onBulkManipulate(liveMemberTokens, "show")}
              >
                표시
              </button>
              <button
                type="button"
                className="mb-st-btn"
                style={{ padding: "4px 8px", fontSize: "11.5px" }}
                onClick={() => void onBulkManipulate(liveMemberTokens, "hide")}
              >
                숨김
              </button>
              <button
                type="button"
                className="mb-st-btn"
                style={{ padding: "4px 8px", fontSize: "11.5px" }}
                onClick={() => void onBulkManipulate(liveMemberTokens, "lock")}
              >
                고정
              </button>
              <button
                type="button"
                className="mb-st-btn"
                style={{ padding: "4px 8px", fontSize: "11.5px" }}
                onClick={() => void onBulkManipulate(liveMemberTokens, "unlock")}
              >
                고정 해제
              </button>
            </div>
          )}
        </div>

        {/* 토큰 추가 바 */}
        <div style={{ display: "flex", gap: "6px", flexWrap: "wrap", alignItems: "center", minWidth: 0 }}>
          <button
            type="button"
            className="mb-st-btn mb-st-btn-pick"
            style={{ padding: "5px 9px", fontSize: "12px" }}
            onClick={() =>
              onRequestBoardPick(`'${struct.name}'에 추가할 토큰 클릭`, (picked) => {
                onTransferAndBindTokens(fieldKey, [picked], "append")
              })
            }
          >
            {"\u{1F3AF}"} 보드 클릭 추가
          </button>

          <button
            type="button"
            className="mb-st-btn"
            style={{ padding: "5px 9px", fontSize: "12px" }}
            onClick={() => void handleAddBoardSelection()}
          >
            + 보드 선택 불러오기
          </button>

          <select
            className="mb-st-select"
            style={{ flex: 1, width: 0, minWidth: "130px", fontSize: "12px", padding: "5px 8px" }}
            value={quickAddTokenId}
            onChange={(e) => {
              const id = e.target.value
              setQuickAddTokenId("")
              const target = addableCandidates.find((t) => t.id === id)
              if (target) {
                onTransferAndBindTokens(fieldKey, [target], "append")
              }
            }}
          >
            <option value="">+ 목록에서 추가 ({addableCandidates.length})</option>
            {addableCandidates.map((tk) => (
              <option key={tk.id} value={tk.id}>
                {shortTokenOptionLabel(tk)}
              </option>
            ))}
          </select>
        </div>

        {/* 멤버 카드 리스트 */}
        <div style={{ display: "flex", flexDirection: "column", gap: "6px", minWidth: 0 }}>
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
                  padding: "7px 10px",
                  borderRadius: "8px",
                  background: "rgba(15,23,42,.5)",
                  border: isOffscene
                    ? "1px solid rgba(245,158,11,.32)"
                    : "1px solid rgba(255,255,255,.08)",
                  minWidth: 0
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
                      <span
                        style={{
                          fontWeight: 700,
                          fontSize: "13px",
                          color: "#f8fafc",
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                          whiteSpace: "nowrap",
                          maxWidth: "280px"
                        }}
                      >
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
                        <span className="mb-st-badge mb-st-badge-warn">장면 외</span>
                      ) : liveToken.visible === false ? (
                        <span className="mb-st-badge mb-st-badge-warn">숨김</span>
                      ) : null}
                    </div>
                    {liveToken && (
                      <div style={{ fontSize: "11px", color: "#64748b", marginTop: "2px" }}>
                        ({Math.round(liveToken.x)}, {Math.round(liveToken.y)}) · {liveToken.width}×{liveToken.height}칸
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
                      {"\u{1F3AF}"} 선택
                    </button>
                  )}
                  <button
                    type="button"
                    className="mb-st-btn mb-st-btn-danger"
                    style={{ padding: "4px 8px", fontSize: "11px" }}
                    onClick={() => handleRemoveMember(ref.tokenId)}
                    title={refs.length <= 2 ? "1개만 남으면 그룹이 해제됩니다." : "그룹에서 제외"}
                  >
                    제외
                  </button>
                </div>
              </div>
            )
          })}
        </div>
      </div>

      {/* 태그 */}
      <StructTagsCard
        struct={struct}
        isSaving={isSaving}
        onAddTags={onAddStructTags}
        onRemoveTag={onRemoveStructTag}
      />

    </div>
  )
}
