import type {
  BoardStructInstance,
  BoardStructSchema,
  BoardTokenType,
  ExtensionObjectKind,
  SubscriberMatchOp,
  SubscriberValueType
} from "./types"

export const BUILTIN_GROUP_SCHEMA_ID = "schema_group"
export const BUILTIN_CONTAINER_SCHEMA_ID = "schema_container"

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
    label: "그룹 (연동 묶음)",
    shortLabel: "그룹",
    icon: "🔗",
    color: "#38bdf8",
    description:
      "여러 토큰(캐릭터·스크린·마커·덱·주사위)을 하나로 묶어 함께 이동시키고 일괄 제어합니다. 소속 토큰이 모두 지워지면 자동으로 정리됩니다.",
    implemented: true,
    anchorMode: "multi",
    supportedTokenTypes: ALL_BOARD_TOKEN_TYPES
  },
  {
    kind: "container",
    label: "컨테이너 (스냅 트레이)",
    shortLabel: "컨테이너",
    icon: "📥",
    color: "#34d399",
    description:
      "기준 패널 위에 토큰을 올려놓으면 여백·간격·최대 개수·90° 회전 규칙에 맞춰 격자 슬롯으로 자동 정렬하는 스냅 트레이입니다.",
    implemented: true,
    anchorMode: "single",
    supportedTokenTypes: ["roomItem", "roomMarker", "roomCharacter"]
  },
  {
    kind: "infinite_bag",
    label: "무한복제 가방",
    shortLabel: "무한가방",
    icon: "🎒",
    color: "#f59e0b",
    description:
      "원본 토큰 스냅샷을 담아두고 우클릭/버튼 한 번으로 동일한 토큰을 계속 복제해 꺼내는 가방 오브젝트입니다.",
    implemented: false,
    anchorMode: "single",
    supportedTokenTypes: ["roomItem", "roomMarker"],
    upcomingHint: "후속 세부 동작 지시 후 활성화 예정"
  },
  {
    kind: "ordered_deck",
    label: "순서 있는 덱",
    shortLabel: "순서덱",
    icon: "🃏",
    color: "#a78bfa",
    description:
      "바닐라 덱을 기반으로 카드의 삽입 순서와 토큰 메타데이터(크기·태그·메모)를 잃지 않고 위/아래 뽑기·엿보기를 지원합니다.",
    implemented: false,
    anchorMode: "deck",
    supportedTokenTypes: ["roomDeck", "roomItem", "roomMarker"],
    upcomingHint: "바닐라 덱 기반 세부 구현 예정"
  },
  {
    kind: "subscriber",
    label: "구독자 토큰",
    shortLabel: "구독자",
    icon: "📡",
    color: "#fb7185",
    description:
      "캐릭터 스탯·파라미터·방 변수를 감시해 값(문자열/숫자 조건)에 따라 이미지·메모·표시 상태를 switch문처럼 자동 전환합니다.",
    implemented: false,
    anchorMode: "single",
    supportedTokenTypes: ["roomItem", "roomMarker"],
    upcomingHint: "문자열/숫자 비교 조건 세부 구현 예정"
  },
  {
    kind: "floating_text",
    label: "플로팅 텍스트",
    shortLabel: "텍스트",
    icon: "💬",
    color: "#fde047",
    description:
      "스크린 토큰 및 이미지 변환 출력을 기반으로 바닐라 플레이어에게도 보이는 동적 텍스트/변수 라벨을 보드에 표시합니다.",
    implemented: false,
    anchorMode: "single",
    supportedTokenTypes: ["roomItem", "roomMarker"],
    isAttachment: true,
    upcomingHint: "스크린 토큰·이미지 변환 기반 세부 구현 예정"
  },
  {
    kind: "overlay",
    label: "오버레이 토큰",
    shortLabel: "오버레이",
    icon: "✨",
    color: "#c084fc",
    description:
      "기준 토큰을 따라다니며 게이지·오라·상태 배지 등 시각 효과를 바닐라 호환 이미지/패널로 덧씌우는 보조 오브젝트입니다.",
    implemented: false,
    anchorMode: "single",
    supportedTokenTypes: ["roomItem", "roomMarker", "roomCharacter"],
    isAttachment: true,
    upcomingHint: "바닐라 가시성 이미지/패널 연동 세부 구현 예정"
  },
  {
    kind: "custom",
    label: "커스텀 스키마 구조체",
    shortLabel: "커스텀",
    icon: "⚙️",
    color: "#94a3b8",
    description:
      "고급 사용자 정의 스키마(예: 캐릭터 대시보드, 다중 슬롯 세트)에 따라 파츠를 자유롭게 매핑하는 범용 구조체입니다.",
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
  return schemaId === BUILTIN_GROUP_SCHEMA_ID || schemaId === BUILTIN_CONTAINER_SCHEMA_ID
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
  return "custom"
}

/**
 * 해당 구조체가 소속 토큰 전멸 시 자동 삭제 대상인지 계산합니다.
 * - 인스턴스에 autoDeleteWhenEmpty가 명시되어 있으면 최우선 적용
 * - 미지정 시: 스키마 autoDeleteWhenEmpty, 또는 그룹("group")/컨테이너("container") 기본값(그룹=true, 그 외=false)
 */
export function resolveEffectiveAutoDelete(
  struct: Pick<BoardStructInstance, "kind" | "schemaId" | "autoDeleteWhenEmpty">,
  schema?: Pick<BoardStructSchema, "id" | "builtinKind" | "autoDeleteWhenEmpty"> | null
): boolean {
  if (typeof struct.autoDeleteWhenEmpty === "boolean") {
    return struct.autoDeleteWhenEmpty
  }
  if (typeof schema?.autoDeleteWhenEmpty === "boolean") {
    return schema.autoDeleteWhenEmpty
  }
  const kind = resolveStructKind(struct, schema)
  return kind === "group"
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
