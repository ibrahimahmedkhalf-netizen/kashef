/* ================= كاشف — app ================= */
'use strict';

/* ---------- storage ---------- */
const LS = {
  get(k, d) { try { const v = localStorage.getItem(k); return v === null ? d : JSON.parse(v); } catch (e) { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch (e) { return false; } },
  del(k) { try { localStorage.removeItem(k); } catch (e) {} }
};

const state = {
  key: LS.get('ksf.key', ''),
  model: LS.get('ksf.model', ''),
  notes: LS.get('ksf.notes', []),
  events: LS.get('ksf.events', []),
  chat: LS.get('ksf.chat', []),
  latest: LS.get('ksf.latest', null),
  modes: LS.get('ksf.modes', { notes: 'auto', calendar: 'auto', search: 'auto', image: 'ask', message: 'ask' }),
  kind: 'image',
  size: 'square',
  style: 'premium',
  platform: 'facebook'
};

/* ---------- tiny ui helpers ---------- */
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
let toastTimer = null;
function toast(msg, ms = 2600) {
  const t = $('#toast');
  t.textContent = msg; t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, ms);
}
function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }

async function copyText(txt) {
  try {
    await navigator.clipboard.writeText(txt);
    toast('تم النسخ');
    return;
  } catch (e) {}
  try {
    const ta = document.createElement('textarea');
    ta.value = txt; ta.style.position = 'fixed'; ta.style.opacity = '0';
    document.body.appendChild(ta); ta.select();
    document.execCommand('copy'); ta.remove(); toast('تم النسخ');
  } catch (e) { toast('النسخ مش شغال في المتصفح ده، اعمل تحديد يدوي'); }
}

async function downloadUrl(url, name) {
  try {
    const r = await fetch(url, { mode: 'cors' });
    if (!r.ok) throw new Error('http ' + r.status);
    const b = await r.blob();
    const obj = URL.createObjectURL(b);
    const a = document.createElement('a');
    a.href = obj; a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(obj), 8000);
    toast('اتحفظت في التنزيلات');
  } catch (e) {
    toast('مش قادر أحفظها تلقائي. دوس مطوّل على الصورة واختار حفظ');
  }
}

/* ---------- gemini client ---------- */
const GEM_BASE = 'https://generativelanguage.googleapis.com/v1beta';

function gemError(status, txt) {
  let msg = '';
  try { msg = (JSON.parse(txt).error || {}).message || ''; } catch (e) {}
  if (status === 400 && /API key not valid|API_KEY_INVALID/i.test(txt)) return 'المفتاح مش صحيح. افتح الإعدادات وحطه تاني كامل.';
  if (status === 403) return 'المفتاح مرفوض أو الخدمة مش متاحة للحساب ده.';
  if (status === 429) return 'وصلنا للحد المجاني اليومي. استنى شوية أو جرب بكرة.';
  if (status === 404) return 'الموديل مش موجود على المفتاح ده. جرّب تحديث المفتاح من الإعدادات.';
  if (status >= 500) return 'خدمة جوجل مش مستجيبة دلوقتي. جرب تاني بعد دقيقة.';
  return 'حصلت مشكلة: ' + (msg || ('كود ' + status));
}

async function gemModels(key) {
  const r = await fetch(GEM_BASE + '/models?pageSize=200', { headers: { 'x-goog-api-key': key } });
  const txt = await r.text();
  if (!r.ok) throw new Error(gemError(r.status, txt));
  let d = {};
  try { d = JSON.parse(txt); } catch (e) {}
  return (d.models || []).map(m => ({
    id: (m.name || '').replace('models/', ''),
    methods: m.supportedGenerationMethods || []
  }));
}

function rankModel(id) {
  if (/image|tts|audio|live|embedding|veo|imagen|vision|learnlm/i.test(id)) return -1;
  if (!/gemini/i.test(id)) return -1;
  const v = id.match(/(\d+(?:\.\d+)?)/);
  const ver = v ? parseFloat(v[1]) : 0;
  let score = ver * 10;
  if (/flash/.test(id)) score += 6;
  if (/pro/.test(id)) score += 2;
  if (/lite/.test(id)) score -= 1;
  if (/preview|exp/.test(id)) score -= 2;
  if (/-0\d\d$/.test(id)) score -= 5;
  return score;
}

async function pickModel(key) {
  const list = await gemModels(key);
  const usable = list.filter(m => m.methods.includes('generateContent'));
  usable.sort((a, b) => rankModel(b.id) - rankModel(a.id));
  return usable.length ? usable[0].id : '';
}

function currentModel() { return state.model || 'gemini-3.8-flash'; }

async function gemGenerate(contents, opts = {}) {
  if (!state.key) throw new Error('محتاج تحط مفتاح Gemini الأول من الإعدادات.');
  const body = { contents };
  if (opts.system) body.systemInstruction = { parts: [{ text: opts.system }] };
  if (opts.tools) body.tools = [{ functionDeclarations: opts.tools }];
  body.generationConfig = Object.assign({ temperature: 0.9, maxOutputTokens: 2600 }, opts.gen || {});
  const r = await fetch(`${GEM_BASE}/models/${encodeURIComponent(currentModel())}:generateContent`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-goog-api-key': state.key },
    body: JSON.stringify(body)
  });
  const txt = await r.text();
  if (!r.ok) throw new Error(gemError(r.status, txt));
  let d = {};
  try { d = JSON.parse(txt); } catch (e) { throw new Error('رد غير مفهوم من جوجل.'); }
  const cand = (d.candidates || [])[0];
  if (!cand) {
    const br = (d.promptFeedback || {}).blockReason;
    if (br) throw new Error('جوجل رفضت الطلب ده (' + br + '). جرب صيغة تانية.');
    throw new Error('مفيش رد من الموديل.');
  }
  return { parts: (cand.content || {}).parts || [], raw: cand.content || { role: 'model', parts: [] } };
}

function textOf(parts) {
  return (parts || []).filter(p => typeof p.text === 'string').map(p => p.text).join('\n').trim();
}

