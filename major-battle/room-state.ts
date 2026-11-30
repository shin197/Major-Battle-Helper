import { ccf } from "~core/isolated/ccfolia-api"
import { registerUndoParticipant } from "~core/plugin-hooks"

export const MAJOR_STATE_NOTE_NAME = "#MBH_MAJOR_STATE"
export const MAJOR_STATE_VERSION = 1

export interface ScoreboardStatusDef {
  label: string
  initialValue: number
  maxValue: number
}

export interface ScoreboardStatusValue {
  value: number
  max: number
}

export interface ScoreboardModeDef {
  id: string
  label: string
  /** 모드 전환 시 캐릭터 표정(faces)에서 일치하는 label의 iconUrl로 교체 */
  faceLabel?: string
  /** 모드 전환 시 캐릭터 색상 변경 (미지정 시 기존 색상 유지) */
  color?: string
  /** 해당 모드에서만 사용하는 고유 변수(스테이터스) 목록 */
  statuses: ScoreboardStatusDef[]
  /** 해당 모드에서 숨기거나 제외할 공용 변수 label 목록 */
  excludeSharedLabels?: string[]
}

export interface ScoreboardState {
  /** 단일 전광판으로 사용할 코코포리아 캐릭터 ID */
  characterId: string | null
  /** 현재 활성 모드 ID */
  activeModeId: string
  /** 모든 모드에 공통으로 적용되는 공용 변수 정의 */
  sharedStatuses: ScoreboardStatusDef[]
  /** 동적으로 추가/수정/삭제 가능한 모드 정의 목록 */
  modes: ScoreboardModeDef[]
  /** 공용 변수의 최근 값 스냅샷 (label -> { value, max }) */
  sharedValues: Record<string, ScoreboardStatusValue>
  /** 모드별 전용 변수 값 스냅샷 (modeId -> label -> { value, max }) */
  modeStatusCache: Record<string, Record<string, ScoreboardStatusValue>>
  /** 모드 전환 시 시스템 채팅 메시지 출력 여부 */
  announceSystemChat: boolean
  /** 모드 전환 시 전광판 캐릭터 active / hideStatus 표시 보장 여부 */
  ensureCharacterVisible: boolean
}

export interface MajorRoomState {
  version: 1
  updatedAt: number
  scoreboard: ScoreboardState
}

export interface ScoreboardCharUndoSnapshot {
  characterId: string
  payload: {
    status: Array<{ label: string; value: number; max: number }>
    iconUrl?: string | null
    color?: string
    active?: boolean
    hideStatus?: boolean
  }
}

interface MajorRoomStateUndoSnapshot {
  beforeStateJson: string | null
  beforeRevision: number
  charUndo: ScoreboardCharUndoSnapshot | null
}

let cachedState: MajorRoomState | null = null
let stateRevision = 0
let operationQueue: Promise<unknown> = Promise.resolve()
let debounceTimer: ReturnType<typeof setTimeout> | null = null
let pendingDebouncedSave: {
  state: MajorRoomState
  resolvers: Array<{ resolve: () => void; reject: (err: unknown) => void }>
} | null = null
let activeUndoCapture: MajorRoomStateUndoSnapshot | null = null
let undoHookRegistered = false

function cloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

function toFiniteNumber(value: unknown, fallback = 0): number {
  const num = typeof value === "number" ? value : Number(value)
  return Number.isFinite(num) ? num : fallback
}

