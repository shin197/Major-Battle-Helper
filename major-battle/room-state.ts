import { ccf } from "~core/isolated/ccfolia-api"
import { registerUndoParticipant } from "~core/plugin-hooks"

export const MAJOR_STATE_NOTE_NAME = "#MBH_MAJOR_STATE"
export const MAJOR_STATE_VERSION = 2

export interface ScoreboardStatusDef {
  label: string
  initialValue: number
  maxValue: number
}

export interface ScoreboardStatusValue {
  value: number
  max: number
}

export interface ScoreboardModeVarRule {
  /** 이 모드에서 해당 변수를 공개(전광판 캐릭터 status 표시)할지 숨길지 여부 */
  visible: boolean
  /** 이 모드로 전환 시 초기값으로 초기화(true)할지, 직전 저장값을 유지(false)할지 여부 */
  resetOnEnter: boolean
}

export interface ScoreboardModeDef {
  /** 모드 이름 (단일 식별자 겸 표시명) */
  name: string
  /** 변수별 공개/숨김 및 전환시 초기화/저장 규칙 */
  vars: Record<string, ScoreboardModeVarRule>
}

export interface ScoreboardState {
  /** 단일 전광판으로 사용할 코코포리아 캐릭터 ID */
  characterId: string | null
  /** 현재 활성화된 모드 이름 */
  activeMode: string
  /** 드래그 순서가 유지되는 통합 전광판 변수 목록 */
  variables: ScoreboardStatusDef[]
  /** 이름만으로 정의되는 모드 목록 */
  modes: ScoreboardModeDef[]
  /** 다른 모드에서 숨겨져 있을 때도 소실되지 않는 변수별 최신 저장값 */
  savedValues: Record<string, ScoreboardStatusValue>
  /** 모드 전환 시 시스템 채팅 메시지 출력 여부 */
  announceSystemChat: boolean
  /** 모드 전환 시 전광판 캐릭터 active / hideStatus 표시 보장 여부 */
  ensureCharacterVisible: boolean
}

export type BattleModeType = "faction" | "brawl"
export type UnitFaction = "player" | "enemy"

export interface CombatUnitState {
  faction: UnitFaction
  mainActions: number
  subActions: number
  reactions: number
  turnDone: boolean
}

export interface QueuedAttackItem {
  id: string
  kind: "attack"
  createdAt: number
  attackerName?: string
  targetNames: string[]
  /** 판정 성공도 S */
  baseS: number
  /** 성공 유닛 수 {S.#} (단일 유닛이면 1) */
  initialUnits: number
  /** 기당 증가량 계수 (예: S+1이면 1, 계수 없으면 0) */
  perUnitModifier: number
  /** 반격/제압으로 저지된 기수 (0 ~ initialUnits) */
  blockedUnits: number
  /** 다중 선택된 피해 속성 태그 (관통, 방사, 고정, 폭발, 절반, 엄폐) */
  damageTags: string[]
  /** 타수 (기본 1) */
  hits: number
  /** 액션/기술 이름 또는 메모 (선택) */
  label?: string
}

export interface QueuedEffectItem {
  id: string
  kind: "effect"
  createdAt: number
  actorName?: string
  targetNames: string[]
  /** 리마인드용 텍스트 효과 */
  text: string
}

export type CombatQueueItem = QueuedAttackItem | QueuedEffectItem

export interface CombatState {
  round: number
  /** 진영전("faction") vs 난전("brawl") */
  battleMode: BattleModeType
  /** 진영전 선공 진영 */
  firstFaction: UnitFaction
  /** 진영전 현재 진행 진영 */
  currentFaction: UnitFaction
  /** 현재 턴 진행 중인 캐릭터 ID */
  currentUnitId: string | null
  /** 캐릭터 ID별 진영 및 행동권/보조행동권/반응권 상태 */
  unitStates: Record<string, CombatUnitState>
  /** /dmg 커맨드 입력 시 즉시 피해 적용 대신 대기열에 적재할지 여부 */
  interceptDmgToQueue: boolean
  /** 공격 및 텍스트 효과 대기열 */
  queue: CombatQueueItem[]
}

