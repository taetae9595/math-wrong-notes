/* ─────────────────────────────────────────────────────────────
   수학 오답노트 — app.js
   사진과 정답은 이 브라우저(IndexedDB)에만 저장한다. 서버·로그인 없음.
   이미지 보정은 전부 Canvas로 처리하므로 API 키가 필요 없다.
   ───────────────────────────────────────────────────────────── */
'use strict';

const DB_NAME = 'math-wrong-notes';
const DB_VERSION = 1;
const STORE = 'problems';

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

const pad2 = (n) => String(n).padStart(2, '0');
const todayYmd = () => {
  const d = new Date();
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
};
const dotDate = (s) => (s ? String(s).replace(/-/g, '.') : '');
const uid = () => 'p' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => (
  { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
));

/* ───────── 저장소 (IndexedDB) ───────── */
let dbPromise = null;
function openDB() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) {
        const store = db.createObjectStore(STORE, { keyPath: 'id' });
        store.createIndex('createdAt', 'createdAt', { unique: false });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}
function dbAll() {
  return openDB().then((db) => new Promise((resolve, reject) => {
    const req = db.transaction(STORE, 'readonly').objectStore(STORE).getAll();
    req.onsuccess = () => resolve(req.result || []);
    req.onerror = () => reject(req.error);
  }));
}
function dbPut(item) {
  return openDB().then((db) => new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, 'readwrite');
    tx.objectStore(STORE).put(item);
    tx.oncomplete = () => resolve(item);
    tx.onerror = () => reject(tx.error);
  }));
}
function dbDelete(id) {
  return openDB().then((db) => new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, 'readwrite');
    tx.objectStore(STORE).delete(id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  }));
}

/* ───────── 상태 ───────── */
const state = {
  items: [],
  sel: new Set(),
  detailId: null
};

const ed = {
  mode: 'new',
  itemId: null,
  createdAt: null,
  srcCanvas: null,
  crop: { x: 0, y: 0, w: 1, h: 1 },
  cropDirty: true,
  cropped: null,
  work: null,
  workCtx: null,
  base: null,
  strokes: [],
  curStroke: null,
  eraseMode: false,
  tab: 'crop',
  queue: [],
  queueTotal: 0,
  qIndex: 0,
  solutionImage: null,
  filterTimer: null
};

/* ───────── 작은 도우미 ───────── */
let toastTimer = null;
function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, 2200);
}
function showModal(sel) {
  $$('.modal').forEach((m) => { if ('#' + m.id !== sel) m.hidden = true; });
  $(sel).hidden = false;
  document.body.style.overflow = 'hidden';
}
function hideModal(sel) {
  $(sel).hidden = true;
  if (!$('.modal:not([hidden])')) document.body.style.overflow = '';
}
function closeAllModals() {
  $$('.modal').forEach((m) => { m.hidden = true; });
  document.body.style.overflow = '';
}
function loadImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('이미지를 읽을 수 없어요'));
    img.src = src;
  });
}
function capCanvas(source, maxSide) {
  const w = source.width || source.naturalWidth;
  const h = source.height || source.naturalHeight;
  const scale = Math.min(1, maxSide / Math.max(w, h));
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(w * scale));
  c.height = Math.max(1, Math.round(h * scale));
  const ctx = c.getContext('2d');
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(source, 0, 0, c.width, c.height);
  return c;
}

/* ═══════════════════════════════════════════════════════════
   보관함 렌더링
   ═══════════════════════════════════════════════════════════ */
