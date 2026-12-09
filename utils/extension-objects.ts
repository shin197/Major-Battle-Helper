import {
  evaluateTagFilterExpression,
  extractTagsFromText,
  getTokenTagSourceText,
  normalizeTagFilterExpression,
  normalizeTagName
} from "./tag-utils"
import type {
  BoardStructInstance,
  BoardStructSchema,
  BoardTokenType,
  DialExtConfig,
  ExtensionObjectKind,
  InfiniteBagExtConfig,
  InfiniteBagItemTemplate,
  InfiniteBagMode,
  InfiniteBagOutputType,
  MutableVarTarget,
  OverlayExtConfig,
  RecorderExtConfig,
  SubscriberExtConfig,
  SubscriberMatchOp,
  SubscriberRule,
  SubscriberValueType,
  SubscriberVarTarget,
  TagFilterExpression
} from "./types"

export const BUILTIN_GROUP_SCHEMA_ID = "schema_group"
export const BUILTIN_CONTAINER_SCHEMA_ID = "schema_container"
export const BUILTIN_OVERLAY_SCHEMA_ID = "schema_overlay"
export const BUILTIN_FLOATING_TEXT_SCHEMA_ID = "schema_floating_text"
export const BUILTIN_SUBSCRIBER_SCHEMA_ID = "schema_subscriber"
export const BUILTIN_RECORDER_SCHEMA_ID = "schema_recorder"
export const BUILTIN_DIAL_SCHEMA_ID = "schema_dial"
export const BUILTIN_INFINITE_BAG_SCHEMA_ID = "schema_infinite_bag"
export const BUILTIN_DEQUE_SCHEMA_ID = "schema_deque"

export interface ExtensionObjectMeta {
  kind: ExtensionObjectKind
  label: string
  shortLabel: string
  icon: string
  color: string
  description: string
  /** 현재 단계에서 즉시 생성 및 전용 편집이 가능한지 여부 */
  implemented: boolean
  /** 기준 토큰 지정 방식 */
  anchorMode: "multi" | "single" | "deck" | "custom"
  /** 바인딩을 허용하는 코코포리아 토큰 타입 (바닐라 플레이어 가시성 호환) */
  supportedTokenTypes: BoardTokenType[]
  /** 기존 소유권 있는 토큰 위에 장식용으로 중복 부착 가능한지 여부 */
  isAttachment?: boolean
  /** 후속 세부 설계 안내 메모 (미구현 슬롯 표시용) */
  upcomingHint?: string
}

export const ALL_BOARD_TOKEN_TYPES: BoardTokenType[] = [
  "roomCharacter",
  "roomItem",
  "roomMarker",
  "roomDeck",
  "roomDice"
]