export interface MajorRoomState {
  version: 2
  updatedAt: number
  scoreboard: ScoreboardState
  combat: CombatState
  /** 즐겨찾기로 등록한 버프 이름 목록 */
  favoriteBuffs: string[]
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
      activeMode: "탐사",
      variables: [
        { label: "희망", initialValue: 0, maxValue: 0 },
        { label: "위기", initialValue: 0, maxValue: 0 },
        { label: "라운드", initialValue: 1, maxValue: 0 },
        { label: "격화", initialValue: 0, maxValue: 0 },
        { label: "자금", initialValue: 0, maxValue: 0 }
      ],
      modes: [
        {
          name: "전투",
          vars: {
            희망: { visible: true, resetOnEnter: false },
            위기: { visible: true, resetOnEnter: false },
            라운드: { visible: true, resetOnEnter: true },
            격화: { visible: true, resetOnEnter: true },
            자금: { visible: false, resetOnEnter: false }
          }
        },
        {
          name: "탐사",
          vars: {
            희망: { visible: true, resetOnEnter: false },
            위기: { visible: true, resetOnEnter: false },
            라운드: { visible: false, resetOnEnter: false },
            격화: { visible: false, resetOnEnter: false },
            자금: { visible: true, resetOnEnter: false }
          }
        },
        {
          name: "모험",
          vars: {
            희망: { visible: true, resetOnEnter: false },
            위기: { visible: true, resetOnEnter: false },
            라운드: { visible: false, resetOnEnter: false },
            격화: { visible: false, resetOnEnter: false },
            자금: { visible: true, resetOnEnter: false }
          }
        },
        {
          name: "휴식",
          vars: {
            희망: { visible: true, resetOnEnter: false },
            위기: { visible: true, resetOnEnter: false },
            라운드: { visible: false, resetOnEnter: false },
            격화: { visible: false, resetOnEnter: false },
            자금: { visible: false, resetOnEnter: false }
          }
        }
      ],
      savedValues: {},
      announceSystemChat: true,
      ensureCharacterVisible: true
    },
    combat: {
      round: 1,
      battleMode: "faction",
      firstFaction: "player",
      currentFaction: "player",
      currentUnitId: null,
      unitStates: {},
      interceptDmgToQueue: false,
      queue: []
    },
    favoriteBuffs: []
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

function normalizeModeVarRules(
  rawVars: unknown,
  allVarLabels: string[]
): Record<string, ScoreboardModeVarRule> {
  const out: Record<string, ScoreboardModeVarRule> = {}
  const src = rawVars && typeof rawVars === "object" ? (rawVars as Record<string, any>) : {}
  for (const label of allVarLabels) {
    const entry = src[label]
    out[label] = {
      visible: typeof entry?.visible === "boolean" ? entry.visible : false,
      resetOnEnter:
        typeof entry?.resetOnEnter === "boolean" ? entry.resetOnEnter : false
    }
  }
  return out
}

/**
 * 구버전(v1: sharedStatuses + modes[].statuses) 데이터를 감지해 v2 통합 변수 구조로 자동 마이그레이션합니다.
 */
function migrateLegacyV1Scoreboard(rawSb: any): ScoreboardState {
  const defaults = createDefaultMajorRoomState().scoreboard
  const variables: ScoreboardStatusDef[] = []
  const seenVar = new Set<string>()

  const pushVar = (rawDef: any) => {
    const d = normalizeStatusDef(rawDef)
    if (!d || seenVar.has(d.label)) return
    seenVar.add(d.label)
    variables.push(d)
  }

  if (Array.isArray(rawSb.sharedStatuses)) {
    for (const s of rawSb.sharedStatuses) pushVar(s)
  }
  if (Array.isArray(rawSb.modes)) {
    for (const m of rawSb.modes) {
      if (Array.isArray(m?.statuses)) {
        for (const s of m.statuses) pushVar(s)
      }
    }
  }
  if (variables.length === 0) {
    variables.push(...defaults.variables)
  }

  const sharedSet = new Set<string>(
    Array.isArray(rawSb.sharedStatuses)
      ? rawSb.sharedStatuses
          .map((s: any) => String(s?.label || "").trim())
          .filter(Boolean)
      : []
  )

  const allVarLabels = variables.map((v) => v.label)
  const modes: ScoreboardModeDef[] = []
  const seenModes = new Set<string>()
  let resolvedActiveMode = ""

  if (Array.isArray(rawSb.modes)) {
    for (const m of rawSb.modes) {
      const name = String(m?.label || m?.name || m?.id || "").trim()
      if (!name || seenModes.has(name)) continue
      seenModes.add(name)

      const excluded = new Set<string>(
        Array.isArray(m?.excludeSharedLabels) ? m.excludeSharedLabels : []
      )
      const modeSpecific = new Set<string>(
        Array.isArray(m?.statuses)
          ? m.statuses
              .map((s: any) => String(s?.label || "").trim())
              .filter(Boolean)
          : []
      )

      const vars: Record<string, ScoreboardModeVarRule> = {}
      for (const label of allVarLabels) {
        const isVis =
          (sharedSet.has(label) && !excluded.has(label)) ||
          modeSpecific.has(label)
        vars[label] = {
          visible: isVis,
          resetOnEnter: false
        }
      }

      modes.push({ name, vars })
      if (m?.id === rawSb.activeModeId || name === rawSb.activeModeId) {
        resolvedActiveMode = name
      }
    }
  }

  if (modes.length === 0) {
    modes.push(...defaults.modes)
  }

  const savedValues: Record<string, ScoreboardStatusValue> = {
    ...normalizeStatusValueMap(rawSb.sharedValues)
  }
  if (rawSb.modeStatusCache && typeof rawSb.modeStatusCache === "object") {
    for (const cacheMap of Object.values(rawSb.modeStatusCache)) {
      Object.assign(savedValues, normalizeStatusValueMap(cacheMap))
    }
  }

  return {
    characterId:
      typeof rawSb.characterId === "string" && rawSb.characterId.trim()
        ? rawSb.characterId.trim()
        : null,
    activeMode: resolvedActiveMode || modes[0]?.name || "",
    variables,
    modes,
    savedValues,
    announceSystemChat:
      typeof rawSb.announceSystemChat === "boolean"
        ? rawSb.announceSystemChat
        : defaults.announceSystemChat,
    ensureCharacterVisible:
      typeof rawSb.ensureCharacterVisible === "boolean"
        ? rawSb.ensureCharacterVisible
        : defaults.ensureCharacterVisible
  }
}

