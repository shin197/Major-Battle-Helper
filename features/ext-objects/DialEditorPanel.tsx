import React, { useMemo, useState } from "react"

import { ccf } from "~core/isolated/ccfolia-api"
import { resolveDialExtConfig } from "~utils/extension-objects"
import { showToast } from "~utils/isolated/toast"
import type { BoardStructPartRef } from "~utils/types"

import {
  SingleTokenHeaderBar,
  type SpecializedObjectEditorProps
} from "./shared-ui"
import { VariableTargetControl } from "./VariableTargetControl"

function extractFirstRef(val: any): BoardStructPartRef | null {
  if (!val) return null
  const arr = Array.isArray(val) ? val : [val]
  return arr.find((r): r is BoardStructPartRef => !!r && !!r.tokenId) || null
}

export function DialEditorPanel(props: SpecializedObjectEditorProps) {
  const {
    struct,
    allTokensWithHidden,
    isSaving,
    onUpdateDraft,
    onRequestBoardPick,
    onBulkManipulate,
    onSaveAsTemplate,
    onDeleteObject
  } = props

  const [busyNudge, setBusyNudge] = useState(false)

  const panelRef = useMemo(() => extractFirstRef(struct.parts?.panel), [struct.parts])
  const livePanel = useMemo(
    () => (panelRef?.tokenId ? allTokensWithHidden.find((t) => t.id === panelRef.tokenId) || null : null),
    [allTokensWithHidden, panelRef?.tokenId]
  )
  const fallbackType = livePanel?.type || panelRef?.tokenType || "roomItem"

  const cfg = useMemo(() => resolveDialExtConfig(struct.extConfig), [struct.extConfig])

  const updateConfig = (nextPartial: Record<string, any>) => {
    onUpdateDraft((s) => ({
      ...s,
      extConfig: {
        ...(s.extConfig || {}),
        ...nextPartial
      },
      updatedAt: Date.now()
    }))
  }

  const handleSimulateRotate = async (dir: 1 | -1) => {
    if (!panelRef?.tokenId) return
    setBusyNudge(true)
    try {
      const nextAngle = ((cfg.baseAngle + dir * 45) % 360 + 360) % 360
      await ccf.tokens.patch(panelRef.tokenId, { angle: nextAngle })
    } catch (err: any) {
      showToast(`\u{2757} 다이얼 조작 실패: ${err?.message || "오류"}`)
    } finally {
      setBusyNudge(false)
    }
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "10px", minWidth: 0 }}>
      <SingleTokenHeaderBar
        struct={struct}
        liveToken={livePanel}
        tokenRef={panelRef}
        fallbackTokenType={fallbackType}
        metaText={
          livePanel
            ? `좌표 (${Math.round(livePanel.x)}, ${Math.round(livePanel.y)}) · 스냅백 ${cfg.baseAngle}° · 증감 ±${cfg.step}`
            : "장면 외 / 숨김"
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

      <VariableTargetControl
        title={"\u{1F39B}\u{FE0F} 회전으로 증감할 대상 변수 / 스테이터스"}
        accentColor="#fbbf24"
        target={cfg.target}
        allowTokenField={false}
        disabled={isSaving}
        onRequestBoardPick={onRequestBoardPick}
        onChange={(nextTarget) => updateConfig({ target: nextTarget })}
      />

      <div className="mb-st-card" style={{ borderColor: "rgba(251,191,36,.35)", gap: "8px" }}>
        <span style={{ fontSize: "12.5px", fontWeight: 700, color: "#fbbf24" }}>
          다이얼 (스냅백 회전) 설정
        </span>

        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr 1fr", gap: "8px" }}>
          <div>
            <label style={{ display: "block", fontSize: "11px", color: "#94a3b8", marginBottom: "3px" }}>
              1회전당 증감량
            </label>
            <input
              type="number"
              className="mb-st-input"
              style={{ width: "100%" }}
              disabled={isSaving}
              value={String(cfg.step)}
              onChange={(e) => {
                const n = Number(e.target.value)
                if (Number.isFinite(n) && n !== 0) updateConfig({ step: n })
              }}
            />
          </div>

          <div>
            <label style={{ display: "block", fontSize: "11px", color: "#94a3b8", marginBottom: "3px" }}>
              기준 각도(°)
            </label>
            <input
              type="number"
              className="mb-st-input"
              style={{ width: "100%" }}
              disabled={isSaving}
              value={String(cfg.baseAngle)}
              onChange={(e) => {
                const n = Number(e.target.value)
                if (Number.isFinite(n)) updateConfig({ baseAngle: n })
              }}
            />
          </div>

          <div>
            <label style={{ display: "block", fontSize: "11px", color: "#94a3b8", marginBottom: "3px" }}>
              최솟값 (선택)
            </label>
            <input
              type="number"
              className="mb-st-input"
              style={{ width: "100%" }}
              disabled={isSaving}
              value={cfg.min !== undefined ? String(cfg.min) : ""}
              placeholder="제한 없음"
              onChange={(e) => {
                const raw = e.target.value.trim()
                updateConfig({ min: raw === "" ? undefined : Number(raw) })
              }}
            />
          </div>

          <div>
            <label style={{ display: "block", fontSize: "11px", color: "#94a3b8", marginBottom: "3px" }}>
              최댓값 (선택)
            </label>
            <input
              type="number"
              className="mb-st-input"
              style={{ width: "100%" }}
              disabled={isSaving}
              value={cfg.max !== undefined ? String(cfg.max) : ""}
              placeholder="제한 없음"
              onChange={(e) => {
                const raw = e.target.value.trim()
                updateConfig({ max: raw === "" ? undefined : Number(raw) })
              }}
            />
          </div>
        </div>

        <div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
          <label style={{ display: "flex", alignItems: "center", gap: "6px", fontSize: "12px", color: "#e2e8f0" }}>
            <input
              type="checkbox"
              checked={cfg.wrap}
              disabled={isSaving}
              onChange={(e) => updateConfig({ wrap: e.target.checked })}
            />
            최솟값·최댓값 도달 시 반대쪽 끝으로 순환 (Wrap-around)
          </label>

          {fallbackType === "roomItem" && (
            <label style={{ display: "flex", alignItems: "center", gap: "6px", fontSize: "12px", color: "#e2e8f0" }}>
              <input
                type="checkbox"
                checked={cfg.displayValueOnToken}
                disabled={isSaving}
                onChange={(e) => updateConfig({ displayValueOnToken: e.target.checked })}
              />
              토큰 중앙 라벨(ownerName)에 <code>변수명: 현재값</code> 실시간 표시
            </label>
          )}
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
          <button
            type="button"
            className="mb-st-btn"
            disabled={!panelRef?.tokenId || busyNudge || isSaving || !cfg.target.label}
            onClick={() => void handleSimulateRotate(-1)}
          >
            ↺ 반시계 (-{cfg.step})
          </button>
          <button
            type="button"
            className="mb-st-btn mb-st-btn-primary"
            disabled={!panelRef?.tokenId || busyNudge || isSaving || !cfg.target.label}
            onClick={() => void handleSimulateRotate(1)}
          >
            ↻ 시계 (+{cfg.step})
          </button>
        </div>

        <div style={{ fontSize: "11px", color: "#94a3b8", lineHeight: 1.45 }}>
          보드에서 이 토큰 위에 마우스를 올리고 <code>R</code> (시계방향) 또는 <code>Shift+R</code> (반시계방향)을 누르면 대상 변수가 증감하고 토큰 각도는 즉시 {cfg.baseAngle}°로 돌아옵니다. 구독자 토큰과 같은 변수를 연결하면 진행 시계를 만들 수 있습니다.
        </div>
      </div>
    </div>
  )
}
