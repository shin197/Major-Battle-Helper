import type { PlasmoCSConfig } from "plasmo"

import { initCopyFaces } from "~major-battle/copy-faces"
import { initDiceRollEffect } from "~major-battle/dice-roll"
import { initMajorBattleHud } from "~major-battle/hud/major-hud"
import { registerMajorBattleHooks } from "~major-battle/register-hooks"
import { loadFeatures, type FeatureDefinition } from "~utils/feature-manager"

export const config: PlasmoCSConfig = {
  matches: ["https://ccfolia.com/rooms/*"],
  run_at: "document_idle",
  all_frames: true
}

// .env 파일의 값을 상수로 가져옴
const IS_MAJOR_BATTLE = process.env.PLASMO_PUBLIC_MAJOR_BATTLE === "true"

const majorBattleFeatures: FeatureDefinition[] = [
  {
    id: "major-battle",
    name: "메이저배틀 채팅 입력 훅",
    condition: () => IS_MAJOR_BATTLE,
    init: () => {
      console.log("Major Battle 수식/명령어 훅 등록 완료")
      registerMajorBattleHooks()
    }
  },
  { id: "major-battle", name: "표정 복사", init: initCopyFaces },
  {
    id: "major-battle",
    name: "주사위 롤 텍스트 효과",
    init: initDiceRollEffect
  },
  {
    id: "major-battle",
    name: "메이저배틀 관제탑 HUD",
    condition: () => IS_MAJOR_BATTLE,
    init: initMajorBattleHud
  }
]

// 실행!
loadFeatures(majorBattleFeatures)
