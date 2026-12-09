// contents/types.ts
export interface CcfoliaStatus {
  label: string
  value: number
  max: number
}

export interface CcfoliaParam {
  label: string
  value: string
}

export interface CcfoliaCharacterFace {
  label: string
  iconUrl: string
}

export interface CcfoliaCharacter {
  _id: string
  name: string
  status: CcfoliaStatus[]
  params: CcfoliaParam[]
  active: boolean
  secret: boolean
  invisible: boolean
  commands?: string
  owner?: string
  faces: CcfoliaCharacterFace[]
  externalUrl?: string
  memo: string
  color?: string
  hideStatus: boolean
  createdAt: number
  updatedAt: number
  [key: string]: any
}

export interface CcfoliaMember {
  _id: string
  displayName: string
  photoUrl: string
  role: string
  isAnonymous: boolean
  [key: string]: any
}

export interface CcfoliaDiceToken {
  _id: string
  faces: number
  closed: boolean
  value: number
  name: string
  owner: string
  x: number
  y: number
  [key: string]: any
}

export interface CcfoliaMessage {
  _id: string
  channelName: string
  channel: string
  color: string
  imageUrl: string
  toName: string
  iconUrl: string
  text: string
  updatedAt: {
    seconds: number
    nanoseconds: number
  },
  to: null,
  name: string,
  edited: boolean,
  createdAt: {
    seconds: number
    nanoseconds: number
  },
  type: string,
  from: string
}

export type CcReq = {
  id: string
  type: "ccfolia:call"
  method: string
  args: any[]
}

export type AiProviderId = "openai" | "gemini" | "claude" | "grok" | "local"

export interface AiSettings {
  apiKey?: string
  apiKeys?: { [provider: string]: string }
  provider?: AiProviderId
  systemPrompt: string
  gmSystemPrompt?: string
  gmCharacterName?: string
  model?: string
  localEndpoint?: string
  localModel?: string
  historyCount?: number
  geminiSafetyOff?: boolean
}

export type BoardTokenType =
  | "roomItem"
  | "roomCharacter"
  | "roomMarker"
  | "roomDeck"
  | "roomDice"

export interface BoardToken {
  id: string
  type: BoardTokenType
  x: number
  y: number
  width: number
  height: number
  z: number
  angle?: number
  label: string
  imageUrl?: string
  memo?: string
  text?: string
  tags?: string[]
  locked?: boolean
  freezed?: boolean
  active?: boolean
  hideStatus?: boolean
  visible?: boolean
  owner?: string | null
  ownerName?: string | null
  closed?: boolean
  clickAction?: { type?: string; text?: string; [key: string]: any } | null
}

export interface TagQueryOptions {
  include?: string[]
  mode?: "all" | "any"
  exclude?: string[]
}

export interface TagFilterLiteral {
  /** 정규화된 태그명 (예: "#버프") */
  tag: string
  /** true이면 NOT 조건 (!#버프) */
  negated?: boolean
}

export interface TagFilterClause {
  /** 괄호 내부에서 AND로 결합되는 태그 리터럴 목록 */
  literals: TagFilterLiteral[]
}

/**
 * 정형화된 DNF 태그 필터 식: 바깥은 OR, 안쪽은 AND, 개별 태그는 NOT 지원
 * 예: (#A AND !#B) OR (#C AND #B)
 */
export interface TagFilterExpression {
  clauses: TagFilterClause[]
}

export interface TokenTagUpdateOp {
  tokenId: string
  tagsToAdd?: string[]
  tagsToRemove?: string[]
  rename?: { oldTag: string; newTag: string }
}

export interface ContainerLayoutConfig {
  /** 최대 수용 개수 (0 또는 미지정 시 물리 면적이 허용하는 만큼 무제한) */
  maxItems?: number
  /** 컨테이너 로컬 기준 상/좌/우/하 여백 (그리드 단위, 소수점 허용 예: 0.5, 1) */
  offsetTop?: number
  offsetLeft?: number
  offsetRight?: number
  offsetBottom?: number
  /** 배치되는 자식 토큰 간의 가로/세로 간격 (그리드 단위, 기본 0) */
  gapX?: number
  gapY?: number
  /** 기본 채움 진행 순서 (로컬 회전 0° 기준) */
  flow?: "row" | "col"
  /** 공간/최대 개수 초과 시 동작: "reject"(배치 거부) | "adjacent"(컨테이너 인접 바깥 이어배치) */
  overflowPolicy?: "reject" | "adjacent"
}