export function createDefaultMajorRoomState(): MajorRoomState {
  return {
    version: MAJOR_STATE_VERSION,
    updatedAt: Date.now(),
    scoreboard: {
      characterId: null,
      activeModeId: "explore",
      sharedStatuses: [
        { label: "희망", initialValue: 0, maxValue: 0 },
        { label: "위기", initialValue: 0, maxValue: 0 }
      ],
      modes: [
        {
          id: "combat",
          label: "전투",
          faceLabel: "전투",
          statuses: [
            { label: "라운드", initialValue: 1, maxValue: 0 },
            { label: "격화", initialValue: 0, maxValue: 0 }
          ]
        },
        {
          id: "explore",
          label: "탐사",
          faceLabel: "평상",
          statuses: [{ label: "자금", initialValue: 0, maxValue: 0 }]
        },
        {
          id: "adventure",
          label: "모험",
          faceLabel: "평상",
          statuses: [{ label: "자금", initialValue: 0, maxValue: 0 }]
        },
        {
          id: "rest",
          label: "휴식",
          faceLabel: "휴식",
          statuses: []
        }
      ],
      sharedValues: {},
      modeStatusCache: {},
      announceSystemChat: true,
      ensureCharacterVisible: true
    }
  }
}

export function normalizeStatusDef(
  raw: Partial<ScoreboardStatusDef> | null | undefined
): ScoreboardStatusDef | null {
  if (!raw || typeof raw.label !== "string") return null
  const label = raw.label.trim()
  if (!label) return null
  return {
    label,
    initialValue: toFiniteNumber(raw.initialValue, 0),
    maxValue: toFiniteNumber(raw.maxValue, 0)
  }
}

function normalizeStatusDefList(
  rawList: unknown,
  fallback: ScoreboardStatusDef[] = []
): ScoreboardStatusDef[] {
  if (!Array.isArray(rawList)) return cloneJson(fallback)
  const seen = new Set<string>()
  const result: ScoreboardStatusDef[] = []
  for (const item of rawList) {
    const def = normalizeStatusDef(item as Partial<ScoreboardStatusDef>)
    if (!def || seen.has(def.label)) continue
    seen.add(def.label)
    result.push(def)
  }
  return result
}

function normalizeStatusValueMap(
  rawMap: unknown
): Record<string, ScoreboardStatusValue> {
  const result: Record<string, ScoreboardStatusValue> = {}
  if (!rawMap || typeof rawMap !== "object") return result
  for (const [rawLabel, rawVal] of Object.entries(rawMap as Record<string, any>)) {
    const label = rawLabel.trim()
    if (!label || !rawVal || typeof rawVal !== "object") continue
    result[label] = {
      value: toFiniteNumber(rawVal.value, 0),
      max: toFiniteNumber(rawVal.max, 0)
    }
  }
  return result
}

export function normalizeModeDef(
  raw: Partial<ScoreboardModeDef> | null | undefined
): ScoreboardModeDef | null {
  if (!raw || typeof raw !== "object") return null
  const id = typeof raw.id === "string" ? raw.id.trim() : ""
  const label = typeof raw.label === "string" ? raw.label.trim() : ""
  if (!id || !label) return null

  const normalized: ScoreboardModeDef = {
    id,
    label,
    statuses: normalizeStatusDefList(raw.statuses, [])
  }
  if (typeof raw.faceLabel === "string" && raw.faceLabel.trim()) {
    normalized.faceLabel = raw.faceLabel.trim()
  }
  if (typeof raw.color === "string" && raw.color.trim()) {
    normalized.color = raw.color.trim()
  }
  if (Array.isArray(raw.excludeSharedLabels)) {
    const excluded = raw.excludeSharedLabels
      .filter((item): item is string => typeof item === "string")
      .map((s) => s.trim())
      .filter(Boolean)
    if (excluded.length > 0) {
      normalized.excludeSharedLabels = Array.from(new Set(excluded))
    }
  }
  return normalized
}

