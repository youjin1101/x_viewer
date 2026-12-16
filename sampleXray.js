/**
 * sampleXray.js
 * 외부 이미지 없이 Canvas 2D API만으로 가상 흉부 X-ray(후전방, PA)를 생성한다.
 * 갈비뼈, 쇄골, 척추, 기관, 폐야, 심장 실루엣, 횡격막을 그린 뒤
 * getImageData/putImageData로 필름 그레인(노이즈)과 비네팅을 픽셀 단위로 입힌다.
 * (교육용 가상 영상이며 실제 해부학적 정확성은 없다.)
 */
(() => {
  'use strict';

  const BASE_W = 1200;
  const BASE_H = 1500;

  /** 재현 가능한 의사 난수 생성기 (mulberry32) */
  function mulberry32(seed) {
    return function () {
      seed |= 0; seed = (seed + 0x6D2B79F5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  /** 중심에서 가장자리로 투명해지는 타원 그라데이션 */
  function softEllipse(ctx, cx, cy, rx, ry, rot, stops) {
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(rot);
    ctx.scale(rx, ry);
    const g = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
    stops.forEach(([offset, color]) => g.addColorStop(offset, color));
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(0, 0, 1, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  function drawBody(ctx) {
    const g = ctx.createLinearGradient(0, 0, 0, BASE_H);
    g.addColorStop(0, '#4a4a4a');
    g.addColorStop(0.5, '#6a6a6a');
    g.addColorStop(1, '#7a7a7a');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.moveTo(470, 0);
    ctx.lineTo(470, 170);
    ctx.bezierCurveTo(330, 220, 130, 250, 50, 390);
    ctx.lineTo(10, 1000);
    ctx.lineTo(0, BASE_H);
    ctx.lineTo(BASE_W, BASE_H);
    ctx.lineTo(1190, 1000);
    ctx.lineTo(1150, 390);
    ctx.bezierCurveTo(1070, 250, 870, 220, 730, 170);
    ctx.lineTo(730, 0);
    ctx.closePath();
    ctx.fill();
  }

  function drawLungs(ctx) {
    const lung = [[0, 'rgba(10,10,10,0.92)'], [0.7, 'rgba(18,18,18,0.82)'], [1, 'rgba(18,18,18,0)']];
    // 환자의 우측 폐 (영상의 왼쪽)
    softEllipse(ctx, 385, 745, 240, 480, 0.05, lung);
    // 환자의 좌측 폐 (영상의 오른쪽, 심장 때문에 약간 작음)
    softEllipse(ctx, 825, 790, 210, 440, -0.05, lung);
    // 폐 혈관 음영
    ctx.save();
    ctx.lineCap = 'round';
    ctx.strokeStyle = 'rgba(120,120,120,0.16)';
    for (let i = 0; i < 9; i++) {
      const s = i % 2 ? 1 : -1;
      ctx.lineWidth = 6 + (i % 3) * 2;
      ctx.beginPath();
      ctx.moveTo(600 + s * 80, 620 + i * 30);
      ctx.quadraticCurveTo(600 + s * 200, 640 + i * 55, 600 + s * (260 + i * 12), 760 + i * 70);
      ctx.stroke();
    }
    ctx.restore();
  }

  function drawMediastinum(ctx) {
    softEllipse(ctx, 600, 720, 130, 540, 0, [[0, 'rgba(200,200,200,0.55)'], [0.6, 'rgba(190,190,190,0.35)'], [1, 'rgba(190,190,190,0)']]);
    // 심장 실루엣
    softEllipse(ctx, 725, 940, 200, 255, -0.35, [[0, 'rgba(225,225,225,0.8)'], [0.78, 'rgba(195,195,195,0.7)'], [1, 'rgba(195,195,195,0)']]);
    // 대동맥 궁
    softEllipse(ctx, 665, 575, 78, 62, 0.2, [[0, 'rgba(225,225,225,0.7)'], [1, 'rgba(225,225,225,0)']]);
    // 기관 (공기 음영)
    softEllipse(ctx, 600, 400, 30, 270, 0, [[0, 'rgba(6,6,6,0.9)'], [1, 'rgba(6,6,6,0)']]);
    // 주기관지
    ctx.save();
    ctx.lineCap = 'round';
    ctx.strokeStyle = 'rgba(8,8,8,0.55)';
    ctx.lineWidth = 24;
    ctx.beginPath(); ctx.moveTo(600, 640); ctx.lineTo(520, 730); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(600, 640); ctx.lineTo(680, 735); ctx.stroke();
    ctx.restore();
  }

  function drawSpine(ctx) {
    softEllipse(ctx, 600, 780, 78, 640, 0, [[0, 'rgba(225,225,225,0.3)'], [1, 'rgba(225,225,225,0)']]);
    for (let i = 0; i < 24; i++) {
      const y = 190 + i * 50;
      const w = 54 + i * 0.9;
      const g = ctx.createLinearGradient(600 - w / 2, 0, 600 + w / 2, 0);
      g.addColorStop(0, 'rgba(225,225,225,0.18)');
      g.addColorStop(0.5, 'rgba(250,250,250,0.42)');
      g.addColorStop(1, 'rgba(225,225,225,0.18)');
      ctx.fillStyle = g;
      ctx.fillRect(600 - w / 2, y, w, 38);
      // 극돌기
      ctx.fillStyle = 'rgba(255,255,255,0.22)';
      ctx.fillRect(596, y + 4, 8, 28);
    }
  }

  function drawRibs(ctx) {
    ctx.save();
    ctx.lineCap = 'round';
    for (const side of [-1, 1]) {
      for (let i = 0; i < 10; i++) {
        const y0 = 330 + i * 78;
        const outer = 430 + 70 * Math.sin((Math.PI * (i + 1)) / 11);
        const y1 = y0 + 170 + i * 6;
        const x = (k) => 600 + side * k;

        // 후방 늑골 (척추에서 바깥쪽으로 상승 후 하강)
        const posterior = () => {
          ctx.beginPath();
          ctx.moveTo(x(45), y0 - 10);
          ctx.bezierCurveTo(x(outer * 0.45), y0 - 120, x(outer * 0.9), y0 - 70, x(outer), y1);
        };
        ctx.strokeStyle = 'rgba(235,235,235,0.22)'; ctx.lineWidth = 24; posterior(); ctx.stroke();
        ctx.strokeStyle = 'rgba(255,255,255,0.22)'; ctx.lineWidth = 9; posterior(); ctx.stroke();

        // 전방 늑골 (바깥쪽에서 흉골 방향으로 하강, 더 흐림)
        const anterior = () => {
          ctx.beginPath();
          ctx.moveTo(x(outer), y1);
          ctx.bezierCurveTo(x(outer * 0.9), y1 + 90, x(outer * 0.55), y1 + 150, x(outer * 0.2), y1 + 175 + i * 6);
        };
        ctx.strokeStyle = 'rgba(235,235,235,0.12)'; ctx.lineWidth = 18; anterior(); ctx.stroke();
      }

      // 쇄골
      const clavicle = () => {
        ctx.beginPath();
        ctx.moveTo(x0(side, 60), 315);
        ctx.quadraticCurveTo(x0(side, 260), 245, x0(side, 480), 300);
      };
      ctx.strokeStyle = 'rgba(245,245,245,0.42)'; ctx.lineWidth = 28; clavicle(); ctx.stroke();
      // 견갑골
      softEllipse(ctx, 600 + side * 490, 500, 80, 210, side * 0.2, [[0, 'rgba(235,235,235,0.22)'], [1, 'rgba(235,235,235,0)']]);
    }
    ctx.restore();
  }
  const x0 = (side, k) => 600 + side * k;

  function drawDiaphragm(ctx) {
    const g = ctx.createLinearGradient(0, 1130, 0, BASE_H);
    g.addColorStop(0, 'rgba(160,160,160,0)');
    g.addColorStop(0.35, 'rgba(165,165,165,0.55)');
    g.addColorStop(1, 'rgba(150,150,150,0.7)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 1130, BASE_W, BASE_H - 1130);
    // 횡격막 돔 (우측이 약간 높음)
    softEllipse(ctx, 390, 1215, 280, 80, 0, [[0, 'rgba(200,200,200,0.55)'], [1, 'rgba(200,200,200,0)']]);
    softEllipse(ctx, 830, 1245, 250, 75, 0, [[0, 'rgba(195,195,195,0.5)'], [1, 'rgba(195,195,195,0)']]);
    // 간 음영, 위 공기 방울
    softEllipse(ctx, 380, 1370, 400, 220, 0, [[0, 'rgba(205,205,205,0.5)'], [1, 'rgba(205,205,205,0)']]);
    softEllipse(ctx, 860, 1300, 85, 60, 0.2, [[0, 'rgba(10,10,10,0.7)'], [1, 'rgba(10,10,10,0)']]);
  }

  /** 시연용 미세 음영 병변 (우폐 상야 결절, 좌폐 하야 경미한 혼탁) */
  function drawDemoFindings(ctx) {
    softEllipse(ctx, 300, 620, 42, 42, 0, [[0, 'rgba(235,235,235,0.55)'], [0.6, 'rgba(225,225,225,0.35)'], [1, 'rgba(225,225,225,0)']]);
    softEllipse(ctx, 890, 1060, 100, 72, 0.3, [[0, 'rgba(210,210,210,0.35)'], [1, 'rgba(210,210,210,0)']]);
  }

  /** 픽셀 단위 후처리: 그레이스케일 통일, 필름 그레인, 비네팅 */
  function applyFilmLook(ctx, width, height) {
    const rand = mulberry32(20261202);
    const img = ctx.getImageData(0, 0, width, height);
    const d = img.data;
    const cx = width / 2;
    const cy = height / 2;
    const maxDist = Math.hypot(cx, cy);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const i = (y * width + x) * 4;
        const dist = Math.hypot(x - cx, y - cy) / maxDist;
        const vignette = 1 - 0.28 * dist * dist;
        const grain = (rand() + rand() + rand() - 1.5) * 16; // 가우시안 유사 분포
        const gray = (d[i] * 0.299 + d[i + 1] * 0.587 + d[i + 2] * 0.114) * vignette + grain;
        const v = gray < 0 ? 0 : gray > 255 ? 255 : gray;
        d[i] = d[i + 1] = d[i + 2] = v;
        d[i + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);
  }

  function createSampleXray(width = BASE_W, height = BASE_H) {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });

    ctx.save();
    ctx.scale(width / BASE_W, height / BASE_H);
    ctx.fillStyle = '#050505';
    ctx.fillRect(0, 0, BASE_W, BASE_H);
    drawBody(ctx);
    drawLungs(ctx);
    drawMediastinum(ctx);
    drawSpine(ctx);
    drawRibs(ctx);
    drawDiaphragm(ctx);
    drawDemoFindings(ctx);
    ctx.restore();

    applyFilmLook(ctx, width, height);

    // 방향 표식 "L" (환자의 좌측). 후처리 이후에 그려 선명하게 유지한다.
    ctx.save();
    ctx.scale(width / BASE_W, height / BASE_H);
    ctx.fillStyle = '#F2F2F2';
    ctx.font = '700 64px Arial, sans-serif';
    ctx.textBaseline = 'top';
    ctx.fillText('L', 1090, 40);
    ctx.restore();

    return canvas;
  }

  window.SampleXray = {
    create: createSampleXray,
    TITLE: '가상 흉부 X-ray (샘플)',
    DESCRIPTION: '프로그래밍으로 생성한 가상 후전방 흉부 X-ray. 갈비뼈, 쇄골, 척추, 심장 실루엣, 양쪽 폐야와 횡격막이 표현되어 있으며 우폐 상부에 작은 결절 모양 음영이 있음.',
  };
})();