/* ---------- pollinations image ---------- */
function imageUrl(prompt, w, h, seed) {
  const q = new URLSearchParams({ model: 'flux', width: String(w), height: String(h), nologo: 'true', seed: String(seed || Math.floor(Math.random() * 999999)) });
  return `https://gen.pollinations.ai/image/${encodeURIComponent(prompt)}?${q.toString()}`;
}

const IMG_ENDPOINTS = (prompt, w, h) => [
  `https://gen.pollinations.ai/image/${encodeURIComponent(prompt)}?model=flux&width=${w}&height=${h}`,
  `https://image.pollinations.ai/prompt/${encodeURIComponent(prompt)}?width=${w}&height=${h}&nologo=true`
];

async function grabImage(prompt, w, h, onStatus) {
  let last = 'الصورة مجتش من الخدمة. جرب تاني.';
  for (const u of IMG_ENDPOINTS(prompt, w, h)) {
    for (let attempt = 0; attempt < 2; attempt++) {
      let r;
      try { r = await fetch(u, { mode: 'cors' }); }
      catch (e) { last = 'مش قادر أوصل لخدمة الصور. اتأكد من النت وجرب تاني.'; break; }
      const ct = r.headers.get('content-type') || '';
      if (r.ok && ct.startsWith('image/')) return await r.blob();
      let j = null;
      try { j = await r.json(); } catch (e) {}
      const msg = (j && j.error && (j.error.message || j.error)) || '';
      const wait = /Retry after (\d+)s/i.exec(String(msg));
      if (wait) {
        const s = Number(wait[1]);
        last = `الخدمة المجانية بتسمح بصورة كل ٤٥ ثانية. استنى ${s} ثانية وجرب تاني.`;
        if (attempt === 0 && s <= 60) {
          if (onStatus) onStatus(`الخدمة مشغولة، بيستنى ${s} ثانية…`);
          await new Promise(res => setTimeout(res, (s + 2) * 1000));
          continue;
        }
        break;
      }
      last = 'الخدمة مشغولة دلوقتي. جرب تاني بعد شوية.';
      break;
    }
  }
  throw new Error(last);
}

