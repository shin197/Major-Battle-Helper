import React, { useEffect, useMemo, useState } from "react"

import { ccf } from "~core/isolated/ccfolia-api"
import {
  resolveEffectiveAutoDelete,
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

  const [swapPanelId, setSwapPanelId] = useState("")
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
  const effectiveAutoDelete = resolveEffectiveAutoDelete(struct, schema)

  const panelCandidates = useMemo(
    () =>
      allTokensWithHidden.filter(
        (t) => t.type === "roomItem" && t.id !== panelRef?.tokenId
      ),
    [allTokensWithHidden, panelRef?.tokenId]
  )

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
      showToast("❗ 먼저 기준 스크린 토큰을 지정해주세요.")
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
          showToast(`❗ ${res.reason || "플로팅 텍스트 적용에 실패했습니다."}`)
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
        nextOwnerName
          ? `💬 플로팅 텍스트를 '${nextOwnerName}'(으)로 적용했습니다.`
          : "🧹 플로팅 텍스트 오버레이를 비웠습니다."
      )
    } catch (err: any) {
      showToast(`❗ 플로팅 텍스트 변경 실패: ${err?.message || "오류"}`)
    } finally {
      setBusyText(false)
    }
  }

  const handleInitMessageClickAction = async () => {
    if (!panelRef?.tokenId) return
    setBusyText(true)
    try {
      await ccf.tokens.patch(panelRef.tokenId, {
        clickAction: { type: "message", text: "" }
      })
      onUpdateDraft((s) => ({ ...s }), true)
      showToast("⚡ 클릭 액션을 '메시지 송신 (type: message)' 상태로 준비했습니다.")
    } catch (err: any) {
      showToast(`❗ 클릭 액션 설정 실패: ${err?.message || "오류"}`)
    } finally {
      setBusyText(false)
    }
  }

  const hasPrivateOwnerWarning = !!livePanel && livePanel.owner != null && livePanel.owner !== ""
  const clickActionType = livePanel?.clickAction?.type || null

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "12px" }}>
      {/* 헤더: 이름 + 빠른 액션 */}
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
            style={{ display: "block", fontSize: "12px", color: "#94a3b8", marginBottom: "5px" }}
          >
            플로팅 텍스트 오브젝트 이름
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
              🎯 보드에서 선택
            </button>
          )}
          <button
            type="button"
            className="mb-st-btn mb-st-btn-pick"
            disabled={isSaving}
            onClick={() => void onSaveAsTemplate()}
          >
            📦 템플릿 저장
          </button>
        </div>
      </div>

      {/* 💬 오버레이 텍스트 (ownerName) 직접 편집 카드 */}
      <div className="mb-st-card" style={{ borderColor: "rgba(253,224,71,.35)" }}>
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: "8px",
            flexWrap: "wrap"
          }}
        >
          <span style={{ fontSize: "13px", fontWeight: 700, color: "#fde047" }}>
            💬 오버레이 텍스트 편집 (ownerName)
          </span>
          <span style={{ fontSize: "11px", color: "#94a3b8" }}>
            이미지 변환 없이 바닐라 플레이어 전원에게 앞면 + 중앙 텍스트 표시
          </span>
        </div>

        {/* 현재 보드 표시 미리보기 */}
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            minHeight: "48px",
            padding: "10px 14px",
            borderRadius: "8px",
            background: "rgba(15,23,42,.65)",
            border: "1px solid rgba(255,255,255,.08)"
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
                textOverflow: "ellipsis",
                boxShadow: "0 2px 6px rgba(0,0,0,.35)"
              }}
              title={currentOwnerName}
            >
              {currentOwnerName}
            </span>
          ) : (
            <span style={{ fontSize: "12px", color: "#64748b" }}>
              현재 표시 중인 플로팅 텍스트 없음 (ownerName: null)
            </span>
          )}
        </div>

        {hasPrivateOwnerWarning && (
          <div
            style={{
              padding: "7px 10px",
              borderRadius: "7px",
              background: "rgba(245,158,11,.14)",
              border: "1px solid rgba(245,158,11,.4)",
              fontSize: "11.5px",
              color: "#fde68a",
              lineHeight: 1.45
            }}
          >
            ⚠️ 현재 기준 토큰에 개인 공개 대상(<code>owner</code>)이 설정되어 있어 다른 유저에게 뒷면으로 보일 수 있습니다. 아래 <b>텍스트 적용</b>을 누르면 <code>owner: null</code>로 전환되어 모두에게 앞면과 텍스트가 공개됩니다.
          </div>
        )}

        <div style={{ display: "flex", gap: "6px", alignItems: "center" }}>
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
            placeholder="스크린 토큰 중앙에 띄울 한 줄 텍스트 입력 후 Enter..."
          />
          <button
            type="button"
            className="mb-st-btn mb-st-btn-primary"
            disabled={!panelRef?.tokenId || busyText || isSaving}
            onClick={() => void handleApplyFloatingText(textInput)}
          >
            ✨ 텍스트 적용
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

        <div style={{ fontSize: "11px", color: "#94a3b8", lineHeight: 1.45 }}>
          💡 코코포리아의 <code>ownerName</code> 오버레이는 개행(<code>\n</code>)을 지원하지 않고 일반 공백으로 처리하므로 한 줄 문구로 적용됩니다.
        </div>
      </div>

      {/* 🌐 모두가 편집가능 (editableByAnyone) 옵션 카드 */}
      <div className="mb-st-card" style={{ borderColor: "rgba(56,189,248,.28)" }}>
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: "8px",
            flexWrap: "wrap"
          }}
        >
          <label
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: "8px",
              fontSize: "13px",
              fontWeight: 700,
              color: "#7dd3fc",
              cursor: "pointer"
            }}
          >
            <input
              type="checkbox"
              checked={extCfg.editableByAnyone}
              onChange={(e) => patchExtConfig({ editableByAnyone: e.target.checked })}
            />
            <span>🌐 모두가 편집가능 (클릭 액션 메시지 첫 줄 동기화)</span>
          </label>

          {livePanel && (
            <span
              className="mb-st-badge"
              style={{
                background:
                  clickActionType === "message"
                    ? "rgba(16,185,129,.18)"
                    : "rgba(148,163,184,.15)",
                color: clickActionType === "message" ? "#6ee7b7" : "#94a3b8",
                border:
                  clickActionType === "message"
                    ? "1px solid rgba(16,185,129,.4)"
                    : "1px solid rgba(148,163,184,.3)"
              }}
            >
              clickAction.type: {clickActionType || "없음"}
            </span>
          )}
        </div>

        <div style={{ fontSize: "11.5px", color: "#cbd5e1", lineHeight: 1.5 }}>
          이 옵션을 켜고 저장하면, 확장 프로그램이 없는 바닐라 플레이어도 해당 스크린 토큰을 편집해{" "}
          <b>클릭 액션(메시지 송신 · <code>type: &apos;message&apos;</code>)</b>의 텍스트를 입력했을 때{" "}
          <b>맨 첫 번째 줄</b>로 플로팅 텍스트(<code>ownerName</code>)를 즉시 교체한 뒤{" "}
          <code>clickAction.text</code>를 빈 문자열(<code>&quot;&quot;</code>)로 비웁니다.
          <div style={{ fontSize: "11px", color: "#94a3b8", marginTop: "4px" }}>
            • <code>clickAction.type</code>이 <code>&apos;message&apos;</code>가 아니면 작동하지 않습니다.
            <br />• 첫 줄에 공백만 입력(예: 스페이스 한 칸 또는 빈 첫 줄 + 줄바꿈)하면 플로팅 텍스트를 비울(<code>null</code>) 수 있습니다.
          </div>
        </div>

        {extCfg.editableByAnyone && livePanel && clickActionType !== "message" && (
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: "8px",
              padding: "7px 10px",
              borderRadius: "7px",
              background: "rgba(56,189,248,.1)",
              border: "1px solid rgba(56,189,248,.3)"
            }}
          >
            <span style={{ fontSize: "11.5px", color: "#bae6fd" }}>
              ℹ️ 현재 토큰의 클릭 액션이 <code>message</code>가 아닙니다. 저장 시 자동 설정되거나 지금 바로 초기화할 수 있습니다.
            </span>
            <button
              type="button"
              className="mb-st-btn"
              style={{ whiteSpace: "nowrap", fontSize: "11.5px", padding: "4px 9px" }}
              disabled={busyText || isSaving}
              onClick={() => void handleInitMessageClickAction()}
            >
              ⚡ message로 초기화
            </button>
          </div>
        )}
      </div>

      {/* 기준 스크린 토큰 카드 */}
      <div className="mb-st-card">
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: "8px",
            flexWrap: "wrap"
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: "6px" }}>
            <span style={{ fontSize: "13px", fontWeight: 700, color: "#e2e8f0" }}>
              🖼️ 기준 스크린 토큰
            </span>
            <span
              className="mb-st-badge"
              style={{
                color: TOKEN_TYPE_COLORS.roomItem,
                background: `${TOKEN_TYPE_COLORS.roomItem}18`,
                border: `1px solid ${TOKEN_TYPE_COLORS.roomItem}44`
              }}
            >
              {TOKEN_TYPE_LABELS.roomItem} 전용
            </span>
          </div>

          <button
            type="button"
            className="mb-st-btn mb-st-btn-pick"
            style={{ padding: "4px 9px", fontSize: "11.5px" }}
            onClick={() =>
              onRequestBoardPick("플로팅 텍스트로 사용할 스크린 토큰 클릭", (picked) => {
                if (picked.type !== "roomItem") {
                  showToast("❗ 플로팅 텍스트는 스크린 토큰(스크린 패널)만 사용할 수 있습니다.")
                  return
                }
                onTransferAndBindTokens("panel", [picked], "replace")
              })
            }
          >
            🎯 보드 클릭으로 변경
          </button>
        </div>

        {panelRef ? (
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: "8px",
              padding: "8px 10px",
              borderRadius: "8px",
              background: "rgba(15,23,42,.55)",
              border: "1px solid rgba(255,255,255,.08)"
            }}
          >
            <div style={{ display: "flex", alignItems: "center", gap: "9px", minWidth: 0 }}>
              {(livePanel?.imageUrl || panelRef.lastImageUrl) && (
                <img
                  className="mb-st-thumb"
                  src={livePanel?.imageUrl || panelRef.lastImageUrl}
                  alt=""
                />
              )}
              <div style={{ minWidth: 0 }}>
                <div style={{ fontSize: "13px", fontWeight: 700, color: "#f8fafc" }}>
                  {livePanel
                    ? tokenDisplayName(livePanel)
                    : panelRef.lastLabel || panelRef.tokenId}
                </div>
                <div style={{ fontSize: "11px", color: "#94a3b8" }}>
                  {livePanel
                    ? `좌표 (${Math.round(livePanel.x)}, ${Math.round(livePanel.y)}) · 크기 ${livePanel.width}×${livePanel.height}칸`
                    : "현재 장면에서 숨김/미존재 상태"}
                </div>
              </div>
            </div>
          </div>
        ) : (
          <div style={{ fontSize: "12px", color: "#94a3b8" }}>
            아직 기준 스크린 토큰이 지정되지 않았습니다. 위 버튼이나 아래 목록에서 선택하세요.
          </div>
        )}

        <div style={{ display: "flex", gap: "6px", alignItems: "center" }}>
          <select
            className="mb-st-select"
            style={{ flex: 1, fontSize: "12px" }}
            value={swapPanelId}
            onChange={(e) => setSwapPanelId(e.target.value)}
          >
            <option value="">-- 다른 스크린 토큰으로 기준 패널 교체 --</option>
            {panelCandidates.map((tk) => {
              const owner = tokenOwnerMap.get(tk.id)
              return (
                <option key={tk.id} value={tk.id}>
                  [{TOKEN_TYPE_LABELS[tk.type]}] {tokenDisplayName(tk)}
                  {tk.ownerName ? ` · 💬"${tk.ownerName}"` : ""}
                  {owner ? ` (${owner.struct.name})` : ""}
                </option>
              )
            })}
          </select>
          <button
            type="button"
            className="mb-st-btn"
            disabled={!swapPanelId}
            onClick={() => {
              const found = tokenById.get(swapPanelId)
              if (!found) return
              setSwapPanelId("")
              onTransferAndBindTokens("panel", [found], "replace")
            }}
          >
            교체
          </button>
        </div>

        <label
          style={{
            display: "inline-flex",
            alignItems: "center",
            gap: "6px",
            fontSize: "11.5px",
            color: "#cbd5e1",
            cursor: "pointer",
            marginTop: "2px"
          }}
        >
          <input
            type="checkbox"
            checked={effectiveAutoDelete}
            onChange={(e) =>
              onUpdateDraft((s) => ({
                ...s,
                autoDeleteWhenEmpty: e.target.checked,
                updatedAt: Date.now()
              }))
            }
          />
          <span>🧹 기준 스크린 토큰이 삭제되면 이 플로팅 텍스트 오브젝트도 자동 정리</span>
        </label>
      </div>

      {/* 태그 카드 */}
      <StructTagsCard
        struct={struct}
        isSaving={isSaving}
        onAddTags={onAddStructTags}
        onRemoveTag={onRemoveStructTag}
      />

      {/* 삭제 카드 */}
      <DeleteObjectFooterCard
        objectLabel="플로팅 텍스트"
        tokenCount={panelRef?.tokenId ? 1 : 0}
        isSaving={isSaving}
        onUnlinkOnly={() => onDeleteObject("unlink_only")}
        onDeleteWithTokens={() => onDeleteObject("delete_tokens")}
      />
    </div>
  )
}
