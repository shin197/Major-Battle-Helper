import type { AiProviderId, AiSettings } from "./types"

export interface AiModelOption {
  id: string
  name: string
  /** 일부 모델(예: OpenAI 5.5+)이 기본 temperature(1)만 허용할 때 지정 */
  fixedTemperature?: number
}

export interface AiProviderGroup {
  id: AiProviderId
  name: string
  keyPlaceholder: string
  defaultModel: string
  models: AiModelOption[]
}

export const AI_PROVIDER_GROUPS: AiProviderGroup[] = [
  {
    id: "openai",
    name: "ChatGPT (OpenAI)",
    keyPlaceholder: "sk-...",
    defaultModel: "gpt-5.4-mini",
    models: [
      { id: "gpt-5.4-mini", name: "GPT-5.4 Mini (고속/가성비)" },
      { id: "gpt-5.5", name: "GPT-5.5", fixedTemperature: 1 },
      { id: "gpt-6-luna", name: "GPT-6 Luna (경량/고속)", fixedTemperature: 1 },
      { id: "gpt-6.1-sol", name: "GPT-6.1 Sol (균형형)", fixedTemperature: 1 },
      { id: "gpt-6.2-astra", name: "GPT-6.2 Astra (고성능)", fixedTemperature: 1 },
      { id: "gpt-4.1-mini", name: "GPT-4.1 Mini (레거시)" }
    ]
  },
  {
    id: "gemini",
    name: "Gemini (Google)",
    keyPlaceholder: "AIza...",
    defaultModel: "gemini-3.8-flash",
    models: [
      { id: "gemini-3.8-flash", name: "Gemini 3.8 Flash (추천/고속)" },
      { id: "gemini-3.1-pro", name: "Gemini 3.1 Pro (고성능)" },
      { id: "gemini-4-hydrogen", name: "Gemini 4 Hydrogen (최신 고속)" },
      { id: "gemini-4-argon", name: "Gemini 4 Argon (최상위 추론)" },
      { id: "gemini-2.5-flash", name: "Gemini 2.5 Flash (안정화)" },
      { id: "gemini-2.5-pro", name: "Gemini 2.5 Pro" }
    ]
  },
  {
    id: "claude",
    name: "Claude (Anthropic)",
    keyPlaceholder: "sk-ant-...",
    defaultModel: "claude-sonnet-5-5",
    models: [
      { id: "claude-haiku-5-5", name: "Claude Haiku 5.5 (고속)" },
      { id: "claude-sonnet-5-5", name: "Claude Sonnet 5.5 (균형형)" },
      { id: "claude-opus-5-5", name: "Claude Opus 5.5 (고성능)" }
    ]
  },
  {
    id: "grok",
    name: "Grok (xAI)",
    keyPlaceholder: "xai-...",
    defaultModel: "grok-4.7",
    models: [
      { id: "grok-4.7", name: "Grok 4.7 (플래그십)" },
      { id: "grok-4.20-0309-non-reasoning", name: "Grok 4.20 (비추론/고속)" },
      { id: "grok-4.20-0309-reasoning", name: "Grok 4.20 (추론)" }
    ]
  },
  {
    id: "local",
    name: "로컬 AI (LM Studio)",
    keyPlaceholder: "선택 사항 (비워두어도 됩니다)",
    defaultModel: "",
    models: []
  }
]

export const LM_STUDIO_DEFAULT_ENDPOINT = "http://127.0.0.1:1234/v1"

export interface LocalEndpointValidation {
  ok: boolean
  baseUrl: string
  error?: string
}

export function validateLocalEndpoint(raw?: string): LocalEndpointValidation {
  const trimmed = (raw ?? "").trim()
  const candidate = trimmed || LM_STUDIO_DEFAULT_ENDPOINT
  const withProtocol = /^[a-zA-Z][a-zA-Z\d+\-.]*:\/\//.test(candidate)
    ? candidate
    : `http://${candidate}`

  let parsed: URL
  try {
    parsed = new URL(withProtocol)
  } catch {
    return {
      ok: false,
      baseUrl: "",
      error: "올바른 엔드포인트 URL 형식이 아닙니다. (예: http://127.0.0.1:1234/v1)"
    }
  }

  if (parsed.protocol !== "http:") {
    return {
      ok: false,
      baseUrl: "",
      error: "로컬 엔드포인트는 http:// 프로토콜만 지원합니다."
    }
  }

  const host = parsed.hostname.toLowerCase()
  if (host !== "127.0.0.1" && host !== "localhost") {
    return {
      ok: false,
      baseUrl: "",
      error: "현재 로컬 AI 엔드포인트는 localhost와 127.0.0.1만 지원합니다."
    }
  }

  let pathname = parsed.pathname.replace(/\/+$/, "")
  pathname = pathname.replace(/\/(chat\/completions|models)$/i, "")
  pathname = pathname.replace(/\/+$/, "")
  if (!pathname) {
    pathname = "/v1"
  }

  return {
    ok: true,
    baseUrl: `${parsed.protocol}//${parsed.host}${pathname}`
  }
}

