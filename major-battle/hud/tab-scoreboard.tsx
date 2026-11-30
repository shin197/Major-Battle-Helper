import React, { useEffect, useMemo, useState } from "react"

import { ccf } from "~core/isolated/ccfolia-api"
import type {
  MajorRoomState,
  ScoreboardModeDef,
  ScoreboardStatusDef
} from "~major-battle/room-state"
import {
  removeMode,
  removeModeStatus,
  removeSharedStatus,
  resetModeCache,
  setScoreboardCharacter,
  setScoreboardOptions,
  switchScoreboardMode,
  syncCurrentScoreboard,
  upsertMode,
  upsertModeStatus,
  upsertSharedStatus
} from "~major-battle/scoreboard"
import {
  beginCommandRecord,
  commitCommandRecord,
  recordCharacterBeforePatch
} from "~utils/command-history"
import { showToast } from "~utils/isolated/toast"
import type { CcfoliaCharacter } from "~utils/types"

export interface ScoreboardTabProps {
  roomState: MajorRoomState
  allCharacters: CcfoliaCharacter[]
  onRefresh: () => Promise<void>
}

interface StatusRowEditorProps {
  def: ScoreboardStatusDef
  badgeText?: string
  onSave: (updated: ScoreboardStatusDef) => Promise<void>
  onDelete: () => Promise<void>
}

