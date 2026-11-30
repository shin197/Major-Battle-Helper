import React, { useEffect, useMemo, useState } from "react"

import {
  capStatus,
  handleDmgCommand,
  handleHealCommand,
  initBattle,
  setUnitCount
} from "~major-battle/battle-init"
import {
  adjustUnitActionRight,
  combineDamageTags,
  computeQueuedAttackDamage,
  computeTurnSequence,
  DAMAGE_TYPE_BUTTONS,
  enqueueAttack,
  enqueueEffect,
  getActiveCombatCharacters,
  getEffectiveUnitState,
  getUnitPriority,
  setCombatBattleMode,
  setCombatFactions,
  setCombatRound,
  setCurrentTurnUnit,
  setUnitFaction,
  startCombatTracker,
  toggleUnitTurnDone,
  advanceCombatTurn
} from "~major-battle/combat-manager"
import {
  clearLastDiceResult,
  getLastDiceResult,
  type DiceResult
} from "~major-battle/dice-result"
import type { MajorRoomState } from "~major-battle/room-state"
import { handleUndoCommand } from "~utils/command-history"
import { showToast } from "~utils/isolated/toast"
import type { CcfoliaCharacter } from "~utils/types"

export interface CombatTabProps {
  roomState: MajorRoomState
  allCharacters: CcfoliaCharacter[]
  onRefresh: () => Promise<void>
  onOpenQueueTab: () => void
}

const QUICK_STAT_ORDER = ["HP", "DEF", "MP", "AP", "EX", "#", "잔류"]

