import React, { useMemo, useState } from "react"

import { ccf } from "~core/isolated/ccfolia-api"
import { resolveRecorderExtConfig } from "~utils/extension-objects"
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

export function RecorderEditorPanel(props: SpecializedObjectEditorProps) {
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

  const [testInput, setTestInput] = useState("")
  const [busyTest, setBusyTest] = useState(false)

  const panelRef = useMemo(() => extractFirstRef(struct.parts?.panel), [struct.parts])
  const livePanel = useMemo(
    () => (panelRef?.tokenId ? allTokensWithHidden.find((t) => t.id === panelRef.tokenId) || null : null),
    [allTokensWithHidden, panelRef?.tokenId]
  )

  const cfg = useMemo(() => resolveRecorderExtConfig(struct.extConfig), [struct.extConfig])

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

  const handleEnsurePublicClickAction = async () => {
    if (!panelRef?.tokenId) return
    try {
      await ccf.tokens.patch(panelRef.tokenId, {
        owner: null,
        closed: false,
        clickAction: { type: "message", text: "" }
      })
      showToast("\u{270D}\u{FE0F} 모두가 입력 가능한 기록자 토큰으로 초기화했습니다.")
    } catch (err: any) {
      showToast(`\u{2757} 초기화 실패: ${err?.message || "오류"}`)
    }
  }

  const handleSendTestValue = async () => {
    if (!panelRef?.tokenId || !testInput.trim()) return
    setBusyTest(true)
    try {
      await ccf.tokens.patch(panelRef.tokenId, {
        owner: null,
        closed: false,
        clickAction: { type: "message", text: testInput.trim() }
      })
      setTestInput("")
      showToast("\u{270D}\u{FE0F} 입력값을 기록자 토큰에 전달했습니다.")
    } catch (err: any) {
      showToast(`\u{2757} 테스트 입력 실패: ${err?.message || "오류"}`)
    } finally {
      setBusyTest(false)
    }
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "10px", minWidth: 0 }}>
      <SingleTokenHeaderBar
        struct={struct}
        liveToken={livePanel}
        tokenRef={panelRef}
        fallbackTokenType="roomItem"
        metaText={
          livePanel
            ? `좌표 (${Math.round(livePanel.x)}, ${Math.round(livePanel.y)}) · 모드: ${cfg.writeMode}`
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
        title={"\u{270D}\u{FE0F} 기록할 대상 변수 / 스테이터스"}
        accentColor="#22d3ee"
        target={cfg.target}
        allowTokenField={false}
        disabled={isSaving}
        onRequestBoardPick={onRequestBoardPick}
        onChange={(nextTarget) => updateConfig({ target: nextTarget })}
      />

      <div className="mb-st-card" style={{ borderColor: "rgba(34,211,238,.35)", gap: "8px" }}>
        <span style={{ fontSize: "12.5px", fontWeight: 700, color: "#22d3ee" }}>
          기록 규칙 설정
        </span>

        <div style={{ display: "grid", gridTemplateColumns: "1fr 90px 90px", gap: "8px" }}>
          <div>
            <label style={{ display: "block", fontSize: "11px", color: "#94a3b8", marginBottom: "3px" }}>
              입력 해석 모드
            </label>
            <select
              className="mb-st-select"
              style={{ width: "100%" }}
              disabled={isSaving}
              value={cfg.writeMode}
              onChange={(e) =>
                updateConfig({
                  writeMode: e.target.value as "auto" | "set" | "delta"
                })
              }
            >
              <option value="auto">자동 (+3/-2는 증감, 그 외는 대입)</option>
              <option value="set">대입 전용 (입력값 그대로 덮어쓰기)</option>
              <option value="delta">숫자 증감 전용 (입력 숫자를 더함)</option>
            </select>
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

        <label style={{ display: "flex", alignItems: "center", gap: "6px", fontSize: "12px", color: "#e2e8f0" }}>
          <input
            type="checkbox"
            checked={cfg.displayValueOnToken}
            disabled={isSaving}
            onChange={(e) => updateConfig({ displayValueOnToken: e.target.checked })}
          />
          토큰 중앙 라벨(ownerName)에 <code>변수명: 현재값</code> 실시간 표시
        </label>

        <div style={{ display: "flex", gap: "6px", alignItems: "center" }}>
          <input
            className="mb-st-input"
            style={{ flex: 1 }}
            disabled={!panelRef?.tokenId || busyTest || isSaving}
            value={testInput}
            onChange={(e) => setTestInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault()
                void handleSendTestValue()
              }
            }}
            placeholder="테스트 입력 (예: +1, -2, 10, 경보)..."
          />
          <button
            type="button"
            className="mb-st-btn mb-st-btn-primary"
            disabled={!panelRef?.tokenId || busyTest || isSaving || !testInput.trim()}
            onClick={() => void handleSendTestValue()}
          >
            즉시 기록
          </button>
          <button
            type="button"
            className="mb-st-btn"
            disabled={!panelRef?.tokenId || isSaving}
            onClick={() => void handleEnsurePublicClickAction()}
          >
            입력 권한 재설정
          </button>
        </div>

        <div style={{ fontSize: "11px", color: "#94a3b8", lineHeight: 1.45 }}>
          확장 미설치 플레이어도 이 토큰의 편집창 → 클릭 액션(메시지 보내기) 첫 줄에 값을 넣고 저장하면 GM 권한으로 대상 변수가 즉시 변경됩니다.
        </div>
      </div>
    </div>
  )
}
