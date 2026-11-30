import React, { useEffect, useMemo, useRef, useState } from "react"

import type {
  MajorRoomState,
  ScoreboardStatusDef
} from "~major-battle/room-state"
import {
  addScoreboardMode,
  removeScoreboardMode,
  removeScoreboardVariable,
  reorderScoreboardVariables,
  resetSingleScoreboardVariable,
  setModeVariableRule,
  setScoreboardCharacter,
  setScoreboardOptions,
  switchScoreboardMode,
  syncCurrentScoreboard,
  upsertScoreboardVariable
} from "~major-battle/scoreboard"
import { showToast } from "~utils/isolated/toast"
import type { CcfoliaCharacter } from "~utils/types"

export interface ScoreboardTabProps {
  roomState: MajorRoomState
  allCharacters: CcfoliaCharacter[]
  onRefresh: () => Promise<void>
}

interface VariableBoundsRowProps {
  def: ScoreboardStatusDef
  disabled: boolean
  onSaveBounds: (updated: ScoreboardStatusDef) => Promise<void>
}

function VariableBoundsEditor({
  def,
  disabled,
  onSaveBounds
}: VariableBoundsRowProps) {
  const [initStr, setInitStr] = useState(String(def.initialValue))
  const [maxStr, setMaxStr] = useState(String(def.maxValue))

  useEffect(() => {
    setInitStr(String(def.initialValue))
    setMaxStr(String(def.maxValue))
  }, [def.initialValue, def.maxValue])

  const dirty =
    Number(initStr) !== def.initialValue || Number(maxStr) !== def.maxValue

  return (
    <div
      className="mbh-hud-row"
      style={{
        paddingLeft: "22px",
        paddingTop: "3px",
        fontSize: "11px",
        justifyContent: "flex-end"
      }}
    >
      <span className="mbh-hud-muted">초기값</span>
      <input
        className="mbh-hud-input"
        type="number"
        style={{ width: "54px", padding: "2px 5px" }}
        disabled={disabled}
        value={initStr}
        onChange={(e) => setInitStr(e.target.value)}
      />
      <span className="mbh-hud-muted">최대값</span>
      <input
        className="mbh-hud-input"
        type="number"
        style={{ width: "54px", padding: "2px 5px" }}
        disabled={disabled}
        value={maxStr}
        onChange={(e) => setMaxStr(e.target.value)}
      />
      {dirty && (
        <button
          type="button"
          className="mbh-hud-btn mbh-hud-btn-sm mbh-hud-btn-primary"
          disabled={disabled}
          onClick={() =>
            void onSaveBounds({
              label: def.label,
              initialValue: Number(initStr) || 0,
              maxValue: Number(maxStr) || 0
            })
          }
        >
          저장
        </button>
      )}
    </div>
  )
}

