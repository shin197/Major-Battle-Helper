import React, { useEffect, useMemo, useState } from "react"

import {
  adjustQueuedAttackBlocked,
  clearCombatQueue,
  combineDamageTags,
  computeQueuedAttackDamage,
  DAMAGE_TYPE_BUTTONS,
  enqueueAttack,
  enqueueEffect,
  executeQueuedAttack,
  getActiveCombatCharacters,
  removeQueueItem,
  resolveQueuedEffect,
  setInterceptDmgToQueue,
  updateQueueItem
} from "~major-battle/combat-manager"
import { getLastDiceResult } from "~major-battle/dice-result"
import type {
  MajorRoomState,
  QueuedAttackItem,
  QueuedEffectItem
} from "~major-battle/room-state"
import { showToast } from "~utils/isolated/toast"
import type { CcfoliaCharacter } from "~utils/types"

export interface QueueTabProps {
  roomState: MajorRoomState
  allCharacters: CcfoliaCharacter[]
  onRefresh: () => Promise<void>
}

interface QueuedAttackCardProps {
  item: QueuedAttackItem
  activeUnits: CcfoliaCharacter[]
  busy: boolean
  onRunOp: (fn: () => Promise<void>) => Promise<void>
}

function QueuedAttackCard({
  item,
  activeUnits,
  busy,
  onRunOp
}: QueuedAttackCardProps) {
  const [sStr, setSStr] = useState(String(item.baseS))
  const [unitsStr, setUnitsStr] = useState(String(item.initialUnits))
  const [modStr, setModStr] = useState(String(item.perUnitModifier))
  const [hitsStr, setHitsStr] = useState(String(item.hits))
  const [showTargetPicker, setShowTargetPicker] = useState(false)

  useEffect(() => {
    setSStr(String(item.baseS))
    setUnitsStr(String(item.initialUnits))
    setModStr(String(item.perUnitModifier))
    setHitsStr(String(item.hits))
  }, [item.baseS, item.initialUnits, item.perUnitModifier, item.hits])

  const parsedS = Number(sStr) || 0
  const parsedUnits = Math.max(0, Math.floor(Number(unitsStr) || 0))
  const parsedMod = Number(modStr) || 0
  const parsedHits = Math.max(1, Math.floor(Number(hitsStr) || 1))
  const clampedBlocked = Math.max(
    0,
    Math.min(Math.max(1, parsedUnits), item.blockedUnits)
  )

  const calc = useMemo(
    () =>
      computeQueuedAttackDamage({
        baseS: parsedS,
        initialUnits: parsedUnits,
        perUnitModifier: parsedMod,
        blockedUnits: clampedBlocked
      }),
    [parsedS, parsedUnits, parsedMod, clampedBlocked]
  )

  const numbersDirty =
    parsedS !== item.baseS ||
    parsedUnits !== item.initialUnits ||
    parsedMod !== item.perUnitModifier ||
    parsedHits !== item.hits

  const persistNumbersIfDirty = async () => {
    if (!numbersDirty) return
    await updateQueueItem(item.id, (prev) => {
      if (prev.kind !== "attack") return prev
      const maxU = Math.max(1, parsedUnits)
      return {
        ...prev,
        baseS: parsedS,
        initialUnits: parsedUnits,
        perUnitModifier: parsedMod,
        hits: parsedHits,
        blockedUnits: Math.min(maxU, prev.blockedUnits)
      }
    })
  }

  const combinedType = combineDamageTags(item.damageTags)

  const toggleCardDamageTag = (tag: string) => {
    void onRunOp(async () => {
      await persistNumbersIfDirty()
      await updateQueueItem(item.id, (prev) => {
        if (prev.kind !== "attack") return prev
        const nextTags = prev.damageTags.includes(tag)
          ? prev.damageTags.filter((t) => t !== tag)
          : [...prev.damageTags, tag]
        return { ...prev, damageTags: nextTags }
      })
    })
  }

  const toggleCardTarget = (unitName: string) => {
    void onRunOp(async () => {
      await persistNumbersIfDirty()
      await updateQueueItem(item.id, (prev) => {
        const nextTargets = prev.targetNames.includes(unitName)
          ? prev.targetNames.filter((n) => n !== unitName)
          : [...prev.targetNames, unitName]
        return { ...prev, targetNames: nextTargets }
      })
    })
  }

  return (
    <div
      className="mbh-hud-card"
      style={{
        background: "#161b27",
        borderColor:
          calc.finalDamage === 0
            ? "rgba(148,163,184,0.22)"
            : "rgba(248,113,113,0.38)",
        gap: "7px"
      }}
    >
      {/* 1. 헤더: 공격자 → 대상 & 삭제 */}
      <div className="mbh-hud-row" style={{ justifyContent: "space-between" }}>
        <div className="mbh-hud-row" style={{ gap: "5px" }}>
          <span
            className="mbh-hud-badge"
            style={{
              background: "rgba(239,68,68,0.2)",
              color: "#fca5a5",
              border: "1px solid rgba(239,68,68,0.4)"
            }}
          >
            ⚔️ 공격
          </span>
          {item.attackerName && (
            <span style={{ fontWeight: 700, color: "#f8fafc" }}>
              {item.attackerName}
            </span>
          )}
          {item.label && (
            <span className="mbh-hud-badge" style={{ color: "#93c5fd" }}>
              {item.label}
            </span>
          )}
        </div>

        <button
          type="button"
          className="mbh-hud-btn mbh-hud-btn-sm mbh-hud-btn-danger"
          disabled={busy}
          title="대기열에서 제거"
          onClick={() =>
            void onRunOp(async () => {
              await removeQueueItem(item.id)
            })
          }
        >
          ✕
        </button>
      </div>

      {/* 대상 표시 및 편집 */}
      <div className="mbh-hud-row" style={{ justifyContent: "space-between" }}>
        <div className="mbh-hud-row" style={{ gap: "4px" }}>
          <span className="mbh-hud-muted">대상:</span>
          {item.targetNames.length === 0 ? (
            <span className="mbh-hud-muted" style={{ color: "#fcd34d" }}>
              미지정 (적용 전 대상 선택)
            </span>
          ) : (
            item.targetNames.map((tName, idx) => (
              <span
                key={tName}
                className="mbh-hud-chip selected"
                style={{ padding: "1px 7px", fontSize: "11px" }}
                onClick={() => toggleCardTarget(tName)}
                title="클릭하여 대상 제외"
              >
                {idx === 0 ? "주:" : `부${idx}:`}
                {tName} ×
              </span>
            ))
          )}
        </div>

        <button
          type="button"
          className="mbh-hud-btn mbh-hud-btn-sm"
          onClick={() => setShowTargetPicker((v) => !v)}
        >
          {showTargetPicker ? "닫기" : "대상 변경"}
        </button>
      </div>

      {showTargetPicker && (
        <div
          className="mbh-hud-row"
          style={{
            gap: "4px",
            background: "#10141e",
            padding: "6px",
            borderRadius: "6px"
          }}
        >
          {activeUnits.length === 0 ? (
            <span className="mbh-hud-muted">활성 캐릭터가 없습니다.</span>
          ) : (
            activeUnits.map((u) => {
              const selected = item.targetNames.includes(u.name)
              return (
                <button
                  key={u._id}
                  type="button"
                  className={`mbh-hud-chip ${selected ? "selected" : ""}`}
                  style={{ padding: "2px 7px", fontSize: "11px" }}
                  onClick={() => toggleCardTarget(u.name)}
                >
                  {u.name}
                </button>
              )
            })
          )}
        </div>
      )}

      {/* 2. 반격/제압 저지 카운터 & 실시간 데미지 변화 */}
      <div
        style={{
          background: "#10141f",
          border: "1px solid rgba(255,255,255,0.08)",
          borderRadius: "7px",
          padding: "7px 9px",
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: "8px"
        }}
      >
        <div style={{ display: "flex", flexDirection: "column", gap: "2px" }}>
          <span style={{ fontSize: "11px", color: "#94a3b8" }}>
            초기 {calc.initialTotalDamage} ·{" "}
            <strong style={{ color: "#cbd5e1" }}>
              기당 차감 -{calc.reductionPerUnit}
            </strong>
          </span>
          <span
            style={{
              fontSize: "14px",
              fontWeight: 800,
              color: calc.finalDamage === 0 ? "#94a3b8" : "#f87171"
            }}
          >
            최종 피해: {calc.finalDamage}
            {combinedType ? ` (${combinedType})` : ""}
            {parsedHits > 1 ? ` x${parsedHits}` : ""}
          </span>
        </div>

        <div className="mbh-hud-row" style={{ gap: "4px" }}>
          <button
            type="button"
            className="mbh-hud-btn mbh-hud-btn-sm"
            disabled={busy || clampedBlocked <= 0}
            title="저지 기수 1 감소 (피해 복구)"
            onClick={() =>
              void onRunOp(async () => {
                await persistNumbersIfDirty()
                await adjustQueuedAttackBlocked(item.id, -1)
              })
            }
          >
            -
          </button>

          <span
            style={{
              fontSize: "11.5px",
              fontWeight: 700,
              color: clampedBlocked > 0 ? "#fcd34d" : "#e2e8f0",
              minWidth: "88px",
              textAlign: "center"
            }}
          >
            저지 {clampedBlocked}기 ({calc.remainingUnits}/{parsedUnits}기)
          </span>

          <button
            type="button"
            className="mbh-hud-btn mbh-hud-btn-sm mbh-hud-btn-warn"
            disabled={busy || calc.remainingUnits <= 0}
            title="1기 저지 (기당 차감폭만큼 피해 감소)"
            onClick={() =>
              void onRunOp(async () => {
                await persistNumbersIfDirty()
                await adjustQueuedAttackBlocked(item.id, 1)
              })
            }
          >
            +1기 저지
          </button>
        </div>
      </div>

      {/* 3. S · 성공 유닛 수(S.#) · 증가량 미세조정 */}
      <div className="mbh-hud-row" style={{ justifyContent: "space-between" }}>
        <div className="mbh-hud-row" style={{ gap: "4px" }}>
          <span className="mbh-hud-muted">S</span>
          <input
            className="mbh-hud-input"
            type="number"
            style={{ width: "52px", padding: "3px 5px" }}
            value={sStr}
            onChange={(e) => setSStr(e.target.value)}
            onBlur={() => {
              if (numbersDirty) {
                void onRunOp(persistNumbersIfDirty)
              }
            }}
          />

          <span className="mbh-hud-muted">S.#</span>
          <input
            className="mbh-hud-input"
            type="number"
            min={0}
            style={{ width: "46px", padding: "3px 5px" }}
            value={unitsStr}
            onChange={(e) => setUnitsStr(e.target.value)}
            onBlur={() => {
              if (numbersDirty) {
                void onRunOp(persistNumbersIfDirty)
              }
            }}
          />

          <span className="mbh-hud-muted">증가량</span>
          <input
            className="mbh-hud-input"
            type="number"
            style={{ width: "48px", padding: "3px 5px" }}
            value={modStr}
            onChange={(e) => setModStr(e.target.value)}
            onBlur={() => {
              if (numbersDirty) {
                void onRunOp(persistNumbersIfDirty)
              }
            }}
          />

          <span className="mbh-hud-muted">타수</span>
          <input
            className="mbh-hud-input"
            type="number"
            min={1}
            style={{ width: "42px", padding: "3px 5px" }}
            value={hitsStr}
            onChange={(e) => setHitsStr(e.target.value)}
            onBlur={() => {
              if (numbersDirty) {
                void onRunOp(persistNumbersIfDirty)
              }
            }}
          />
        </div>
      </div>

      {/* 피해 속성 다중 토글 & 확정 집행 버튼 */}
      <div
        className="mbh-hud-row"
        style={{ justifyContent: "space-between", gap: "6px" }}
      >
        <div className="mbh-hud-row" style={{ gap: "3px" }}>
          {DAMAGE_TYPE_BUTTONS.map((tag) => {
            const on = item.damageTags.includes(tag)
            return (
              <button
                key={tag}
                type="button"
                className={`mbh-hud-chip ${on ? "selected" : ""}`}
                style={{ padding: "2px 6px", fontSize: "10.5px" }}
                onClick={() => toggleCardDamageTag(tag)}
              >
                {tag}
              </button>
            )
          })}
        </div>

        <button
          type="button"
          className={`mbh-hud-btn ${calc.finalDamage === 0 ? "" : "mbh-hud-btn-danger"}`}
          disabled={
            busy || (calc.finalDamage > 0 && item.targetNames.length === 0)
          }
          onClick={() =>
            void onRunOp(async () => {
              await persistNumbersIfDirty()
              const res = await executeQueuedAttack(item.id)
              if (res.finalDamage === 0) {
                showToast("🛡️ 모든 기수가 저지되어 0 피해로 종결했습니다.")
              }
            })
          }
        >
          {calc.finalDamage === 0
            ? "🛡️ 저지 완료 (0)"
            : `💥 확정 적용 (${calc.finalDamage})`}
        </button>
      </div>
    </div>
  )
}

