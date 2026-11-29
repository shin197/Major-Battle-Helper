// background.ts
import {
  resolveOpenAiCompatibleTemperature,
  validateLocalEndpoint
} from "~utils/ai-models"

chrome.runtime.onMessage.addListener((msg, sender) => {
  if (msg.type === "SET_BADGE") {
    chrome.action.setBadgeBackgroundColor({ color: msg.bg || "#4caf50" })
    chrome.action.setBadgeText({
      text: msg.text ?? "",
      tabId: sender.tab?.id // 탭별 배지 → 전체라면 tabId 생략
    })
  }

  if (msg.type === "CLEAR_BADGE") {
    chrome.action.setBadgeText({ text: "", tabId: sender.tab?.id })
  }
})

chrome.runtime.onMessage.addListener((msg, sender) => {
  if (msg.type === "LOG_CHARS") {
    chrome.tabs.sendMessage(
      sender.tab!.id!,
      { type: "GET_CHARACTERS" },
      (chars) => {
        console.table(chars)
      }
    )
  }
})

export interface AiChatMessage {
  role: "system" | "user" | "assistant"
  content: string
  name?: string
}

export interface AiGeneratePayload {
  provider: string
  apiKey: string
  model: string
  localEndpoint?: string
  systemPrompt: string
  chatHistory: AiChatMessage[]
  activeCharacterName?: string
  isGm?: boolean
  geminiSafetyOff?: boolean
}

function normalizeChatTurns(
  chatHistory: AiChatMessage[],
  isGm = false
): Array<{ role: "user" | "assistant"; content: string }> {
  const normalized: Array<{ role: "user" | "assistant"; content: string }> = []
  for (const m of chatHistory) {
    if (m.role !== "user" && m.role !== "assistant") continue
    const text = (m.content || "").trim()
    if (!text) continue
    const prev = normalized[normalized.length - 1]
    if (prev && prev.role === m.role) {
      prev.content += `\n${text}`
    } else {
      normalized.push({ role: m.role, content: text })
    }
  }

  // Claude/Gemini 등 멀티턴 규격 호환: 첫 턴과 마지막 턴이 user가 되도록 보정
  if (normalized.length > 0 && normalized[0].role === "assistant") {
    normalized.unshift({ role: "user", content: "(이전 장면에서 대화가 이어집니다.)" })
  }
  if (normalized.length === 0) {
    normalized.push({
      role: "user",
      content: isGm
        ? "(시나리오와 지시사항에 맞춰 장면을 서술해주세요.)"
        : "(장면에 맞는 대사와 행동을 작성해주세요.)"
    })
  } else if (normalized[normalized.length - 1].role === "assistant") {
    normalized.push({
      role: "user",
      content: isGm
        ? "(앞선 서술에 이어서 다음 장면 묘사나 진행을 작성해주세요.)"
        : "(이어서 해당 캐릭터의 다음 반응이나 대사를 작성해주세요.)"
    })
  }

  return normalized
}

function stripThinkTags(reply: string): string {
  let cleaned = reply
  // 1. <think>...</think> 블록 제거
  cleaned = cleaned.replace(/<think\b[^>]*>[\s\S]*?<\/think>/gi, "")
  // 2. 프롬프트 템플릿에 여는 <think>가 포함되어 사고 과정 + </think> 형태로 시작하는 경우 제거
  if (/<\/think>/i.test(cleaned)) {
    cleaned = cleaned.replace(/^[\s\S]*?<\/think>/i, "")
  }
  // 3. 닫히지 않은 <think> 이후 텍스트 제거
  cleaned = cleaned.replace(/<think\b[^>]*>[\s\S]*$/gi, "")
  return cleaned.trim()
}

function stripSpeakerPrefix(
  reply: string,
  activeCharacterName?: string,
  isGm = false
): string {
  let cleaned = stripThinkTags(reply)
  // 1. [아무이름]: 패턴 제거 (예: [메튜]: "안녕")
  cleaned = cleaned.replace(/^\[[^\n\]]+\]\s*:\s*/, "")
  // 2. 활성화된 캐릭터명: 패턴 제거 (예: 메튜: "안녕")
  if (activeCharacterName) {
    const escaped = activeCharacterName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
    const nameRegex = new RegExp(`^${escaped}\\s*:\\s*`, "i")
    cleaned = cleaned.replace(nameRegex, "")
  }
  if (isGm) {
    cleaned = cleaned.replace(/^GM\s*:\s*/i, "")
  }
  return cleaned.trim()
}

