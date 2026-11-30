import { ccf } from "~core/isolated/ccfolia-api"
import { recordSystemMessage } from "~utils/command-history"
import type { CcfoliaCharacter, CcfoliaStatus } from "~utils/types"
import {
  assertRoomOwner,
  loadMajorRoomState,
  mutateMajorRoomState,
  normalizeModeDef,
  normalizeStatusDef,
  recordScoreboardCharUndoSnapshot,
  saveMajorRoomState,
  type MajorRoomState,
  type ScoreboardModeDef,
  type ScoreboardState,
  type ScoreboardStatusDef,
  type ScoreboardStatusValue
} from "./room-state"

export interface SwitchModeOptions {
  /** true일 경우 대상 모드의 캐시된 값 대신 설정된 initialValue/maxValue로 초기화 */
  resetModeStatuses?: boolean
  /** true일 경우 공용 변수도 설정된 initialValue/maxValue로 초기화 */
  resetSharedStatuses?: boolean
  /** false일 경우 시스템 채팅 알림 생략 */
  announce?: boolean
}

export interface SwitchModeResult {
  previousModeId: string
  previousModeLabel: string
  currentMode: ScoreboardModeDef
  characterId: string
  characterName: string
  status: CcfoliaStatus[]
  iconUrlChanged: boolean
  state: MajorRoomState
}

export interface ConfigMutationOptions {
  /** true(기본값)일 경우 현재 활성 모드라면 즉시 전광판 캐릭터에 변경된 변수 구성을 반영 */
  syncLive?: boolean
}

let scoreboardQueue: Promise<unknown> = Promise.resolve()

function enqueueScoreboardOp<T>(task: () => Promise<T>): Promise<T> {
  const next = scoreboardQueue.then(task, task)
  scoreboardQueue = next.catch(() => {})
  return next
}

function findModeById(
  scoreboard: ScoreboardState,
  modeId: string
): ScoreboardModeDef | undefined {
  return scoreboard.modes.find((m) => m.id === modeId)
}