function StatusDefRow({
  def,
  badgeText,
  onSave,
  onDelete
}: StatusRowEditorProps) {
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
        justifyContent: "space-between",
        background: "#141822",
        padding: "5px 8px",
        borderRadius: "6px",
        border: "1px solid rgba(255,255,255,0.06)"
      }}
    >
      <div style={{ display: "flex", alignItems: "center", gap: "5px", minWidth: 0 }}>
        <span style={{ fontWeight: 700, color: "#f1f5f9" }}>{def.label}</span>
        {badgeText && <span className="mbh-hud-badge">{badgeText}</span>}
      </div>

      <div style={{ display: "flex", alignItems: "center", gap: "4px" }}>
        <span className="mbh-hud-muted">초기</span>
        <input
          className="mbh-hud-input"
          type="number"
          style={{ width: "52px", padding: "3px 5px" }}
          value={initStr}
          onChange={(e) => setInitStr(e.target.value)}
        />
        <span className="mbh-hud-muted">최대</span>
        <input
          className="mbh-hud-input"
          type="number"
          style={{ width: "52px", padding: "3px 5px" }}
          value={maxStr}
          onChange={(e) => setMaxStr(e.target.value)}
        />
        {dirty && (
          <button
            type="button"
            className="mbh-hud-btn mbh-hud-btn-sm mbh-hud-btn-primary"
            onClick={() =>
              void onSave({
                label: def.label,
                initialValue: Number(initStr) || 0,
                maxValue: Number(maxStr) || 0
              })
            }
          >
            적용
          </button>
        )}
        <button
          type="button"
          className="mbh-hud-btn mbh-hud-btn-sm mbh-hud-btn-danger"
          title="변수 삭제"
          onClick={() => void onDelete()}
        >
          삭제
        </button>
      </div>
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
  const [resetOnSwitch, setResetOnSwitch] = useState(false)
  const [showEditor, setShowEditor] = useState(false)

  // 공용 변수 추가 폼
  const [newSharedLabel, setNewSharedLabel] = useState("")
  const [newSharedInit, setNewSharedInit] = useState("0")
  const [newSharedMax, setNewSharedMax] = useState("0")

  // 편집 대상 모드 선택
  const [selectedEditModeId, setSelectedEditModeId] = useState<string>(
    sb.activeModeId || sb.modes[0]?.id || ""
  )

  // 새 모드 추가 폼
  const [addingMode, setAddingMode] = useState(false)
  const [newModeId, setNewModeId] = useState("")
  const [newModeLabel, setNewModeLabel] = useState("")
  const [newModeFace, setNewModeFace] = useState("")

  // 선택 모드 속성 편집 드래프트
  const editingMode: ScoreboardModeDef | undefined = useMemo(
    () =>
      sb.modes.find((m) => m.id === selectedEditModeId) || sb.modes[0],
    [sb.modes, selectedEditModeId]
  )

  const [editLabel, setEditLabel] = useState("")
  const [editFaceLabel, setEditFaceLabel] = useState("")
  const [editColor, setEditColor] = useState("")
  const [editExcluded, setEditExcluded] = useState<string[]>([])

  // 선택 모드 고유 변수 추가 폼
  const [newModeVarLabel, setNewModeVarLabel] = useState("")
  const [newModeVarInit, setNewModeVarInit] = useState("0")
  const [newModeVarMax, setNewModeVarMax] = useState("0")

  useEffect(() => {
    if (!sb.modes.some((m) => m.id === selectedEditModeId)) {
      setSelectedEditModeId(sb.activeModeId || sb.modes[0]?.id || "")
    }
  }, [sb.modes, sb.activeModeId, selectedEditModeId])

  useEffect(() => {
    if (!editingMode) return
    setEditLabel(editingMode.label)
    setEditFaceLabel(editingMode.faceLabel || "")
    setEditColor(editingMode.color || "")
    setEditExcluded(editingMode.excludeSharedLabels || [])
  }, [editingMode])

  const boundChar = useMemo(
    () => allCharacters.find((c) => c._id === sb.characterId) || null,
    [allCharacters, sb.characterId]
  )

  const availableFaceLabels = useMemo(() => {
    if (!boundChar || !Array.isArray(boundChar.faces)) return []
    return Array.from(
      new Set(
        boundChar.faces
          .map((f) => String(f.label || "").trim())
          .filter(Boolean)
      )
    )
  }, [boundChar])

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

  const adjustLiveStatus = async (label: string, delta: number) => {
    if (!boundChar) return
    await runAction(async () => {
      const target = boundChar.status.find((s) => s.label === label)
      if (!target) return
      const nextVal = target.value + delta
      beginCommandRecord(`[HUD 전광판] ${label} ${delta >= 0 ? `+${delta}` : delta}`)
      try {
        recordCharacterBeforePatch(boundChar)
        await ccf.patchCharacter(boundChar.name, {
          status: { [label]: nextVal }
        })
      } finally {
        commitCommandRecord()
      }
    })
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
      {/* 1. 전광판 캐릭터 지정 & 전환 컨트롤 */}
      <div className="mbh-hud-card">
        <div className="mbh-hud-section-title">
          <span>📌 단일 전광판 캐릭터 & 모드 전환</span>
          <button
            type="button"
            className="mbh-hud-btn mbh-hud-btn-sm"
            disabled={busy || !boundChar}
            onClick={() =>
              void runAction(async () => {
                const res = await syncCurrentScoreboard()
                showToast(`🔄 [${res.currentMode.label}] 전광판 동기화 완료`)
              })
            }
          >
            🔄 동기화
          </button>
        </div>

        <div className="mbh-hud-row">
          <select
            className="mbh-hud-select"
            style={{ flex: 1, minWidth: "160px" }}
            disabled={busy}
            value={sb.characterId || ""}
            onChange={(e) => {
              const nextId = e.target.value || null
              void runAction(async () => {
                await setScoreboardCharacter(nextId)
                showToast(
                  nextId
                    ? "📌 전광판 캐릭터가 연결되었습니다."
                    : "📌 전광판 캐릭터 연결을 해제했습니다."
                )
              })
            }}
          >
            <option value="">-- 전광판으로 사용할 캐릭터 선택 --</option>
            {allCharacters.map((c) => (
              <option key={c._id} value={c._id}>
                {c.name} {c.active === false ? "(숨김)" : ""}
              </option>
            ))}
          </select>
        </div>

        {/* 모드 버튼 그리드 */}
        <div className="mbh-hud-row" style={{ gap: "5px" }}>
          {sb.modes.map((mode) => {
            const isActive = mode.id === sb.activeModeId
            return (
              <button
                key={mode.id}
                type="button"
                disabled={busy || !sb.characterId}
                className={`mbh-hud-btn ${isActive ? "mbh-hud-btn-active" : ""}`}
                style={{ flex: "1 1 auto" }}
                title={
                  !sb.characterId
                    ? "먼저 전광판 캐릭터를 선택하세요"
                    : `${mode.label} (${mode.id})${mode.faceLabel ? ` · 표정: ${mode.faceLabel}` : ""}`
                }
                onClick={() =>
                  void runAction(async () => {
                    const res = await switchScoreboardMode(mode.id, {
                      resetModeStatuses: resetOnSwitch
                    })
                    showToast(
                      `🎭 모드 전환: ${res.previousModeLabel} → ${res.currentMode.label}`
                    )
                  })
                }
              >
                {mode.color && (
                  <span
                    style={{
                      width: "8px",
                      height: "8px",
                      borderRadius: "50%",
                      background: mode.color,
                      display: "inline-block"
                    }}
                  />
                )}
                <span>{mode.label}</span>
                {isActive && <span style={{ fontSize: "10px" }}>●</span>}
              </button>
            )
          })}
        </div>

        <div
          className="mbh-hud-row"
          style={{ justifyContent: "space-between", fontSize: "11.5px" }}
        >
          <label style={{ display: "inline-flex", alignItems: "center", gap: "5px", cursor: "pointer" }}>
            <input
              type="checkbox"
              checked={resetOnSwitch}
              onChange={(e) => setResetOnSwitch(e.target.checked)}
            />
            <span className="mbh-hud-muted">전환 시 대상 모드 초기값으로 리셋</span>
          </label>

          <label style={{ display: "inline-flex", alignItems: "center", gap: "5px", cursor: "pointer" }}>
            <input
              type="checkbox"
              checked={sb.announceSystemChat}
              disabled={busy}
              onChange={(e) =>
                void runAction(async () => {
                  await setScoreboardOptions({ announceSystemChat: e.target.checked })
                })
              }
            />
            <span className="mbh-hud-muted">시스템 채팅 알림</span>
          </label>
        </div>
      </div>

      {/* 2. 현재 전광판 라이브 스테이터스 빠른 증감 */}
      <div className="mbh-hud-card">
        <div className="mbh-hud-section-title">
          <span>📊 현재 전광판 실시간 스테이터스</span>
          {boundChar && (
            <span className="mbh-hud-badge">{boundChar.name}</span>
          )}
        </div>

        {!boundChar ? (
          <div className="mbh-hud-muted">
            위 드롭다운에서 전광판 캐릭터를 지정하면 현재 모드의 스테이터스를 여기서 바로 조작할 수 있습니다.
          </div>
        ) : (boundChar.status || []).length === 0 ? (
          <div className="mbh-hud-muted">
            현재 표시 중인 스테이터스가 없습니다. [🔄 동기화]를 눌러 적용하세요.
          </div>
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: "5px" }}>
            {boundChar.status.map((st) => {
              const isShared = sb.sharedStatuses.some((s) => s.label === st.label)
              return (
                <div
                  key={st.label}
                  className="mbh-hud-row"
                  style={{
                    justifyContent: "space-between",
                    background: "#141822",
                    padding: "5px 8px",
                    borderRadius: "6px"
                  }}
                >
                  <div style={{ display: "flex", alignItems: "center", gap: "6px" }}>
                    <span style={{ fontWeight: 700, color: "#f8fafc" }}>
                      {st.label}
                    </span>
                    <span className="mbh-hud-badge">
                      {isShared ? "공용" : "모드"}
                    </span>
                  </div>

                  <div style={{ display: "flex", alignItems: "center", gap: "4px" }}>
                    <button
                      type="button"
                      className="mbh-hud-btn mbh-hud-btn-sm"
                      disabled={busy}
                      onClick={() => void adjustLiveStatus(st.label, -5)}
                    >
                      -5
                    </button>
                    <button
                      type="button"
                      className="mbh-hud-btn mbh-hud-btn-sm"
                      disabled={busy}
                      onClick={() => void adjustLiveStatus(st.label, -1)}
                    >
                      -1
                    </button>
                    <span
                      style={{
                        minWidth: "54px",
                        textAlign: "center",
                        fontWeight: 700,
                        color: "#93c5fd"
                      }}
                    >
                      {st.max > 0 ? `${st.value} / ${st.max}` : `${st.value}`}
                    </span>
                    <button
                      type="button"
                      className="mbh-hud-btn mbh-hud-btn-sm"
                      disabled={busy}
                      onClick={() => void adjustLiveStatus(st.label, 1)}
                    >
                      +1
                    </button>
                    <button
                      type="button"
                      className="mbh-hud-btn mbh-hud-btn-sm"
                      disabled={busy}
                      onClick={() => void adjustLiveStatus(st.label, 5)}
                    >
                      +5
                    </button>
                  </div>
                </div>
              )
            })}
          </div>
        )}
      </div>

      {/* 3. 동적 모드 & 공용/고유 변수 설정 편집기 토글 */}
      <button
        type="button"
        className="mbh-hud-btn"
        style={{ width: "100%", justifyContent: "space-between" }}
        onClick={() => setShowEditor((v) => !v)}
      >
        <span>⚙️ 모드 · 공용 변수 · 모드별 변수 동적 편집</span>
        <span>{showEditor ? "▲ 접기" : "▼ 펼치기"}</span>
      </button>

      {showEditor && (
        <>
          {/* 3-A. 공용 변수 편집 카드 */}
          <div className="mbh-hud-card">
            <div className="mbh-hud-section-title">
              <span>🌐 공용 변수 설정 (모든 모드 공유)</span>
              <span className="mbh-hud-badge">{sb.sharedStatuses.length}개</span>
            </div>

            <div style={{ display: "flex", flexDirection: "column", gap: "5px" }}>
              {sb.sharedStatuses.map((def) => (
                <StatusDefRow
                  key={def.label}
                  def={def}
                  onSave={(updated) =>
                    runAction(async () => {
                      await upsertSharedStatus(updated)
                      showToast(`✅ 공용 변수 '${updated.label}' 저장 완료`)
                    })
                  }
                  onDelete={() =>
                    runAction(async () => {
                      await removeSharedStatus(def.label)
                      showToast(`🗑️ 공용 변수 '${def.label}' 삭제됨`)
                    })
                  }
                />
              ))}
            </div>

            <div className="mbh-hud-row" style={{ marginTop: "2px" }}>
              <input
                className="mbh-hud-input"
                placeholder="새 공용 변수명 (예: 자금)"
                style={{ flex: 1, minWidth: "110px" }}
                value={newSharedLabel}
                onChange={(e) => setNewSharedLabel(e.target.value)}
              />
              <input
                className="mbh-hud-input"
                type="number"
                placeholder="초기"
                title="초기값"
                style={{ width: "54px" }}
                value={newSharedInit}
                onChange={(e) => setNewSharedInit(e.target.value)}
              />
              <input
                className="mbh-hud-input"
                type="number"
                placeholder="최대"
                title="최대값 (0=제한없음)"
                style={{ width: "54px" }}
                value={newSharedMax}
                onChange={(e) => setNewSharedMax(e.target.value)}
              />
              <button
                type="button"
                className="mbh-hud-btn mbh-hud-btn-primary"
                disabled={busy || !newSharedLabel.trim()}
                onClick={() =>
                  void runAction(async () => {
                    const label = newSharedLabel.trim()
                    await upsertSharedStatus({
                      label,
                      initialValue: Number(newSharedInit) || 0,
                      maxValue: Number(newSharedMax) || 0
                    })
                    setNewSharedLabel("")
                    setNewSharedInit("0")
                    setNewSharedMax("0")
                    showToast(`✅ 공용 변수 '${label}' 추가됨`)
                  })
                }
              >
                + 추가
              </button>
            </div>
          </div>

          {/* 3-B. 모드 및 모드 전용 변수 편집 카드 */}
          <div className="mbh-hud-card">
            <div className="mbh-hud-section-title">
              <span>🎭 모드별 세부 구성 & 전용 변수</span>
              <button
                type="button"
                className="mbh-hud-btn mbh-hud-btn-sm mbh-hud-btn-primary"
                onClick={() => setAddingMode((v) => !v)}
              >
                {addingMode ? "취소" : "+ 새 모드"}
              </button>
            </div>

            {addingMode && (
              <div
                style={{
                  background: "#131722",
                  border: "1px solid rgba(96,165,250,0.35)",
                  borderRadius: "7px",
                  padding: "8px",
                  display: "flex",
                  flexDirection: "column",
                  gap: "6px"
                }}
              >
                <div className="mbh-hud-row">
                  <input
                    className="mbh-hud-input"
                    placeholder="모드 ID (예: stealth)"
                    style={{ flex: 1 }}
                    value={newModeId}
                    onChange={(e) => setNewModeId(e.target.value)}
                  />
                  <input
                    className="mbh-hud-input"
                    placeholder="표시 이름 (예: 잠입)"
                    style={{ flex: 1 }}
                    value={newModeLabel}
                    onChange={(e) => setNewModeLabel(e.target.value)}
                  />
                </div>
                <div className="mbh-hud-row">
                  <input
                    className="mbh-hud-input"
                    placeholder="연동할 표정 라벨 (선택)"
                    style={{ flex: 1 }}
                    value={newModeFace}
                    onChange={(e) => setNewModeFace(e.target.value)}
                  />
                  <button
                    type="button"
                    className="mbh-hud-btn mbh-hud-btn-primary"
                    disabled={busy || !newModeId.trim() || !newModeLabel.trim()}
                    onClick={() =>
                      void runAction(async () => {
                        const id = newModeId.trim()
                        const label = newModeLabel.trim()
                        await upsertMode({
                          id,
                          label,
                          faceLabel: newModeFace.trim() || undefined,
                          statuses: []
                        })
                        setSelectedEditModeId(id)
                        setNewModeId("")
                        setNewModeLabel("")
                        setNewModeFace("")
                        setAddingMode(false)
                        showToast(`✅ 새 모드 '${label}(${id})' 생성 완료`)
                      })
                    }
                  >
                    모드 생성
                  </button>
                </div>
              </div>
            )}

            {/* 편집할 모드 선택 칩 */}
            <div className="mbh-hud-row">
              {sb.modes.map((m) => (
                <button
                  key={m.id}
                  type="button"
                  className={`mbh-hud-chip ${editingMode?.id === m.id ? "selected" : ""}`}
                  onClick={() => setSelectedEditModeId(m.id)}
                >
                  {m.label} ({m.id})
                </button>
              ))}
            </div>

            {editingMode && (
              <div
                style={{
                  display: "flex",
                  flexDirection: "column",
                  gap: "8px",
                  paddingTop: "4px",
                  borderTop: "1px solid rgba(255,255,255,0.07)"
                }}
              >
                <div className="mbh-hud-row">
                  <span className="mbh-hud-muted" style={{ width: "54px" }}>
                    표시명
                  </span>
                  <input
                    className="mbh-hud-input"
                    style={{ flex: 1 }}
                    value={editLabel}
                    onChange={(e) => setEditLabel(e.target.value)}
                  />
                  <span className="mbh-hud-muted">색상</span>
                  <input
                    type="color"
                    value={editColor || "#3b82f6"}
                    onChange={(e) => setEditColor(e.target.value)}
                    style={{
                      width: "28px",
                      height: "26px",
                      padding: 0,
                      border: "none",
                      background: "transparent",
                      cursor: "pointer"
                    }}
                  />
                  {editColor && (
                    <button
                      type="button"
                      className="mbh-hud-btn mbh-hud-btn-sm"
                      onClick={() => setEditColor("")}
                    >
                      색상해제
                    </button>
                  )}
                </div>

                <div className="mbh-hud-row">
                  <span className="mbh-hud-muted" style={{ width: "54px" }}>
                    표정라벨
                  </span>
                  <input
                    className="mbh-hud-input"
                    placeholder="캐릭터 표정(faces) 이름"
                    style={{ flex: 1 }}
                    value={editFaceLabel}
                    onChange={(e) => setEditFaceLabel(e.target.value)}
                  />
                </div>

                {availableFaceLabels.length > 0 && (
                  <div className="mbh-hud-row" style={{ gap: "4px" }}>
                    <span className="mbh-hud-muted">표정 빠른선택:</span>
                    {availableFaceLabels.map((fl) => (
                      <button
                        key={fl}
                        type="button"
                        className={`mbh-hud-chip ${editFaceLabel === fl ? "selected" : ""}`}
                        style={{ padding: "1px 7px", fontSize: "10.5px" }}
                        onClick={() => setEditFaceLabel(fl)}
                      >
                        {fl}
                      </button>
                    ))}
                  </div>
                )}

                {sb.sharedStatuses.length > 0 && (
                  <div className="mbh-hud-row" style={{ gap: "8px" }}>
                    <span className="mbh-hud-muted">이 모드에서 숨길 공용 변수:</span>
                    {sb.sharedStatuses.map((sh) => {
                      const checked = editExcluded.includes(sh.label)
                      return (
                        <label
                          key={sh.label}
                          style={{
                            display: "inline-flex",
                            alignItems: "center",
                            gap: "3px",
                            fontSize: "11.5px",
                            cursor: "pointer"
                          }}
                        >
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={(e) => {
                              if (e.target.checked) {
                                setEditExcluded([...editExcluded, sh.label])
                              } else {
                                setEditExcluded(
                                  editExcluded.filter((x) => x !== sh.label)
                                )
                              }
                            }}
                          />
                          <span>{sh.label}</span>
                        </label>
                      )
                    })}
                  </div>
                )}

                <div className="mbh-hud-row" style={{ justifyContent: "space-between" }}>
                  <div className="mbh-hud-row">
                    <button
                      type="button"
                      className="mbh-hud-btn mbh-hud-btn-sm mbh-hud-btn-primary"
                      disabled={busy || !editLabel.trim()}
                      onClick={() =>
                        void runAction(async () => {
                          await upsertMode({
                            id: editingMode.id,
                            label: editLabel.trim(),
                            faceLabel: editFaceLabel.trim() || undefined,
                            color: editColor.trim() || undefined,
                            statuses: editingMode.statuses,
                            excludeSharedLabels: editExcluded
                          })
                          showToast(`✅ [${editLabel.trim()}] 모드 속성 저장됨`)
                        })
                      }
                    >
                      💾 모드 속성 저장
                    </button>

                    <button
                      type="button"
                      className="mbh-hud-btn mbh-hud-btn-sm mbh-hud-btn-warn"
                      disabled={busy}
                      onClick={() =>
                        void runAction(async () => {
                          await resetModeCache(editingMode.id)
                          if (sb.activeModeId === editingMode.id && sb.characterId) {
                            await syncCurrentScoreboard({ resetModeStatuses: true })
                          }
                          showToast(`♻️ [${editingMode.label}] 캐시 초기화 완료`)
                        })
                      }
                    >
                      ♻️ 캐시 초기화
                    </button>
                  </div>

                  {sb.modes.length > 1 && (
                    <button
                      type="button"
                      className="mbh-hud-btn mbh-hud-btn-sm mbh-hud-btn-danger"
                      disabled={busy}
                      onClick={() =>
                        void runAction(async () => {
                          await removeMode(editingMode.id)
                          showToast(`🗑️ [${editingMode.label}] 모드 삭제됨`)
                        })
                      }
                    >
                      모드 삭제
                    </button>
                  )}
                </div>

                {/* 해당 모드의 고유 변수 목록 */}
                <div
                  style={{
                    display: "flex",
                    flexDirection: "column",
                    gap: "5px",
                    marginTop: "4px"
                  }}
                >
                  <span style={{ fontSize: "11.5px", fontWeight: 700, color: "#cbd5e1" }}>
                    [{editingMode.label}] 전용 변수 ({editingMode.statuses.length}개)
                  </span>

                  {editingMode.statuses.map((def) => (
                    <StatusDefRow
                      key={def.label}
                      def={def}
                      onSave={(updated) =>
                        runAction(async () => {
                          await upsertModeStatus(editingMode.id, updated)
                          showToast(
                            `✅ [${editingMode.label}] 변수 '${updated.label}' 저장 완료`
                          )
                        })
                      }
                      onDelete={() =>
                        runAction(async () => {
                          await removeModeStatus(editingMode.id, def.label)
                          showToast(
                            `🗑️ [${editingMode.label}] 변수 '${def.label}' 삭제됨`
                          )
                        })
                      }
                    />
                  ))}

                  <div className="mbh-hud-row" style={{ marginTop: "2px" }}>
                    <input
                      className="mbh-hud-input"
                      placeholder={`[${editingMode.label}] 전용 변수명 (예: 격화)`}
                      style={{ flex: 1, minWidth: "110px" }}
                      value={newModeVarLabel}
                      onChange={(e) => setNewModeVarLabel(e.target.value)}
                    />
                    <input
                      className="mbh-hud-input"
                      type="number"
                      placeholder="초기"
                      title="초기값"
                      style={{ width: "54px" }}
                      value={newModeVarInit}
                      onChange={(e) => setNewModeVarInit(e.target.value)}
                    />
                    <input
                      className="mbh-hud-input"
                      type="number"
                      placeholder="최대"
                      title="최대값"
                      style={{ width: "54px" }}
                      value={newModeVarMax}
                      onChange={(e) => setNewModeVarMax(e.target.value)}
                    />
                    <button
                      type="button"
                      className="mbh-hud-btn mbh-hud-btn-primary"
                      disabled={busy || !newModeVarLabel.trim()}
                      onClick={() =>
                        void runAction(async () => {
                          const label = newModeVarLabel.trim()
                          await upsertModeStatus(editingMode.id, {
                            label,
                            initialValue: Number(newModeVarInit) || 0,
                            maxValue: Number(newModeVarMax) || 0
                          })
                          setNewModeVarLabel("")
                          setNewModeVarInit("0")
                          setNewModeVarMax("0")
                          showToast(
                            `✅ [${editingMode.label}] 전용 변수 '${label}' 추가됨`
                          )
                        })
                      }
                    >
                      + 추가
                    </button>
                  </div>
                </div>
              </div>
            )}
          </div>
        </>
      )}
    </div>
  )
}