async function enhancePrompt(arabic, styleWord) {
  const sys = 'أنت خبير في كتابة أوامر توليد الصور. حوّل الوصف العربي إلى وصف إنجليزي قصير (٣٠-٦٠ كلمة) مناسب لموديل صور: الموضوع، الإضاءة، الكادر، الجو، بدون أي كلام عن نصوص أو حروف. رد بالوصف الإنجليزي فقط بدون شرح.';
  try {
    const out = await gemGenerate([{ role: 'user', parts: [{ text: `الوصف: ${arabic}\nالستايل: ${styleWord}` }] }], { system: sys, gen: { temperature: 0.7, maxOutputTokens: 200 } });
    const t = textOf(out.parts);
    if (t && t.length > 8) return t.replace(/^["'«»]+|["'«»]+$/g, '').trim();
  } catch (e) {}
  return arabic;
}

/* ---------- canvas cover ---------- */
const SIZES = {
  square: { w: 1080, h: 1080, label: 'مربع (بوست)' },
  story: { w: 1080, h: 1920, label: 'ستوري' },
  cover: { w: 1200, h: 630, label: 'غلاف' },
  portrait: { w: 1080, h: 1350, label: 'طولي (بوست)' }
};
const STYLES = {
  premium: { label: 'فخم داكن', a: '#0a1428', b: '#16305c', accent: '#f5b301' },
  news: { label: 'إخباري', a: '#0b1f3a', b: '#123a6b', accent: '#4d84ff' },
  bright: { label: 'مشرق', a: '#123a6b', b: '#1b5cff', accent: '#ffd777' },
  warm: { label: 'دافئ', a: '#2a1206', b: '#6b2f10', accent: '#ffb703' },
  clean: { label: 'نظيف', a: '#0f1724', b: '#243449', accent: '#8fd3ff' }
};

function loadImg(src) {
  return new Promise((res, rej) => {
    const im = new Image();
    im.crossOrigin = 'anonymous';
    im.onload = () => res(im);
    im.onerror = () => rej(new Error('img'));
    im.src = src;
  });
}

function wrapLines(ctx, text, maxW) {
  const words = String(text).split(/\s+/).filter(Boolean);
  const lines = []; let line = '';
  for (const w of words) {
    const test = line ? line + ' ' + w : w;
    if (ctx.measureText(test).width > maxW && line) { lines.push(line); line = w; }
    else line = test;
  }
  if (line) lines.push(line);
  return lines;
}

async function makeCover({ title, sub, foot, styleKey, sizeKey, bgUrl }) {
  const sz = SIZES[sizeKey] || SIZES.square;
  const st = STYLES[styleKey] || STYLES.premium;
  await (document.fonts ? document.fonts.ready : Promise.resolve());
  const c = document.createElement('canvas');
  c.width = sz.w; c.height = sz.h;
  const ctx = c.getContext('2d');
  ctx.direction = 'rtl';

  // background
  if (bgUrl) {
    try {
      const im = await loadImg(bgUrl);
      const sc = Math.max(sz.w / im.width, sz.h / im.height);
      const dw = im.width * sc, dh = im.height * sc;
      ctx.drawImage(im, (sz.w - dw) / 2, (sz.h - dh) / 2, dw, dh);
      const g = ctx.createLinearGradient(0, 0, 0, sz.h);
      g.addColorStop(0, 'rgba(6,12,24,.35)');
      g.addColorStop(.45, 'rgba(6,12,24,.72)');
      g.addColorStop(1, 'rgba(6,12,24,.94)');
      ctx.fillStyle = g; ctx.fillRect(0, 0, sz.w, sz.h);
    } catch (e) { bgUrl = null; }
  }
  if (!bgUrl) {
    const g = ctx.createLinearGradient(0, 0, sz.w, sz.h);
    g.addColorStop(0, st.a); g.addColorStop(1, st.b);
    ctx.fillStyle = g; ctx.fillRect(0, 0, sz.w, sz.h);
    // subtle glow
    const rg = ctx.createRadialGradient(sz.w * .82, sz.h * .12, 10, sz.w * .82, sz.h * .12, sz.w * .8);
    rg.addColorStop(0, 'rgba(27,92,255,.35)'); rg.addColorStop(1, 'rgba(27,92,255,0)');
    ctx.fillStyle = rg; ctx.fillRect(0, 0, sz.w, sz.h);
  }

  const pad = Math.round(sz.w * 0.075);
  const maxW = sz.w - pad * 2;

  // top mark
  ctx.textAlign = 'right';
  ctx.fillStyle = st.accent;
  ctx.font = `900 ${Math.round(sz.w * 0.036)}px Cairo, sans-serif`;
  ctx.fillText('كاشف', sz.w - pad, pad + Math.round(sz.w * 0.03));

  // accent rule
  const titleSize = Math.round(sz.w * (title && title.length > 34 ? 0.072 : 0.088));
  ctx.font = `900 ${titleSize}px Cairo, sans-serif`;
  const titleLines = wrapLines(ctx, title || '', maxW).slice(0, 4);
  const subSize = Math.round(sz.w * 0.042);
  ctx.font = `700 ${subSize}px Cairo, sans-serif`;
  const subLines = sub ? wrapLines(ctx, sub, maxW).slice(0, 3) : [];

  const blockH = titleLines.length * titleSize * 1.28 + (subLines.length ? subLines.length * subSize * 1.6 + 24 : 0) + 26;
  let y = sz.h - pad - Math.round(sz.w * 0.05) - blockH;
  if (y < pad + sz.w * 0.12) y = pad + sz.w * 0.12;

  // gold bar
  ctx.fillStyle = st.accent;
  ctx.fillRect(sz.w - pad - Math.round(sz.w * 0.11), y - Math.round(sz.w * 0.028), Math.round(sz.w * 0.11), Math.round(sz.w * 0.011));
  y += Math.round(sz.w * 0.012);

  // title
  ctx.textAlign = 'right';
  ctx.fillStyle = '#ffffff';
  ctx.font = `900 ${titleSize}px Cairo, sans-serif`;
  ctx.shadowColor = 'rgba(0,0,0,.5)'; ctx.shadowBlur = 18;
  for (const ln of titleLines) { y += titleSize * 1.24; ctx.fillText(ln, sz.w - pad, y); }
  ctx.shadowBlur = 0;

  // sub
  if (subLines.length) {
    y += 20;
    ctx.fillStyle = st.accent;
    ctx.font = `700 ${subSize}px Cairo, sans-serif`;
    for (const ln of subLines) { y += subSize * 1.55; ctx.fillText(ln, sz.w - pad, y); }
  }

  // footer
  if (foot) {
    ctx.textAlign = 'right';
    ctx.fillStyle = 'rgba(255,255,255,.72)';
    ctx.font = `600 ${Math.round(sz.w * 0.028)}px Cairo, sans-serif`;
    ctx.fillText(foot, sz.w - pad, sz.h - pad * 0.62);
  }

  return c.toDataURL('image/jpeg', 0.92);
}

/* ---------- studio ---------- */
const STYLE_WORDS = {
  premium: 'luxurious dark, cinematic lighting, premium brand look',
  news: 'clean news editorial look, professional, serious',
  bright: 'bright, colorful, energetic, social media friendly',
  warm: 'warm golden light, nostalgic, cozy',
  clean: 'minimal, clean, modern, high end'
};

function renderChips() {
  const sizeChips = $('#sizeChips');
  sizeChips.innerHTML = Object.entries(SIZES).map(([k, v]) =>
    `<button class="chip ${state.size === k ? 'on' : ''}" data-size="${k}">${esc(v.label)}</button>`).join('');
  const styleHtml = Object.entries(STYLES).map(([k, v]) =>
    `<button class="chip ${state.style === k ? 'on' : ''}" data-style="${k}">${esc(v.label)}</button>`).join('');
  $('#styleChips').innerHTML = styleHtml;
  $('#styleChips2').innerHTML = styleHtml;
  const plats = [['facebook', 'فيسبوك'], ['story', 'ستوري'], ['whatsapp', 'واتساب'], ['reels', 'ريلز']];
  $('#platChips').innerHTML = plats.map(([k, v]) =>
    `<button class="chip ${state.platform === k ? 'on' : ''}" data-plat="${k}">${v}</button>`).join('');
}

function setKind(kind) {
  state.kind = kind;
  $$('#kindTabs .tab').forEach(t => t.classList.toggle('on', t.dataset.kind === kind));
  const visual = kind === 'image' || kind === 'cover';
  $('#formVisual').hidden = !visual;
  $('#formText').hidden = visual;
  $('#coverExtra').hidden = kind !== 'cover';
  $('#descWrap').hidden = kind === 'cover';
  $('#btnMake').textContent = kind === 'cover' ? 'اعمل التصميم' : 'ولّد الصورة';
  $('#makeHint').textContent = kind === 'cover'
    ? 'التصميم بيتعمل على تليفونك بخط عربي واضح، من غير أي علامة مائية.'
    : 'الصورة بتتولد من خدمة مجانية (صورة كل ٤٥ ثانية تقريبًا). لو الوصف عربي هيترجم لأمر إنجليزي الأول عشان تطلع أحسن.';
}

function addResult(html) {
  const box = document.createElement('div');
  box.className = 'res';
  box.innerHTML = html;
  $('#results').prepend(box);
  return box;
}

function addError(msg) {
  return addResult(`<div class="res-head"><span class="res-title">مشكلة</span></div>
    <div class="res-body"><p class="hint err" style="margin:0">${esc(msg)}</p></div>`);
}

async function doImage() {
  const desc = $('#fDesc').value.trim();
  if (!desc) { toast('اكتب وصف الصورة الأول'); return; }
  if (!state.key) toast('من غير المفتاح الوصف هيتنفذ زي ما هو، والنتيجة بتكون أقل دقة');
  const btn = $('#btnMake');
  btn.disabled = true; btn.innerHTML = '<span class="spin"></span>بيتولد…';
  try {
    const en = await enhancePrompt(desc, STYLE_WORDS[state.style] || '');
    const dims = state.size === 'story' ? [832, 1216] : state.size === 'portrait' ? [896, 1152] : state.size === 'cover' ? [1216, 832] : [1024, 1024];
    const blob = await grabImage(en, dims[0], dims[1], s => { btn.innerHTML = '<span class="spin"></span>' + s; });
    const url = URL.createObjectURL(blob);
    const res = addResult(`
      <div class="res-head"><span class="res-title">صورة جديدة</span></div>
      <div class="res-body"><img class="res-img" alt="${esc(desc)}" src="${url}"></div>
      <div class="res-actions">
        <button class="btn-sm gold" data-dl-blob="1">تحميل الصورة</button>
        <button class="btn-sm" data-copy="${esc(en)}">نسخ الوصف الإنجليزي</button>
        <button class="btn-sm" data-cover="${esc(url)}" data-cover-title="${esc(desc.slice(0, 60))}">حوّلها كوفر</button>
      </div>`);
    const dl = res.querySelector('[data-dl-blob]');
    dl.addEventListener('click', () => {
      const a = document.createElement('a'); a.href = url; a.download = 'kashif-' + Date.now() + '.jpg';
      document.body.appendChild(a); a.click(); a.remove(); toast('اتحفظت في التنزيلات');
    });
    state.latest = { type: 'image', url, desc };
    window.__lastBlobUrl = url;
    LS.set('ksf.latest', { type: 'text', text: desc, title: 'آخر صورة' });
    renderHomeLatest();
    res.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  } catch (e) {
    addError(e.message || 'حصلت مشكلة');
    toast(e.message || 'حصلت مشكلة', 4200);
  } finally {
    btn.disabled = false; setKind(state.kind);
  }
}

async function doCover() {
  const title = $('#fTitle').value.trim() || $('#fDesc').value.trim();
  if (!title) { toast('اكتب عنوان التصميم'); return; }
  const sub = $('#fSub').value.trim();
  const foot = $('#fFoot').value.trim();
  const btn = $('#btnMake');
  btn.disabled = true; btn.innerHTML = '<span class="spin"></span>بيترسم…';
  try {
    const data = await makeCover({ title, sub, foot, styleKey: state.style, sizeKey: state.size });
    const res = addResult(`
      <div class="res-head"><span class="res-title">تصميم جاهز</span></div>
      <div class="res-body"><img class="res-img" alt="${esc(title)}" src="${data}"></div>
      <div class="res-actions">
        <button class="btn-sm gold" data-dl-data="1" data-name="kashif-design.jpg">تحميل التصميم</button>
        <button class="btn-sm" data-again="cover">نفس التصميم بمقاس تاني</button>
      </div>`);
    res.querySelector('[data-dl-data]').addEventListener('click', () => {
      const a = document.createElement('a'); a.href = data; a.download = 'kashif-design.jpg';
      document.body.appendChild(a); a.click(); a.remove(); toast('اتحفظ في التنزيلات');
    });
    state.latest = { type: 'cover', data, title };
    LS.set('ksf.latest', state.latest); renderHomeLatest();
    res.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  } catch (e) {
    toast(e.message || 'حصلت مشكلة في الرسم');
  } finally {
    btn.disabled = false; setKind(state.kind);
  }
}

const PLAT_LABEL = { facebook: 'فيسبوك', story: 'ستوري', whatsapp: 'واتساب', reels: 'ريلز' };

async function doText() {
  const topic = $('#tTopic').value.trim();
  if (!topic) { toast('اكتب الموضوع الأول'); return; }
  if (!state.key) { toast('الكتابة محتاجة مفتاح Gemini'); openSettings(); return; }
  const btn = $('#btnWrite');
  btn.disabled = true; btn.innerHTML = '<span class="spin"></span>بيكتب…';
  try {
    let sys, ask;
    if (state.kind === 'ideas') {
      sys = 'أنت كاتب محتوى مصري محترف لصفحات الأخبار والخدمات المحلية. تكتب بالمصري البسيط. تلتزم بالصدق ولا تختلق أرقامًا أو أسماء.';
      ask = `اعمل ١٠ أفكار بوستات لـ: ${topic}\nالمنصة: ${PLAT_LABEL[state.platform]}\nلكل فكرة: عنوان قصير، ثم سطرين للبوست، ثم هاشتاج مقترح. رقمهم من ١ لـ ١٠.`;
    } else {
      sys = 'أنت خبير سوشيال ميديا مصري. بتخطط محتوى أسبوعي واقعي وقابل للتنفيذ، بالمصري البسيط، وبدون اختلاق أخبار أو أرقام.';
      ask = `اعمل خطة محتوى أسبوع كامل لـ: ${topic}\nالمنصة: ${PLAT_LABEL[state.platform]}\nلكل يوم: نوع البوست، الفكرة، ووقت النشر المقترح. وفي الآخر ٣ ملاحظات سريعة.`;
    }
    const out = await gemGenerate([{ role: 'user', parts: [{ text: ask }] }], { system: sys, gen: { temperature: 1, maxOutputTokens: 2800 } });
    const t = textOf(out.parts) || 'مفيش رد.';
    addResult(`
      <div class="res-head"><span class="res-title">${state.kind === 'ideas' ? 'أفكار بوستات' : 'خطة الأسبوع'}</span>
        <button class="btn-sm" data-copy="${esc(t)}">نسخ الكل</button></div>
      <div class="res-body"><div class="block">${esc(t)}</div></div>`);
    state.latest = { type: 'text', text: t, title: state.kind === 'ideas' ? 'أفكار بوستات' : 'خطة الأسبوع' };
    LS.set('ksf.latest', state.latest); renderHomeLatest();
  } catch (e) {
    addError(e.message || 'حصلت مشكلة');
    toast(e.message || 'حصلت مشكلة', 4200);
  } finally {
    btn.disabled = false; $('#btnWrite').textContent = 'اكتب';
  }
}

/* ---------- home ---------- */
function renderHomeLatest() {
  const box = $('#homeLatest');
  const body = $('#homeLatestBody');
  const l = state.latest;
  if (!l) { box.hidden = true; return; }
  box.hidden = false;
  if (l.type === 'image') {
    body.innerHTML = `<img class="res-img" src="${esc(l.url)}" alt=""><div class="res-actions" style="padding:12px 0 0">
      <button class="btn-sm gold" data-dl="${esc(l.url)}">تحميل</button></div>`;
  } else if (l.type === 'cover') {
    body.innerHTML = `<img class="res-img" src="${l.data}" alt="">`;
  } else {
    body.innerHTML = `<div class="block">${esc((l.text || '').slice(0, 400))}${(l.text || '').length > 400 ? '…' : ''}</div>
      <div class="res-actions" style="padding:12px 0 0"><button class="btn-sm" data-copy="${esc(l.text || '')}">نسخ</button></div>`;
  }
}

/* ---------- notes & events ---------- */
function renderNotes() {
  const ul = $('#notesList');
  $('#notesCount').textContent = state.notes.length;
  if (!state.notes.length) { ul.innerHTML = '<li class="empty">مفيش ملاحظات لسه.</li>'; return; }
  ul.innerHTML = state.notes.map(n => `<li><div class="li-main">${esc(n.title)}<span class="li-sub">${esc(n.body || '')} · ${esc(new Date(n.ts).toLocaleDateString('ar-EG'))}</span></div>
    <button class="li-del" data-del-note="${n.id}" aria-label="حذف">✕</button></li>`).join('');
}
function addNote(title, body) {
  state.notes.unshift({ id: 'n' + Date.now(), title: title || 'ملاحظة', body: body || '', ts: Date.now() });
  LS.set('ksf.notes', state.notes); renderNotes();
}
function renderEvents() {
  const ul = $('#eventsList');
  $('#eventsCount').textContent = state.events.length;
  if (!state.events.length) { ul.innerHTML = '<li class="empty">مفيش مواعيد لسه.</li>'; return; }
  const sorted = state.events.slice().sort((a, b) => (a.date + ' ' + (a.time || '')).localeCompare(b.date + ' ' + (b.time || '')));
  ul.innerHTML = sorted.map(ev => `<li><div class="li-main">${esc(ev.title)}<span class="li-sub">${esc(ev.date)}${ev.time ? ' · ' + esc(ev.time) : ''}</span></div>
    <button class="li-del" data-del-ev="${ev.id}" aria-label="حذف">✕</button></li>`).join('');
}
function addEvent(title, date, time) {
  state.events.push({ id: 'e' + Date.now(), title: title || 'موعد', date: date || new Date().toISOString().slice(0, 10), time: time || '' });
  LS.set('ksf.events', state.events); renderEvents();
}

/* ---------- assistant ---------- */
const TOOL_META = {
  notes: { label: 'الملاحظات', desc: 'يضيف ويقرأ ملاحظاتك' },
  calendar: { label: 'المواعيد', desc: 'يضيف ويقرأ مواعيدك' },
  search: { label: 'البحث', desc: 'بحث سريع في ويكيبيديا والموسوعة' },
  image: { label: 'الصور', desc: 'يولّد صورة من وصف' },
  message: { label: 'الرسائل', desc: 'يجهّز رسالة واتساب — مش بيبعت لوحده أبدًا' }
};
const MODE_LABEL = { auto: 'تلقائي', ask: 'يسألني', off: 'متوقف' };

const SYSTEM = `أنت "كاشف"، مساعد شخصي ذكي للمستخدم إبراهيم خلف، رجل من قرية أبوخليفة في مصر، بيدير صفحة أخبار محلية.
- اتكلم بالمصري البسيط، مختصر وواضح، من غير تعقيد.
- لما المستخدم يطلب فعل (ملاحظة، موعد، صورة، رسالة، بحث) لازم تنادي الأداة المناسبة. متقولش إنك عملت حاجة من غير ما تنادي الأداة.
- إنت مش بتقدر تبعت رسائل لأي حد ولا تصرف فلوس. لو طلب منك كده، قوله إنك تجهّز الرسالة بس وهو يبعتها.
- متختلقش أرقام أو أخبار أو أسماء. لو مش متأكد قول مش متأكد.
- ردودك بالعربي وبس.`;

const FN_DECLS = [
  {
    name: 'add_note',
    description: 'يحفظ ملاحظة جديدة عند المستخدم على تليفونه.',
    parameters: { type: 'object', properties: { title: { type: 'string', description: 'عنوان قصير للملاحظة' }, body: { type: 'string', description: 'تفاصيل الملاحظة' } }, required: ['title'] }
  },
  {
    name: 'list_notes',
    description: 'يقرأ كل ملاحظات المستخدم.',
    parameters: { type: 'object', properties: {} }
  },
  {
    name: 'add_event',
    description: 'يضيف موعد في تقويم المستخدم.',
    parameters: { type: 'object', properties: { title: { type: 'string' }, date: { type: 'string', description: 'التاريخ بصيغة YYYY-MM-DD' }, time: { type: 'string', description: 'الوقت بصيغة HH:MM إن وجد' } }, required: ['title', 'date'] }
  },
  {
    name: 'list_events',
    description: 'يقرأ مواعيد المستخدم.',
    parameters: { type: 'object', properties: {} }
  },
  {
    name: 'web_search',
    description: 'بحث سريع على الإنترنت عن معلومة.',
    parameters: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] }
  },
  {
    name: 'generate_image',
    description: 'يولّد صورة من وصف نصي.',
    parameters: { type: 'object', properties: { description: { type: 'string', description: 'وصف الصورة بالعربي' }, shape: { type: 'string', description: 'square أو story أو wide' } }, required: ['description'] }
  },
  {
    name: 'draft_message',
    description: 'يجهّز نص رسالة واتساب للمستخدم يبعتها بنفسه. مش بيبعت حاجة.',
    parameters: { type: 'object', properties: { to: { type: 'string', description: 'اسم أو رقم المستلم' }, text: { type: 'string', description: 'نص الرسالة' } }, required: ['text'] }
  }
];

