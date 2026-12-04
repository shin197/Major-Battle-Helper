import { extractTagsFromText, normalizeTagName } from "./tag-utils"
import type {
  BoardStructInstance,
  BoardStructSchema,
  BoardTokenType,
  ExtensionObjectKind,
  FloatingTextExtConfig,
  OverlayExtConfig,
  SubscriberMatchOp,
  SubscriberValueType
} from "./types"

export const BUILTIN_GROUP_SCHEMA_ID = "schema_group"
export const BUILTIN_CONTAINER_SCHEMA_ID = "schema_container"
export const BUILTIN_OVERLAY_SCHEMA_ID = "schema_overlay"
export const BUILTIN_FLOATING_TEXT_SCHEMA_ID = "schema_floating_text"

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
    icon: "\u{1F517}",
    color: "#38bdf8",
    description: "2개 이상의 토큰을 하나로 묶어 함께 이동하고 일괄 조작합니다.",
    implemented: true,
    anchorMode: "multi",
    supportedTokenTypes: ALL_BOARD_TOKEN_TYPES
  },
  {
    kind: "container",
    label: "컨테이너",
    shortLabel: "트레이",
    icon: "\u{1F4E5}",
    color: "#34d399",
    description: "패널 위에 올려진 토큰을 격자 슬롯에 맞춰 자동 정렬합니다.",
    implemented: true,
    anchorMode: "single",
    supportedTokenTypes: ["roomItem", "roomMarker"]
  },
  {
    kind: "infinite_bag",
    label: "무한복제 가방",
    shortLabel: "무한가방",
    icon: "\u{1F392}",
    color: "#f59e0b",
    description: "원본 토큰 스냅샷을 담아두고 동일한 토큰을 복제해 꺼냅니다.",
    implemented: false,
    anchorMode: "single",
    supportedTokenTypes: ["roomItem", "roomMarker"],
    upcomingHint: "추후 구현 예정"
  },
  {
    kind: "ordered_deck",
    label: "순서 있는 덱",
    shortLabel: "순서덱",
    icon: "\u{1F0CF}",
    color: "#a78bfa",
    description: "바닐라 덱 기반으로 카드 순서와 토큰 속성을 유지합니다.",
    implemented: false,
    anchorMode: "deck",
    supportedTokenTypes: ["roomDeck", "roomItem", "roomMarker"],
    upcomingHint: "추후 구현 예정"
  },
  {
    kind: "subscriber",
    label: "구독자 토큰",
    shortLabel: "구독자",
    icon: "\u{1F4E1}",
    color: "#fb7185",
    description: "캐릭터 스탯이나 방 변수 값에 따라 토큰 상태를 자동 전환합니다.",
    implemented: false,
    anchorMode: "single",
    supportedTokenTypes: ["roomItem", "roomMarker"],
    upcomingHint: "추후 구현 예정"
  },
  {
    kind: "floating_text",
    label: "플로팅 텍스트",
    shortLabel: "텍스트",
    icon: "\u{1F4AC}",
    color: "#fde047",
    description: "스크린 토큰 중앙에 모두에게 보이는 한 줄 오버레이 문구를 띄웁니다.",
    implemented: true,
    anchorMode: "single",
    supportedTokenTypes: ["roomItem"]
  },
  {
    kind: "overlay",
    label: "스티커 (오버레이)",
    shortLabel: "스티커",
    icon: "\u{2728}",
    color: "#c084fc",
    description: "같은 종류의 토큰에 겹쳐 놓으면 자동 부착되어 함께 이동하고 설명란을 복사합니다.",
    implemented: true,
    anchorMode: "single",
    supportedTokenTypes: ["roomItem", "roomMarker"],
    isAttachment: true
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
    schemaId === BUILTIN_FLOATING_TEXT_SCHEMA_ID
  )
}

/**
 * 저장된 구조체 인스턴스의 실제 확장 오브젝트 종류(kind)를 판별합니다.
 * 기존 구버전 데이터(kind 미지정)도 schemaId로 완벽히 호환됩니다.
 */
export function resolveStructKind(
  struct: Pick<BoardStructInstance, "kind" | "schemaId">,
  schema?: Pick<BoardStructSchema, "id" | "builtinKind"> | null
): ExtensionObjectKind {
  if (struct.kind && EXTENSION_OBJECT_META_MAP[struct.kind]) {
    return struct.kind
  }
  if (schema?.builtinKind && EXTENSION_OBJECT_META_MAP[schema.builtinKind]) {
    return schema.builtinKind
  }
  if (struct.schemaId === BUILTIN_GROUP_SCHEMA_ID) return "group"
  if (struct.schemaId === BUILTIN_CONTAINER_SCHEMA_ID) return "container"
  if (struct.schemaId === BUILTIN_OVERLAY_SCHEMA_ID) return "overlay"
  if (struct.schemaId === BUILTIN_FLOATING_TEXT_SCHEMA_ID) return "floating_text"
  return "custom"
}

