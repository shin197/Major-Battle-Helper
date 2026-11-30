import React, { useEffect, useMemo, useState } from "react"

import {
  BUFF_CATALOG,
  type BuffCatalogEntry,
  type BuffCategory
} from "~major-battle/data/buffs.generated"
import {
  BUFF_CATEGORY_COLORS,
  spawnBuffToken
} from "~major-battle/hud/buff-spawner"
import { showToast } from "~utils/isolated/toast"

const ALL_CATEGORIES: Array<"전체" | BuffCategory> = [
  "전체",
  "버프",
  "디버프",
  "상태",
  "스탯",
  "패시브"
]

// 이미지가 존재하는 항목만 검색/노출 대상에 포함
const SEARCHABLE_BUFFS: readonly BuffCatalogEntry[] = BUFF_CATALOG.filter(
  (item) => Boolean(item.imageUrl && item.imageUrl.trim())
)

interface BuffDragState {
  entry: BuffCatalogEntry
  startX: number
  startY: number
  x: number
  y: number
  active: boolean
}

export function BuffsTab() {
  const [query, setQuery] = useState("")
  const [categoryFilter, setCategoryFilter] = useState<"전체" | BuffCategory>(
    "전체"
  )
  const [onlyStackable, setOnlyStackable] = useState(false)
  const [busyName, setBusyName] = useState<string | null>(null)

  // 이미지 드래그 핸들 상태
  const [dragState, setDragState] = useState<BuffDragState | null>(null)

  const categoryCounts = useMemo(() => {
    const counts: Record<string, number> = { 전체: SEARCHABLE_BUFFS.length }
    for (const item of SEARCHABLE_BUFFS) {
      counts[item.category] = (counts[item.category] || 0) + 1
    }
    return counts
  }, [])

  const filteredBuffs = useMemo(() => {
    const q = query.trim().toLowerCase()
    return SEARCHABLE_BUFFS.filter((item) => {
      if (categoryFilter !== "전체" && item.category !== categoryFilter) {
        return false
      }
      if (onlyStackable && !item.stackable) {
        return false
      }
      if (!q) return true
      return (
        item.name.toLowerCase().includes(q) ||
        item.effect.toLowerCase().includes(q)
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
      await spawnBuffToken(entry, {
        dropClientPoint: dropPoint || null
      })
      showToast(`✨ [${entry.name}] 버프 토큰이 추가되었습니다.`)
    } catch (err: any) {
      showToast(`❌ ${err?.message || "버프 토큰 생성에 실패했습니다."}`)
    } finally {
      setBusyName(null)
    }
  }

  // 이미지 드래그 앤 드롭 → 보드 배치 핸들러
  useEffect(() => {
    if (!dragState) return

    const onMove = (e: PointerEvent) => {
      const moved =
        Math.hypot(e.clientX - dragState.startX, e.clientY - dragState.startY) > 5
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
  }, [dragState])

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
      <div className="mbh-hud-card">
        <div className="mbh-hud-row">
          <input
            className="mbh-hud-input"
            placeholder="🔍 버프 이름 · 효과 검색..."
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
          검색 결과 {filteredBuffs.length}건 · 아이콘 이미지를 보드로 끌어다 놓거나 [+ 추가]로 (0, 0)에 생성합니다.
        </div>

        <div
          style={{
            display: "flex",
            flexDirection: "column",
            gap: "6px",
            maxHeight: "430px",
            overflowY: "auto",
            paddingRight: "2px"
          }}
        >
          {filteredBuffs.map((entry) => {
            const catColor = BUFF_CATEGORY_COLORS[entry.category] || "#475569"

            return (
              <div
                key={`${entry.category}:${entry.name}`}
                className="mbh-hud-buff-item"
              >
                {/* 이미지를 드래그 핸들로 사용 */}
                <img
                  className="mbh-hud-buff-thumb"
                  src={entry.imageUrl}
                  alt={entry.name}
                  title="드래그하여 보드에 배치"
                  draggable={false}
                  loading="lazy"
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
                />

                <div style={{ flex: 1, minWidth: 0 }}>
                  <div
                    className="mbh-hud-row"
                    style={{ justifyContent: "space-between", gap: "4px" }}
                  >
                    <div className="mbh-hud-row" style={{ gap: "5px" }}>
                      <span
                        style={{
                          fontWeight: 700,
                          color: "#f8fafc",
                          fontSize: "13px"
                        }}
                      >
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

                    <button
                      type="button"
                      className="mbh-hud-btn mbh-hud-btn-sm mbh-hud-btn-primary"
                      disabled={busyName !== null}
                      title="(x:0, y:0) 위치에 생성"
                      onClick={() => void executeSpawn(entry)}
                    >
                      + 추가
                    </button>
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
              보드에 놓아 배치 (2×2 · 크기고정)
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
