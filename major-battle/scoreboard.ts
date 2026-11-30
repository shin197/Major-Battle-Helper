import { ccf } from "~core/isolated/ccfolia-api"
import { recordSystemMessage } from "~utils/command-history"
import type { CcfoliaCharacter, CcfoliaStatus } from "~utils/types"
import {
  assertRoomOwner,
  loadMajorRoomState,
  mutateMajorRoomState,
  normalizeStatusDef,
  recordScoreboardCharUndoSnapshot,
  saveMajorRoomState,
  type MajorRoomState,
  type ScoreboardModeDef,
  type ScoreboardModeVarRule,
  type ScoreboardState,
  type ScoreboardStatusDef
} from "./room-state"

export interface SwitchModeOptions {
  /** true일 경우 전환 시 모든 변수를 강제로 초기값으로 리셋 (/mode <이름> --reset 지원) */
  forceResetAll?: boolean
  /** false일 경우 시스템 채팅 알림 생략 */
  announce?: boolean
}

export interface SwitchModeResult {
  previousModeName: string
  currentMode: ScoreboardModeDef
  characterId: string
  characterName: string
  status: CcfoliaStatus[]
  state: MajorRoomState
}

let scoreboardQueue: Promise<unknown> = Promise.resolve()

function enqueueScoreboardOp<T>(task: () => Promise<T>): Promise<T> {
  const next = scoreboardQueue.then(task, task)
  scoreboardQueue = next.catch(() => {})
  return next
}

export function findModeByQuery(
  scoreboard: ScoreboardState,
  query: string
): ScoreboardModeDef | undefined {
  const q = query.trim()
  if (!q) return undefined
  const lower = q.toLowerCase()
  return (
    scoreboard.modes.find((m) => m.name === q) ||
    scoreboard.modes.find((m) => m.name.toLowerCase() === lower)
  )
}

export async function resolveScoreboardCharacter(
  characterId: string | null | undefined
): Promise<CcfoliaCharacter | null> {
  if (!characterId) return null
  const byId = await ccf.characters.getById(characterId)
  if (byId) return byId

  const all = await ccf.characters.getCharacters("all")
  return all.find((c) => c._id === characterId) || null
}

/**
 * 코코포리아 전광판 캐릭터에 현재 올라와 있는 모든 status 값을 savedValues에 백업합니다.
 * 이를 통해 변수가 숨겨지거나 다른 모드로 전환되어도 직전 수치가 소실되지 않습니다.
 */
function stashLiveStatuses(
  scoreboard: ScoreboardState,
  character: CcfoliaCharacter
): void {
  const validVarSet = new Set(scoreboard.variables.map((v) => v.label))
  for (const s of character.status || []) {
    const label = String(s.label || "").trim()
    if (!label || !validVarSet.has(label)) continue
    scoreboard.savedValues[label] = {
      value: Number.isFinite(Number(s.value)) ? Number(s.value) : 0,
      max: Number.isFinite(Number(s.max)) ? Number(s.max) : 0
    }
  }
}

/**
 * 통합 변수 목록 순서대로 대상 모드의 공개(visible) 변수를 추려 status 배열을 생성합니다.
 */
export function buildStatusArrayForMode(
  scoreboard: ScoreboardState,
  targetMode: ScoreboardModeDef,
  options?: {
    forceResetAll?: boolean
    skipResetOnEnter?: boolean
  }
): CcfoliaStatus[] {
  const nextStatus: CcfoliaStatus[] = []

  for (const def of scoreboard.variables) {
    const rule = targetMode.vars[def.label] ?? {
      visible: false,
      resetOnEnter: false
    }

    const shouldReset = options?.forceResetAll
      ? true
      : options?.skipResetOnEnter
        ? false
        : rule.resetOnEnter

    if (shouldReset) {
      scoreboard.savedValues[def.label] = {
        value: def.initialValue,
        max: def.maxValue
      }
    } else if (!scoreboard.savedValues[def.label]) {
      scoreboard.savedValues[def.label] = {
        value: def.initialValue,
        max: def.maxValue
      }
    }

    if (rule.visible) {
      const saved = scoreboard.savedValues[def.label]
      nextStatus.push({
        label: def.label,
        value: saved.value,
        max: saved.max
      })
    }
  }

  return nextStatus
}

