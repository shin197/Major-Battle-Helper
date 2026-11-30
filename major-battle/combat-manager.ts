import { ccf } from "~core/isolated/ccfolia-api"
import { handleDmgCommand } from "~major-battle/battle-init"
import { getLastDiceResult } from "~major-battle/dice-result"
import {
  loadMajorRoomState,
  mutateMajorRoomState,
  type BattleModeType,
  type CombatQueueItem,
  type CombatState,
  type CombatUnitState,
  type MajorRoomState,
  type QueuedAttackItem,
  type QueuedEffectItem,
  type UnitFaction
} from "~major-battle/room-state"
import { resolveScoreboardCharacter } from "~major-battle/scoreboard"
import {
  beginCommandRecord,
  commitCommandRecord,
  recordSystemMessage
} from "~utils/command-history"
import type { CcfoliaCharacter } from "~utils/types"

export const DAMAGE_TYPE_BUTTONS = [
  "관통",
  "방사",
  "고정",
  "폭발",
  "절반",
  "엄폐"
] as const

export const CANONICAL_DAMAGE_ORDER = [
  "절반",
  "고정",
  "관통",
  "엄폐",
  "방사",
  "폭발"
] as const

export function combineDamageTags(tags: readonly string[]): string {
  if (!tags || tags.length === 0) return ""
  return CANONICAL_DAMAGE_ORDER.filter((t) => tags.includes(t)).join("")
}

export function extractDamageTagsFromText(raw: string): string[] {
  if (!raw) return []
  return DAMAGE_TYPE_BUTTONS.filter((tag) => raw.includes(tag))
}

export interface QueuedDamageCalcResult {
  initialTotalDamage: number
  reductionPerUnit: number
  remainingUnits: number
  finalDamage: number
}

/**
 * 공격 대기열의 피해량 및 기당 차감폭을 계산합니다.
 * - 초기 총 피해 = max(0, floor(S + 증가량 * {S.#}))
 * - 기당 차감폭 = floor(초기 총 피해 / {S.#})
 * - 남은 기수가 0이 되면 최종 피해는 0이 됩니다.
 *   예: S=10, S.#=3, 증가량=+1 → 초기 13, 차감폭 4 → 저지 시 13 → 9 → 5 → 0
 */
export function computeQueuedAttackDamage(params: {
  baseS: number
  initialUnits: number
  perUnitModifier: number
  blockedUnits: number
}): QueuedDamageCalcResult {
  const rawUnits = Math.floor(Number(params.initialUnits) || 0)
  if (rawUnits <= 0) {
    return {
      initialTotalDamage: 0,
      reductionPerUnit: 0,
      remainingUnits: 0,
      finalDamage: 0
    }
  }

  const units = rawUnits
  const blocked = Math.max(
    0,
    Math.min(units, Math.floor(Number(params.blockedUnits) || 0))
  )
  const remainingUnits = units - blocked
  const baseS = Number(params.baseS) || 0
  const mod = Number(params.perUnitModifier) || 0

  const initialTotalDamage = Math.max(0, Math.floor(baseS + mod * units))
  const reductionPerUnit = Math.floor(initialTotalDamage / units)
  const finalDamage =
    remainingUnits <= 0
      ? 0
      : Math.max(0, initialTotalDamage - reductionPerUnit * blocked)

  return {
    initialTotalDamage,
    reductionPerUnit,
    remainingUnits,
    finalDamage
  }
}

export function getUnitPriority(char: CcfoliaCharacter): number {
  const initVal = Number(char.initiative)
  if (Number.isFinite(initVal) && initVal !== 0) return initVal

  const param = char.params?.find((p) => p.label === "우선도")
  if (param) {
    const parsed = parseFloat(param.value)
    if (Number.isFinite(parsed)) return parsed
  }
  return Number.isFinite(initVal) ? initVal : 0
}