const FN_TOOL = {
  add_note: 'notes', list_notes: 'notes',
  add_event: 'calendar', list_events: 'calendar',
  web_search: 'search', generate_image: 'image', draft_message: 'message'
};

const FN_LABEL = {
  add_note: 'إضافة ملاحظة', list_notes: 'قراءة الملاحظات',
  add_event: 'إضافة موعد', list_events: 'قراءة المواعيد',
  web_search: 'بحث على الإنترنت', generate_image: 'توليد صورة', draft_message: 'تجهيز رسالة'
};

function stepSummary(name, args) {
  switch (name) {
    case 'add_note': return `ملاحظة: ${args.title || ''}`;
    case 'add_event': return `موعد: ${args.title || ''} — ${args.date || ''} ${args.time || ''}`;
    case 'web_search': return `بحث عن: ${args.query || ''}`;
    case 'generate_image': return `صورة: ${(args.description || '').slice(0, 70)}`;
    case 'draft_message': return `رسالة لـ ${args.to || 'المستلم'}`;
    default: return '';
  }
}

async function runTool(name, args) {
  switch (name) {
    case 'add_note': addNote(args.title, args.body); return { ok: true, saved: args.title };
    case 'list_notes': return { ok: true, notes: state.notes.map(n => ({ title: n.title, body: n.body })) };
    case 'add_event': addEvent(args.title, args.date, args.time); return { ok: true, saved: args.title };
    case 'list_events': return { ok: true, events: state.events.map(e => ({ title: e.title, date: e.date, time: e.time })) };
    case 'web_search': {
      const q = args.query || '';
      let wiki = [], ddg = '';
      try {
        const r = await fetch(`https://ar.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(q)}&format=json&origin=*&srlimit=3`);
        const d = await r.json();
        wiki = ((d.query || {}).search || []).map(s => s.title + ': ' + String(s.snippet || '').replace(/<[^>]+>/g, ''));
      } catch (e) {}
      try {
        const r2 = await fetch(`https://api.duckduckgo.com/?q=${encodeURIComponent(q)}&format=json&no_html=1&skip_disambig=1`);
        const d2 = await r2.json();
        ddg = d2.AbstractText || '';
      } catch (e) {}
      return { ok: true, wiki, ddg };
    }
    case 'generate_image': {
      const en = await enhancePrompt(args.description || '', '');
      const shape = args.shape === 'story' ? [832, 1216] : args.shape === 'wide' ? [1216, 832] : [1024, 1024];
      const blob = await grabImage(en, shape[0], shape[1]);
      const url = URL.createObjectURL(blob);
      return { ok: true, image_url: url, prompt_en: en, note: 'الصورة ظهرت للمستخدم في الشات' };
    }
    case 'draft_message': {
      const txt = args.text || '';
      const wa = 'https://wa.me/?text=' + encodeURIComponent(txt);
      return { ok: true, text: txt, whatsapp_link: wa, note: 'جهزت النص بس. المستخدم هو اللي يبعته.' };
    }
    default: return { ok: false, error: 'أداة غير معروفة' };
  }
}