export const EXTENSION_OBJECT_META_LIST: ExtensionObjectMeta[] = [
  {
    kind: "group",
    label: "그룹",
    shortLabel: "그룹",
    icon: "\u{1F6D7}",
    color: "#38bdf8",
    description: "2개 이상의 토큰을 하나로 묶어 함께 이동하고 일괄 조작합니다.",
    implemented: true,
    anchorMode: "multi",
    supportedTokenTypes: ALL_BOARD_TOKEN_TYPES
  },
  {
    kind: "container",
    label: "트레이",
    shortLabel: "트레이",
    icon: "\u{1F4E5}",
    color: "#34d399",
    description: "패널 위에 올려진 토큰을 격자 슬롯에 맞춰 자동 정렬합니다.",
    implemented: true,
    anchorMode: "single",
    supportedTokenTypes: ["roomItem", "roomMarker"]
  },
  {
    kind: "floating_text",
    label: "라벨",
    shortLabel: "라벨",
    icon: "\u{1F4AC}",
    color: "#fde047",
    description: "모두가 클릭 액션 메시지로 문구를 편집할 수 있는 공유 스크린 라벨입니다.",
    implemented: true,
    anchorMode: "single",
    supportedTokenTypes: ["roomItem"]
  },
  {
    kind: "overlay",
    label: "스티커",
    shortLabel: "스티커",
    icon: "\u{1F516}",
    color: "#c084fc",
    description: "같은 종류의 토큰에 겹쳐 놓으면 자동 부착되어 함께 이동하고 설명란을 복사합니다.",
    implemented: true,
    anchorMode: "single",
    supportedTokenTypes: ["roomItem", "roomMarker"],
    isAttachment: true
  },
  {
    kind: "subscriber",
    label: "구독자",
    shortLabel: "구독자",
    icon: "\u{1F4E1}",
    color: "#fb7185",
    description: "방 변수·캐릭터 스탯·토큰 문자열을 관측해 조건에 따라 이미지·텍스트·상태를 자동 전환합니다.",
    implemented: true,
    anchorMode: "single",
    supportedTokenTypes: ["roomCharacter", "roomItem", "roomMarker"]
  },
  {
    kind: "recorder",
    label: "기록자 토큰",
    shortLabel: "기록자",
    icon: "\u{270D}\u{FE0F}",
    color: "#22d3ee",
    description: "플레이어가 클릭 액션으로 값을 입력하면 지정된 방 변수나 캐릭터 스테이터스를 변경합니다.",
    implemented: true,
    anchorMode: "single",
    supportedTokenTypes: ["roomItem"]
  },
  {
    kind: "dial",
    label: "다이얼",
    shortLabel: "다이얼",
    icon: "\u{1F39B}\u{FE0F}",
    color: "#fbbf24",
    description: "R / Shift+R 회전을 스냅백 방식으로 가로채 진행 시계 등의 변수를 증감시킵니다.",
    implemented: true,
    anchorMode: "single",
    supportedTokenTypes: ["roomItem", "roomMarker"]
  },
  {
    kind: "infinite_bag",
    label: "무한 가방",
    shortLabel: "무한 가방",
    icon: "\u{1F392}",
    color: "#f59e0b",
    description:
      "덱 기반으로 단일 토큰 10장 또는 동일 크기 풀(각 1장)을 자동 리필하며, 스크린/마커 배출과 외부 토큰 즉시 배출을 지원합니다.",
    implemented: true,
    anchorMode: "deck",
    supportedTokenTypes: ["roomDeck", "roomItem", "roomMarker"]
  },
  {
    kind: "deque",
    label: "데크",
    shortLabel: "데크",
    icon: "\u{1F0CF}",
    color: "#a78bfa",
    description: "같은 크기의 토큰을 수납하고 상단 더미를 드래그해 FILO·FIFO·랜덤·소트 방식으로 꺼냅니다.",
    implemented: false,
    anchorMode: "single",
    supportedTokenTypes: ["roomItem", "roomMarker"],
    upcomingHint: "3차 구현 예정"
  },
  {
    kind: "custom",
    label: "커스텀 구조체",
    shortLabel: "커스텀",
    icon: "\u{2699}\u{FE0F}",
    color: "#94a3b8",
    description: "직접 정의한 커스텀 스키마 슬롯에 파츠를 매핑합니다.",
    implemented: true,
    anchorMode: "custom",
    supportedTokenTypes: ALL_BOARD_TOKEN_TYPES
  }
]

export const EXTENSION_OBJECT_META_MAP: Record<ExtensionObjectKind, ExtensionObjectMeta> =
  EXTENSION_OBJECT_META_LIST.reduce(
    (acc, item) => {
      acc[item.kind] = item
      return acc
    },
    {} as Record<ExtensionObjectKind, ExtensionObjectMeta>
  )

export function isBuiltinLockedSchemaId(schemaId?: string | null): boolean {
  return (
    schemaId === BUILTIN_GROUP_SCHEMA_ID ||
    schemaId === BUILTIN_CONTAINER_SCHEMA_ID ||
    schemaId === BUILTIN_OVERLAY_SCHEMA_ID ||
    schemaId === BUILTIN_FLOATING_TEXT_SCHEMA_ID ||
    schemaId === BUILTIN_SUBSCRIBER_SCHEMA_ID ||
    schemaId === BUILTIN_RECORDER_SCHEMA_ID ||
    schemaId === BUILTIN_DIAL_SCHEMA_ID ||
    schemaId === BUILTIN_INFINITE_BAG_SCHEMA_ID ||
    schemaId === BUILTIN_DEQUE_SCHEMA_ID
  )
}

/**
 * 저장된 구조체 인스턴스의 실제 확장 오브젝트 종류(kind)를 판별합니다.
 * 기존 구버전 데이터(kind 미지정 또는 "ordered_deck")도 완벽히 호환됩니다.
 */