function resolveMatchingFaceUrl(
  character: CcfoliaCharacter,
  modeName: string
): string | undefined {
  if (!Array.isArray(character.faces) || !modeName.trim()) return undefined
  const trimmed = modeName.trim()
  const lower = trimmed.toLowerCase()
  const matched =
    character.faces.find((f) => String(f.label || "").trim() === trimmed) ||
    character.faces.find(
      (f) => String(f.label || "").trim().toLowerCase() === lower
    )
  return matched?.iconUrl || undefined
}

async function applyModeToCharacterAndSave(
  state: MajorRoomState,
  targetMode: ScoreboardModeDef,
  options?: {
    forceResetAll?: boolean
    skipResetOnEnter?: boolean
    skipLiveStashForLabel?: string
  }
): Promise<SwitchModeResult> {
  if (!state.scoreboard.characterId) {
    throw new Error("전광판 캐릭터가 지정되지 않았습니다.")
  }

  const character = await resolveScoreboardCharacter(state.scoreboard.characterId)
  if (!character) {
    throw new Error(
      `지정된 전광판 캐릭터(ID: ${state.scoreboard.characterId})를 찾을 수 없습니다.`
    )
  }

  const prevModeName = state.scoreboard.activeMode

  recordScoreboardCharUndoSnapshot({
    characterId: character._id,
    payload: {
      status: (character.status || []).map((s) => ({
        label: s.label,
        value: s.value,
        max: s.max
      })),
      iconUrl: character.iconUrl,
      color: character.color,
      active: character.active,
      hideStatus: character.hideStatus
    }
  })

  // 직전 라이브 수치를 savedValues에 백업 (단일 변수 강제 초기화 시 해당 변수만 덮어쓰기 방지)
  const skipLabel = options?.skipLiveStashForLabel
  if (skipLabel) {
    const savedOverride = state.scoreboard.savedValues[skipLabel]
    stashLiveStatuses(state.scoreboard, character)
    if (savedOverride) {
      state.scoreboard.savedValues[skipLabel] = savedOverride
    }
  } else {
    stashLiveStatuses(state.scoreboard, character)
  }

  const nextStatus = buildStatusArrayForMode(state.scoreboard, targetMode, {
    forceResetAll: options?.forceResetAll,
    skipResetOnEnter: options?.skipResetOnEnter
  })

  const charPayload: Record<string, any> = {
    status: nextStatus
  }

  const nextIconUrl = resolveMatchingFaceUrl(character, targetMode.name)
  if (nextIconUrl) {
    charPayload.iconUrl = nextIconUrl
  }
  if (state.scoreboard.ensureCharacterVisible) {
    charPayload.active = true
    charPayload.hideStatus = false
  }

  await ccf.characters.update(character._id, charPayload)

  state.scoreboard.activeMode = targetMode.name
  const savedState = await saveMajorRoomState(state)

  return {
    previousModeName: prevModeName || "(없음)",
    currentMode: targetMode,
    characterId: character._id,
    characterName: character.name,
    status: nextStatus,
    state: savedState
  }
}

