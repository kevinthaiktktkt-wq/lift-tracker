/* app.js – Oberfläche und Logik. Daten laufen ausschließlich über `Storage` (storage.js). */
(() => {
  'use strict';

  /* ---------- kleine Helfer ---------- */
  const $ = sel => document.querySelector(sel);
  const pad = n => String(n).padStart(2, '0');

  // Baut DOM-Elemente: h('div', {class:'x', onclick: fn}, 'Text', kind, …)
  // Texte werden als Text eingefügt (nie als HTML) – so kann nichts eingeschleust werden.
  function h(tag, attrs, ...kids) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (k === 'class') el.className = v;
      else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else if (v === true) el.setAttribute(k, '');
      else if (v !== false && v != null) el.setAttribute(k, v);
    }
    for (const kid of kids.flat()) {
      if (kid == null || kid === false) continue;
      el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
    }
    return el;
  }

  const uid = () =>
    (window.crypto && crypto.randomUUID)
      ? crypto.randomUUID()
      : Date.now().toString(36) + Math.random().toString(36).slice(2, 10);

  const todayStr = () => {
    const d = new Date();
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  };
  const fmtDate = s => {
    const [y, m, d] = s.split('-').map(Number);
    return new Date(y, m - 1, d).toLocaleDateString('de-DE', {
      weekday: 'short', day: '2-digit', month: '2-digit', year: 'numeric'
    });
  };
  const fmtShort = s => { const [, m, d] = s.split('-'); return `${d}.${m}.`; };
  const toNum = v => {
    const n = parseFloat(String(v).replace(',', '.'));
    return Number.isFinite(n) ? n : null;
  };
  const fmtNum = n => String(Math.round(n * 100) / 100).replace('.', ',');
  const normName = s => s.trim().toLowerCase();

  let toastTimer = null;
  function toast(msg) {
    const t = $('#toast');
    t.textContent = msg;
    t.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.remove('show'), 2400);
  }

  /* ---------- Zustand ---------- */
  let workouts = [];          // alle gespeicherten Trainings (neueste zuerst)
  let currentTab = 'train';
  let progressExercise = '';  // gewählte Übung im Fortschritt-Tab
  let progressMetric = 'max'; // 'max' oder 'e1rm'

  const DRAFT_KEY = 'lift-tracker-draft';
  const newDraft = () => ({ id: uid(), date: todayStr(), exercises: [] });
  function loadDraft() {
    try {
      const d = JSON.parse(localStorage.getItem(DRAFT_KEY));
      if (d && typeof d.id === 'string' && Array.isArray(d.exercises)) return d;
    } catch (e) { /* kaputter Entwurf → neu anfangen */ }
    return newDraft();
  }
  let draft = loadDraft();
  function saveDraft() {
    try { localStorage.setItem(DRAFT_KEY, JSON.stringify(draft)); } catch (e) { /* egal */ }
  }

  async function refresh() { workouts = await Storage.getWorkouts(); }

  const exerciseNames = () => {
    const seen = new Map();
    for (const w of workouts) for (const ex of w.exercises) {
      const k = normName(ex.name);
      if (!seen.has(k)) seen.set(k, ex.name);
    }
    return [...seen.values()].sort((a, b) => a.localeCompare(b, 'de'));
  };

  // Letztes gespeichertes Training mit dieser Übung
  function lastPerformed(name) {
    const key = normName(name);
    for (const w of workouts) {
      const ex = w.exercises.find(e => normName(e.name) === key);
      if (ex && ex.sets.length) return { date: w.date, sets: ex.sets };
    }
    return null;
  }

  // "3× 100 kg × 5 · 1× 100 kg × 4"
  function summarize(sets) {
    const parts = [];
    for (const s of sets) {
      const label = `${fmtNum(s.weight)} kg × ${s.reps}`;
      const last = parts[parts.length - 1];
      if (last && last.label === label) last.n++;
      else parts.push({ label, n: 1 });
    }
    return parts.map(p => `${p.n}× ${p.label}`).join(' · ');
  }

  const e1rm = (weight, reps) => weight * (1 + reps / 30); // Epley-Formel

  /* ---------- Pausentimer ---------- */
  let timerEnd = 0;
  let timerInt = null;
  let audioCtx = null;

  function startTimer(seconds) {
    try { // Ton muss durch eine Berührung "freigeschaltet" werden – das passiert hier
      audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
      if (audioCtx.resume) audioCtx.resume();
    } catch (e) { /* kein Ton möglich */ }
    timerEnd = Date.now() + seconds * 1000;
    $('#timer').hidden = false;
    clearInterval(timerInt);
    timerInt = setInterval(tick, 250);
    tick();
  }
  function tick() {
    const left = Math.ceil((timerEnd - Date.now()) / 1000);
    if (left <= 0) { stopTimer(true); return; }
    $('#timerText').textContent = `${Math.floor(left / 60)}:${pad(left % 60)}`;
  }
  function stopTimer(finished) {
    clearInterval(timerInt);
    timerInt = null;
    $('#timer').hidden = true;
    if (finished) {
      beep();
      if (navigator.vibrate) navigator.vibrate([200, 100, 200]);
      toast('Pause vorbei – weiter geht’s!');
    }
  }
  function beep() {
    try {
      if (!audioCtx) return;
      const o = audioCtx.createOscillator();
      const g = audioCtx.createGain();
      o.connect(g); g.connect(audioCtx.destination);
      o.frequency.value = 880;
      g.gain.setValueAtTime(0.2, audioCtx.currentTime);
      o.start();
      o.stop(audioCtx.currentTime + 0.4);
    } catch (e) { /* egal */ }
  }
  $('#timerStop').addEventListener('click', () => stopTimer(false));
  $('#timerAdd').addEventListener('click', () => { timerEnd += 15000; tick(); });
  // Im Hintergrund wird der Intervall gebremst → beim Zurückkehren sofort prüfen
  document.addEventListener('visibilitychange', () => { if (timerInt) tick(); });

  /* ---------- Tab: Training ---------- */
  function addExercise(name) {
    const last = lastPerformed(name);
    const first = last ? last.sets[0] : { weight: '', reps: '' };
    draft.exercises.push({ name, sets: [{ weight: first.weight, reps: first.reps }] });
    saveDraft();
    renderTrain();
  }

  function exerciseCard(ex, i) {
    const last = lastPerformed(ex.name);
    const card = h('div', { class: 'card' });
    card.append(h('div', { class: 'row between' },
      h('h2', {}, ex.name),
      h('button', {
        class: 'icon', type: 'button', 'aria-label': 'Übung entfernen',
        onclick: () => {
          if (confirm(`„${ex.name}“ aus diesem Training entfernen?`)) {
            draft.exercises.splice(i, 1); saveDraft(); renderTrain();
          }
        }
      }, '✕')));
    if (last) card.append(h('p', { class: 'hint' }, `Letztes Mal (${fmtShort(last.date)}): ${summarize(last.sets)}`));

    ex.sets.forEach((s, j) => {
      card.append(h('div', { class: 'setrow' },
        h('span', { class: 'idx' }, j + 1),
        h('input', {
          type: 'number', inputmode: 'decimal', step: 'any', min: '0', placeholder: 'kg',
          value: s.weight, 'aria-label': `Satz ${j + 1} Gewicht in kg`,
          oninput: e => { s.weight = e.target.value; saveDraft(); }
        }),
        h('span', { class: 'unit' }, 'kg ×'),
        h('input', {
          type: 'number', inputmode: 'numeric', step: '1', min: '0', placeholder: 'Wdh.',
          value: s.reps, 'aria-label': `Satz ${j + 1} Wiederholungen`,
          oninput: e => { s.reps = e.target.value; saveDraft(); }
        }),
        h('button', {
          class: 'icon', type: 'button', 'aria-label': `Satz ${j + 1} entfernen`,
          onclick: () => { ex.sets.splice(j, 1); saveDraft(); renderTrain(); }
        }, '−')));
    });

    card.append(h('button', {
      class: 'btn', type: 'button',
      onclick: () => {
        const prev = ex.sets[ex.sets.length - 1] || (last && last.sets[0]) || { weight: '', reps: '' };
        ex.sets.push({ weight: prev.weight, reps: prev.reps });
        saveDraft(); renderTrain();
      }
    }, '+ Satz'));
    return card;
  }

  function timerCard() {
    return h('div', { class: 'card' },
      h('h3', {}, 'Pausentimer'),
      h('div', { class: 'chips' },
        [60, 90, 120, 180, 300].map(sec =>
          h('button', { class: 'btn', type: 'button', onclick: () => startTimer(sec) },
            sec < 120 ? `${sec} s` : `${sec / 60} min`))));
  }

  async function finishWorkout() {
    const exercises = [];
    for (const ex of draft.exercises) {
      const sets = [];
      for (const s of ex.sets) {
        const reps = toNum(s.reps);
        const weight = toNum(s.weight) ?? 0; // leer = Körpergewicht → 0
        if (reps && reps > 0 && weight >= 0) sets.push({ weight, reps });
      }
      if (sets.length) exercises.push({ name: ex.name, sets });
    }
    if (!exercises.length) { toast('Trage mindestens einen Satz mit Wiederholungen ein.'); return; }
    await Storage.saveWorkout({ id: draft.id, date: draft.date, exercises });
    draft = newDraft();
    saveDraft();
    await refresh();
    toast('Training gespeichert ✓');
    show('history');
  }

  function discardDraft() {
    if (!draft.exercises.length || confirm('Aktuelles Training wirklich verwerfen?')) {
      draft = newDraft(); saveDraft(); renderTrain();
    }
  }

  function renderTrain() {
    const v = $('#view');
    v.replaceChildren();

    v.append(h('div', { class: 'card' },
      h('label', { class: 'row' }, 'Datum',
        h('input', {
          type: 'date', value: draft.date,
          onchange: e => { draft.date = e.target.value || todayStr(); saveDraft(); }
        }))));

    draft.exercises.forEach((ex, i) => v.append(exerciseCard(ex, i)));

    const input = h('input', {
      type: 'text', list: 'exlist', placeholder: 'Übung, z. B. Kniebeuge',
      autocomplete: 'off', autocapitalize: 'words', enterkeyhint: 'done', 'aria-label': 'Übungsname'
    });
    const add = () => {
      const name = input.value.trim().slice(0, 80);
      if (name) addExercise(name);
    };
    input.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); add(); } });
    v.append(h('div', { class: 'card' },
      h('h3', {}, 'Übung hinzufügen'),
      h('div', { class: 'row' }, input, h('button', { class: 'btn primary', type: 'button', onclick: add }, 'Hinzufügen')),
      h('datalist', { id: 'exlist' }, exerciseNames().map(n => h('option', { value: n })))));

    v.append(timerCard());

    v.append(h('div', { class: 'actions' },
      h('button', { class: 'btn primary big', type: 'button', disabled: !draft.exercises.length, onclick: finishWorkout }, 'Training speichern'),
      draft.exercises.length ? h('button', { class: 'btn ghost', type: 'button', onclick: discardDraft }, 'Verwerfen') : null));
  }

  /* ---------- Tab: Verlauf ---------- */
  function repeatWorkout(w) {
    if (draft.exercises.length && !confirm('Das aktuelle, noch nicht gespeicherte Training wird ersetzt. Fortfahren?')) return;
    draft = {
      id: uid(), date: todayStr(),
      exercises: w.exercises.map(ex => ({ name: ex.name, sets: ex.sets.map(s => ({ weight: s.weight, reps: s.reps })) }))
    };
    saveDraft();
    show('train');
    toast('Training als Vorlage geladen');
  }

  function renderHistory() {
    const v = $('#view');
    v.replaceChildren();
    if (!workouts.length) {
      v.append(h('p', { class: 'empty' }, 'Noch keine Trainings gespeichert.'));
      return;
    }
    for (const w of workouts) {
      v.append(h('div', { class: 'card wk' },
        h('div', { class: 'date' }, fmtDate(w.date)),
        h('ul', {}, w.exercises.map(ex => h('li', {}, h('b', {}, ex.name), h('span', {}, summarize(ex.sets))))),
        h('div', { class: 'btns' },
          h('button', { class: 'btn small', type: 'button', onclick: () => repeatWorkout(w) }, 'Wiederholen'),
          h('button', {
            class: 'btn small danger', type: 'button',
            onclick: async () => {
              if (!confirm(`Training vom ${fmtDate(w.date)} löschen?`)) return;
              await Storage.deleteWorkout(w.id);
              await refresh();
              renderHistory();
            }
          }, 'Löschen'))));
    }
  }

  /* ---------- Tab: Fortschritt ---------- */
  const SVG_NS = 'http://www.w3.org/2000/svg';
  function svg(tag, attrs, text) {
    const el = document.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs || {})) el.setAttribute(k, v);
    if (text != null) el.textContent = text;
    return el;
  }

  function seriesFor(name) {
    const key = normName(name);
    const pts = [];
    for (const w of [...workouts].reverse()) { // älteste zuerst
      const ex = w.exercises.find(e => normName(e.name) === key);
      if (!ex) continue;
      let max = 0, best = 0;
      for (const s of ex.sets) {
        max = Math.max(max, s.weight);
        best = Math.max(best, e1rm(s.weight, s.reps));
      }
      pts.push({ date: w.date, max, e1rm: best });
    }
    return pts;
  }

  function chart(points, metric) {
    const W = 320, H = 200, L = 40, R = 14, T = 14, B = 26;
    const vals = points.map(p => p[metric]);
    let lo = Math.min(...vals), hi = Math.max(...vals);
    if (hi === lo) { lo -= 1; hi += 1; }
    const pad5 = (hi - lo) * 0.08; lo -= pad5; hi += pad5;
    const x = i => points.length === 1 ? (L + (W - L - R) / 2) : L + i * (W - L - R) / (points.length - 1);
    const y = val => T + (hi - val) / (hi - lo) * (H - T - B);

    const s = svg('svg', { class: 'chart', viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': 'Verlaufsdiagramm' });
    for (const val of [lo + pad5, (lo + hi) / 2, hi - pad5]) {
      s.append(svg('line', { class: 'grid', x1: L, x2: W - R, y1: y(val), y2: y(val) }));
      s.append(svg('text', { class: 'axis', x: L - 6, y: y(val) + 3, 'text-anchor': 'end' }, fmtNum(Math.round(val * 10) / 10)));
    }
    s.append(svg('text', { class: 'axis', x: L, y: H - 6, 'text-anchor': 'start' }, fmtShort(points[0].date)));
    if (points.length > 1) {
      s.append(svg('text', { class: 'axis', x: W - R, y: H - 6, 'text-anchor': 'end' }, fmtShort(points[points.length - 1].date)));
      s.append(svg('polyline', { class: 'line', points: points.map((p, i) => `${x(i)},${y(p[metric])}`).join(' ') }));
    }
    points.forEach((p, i) => {
      const dot = svg('circle', { class: 'dot', cx: x(i), cy: y(p[metric]), r: 4 });
      dot.append(svg('title', {}, `${fmtShort(p.date)}: ${fmtNum(Math.round(p[metric] * 10) / 10)} kg`));
      s.append(dot);
    });
    return s;
  }

  function renderProgress() {
    const v = $('#view');
    v.replaceChildren();
    const names = exerciseNames();
    if (!names.length) {
      v.append(h('p', { class: 'empty' }, 'Sobald du Trainings gespeichert hast, siehst du hier deinen Fortschritt.'));
      return;
    }
    if (!names.some(n => normName(n) === normName(progressExercise))) progressExercise = names[0];

    const select = h('select', {
      'aria-label': 'Übung wählen',
      onchange: e => { progressExercise = e.target.value; renderProgress(); }
    }, names.map(n => h('option', { value: n, selected: normName(n) === normName(progressExercise) }, n)));

    const pts = seriesFor(progressExercise);
    const card = h('div', { class: 'card' }, select,
      h('div', { class: 'seg' },
        h('button', { class: 'btn' + (progressMetric === 'max' ? ' active' : ''), type: 'button', onclick: () => { progressMetric = 'max'; renderProgress(); } }, 'Max. Gewicht'),
        h('button', { class: 'btn' + (progressMetric === 'e1rm' ? ' active' : ''), type: 'button', onclick: () => { progressMetric = 'e1rm'; renderProgress(); } }, 'Geschätztes 1RM')));

    if (pts.length) {
      card.append(chart(pts, progressMetric));
      const bestMax = Math.max(...pts.map(p => p.max));
      const bestE = Math.max(...pts.map(p => p.e1rm));
      card.append(h('div', { class: 'stats' },
        h('div', { class: 'stat' }, h('small', {}, 'Bestes Gewicht'), h('b', {}, `${fmtNum(bestMax)} kg`)),
        h('div', { class: 'stat' }, h('small', {}, 'Bestes geschätztes 1RM'), h('b', {}, `${fmtNum(Math.round(bestE * 10) / 10)} kg`)),
        h('div', { class: 'stat' }, h('small', {}, 'Trainings'), h('b', {}, pts.length))));
      card.append(h('p', { class: 'hint' }, 'Das geschätzte 1RM (Einwiederholungsmaximum) wird aus Gewicht und Wiederholungen berechnet (Epley-Formel) und ist nur ein Richtwert.'));
    }
    v.append(card);
  }

  /* ---------- Tab: Mehr (Backup, Einstellungen) ---------- */
  async function doExport() {
    const data = await Storage.exportAll();
    const name = `lift-tracker-${todayStr()}.json`;
    const file = new File([JSON.stringify(data, null, 2)], name, { type: 'application/json' });
    // iPhone: Teilen-Menü (z. B. "In Dateien sichern"); sonst normaler Download
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      try { await navigator.share({ files: [file], title: name }); return; }
      catch (e) { if (e && e.name === 'AbortError') return; }
    }
    const url = URL.createObjectURL(file);
    const a = h('a', { href: url, download: name });
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  }

  async function doImport(file) {
    try {
      const data = JSON.parse(await file.text());
      const n = await Storage.importAll(data);
      await refresh();
      toast(`${n} Training${n === 1 ? '' : 'e'} importiert ✓`);
      renderSettings();
    } catch (e) {
      alert('Import fehlgeschlagen: ' + (e && e.message ? e.message : e));
    }
  }

  function renderSettings() {
    const v = $('#view');
    v.replaceChildren();
    const fileInput = h('input', {
      type: 'file', accept: '.json,application/json', hidden: true,
      onchange: e => { const f = e.target.files[0]; if (f) doImport(f); e.target.value = ''; }
    });

    v.append(h('div', { class: 'card' },
      h('h3', {}, 'Backup'),
      h('p', { class: 'hint' }, `${workouts.length} Training${workouts.length === 1 ? '' : 's'} gespeichert – nur auf diesem Gerät. Sichere sie regelmäßig, z. B. einmal im Monat in iCloud Drive.`),
      h('div', { class: 'actions' },
        h('button', { class: 'btn primary', type: 'button', onclick: doExport }, 'Daten exportieren'),
        h('button', { class: 'btn', type: 'button', onclick: () => fileInput.click() }, 'Daten importieren'),
        fileInput)));

    v.append(h('div', { class: 'card' },
      h('h3', {}, 'Auf dem iPhone installieren'),
      h('p', { class: 'hint' }, 'In Safari: Teilen-Symbol → „Zum Home-Bildschirm“. Danach einmal mit Internet öffnen – ab dann läuft die App auch offline.')));

    const persistLine = h('p', { class: 'hint' }, 'Speicherschutz: wird geprüft …');
    v.append(h('div', { class: 'card' }, h('h3', {}, 'Speicher'), persistLine));
    if (navigator.storage && navigator.storage.persisted) {
      navigator.storage.persisted().then(p => {
        persistLine.textContent = p
          ? 'Speicherschutz: aktiv – der Browser löscht die Daten nicht automatisch.'
          : 'Speicherschutz: nicht garantiert. Mach deshalb regelmäßig ein Backup.';
      });
    } else {
      persistLine.textContent = 'Speicherschutz: wird von diesem Browser nicht gemeldet. Mach regelmäßig ein Backup.';
    }

    v.append(h('div', { class: 'card' },
      h('h3', {}, 'Gefahrenzone'),
      h('button', {
        class: 'btn danger', type: 'button',
        onclick: async () => {
          if (!confirm('ALLE gespeicherten Trainings unwiderruflich löschen?')) return;
          if (!confirm('Wirklich sicher? Ohne Backup sind die Daten weg.')) return;
          await Storage.deleteAll();
          await refresh();
          toast('Alle Daten gelöscht');
          renderSettings();
        }
      }, 'Alle Daten löschen')));
  }

  /* ---------- Navigation ---------- */
  const TITLES = { train: 'Training', history: 'Verlauf', progress: 'Fortschritt', settings: 'Mehr' };
  const RENDER = { train: renderTrain, history: renderHistory, progress: renderProgress, settings: renderSettings };

  function show(tab) {
    currentTab = tab;
    $('#title').textContent = TITLES[tab];
    document.querySelectorAll('#tabs button').forEach(b => b.classList.toggle('active', b.dataset.tab === tab));
    RENDER[tab]();
    window.scrollTo(0, 0);
  }
  document.querySelectorAll('#tabs button').forEach(b => b.addEventListener('click', () => show(b.dataset.tab)));

  /* ---------- Start ---------- */
  (async function init() {
    try {
      await refresh();
    } catch (e) {
      alert('Der lokale Speicher ist nicht verfügbar (privater Modus?). Die App kann Daten so nicht speichern.');
    }
    show('train');
    Storage.requestPersistence();

    if ('serviceWorker' in navigator) {
      // Wenn eine neue Version übernimmt, einmal neu laden (Entwurf bleibt erhalten).
      const hadController = !!navigator.serviceWorker.controller;
      let reloading = false;
      navigator.serviceWorker.addEventListener('controllerchange', () => {
        if (hadController && !reloading) { reloading = true; location.reload(); }
      });
      navigator.serviceWorker.register('sw.js').catch(err => console.warn('Service Worker:', err));
    }
  })();
})();