export function resolveStructKind(
  struct: Pick<BoardStructInstance, "kind" | "schemaId">,
  schema?: Pick<BoardStructSchema, "id" | "builtinKind"> | null
): ExtensionObjectKind {
  const rawKind = (struct.kind as string | undefined) || ""
  if (rawKind === "ordered_deck") return "deque"
  if (rawKind && EXTENSION_OBJECT_META_MAP[rawKind as ExtensionObjectKind]) {
    return rawKind as ExtensionObjectKind
  }
  const rawSchemaKind = (schema?.builtinKind as string | undefined) || ""
  if (rawSchemaKind === "ordered_deck") return "deque"
  if (rawSchemaKind && EXTENSION_OBJECT_META_MAP[rawSchemaKind as ExtensionObjectKind]) {
    return rawSchemaKind as ExtensionObjectKind
  }
  if (struct.schemaId === BUILTIN_GROUP_SCHEMA_ID) return "group"
  if (struct.schemaId === BUILTIN_CONTAINER_SCHEMA_ID) return "container"
  if (struct.schemaId === BUILTIN_OVERLAY_SCHEMA_ID) return "overlay"
  if (struct.schemaId === BUILTIN_FLOATING_TEXT_SCHEMA_ID) return "floating_text"
  if (struct.schemaId === BUILTIN_SUBSCRIBER_SCHEMA_ID) return "subscriber"
  if (struct.schemaId === BUILTIN_RECORDER_SCHEMA_ID) return "recorder"
  if (struct.schemaId === BUILTIN_DIAL_SCHEMA_ID) return "dial"
  if (struct.schemaId === BUILTIN_INFINITE_BAG_SCHEMA_ID) return "infinite_bag"
  if (struct.schemaId === BUILTIN_DEQUE_SCHEMA_ID || struct.schemaId === "schema_ordered_deck") {
    return "deque"
  }
  return "custom"
}

export function resolveEffectiveAutoDelete(
  struct: Pick<BoardStructInstance, "kind" | "schemaId" | "autoDeleteWhenEmpty">,
  schema?: Pick<BoardStructSchema, "id" | "builtinKind" | "autoDeleteWhenEmpty"> | null
): boolean {
  const kind = resolveStructKind(struct, schema)
  if (
    kind === "group" ||
    kind === "container" ||
    kind === "overlay" ||
    kind === "floating_text" ||
    kind === "subscriber" ||
    kind === "recorder" ||
    kind === "dial" ||
    kind === "infinite_bag" ||
    kind === "deque"
  ) {
    if (typeof struct.autoDeleteWhenEmpty === "boolean") {
      return struct.autoDeleteWhenEmpty
    }
    return true
  }
  if (typeof struct.autoDeleteWhenEmpty === "boolean") {
    return struct.autoDeleteWhenEmpty
  }
  if (typeof schema?.autoDeleteWhenEmpty === "boolean") {
    return schema.autoDeleteWhenEmpty
  }
  return false
}

export function sanitizeFloatingTextSingleLine(raw: string | null | undefined): string {
  if (typeof raw !== "string") return ""
  return raw.replace(/\r?\n+/g, " ").trim()
}

export function parseClickActionFirstLine(rawText: string): string {
  const firstLine = rawText.split(/\r?\n/)[0] ?? ""
  return firstLine.trim()
}

export interface ResolvedOverlayExtConfig {
  tagFilter: TagFilterExpression
  targetLabelFilter: string
  copyDescription: boolean
  copyClickAction: boolean
  offsetX: number
  offsetY: number
}

export function resolveOverlayExtConfig(extConfig?: Record<string, any>): ResolvedOverlayExtConfig {
  const cfg = (extConfig || {}) as OverlayExtConfig
  let tagFilter = normalizeTagFilterExpression(cfg.tagFilter)
  if (tagFilter.clauses.length === 0 && Array.isArray(cfg.targetTagFilter) && cfg.targetTagFilter.length > 0) {
    const legacyTags = cfg.targetTagFilter.map((t) => normalizeTagName(String(t))).filter(Boolean)
    tagFilter = normalizeTagFilterExpression({
      clauses: legacyTags.map((tag) => ({ literals: [{ tag }] }))
    })
  }
  const offsetX =
    typeof cfg.offsetX === "number" && Number.isFinite(cfg.offsetX) ? cfg.offsetX : 0
  const offsetY =
    typeof cfg.offsetY === "number" && Number.isFinite(cfg.offsetY) ? cfg.offsetY : 0

  return {
    tagFilter,
    targetLabelFilter: typeof cfg.targetLabelFilter === "string" ? cfg.targetLabelFilter.trim() : "",
    copyDescription: true,
    copyClickAction: cfg.copyClickAction !== false,
    offsetX,
    offsetY
  }
}