export interface ContainerPlacementResult {
  placed: boolean
  /** 토큰에 적용된(또는 현재) 좌표 (roomCharacter는 px, 그 외는 그리드 단위) */
  x: number
  y: number
  overflowed: boolean
  reason?: string
  quantizedAngle: 0 | 90 | 180 | 270
  nonOrthogonalWarning?: boolean
}

export interface ContainerArrangeResult {
  arrangedCount: number
  overflowCount: number
  quantizedAngle: 0 | 90 | 180 | 270
  nonOrthogonalWarning?: boolean
}

export type ExtensionObjectKind =
  | "group"
  | "container"
  | "infinite_bag"
  | "deque"
  | "subscriber"
  | "recorder"
  | "dial"
  | "overlay"
  | "floating_text"
  | "custom"

export type SubscriberValueType = "auto" | "string" | "number"
export type SubscriberMatchOp =
  | "eq"
  | "neq"
  | "lt"
  | "lte"
  | "gt"
  | "gte"
  | "between"
  | "contains"

export interface MutableVarTarget {
  source: "room_variable" | "character_status" | "character_param"
  characterId?: string
  /** character_status 일 때 조작할 필드 ("value" 기본, "max" 선택 가능) */
  statusField?: "value" | "max"
  label: string
}

export interface SubscriberVarTarget {
  source: "character_status" | "character_param" | "room_variable" | "token_field"
  characterId?: string
  statusField?: "value" | "max"
  tokenId?: string
  tokenField?: "memo" | "text" | "ownerName"
  label: string
  valueType?: SubscriberValueType
}

export interface SubscriberPatch {
  imageUrl?: string
  text?: string
  /** roomItem일 때 텍스트 반영 위치: "memo"(기본, 기존 태그 보존) | "ownerName"(라벨 문구) */
  textTarget?: "memo" | "ownerName"
  color?: string
  active?: boolean
}

export interface SubscriberRule {
  id: string
  op: SubscriberMatchOp
  expected: string
  /** op === "between" 일 때 상한값 (expected <= actual <= expectedMax) */
  expectedMax?: string
  patch: SubscriberPatch
}

export interface SubscriberExtConfig {
  target?: SubscriberVarTarget
  rules?: SubscriberRule[]
  defaultPatch?: SubscriberPatch
}

export interface RecorderExtConfig {
  target?: MutableVarTarget
  /** "auto"(+/- 접두사는 증감, 나머지는 대입) | "set"(대입 전용) | "delta"(증감 전용) */
  writeMode?: "auto" | "set" | "delta"
  min?: number
  max?: number
  /** true이면 토큰의 ownerName에 현재 변수값을 표시 */
  displayValueOnToken?: boolean
}

export interface DialExtConfig {
  target?: MutableVarTarget
  /** 시계방향 회전 1회당 증감량 (기본 1) */
  step?: number
  /** 스냅백 기준 각도 (기본 0) */
  baseAngle?: number
  min?: number
  max?: number
  /** min/max 도달 시 순환 여부 (기본 false = 클램프) */
  wrap?: boolean
  /** true이면 roomItem일 때 ownerName에 현재 변수값을 표시 */
  displayValueOnToken?: boolean
}

export type InfiniteBagMode = "single" | "pool"
export type InfiniteBagOutputType = "roomItem" | "roomMarker"

export interface InfiniteBagItemTemplate {
  id: string
  imageUrl: string
  memo: string
}

export interface InfiniteBagExtConfig {
  mode?: InfiniteBagMode
  outputType?: InfiniteBagOutputType
  width?: number
  height?: number
  templates?: InfiniteBagItemTemplate[]
}

export interface OverlayExtConfig {
  /** 부착을 허용할 타겟 정형화 태그 필터 식 ((#A AND !#B) OR ...) */
  tagFilter?: TagFilterExpression
  /** 구버전 단일 태그 배열 (읽기 시 tagFilter로 승격) */
  targetTagFilter?: string[]
  /** 부착을 허용할 타겟 이름/설명 키워드 (비어있으면 무관) */
  targetLabelFilter?: string
  /** 부착 시 타겟의 설명란(roomItem: memo, roomMarker: text) 복사 여부 (기본 true) */
  copyDescription?: boolean
  /** 부착 시 타겟의 clickAction 속성 복사 여부 (기본 true) */
  copyClickAction?: boolean
  /** 부착 타겟 좌상단 대비 상대 X 오프셋 (그리드 칸 단위, 기본 0) */
  offsetX?: number
  /** 부착 타겟 좌상단 대비 상대 Y 오프셋 (그리드 칸 단위, 기본 0) */
  offsetY?: number
}

