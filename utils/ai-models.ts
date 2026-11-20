import type { AiProviderId, AiSettings } from "./types"

export interface AiModelOption {
  id: string
  name: string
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
      { id: "gpt-5.5", name: "GPT-5.5" },
      { id: "gpt-6-luna", name: "GPT-6 Luna (경량/고속)" },
      { id: "gpt-6.1-sol", name: "GPT-6.1 Sol (균형형)" },
      { id: "gpt-6.2-astra", name: "GPT-6.2 Astra (고성능)" },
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
  }
]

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