export function resolveSubscriberExtConfig(extConfig?: Record<string, any>): {
  target: SubscriberVarTarget
  rules: SubscriberRule[]
  defaultPatch?: SubscriberExtConfig["defaultPatch"]
} {
  const cfg = (extConfig || {}) as SubscriberExtConfig
  const rawTarget = cfg.target
  const target: SubscriberVarTarget = {
    source:
      rawTarget?.source === "character_status" ||
      rawTarget?.source === "character_param" ||
      rawTarget?.source === "token_field"
        ? rawTarget.source
        : "room_variable",
    characterId: typeof rawTarget?.characterId === "string" ? rawTarget.characterId : undefined,
    statusField: rawTarget?.statusField === "max" ? "max" : "value",
    tokenId: typeof rawTarget?.tokenId === "string" ? rawTarget.tokenId : undefined,
    tokenField:
      rawTarget?.tokenField === "text" || rawTarget?.tokenField === "ownerName"
        ? rawTarget.tokenField
        : "memo",
    label: typeof rawTarget?.label === "string" ? rawTarget.label.trim() : "",
    valueType:
      rawTarget?.valueType === "number" || rawTarget?.valueType === "string"
        ? rawTarget.valueType
        : "auto"
  }
  const rules = Array.isArray(cfg.rules) ? cfg.rules : []
  return {
    target,
    rules,
    defaultPatch: cfg.defaultPatch
  }
}

export function resolveRecorderExtConfig(extConfig?: Record<string, any>): {
  target: MutableVarTarget
  writeMode: "auto" | "set" | "delta"
  min?: number
  max?: number
  displayValueOnToken: boolean
} {
  const cfg = (extConfig || {}) as RecorderExtConfig
  const rawTarget = cfg.target
  return {
    target: {
      source:
        rawTarget?.source === "character_status" || rawTarget?.source === "character_param"
          ? rawTarget.source
          : "room_variable",
      characterId: typeof rawTarget?.characterId === "string" ? rawTarget.characterId : undefined,
      statusField: rawTarget?.statusField === "max" ? "max" : "value",
      label: typeof rawTarget?.label === "string" ? rawTarget.label.trim() : ""
    },
    writeMode:
      cfg.writeMode === "set" || cfg.writeMode === "delta" ? cfg.writeMode : "auto",
    min: typeof cfg.min === "number" && Number.isFinite(cfg.min) ? cfg.min : undefined,
    max: typeof cfg.max === "number" && Number.isFinite(cfg.max) ? cfg.max : undefined,
    displayValueOnToken: cfg.displayValueOnToken === true
  }
}

export function resolveDialExtConfig(extConfig?: Record<string, any>): {
  target: MutableVarTarget
  step: number
  baseAngle: number
  min?: number
  max?: number
  wrap: boolean
  displayValueOnToken: boolean
} {
  const cfg = (extConfig || {}) as DialExtConfig
  const rawTarget = cfg.target
  const step =
    typeof cfg.step === "number" && Number.isFinite(cfg.step) && cfg.step !== 0 ? cfg.step : 1
  const baseAngle =
    typeof cfg.baseAngle === "number" && Number.isFinite(cfg.baseAngle) ? cfg.baseAngle : 0
  return {
    target: {
      source:
        rawTarget?.source === "character_status" || rawTarget?.source === "character_param"
          ? rawTarget.source
          : "room_variable",
      characterId: typeof rawTarget?.characterId === "string" ? rawTarget.characterId : undefined,
      statusField: rawTarget?.statusField === "max" ? "max" : "value",
      label: typeof rawTarget?.label === "string" ? rawTarget.label.trim() : ""
    },
    step,
    baseAngle,
    min: typeof cfg.min === "number" && Number.isFinite(cfg.min) ? cfg.min : undefined,
    max: typeof cfg.max === "number" && Number.isFinite(cfg.max) ? cfg.max : undefined,
    wrap: cfg.wrap === true,
    displayValueOnToken: cfg.displayValueOnToken === true
  }
}

