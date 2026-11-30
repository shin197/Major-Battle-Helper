import React, { useEffect, useMemo, useState } from "react"

import { ccf } from "~core/isolated/ccfolia-api"
import {
  capStatus,
  handleDmgCommand,
  handleHealCommand,
  initBattle,
  setUnitCount
} from "~major-battle/battle-init"
import {
  clearLastDiceResult,
  getLastDiceResult,
  type DiceResult
} from "~major-battle/dice-result"
import {
  beginCommandRecord,
  commitCommandRecord,
  handleUndoCommand,
  recordCharacterBeforePatch
} from "~utils/command-history"
import { showToast } from "~utils/isolated/toast"
import type { CcfoliaCharacter } from "~utils/types"

export interface CombatTabProps {
  allCharacters: CcfoliaCharacter[]
  scoreboardCharacterId: string | null
  onRefresh: () => Promise<void>
}

// UI에 노출되는 6개 다중 선택 피해 속성 버튼
const DAMAGE_TYPE_BUTTONS = [
  "관통",
  "방사",
  "고정",
  "폭발",
  "절반",
  "엄폐"
] as const

// battle-init.ts 파서(특히 '엄폐방사' 연속 문자열 매칭)와 호환되는 결합 순서
const CANONICAL_DAMAGE_ORDER = [
  "절반",
  "고정",
  "관통",
  "엄폐",
  "방사",
  "폭발"
] as const

const QUICK_STAT_ORDER = ["HP", "DEF", "MP", "AP", "EX", "#", "잔류"]

