import type { PlasmoCSConfig } from "plasmo"

import { initTokenAltClick } from "~features/alt-click"
import { initBulkDrag } from "~features/bulk-drag"
import { initPingSystem } from "~features/ping" // 👈 임포트 추가
import { waitForCoreEngine } from "~major-battle/main/dicebot"
import {
  loadMainFeatures,
  type FeatureDefinition
} from "~utils/feature-manager"

import { initCoreEngine } from "../core/main/bridge"
import { initStructGroupMovement } from "../core/main/struct-sync"

export const config: PlasmoCSConfig = {
  matches: ["https://ccfolia.com/rooms/*"],
  world: "MAIN",
  run_at: "document_idle"
}

const IS_MAJOR_BATTLE = process.env.PLASMO_PUBLIC_MAJOR_BATTLE === "true"

const mainFeatures: FeatureDefinition[] = [
  {
    id: "core-engine",
    name: "코어 엔진",
    init: initCoreEngine,
    defaultEnabled: true
  },
  { id: "bulk-drag", name: "다중 드래그", init: initBulkDrag },
  {
    id: "alt-click",
    name: "화면 핑 시스템",
    init: initPingSystem
  },
  { id: "alt-click", name: "알트 클릭", init: initTokenAltClick },
  ...(IS_MAJOR_BATTLE
    ? [
        {
          id: "major-battle",
          name: "Major Battle 기능",
          init: waitForCoreEngine
        }
      ]
    : []),
  {
    id: "struct-manager",
    name: "구조체 연동 이동",
    init: initStructGroupMovement,
    defaultEnabled: true
  }
]

// ✨ ISOLATED에 설정값을 요청하며 기능 실행!
loadMainFeatures(mainFeatures)