interface QueuedEffectCardProps {
  item: QueuedEffectItem
  busy: boolean
  onRunOp: (fn: () => Promise<void>) => Promise<void>
}

function QueuedEffectCard({ item, busy, onRunOp }: QueuedEffectCardProps) {
  return (
    <div
      className="mbh-hud-card"
      style={{
        background: "#161b27",
        borderColor: "rgba(96,165,250,0.32)",
        gap: "6px"
      }}
    >
      <div className="mbh-hud-row" style={{ justifyContent: "space-between" }}>
        <div className="mbh-hud-row" style={{ gap: "5px" }}>
          <span
            className="mbh-hud-badge"
            style={{
              background: "rgba(59,130,246,0.2)",
              color: "#93c5fd",
              border: "1px solid rgba(59,130,246,0.4)"
            }}
          >
            📌 효과/리마인드
          </span>
          {item.actorName && (
            <span style={{ fontWeight: 700, color: "#f8fafc" }}>
              {item.actorName}
            </span>
          )}
          {item.targetNames.length > 0 && (
            <span className="mbh-hud-muted">
              → {item.targetNames.join(", ")}
            </span>
          )}
        </div>

        <button
          type="button"
          className="mbh-hud-btn mbh-hud-btn-sm mbh-hud-btn-danger"
          disabled={busy}
          onClick={() =>
            void onRunOp(async () => {
              await removeQueueItem(item.id)
            })
          }
        >
          ✕
        </button>
      </div>

      <div
        style={{
          background: "#10141f",
          borderRadius: "6px",
          padding: "7px 9px",
          color: "#e2e8f0",
          whiteSpace: "pre-line",
          fontSize: "12px"
        }}
      >
        {item.text}
      </div>

      <div
        className="mbh-hud-row"
        style={{ justifyContent: "flex-end", gap: "5px" }}
      >
        <button
          type="button"
          className="mbh-hud-btn mbh-hud-btn-sm"
          disabled={busy}
          onClick={() =>
            void onRunOp(async () => {
              await resolveQueuedEffect(item.id, true)
              showToast("📢 대기 효과를 채팅에 공지하고 완료했습니다.")
            })
          }
        >
          📢 채팅 공지 후 완료
        </button>

        <button
          type="button"
          className="mbh-hud-btn mbh-hud-btn-sm mbh-hud-btn-active"
          disabled={busy}
          onClick={() =>
            void onRunOp(async () => {
              await resolveQueuedEffect(item.id, false)
              showToast("✅ 대기 효과를 완료 처리했습니다.")
            })
          }
        >
          ✓ 완료
        </button>
      </div>
    </div>
  )
}

