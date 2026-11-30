import { getChatCommands, getVarExpanders } from "~core/plugin-hooks"
import { getCurrentCharacterName } from "~features/slot-shortcut"
import type { PlasmoCSConfig } from "~node_modules/plasmo/dist/type"
import {
  beginCommandRecord,
  commitCommandRecord,
  handleUndoCommand,
  recordCharacterBeforePatch
} from "~utils/command-history"
import { getChatInputBox } from "~utils/elements"
import { evaluateMath } from "~utils/eval-math"
import type { CcfoliaCharacter } from "~utils/types"
import { setNativeValue } from "~utils/utils"

import { ccf } from "../core/isolated/ccfolia-api"
import { showToast } from "../utils/isolated/toast"

export const config: PlasmoCSConfig = {
  matches: ["https://ccfolia.com/rooms/*"],
  run_at: "document_idle",
  all_frames: true
}

/** -----------------------------------------------
 * 2. 메시지 변환 로직
 * ----------------------------------------------*/
export function transformMessage(
  msg: string,
  character: CcfoliaCharacter | null = null
): string {
  let result = msg

  // 0. 등록된 플러그인 변수 확장기 먼저 실행 (예: {S}, {S.#} 등이 수식 계산 전에 치환되도록 함)
  for (const expander of getVarExpanders()) {
    try {
      result = expander.expand(result, { character, rawText: msg })
    } catch (err) {
      console.warn(`[BattleHelper] VarExpander '${expander.id}' failed:`, err)
    }
  }

  // 1. 변수 치환 (Status & Params)
  // 예: {HP} -> 10, {STR} -> 5
  // 음수 값이 들어갈 경우 -10 처럼 치환됨
  if (character) {
    character.status.forEach((st) => {
      const valRegex = new RegExp(`\\{${escapeRegExp(st.label)}\\}`, "g")
      result = result.replace(valRegex, String(st.value))

      // 1-2. 최대값 치환 ({HP:max}, {HP.max}, {HP_max})
      // 정규식 설명: 구분자로 ':', '.', '_' 중 하나가 오고 그 뒤에 'max'가 오는 패턴
      const maxRegex = new RegExp(
        `\\{${escapeRegExp(st.label)}[:._]max\\}`,
        "g"
      )
      result = result.replace(maxRegex, String(st.max))
    })
    character.params.forEach((pm) => {
      result = result.replace(
        new RegExp(`\\{${escapeRegExp(pm.label)}\\}`, "g"),
        pm.value
      )
    })
  }

  // 2. 수식 계산
  // "최소 2개의 피연산자"가 있는 수식 패턴을 찾음 (예: 3+5, -10+5, 10/2)
  // 패턴: (숫자|괄호) (공백*연산자공백* (숫자|괄호))+
  // 주의: /stat HP+5 에서 HP를 제외하고 +5만 잡히는 것을 방지하기 위해, 앞부분이 숫자나 괄호여야 함.

  const mathRegex =
    /(?:(?:\-?\(?\d+(?:\.\d+)?\)?)\s*[\+\-\*\/\\%]\s*)+(?:(?:\-?\(?\d+(?:\.\d+)?\)?))/g

  result = result.replace(mathRegex, (match) => {
    // 010-1234 같은 전화번호 형식은 계산하지 않도록 하는 것이 좋겠지만,
    // 현재 요구사항은 "문자열 안의 수식 평가"이므로 계산함.
    // 다만, 단순 음수(-10)는 연산자가 없으므로 위 정규식에 걸리지 않음.
    const calculated = evaluateMath(match)
    return calculated !== null ? calculated : match
  })

  return result
}

