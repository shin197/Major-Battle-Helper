import { ccf } from "~core/isolated/ccfolia-api"
import { registerChatCommand, registerVarExpander } from "~core/plugin-hooks"
import {
  capStatus,
  handleDmgCommand,
  handleHealCommand,
  initBattle,
  setUnitCount
} from "~major-battle/battle-init"
import { expandDiceVars } from "~major-battle/dice-var-exp"
import {
  openMajorBattleHud,
  toggleMajorBattleHud,
  type MajorHudTab
} from "~major-battle/hud/major-hud"
import {
  loadMajorRoomState,
  registerMajorRoomStateUndoHook
} from "~major-battle/room-state"
import {
  findModeByQuery,
  resetModeCache,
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
      const activeMode = sb.modes.find((m) => m.id === sb.activeModeId)
      const modeNames = sb.modes.map((m) => `${m.label}(${m.id})`).join(", ")
      showToast(
        `📋 전광판: ${char ? char.name : "(미지정)"} | 현재 모드: ${activeMode ? activeMode.label : sb.activeModeId || "(없음)"} | 모드 목록: ${modeNames}`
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
      showToast(`🔄 전광판 동기화 완료: [${res.currentMode.label}] ${res.characterName}`)
      return
    }

    if (sub === "reset") {
      const state = await loadMajorRoomState({ forceReload: true })
      const modeArg = tokens.slice(1).join(" ").trim()
      const targetMode = modeArg
        ? findModeByQuery(state.scoreboard, modeArg)
        : state.scoreboard.modes.find((m) => m.id === state.scoreboard.activeModeId)

      if (!targetMode) {
        showToast("❌ 초기화할 모드를 찾을 수 없습니다.")
        return
      }
      await resetModeCache(targetMode.id)
      if (state.scoreboard.activeModeId === targetMode.id && state.scoreboard.characterId) {
        await syncCurrentScoreboard({ resetModeStatuses: true })
      }
      showToast(`♻️ [${targetMode.label}] 모드 변수 캐시를 초기화했습니다.`)
      return
    }

    const resetFlag = tokens.includes("--reset")
    const modeQuery = tokens.filter((t) => t !== "--reset").join(" ").trim()
    const result = await switchScoreboardMode(modeQuery, {
      resetModeStatuses: resetFlag
    })
    showToast(
      `🎭 모드 전환 완료: ${result.previousModeLabel} → ${result.currentMode.label} (${result.characterName})`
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
      } else if (arg === "buff" || arg === "buffs" || arg === "버프" || arg === "도감") {
        tab = "buffs"
      }
      openMajorBattleHud(tab)
    }
  })
}