export async function switchScoreboardMode(
  modeQuery: string,
  options?: SwitchModeOptions
): Promise<SwitchModeResult> {
  return enqueueScoreboardOp(async () => {
    await assertRoomOwner()

    const state = await loadMajorRoomState({ forceReload: true })
    const targetMode = findModeByQuery(state.scoreboard, modeQuery)
    if (!targetMode) {
      const available = state.scoreboard.modes.map((m) => m.name).join(", ")
      throw new Error(
        `모드 '${modeQuery}'를 찾을 수 없습니다. (사용 가능: ${available || "없음"})`
      )
    }

    const result = await applyModeToCharacterAndSave(state, targetMode, {
      forceResetAll: options?.forceResetAll,
      skipResetOnEnter: false
    })

    if (state.scoreboard.announceSystemChat && options?.announce !== false) {
      const summary = result.status
        .map((s) =>
          s.max > 0 ? `${s.label} ${s.value}/${s.max}` : `${s.label} ${s.value}`
        )
        .join(" · ")
      const msgText = summary
        ? `[전광판 모드 전환] ${result.previousModeName} → ${result.currentMode.name} (${result.characterName})\n${summary}`
        : `[전광판 모드 전환] ${result.previousModeName} → ${result.currentMode.name} (${result.characterName})`
      const msgId = await ccf.messages.sendSystemMessage(msgText)
      recordSystemMessage(msgId)
    }

    return result
  })
}

export async function syncCurrentScoreboard(options?: {
  forceResetAll?: boolean
}): Promise<SwitchModeResult> {
  return enqueueScoreboardOp(async () => {
    await assertRoomOwner()

    const state = await loadMajorRoomState({ forceReload: true })
    const targetMode =
      findModeByQuery(state.scoreboard, state.scoreboard.activeMode) ||
      state.scoreboard.modes[0]
    if (!targetMode) {
      throw new Error("활성화할 모드가 정의되어 있지 않습니다.")
    }

    return applyModeToCharacterAndSave(state, targetMode, {
      forceResetAll: options?.forceResetAll,
      skipResetOnEnter: !options?.forceResetAll
    })
  })
}

async function syncLiveIfBound(
  state: MajorRoomState,
  skipLiveStashForLabel?: string
): Promise<MajorRoomState> {
  if (!state.scoreboard.characterId) return state
  const character = await resolveScoreboardCharacter(state.scoreboard.characterId)
  if (!character) return state

  const activeMode =
    findModeByQuery(state.scoreboard, state.scoreboard.activeMode) ||
    state.scoreboard.modes[0]
  if (!activeMode) return state

  const res = await applyModeToCharacterAndSave(state, activeMode, {
    skipResetOnEnter: true,
    skipLiveStashForLabel
  })
  return res.state
}

export async function setScoreboardCharacter(
  characterId: string | null
): Promise<MajorRoomState> {
  return enqueueScoreboardOp(async () => {
    const nextId = characterId?.trim() || null
    const updated = await mutateMajorRoomState((draft) => {
      draft.scoreboard.characterId = nextId
    })

    if (nextId) {
      return syncLiveIfBound(updated)
    }
    return updated
  })
}

export async function setScoreboardOptions(options: {
  announceSystemChat?: boolean
  ensureCharacterVisible?: boolean
}): Promise<MajorRoomState> {
  return enqueueScoreboardOp(async () =>
    mutateMajorRoomState((draft) => {
      if (typeof options.announceSystemChat === "boolean") {
        draft.scoreboard.announceSystemChat = options.announceSystemChat
      }
      if (typeof options.ensureCharacterVisible === "boolean") {
        draft.scoreboard.ensureCharacterVisible = options.ensureCharacterVisible
      }
    })
  )
}

/**
 * 이름만 입력받아 새 모드를 생성합니다.
 */
export async function addScoreboardMode(modeName: string): Promise<MajorRoomState> {
  const trimmed = modeName.trim()
  if (!trimmed) throw new Error("모드 이름을 입력하세요.")

  return enqueueScoreboardOp(async () =>
    mutateMajorRoomState((draft) => {
      if (draft.scoreboard.modes.some((m) => m.name === trimmed)) {
        throw new Error(`이미 '${trimmed}' 모드가 존재합니다.`)
      }
      const active = draft.scoreboard.modes.find(
        (m) => m.name === draft.scoreboard.activeMode
      )
      const vars: Record<string, ScoreboardModeVarRule> = {}
      for (const v of draft.scoreboard.variables) {
        const refRule = active?.vars[v.label]
        vars[v.label] = {
          visible: refRule ? refRule.visible : true,
          resetOnEnter: false
        }
      }
      draft.scoreboard.modes.push({ name: trimmed, vars })
      if (!draft.scoreboard.activeMode) {
        draft.scoreboard.activeMode = trimmed
      }
    })
  )
}