export function findModeByQuery(
  scoreboard: ScoreboardState,
  query: string
): ScoreboardModeDef | undefined {
  const q = query.trim()
  if (!q) return undefined
  const lower = q.toLowerCase()

  return (
    scoreboard.modes.find((m) => m.id === q) ||
    scoreboard.modes.find((m) => m.label === q) ||
    scoreboard.modes.find((m) => m.id.toLowerCase() === lower) ||
    scoreboard.modes.find((m) => m.label.toLowerCase() === lower)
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

function buildLiveStatusMap(
  character: CcfoliaCharacter
): Map<string, ScoreboardStatusValue> {
  const map = new Map<string, ScoreboardStatusValue>()
  for (const s of character.status || []) {
    const label = String(s.label || "").trim()
    if (!label) continue
    map.set(label, {
      value: Number.isFinite(Number(s.value)) ? Number(s.value) : 0,
      max: Number.isFinite(Number(s.max)) ? Number(s.max) : 0
    })
  }
  return map
}

/**
 * 모드 전환/동기화 직전 전광판 캐릭터의 현재 status 배열을 읽어
 * 공용 변수 최신값(sharedValues)과 이전 모드 전용 변수 캐시(modeStatusCache)에 보관합니다.
 */
function stashLiveStatusesIntoScoreboard(
  scoreboard: ScoreboardState,
  character: CcfoliaCharacter,
  sourceModeId: string
): void {
  const sourceMode = findModeById(scoreboard, sourceModeId)
  const sharedLabelSet = new Set(scoreboard.sharedStatuses.map((s) => s.label))
  const excludedSet = new Set(sourceMode?.excludeSharedLabels || [])
  const sourceModeLabelSet = new Set(
    (sourceMode?.statuses || []).map((s) => s.label)
  )

  if (sourceMode && !scoreboard.modeStatusCache[sourceMode.id]) {
    scoreboard.modeStatusCache[sourceMode.id] = {}
  }

  for (const s of character.status || []) {
    const label = String(s.label || "").trim()
    if (!label) continue
    const snapshot: ScoreboardStatusValue = {
      value: Number.isFinite(Number(s.value)) ? Number(s.value) : 0,
      max: Number.isFinite(Number(s.max)) ? Number(s.max) : 0
    }

    if (sharedLabelSet.has(label) && !excludedSet.has(label)) {
      scoreboard.sharedValues[label] = snapshot
      continue
    }

    if (sourceMode && sourceModeLabelSet.has(label)) {
      scoreboard.modeStatusCache[sourceMode.id][label] = snapshot
    }
  }
}

/**
 * 대상 모드의 공용 변수 + 고유 변수 정의를 바탕으로 코코포리아 status 배열을 조립합니다.
 */
export function buildStatusArrayForMode(
  scoreboard: ScoreboardState,
  targetMode: ScoreboardModeDef,
  options?: {
    resetModeStatuses?: boolean
    resetSharedStatuses?: boolean
    liveStatusMap?: Map<string, ScoreboardStatusValue>
  }
): CcfoliaStatus[] {
  const excludedSet = new Set(targetMode.excludeSharedLabels || [])
  const emittedLabels = new Set<string>()
  const nextStatus: CcfoliaStatus[] = []

  // 1) 공용 변수 배치
  for (const def of scoreboard.sharedStatuses) {
    if (excludedSet.has(def.label) || emittedLabels.has(def.label)) continue
    emittedLabels.add(def.label)

    const resolved = options?.resetSharedStatuses
      ? { value: def.initialValue, max: def.maxValue }
      : options?.liveStatusMap?.get(def.label) ||
        scoreboard.sharedValues[def.label] || {
          value: def.initialValue,
          max: def.maxValue
        }

    nextStatus.push({
      label: def.label,
      value: resolved.value,
      max: resolved.max
    })
  }

  // 2) 대상 모드 고유 변수 배치
  const cachedModeValues = scoreboard.modeStatusCache[targetMode.id] || {}
  for (const def of targetMode.statuses) {
    if (emittedLabels.has(def.label)) continue
    emittedLabels.add(def.label)

    const resolved = options?.resetModeStatuses
      ? { value: def.initialValue, max: def.maxValue }
      : options?.liveStatusMap?.get(def.label) ||
        cachedModeValues[def.label] || {
          value: def.initialValue,
          max: def.maxValue
        }

    nextStatus.push({
      label: def.label,
      value: resolved.value,
      max: resolved.max
    })
  }

  return nextStatus
}

export function resolveFaceIconUrl(
  character: CcfoliaCharacter,
  mode: ScoreboardModeDef
): string | undefined {
  const faceLabel = mode.faceLabel?.trim()
  if (!faceLabel || !Array.isArray(character.faces)) return undefined

  const lower = faceLabel.toLowerCase()
  const matched =
    character.faces.find((f) => String(f.label || "").trim() === faceLabel) ||
    character.faces.find(
      (f) => String(f.label || "").trim().toLowerCase() === lower
    )

  return matched?.iconUrl || undefined
}

async function applyModeToCharacterAndSave(
  state: MajorRoomState,
  targetMode: ScoreboardModeDef,
  options?: SwitchModeOptions & { preserveLiveSameMode?: boolean }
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

  const prevModeId = state.scoreboard.activeModeId
  const prevMode = findModeById(state.scoreboard, prevModeId)

  // Undo 복원용 패치 전 스냅샷 기록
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

  // 1) 직전 라이브 수치를 스냅샷/캐시에 보관
  stashLiveStatusesIntoScoreboard(state.scoreboard, character, prevModeId)

  // 2) 다음 모드의 status 배열 및 표정/색상 계산
  const isSameMode = prevModeId === targetMode.id
  const liveMap =
    isSameMode && options?.preserveLiveSameMode
      ? buildLiveStatusMap(character)
      : undefined

  const nextStatus = buildStatusArrayForMode(state.scoreboard, targetMode, {
    resetModeStatuses: options?.resetModeStatuses,
    resetSharedStatuses: options?.resetSharedStatuses,
    liveStatusMap: liveMap
  })

  const charPayload: Record<string, any> = {
    status: nextStatus
  }

  const nextIconUrl = resolveFaceIconUrl(character, targetMode)
  const iconUrlChanged = Boolean(nextIconUrl && nextIconUrl !== character.iconUrl)
  if (nextIconUrl) {
    charPayload.iconUrl = nextIconUrl
  }
  if (targetMode.color) {
    charPayload.color = targetMode.color
  }
  if (state.scoreboard.ensureCharacterVisible) {
    charPayload.active = true
    charPayload.hideStatus = false
  }

  // 3) 캐릭터 업데이트 및 상태 저장
  await ccf.characters.update(character._id, charPayload)

  state.scoreboard.activeModeId = targetMode.id
  const savedState = await saveMajorRoomState(state)

  return {
    previousModeId: prevModeId,
    previousModeLabel: prevMode?.label || prevModeId || "(없음)",
    currentMode: targetMode,
    characterId: character._id,
    characterName: character.name,
    status: nextStatus,
    iconUrlChanged,
    state: savedState
  }
}

/**
 * 단일 전광판 캐릭터를 지정된 모드로 전환합니다.
 * - 전환 전 현재 전광판 캐릭터의 라이브 스테이터스를 읽어 공용 값과 이전 모드 캐시에 자동 백업합니다.
 * - 새 모드의 공용 + 고유 변수 구성을 반영하고, 필요 시 표정(iconUrl) 및 색상을 교체합니다.
 */
export async function switchScoreboardMode(
  modeQuery: string,
  options?: SwitchModeOptions
): Promise<SwitchModeResult> {
  return enqueueScoreboardOp(async () => {
    await assertRoomOwner()

    const state = await loadMajorRoomState({ forceReload: true })
    const targetMode = findModeByQuery(state.scoreboard, modeQuery)
    if (!targetMode) {
      const available = state.scoreboard.modes
        .map((m) => `${m.label}(${m.id})`)
        .join(", ")
      throw new Error(
        `모드 '${modeQuery}'를 찾을 수 없습니다. (사용 가능: ${available || "없음"})`
      )
    }

    const result = await applyModeToCharacterAndSave(state, targetMode, {
      ...options,
      preserveLiveSameMode: targetMode.id === state.scoreboard.activeModeId
    })

    if (state.scoreboard.announceSystemChat && options?.announce !== false) {
      const summary = result.status
        .map((s) => (s.max > 0 ? `${s.label} ${s.value}/${s.max}` : `${s.label} ${s.value}`))
        .join(" · ")
      const msgText = `[전광판 모드 전환] ${result.previousModeLabel} → ${result.currentMode.label} (${result.characterName})\n${summary}`
      const msgId = await ccf.messages.sendSystemMessage(msgText)
      recordSystemMessage(msgId)
    }

    return result
  })
}

/**
 * 현재 활성 모드의 변수 정의 변경(공용/고유 변수 추가·삭제·수정)을
 * 전광판 캐릭터에 즉시 동기화합니다. 기존에 이미 존재하던 변수의 라이브 수치는 유지합니다.
 */
export async function syncCurrentScoreboard(
  options?: SwitchModeOptions
): Promise<SwitchModeResult> {
  return enqueueScoreboardOp(async () => {
    await assertRoomOwner()

    const state = await loadMajorRoomState({ forceReload: true })
    const targetMode =
      findModeById(state.scoreboard, state.scoreboard.activeModeId) ||
      state.scoreboard.modes[0]
    if (!targetMode) {
      throw new Error("활성화할 모드가 정의되어 있지 않습니다.")
    }

    return applyModeToCharacterAndSave(state, targetMode, {
      ...options,
      announce: false,
      preserveLiveSameMode: true
    })
  })
}

async function syncLiveIfBound(
  state: MajorRoomState,
  syncLive?: boolean
): Promise<MajorRoomState> {
  if (syncLive === false || !state.scoreboard.characterId) {
    return state
  }
  const character = await resolveScoreboardCharacter(state.scoreboard.characterId)
  if (!character) return state

  const activeMode =
    findModeById(state.scoreboard, state.scoreboard.activeModeId) ||
    state.scoreboard.modes[0]
  if (!activeMode) return state

  const res = await applyModeToCharacterAndSave(state, activeMode, {
    announce: false,
    preserveLiveSameMode: true
  })
  return res.state
}

/**
 * 전광판으로 사용할 단일 캐릭터를 지정하거나 해제합니다.
 */
export async function setScoreboardCharacter(
  characterId: string | null,
  options?: { applyCurrentMode?: boolean }
): Promise<MajorRoomState> {
  return enqueueScoreboardOp(async () => {
    const nextId = characterId?.trim() || null
    const updated = await mutateMajorRoomState((draft) => {
      draft.scoreboard.characterId = nextId
    })

    if (nextId && options?.applyCurrentMode !== false) {
      const targetMode =
        findModeById(updated.scoreboard, updated.scoreboard.activeModeId) ||
        updated.scoreboard.modes[0]
      if (targetMode) {
        const res = await applyModeToCharacterAndSave(updated, targetMode, {
          announce: false,
          preserveLiveSameMode: true
        })
        return res.state
      }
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
 * 공용 변수(희망, 위기 등)를 동적으로 추가하거나 초기값/최대값을 수정합니다.
 */
export async function upsertSharedStatus(
  rawDef: ScoreboardStatusDef,
  options?: ConfigMutationOptions
): Promise<MajorRoomState> {
  const def = normalizeStatusDef(rawDef)
  if (!def) throw new Error("유효한 변수 이름(label)이 필요합니다.")

  return enqueueScoreboardOp(async () => {
    const state = await mutateMajorRoomState((draft) => {
      const idx = draft.scoreboard.sharedStatuses.findIndex(
        (s) => s.label === def.label
      )
      if (idx >= 0) {
        draft.scoreboard.sharedStatuses[idx] = def
      } else {
        draft.scoreboard.sharedStatuses.push(def)
      }
    })
    return syncLiveIfBound(state, options?.syncLive)
  })
}

export async function removeSharedStatus(
  label: string,
  options?: ConfigMutationOptions
): Promise<MajorRoomState> {
  const trimmed = label.trim()
  if (!trimmed) throw new Error("제거할 변수 이름이 비어 있습니다.")

  return enqueueScoreboardOp(async () => {
    const state = await mutateMajorRoomState((draft) => {
      draft.scoreboard.sharedStatuses = draft.scoreboard.sharedStatuses.filter(
        (s) => s.label !== trimmed
      )
      delete draft.scoreboard.sharedValues[trimmed]
    })
    return syncLiveIfBound(state, options?.syncLive)
  })
}

/**
 * 전광판 모드(예: 전투, 탐사, 모험 등)를 동적으로 추가하거나 수정합니다.
 */
export async function upsertMode(
  rawMode: ScoreboardModeDef,
  options?: ConfigMutationOptions
): Promise<MajorRoomState> {
  const mode = normalizeModeDef(rawMode)
  if (!mode) throw new Error("유효한 모드 ID와 이름(label)이 필요합니다.")

  return enqueueScoreboardOp(async () => {
    const state = await mutateMajorRoomState((draft) => {
      const idx = draft.scoreboard.modes.findIndex((m) => m.id === mode.id)
      if (idx >= 0) {
        draft.scoreboard.modes[idx] = mode
      } else {
        draft.scoreboard.modes.push(mode)
      }
      if (!draft.scoreboard.activeModeId) {
        draft.scoreboard.activeModeId = mode.id
      }
    })
    if (state.scoreboard.activeModeId === mode.id) {
      return syncLiveIfBound(state, options?.syncLive)
    }
    return state
  })
}

export async function removeMode(
  modeId: string,
  options?: ConfigMutationOptions
): Promise<MajorRoomState> {
  const trimmed = modeId.trim()
  if (!trimmed) throw new Error("삭제할 모드 ID가 비어 있습니다.")

  return enqueueScoreboardOp(async () => {
    let activeChanged = false
    const state = await mutateMajorRoomState((draft) => {
      draft.scoreboard.modes = draft.scoreboard.modes.filter(
        (m) => m.id !== trimmed
      )
      delete draft.scoreboard.modeStatusCache[trimmed]
      if (draft.scoreboard.activeModeId === trimmed) {
        draft.scoreboard.activeModeId = draft.scoreboard.modes[0]?.id || ""
        activeChanged = true
      }
    })
    if (activeChanged) {
      return syncLiveIfBound(state, options?.syncLive)
    }
    return state
  })
}

/**
 * 특정 모드 전용 변수를 동적으로 추가하거나 초기값/최대값을 수정합니다.
 */
export async function upsertModeStatus(
  modeId: string,
  rawDef: ScoreboardStatusDef,
  options?: ConfigMutationOptions
): Promise<MajorRoomState> {
  const targetModeId = modeId.trim()
  const def = normalizeStatusDef(rawDef)
  if (!targetModeId || !def) {
    throw new Error("유효한 모드 ID와 변수 정의(label)가 필요합니다.")
  }

  return enqueueScoreboardOp(async () => {
    const state = await mutateMajorRoomState((draft) => {
      const mode = draft.scoreboard.modes.find((m) => m.id === targetModeId)
      if (!mode) {
        throw new Error(`모드 '${targetModeId}'를 찾을 수 없습니다.`)
      }
      const idx = mode.statuses.findIndex((s) => s.label === def.label)
      if (idx >= 0) {
        mode.statuses[idx] = def
      } else {
        mode.statuses.push(def)
      }
    })
    if (state.scoreboard.activeModeId === targetModeId) {
      return syncLiveIfBound(state, options?.syncLive)
    }
    return state
  })
}

export async function removeModeStatus(
  modeId: string,
  label: string,
  options?: ConfigMutationOptions
): Promise<MajorRoomState> {
  const targetModeId = modeId.trim()
  const trimmedLabel = label.trim()
  if (!targetModeId || !trimmedLabel) {
    throw new Error("모드 ID와 변수 이름이 필요합니다.")
  }

  return enqueueScoreboardOp(async () => {
    const state = await mutateMajorRoomState((draft) => {
      const mode = draft.scoreboard.modes.find((m) => m.id === targetModeId)
      if (!mode) {
        throw new Error(`모드 '${targetModeId}'를 찾을 수 없습니다.`)
      }
      mode.statuses = mode.statuses.filter((s) => s.label !== trimmedLabel)
      if (draft.scoreboard.modeStatusCache[targetModeId]) {
        delete draft.scoreboard.modeStatusCache[targetModeId][trimmedLabel]
      }
    })
    if (state.scoreboard.activeModeId === targetModeId) {
      return syncLiveIfBound(state, options?.syncLive)
    }
    return state
  })
}

/**
 * 저장된 모드 캐시를 초기화합니다. (modeId 생략 시 모든 모드 캐시 초기화)
 */
export async function resetModeCache(modeId?: string): Promise<MajorRoomState> {
  const trimmed = modeId?.trim()
  return enqueueScoreboardOp(async () =>
    mutateMajorRoomState((draft) => {
      if (trimmed) {
        delete draft.scoreboard.modeStatusCache[trimmed]
      } else {
        draft.scoreboard.modeStatusCache = {}
      }
    })
  )
}