export interface TokenOwnerObjectHit {
  structId: string
  name: string
  kind: ExtensionObjectKind
  schemaId: string
  fieldKey: string
  isContainer: boolean
}

export interface StructFieldDef {
  key: string
  label: string
  targetType?: "token" | "struct"
  targetSchemaId?: string
  /** 컨테이너 슬롯일 때 물리적으로 감지를 허용할 보드 토큰 타입 (미지정 시 전체 허용) */
  allowedTypes?: BoardTokenType[]
  isContainer?: boolean
  /** 컨테이너 집계 방식: "token"(보드 토큰, 기본) | "struct"(소유 구조체 역추적) */
  containerTargetType?: "token" | "struct"
  /** containerTargetType === "struct" 일 때 필터링할 구조체 스키마 ID (빈 문자열/미지정 시 전체 스키마) */
  containerTargetSchemaId?: string
  /** 컨테이너 내부 정밀 배치/재정렬 규칙 */
  containerLayout?: ContainerLayoutConfig
  /** 컨테이너 위로 허용 토큰을 드롭·이동했을 때 즉시 자동 정렬 여부 */
  autoArrangeOnDrop?: boolean
  multiple?: boolean
  optional?: boolean
}

export interface BoardStructSchema {
  id: string
  name: string
  description?: string
  /** 빌트인 확장 오브젝트 종류 매핑 */
  builtinKind?: ExtensionObjectKind
  /** 이 스키마로 새 구조체를 만들 때 전체 연동 이동 기본 활성화 여부 */
  defaultSyncMovement?: boolean
  /** 소속된 모든 요소가 방에서 삭제되면 구조체도 자동으로 삭제할지 여부 */
  autoDeleteWhenEmpty?: boolean
  fields: StructFieldDef[]
}

export interface BoardStructPartRef {
  tokenId?: string
  tokenType?: BoardTokenType
  structId?: string
  lastLabel?: string
  lastImageUrl?: string
}

export type BoardStructPartValue = BoardStructPartRef | BoardStructPartRef[] | null

export interface BoardStructInstance {
  id: string
  schemaId: string
  /** 확장 오브젝트 종류 (미지정 구버전 데이터는 schemaId 기반으로 자동 판별) */
  kind?: ExtensionObjectKind
  name: string
  parts: Record<string, BoardStructPartValue>
  tags?: string[]
  /** true이면 소속 토큰 중 하나가 이동할 때 나머지 소속 토큰도 동일한 변위로 함께 이동 */
  syncMovement?: boolean
  /** 마커 패널로만 이루어진 오브젝트일 때 장면 전환으로 마커가 사라져도 삭제하지 않고 보존할지 여부 */
  persistent?: boolean
  /** 인스턴스별 빈 오브젝트 자동 삭제 오버라이드 (미지정 시 스키마 기본값 따름) */
  autoDeleteWhenEmpty?: boolean
  /** 컨테이너 오브젝트 인스턴스별 드롭 시 즉시 자동 정렬 활성화 여부 */
  autoArrangeOnDrop?: boolean
  /** 컨테이너 오브젝트 인스턴스별 허용 자식 토큰 타입 오버라이드 */
  allowedChildTypes?: BoardTokenType[]
  /** 컨테이너 오브젝트 인스턴스별 수용 자식 태그 필터 식 */
  childTagFilter?: TagFilterExpression
  /** 인스턴스별 컨테이너 레이아웃 오버라이드 (fieldKey -> ContainerLayoutConfig) */
  containerLayoutOverrides?: Record<string, ContainerLayoutConfig>
  /** 개별 확장 오브젝트(무한가방, 순서덱, 구독자, 플로팅텍스트, 오버레이 등) 전용 설정 슬롯 */
  extConfig?: Record<string, any>
  updatedAt?: number
}

export interface StructTemplateTokenSnapshot {
  type: BoardTokenType
  /** 기준점(원점) 대비 상대 좌표 (통일 그리드 단위: 1칸 = 24px) */
  dx: number
  dy: number
  width: number
  height: number
  z: number
  angle?: number
  /** 복원용 메타데이터 (roomItem/roomMarker 속성 또는 캐릭터 스냅샷) */
  payload: Record<string, any>
}