export function getUnitTier(char: CcfoliaCharacter): number {
  const param = char.params?.find((p) => p.label === "티어")
  if (param) {
    const parsed = parseInt(param.value, 10)
    if (Number.isFinite(parsed) && parsed > 0) return parsed
  }
  return 1
}

export function getDefaultMainActions(char: CcfoliaCharacter): number {
  return getUnitTier(char) >= 4 ? 2 : 1
}

export function getEffectiveUnitState(
  combat: CombatState,
  char: CcfoliaCharacter
): CombatUnitState {
  const saved = combat.unitStates[char._id]
  if (saved) return saved
  return {
    faction: "player",
    mainActions: getDefaultMainActions(char),
    subActions: 1,
    reactions: 0,
    turnDone: false
  }
}

export function getActiveCombatCharacters(
  allCharacters: CcfoliaCharacter[],
  scoreboardCharacterId: string | null,
  excludeScoreboard = true
): CcfoliaCharacter[] {
  return allCharacters.filter((c) => {
    if (c.hideStatus || !c.active) return false
    if (
      excludeScoreboard &&
      scoreboardCharacterId &&
      c._id === scoreboardCharacterId
    ) {
      return false
    }
    return true
  })
}

export interface TurnSequenceSummary {
  /** 현재 진행 페이즈(진영전이면 현재 진영, 난전이면 전체)의 우선도 정렬 유닛 목록 */
  phaseOrderedUnits: CcfoliaCharacter[]
  /** 현재 턴을 진행 중인 유닛 */
  currentUnit: CcfoliaCharacter | null
  /** 다음 차례 유닛 (동일 페이즈 내 미행동 유닛이 있을 경우) */
  nextUnit: CcfoliaCharacter | null
  /** 화면 표시용 다음 차례 안내 문구 */
  nextTurnLabel: string
}

export function sortUnitsForBattleMode(
  units: CcfoliaCharacter[],
  battleMode: BattleModeType
): CcfoliaCharacter[] {
  return [...units].sort((a, b) => {
    const pa = getUnitPriority(a)
    const pb = getUnitPriority(b)
    if (pa !== pb) {
      // 진영전: 낮은 우선도 순 / 난전: 높은 우선도 순
      return battleMode === "faction" ? pa - pb : pb - pa
    }
    return a.name.localeCompare(b.name, "ko")
  })
}

export function computeTurnSequence(
  combat: CombatState,
  activeUnits: CcfoliaCharacter[]
): TurnSequenceSummary {
  const phaseUnitsRaw =
    combat.battleMode === "faction"
      ? activeUnits.filter(
        (u) => getEffectiveUnitState(combat, u).faction === combat.currentFaction
      )
      : activeUnits

  const phaseOrderedUnits = sortUnitsForBattleMode(
    phaseUnitsRaw,
    combat.battleMode
  )

  const currentUnit =
    activeUnits.find((u) => u._id === combat.currentUnitId) || null

  const curIdx = currentUnit
    ? phaseOrderedUnits.findIndex((u) => u._id === currentUnit._id)
    : -1

  let nextUnit: CcfoliaCharacter | null = null
  if (phaseOrderedUnits.length > 0) {
    if (curIdx >= 0) {
      for (let i = curIdx + 1; i < phaseOrderedUnits.length; i++) {
        const cand = phaseOrderedUnits[i]
        if (!getEffectiveUnitState(combat, cand).turnDone) {
          nextUnit = cand
          break
        }
      }
      if (!nextUnit) {
        for (let i = 0; i < curIdx; i++) {
          const cand = phaseOrderedUnits[i]
          if (!getEffectiveUnitState(combat, cand).turnDone) {
            nextUnit = cand
            break
          }
        }
      }
    } else {
      nextUnit =
        phaseOrderedUnits.find(
          (u) => !getEffectiveUnitState(combat, u).turnDone
        ) || null
    }
  }

  let nextTurnLabel = "대기 유닛 없음"
  if (nextUnit) {
    nextTurnLabel = `${nextUnit.name} (우선도 ${getUnitPriority(nextUnit)})`
  } else if (activeUnits.length > 0) {
    if (combat.battleMode === "faction") {
      const otherFaction: UnitFaction =
        combat.currentFaction === "player" ? "enemy" : "player"
      const otherLabel = otherFaction === "player" ? "아군" : "적"
      const isFirstHalf = combat.currentFaction === combat.firstFaction
      const otherUnits = sortUnitsForBattleMode(
        activeUnits.filter(
          (u) => getEffectiveUnitState(combat, u).faction === otherFaction
        ),
        "faction"
      )

      if (isFirstHalf && otherUnits.length > 0) {
        nextTurnLabel = `${otherLabel} 진영 전환 → ${otherUnits[0].name}`
      } else {
        const firstUnits = sortUnitsForBattleMode(
          activeUnits.filter(
            (u) =>
              getEffectiveUnitState(combat, u).faction === combat.firstFaction
          ),
          "faction"
        )
        const starter = firstUnits[0] || activeUnits[0]
        nextTurnLabel = `${combat.round + 1}라운드 개시${starter ? ` → ${starter.name}` : ""}`
      }
    } else {
      const brawlStarter = sortUnitsForBattleMode(activeUnits, "brawl")[0]
      nextTurnLabel = `${combat.round + 1}라운드 개시${brawlStarter ? ` → ${brawlStarter.name}` : ""}`
    }
  }

  return {
    phaseOrderedUnits,
    currentUnit,
    nextUnit,
    nextTurnLabel
  }
}

