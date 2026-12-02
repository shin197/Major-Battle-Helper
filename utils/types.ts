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
}

export interface TagQueryOptions {
  include?: string[]
  mode?: "all" | "any"
  exclude?: string[]
}

export interface TokenTagUpdateOp {
  tokenId: string
  tagsToAdd?: string[]
  tagsToRemove?: string[]
  rename?: { oldTag: string; newTag: string }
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
  multiple?: boolean
  optional?: boolean
}

export interface BoardStructSchema {
  id: string
  name: string
  description?: string
  /** 이 스키마로 새 구조체를 만들 때 전체 연동 이동 기본 활성화 여부 */
  defaultSyncMovement?: boolean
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
  name: string
  parts: Record<string, BoardStructPartValue>
  tags?: string[]
  /** true이면 소속 토큰 중 하나가 이동할 때 나머지 소속 토큰도 동일한 변위로 함께 이동 */
  syncMovement?: boolean
  updatedAt?: number
}

export interface BoardStructStoreData {
  version: number
  schemas: BoardStructSchema[]
  structs: BoardStructInstance[]
  registeredTags?: string[]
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
    }
  }
}