function escapeRegExp(string: string) {
  return string.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
}
export async function handleStatCommand(
  character: CcfoliaCharacter | null, // 대상 지정이 기본이 되므로 null 허용
  commandLine: string
) {
  let content = commandLine.replace(/^\/(stat|s|ㄴ)\s+/, "").trim()
  if (!content) return

  let targetCharacter = character

  // 1. 대상 캐릭터 지정 파싱: /stat [캐릭터 이름] HP-5
  const targetMatch = content.match(/^\[(.*?)\]\s*(.*)$/)
  if (targetMatch) {
    const targetName = targetMatch[1].trim()
    content = targetMatch[2].trim() // [이름] 뒷부분의 실제 명령어들

    // API를 통해 지정된 캐릭터 데이터를 가져옴
    const fetchedCharacter = await ccf.getCharacterByName(targetName)
    if (!fetchedCharacter) {
      showToast(`❗ 캐릭터 '${targetName}'를 찾을 수 없습니다.`)
      return
    }
    targetCharacter = fetchedCharacter
  }

  // 대상 캐릭터가 결국 없다면 에러 처리
  if (!targetCharacter) {
    showToast(`❗ 명령을 적용할 대상 캐릭터가 없습니다.`)
    return
  }

  // 2. 명령어 분리
  const parts = content.split(/[\s,]+/).filter((p) => p.length > 0)
  if (parts.length === 0) return

  const statusUpdates: Record<string, number> = {}
  const paramUpdates: Record<string, string> = {}
  let initiativeUpdate: number | undefined = undefined // ✨ initiative 업데이트용 변수 추가

  for (const part of parts) {
    // 3. 파싱: 라벨 + 연산자(+, -, =, :) + 값
    const match = part.match(/^(.+?)([\+\-\=\:])(.*)$/)
    if (!match) {
      console.warn(`[BattleHelper] Invalid format: ${part}`)
      continue
    }

    const [, label, operator, valStr] = match

    // --- [기능 추가] 콜론(:) 연산자 처리 ---
    if (operator === ":") {
      const targetParam = targetCharacter.params.find((p) => p.label === label)
      if (targetParam) {
        paramUpdates[label] = valStr
      } else {
        console.warn(
          `[BattleHelper] Param not found for string assignment: ${label}`
        )
      }
      continue
    }

    // --- [기능 추가] initiative 처리 ---
    if (label === "initiative" || label === "i_") {
      let finalValStr = valStr
      const calculated = evaluateMath(valStr)
      if (calculated) finalValStr = calculated

      const isNumericOp = operator === "+" || operator === "-"
      // ✨ initiative는 소수점이 들어갈 수 있으므로 parseFloat 사용
      const numVal = parseFloat(finalValStr)

      if (isNaN(numVal) && isNumericOp) continue

      let currentVal =
        initiativeUpdate !== undefined
          ? initiativeUpdate
          : targetCharacter.initiative || 0 // 기본값이 없을 경우 0으로 간주

      let newValue = currentVal
      if (operator === "=" && !isNaN(numVal)) newValue = numVal
      else if (operator === "+") newValue += numVal
      else if (operator === "-") newValue -= numVal

      initiativeUpdate = newValue
      continue
    }

    // --- 기존 로직 (+, -, =) ---
    let finalValStr = valStr
    const calculated = evaluateMath(valStr)
    if (calculated) finalValStr = calculated

    const isNumericOp = operator === "+" || operator === "-"
    const numVal = parseInt(finalValStr, 10)

    // A. Status 검색 (숫자형)
    const targetStatus = targetCharacter.status.find((s) => s.label === label)
    if (targetStatus) {
      if (isNaN(numVal) && isNumericOp) continue

      let currentVal =
        statusUpdates[label] !== undefined
          ? statusUpdates[label]
          : targetStatus.value

      let newValue = currentVal
      if (operator === "=" && !isNaN(numVal)) newValue = numVal
      else if (operator === "+") newValue += numVal
      else if (operator === "-") newValue -= numVal

      statusUpdates[label] = newValue
      continue
    }

    // B. Params 검색 (문자열/숫자 혼용)
    const targetParam = targetCharacter.params.find((p) => p.label === label)
    if (targetParam) {
      let currentValStr =
        paramUpdates[label] !== undefined
          ? paramUpdates[label]
          : targetParam.value
      let newValue = currentValStr

      if (isNumericOp) {
        const currentInt = parseInt(currentValStr, 10)
        if (!isNaN(currentInt) && !isNaN(numVal)) {
          if (operator === "+") newValue = String(currentInt + numVal)
          else if (operator === "-") newValue = String(currentInt - numVal)
        } else {
          continue
        }
      } else if (operator === "=") {
        newValue = finalValStr
      }

      paramUpdates[label] = newValue
      continue
    }
  }

  // 4. API 호출
  const hasStatusUpdates = Object.keys(statusUpdates).length > 0
  const hasParamUpdates = Object.keys(paramUpdates).length > 0
  const hasInitiativeUpdate = initiativeUpdate !== undefined

  // 업데이트할 내용이 하나라도 있다면 전송
  if (hasStatusUpdates || hasParamUpdates || hasInitiativeUpdate) {
    beginCommandRecord(commandLine)
    try {
      recordCharacterBeforePatch(targetCharacter)
      await ccf.patchCharacter(targetCharacter.name, {
        status: hasStatusUpdates ? statusUpdates : undefined,
        params: hasParamUpdates ? paramUpdates : undefined,
        initiative: hasInitiativeUpdate ? initiativeUpdate : undefined // ✨ initiative 페이로드 추가
      })
      showToast(
        `✅ 캐릭터 '${targetCharacter.name}'의 업데이트가 완료되었습니다.`
      )
    } catch (e) {
      showToast(`❌ 캐릭터 '${targetCharacter.name}' 업데이트에 실패했습니다.`)
    } finally {
      commitCommandRecord()
    }
  }
}
// export async function handleStatCommand(
//   character: CcfoliaCharacter | null, // 대상 지정이 기본이 되므로 null 허용
//   commandLine: string
// ) {
//   let content = commandLine.replace(/^\/(stat|s|ㄴ)\s+/, "").trim()
//   if (!content) return