async function syncScoreboardRoundIfBound(state: MajorRoomState): Promise<void> {
  const sb = state.scoreboard
  if (!sb.characterId) return
  const hasRoundVar = sb.variables.some((v) => v.label === "라운드")
  if (!hasRoundVar) return

  const activeMode = sb.modes.find((m) => m.name === sb.activeMode)
  if (!activeMode?.vars["라운드"]?.visible) return

  const sbChar = await resolveScoreboardCharacter(sb.characterId)
  if (!sbChar) return
  await ccf.patchCharacter(sbChar.name, {
    status: { 라운드: state.combat.round }
  })
}

function updateDraftRound(draft: MajorRoomState, nextRound: number): void {
  const r = Math.max(1, Math.floor(nextRound))
  draft.combat.round = r
  if (draft.scoreboard.variables.some((v) => v.label === "라운드")) {
    const prevMax = draft.scoreboard.savedValues["라운드"]?.max ?? 0
    draft.scoreboard.savedValues["라운드"] = { value: r, max: prevMax }
  }
}

function refillUnitActionsForRound(
  draft: MajorRoomState,
  units: CcfoliaCharacter[]
): void {
  for (const u of units) {
    const prev = getEffectiveUnitState(draft.combat, u)
    draft.combat.unitStates[u._id] = {
      ...prev,
      mainActions: getDefaultMainActions(u),
      subActions: 1,
      turnDone: false
    }
  }
}

export async function startCombatTracker(): Promise<MajorRoomState> {
  const allChars = await ccf.characters.getCharacters("all")
  let roundChanged = false

  const updated = await mutateMajorRoomState((draft) => {
    const activeUnits = getActiveCombatCharacters(
      allChars,
      draft.scoreboard.characterId,
      true
    )
    updateDraftRound(draft, 1)
    roundChanged = true
    draft.combat.currentFaction = draft.combat.firstFaction

    for (const u of activeUnits) {
      const prev = getEffectiveUnitState(draft.combat, u)
      draft.combat.unitStates[u._id] = {
        faction: prev.faction,
        mainActions: getDefaultMainActions(u),
        subActions: 1,
        reactions: 0,
        turnDone: false
      }
    }

    const seq = computeTurnSequence(draft.combat, activeUnits)
    draft.combat.currentUnitId =
      seq.phaseOrderedUnits[0]?._id || activeUnits[0]?._id || null
  })

  if (roundChanged) {
    await syncScoreboardRoundIfBound(updated)
  }
  return updated
}