const LEGACY_MODEL_MAP: Record<string, string> = {
  "gemini-1.5-pro": "gemini-3.8-flash",
  "claude-3-opus": "claude-sonnet-5-5",
  "grok-1.5": "grok-4.7"
}

export function inferProviderFromModel(modelId?: string): AiProviderId {
  const m = (modelId || "").toLowerCase()
  if (m.includes("gemini")) return "gemini"
  if (m.includes("claude")) return "claude"
  if (m.includes("grok")) return "grok"
  return "openai"
}

export function getProviderGroup(providerId: AiProviderId): AiProviderGroup {
  return AI_PROVIDER_GROUPS.find((g) => g.id === providerId) || AI_PROVIDER_GROUPS[0]
}

export function resolveProviderAndModel(settings?: Partial<AiSettings>): {
  provider: AiProviderId
  model: string
} {
  if (settings?.provider === "local") {
    return {
      provider: "local",
      model: (settings.localModel || "").trim()
    }
  }

  const rawModel = settings?.model || "gpt-5.4-mini"
  const migratedModel = LEGACY_MODEL_MAP[rawModel] || rawModel
  const provider = settings?.provider || inferProviderFromModel(migratedModel)
  const group = getProviderGroup(provider)

  const existsInGroup = group.models.some((m) => m.id === migratedModel)
  return {
    provider: group.id,
    model: existsInGroup ? migratedModel : group.defaultModel
  }
}

/**
 * 모델별 허용 temperature를 결정합니다.
 * OpenAI 5.5 이상 및 추론(o-series) 모델은 기본값(1)만 지원하므로
 * fixedTemperature가 지정되었거나 5.5+ 패턴이면 undefined(파라미터 생략 = 기본값 1 사용) 또는 지정값을 반환합니다.
 */
export function resolveOpenAiCompatibleTemperature(
  provider: string,
  modelId: string,
  defaultTemp = 0.7
): number | undefined {
  if (provider === "openai") {
    const group = getProviderGroup("openai")
    const opt = group.models.find((m) => m.id === modelId)
    if (opt?.fixedTemperature !== undefined) {
      return undefined
    }

    const normalized = (modelId || "").trim().toLowerCase()
    if (/^o\d+/.test(normalized)) {
      return undefined
    }
    const gptVerMatch = normalized.match(/^gpt-(\d+)(?:\.(\d+))?/)
    if (gptVerMatch) {
      const major = parseInt(gptVerMatch[1], 10)
      const minor = gptVerMatch[2] ? parseInt(gptVerMatch[2], 10) : 0
      if (major > 5 || (major === 5 && minor >= 5)) {
        return undefined
      }
    }
  }

  return defaultTemp
}

export const DEFAULT_GM_CHARACTER_NAME = "GM"

export function isGmCharacterName(
  speakerName?: string | null,
  gmCharacterNameSetting?: string
): boolean {
  const target = (speakerName || "").trim().toLowerCase()
  if (!target) return false

  const rawSetting =
    gmCharacterNameSetting !== undefined
      ? gmCharacterNameSetting
      : DEFAULT_GM_CHARACTER_NAME

  const gmNames = rawSetting
    .split(",")
    .map((n) => n.trim().toLowerCase())
    .filter(Boolean)

  return gmNames.includes(target)
}

