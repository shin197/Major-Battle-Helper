import React, { useMemo, useState } from "react"

import { ccf } from "~core/isolated/ccfolia-api"
import { resolveOverlayExtConfig, resolveStructKind } from "~utils/extension-objects"
import { showToast } from "~utils/isolated/toast"
import { formatTagBracket, parseTagInputList } from "~utils/tag-utils"
import type { BoardStructPartRef, BoardToken, OverlayExtConfig } from "~utils/types"

import {
  DeleteObjectFooterCard,
  shortTokenOptionLabel,
  type SpecializedObjectEditorProps,
  StructTagsCard,
  TOKEN_TYPE_COLORS,
  TOKEN_TYPE_LABELS,
  tokenDisplayName
} from "./shared-ui"

function extractFirstRef(val: any): BoardStructPartRef | null {
  if (!val) return null
  const arr = Array.isArray(val) ? val : [val]
  return arr.find((r): r is BoardStructPartRef => !!r && !!r.tokenId) || null
}

export function OverlayEditorPanel(props: SpecializedObjectEditorProps) {
  const {
    struct,
    storeData,
    allTokensWithHidden,
    isSaving,
    onUpdateDraft,
    onRequestBoardPick,
    onBulkManipulate,
    onSaveAsTemplate,
    onAddStructTags,
    onRemoveStructTag,
    onDeleteObject
  } = props

  const [manualTargetId, setManualTargetId] = useState("")
  const [busyAttach, setBusyAttach] = useState(false)

  const stickerRef = useMemo(() => extractFirstRef(struct.parts?.sticker), [struct.parts])
  const targetRef = useMemo(() => extractFirstRef(struct.parts?.target), [struct.parts])

  const tokenById = useMemo(() => {
    const m = new Map<string, BoardToken>()
    for (const tk of allTokensWithHidden) m.set(tk.id, tk)
    return m
  }, [allTokensWithHidden])

  const liveSticker = stickerRef?.tokenId ? tokenById.get(stickerRef.tokenId) || null : null
  const liveTarget = targetRef?.tokenId ? tokenById.get(targetRef.tokenId) || null : null
  const stickerType = liveSticker?.type || stickerRef?.tokenType || "roomItem"

  const allStickerTokenIds = useMemo(() => {
    const set = new Set<string>()
    for (const st of storeData.structs) {
      const sc = storeData.schemas.find((x) => x.id === st.schemaId) || null
      if (resolveStructKind(st, sc) !== "overlay") continue
      const ref = extractFirstRef(st.parts?.sticker)
      if (ref?.tokenId) set.add(ref.tokenId)
    }
    return set
  }, [storeData.structs, storeData.schemas])

  const targetCandidates = useMemo(
    () =>
      allTokensWithHidden.filter(
        (t) =>
          t.type === stickerType &&
          t.id !== stickerRef?.tokenId &&
          !allStickerTokenIds.has(t.id)
      ),
    [allTokensWithHidden, stickerType, stickerRef?.tokenId, allStickerTokenIds]
  )

  const extCfg = useMemo(() => resolveOverlayExtConfig(struct.extConfig), [struct.extConfig])
  const [tagFilterInput, setTagFilterInput] = useState(() =>
    extCfg.targetTagFilter.map(formatTagBracket).join(" ")
  )

  const patchExtConfig = (patch: Partial<OverlayExtConfig>) => {
    onUpdateDraft((s) => ({
      ...s,
      extConfig: {
        ...(s.extConfig || {}),
        copyDescription: true,
        ...patch
      },
      updatedAt: Date.now()
    }))
  }

  const handleAttachTarget = async (nextTargetId: string | null) => {
    setBusyAttach(true)
    try {
      const res = await ccf.structs.attachOverlayToTarget(struct.id, nextTargetId)
      if (!res.attached && res.reason) {
        showToast(`\u{2757} ${res.reason}`)
        return
      }
      if (nextTargetId) {
        const tgt = tokenById.get(nextTargetId)
        onUpdateDraft(
          (s) => ({
            ...s,
            parts: {
              ...(s.parts || {}),
              target: tgt
                ? {
                    tokenId: tgt.id,
                    tokenType: tgt.type,
                    lastLabel: tokenDisplayName(tgt),
                    lastImageUrl: tgt.imageUrl
                  }
                : { tokenId: nextTargetId, tokenType: stickerType }
            },
            updatedAt: Date.now()
          }),
          true
        )
        showToast(`\u{2728} '${tgt ? tokenDisplayName(tgt) : "타겟"}'에 부착했습니다.`)
      } else {
        onUpdateDraft(
          (s) => ({
            ...s,
            parts: { ...(s.parts || {}), target: null },
            updatedAt: Date.now()
          }),
          true
        )
        showToast("타겟에서 스티커를 떼어냈습니다.")
      }
    } catch (err: any) {
      showToast(`\u{2757} 스티커 부착 처리 실패: ${err?.message || "오류"}`)
    } finally {
      setBusyAttach(false)
    }
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "10px", minWidth: 0 }}>
      {/* 헤더: 이름 + 빠른 액션 */}
      <div
        style={{
          display: "grid",
          gridTemplateColumns: "1fr auto",
          gap: "8px",
          alignItems: "end"
        }}
      >
        <div>
          <label
            style={{ display: "block", fontSize: "11.5px", color: "#94a3b8", marginBottom: "4px" }}
          >
            스티커 이름
          </label>
          <input
            className="mb-st-input"
            style={{ width: "100%" }}
            value={struct.name}
            onChange={(e) =>
              onUpdateDraft((s) => ({ ...s, name: e.target.value, updatedAt: Date.now() }))
            }
          />
        </div>
        <div style={{ display: "flex", gap: "6px" }}>
          {liveSticker && (
            <button
              type="button"
              className="mb-st-btn"
              onClick={() => void onBulkManipulate([liveSticker], "select", true)}
            >
              {"\u{1F3AF}"} 보드에서 선택
            </button>
          )}
          <button
            type="button"
            className="mb-st-btn mb-st-btn-pick"
            disabled={isSaving}
            onClick={() => void onSaveAsTemplate()}
          >
            {"\u{1F4E6}"} 템플릿 저장
          </button>
        </div>
      </div>

      {/* 귀속된 스티커 본체 토큰 (변경 불가, 읽기 전용) */}
      <div className="mb-st-card" style={{ gap: "8px" }}>
        <div style={{ display: "flex", alignItems: "center", gap: "6px" }}>
          <span style={{ fontSize: "12.5px", fontWeight: 700, color: "#e2e8f0" }}>
            스티커 본체
          </span>
          <span
            className="mb-st-badge"
            style={{
              color: TOKEN_TYPE_COLORS[stickerType],
              background: `${TOKEN_TYPE_COLORS[stickerType]}18`,
              border: `1px solid ${TOKEN_TYPE_COLORS[stickerType]}44`
            }}
          >
            {TOKEN_TYPE_LABELS[stickerType]}
          </span>
        </div>

        {stickerRef ? (
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: "9px",
              padding: "8px 10px",
              borderRadius: "8px",
              background: "rgba(15,23,42,.55)",
              border: "1px solid rgba(255,255,255,.08)",
              minWidth: 0
            }}
          >
            {(liveSticker?.imageUrl || stickerRef.lastImageUrl) && (
              <img
                className="mb-st-thumb"
                src={liveSticker?.imageUrl || stickerRef.lastImageUrl}
                alt=""
              />
            )}
            <div style={{ minWidth: 0, flex: 1 }}>
              <div
                style={{
                  fontSize: "13px",
                  fontWeight: 700,
                  color: "#f8fafc",
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  whiteSpace: "nowrap"
                }}
              >
                {liveSticker
                  ? tokenDisplayName(liveSticker)
                  : stickerRef.lastLabel || stickerRef.tokenId}
              </div>
              <div style={{ fontSize: "11px", color: "#94a3b8" }}>
                {liveSticker
                  ? `좌표 (${Math.round(liveSticker.x)}, ${Math.round(liveSticker.y)}) · 크기 ${liveSticker.width}×${liveSticker.height}칸`
                  : "장면 외 / 숨김"}
              </div>
            </div>
          </div>
        ) : (
          <div style={{ fontSize: "12px", color: "#94a3b8" }}>본체 토큰 정보 없음</div>
        )}
      </div>

      {/* 부착 타겟 상태 */}
      <div
        className="mb-st-card"
        style={{
          borderColor: targetRef ? "rgba(192,132,252,.4)" : "rgba(255,255,255,.1)",
          background: targetRef ? "rgba(192,132,252,.07)" : "rgba(255,255,255,.02)"
        }}
      >
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: "8px",
            flexWrap: "wrap"
          }}
        >
          <span style={{ fontSize: "12.5px", fontWeight: 700, color: "#e9d5ff" }}>
            부착 타겟 {targetRef ? "(부착됨)" : "(미부착)"}
          </span>
          <div style={{ display: "flex", gap: "6px" }}>
            <button
              type="button"
              className="mb-st-btn mb-st-btn-pick"
              style={{ padding: "4px 9px", fontSize: "11.5px" }}
              disabled={busyAttach}
              onClick={() =>
                onRequestBoardPick(`부착할 ${TOKEN_TYPE_LABELS[stickerType]} 클릭`, (picked) => {
                  if (picked.type !== stickerType) {
                    showToast(
                      `\u{2757} ${TOKEN_TYPE_LABELS[stickerType]} 스티커는 ${TOKEN_TYPE_LABELS[stickerType]}에만 부착할 수 있습니다.`
                    )
                    return
                  }
                  if (allStickerTokenIds.has(picked.id)) {
                    showToast("\u{2757} 스티커끼리는 서로 부착할 수 없습니다.")
                    return
                  }
                  void handleAttachTarget(picked.id)
                })
              }
            >
              {"\u{1F3AF}"} 타겟 지정
            </button>
            {targetRef && (
              <button
                type="button"
                className="mb-st-btn"
                style={{ padding: "4px 9px", fontSize: "11.5px" }}
                disabled={busyAttach}
                onClick={() => void handleAttachTarget(null)}
              >
                타겟에서 떼어내기
              </button>
            )}
          </div>
        </div>

        {targetRef ? (
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: "9px",
              padding: "8px 10px",
              borderRadius: "8px",
              background: "rgba(15,23,42,.55)",
              border: "1px solid rgba(192,132,252,.28)",
              minWidth: 0
            }}
          >
            {(liveTarget?.imageUrl || targetRef.lastImageUrl) && (
              <img
                className="mb-st-thumb"
                src={liveTarget?.imageUrl || targetRef.lastImageUrl}
                alt=""
              />
            )}
            <div style={{ minWidth: 0, flex: 1 }}>
              <div
                style={{
                  fontSize: "13px",
                  fontWeight: 700,
                  color: "#f8fafc",
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  whiteSpace: "nowrap"
                }}
              >
                {liveTarget ? tokenDisplayName(liveTarget) : targetRef.lastLabel || targetRef.tokenId}
              </div>
              <div style={{ fontSize: "11px", color: "#94a3b8" }}>
                {liveTarget
                  ? `좌표 (${Math.round(liveTarget.x)}, ${Math.round(liveTarget.y)})`
                  : "장면 외 / 숨김"}
              </div>
            </div>
          </div>
        ) : (
          <div style={{ fontSize: "12px", color: "#94a3b8" }}>
            같은 종류({TOKEN_TYPE_LABELS[stickerType]})의 토큰 위에 완전히 겹치게 놓으면 자동 부착됩니다.
          </div>
        )}

        <div style={{ display: "flex", gap: "6px", alignItems: "center", minWidth: 0 }}>
          <select
            className="mb-st-select"
            style={{ flex: 1, width: 0, fontSize: "12px" }}
            value={manualTargetId}
            onChange={(e) => setManualTargetId(e.target.value)}
          >
            <option value="">-- 목록에서 {TOKEN_TYPE_LABELS[stickerType]} 타겟 선택 --</option>
            {targetCandidates.map((tk) => (
              <option key={tk.id} value={tk.id}>
                {shortTokenOptionLabel(tk)}
              </option>
            ))}
          </select>
          <button
            type="button"
            className="mb-st-btn mb-st-btn-primary"
            disabled={!manualTargetId || busyAttach}
            onClick={() => {
              if (!manualTargetId) return
              void handleAttachTarget(manualTargetId)
              setManualTargetId("")
            }}
          >
            부착
          </button>
        </div>
      </div>

      {/* 자동 부착 조건 & 클릭 액션 복사 */}
      <div className="mb-st-card" style={{ gap: "8px" }}>
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "8px" }}>
          <div>
            <label
              style={{ display: "block", fontSize: "11.5px", color: "#94a3b8", marginBottom: "4px" }}
            >
              타겟 태그 필터 (선택)
            </label>
            <input
              className="mb-st-input"
              style={{ width: "100%", fontSize: "12px" }}
              value={tagFilterInput}
              onChange={(e) => {
                setTagFilterInput(e.target.value)
                patchExtConfig({ targetTagFilter: parseTagInputList(e.target.value) })
              }}
              placeholder="예: #카드 #유닛"
            />
          </div>
          <div>
            <label
              style={{ display: "block", fontSize: "11.5px", color: "#94a3b8", marginBottom: "4px" }}
            >
              타겟 이름 필터 (선택)
            </label>
            <input
              className="mb-st-input"
              style={{ width: "100%", fontSize: "12px" }}
              value={extCfg.targetLabelFilter}
              onChange={(e) => patchExtConfig({ targetLabelFilter: e.target.value })}
              placeholder="예: 보스"
            />
          </div>
        </div>

        <label
          style={{
            display: "inline-flex",
            alignItems: "center",
            gap: "7px",
            fontSize: "12px",
            cursor: "pointer"
          }}
        >
          <input
            type="checkbox"
            checked={extCfg.copyClickAction}
            onChange={(e) => patchExtConfig({ copyClickAction: e.target.checked })}
          />
          <span>타겟 클릭 액션 복사 (설명란은 항상 자동 복사됨)</span>
        </label>
      </div>

      {/* 태그 */}
      <StructTagsCard
        struct={struct}
        isSaving={isSaving}
        onAddTags={onAddStructTags}
        onRemoveTag={onRemoveStructTag}
      />

      {/* 연결 해제 */}
      <DeleteObjectFooterCard
        objectLabel="스티커"
        isSaving={isSaving}
        onUnlinkOnly={() => onDeleteObject("unlink_only")}
      />
    </div>
  )
}