export function QueueTab({
  roomState,
  allCharacters,
  onRefresh
}: QueueTabProps) {
  const combat = roomState.combat
  const [busy, setBusy] = useState(false)
  const [addFormMode, setAddFormMode] = useState<"none" | "attack" | "effect">(
    "none"
  )

  // 빠른 적재 폼 상태
  const [newAttacker, setNewAttacker] = useState("")
  const [newTargets, setNewTargets] = useState<string[]>([])
  const [newBaseS, setNewBaseS] = useState("10")
  const [newUnits, setNewUnits] = useState("1")
  const [newMod, setNewMod] = useState("0")
  const [newTags, setNewTags] = useState<string[]>([])
  const [newLabel, setNewLabel] = useState("")
  const [newEffectText, setNewEffectText] = useState("")

  const activeUnits = useMemo(
    () =>
      getActiveCombatCharacters(
        allCharacters,
        roomState.scoreboard.characterId,
        true
      ),
    [allCharacters, roomState.scoreboard.characterId]
  )

  const runQueueOp = async (fn: () => Promise<void>) => {
    if (busy) return
    setBusy(true)
    try {
      await fn()
      await onRefresh()
    } catch (err: any) {
      showToast(`❌ ${err?.message || "대기열 처리 중 오류가 발생했습니다."}`)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
      {/* 상단 설정 및 빠른 추가 바 */}
      <div className="mbh-hud-card">
        <div className="mbh-hud-section-title">
          <span>🎯 공격 · 효과 대기열 ({combat.queue.length})</span>
          <div className="mbh-hud-row" style={{ gap: "4px" }}>
            <button
              type="button"
              className={`mbh-hud-btn mbh-hud-btn-sm ${addFormMode === "attack" ? "mbh-hud-btn-primary" : ""}`}
              onClick={() =>
                setAddFormMode((m) => (m === "attack" ? "none" : "attack"))
              }
            >
              + 공격 적재
            </button>
            <button
              type="button"
              className={`mbh-hud-btn mbh-hud-btn-sm ${addFormMode === "effect" ? "mbh-hud-btn-primary" : ""}`}
              onClick={() =>
                setAddFormMode((m) => (m === "effect" ? "none" : "effect"))
              }
            >
              + 효과 적재
            </button>
            {combat.queue.length > 0 && (
              <button
                type="button"
                className="mbh-hud-btn mbh-hud-btn-sm mbh-hud-btn-danger"
                disabled={busy}
                onClick={() =>
                  void runQueueOp(async () => {
                    await clearCombatQueue()
                    showToast("🗑️ 대기열을 모두 비웠습니다.")
                  })
                }
              >
                비우기
              </button>
            )}
          </div>
        </div>

        <div
          className="mbh-hud-row"
          style={{ justifyContent: "space-between", fontSize: "11.5px" }}
        >
          <label
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: "5px",
              cursor: "pointer"
            }}
          >
            <input
              type="checkbox"
              checked={combat.interceptDmgToQueue}
              disabled={busy}
              onChange={(e) =>
                void runQueueOp(async () => {
                  await setInterceptDmgToQueue(e.target.checked)
                  showToast(
                    e.target.checked
                      ? "📥 이제 /dmg 실행 시 즉시 적용 대신 대기열에 적재됩니다."
                      : "💥 이제 /dmg 실행 시 즉시 피해가 적용됩니다. (/dmg -q 는 계속 적재 가능)"
                  )
                })
              }
            />
            <span style={{ color: "#e2e8f0" }}>
              채팅 <code>/dmg</code> 사용 시 즉시 적용 대신 대기열에 적재
            </span>
          </label>
        </div>

        {addFormMode === "attack" && (
          <div
            style={{
              background: "#121622",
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
                placeholder="공격자 이름 (선택)"
                style={{ flex: 1 }}
                value={newAttacker}
                onChange={(e) => setNewAttacker(e.target.value)}
              />
              <input
                className="mbh-hud-input"
                placeholder="기술명 (선택)"
                style={{ flex: 1 }}
                value={newLabel}
                onChange={(e) => setNewLabel(e.target.value)}
              />
            </div>

            <div className="mbh-hud-row">
              <span className="mbh-hud-muted">S</span>
              <input
                className="mbh-hud-input"
                type="number"
                style={{ width: "56px" }}
                value={newBaseS}
                onChange={(e) => setNewBaseS(e.target.value)}
              />
              <span className="mbh-hud-muted">S.#</span>
              <input
                className="mbh-hud-input"
                type="number"
                min={1}
                style={{ width: "48px" }}
                value={newUnits}
                onChange={(e) => setNewUnits(e.target.value)}
              />
              <span className="mbh-hud-muted">증가량</span>
              <input
                className="mbh-hud-input"
                type="number"
                style={{ width: "50px" }}
                value={newMod}
                onChange={(e) => setNewMod(e.target.value)}
              />
              <button
                type="button"
                className="mbh-hud-btn mbh-hud-btn-sm"
                onClick={() => {
                  const last = getLastDiceResult()
                  if (!last || last.S === null) {
                    showToast("❗ 저장된 최근 주사위 S 값이 없습니다.")
                    return
                  }
                  setNewBaseS(String(last.S))
                  setNewUnits(
                    String(
                      typeof last.unitCount === "number"
                        ? Math.max(1, last.unitCount)
                        : 1
                    )
                  )
                }}
              >
                🎲 S 대입
              </button>
            </div>

            {activeUnits.length > 0 && (
              <div className="mbh-hud-row" style={{ gap: "4px" }}>
                <span className="mbh-hud-muted">대상:</span>
                {activeUnits.map((u) => {
                  const sel = newTargets.includes(u.name)
                  return (
                    <button
                      key={u._id}
                      type="button"
                      className={`mbh-hud-chip ${sel ? "selected" : ""}`}
                      style={{ padding: "2px 7px", fontSize: "11px" }}
                      onClick={() =>
                        setNewTargets((prev) =>
                          prev.includes(u.name)
                            ? prev.filter((x) => x !== u.name)
                            : [...prev, u.name]
                        )
                      }
                    >
                      {u.name}
                    </button>
                  )
                })}
              </div>
            )}

            <div
              className="mbh-hud-row"
              style={{ justifyContent: "space-between" }}
            >
              <div className="mbh-hud-row" style={{ gap: "3px" }}>
                {DAMAGE_TYPE_BUTTONS.map((t) => (
                  <button
                    key={t}
                    type="button"
                    className={`mbh-hud-chip ${newTags.includes(t) ? "selected" : ""}`}
                    style={{ padding: "2px 6px", fontSize: "10.5px" }}
                    onClick={() =>
                      setNewTags((prev) =>
                        prev.includes(t)
                          ? prev.filter((x) => x !== t)
                          : [...prev, t]
                      )
                    }
                  >
                    {t}
                  </button>
                ))}
              </div>

              <button
                type="button"
                className="mbh-hud-btn mbh-hud-btn-primary"
                disabled={busy}
                onClick={() =>
                  void runQueueOp(async () => {
                    await enqueueAttack({
                      attackerName: newAttacker.trim() || undefined,
                      targetNames: newTargets,
                      baseS: Number(newBaseS) || 0,
                      initialUnits: Math.max(1, Math.floor(Number(newUnits) || 1)),
                      perUnitModifier: Number(newMod) || 0,
                      blockedUnits: 0,
                      damageTags: newTags,
                      hits: 1,
                      label: newLabel.trim() || undefined
                    })
                    setNewLabel("")
                    setAddFormMode("none")
                    showToast("📥 공격 항목을 대기열에 추가했습니다.")
                  })
                }
              >
                적재
              </button>
            </div>
          </div>
        )}

        {addFormMode === "effect" && (
          <div
            style={{
              background: "#121622",
              border: "1px solid rgba(96,165,250,0.35)",
              borderRadius: "7px",
              padding: "8px",
              display: "flex",
              flexDirection: "column",
              gap: "6px"
            }}
          >
            <textarea
              className="mbh-hud-textarea"
              placeholder="리마인드할 특수 액션 또는 지연 효과 텍스트 입력..."
              value={newEffectText}
              onChange={(e) => setNewEffectText(e.target.value)}
            />
            <div className="mbh-hud-row" style={{ justifyContent: "flex-end" }}>
              <button
                type="button"
                className="mbh-hud-btn mbh-hud-btn-primary"
                disabled={busy || !newEffectText.trim()}
                onClick={() =>
                  void runQueueOp(async () => {
                    await enqueueEffect({
                      targetNames: newTargets,
                      text: newEffectText.trim()
                    })
                    setNewEffectText("")
                    setAddFormMode("none")
                    showToast("📥 리마인드 효과를 대기열에 추가했습니다.")
                  })
                }
              >
                효과 적재
              </button>
            </div>
          </div>
        )}
      </div>

      {/* 대기열 카드 목록 */}
      {combat.queue.length === 0 ? (
        <div className="mbh-hud-card">
          <div className="mbh-hud-muted">
            현재 대기 중인 공격이나 효과가 없습니다.
            <br />
            [전투] 탭의 [📥 대기열 적재], 채팅의 <code>/dmg -q ...</code> (또는 상단 체크 시 <code>/dmg ...</code>), <code>/q 효과내용</code>으로 적재할 수 있습니다.
          </div>
        </div>
      ) : (
        combat.queue.map((qItem) =>
          qItem.kind === "attack" ? (
            <QueuedAttackCard
              key={qItem.id}
              item={qItem}
              activeUnits={activeUnits}
              busy={busy}
              onRunOp={runQueueOp}
            />
          ) : (
            <QueuedEffectCard
              key={qItem.id}
              item={qItem}
              busy={busy}
              onRunOp={runQueueOp}
            />
          )
        )
      )}
    </div>
  )
}
