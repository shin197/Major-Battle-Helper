import { ccf } from "~core/isolated/ccfolia-api"
import { handleStatCommand, transformMessage } from "~features/enter-eval"
import { getCurrentCharacterName } from "~features/slot-shortcut"
import { expandDiceVars } from "~major-battle/dice-var-exp"
import type { PlasmoCSConfig } from "~node_modules/plasmo/dist/type"
import { handleUndoCommand } from "~utils/command-history"
import { getChatInputBox } from "~utils/elements"
import { showToast } from "~utils/isolated/toast"
import { setNativeValue } from "~utils/utils"

import {
  capStatus,
  handleDmgCommand,
  handleHealCommand,
  initBattle,
  setUnitCount
} from "./battle-init"

export const config: PlasmoCSConfig = {
  matches: ["https://ccfolia.com/rooms/*"],
  run_at: "document_idle",
  all_frames: true
}

/** -----------------------------------------------
 * Main Handler: Ctrl + Enter
 * ----------------------------------------------*/
export async function evalChatInputBoxMajorBattle(ev: KeyboardEvent) {
  if (ev.key !== "Enter") return
  const ta = ev.target as HTMLElement
  if (ta != getChatInputBox()) return
  if (!(ta instanceof HTMLTextAreaElement) || !ta.id.startsWith("downshift"))
    return

  const val = ta.value.trim()

  // 0. 시스템 메시지 전송 가로채기 (일반 Enter 허용, Shift+Enter 무시)
  if (!ev.shiftKey && (val.startsWith("/g ") || val.startsWith("/ㅎ "))) {
    ev.preventDefault()
    ev.stopPropagation()
    const content = val.replace(/^\/(g|ㅎ)\s+/, "").trim()
    if (content) {
      await ccf.messages.sendSystemMessage(content)
      setNativeValue(ta, "")
    }
    return
  }

  if (!(ev.ctrlKey && ev.key === "Enter")) return

  const charName = getCurrentCharacterName() || null

  try {
    // 1. 캐릭터 데이터 가져오기
    const character = await ccf.getCharacterByName(charName)

    if (!character) {
      console.warn(`[Major Battle Helper] Character not found: ${charName}`)
    }

    // 2. 주사위 변수 확장 (S, U 등)
    let expandedVal = ta.value
    expandedVal = expandDiceVars(ta.value, {
      nullSPlaceholder: "?",
      nullUnitPlaceholder: "-",
      criticalAsNumber: true
    })

    // 3. 메시지 변환 (Status/Params 치환 + 수식 계산)
    let finalVal = transformMessage(expandedVal, character)

    // 4. /stat 명령어 실행
    if (/^\/(stat|s|ㄴ)(?:\s+|$)/.test(finalVal)) {
      await handleStatCommand(character, finalVal)
      finalVal = ""
    }

    // /dmg, /d, /ㅇ 명령어 감지
    // ^\/(dmg|d|ㅇ) : /dmg, /d, /ㅇ 중 하나로 시작하고
    // (?:\s+|$) : 그 뒤에 반드시 띄어쓰기가 오거나 문장이 끝날 때만 작동
    if (/^\/(dmg|d|ㅇ)(?:\s+|$)/.test(finalVal)) {
      await handleDmgCommand(character, finalVal)
      finalVal = ""
    }
    if (/^\/(unit|u|ㅕ)(?:\s+|$)/.test(finalVal)) {
      await setUnitCount(character, finalVal)
      finalVal = ""
    }
    // /heal, /h, /ㅗ 명령어 감지
    if (/^\/(heal|h|ㅗ)(?:\s+|$)/.test(finalVal)) {
      await handleHealCommand(character, finalVal)
      finalVal = ""
    }
    if (finalVal.startsWith("/battle")) {
      // 전투 초기화 처리
      await initBattle(finalVal)
      finalVal = ""
    }
    if (finalVal.startsWith("/cap")) {
      // 스탯 캐핑 처리
      await capStatus(["HP", "MP", "DEF", "EX"], finalVal)
      finalVal = ""
    }
    if (/^\/(z|ㅋ)(?:\s+|$)/.test(finalVal.trim())) {
      // 직전 명령어 되돌리기
      await handleUndoCommand()
      finalVal = ""
    }

    // 6. 결과 반영
    if (finalVal !== ta.value) {
      setNativeValue(ta, finalVal)
    }
  } catch (err) {
    // console.error("[Major Battle Helper] handleCtrlEnter Error:", err)
  }
}