export async function advanceCombatTurn(): Promise<MajorRoomState> {
  const allChars = await ccf.characters.getCharacters("all")
  let roundSynced = false

  const updated = await mutateMajorRoomState((draft) => {
    const activeUnits = getActiveCombatCharacters(
      allChars,
      draft.scoreboard.characterId,
      true
    )
    if (activeUnits.length === 0) {
      draft.combat.currentUnitId = null
      return
    }

    // 모든 활성 유닛 상태 보장
    for (const u of activeUnits) {
      if (!draft.combat.unitStates[u._id]) {
        draft.combat.unitStates[u._id] = getEffectiveUnitState(draft.combat, u)
      }
    }

    // 현재 유닛을 행동 완료로 표시
    if (draft.combat.currentUnitId && draft.combat.unitStates[draft.combat.currentUnitId]) {
      draft.combat.unitStates[draft.combat.currentUnitId].turnDone = true
    }

    const seq = computeTurnSequence(draft.combat, activeUnits)
    if (seq.nextUnit) {
      draft.combat.currentUnitId = seq.nextUnit._id
      return
    }

    // 현재 페이즈의 모든 유닛이 턴을 마친 경우
    if (draft.combat.battleMode === "faction") {
      const otherFaction: UnitFaction =
        draft.combat.currentFaction === "player" ? "enemy" : "player"
      const isFirstHalf =
        draft.combat.currentFaction === draft.combat.firstFaction
      const otherFactionUnits = sortUnitsForBattleMode(
        activeUnits.filter(
          (u) => draft.combat.unitStates[u._id]?.faction === otherFaction
        ),
        "faction"
      )

      if (isFirstHalf && otherFactionUnits.length > 0) {
        draft.combat.currentFaction = otherFaction
        for (const u of otherFactionUnits) {
          draft.combat.unitStates[u._id].turnDone = false
        }
        draft.combat.currentUnitId = otherFactionUnits[0]._id
        return
      }

      // 다음 라운드로 전환
      updateDraftRound(draft, draft.combat.round + 1)
      roundSynced = true
      draft.combat.currentFaction = draft.combat.firstFaction
      refillUnitActionsForRound(draft, activeUnits)

      const nextFirstUnits = sortUnitsForBattleMode(
        activeUnits.filter(
          (u) =>
            draft.combat.unitStates[u._id]?.faction ===
            draft.combat.firstFaction
        ),
        "faction"
      )
      draft.combat.currentUnitId =
        nextFirstUnits[0]?._id || activeUnits[0]?._id || null
    } else {
      // 난전: 바로 다음 라운드
      updateDraftRound(draft, draft.combat.round + 1)
      roundSynced = true
      refillUnitActionsForRound(draft, activeUnits)
      const ordered = sortUnitsForBattleMode(activeUnits, "brawl")
      draft.combat.currentUnitId = ordered[0]?._id || null
    }
  })

  if (roundSynced) {
    await syncScoreboardRoundIfBound(updated)
  }
  return updated
}

export async function setCombatRound(nextRound: number): Promise<MajorRoomState> {
  const updated = await mutateMajorRoomState((draft) => {
    updateDraftRound(draft, nextRound)
  })
  await syncScoreboardRoundIfBound(updated)
  return updated
}

export async function setCombatBattleMode(
  battleMode: BattleModeType
): Promise<MajorRoomState> {
  const allChars = await ccf.characters.getCharacters("all")
  return mutateMajorRoomState((draft) => {
    draft.combat.battleMode = battleMode
    const activeUnits = getActiveCombatCharacters(
      allChars,
      draft.scoreboard.characterId,
      true
    )
    const seq = computeTurnSequence(draft.combat, activeUnits)
    if (
      !draft.combat.currentUnitId ||
      !seq.phaseOrderedUnits.some((u) => u._id === draft.combat.currentUnitId)
    ) {
      draft.combat.currentUnitId = seq.phaseOrderedUnits[0]?._id || null
    }
  })
}

