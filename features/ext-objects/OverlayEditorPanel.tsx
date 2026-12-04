import React, { useMemo, useState } from "react"

import { ccf } from "~core/isolated/ccfolia-api"
import {
  resolveEffectiveAutoDelete,
  resolveOverlayExtConfig,
  resolveStructKind
} from "~utils/extension-objects"
import { showToast } from "~utils/isolated/toast"
import { formatTagBracket, parseTagInputList } from "~utils/tag-utils"
import type { BoardStructPartRef, BoardToken, OverlayExtConfig } from "~utils/types"

import {
  DeleteObjectFooterCard,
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
    schema,
    storeData,
    allTokensWithHidden,
    tokenOwnerMap,
    isSaving,
    onUpdateDraft,
    onTransferAndBindTokens,
    onRequestBoardPick,
    onBulkManipulate,
    onSaveAsTemplate,
    onAddStructTags,
    onRemoveStructTag,
    onDeleteObject
  } = props

  const [swapStickerId, setSwapStickerId] = useState("")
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

  // 다른 스티커(overlay)의 본체 토큰 ID 집합 (스티커끼리 부착 방지)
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

  const stickerCandidates = useMemo(
    () =>
      allTokensWithHidden.filter(
        (t) =>
          (t.type === "roomItem" || t.type === "roomMarker") &&
          t.id !== stickerRef?.tokenId &&
          t.id !== targetRef?.tokenId
      ),
    [allTokensWithHidden, stickerRef?.tokenId, targetRef?.tokenId]
  )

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

  const effectiveAutoDelete = resolveEffectiveAutoDelete(struct, schema)
  const isMarkerOnly = stickerType === "roomMarker"

  const patchExtConfig = (patch: Partial<OverlayExtConfig>) => {
    onUpdateDraft((s) => ({
      ...s,
      extConfig: {
        ...(s.extConfig || {}),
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
        showToast(`❗ ${res.reason}`)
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
        showToast(`✨ '${tgt ? tokenDisplayName(tgt) : "타겟"}'에 스티커를 부착하고 속성을 복사했습니다.`)
      } else {
        onUpdateDraft(
          (s) => ({
            ...s,
            parts: { ...(s.parts || {}), target: null },
            updatedAt: Date.now()
          }),
          true
        )
        showToast("🔓 스티커 부착을 해제했습니다.")
      }
    } catch (err: any) {
      showToast(`❗ 스티커 부착 처리 실패: ${err?.message || "오류"}`)
    } finally {
      setBusyAttach(false)
    }
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "12px" }}>
      {/* 헤더: 이름 + 빠른 액션 */}
      <div
        style={{
          display: "grid",
          gridTemplateColumns: "1fr auto",
          gap: "10px",
          alignItems: "end"
        }}
      >
        <div>
          <label
            style={{ display: "block", fontSize: "12px", color: "#94a3b8", marginBottom: "5px" }}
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
              🎯 보드에서 선택
            </button>
          )}
          <button
            type="button"
            className="mb-st-btn mb-st-btn-pick"
            disabled={isSaving}
            onClick={() => void onSaveAsTemplate()}
          >
            📦 템플릿 저장
          </button>
        </div>
      </div>

      {/* 스티커 본체 토큰 카드 */}
      <div className="mb-st-card">
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: "8px",
            flexWrap: "wrap"
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: "6px" }}>
            <span style={{ fontSize: "13px", fontWeight: 700, color: "#c084fc" }}>
              ✨ 스티커 본체 토큰
            </span>
            <span
              className="mb-st-badge"
              style={{
                color: TOKEN_TYPE_COLORS[stickerType],
                background: `${TOKEN_TYPE_COLORS[stickerType]}18`,
                border: `1px solid ${TOKEN_TYPE_COLORS[stickerType]}44`
              }}
            >
              {TOKEN_TYPE_LABELS[stickerType]} 기반
            </span>
          </div>

          <button
            type="button"
            className="mb-st-btn mb-st-btn-pick"
            style={{ padding: "4px 9px", fontSize: "11.5px" }}
            onClick={() =>
              onRequestBoardPick("스티커 본체로 사용할 스크린/마커 선택", (picked) => {
                if (picked.type !== "roomItem" && picked.type !== "roomMarker") {
                  showToast("❗ 스티커는 스크린 패널 또는 마커 패널만 사용할 수 있습니다.")
                  return
                }
                onTransferAndBindTokens("sticker", [picked], "replace")
              })
            }
          >
            🎯 보드 클릭으로 변경
          </button>
        </div>

        {stickerRef ? (
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: "8px",
              padding: "8px 10px",
              borderRadius: "8px",
              background: "rgba(15,23,42,.55)",
              border: "1px solid rgba(255,255,255,.08)"
            }}
          >
            <div style={{ display: "flex", alignItems: "center", gap: "9px", minWidth: 0 }}>
              {(liveSticker?.imageUrl || stickerRef.lastImageUrl) && (
                <img
                  className="mb-st-thumb"
                  src={liveSticker?.imageUrl || stickerRef.lastImageUrl}
                  alt=""
                />
              )}
              <div style={{ minWidth: 0 }}>
                <div style={{ fontSize: "13px", fontWeight: 700, color: "#f8fafc" }}>
                  {liveSticker
                    ? tokenDisplayName(liveSticker)
                    : stickerRef.lastLabel || stickerRef.tokenId}
                </div>
                <div style={{ fontSize: "11px", color: "#94a3b8" }}>
                  {liveSticker
                    ? `좌표 (${Math.round(liveSticker.x)}, ${Math.round(liveSticker.y)}) · 크기 ${liveSticker.width}×${liveSticker.height}칸`
                    : "현재 장면에서 숨김/미존재 상태"}
                </div>
              </div>
            </div>
          </div>
        ) : (
          <div style={{ fontSize: "12px", color: "#94a3b8" }}>
            아직 스티커 토큰이 지정되지 않았습니다. 위 버튼이나 아래 목록에서 선택하세요.
          </div>
        )}

        <div style={{ display: "flex", gap: "6px", alignItems: "center" }}>
          <select
            className="mb-st-select"
            style={{ flex: 1, fontSize: "12px" }}
            value={swapStickerId}
            onChange={(e) => setSwapStickerId(e.target.value)}
          >
            <option value="">-- 다른 스크린/마커 패널로 본체 교체 --</option>
            {stickerCandidates.map((tk) => {
              const owner = tokenOwnerMap.get(tk.id)
              return (
                <option key={tk.id} value={tk.id}>
                  [{TOKEN_TYPE_LABELS[tk.type]}] {tokenDisplayName(tk)}
                  {owner ? ` (${owner.struct.name})` : ""}
                </option>
              )
            })}
          </select>
          <button
            type="button"
            className="mb-st-btn"
            disabled={!swapStickerId}
            onClick={() => {
              const found = tokenById.get(swapStickerId)
              if (!found) return
              onTransferAndBindTokens("sticker", [found], "replace")
              setSwapStickerId("")
            }}
          >
            교체
          </button>
        </div>
      </div>

      {/* 부착 타겟 상태 카드 */}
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
          <span style={{ fontSize: "13px", fontWeight: 700, color: "#e9d5ff" }}>
            📌 부착 타겟 상태 {targetRef ? "(부착됨)" : "(미부착)"}
          </span>
          <div style={{ display: "flex", gap: "6px" }}>
            <button
              type="button"
              className="mb-st-btn mb-st-btn-pick"
              style={{ padding: "4px 9px", fontSize: "11.5px" }}
              disabled={busyAttach}
              onClick={() =>
                onRequestBoardPick(`부착할 ${TOKEN_TYPE_LABELS[stickerType]} 선택`, (picked) => {
                  if (picked.type !== stickerType) {
                    showToast(
                      `❗ ${TOKEN_TYPE_LABELS[stickerType]} 스티커는 ${TOKEN_TYPE_LABELS[stickerType]}에만 부착할 수 있습니다.`
                    )
                    return
                  }
                  if (allStickerTokenIds.has(picked.id)) {
                    showToast("❗ 스티커끼리는 서로 부착할 수 없습니다.")
                    return
                  }
                  void handleAttachTarget(picked.id)
                })
              }
            >
              🎯 보드에서 타겟 지정
            </button>
            {targetRef && (
              <button
                type="button"
                className="mb-st-btn"
                style={{
                  padding: "4px 9px",
                  fontSize: "11.5px",
                  borderColor: "rgba(251,191,36,.4)",
                  color: "#fde68a"
                }}
                disabled={busyAttach}
                onClick={() => void handleAttachTarget(null)}
              >
                🔓 부착 해제
              </button>
            )}
          </div>
        </div>

        {targetRef ? (
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: "8px",
              padding: "8px 10px",
              borderRadius: "8px",
              background: "rgba(15,23,42,.55)",
              border: "1px solid rgba(192,132,252,.28)"
            }}
          >
            <div style={{ display: "flex", alignItems: "center", gap: "9px", minWidth: 0 }}>
              {(liveTarget?.imageUrl || targetRef.lastImageUrl) && (
                <img
                  className="mb-st-thumb"
                  src={liveTarget?.imageUrl || targetRef.lastImageUrl}
                  alt=""
                />
              )}
              <div style={{ minWidth: 0 }}>
                <div style={{ fontSize: "13px", fontWeight: 700, color: "#f8fafc" }}>
                  {liveTarget
                    ? tokenDisplayName(liveTarget)
                    : targetRef.lastLabel || targetRef.tokenId}
                </div>
                <div style={{ fontSize: "11px", color: "#94a3b8" }}>
                  {liveTarget
                    ? `좌표 (${Math.round(liveTarget.x)}, ${Math.round(liveTarget.y)}) · 드래그 시 타겟과 다른 스티커가 함께 이동합니다`
                    : "현재 장면에서 숨김/미존재 상태"}
                </div>
              </div>
            </div>
          </div>
        ) : (
          <div style={{ fontSize: "12px", color: "#94a3b8", lineHeight: 1.5 }}>
            현재 부착된 타겟이 없습니다. 보드에서 이 스티커를 같은 종류(
            <b>{TOKEN_TYPE_LABELS[stickerType]}</b>)의 일반 토큰 위에 <b>완전히 겹치도록</b> 드래그하면 자동으로 부착됩니다.
          </div>
        )}

        <div style={{ display: "flex", gap: "6px", alignItems: "center" }}>
          <select
            className="mb-st-select"
            style={{ flex: 1, fontSize: "12px" }}
            value={manualTargetId}
            onChange={(e) => setManualTargetId(e.target.value)}
          >
            <option value="">
              -- 목록에서 {TOKEN_TYPE_LABELS[stickerType]} 타겟 선택 --
            </option>
            {targetCandidates.map((tk) => (
              <option key={tk.id} value={tk.id}>
                {tokenDisplayName(tk)} ({Math.round(tk.x)}, {Math.round(tk.y)})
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

      {/* 자동 부착 필터 & 속성 복사 규칙 */}
      <div className="mb-st-card">
        <span style={{ fontSize: "13px", fontWeight: 700, color: "#e5e7eb" }}>
          ⚙️ 자동 부착 조건 & 속성 복사 규칙
        </span>

        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "8px" }}>
          <div>
            <label
              style={{ display: "block", fontSize: "11.5px", color: "#94a3b8", marginBottom: "4px" }}
            >
              허용 타겟 태그 필터 (선택, 비우면 전체 허용)
            </label>
            <input
              className="mb-st-input"
              style={{ width: "100%", fontSize: "12px" }}
              value={tagFilterInput}
              onChange={(e) => {
                setTagFilterInput(e.target.value)
                patchExtConfig({ targetTagFilter: parseTagInputList(e.target.value) })
              }}
              placeholder="예: #카드 #유닛 (하나라도 일치 시 부착)"
            />
          </div>
          <div>
            <label
              style={{ display: "block", fontSize: "11.5px", color: "#94a3b8", marginBottom: "4px" }}
            >
              허용 타겟 이름/내용 키워드 (선택)
            </label>
            <input
              className="mb-st-input"
              style={{ width: "100%", fontSize: "12px" }}
              value={extCfg.targetLabelFilter}
              onChange={(e) => patchExtConfig({ targetLabelFilter: e.target.value })}
              placeholder="예: 보스, 카드"
            />
          </div>
        </div>

        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "8px", marginTop: "2px" }}>
          <label
            style={{
              display: "flex",
              alignItems: "flex-start",
              gap: "8px",
              padding: "8px 10px",
              borderRadius: "8px",
              cursor: "pointer",
              background: extCfg.copyDescription
                ? "rgba(56,189,248,.08)"
                : "rgba(255,255,255,.02)",
              border: extCfg.copyDescription
                ? "1px solid rgba(56,189,248,.3)"
                : "1px solid rgba(255,255,255,.08)"
            }}
          >
            <input
              type="checkbox"
              style={{ marginTop: "2px" }}
              checked={extCfg.copyDescription}
              onChange={(e) => patchExtConfig({ copyDescription: e.target.checked })}
            />
            <div style={{ display: "flex", flexDirection: "column", gap: "1px" }}>
              <span style={{ fontSize: "12px", fontWeight: 700, color: "#e5e7eb" }}>
                📝 설명란 복사 ({stickerType === "roomItem" ? "memo" : "text"})
              </span>
              <span style={{ fontSize: "10.5px", color: "#94a3b8" }}>
                부착 시 및 타겟 수정 시 설명란을 스티커에 동기화합니다.
              </span>
            </div>
          </label>

          <label
            style={{
              display: "flex",
              alignItems: "flex-start",
              gap: "8px",
              padding: "8px 10px",
              borderRadius: "8px",
              cursor: "pointer",
              background: extCfg.copyClickAction
                ? "rgba(192,132,252,.08)"
                : "rgba(255,255,255,.02)",
              border: extCfg.copyClickAction
                ? "1px solid rgba(192,132,252,.3)"
                : "1px solid rgba(255,255,255,.08)"
            }}
          >
            <input
              type="checkbox"
              style={{ marginTop: "2px" }}
              checked={extCfg.copyClickAction}
              onChange={(e) => patchExtConfig({ copyClickAction: e.target.checked })}
            />
            <div style={{ display: "flex", flexDirection: "column", gap: "1px" }}>
              <span style={{ fontSize: "12px", fontWeight: 700, color: "#e5e7eb" }}>
                ⚡ 클릭 액션 (clickAction) 복사
              </span>
              <span style={{ fontSize: "10.5px", color: "#94a3b8" }}>
                타겟의 클릭 액션 속성을 스티커에도 동일하게 적용합니다.
              </span>
            </div>
          </label>
        </div>

        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "8px" }}>
          <label
            style={{
              display: "flex",
              alignItems: "flex-start",
              gap: "8px",
              padding: "8px 10px",
              borderRadius: "8px",
              cursor: "pointer",
              background: effectiveAutoDelete
                ? "rgba(56,189,248,.06)"
                : "rgba(255,255,255,.02)",
              border: "1px solid rgba(255,255,255,.08)"
            }}
          >
            <input
              type="checkbox"
              style={{ marginTop: "2px" }}
              checked={effectiveAutoDelete}
              onChange={(e) =>
                onUpdateDraft((s) => ({
                  ...s,
                  autoDeleteWhenEmpty: e.target.checked,
                  updatedAt: Date.now()
                }))
              }
            />
            <div style={{ display: "flex", flexDirection: "column", gap: "1px" }}>
              <span style={{ fontSize: "12px", fontWeight: 700, color: "#e5e7eb" }}>
                🧹 스티커 토큰 삭제 시 자동 정리
              </span>
              <span style={{ fontSize: "10.5px", color: "#94a3b8" }}>
                타겟이 삭제되면 미부착 상태로만 남고, 본체가 삭제될 때만 정리됩니다.
              </span>
            </div>
          </label>

          {isMarkerOnly && (
            <label
              style={{
                display: "flex",
                alignItems: "flex-start",
                gap: "8px",
                padding: "8px 10px",
                borderRadius: "8px",
                cursor: "pointer",
                background: struct.persistent
                  ? "rgba(245,158,11,.08)"
                  : "rgba(255,255,255,.02)",
                border: struct.persistent
                  ? "1px solid rgba(245,158,11,.3)"
                  : "1px solid rgba(255,255,255,.08)"
              }}
            >
              <input
                type="checkbox"
                style={{ marginTop: "2px" }}
                checked={!!struct.persistent}
                onChange={(e) =>
                  onUpdateDraft((s) => ({
                    ...s,
                    persistent: e.target.checked ? true : undefined,
                    updatedAt: Date.now()
                  }))
                }
              />
              <div style={{ display: "flex", flexDirection: "column", gap: "1px" }}>
                <span style={{ fontSize: "12px", fontWeight: 700, color: "#e5e7eb" }}>
                  📌 장면 전환 시 영구 유지
                </span>
                <span style={{ fontSize: "10.5px", color: "#94a3b8" }}>
                  마커 기반 스티커를 장면 전환 후에도 유지합니다.
                </span>
              </div>
            </label>
          )}
        </div>
      </div>

      {/* 태그 관리 */}
      <StructTagsCard
        struct={struct}
        isSaving={isSaving}
        onAddTags={onAddStructTags}
        onRemoveTag={onRemoveStructTag}
      />

      {/* 정리 및 삭제 */}
      <DeleteObjectFooterCard
        objectLabel="스티커"
        tokenCount={liveSticker ? 1 : 0}
        isSaving={isSaving}
        onUnlinkOnly={() => onDeleteObject("unlink_only")}
        onDeleteWithTokens={() => onDeleteObject("delete_tokens")}
      />
    </div>
  )
}