//   let targetCharacter = character

//   // 1. 대상 캐릭터 지정 파싱: /stat [캐릭터 이름] HP-5
//   const targetMatch = content.match(/^\[(.*?)\]\s*(.*)$/)
//   if (targetMatch) {
//     const targetName = targetMatch[1].trim()
//     content = targetMatch[2].trim() // [이름] 뒷부분의 실제 명령어들

//     // API를 통해 지정된 캐릭터 데이터를 가져옴
//     const fetchedCharacter = await ccf.getCharacterByName(targetName)
//     if (!fetchedCharacter) {
//       showToast(`❗ 캐릭터 '${targetName}'를 찾을 수 없습니다.`)
//       return
//     }
//     targetCharacter = fetchedCharacter
//   }

//   // 대상 캐릭터가 결국 없다면 에러 처리
//   if (!targetCharacter) {
//     showToast(`❗ 명령을 적용할 대상 캐릭터가 없습니다.`)
//     return
//   }

//   // 2. 명령어 분리
//   const parts = content.split(/[\s,]+/).filter((p) => p.length > 0)
//   if (parts.length === 0) return

//   const statusUpdates: Record<string, number> = {}
//   const paramUpdates: Record<string, string> = {}

//   for (const part of parts) {
//     // 3. 파싱: 라벨 + 연산자(+, -, =, :) + 값
//     const match = part.match(/^(.+?)([\+\-\=\:])(.*)$/)
//     if (!match) {
//       console.warn(`[BattleHelper] Invalid format: ${part}`)
//       continue
//     }

//     const [, label, operator, valStr] = match

//     // --- [기능 추가] 콜론(:) 연산자 처리 ---
//     if (operator === ":") {
//       const targetParam = targetCharacter.params.find((p) => p.label === label)
//       if (targetParam) {
//         paramUpdates[label] = valStr
//       } else {
//         console.warn(
//           `[BattleHelper] Param not found for string assignment: ${label}`
//         )
//       }
//       continue
//     }

//     // --- 기존 로직 (+, -, =) ---
//     let finalValStr = valStr
//     const calculated = evaluateMath(valStr)
//     if (calculated) finalValStr = calculated

//     const isNumericOp = operator === "+" || operator === "-"
//     const numVal = parseInt(finalValStr, 10)

