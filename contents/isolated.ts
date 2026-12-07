// 💡 features 폴더에서 알맹이를 가져옵니다.
import type { PlasmoCSConfig } from "plasmo"

import { initChatInputBox } from "~features/chat-input-box"
import { initTopSecretUi } from "~features/top-secret-ui"
import { initCustomClipboard } from "~features/clipboard-paste"
import { initImageMagnifier } from "~features/magnifier"
import { initSlotShortcuts } from "~features/slot-shortcut"
import { bootstrapUiAnchors } from "~utils/anchors"
import {
  initSettingsBridge,
  loadFeatures,
  type FeatureDefinition
} from "~utils/feature-manager"
import { initContextMenuActions } from "~features/context-menu-actions"
import { initMouseTracker } from "~utils/mouse-tracker"
import { initFaceButton } from "~features/face-btn"
import { initMenuActions } from "~features/menu-actions"
import { initFaceBulkAdd } from "~features/multi-image-picker"
import { initLogExport } from "~features/log-export"

import { initChatLogPager } from "../features/log-pager"
import { initToastObserver } from "../utils/isolated/toast"
import { initAiChatBtn } from "~features/ai-chat-btn"
import { initStructManager } from "~features/struct-manager"

export const config: PlasmoCSConfig = {
  matches: ["https://ccfolia.com/*"],
  run_at: "document_idle",
  all_frames: true
}

const IS_MAJOR_BATTLE = process.env.PLASMO_PUBLIC_MAJOR_BATTLE === "true"

import { initHomeHistory } from "~features/home-history"

// 💡 켜고 끌 수 있는 기능들을 배열로 정리합니다.
const isolatedFeatures: FeatureDefinition[] = [
  {
    id: "ui-anchors",
    name: "UI 앵커",
    init: bootstrapUiAnchors,
    defaultEnabled: true
  },
  {
    id: "toast",
    name: "토스트 관찰자",
    init: initToastObserver,
    defaultEnabled: true
  },
  { id: "slot-shortcuts", name: "슬롯 단축키", init: initSlotShortcuts },
  { id: "chat-input", name: "채팅 입력창", init: initChatInputBox },
  { id: "chat-input", name: "탑 시크릿 다이스 UI", init: initTopSecretUi },
  { id: "log-pager", name: "채팅 로그 페이저", init: initChatLogPager },
  { id: "clipboard", name: "커스텀 클립보드", init: initCustomClipboard },
  { id: "mouse-tracker", name: "마우스 추적기", init: initMouseTracker },
  { id: "alt-click", name: "이미지 돋보기", init: initImageMagnifier },
  { id: "face-button", name: "표정 변경 버튼", init: initFaceButton },
  { id: "more-menu", name: "향상된 컨텍스트 액션", init: initContextMenuActions },
  { id: "more-menu", name: "세부 편집창 액션", init: initMenuActions },
  { id: "more-menu", name: "표정 일괄 추가", init: initFaceBulkAdd },
  { id: "more-menu", name: "더 나은 로그 출력", init: initLogExport },
  { id: "home-history", name: "홈 방문 기록", init: initHomeHistory, defaultEnabled: true },
  { id: "ai-chat", name: "AI NPC 보조", init: initAiChatBtn },
  { id: "struct-manager", name: "보드 구조체 & 룰 자동화", init: initStructManager, defaultEnabled: true }
]

// 실행!
loadFeatures(isolatedFeatures)

initSettingsBridge()
