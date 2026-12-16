/**
 * main.js
 * 앱 상태, localStorage 저장소 연동, 폼 검증, 키보드 단축키, 모달(포커스 트랩/복귀), 스크린 리더 알림
 */
(() => {
  'use strict';

  const { CanvasViewer, SEVERITY } = window.XrayViewer;
  const SampleXray = window.SampleXray;

  /* ====================================================================== */
  /* 유틸                                                                   */
  /* ====================================================================== */
  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

  /** 안전한 DOM 생성 헬퍼 (textContent 사용 -> XSS 방지) */
  function el(tag, props = {}, ...children) {
    const node = document.createElement(tag);
    for (const [key, val] of Object.entries(props)) {
      if (val === false || val == null) continue;
      if (key === 'class') node.className = val;
      else if (key.startsWith('on') && typeof val === 'function') node.addEventListener(key.slice(2).toLowerCase(), val);
      else node.setAttribute(key, val === true ? '' : val);
    }
    children.flat().forEach((c) => { if (c != null && c !== false) node.append(c); });
    return node;
  }

  const TOOL_INFO = {
    pan:   { label: '이동 도구',        btn: '#tool-pan' },
    ruler: { label: '길이 측정 자 도구', btn: '#tool-ruler' },
    box:   { label: '병변 박스 도구',    btn: '#tool-box' },
  };
  const TOOL_TABLE_NAME = { ruler: '측정 자', box: '병변 박스' };

  const canvas = $('#viewer-canvas');
  const live = $('#live-status');
  const state = {
    studies: [],
    draft: null,
    imageTitle: SampleXray.TITLE,
    patient: { name: '', code: '', opinion: '' },
  };

  /* ====================================================================== */
  /* 스크린 리더 알림 (aria-live="polite")                                  */
  /* ====================================================================== */
  let debounceTimer = null;
  function announce(msg, debounce = false) {
    const run = () => {
      live.textContent = '';
      setTimeout(() => { live.textContent = msg; }, 30); // 같은 문장도 다시 낭독되도록 비웠다가 채움
    };
    clearTimeout(debounceTimer);
    if (debounce) debounceTimer = setTimeout(run, 350);
    else run();
  }

  /* 화면에 보이는 상태/오류 메시지 (role="status" / role="alert") */
  function showMessage(text) {
    $('#error-message').textContent = '';
    $('#status-message').textContent = text;
  }
  function showError(text) {
    $('#status-message').textContent = '';
    $('#error-message').textContent = text;
  }
  function clearMessages() {
    $('#status-message').textContent = '';
    $('#error-message').textContent = '';
  }

  /* ====================================================================== */
  /* 뷰어 생성                                                              */
  /* ====================================================================== */
  let labelTimer = null;
  function updateCanvasLabel() {
    clearTimeout(labelTimer);
    labelTimer = setTimeout(() => {
      const extra = state.imageTitle === SampleXray.TITLE ? ` ${SampleXray.DESCRIPTION}` : '';
      canvas.setAttribute('aria-label', viewer.describe() + extra);
    }, 150);
  }

  const viewer = new CanvasViewer(canvas, {
    announce,
    onViewChange: ({ zoom }) => {
      $('#zoom-readout').textContent = `${zoom.toFixed(2)}x`;
      $('#status-zoom').textContent = `확대 ${zoom.toFixed(2)}x`;
      updateCanvasLabel();
    },
    onCursor: (info) => {
      $('#status-cursor').textContent = info
        ? `커서: (${info.x}, ${info.y}) px · 원본 밝기 ${info.value}`
        : '커서: 영상 밖';
    },
    onAnnotationsChange: () => {
      renderAnnotationTable();
      updateCanvasLabel();
    },
    onFiltersChange: updateCanvasLabel,
    onImageChange: ({ title }) => {
      state.imageTitle = title;
      updateCanvasLabel();
    },
    onDraft: (draft) => openAnnotationModal(draft, { trigger: canvas }),
  });

  /* ====================================================================== */
  /* 저장소: localStorage (storage.js)                                     */
  /* ====================================================================== */
  const store = window.XrayStorage;

  async function refreshStudies() {
    try {
      state.studies = store.listStudies();
      renderStudiesTable();
    } catch (err) {
      showError(`판독 기록 목록을 불러오지 못했습니다. ${err.message}`);
    }
  }

  /* ====================================================================== */
  /* 모달: 포커스 이동 / 포커스 트랩 / Esc / 포커스 복귀                    */
  /* ====================================================================== */
  const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
  const modalState = { active: null };

  function focusables(root) {
    return $$(FOCUSABLE, root).filter((n) => n.getClientRects().length > 0);
  }

  function openModal(id, { trigger = document.activeElement, fallback = null, initialFocus = null, onClose = null } = {}) {
    if (modalState.active) closeModal();
    const backdrop = $('#' + id);
    backdrop.hidden = false;
    document.body.classList.add('modal-open');
    // 배경 콘텐츠를 비활성화 -> 포커스 이동 및 스크린 리더 탐색이 모달 안에 한정됨
    $$('[data-modal-inert]').forEach((n) => {
      n.inert = true;
      n.setAttribute('aria-hidden', 'true');
    });
    modalState.active = { id, backdrop, trigger, fallback, onClose };
    const dialog = $('.modal', backdrop);
    dialog.scrollTop = 0;
    const target = (initialFocus && $(initialFocus, backdrop)) || focusables(dialog)[0];
    if (target) target.focus();
  }

  function closeModal() {
    const m = modalState.active;
    if (!m) return;
    modalState.active = null;
    m.backdrop.hidden = true;
    document.body.classList.remove('modal-open');
    $$('[data-modal-inert]').forEach((n) => {
      n.inert = false;
      n.removeAttribute('aria-hidden');
    });
    // 원래 모달을 연 요소로 포커스 복귀 (사라졌다면 대체 요소)
    const t = m.trigger;
    if (t && document.contains(t) && !t.disabled) t.focus();
    else (m.fallback || $('#main-content')).focus();
    if (m.onClose) m.onClose();
  }

  document.addEventListener('keydown', (e) => {
    const m = modalState.active;
    if (!m) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      closeModal();
      return;
    }
    if (e.key === 'Tab') {
      const list = focusables($('.modal', m.backdrop));
      if (!list.length) { e.preventDefault(); return; }
      const first = list[0];
      const last = list[list.length - 1];
      const inside = $('.modal', m.backdrop).contains(document.activeElement);
      if (e.shiftKey && (document.activeElement === first || !inside)) {
        e.preventDefault(); last.focus();
      } else if (!e.shiftKey && (document.activeElement === last || !inside)) {
        e.preventDefault(); first.focus();
      }
    }
  }, true);

  // 닫기/취소 버튼, 배경 클릭
  $$('.modal-backdrop').forEach((backdrop) => {
    backdrop.addEventListener('mousedown', (e) => { if (e.target === backdrop) closeModal(); });
    $$('[data-modal-close]', backdrop).forEach((b) => b.addEventListener('click', closeModal));
  });

  /** 접근 가능한 확인 대화상자 (window.confirm 대체) */
  function confirmDialog({ title, message, confirmText = '확인' }, trigger, fallback) {
    return new Promise((resolve) => {
      let result = false;
      $('#confirm-title').textContent = title;
      $('#confirm-message').textContent = message;
      const ok = $('#confirm-ok');
      ok.textContent = confirmText;
      ok.onclick = () => { result = true; closeModal(); };
      openModal('modal-confirm', {
        trigger, fallback, initialFocus: '#confirm-cancel',
        onClose: () => resolve(result),
      });
    });
  }

  /* ====================================================================== */
  /* 폼 검증 (role="alert" + aria-describedby + aria-invalid)               */
  /* ====================================================================== */
  function setFieldError(input, message) {
    const err = $('#' + input.id + '-error');
    if (err) err.textContent = message ? `오류: ${message}` : '';
    input.setAttribute('aria-invalid', message ? 'true' : 'false');
  }

  /** rules: { inputId: (value) => 오류메시지 | '' }  -> 첫 번째 오류 입력 요소 반환 */
  function validateForm(form, rules) {
    let firstInvalid = null;
    for (const [id, rule] of Object.entries(rules)) {
      const input = $('#' + id, form);
      const msg = rule(input.value);
      setFieldError(input, msg);
      if (msg && !firstInvalid) firstInvalid = input;
    }
    return firstInvalid;
  }

  function attachLiveValidation(form, rules) {
    for (const [id, rule] of Object.entries(rules)) {
      const input = $('#' + id, form);
      // 이미 오류가 표시된 필드는 수정하는 즉시 재검증하여 오류를 해제
      input.addEventListener('input', () => {
        if (input.getAttribute('aria-invalid') === 'true') setFieldError(input, rule(input.value));
      });
      input.addEventListener('change', () => {
        if (input.getAttribute('aria-invalid') === 'true') setFieldError(input, rule(input.value));
      });
    }
  }

  const annotationRules = {
    'ann-label': (v) => (v.trim() ? '' : '병변 이름을 입력하세요. 예: 우상엽 결절'),
    'ann-severity': (v) => (v ? '' : '심각도를 선택하세요. 정상, 주의, 위험 중 하나를 고를 수 있습니다.'),
  };
  const saveRules = {
    'save-name': (v) => (v.trim().length >= 1 && v.trim().length <= 50 ? '' : '환자 이름을 입력하세요. 50자 이내로 작성합니다.'),
    'save-code': (v) => (/^[A-Za-z0-9]{4,20}$/.test(v.trim()) ? '' : '환자 번호는 영문과 숫자 조합 4자리 이상(최대 20자)으로 입력하세요. 예: P1024'),
    'save-date': (v) => (/^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v)) ? '' : '검사일을 선택하거나 YYYY-MM-DD 형식으로 입력하세요. 예: 2026-12-02'),
    'save-title': (v) => (v.trim().length >= 1 && v.trim().length <= 100 ? '' : '영상 제목을 입력하세요. 100자 이내로 작성합니다.'),
    'save-opinion': (v) => (v.length <= 2000 ? '' : '의사 소견은 2000자 이내로 입력하세요.'),
  };

  /* ====================================================================== */
  /* 어노테이션 모달                                                        */
  /* ====================================================================== */
  const annForm = $('#annotation-form');
  attachLiveValidation(annForm, annotationRules);

  function openAnnotationModal(draft, { trigger }) {
    state.draft = draft;
    annForm.reset();
    Object.keys(annotationRules).forEach((id) => setFieldError($('#' + id), ''));
    const kind = draft.tool_type === 'ruler' ? '길이' : '영역';
    $('#annotation-modal-measure').textContent = `${kind} ${viewer.formatMeasurement(draft)}`;
    announce(`${kind} 측정 결과 ${viewer.formatMeasurement(draft)}. 병변 정보를 입력하세요.`);
    openModal('modal-annotation', {
      trigger, initialFocus: '#ann-label',
      onClose: () => {
        if (state.draft) announce('어노테이션 추가를 취소했습니다.');
        state.draft = null;
      },
    });
  }

  annForm.addEventListener('submit', (e) => {
    e.preventDefault();
    const invalid = validateForm(annForm, annotationRules);
    if (invalid) {
      invalid.focus();
      return;
    }
    const sev = $('#ann-severity').value;
    const a = viewer.addAnnotation({
      ...state.draft,
      label: $('#ann-label').value.trim(),
      severity: sev,
      memo: $('#ann-memo').value.trim(),
    });
    state.draft = null; // onClose에서 '취소' 안내가 나오지 않도록 먼저 비움
    closeModal();
    const s = SEVERITY[sev];
    announce(`어노테이션 ${viewer.annotations.length}번 추가됨. ${s.label}, ${a.label}, ${viewer.formatMeasurement(a)}`);
  });

  /* ====================================================================== */
  /* 표 렌더링                                                              */
  /* ====================================================================== */
  function badge(sevKey) {
    const s = SEVERITY[sevKey] || SEVERITY.normal;
    return el('span', { class: `badge badge-${s.key}` },
      el('span', { class: 'badge-icon', 'aria-hidden': 'true' }, s.icon),
      el('span', {}, s.label));
  }

  function renderAnnotationTable() {
    const body = $('#ann-table-body');
    const list = viewer.annotations;
    $('#ann-count').textContent = `(${list.length}개)`;
    body.replaceChildren();
    if (!list.length) {
      body.append(el('tr', {}, el('td', { colspan: '6', class: 'empty-row' },
        '어노테이션이 없습니다. 측정 자 또는 병변 박스 도구로 추가하세요.')));
      return;
    }
    list.forEach((a, i) => {
      const n = i + 1;
      const row = el('tr', { class: a.id === viewer.selectedId ? 'is-selected' : false },
        el('th', { scope: 'row' }, `#${n}`),
        el('td', {}, TOOL_TABLE_NAME[a.tool_type]),
        el('td', {}, a.label, a.memo ? el('div', { class: 'muted' }, `메모: ${a.memo}`) : null),
        el('td', {}, badge(a.severity)),
        el('td', {}, viewer.formatMeasurement(a)),
        el('td', {}, el('div', { class: 'row-actions' },
          el('button', {
            type: 'button', class: 'btn btn-secondary', 'aria-label': `${n}번 어노테이션 강조`,
            'aria-pressed': a.id === viewer.selectedId ? 'true' : 'false',
            onclick: () => toggleSelect(a.id, n),
          }, '강조'),
          el('button', {
            type: 'button', class: 'btn btn-danger', 'aria-label': `${n}번 어노테이션 삭제`,
            onclick: () => deleteAnnotation(a.id, i),
          }, '삭제'))));
      body.append(row);
    });
  }

  function toggleSelect(id, n) {
    const next = viewer.selectedId === id ? null : id;
    viewer.setSelected(next);
    renderAnnotationTable();
    // 표 재렌더링 후에도 같은 버튼에 포커스 유지
    const idx = viewer.annotations.findIndex((a) => a.id === id);
    const btn = $$('#ann-table-body tr')[idx] && $$('.row-actions button', $$('#ann-table-body tr')[idx])[0];
    if (btn) btn.focus();
    announce(next ? `${n}번 어노테이션을 캔버스에서 강조합니다.` : `${n}번 어노테이션 강조를 해제했습니다.`);
  }

  function deleteAnnotation(id, index) {
    const a = viewer.annotations[index];
    viewer.removeAnnotation(id);
    announce(`${index + 1}번 어노테이션 ${a.label}을 삭제했습니다. 남은 어노테이션 ${viewer.annotations.length}개.`);
    // 삭제 후 포커스: 같은 위치의 다음 행 삭제 버튼 -> 없으면 목록 제목
    const rows = $$('#ann-table-body tr');
    const nextBtn = viewer.annotations.length && rows[Math.min(index, rows.length - 1)]
      ? $$('.row-actions button', rows[Math.min(index, rows.length - 1)])[1] : null;
    (nextBtn || $('#ann-heading')).focus();
  }

  function renderStudiesTable() {
    const body = $('#studies-table-body');
    body.replaceChildren();
    if (!state.studies.length) {
      body.append(el('tr', {}, el('td', { colspan: '6', class: 'empty-row' }, '저장된 판독 기록이 없습니다.')));
      return;
    }
    state.studies.forEach((s) => {
      body.append(el('tr', {},
        el('th', { scope: 'row' }, String(s.id)),
        el('td', {}, s.patient_name, el('div', { class: 'muted' }, s.patient_code)),
        el('td', {}, s.study_date),
        el('td', {}, s.image_title),
        el('td', {}, `${s.annotation_count}개`),
        el('td', {}, el('div', { class: 'row-actions' },
          el('button', {
            type: 'button', class: 'btn btn-primary', 'aria-label': `${s.id}번 판독 기록 불러오기`,
            onclick: (e) => loadStudy(s.id, e.currentTarget),
          }, '불러오기'),
          el('button', {
            type: 'button', class: 'btn btn-danger', 'aria-label': `${s.id}번 판독 기록 삭제`,
            'aria-haspopup': 'dialog',
            onclick: (e) => removeStudy(s, e.currentTarget),
          }, '삭제')))));
    });
  }

  /* ====================================================================== */
  /* 판독 기록 불러오기 / 삭제 / 저장                                       */
  /* ====================================================================== */
  async function loadStudy(id, trigger) {
    if (viewer.annotations.length) {
      const ok = await confirmDialog({
        title: '현재 어노테이션 대체',
        message: `현재 어노테이션 ${viewer.annotations.length}개가 사라지고 ${id}번 판독 기록으로 대체됩니다. 계속할까요?`,
        confirmText: '불러오기',
      }, trigger);
      if (!ok) return;
    }
    try {
      const study = store.getStudy(id);
      viewer.setAnnotations(study.annotations);
      state.patient = { name: study.patient_name, code: study.patient_code, opinion: study.opinion || '' };
      state.imageTitle = study.image_title || state.imageTitle;
      const msg = `${study.id}번 판독 기록(${study.patient_name})을 불러와 어노테이션 ${viewer.annotations.length}개를 캔버스에 복원했습니다. 다른 영상으로 저장했다면 해당 영상을 먼저 불러오세요.`;
      showMessage(msg);
      announce(`판독 기록 ${study.id}번을 불러왔습니다. 어노테이션 ${viewer.annotations.length}개 복원.`);
    } catch (err) {
      showError(`판독 기록을 불러오지 못했습니다. ${err.message}`);
    }
  }

  async function removeStudy(study, trigger) {
    const ok = await confirmDialog({
      title: '판독 기록 삭제',
      message: `${study.id}번 판독 기록(환자 ${study.patient_name}, 어노테이션 ${study.annotation_count}개)을 삭제합니다. 이 작업은 되돌릴 수 없습니다.`,
      confirmText: '삭제',
    }, trigger, $('#studies-heading'));
    if (!ok) return;
    try {
      store.deleteStudy(study.id);
      await refreshStudies();
      showMessage(`${study.id}번 판독 기록을 삭제했습니다.`);
      $('#studies-heading').focus();
    } catch (err) {
      showError(`판독 기록을 삭제하지 못했습니다. ${err.message}`);
    }
  }

  const saveForm = $('#save-form');
  attachLiveValidation(saveForm, saveRules);

  function todayLocal() {
    const d = new Date();
    const p = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
  }

  function openSaveModal(trigger) {
    $('#save-name').value = state.patient.name;
    $('#save-code').value = state.patient.code;
    $('#save-date').value = $('#save-date').value || todayLocal();
    $('#save-title').value = state.imageTitle;
    $('#save-opinion').value = state.patient.opinion;
    Object.keys(saveRules).forEach((id) => setFieldError($('#' + id), ''));
    $('#save-form-error').textContent = '';
    const n = viewer.annotations.length;
    $('#save-summary').textContent = n
      ? `현재 어노테이션 ${n}개가 환자 정보와 함께 저장됩니다. 필수 항목(*)을 입력하세요.`
      : '현재 어노테이션이 없습니다. 어노테이션 없이 판독 기록만 저장됩니다. 필수 항목(*)을 입력하세요.';
    openModal('modal-save', { trigger, initialFocus: '#save-name' });
  }

  const FIELD_MAP = {
    patient_name: 'save-name', patient_code: 'save-code', study_date: 'save-date',
    image_title: 'save-title', opinion: 'save-opinion',
  };

  saveForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    $('#save-form-error').textContent = '';
    const invalid = validateForm(saveForm, saveRules);
    if (invalid) {
      invalid.focus();
      return;
    }
    const submit = $('#save-submit');
    submit.disabled = true;
    submit.setAttribute('aria-busy', 'true');
    const payload = {
      patient_name: $('#save-name').value.trim(),
      patient_code: $('#save-code').value.trim(),
      study_date: $('#save-date').value,
      image_title: $('#save-title').value.trim(),
      opinion: $('#save-opinion').value.trim(),
      annotations: viewer.getAnnotationsForSave(),
    };
    try {
      const res = store.createStudy(payload);
      state.patient = { name: payload.patient_name, code: payload.patient_code, opinion: payload.opinion };
      closeModal();
      await refreshStudies();
      showMessage(`${res.id}번 판독 기록이 저장되었습니다. (환자 ${payload.patient_name}, 어노테이션 ${payload.annotations.length}개)`);
      announce(`판독 기록 ${res.id}번이 저장되었습니다.`);
    } catch (err) {
      const errors = (err.payload && err.payload.errors) || {};
      let firstInput = null;
      for (const [field, msg] of Object.entries(errors)) {
        const input = FIELD_MAP[field] && $('#' + FIELD_MAP[field]);
        if (input) {
          setFieldError(input, msg);
          if (!firstInput) firstInput = input;
        }
      }
      $('#save-form-error').textContent = `오류: ${errors.annotations || err.message}`;
      if (firstInput) firstInput.focus();
    } finally {
      submit.disabled = false;
      submit.removeAttribute('aria-busy');
    }
  });

  /* ====================================================================== */
  /* 툴바: 도구 / 줌 / 실행 취소 / 필터                                     */
  /* ====================================================================== */
  function setTool(tool, silent = false) {
    viewer.setTool(tool);
    for (const [key, info] of Object.entries(TOOL_INFO)) {
      $(info.btn).setAttribute('aria-pressed', key === tool ? 'true' : 'false');
    }
    if (!silent) {
      const hint = tool === 'pan' ? '드래그하여 화면을 이동합니다.'
        : '두 점을 클릭하거나 드래그하세요. 키보드는 Shift와 방향키로 커서를 옮기고 Enter로 지정합니다.';
      announce(`${TOOL_INFO[tool].label} 선택됨. ${hint}`);
    }
  }
  Object.entries(TOOL_INFO).forEach(([key, info]) => $(info.btn).addEventListener('click', () => setTool(key)));

  $('#btn-zoom-in').addEventListener('click', () => viewer.zoomBy(1.25));
  $('#btn-zoom-out').addEventListener('click', () => viewer.zoomBy(1 / 1.25));
  $('#btn-zoom-fit').addEventListener('click', () => viewer.fit());

  function undo() {
    const a = viewer.undo();
    announce(a ? `실행 취소: ${a.label} 어노테이션을 제거했습니다. 남은 어노테이션 ${viewer.annotations.length}개.` : '취소할 어노테이션이 없습니다.');
  }
  $('#btn-undo').addEventListener('click', undo);

  $('#btn-clear').addEventListener('click', async (e) => {
    if (!viewer.annotations.length) {
      announce('삭제할 어노테이션이 없습니다.');
      return;
    }
    const ok = await confirmDialog({
      title: '어노테이션 전체 삭제',
      message: `현재 어노테이션 ${viewer.annotations.length}개를 모두 삭제합니다. 계속할까요?`,
      confirmText: '전체 삭제',
    }, e.currentTarget);
    if (!ok) return;
    viewer.clearAnnotations();
    announce('모든 어노테이션을 삭제했습니다.');
  });

  function addMarker(trigger) {
    const draft = viewer.createMarkerDraft();
    if (draft) openAnnotationModal(draft, { trigger });
  }
  $('#btn-marker').addEventListener('click', (e) => addMarker(e.currentTarget));

  // 필터 슬라이더
  const filterInputs = {
    brightness: { input: $('#brightness'), out: $('#brightness-out'), name: '밝기' },
    contrast: { input: $('#contrast'), out: $('#contrast-out'), name: '명암비' },
  };
  const signed = (v) => (v > 0 ? `+${v}` : String(v));
  function syncFilterUI() {
    for (const [key, f] of Object.entries(filterInputs)) {
      const v = viewer.filters[key];
      f.input.value = v;
      f.out.textContent = signed(v);
      f.input.setAttribute('aria-valuetext', `${f.name} ${signed(v)}`);
    }
    $('#btn-invert').setAttribute('aria-pressed', viewer.filters.invert ? 'true' : 'false');
  }
  for (const [key, f] of Object.entries(filterInputs)) {
    f.input.addEventListener('input', () => {
      const v = Number(f.input.value);
      viewer.setFilter(key, v);
      f.out.textContent = signed(v);
      f.input.setAttribute('aria-valuetext', `${f.name} ${signed(v)}`);
      announce(`${f.name} ${signed(v)}`, true);
    });
  }
  function toggleInvert() {
    viewer.setFilter('invert', !viewer.filters.invert);
    syncFilterUI();
    announce(`색상 반전 ${viewer.filters.invert ? '켜짐' : '꺼짐'}`);
  }
  $('#btn-invert').addEventListener('click', toggleInvert);
  $('#btn-reset-filters').addEventListener('click', () => {
    viewer.resetFilters();
    syncFilterUI();
    announce('밝기, 명암비, 색상 반전을 모두 초기화했습니다.');
  });

  // 픽셀 간격 (mm/px)
  const spacingInput = $('#pixel-spacing');
  function applySpacing() {
    const v = Number(spacingInput.value);
    const valid = spacingInput.value !== '' && Number.isFinite(v) && v >= 0.01 && v <= 10;
    setFieldError(spacingInput, valid ? '' : '픽셀 간격은 0.01에서 10 사이의 숫자로 입력하세요. 예: 0.20');
    if (!valid) return false;
    viewer.setPixelSpacing(v);
    renderAnnotationTable();
    updateCanvasLabel();
    return true;
  }
  spacingInput.addEventListener('input', () => {
    if (spacingInput.getAttribute('aria-invalid') === 'true') applySpacing();
  });
  spacingInput.addEventListener('change', () => {
    if (applySpacing()) announce(`픽셀 간격을 ${spacingInput.value} mm로 설정했습니다. 측정 결과를 다시 계산했습니다.`);
  });

  /* ====================================================================== */
  /* 영상 불러오기 (샘플 / 파일)                                            */
  /* ====================================================================== */
  async function confirmReplaceImage(trigger) {
    if (!viewer.annotations.length) return true;
    return confirmDialog({
      title: '영상 교체',
      message: `새 영상을 불러오면 현재 어노테이션 ${viewer.annotations.length}개가 삭제됩니다. 저장하지 않았다면 먼저 저장하세요. 계속할까요?`,
      confirmText: '영상 교체',
    }, trigger);
  }

  function loadSample() {
    const c = SampleXray.create();
    viewer.setSourceCanvas(c, { title: SampleXray.TITLE });
  }

  $('#btn-sample').addEventListener('click', async (e) => {
    const trigger = e.currentTarget;
    if (!(await confirmReplaceImage(trigger))) return;
    viewer.clearAnnotations();
    loadSample();
    $('#file-input').value = '';
    $('#file-input').setAttribute('aria-invalid', 'false');
    $('#file-error').textContent = '';
    showMessage('가상 흉부 X-ray 샘플 영상을 불러왔습니다.');
    announce('샘플 X-ray 영상을 불러왔습니다.');
  });

  $('#file-input').addEventListener('change', async (e) => {
    const input = e.currentTarget;
    const file = input.files && input.files[0];
    $('#file-error').textContent = '';
    input.setAttribute('aria-invalid', 'false');
    if (!file) return;
    if (!(await confirmReplaceImage(input))) {
      input.value = '';
      return;
    }
    try {
      const before = viewer.annotations.length;
      await viewer.loadFile(file);
      if (before) viewer.clearAnnotations();
      showMessage(`${file.name} 영상을 불러왔습니다. (${viewer.imgW}×${viewer.imgH} 픽셀)`);
      announce(`${file.name} 영상을 불러왔습니다.`);
    } catch (err) {
      input.setAttribute('aria-invalid', 'true');
      $('#file-error').textContent = `오류: ${err.message}`;
      input.value = '';
    }
  });

  /* ====================================================================== */
  /* 헤더 버튼 / 캔버스 키보드 단축키 (캔버스 포커스 시에만 동작)          */
  /* ====================================================================== */
  $('#btn-save-open').addEventListener('click', (e) => openSaveModal(e.currentTarget));
  $('#btn-help-open').addEventListener('click', (e) => openModal('modal-help', { trigger: e.currentTarget }));

  canvas.addEventListener('keydown', (e) => {
    if (e.ctrlKey || e.metaKey) {
      if (e.key.toLowerCase() === 'z' && !e.shiftKey) {
        e.preventDefault();
        undo();
      }
      return;
    }
    if (e.altKey) return;
    if (e.key === '?') {
      e.preventDefault();
      openModal('modal-help', { trigger: canvas });
      return;
    }
    if (e.shiftKey) return;
    switch (e.key.toLowerCase()) {
      case 'v': e.preventDefault(); setTool('pan'); break;
      case 'r': e.preventDefault(); setTool('ruler'); break;
      case 'b': e.preventDefault(); setTool('box'); break;
      case 'i': e.preventDefault(); toggleInvert(); break;
      case 'm': e.preventDefault(); addMarker(canvas); break;
      default:
    }
  });

  /* ====================================================================== */
  /* 초기화                                                                 */
  /* ====================================================================== */
  setTool('pan', true);
  syncFilterUI();
  loadSample();
  renderAnnotationTable();
  refreshStudies();
})();
