/**
 * storage.js
 * 서버/DB 없이 브라우저 localStorage에 판독 기록(studies)과 어노테이션(annotations)을 저장한다.
 * GitHub Pages 같은 정적 호스팅에서도 그대로 동작한다.
 *
 * 저장 형식 (key: "xray-viewer:v1"):
 *   { nextStudyId, nextAnnotationId, studies: [ { id, patient_name, patient_code, study_date,
 *       image_title, opinion, created_at, annotations: [ { id, study_id, tool_type, coords_json,
 *       label, severity, memo, measurement_text, created_at } ] } ] }
 */
(() => {
  'use strict';

  const STORAGE_KEY = 'xray-viewer:v1';
  const PATIENT_CODE_RE = /^[A-Za-z0-9]{4,20}$/;
  const SEVERITY_ALIASES = {
    normal: 'normal', caution: 'caution', danger: 'danger',
    '정상': 'normal', '주의': 'caution', '위험': 'danger',
  };
  const COORD_KEYS = { ruler: ['x1', 'y1', 'x2', 'y2'], box: ['x', 'y', 'w', 'h'] };

  function fail(message, errors = {}) {
    const err = new Error(message);
    err.payload = { error: message, errors };
    return err;
  }

  function emptyDb() {
    return { nextStudyId: 1, nextAnnotationId: 1, studies: [] };
  }

  function readDb() {
    let raw;
    try {
      raw = window.localStorage.getItem(STORAGE_KEY);
    } catch (_) {
      throw fail('브라우저 저장소(localStorage)를 사용할 수 없습니다. 시크릿 모드이거나 저장소 접근이 차단되었는지 확인하세요.');
    }
    if (!raw) return emptyDb();
    try {
      const db = JSON.parse(raw);
      if (!db || !Array.isArray(db.studies)) return emptyDb();
      return db;
    } catch (_) {
      return emptyDb(); // 손상된 데이터는 빈 상태로 시작
    }
  }

  function writeDb(db) {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(db));
    } catch (_) {
      throw fail('브라우저 저장 공간이 부족하거나 저장이 차단되어 저장하지 못했습니다. 오래된 판독 기록을 삭제한 뒤 다시 시도하세요.');
    }
  }

  function text(data, key, maxLen, required = false) {
    let v = data[key];
    if (v == null) v = '';
    if (typeof v !== 'string') return { error: true };
    v = v.trim();
    if (required && !v) return { error: true };
    if (v.length > maxLen) return { error: true };
    return { value: v };
  }

  /** 입력값 검증: { study, annotations, errors } */
  function validateStudy(data) {
    const errors = {};
    const study = {};

    const name = text(data, 'patient_name', 50, true);
    if (name.error) errors.patient_name = '환자 이름을 입력하세요. 50자 이내로 작성합니다.';
    study.patient_name = name.value;

    const code = text(data, 'patient_code', 20, true);
    if (code.error || !PATIENT_CODE_RE.test(code.value || '')) {
      errors.patient_code = '환자 번호는 영문과 숫자 조합 4자리 이상(최대 20자)으로 입력하세요. 예: P1024';
    }
    study.patient_code = code.value;

    const date = text(data, 'study_date', 10, true);
    if (date.error || !/^\d{4}-\d{2}-\d{2}$/.test(date.value) || Number.isNaN(Date.parse(date.value))) {
      errors.study_date = '검사일을 YYYY-MM-DD 형식의 올바른 날짜로 입력하세요. 예: 2026-12-02';
    }
    study.study_date = date.value;

    const title = text(data, 'image_title', 100);
    if (title.error) errors.image_title = '영상 제목은 100자 이내로 입력하세요.';
    study.image_title = title.value || '제목 없음';

    const opinion = text(data, 'opinion', 2000);
    if (opinion.error) errors.opinion = '의사 소견은 2000자 이내로 입력하세요.';
    study.opinion = opinion.value || '';

    const annotations = [];
    let raw = data.annotations;
    if (raw == null) raw = [];
    if (!Array.isArray(raw) || raw.length > 200) {
      errors.annotations = '어노테이션은 최대 200개까지 저장할 수 있습니다.';
      raw = [];
    }
    for (let i = 0; i < raw.length; i++) {
      const prefix = `${i + 1}번 어노테이션: `;
      const item = raw[i];
      if (!item || typeof item !== 'object') { errors.annotations = prefix + '형식이 올바르지 않습니다.'; break; }
      if (!COORD_KEYS[item.tool_type]) { errors.annotations = prefix + '도구 종류는 ruler 또는 box 여야 합니다.'; break; }
      const coords = {};
      let coordsOk = !!item.coords && typeof item.coords === 'object';
      if (coordsOk) {
        for (const k of COORD_KEYS[item.tool_type]) {
          const v = Number(item.coords[k]);
          if (item.coords[k] == null || !Number.isFinite(v) || v < -0.001 || v > 1.001) { coordsOk = false; break; }
          coords[k] = Math.min(1, Math.max(0, v));
        }
      }
      if (!coordsOk) { errors.annotations = prefix + '좌표는 0~1 사이의 정규화된 숫자여야 합니다.'; break; }
      const label = text(item, 'label', 60, true);
      if (label.error) { errors.annotations = prefix + '병변 이름은 1~60자로 입력하세요.'; break; }
      const severity = SEVERITY_ALIASES[item.severity];
      if (!severity) { errors.annotations = prefix + '심각도는 정상/주의/위험 중 하나여야 합니다.'; break; }
      const memo = text(item, 'memo', 500);
      if (memo.error) { errors.annotations = prefix + '메모는 500자 이내로 입력하세요.'; break; }
      const measurement = text(item, 'measurement_text', 200);
      if (measurement.error) { errors.annotations = prefix + '측정 텍스트가 너무 깁니다.'; break; }
      annotations.push({
        tool_type: item.tool_type, coords, label: label.value, severity,
        memo: memo.value, measurement_text: measurement.value,
      });
    }
    return { study, annotations, errors };
  }

  const now = () => {
    const d = new Date();
    const p = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
  };

  /** 판독 기록 목록 (최신순, annotation_count 포함, 어노테이션 본문은 제외) */
  function listStudies() {
    const db = readDb();
    return db.studies
      .map(({ annotations, ...s }) => ({ ...s, annotation_count: annotations.length }))
      .sort((a, b) => b.id - a.id);
  }

  /** 새 판독 기록 저장 -> { id } */
  function createStudy(data) {
    const { study, annotations, errors } = validateStudy(data || {});
    if (Object.keys(errors).length) throw fail('입력값을 확인하세요.', errors);

    const db = readDb();
    const id = db.nextStudyId++;
    const createdAt = now();
    db.studies.push({
      id, ...study, created_at: createdAt,
      annotations: annotations.map((a) => ({
        id: db.nextAnnotationId++,
        study_id: id,
        tool_type: a.tool_type,
        coords_json: JSON.stringify(a.coords),
        label: a.label,
        severity: a.severity,
        memo: a.memo,
        measurement_text: a.measurement_text,
        created_at: createdAt,
      })),
    });
    writeDb(db);
    return { id, message: '판독 기록이 저장되었습니다.' };
  }

  /** 특정 판독 기록 + 어노테이션 (coords 객체 포함) */
  function getStudy(id) {
    const study = readDb().studies.find((s) => s.id === Number(id));
    if (!study) throw fail('해당 판독 기록을 찾을 수 없습니다.');
    return {
      ...study,
      annotations: study.annotations.map((a) => ({ ...a, coords: JSON.parse(a.coords_json) })),
    };
  }

  function deleteStudy(id) {
    const db = readDb();
    const idx = db.studies.findIndex((s) => s.id === Number(id));
    if (idx < 0) throw fail('해당 판독 기록을 찾을 수 없습니다.');
    db.studies.splice(idx, 1);
    writeDb(db);
    return { message: '판독 기록이 삭제되었습니다.' };
  }

  window.XrayStorage = { listStudies, createStudy, getStudy, deleteStudy, validateStudy };
})();