//     // A. Status 검색 (숫자형)
//     const targetStatus = targetCharacter.status.find((s) => s.label === label)
//     if (targetStatus) {
//       if (isNaN(numVal) && isNumericOp) continue

//       let currentVal =
//         statusUpdates[label] !== undefined
//           ? statusUpdates[label]
//           : targetStatus.value

//       let newValue = currentVal
//       if (operator === "=" && !isNaN(numVal)) newValue = numVal
//       else if (operator === "+") newValue += numVal
//       else if (operator === "-") newValue -= numVal

//       statusUpdates[label] = newValue
//       continue
//     }

//     // B. Params 검색 (문자열/숫자 혼용)
//     const targetParam = targetCharacter.params.find((p) => p.label === label)
//     if (targetParam) {
//       let currentValStr =
//         paramUpdates[label] !== undefined
//           ? paramUpdates[label]
//           : targetParam.value
//       let newValue = currentValStr

//       if (isNumericOp) {
//         const currentInt = parseInt(currentValStr, 10)
//         if (!isNaN(currentInt) && !isNaN(numVal)) {
//           if (operator === "+") newValue = String(currentInt + numVal)
//           else if (operator === "-") newValue = String(currentInt - numVal)
//         } else {
//           continue
//         }
//       } else if (operator === "=") {
//         newValue = finalValStr
//       }

//       paramUpdates[label] = newValue
//       continue
//     }
//   }

//   // 4. API 호출
//   const hasStatusUpdates = Object.keys(statusUpdates).length > 0
//   const hasParamUpdates = Object.keys(paramUpdates).length > 0

//   if (hasStatusUpdates || hasParamUpdates) {
//     try {
//       await ccf.patchCharacter(targetCharacter.name, {
//         status: hasStatusUpdates ? statusUpdates : undefined,
//         params: hasParamUpdates ? paramUpdates : undefined
//       })
//       showToast(
//         `✅ 캐릭터 '${targetCharacter.name}'의 업데이트가 완료되었습니다.`
//       )
//     } catch (e) {
//       showToast(`❌ 캐릭터 '${targetCharacter.name}' 업데이트에 실패했습니다.`)
//     }
//   }
// }

/** -----------------------------------------------
 * Main Handler: Enter or Ctrl + Enter
 * ----------------------------------------------*/
export async function evalChatInputBox(ev: KeyboardEvent) {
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

  // 이후 로직은 Ctrl+Enter일 때만 동작
  if (!ev.ctrlKey) return

  const charName = getCurrentCharacterName() || null

  try {
    // 1. 캐릭터 데이터 가져오기
    const character = (charName ? await ccf.getCharacterByName(charName) : null) ?? null

    if (charName && !character) {
      showToast(`❗ 캐릭터: ${charName} 를 찾을 수 없습니다.`)
    }

    // 2. 메시지 변환 (플러그인 변수 확장 + Status/Params 치환 + 수식 계산)
    let finalVal = transformMessage(ta.value, character)
    const trimmedFinal = finalVal.trim()

    // 3. 기본 명령어 및 등록된 플러그인 명령어 실행
    if (/^\/(stat|s|ㄴ)(?:\s+|$)/.test(trimmedFinal)) {
      await handleStatCommand(character, trimmedFinal)
      finalVal = ""
    } else if (/^\/(z|ㅋ)(?:\s+|$)/.test(trimmedFinal)) {
      await handleUndoCommand()
      finalVal = ""
    } else {
      for (const cmd of getChatCommands()) {
        if (cmd.pattern.global || cmd.pattern.sticky) {
          cmd.pattern.lastIndex = 0
        }
        if (cmd.pattern.test(trimmedFinal)) {
          const handled = await cmd.handler({
            character,
            commandLine: trimmedFinal,
            rawInput: ta.value
          })
          if (handled !== false) {
            finalVal = ""
            break
          }
        }
      }
    }

    // 4. 결과 반영
    if (finalVal !== ta.value) {
      setNativeValue(ta, finalVal)
    }
  } catch (err) {
    console.error("[BattleHelper] evalChatInputBox error:", err)
  }
}