export interface StructTemplatePartSpec {
  fieldKey: string
  /** "clone"(토큰 복제) | "character_prompt"(소환 시 캐릭터 연결/복제/비움 선택) | "skip" */
  spawnMode: "clone" | "character_prompt" | "skip"
  tokens: StructTemplateTokenSnapshot[]
}

export interface BoardStructTemplate {
  id: string
  name: string
  schemaId: string
  kind?: ExtensionObjectKind
  tags?: string[]
  syncMovement?: boolean
  allowedChildTypes?: BoardTokenType[]
  childTagFilter?: TagFilterExpression
  containerLayoutOverrides?: Record<string, ContainerLayoutConfig>
  extConfig?: Record<string, any>
  parts: StructTemplatePartSpec[]
  createdAt: number
}

export interface TemplateCharacterSpawnChoice {
  mode: "link_existing" | "clone_new" | "leave_empty"
  existingCharacterId?: string
  moveExistingToSlot?: boolean
}

export interface SpawnStructFromTemplateOptions {
  name?: string
  originX: number
  originY: number
  characterChoices?: Record<string, TemplateCharacterSpawnChoice>
  applyTags?: boolean
}

export interface SpawnStructFromTemplateResult {
  structId: string
  createdTokenIds: string[]
  linkedTokenIds: string[]
}

export interface BoardStructStoreData {
  version: number
  schemas: BoardStructSchema[]
  structs: BoardStructInstance[]
  registeredTags?: string[]
  templates?: BoardStructTemplate[]
}

export interface ResolvedContainerStructHit {
  struct: BoardStructInstance
  schema: BoardStructSchema | null
  matchedTokens: BoardToken[]
}

export interface ResolvedPartItem {
  status: "active" | "offscene"
  ref: BoardStructPartRef
  token: BoardToken | null
  linkedStruct?: BoardStructInstance | null
  children: BoardToken[]
  childStructs: ResolvedContainerStructHit[]
}

export interface ResolvedStructPart {
  field: StructFieldDef
  status: "active" | "offscene" | "empty"
  ref: BoardStructPartRef | null
  token: BoardToken | null
  children: BoardToken[]
  childStructs: ResolvedContainerStructHit[]
  items: ResolvedPartItem[]
}

export interface ResolvedBoardStruct {
  struct: BoardStructInstance
  schema: BoardStructSchema | null
  parts: Record<string, ResolvedStructPart>
}

export interface HoveredTokenHit {
  token: BoardToken
  rect: { left: number; top: number; width: number; height: number }
}

export interface CloneBundleTokenItem {
  sourceTokenId: string
  kind: BoardTokenType
  data: Record<string, any>
  /** 번들 기준점(origin) 대비 그리드(1칸 = 24px) 단위 상대 좌표 */
  dx: number
  dy: number
}

export interface CloneBundleStructItem {
  sourceStructId: string
  schemaId: string
  kind: ExtensionObjectKind
  name: string
  parts: Record<string, BoardStructPartValue>
  tags?: string[]
  syncMovement?: boolean
  persistent?: boolean
  autoDeleteWhenEmpty?: boolean
  autoArrangeOnDrop?: boolean
  allowedChildTypes?: BoardTokenType[]
  childTagFilter?: TagFilterExpression
  containerLayoutOverrides?: Record<string, ContainerLayoutConfig>
  extConfig?: Record<string, any>
}

export interface CcfTokenBundle {
  kind: "ccfTokenBundle"
  items: CloneBundleTokenItem[]
  structs?: CloneBundleStructItem[]
}

export interface SpawnCloneBundleResult {
  createdTokenIds: string[]
  createdStructIds: string[]
  createdTokenCount: number
  createdStructCount: number
}

export type CcRes =
  | { id: string; type: "ccfolia:result"; ok: true; value: any }
  | { id: string; type: "ccfolia:result"; ok: false; error: string }

declare global {
  interface Window {
    webpackRequire: any
    __MY_REDUX: any
    ccfoliaAPI: any
    __CCFOLIA_MOD_CACHE__?: {
      fsId?: number
      dbId?: number
      selId?: number
      riaId?: number
      raId?: number
      appActionsId?: number
      deckActionsId?: number
      diceActionsId?: number
      noteActionsId?: number
      diceBotApiId?: number
    }
  }
}

