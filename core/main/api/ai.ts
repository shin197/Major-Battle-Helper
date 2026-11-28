import {
  DEFAULT_GM_SYSTEM_PROMPT,
  DEFAULT_NPC_SYSTEM_PROMPT,
  isGmCharacterName
} from "~utils/ai-models"

import { characters } from "./characters"
import { notes } from "./notes"

export interface AiContextOptions {
  isGm?: boolean
  characterNameOverride?: string
}

export const ai = {
  /**
   * 내부용: 설정, 노트, 캐릭터 파라미터를 조합하여 최종 시스템 프롬프트를 만듭니다.
   */
  buildContext: (systemPrompt: string, characterId?: string, isGm = false) => {
    let finalSystemPrompt = systemPrompt ? systemPrompt.trim() + "\n\n" : ""

    const allNotes = notes.getAllNotes() as any[]
    const aiNotes = allNotes.filter(n => n.name && n.name.includes("#AI"))
    if (aiNotes.length > 0) {
      finalSystemPrompt += "--- [Scenario Context] ---\n"
      aiNotes.forEach(n => {
        finalSystemPrompt += `${n.name.replace("#AI", "#").trim()}\n${n.text}\n\n`
      })
    }

    if (characterId) {
      const char = characters.getById(characterId) as any
      if (char) {
        const aiParams = (char.params || []).filter((p: any) => p.label && p.label.includes("#AI"))
        const aiCommands = char.commands
          ? char.commands
              .split("\n")
              .filter((line: string) => line.trim().startsWith("//"))
              .map((line: string) => line.trim().substring(2).trim())
          : []

        if (isGm) {
          // GM 모드에서는 NPC 전용 단일 역할 제한을 넣지 않으며, GM 캐릭터에 등록된 #AI 메모만 삽입합니다.
          if (aiParams.length > 0 || aiCommands.length > 0) {
            finalSystemPrompt += `--- [GM Context: ${char.name}] ---\n`
            aiParams.forEach((p: any) => {
              finalSystemPrompt += `${p.label.replace("#AI", "#").trim()}: ${p.value}\n`
            })
            if (aiCommands.length > 0) {
              finalSystemPrompt += `[추가 설정/메모]\n${aiCommands.join("\n")}\n`
            }
            finalSystemPrompt += "\n"
          }
        } else {
          finalSystemPrompt += `--- [Character Context: ${char.name}] ---\n`
          finalSystemPrompt += `[절대 규칙] 당신은 이번 턴에 오직 '${char.name}'의 역할만 연기해야 합니다. 절대로 다른 캐릭터(예: 주요 주변 인물 등)의 대사나 행동을 대신 출력하지 마세요.\n`
          if (aiParams.length > 0) {
            aiParams.forEach((p: any) => {
              finalSystemPrompt += `${p.label.replace("#AI", "#").trim()}: ${p.value}\n`
            })
          }
          if (aiCommands.length > 0) {
            finalSystemPrompt += `[추가 설정/메모]\n${aiCommands.join("\n")}\n`
          }
          finalSystemPrompt += "\n"
        }
      }
    }

    return finalSystemPrompt.trim()
  },

  /**
   * 현재 선택된 캐릭터와 방 노트를 결합해 최종 시스템 프롬프트 컨텍스트를 반환합니다.
   * 실제 AI HTTP 요청은 보안 및 CORS 우회를 위해 background 서비스 워커에서 수행합니다.
   */
  getContext: (systemPrompt: string, options?: AiContextOptions) => {
    const { getServices } = require("../hijack")
    const store = getServices()?.store
    if (!store) throw new Error("Redux store not found")

    const state = store.getState()
    const activeCharacterName = (
      options?.characterNameOverride !== undefined
        ? options.characterNameOverride
        : state.app?.state?.roomChatName || ""
    ).trim()
    const activeCharacter = activeCharacterName
      ? characters.getByName(activeCharacterName)
      : undefined

    const finalSystemPrompt = ai.buildContext(
      systemPrompt,
      activeCharacter?._id,
      !!options?.isGm
    )
    return {
      finalSystemPrompt,
      activeCharacterName
    }
  },

  /**
   * F12 콘솔 등에서 AI 프롬프트가 어떻게 만들어지는지 확인하는 용도의 메서드
   * ccfoliaAPI.ai.generatePrompt() 형태로 인자 없이 호출 가능합니다.
   */
  generatePrompt: async () => {
    const { getServices } = require("../hijack")
    const store = getServices()?.store
    if (!store) throw new Error("Redux store not found")

    const state = store.getState()
    const roomId = state.app?.state?.roomId
    if (!roomId) throw new Error("방에 접속해 있지 않습니다.")

    // 1. Isolated 세계에 AI 설정값 요청
    const getAiSettings = () => new Promise<any>((resolve) => {
      const listener = (event: MessageEvent) => {
        if (event.data?.type === "MBH_PROVIDE_AI_SETTINGS") {
          window.removeEventListener("message", listener)
          resolve(event.data.aiSettings)
        }
      }
      window.addEventListener("message", listener)
      window.postMessage({ type: "MBH_REQUEST_AI_SETTINGS", roomId }, "*")
    })

    const settings = await getAiSettings()

    // 2. 채팅창에 적힌 힌트 텍스트 및 현재 화자 확인
    const textarea = document.querySelector('textarea[name="text"]') as HTMLTextAreaElement
    const currentText = textarea ? textarea.value.trim() : ""

    const rawCharName = (state.app?.state?.roomChatName || "").trim()
    const isGm = isGmCharacterName(rawCharName, settings?.gmCharacterName)

    const systemPrompt = isGm
      ? settings?.gmSystemPrompt || DEFAULT_GM_SYSTEM_PROMPT
      : settings?.systemPrompt || DEFAULT_NPC_SYSTEM_PROMPT

    const speakerLabel = rawCharName || "지정된 캐릭터"
    const hint = isGm
      ? currentText
        ? `다음은 실제 마스터(사용자)가 이번 진행을 위해 전달하는 장면 지시사항, 판정 가이드 또는 서술 초안입니다. 이 의도를 살려서 분위기에 맞게 서술해주세요:\n${currentText}`
        : `현재 대화 흐름과 주사위 판정 결과를 바탕으로, GM으로서 이어지는 장면 묘사나 진행을 분위기에 맞게 작성해주세요.`
      : currentText
        ? `다음은 당신이 연기할 캐릭터인 '${speakerLabel}'에게 GM이 전달하는 힌트 또는 대사 예시입니다. 이 의도를 살려서 분위기에 맞게 창작해보세요:\n${currentText}`
        : `당신이 연기할 캐릭터는 '${speakerLabel}'입니다. 분위기에 맞게 창작해주세요.`

    const combinedGlobalPrompt = hint ? `${systemPrompt}\n\n${hint}` : systemPrompt

    // 3. 컨텍스트 빌드
    const activeChar = rawCharName
      ? characters.getByName(rawCharName)
      : undefined
    const finalPrompt = ai.buildContext(combinedGlobalPrompt, activeChar?._id, isGm)
    return finalPrompt
  }
}