export async function setCombatFactions(options: {
  firstFaction?: UnitFaction
  currentFaction?: UnitFaction
}): Promise<MajorRoomState> {
  const allChars = await ccf.characters.getCharacters("all")
  return mutateMajorRoomState((draft) => {
    if (options.firstFaction) {
      draft.combat.firstFaction = options.firstFaction
    }
    if (options.currentFaction) {
      draft.combat.currentFaction = options.currentFaction
      const activeUnits = getActiveCombatCharacters(
        allChars,
        draft.scoreboard.characterId,
        true
      )
      const seq = computeTurnSequence(draft.combat, activeUnits)
      draft.combat.currentUnitId =
        seq.nextUnit?._id || seq.phaseOrderedUnits[0]?._id || null
    }
  })
}

export async function setCurrentTurnUnit(
  charId: string | null
): Promise<MajorRoomState> {
  const allChars = await ccf.characters.getCharacters("all")
  return mutateMajorRoomState((draft) => {
    draft.combat.currentUnitId = charId
    if (charId) {
      const char = allChars.find((c) => c._id === charId)
      if (char) {
        const st = getEffectiveUnitState(draft.combat, char)
        draft.combat.unitStates[charId] = { ...st, turnDone: false }
        if (draft.combat.battleMode === "faction") {
          draft.combat.currentFaction = st.faction
        }
      }
    }
  })
}

export async function setUnitFaction(
  charId: string,
  faction: UnitFaction
): Promise<MajorRoomState> {
  const allChars = await ccf.characters.getCharacters("all")
  return mutateMajorRoomState((draft) => {
    const char = allChars.find((c) => c._id === charId)
    const prev = char
      ? getEffectiveUnitState(draft.combat, char)
      : draft.combat.unitStates[charId] || {
        faction: "player",
        mainActions: 1,
        subActions: 1,
        reactions: 0,
        turnDone: false
      }
    draft.combat.unitStates[charId] = { ...prev, faction }
  })
}

export async function toggleUnitTurnDone(
  charId: string,
  done?: boolean
): Promise<MajorRoomState> {
  const allChars = await ccf.characters.getCharacters("all")
  return mutateMajorRoomState((draft) => {
    const char = allChars.find((c) => c._id === charId)
    const prev = char
      ? getEffectiveUnitState(draft.combat, char)
      : draft.combat.unitStates[charId] || {
        faction: "player",
        mainActions: 1,
        subActions: 1,
        reactions: 0,
        turnDone: false
      }
    draft.combat.unitStates[charId] = {
      ...prev,
      turnDone: typeof done === "boolean" ? done : !prev.turnDone
    }
  })
}

export async function adjustUnitActionRight(
  charId: string,
  field: "mainActions" | "subActions" | "reactions",
  delta: number
): Promise<MajorRoomState> {
  const allChars = await ccf.characters.getCharacters("all")
  return mutateMajorRoomState((draft) => {
    const char = allChars.find((c) => c._id === charId)
    const prev = char
      ? getEffectiveUnitState(draft.combat, char)
      : draft.combat.unitStates[charId] || {
        faction: "player",
        mainActions: 1,
        subActions: 1,
        reactions: 0,
        turnDone: false
      }
    draft.combat.unitStates[charId] = {
      ...prev,
      [field]: Math.max(0, prev[field] + delta)
    }
  })
}

// ══════════════════════════════════════════════════════════════
// 공격 · 리마인드 효과 대기열 관리
// ══════════════════════════════════════════════════════════════

