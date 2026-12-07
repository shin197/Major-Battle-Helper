import { ccf } from "~core/isolated/ccfolia-api"
import { registerChatCommand, registerVarExpander } from "~core/plugin-hooks"
import {
  capStatus,
  handleDmgCommand,
  handleHealCommand,
  initBattle,
  setUnitCount
} from "~major-battle/battle-init"
import {
  computeQueuedAttackDamage,
  enqueueAttack,
  enqueueEffect,
  parseDmgCommandToQueuePayload
} from "~major-battle/combat-manager"
import { expandDiceVars } from "~major-battle/dice-var-exp"
import {
  openMajorBattleHud,
  requestMajorHudRefresh,
  toggleMajorBattleHud,
  type MajorHudTab
} from "~major-battle/hud/major-hud"
import {
  loadMajorRoomState,
  registerMajorRoomStateUndoHook
} from "~major-battle/room-state"
import {
  findModeByQuery,
  resetModeVariables,
  resolveScoreboardCharacter,
  setScoreboardCharacter,
  switchScoreboardMode,
  syncCurrentScoreboard
} from "~major-battle/scoreboard"
import { showToast } from "~utils/isolated/toast"

async function handleModeCommand(
  activeCharacter: { _id: string; name: string } | null,
  commandLine: string
): Promise<void> {
  const tokens = commandLine.trim().split(/\s+/).slice(1)
  try {
    if (tokens.length === 0) {
      const state = await loadMajorRoomState({ forceReload: true })
      const sb = state.scoreboard
      const char = await resolveScoreboardCharacter(sb.characterId)
      const modeNames = sb.modes.map((m) => m.name).join(", ")
      showToast(
        `📋 전광판: ${char ? char.name : "(미지정)"} | 현재 모드: ${sb.activeMode || "(없음)"} | 모드 목록: ${modeNames}`
      )
      return
    }

    const sub = tokens[0].toLowerCase()
    if (sub === "bind") {
      const nameArg = tokens.slice(1).join(" ").trim()
      const targetChar = nameArg
        ? await ccf.characters.getByName(nameArg)
        : activeCharacter
      if (!targetChar) {
        showToast(
          nameArg
            ? `❌ 캐릭터 '${nameArg}'를 찾을 수 없습니다.`
            : "❌ 전광판으로 지정할 캐릭터를 선택하거나 이름을 입력하세요."
        )
        return
      }
      await setScoreboardCharacter(targetChar._id)
      showToast(`📌 전광판 캐릭터 지정 완료: ${targetChar.name}`)
      return
    }

    if (sub === "sync") {
      const res = await syncCurrentScoreboard()
      showToast(`\u{1F4D0} 전광판 동기화 완료: [${res.currentMode.name}] ${res.characterName}`)
      return
    }

    if (sub === "reset") {
      const state = await loadMajorRoomState({ forceReload: true })
      const modeArg = tokens.slice(1).join(" ").trim()
      const targetMode = modeArg
        ? findModeByQuery(state.scoreboard, modeArg)
        : findModeByQuery(state.scoreboard, state.scoreboard.activeMode)

      if (!targetMode) {
        showToast("❌ 초기화할 모드를 찾을 수 없습니다.")
        return
      }
      await resetModeVariables(targetMode.name)
      showToast(`♻️ [${targetMode.name}] 모드의 표시 변수를 초기화했습니다.`)
      return
    }

    const resetFlag = tokens.includes("--reset")
    const modeQuery = tokens.filter((t) => t !== "--reset").join(" ").trim()
    const result = await switchScoreboardMode(modeQuery, {
      forceResetAll: resetFlag
    })
    showToast(
      `🎭 모드 전환 완료: ${result.previousModeName} → ${result.currentMode.name} (${result.characterName})`
    )
  } catch (err: any) {
    showToast(`❌ ${err?.message || "모드 명령 처리 중 오류가 발생했습니다."}`)
  }
}