export function doesStructMatchTargetSchemaFilter(
  candidateStruct: Pick<BoardStructInstance, "kind" | "schemaId">,
  candidateSchema: Pick<BoardStructSchema, "id" | "builtinKind"> | null | undefined,
  targetSchemaId?: string
): boolean {
  if (!targetSchemaId) return true
  if (candidateStruct.schemaId === targetSchemaId) return true
  const candKind = resolveStructKind(candidateStruct, candidateSchema)
  if (targetSchemaId === BUILTIN_GROUP_SCHEMA_ID) return candKind === "group"
  if (targetSchemaId === BUILTIN_CONTAINER_SCHEMA_ID) return candKind === "container"
  if (targetSchemaId === BUILTIN_OVERLAY_SCHEMA_ID) return candKind === "overlay"
  if (targetSchemaId === BUILTIN_FLOATING_TEXT_SCHEMA_ID) return candKind === "floating_text"
  if (targetSchemaId === BUILTIN_SUBSCRIBER_SCHEMA_ID) return candKind === "subscriber"
  if (targetSchemaId === BUILTIN_RECORDER_SCHEMA_ID) return candKind === "recorder"
  if (targetSchemaId === BUILTIN_DIAL_SCHEMA_ID) return candKind === "dial"
  if (targetSchemaId === BUILTIN_INFINITE_BAG_SCHEMA_ID) return candKind === "infinite_bag"
  if (targetSchemaId === BUILTIN_DEQUE_SCHEMA_ID) return candKind === "deque"
  return false
}

export function isStickerCompletelyOverlappingTarget(
  stickerBounds: { left: number; top: number; right: number; bottom: number },
  targetBounds: { left: number; top: number; right: number; bottom: number },
  eps = 0.25
): boolean {
  return (
    stickerBounds.left >= targetBounds.left - eps &&
    stickerBounds.right <= targetBounds.right + eps &&
    stickerBounds.top >= targetBounds.top - eps &&
    stickerBounds.bottom <= targetBounds.bottom + eps
  )
}

export function doesTargetMatchOverlayFilter(
  target: {
    type: BoardTokenType
    label?: string
    memo?: string
    text?: string
    params?: Array<{ label?: string; value?: string }>
    tags?: string[]
  },
  stickerType: BoardTokenType,
  extConfig?: Record<string, any>
): boolean {
  if (stickerType !== "roomItem" && stickerType !== "roomMarker") return false
  if (target.type !== stickerType) return false

  const cfg = resolveOverlayExtConfig(extConfig)
  if (cfg.tagFilter.clauses.length > 0) {
    const rawTags =
      target.tags ||
      extractTagsFromText(
        getTokenTagSourceText({
          type: target.type,
          memo: target.memo,
          text: target.text,
          params: target.params
        })
      )
    if (!evaluateTagFilterExpression(rawTags, cfg.tagFilter)) {
      return false
    }
  }

  if (cfg.targetLabelFilter) {
    const q = cfg.targetLabelFilter.toLowerCase()
    const hay = `${target.label || ""} ${target.memo || ""} ${target.text || ""}`.toLowerCase()
    if (!hay.includes(q)) {
      return false
    }
  }

  return true
}

export function evaluateSubscriberCondition(
  actualRaw: string | number | null | undefined,
  op: SubscriberMatchOp,
  expectedRaw: string,
  valueType: SubscriberValueType = "auto",
  expectedMaxRaw?: string
): boolean {
  if (actualRaw === null || actualRaw === undefined) return false
  const actualStr = String(actualRaw).trim()
  const expectedStr = String(expectedRaw ?? "").trim()

  const parseStrictFiniteNumber = (s: string): number | null => {
    if (!s) return null
    const n = Number(s)
    return Number.isFinite(n) ? n : null
  }

  if (op === "contains") {
    if (!expectedStr) return false
    return actualStr.includes(expectedStr)
  }

  if (valueType === "string") {
    if (op === "eq") return actualStr === expectedStr
    if (op === "neq") return actualStr !== expectedStr
    return false
  }

  const aNum =
    typeof actualRaw === "number"
      ? Number.isFinite(actualRaw)
        ? actualRaw
        : null
      : parseStrictFiniteNumber(actualStr)
  const eNum = parseStrictFiniteNumber(expectedStr)
  const bothNumeric = aNum !== null && eNum !== null

  if (op === "between") {
    if (aNum === null || eNum === null) return false
    const maxNum = parseStrictFiniteNumber(String(expectedMaxRaw ?? "").trim())
    if (maxNum === null) return false
    const lo = Math.min(eNum, maxNum)
    const hi = Math.max(eNum, maxNum)
    return aNum >= lo && aNum <= hi
  }

  if (valueType === "number" && !bothNumeric) {
    return false
  }

  switch (op) {
    case "eq":
      return bothNumeric ? aNum === eNum : actualStr === expectedStr
    case "neq":
      return bothNumeric ? aNum !== eNum : actualStr !== expectedStr
    case "lt":
      return bothNumeric ? aNum < eNum : false
    case "lte":
      return bothNumeric ? aNum <= eNum : false
    case "gt":
      return bothNumeric ? aNum > eNum : false
    case "gte":
      return bothNumeric ? aNum >= eNum : false
    default:
      return false
  }
}