export function normalizeMajorRoomState(
  raw: Partial<MajorRoomState> | null | undefined
): MajorRoomState {
  const defaults = createDefaultMajorRoomState()
  if (!raw || typeof raw !== "object") return defaults

  const rawSb = (raw.scoreboard || {}) as Partial<ScoreboardState>
  const modesRaw = Array.isArray(rawSb.modes) ? rawSb.modes : null
  const normalizedModes: ScoreboardModeDef[] = []
  const seenModeIds = new Set<string>()

  if (modesRaw) {
    for (const item of modesRaw) {
      const mode = normalizeModeDef(item)
      if (!mode || seenModeIds.has(mode.id)) continue
      seenModeIds.add(mode.id)
      normalizedModes.push(mode)
    }
  } else {
    normalizedModes.push(...defaults.scoreboard.modes)
  }

  const sharedStatuses = Array.isArray(rawSb.sharedStatuses)
    ? normalizeStatusDefList(rawSb.sharedStatuses, [])
    : defaults.scoreboard.sharedStatuses

  const rawActiveId =
    typeof rawSb.activeModeId === "string" ? rawSb.activeModeId.trim() : ""
  const activeModeId = normalizedModes.some((m) => m.id === rawActiveId)
    ? rawActiveId
    : normalizedModes[0]?.id || ""

  const modeStatusCache: Record<string, Record<string, ScoreboardStatusValue>> = {}
  if (rawSb.modeStatusCache && typeof rawSb.modeStatusCache === "object") {
    for (const [modeId, cacheMap] of Object.entries(rawSb.modeStatusCache)) {
      if (!modeId.trim()) continue
      modeStatusCache[modeId.trim()] = normalizeStatusValueMap(cacheMap)
    }
  }

  return {
    version: MAJOR_STATE_VERSION,
    updatedAt: toFiniteNumber(raw.updatedAt, Date.now()),
    scoreboard: {
      characterId:
        typeof rawSb.characterId === "string" && rawSb.characterId.trim()
          ? rawSb.characterId.trim()
          : null,
      activeModeId,
      sharedStatuses,
      modes: normalizedModes,
      sharedValues: normalizeStatusValueMap(rawSb.sharedValues),
      modeStatusCache,
      announceSystemChat:
        typeof rawSb.announceSystemChat === "boolean"
          ? rawSb.announceSystemChat
          : defaults.scoreboard.announceSystemChat,
      ensureCharacterVisible:
        typeof rawSb.ensureCharacterVisible === "boolean"
          ? rawSb.ensureCharacterVisible
          : defaults.scoreboard.ensureCharacterVisible
    }
  }
}

export async function isCurrentUserRoomOwner(): Promise<boolean> {
  try {
    const state = await ccf.getReduxState()
    const uid = state?.app?.state?.uid || state?.app?.user?.uid || ""
    const roomId = state?.app?.state?.roomId || ""
    const owner = roomId ? state?.entities?.rooms?.entities?.[roomId]?.owner : ""
    return Boolean(uid && owner && uid === owner)
  } catch (err) {
    console.warn("[MajorBattle] 방장 권한 확인 실패:", err)
    return false
  }
}

export async function assertRoomOwner(): Promise<void> {
  const isOwner = await isCurrentUserRoomOwner()
  if (!isOwner) {
    throw new Error("방장(GM)만 메이저배틀 방 상태를 수정할 수 있습니다.")
  }
}

async function findMajorStateNote(): Promise<{ id?: string; text?: string } | null> {
  const exact = await ccf.notes.getByName(MAJOR_STATE_NOTE_NAME)
  if (exact) return exact

  const allNotes = await ccf.notes.getAll()
  if (!Array.isArray(allNotes)) return null

  const found = allNotes.find((note) => {
    const name = String(note?.name || "").trim()
    return name === MAJOR_STATE_NOTE_NAME || name.includes(MAJOR_STATE_NOTE_NAME)
  })
  return found || null
}

function parseNoteJson(rawText: string): MajorRoomState {
  const stripped = rawText
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/, "")
    .trim()

  if (!stripped) return createDefaultMajorRoomState()
  const parsed = JSON.parse(stripped) as Partial<MajorRoomState>
  return normalizeMajorRoomState(parsed)
}

export function getCachedMajorRoomState(): MajorRoomState | null {
  return cachedState ? cloneJson(cachedState) : null
}