/**
 * 해당 구조체가 소속 토큰 전멸 시 자동 삭제 대상인지 계산합니다.
 * - 인스턴스에 autoDeleteWhenEmpty가 명시되어 있으면 최우선 적용
 * - 미지정 시: 스키마 autoDeleteWhenEmpty, 또는 내장 확장 오브젝트 기본값(true)
 */
export function resolveEffectiveAutoDelete(
  struct: Pick<BoardStructInstance, "kind" | "schemaId" | "autoDeleteWhenEmpty">,
  schema?: Pick<BoardStructSchema, "id" | "builtinKind" | "autoDeleteWhenEmpty"> | null
): boolean {
  const kind = resolveStructKind(struct, schema)
  if (
    kind === "group" ||
    kind === "container" ||
    kind === "overlay" ||
    kind === "floating_text"
  ) {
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

export function resolveFloatingTextExtConfig(
  extConfig?: Record<string, any>
): Required<FloatingTextExtConfig> {
  const cfg = (extConfig || {}) as FloatingTextExtConfig
  return {
    editableByAnyone: cfg.editableByAnyone === true
  }
}

export function sanitizeFloatingTextSingleLine(raw: string | null | undefined): string {
  if (typeof raw !== "string") return ""
  return raw.replace(/\r?\n+/g, " ").trim()
}

export function parseClickActionFirstLine(rawText: string): string {
  const firstLine = rawText.split(/\r?\n/)[0] ?? ""
  return firstLine.trim()
}

export function resolveOverlayExtConfig(extConfig?: Record<string, any>): Required<OverlayExtConfig> {
  const cfg = (extConfig || {}) as OverlayExtConfig
  return {
    targetTagFilter: Array.isArray(cfg.targetTagFilter)
      ? cfg.targetTagFilter.map((t) => normalizeTagName(String(t))).filter(Boolean)
      : [],
    targetLabelFilter: typeof cfg.targetLabelFilter === "string" ? cfg.targetLabelFilter.trim() : "",
    copyDescription: true,
    copyClickAction: cfg.copyClickAction !== false
  }
}

/**
 * 스티커의 유효 영역이 타겟 토큰의 유효 영역 안에 완전히 겹쳐(포함) 있는지 판별합니다.
 */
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

/**
 * 후보 타겟 토큰이 스티커(overlay)의 부착 필터 조건을 만족하는지 검사합니다.
 */
export function doesTargetMatchOverlayFilter(
  target: { type: BoardTokenType; label?: string; memo?: string; text?: string; tags?: string[] },
  stickerType: BoardTokenType,
  extConfig?: Record<string, any>
): boolean {
  if (stickerType !== "roomItem" && stickerType !== "roomMarker") return false
  if (target.type !== stickerType) return false

  const cfg = resolveOverlayExtConfig(extConfig)
  if (cfg.targetTagFilter.length > 0) {
    const rawTags =
      target.tags ||
      extractTagsFromText(target.type === "roomItem" ? target.memo || "" : target.text || "")
    const tagSet = new Set(rawTags.map((t) => normalizeTagName(t)).filter(Boolean))
    if (!cfg.targetTagFilter.some((reqTag) => tagSet.has(reqTag))) {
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

/**
 * 구독자 토큰용 문자열/숫자 안전 조건 비교 유틸리티.
 * - 구독 변수가 문자열일 수 있으므로 lte/gte 대소 비교는 양쪽 모두 유한 숫자(Number.isFinite)로
 *   변환 가능한 경우에만 참을 반환하며, 숫자가 아닌 문자열에 대해서는 오작동하지 않습니다.
 */
export function evaluateSubscriberCondition(
  actualRaw: string | number | null | undefined,
  op: SubscriberMatchOp,
  expectedRaw: string,
  valueType: SubscriberValueType = "auto"
): boolean {
  if (actualRaw === null || actualRaw === undefined) return false
  const actualStr = String(actualRaw).trim()
  const expectedStr = String(expectedRaw ?? "").trim()

  const parseStrictFiniteNumber = (s: string): number | null => {
    if (!s) return null
    const n = Number(s)
    return Number.isFinite(n) ? n : null
  }

  if (valueType === "string") {
    if (op === "eq") return actualStr === expectedStr
    if (op === "neq") return actualStr !== expectedStr
    return false
  }

  const aNum = typeof actualRaw === "number" ? (Number.isFinite(actualRaw) ? actualRaw : null) : parseStrictFiniteNumber(actualStr)
  const eNum = parseStrictFiniteNumber(expectedStr)
  const bothNumeric = aNum !== null && eNum !== null

  if (valueType === "number" && !bothNumeric) {
    return false
  }

  switch (op) {
    case "eq":
      return bothNumeric ? aNum === eNum : actualStr === expectedStr
    case "neq":
      return bothNumeric ? aNum !== eNum : actualStr !== expectedStr
    case "lte":
      return bothNumeric ? aNum <= eNum : false
    case "gte":
      return bothNumeric ? aNum >= eNum : false
    default:
      return false
  }
}