function normalizeCombatQueueItem(raw: any): CombatQueueItem | null {
  if (!raw || typeof raw !== "object") return null
  const id = typeof raw.id === "string" && raw.id.trim() ? raw.id.trim() : ""
  if (!id) return null

  const createdAt = toFiniteNumber(raw.createdAt, Date.now())
  const targetNames = Array.isArray(raw.targetNames)
    ? raw.targetNames
        .filter((t: unknown): t is string => typeof t === "string")
        .map((t: string) => t.trim())
        .filter(Boolean)
    : []

  if (raw.kind === "effect") {
    const text = typeof raw.text === "string" ? raw.text.trim() : ""
    if (!text) return null
    return {
      id,
      kind: "effect",
      createdAt,
      actorName:
        typeof raw.actorName === "string" && raw.actorName.trim()
          ? raw.actorName.trim()
          : undefined,
      targetNames,
      text
    }
  }

  if (raw.kind === "attack") {
    const initialUnits = Math.max(0, Math.floor(toFiniteNumber(raw.initialUnits, 1)))
    const blockedUnits = Math.max(
      0,
      Math.min(
        Math.max(1, initialUnits),
        Math.floor(toFiniteNumber(raw.blockedUnits, 0))
      )
    )
    const damageTags = Array.isArray(raw.damageTags)
      ? raw.damageTags
          .filter((t: unknown): t is string => typeof t === "string")
          .map((t: string) => t.trim())
          .filter(Boolean)
      : []

    return {
      id,
      kind: "attack",
      createdAt,
      attackerName:
        typeof raw.attackerName === "string" && raw.attackerName.trim()
          ? raw.attackerName.trim()
          : undefined,
      targetNames,
      baseS: toFiniteNumber(raw.baseS, 0),
      initialUnits,
      perUnitModifier: toFiniteNumber(raw.perUnitModifier, 0),
      blockedUnits,
      damageTags,
      hits: Math.max(1, Math.floor(toFiniteNumber(raw.hits, 1))),
      label:
        typeof raw.label === "string" && raw.label.trim()
          ? raw.label.trim()
          : undefined
    }
  }

  return null
}

function normalizeCombatState(rawCombat: any): CombatState {
  const defaults = createDefaultMajorRoomState().combat
  if (!rawCombat || typeof rawCombat !== "object") return defaults

  const battleMode: BattleModeType =
    rawCombat.battleMode === "brawl" ? "brawl" : "faction"
  const firstFaction: UnitFaction =
    rawCombat.firstFaction === "enemy" ? "enemy" : "player"
  const currentFaction: UnitFaction =
    rawCombat.currentFaction === "enemy" ? "enemy" : "player"

  const unitStates: Record<string, CombatUnitState> = {}
  if (rawCombat.unitStates && typeof rawCombat.unitStates === "object") {
    for (const [charId, st] of Object.entries<any>(rawCombat.unitStates)) {
      if (!charId.trim() || !st || typeof st !== "object") continue
      unitStates[charId.trim()] = {
        faction: st.faction === "enemy" ? "enemy" : "player",
        mainActions: Math.max(0, Math.floor(toFiniteNumber(st.mainActions, 1))),
        subActions: Math.max(0, Math.floor(toFiniteNumber(st.subActions, 1))),
        reactions: Math.max(0, Math.floor(toFiniteNumber(st.reactions, 0))),
        turnDone: Boolean(st.turnDone)
      }
    }
  }

  const queue: CombatQueueItem[] = []
  const seenIds = new Set<string>()
  if (Array.isArray(rawCombat.queue)) {
    for (const rawItem of rawCombat.queue) {
      const normalized = normalizeCombatQueueItem(rawItem)
      if (!normalized || seenIds.has(normalized.id)) continue
      seenIds.add(normalized.id)
      queue.push(normalized)
    }
  }

  return {
    round: Math.max(1, Math.floor(toFiniteNumber(rawCombat.round, 1))),
    battleMode,
    firstFaction,
    currentFaction,
    currentUnitId:
      typeof rawCombat.currentUnitId === "string" &&
      rawCombat.currentUnitId.trim()
        ? rawCombat.currentUnitId.trim()
        : null,
    unitStates,
    interceptDmgToQueue:
      typeof rawCombat.interceptDmgToQueue === "boolean"
        ? rawCombat.interceptDmgToQueue
        : false,
    queue
  }
}

