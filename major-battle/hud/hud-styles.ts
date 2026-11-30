export const MAJOR_HUD_STYLE_ID = "mbh-major-hud-styles"

export const MAJOR_HUD_CSS = `
#mbh-major-hud-root {
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Noto Sans KR", sans-serif;
  color: #e5e7eb;
  font-size: 12.5px;
  line-height: 1.4;
}

#mbh-major-hud-root *,
#mbh-major-hud-root *::before,
#mbh-major-hud-root *::after {
  box-sizing: border-box;
}

.mbh-hud-window {
  position: fixed;
  width: 456px;
  max-width: calc(100vw - 24px);
  max-height: calc(100vh - 80px);
  z-index: 19500;
  background: rgba(22, 25, 34, 0.96);
  backdrop-filter: blur(8px);
  border: 1px solid rgba(148, 163, 184, 0.22);
  border-radius: 12px;
  box-shadow: 0 20px 55px rgba(0, 0, 0, 0.72);
  display: flex;
  flex-direction: column;
  overflow: hidden;
  user-select: none;
}

.mbh-hud-mini {
  position: fixed;
  z-index: 19500;
  background: rgba(17, 20, 28, 0.96);
  backdrop-filter: blur(8px);
  border: 1px solid rgba(96, 165, 250, 0.4);
  border-radius: 999px;
  box-shadow: 0 12px 32px rgba(0, 0, 0, 0.68);
  padding: 5px 10px;
  display: inline-flex;
  align-items: center;
  gap: 7px;
  max-width: calc(100vw - 24px);
  user-select: none;
}

.mbh-hud-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 9px 12px;
  background: linear-gradient(180deg, #161b26 0%, #11151e 100%);
  border-bottom: 1px solid rgba(255, 255, 255, 0.08);
  cursor: grab;
  gap: 8px;
}

.mbh-hud-header:active {
  cursor: grabbing;
}

.mbh-hud-title {
  display: flex;
  align-items: center;
  gap: 7px;
  font-size: 13.5px;
  font-weight: 700;
  color: #f8fafc;
  min-width: 0;
}

.mbh-hud-mode-pill {
  display: inline-flex;
  align-items: center;
  padding: 2px 8px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 700;
  background: rgba(59, 130, 246, 0.2);
  border: 1px solid rgba(96, 165, 250, 0.45);
  color: #93c5fd;
  white-space: nowrap;
}

.mbh-hud-header-actions {
  display: flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
}

.mbh-hud-icon-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 26px;
  border-radius: 6px;
  border: 1px solid rgba(255, 255, 255, 0.1);
  background: rgba(255, 255, 255, 0.04);
  color: #cbd5e1;
  cursor: pointer;
  font-size: 12px;
  padding: 0;
  transition: background 0.14s, color 0.14s;
}

.mbh-hud-icon-btn:hover {
  background: rgba(255, 255, 255, 0.12);
  color: #ffffff;
}

.mbh-hud-tabs {
  display: flex;
  background: #12151d;
  border-bottom: 1px solid rgba(255, 255, 255, 0.08);
  padding: 4px 8px;
  gap: 4px;
}

.mbh-hud-tab {
  flex: 1;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  padding: 6px 8px;
  border-radius: 7px;
  border: 1px solid transparent;
  background: transparent;
  color: #94a3b8;
  font-size: 12.5px;
  font-weight: 600;
  cursor: pointer;
  transition: all 0.14s;
}

.mbh-hud-tab:hover {
  background: rgba(255, 255, 255, 0.05);
  color: #e2e8f0;
}

.mbh-hud-tab.active {
  background: rgba(37, 99, 235, 0.22);
  border-color: rgba(96, 165, 250, 0.45);
  color: #93c5fd;
}

.mbh-hud-body {
  flex: 1;
  overflow-y: auto;
  padding: 11px 12px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.mbh-hud-body::-webkit-scrollbar {
  width: 6px;
}

.mbh-hud-body::-webkit-scrollbar-thumb {
  background: rgba(148, 163, 184, 0.28);
  border-radius: 3px;
}

.mbh-hud-card {
  background: #1d222e;
  border: 1px solid rgba(255, 255, 255, 0.08);
  border-radius: 9px;
  padding: 10px 11px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.mbh-hud-section-title {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 12px;
  font-weight: 700;
  color: #93c5fd;
  gap: 6px;
}

.mbh-hud-row {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.mbh-hud-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  padding: 5px 10px;
  border-radius: 6px;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
  border: 1px solid rgba(255, 255, 255, 0.12);
  background: #272e3f;
  color: #e5e7eb;
  transition: background 0.14s, border-color 0.14s;
  white-space: nowrap;
}

.mbh-hud-btn:hover:not(:disabled) {
  background: #333c52;
}

.mbh-hud-btn:disabled {
  opacity: 0.48;
  cursor: not-allowed;
}

.mbh-hud-btn-sm {
  padding: 3px 7px;
  font-size: 11px;
  border-radius: 5px;
}

.mbh-hud-btn-primary {
  background: #2563eb;
  border-color: #3b82f6;
  color: #ffffff;
}

.mbh-hud-btn-primary:hover:not(:disabled) {
  background: #1d4ed8;
}

.mbh-hud-btn-active {
  background: rgba(16, 185, 129, 0.22);
  border-color: rgba(52, 211, 153, 0.55);
  color: #6ee7b7;
}

.mbh-hud-btn-danger {
  background: rgba(239, 68, 68, 0.15);
  border-color: rgba(239, 68, 68, 0.4);
  color: #fca5a5;
}

.mbh-hud-btn-danger:hover:not(:disabled) {
  background: rgba(239, 68, 68, 0.28);
}

.mbh-hud-btn-warn {
  background: rgba(245, 158, 11, 0.16);
  border-color: rgba(245, 158, 11, 0.42);
  color: #fcd34d;
}

.mbh-hud-btn-warn:hover:not(:disabled) {
  background: rgba(245, 158, 11, 0.28);
}

.mbh-hud-input,
.mbh-hud-select,
.mbh-hud-textarea {
  background: #11141c;
  border: 1px solid rgba(255, 255, 255, 0.14);
  border-radius: 6px;
  padding: 5px 8px;
  color: #f3f4f6;
  font-size: 12px;
  outline: none;
  user-select: text;
}

.mbh-hud-input:focus,
.mbh-hud-select:focus,
.mbh-hud-textarea:focus {
  border-color: #60a5fa;
}

.mbh-hud-textarea {
  resize: vertical;
  min-height: 52px;
  font-family: inherit;
}

.mbh-hud-badge {
  display: inline-flex;
  align-items: center;
  padding: 1px 6px;
  border-radius: 999px;
  font-size: 10.5px;
  font-weight: 600;
  background: rgba(255, 255, 255, 0.08);
  color: #cbd5e1;
  white-space: nowrap;
}

.mbh-hud-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 3px 8px;
  border-radius: 999px;
  font-size: 11.5px;
  font-weight: 600;
  border: 1px solid rgba(255, 255, 255, 0.12);
  background: rgba(255, 255, 255, 0.04);
  color: #cbd5e1;
  cursor: pointer;
}

.mbh-hud-chip.selected {
  background: rgba(59, 130, 246, 0.25);
  border-color: rgba(96, 165, 250, 0.6);
  color: #bfdbfe;
}

.mbh-hud-muted {
  color: #94a3b8;
  font-size: 11.5px;
}

.mbh-hud-unit-card {
  background: #161a24;
  border: 1px solid rgba(255, 255, 255, 0.07);
  border-radius: 8px;
  padding: 8px 9px;
  display: flex;
  flex-direction: column;
  gap: 6px;
  transition: border-color 0.12s, background 0.12s;
}

.mbh-hud-unit-card.selected {
  border-color: rgba(56, 189, 248, 0.65);
  background: rgba(14, 165, 233, 0.09);
}

.mbh-hud-hp-bar {
  height: 5px;
  background: rgba(255, 255, 255, 0.09);
  border-radius: 999px;
  overflow: hidden;
}

.mbh-hud-hp-fill {
  height: 100%;
  background: linear-gradient(90deg, #10b981, #34d399);
  transition: width 0.2s ease;
}

.mbh-hud-buff-item {
  position: relative;
  background: #161a24;
  border: 1px solid rgba(255, 255, 255, 0.07);
  border-radius: 8px;
  padding: 8px 9px;
  display: flex;
  gap: 9px;
  align-items: flex-start;
}

.mbh-hud-buff-item:hover {
  border-color: rgba(148, 163, 184, 0.28);
}

.mbh-hud-buff-thumb {
  width: 38px;
  height: 38px;
  border-radius: 7px;
  object-fit: contain;
  background: #0d1017;
  border: 1px solid rgba(255, 255, 255, 0.1);
  flex-shrink: 0;
}

.mbh-hud-palette-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(52px, 1fr));
  gap: 6px;
}

.mbh-hud-palette-card {
  position: relative;
  aspect-ratio: 1 / 1;
  background: #131722;
  border: 1px solid rgba(255, 255, 255, 0.09);
  border-radius: 7px;
  padding: 3px;
  display: flex;
  align-items: center;
  justify-content: center;
  cursor: grab;
  overflow: hidden;
  transition: border-color 0.12s, background 0.12s;
}

.mbh-hud-palette-card:hover {
  border-color: rgba(148, 163, 184, 0.45);
  background: #1b2130;
}

.mbh-hud-palette-card:active {
  cursor: grabbing;
}

.mbh-hud-palette-card img {
  width: 100%;
  height: 100%;
  object-fit: contain;
  pointer-events: none;
}

.mbh-hud-fav-btn {
  opacity: 0;
  transition: opacity 0.12s, transform 0.1s;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
  border-radius: 999px;
  border: none;
  background: rgba(15, 23, 42, 0.84);
  color: #cbd5e1;
  font-size: 12px;
  line-height: 1;
  padding: 0;
  cursor: pointer;
}

.mbh-hud-fav-btn:hover {
  transform: scale(1.12);
  background: rgba(15, 23, 42, 0.96);
}

.mbh-hud-fav-btn.is-fav {
  opacity: 1;
  color: #fbbf24;
}

.mbh-hud-buff-item:hover .mbh-hud-fav-btn,
.mbh-hud-palette-card:hover .mbh-hud-fav-btn {
  opacity: 1;
}

.mbh-hud-palette-card .mbh-hud-fav-btn {
  position: absolute;
  top: 2px;
  right: 2px;
  z-index: 2;
  width: 18px;
  height: 18px;
  font-size: 11px;
}

.mbh-hud-drag-img {
  position: fixed;
  z-index: 20020;
  pointer-events: none;
  transform: translate(-50%, -50%);
  opacity: 0.65;
  object-fit: contain;
  user-select: none;
}
`

export function ensureMajorHudStyles(): void {
  if (document.getElementById(MAJOR_HUD_STYLE_ID)) return
  const style = document.createElement("style")
  style.id = MAJOR_HUD_STYLE_ID
  style.textContent = MAJOR_HUD_CSS
  document.head.appendChild(style)
}
