import React, { useEffect, useMemo, useState } from "react"

import {
  BUFF_CATALOG,
  type BuffCatalogEntry,
  type BuffCategory
} from "~major-battle/data/buffs.generated"
import {
  BUFF_CATEGORY_COLORS,
  getRecentBuffSpawns,
  removeSpawnedBuffToken,
  spawnBuffToken,
  subscribeRecentBuffSpawns,
  type BuffTokenKindOption,
  type SpawnedBuffRecord
} from "~major-battle/hud/buff-spawner"
import { showToast } from "~utils/isolated/toast"
import type { CcfoliaCharacter } from "~utils/types"

export interface BuffsTabProps {
  allCharacters: CcfoliaCharacter[]
  scoreboardCharacterId: string | null
}

const ALL_CATEGORIES: Array<"전체" | BuffCategory> = [
  "전체",
  "버프",
  "디버프",
  "상태",
  "스탯",
  "패시브"
]

interface BuffDragState {
  entry: BuffCatalogEntry
  startX: number
  startY: number
  x: number
  y: number
  active: boolean
}

export function BuffsTab({
  allCharacters,
  scoreboardCharacterId
}: BuffsTabProps) {
  const [query, setQuery] = useState("")
  const [categoryFilter, setCategoryFilter] = useState<"전체" | BuffCategory>(
    "전체"
  )
  const [onlyStackable, setOnlyStackable] = useState(false)

  // 스폰 공통 옵션
  const [targetCharId, setTargetCharId] = useState<string>("")
  const [tokenKind, setTokenKind] = useState<BuffTokenKindOption>("auto")
  const [gridSize, setGridSize] = useState<number>(2)
  const [stackCount, setStackCount] = useState<number>(1)
  const [announceChat, setAnnounceChat] = useState<boolean>(true)

  const [busyName, setBusyName] = useState<string | null>(null)
  const [expandedNotes, setExpandedNotes] = useState<Record<string, boolean>>({})

  // 즉석 커스텀 버프 생성기
  const [showCustomForm, setShowCustomForm] = useState(false)
  const [customName, setCustomName] = useState("")
  const [customCategory, setCustomCategory] = useState<BuffCategory>("디버프")
  const [customStackable, setCustomStackable] = useState(false)
  const [customImageUrl, setCustomImageUrl] = useState("")
  const [customEffect, setCustomEffect] = useState("")

  // 최근 생성 기록
  const [recentList, setRecentList] = useState<readonly SpawnedBuffRecord[]>(
    () => getRecentBuffSpawns()
  )

  // 보드 직접 드래그 배치 상태
  const [dragState, setDragState] = useState<BuffDragState | null>(null)

  useEffect(() => {
    return subscribeRecentBuffSpawns(() => {
      setRecentList([...getRecentBuffSpawns()])
    })
  }, [])

  const targetCandidates = useMemo(
    () =>
      allCharacters.filter(
        (c) => !scoreboardCharacterId || c._id !== scoreboardCharacterId
      ),
    [allCharacters, scoreboardCharacterId]
  )

  const categoryCounts = useMemo(() => {
    const counts: Record<string, number> = { 전체: BUFF_CATALOG.length }
    for (const item of BUFF_CATALOG) {
      counts[item.category] = (counts[item.category] || 0) + 1
    }
    return counts
  }, [])

  const filteredBuffs = useMemo(() => {
    const q = query.trim().toLowerCase()
    return BUFF_CATALOG.filter((item) => {
      if (categoryFilter !== "전체" && item.category !== categoryFilter) {
        return false
      }
      if (onlyStackable && !item.stackable) {
        return false
      }
      if (!q) return true
      return (
        item.name.toLowerCase().includes(q) ||
        item.effect.toLowerCase().includes(q) ||
        Boolean(item.note && item.note.toLowerCase().includes(q))
      )
    })
  }, [query, categoryFilter, onlyStackable])

  const executeSpawn = async (
    entry: BuffCatalogEntry,
    dropPoint?: { clientX: number; clientY: number }
  ) => {
    if (busyName) return
    setBusyName(entry.name)
    try {
      const rec = await spawnBuffToken(entry, {
        tokenKind,
        gridSize,
        stackCount,
        targetCharacterId: dropPoint ? targetCharId || null : targetCharId || null,
        dropClientPoint: dropPoint || null,
        announceChat
      })
      showToast(
        `✨ [${rec.category}: ${rec.buffName}] 토큰 생성 완료${rec.targetCharacterName ? ` (${rec.targetCharacterName})` : ""}`
      )
    } catch (err: any) {
      showToast(`❌ ${err?.message || "버프 토큰 생성에 실패했습니다."}`)
    } finally {
      setBusyName(null)
    }
  }

  // 포인터 드래그 핸들러 (보드로 끌어다 놓기)
  useEffect(() => {
    if (!dragState) return

    const onMove = (e: PointerEvent) => {
      const moved =
        Math.hypot(e.clientX - dragState.startX, e.clientY - dragState.startY) > 6
      setDragState((prev) =>
        prev
          ? {
              ...prev,
              x: e.clientX,
              y: e.clientY,
              active: prev.active || moved
            }
          : null
      )
    }

    const onUp = (e: PointerEvent) => {
      const current = dragState
      setDragState(null)
      if (!current.active) return

      const elUnder = document.elementFromPoint(e.clientX, e.clientY)
      if (elUnder && elUnder.closest("#mbh-major-hud-root")) {
        return
      }
      void executeSpawn(current.entry, {
        clientX: e.clientX,
        clientY: e.clientY
      })
    }

    window.addEventListener("pointermove", onMove, true)
    window.addEventListener("pointerup", onUp, true)
    return () => {
      window.removeEventListener("pointermove", onMove, true)
      window.removeEventListener("pointerup", onUp, true)
    }
  }, [dragState, tokenKind, gridSize, stackCount, targetCharId, announceChat])

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
      {/* 1. 생성 배치 설정 카드 */}
      <div className="mbh-hud-card">
        <div className="mbh-hud-section-title">
          <span>🎯 버프/디버프 토큰 배치 설정</span>
          <button
            type="button"
            className="mbh-hud-btn mbh-hud-btn-sm"
            onClick={() => setShowCustomForm((v) => !v)}
          >
            {showCustomForm ? "▲ 커스텀 닫기" : "+ 즉석 커스텀 토큰"}
          </button>
        </div>

        <div className="mbh-hud-row">
          <select
            className="mbh-hud-select"
            style={{ flex: 1, minWidth: "145px" }}
            value={targetCharId}
            onChange={(e) => setTargetCharId(e.target.value)}
          >
            <option value="">📍 화면 중앙에 배치 (대상 미지정)</option>
            {targetCandidates.map((c) => (
              <option key={c._id} value={c._id}>
                👤 {c.name} 주변 빈칸에 배치
              </option>
            ))}
          </select>

          <select
            className="mbh-hud-select"
            title="토큰 생성 종류"
            value={tokenKind}
            onChange={(e) => setTokenKind(e.target.value as BuffTokenKindOption)}
          >
            <option value="auto">자동 (아이콘 우선)</option>
            <option value="roomItem">스크린 패널</option>
            <option value="roomMarker">마커 패널</option>
          </select>
        </div>

        <div className="mbh-hud-row" style={{ justifyContent: "space-between" }}>
          <div className="mbh-hud-row">
            <span className="mbh-hud-muted">크기</span>
            {[1, 2, 3].map((sz) => (
              <button
                key={sz}
                type="button"
                className={`mbh-hud-chip ${gridSize === sz ? "selected" : ""}`}
                onClick={() => setGridSize(sz)}
              >
                {sz}×{sz}
              </button>
            ))}

            <span className="mbh-hud-muted" style={{ marginLeft: "4px" }}>
              중첩수
            </span>
            <input
              className="mbh-hud-input"
              type="number"
              min={1}
              max={99}
              style={{ width: "48px", padding: "3px 5px" }}
              value={stackCount}
              onChange={(e) =>
                setStackCount(Math.max(1, Number(e.target.value) || 1))
              }
            />
          </div>

          <label
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: "4px",
              cursor: "pointer"
            }}
          >
            <input
              type="checkbox"
              checked={announceChat}
              onChange={(e) => setAnnounceChat(e.target.checked)}
            />
            <span className="mbh-hud-muted">채팅 알림</span>
          </label>
        </div>

        {/* 시트 외 즉석 커스텀 생성 폼 */}
        {showCustomForm && (
          <div
            style={{
              background: "#131722",
              border: "1px solid rgba(96,165,250,0.35)",
              borderRadius: "7px",
              padding: "8px",
              display: "flex",
              flexDirection: "column",
              gap: "6px"
            }}
          >
            <div className="mbh-hud-row">
              <input
                className="mbh-hud-input"
                placeholder="커스텀 상태명"
                style={{ flex: 1 }}
                value={customName}
                onChange={(e) => setCustomName(e.target.value)}
              />
              <select
                className="mbh-hud-select"
                value={customCategory}
                onChange={(e) =>
                  setCustomCategory(e.target.value as BuffCategory)
                }
              >
                {(["버프", "디버프", "상태", "스탯", "패시브"] as BuffCategory[]).map(
                  (cat) => (
                    <option key={cat} value={cat}>
                      {cat}
                    </option>
                  )
                )}
              </select>
              <label
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: "3px",
                  fontSize: "11px"
                }}
              >
                <input
                  type="checkbox"
                  checked={customStackable}
                  onChange={(e) => setCustomStackable(e.target.checked)}
                />
                <span>중첩</span>
              </label>
            </div>

            <input
              className="mbh-hud-input"
              placeholder="아이콘 이미지 URL (선택, 비우면 마커로 생성)"
              value={customImageUrl}
              onChange={(e) => setCustomImageUrl(e.target.value)}
            />

            <textarea
              className="mbh-hud-textarea"
              placeholder="효과 텍스트 설명"
              value={customEffect}
              onChange={(e) => setCustomEffect(e.target.value)}
            />

            <div className="mbh-hud-row" style={{ justifyContent: "flex-end" }}>
              <button
                type="button"
                className="mbh-hud-btn mbh-hud-btn-primary"
                disabled={Boolean(busyName) || !customName.trim()}
                onClick={() => {
                  const entry: BuffCatalogEntry = {
                    name: customName.trim(),
                    category: customCategory,
                    stackable: customStackable,
                    effect: customEffect.trim(),
                    imageUrl: customImageUrl.trim() || undefined
                  }
                  void executeSpawn(entry)
                }}
              >
                + 커스텀 토큰 보드 생성
              </button>
            </div>
          </div>
        )}
      </div>

      {/* 2. 최근 생성한 토큰 빠른 회수 바 */}
      {recentList.length > 0 && (
        <div className="mbh-hud-card" style={{ padding: "8px 10px" }}>
          <div className="mbh-hud-section-title">
            <span>🕒 최근 생성된 버프 토큰 ({recentList.length})</span>
            <span className="mbh-hud-muted">클릭하여 즉시 회수</span>
          </div>
          <div className="mbh-hud-row" style={{ gap: "4px" }}>
            {recentList.slice(0, 8).map((rec) => (
              <button
                key={rec.tokenId}
                type="button"
                className="mbh-hud-btn mbh-hud-btn-sm mbh-hud-btn-danger"
                title="보드에서 이 토큰 삭제"
                onClick={() => {
                  void removeSpawnedBuffToken(rec.tokenId)
                    .then(() =>
                      showToast(`🗑️ [${rec.buffName}] 토큰을 보드에서 회수했습니다.`)
                    )
                    .catch((err: any) =>
                      showToast(`❌ ${err?.message || "토큰 삭제 실패"}`)
                    )
                }}
              >
                <span>
                  {rec.buffName}
                  {rec.stackCount > 1 ? `×${rec.stackCount}` : ""}
                </span>
                <span>✕</span>
              </button>
            ))}
          </div>
        </div>
      )}

      {/* 3. 도감 검색 & 분류 필터 & 목록 */}
      <div className="mbh-hud-card">
        <div className="mbh-hud-row">
          <input
            className="mbh-hud-input"
            placeholder="🔍 버프 이름 · 효과 · 비고 검색..."
            style={{ flex: 1 }}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          {query && (
            <button
              type="button"
              className="mbh-hud-btn mbh-hud-btn-sm"
              onClick={() => setQuery("")}
            >
              초기화
            </button>
          )}
          <label
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: "3px",
              cursor: "pointer"
            }}
          >
            <input
              type="checkbox"
              checked={onlyStackable}
              onChange={(e) => setOnlyStackable(e.target.checked)}
            />
            <span className="mbh-hud-muted">중첩만</span>
          </label>
        </div>

        <div className="mbh-hud-row" style={{ gap: "4px" }}>
          {ALL_CATEGORIES.map((cat) => (
            <button
              key={cat}
              type="button"
              className={`mbh-hud-chip ${categoryFilter === cat ? "selected" : ""}`}
              onClick={() => setCategoryFilter(cat)}
            >
              <span>{cat}</span>
              <span style={{ opacity: 0.7, fontSize: "10px" }}>
                {categoryCounts[cat] || 0}
              </span>
            </button>
          ))}
        </div>

        <div className="mbh-hud-muted" style={{ fontSize: "11px" }}>
          검색 결과 {filteredBuffs.length}건 · [✥ 드래그] 버튼을 끌어 보드 원하는 칸에 놓으면 그 자리에 즉시 생성됩니다.
        </div>

        <div
          style={{
            display: "flex",
            flexDirection: "column",
            gap: "6px",
            maxHeight: "360px",
            overflowY: "auto",
            paddingRight: "2px"
          }}
        >
          {filteredBuffs.map((entry) => {
            const catColor = BUFF_CATEGORY_COLORS[entry.category] || "#475569"
            const noteOpen = Boolean(expandedNotes[entry.name])

            return (
              <div key={`${entry.category}:${entry.name}`} className="mbh-hud-buff-item">
                {entry.imageUrl ? (
                  <img
                    className="mbh-hud-buff-thumb"
                    src={entry.imageUrl}
                    alt={entry.name}
                    loading="lazy"
                  />
                ) : (
                  <div
                    className="mbh-hud-buff-fallback"
                    style={{ background: catColor }}
                  >
                    {entry.name.slice(0, 2)}
                  </div>
                )}

                <div style={{ flex: 1, minWidth: 0 }}>
                  <div
                    className="mbh-hud-row"
                    style={{ justifyContent: "space-between", gap: "4px" }}
                  >
                    <div className="mbh-hud-row" style={{ gap: "5px" }}>
                      <span style={{ fontWeight: 700, color: "#f8fafc", fontSize: "13px" }}>
                        {entry.name}
                      </span>
                      <span
                        className="mbh-hud-badge"
                        style={{
                          background: `${catColor}33`,
                          border: `1px solid ${catColor}88`,
                          color: "#f8fafc"
                        }}
                      >
                        {entry.category}
                      </span>
                      {entry.stackable && (
                        <span
                          className="mbh-hud-badge"
                          style={{ color: "#fcd34d" }}
                        >
                          중첩가능
                        </span>
                      )}
                    </div>

                    <div className="mbh-hud-row" style={{ gap: "4px" }}>
                      <button
                        type="button"
                        className="mbh-hud-btn mbh-hud-btn-sm"
                        title="끌어서 보드 원하는 위치에 놓기"
                        style={{ cursor: "grab" }}
                        onPointerDown={(e) => {
                          if (e.button !== 0) return
                          e.preventDefault()
                          setDragState({
                            entry,
                            startX: e.clientX,
                            startY: e.clientY,
                            x: e.clientX,
                            y: e.clientY,
                            active: false
                          })
                        }}
                      >
                        ✥ 드래그
                      </button>

                      <button
                        type="button"
                        className="mbh-hud-btn mbh-hud-btn-sm mbh-hud-btn-primary"
                        disabled={busyName !== null}
                        onClick={() => void executeSpawn(entry)}
                      >
                        + 생성
                      </button>
                    </div>
                  </div>

                  {entry.effect && (
                    <div
                      style={{
                        marginTop: "4px",
                        color: "#cbd5e1",
                        fontSize: "11.5px",
                        whiteSpace: "pre-line"
                      }}
                    >
                      {entry.effect}
                    </div>
                  )}

                  {entry.note && (
                    <div style={{ marginTop: "3px" }}>
                      <button
                        type="button"
                        style={{
                          background: "none",
                          border: "none",
                          color: "#93c5fd",
                          fontSize: "11px",
                          padding: 0,
                          cursor: "pointer"
                        }}
                        onClick={() =>
                          setExpandedNotes((prev) => ({
                            ...prev,
                            [entry.name]: !prev[entry.name]
                          }))
                        }
                      >
                        {noteOpen ? "▲ 비고 접기" : "▼ 비고 보기"}
                      </button>
                      {noteOpen && (
                        <div
                          style={{
                            marginTop: "3px",
                            padding: "5px 7px",
                            borderRadius: "5px",
                            background: "rgba(15,23,42,0.7)",
                            color: "#94a3b8",
                            fontSize: "11px",
                            whiteSpace: "pre-line"
                          }}
                        >
                          {entry.note}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              </div>
            )
          })}
        </div>
      </div>

      {/* 보드 드래그 고스트 프리뷰 */}
      {dragState?.active && (
        <div
          className="mbh-hud-drag-ghost"
          style={{
            left: `${dragState.x + 14}px`,
            top: `${dragState.y + 14}px`
          }}
        >
          {dragState.entry.imageUrl && (
            <img
              src={dragState.entry.imageUrl}
              alt=""
              style={{ width: "28px", height: "28px", borderRadius: "5px" }}
            />
          )}
          <div>
            <div style={{ fontWeight: 700, fontSize: "12.5px" }}>
              {dragState.entry.name}
            </div>
            <div style={{ fontSize: "10.5px", color: "#93c5fd" }}>
              보드 위에 놓으면 토큰 생성 ({gridSize}×{gridSize})
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