export function normalizeMajorRoomState(
  raw: Partial<MajorRoomState> | Record<string, any> | null | undefined
): MajorRoomState {
  const defaults = createDefaultMajorRoomState()
  if (!raw || typeof raw !== "object") return defaults

  const rawSb = (raw.scoreboard || {}) as Record<string, any>
  const normalizedCombat = normalizeCombatState(raw.combat)
  const favoriteBuffs = Array.isArray(raw.favoriteBuffs)
    ? Array.from(
        new Set(
          raw.favoriteBuffs
            .filter((item: unknown): item is string => typeof item === "string")
            .map((s: string) => s.trim())
            .filter(Boolean)
        )
      )
    : []

  // 구버전(sharedStatuses 존재 및 variables 부재) 자동 마이그레이션
  if (!Array.isArray(rawSb.variables) && Array.isArray(rawSb.sharedStatuses)) {
    return {
      version: MAJOR_STATE_VERSION,
      updatedAt: toFiniteNumber(raw.updatedAt, Date.now()),
      scoreboard: migrateLegacyV1Scoreboard(rawSb),
      combat: normalizedCombat,
      favoriteBuffs
    }
  }

  const variables = Array.isArray(rawSb.variables)
    ? normalizeStatusDefList(rawSb.variables, [])
    : defaults.scoreboard.variables

  const allVarLabels = variables.map((v) => v.label)

  const normalizedModes: ScoreboardModeDef[] = []
  const seenModeNames = new Set<string>()
  if (Array.isArray(rawSb.modes)) {
    for (const item of rawSb.modes) {
      const name = typeof item?.name === "string" ? item.name.trim() : ""
      if (!name || seenModeNames.has(name)) continue
      seenModeNames.add(name)
      normalizedModes.push({
        name,
        vars: normalizeModeVarRules(item.vars, allVarLabels)
      })
    }
  } else {
    for (const defMode of defaults.scoreboard.modes) {
      normalizedModes.push({
        name: defMode.name,
        vars: normalizeModeVarRules(defMode.vars, allVarLabels)
      })
    }
  }

  const rawActive =
    typeof rawSb.activeMode === "string" ? rawSb.activeMode.trim() : ""
  const activeMode = normalizedModes.some((m) => m.name === rawActive)
    ? rawActive
    : normalizedModes[0]?.name || ""

  return {
    version: MAJOR_STATE_VERSION,
    updatedAt: toFiniteNumber(raw.updatedAt, Date.now()),
    scoreboard: {
      characterId:
        typeof rawSb.characterId === "string" && rawSb.characterId.trim()
          ? rawSb.characterId.trim()
          : null,
      activeMode,
      variables,
      modes: normalizedModes,
      savedValues: normalizeStatusValueMap(rawSb.savedValues),
      announceSystemChat:
        typeof rawSb.announceSystemChat === "boolean"
          ? rawSb.announceSystemChat
          : defaults.scoreboard.announceSystemChat,
      ensureCharacterVisible:
        typeof rawSb.ensureCharacterVisible === "boolean"
          ? rawSb.ensureCharacterVisible
          : defaults.scoreboard.ensureCharacterVisible
    },
    combat: normalizedCombat,
    favoriteBuffs
  }
}

export async function toggleFavoriteBuff(
  buffName: string
): Promise<MajorRoomState> {
  const trimmed = buffName.trim()
  if (!trimmed) throw new Error("버프 이름이 비어 있습니다.")

  return mutateMajorRoomState((draft) => {
    const exists = draft.favoriteBuffs.includes(trimmed)
    if (exists) {
      draft.favoriteBuffs = draft.favoriteBuffs.filter((b) => b !== trimmed)
    } else {
      draft.favoriteBuffs.push(trimmed)
    }
  })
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
  const parsed = JSON.parse(stripped) as Record<string, any>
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
      if (activeUndoCapture && activeUndoCapture.beforeStateJson === null) {
        activeUndoCapture.beforeStateJson = JSON.stringify(defaults)
      }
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
    const fallback = cachedState
      ? cloneJson(cachedState)
      : createDefaultMajorRoomState()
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

  void loadMajorRoomState().catch(() => {})
}
