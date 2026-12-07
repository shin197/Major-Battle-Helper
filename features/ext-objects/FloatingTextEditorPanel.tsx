import React, { useEffect, useMemo, useState } from "react"

import { ccf } from "~core/isolated/ccfolia-api"
import { sanitizeFloatingTextSingleLine } from "~utils/extension-objects"
import { showToast } from "~utils/isolated/toast"
import type { BoardStructPartRef, BoardToken } from "~utils/types"

import {
  SingleTokenHeaderBar,
  type SpecializedObjectEditorProps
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
        const res = await ccf.structs.setFloatingText(struct.id, nextOwnerName)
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
        if (!livePanel?.clickAction || livePanel.clickAction.type !== "message") {
          patchData.clickAction = { type: "message", text: "" }
        }
        await ccf.tokens.patch(panelRef.tokenId, patchData)
      }

      setTextInput(nextOwnerName || "")
      onUpdateDraft((s) => ({ ...s }), true)
      showToast(
        nextOwnerName ? `\u{1F4AC} '${nextOwnerName}' 적용 완료` : "라벨 문구를 비웠습니다."
      )
    } catch (err: any) {
      showToast(`\u{2757} 텍스트 변경 실패: ${err?.message || "오류"}`)
    } finally {
      setBusyText(false)
    }
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "10px", minWidth: 0 }}>
      {/* 통합 상단 바: 기준 토큰 + 이름 편집(펜 아이콘) + 선택/템플릿/해제 */}
      <SingleTokenHeaderBar
        struct={struct}
        liveToken={livePanel}
        tokenRef={panelRef}
        fallbackTokenType="roomItem"
        metaText={
          livePanel
            ? `좌표 (${Math.round(livePanel.x)}, ${Math.round(livePanel.y)}) · 크기 ${livePanel.width}×${livePanel.height}칸`
            : panelRef
              ? "장면 외 / 숨김"
              : "기준 토큰 정보 없음"
        }
        extraBadges={
          panelRef && !livePanel ? (
            <span className="mb-st-badge mb-st-badge-warn">장면 외 / 숨김</span>
          ) : undefined
        }
        isSaving={isSaving}
        onRename={(nextName) =>
          onUpdateDraft((s) => ({ ...s, name: nextName, updatedAt: Date.now() }))
        }
        onSelectToken={
          livePanel ? () => void onBulkManipulate([livePanel], "select", true) : undefined
        }
        onSaveAsTemplate={() => void onSaveAsTemplate()}
        onUnlink={() => void onDeleteObject("unlink_only")}
      />

      {/* 라벨 문구 입력 카드 */}
      <div className="mb-st-card" style={{ borderColor: "rgba(253,224,71,.35)", gap: "8px" }}>
        <span style={{ fontSize: "12.5px", fontWeight: 700, color: "#fde047" }}>
          {"\u{1F4AC}"} 라벨 문구
        </span>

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

        <div style={{ fontSize: "11px", color: "#94a3b8" }}>
          플레이어 누구나 이 토큰의 클릭 액션 메시지 첫 줄을 수정해 문구를 바꿀 수 있습니다.
        </div>
      </div>

    </div>
  )
}