function chatAppend(role, text, extra) {
  const log = $('#chatLog');
  const el = document.createElement('div');
  el.className = 'msg ' + (role === 'me' ? 'me' : role === 'sys' ? 'sys' : 'ai');
  el.textContent = text;
  if (extra && extra.image) {
    const im = document.createElement('img');
    im.className = 'msgimg'; im.src = extra.image; im.alt = '';
    el.appendChild(im);
  }
  log.appendChild(el);
  el.scrollIntoView({ behavior: 'smooth', block: 'end' });
  return el;
}

let pendingPlan = null;

function renderPlan(calls) {
  const slot = $('#planSlot');
  const steps = calls.map((c, i) => {
    const tool = FN_TOOL[c.name] || 'notes';
    const mode = state.modes[tool] || 'ask';
    return `<div class="step">
      <span class="step-n">${i + 1}</span>
      <span class="step-t">${esc(FN_LABEL[c.name] || c.name)}<br><span class="hint" style="margin:0">${esc(stepSummary(c.name, c.args || {}))}</span></span>
      <span class="step-mode m-${mode}">${MODE_LABEL[mode]}</span>
    </div>`;
  }).join('');
  const needsOk = calls.some(c => (state.modes[FN_TOOL[c.name] || 'notes'] || 'ask') !== 'auto');
  slot.innerHTML = `<div class="plan">
    <h3>خطة التنفيذ</h3>
    <p class="plan-sub">${calls.length} خطوة. ${needsOk ? 'في خطوات محتاجة موافقتك قبل ما تشتغل.' : 'كل الخطوات مسموح لها تشتغل لوحدها.'}</p>
    ${steps}
    <div class="plan-actions">
      ${needsOk ? '<button class="primary" id="btnRunPlan">موافق، نفّذ</button><button class="btn-sm" id="btnCancelPlan">إلغاء</button>'
        : '<button class="primary" id="btnRunPlan">نفّذ</button>'}
    </div>
  </div>`;
  pendingPlan = calls;
  $('#btnRunPlan').onclick = () => executePlan(calls);
  const cancel = $('#btnCancelPlan');
  if (cancel) cancel.onclick = () => { slot.innerHTML = ''; pendingPlan = null; chatAppend('sys', 'اتلغت.'); };
  slot.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

async function executePlan(calls) {
  const slot = $('#planSlot');
  slot.innerHTML = '<div class="plan"><h3>بينفّذ…</h3><p class="plan-sub">استنى لحظة.</p></div>';
  const responses = [];
  const shown = [];
  for (const c of calls) {
    const tool = FN_TOOL[c.name] || 'notes';
    const mode = state.modes[tool] || 'ask';
    if (mode === 'off') {
      responses.push({ name: c.name, response: { ok: false, error: 'الأداة متوقفة في إعدادات المستخدم' } });
      shown.push(`${FN_LABEL[c.name] || c.name}: متوقفة`);
      continue;
    }
    try {
      const r = await runTool(c.name, c.args || {});
      responses.push({ name: c.name, response: r });
      if (c.name === 'generate_image' && r.image_url) {
        chatAppend('sys', 'الصورة اتولدت');
        chatAppend('ai', ' ', { image: r.image_url });
      }
      if (c.name === 'draft_message' && r.text) {
        const el = chatAppend('ai', r.text);
        const b = document.createElement('button');
        b.className = 'btn-sm gold'; b.textContent = 'فتح واتساب بالمكتوب';
        b.style.marginTop = '8px';
        b.onclick = () => window.open(r.whatsapp_link, '_blank');
        el.appendChild(document.createElement('br')); el.appendChild(b);
      }
      shown.push(`${FN_LABEL[c.name] || c.name}: تمام`);
    } catch (e) {
      responses.push({ name: c.name, response: { ok: false, error: e.message || 'فشلت' } });
      shown.push(`${FN_LABEL[c.name] || c.name}: فشلت`);
    }
  }
  slot.innerHTML = '';
  pendingPlan = null;
  // second round: give results back to the model
  try {
    const contents = buildContents();
    contents.push({ role: 'model', parts: calls.map(c => ({ functionCall: { name: c.name, args: c.args || {} } })) });
    contents.push({ role: 'user', parts: responses.map(r => ({ functionResponse: { name: r.name, response: r.response } })) });
    const out = await gemGenerate(contents, { system: SYSTEM });
    const t = textOf(out.parts);
    if (t) { chatAppend('ai', t); pushChat('ai', t); }
    else { chatAppend('sys', shown.join(' · ')); }
  } catch (e) {
    chatAppend('sys', shown.join(' · '));
    toast(e.message || 'حصلت مشكلة');
  }
}

function pushChat(role, text) {
  state.chat.push({ role, text, ts: Date.now() });
  if (state.chat.length > 40) state.chat = state.chat.slice(-40);
  LS.set('ksf.chat', state.chat);
}

function buildContents() {
  const hist = state.chat.slice(-10).map(m => ({ role: m.role === 'me' ? 'user' : 'model', parts: [{ text: m.text }] }));
  return hist;
}

async function sendChat() {
  const input = $('#chatInput');
  const text = input.value.trim();
  if (!text) return;
  if (!state.key) { toast('حط مفتاح Gemini الأول من الإعدادات'); openSettings(); return; }
  input.value = ''; input.style.height = 'auto';
  chatAppend('me', text); pushChat('me', text);
  const btn = $('#btnSend'); btn.disabled = true;
  try {
    const contents = buildContents();
    const out = await gemGenerate(contents, { system: SYSTEM, tools: FN_DECLS });
    const calls = (out.parts || []).filter(p => p.functionCall).map(p => p.functionCall);
    if (calls.length) {
      const pre = textOf(out.parts);
      if (pre) { chatAppend('ai', pre); pushChat('ai', pre); }
      renderPlan(calls);
    } else {
      const t = textOf(out.parts) || 'مفيش رد.';
      chatAppend('ai', t); pushChat('ai', t);
    }
  } catch (e) {
    chatAppend('sys', e.message || 'حصلت مشكلة');
  } finally {
    btn.disabled = false;
  }
}

/* ---------- tool modes ui ---------- */
function renderToolModes() {
  const box = $('#toolModes');
  box.innerHTML = Object.entries(TOOL_META).map(([k, v]) => {
    const cur = state.modes[k] || 'ask';
    return `<div class="tool-row">
      <div><div class="tool-name">${esc(v.label)}</div><div class="tool-desc">${esc(v.desc)}</div></div>
      <div class="seg" data-tool="${k}">
        ${['auto', 'ask', 'off'].map(m => `<button data-m="${m}" class="${cur === m ? 'on' : ''}">${MODE_LABEL[m]}</button>`).join('')}
      </div>
    </div>`;
  }).join('');
}

/* ---------- settings ---------- */
function openSettings() { $('#settingsSheet').hidden = false; $('#keyInput').value = state.key; updateModelInfo(); }
function closeSettings() { $('#settingsSheet').hidden = true; }
function updateModelInfo() {
  $('#modelInfo').textContent = state.model ? ('الموديل المستخدم: ' + state.model) : (state.key ? 'المفتاح محفوظ، والموديل هيتحدد أول استخدام.' : 'لسه مفيش مفتاح.');
}

async function saveKey() {
  const k = $('#keyInput').value.trim();
  const st = $('#keyStatus');
  if (!k) { st.className = 'hint err'; st.textContent = 'اكتب المفتاح الأول.'; return; }
  if (!/^AIza[0-9A-Za-z_\-]{20,}$/.test(k)) {
    st.className = 'hint err';
    st.textContent = 'شكل المفتاح مش مظبوط. مفتاح جوجل بيبدأ بـ AIza وطوله حوالي ٣٩ حرف. انسخه كله من صفحة AI Studio.';
    return;
  }
  st.className = 'hint'; st.textContent = 'بختبر المفتاح…';
  try {
    const m = await pickModel(k);
    state.key = k; state.model = m;
    LS.set('ksf.key', k); LS.set('ksf.model', m);
    st.className = 'hint ok';
    st.textContent = 'المفتاح شغال ✓' + (m ? ' والموديل: ' + m : '');
    updateModelInfo(); renderHomeStatus();
    setTimeout(closeSettings, 900);
  } catch (e) {
    st.className = 'hint err'; st.textContent = e.message || 'المفتاح مش شغال.';
  }
}

function renderHomeStatus() {
  const el = $('#homeStatus');
  if (!state.key) { el.className = 'hero-sub warn'; el.textContent = 'محتاج تحط مفتاح Gemini المجاني من الإعدادات عشان يشتغل.'; return; }
  el.className = 'hero-sub';
  el.textContent = 'المفتاح شغال · ' + (state.model || 'جاهز');
}

/* ---------- nav ---------- */
function go(view) {
  $$('.view').forEach(v => { v.hidden = v.dataset.view !== view; });
  $$('.tabbtn').forEach(b => b.classList.toggle('on', b.dataset.go === view));
  $('#composer').hidden = view !== 'chat';
  if (view === 'chat') {
    if (!state.chat.length && !$('#chatLog').children.length) {
      chatAppend('ai', 'أهلاً يا إبراهيم. قولي عايز تعمل إيه: ملاحظة، موعد، صورة، رسالة، أو أي حاجة عايز تسأل فيها.');
    }
    setTimeout(() => $('#chatInput').focus(), 60);
  }
  window.scrollTo({ top: 0 });
}

/* ---------- wire up ---------- */
function init() {
  renderChips(); setKind('image');
  renderNotes(); renderEvents(); renderToolModes(); renderHomeLatest(); renderHomeStatus();
  // restore chat
  state.chat.forEach(m => {
    const el = document.createElement('div');
    el.className = 'msg ' + (m.role === 'me' ? 'me' : 'ai');
    el.textContent = m.text;
    $('#chatLog').appendChild(el);
  });

  $$('[data-go]').forEach(b => b.addEventListener('click', () => {
    go(b.dataset.go);
    if (b.dataset.kind) setKind(b.dataset.kind);
  }));
  $('#homeAsk').addEventListener('click', () => go('chat'));
  $('#btnSettings').addEventListener('click', openSettings);
  $$('#settingsSheet [data-close]').forEach(b => b.addEventListener('click', closeSettings));
  $('#btnSaveKey').addEventListener('click', saveKey);
  $('#btnReset').addEventListener('click', () => {
    if (confirmReset()) {
      ['ksf.key', 'ksf.model', 'ksf.notes', 'ksf.events', 'ksf.chat', 'ksf.latest', 'ksf.modes'].forEach(LS.del);
      location.reload();
    }
  });
  function confirmReset() {
    const b = $('#btnReset');
    if (b.dataset.armed === '1') return true;
    b.dataset.armed = '1'; b.textContent = 'متأكد؟ دوس تاني عشان تمسح';
    setTimeout(() => { b.dataset.armed = '0'; b.textContent = 'مسح كل البيانات من التليفون'; }, 4000);
    return false;
  }

  $('#kindTabs').addEventListener('click', e => {
    const t = e.target.closest('.tab'); if (!t) return; setKind(t.dataset.kind);
  });
  $('#sizeChips').addEventListener('click', e => {
    const c = e.target.closest('[data-size]'); if (!c) return; state.size = c.dataset.size; renderChips();
  });
  ['#styleChips', '#styleChips2'].forEach(sel => $(sel).addEventListener('click', e => {
    const c = e.target.closest('[data-style]'); if (!c) return; state.style = c.dataset.style; renderChips();
  }));
  $('#platChips').addEventListener('click', e => {
    const c = e.target.closest('[data-plat]'); if (!c) return; state.platform = c.dataset.plat; renderChips();
  });
  $('#btnMake').addEventListener('click', () => state.kind === 'cover' ? doCover() : doImage());
  $('#btnWrite').addEventListener('click', doText);

  $('#btnAddNote').addEventListener('click', () => {
    const v = $('#noteInput').value.trim(); if (!v) return; addNote(v, ''); $('#noteInput').value = ''; toast('اتضافت');
  });
  $('#btnAddEvent').addEventListener('click', () => {
    const t = $('#evTitle').value.trim(); if (!t) { toast('اكتب اسم الموعد'); return; }
    addEvent(t, $('#evDate').value, $('#evTime').value);
    $('#evTitle').value = ''; toast('اتضاف');
  });
  $('#notesList').addEventListener('click', e => {
    const b = e.target.closest('[data-del-note]'); if (!b) return;
    state.notes = state.notes.filter(n => n.id !== b.dataset.delNote); LS.set('ksf.notes', state.notes); renderNotes();
  });
  $('#eventsList').addEventListener('click', e => {
    const b = e.target.closest('[data-del-ev]'); if (!b) return;
    state.events = state.events.filter(n => n.id !== b.dataset.delEv); LS.set('ksf.events', state.events); renderEvents();
  });
  $('#toolModes').addEventListener('click', e => {
    const b = e.target.closest('.seg button'); if (!b) return;
    const tool = b.parentElement.dataset.tool;
    state.modes[tool] = b.dataset.m; LS.set('ksf.modes', state.modes); renderToolModes();
  });

  $('#btnSend').addEventListener('click', sendChat);
  $('#chatInput').addEventListener('keydown', e => {
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendChat(); }
  });
  $('#chatInput').addEventListener('input', e => {
    e.target.style.height = 'auto';
    e.target.style.height = Math.min(e.target.scrollHeight, 120) + 'px';
  });

  // delegated copy / download in results + home
  document.addEventListener('click', e => {
    const cp = e.target.closest('[data-copy]');
    if (cp) { copyText(cp.getAttribute('data-copy')); return; }
    const dl = e.target.closest('[data-dl]');
    if (dl) { downloadUrl(dl.getAttribute('data-dl'), 'kashif-' + Date.now() + '.jpg'); return; }
    const cv = e.target.closest('[data-cover]');
    if (cv) {
      $('#fDesc').value = cv.getAttribute('data-cover-title') || '';
      $('#fTitle').value = cv.getAttribute('data-cover-title') || '';
      setKind('cover');
      go('studio');
      toast('حط العنوان والسطر اللي تحته ودوس اعمل التصميم');
      return;
    }
    const ag = e.target.closest('[data-again]');
    if (ag) { setKind('cover'); toast('اختار مقاس تاني من فوق ودوس اعمل التصميم'); return; }
  });

  go('home');

  // dev/demo hook: ?demo=cover renders a sample cover for visual checks
  const q = new URLSearchParams(location.search);
  if (q.get('demo') === 'cover') {
    state.size = 'square'; state.style = 'premium';
    $('#fTitle').value = 'افتتاح فرع جديد';
    $('#fSub').value = 'خصم 20% أول أسبوع';
    $('#fFoot').value = 'إبراهيم خلف · أبوخليفة';
    setKind('cover'); go('studio');
    setTimeout(doCover, 120);
  }
  if (q.get('demo') === 'image') {
    state.size = 'square'; state.style = 'premium';
    $('#fDesc').value = 'A luxurious gold jewellery shop at dusk in an Egyptian village, warm lights, dark cinematic background, premium product photography';
    setKind('image'); go('studio');
    setTimeout(doImage, 120);
  }
}

document.addEventListener('DOMContentLoaded', init);