async function fetchLocalModelIds(baseUrl: string, apiKey?: string): Promise<string[]> {
  const headers: Record<string, string> = {}
  if (apiKey) {
    headers.Authorization = `Bearer ${apiKey}`
  }

  let response: Response
  try {
    response = await fetch(`${baseUrl}/models`, {
      method: "GET",
      headers
    })
  } catch {
    throw new Error(
      "LM Studio 서버에 연결할 수 없습니다. Local Server 실행 여부와 CORS 허용(Enable CORS) 설정을 확인해주세요."
    )
  }

  if (!response.ok) {
    throw new Error(`LM Studio 모델 목록 조회 실패 (HTTP ${response.status})`)
  }

  const data = await response.json().catch(() => ({}))
  const list = Array.isArray(data?.data) ? data.data : []
  return list
    .map((item: any) => (typeof item?.id === "string" ? item.id.trim() : ""))
    .filter(Boolean)
}

async function callOpenAiCompatible(
  endpoint: string,
  apiKey: string,
  model: string,
  systemPrompt: string,
  chatHistory: AiChatMessage[],
  providerLabel: string,
  isGm = false,
  providerId = "openai"
): Promise<string> {
  const messages: Array<{ role: string; content: string }> = []
  if (systemPrompt) {
    messages.push({ role: "system", content: systemPrompt })
  }
  for (const m of normalizeChatTurns(chatHistory, isGm)) {
    messages.push({ role: m.role, content: m.content })
  }

  const sendRequest = async (temperature?: number) => {
    const body: Record<string, any> = {
      model,
      messages
    }
    if (temperature !== undefined) {
      body.temperature = temperature
    }

    const headers: Record<string, string> = {
      "Content-Type": "application/json"
    }
    if (apiKey) {
      headers.Authorization = `Bearer ${apiKey}`
    }

    try {
      return await fetch(endpoint, {
        method: "POST",
        headers,
        body: JSON.stringify(body)
      })
    } catch (err: any) {
      if (providerId === "local") {
        throw new Error(
          "LM Studio 서버에 연결할 수 없습니다. Local Server 실행 여부와 CORS 허용(Enable CORS) 설정을 확인해주세요."
        )
      }
      throw err
    }
  }

  const initialTemp = resolveOpenAiCompatibleTemperature(providerId, model, 0.7)
  let response = await sendRequest(initialTemp)

  // 미등록 모델 등이 temperature 커스텀 값을 거부(400)할 경우 temperature를 생략해 1회 재시도
  if (!response.ok && response.status === 400 && initialTemp !== undefined) {
    const errorData = await response.json().catch(() => ({}))
    const errMsg = String(errorData.error?.message || "")
    if (errMsg.toLowerCase().includes("temperature")) {
      response = await sendRequest(undefined)
    } else {
      throw new Error(errMsg || `${providerLabel} API Error: ${response.status}`)
    }
  }

  if (!response.ok) {
    const errorData = await response.json().catch(() => ({}))
    throw new Error(errorData.error?.message || `${providerLabel} API Error: ${response.status}`)
  }

  const data = await response.json()
  return data.choices?.[0]?.message?.content || ""
}

async function callAnthropic(
  apiKey: string,
  model: string,
  systemPrompt: string,
  chatHistory: AiChatMessage[],
  isGm = false
): Promise<string> {
  const messages = normalizeChatTurns(chatHistory, isGm)

  const body: Record<string, any> = {
    model,
    max_tokens: isGm ? 2048 : 1024,
    temperature: 0.7,
    messages
  }
  if (systemPrompt) {
    body.system = systemPrompt
  }

  const response = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-api-key": apiKey,
      "anthropic-version": "2023-06-01"
    },
    body: JSON.stringify(body)
  })

  if (!response.ok) {
    const errorData = await response.json().catch(() => ({}))
    throw new Error(errorData.error?.message || `Claude API Error: ${response.status}`)
  }

  const data = await response.json()
  return (data.content || [])
    .filter((b: any) => b.type === "text")
    .map((b: any) => b.text || "")
    .join("")
}