export const INFINITE_BAG_SINGLE_QUOTA = 10
export const INFINITE_BAG_MANAGED_PREFIX = "mbhbag_"
const BAG_ID_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789"

function randomAlnum(len: number): string {
  let out = ""
  for (let i = 0; i < len; i++) {
    out += BAG_ID_CHARS.charAt(Math.floor(Math.random() * BAG_ID_CHARS.length))
  }
  return out
}

export function sanitizeInfiniteBagTemplateId(rawId: string | null | undefined): string {
  const cleaned = String(rawId || "").replace(/[^A-Za-z0-9]/g, "")
  return cleaned || "tpl0"
}

export function genInfiniteBagTemplateId(): string {
  return `t${Date.now().toString(36)}${randomAlnum(5)}`
}

export function buildManagedInfiniteBagCardId(templateId: string, randSuffix?: string): string {
  const cleanTpl = sanitizeInfiniteBagTemplateId(templateId)
  const cleanSuffix = (randSuffix ? String(randSuffix).replace(/[^A-Za-z0-9]/g, "") : "") || randomAlnum(8)
  return `${INFINITE_BAG_MANAGED_PREFIX}${cleanTpl}_${cleanSuffix}`
}

export function parseManagedInfiniteBagCardTemplateId(cardId: string): string | null {
  if (typeof cardId !== "string" || !cardId.startsWith(INFINITE_BAG_MANAGED_PREFIX)) {
    return null
  }
  const lastUnderscore = cardId.lastIndexOf("_")
  if (lastUnderscore <= INFINITE_BAG_MANAGED_PREFIX.length) {
    return null
  }
  const tplId = cardId.slice(INFINITE_BAG_MANAGED_PREFIX.length, lastUnderscore)
  return tplId.length > 0 ? tplId : null
}

export interface ResolvedInfiniteBagExtConfig {
  mode: InfiniteBagMode
  outputType: InfiniteBagOutputType
  width: number
  height: number
  templates: InfiniteBagItemTemplate[]
}

export function resolveInfiniteBagExtConfig(
  extConfig?: Record<string, any>
): ResolvedInfiniteBagExtConfig {
  const cfg = (extConfig || {}) as InfiniteBagExtConfig
  const mode: InfiniteBagMode = cfg.mode === "pool" ? "pool" : "single"
  const outputType: InfiniteBagOutputType =
    cfg.outputType === "roomMarker" ? "roomMarker" : "roomItem"
  const width =
    typeof cfg.width === "number" && Number.isFinite(cfg.width) && cfg.width > 0 ? cfg.width : 2
  const height =
    typeof cfg.height === "number" && Number.isFinite(cfg.height) && cfg.height > 0 ? cfg.height : 2

  const rawList = Array.isArray(cfg.templates) ? cfg.templates : []
  const usedIds = new Set<string>()
  const normalized: InfiniteBagItemTemplate[] = []
  for (let i = 0; i < rawList.length; i++) {
    const raw = rawList[i]
    if (!raw || typeof raw !== "object") continue
    let sid = sanitizeInfiniteBagTemplateId(raw.id || `tpl${i}`)
    if (usedIds.has(sid)) {
      let suffix = i + 1
      while (usedIds.has(`${sid}${suffix}`)) suffix++
      sid = `${sid}${suffix}`
    }
    usedIds.add(sid)
    normalized.push({
      id: sid,
      imageUrl: typeof raw.imageUrl === "string" ? raw.imageUrl : "",
      memo: typeof raw.memo === "string" ? raw.memo : ""
    })
  }

  return {
    mode,
    outputType,
    width,
    height,
    templates: mode === "single" ? normalized.slice(0, 1) : normalized
  }
}