/**
 * 메이저배틀 전용 변수 확장기({S}, {S.#}, {S.!}), 방 상태 Undo 훅,
 * 슬래시 명령어(/dmg, /unit, /heal, /battle, /cap, /mode)를
 * 공용 플러그인 훅 레지스트리에 단방향 등록합니다.
 */
export function registerMajorBattleHooks(): void {
  registerMajorRoomStateUndoHook()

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
    handler: async ({ character, commandLine, rawInput }) => {
      const hasQueueFlag = /(?:^|\s)(?:-q|--queue)(?=\s|$)/i.test(commandLine)
      const state = await loadMajorRoomState()
      if (hasQueueFlag || state.combat.interceptDmgToQueue) {
        const payload = parseDmgCommandToQueuePayload(
          character,
          commandLine,
          rawInput
        )
        if (!payload) {
          showToast("❗ 대기열에 적재할 피해량 인자를 확인하세요.")
          return
        }
        await enqueueAttack(payload)
        requestMajorHudRefresh()
        const calc = computeQueuedAttackDamage(payload)
        showToast(
          `📥 대기열 적재 완료: 총 피해 ${calc.initialTotalDamage} (기당 차감 -${calc.reductionPerUnit})`
        )
        return
      }

      await handleDmgCommand(character, commandLine)
    }
  })

  registerChatCommand({
    id: "major-battle:qdmg",
    pattern: /^\/qdmg(?:\s+|$)/i,
    handler: async ({ character, commandLine, rawInput }) => {
      const payload = parseDmgCommandToQueuePayload(
        character,
        commandLine,
        rawInput
      )
      if (!payload) {
        showToast("❗ 대기열에 적재할 피해량 인자를 확인하세요.")
        return
      }
      await enqueueAttack(payload)
      requestMajorHudRefresh()
      const calc = computeQueuedAttackDamage(payload)
      showToast(
        `📥 대기열 적재 완료: 총 피해 ${calc.initialTotalDamage} (기당 차감 -${calc.reductionPerUnit})`
      )
    }
  })

  registerChatCommand({
    id: "major-battle:queue-effect",
    pattern: /^\/(q|queue)(?:\s+|$)/i,
    handler: async ({ character, commandLine }) => {
      let body = commandLine.replace(/^\/(q|queue)(?:\s+|$)/i, "").trim()
      if (!body) {
        openMajorBattleHud("queue")
        return
      }
      const targetNames: string[] = []
      body = body
        .replace(/\[(.*?)\]/g, (_, name: string) => {
          const t = name.trim()
          if (t) targetNames.push(t)
          return ""
        })
        .trim()
      if (!body) {
        showToast("❗ 적재할 리마인드 효과 텍스트를 입력하세요.")
        return
      }
      await enqueueEffect({
        actorName: character?.name || undefined,
        targetNames,
        text: body
      })
      requestMajorHudRefresh()
      showToast("📥 리마인드 효과가 대기열에 적재되었습니다.")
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

  registerChatCommand({
    id: "major-battle:mode",
    pattern: /^\/mode(?:\s+|$)/,
    handler: async ({ character, commandLine }) => {
      await handleModeCommand(character, commandLine)
    }
  })

  registerChatCommand({
    id: "major-battle:hud",
    pattern: /^\/hud(?:\s+|$)/,
    handler: ({ commandLine }) => {
      const arg = commandLine.replace(/^\/hud\s*/, "").trim().toLowerCase()
      if (!arg) {
        toggleMajorBattleHud()
        return
      }
      let tab: MajorHudTab | undefined
      if (arg === "scoreboard" || arg === "전광판" || arg === "mode") {
        tab = "scoreboard"
      } else if (arg === "combat" || arg === "전투" || arg === "battle") {
        tab = "combat"
      } else if (arg === "queue" || arg === "대기열" || arg === "q") {
        tab = "queue"
      } else if (arg === "buff" || arg === "buffs" || arg === "버프" || arg === "도감") {
        tab = "buffs"
      }
      openMajorBattleHud(tab)
    }
  })
}
