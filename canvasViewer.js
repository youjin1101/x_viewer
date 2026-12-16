/**
 * canvasViewer.js
 * - 오프스크린 Canvas에 원본 보관 + getImageData/putImageData 기반 비파괴 필터(밝기/명암비/반전)
 * - Zoom(마우스 포인터 기준) / Pan, 화면<->이미지 좌표 변환
 * - 길이 측정 자(ruler), 병변 박스(box) 드로잉 (마우스/터치/키보드)
 * - 색상 + 선 패턴 + 아이콘 텍스트([정상]/[주의]/[위험])로 심각도 표시
 *
 * 어노테이션 좌표는 항상 "원본 이미지 기준 0~1 정규화 좌표"로 저장한다.
 *   ruler: { x1, y1, x2, y2 }     box: { x, y, w, h }
 */
(() => {
  'use strict';

  const FONT = "600 13px 'Segoe UI', 'Malgun Gothic', 'Apple SD Gothic Neo', system-ui, sans-serif";
  const MIN_ZOOM = 0.5;
  const MAX_ZOOM = 5.0;
  const MAX_DIM = 4096;                 // 업로드 이미지 최대 변 길이 (초과 시 축소)
  const MAX_FILE_BYTES = 20 * 1024 * 1024;
  const BRIGHTNESS_SCALE = 1.5;         // 슬라이더 100 -> +150 (0~255 스케일)
  const CONTRAST_SCALE = 2.0;           // 슬라이더 100 -> +200

  /** 심각도 정의: 색상(파랑/주황/보라) + 선 패턴 + 아이콘 + 텍스트 태그 */
  const SEVERITY = {
    normal:  { key: 'normal',  label: '정상', icon: '●', tag: '[정상]', color: '#60A5FA', fill: 'rgba(96,165,250,0.10)',  dash: [],      width: 2.5, pattern: null },
    caution: { key: 'caution', label: '주의', icon: '▲', tag: '[주의]', color: '#FB923C', fill: 'rgba(251,146,60,0.12)',  dash: [10, 6], width: 3,   pattern: 'hatch' },
    danger:  { key: 'danger',  label: '위험', icon: '✖', tag: '[위험]', color: '#C084FC', fill: 'rgba(192,132,252,0.14)', dash: [],      width: 4,   pattern: 'cross', double: true },
  };

  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  const round6 = (v) => Math.round(v * 1e6) / 1e6;

  class CanvasViewer {
    /**
     * @param {HTMLCanvasElement} canvas
     * @param {object} opts  콜백: announce, onViewChange, onCursor, onAnnotationsChange, onDraft, onImageChange, onFiltersChange
     */
    constructor(canvas, opts = {}) {
      this.canvas = canvas;
      this.ctx = canvas.getContext('2d');
      this.opts = opts;

      // 오프스크린 캔버스: 원본(source) / 필터 적용 결과(processed)
      this.source = document.createElement('canvas');
      this.sourceCtx = this.source.getContext('2d', { willReadFrequently: true });
      this.processed = document.createElement('canvas');
      this.processedCtx = this.processed.getContext('2d', { willReadFrequently: true });
      this.srcData = null;
      this.outData = null;

      this.imgW = 0;
      this.imgH = 0;
      this.pxScale = 1;       // (원본 파일 픽셀) / (작업 캔버스 픽셀)
      this.imageTitle = '';

      this.filters = { brightness: 0, contrast: 0, invert: false };
      this.pixelSpacing = 0.2; // mm / pixel

      this.tool = 'pan';
      this.zoom = 1;
      this.fitScale = 1;
      this.offX = 0;
      this.offY = 0;
      this.dpr = window.devicePixelRatio || 1;
      this.cssW = 0;
      this.cssH = 0;

      this.annotations = [];
      this.nextId = 1;
      this.selectedId = null;
      this.draw = null;       // 진행 중인 그리기 { start, end, dragging, sx, sy }
      this.panning = null;
      this.cursor = { x: 0, y: 0, active: false }; // 키보드 가상 커서 (이미지 좌표)
      this.patterns = {};
      this._renderQueued = false;
      this._filterQueued = false;

      this._bind();
      this._resize();
    }

    /* ------------------------------------------------------------------ */
    /* 공통 유틸                                                          */
    /* ------------------------------------------------------------------ */
    _emit(name, ...args) {
      const fn = this.opts[name];
      if (typeof fn === 'function') fn(...args);
    }

    _announce(msg, debounce = false) {
      this._emit('announce', msg, debounce);
    }

    get scale() { return this.fitScale * this.zoom; }
    get hasImage() { return this.imgW > 0; }

    screenToImage(sx, sy) {
      const s = this.scale;
      return { x: (sx - this.offX) / s, y: (sy - this.offY) / s };
    }

    imageToScreen(ix, iy) {
      const s = this.scale;
      return { x: this.offX + ix * s, y: this.offY + iy * s };
    }

    _clampImg(p) {
      return { x: clamp(p.x, 0, this.imgW), y: clamp(p.y, 0, this.imgH) };
    }

    _pt(e) {
      const r = this.canvas.getBoundingClientRect();
      return { x: e.clientX - r.left, y: e.clientY - r.top };
    }

    /* ------------------------------------------------------------------ */
    /* 이미지 로드                                                        */
    /* ------------------------------------------------------------------ */
    setSourceCanvas(srcCanvas, { title = '', originalWidth = null } = {}) {
      this.imgW = srcCanvas.width;
      this.imgH = srcCanvas.height;
      this.pxScale = originalWidth ? originalWidth / srcCanvas.width : 1;
      this.imageTitle = title;

      this.source.width = this.processed.width = this.imgW;
      this.source.height = this.processed.height = this.imgH;
      this.sourceCtx.clearRect(0, 0, this.imgW, this.imgH);
      this.sourceCtx.drawImage(srcCanvas, 0, 0);

      // 원본 픽셀 데이터를 한 번만 읽어 보관 -> 필터는 항상 원본에서 계산 (비파괴)
      this.srcData = this.sourceCtx.getImageData(0, 0, this.imgW, this.imgH);
      this.outData = this.processedCtx.createImageData(this.imgW, this.imgH);

      this.cursor = { x: this.imgW / 2, y: this.imgH / 2, active: false };
      this.draw = null;
      this._applyFilters();
      this._computeFit();
      this.fit(false);
      this._emit('onImageChange', { title, width: this.imgW, height: this.imgH });
    }

    /** 사용자가 선택한 PNG/JPG 파일을 로드한다. 실패 시 Error를 throw. */
    async loadFile(file) {
      if (!file) throw new Error('파일이 선택되지 않았습니다.');
      if (!/^image\/(png|jpeg)$/.test(file.type)) {
        throw new Error('PNG 또는 JPG 형식의 이미지 파일만 사용할 수 있습니다. 다른 파일을 선택하세요.');
      }
      if (file.size > MAX_FILE_BYTES) {
        throw new Error('파일 크기가 20MB를 초과합니다. 더 작은 이미지를 선택하세요.');
      }
      const url = URL.createObjectURL(file);
      try {
        const img = new Image();
        img.src = url;
        try {
          await img.decode();
        } catch (_) {
          throw new Error('이미지를 읽을 수 없습니다. 손상되지 않은 PNG/JPG 파일인지 확인하세요.');
        }
        const ratio = Math.min(1, MAX_DIM / Math.max(img.naturalWidth, img.naturalHeight));
        const w = Math.max(1, Math.round(img.naturalWidth * ratio));
        const h = Math.max(1, Math.round(img.naturalHeight * ratio));
        const tmp = document.createElement('canvas');
        tmp.width = w;
        tmp.height = h;
        tmp.getContext('2d').drawImage(img, 0, 0, w, h);
        this.setSourceCanvas(tmp, { title: file.name, originalWidth: img.naturalWidth });
      } finally {
        URL.revokeObjectURL(url);
      }
    }

    /* ------------------------------------------------------------------ */
    /* 픽셀 필터 (밝기 / 명암비 / 반전)                                   */
    /* ------------------------------------------------------------------ */
    setFilter(name, value) {
      if (!(name in this.filters)) return;
      this.filters[name] = name === 'invert' ? !!value : Number(value);
      this._scheduleFilter();
      this._emit('onFiltersChange', { ...this.filters });
    }

    resetFilters() {
      this.filters = { brightness: 0, contrast: 0, invert: false };
      this._scheduleFilter();
      this._emit('onFiltersChange', { ...this.filters });
    }

    _scheduleFilter() {
      if (this._filterQueued) return;
      this._filterQueued = true;
      requestAnimationFrame(() => {
        this._filterQueued = false;
        this._applyFilters();
        this.render();
      });
    }

    /** 원본 ImageData -> 룩업 테이블 적용 -> processed 캔버스에 putImageData */
    _applyFilters() {
      if (!this.srcData) return;
      const { brightness, contrast, invert } = this.filters;
      const b = brightness * BRIGHTNESS_SCALE;
      const c = contrast * CONTRAST_SCALE;
      const factor = (259 * (c + 255)) / (255 * (259 - c)); // 표준 명암비 보정식
      const lut = new Uint8ClampedArray(256);
      for (let i = 0; i < 256; i++) {
        let v = factor * (i - 128) + 128 + b;
        v = clamp(v, 0, 255);
        lut[i] = invert ? 255 - v : v;
      }
      const s = this.srcData.data;
      const o = this.outData.data;
      for (let i = 0; i < s.length; i += 4) {
        o[i] = lut[s[i]];
        o[i + 1] = lut[s[i + 1]];
        o[i + 2] = lut[s[i + 2]];
        o[i + 3] = s[i + 3];
      }
      this.processedCtx.putImageData(this.outData, 0, 0);
    }

    /** 원본 픽셀 밝기(0~255) 샘플링 */
    _valueAt(ix, iy) {
      if (!this.srcData || ix < 0 || iy < 0 || ix >= this.imgW || iy >= this.imgH) return null;
      const i = (Math.floor(iy) * this.imgW + Math.floor(ix)) * 4;
      const d = this.srcData.data;
      return Math.round((d[i] + d[i + 1] + d[i + 2]) / 3);
    }

    /* ------------------------------------------------------------------ */
    /* 뷰 변환: Zoom / Pan                                                */
    /* ------------------------------------------------------------------ */
    _computeFit() {
      if (!this.imgW || !this.cssW) return;
      this.fitScale = Math.min(this.cssW / this.imgW, this.cssH / this.imgH) * 0.96;
    }

    fit(announce = true) {
      this._computeFit();
      this.zoom = 1;
      const s = this.scale;
      this.offX = (this.cssW - this.imgW * s) / 2;
      this.offY = (this.cssH - this.imgH * s) / 2;
      this._viewChanged();
      if (announce) this._announce('화면 맞춤. 확대 배율 1.00배로 초기화했습니다.');
    }

    /** (sx, sy) 화면 좌표를 고정점으로 배율 변경 */
    setZoom(newZoom, sx = this.cssW / 2, sy = this.cssH / 2, announce = true) {
      if (!this.hasImage) return;
      const z = clamp(newZoom, MIN_ZOOM, MAX_ZOOM);
      if (z === this.zoom) {
        if (announce) this._announce(`확대 배율 ${z.toFixed(2)}배. ${z === MAX_ZOOM ? '최대' : '최소'} 배율입니다.`, true);
        return;
      }
      const ratio = (this.fitScale * z) / this.scale;
      this.offX = sx - (sx - this.offX) * ratio;
      this.offY = sy - (sy - this.offY) * ratio;
      this.zoom = z;
      this._clampOffset();
      this._viewChanged();
      if (announce) this._announce(`확대 배율 ${z.toFixed(2)}배`, true);
    }

    zoomBy(factor, sx, sy) {
      this.setZoom(this.zoom * factor, sx, sy);
    }

    panBy(dx, dy) {
      this.offX += dx;
      this.offY += dy;
      this._clampOffset();
      this._viewChanged();
    }

    _clampOffset() {
      const w = this.imgW * this.scale;
      const h = this.imgH * this.scale;
      const mx = Math.min(80, this.cssW / 2);
      const my = Math.min(80, this.cssH / 2);
      this.offX = clamp(this.offX, mx - w, this.cssW - mx);
      this.offY = clamp(this.offY, my - h, this.cssH - my);
    }

    _viewChanged() {
      this.requestRender();
      this._emit('onViewChange', { zoom: this.zoom, offX: this.offX, offY: this.offY });
    }

    /* ------------------------------------------------------------------ */
    /* 도구 / 설정                                                        */
    /* ------------------------------------------------------------------ */
    setTool(tool) {
      this.tool = tool;
      this.draw = null;
      this.canvas.classList.toggle('tool-draw', tool !== 'pan');
      this.requestRender();
    }

    setPixelSpacing(v) {
      this.pixelSpacing = v;
      this.requestRender();
    }

    /* ------------------------------------------------------------------ */
    /* 이벤트 바인딩                                                      */
    /* ------------------------------------------------------------------ */
    _bind() {
      const c = this.canvas;
      c.addEventListener('pointerdown', (e) => this._onPointerDown(e));
      c.addEventListener('pointermove', (e) => this._onPointerMove(e));
      c.addEventListener('pointerup', (e) => this._onPointerUp(e));
      c.addEventListener('pointercancel', (e) => this._onPointerCancel(e));
      c.addEventListener('pointerleave', () => this._emit('onCursor', null));
      c.addEventListener('wheel', (e) => this._onWheel(e), { passive: false });
      c.addEventListener('keydown', (e) => this._onKeyDown(e));
      c.addEventListener('contextmenu', (e) => { if (this.draw) e.preventDefault(); });
      c.addEventListener('focus', () => this.requestRender());
      c.addEventListener('blur', () => this.requestRender());

      this._ro = new ResizeObserver(() => this._resize());
      this._ro.observe(c.parentElement);
    }

    _resize() {
      const parent = this.canvas.parentElement;
      const w = Math.max(1, parent.clientWidth);
      const h = Math.max(1, parent.clientHeight);
      const dpr = window.devicePixelRatio || 1;
      if (w === this.cssW && h === this.cssH && dpr === this.dpr) return;

      const center = this.hasImage && this.cssW ? this.screenToImage(this.cssW / 2, this.cssH / 2) : null;
      this.dpr = dpr;
      this.cssW = w;
      this.cssH = h;
      this.canvas.width = Math.round(w * dpr);
      this.canvas.height = Math.round(h * dpr);

      if (this.hasImage) {
        this._computeFit();
        if (center) {
          const s = this.scale;
          this.offX = w / 2 - center.x * s;
          this.offY = h / 2 - center.y * s;
          this._clampOffset();
        } else {
          this.fit(false);
        }
      }
      this.requestRender();
    }

    _onWheel(e) {
      if (!this.hasImage) return;
      e.preventDefault();
      const p = this._pt(e);
      const k = e.deltaMode === 1 ? 0.03 : 0.0015;
      this.zoomBy(Math.exp(-e.deltaY * k), p.x, p.y);
    }

    _onPointerDown(e) {
      if (!this.hasImage) return;
      if (e.pointerType === 'mouse' && e.button !== 0 && e.button !== 1) return;
      const { x: sx, y: sy } = this._pt(e);
      this.canvas.focus({ preventScroll: true });
      this.cursor.active = false;

      if (this.tool === 'pan' || e.button === 1) {
        e.preventDefault();
        this.panning = { id: e.pointerId, sx, sy, offX: this.offX, offY: this.offY };
        this.canvas.setPointerCapture(e.pointerId);
        this.canvas.classList.add('is-panning');
        return;
      }

      const p = this._clampImg(this.screenToImage(sx, sy));
      if (this.draw && !this.draw.dragging) {
        // 클릭-클릭 방식: 두 번째 클릭이 끝점
        this.draw.end = p;
        this._commitDraw();
        return;
      }
      this.draw = { start: p, end: { ...p }, dragging: true, sx, sy, source: 'pointer' };
      this.canvas.setPointerCapture(e.pointerId);
      this.requestRender();
    }

    _onPointerMove(e) {
      if (!this.hasImage) return;
      const { x: sx, y: sy } = this._pt(e);
      const p = this.screenToImage(sx, sy);
      const inside = p.x >= 0 && p.y >= 0 && p.x < this.imgW && p.y < this.imgH;
      this._emit('onCursor', inside ? { x: Math.floor(p.x), y: Math.floor(p.y), value: this._valueAt(p.x, p.y) } : null);

      if (this.panning && e.pointerId === this.panning.id) {
        this.offX = this.panning.offX + (sx - this.panning.sx);
        this.offY = this.panning.offY + (sy - this.panning.sy);
        this._clampOffset();
        this._viewChanged();
        return;
      }
      if (this.draw) {
        this.draw.end = this._clampImg(p);
        this.requestRender();
      }
    }

    _onPointerUp(e) {
      if (this.panning && e.pointerId === this.panning.id) {
        this.panning = null;
        this.canvas.classList.remove('is-panning');
        return;
      }
      if (this.draw && this.draw.dragging) {
        const { x: sx, y: sy } = this._pt(e);
        this.draw.dragging = false;
        this.draw.end = this._clampImg(this.screenToImage(sx, sy));
        if (Math.hypot(sx - this.draw.sx, sy - this.draw.sy) > 6) {
          this._commitDraw();
        } else {
          this._announce('시작점이 지정되었습니다. 끝점을 클릭하세요. 취소하려면 Esc 키를 누르세요.');
          this.requestRender();
        }
      }
    }

    _onPointerCancel() {
      this.panning = null;
      this.canvas.classList.remove('is-panning');
      if (this.draw && this.draw.dragging) {
        this.draw = null;
        this.requestRender();
      }
    }

    /* ------------------------------------------------------------------ */
    /* 키보드 조작                                                        */
    /* ------------------------------------------------------------------ */
    _onKeyDown(e) {
      if (!this.hasImage) return;
      const k = e.key;
      const arrows = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };

      // Shift+방향키: 가상 커서 이동 (Ctrl 함께: 50px, 기본 10px)
      if (arrows[k] && e.shiftKey && !e.altKey && !e.metaKey) {
        e.preventDefault();
        const step = e.ctrlKey ? 50 : 10;
        this._moveCursor(arrows[k][0] * step, arrows[k][1] * step);
        return;
      }
      if (e.ctrlKey || e.metaKey || e.altKey) return;

      if (arrows[k]) {
        e.preventDefault();
        // 스크롤 방향 규칙: 오른쪽 키 -> 영상의 오른쪽 부분이 보이도록 이동
        this.panBy(-arrows[k][0] * 40, -arrows[k][1] * 40);
        return;
      }
      switch (k) {
        case '+': case '=':
          e.preventDefault();
          this.zoomBy(1.25);
          break;
        case '-': case '_':
          e.preventDefault();
          this.zoomBy(1 / 1.25);
          break;
        case '0':
          e.preventDefault();
          this.fit();
          break;
        case 'Enter':
          e.preventDefault();
          this._keyboardConfirm();
          break;
        case 'Escape':
          if (this.draw) {
            e.preventDefault();
            this.cancelDraw();
          }
          break;
        default:
      }
    }

    _moveCursor(dx, dy) {
      this.cursor.active = true;
      this.cursor.x = clamp(this.cursor.x + dx, 0, this.imgW - 1);
      this.cursor.y = clamp(this.cursor.y + dy, 0, this.imgH - 1);
      if (this.draw) this.draw.end = { x: this.cursor.x, y: this.cursor.y };
      this._ensureCursorVisible();
      this.requestRender();
      const v = this._valueAt(this.cursor.x, this.cursor.y);
      this._announce(`커서 위치 가로 ${Math.round(this.cursor.x)}, 세로 ${Math.round(this.cursor.y)}, 밝기값 ${v}`, true);
      this._emit('onCursor', { x: Math.floor(this.cursor.x), y: Math.floor(this.cursor.y), value: v });
    }

    _ensureCursorVisible() {
      const p = this.imageToScreen(this.cursor.x, this.cursor.y);
      const m = 30;
      let dx = 0;
      let dy = 0;
      if (p.x < m) dx = m - p.x;
      else if (p.x > this.cssW - m) dx = this.cssW - m - p.x;
      if (p.y < m) dy = m - p.y;
      else if (p.y > this.cssH - m) dy = this.cssH - m - p.y;
      if (dx || dy) {
        this.offX += dx;
        this.offY += dy;
        this._clampOffset();
        this._emit('onViewChange', { zoom: this.zoom, offX: this.offX, offY: this.offY });
      }
    }

    /** Enter: 가상 커서로 시작점/끝점 지정 */
    _keyboardConfirm() {
      const p = { x: this.cursor.x, y: this.cursor.y };
      if (!this.cursor.active) {
        this.cursor.active = true;
        const c = this._clampImg(this.screenToImage(this.cssW / 2, this.cssH / 2));
        this.cursor.x = c.x;
        this.cursor.y = c.y;
        this.requestRender();
        this._announce('가상 커서를 화면 중앙에 표시했습니다. Shift와 방향키로 이동한 뒤 Enter 키로 지점을 지정하세요.');
        return;
      }
      if (this.tool === 'pan') {
        this._announce(`커서 위치 가로 ${Math.round(p.x)}, 세로 ${Math.round(p.y)}. 측정 자 또는 병변 박스 도구를 선택하면 Enter로 지점을 지정할 수 있습니다.`);
        return;
      }
      if (!this.draw) {
        this.draw = { start: p, end: { ...p }, dragging: false, source: 'keyboard' };
        this._announce(`시작점 지정: 가로 ${Math.round(p.x)}, 세로 ${Math.round(p.y)}. Shift와 방향키로 이동한 뒤 Enter로 끝점을 지정하세요. 취소는 Esc.`);
        this.requestRender();
      } else {
        this.draw.end = p;
        this._commitDraw();
      }
    }

    cancelDraw() {
      if (!this.draw) return;
      this.draw = null;
      this.requestRender();
      this._announce('그리기를 취소했습니다.');
    }

    /* ------------------------------------------------------------------ */
    /* 어노테이션 생성/관리                                               */
    /* ------------------------------------------------------------------ */
    _coordsFromPoints(tool, a, b) {
      const W = this.imgW;
      const H = this.imgH;
      if (tool === 'ruler') {
        return { x1: round6(a.x / W), y1: round6(a.y / H), x2: round6(b.x / W), y2: round6(b.y / H) };
      }
      const x = Math.min(a.x, b.x);
      const y = Math.min(a.y, b.y);
      return { x: round6(x / W), y: round6(y / H), w: round6(Math.abs(a.x - b.x) / W), h: round6(Math.abs(a.y - b.y) / H) };
    }
    _commitDraw() {
      const d = this.draw;
      this.draw = null;
      this.requestRender();
      if (!d) return;
      const tool = this.tool;
      const tooSmall = tool === 'ruler'
        ? Math.hypot(d.end.x - d.start.x, d.end.y - d.start.y) < 3
        : Math.abs(d.end.x - d.start.x) < 3 || Math.abs(d.end.y - d.start.y) < 3;
      if (tooSmall) {
        this._announce('선택한 영역이 너무 작아 취소되었습니다. 더 크게 지정하세요.');
        return;
      }
      this._emit('onDraft', { tool_type: tool, coords: this._coordsFromPoints(tool, d.start, d.end) });
    }

    /** 키보드 전용: 가상 커서(또는 화면 중앙) 위치에 기본 크기의 병변 박스 초안 생성 */
    createMarkerDraft() {
      if (!this.hasImage) return null;
      let c;
      if (this.cursor.active) c = { x: this.cursor.x, y: this.cursor.y };
      else c = this._clampImg(this.screenToImage(this.cssW / 2, this.cssH / 2));
      const size = Math.round(Math.min(this.imgW, this.imgH) * 0.08);
      const x0 = clamp(c.x - size / 2, 0, this.imgW - size);
      const y0 = clamp(c.y - size / 2, 0, this.imgH - size);
      return {
        tool_type: 'box',
        coords: { x: round6(x0 / this.imgW), y: round6(y0 / this.imgH), w: round6(size / this.imgW), h: round6(size / this.imgH) },
      };
    }

    addAnnotation({ tool_type, coords, label, severity, memo = '' }) {
      const a = { id: this.nextId++, tool_type, coords, label, severity, memo };
      this.annotations.push(a);
      this.requestRender();
      this._emit('onAnnotationsChange', this.annotations);
      return a;
    }

    removeAnnotation(id) {
      const idx = this.annotations.findIndex((a) => a.id === id);
      if (idx < 0) return null;
      const [removed] = this.annotations.splice(idx, 1);
      if (this.selectedId === id) this.selectedId = null;
      this.requestRender();
      this._emit('onAnnotationsChange', this.annotations);
      return { removed, index: idx };
    }

    undo() {
      const a = this.annotations.pop();
      if (!a) return null;
      if (this.selectedId === a.id) this.selectedId = null;
      this.requestRender();
      this._emit('onAnnotationsChange', this.annotations);
      return a;
    }

    clearAnnotations() {
      this.annotations = [];
      this.selectedId = null;
      this.requestRender();
      this._emit('onAnnotationsChange', this.annotations);
    }

    /** 저장소(localStorage)에서 불러온 목록으로 복원 */
    setAnnotations(list) {
      this.annotations = [];
      this.selectedId = null;
      for (const a of list) {
        const keys = a.tool_type === 'ruler' ? ['x1', 'y1', 'x2', 'y2'] : ['x', 'y', 'w', 'h'];
        if (!a.coords || !keys.every((k) => Number.isFinite(Number(a.coords[k])))) continue;
        const coords = {};
        keys.forEach((k) => { coords[k] = clamp(Number(a.coords[k]), 0, 1); });
        this.annotations.push({
          id: this.nextId++,
          tool_type: a.tool_type,
          coords,
          label: a.label,
          severity: SEVERITY[a.severity] ? a.severity : 'normal',
          memo: a.memo || '',
        });
      }
      this.requestRender();
      this._emit('onAnnotationsChange', this.annotations);
    }

    setSelected(id) {
      this.selectedId = id;
      this.requestRender();
    }

    getAnnotationsForSave() {
      return this.annotations.map((a) => ({
        tool_type: a.tool_type,
        coords: { ...a.coords },
        label: a.label,
        severity: a.severity,
        memo: a.memo,
        measurement_text: this.formatMeasurement(a),
      }));
    }

    /* ------------------------------------------------------------------ */
    /* 측정                                                               */
    /* ------------------------------------------------------------------ */
    measure(a) {
      const k = this.pxScale;
      const sp = this.pixelSpacing;
      if (a.tool_type === 'ruler') {
        const c = a.coords;
        const px = Math.hypot((c.x2 - c.x1) * this.imgW, (c.y2 - c.y1) * this.imgH) * k;
        return { px, mm: px * sp };
      }
      const wpx = a.coords.w * this.imgW * k;
      const hpx = a.coords.h * this.imgH * k;
      return { wpx, hpx, wmm: wpx * sp, hmm: hpx * sp };
    }

    formatMeasurement(a) {
      if (!this.hasImage) return '';
      const m = this.measure(a);
      if (a.tool_type === 'ruler') return `${m.px.toFixed(1)}px / ${m.mm.toFixed(1)}mm`;
      return `${m.wpx.toFixed(0)}×${m.hpx.toFixed(0)}px / ${m.wmm.toFixed(1)}×${m.hmm.toFixed(1)}mm`;
    }

    /** 스크린 리더용 캔버스 설명문 */
    describe() {
      if (!this.hasImage) return 'X-ray 영상 뷰어 캔버스. 영상이 없습니다.';
      const f = this.filters;
      const parts = [
        `X-ray 영상 뷰어 캔버스. 영상: ${this.imageTitle}, 크기 ${this.imgW}×${this.imgH} 픽셀`,
        `확대 배율 ${this.zoom.toFixed(2)}배`,
        `밝기 ${f.brightness}, 명암비 ${f.contrast}, 색상 반전 ${f.invert ? '켜짐' : '꺼짐'}`,
        `어노테이션 ${this.annotations.length}개`,
      ];
      const list = this.annotations.slice(0, 8).map((a, i) => {
        const s = SEVERITY[a.severity];
        return `${i + 1}번 ${s.label} ${a.label} ${a.tool_type === 'ruler' ? '길이' : '영역'} ${this.formatMeasurement(a)}`;
      });
      return parts.join('. ') + (list.length ? '. ' + list.join('. ') : '') + '.';
    }

    /* ------------------------------------------------------------------ */
    /* 렌더링                                                             */
    /* ------------------------------------------------------------------ */
    requestRender() {
      if (this._renderQueued) return;
      this._renderQueued = true;
      requestAnimationFrame(() => {
        this._renderQueued = false;
        this.render();
      });
    }

    render() {
      const ctx = this.ctx;
      ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
      ctx.fillStyle = '#020617';
      ctx.fillRect(0, 0, this.cssW, this.cssH);
      if (!this.hasImage) return;

      const s = this.scale;
      ctx.imageSmoothingEnabled = s * this.dpr < 2.5;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(this.processed, this.offX, this.offY, this.imgW * s, this.imgH * s);
      ctx.strokeStyle = '#64748B';
      ctx.lineWidth = 1;
      ctx.strokeRect(this.offX - 0.5, this.offY - 0.5, this.imgW * s + 1, this.imgH * s + 1);

      this.annotations.forEach((a, i) => this._drawAnnotation(a, i));
      this._drawPreview();
      this._drawCrosshair();
    }

    _pattern(kind, color) {
      const key = `${kind}-${color}`;
      if (this.patterns[key]) return this.patterns[key];
      const c = document.createElement('canvas');
      c.width = c.height = 12;
      const g = c.getContext('2d');
      g.strokeStyle = color;
      g.globalAlpha = 0.6;
      g.lineWidth = 1.5;
      g.beginPath();
      g.moveTo(0, 12); g.lineTo(12, 0);
      g.moveTo(-3, 3); g.lineTo(3, -3);
      g.moveTo(9, 15); g.lineTo(15, 9);
      if (kind === 'cross') {
        g.moveTo(0, 0); g.lineTo(12, 12);
        g.moveTo(-3, 9); g.lineTo(3, 15);
        g.moveTo(9, -3); g.lineTo(15, 3);
      }
      g.stroke();
      this.patterns[key] = this.ctx.createPattern(c, 'repeat');
      return this.patterns[key];
    }

    _strokeStyled(pathFn, sev, selected) {
      const ctx = this.ctx;
      ctx.save();
      ctx.lineJoin = 'round';
      ctx.lineCap = 'round';
      ctx.setLineDash([]);
      ctx.strokeStyle = 'rgba(2,6,23,0.9)';          // 어두운 외곽선: 밝은 영상 위에서도 식별
      ctx.lineWidth = sev.width + 3;
      pathFn(); ctx.stroke();
      if (selected) {
        ctx.strokeStyle = '#F8FAFC';
        ctx.lineWidth = sev.width + 7;
        ctx.setLineDash([3, 4]);
        pathFn(); ctx.stroke();
        ctx.strokeStyle = 'rgba(2,6,23,0.9)';
        ctx.lineWidth = sev.width + 3;
        ctx.setLineDash([]);
        pathFn(); ctx.stroke();
      }
      ctx.setLineDash(sev.dash);
      ctx.strokeStyle = sev.color;
      ctx.lineWidth = sev.width;
      pathFn(); ctx.stroke();
      if (sev.double) {                              // 위험: 이중선으로 한 번 더 구분
        ctx.setLineDash([]);
        ctx.strokeStyle = '#F8FAFC';
        ctx.lineWidth = 1;
        pathFn(); ctx.stroke();
      }
      ctx.restore();
    }

    _label(lines, x, y, color) {
      const ctx = this.ctx;
      ctx.save();
      ctx.font = FONT;
      ctx.textBaseline = 'top';
      const padX = 6;
      const lineH = 17;
      const w = Math.max(...lines.map((t) => ctx.measureText(t).width)) + padX * 2;
      const h = lines.length * lineH + 6;
      let bx = clamp(x, 2, Math.max(2, this.cssW - w - 2));
      let by = y - h - 3;
      if (by < 2) by = y + 6;
      by = clamp(by, 2, Math.max(2, this.cssH - h - 2));
      ctx.fillStyle = 'rgba(15,23,42,0.93)';
      ctx.fillRect(bx, by, w, h);
      ctx.strokeStyle = color;
      ctx.lineWidth = 2;
      ctx.strokeRect(bx, by, w, h);
      ctx.fillStyle = '#F8FAFC';
      lines.forEach((t, i) => ctx.fillText(t, bx + padX, by + 4 + i * lineH));
      ctx.restore();
    }

    _boxScreen(c) {
      const p = this.imageToScreen(c.x * this.imgW, c.y * this.imgH);
      const s = this.scale;
      return { x: p.x, y: p.y, w: c.w * this.imgW * s, h: c.h * this.imgH * s };
    }

    _drawAnnotation(a, idx) {
      const sev = SEVERITY[a.severity] || SEVERITY.normal;
      const ctx = this.ctx;
      const selected = a.id === this.selectedId;
      const title = `#${idx + 1} ${sev.icon} ${sev.tag} ${a.label}`;
      const meas = this.formatMeasurement(a);

      if (a.tool_type === 'box') {
        const b = this._boxScreen(a.coords);
        ctx.save();
        ctx.fillStyle = sev.fill;
        ctx.fillRect(b.x, b.y, b.w, b.h);
        if (sev.pattern) {
          ctx.fillStyle = this._pattern(sev.pattern, sev.color);
          ctx.fillRect(b.x, b.y, b.w, b.h);
        }
        ctx.restore();
        this._strokeStyled(() => { ctx.beginPath(); ctx.rect(b.x, b.y, b.w, b.h); }, sev, selected);
        this._label([title, meas], b.x, b.y, sev.color);
      } else {
        const c = a.coords;
        const p1 = this.imageToScreen(c.x1 * this.imgW, c.y1 * this.imgH);
        const p2 = this.imageToScreen(c.x2 * this.imgW, c.y2 * this.imgH);
        this._strokeStyled(() => { ctx.beginPath(); ctx.moveTo(p1.x, p1.y); ctx.lineTo(p2.x, p2.y); }, sev, selected);
        ctx.save();
        [p1, p2].forEach((p) => {
          ctx.beginPath();
          ctx.arc(p.x, p.y, 5, 0, Math.PI * 2);
          ctx.fillStyle = sev.color;
          ctx.fill();
          ctx.lineWidth = 2;
          ctx.strokeStyle = '#020617';
          ctx.stroke();
        });
        ctx.restore();
        this._label([title, meas], (p1.x + p2.x) / 2, (p1.y + p2.y) / 2, sev.color);
      }
    }

    _drawPreview() {
      const d = this.draw;
      if (!d) return;
      const ctx = this.ctx;
      const tool = this.tool;
      const a = { tool_type: tool, coords: this._coordsFromPoints(tool, d.start, d.end) };
      ctx.save();
      ctx.lineWidth = 2;
      ctx.setLineDash([6, 4]);
      ctx.strokeStyle = '#F8FAFC';
      let lx;
      let ly;
      if (tool === 'ruler') {
        const p1 = this.imageToScreen(d.start.x, d.start.y);
        const p2 = this.imageToScreen(d.end.x, d.end.y);
        ctx.beginPath(); ctx.moveTo(p1.x, p1.y); ctx.lineTo(p2.x, p2.y); ctx.stroke();
        lx = (p1.x + p2.x) / 2; ly = (p1.y + p2.y) / 2;
      } else {
        const b = this._boxScreen(a.coords);
        ctx.fillStyle = 'rgba(248,250,252,0.08)';
        ctx.fillRect(b.x, b.y, b.w, b.h);
        ctx.strokeRect(b.x, b.y, b.w, b.h);
        lx = b.x; ly = b.y;
      }
      ctx.restore();
      this._label(['그리는 중: ' + this.formatMeasurement(a)], lx, ly, '#F8FAFC');
    }

    _drawCrosshair() {
      if (!this.cursor.active) return;
      const ctx = this.ctx;
      const p = this.imageToScreen(this.cursor.x, this.cursor.y);
      ctx.save();
      const draw = (color, width) => {
        ctx.strokeStyle = color;
        ctx.lineWidth = width;
        ctx.beginPath();
        ctx.moveTo(p.x - 18, p.y); ctx.lineTo(p.x - 5, p.y);
        ctx.moveTo(p.x + 5, p.y); ctx.lineTo(p.x + 18, p.y);
        ctx.moveTo(p.x, p.y - 18); ctx.lineTo(p.x, p.y - 5);
        ctx.moveTo(p.x, p.y + 5); ctx.lineTo(p.x, p.y + 18);
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(p.x, p.y, 3, 0, Math.PI * 2);
        ctx.stroke();
      };
      draw('#020617', 5);
      draw('#FDE047', 2);
      ctx.restore();
    }
  }

  window.XrayViewer = { CanvasViewer, SEVERITY, MIN_ZOOM, MAX_ZOOM };
})();