export async function removeScoreboardMode(
  modeName: string
): Promise<MajorRoomState> {
  const trimmed = modeName.trim()
  if (!trimmed) throw new Error("삭제할 모드 이름이 비어 있습니다.")

  return enqueueScoreboardOp(async () => {
    let activeChanged = false
    const state = await mutateMajorRoomState((draft) => {
      if (draft.scoreboard.modes.length <= 1) {
        throw new Error("최소 1개의 모드는 남아 있어야 합니다.")
      }
      draft.scoreboard.modes = draft.scoreboard.modes.filter(
        (m) => m.name !== trimmed
      )
      if (draft.scoreboard.activeMode === trimmed) {
        draft.scoreboard.activeMode = draft.scoreboard.modes[0]?.name || ""
        activeChanged = true
      }
    })
    if (activeChanged) {
      return syncLiveIfBound(state)
    }
    return state
  })
}

/**
 * 전광판 변수를 추가하거나 초기값/최대값을 수정합니다.
 */
export async function upsertScoreboardVariable(
  rawDef: ScoreboardStatusDef
): Promise<MajorRoomState> {
  const def = normalizeStatusDef(rawDef)
  if (!def) throw new Error("유효한 변수 이름이 필요합니다.")

  return enqueueScoreboardOp(async () => {
    const state = await mutateMajorRoomState((draft) => {
      const idx = draft.scoreboard.variables.findIndex(
        (v) => v.label === def.label
      )
      if (idx >= 0) {
        draft.scoreboard.variables[idx] = def
      } else {
        draft.scoreboard.variables.push(def)
        draft.scoreboard.savedValues[def.label] = {
          value: def.initialValue,
          max: def.maxValue
        }
        for (const mode of draft.scoreboard.modes) {
          mode.vars[def.label] = {
            visible: mode.name === draft.scoreboard.activeMode,
            resetOnEnter: false
          }
        }
      }
    })
    return syncLiveIfBound(state)
  })
}

export async function removeScoreboardVariable(
  label: string
): Promise<MajorRoomState> {
  const trimmed = label.trim()
  if (!trimmed) throw new Error("삭제할 변수 이름이 비어 있습니다.")

  return enqueueScoreboardOp(async () => {
    const state = await mutateMajorRoomState((draft) => {
      draft.scoreboard.variables = draft.scoreboard.variables.filter(
        (v) => v.label !== trimmed
      )
      delete draft.scoreboard.savedValues[trimmed]
      for (const mode of draft.scoreboard.modes) {
        delete mode.vars[trimmed]
      }
    })
    return syncLiveIfBound(state)
  })
}

/**
 * 드래그 앤 드롭으로 변경된 변수 순서를 저장하고 전광판 캐릭터에 즉시 반영합니다.
 */
export async function reorderScoreboardVariables(
  orderedLabels: string[]
): Promise<MajorRoomState> {
  return enqueueScoreboardOp(async () => {
    const state = await mutateMajorRoomState((draft) => {
      const byLabel = new Map(
        draft.scoreboard.variables.map((v) => [v.label, v])
      )
      const nextList: ScoreboardStatusDef[] = []
      const seen = new Set<string>()

      for (const label of orderedLabels) {
        const item = byLabel.get(label)
        if (item && !seen.has(label)) {
          seen.add(label)
          nextList.push(item)
        }
      }
      for (const item of draft.scoreboard.variables) {
        if (!seen.has(item.label)) {
          seen.add(item.label)
          nextList.push(item)
        }
      }
      draft.scoreboard.variables = nextList
    })
    return syncLiveIfBound(state)
  })
}