export async function loadMajorRoomState(options?: {
  forceReload?: boolean
}): Promise<MajorRoomState> {
  if (!options?.forceReload && pendingDebouncedSave) {
    return cloneJson(pendingDebouncedSave.state)
  }

  try {
    const note = await findMajorStateNote()
    if (!note || !note.text) {
      const defaults = createDefaultMajorRoomState()
      cachedState = cloneJson(defaults)
      return defaults
    }

    const normalized = parseNoteJson(String(note.text))
    cachedState = cloneJson(normalized)
    if (activeUndoCapture && activeUndoCapture.beforeStateJson === null) {
      activeUndoCapture.beforeStateJson = JSON.stringify(normalized)
    }
    return normalized
  } catch (err) {
    console.warn("[MajorBattle] #MBH_MAJOR_STATE 로드 실패, 기본값 사용:", err)
    const fallback = cachedState ? cloneJson(cachedState) : createDefaultMajorRoomState()
    cachedState = cloneJson(fallback)
    if (activeUndoCapture && activeUndoCapture.beforeStateJson === null) {
      activeUndoCapture.beforeStateJson = JSON.stringify(fallback)
    }
    return fallback
  }
}

function enqueueOperation<T>(task: () => Promise<T>): Promise<T> {
  const next = operationQueue.then(task, task)
  operationQueue = next.catch(() => {})
  return next
}

async function writeMajorStateNoteNow(state: MajorRoomState): Promise<void> {
  await assertRoomOwner()
  const normalized = normalizeMajorRoomState({
    ...state,
    version: MAJOR_STATE_VERSION,
    updatedAt: Date.now()
  })
  const payloadText = JSON.stringify(normalized, null, 2)
  await ccf.notes.upsert(MAJOR_STATE_NOTE_NAME, payloadText, { secret: true })
  cachedState = cloneJson(normalized)
}

export async function flushMajorRoomState(): Promise<void> {
  if (debounceTimer) {
    clearTimeout(debounceTimer)
    debounceTimer = null
  }
  const pending = pendingDebouncedSave
  pendingDebouncedSave = null
  if (!pending) return

  try {
    await enqueueOperation(() => writeMajorStateNoteNow(pending.state))
    for (const r of pending.resolvers) r.resolve()
  } catch (err) {
    for (const r of pending.resolvers) r.reject(err)
    throw err
  }
}

export async function saveMajorRoomState(
  nextState: MajorRoomState,
  options?: { debounceMs?: number }
): Promise<MajorRoomState> {
  await assertRoomOwner()

  const normalized = normalizeMajorRoomState({
    ...nextState,
    version: MAJOR_STATE_VERSION,
    updatedAt: Date.now()
  })
  cachedState = cloneJson(normalized)
  stateRevision += 1

  const debounceMs = options?.debounceMs ?? 0
  if (debounceMs > 0) {
    if (debounceTimer) {
      clearTimeout(debounceTimer)
    }
    await new Promise<void>((resolve, reject) => {
      if (!pendingDebouncedSave) {
        pendingDebouncedSave = { state: cloneJson(normalized), resolvers: [] }
      } else {
        pendingDebouncedSave.state = cloneJson(normalized)
      }
      pendingDebouncedSave.resolvers.push({ resolve, reject })
      debounceTimer = setTimeout(() => {
        void flushMajorRoomState().catch((err) => {
          console.warn("[MajorBattle] 디바운스 상태 저장 실패:", err)
        })
      }, debounceMs)
    })
    return cloneJson(cachedState)
  }

  if (debounceTimer) {
    clearTimeout(debounceTimer)
    debounceTimer = null
  }
  if (pendingDebouncedSave) {
    const staleResolvers = pendingDebouncedSave.resolvers
    pendingDebouncedSave = null
    for (const r of staleResolvers) r.resolve()
  }

  await enqueueOperation(() => writeMajorStateNoteNow(normalized))
  return cloneJson(cachedState!)
}