export function CombatTab({
  roomState,
  allCharacters,
  onRefresh,
  onOpenQueueTab
}: CombatTabProps) {
  const combat = roomState.combat
  const scoreboardCharacterId = roomState.scoreboard.characterId

  const [busy, setBusy] = useState(false)
  const [hideScoreboardChar, setHideScoreboardChar] = useState(true)
  const [selectedNames, setSelectedNames] = useState<string[]>([])
  const [lastDice, setLastDice] = useState<DiceResult | null>(() =>
    getLastDiceResult()
  )

  // 액션 실행/적재 서브모드
  const [toolMode, setToolMode] = useState<"dmg" | "heal" | "unit" | "effect">(
    "dmg"
  )
  const [atkBaseS, setAtkBaseS] = useState("10")
  const [atkUnits, setAtkUnits] = useState("1")
  const [atkModifier, setAtkModifier] = useState("0")
  const [atkLabel, setAtkLabel] = useState("")
  const [selectedDmgTags, setSelectedDmgTags] = useState<string[]>([])
  const [dmgHits, setDmgHits] = useState("1")

  const [healAmount, setHealAmount] = useState("")
  const [healTargetStat, setHealTargetStat] = useState<"HP" | "DEF">("HP")

  const [unitSetInput, setUnitSetInput] = useState("1")

  const [effectText, setEffectText] = useState("")

  useEffect(() => {
    const syncDice = () => setLastDice(getLastDiceResult())
    syncDice()
    const timer = setInterval(syncDice, 1200)
    return () => clearInterval(timer)
  }, [])

  // character.active === true 인 활성 캐릭터만 표시
  const combatUnits = useMemo(
    () =>
      getActiveCombatCharacters(
        allCharacters,
        scoreboardCharacterId,
        hideScoreboardChar
      ),
    [allCharacters, scoreboardCharacterId, hideScoreboardChar]
  )

  useEffect(() => {
    const validSet = new Set(combatUnits.map((u) => u.name))
    setSelectedNames((prev) => prev.filter((name) => validSet.has(name)))
  }, [combatUnits])

  const turnSeq = useMemo(
    () => computeTurnSequence(combat, combatUnits),
    [combat, combatUnits]
  )

  const currentUnitState = useMemo(
    () =>
      turnSeq.currentUnit
        ? getEffectiveUnitState(combat, turnSeq.currentUnit)
        : null,
    [combat, turnSeq.currentUnit]
  )

  const previewDmgCalc = useMemo(
    () =>
      computeQueuedAttackDamage({
        baseS: Number(atkBaseS) || 0,
        initialUnits: Math.max(1, Math.floor(Number(atkUnits) || 1)),
        perUnitModifier: Number(atkModifier) || 0,
        blockedUnits: 0
      }),
    [atkBaseS, atkUnits, atkModifier]
  )

  const combinedDamageType = useMemo(
    () => combineDamageTags(selectedDmgTags),
    [selectedDmgTags]
  )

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

  const targetBracketStr = useMemo(
    () => selectedNames.map((n) => `[${n}]`).join(" "),
    [selectedNames]
  )

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
      {/* 1. 라운드 · 진영/난전 · 현재 턴 & 행동권 관제 카드 */}
      <div className="mbh-hud-card">
        <div className="mbh-hud-row" style={{ justifyContent: "space-between" }}>
          <div className="mbh-hud-row" style={{ gap: "5px" }}>
            {/* 진영전 vs 난전 구분 토글 */}
            <button
              type="button"
              disabled={busy}
              className={`mbh-hud-btn mbh-hud-btn-sm ${combat.battleMode === "faction" ? "mbh-hud-btn-primary" : "mbh-hud-btn-warn"}`}
              title="클릭하여 진영전 / 난전 전환"
              onClick={() =>
                void runCombatOp(async () => {
                  const nextMode =
                    combat.battleMode === "faction" ? "brawl" : "faction"
                  await setCombatBattleMode(nextMode)
                  showToast(
                    nextMode === "faction"
                      ? "🚩 진영전 모드로 전환했습니다."
                      : "🌪️ 난전(공통 라운드) 모드로 전환했습니다."
                  )
                })
              }
            >
              {combat.battleMode === "faction" ? "🚩 진영전" : "🌪️ 난전"}
            </button>

            {/* 라운드 트래커 */}
            <div
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: "3px",
                background: "#121620",
                border: "1px solid rgba(255,255,255,0.1)",
                borderRadius: "6px",
                padding: "2px 5px"
              }}
            >
              <button
                type="button"
                className="mbh-hud-icon-btn"
                style={{ width: "18px", height: "18px" }}
                disabled={busy || combat.round <= 1}
                onClick={() =>
                  void runCombatOp(async () => {
                    await setCombatRound(combat.round - 1)
                  })
                }
              >
                -
              </button>
              <span style={{ fontWeight: 700, color: "#93c5fd", padding: "0 3px" }}>
                {combat.round}R
              </span>
              <button
                type="button"
                className="mbh-hud-icon-btn"
                style={{ width: "18px", height: "18px" }}
                disabled={busy}
                onClick={() =>
                  void runCombatOp(async () => {
                    await setCombatRound(combat.round + 1)
                  })
                }
              >
                +
              </button>
            </div>

            {/* 진영전일 때 현재 진영 & 선공 설정 */}
            {combat.battleMode === "faction" && (
              <>
                <button
                  type="button"
                  disabled={busy}
                  className="mbh-hud-btn mbh-hud-btn-sm"
                  style={{
                    borderColor:
                      combat.currentFaction === "player"
                        ? "rgba(56,189,248,0.55)"
                        : "rgba(248,113,113,0.55)",
                    color:
                      combat.currentFaction === "player" ? "#7dd3fc" : "#fca5a5"
                  }}
                  title="현재 진행 진영 전환"
                  onClick={() =>
                    void runCombatOp(async () => {
                      const nextFac =
                        combat.currentFaction === "player" ? "enemy" : "player"
                      await setCombatFactions({ currentFaction: nextFac })
                    })
                  }
                >
                  {combat.currentFaction === "player" ? "아군 차례" : "적 차례"}
                </button>

                <button
                  type="button"
                  disabled={busy}
                  className="mbh-hud-chip"
                  style={{ padding: "2px 6px", fontSize: "10.5px" }}
                  title="선공 진영 변경"
                  onClick={() =>
                    void runCombatOp(async () => {
                      const nextFirst =
                        combat.firstFaction === "player" ? "enemy" : "player"
                      await setCombatFactions({ firstFaction: nextFirst })
                    })
                  }
                >
                  선공:{combat.firstFaction === "player" ? "아군" : "적"}
                </button>
              </>
            )}
          </div>

          <div className="mbh-hud-row" style={{ gap: "4px" }}>
            <button
              type="button"
              className="mbh-hud-btn mbh-hud-btn-sm"
              disabled={busy || combatUnits.length === 0}
              title="1라운드부터 행동권·턴 순서 새로 시작"
              onClick={() =>
                void runCombatOp(async () => {
                  await startCombatTracker()
                  showToast("🏁 1라운드 턴 추적을 시작했습니다.")
                })
              }
            >
              1R 개시
            </button>

            <button
              type="button"
              className="mbh-hud-btn mbh-hud-btn-sm mbh-hud-btn-primary"
              disabled={busy || combatUnits.length === 0}
              onClick={() =>
                void runCombatOp(async () => {
                  await advanceCombatTurn()
                })
              }
            >
              다음 차례 ▶
            </button>
          </div>
        </div>

        {/* 현재 턴 진행 유닛 & 행동권/보조행동권/반응권 현황 */}
        <div
          style={{
            background: "#131824",
            border: "1px solid rgba(56, 189, 248, 0.35)",
            borderRadius: "8px",
            padding: "7px 9px",
            display: "flex",
            flexDirection: "column",
            gap: "6px"
          }}
        >
          {turnSeq.currentUnit && currentUnitState ? (
            <>
              <div
                className="mbh-hud-row"
                style={{ justifyContent: "space-between" }}
              >
                <div className="mbh-hud-row" style={{ gap: "6px" }}>
                  <span
                    className="mbh-hud-mode-pill"
                    style={{
                      background: "rgba(16,185,129,0.2)",
                      borderColor: "rgba(52,211,153,0.5)",
                      color: "#6ee7b7",
                      padding: "1px 7px"
                    }}
                  >
                    현재 턴
                  </span>
                  <span style={{ fontWeight: 700, fontSize: "13px", color: "#f8fafc" }}>
                    {turnSeq.currentUnit.name}
                  </span>
                  <span className="mbh-hud-badge">
                    우선도 {getUnitPriority(turnSeq.currentUnit)}
                  </span>
                </div>

                {combat.battleMode === "faction" && (
                  <span
                    className="mbh-hud-badge"
                    style={{
                      color:
                        currentUnitState.faction === "player"
                          ? "#7dd3fc"
                          : "#fca5a5"
                    }}
                  >
                    {currentUnitState.faction === "player" ? "아군" : "적"}
                  </span>
                )}
              </div>

              <div className="mbh-hud-row" style={{ gap: "6px" }}>
                {(
                  [
                    { key: "mainActions", label: "행동권", color: "#93c5fd" },
                    { key: "subActions", label: "보조행동", color: "#a7f3d0" },
                    { key: "reactions", label: "반응권", color: "#fde68a" }
                  ] as const
                ).map(({ key, label, color }) => (
                  <div
                    key={key}
                    style={{
                      flex: 1,
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      background: "#0e121b",
                      border: "1px solid rgba(255,255,255,0.08)",
                      borderRadius: "6px",
                      padding: "3px 6px"
                    }}
                  >
                    <span style={{ fontSize: "11px", color: "#cbd5e1" }}>
                      {label}
                    </span>
                    <div style={{ display: "inline-flex", alignItems: "center", gap: "3px" }}>
                      <button
                        type="button"
                        className="mbh-hud-icon-btn"
                        style={{ width: "18px", height: "18px" }}
                        disabled={busy}
                        onClick={() =>
                          void runCombatOp(async () => {
                            await adjustUnitActionRight(
                              turnSeq.currentUnit!._id,
                              key,
                              -1
                            )
                          })
                        }
                      >
                        -
                      </button>
                      <span
                        style={{
                          fontWeight: 800,
                          color,
                          minWidth: "14px",
                          textAlign: "center"
                        }}
                      >
                        {currentUnitState[key]}
                      </span>
                      <button
                        type="button"
                        className="mbh-hud-icon-btn"
                        style={{ width: "18px", height: "18px" }}
                        disabled={busy}
                        onClick={() =>
                          void runCombatOp(async () => {
                            await adjustUnitActionRight(
                              turnSeq.currentUnit!._id,
                              key,
                              1
                            )
                          })
                        }
                      >
                        +
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </>
          ) : (
            <div className="mbh-hud-muted">
              진행 중인 턴 유닛이 없습니다. [1R 개시]를 누르거나 아래 유닛의 [턴 지정]을 누르세요.
            </div>
          )}

          <div
            className="mbh-hud-row"
            style={{
              justifyContent: "space-between",
              fontSize: "11.5px",
              paddingTop: "2px",
              borderTop: "1px solid rgba(255,255,255,0.06)"
            }}
          >
            <span className="mbh-hud-muted">
              ⏭ 다음 차례:{" "}
              <strong style={{ color: "#e2e8f0" }}>{turnSeq.nextTurnLabel}</strong>
            </span>
          </div>
        </div>

        {/* 스탯 초기화 · 상한보정 · 취소 · 최근 S 배지 */}
        <div className="mbh-hud-row" style={{ justifyContent: "space-between" }}>
          <div className="mbh-hud-row" style={{ gap: "4px" }}>
            <button
              type="button"
              className="mbh-hud-btn mbh-hud-btn-sm"
              disabled={busy}
              title="초기마력·초기방어도·초기행동력·초기주사위·초기잔류 세팅 (/battle)"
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
              ⚔️ {selectedNames.length > 0 ? `선택 /battle` : "전체 /battle"}
            </button>

            <button
              type="button"
              className="mbh-hud-btn mbh-hud-btn-sm"
              disabled={busy}
              onClick={() =>
                void runCombatOp(async () => {
                  await capStatus(["HP", "MP", "DEF", "EX"], "/cap")
                })
              }
            >
              📏 /cap
            </button>

            <button
              type="button"
              className="mbh-hud-btn mbh-hud-btn-sm mbh-hud-btn-warn"
              disabled={busy}
              onClick={() =>
                void runCombatOp(async () => {
                  await handleUndoCommand()
                })
              }
            >
              ↩️ /z
            </button>
          </div>

          {lastDice && lastDice.S !== null ? (
            <div style={{ display: "inline-flex", alignItems: "center", gap: "3px" }}>
              <span
                className="mbh-hud-mode-pill"
                style={{
                  background: "rgba(245,158,11,0.18)",
                  borderColor: "rgba(251,191,36,0.45)",
                  color: "#fde68a",
                  padding: "1px 7px"
                }}
              >
                🎲 S={lastDice.S}
                {typeof lastDice.unitCount === "number"
                  ? ` · S.#=${lastDice.unitCount}`
                  : ""}
              </span>
              <button
                type="button"
                className="mbh-hud-icon-btn"
                style={{ width: "20px", height: "20px" }}
                title="최근 S 기록 지우기"
                onClick={() => {
                  clearLastDiceResult()
                  setLastDice(null)
                }}
              >
                ✕
              </button>
            </div>
          ) : null}
        </div>
      </div>

      {/* 대기열 항목 안내 배너 */}
      {combat.queue.length > 0 && (
        <button
          type="button"
          className="mbh-hud-btn"
          style={{
            justifyContent: "space-between",
            background: "rgba(37, 99, 235, 0.16)",
            borderColor: "rgba(96, 165, 250, 0.5)",
            color: "#bfdbfe"
          }}
          onClick={onOpenQueueTab}
        >
          <span>🎯 현재 대기열에 {combat.queue.length}건의 공격/효과가 대기 중입니다</span>
          <span>대기열 열기 →</span>
        </button>
      )}

      {/* 2. 공격 적재/즉시 피해 · 회복 · 기수 · 리마인드 효과 패널 */}
      <div className="mbh-hud-card">
        <div className="mbh-hud-section-title">
          <div style={{ display: "flex", gap: "4px", flexWrap: "wrap" }}>
            <button
              type="button"
              className={`mbh-hud-btn mbh-hud-btn-sm ${toolMode === "dmg" ? "mbh-hud-btn-primary" : ""}`}
              onClick={() => setToolMode("dmg")}
            >
              💥 공격/피해
            </button>
            <button
              type="button"
              className={`mbh-hud-btn mbh-hud-btn-sm ${toolMode === "effect" ? "mbh-hud-btn-primary" : ""}`}
              onClick={() => setToolMode("effect")}
            >
              📝 효과 적재
            </button>
            <button
              type="button"
              className={`mbh-hud-btn mbh-hud-btn-sm ${toolMode === "heal" ? "mbh-hud-btn-primary" : ""}`}
              onClick={() => setToolMode("heal")}
            >
              💖 회복
            </button>
            <button
              type="button"
              className={`mbh-hud-btn mbh-hud-btn-sm ${toolMode === "unit" ? "mbh-hud-btn-primary" : ""}`}
              onClick={() => setToolMode("unit")}
            >
              👥 기수(#)
            </button>
          </div>

          <span className="mbh-hud-badge">대상 {selectedNames.length}명</span>
        </div>

        {/* 선택된 대상 요약 */}
        <div className="mbh-hud-row" style={{ minHeight: "22px" }}>
          {selectedNames.length === 0 ? (
            <span className="mbh-hud-muted">
              아래 유닛을 클릭해 대상 지정 (대기열 적재는 대상 미지정 상태에서도 가능)
            </span>
          ) : (
            <>
              {selectedNames.map((name, idx) => (
                <span
                  key={name}
                  className="mbh-hud-chip selected"
                  onClick={() => toggleSelectUnit(name)}
                  title="클릭하여 해제"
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
              <span className="mbh-hud-muted">S</span>
              <input
                className="mbh-hud-input"
                type="number"
                style={{ width: "58px" }}
                value={atkBaseS}
                onChange={(e) => setAtkBaseS(e.target.value)}
              />
              <span className="mbh-hud-muted">S.#</span>
              <input
                className="mbh-hud-input"
                type="number"
                min={1}
                style={{ width: "48px" }}
                title="성공한 유닛 수 (없으면 1)"
                value={atkUnits}
                onChange={(e) => setAtkUnits(e.target.value)}
              />
              <span className="mbh-hud-muted">증가량</span>
              <input
                className="mbh-hud-input"
                type="number"
                style={{ width: "52px" }}
                title="기당 계수 (예: +1 이면 S + 1×{S.#})"
                value={atkModifier}
                onChange={(e) => setAtkModifier(e.target.value)}
              />

              {lastDice && lastDice.S !== null && (
                <button
                  type="button"
                  className="mbh-hud-btn mbh-hud-btn-sm"
                  title="최근 주사위의 S 및 S.# 값을 자동 입력"
                  onClick={() => {
                    setAtkBaseS(String(lastDice.S))
                    setAtkUnits(
                      String(
                        typeof lastDice.unitCount === "number"
                          ? Math.max(1, lastDice.unitCount)
                          : 1
                      )
                    )
                  }}
                >
                  🎲 S 대입
                </button>
              )}
            </div>

            <div className="mbh-hud-row" style={{ justifyContent: "space-between" }}>
              <div className="mbh-hud-row" style={{ gap: "4px" }}>
                <input
                  className="mbh-hud-input"
                  placeholder="기술명/메모 (선택)"
                  style={{ width: "135px" }}
                  value={atkLabel}
                  onChange={(e) => setAtkLabel(e.target.value)}
                />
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

              <span className="mbh-hud-badge" style={{ color: "#fde68a" }}>
                총 {previewDmgCalc.initialTotalDamage} · 기당 -{previewDmgCalc.reductionPerUnit}
              </span>
            </div>

            {/* 6개 다중 선택 피해 속성 버튼 */}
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

            <div
              className="mbh-hud-row"
              style={{ justifyContent: "flex-end", gap: "6px" }}
            >
              <button
                type="button"
                className="mbh-hud-btn mbh-hud-btn-primary"
                disabled={busy}
                onClick={() =>
                  void runCombatOp(async () => {
                    await enqueueAttack({
                      attackerName: turnSeq.currentUnit?.name,
                      targetNames: selectedNames,
                      baseS: Number(atkBaseS) || 0,
                      initialUnits: Math.max(1, Math.floor(Number(atkUnits) || 1)),
                      perUnitModifier: Number(atkModifier) || 0,
                      blockedUnits: 0,
                      damageTags: selectedDmgTags,
                      hits: Math.max(1, Number(dmgHits) || 1),
                      label: atkLabel.trim() || undefined
                    })
                    setAtkLabel("")
                    showToast(
                      `📥 공격이 대기열에 적재되었습니다 (총 ${previewDmgCalc.initialTotalDamage}, 기당 -${previewDmgCalc.reductionPerUnit})`
                    )
                  })
                }
              >
                📥 대기열 적재
              </button>

              <button
                type="button"
                className="mbh-hud-btn mbh-hud-btn-danger"
                disabled={busy || selectedNames.length === 0}
                onClick={() =>
                  void runCombatOp(async () => {
                    const hitPart =
                      Number(dmgHits) > 1 ? ` x${Number(dmgHits)}` : ""
                    const typePart = combinedDamageType
                      ? ` ${combinedDamageType}`
                      : ""
                    const cmd = `/dmg ${targetBracketStr} ${previewDmgCalc.initialTotalDamage}${typePart}${hitPart}`
                    await handleDmgCommand(null, cmd)
                  })
                }
              >
                💥 즉시 적용 ({previewDmgCalc.initialTotalDamage})
              </button>
            </div>
          </div>
        )}

        {toolMode === "effect" && (
          <div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
            <textarea
              className="mbh-hud-textarea"
              placeholder="대기열에 넣어둘 특수 액션·지연 효과·리마인드 메모를 입력하세요..."
              value={effectText}
              onChange={(e) => setEffectText(e.target.value)}
            />
            <div className="mbh-hud-row" style={{ justifyContent: "flex-end" }}>
              <button
                type="button"
                className="mbh-hud-btn mbh-hud-btn-primary"
                disabled={busy || !effectText.trim()}
                onClick={() =>
                  void runCombatOp(async () => {
                    await enqueueEffect({
                      actorName: turnSeq.currentUnit?.name,
                      targetNames: selectedNames,
                      text: effectText.trim()
                    })
                    setEffectText("")
                    showToast("📥 리마인드 효과가 대기열에 적재되었습니다.")
                  })
                }
              >
                📥 효과 대기열 적재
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

      {/* 3. 활성(character.active) 전장 유닛 목록 — 스테이터스 조정 버튼 제거, 행동권/반응권 부여 제공 */}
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
              const isCurrentTurn = combat.currentUnitId === unit._id
              const uState = getEffectiveUnitState(combat, unit)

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
                  style={
                    isCurrentTurn
                      ? {
                          borderColor: "rgba(52, 211, 153, 0.75)",
                          boxShadow: "inset 0 0 0 1px rgba(52, 211, 153, 0.25)"
                        }
                      : undefined
                  }
                >
                  {/* 상단 줄: 선택 체크 + 이름 + 진영/턴 제어 */}
                  <div
                    className="mbh-hud-row"
                    style={{ justifyContent: "space-between", cursor: "pointer" }}
                    onClick={() => toggleSelectUnit(unit.name)}
                  >
                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        gap: "6px",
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
                            width: "22px",
                            height: "22px",
                            borderRadius: "5px",
                            objectFit: "cover",
                            background: "#0f131c"
                          }}
                        />
                      )}
                      <span
                        style={{
                          fontWeight: 700,
                          color: uState.turnDone && !isCurrentTurn ? "#94a3b8" : "#f8fafc",
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                          whiteSpace: "nowrap"
                        }}
                      >
                        {unit.name}
                      </span>
                      <span className="mbh-hud-badge">
                        우선도 {getUnitPriority(unit)}
                      </span>
                      {isSelected && (
                        <span
                          className="mbh-hud-mode-pill"
                          style={{ padding: "0 6px", fontSize: "10px" }}
                        >
                          {selIndex === 0 ? "주 대상" : `부${selIndex}`}
                        </span>
                      )}
                    </div>

                    <div
                      style={{ display: "flex", alignItems: "center", gap: "4px" }}
                      onClick={(e) => e.stopPropagation()}
                    >
                      {combat.battleMode === "faction" && (
                        <button
                          type="button"
                          disabled={busy}
                          className="mbh-hud-btn mbh-hud-btn-sm"
                          style={{
                            padding: "2px 6px",
                            fontSize: "10.5px",
                            color:
                              uState.faction === "player" ? "#7dd3fc" : "#fca5a5",
                            borderColor:
                              uState.faction === "player"
                                ? "rgba(56,189,248,0.4)"
                                : "rgba(248,113,113,0.4)"
                          }}
                          title="클릭하여 아군/적 진영 전환"
                          onClick={() =>
                            void runCombatOp(async () => {
                              await setUnitFaction(
                                unit._id,
                                uState.faction === "player" ? "enemy" : "player"
                              )
                            })
                          }
                        >
                          {uState.faction === "player" ? "아군" : "적"}
                        </button>
                      )}

                      <button
                        type="button"
                        disabled={busy}
                        className={`mbh-hud-btn mbh-hud-btn-sm ${isCurrentTurn ? "mbh-hud-btn-active" : ""}`}
                        style={{ padding: "2px 6px", fontSize: "10.5px" }}
                        title="이 유닛을 현재 턴으로 지정"
                        onClick={() =>
                          void runCombatOp(async () => {
                            await setCurrentTurnUnit(unit._id)
                          })
                        }
                      >
                        {isCurrentTurn ? "▶ 진행중" : "턴 지정"}
                      </button>

                      <button
                        type="button"
                        disabled={busy}
                        className="mbh-hud-btn mbh-hud-btn-sm"
                        style={{
                          padding: "2px 5px",
                          fontSize: "10.5px",
                          opacity: uState.turnDone ? 1 : 0.55
                        }}
                        title="이번 라운드 행동 완료 표시 토글"
                        onClick={() =>
                          void runCombatOp(async () => {
                            await toggleUnitTurnDone(unit._id)
                          })
                        }
                      >
                        {uState.turnDone ? "✓완료" : "대기"}
                      </button>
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

                  {/* 읽기 전용 스테이터스 배지 + 임의 행동권/보조행동권/반응권 부여 컨트롤 */}
                  <div
                    className="mbh-hud-row"
                    style={{ justifyContent: "space-between", gap: "6px" }}
                  >
                    <div className="mbh-hud-row" style={{ gap: "4px" }}>
                      {armorParam && (
                        <span className="mbh-hud-badge">
                          장갑 {armorParam.value}
                        </span>
                      )}
                      {orderedStats.map((st) => (
                        <span
                          key={st.label}
                          className="mbh-hud-badge"
                          style={{
                            background: "#10131b",
                            border: "1px solid rgba(255,255,255,0.07)",
                            color: "#e2e8f0"
                          }}
                        >
                          <span style={{ color: "#94a3b8", marginRight: "3px" }}>
                            {st.label}
                          </span>
                          <strong>
                            {st.max > 0 ? `${st.value}/${st.max}` : st.value}
                          </strong>
                        </span>
                      ))}
                    </div>

                    <div
                      className="mbh-hud-row"
                      style={{ gap: "3px", flexShrink: 0 }}
                      onClick={(e) => e.stopPropagation()}
                    >
                      {(
                        [
                          { key: "mainActions", short: "행", color: "#93c5fd" },
                          { key: "subActions", short: "보", color: "#a7f3d0" },
                          { key: "reactions", short: "반", color: "#fde68a" }
                        ] as const
                      ).map(({ key, short, color }) => (
                        <span
                          key={key}
                          style={{
                            display: "inline-flex",
                            alignItems: "center",
                            gap: "2px",
                            background: "#0d1018",
                            border: "1px solid rgba(255,255,255,0.08)",
                            borderRadius: "4px",
                            padding: "1px 3px",
                            fontSize: "10.5px"
                          }}
                        >
                          <span style={{ color: "#94a3b8" }}>{short}</span>
                          <button
                            type="button"
                            className="mbh-hud-icon-btn"
                            style={{ width: "14px", height: "14px", fontSize: "10px" }}
                            disabled={busy}
                            onClick={() =>
                              void runCombatOp(async () => {
                                await adjustUnitActionRight(unit._id, key, -1)
                              })
                            }
                          >
                            -
                          </button>
                          <strong style={{ color, minWidth: "10px", textAlign: "center" }}>
                            {uState[key]}
                          </strong>
                          <button
                            type="button"
                            className="mbh-hud-icon-btn"
                            style={{ width: "14px", height: "14px", fontSize: "10px" }}
                            disabled={busy}
                            onClick={() =>
                              void runCombatOp(async () => {
                                await adjustUnitActionRight(unit._id, key, 1)
                              })
                            }
                          >
                            +
                          </button>
                        </span>
                      ))}
                    </div>
                  </div>
                </div>
              )
            })}
          </div>
        )}
      </div>
    </div>
  )
}