export function ScoreboardTab({
  roomState,
  allCharacters,
  onRefresh
}: ScoreboardTabProps) {
  const sb = roomState.scoreboard

  const [busy, setBusy] = useState(false)
  const [detailMode, setDetailMode] = useState(false)

  // 모드 생성 입력 (이름만)
  const [newModeName, setNewModeName] = useState("")

  // 새 변수 추가 입력
  const [newVarLabel, setNewVarLabel] = useState("")
  const [newVarInit, setNewVarInit] = useState("0")
  const [newVarMax, setNewVarMax] = useState("0")

  // 드래그 순서 변경용 로컬 배열
  const [orderedLabels, setOrderedLabels] = useState<string[]>(() =>
    sb.variables.map((v) => v.label)
  )
  const [draggingLabel, setDraggingLabel] = useState<string | null>(null)
  const rowRefs = useRef<Record<string, HTMLDivElement | null>>({})
  const orderedLabelsRef = useRef<string[]>(orderedLabels)
  orderedLabelsRef.current = orderedLabels

  useEffect(() => {
    if (!draggingLabel) {
      setOrderedLabels(sb.variables.map((v) => v.label))
    }
  }, [sb.variables, draggingLabel])

  const activeModeObj = useMemo(
    () =>
      sb.modes.find((m) => m.name === sb.activeMode) || sb.modes[0] || null,
    [sb.modes, sb.activeMode]
  )

  const boundChar = useMemo(
    () => allCharacters.find((c) => c._id === sb.characterId) || null,
    [allCharacters, sb.characterId]
  )

  const liveStatusMap = useMemo(() => {
    const map = new Map<string, { value: number; max: number }>()
    if (!boundChar) return map
    for (const s of boundChar.status || []) {
      map.set(s.label, { value: s.value, max: s.max })
    }
    return map
  }, [boundChar])

  const orderedDefs = useMemo(() => {
    const byLabel = new Map(sb.variables.map((v) => [v.label, v]))
    return orderedLabels
      .map((l) => byLabel.get(l))
      .filter((v): v is ScoreboardStatusDef => Boolean(v))
  }, [sb.variables, orderedLabels])

  const runAction = async (fn: () => Promise<void>) => {
    if (busy) return
    setBusy(true)
    try {
      await fn()
      await onRefresh()
    } catch (err: any) {
      showToast(`❌ ${err?.message || "전광판 작업 중 오류가 발생했습니다."}`)
    } finally {
      setBusy(false)
    }
  }

  // 드래그 핸들로 변수 순서 교체
  const startRowDrag = (label: string, e: React.PointerEvent<HTMLElement>) => {
    if (busy || e.button !== 0) return
    e.preventDefault()
    e.stopPropagation()

    const initialOrder = [...orderedLabelsRef.current]
    setDraggingLabel(label)

    const onMove = (ev: PointerEvent) => {
      const current = [...orderedLabelsRef.current]
      const fromIdx = current.indexOf(label)
      if (fromIdx === -1) return

      for (let i = 0; i < current.length; i++) {
        if (i === fromIdx) continue
        const otherLabel = current[i]
        const el = rowRefs.current[otherLabel]
        if (!el) continue
        const rect = el.getBoundingClientRect()
        const midY = rect.top + rect.height / 2
        if (
          (fromIdx < i && ev.clientY > midY) ||
          (fromIdx > i && ev.clientY < midY)
        ) {
          const next = [...current]
          next.splice(fromIdx, 1)
          next.splice(i, 0, label)
          orderedLabelsRef.current = next
          setOrderedLabels(next)
          break
        }
      }
    }

    const onUp = () => {
      window.removeEventListener("pointermove", onMove, true)
      window.removeEventListener("pointerup", onUp, true)
      setDraggingLabel(null)

      const finalOrder = [...orderedLabelsRef.current]
      const changed =
        finalOrder.length === initialOrder.length &&
        finalOrder.some((item, idx) => item !== initialOrder[idx])

      if (changed) {
        void runAction(async () => {
          await reorderScoreboardVariables(finalOrder)
        })
      }
    }

    window.addEventListener("pointermove", onMove, true)
    window.addEventListener("pointerup", onUp, true)
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
      {/* 1. 모드 선택 & 상세 모드 설정 카드 */}
      <div className="mbh-hud-card">
        <div className="mbh-hud-section-title">
          <span>
            🎭 전광판 모드
            {boundChar ? (
              <span className="mbh-hud-muted" style={{ fontWeight: 500, marginLeft: "6px" }}>
                ({boundChar.name})
              </span>
            ) : null}
          </span>
          <button
            type="button"
            className={`mbh-hud-btn mbh-hud-btn-sm ${detailMode ? "mbh-hud-btn-primary" : ""}`}
            onClick={() => setDetailMode((v) => !v)}
          >
            ⚙️ {detailMode ? "상세 닫기" : "상세 모드"}
          </button>
        </div>

        {!boundChar && !detailMode && (
          <div className="mbh-hud-muted">
            전광판 캐릭터가 아직 연결되지 않았습니다. 우측 [⚙️ 상세 모드]에서 캐릭터를 지정하세요.
          </div>
        )}

        {/* 모드 버튼 목록 */}
        <div className="mbh-hud-row" style={{ gap: "5px" }}>
          {sb.modes.map((mode) => {
            const isActive = mode.name === sb.activeMode
            return (
              <div
                key={mode.name}
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  flex: "1 1 auto",
                  gap: "2px"
                }}
              >
                <button
                  type="button"
                  disabled={busy || !sb.characterId}
                  className={`mbh-hud-btn ${isActive ? "mbh-hud-btn-active" : ""}`}
                  style={{ flex: 1 }}
                  title={
                    !sb.characterId
                      ? "상세 모드에서 전광판 캐릭터를 먼저 지정하세요"
                      : `${mode.name} 모드로 전환`
                  }
                  onClick={() =>
                    void runAction(async () => {
                      const res = await switchScoreboardMode(mode.name)
                      showToast(
                        `🎭 모드 전환: ${res.previousModeName} → ${res.currentMode.name}`
                      )
                    })
                  }
                >
                  <span>{mode.name}</span>
                </button>

                {detailMode && sb.modes.length > 1 && (
                  <button
                    type="button"
                    className="mbh-hud-btn mbh-hud-btn-sm mbh-hud-btn-danger"
                    style={{ padding: "5px 6px" }}
                    disabled={busy}
                    title={`'${mode.name}' 모드 삭제`}
                    onClick={() =>
                      void runAction(async () => {
                        await removeScoreboardMode(mode.name)
                        showToast(`🗑️ '${mode.name}' 모드 삭제됨`)
                      })
                    }
                  >
                    ✕
                  </button>
                )}
              </div>
            )
          })}
        </div>

        {/* 상세 모드 전용: 전광판 캐릭터 바인딩 & 극간소화 모드 생성 */}
        {detailMode && (
          <div
            style={{
              marginTop: "4px",
              paddingTop: "8px",
              borderTop: "1px solid rgba(255,255,255,0.08)",
              display: "flex",
              flexDirection: "column",
              gap: "7px"
            }}
          >
            <div className="mbh-hud-row">
              <span className="mbh-hud-muted" style={{ width: "62px" }}>
                전광판 캐릭터
              </span>
              <select
                className="mbh-hud-select"
                style={{ flex: 1 }}
                disabled={busy}
                value={sb.characterId || ""}
                onChange={(e) => {
                  const nextId = e.target.value || null
                  void runAction(async () => {
                    await setScoreboardCharacter(nextId)
                    showToast(
                      nextId
                        ? "📌 전광판 캐릭터가 연결되었습니다."
                        : "📌 전광판 캐릭터 연결이 해제되었습니다."
                    )
                  })
                }}
              >
                <option value="">-- 캐릭터 선택 --</option>
                {allCharacters.map((c) => (
                  <option key={c._id} value={c._id}>
                    {c.name} {c.active === false ? "(비활성)" : ""}
                  </option>
                ))}
              </select>

              <button
                type="button"
                className="mbh-hud-btn mbh-hud-btn-sm"
                disabled={busy || !sb.characterId}
                onClick={() =>
                  void runAction(async () => {
                    await syncCurrentScoreboard()
                    showToast("🔄 전광판 캐릭터 동기화 완료")
                  })
                }
              >
                동기화
              </button>
            </div>

            <div className="mbh-hud-row">
              <input
                className="mbh-hud-input"
                placeholder="새 모드 이름 입력"
                style={{ flex: 1 }}
                value={newModeName}
                onChange={(e) => setNewModeName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && newModeName.trim()) {
                    e.preventDefault()
                    const name = newModeName.trim()
                    void runAction(async () => {
                      await addScoreboardMode(name)
                      setNewModeName("")
                      showToast(`✅ '${name}' 모드가 추가되었습니다.`)
                    })
                  }
                }}
              />
              <button
                type="button"
                className="mbh-hud-btn mbh-hud-btn-primary"
                disabled={busy || !newModeName.trim()}
                onClick={() => {
                  const name = newModeName.trim()
                  void runAction(async () => {
                    await addScoreboardMode(name)
                    setNewModeName("")
                    showToast(`✅ '${name}' 모드가 추가되었습니다.`)
                  })
                }}
              >
                + 모드 추가
              </button>
            </div>

            <div className="mbh-hud-row" style={{ justifyContent: "flex-end" }}>
              <label
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: "4px",
                  cursor: "pointer"
                }}
              >
                <input
                  type="checkbox"
                  checked={sb.announceSystemChat}
                  disabled={busy}
                  onChange={(e) =>
                    void runAction(async () => {
                      await setScoreboardOptions({
                        announceSystemChat: e.target.checked
                      })
                    })
                  }
                />
                <span className="mbh-hud-muted">모드 전환 시 시스템 채팅 알림</span>
              </label>
            </div>
          </div>
        )}
      </div>

      {/* 2. 통합 변수 목록 (드래그 순서 변경 + 공개/숨김 + 초기화/저장 + 초기화 + 삭제) */}
      <div className="mbh-hud-card">
        <div className="mbh-hud-section-title">
          <span>
            📋 [{activeModeObj ? activeModeObj.name : "모드 없음"}] 변수 설정
          </span>
          <span className="mbh-hud-muted" style={{ fontWeight: 400 }}>
            ⠿ 드래그로 순서 변경
          </span>
        </div>

        {orderedDefs.length === 0 ? (
          <div className="mbh-hud-muted">등록된 변수가 없습니다.</div>
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: "5px" }}>
            {orderedDefs.map((def) => {
              const rule = activeModeObj?.vars[def.label] ?? {
                visible: false,
                resetOnEnter: false
              }
              const liveOrSaved =
                liveStatusMap.get(def.label) ??
                sb.savedValues[def.label] ?? {
                  value: def.initialValue,
                  max: def.maxValue
                }
              const isDragging = draggingLabel === def.label

              return (
                <div
                  key={def.label}
                  ref={(el) => {
                    rowRefs.current[def.label] = el
                  }}
                  style={{
                    background: isDragging
                      ? "rgba(59, 130, 246, 0.18)"
                      : "#141822",
                    border: isDragging
                      ? "1px solid rgba(96, 165, 250, 0.65)"
                      : "1px solid rgba(255, 255, 255, 0.06)",
                    borderRadius: "6px",
                    padding: "5px 7px",
                    opacity: rule.visible ? 1 : 0.68
                  }}
                >
                  <div
                    className="mbh-hud-row"
                    style={{ justifyContent: "space-between", flexWrap: "nowrap" }}
                  >
                    {/* 좌측: 드래그 핸들 + 변수명 + 저장/표시 값 */}
                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        gap: "6px",
                        minWidth: 0
                      }}
                    >
                      <span
                        title="드래그하여 순서 변경"
                        onPointerDown={(e) => startRowDrag(def.label, e)}
                        style={{
                          cursor: busy ? "not-allowed" : "grab",
                          color: "#94a3b8",
                          fontSize: "14px",
                          padding: "0 2px",
                          lineHeight: 1,
                          userSelect: "none"
                        }}
                      >
                        ⠿
                      </span>

                      <span
                        style={{
                          fontWeight: 700,
                          color: rule.visible ? "#f8fafc" : "#94a3b8",
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                          whiteSpace: "nowrap"
                        }}
                      >
                        {def.label}
                      </span>

                      <span className="mbh-hud-badge">
                        {liveOrSaved.max > 0
                          ? `${liveOrSaved.value}/${liveOrSaved.max}`
                          : `${liveOrSaved.value}`}
                      </span>
                    </div>

                    {/* 우측: 공개/숨김 · 초기화/저장 · 즉시초기화 · 삭제 */}
                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        gap: "4px",
                        flexShrink: 0
                      }}
                    >
                      <button
                        type="button"
                        disabled={busy || !activeModeObj}
                        className={`mbh-hud-btn mbh-hud-btn-sm ${rule.visible ? "mbh-hud-btn-active" : ""}`}
                        title="이 모드에서 전광판에 표시할지 숨길지 전환"
                        onClick={() => {
                          if (!activeModeObj) return
                          void runAction(async () => {
                            await setModeVariableRule(
                              activeModeObj.name,
                              def.label,
                              { visible: !rule.visible }
                            )
                          })
                        }}
                      >
                        {rule.visible ? "공개" : "숨김"}
                      </button>

                      <button
                        type="button"
                        disabled={busy || !activeModeObj}
                        className={`mbh-hud-btn mbh-hud-btn-sm ${rule.resetOnEnter ? "mbh-hud-btn-warn" : ""}`}
                        title={
                          rule.resetOnEnter
                            ? "이 모드로 전환 시 초기값으로 리셋됩니다"
                            : "다른 모드로 갔다가 돌아와도 직전 값을 유지합니다"
                        }
                        onClick={() => {
                          if (!activeModeObj) return
                          void runAction(async () => {
                            await setModeVariableRule(
                              activeModeObj.name,
                              def.label,
                              { resetOnEnter: !rule.resetOnEnter }
                            )
                          })
                        }}
                      >
                        {rule.resetOnEnter ? "초기화" : "저장"}
                      </button>

                      <button
                        type="button"
                        disabled={busy}
                        className="mbh-hud-btn mbh-hud-btn-sm"
                        title={`지금 즉시 초기값(${def.initialValue})으로 되돌리기`}
                        onClick={() =>
                          void runAction(async () => {
                            await resetSingleScoreboardVariable(def.label)
                            showToast(
                              `↺ '${def.label}' 값을 초기값(${def.initialValue})으로 되돌렸습니다.`
                            )
                          })
                        }
                      >
                        ↺
                      </button>

                      <button
                        type="button"
                        disabled={busy}
                        className="mbh-hud-btn mbh-hud-btn-sm mbh-hud-btn-danger"
                        title={`'${def.label}' 변수 삭제`}
                        onClick={() =>
                          void runAction(async () => {
                            await removeScoreboardVariable(def.label)
                            showToast(`🗑️ '${def.label}' 변수가 삭제되었습니다.`)
                          })
                        }
                      >
                        삭제
                      </button>
                    </div>
                  </div>

                  {detailMode && (
                    <VariableBoundsEditor
                      def={def}
                      disabled={busy}
                      onSaveBounds={(updated) =>
                        runAction(async () => {
                          await upsertScoreboardVariable(updated)
                          showToast(`✅ '${updated.label}' 초기/최대값 저장됨`)
                        })
                      }
                    />
                  )}
                </div>
              )
            })}
          </div>
        )}

        {/* 새 변수 추가 바 */}
        <div
          className="mbh-hud-row"
          style={{
            marginTop: "4px",
            paddingTop: "6px",
            borderTop: "1px solid rgba(255,255,255,0.07)"
          }}
        >
          <input
            className="mbh-hud-input"
            placeholder="새 변수 이름"
            style={{ flex: 1, minWidth: "100px" }}
            value={newVarLabel}
            onChange={(e) => setNewVarLabel(e.target.value)}
          />
          <input
            className="mbh-hud-input"
            type="number"
            placeholder="초기"
            title="초기값"
            style={{ width: "52px" }}
            value={newVarInit}
            onChange={(e) => setNewVarInit(e.target.value)}
          />
          <input
            className="mbh-hud-input"
            type="number"
            placeholder="최대"
            title="최대값 (0=없음)"
            style={{ width: "52px" }}
            value={newVarMax}
            onChange={(e) => setNewVarMax(e.target.value)}
          />
          <button
            type="button"
            className="mbh-hud-btn mbh-hud-btn-primary"
            disabled={busy || !newVarLabel.trim()}
            onClick={() => {
              const label = newVarLabel.trim()
              void runAction(async () => {
                await upsertScoreboardVariable({
                  label,
                  initialValue: Number(newVarInit) || 0,
                  maxValue: Number(newVarMax) || 0
                })
                setNewVarLabel("")
                setNewVarInit("0")
                setNewVarMax("0")
                showToast(`✅ '${label}' 변수가 추가되었습니다.`)
              })
            }}
          >
            + 추가
          </button>
        </div>
      </div>
    </div>
  )
}
