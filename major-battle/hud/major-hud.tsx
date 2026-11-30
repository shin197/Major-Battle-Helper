import React, { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { createRoot, type Root } from "react-dom/client"

import { ccf } from "~core/isolated/ccfolia-api"
import { registerBuffSpawnerUndoHook } from "~major-battle/hud/buff-spawner"
import { ensureMajorHudStyles } from "~major-battle/hud/hud-styles"
import { BuffsTab } from "~major-battle/hud/tab-buffs"
import { CombatTab } from "~major-battle/hud/tab-combat"
import { QueueTab } from "~major-battle/hud/tab-queue"
import { ScoreboardTab } from "~major-battle/hud/tab-scoreboard"
import {
  createDefaultMajorRoomState,
  isCurrentUserRoomOwner,
  loadMajorRoomState,
  type MajorRoomState
} from "~major-battle/room-state"
import { switchScoreboardMode } from "~major-battle/scoreboard"
import { isFeatureEnabledSync } from "~utils/feature-manager"
import { showToast } from "~utils/isolated/toast"
import type { CcfoliaCharacter } from "~utils/types"

export type MajorHudTab = "scoreboard" | "combat" | "queue" | "buffs"

const HUD_ROOT_ID = "mbh-major-hud-root"
const HUD_HEADER_BTN_ID = "mbh-major-hud-header-btn"
const HUD_PREFS_KEY = "mbh:majorHudPrefs:v1"

const SWORD_SHIELD_SVG = `<svg class="MuiSvgIcon-root MuiSvgIcon-fontSizeMedium" focusable="false" aria-hidden="true" viewBox="0 0 24 24" width="22" height="22" fill="currentColor"><path d="M12 2L4 5v6.09c0 5.05 3.41 9.76 8 10.91 4.59-1.15 8-5.86 8-10.91V5l-8-3zm1 14h-2v-3H8v-2h3V8h2v3h3v2h-3v3z"/></svg>`

interface HudPrefs {
  isOpen: boolean
  isMinimized: boolean
  activeTab: MajorHudTab
  x: number
  y: number
}

function getDefaultPrefs(): HudPrefs {
  const defaultX =
    typeof window !== "undefined" ? Math.max(16, window.innerWidth - 480) : 80
  return {
    isOpen: false,
    isMinimized: false,
    activeTab: "scoreboard",
    x: defaultX,
    y: 64
  }
}

function clampPosition(x: number, y: number): { x: number; y: number } {
  if (typeof window === "undefined") return { x, y }
  const maxX = Math.max(12, window.innerWidth - 120)
  const maxY = Math.max(12, window.innerHeight - 60)
  return {
    x: Math.min(maxX, Math.max(8, Math.round(x))),
    y: Math.min(maxY, Math.max(8, Math.round(y)))
  }
}

function loadPrefs(): HudPrefs {
  try {
    const raw = window.localStorage.getItem(HUD_PREFS_KEY)
    if (!raw) return getDefaultPrefs()
    const parsed = JSON.parse(raw) as Partial<HudPrefs>
    const defaults = getDefaultPrefs()
    const pos = clampPosition(
      typeof parsed.x === "number" ? parsed.x : defaults.x,
      typeof parsed.y === "number" ? parsed.y : defaults.y
    )
    const tab: MajorHudTab =
      parsed.activeTab === "combat" ||
      parsed.activeTab === "queue" ||
      parsed.activeTab === "buffs" ||
      parsed.activeTab === "scoreboard"
        ? parsed.activeTab
        : "scoreboard"
    return {
      isOpen: Boolean(parsed.isOpen),
      isMinimized: Boolean(parsed.isMinimized),
      activeTab: tab,
      x: pos.x,
      y: pos.y
    }
  } catch {
    return getDefaultPrefs()
  }
}

function savePrefs(prefs: HudPrefs): void {
  try {
    window.localStorage.setItem(HUD_PREFS_KEY, JSON.stringify(prefs))
  } catch {
    // ignore storage quota errors
  }
}

type HudCommandAction =
  | { type: "toggle"; tab?: MajorHudTab }
  | { type: "open"; tab?: MajorHudTab }
  | { type: "close" }
  | { type: "refresh" }

let hudActionDispatcher: ((action: HudCommandAction) => void) | null = null

export function toggleMajorBattleHud(tab?: MajorHudTab): void {
  ensureHudMounted()
  hudActionDispatcher?.({ type: "toggle", tab })
}

export function openMajorBattleHud(tab?: MajorHudTab): void {
  ensureHudMounted()
  hudActionDispatcher?.({ type: "open", tab })
}

export function requestMajorHudRefresh(): void {
  hudActionDispatcher?.({ type: "refresh" })
}

function stopInputKeyLeak(e: React.KeyboardEvent<HTMLElement>) {
  const target = e.target as HTMLElement | null
  if (!target) return
  const tag = target.tagName
  if (
    tag === "INPUT" ||
    tag === "TEXTAREA" ||
    tag === "SELECT" ||
    target.isContentEditable
  ) {
    e.stopPropagation()
  }
}

function MajorBattleHudApp() {
  const [isOwner, setIsOwner] = useState(false)
  const [prefs, setPrefs] = useState<HudPrefs>(() => loadPrefs())
  const [roomState, setRoomState] = useState<MajorRoomState>(() =>
    createDefaultMajorRoomState()
  )
  const [allCharacters, setAllCharacters] = useState<CcfoliaCharacter[]>([])
  const [miniBusy, setMiniBusy] = useState(false)

  const dragOriginRef = useRef<{
    pointerX: number
    pointerY: number
    startX: number
    startY: number
  } | null>(null)

  const updatePrefs = useCallback((updater: (prev: HudPrefs) => HudPrefs) => {
    setPrefs((prev) => {
      const next = updater(prev)
      savePrefs(next)
      return next
    })
  }, [])

  const refreshData = useCallback(async () => {
    const owner = await isCurrentUserRoomOwner()
    setIsOwner(owner)
    syncHeaderButtonVisibility(owner && isFeatureEnabledSync("major-battle", true))
    if (!owner) return

    const [loadedState, chars] = await Promise.all([
      loadMajorRoomState({ forceReload: true }),
      ccf.characters.getCharacters("all")
    ])
    setRoomState(loadedState)
    setAllCharacters(Array.isArray(chars) ? chars : [])
  }, [])

  // 전역 열기/토글 디스패처 연결
  useEffect(() => {
    hudActionDispatcher = (action) => {
      if (action.type === "refresh") {
        void refreshData()
        return
      }
      void isCurrentUserRoomOwner().then((owner) => {
        setIsOwner(owner)
        if (!owner) {
          showToast("❗ 방장(GM)만 메이저배틀 관제탑 HUD를 열 수 있습니다.")
          return
        }
        updatePrefs((prev) => {
          if (action.type === "close") {
            return { ...prev, isOpen: false }
          }
          if (action.type === "open") {
            return {
              ...prev,
              isOpen: true,
              isMinimized: false,
              activeTab: action.tab || prev.activeTab
            }
          }
          // toggle
          if (action.tab && prev.isOpen && prev.activeTab !== action.tab) {
            return { ...prev, isMinimized: false, activeTab: action.tab }
          }
          return {
            ...prev,
            isOpen: !prev.isOpen,
            activeTab: action.tab || prev.activeTab
          }
        })
        void refreshData()
      })
    }
    return () => {
      hudActionDispatcher = null
    }
  }, [refreshData, updatePrefs])

  // 초기 로드 & 방장 권한/캐릭터 변화 주기적 동기화
  useEffect(() => {
    void refreshData()
    const interval = setInterval(() => {
      if (!isFeatureEnabledSync("major-battle", true)) {
        syncHeaderButtonVisibility(false)
        return
      }
      if (prefs.isOpen) {
        const activeEl = document.activeElement as HTMLElement | null
        const isTypingInHud = Boolean(
          activeEl &&
            activeEl.closest(`#${HUD_ROOT_ID}`) &&
            (activeEl.tagName === "INPUT" || activeEl.tagName === "TEXTAREA")
        )
        if (!isTypingInHud) {
          void refreshData()
        }
      } else {
        void isCurrentUserRoomOwner().then((owner) => {
          setIsOwner(owner)
          syncHeaderButtonVisibility(owner)
        })
      }
    }, 2500)

    return () => clearInterval(interval)
  }, [prefs.isOpen, refreshData])

  // 창 크기 변경 시 화면 밖 이탈 방지
  useEffect(() => {
    const onResize = () => {
      updatePrefs((prev) => {
        const clamped = clampPosition(prev.x, prev.y)
        return { ...prev, x: clamped.x, y: clamped.y }
      })
    }
    window.addEventListener("resize", onResize)
    return () => window.removeEventListener("resize", onResize)
  }, [updatePrefs])

  const startWindowDrag = (e: React.PointerEvent<HTMLElement>) => {
    const target = e.target as HTMLElement
    if (
      target.closest("button") ||
      target.closest("input") ||
      target.closest("select")
    ) {
      return
    }
    if (e.button !== 0) return
    e.preventDefault()

    dragOriginRef.current = {
      pointerX: e.clientX,
      pointerY: e.clientY,
      startX: prefs.x,
      startY: prefs.y
    }

    const onMove = (ev: PointerEvent) => {
      if (!dragOriginRef.current) return
      const dx = ev.clientX - dragOriginRef.current.pointerX
      const dy = ev.clientY - dragOriginRef.current.pointerY
      const nextPos = clampPosition(
        dragOriginRef.current.startX + dx,
        dragOriginRef.current.startY + dy
      )
      setPrefs((prev) => ({ ...prev, x: nextPos.x, y: nextPos.y }))
    }

    const onUp = (ev: PointerEvent) => {
      if (dragOriginRef.current) {
        const dx = ev.clientX - dragOriginRef.current.pointerX
        const dy = ev.clientY - dragOriginRef.current.pointerY
        const nextPos = clampPosition(
          dragOriginRef.current.startX + dx,
          dragOriginRef.current.startY + dy
        )
        updatePrefs((prev) => ({ ...prev, x: nextPos.x, y: nextPos.y }))
      }
      dragOriginRef.current = null
      window.removeEventListener("pointermove", onMove, true)
      window.removeEventListener("pointerup", onUp, true)
    }

    window.addEventListener("pointermove", onMove, true)
    window.addEventListener("pointerup", onUp, true)
  }

  const activeMode = useMemo(
    () =>
      roomState.scoreboard.modes.find(
        (m) => m.name === roomState.scoreboard.activeMode
      ),
    [roomState.scoreboard.modes, roomState.scoreboard.activeMode]
  )

  if (!isOwner || !prefs.isOpen || !isFeatureEnabledSync("major-battle", true)) {
    return null
  }

  // 미니 캡슐 바 모드
  if (prefs.isMinimized) {
    return (
      <div
        className="mbh-hud-mini"
        style={{ left: `${prefs.x}px`, top: `${prefs.y}px`, cursor: "grab" }}
        onPointerDown={startWindowDrag}
        onKeyDownCapture={stopInputKeyLeak}
        onKeyUpCapture={stopInputKeyLeak}
      >
        <span style={{ fontWeight: 700, color: "#93c5fd", fontSize: "12px" }}>
          ⚔️ 관제탑
        </span>

        {roomState.scoreboard.characterId ? (
          <div style={{ display: "inline-flex", gap: "3px", alignItems: "center" }}>
            {roomState.scoreboard.modes.map((m) => {
              const isAct = m.name === roomState.scoreboard.activeMode
              return (
                <button
                  key={m.name}
                  type="button"
                  disabled={miniBusy}
                  className={`mbh-hud-chip ${isAct ? "selected" : ""}`}
                  style={{ padding: "2px 7px", fontSize: "11px" }}
                  onClick={() => {
                    setMiniBusy(true)
                    void switchScoreboardMode(m.name)
                      .then((res) => {
                        showToast(
                          `🎭 모드 전환: ${res.previousModeName} → ${res.currentMode.name}`
                        )
                        return refreshData()
                      })
                      .catch((err: any) =>
                        showToast(`❌ ${err?.message || "모드 전환 실패"}`)
                      )
                      .finally(() => setMiniBusy(false))
                  }}
                >
                  {m.name}
                </button>
              )
            })}
          </div>
        ) : (
          <span className="mbh-hud-badge">전광판 미지정</span>
        )}

        <button
          type="button"
          className="mbh-hud-icon-btn"
          style={{ width: "22px", height: "22px", borderRadius: "999px" }}
          title="관제탑 펼치기"
          onClick={() => updatePrefs((p) => ({ ...p, isMinimized: false }))}
        >
          ▢
        </button>

        <button
          type="button"
          className="mbh-hud-icon-btn"
          style={{ width: "22px", height: "22px", borderRadius: "999px" }}
          title="관제탑 닫기"
          onClick={() => updatePrefs((p) => ({ ...p, isOpen: false }))}
        >
          ✕
        </button>
      </div>
    )
  }

  // 확장 관제탑 윈도우
  return (
    <div
      className="mbh-hud-window"
      style={{ left: `${prefs.x}px`, top: `${prefs.y}px` }}
      onKeyDownCapture={stopInputKeyLeak}
      onKeyUpCapture={stopInputKeyLeak}
    >
      {/* 상단 드래그 헤더 */}
      <div className="mbh-hud-header" onPointerDown={startWindowDrag}>
        <div className="mbh-hud-title">
          <span>⚔️ 메이저배틀 관제탑</span>
          {activeMode && (
            <span className="mbh-hud-mode-pill">{activeMode.name}</span>
          )}
        </div>

        <div className="mbh-hud-header-actions">
          <button
            type="button"
            className="mbh-hud-icon-btn"
            title="데이터 새로고침"
            onClick={() => void refreshData()}
          >
            🔄
          </button>
          <button
            type="button"
            className="mbh-hud-icon-btn"
            title="미니 캡슐 바로 접기"
            onClick={() => updatePrefs((p) => ({ ...p, isMinimized: true }))}
          >
            —
          </button>
          <button
            type="button"
            className="mbh-hud-icon-btn"
            title="닫기 (/hud 또는 상단 아이콘으로 다시 열기)"
            onClick={() => updatePrefs((p) => ({ ...p, isOpen: false }))}
          >
            ✕
          </button>
        </div>
      </div>

      {/* 탭 바 */}
      <div className="mbh-hud-tabs">
        <button
          type="button"
          className={`mbh-hud-tab ${prefs.activeTab === "scoreboard" ? "active" : ""}`}
          onClick={() => updatePrefs((p) => ({ ...p, activeTab: "scoreboard" }))}
        >
          🎛️ 전광판
        </button>
        <button
          type="button"
          className={`mbh-hud-tab ${prefs.activeTab === "combat" ? "active" : ""}`}
          onClick={() => updatePrefs((p) => ({ ...p, activeTab: "combat" }))}
        >
          ⚔️ 전투
        </button>
        <button
          type="button"
          className={`mbh-hud-tab ${prefs.activeTab === "queue" ? "active" : ""}`}
          onClick={() => updatePrefs((p) => ({ ...p, activeTab: "queue" }))}
        >
          <span>🎯 대기열</span>
          {roomState.combat.queue.length > 0 && (
            <span
              className="mbh-hud-badge"
              style={{
                background: "rgba(239,68,68,0.28)",
                color: "#fecaca",
                padding: "0 5px"
              }}
            >
              {roomState.combat.queue.length}
            </span>
          )}
        </button>
        <button
          type="button"
          className={`mbh-hud-tab ${prefs.activeTab === "buffs" ? "active" : ""}`}
          onClick={() => updatePrefs((p) => ({ ...p, activeTab: "buffs" }))}
        >
          ✨ 버프
        </button>
      </div>

      {/* 본문 */}
      <div className="mbh-hud-body">
        {prefs.activeTab === "scoreboard" && (
          <ScoreboardTab
            roomState={roomState}
            allCharacters={allCharacters}
            onRefresh={refreshData}
          />
        )}
        {prefs.activeTab === "combat" && (
          <CombatTab
            roomState={roomState}
            allCharacters={allCharacters}
            onRefresh={refreshData}
            onOpenQueueTab={() =>
              updatePrefs((p) => ({ ...p, activeTab: "queue" }))
            }
          />
        )}
        {prefs.activeTab === "queue" && (
          <QueueTab
            roomState={roomState}
            allCharacters={allCharacters}
            onRefresh={refreshData}
          />
        )}
        {prefs.activeTab === "buffs" && (
          <BuffsTab
            favoriteBuffs={roomState.favoriteBuffs}
            onRefresh={refreshData}
          />
        )}
      </div>
    </div>
  )
}

// ══════════════════════════════════════════════════════════════
// 마운트 및 코코포리아 상단 바 아이콘 주입
// ══════════════════════════════════════════════════════════════

let hudRoot: Root | null = null
let lastKnownOwnerVisible = false

function ensureHudMounted(): void {
  ensureMajorHudStyles()
  let host = document.getElementById(HUD_ROOT_ID)
  if (!host) {
    host = document.createElement("div")
    host.id = HUD_ROOT_ID
    document.body.appendChild(host)
  }
  if (!hudRoot) {
    hudRoot = createRoot(host)
    hudRoot.render(<MajorBattleHudApp />)
  }
}

function syncHeaderButtonVisibility(shouldShow: boolean): void {
  lastKnownOwnerVisible = shouldShow
  const existing = document.getElementById(HUD_HEADER_BTN_ID)
  if (!shouldShow) {
    if (existing) existing.remove()
    return
  }
  injectHudHeaderButton()
}

function injectHudHeaderButton(): void {
  if (!lastKnownOwnerVisible) return
  if (document.getElementById(HUD_HEADER_BTN_ID)) return

  const header =
    document.querySelector("#root > div > header") ||
    document.querySelector("header")
  if (!header) return

  const avatarEl =
    header.querySelector(".MuiAvatar-root") ||
    header.querySelector("button img[alt]") ||
    header.querySelector("button img")
  const avatarBtn = avatarEl?.closest("button") as HTMLButtonElement | null
  if (!avatarBtn || !avatarBtn.parentElement) return

  const siblingIconBtn = header.querySelector(
    'button[aria-label*="컷인"], button[aria-label*="カットイン"], button.MuiIconButton-root'
  ) as HTMLButtonElement | null

  const btn = document.createElement("button")
  btn.id = HUD_HEADER_BTN_ID
  btn.type = "button"
  btn.className =
    siblingIconBtn?.className ||
    "MuiButtonBase-root MuiIconButton-root MuiIconButton-colorInherit MuiIconButton-sizeMedium"
  btn.setAttribute("aria-label", "메이저배틀 관제탑 HUD")
  btn.title = "메이저배틀 관제탑 HUD 열기/닫기 (/hud)"
  btn.innerHTML = SWORD_SHIELD_SVG
  btn.style.color = "inherit"

  btn.addEventListener("click", (e) => {
    e.preventDefault()
    e.stopPropagation()
    toggleMajorBattleHud()
  })

  const insertAnchor =
    avatarBtn.parentElement.tagName === "SPAN" &&
    avatarBtn.parentElement.parentElement
      ? avatarBtn.parentElement
      : avatarBtn

  insertAnchor.parentElement?.insertBefore(btn, insertAnchor)
}

export function initMajorBattleHud(): void {
  if (typeof window !== "undefined" && window !== window.top) return
  registerBuffSpawnerUndoHook()
  ensureHudMounted()

  const observer = new MutationObserver(() => {
    if (lastKnownOwnerVisible && !document.getElementById(HUD_HEADER_BTN_ID)) {
      injectHudHeaderButton()
    }
  })
  observer.observe(document.body, { childList: true, subtree: true })
}
