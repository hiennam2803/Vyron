/**
 * Nhãn trạng thái nhỏ nằm TRONG khung player YouTube (nên vẫn thấy khi toàn màn hình).
 * Thay thế bảng debug cũ: gọn, tự mờ đi sau vài giây, chỉ đứng yên khi cần người dùng bấm (tải gói ngôn ngữ).
 */
export type PillTone = 'live' | 'busy' | 'info' | 'warn' | 'error';

export interface PillState {
  tone: PillTone;
  text: string;
  /** Dòng phụ (cặp ngôn ngữ, tốc độ). Đổi dòng phụ không làm nhãn hiện lại. */
  meta?: string;
  /** 0..1: thanh tiến độ tải. */
  progress?: number;
  action?: { label: string; onClick: () => void };
  /** Giữ nhãn hiện cho tới khi trạng thái đổi (dùng khi cần người dùng thao tác). */
  sticky?: boolean;
}

const HIDE_AFTER_MS = 3800;

export class StatusPill {
  private host: HTMLElement;
  private pill: HTMLElement;
  private label: HTMLElement;
  private meta: HTMLElement;
  private bar: HTMLElement;
  private button: HTMLButtonElement;
  private handler: (() => void) | null = null;
  private key = '';
  private hideTimer: number | null = null;

  constructor() {
    this.host = document.createElement('div');
    this.host.id = 'vyron-pill';
    const root = this.host.attachShadow({ mode: 'open' });
    const style = document.createElement('style');
    style.textContent = `
      :host { all: initial; }
      .layer { position: absolute; inset: 0; pointer-events: none; z-index: 2000; }
      .layer.fixed { position: fixed; z-index: 2147483647; }
      .pill {
        --tone: #a5b4fc;
        position: absolute; left: 12px; bottom: 72px; display: flex; align-items: center; gap: 10px; overflow: hidden;
        max-width: min(420px, calc(100% - 24px)); padding: 8px 14px 8px 8px; border-radius: 14px;
        background: #12152a; border: 1px solid #2c3157; color: #fff; font: 13px/1.3 "Segoe UI", system-ui, sans-serif;
        box-shadow: 0 8px 24px rgba(0,0,0,.4); opacity: 0; transform: translateY(6px);
        transition: opacity .2s ease, transform .2s ease; user-select: none;
      }
      .pill.on { opacity: 1; transform: none; }
      .pill.has-action { pointer-events: auto; }
      .pill[data-tone="live"] { --tone: #34d399; }
      .pill[data-tone="warn"] { --tone: #fbbf24; }
      .pill[data-tone="error"] { --tone: #f87171; }
      .icon { flex: none; width: 32px; height: 32px; border-radius: 9px; display: flex; align-items: center; justify-content: center; gap: 3px;
        background: color-mix(in srgb, var(--tone) 18%, transparent); }
      .icon i { width: 3px; height: 8px; border-radius: 2px; background: var(--tone); }
      .icon i:nth-child(2) { height: 16px; }
      .pill[data-tone="live"] .icon i, .pill[data-tone="busy"] .icon i { animation: bar .9s ease-in-out infinite alternate; }
      .icon i:nth-child(2) { animation-delay: -.45s !important; }
      .icon i:nth-child(3) { animation-delay: -.2s !important; }
      .body { display: grid; min-width: 0; }
      .label, .meta { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      .label { font-weight: 600; }
      .meta { color: #aab1da; font-size: 11px; font-variant-numeric: tabular-nums; }
      .bar { position: absolute; left: 0; bottom: 0; height: 3px; background: var(--tone); }
      button { flex: none; pointer-events: auto; cursor: pointer; font: inherit; font-weight: 700; color: #12152a;
        background: #fff; border: 0; border-radius: 9px; padding: 6px 12px; }
      button[hidden] { display: none; }
      button:hover { background: #e7e9ff; }
      button:focus-visible { outline: 2px solid #818cf8; outline-offset: 2px; }
      @keyframes bar { from { transform: scaleY(.45); } to { transform: scaleY(1.15); } }
      @media (prefers-reduced-motion: reduce) { .icon i, .pill { animation: none !important; transition: none; } }
    `;
    const layer = document.createElement('div');
    layer.className = 'layer';
    const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls = '') => {
      const node = document.createElement(tag);
      node.className = cls;
      return node;
    };
    this.pill = el('div', 'pill');
    this.pill.setAttribute('role', 'status');
    const icon = el('span', 'icon');
    icon.setAttribute('aria-hidden', 'true');
    icon.append(el('i'), el('i'), el('i'));
    const body = el('span', 'body');
    this.label = el('span', 'label');
    this.meta = el('span', 'meta');
    body.append(this.label, this.meta);
    this.bar = el('span', 'bar');
    this.button = el('button');
    this.button.type = 'button';
    this.button.hidden = true;
    this.button.addEventListener('click', (e) => {
      e.stopPropagation();
      this.handler?.();
    });
    this.pill.append(icon, body, this.button, this.bar);
    layer.append(this.pill);
    root.append(style, layer);
  }

  /** Gắn vào player hiện tại (YouTube có thể tạo lại player khi chuyển video). */
  private attach(): void {
    const player = document.querySelector<HTMLElement>('#movie_player');
    const parent = player ?? document.documentElement;
    const layer = this.host.shadowRoot?.querySelector('.layer');
    layer?.classList.toggle('fixed', !player);
    if (this.host.parentElement !== parent) parent.appendChild(this.host);
  }

  show(state: PillState): void {
    this.attach();
    this.meta.textContent = state.meta ?? 'VYRON';
    this.bar.style.width = `${(state.progress ?? 0) * 100}%`;
    this.handler = state.action?.onClick ?? null;
    const hasAction = !!state.action;
    this.button.hidden = !hasAction;
    this.button.textContent = state.action?.label ?? '';
    this.pill.classList.toggle('has-action', hasAction);

    const key = `${state.tone}|${state.text}|${state.sticky ? 1 : 0}|${state.action?.label ?? ''}`;
    if (key === this.key) return; // cùng trạng thái: không hiện lại sau khi đã tự mờ đi
    this.key = key;
    this.pill.dataset.tone = state.tone;
    this.label.textContent = state.text;
    this.pill.classList.add('on');
    this.clearTimer();
    if (!state.sticky) {
      this.hideTimer = window.setTimeout(() => this.fade(), HIDE_AFTER_MS);
    }
  }

  /** Không còn gì đáng báo: ẩn ngay và quên trạng thái cũ để lần sau cùng nội dung vẫn hiện lại. */
  clear(): void {
    this.clearTimer();
    this.fade();
    this.key = '';
  }

  private fade(): void {
    this.pill.classList.remove('on');
    this.pill.classList.remove('has-action');
  }

  private clearTimer(): void {
    if (this.hideTimer !== null) {
      window.clearTimeout(this.hideTimer);
      this.hideTimer = null;
    }
  }
}
