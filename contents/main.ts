import type { PlasmoCSConfig } from "plasmo"

import { initTokenAltClick } from "~features/alt-click"
import { initBulkDrag } from "~features/bulk-drag"
import { initPingSystem } from "~features/ping" // 👈 임포트 추가
import { initTokenRotate } from "~features/token-rotate"
import {
  loadMainFeatures,
  type FeatureDefinition
} from "~utils/feature-manager"

import { initCoreEngine } from "../core/main/bridge"
import { initTopSecretDice } from "../core/main/top-secret"
import { initStructGroupMovement } from "../core/main/struct-sync"

export const config: PlasmoCSConfig = {
  matches: ["https://ccfolia.com/rooms/*"],
  world: "MAIN",
  run_at: "document_idle"
}

const mainFeatures: FeatureDefinition[] = [
  {
    id: "core-engine",
    name: "코어 엔진",
    init: initCoreEngine,
    defaultEnabled: true
  },
  {
    id: "chat-input",
    name: "탑 시크릿 다이스",
    init: initTopSecretDice
  },
  { id: "bulk-drag", name: "다중 드래그", init: initBulkDrag },
  { id: "bulk-drag", name: "토큰 회전 세부 조정", init: initTokenRotate },
  {
    id: "alt-click",
    name: "화면 핑 시스템",
    init: initPingSystem
  },
  { id: "alt-click", name: "알트 클릭", init: initTokenAltClick },
  {
    id: "struct-manager",
    name: "구조체 연동 이동",
    init: initStructGroupMovement,
    defaultEnabled: true
  }
]

// ✨ ISOLATED에 설정값을 요청하며 기능 실행!
loadMainFeatures(mainFeatures)