function visibleItems() {
  const q = $('#searchInput').value.trim().toLowerCase();
  const unit = $('#unitFilter').value;
  const onlyTodo = $('#reviewFilter').checked;
  return state.items.filter((it) => {
    if (unit && (it.unit || '') !== unit) return false;
    if (onlyTodo && it.reviewDone) return false;
    if (q) {
      const hay = [it.unit, it.answer, it.solution, it.wrongDate].join(' ').toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

function renderFilters() {
  const sel = $('#unitFilter');
  const cur = sel.value;
  const units = Array.from(new Set(state.items.map((i) => (i.unit || '').trim()).filter(Boolean)))
    .sort((a, b) => a.localeCompare(b, 'ko'));
  sel.innerHTML = '<option value="">전체 단원</option>' +
    units.map((u) => `<option value="${esc(u)}">${esc(u)}</option>`).join('');
  if (units.includes(cur)) sel.value = cur;
}

function cardHTML(it) {
  const diff = it.difficulty || '보통';
  const review = it.reviewDone
    ? '<span class="chip done">복습 완료</span>'
    : '<span class="chip plain">복습 전</span>';
  const hasAns = it.answer ? '<span class="dot">·</span><span>정답 있음</span>' : '<span class="dot">·</span><span>정답 없음</span>';
  return `
    <li class="card ${state.sel.has(it.id) ? 'sel' : ''}" data-id="${it.id}">
      <label class="card-pick" aria-label="인쇄할 문제로 선택">
        <input type="checkbox" ${state.sel.has(it.id) ? 'checked' : ''}>
      </label>
      <button class="card-main" data-open="${it.id}">
        <span class="thumb"><img src="${it.image}" alt="" loading="lazy"></span>
        <span class="card-info">
          <span class="chips">
            ${it.unit ? `<span class="chip">${esc(it.unit)}</span>` : '<span class="chip plain">단원 미입력</span>'}
            <span class="chip diff-${esc(diff)}">${esc(diff)}</span>
            ${review}
          </span>
          <span class="card-meta">${esc(dotDate(it.wrongDate))} ${hasAns}</span>
          ${it.solution ? `<span class="card-note">${esc(it.solution.split('\n')[0])}</span>` : ''}
        </span>
      </button>
    </li>`;
}

function renderList() {
  const vis = visibleItems();
  $('#cards').innerHTML = vis.map(cardHTML).join('');
  const hasAny = state.items.length > 0;
  document.body.classList.toggle('is-empty', !hasAny);
  $('#emptyState').hidden = hasAny;
  $('#listBar').hidden = !hasAny;
  if (!hasAny) {
    $('#selCount').textContent = '0개 선택';
    $('#btnPrintOpen').disabled = true;
    $('#selectAll').checked = false;
    $('#selectAll').indeterminate = false;
    return;
  }
  const selCount = vis.filter((i) => state.sel.has(i.id)).length;
  $('#selCount').textContent = `${selCount}개 선택`;
  $('#btnPrintOpen').disabled = selCount === 0;
  $('#selectAll').checked = vis.length > 0 && selCount === vis.length;
  $('#selectAll').indeterminate = selCount > 0 && selCount < vis.length;
}

function renderAll() {
  renderFilters();
  renderList();
}

function toggleSel(id, on) {
  if (on) state.sel.add(id); else state.sel.delete(id);
  const card = $(`.card[data-id="${id}"]`);
  if (card) card.classList.toggle('sel', on);
  const vis = visibleItems();
  const selCount = vis.filter((i) => state.sel.has(i.id)).length;
  $('#selCount').textContent = `${selCount}개 선택`;
  $('#btnPrintOpen').disabled = selCount === 0;
  $('#selectAll').checked = vis.length > 0 && selCount === vis.length;
  $('#selectAll').indeterminate = selCount > 0 && selCount < vis.length;
}

/* ═══════════════════════════════════════════════════════════
   이미지 보정 (Canvas)
   ═══════════════════════════════════════════════════════════ */
function filterImageData(src, opts) {
  const w = src.width;
  const h = src.height;
  const out = new ImageData(new Uint8ClampedArray(src.data), w, h);
  const d = out.data;

  // 종이 흰색 기준(상위 18% 밝기)을 찾아 종이 빛을 살짝 밝힌다.
  const hist = new Uint32Array(256);
  for (let i = 0; i < d.length; i += 4) {
    const g = (d[i] * 299 + d[i + 1] * 587 + d[i + 2] * 114) / 1000 | 0;
    hist[g > 255 ? 255 : g]++;
  }
  const total = w * h;
  let acc = 0;
  let p85 = 255;
  for (let v = 255; v >= 0; v--) {
    acc += hist[v];
    if (acc >= total * 0.18) { p85 = v; break; }
  }
  const white = Math.max(p85, 190);
  const gain = Math.min(1.45, 255 / white);

  const useRed = !!opts.red;
  const s = clamp(Number(opts.pencil) || 0, 0, 100);
  // 강도가 셀수록 기준 밝기를 낮춰 회색 연필선까지 지운다 (s=60 → 125)
  const T = 155 - 0.5 * s;
  const LO = T - 24;
  const span = 24;

  for (let i = 0; i < d.length; i += 4) {
    let r = d[i], g = d[i + 1], b = d[i + 2];

    if (useRed) {
      const mx = g > b ? g : b;
      const redness = r - mx;
      if (r > 75 && redness > 26) {          // 빨간펜·분홍펜 → 종이색
        d[i] = d[i + 1] = d[i + 2] = 255;
        d[i + 3] = 255;
        continue;
      }
      if (redness > 8) {                      // 경계의 옅은 붉은 기운도 살짝 날린다
        const a = Math.min(1, (redness - 8) / 20) * 0.92;
        r += (255 - r) * a; g += (255 - g) * a; b += (255 - b) * a;
      }
    }

    if (gain > 1) {
      r *= gain; g *= gain; b *= gain;
      if (r > 255) r = 255;
      if (g > 255) g = 255;
      if (b > 255) b = 255;
    }

    const lum = (r * 299 + g * 587 + b * 114) / 1000;
    let v;
    if (s <= 0) v = lum;
    else if (lum >= T) v = 255;
    else if (lum <= LO) v = 0;
    else v = 255 * (lum - LO) / span;

    d[i] = d[i + 1] = d[i + 2] = v;
    d[i + 3] = 255;
  }
  return out;
}

function makeFilteredCanvas(srcCanvas, opts) {
  const ctx = srcCanvas.getContext('2d');
  const data = ctx.getImageData(0, 0, srcCanvas.width, srcCanvas.height);
  const out = filterImageData(data, opts);
  const c = document.createElement('canvas');
  c.width = srcCanvas.width;
  c.height = srcCanvas.height;
  c.getContext('2d').putImageData(out, 0, 0);
  return c;
}

/* ═══════════════════════════════════════════════════════════
   문제 추가 · 편집기
   ═══════════════════════════════════════════════════════════ */
function resetMeta() {
  $('#fUnit').value = '';
  $('#fDiff').value = '보통';
  $('#fDate').value = todayYmd();
  $('#fAnswer').value = '';
  $('#fSolution').value = '';
  $('#fReview').checked = false;
  ed.solutionImage = null;
  updateSolPreview();
}
function updateSolPreview() {
  const img = $('#solPreview');
  if (ed.solutionImage) {
    img.src = ed.solutionImage;
    img.hidden = false;
    $('#btnSolClear').hidden = false;
    $('#btnSolPick').textContent = '다른 사진';
  } else {
    img.hidden = true;
    img.removeAttribute('src');
    $('#btnSolClear').hidden = true;
    $('#btnSolPick').textContent = '사진 첨부';
  }
}

function setSource(img) {
  ed.srcCanvas = capCanvas(img, 2200);
  ed.crop = { x: 0, y: 0, w: 1, h: 1 };
  ed.cropDirty = true;
  ed.cropped = null;
  ed.work = null;
  ed.base = null;
  ed.strokes = [];
  ed.eraseMode = false;
  $('#optRed').checked = true;
  $('#optPencil').value = 60;
  $('#optPencilOut').textContent = '60';
  $('#btnErase').setAttribute('aria-pressed', 'false');
  $('#btnEraseUndo').disabled = true;
  $('#eraseRow').hidden = true;
  setTab('crop');
  drawCropStage();
  updateEditorChrome();
}

async function openEditorForBlobs(blobs) {
  if (!blobs.length) return;
  ed.mode = 'new';
  ed.itemId = null;
  ed.createdAt = null;
  ed.queue = blobs.slice(1);
  ed.queueTotal = blobs.length;
  ed.qIndex = 1;
  resetMeta();
  try {
    const img = await loadImage(URL.createObjectURL(blobs[0]));
    setSource(img);
    showModal('#editorModal');
    resetEditorScroll();
  } catch (e) {
    toast('사진을 열 수 없어요');
  }
}

async function openEditorForItem(id) {
  const it = state.items.find((i) => i.id === id);
  if (!it) return;
  ed.mode = 'edit';
  ed.itemId = it.id;
  ed.createdAt = it.createdAt;
  ed.queue = [];
  ed.queueTotal = 0;
  ed.qIndex = 1;
  $('#fUnit').value = it.unit || '';
  $('#fDiff').value = it.difficulty || '보통';
  $('#fDate').value = it.wrongDate || todayYmd();
  $('#fAnswer').value = it.answer || '';
  $('#fSolution').value = it.solution || '';
  $('#fReview').checked = !!it.reviewDone;
  ed.solutionImage = it.solutionImage || null;
  updateSolPreview();
  try {
    const img = await loadImage(it.originalImage || it.original || it.image);
    setSource(img);
    showModal('#editorModal');
    resetEditorScroll();
  } catch (e) {
    toast('사진을 열 수 없어요');
  }
}

function resetEditorScroll() {
  const body = $('#editorModal .modal-body');
  if (body) body.scrollTop = 0;
}

function updateEditorChrome() {
  $('#edTitle').textContent = ed.mode === 'edit' ? '문제 수정' : '문제 정리';
  const badge = $('#edQueue');
  if (ed.queueTotal > 1) {
    badge.hidden = false;
    badge.textContent = `${ed.qIndex} / ${ed.queueTotal}`;
  } else {
    badge.hidden = true;
  }
  $('#edStatus').textContent = ed.queue.length ? `저장하면 다음 사진 ${ed.queue.length}장` : '';
}

/* ── 자르기 ── */
function drawCropStage() {
  const c = $('#cropCanvas');
  c.width = ed.srcCanvas.width;
  c.height = ed.srcCanvas.height;
  c.getContext('2d').drawImage(ed.srcCanvas, 0, 0);
  updateCropBox();
}
function updateCropBox() {
  const box = $('#cropBox');
  const { x, y, w, h } = ed.crop;
  box.style.left = `${x * 100}%`;
  box.style.top = `${y * 100}%`;
  box.style.width = `${w * 100}%`;
  box.style.height = `${h * 100}%`;
}
function startCropDrag(e, mode) {
  e.preventDefault();
  const stage = $('#stageInner');
  const r = stage.getBoundingClientRect();
  const start = { ...ed.crop };
  const sx = e.clientX;
  const sy = e.clientY;
  const MIN = 0.06;
  stage.setPointerCapture?.(e.pointerId);
  const move = (ev) => {
    const dx = (ev.clientX - sx) / r.width;
    const dy = (ev.clientY - sy) / r.height;
    let { x, y, w, h } = start;
    if (mode === 'move') {
      x = clamp(x + dx, 0, 1 - w);
      y = clamp(y + dy, 0, 1 - h);
    } else {
      if (mode.includes('l')) { const nx = clamp(x + dx, 0, x + w - MIN); w += x - nx; x = nx; }
      if (mode.includes('r')) { w = clamp(w + dx, MIN, 1 - x); }
      if (mode.includes('t')) { const ny = clamp(y + dy, 0, y + h - MIN); h += y - ny; y = ny; }
      if (mode.includes('b')) { h = clamp(h + dy, MIN, 1 - y); }
    }
    ed.crop = { x, y, w, h };
    ed.cropDirty = true;
    updateCropBox();
  };
  const up = () => {
    document.removeEventListener('pointermove', move);
    document.removeEventListener('pointerup', up);
    document.removeEventListener('pointercancel', up);
  };
  document.addEventListener('pointermove', move);
  document.addEventListener('pointerup', up);
  document.addEventListener('pointercancel', up);
}

function cropToCanvas() {
  const { x, y, w, h } = ed.crop;
  const sw = ed.srcCanvas.width;
  const sh = ed.srcCanvas.height;
  const cw = Math.max(8, Math.round(w * sw));
  const ch = Math.max(8, Math.round(h * sh));
  const cx = clamp(Math.round(x * sw), 0, sw - cw);
  const cy = clamp(Math.round(y * sh), 0, sh - ch);
  const c = document.createElement('canvas');
  c.width = cw;
  c.height = ch;
  const ctx = c.getContext('2d');
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(ed.srcCanvas, cx, cy, cw, ch, 0, 0, cw, ch);
  return capCanvas(c, 1500);
}

/* ── 필터 탭 ── */
function setTab(name) {
  ed.tab = name;
  $$('#edTabs button').forEach((b) => b.classList.toggle('on', b.dataset.tab === name));
  $('#panelCrop').hidden = name !== 'crop';
  $('#panelFilter').hidden = name !== 'filter';
  $('#cropCanvas').hidden = name !== 'crop';
  $('#cropBox').hidden = name !== 'crop';
  $('#editCanvas').hidden = name !== 'filter';
  $('#stageHint').hidden = name !== 'crop';
  if (name === 'filter') {
    if (!ed.cropped || ed.cropDirty) {
      ed.cropped = cropToCanvas();
      ed.cropDirty = false;
      ed.strokes = [];
      ed.base = null;
      ed.work = null;
    }
    runFilter();
  }
}

function runFilter() {
  if (!ed.cropped) return;
  const w = ed.cropped.width;
  const h = ed.cropped.height;
  const srcData = ed.cropped.getContext('2d').getImageData(0, 0, w, h);
  const out = filterImageData(srcData, {
    red: $('#optRed').checked,
    pencil: Number($('#optPencil').value)
  });
  if (!ed.work) {
    ed.work = document.createElement('canvas');
    ed.workCtx = ed.work.getContext('2d');
  }
  ed.work.width = w;
  ed.work.height = h;
  ed.base = out;
  ed.workCtx.putImageData(out, 0, 0);
  ed.strokes.forEach((s) => drawStrokeStatic(s));
  drawEditCanvas();
}

function drawEditCanvas() {
  const c = $('#editCanvas');
  if (!ed.work) return;
  if (c.width !== ed.work.width || c.height !== ed.work.height) {
    c.width = ed.work.width;
    c.height = ed.work.height;
  }
  const ctx = c.getContext('2d');
  ctx.clearRect(0, 0, c.width, c.height);
  ctx.drawImage(ed.work, 0, 0);
}

function drawStrokeStatic(s) {
  const ctx = ed.workCtx;
  ctx.save();
  ctx.strokeStyle = '#fff';
  ctx.fillStyle = '#fff';
  ctx.lineWidth = s.r;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  if (s.pts.length === 1) {
    ctx.beginPath();
    ctx.arc(s.pts[0].x, s.pts[0].y, s.r / 2, 0, Math.PI * 2);
    ctx.fill();
  } else {
    ctx.beginPath();
    ctx.moveTo(s.pts[0].x, s.pts[0].y);
    for (let i = 1; i < s.pts.length; i++) ctx.lineTo(s.pts[i].x, s.pts[i].y);
    ctx.stroke();
  }
  ctx.restore();
}

function canvasPoint(canvas, ev) {
  const r = canvas.getBoundingClientRect();
  return {
    x: (ev.clientX - r.left) / r.width * canvas.width,
    y: (ev.clientY - r.top) / r.height * canvas.height
  };
}

function bindErase() {
  const c = $('#editCanvas');
  c.style.touchAction = 'none';

  c.addEventListener('pointerdown', (e) => {
    if (!ed.eraseMode || !ed.work) return;
    e.preventDefault();
    c.setPointerCapture(e.pointerId);
    const rect = c.getBoundingClientRect();
    const scale = ed.work.width / rect.width;
    const p = canvasPoint(c, e);
    ed.curStroke = { r: Number($('#eraseSize').value) * scale, pts: [p] };
    drawStrokeStatic(ed.curStroke);
    drawEditCanvas();
  });
  c.addEventListener('pointermove', (e) => {
    if (!ed.curStroke) return;
    e.preventDefault();
    const p = canvasPoint(c, e);
    const pts = ed.curStroke.pts;
    const last = pts[pts.length - 1];
    if (Math.hypot(p.x - last.x, p.y - last.y) < 1.5) return;
    pts.push(p);
    const ctx = ed.workCtx;
    ctx.save();
    ctx.strokeStyle = '#fff';
    ctx.lineWidth = ed.curStroke.r;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(last.x, last.y);
    ctx.lineTo(p.x, p.y);
    ctx.stroke();
    ctx.restore();
    drawEditCanvas();
  });
  const end = () => {
    if (ed.curStroke) {
      ed.strokes.push(ed.curStroke);
      ed.curStroke = null;
      $('#btnEraseUndo').disabled = ed.strokes.length === 0;
    }
  };
  c.addEventListener('pointerup', end);
  c.addEventListener('pointercancel', end);
  c.addEventListener('pointerleave', end);
}

function showCompare(on) {
  if (ed.tab !== 'filter' || !ed.cropped) return;
  const c = $('#editCanvas');
  const ctx = c.getContext('2d');
  if (on) {
    ctx.clearRect(0, 0, c.width, c.height);
    ctx.drawImage(ed.cropped, 0, 0);
  } else {
    drawEditCanvas();
  }
}

function hasEdits() {
  return !!($('#fAnswer').value.trim() || $('#fSolution').value.trim() ||
    $('#fUnit').value.trim() || ed.solutionImage);
}

async function saveEditor() {
  if (!ed.srcCanvas || ed.saving) return;
  ed.saving = true;
  $('#btnSave').disabled = true;
  try {
    await saveEditorInner();
  } finally {
    ed.saving = false;
    $('#btnSave').disabled = false;
  }
}

async function saveEditorInner() {
  if (!ed.srcCanvas) return;
  if (!ed.cropped || ed.cropDirty) {
    ed.cropped = cropToCanvas();
    ed.cropDirty = false;
    ed.strokes = [];
    ed.base = null;
    ed.work = null;
  }
  if (!ed.work) runFilter();

  // 정답지에 다시 실을 '촬영 원본' — 자르기만 하고 연필·빨간펜은 지우지 않은 사진.
  // 인쇄에서 글씨가 읽힐 만큼만 남기고(긴 쪽 1500px) JPEG 품질을 낮춰 용량을 아낀다.
  const originalImage = ed.cropped.toDataURL('image/jpeg', 0.82);

  const item = {
    id: ed.itemId || uid(),
    createdAt: ed.mode === 'edit' && ed.createdAt ? ed.createdAt : Date.now(),
    updatedAt: Date.now(),
    wrongDate: $('#fDate').value || todayYmd(),
    unit: $('#fUnit').value.trim(),
    difficulty: $('#fDiff').value,
    reviewDone: $('#fReview').checked,
    answer: $('#fAnswer').value.trim(),
    solution: $('#fSolution').value.trim(),
    solutionImage: ed.solutionImage,
    image: ed.work.toDataURL('image/jpeg', 0.9),
    originalImage,
    width: ed.work.width,
    height: ed.work.height
  };

  try {
    await dbPut(item);
  } catch (e) {
    toast('저장 공간이 부족해요. 백업 후 오래된 문제를 지워 주세요.');
    return;
  }
  const idx = state.items.findIndex((i) => i.id === item.id);
  if (idx >= 0) state.items[idx] = item;
  else state.items.unshift(item);
  state.items.sort((a, b) => b.createdAt - a.createdAt);

  if (ed.mode === 'new' && ed.queue.length) {
    const next = ed.queue.shift();
    ed.qIndex++;
    resetMeta();
    try {
      const img = await loadImage(URL.createObjectURL(next));
      setSource(img);
      renderAll();
      toast('저장했어요 · 다음 사진');
      return;
    } catch (e) { /* 다음 사진을 못 열면 그냥 닫는다 */ }
  }
  hideModal('#editorModal');
  renderAll();
  toast('저장했어요');
}

/* ═══════════════════════════════════════════════════════════
   상세 보기
   ═══════════════════════════════════════════════════════════ */
function openDetail(id) {
  const it = state.items.find((i) => i.id === id);
  if (!it) return;
  state.detailId = id;
  const body = $('#detailBody');
  body.innerHTML = `
    <img class="detail-img" src="${it.image}" alt="문제 이미지">
    <div class="detail-meta">
      ${it.unit ? `<span class="chip">${esc(it.unit)}</span>` : '<span class="chip plain">단원 미입력</span>'}
      <span class="chip diff-${esc(it.difficulty || '보통')}">${esc(it.difficulty || '보통')}</span>
      ${it.reviewDone ? '<span class="chip done">복습 완료</span>' : '<span class="chip plain">복습 전</span>'}
      <span class="chip plain">${esc(dotDate(it.wrongDate))}</span>
    </div>
    <div class="detail-block ${it.answer ? '' : 'empty-text'}">
      <h3>정답</h3><p>${it.answer ? esc(it.answer) : '아직 정답을 입력하지 않았어요'}</p>
    </div>
    <div class="detail-block ${it.solution ? '' : 'empty-text'}">
      <h3>풀이</h3><p>${it.solution ? esc(it.solution) : '아직 풀이를 입력하지 않았어요'}</p>
    </div>
    ${it.solutionImage ? `<div class="detail-block"><h3>해설지 사진</h3><img class="detail-sol-img" src="${it.solutionImage}" alt="해설지"></div>` : ''}
  `;
  $('#btnToggleReview').textContent = it.reviewDone ? '복습 전으로 되돌리기' : '복습 완료로 표시';
  showModal('#detailModal');
}

async function deleteCurrent() {
  const it = state.items.find((i) => i.id === state.detailId);
  if (!it) return;
  if (!window.confirm('이 문제를 지울까요? 되돌릴 수 없어요.')) return;
  await dbDelete(it.id);
  state.items = state.items.filter((i) => i.id !== it.id);
  state.sel.delete(it.id);
  hideModal('#detailModal');
  renderAll();
  toast('지웠어요');
}

/* ═══════════════════════════════════════════════════════════
   A4 학습지 만들기 · 인쇄
   ═══════════════════════════════════════════════════════════ */
const printState = {
  items: [],
  opts: { perPage: 4, space: 'blank', answers: true, showDate: true, original: true }
};

function openPrintModal() {
  const vis = visibleItems();
  printState.items = vis.filter((i) => state.sel.has(i.id));
  if (!printState.items.length) { toast('인쇄할 문제를 먼저 선택해 주세요'); return; }
  $('#optDate').value = todayYmd();
  $('#printCount').textContent = `${printState.items.length}문제`;
  syncAnswerOptions();
  showModal('#printModal');
  requestAnimationFrame(() => rebuildPrint());
}

// 정답·풀이를 끄면 그 아래 '원본 함께 넣기'도 같이 잠근다.
function syncAnswerOptions() {
  const on = $('#optAnswers').checked;
  const orig = $('#optOriginal');
  orig.disabled = !on;
  orig.closest('.chk')?.classList.toggle('is-off', !on);
}

function sheetHeadHTML(title, dateText) {
  return `<header class="sheet-head">
    <div class="sheet-title">${esc(title || '수학 오답노트 복습지')}</div>
    <div class="sheet-side">${esc(dateText)}</div>
  </header>`;
}

let printBuildSeq = 0;
async function rebuildPrint() {
  const seq = ++printBuildSeq;
  const root = $('#printRoot');
  root.innerHTML = '';

  const title = $('#optTitle').value.trim() || '수학 오답노트 복습지';
  const per = Number($('#optPerPage').value) || 4;
  const space = $('#optSpace .on')?.dataset.space || 'blank';
  const showDate = $('#optShowDate').checked;
  const includeAnswers = $('#optAnswers').checked;
  const includeOriginal = includeAnswers && $('#optOriginal').checked;
  const dateText = showDate ? dotDate($('#optDate').value || todayYmd()) : '';
  const items = printState.items;

  const chunks = [];
  for (let i = 0; i < items.length; i += per) chunks.push(items.slice(i, i + per));

  let n = 0;
  chunks.forEach((group) => {
    const sheet = document.createElement('section');
    sheet.className = 'sheet';
    sheet.innerHTML = `${sheetHeadHTML(title, dateText)}
      <div class="sheet-grid ${per === 4 ? 'g4' : 'g2'}"></div>
      <footer class="sheet-foot"><span>이름 ______________________</span><span class="pg"></span></footer>`;
    const grid = sheet.querySelector('.sheet-grid');
    group.forEach((it) => {
      n++;
      const cell = document.createElement('div');
      cell.className = 'pcell';
      cell.innerHTML = `
        <div class="pcell-head">
          <span class="pno">${n}.</span>
          <span class="punit">${esc(it.unit || '')}</span>
        </div>
        <div class="pcell-img"><img src="${it.image}" alt=""></div>
        <div class="pcell-space ${space === 'grid' ? 'grid' : ''}"></div>`;
      grid.appendChild(cell);
    });
    root.appendChild(sheet);
  });

  let origCount = 0;
  if (includeAnswers) {
    const newAnswerSheet = () => {
      const sheet = document.createElement('section');
      sheet.className = 'sheet sheet-answers';
      sheet.innerHTML = `<header class="sheet-head">
          <div class="sheet-title">정답 및 풀이</div>
          <div class="sheet-side">${esc(dateText)}</div>
        </header>
        <div class="ans-body"></div>
        <footer class="sheet-foot"><span>${esc(title)}</span><span class="pg"></span></footer>`;
      root.appendChild(sheet);
      return sheet.querySelector('.ans-body');
    };
    let body = newAnswerSheet();

    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      const answer = it.answer
        ? `<div class="acard-answer"><b>정답</b>${esc(it.answer)}</div>`
        : '<div class="acard-answer none">정답이 아직 입력되지 않았어요.</div>';
      const sol = it.solution
        ? `<div class="acard-sol">${esc(it.solution)}</div>` : '';
      const solImg = it.solutionImage
        ? `<img class="acard-img" src="${it.solutionImage}" alt="">` : '';
      // 촬영 원본(연필 계산·빨간 채점 그대로). 예전에 저장한 문제는 original로 대신한다.
      const orig = includeOriginal ? (it.originalImage || it.original || '') : '';
      const origHTML = orig
        ? `<figure class="acard-orig">
            <img src="${orig}" alt="">
            <figcaption>촬영 원본 (내 풀이)</figcaption>
          </figure>` : '';
      if (orig) origCount++;

      const card = document.createElement('div');
      card.className = 'acard';
      card.innerHTML = `
        <div class="acard-head">
          <span class="acard-no">${i + 1}</span>
          <span class="acard-unit">${esc(it.unit || '')}</span>
        </div>
        <div class="acard-body">
          <div class="acard-text">${answer}${sol}${solImg}</div>
          ${origHTML}
        </div>`;
      body.appendChild(card);
      // 사진 높이가 정해진 뒤에야 한 장에 들어가는지 잴 수 있다.
      await imagesReady(card);
      if (seq !== printBuildSeq) return;
      if (body.scrollHeight > body.clientHeight + 1 && body.children.length > 1) {
        body.removeChild(card);
        body = newAnswerSheet();
        body.appendChild(card);
      }
    }
  }

  // 페이지 번호
  const sheets = Array.from(root.children);
  sheets.forEach((s, i) => {
    const pg = s.querySelector('.pg');
    if (pg) pg.textContent = `${i + 1} / ${sheets.length}`;
  });

  // 이미지 로딩 대기
  await Promise.all(Array.from(root.querySelectorAll('img')).map((img) => (
    img.complete ? Promise.resolve() : new Promise((res) => {
      img.onload = res;
      img.onerror = res;
    })
  )));
  if (seq !== printBuildSeq) return;

  renderPrintPreview(sheets);
  $('#printStatus').textContent =
    `문제 ${items.length}개 · ${sheets.length}장 (학습지 ${chunks.length}장${includeAnswers ? ` + 정답 ${sheets.length - chunks.length}장` : ''})` +
    (origCount ? ` · 촬영 원본 ${origCount}장` : '');
}

// 이미지가 실제 크기로 자리 잡을 때까지 기다린다(이미지 로딩 뒤 페이지 나눔을 재기 위해).
function imagesReady(el) {
  const imgs = Array.from(el.querySelectorAll('img'));
  return Promise.all(imgs.map((img) => {
    if (img.complete && img.naturalWidth) return Promise.resolve();
    return new Promise((res) => {
      img.addEventListener('load', res, { once: true });
      img.addEventListener('error', res, { once: true });
    });
  }));
}

function renderPrintPreview(sheets) {
  const wrap = $('#printPreview');
  wrap.innerHTML = '';
  const avail = wrap.clientWidth - 32;
  const mmPerPx = 25.4 / 96;
  const pageWpx = 210 / mmPerPx;
  const k = clamp(avail / pageWpx, 0.25, 1);
  sheets.forEach((s) => {
    const page = document.createElement('div');
    page.className = 'preview-page';
    page.style.width = `${210 * k}mm`;
    page.style.height = `${297 * k}mm`;
    const clone = s.cloneNode(true);
    clone.style.transform = `scale(${k})`;
    page.appendChild(clone);
    wrap.appendChild(page);
  });
  $('#previewInfo').textContent = `미리보기 · ${sheets.length}장`;
}

/* ═══════════════════════════════════════════════════════════
   백업 · 샘플
   ═══════════════════════════════════════════════════════════ */
async function exportBackup() {
  const data = {
    app: 'math-wrong-notes',
    version: 1,
    exportedAt: new Date().toISOString(),
    items: state.items
  };
  const blob = new Blob([JSON.stringify(data)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `수학오답노트-백업-${todayYmd()}.json`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
  toast('백업 파일을 내려받았어요');
}

async function importBackup(file) {
  try {
    const text = await file.text();
    const data = JSON.parse(text);
    if (!data || !Array.isArray(data.items)) throw new Error('형식이 달라요');
    const valid = data.items.filter((i) => i && i.id && i.image);
    if (!valid.length) throw new Error('불러올 문제가 없어요');
    if (!window.confirm(`백업에서 ${valid.length}문제를 불러올까요?\n같은 문제는 덮어쓰고, 나머지는 그대로 둡니다.`)) return;
    for (const it of valid) await dbPut(it);
    state.items = await dbAll();
    state.items.sort((a, b) => b.createdAt - a.createdAt);
    renderAll();
    toast(`${valid.length}문제를 불러왔어요`);
  } catch (e) {
    toast('백업 파일을 읽지 못했어요');
  }
}

const SAMPLE_META = [
  { file: 'samples/sample-1.jpg', unit: '공통수학1 · 이차방정식', difficulty: '보통',
    answer: 'x = 2 또는 x = 3', solution: '(x-2)(x-3) = 0 이므로 x = 2 또는 x = 3' },
  { file: 'samples/sample-2.jpg', unit: '공통수학1 · 일차함수', difficulty: '쉬움',
    answer: 'y = -3', solution: 'x = 0을 대입하면 y = 2·0 - 3 = -3\n따라서 y축과 만나는 점은 (0, -3)' },
  { file: 'samples/sample-3.jpg', unit: '중1 · 평면도형', difficulty: '보통',
    answer: '80°', solution: '세 각을 2x, 3x, 4x라 하면 2x+3x+4x = 180°, x = 20°\n가장 큰 각은 4x = 80°' },
  { file: 'samples/sample-4.jpg', unit: '중1 · 경우의 수', difficulty: '쉬움',
    answer: '3개 (3, 6, 9)', solution: '1부터 10까지 3의 배수는 3, 6, 9로 모두 3개' }
];

async function addSamples() {
  let added = 0;
  for (const meta of SAMPLE_META) {
    try {
      const img = await loadImage(meta.file);
      const src = capCanvas(img, 1500);
      const filtered = makeFilteredCanvas(src, { red: true, pencil: 60 });
      const item = {
        id: uid(),
        createdAt: Date.now() - (SAMPLE_META.length - added) * 1000,
        updatedAt: Date.now(),
        wrongDate: todayYmd(),
        unit: meta.unit,
        difficulty: meta.difficulty,
        reviewDone: false,
        answer: meta.answer,
        solution: meta.solution,
        solutionImage: null,
        image: filtered.toDataURL('image/jpeg', 0.9),
        originalImage: src.toDataURL('image/jpeg', 0.82),
        width: filtered.width,
        height: filtered.height
      };
      await dbPut(item);
      state.items.unshift(item);
      added++;
    } catch (e) {
      console.warn('sample load failed', meta.file, e);
    }
  }
  state.items.sort((a, b) => b.createdAt - a.createdAt);
  renderAll();
  toast(added ? `샘플 ${added}문제를 불러왔어요` : '샘플 이미지를 찾지 못했어요');
}

async function showStorageNote() {
  const note = $('#storageNote');
  if (!navigator.storage || !navigator.storage.estimate) {
    note.textContent = `문제 ${state.items.length}개를 내 폰에 저장하고 있어요.`;
    return;
  }
  const est = await navigator.storage.estimate();
  const mb = (est.usage || 0) / 1024 / 1024;
  note.textContent = `문제 ${state.items.length}개 · 사용 중 약 ${mb < 1 ? mb.toFixed(2) : mb.toFixed(1)}MB`;
}

/* ═══════════════════════════════════════════════════════════
   이벤트 연결
   ═══════════════════════════════════════════════════════════ */
function bindEvents() {
  // 추가
  const openAdd = () => showModal('#addSheet');
  $('#btnAdd').addEventListener('click', openAdd);
  $('#btnAddEmpty').addEventListener('click', openAdd);
  $('#optCamera').addEventListener('click', () => { hideModal('#addSheet'); $('#cameraInput').click(); });
  $('#optAlbum').addEventListener('click', () => { hideModal('#addSheet'); $('#photoInput').click(); });

  $('#cameraInput').addEventListener('change', (e) => {
    const files = Array.from(e.target.files || []);
    e.target.value = '';
    openEditorForBlobs(files);
  });
  $('#photoInput').addEventListener('change', (e) => {
    const files = Array.from(e.target.files || []).filter((f) => f.type.startsWith('image/'));
    e.target.value = '';
    openEditorForBlobs(files);
  });
  $('#btnSolPick').addEventListener('click', () => $('#solutionInput').click());
  $('#solutionInput').addEventListener('change', async (e) => {
    const f = (e.target.files || [])[0];
    e.target.value = '';
    if (!f) return;
    const img = await loadImage(URL.createObjectURL(f));
    const c = capCanvas(img, 1200);
    ed.solutionImage = c.toDataURL('image/jpeg', 0.88);
    updateSolPreview();
  });
  $('#btnSolClear').addEventListener('click', () => { ed.solutionImage = null; updateSolPreview(); });

  // 목록
  $('#cards').addEventListener('change', (e) => {
    if (e.target.matches('.card-pick input')) {
      const id = e.target.closest('.card').dataset.id;
      toggleSel(id, e.target.checked);
    }
  });
  $('#cards').addEventListener('click', (e) => {
    if (e.target.closest('.card-pick')) return;
    const card = e.target.closest('.card');
    if (card) openDetail(card.dataset.id);
  });
  $('#selectAll').addEventListener('change', (e) => {
    const on = e.target.checked;
    visibleItems().forEach((it) => { if (on) state.sel.add(it.id); else state.sel.delete(it.id); });
    renderList();
  });
  $('#searchInput').addEventListener('input', renderList);
  $('#unitFilter').addEventListener('change', renderList);
  $('#reviewFilter').addEventListener('change', renderList);

  // 편집기
  $$('#edTabs button').forEach((b) => b.addEventListener('click', () => setTab(b.dataset.tab)));
  $('#edCancel').addEventListener('click', () => {
    if (hasEdits() && !window.confirm('정리 중인 내용을 버릴까요?')) return;
    hideModal('#editorModal');
  });
  $$('.crop-box .h').forEach((h) => h.addEventListener('pointerdown', (e) => startCropDrag(e, h.dataset.h)));
  $('#cropBox').addEventListener('pointerdown', (e) => {
    if (e.target.classList.contains('h')) return;
    startCropDrag(e, 'move');
  });
  $('#cropAll').addEventListener('click', () => {
    ed.crop = { x: 0, y: 0, w: 1, h: 1 };
    ed.cropDirty = true;
    updateCropBox();
  });
  $('#cropSkip').addEventListener('click', () => {
    ed.crop = { x: 0, y: 0, w: 1, h: 1 };
    ed.cropDirty = true;
    updateCropBox();
    setTab('filter');
  });

  $('#optRed').addEventListener('change', () => { if (ed.tab === 'filter') runFilter(); });
  $('#optPencil').addEventListener('input', (e) => {
    $('#optPencilOut').textContent = e.target.value;
    clearTimeout(ed.filterTimer);
    ed.filterTimer = setTimeout(() => { if (ed.tab === 'filter') runFilter(); }, 90);
  });

  const cmp = $('#btnCompare');
  ['pointerdown', 'pointerenter'].forEach((ev) => cmp.addEventListener(ev, (e) => {
    if (ev === 'pointerenter' && e.buttons === 0) return;
    cmp.setAttribute('aria-pressed', 'true');
    showCompare(true);
  }));
  ['pointerup', 'pointerleave', 'pointercancel'].forEach((ev) => cmp.addEventListener(ev, () => {
    cmp.setAttribute('aria-pressed', 'false');
    showCompare(false);
  }));

  $('#btnErase').addEventListener('click', () => {
    ed.eraseMode = !ed.eraseMode;
    $('#btnErase').setAttribute('aria-pressed', String(ed.eraseMode));
    $('#eraseRow').hidden = !ed.eraseMode;
    $('#stageHint').hidden = true;
    if (ed.eraseMode) toast('손가락으로 문질러 지우세요');
  });
  $('#eraseSize').addEventListener('input', (e) => { $('#eraseSizeOut').textContent = e.target.value; });
  $('#btnEraseUndo').addEventListener('click', () => {
    if (!ed.strokes.length) return;
    ed.strokes.pop();
    runFilter();
    $('#btnEraseUndo').disabled = ed.strokes.length === 0;
  });
  bindErase();

  $('#btnSave').addEventListener('click', saveEditor);

  // 상세
  $('#btnEdit').addEventListener('click', () => {
    const id = state.detailId;
    hideModal('#detailModal');
    openEditorForItem(id);
  });
  $('#btnDelete').addEventListener('click', deleteCurrent);
  $('#btnToggleReview').addEventListener('click', async () => {
    const it = state.items.find((i) => i.id === state.detailId);
    if (!it) return;
    it.reviewDone = !it.reviewDone;
    await dbPut(it);
    openDetail(it.id);
    renderAll();
  });

  // 학습지
  $('#btnPrintOpen').addEventListener('click', openPrintModal);
  ['#optTitle', '#optPerPage', '#optDate', '#optShowDate', '#optAnswers', '#optOriginal'].forEach((s) => {
    $(s).addEventListener('change', () => { if (!$('#printModal').hidden) rebuildPrint(); });
    $(s).addEventListener('input', () => {
      clearTimeout(printState.timer);
      printState.timer = setTimeout(() => { if (!$('#printModal').hidden) rebuildPrint(); }, 260);
    });
  });
  $('#optAnswers').addEventListener('change', syncAnswerOptions);
  $('#optSpace').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-space]');
    if (!b) return;
    $$('#optSpace button').forEach((x) => x.classList.toggle('on', x === b));
    rebuildPrint();
  });
  $('#btnPrint').addEventListener('click', async () => {
    await rebuildPrint();
    window.print();
  });

  // 더보기
  $('#btnMore').addEventListener('click', () => { showModal('#moreSheet'); showStorageNote(); });
  $('#optBackup').addEventListener('click', () => { hideModal('#moreSheet'); exportBackup(); });
  $('#optRestore').addEventListener('click', () => { hideModal('#moreSheet'); $('#importInput').click(); });
  $('#optSample2').addEventListener('click', () => { hideModal('#moreSheet'); addSamples(); });
  $('#importInput').addEventListener('change', (e) => {
    const f = (e.target.files || [])[0];
    e.target.value = '';
    if (f) importBackup(f);
  });
  $('#btnSample').addEventListener('click', addSamples);

  // 공통 닫기
  document.addEventListener('click', (e) => {
    const closeBtn = e.target.closest('[data-close]');
    if (closeBtn) {
      const modal = closeBtn.closest('.modal');
      if (modal) hideModal('#' + modal.id);
      return;
    }
    // 바깥(어두운 곳) 누르면 닫기 — full 모달은 제외
    if (e.target.classList.contains('modal') && e.target.classList.contains('bottom')) {
      e.target.hidden = true;
    }
  });
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !$('#editorModal').hidden) {
      if (!hasEdits() || window.confirm('정리 중인 내용을 버릴까요?')) hideModal('#editorModal');
    } else if (e.key === 'Escape') {
      $$('.modal').forEach((m) => {
        if (!m.hidden && m.id !== 'editorModal') m.hidden = true;
      });
      if (!$('.modal:not([hidden])')) document.body.style.overflow = '';
    }
  });
  window.addEventListener('resize', () => {
    if (!$('#printModal').hidden) {
      clearTimeout(printState.rt);
      printState.rt = setTimeout(() => rebuildPrint(), 240);
    }
  });
}

/* ═══════════════════════════════════════════════════════════
   시작
   ═══════════════════════════════════════════════════════════ */
async function init() {
  bindEvents();
  try {
    state.items = await dbAll();
    state.items.sort((a, b) => b.createdAt - a.createdAt);
  } catch (e) {
    console.warn('DB 열기 실패', e);
  }
  renderAll();

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }
}

document.addEventListener('DOMContentLoaded', init);

/* 테스트용 최소 노출 (자동 검증에서만 사용) */
window.MWN = {
  state,
  ed,
  filterImageData,
  addSamples,
  openEditorForBlobs,
  rebuildPrint,
  printState
};
