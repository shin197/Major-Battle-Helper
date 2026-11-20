// background.ts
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
  systemPrompt: string
  chatHistory: AiChatMessage[]
  activeCharacterName?: string
  geminiSafetyOff?: boolean
}

function normalizeChatTurns(
  chatHistory: AiChatMessage[]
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
    normalized.push({ role: "user", content: "(장면에 맞는 대사와 행동을 작성해주세요.)" })
  } else if (normalized[normalized.length - 1].role === "assistant") {
    normalized.push({ role: "user", content: "(이어서 해당 캐릭터의 다음 반응이나 대사를 작성해주세요.)" })
  }

  return normalized
}

function stripSpeakerPrefix(reply: string, activeCharacterName?: string): string {
  let cleaned = reply.trim()
  // 1. [아무이름]: 패턴 제거 (예: [메튜]: "안녕")
  cleaned = cleaned.replace(/^\[[^\n\]]+\]\s*:\s*/, "")
  // 2. 활성화된 캐릭터명: 패턴 제거 (예: 메튜: "안녕")
  if (activeCharacterName) {
    const escaped = activeCharacterName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
    const nameRegex = new RegExp(`^${escaped}\\s*:\\s*`, "i")
    cleaned = cleaned.replace(nameRegex, "")
  }
  return cleaned.trim()
}

async function callOpenAiCompatible(
  endpoint: string,
  apiKey: string,
  model: string,
  systemPrompt: string,
  chatHistory: AiChatMessage[],
  providerLabel: string
): Promise<string> {
  const messages: Array<{ role: string; content: string }> = []
  if (systemPrompt) {
    messages.push({ role: "system", content: systemPrompt })
  }
  for (const m of normalizeChatTurns(chatHistory)) {
    messages.push({ role: m.role, content: m.content })
  }

  const response = await fetch(endpoint, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`
    },
    body: JSON.stringify({
      model,
      messages,
      temperature: 0.7
    })
  })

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
  chatHistory: AiChatMessage[]
): Promise<string> {
  const messages = normalizeChatTurns(chatHistory)

  const body: Record<string, any> = {
    model,
    max_tokens: 1024,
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
  geminiSafetyOff = true
): Promise<string> {
  const normalized = normalizeChatTurns(chatHistory)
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
    systemPrompt,
    chatHistory,
    activeCharacterName,
    geminiSafetyOff
  } = payload

  if (!apiKey) {
    throw new Error("API 키가 등록되어 있지 않습니다.")
  }

  let rawReply = ""
  if (provider === "gemini") {
    rawReply = await callGemini(apiKey, model, systemPrompt, chatHistory, geminiSafetyOff ?? true)
  } else if (provider === "claude") {
    rawReply = await callAnthropic(apiKey, model, systemPrompt, chatHistory)
  } else if (provider === "grok") {
    rawReply = await callOpenAiCompatible(
      "https://api.x.ai/v1/chat/completions",
      apiKey,
      model,
      systemPrompt,
      chatHistory,
      "Grok"
    )
  } else {
    rawReply = await callOpenAiCompatible(
      "https://api.openai.com/v1/chat/completions",
      apiKey,
      model,
      systemPrompt,
      chatHistory,
      "OpenAI"
    )
  }

  return stripSpeakerPrefix(rawReply, activeCharacterName)
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.type !== "AI_GENERATE_REPLY") return false

  handleAiGenerateReply(msg.payload as AiGeneratePayload)
    .then((reply) => sendResponse({ ok: true, reply }))
    .catch((err: any) =>
      sendResponse({ ok: false, error: err?.message || "AI 제안에 실패했습니다." })
    )

  return true
})