async function callGemini(
  apiKey: string,
  model: string,
  systemPrompt: string,
  chatHistory: AiChatMessage[],
  geminiSafetyOff = true,
  isGm = false
): Promise<string> {
  const normalized = normalizeChatTurns(chatHistory, isGm)
  const contents = normalized.map((m) => ({
    role: m.role === "assistant" ? "model" : "user",
    parts: [{ text: m.content }]
  }))

  const body: Record<string, any> = {
    contents,
    generationConfig: { temperature: 0.7 }
  }
  if (systemPrompt) {
    body.systemInstruction = { parts: [{ text: systemPrompt }] }
  }
  if (geminiSafetyOff) {
    body.safetySettings = [
      { category: "HARM_CATEGORY_HARASSMENT", threshold: "BLOCK_NONE" },
      { category: "HARM_CATEGORY_HATE_SPEECH", threshold: "BLOCK_NONE" },
      { category: "HARM_CATEGORY_SEXUALLY_EXPLICIT", threshold: "BLOCK_NONE" },
      { category: "HARM_CATEGORY_DANGEROUS_CONTENT", threshold: "BLOCK_NONE" }
    ]
  }

  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`
  const response = await fetch(endpoint, {
    method: "POST",
    headers: {
      "Content-Type": "application/json"
    },
    body: JSON.stringify(body)
  })

  if (!response.ok) {
    const errorData = await response.json().catch(() => ({}))
    throw new Error(errorData.error?.message || `Gemini API Error: ${response.status}`)
  }

  const data = await response.json()
  const blockReason = data.promptFeedback?.blockReason || data.candidates?.[0]?.finishReason
  const parts = data.candidates?.[0]?.content?.parts || []
  const answerParts = parts.filter((p: any) => !p.thought && typeof p.text === "string")
  const text = (answerParts.length > 0 ? answerParts : parts)
    .map((p: any) => p.text || "")
    .join("")

  if (!text && blockReason && blockReason !== "STOP") {
    throw new Error(`Gemini 응답이 차단되었습니다 (${blockReason}).`)
  }
  return text
}

async function handleAiGenerateReply(payload: AiGeneratePayload): Promise<string> {
  const {
    provider,
    apiKey,
    model,
    localEndpoint,
    systemPrompt,
    chatHistory,
    activeCharacterName,
    isGm,
    geminiSafetyOff
  } = payload

  if (provider !== "local" && !apiKey) {
    throw new Error("API 키가 등록되어 있지 않습니다.")
  }

  let rawReply = ""
  if (provider === "local") {
    const validated = validateLocalEndpoint(localEndpoint)
    if (!validated.ok) {
      throw new Error(validated.error)
    }
    let targetModel = (model || "").trim()
    if (!targetModel) {
      const availableModels = await fetchLocalModelIds(validated.baseUrl, apiKey)
      if (availableModels.length === 0) {
        throw new Error(
          "LM Studio에서 사용 가능한 모델을 찾지 못했습니다. 모델을 먼저 로드해주세요."
        )
      }
      targetModel = availableModels[0]
    }
    rawReply = await callOpenAiCompatible(
      `${validated.baseUrl}/chat/completions`,
      apiKey,
      targetModel,
      systemPrompt,
      chatHistory,
      "LM Studio",
      !!isGm,
      "local"
    )
  } else if (provider === "gemini") {
    rawReply = await callGemini(
      apiKey,
      model,
      systemPrompt,
      chatHistory,
      geminiSafetyOff ?? true,
      !!isGm
    )
  } else if (provider === "claude") {
    rawReply = await callAnthropic(apiKey, model, systemPrompt, chatHistory, !!isGm)
  } else if (provider === "grok") {
    rawReply = await callOpenAiCompatible(
      "https://api.x.ai/v1/chat/completions",
      apiKey,
      model,
      systemPrompt,
      chatHistory,
      "Grok",
      !!isGm,
      "grok"
    )
  } else {
    rawReply = await callOpenAiCompatible(
      "https://api.openai.com/v1/chat/completions",
      apiKey,
      model,
      systemPrompt,
      chatHistory,
      "OpenAI",
      !!isGm,
      "openai"
    )
  }

  const cleanedReply = stripSpeakerPrefix(rawReply, activeCharacterName, !!isGm)
  if (!cleanedReply && /<\/?think/i.test(rawReply)) {
    throw new Error(
      "AI 응답에 사고 과정(<think>)만 출력되고 실제 대사가 생성되지 않았습니다."
    )
  }
  return cleanedReply
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.type === "AI_FETCH_LOCAL_MODELS") {
    const validated = validateLocalEndpoint(msg.payload?.localEndpoint)
    if (!validated.ok) {
      sendResponse({ ok: false, error: validated.error })
      return false
    }
    fetchLocalModelIds(validated.baseUrl, msg.payload?.apiKey || "")
      .then((models) =>
        sendResponse({
          ok: true,
          models,
          normalizedEndpoint: validated.baseUrl
        })
      )
      .catch((err: any) =>
        sendResponse({
          ok: false,
          error: err?.message || "로컬 모델 목록을 불러오지 못했습니다."
        })
      )
    return true
  }

  if (msg?.type !== "AI_GENERATE_REPLY") return false

  handleAiGenerateReply(msg.payload as AiGeneratePayload)
    .then((reply) => sendResponse({ ok: true, reply }))
    .catch((err: any) =>
      sendResponse({ ok: false, error: err?.message || "AI 제안에 실패했습니다." })
    )

  return true
})
