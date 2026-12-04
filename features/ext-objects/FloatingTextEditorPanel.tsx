import React, { useEffect, useMemo, useState } from "react"

import { ccf } from "~core/isolated/ccfolia-api"
import {
  resolveFloatingTextExtConfig,
  sanitizeFloatingTextSingleLine
} from "~utils/extension-objects"
import { showToast } from "~utils/isolated/toast"
import type { BoardStructPartRef, BoardToken, FloatingTextExtConfig } from "~utils/types"

import {
  DeleteObjectFooterCard,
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

export function FloatingTextEditorPanel(props: SpecializedObjectEditorProps) {
  const {
    struct,
    storeData,
    allTokensWithHidden,
    isSaving,
    onUpdateDraft,
    onBulkManipulate,
    onSaveAsTemplate,
    onAddStructTags,
    onRemoveStructTag,
    onDeleteObject
  } = props

  const [busyText, setBusyText] = useState(false)

  const panelRef = useMemo(() => extractFirstRef(struct.parts?.panel), [struct.parts])

  const tokenById = useMemo(() => {
    const m = new Map<string, BoardToken>()
    for (const tk of allTokensWithHidden) m.set(tk.id, tk)
    return m
  }, [allTokensWithHidden])

  const livePanel = panelRef?.tokenId ? tokenById.get(panelRef.tokenId) || null : null
  const currentOwnerName = livePanel?.ownerName ?? ""
  const [textInput, setTextInput] = useState<string>(currentOwnerName)

  useEffect(() => {
    setTextInput(currentOwnerName)
  }, [struct.id, panelRef?.tokenId, currentOwnerName])

  const extCfg = useMemo(() => resolveFloatingTextExtConfig(struct.extConfig), [struct.extConfig])

  const patchExtConfig = (patch: Partial<FloatingTextExtConfig>) => {
    onUpdateDraft((s) => ({
      ...s,
      extConfig: {
        ...(s.extConfig || {}),
        ...patch
      },
      updatedAt: Date.now()
    }))
  }

  const handleApplyFloatingText = async (rawNext: string | null) => {
    if (!panelRef?.tokenId) {
      showToast("\u{2757} 기준 스크린 토큰을 찾을 수 없습니다.")
      return
    }
    setBusyText(true)
    try {
      const clean = sanitizeFloatingTextSingleLine(rawNext)
      const nextOwnerName = clean.length > 0 ? clean : null

      const savedStruct = storeData.structs.find((s) => s.id === struct.id)
      const savedPanelRef = savedStruct ? extractFirstRef(savedStruct.parts?.panel) : null
      const canUseRpc = !!savedStruct && savedPanelRef?.tokenId === panelRef.tokenId

      if (canUseRpc) {
        const res = await ccf.structs.setFloatingText(struct.id, nextOwnerName, {
          ensureMessageClickAction: extCfg.editableByAnyone
        })
        if (!res.ok) {
          showToast(`\u{2757} ${res.reason || "적용 실패"}`)
          return
        }
      } else {
        const patchData: Record<string, any> = {
          owner: null,
          ownerName: nextOwnerName
        }
        if (livePanel?.closed === true) {
          patchData.closed = false
        }
        if (
          extCfg.editableByAnyone &&
          (!livePanel?.clickAction || livePanel.clickAction.type !== "message")
        ) {
          patchData.clickAction = { type: "message", text: "" }
        }
        await ccf.tokens.patch(panelRef.tokenId, patchData)
      }

      setTextInput(nextOwnerName || "")
      onUpdateDraft((s) => ({ ...s }), true)
      showToast(
        nextOwnerName ? `\u{1F4AC} '${nextOwnerName}' 적용 완료` : "플로팅 텍스트를 비웠습니다."
      )
    } catch (err: any) {
      showToast(`\u{2757} 텍스트 변경 실패: ${err?.message || "오류"}`)
    } finally {
      setBusyText(false)
    }
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "10px", minWidth: 0 }}>
      {/* 헤더: 이름 + 보드 선택 + 템플릿 저장 */}
      <div
        style={{
          display: "grid",
          gridTemplateColumns: "1fr auto",
          gap: "8px",
          alignItems: "end"
        }}
      >
        <div>
          <label
            style={{ display: "block", fontSize: "11.5px", color: "#94a3b8", marginBottom: "4px" }}
          >
            오브젝트 이름
          </label>
          <input
            className="mb-st-input"
            style={{ width: "100%" }}
            value={struct.name}
            onChange={(e) =>
              onUpdateDraft((s) => ({ ...s, name: e.target.value, updatedAt: Date.now() }))
            }
          />
        </div>
        <div style={{ display: "flex", gap: "6px" }}>
          {livePanel && (
            <button
              type="button"
              className="mb-st-btn"
              onClick={() => void onBulkManipulate([livePanel], "select", true)}
            >
              {"\u{1F3AF}"} 보드에서 선택
            </button>
          )}
          <button
            type="button"
            className="mb-st-btn mb-st-btn-pick"
            disabled={isSaving}
            onClick={() => void onSaveAsTemplate()}
          >
            {"\u{1F4E6}"} 템플릿 저장
          </button>
        </div>
      </div>

      {/* 플로팅 텍스트 편집 카드 */}
      <div className="mb-st-card" style={{ borderColor: "rgba(253,224,71,.35)", gap: "9px" }}>
        <span style={{ fontSize: "12.5px", fontWeight: 700, color: "#fde047" }}>
          {"\u{1F4AC}"} 표시 문구
        </span>

        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            minHeight: "44px",
            padding: "8px 12px",
            borderRadius: "8px",
            background: "rgba(15,23,42,.65)",
            border: "1px solid rgba(255,255,255,.08)",
            minWidth: 0
          }}
        >
          {currentOwnerName ? (
            <span
              style={{
                display: "inline-block",
                maxWidth: "100%",
                padding: "5px 14px",
                borderRadius: "999px",
                background: "rgba(0,0,0,.72)",
                color: "#ffffff",
                fontSize: "13px",
                fontWeight: 700,
                whiteSpace: "nowrap",
                overflow: "hidden",
                textOverflow: "ellipsis"
              }}
              title={currentOwnerName}
            >
              {currentOwnerName}
            </span>
          ) : (
            <span style={{ fontSize: "12px", color: "#64748b" }}>표시 중인 텍스트 없음</span>
          )}
        </div>

        <div style={{ display: "flex", gap: "6px", alignItems: "center", minWidth: 0 }}>
          <input
            className="mb-st-input"
            style={{ flex: 1 }}
            value={textInput}
            disabled={!panelRef?.tokenId || busyText || isSaving}
            onChange={(e) => setTextInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault()
                void handleApplyFloatingText(textInput)
              }
            }}
            placeholder="표시할 한 줄 문구 입력 후 Enter..."
          />
          <button
            type="button"
            className="mb-st-btn mb-st-btn-primary"
            disabled={!panelRef?.tokenId || busyText || isSaving}
            onClick={() => void handleApplyFloatingText(textInput)}
          >
            적용
          </button>
          <button
            type="button"
            className="mb-st-btn"
            disabled={!panelRef?.tokenId || busyText || isSaving || !currentOwnerName}
            onClick={() => void handleApplyFloatingText(null)}
          >
            비우기
          </button>
        </div>

        <label
          style={{
            display: "inline-flex",
            alignItems: "center",
            gap: "7px",
            fontSize: "12px",
            color: "#e2e8f0",
            cursor: "pointer"
          }}
        >
          <input
            type="checkbox"
            checked={extCfg.editableByAnyone}
            onChange={(e) => patchExtConfig({ editableByAnyone: e.target.checked })}
          />
          <span>모두가 편집가능 (클릭 액션 메시지 첫 줄로 문구 변경)</span>
        </label>
      </div>

      {/* 귀속된 기준 스크린 토큰 (변경 불가, 읽기 전용) */}
      <div className="mb-st-card" style={{ gap: "8px" }}>
        <div style={{ display: "flex", alignItems: "center", gap: "6px" }}>
          <span style={{ fontSize: "12.5px", fontWeight: 700, color: "#e2e8f0" }}>
            기준 토큰
          </span>
          <span
            className="mb-st-badge"
            style={{
              color: TOKEN_TYPE_COLORS.roomItem,
              background: `${TOKEN_TYPE_COLORS.roomItem}18`,
              border: `1px solid ${TOKEN_TYPE_COLORS.roomItem}44`
            }}
          >
            {TOKEN_TYPE_LABELS.roomItem}
          </span>
        </div>

        {panelRef ? (
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: "9px",
              padding: "8px 10px",
              borderRadius: "8px",
              background: "rgba(15,23,42,.55)",
              border: "1px solid rgba(255,255,255,.08)",
              minWidth: 0
            }}
          >
            {(livePanel?.imageUrl || panelRef.lastImageUrl) && (
              <img
                className="mb-st-thumb"
                src={livePanel?.imageUrl || panelRef.lastImageUrl}
                alt=""
              />
            )}
            <div style={{ minWidth: 0, flex: 1 }}>
              <div
                style={{
                  fontSize: "13px",
                  fontWeight: 700,
                  color: "#f8fafc",
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  whiteSpace: "nowrap"
                }}
              >
                {livePanel ? tokenDisplayName(livePanel) : panelRef.lastLabel || panelRef.tokenId}
              </div>
              <div style={{ fontSize: "11px", color: "#94a3b8" }}>
                {livePanel
                  ? `좌표 (${Math.round(livePanel.x)}, ${Math.round(livePanel.y)}) · 크기 ${livePanel.width}×${livePanel.height}칸`
                  : "장면 외 / 숨김"}
              </div>
            </div>
          </div>
        ) : (
          <div style={{ fontSize: "12px", color: "#94a3b8" }}>기준 토큰 정보 없음</div>
        )}
      </div>

      {/* 태그 */}
      <StructTagsCard
        struct={struct}
        isSaving={isSaving}
        onAddTags={onAddStructTags}
        onRemoveTag={onRemoveStructTag}
      />

      {/* 연결 해제 */}
      <DeleteObjectFooterCard
        objectLabel="플로팅 텍스트"
        isSaving={isSaving}
        onUnlinkOnly={() => onDeleteObject("unlink_only")}
      />
    </div>
  )
}