function genQueueId(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`
}

export async function setInterceptDmgToQueue(
  enabled: boolean
): Promise<MajorRoomState> {
  return mutateMajorRoomState((draft) => {
    draft.combat.interceptDmgToQueue = enabled
  })
}

export async function enqueueAttack(
  input: Omit<QueuedAttackItem, "id" | "kind" | "createdAt">
): Promise<MajorRoomState> {
  const units = Math.max(0, Math.floor(Number(input.initialUnits) ?? 1))
  const item: QueuedAttackItem = {
    id: genQueueId("atk"),
    kind: "attack",
    createdAt: Date.now(),
    attackerName: input.attackerName?.trim() || undefined,
    targetNames: (input.targetNames || []).map((t) => t.trim()).filter(Boolean),
    baseS: Number(input.baseS) || 0,
    initialUnits: units,
    perUnitModifier: Number(input.perUnitModifier) || 0,
    blockedUnits: Math.max(0, Math.min(Math.max(1, units), Math.floor(Number(input.blockedUnits) || 0))),
    damageTags: [...(input.damageTags || [])],
    hits: Math.max(1, Math.floor(Number(input.hits) || 1)),
    label: input.label?.trim() || undefined
  }

  return mutateMajorRoomState((draft) => {
    draft.combat.queue.push(item)
  })
}

export async function enqueueEffect(
  input: Omit<QueuedEffectItem, "id" | "kind" | "createdAt">
): Promise<MajorRoomState> {
  const text = input.text.trim()
  if (!text) throw new Error("적재할 효과 텍스트를 입력하세요.")

  const item: QueuedEffectItem = {
    id: genQueueId("eff"),
    kind: "effect",
    createdAt: Date.now(),
    actorName: input.actorName?.trim() || undefined,
    targetNames: (input.targetNames || []).map((t) => t.trim()).filter(Boolean),
    text
  }

  return mutateMajorRoomState((draft) => {
    draft.combat.queue.push(item)
  })
}

export async function updateQueueItem(
  id: string,
  updater: (item: CombatQueueItem) => CombatQueueItem
): Promise<MajorRoomState> {
  return mutateMajorRoomState((draft) => {
    const idx = draft.combat.queue.findIndex((q) => q.id === id)
    if (idx === -1) return
    draft.combat.queue[idx] = updater(draft.combat.queue[idx])
  })
}

export async function adjustQueuedAttackBlocked(
  id: string,
  delta: number
): Promise<MajorRoomState> {
  return mutateMajorRoomState((draft) => {
    const item = draft.combat.queue.find(
      (q): q is QueuedAttackItem => q.id === id && q.kind === "attack"
    )
    if (!item) return
    const maxUnits = Math.max(1, item.initialUnits)
    item.blockedUnits = Math.max(
      0,
      Math.min(maxUnits, item.blockedUnits + delta)
    )
  })
}

export async function removeQueueItem(id: string): Promise<MajorRoomState> {
  return mutateMajorRoomState((draft) => {
    draft.combat.queue = draft.combat.queue.filter((q) => q.id !== id)
  })
}

export async function clearCombatQueue(): Promise<MajorRoomState> {
  return mutateMajorRoomState((draft) => {
    draft.combat.queue = []
  })
}

/**
 * 대기열의 공격 항목을 최종 정산하여 실제 피해(/dmg)를 집행하고 대기열에서 제거합니다.
 */
export async function executeQueuedAttack(
  id: string,
  fallbackTargetNames: string[] = []
): Promise<{ finalDamage: number; targetNames: string[] }> {
  const state = await loadMajorRoomState({ forceReload: true })
  const item = state.combat.queue.find(
    (q): q is QueuedAttackItem => q.id === id && q.kind === "attack"
  )
  if (!item) {
    throw new Error("대기열에서 해당 공격 항목을 찾을 수 없습니다.")
  }

  const resolvedTargets =
    item.targetNames.length > 0
      ? item.targetNames
      : fallbackTargetNames.filter(Boolean)

  const calc = computeQueuedAttackDamage({
    baseS: item.baseS,
    initialUnits: item.initialUnits,
    perUnitModifier: item.perUnitModifier,
    blockedUnits: item.blockedUnits
  })

  if (calc.finalDamage <= 0) {
    beginCommandRecord(`[HUD 대기열 저지 완료] ${item.attackerName || "공격"}`)
    try {
      const targetText =
        resolvedTargets.length > 0 ? ` → ${resolvedTargets.join(", ")}` : ""
      const msg = `🛡️ [${item.attackerName || "대기 공격"}${targetText}] 모든 기수가 저지되어 최종 피해가 0이 되었습니다.`
      const msgId = await ccf.messages.sendSystemMessage(msg)
      recordSystemMessage(msgId)
      await removeQueueItem(id)
    } finally {
      commitCommandRecord()
    }
    return { finalDamage: 0, targetNames: resolvedTargets }
  }

  if (resolvedTargets.length === 0) {
    throw new Error("피해를 적용할 대상을 먼저 선택하세요.")
  }

  const targetBrackets = resolvedTargets.map((n) => `[${n}]`).join(" ")
  const typeStr = combineDamageTags(item.damageTags)
  const typePart = typeStr ? ` ${typeStr}` : ""
  const hitPart = calc.remainingUnits > 1 ? ` x${calc.remainingUnits}` : ""
  const dmgCmd = `/dmg ${targetBrackets} ${calc.finalDamage}${typePart}${hitPart}`

  // handleDmgCommand 내부에서 beginCommandRecord ~ commitCommandRecord를 수행하지만
  // 대기열 제거도 함께 실행되도록 먼저 큐에서 제거한 뒤 handleDmgCommand를 호출하지 않고,
  // handleDmgCommand 직후 큐를 정리합니다.
  await handleDmgCommand(null, dmgCmd)
  await removeQueueItem(id)

  return { finalDamage: calc.finalDamage, targetNames: resolvedTargets }
}

export async function resolveQueuedEffect(
  id: string,
  announceToChat: boolean
): Promise<void> {
  const state = await loadMajorRoomState({ forceReload: true })
  const item = state.combat.queue.find(
    (q): q is QueuedEffectItem => q.id === id && q.kind === "effect"
  )
  if (!item) return

  beginCommandRecord(`[HUD 대기 효과 처리] ${item.text.slice(0, 20)}`)
  try {
    if (announceToChat) {
      const headerParts: string[] = []
      if (item.actorName) headerParts.push(item.actorName)
      if (item.targetNames.length > 0) {
        headerParts.push(`→ ${item.targetNames.join(", ")}`)
      }
      const prefix =
        headerParts.length > 0
          ? `📌 [대기 효과: ${headerParts.join(" ")}]\n`
          : `📌 [대기 효과]\n`
      const msgId = await ccf.messages.sendSystemMessage(`${prefix}${item.text}`)
      recordSystemMessage(msgId)
    }
    await removeQueueItem(id)
  } finally {
    commitCommandRecord()
  }
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
}

function expandCharacterVarsPreservingDiceVars(
  raw: string,
  character: CcfoliaCharacter | null
): string {
  if (!character) return raw
  let out = raw
  for (const st of character.status || []) {
    if (st.label === "S") continue
    out = out.replace(
      new RegExp(`\\{${escapeRegExp(st.label)}\\}`, "g"),
      String(st.value)
    )
    out = out.replace(
      new RegExp(`\\{${escapeRegExp(st.label)}[:._]max\\}`, "g"),
      String(st.max)
    )
  }
  for (const pm of character.params || []) {
    if (pm.label === "S") continue
    out = out.replace(
      new RegExp(`\\{${escapeRegExp(pm.label)}\\}`, "g"),
      pm.value
    )
  }
  return out
}

/**
 * 채팅에서 입력된 /dmg 또는 /qdmg 명령(원본 rawInput + 치환된 commandLine)을 분석하여
 * 대기열 공격 항목(S, S.#, 증가량, 피해 속성, 타수, 대상)으로 변환합니다.
 */
export function parseDmgCommandToQueuePayload(
  character: CcfoliaCharacter | null,
  commandLine: string,
  rawInput?: string
): Omit<QueuedAttackItem, "id" | "kind" | "createdAt"> | null {
  let expandedContent = commandLine
    .replace(/^\/(qdmg|dmg|d|ㅇ)(?:\s+|$)/i, "")
    .replace(/(?:^|\s)(?:-q|--queue)(?=\s|$)/gi, " ")
    .trim()

  if (!expandedContent) return null

  const targetNames: string[] = []
  expandedContent = expandedContent.replace(/\[(.*?)\]/g, (_, name: string) => {
    const trimmed = name.trim()
    if (trimmed) targetNames.push(trimmed)
    return ""
  })

  if (targetNames.length === 0 && character?.name) {
    // 발화 캐릭터만 있고 [대상]이 없으면 대상 미지정(집행 시 선택 가능)으로 두되 공격자는 발화 캐릭터로 기록
  }

  let hits = 1
  let expandedAmount = 0
  const nonNumWords: string[] = []

  for (const tok of expandedContent.split(/\s+/).filter(Boolean)) {
    if (/^x\d+$/i.test(tok)) {
      hits = Math.max(1, parseInt(tok.slice(1), 10) || 1)
    } else if (/^-?\d+(?:\.\d+)?$/.test(tok)) {
      expandedAmount = parseFloat(tok) || 0
    } else {
      nonNumWords.push(tok)
    }
  }

  const damageTags = extractDamageTagsFromText(nonNumWords.join(""))
  const lastDice = getLastDiceResult()

  // 원본 입력(rawInput)에서 {S} 및 기당 계수(+1 등) 추출 시도
  const rawBase = expandCharacterVarsPreservingDiceVars(
    rawInput || commandLine,
    character
  )
    .replace(/^\/(qdmg|dmg|d|ㅇ)(?:\s+|$)/i, "")
    .replace(/(?:^|\s)(?:-q|--queue)(?=\s|$)/gi, " ")
    .replace(/\[(.*?)\]/g, "")
    .replace(/\bx\d+\b/gi, "")
    .trim()

  // 비수식 한글 속성 키워드 제거 후 수식 부분만 분리
  const rawFormulaCandidate = rawBase
    .split(/\s+/)
    .filter((tok) => !/[가-힣]/.test(tok))
    .join("")

  const charUnitStatus = character?.status?.find((s) => s.label === "#")
  const fallbackUnits = charUnitStatus
    ? Math.max(1, Math.floor(charUnitStatus.value))
    : 1

  let baseS = expandedAmount
  let initialUnits = fallbackUnits
  let perUnitModifier = 0

  if (rawFormulaCandidate.includes("{S}") && typeof lastDice?.S === "number") {
    baseS = lastDice.S
    initialUnits =
      typeof lastDice.unitCount === "number"
        ? Math.max(0, Math.floor(lastDice.unitCount))
        : fallbackUnits

    const sFormulaMatch = /^\{S\}(?:([+-])(\d+(?:\.\d+)?)(?:\*\{S\.#\})?)?$/.exec(
      rawFormulaCandidate
    )
    if (sFormulaMatch) {
      if (sFormulaMatch[1] && sFormulaMatch[2]) {
        const sign = sFormulaMatch[1] === "-" ? -1 : 1
        perUnitModifier = sign * (parseFloat(sFormulaMatch[2]) || 0)
      } else {
        perUnitModifier = 0
      }
    } else {
      // 복잡한 수식인 경우 평가된 총합을 기준으로 보존
      baseS = expandedAmount
      perUnitModifier = 0
    }
  }

  return {
    attackerName: character?.name || undefined,
    targetNames,
    baseS,
    initialUnits,
    perUnitModifier,
    blockedUnits: 0,
    damageTags,
    hits
  }
}