/**
 * 무한 가방 모드 전환 헬퍼:
 * 풀(pool) 모드였다가 단일(single) 모드로 전환하면 첫 번째 요소 외 나머지 요소를 모두 제거합니다.
 */
export function switchInfiniteBagMode(
  extConfig: Record<string, any> | undefined,
  nextMode: InfiniteBagMode
): ResolvedInfiniteBagExtConfig {
  const cfg = (extConfig || {}) as InfiniteBagExtConfig
  const rawList = Array.isArray(cfg.templates) ? cfg.templates : []
  const resolvedAll = resolveInfiniteBagExtConfig({
    ...cfg,
    mode: "pool",
    templates: rawList
  })
  if (nextMode === "single") {
    return {
      ...resolvedAll,
      mode: "single",
      templates: resolvedAll.templates.slice(0, 1)
    }
  }
  return {
    ...resolvedAll,
    mode: "pool"
  }
}

export interface RejectedBagCard {
  cardId: string
  imageUrl: string
  memo: string
}

export interface ReconciledInfiniteBagResult {
  changed: boolean
  nextItems: Record<string, { imageUrl: string; memo: string }>
  rejectedCards: RejectedBagCard[]
}

/**
 * 현재 roomDeck.items와 무한 가방 설정(extConfig)을 비교해
 * 1) 외부에서 투입된 비관리 카드(!mbhbag_)를 rejectedCards로 분리하고
 * 2) 모드별 목표 수량(단일: 10장, 풀: 각 템플릿 1장)에 맞게 리필·정리된 nextItems를 산출합니다.
 */
export function reconcileInfiniteBagDeckItems(
  currentItems: Record<string, any> | null | undefined,
  extConfig?: Record<string, any>
): ReconciledInfiniteBagResult {
  const cfg = resolveInfiniteBagExtConfig(extConfig)
  const quota = cfg.mode === "single" ? INFINITE_BAG_SINGLE_QUOTA : 1
  const tplMap = new Map<string, InfiniteBagItemTemplate>()
  for (const tpl of cfg.templates) {
    tplMap.set(tpl.id, tpl)
  }

  const keptCount = new Map<string, number>()
  const nextItems: Record<string, { imageUrl: string; memo: string }> = {}
  const rejectedCards: RejectedBagCard[] = []
  let changed = false

  for (const [cardId, rawCard] of Object.entries(currentItems || {})) {
    if (!rawCard || typeof rawCard !== "object") {
      changed = true
      continue
    }
    const cardImageUrl = typeof rawCard.imageUrl === "string" ? rawCard.imageUrl : ""
    const cardMemo = typeof rawCard.memo === "string" ? rawCard.memo : ""
    const parsedTplId = parseManagedInfiniteBagCardTemplateId(cardId)

    if (parsedTplId === null) {
      rejectedCards.push({
        cardId,
        imageUrl: cardImageUrl,
        memo: cardMemo
      })
      changed = true
      continue
    }

    const tpl = tplMap.get(parsedTplId)
    const curCount = keptCount.get(parsedTplId) || 0
    if (tpl && curCount < quota && cardImageUrl === tpl.imageUrl && cardMemo === tpl.memo) {
      nextItems[cardId] = {
        imageUrl: cardImageUrl,
        memo: cardMemo
      }
      keptCount.set(parsedTplId, curCount + 1)
    } else {
      changed = true
    }
  }

  for (const tpl of cfg.templates) {
    let curCount = keptCount.get(tpl.id) || 0
    while (curCount < quota) {
      let newCardId = buildManagedInfiniteBagCardId(tpl.id)
      while (nextItems[newCardId]) {
        newCardId = buildManagedInfiniteBagCardId(tpl.id)
      }
      nextItems[newCardId] = {
        imageUrl: tpl.imageUrl,
        memo: tpl.memo
      }
      curCount++
      changed = true
    }
  }

  return {
    changed,
    nextItems,
    rejectedCards
  }
}