export function CombatTab({
  allCharacters,
  scoreboardCharacterId,
  onRefresh
}: CombatTabProps) {
  const [busy, setBusy] = useState(false)
  const [hideScoreboardChar, setHideScoreboardChar] = useState(true)
  const [selectedNames, setSelectedNames] = useState<string[]>([])
  const [lastDice, setLastDice] = useState<DiceResult | null>(() =>
    getLastDiceResult()
  )

  // 액션 실행기 서브모드
  const [toolMode, setToolMode] = useState<"dmg" | "heal" | "unit">("dmg")
  const [dmgAmount, setDmgAmount] = useState("10")
  const [selectedDmgTags, setSelectedDmgTags] = useState<string[]>([])
  const [dmgHits, setDmgHits] = useState("1")

  const [healAmount, setHealAmount] = useState("")
  const [healTargetStat, setHealTargetStat] = useState<"HP" | "DEF">("HP")

  const [unitSetInput, setUnitSetInput] = useState("1")

  useEffect(() => {
    const syncDice = () => setLastDice(getLastDiceResult())
    syncDice()
    const timer = setInterval(syncDice, 1200)
    return () => clearInterval(timer)
  }, [])

  // character.active === true 인 활성 캐릭터만 표시
  const combatUnits = useMemo(() => {
    return allCharacters.filter((c) => {
      if (!c.active) return false
      if (
        hideScoreboardChar &&
        scoreboardCharacterId &&
        c._id === scoreboardCharacterId
      ) {
        return false
      }
      return true
    })
  }, [allCharacters, hideScoreboardChar, scoreboardCharacterId])

  useEffect(() => {
    const validSet = new Set(combatUnits.map((u) => u.name))
    setSelectedNames((prev) => prev.filter((name) => validSet.has(name)))
  }, [combatUnits])

  const toggleSelectUnit = (name: string) => {
    setSelectedNames((prev) =>
      prev.includes(name) ? prev.filter((n) => n !== name) : [...prev, name]
    )
  }

  const toggleDmgTag = (tag: string) => {
    setSelectedDmgTags((prev) =>
      prev.includes(tag) ? prev.filter((t) => t !== tag) : [...prev, tag]
    )
  }

  const combinedDamageType = useMemo(() => {
    if (selectedDmgTags.length === 0) return ""
    return CANONICAL_DAMAGE_ORDER.filter((t) =>
      selectedDmgTags.includes(t)
    ).join("")
  }, [selectedDmgTags])

  const runCombatOp = async (fn: () => Promise<void>) => {
    if (busy) return
    setBusy(true)
    try {
      await fn()
      await onRefresh()
      setLastDice(getLastDiceResult())
    } catch (err: any) {
      showToast(`❌ ${err?.message || "전투 처리 중 오류가 발생했습니다."}`)
    } finally {
      setBusy(false)
    }
  }

  const adjustCharacterStat = async (
    char: CcfoliaCharacter,
    label: string,
    delta: number
  ) => {
    if (label === "#") {
      const signStr = delta >= 0 ? `+${delta}` : `${delta}`
      await runCombatOp(async () => {
        await setUnitCount(null, `/unit [${char.name}] ${signStr}`)
      })
      return
    }

    await runCombatOp(async () => {
      const st = char.status.find((s) => s.label === label)
      if (!st) return
      const nextVal = st.value + delta
      beginCommandRecord(
        `[HUD 스탯 조정] ${char.name} ${label} ${delta >= 0 ? `+${delta}` : delta}`
      )
      try {
        recordCharacterBeforePatch(char)
        await ccf.patchCharacter(char.name, {
          status: { [label]: nextVal }
        })
      } finally {
        commitCommandRecord()
      }
    })
  }

  const targetBracketStr = useMemo(
    () => selectedNames.map((n) => `[${n}]`).join(" "),
    [selectedNames]
  )

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
      {/* 1. 전투 전역 퀵 액션 & 최근 주사위 판정 모니터 */}
      <div className="mbh-hud-card">
        <div className="mbh-hud-section-title">
          <span>⚡ 전투 관리 퀵 액션</span>
          {lastDice && lastDice.S !== null ? (
            <div style={{ display: "inline-flex", alignItems: "center", gap: "4px" }}>
              <span
                className="mbh-hud-mode-pill"
                style={{
                  background: "rgba(245,158,11,0.2)",
                  borderColor: "rgba(251,191,36,0.5)",
                  color: "#fde68a"
                }}
              >
                🎲 S={lastDice.S}
                {typeof lastDice.crit === "number" && lastDice.crit > 0
                  ? ` · 크리${lastDice.crit}`
                  : ""}
                {typeof lastDice.unitCount === "number"
                  ? ` · #=${lastDice.unitCount}`
                  : ""}
              </span>
              <button
                type="button"
                className="mbh-hud-btn mbh-hud-btn-sm"
                title="판정 기록 비우기"
                onClick={() => {
                  clearLastDiceResult()
                  setLastDice(null)
                }}
              >
                ✕
              </button>
            </div>
          ) : (
            <span className="mbh-hud-muted">최근 S 판정 없음</span>
          )}
        </div>

        <div className="mbh-hud-row">
          <button
            type="button"
            className="mbh-hud-btn mbh-hud-btn-primary"
            disabled={busy}
            title="초기마력·초기방어도·초기행동력·초기주사위·초기잔류 파라미터로 일괄 세팅"
            onClick={() =>
              void runCombatOp(async () => {
                if (selectedNames.length > 0) {
                  await initBattle(`/battle ${targetBracketStr}`)
                } else {
                  await initBattle("/battle")
                }
              })
            }
          >
            ⚔️{" "}
            {selectedNames.length > 0
              ? `선택 초기화 (${selectedNames.length})`
              : "전체 전투 초기화"}
          </button>

          <button
            type="button"
            className="mbh-hud-btn"
            disabled={busy}
            title="스테이터스 0 ~ 최대값 범위 보정 (/cap)"
            onClick={() =>
              void runCombatOp(async () => {
                await capStatus(["HP", "MP", "DEF", "EX"], "/cap")
              })
            }
          >
            📏 상한 보정
          </button>

          <button
            type="button"
            className="mbh-hud-btn mbh-hud-btn-warn"
            disabled={busy}
            title="직전 명령 되돌리기 (/z)"
            onClick={() =>
              void runCombatOp(async () => {
                await handleUndoCommand()
              })
            }
          >
            ↩️ 취소(/z)
          </button>
        </div>
      </div>

      {/* 2. 선택 대상 피해 / 회복 / 기수 계산기 */}
      <div className="mbh-hud-card">
        <div className="mbh-hud-section-title">
          <div style={{ display: "flex", gap: "4px" }}>
            <button
              type="button"
              className={`mbh-hud-btn mbh-hud-btn-sm ${toolMode === "dmg" ? "mbh-hud-btn-primary" : ""}`}
              onClick={() => setToolMode("dmg")}
            >
              💥 피해 적용
            </button>
            <button
              type="button"
              className={`mbh-hud-btn mbh-hud-btn-sm ${toolMode === "heal" ? "mbh-hud-btn-primary" : ""}`}
              onClick={() => setToolMode("heal")}
            >
              💖 회복 적용
            </button>
            <button
              type="button"
              className={`mbh-hud-btn mbh-hud-btn-sm ${toolMode === "unit" ? "mbh-hud-btn-primary" : ""}`}
              onClick={() => setToolMode("unit")}
            >
              👥 기수(#) 증감
            </button>
          </div>

          <span className="mbh-hud-badge">대상 {selectedNames.length}명</span>
        </div>

        {/* 선택된 대상 요약 */}
        <div className="mbh-hud-row" style={{ minHeight: "22px" }}>
          {selectedNames.length === 0 ? (
            <span className="mbh-hud-muted">
              아래 활성 캐릭터 목록에서 대상을 클릭해 선택하세요. (방사 시 1번이 주 대상)
            </span>
          ) : (
            <>
              {selectedNames.map((name, idx) => (
                <span
                  key={name}
                  className="mbh-hud-chip selected"
                  onClick={() => toggleSelectUnit(name)}
                  title="클릭하여 대상 해제"
                >
                  <span style={{ fontSize: "10px", opacity: 0.85 }}>
                    {idx === 0 ? "주" : `부${idx}`}
                  </span>
                  <span>{name}</span>
                  <span>×</span>
                </span>
              ))}
              <button
                type="button"
                className="mbh-hud-btn mbh-hud-btn-sm"
                onClick={() => setSelectedNames([])}
              >
                비우기
              </button>
            </>
          )}
        </div>

        {toolMode === "dmg" && (
          <div style={{ display: "flex", flexDirection: "column", gap: "7px" }}>
            <div className="mbh-hud-row">
              <span className="mbh-hud-muted">피해량</span>
              <input
                className="mbh-hud-input"
                type="number"
                style={{ width: "74px" }}
                value={dmgAmount}
                onChange={(e) => setDmgAmount(e.target.value)}
              />
              {lastDice && lastDice.S !== null && (
                <button
                  type="button"
                  className="mbh-hud-btn mbh-hud-btn-sm"
                  onClick={() => setDmgAmount(String(lastDice.S))}
                >
                  🎲 S({lastDice.S}) 대입
                </button>
              )}

              <span className="mbh-hud-muted">타수</span>
              <select
                className="mbh-hud-select"
                value={dmgHits}
                onChange={(e) => setDmgHits(e.target.value)}
              >
                {[1, 2, 3, 4, 5, 6, 8, 10].map((n) => (
                  <option key={n} value={String(n)}>
                    x{n}
                  </option>
                ))}
              </select>
            </div>

            {/* 다중 선택 가능한 6개 피해 속성 버튼 */}
            <div
              className="mbh-hud-row"
              style={{ justifyContent: "space-between", gap: "6px" }}
            >
              <div className="mbh-hud-row" style={{ gap: "4px" }}>
                {DAMAGE_TYPE_BUTTONS.map((tag) => {
                  const isOn = selectedDmgTags.includes(tag)
                  return (
                    <button
                      key={tag}
                      type="button"
                      className={`mbh-hud-chip ${isOn ? "selected" : ""}`}
                      onClick={() => toggleDmgTag(tag)}
                    >
                      {tag}
                    </button>
                  )
                })}
              </div>

              <button
                type="button"
                className="mbh-hud-btn mbh-hud-btn-danger"
                disabled={
                  busy || selectedNames.length === 0 || !dmgAmount.trim()
                }
                onClick={() =>
                  void runCombatOp(async () => {
                    const hitPart =
                      Number(dmgHits) > 1 ? ` x${Number(dmgHits)}` : ""
                    const typePart = combinedDamageType
                      ? ` ${combinedDamageType}`
                      : ""
                    const cmd = `/dmg ${targetBracketStr} ${Number(dmgAmount) || 0}${typePart}${hitPart}`
                    await handleDmgCommand(null, cmd)
                  })
                }
              >
                💥 {combinedDamageType ? `${combinedDamageType} 피해` : "일반 피해"}
              </button>
            </div>
          </div>
        )}

        {toolMode === "heal" && (
          <div className="mbh-hud-row" style={{ justifyContent: "space-between" }}>
            <div className="mbh-hud-row">
              <select
                className="mbh-hud-select"
                value={healTargetStat}
                onChange={(e) =>
                  setHealTargetStat(e.target.value as "HP" | "DEF")
                }
              >
                <option value="HP">체력 (HP)</option>
                <option value="DEF">방어도 (DEF)</option>
              </select>

              <input
                className="mbh-hud-input"
                type="number"
                placeholder="비우면 최대 회복"
                style={{ width: "120px" }}
                value={healAmount}
                onChange={(e) => setHealAmount(e.target.value)}
              />
            </div>

            <button
              type="button"
              className="mbh-hud-btn mbh-hud-btn-active"
              disabled={busy || selectedNames.length === 0}
              onClick={() =>
                void runCombatOp(async () => {
                  const typeStr = healTargetStat === "DEF" ? " 방어" : ""
                  const amtStr = healAmount.trim()
                    ? ` ${Number(healAmount)}`
                    : ""
                  const cmd = `/heal ${targetBracketStr}${amtStr}${typeStr}`
                  await handleHealCommand(null, cmd)
                })
              }
            >
              💖 회복 집행
            </button>
          </div>
        )}

        {toolMode === "unit" && (
          <div className="mbh-hud-row" style={{ justifyContent: "space-between" }}>
            <div className="mbh-hud-row">
              <button
                type="button"
                className="mbh-hud-btn mbh-hud-btn-sm"
                disabled={busy || selectedNames.length === 0}
                onClick={() =>
                  void runCombatOp(async () => {
                    for (const name of selectedNames) {
                      await setUnitCount(null, `/unit [${name}] -1`)
                    }
                  })
                }
              >
                -1기
              </button>
              <button
                type="button"
                className="mbh-hud-btn mbh-hud-btn-sm"
                disabled={busy || selectedNames.length === 0}
                onClick={() =>
                  void runCombatOp(async () => {
                    for (const name of selectedNames) {
                      await setUnitCount(null, `/unit [${name}] +1`)
                    }
                  })
                }
              >
                +1기
              </button>
            </div>

            <div className="mbh-hud-row">
              <input
                className="mbh-hud-input"
                type="number"
                min={0}
                style={{ width: "64px" }}
                value={unitSetInput}
                onChange={(e) => setUnitSetInput(e.target.value)}
              />
              <button
                type="button"
                className="mbh-hud-btn mbh-hud-btn-primary"
                disabled={busy || selectedNames.length === 0}
                onClick={() =>
                  void runCombatOp(async () => {
                    const targetCount = Math.max(
                      0,
                      Math.floor(Number(unitSetInput) || 0)
                    )
                    for (const name of selectedNames) {
                      await setUnitCount(
                        null,
                        `/unit [${name}] ${targetCount}`
                      )
                    }
                  })
                }
              >
                기수 지정
              </button>
            </div>
          </div>
        )}
      </div>

      {/* 3. 활성(character.active) 전장 유닛 목록 */}
      <div className="mbh-hud-card">
        <div className="mbh-hud-section-title">
          <span>🛡️ 활성 전장 유닛 ({combatUnits.length})</span>
          {scoreboardCharacterId && (
            <label
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: "4px",
                fontWeight: 500,
                cursor: "pointer"
              }}
            >
              <input
                type="checkbox"
                checked={hideScoreboardChar}
                onChange={(e) => setHideScoreboardChar(e.target.checked)}
              />
              <span className="mbh-hud-muted">전광판 제외</span>
            </label>
          )}
        </div>

        {combatUnits.length === 0 ? (
          <div className="mbh-hud-muted">
            현재 활성화된(active) 전장 캐릭터가 없습니다.
          </div>
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
            {combatUnits.map((unit) => {
              const selIndex = selectedNames.indexOf(unit.name)
              const isSelected = selIndex >= 0
              const hpSt = unit.status.find((s) => s.label === "HP")
              const unitSt = unit.status.find((s) => s.label === "#")
              const armorParam = unit.params?.find((p) => p.label === "장갑")

              const effMaxHp =
                hpSt && hpSt.max > 0
                  ? unitSt
                    ? hpSt.max * Math.max(1, unitSt.value)
                    : hpSt.max
                  : 0
              const hpPct =
                hpSt && effMaxHp > 0
                  ? Math.max(
                      0,
                      Math.min(100, Math.round((hpSt.value / effMaxHp) * 100))
                    )
                  : 100

              const orderedStats = [...(unit.status || [])].sort((a, b) => {
                const ia = QUICK_STAT_ORDER.indexOf(a.label)
                const ib = QUICK_STAT_ORDER.indexOf(b.label)
                if (ia === -1 && ib === -1) return 0
                if (ia === -1) return 1
                if (ib === -1) return -1
                return ia - ib
              })

              return (
                <div
                  key={unit._id}
                  className={`mbh-hud-unit-card ${isSelected ? "selected" : ""}`}
                >
                  <div
                    className="mbh-hud-row"
                    style={{ justifyContent: "space-between", cursor: "pointer" }}
                    onClick={() => toggleSelectUnit(unit.name)}
                  >
                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        gap: "7px",
                        minWidth: 0
                      }}
                    >
                      <input
                        type="checkbox"
                        checked={isSelected}
                        onChange={() => {}}
                        style={{ pointerEvents: "none" }}
                      />
                      {unit.iconUrl && (
                        <img
                          src={unit.iconUrl}
                          alt=""
                          style={{
                            width: "24px",
                            height: "24px",
                            borderRadius: "5px",
                            objectFit: "cover",
                            background: "#0f131c"
                          }}
                        />
                      )}
                      <span
                        style={{
                          fontWeight: 700,
                          color: "#f8fafc",
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                          whiteSpace: "nowrap"
                        }}
                      >
                        {unit.name}
                      </span>
                      {isSelected && (
                        <span
                          className="mbh-hud-mode-pill"
                          style={{ padding: "0 6px", fontSize: "10px" }}
                        >
                          {selIndex === 0 ? "주 대상" : `부 대상 ${selIndex}`}
                        </span>
                      )}
                    </div>

                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        gap: "4px"
                      }}
                    >
                      {armorParam && (
                        <span className="mbh-hud-badge">
                          장갑 {armorParam.value}
                        </span>
                      )}
                      {unitSt && (
                        <span
                          className="mbh-hud-badge"
                          style={{ color: "#93c5fd", fontWeight: 700 }}
                        >
                          #{unitSt.value}기
                        </span>
                      )}
                    </div>
                  </div>

                  {hpSt && effMaxHp > 0 && (
                    <div className="mbh-hud-hp-bar">
                      <div
                        className="mbh-hud-hp-fill"
                        style={{
                          width: `${hpPct}%`,
                          background:
                            hpPct <= 25
                              ? "#ef4444"
                              : hpPct <= 55
                                ? "#f59e0b"
                                : undefined
                        }}
                      />
                    </div>
                  )}

                  {orderedStats.length > 0 && (
                    <div className="mbh-hud-row" style={{ gap: "5px" }}>
                      {orderedStats.map((st) => (
                        <div
                          key={st.label}
                          style={{
                            display: "inline-flex",
                            alignItems: "center",
                            gap: "3px",
                            background: "#10131b",
                            border: "1px solid rgba(255,255,255,0.07)",
                            borderRadius: "5px",
                            padding: "2px 5px",
                            fontSize: "11px"
                          }}
                        >
                          <span style={{ color: "#94a3b8", fontWeight: 600 }}>
                            {st.label}
                          </span>
                          <button
                            type="button"
                            className="mbh-hud-icon-btn"
                            style={{
                              width: "17px",
                              height: "17px",
                              fontSize: "11px"
                            }}
                            disabled={busy}
                            onClick={(e) => {
                              e.stopPropagation()
                              void adjustCharacterStat(unit, st.label, -1)
                            }}
                          >
                            -
                          </button>
                          <span
                            style={{
                              fontWeight: 700,
                              color: "#f1f5f9",
                              minWidth: "18px",
                              textAlign: "center"
                            }}
                          >
                            {st.max > 0 ? `${st.value}/${st.max}` : st.value}
                          </span>
                          <button
                            type="button"
                            className="mbh-hud-icon-btn"
                            style={{
                              width: "17px",
                              height: "17px",
                              fontSize: "11px"
                            }}
                            disabled={busy}
                            onClick={(e) => {
                              e.stopPropagation()
                              void adjustCharacterStat(unit, st.label, 1)
                            }}
                          >
                            +
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        )}
      </div>
    </div>
  )
}
