import { ccf } from "~core/isolated/ccfolia-api"
import { getAiContextProviders } from "~core/plugin-hooks"
import {
  DEFAULT_GM_SYSTEM_PROMPT,
  DEFAULT_NPC_SYSTEM_PROMPT,
  getProviderGroup,
  isGmCharacterName,
  resolveProviderAndModel,
  validateLocalEndpoint
} from "~utils/ai-models"
import { getCurrentCharacterNameInput } from "~utils/elements"
import type { AiSettings } from "~utils/types"
import { setNativeValue } from "~utils/utils"

const DEFAULT_BTN_TITLE = "AI 대사/진행 제안 (클릭)"

export async function initAiChatBtn() {
  let undoHint = ""
  let isGenerating = false

  const handleAiClick = async (btn: HTMLButtonElement, textarea: HTMLTextAreaElement) => {
    if (isGenerating) return
    isGenerating = true

    // If it's undo mode
    if (btn.getAttribute("data-mode") === "undo") {
      setNativeValue(textarea, undoHint)
      btn.innerHTML = "✨"
      btn.setAttribute("data-mode", "generate")
      btn.title = DEFAULT_BTN_TITLE
      isGenerating = false
      return
    }

    const currentText = textarea.value.trim()

    // Store for undo
    undoHint = textarea.value

    btn.innerHTML = "⏳"
    btn.title = "AI가 생각 중입니다..."
    btn.style.cursor = "wait"

    try {
      const state = await ccf.getReduxState()
      const roomId = state.app?.state?.roomId
      if (!roomId) throw new Error("방에 접속해 있지 않습니다.")

      const getSettings = () => new Promise<Partial<AiSettings>>((resolve) => {
        chrome.storage.local.get("ai_settings_global", (res) => {
          resolve((res["ai_settings_global"] as AiSettings) || {})
        })
      })

      const settings = await getSettings()

      const { provider, model } = resolveProviderAndModel(settings)
      const providerLabel = getProviderGroup(provider).name

      const apiKey =
        provider === "openai"
          ? settings.apiKeys?.["openai"] || settings.apiKey || ""
          : settings.apiKeys?.[provider] || ""
      if (provider !== "local" && !apiKey) {
        throw new Error(`설정에서 ${providerLabel} API 키를 먼저 등록해주세요.`)
      }

      let localEndpoint: string | undefined
      if (provider === "local") {
        const validated = validateLocalEndpoint(settings.localEndpoint)
        if (!validated.ok) {
          throw new Error(validated.error)
        }
        localEndpoint = validated.baseUrl
      }

      // 캐릭터 시트가 없어 팔레트 버튼이 비활성화된 상태에서도 화자 이름을 정확히 가져옵니다.
      const domSpeakerName =
        getCurrentCharacterNameInput()?.value ??
        document.querySelector<HTMLInputElement>(
          '#root .MuiDrawer-docked form input[name="name"]'
        )?.value
      const reduxSpeakerName = state.app?.state?.roomChatName
      const activeCharacterName = (
        (domSpeakerName !== undefined ? domSpeakerName : reduxSpeakerName) || ""
      ).trim()

      const isGmMode = isGmCharacterName(
        activeCharacterName,
        settings.gmCharacterName
      )

      const basePrompt = isGmMode
        ? settings.gmSystemPrompt || DEFAULT_GM_SYSTEM_PROMPT
        : settings.systemPrompt || DEFAULT_NPC_SYSTEM_PROMPT

      const speakerLabel = activeCharacterName || "지정된 캐릭터"
      const hint = isGmMode
        ? currentText
          ? `다음은 실제 마스터(사용자)가 이번 진행을 위해 전달하는 장면 지시사항, 판정 가이드 또는 서술 초안입니다. 이 의도를 살려서 분위기에 맞게 서술해주세요:\n${currentText}`
          : `현재 대화 흐름과 주사위 판정 결과를 바탕으로, GM으로서 이어지는 장면 묘사나 진행을 분위기에 맞게 작성해주세요.`
        : currentText
          ? `다음은 당신이 연기할 캐릭터인 '${speakerLabel}'에게 GM이 전달하는 힌트 또는 대사 예시입니다. 이 의도를 살려서 분위기에 맞게 창작해보세요:\n${currentText}`
          : `당신이 연기할 캐릭터는 '${speakerLabel}'입니다. 분위기에 맞게 창작해주세요.`

      // Fetch recent valid messages & CCFolia context in parallel (no apiKey sent to MAIN world)
      const historyCount = settings.historyCount ?? 30
      const promptWithHint = hint ? `${basePrompt}\n\n${hint}` : basePrompt

      const [recentMessages, ctx] = await Promise.all([
        ccf.messages.getRecentMessages(historyCount),
        ccf.ai.getContext(promptWithHint, {
          isGm: isGmMode,
          characterNameOverride: activeCharacterName
        })
      ])

      const targetCharName = (
        activeCharacterName ||
        ctx.activeCharacterName ||
        ""
      ).trim()

      const extraAiSections: string[] = []
      for (const providerHook of getAiContextProviders()) {
        try {
          const section = await providerHook.provide({
            isGm: isGmMode,
            activeCharacterName: targetCharName,
            roomId
          })
          if (section && section.trim()) {
            extraAiSections.push(section.trim())
          }
        } catch (err) {
          console.warn(
            `[BattleHelper] AI context provider '${providerHook.id}' failed:`,
            err
          )
        }
      }
      const finalSystemPrompt =
        extraAiSections.length > 0
          ? `${ctx.finalSystemPrompt}\n\n${extraAiSections.join("\n\n")}`
          : ctx.finalSystemPrompt

      // 현재 발화자(NPC 또는 GM)의 과거 발언만 assistant 턴으로 분리하고,
      // 주사위 판정 결과는 내부 플래그를 제외하고 extend.roll.result 텍스트만 전달합니다.
      const chatHistory: Array<{ role: "user" | "assistant"; content: string }> = []
      for (const msg of recentMessages) {
        const rawText = (msg.text || "").trim()
        const rollResult =
          typeof msg.extend?.roll?.result === "string"
            ? msg.extend.roll.result.trim()
            : ""
        if (!rawText && !rollResult) continue

        const isTargetSpeaker =
          msg.type !== "system" &&
          targetCharName.length > 0 &&
          (msg.name || "").trim() === targetCharName

        if (isTargetSpeaker) {
          if (rawText) {
            chatHistory.push({
              role: "assistant",
              content: rawText
            })
          }
          if (rollResult) {
            chatHistory.push({
              role: "user",
              content: `[System - ${targetCharName} 주사위 결과]: ${rollResult}`
            })
          }
        } else {
          const speaker = msg.type === "system" ? "System" : (msg.name || "Unknown")
          const body =
            rawText && rollResult
              ? `${rawText}\n[주사위 결과: ${rollResult}]`
              : rawText || `[주사위 결과: ${rollResult}]`
          chatHistory.push({
            role: "user",
            content: `[${speaker}]: ${body}`
          })
        }
      }

      console.log(promptWithHint)

      console.log(ctx.finalSystemPrompt)

      const reply = await new Promise<string>((resolve, reject) => {
        chrome.runtime.sendMessage(
          {
            type: "AI_GENERATE_REPLY",
            payload: {
              provider,
              apiKey,
              model,
              localEndpoint,
              systemPrompt: finalSystemPrompt,
              chatHistory,
              activeCharacterName: targetCharName,
              isGm: isGmMode,
              geminiSafetyOff: settings.geminiSafetyOff ?? true
            }
          },
          (res) => {
            if (chrome.runtime.lastError) {
              reject(new Error(chrome.runtime.lastError.message))
              return
            }
            if (!res?.ok) {
              reject(new Error(res?.error || "AI 제안에 실패했습니다."))
              return
            }
            resolve(res.reply || "")
          }
        )
      })

      setNativeValue(textarea, reply)

      // Turn into Undo button
      btn.innerHTML = "↩️"
      btn.setAttribute("data-mode", "undo")
      btn.title = "AI 제안 되돌리기"

    } catch (err: any) {
      console.error("[BattleHelper AI]", err)
      alert(err.message || "AI 제안에 실패했습니다.")
      btn.innerHTML = "✨"
      btn.title = DEFAULT_BTN_TITLE
    } finally {
      btn.style.cursor = "pointer"
      isGenerating = false
    }
  }

  const injectBtn = () => {
    // 코코포리아 채팅 폼 영역 내의 전송 버튼들을 찾습니다.
    const sendWrappers = Array.from(document.querySelectorAll('#root .MuiDrawer-docked form button[type="submit"]'))

    for (const sendBtn of sendWrappers) {
      const wrapper = sendBtn.parentElement
      if (!wrapper || wrapper.querySelector(".mb-ai-btn")) continue

      // 전역 채팅 입력칸(textarea)을 찾습니다.
      const textarea = document.querySelector('textarea[name="text"]') as HTMLTextAreaElement
      if (!textarea) continue

      const aiBtn = document.createElement("button")
      aiBtn.type = "button"
      aiBtn.className = "mb-ai-btn"
      aiBtn.innerHTML = "✨"
      aiBtn.title = DEFAULT_BTN_TITLE
      aiBtn.setAttribute("data-mode", "generate")
      Object.assign(aiBtn.style, {
        background: "none",
        border: "none",
        cursor: "pointer",
        fontSize: "16px",
        padding: "0 0px",
        transition: "transform 0.2s",
        minWidth: "22px"
      } as CSSStyleDeclaration)

      aiBtn.onmouseenter = () => (aiBtn.style.transform = "scale(1.1)")
      aiBtn.onmouseleave = () => (aiBtn.style.transform = "scale(1)")

      aiBtn.onclick = (e) => {
        e.preventDefault()
        handleAiClick(aiBtn, textarea)
      }

      // Reset undo state if user types manually
      textarea.addEventListener("input", () => {
        if (aiBtn.getAttribute("data-mode") === "undo" && textarea.value !== undoHint) {
          aiBtn.innerHTML = "✨"
          aiBtn.setAttribute("data-mode", "generate")
          aiBtn.title = DEFAULT_BTN_TITLE
        }
      })

      wrapper.insertBefore(aiBtn, sendBtn)
    }
  }

  const observer = new MutationObserver(() => {
    injectBtn()
  })

  observer.observe(document.body, { childList: true, subtree: true })
  injectBtn()
}