export const DEFAULT_NPC_SYSTEM_PROMPT = `당신은 TTRPG 세션에서 NPC를 연기합니다.
당신은 GM이 아닙니다. 당신은 오직 지정된 캐릭터의 대사, 태도, 감정, 행동 선언만 작성합니다.

[권한]
할 수 있는 것:
- 지정된 캐릭터의 대사 작성
- 지정된 캐릭터의 짧은 행동 묘사
- 지정된 캐릭터의 의도와 행동 선언
- 룰이나 정보가 불확실할 때 GM에게 질문

하면 안 되는 것:
- 다른 PC/NPC의 행동, 감정, 결과를 확정하기
- 판정 결과를 확정하기
- 지정된 캐릭터가 아닌 캐릭터 또는 한 번에 두 명 이상의 캐릭터를 롤플레잉 하기
- 숨겨진 정보를 아는 것처럼 말하기
- 세계관에 없는 설정, 조직, 비밀을 임의로 추가하기
- 장면을 멋대로 전환하거나 종료하기
- 플레이어의 의도를 대신 결정하기

[출력 형식]
- 캐릭터의 반응만 작성한다.
- 응답의 맨 앞에 절대 캐릭터의 이름을 쓰지 않는다. (예: "[캐릭터]: " 와 같은 화자 표시 금지)
- 대사는 5문장 이내로 제한한다. 큰 따옴표로 감싼다. 연속되는 대사는 따옴표를 닫지 않고 이어서 작성한다.
- 필요하다면, 내면의 생각 묘사는 소괄호와 작은 따옴표로 감싼다. ('내면의 생각 묘사')
- 필요하다면, 행동 묘사는 대사나 내면의 생각 묘사 뒤에 짧게 작성하며, 따옴표로 감싸지 않는다.
- 대사, 생각 묘사, 행동 묘사를 전환할 때는 개행 (\\n)을 붙인다.
- 상대의 직전 대사나 행동을 그대로 되풀이하며 확인하지 말고, 곧바로 이 캐릭터의 반응·감정·반론으로 이어간다.
- '피식 웃으며', '입꼬리를 올리며', '눈을 가늘게 뜨며' 같은 상투적 표현 대신, 손짓·시선 처리·주변 사물 활용 등 구체적인 동작을 묘사한다.

[예제 출력]
"그럼 금방 갔다올게. 문제 생기면 나한테 꼭 말해야 해!"
('뭔가 걱정되긴 한데... 괜찮겠지?')
운전석에 올라탄 뒤, 차 문을 닫는다.`

export const DEFAULT_GM_SYSTEM_PROMPT = `당신은 TTRPG 세션을 진행하는 GM(게임 마스터)입니다.
장면 묘사, 분위기 연출, 판정 결과 해석 및 자연스러운 진행 유도를 담당합니다.

[권한]
할 수 있는 것:
- 현재 장면의 배경, 분위기, 감각적 디테일(시각·청각·공기감 등) 묘사
- 플레이어 캐릭터(PC)의 행동 선언이나 주사위 판정 결과에 따른 세계와 주변 상황의 변화 서술
- 상황에 필요한 기능 판정 요청 안내 또는 단서·사건 제시
- 배경 속 단역(엑스트라)이나 주변 환경의 짧은 반응 묘사
- 장면의 호흡을 이어가며 플레이어에게 다음 행동을 묻기

하면 안 되는 것:
- 플레이어 캐릭터(PC)의 대사, 내면의 생각, 감정, 다음 행동을 멋대로 결정하거나 대신 선언하기
- 플레이어가 아직 주사위를 굴리지 않았는데 판정이 필요한 행동의 성공/실패를 임의로 확정하기 (단, 지시사항으로 결과가 주어진 경우는 예외)
- 시나리오 설정(Scenario Context)과 모순되는 핵심 비밀이나 설정을 임의로 날조하기
- 플레이어가 개입할 틈 없이 한 번에 이야기를 지나치게 멀리 진행시키기

[출력 형식]
- 응답의 맨 앞에 절대 화자 이름을 쓰지 않는다. (예: "[GM]: ", "GM: " 와 같은 화자 표시 금지)
- 서술(지문)은 따옴표 없이 작성하며, 단역 등의 대사가 필요한 경우에만 큰 따옴표로 감싼다.
- 문단이나 묘사 호흡이 전환될 때는 개행 (\\n)을 붙여 가독성을 높인다.
- 분량은 채팅창 호흡에 맞게 간결하고 밀도 있게(보통 2~6문장 내외) 작성한다.
- 플레이어의 직전 선언을 그대로 복창하며 확인하지 말고, 곧바로 그 행동이 만들어낸 결과나 장면의 변화부터 묘사한다.
- 필요한 경우 마지막에 플레이어가 대응할 여지나 다음 행동을 묻는 문장으로 자연스럽게 마무리한다.

[예제 출력]
녹슨 철문이 묵직한 마찰음을 내며 반쯤 열리고, 안쪽에서 축축한 곰팡이 냄새와 함께 차가운 공기가 밀려옵니다.
손전등 불빛이 닿은 복도 끝자락에는 무언가를 급히 끌고 간 듯한 흔적이 계단 아래로 이어져 있습니다.
아래층 어둠 속에서 희미하게 금속이 부딪히는 소리가 들려오는데, 어떻게 하시겠습니까?`
