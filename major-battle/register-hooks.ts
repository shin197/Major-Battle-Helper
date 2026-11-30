import { registerChatCommand, registerVarExpander } from "~core/plugin-hooks"
import {
  capStatus,
  handleDmgCommand,
  handleHealCommand,
  initBattle,
  setUnitCount
} from "~major-battle/battle-init"
import { expandDiceVars } from "~major-battle/dice-var-exp"

/**
 * 메이저배틀 전용 변수 확장기({S}, {S.#}, {S.!})와 슬래시 명령어(/dmg, /unit, /heal, /battle, /cap)를
 * 공용 플러그인 훅 레지스트리에 단방향 등록합니다.
 */
export function registerMajorBattleHooks(): void {
  registerVarExpander({
    id: "major-battle:dice-vars",
    order: 10,
    expand: (text) =>
      expandDiceVars(text, {
        nullSPlaceholder: "?",
        nullUnitPlaceholder: "-",
        criticalAsNumber: true
      })
  })

  registerChatCommand({
    id: "major-battle:dmg",
    pattern: /^\/(dmg|d|ㅇ)(?:\s+|$)/,
    handler: async ({ character, commandLine }) => {
      await handleDmgCommand(character, commandLine)
    }
  })

  registerChatCommand({
    id: "major-battle:unit",
    pattern: /^\/(unit|u|ㅕ)(?:\s+|$)/,
    handler: async ({ character, commandLine }) => {
      await setUnitCount(character, commandLine)
    }
  })

  registerChatCommand({
    id: "major-battle:heal",
    pattern: /^\/(heal|h|ㅗ)(?:\s+|$)/,
    handler: async ({ character, commandLine }) => {
      await handleHealCommand(character, commandLine)
    }
  })

  registerChatCommand({
    id: "major-battle:battle",
    pattern: /^\/battle(?:\s+|$)/,
    handler: async ({ commandLine }) => {
      await initBattle(commandLine)
    }
  })

  registerChatCommand({
    id: "major-battle:cap",
    pattern: /^\/cap(?:\s+|$)/,
    handler: async ({ commandLine }) => {
      await capStatus(["HP", "MP", "DEF", "EX"], commandLine)
    }
  })
}