/**
 * 특정 모드에서 변수의 공개/숨김(visible) 또는 초기화/저장(resetOnEnter) 설정을 변경합니다.
 */
export async function setModeVariableRule(
  modeName: string,
  label: string,
  patch: Partial<ScoreboardModeVarRule>
): Promise<MajorRoomState> {
  const mName = modeName.trim()
  const vLabel = label.trim()
  if (!mName || !vLabel) throw new Error("모드와 변수 이름이 필요합니다.")

  return enqueueScoreboardOp(async () => {
    const state = await mutateMajorRoomState((draft) => {
      const mode = draft.scoreboard.modes.find((m) => m.name === mName)
      if (!mode) throw new Error(`모드 '${mName}'를 찾을 수 없습니다.`)

      const prev = mode.vars[vLabel] ?? { visible: false, resetOnEnter: false }
      mode.vars[vLabel] = {
        visible:
          typeof patch.visible === "boolean" ? patch.visible : prev.visible,
        resetOnEnter:
          typeof patch.resetOnEnter === "boolean"
            ? patch.resetOnEnter
            : prev.resetOnEnter
      }
    })
    if (state.scoreboard.activeMode === mName) {
      return syncLiveIfBound(state)
    }
    return state
  })
}

/**
 * 단일 변수의 값을 즉시 초기값(initialValue/maxValue)으로 리셋합니다.
 */
export async function resetSingleScoreboardVariable(
  label: string
): Promise<MajorRoomState> {
  const trimmed = label.trim()
  if (!trimmed) throw new Error("초기화할 변수 이름이 비어 있습니다.")

  return enqueueScoreboardOp(async () => {
    const state = await mutateMajorRoomState((draft) => {
      const def = draft.scoreboard.variables.find((v) => v.label === trimmed)
      if (!def) throw new Error(`변수 '${trimmed}'를 찾을 수 없습니다.`)
      draft.scoreboard.savedValues[trimmed] = {
        value: def.initialValue,
        max: def.maxValue
      }
    })
    return syncLiveIfBound(state, trimmed)
  })
}

/**
 * 지정된 모드(생략 시 현재 모드)에서 공개 중인 변수들의 저장값을 초기값으로 일괄 리셋합니다.
 */
export async function resetModeVariables(
  modeName?: string
): Promise<MajorRoomState> {
  return enqueueScoreboardOp(async () => {
    const targetQuery = modeName?.trim()
    const baseState = await loadMajorRoomState({ forceReload: true })
    const targetMode = targetQuery
      ? findModeByQuery(baseState.scoreboard, targetQuery)
      : findModeByQuery(baseState.scoreboard, baseState.scoreboard.activeMode)

    if (!targetMode) {
      throw new Error("초기화할 모드를 찾을 수 없습니다.")
    }

    // 현재 라이브 캐릭터가 있으면 먼저 다른 변수들의 최신값을 백업
    if (baseState.scoreboard.characterId) {
      const char = await resolveScoreboardCharacter(
        baseState.scoreboard.characterId
      )
      if (char) {
        stashLiveStatuses(baseState.scoreboard, char)
      }
    }

    for (const def of baseState.scoreboard.variables) {
      if (targetMode.vars[def.label]?.visible) {
        baseState.scoreboard.savedValues[def.label] = {
          value: def.initialValue,
          max: def.maxValue
        }
      }
    }

    if (
      baseState.scoreboard.activeMode === targetMode.name &&
      baseState.scoreboard.characterId
    ) {
      const activeChar = await resolveScoreboardCharacter(
        baseState.scoreboard.characterId
      )
      if (activeChar) {
        const nextStatus = buildStatusArrayForMode(
          baseState.scoreboard,
          targetMode,
          { skipResetOnEnter: true }
        )
        await ccf.characters.update(activeChar._id, { status: nextStatus })
      }
    }

    return saveMajorRoomState(baseState)
  })
}