export async function mutateMajorRoomState(
  updater: (draft: MajorRoomState) => void | MajorRoomState,
  options?: { debounceMs?: number; forceReload?: boolean }
): Promise<MajorRoomState> {
  return enqueueOperation(async () => {
    await assertRoomOwner()
    const base = await loadMajorRoomState({
      forceReload: options?.forceReload ?? true
    })
    const draft = cloneJson(base)
    const maybeReplaced = updater(draft)
    const next = normalizeMajorRoomState(maybeReplaced || draft)
    next.updatedAt = Date.now()

    cachedState = cloneJson(next)
    stateRevision += 1

    const debounceMs = options?.debounceMs ?? 0
    if (debounceMs > 0) {
      if (debounceTimer) clearTimeout(debounceTimer)
      if (!pendingDebouncedSave) {
        pendingDebouncedSave = { state: cloneJson(next), resolvers: [] }
      } else {
        pendingDebouncedSave.state = cloneJson(next)
      }
      debounceTimer = setTimeout(() => {
        void flushMajorRoomState().catch((err) => {
          console.warn("[MajorBattle] 디바운스 상태 저장 실패:", err)
        })
      }, debounceMs)
      return cloneJson(next)
    }

    if (debounceTimer) {
      clearTimeout(debounceTimer)
      debounceTimer = null
    }
    if (pendingDebouncedSave) {
      const staleResolvers = pendingDebouncedSave.resolvers
      pendingDebouncedSave = null
      for (const r of staleResolvers) r.resolve()
    }

    await writeMajorStateNoteNow(next)
    return cloneJson(cachedState!)
  })
}

/**
 * 진행 중인 명령어 Undo 기록 세션이 있을 경우,
 * 전광판 캐릭터의 패치 전 전체 상태(status 배열 구조, iconUrl, color 등)를 첨부합니다.
 */
export function recordScoreboardCharUndoSnapshot(
  snapshot: ScoreboardCharUndoSnapshot
): void {
  if (!activeUndoCapture) return
  if (!activeUndoCapture.charUndo) {
    activeUndoCapture.charUndo = cloneJson(snapshot)
  }
}

export function registerMajorRoomStateUndoHook(): void {
  if (undoHookRegistered) return
  undoHookRegistered = true

  registerUndoParticipant<MajorRoomStateUndoSnapshot>({
    id: "major-battle:room-state",
    capture: () => {
      const snap: MajorRoomStateUndoSnapshot = {
        beforeStateJson: cachedState ? JSON.stringify(cachedState) : null,
        beforeRevision: stateRevision,
        charUndo: null
      }
      activeUndoCapture = snap
      return snap
    },
    hasChanged: (beforeSnapshot) => {
      if (activeUndoCapture === beforeSnapshot) {
        activeUndoCapture = null
      }
      return (
        stateRevision !== beforeSnapshot.beforeRevision ||
        beforeSnapshot.charUndo !== null
      )
    },
    restore: async (snapshot) => {
      if (snapshot.charUndo) {
        const { characterId, payload } = snapshot.charUndo
        const cleanPayload: Record<string, any> = {
          status: payload.status
        }
        if (payload.iconUrl !== undefined) cleanPayload.iconUrl = payload.iconUrl
        if (payload.color !== undefined) cleanPayload.color = payload.color
        if (payload.active !== undefined) cleanPayload.active = payload.active
        if (payload.hideStatus !== undefined) {
          cleanPayload.hideStatus = payload.hideStatus
        }
        await ccf.characters.update(characterId, cleanPayload)
      }

      if (snapshot.beforeStateJson) {
        const restored = normalizeMajorRoomState(
          JSON.parse(snapshot.beforeStateJson) as MajorRoomState
        )
        await saveMajorRoomState(restored)
      }
    }
  })

  // 초기 캐시 예열 (비차단)
  void loadMajorRoomState().catch(() => {})
}
