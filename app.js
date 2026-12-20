/* app.js – Oberfläche und Logik. Daten laufen ausschließlich über `Storage` (storage.js). */
(() => {
  'use strict';

  const { CATEGORIES, DEFAULT_CATEGORY, cleanName, normKey, exKey } = Storage;

  /* ---------- Service Worker (Offline + Updates) ---------- */
  // Muss GANZ am Anfang stehen, bevor irgendetwas asynchron wartet: Sonst kann eine neue
  // Version schon übernehmen, bevor der Hörer da ist, und die App bliebe auf dem alten Stand.
  if ('serviceWorker' in navigator) {
    const hadController = !!navigator.serviceWorker.controller;
    let reloading = false;
    // Wenn eine neue Version übernimmt, einmal neu laden (der Entwurf bleibt erhalten).
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (hadController && !reloading) { reloading = true; location.reload(); }
    });
    navigator.serviceWorker.register('sw.js').catch(err => console.warn('Service Worker:', err));
  }

  /* ---------- Installierte App: Zoomen abschalten ---------- */
  // Nur wenn die Seite als App vom Home-Bildschirm läuft. Im normalen Browser bleibt Zoomen
  // möglich (wichtig für Barrierefreiheit und am PC).
  const isStandalone = window.navigator.standalone === true ||
    (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches);
  if (isStandalone) {
    document.documentElement.classList.add('standalone'); // CSS: touch-action sperrt Pinch- und Doppeltipp-Zoom
    const viewport = document.querySelector('meta[name=viewport]');
    if (viewport) viewport.setAttribute('content', 'width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no, viewport-fit=cover');
    // iOS ignoriert das Viewport-Verbot teilweise → Pinch-Gesten zusätzlich abfangen
    ['gesturestart', 'gesturechange', 'gestureend'].forEach(type =>
      document.addEventListener(type, e => e.preventDefault(), { passive: false }));
  }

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

  // Arten eines Satzes. "normal" ist der Standard und wird nicht extra gespeichert.
  const SET_TYPES = {
    normal:  { label: 'Normal',  letter: '',  desc: 'Ein ganz normaler Arbeitssatz' },
    warmup:  { label: 'Warm-up', letter: 'W', desc: 'Leichter Aufwärmsatz – zählt nicht im Fortschritt' },
    drop:    { label: 'Drop-Set', letter: 'D', desc: 'Direkt mit weniger Gewicht weitermachen' }
  };
  const RPE_VALUES = [6, 6.5, 7, 7.5, 8, 8.5, 9, 9.5, 10];
  const RPE_SSJ = 11; // Super Saiyan Mode: über das Muskelversagen hinaus
  const rpeText = v => v === RPE_SSJ ? '11 ⚡' : fmtNum(v);

  let toastTimer = null;
  function toast(msg) {
    const t = $('#toast');
    t.textContent = msg;
    t.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.remove('show'), 2600);
  }

  // Abstand zwischen zwei Wörtern (Anzahl nötiger Buchstaben-Änderungen) – erkennt Tippfehler
  function editDistance(a, b) {
    if (!a.length) return b.length;
    if (!b.length) return a.length;
    let prev2 = null;
    let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
    for (let i = 1; i <= a.length; i++) {
      const cur = [i];
      for (let j = 1; j <= b.length; j++) {
        let v = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
        // zwei vertauschte Nachbarbuchstaben ("ie" ↔ "ei") zählen nur als ein Fehler
        if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) v = Math.min(v, prev2[j - 2] + 1);
        cur[j] = v;
      }
      prev2 = prev;
      prev = cur;
    }
    return prev[b.length];
  }

  /* ---------- Zustand ---------- */
  let workouts = [];           // alle gespeicherten Trainings (neueste zuerst)
  let exercises = [];          // Übungskatalog (alphabetisch)
  let exById = new Map();
  let progressExerciseId = ''; // gewählte Übung im Fortschritt-Tab
  let progressMetric = 'max';  // 'max' oder 'e1rm'
  let undoSnapshot = null;     // Kopie des Trainings, das gerade abgebrochen wurde
  let undoTimer = null;
  const UNDO_MS = 8000;        // so lange bleibt "Rückgängig" sichtbar

  const LASTCAT_KEY = 'lift-tracker-lastcat';
  const lastCategory = () => {
    try { const c = localStorage.getItem(LASTCAT_KEY); if (CATEGORIES.includes(c)) return c; } catch (e) { /* egal */ }
    return CATEGORIES[0];
  };

  const DRAFT_KEY = 'lift-tracker-draft';
  const newDraft = () => ({ id: Storage.newId(), date: todayStr(), exercises: [] });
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

  async function refresh() {
    [workouts, exercises] = await Promise.all([Storage.getWorkouts(), Storage.getExercises()]);
    exercises.sort((a, b) => a.name.localeCompare(b.name, 'de') || (a.gym || '').localeCompare(b.gym || '', 'de')); // gleicher Name: Standard zuerst
    exById = new Map(exercises.map(e => [e.id, e]));
  }

  const exName = id => (exById.get(id) || { name: '(gelöscht)' }).name;
  const exCategory = id => (exById.get(id) || { category: DEFAULT_CATEGORY }).category;
  const exGym = id => (exById.get(id) || {}).gym || '';

  // Gym: leer = Standard (überall). Das gewählte Gym gehört zum laufenden Training (draft.gym).
  const activeGym = () => cleanName(draft.gym || '');
  // Standard (kein Gym gewählt) zeigt alle Übungen; ein gewähltes Gym zeigt Standard-Übungen + die dieses Gyms
  const inScope = e => !activeGym() || !e.gym || normKey(e.gym) === normKey(activeGym());
  const withGym = e => e.gym ? `${e.name} · ${e.gym}` : e.name;                // Anzeigename mit Gym
  const gymList = () => {
    const names = new Map();
    for (const e of exercises) if (e.gym) names.set(normKey(e.gym), e.gym);
    const a = activeGym();
    if (a) names.set(normKey(a), a);
    return [...names.values()].sort((x, y) => x.localeCompare(y, 'de'));
  };
  // Farben der Gyms: automatisch vergeben (jedes neue Gym bekommt eine noch freie Farbe), später änderbar
  const GYM_COLORS = ['#38bdf8', '#4ade80', '#f472b6', '#a78bfa', '#facc15', '#2dd4bf', '#fb7185'];
  const GYMCOLOR_KEY = 'lift-tracker-gymcolors';
  let gymColors = (() => { try { return JSON.parse(localStorage.getItem(GYMCOLOR_KEY)) || {}; } catch (e) { return {}; } })();
  const saveGymColors = () => { try { localStorage.setItem(GYMCOLOR_KEY, JSON.stringify(gymColors)); } catch (e) { /* egal */ } };
  function gymColor(name) {
    const k = normKey(name);
    if (!gymColors[k]) {
      const used = new Set(Object.values(gymColors));
      gymColors[k] = GYM_COLORS.find(c => !used.has(c)) || GYM_COLORS[Object.keys(gymColors).length % GYM_COLORS.length];
      saveGymColors();
    }
    return gymColors[k];
  }
  const gymTag = name => {
    if (!name) return h('span', { class: 'tag gym std' }, 'Standard');
    const c = gymColor(name);
    return h('span', { class: 'tag gym', style: `color:${c};background:${c}26;box-shadow:inset 0 0 0 1px ${c}66` }, name);
  };
  // Kleine Schilder: Kategorie und Gym (ohne Gym steht dort "Standard")
  const exTags = e => [
    h('span', { class: 'tag' }, e.category || DEFAULT_CATEGORY),
    gymTag(e.gym)
  ];

  // Alle Sätze einer Übung in einem Training
  const setsOf = (w, id) => w.exercises.filter(e => e.exerciseId === id).flatMap(e => e.sets);

  // Letztes gespeichertes Training mit dieser Übung
  function lastPerformed(id) {
    for (const w of workouts) {
      const sets = setsOf(w, id);
      if (sets.length) return { date: w.date, sets };
    }
    return null;
  }

  // "3× 100 kg × 5 · 1× 100 kg × 4"
  function setLabel(s) {
    const t = SET_TYPES[s.type];
    const prefix = t && t.letter ? `${t.letter} ` : '';
    const rpe = s.rpe != null ? ` (RPE ${rpeText(s.rpe)})` : '';
    return `${prefix}${fmtNum(s.weight)} kg × ${s.reps}${rpe}`;
  }
  function summarize(sets) {
    const parts = [];
    for (const s of sets) {
      const label = setLabel(s);
      const last = parts[parts.length - 1];
      if (last && last.label === label) last.n++;
      else parts.push({ label, n: 1 });
    }
    return parts.map(p => `${p.n}× ${p.label}`).join(' · ');
  }

  // Erster "richtiger" Satz (Aufwärmsätze überspringen) – dient als Vorbelegung
  const firstWorkingSet = sets => sets.find(s => s.type !== 'warmup') || sets[0];

  const e1rm = (weight, reps) => weight * (1 + reps / 30); // Epley-Formel

  /* ---------- Übungen anlegen ---------- */

  // Liefert die Übung zum Namen: vorhandene (auch bei anderer Schreibweise) oder eine neue.
  async function ensureExercise(name, category) {
    const clean = cleanName(name);
    const key = normKey(clean);
    const existing = exercises.find(e => !e.gym && normKey(e.name) === key);
    if (existing) return existing.id;
    const ex = { id: Storage.newId(), name: clean, category: CATEGORIES.includes(category) ? category : DEFAULT_CATEGORY };
    await Storage.saveExercise(ex);
    await refresh();
    return ex.id;
  }

  // Eigene Rückfrage mit frei benennbaren Buttons (das Browser-confirm() erlaubt nur "OK/Abbrechen").
  // Antwort: true = erste Wahl, false = zweite Wahl (auch beim Wegtippen daneben).
  function choose(title, text, yesLabel, noLabel) {
    return new Promise(resolve => {
      let answer = false;
      const dlg = h('dialog', { class: 'dlg' },
        h('h2', {}, title),
        h('p', { class: 'hint' }, text),
        h('button', { class: 'btn primary', type: 'button', onclick: () => { answer = true; dlg.close(); } }, yesLabel),
        h('button', { class: 'btn ghost', type: 'button', onclick: () => { answer = false; dlg.close(); } }, noLabel));
      dlg.addEventListener('close', () => { dlg.remove(); resolve(answer); });
      document.body.append(dlg);
      dlg.showModal();
    });
  }

  // Notiz bearbeiten (mehrzeilig). Gibt den neuen Text zurück, oder null bei "Schließen".
  function askNote(title, hint, value, canDelete) {
    return new Promise(resolve => {
      let answer = null;
      const area = h('textarea', { rows: '4', maxlength: '300', placeholder: hint, 'aria-label': title }, value || '');
      const dlg = h('dialog', { class: 'dlg' },
        h('h2', {}, title), area,
        h('button', { class: 'btn primary', type: 'button', onclick: () => { answer = area.value; dlg.close(); } }, 'Speichern'),
        canDelete ? h('button', { class: 'btn danger', type: 'button', onclick: () => { answer = ''; dlg.close(); } }, 'Notiz löschen') : null,
        h('button', { class: 'btn ghost', type: 'button', onclick: () => dlg.close() }, 'Schließen'));
      dlg.addEventListener('close', () => { dlg.remove(); resolve(answer); });
      document.body.append(dlg);
      dlg.showModal();
    });
  }
  async function editExerciseNote(id) {
    const e = exById.get(id);
    if (!e) return;
    const text = await askNote(`Notiz: ${e.name}`, 'z. B. Sitz auf Stufe 4, Rückenlehne 2', e.note || '', !!e.note);
    if (text == null) return;
    await Storage.saveExercise({ ...e, note: text });
    await refresh();
    renderTrain();
  }

  // Eigene Texteingabe (window.prompt ist in installierten iPhone-Apps unzuverlässig)
  function askText(title, placeholder, value) {
    return new Promise(resolve => {
      let answer = '';
      const input = h('input', { type: 'text', value: value || '', placeholder, maxlength: '60', autocapitalize: 'words', autocomplete: 'off', enterkeyhint: 'done', 'aria-label': title });
      const ok = () => { answer = input.value; dlg.close(); };
      const dlg = h('dialog', { class: 'dlg' },
        h('h2', {}, title), input,
        h('button', { class: 'btn primary', type: 'button', onclick: ok }, 'Übernehmen'),
        h('button', { class: 'btn ghost', type: 'button', onclick: () => dlg.close() }, 'Abbrechen'));
      input.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); ok(); } });
      dlg.addEventListener('close', () => { dlg.remove(); resolve(answer); });
      document.body.append(dlg);
      dlg.showModal();
    });
  }

  // Neue Übung aus dem Formular: schützt vor Doppelungen und Tippfehlern.
  async function createExercise(rawName, category) {
    const name = cleanName(rawName);
    if (!name) { toast('Bitte einen Namen eingeben.'); return null; }
    const gym = activeGym();
    const key = normKey(name);

    // Gleicher Name im gleichen Gym (bzw. beide Standard) = dieselbe Übung
    const same = exercises.find(e => exKey(e) === exKey({ name, gym }));
    if (same) {
      toast(`„${withGym(same)}“ gab es schon (${same.category}) – die vorhandene Übung wird verwendet.`);
      return same.id;
    }
    // Ähnlicher Name (Tippfehler?) – nur innerhalb desselben Gyms prüfen
    if (key.length >= 4) {
      const limit = key.length >= 9 ? 2 : 1;
      const similar = exercises.find(e => {
        if (normKey(e.gym) !== normKey(gym)) return false;
        const k = normKey(e.name);
        return Math.min(k.length, key.length) >= 4 && editDistance(k, key) <= limit;
      });
      if (similar && await choose(
        'Ähnliche Übung gefunden',
        `Es gibt schon „${withGym(similar)}“ (${similar.category}). Meinst du die?`,
        `Ja, „${withGym(similar)}“ verwenden`,
        `Nein, „${name}“ neu anlegen`)) {
        return similar.id;
      }
    }
    const ex = { id: Storage.newId(), name, category };
    if (gym) ex.gym = gym;
    await Storage.saveExercise(ex);
    await refresh();
    return ex.id;
  }

  /* ---------- Suche nach Übungen ---------- */

  // Findet Übungen zu einem Suchtext. Alle Wörter der Eingabe müssen passen:
  //  - Wortanfang ("press" findet "Incline Bench Press")   → bester Treffer
  //  - irgendwo im Namen                                   → guter Treffer
  //  - kleiner Tippfehler ("inclien" findet "Incline")     → schwächerer Treffer
  function searchExercises(query) {
    const tokens = query.trim().split(/\s+/).map(normKey).filter(Boolean);
    if (!tokens.length) return [];
    const scored = [];
    for (const e of exercises.filter(inScope)) {
      const key = normKey(e.name);
      const words = e.name.split(/[\s\-_.\/()]+/).map(normKey).filter(Boolean);
      let score = 0;
      let ok = true;
      for (const t of tokens) {
        if (words.some(w => w.startsWith(t))) continue;
        if (key.includes(t)) { score += 2; continue; }
        const limit = t.length >= 8 ? 2 : 1;
        if (t.length >= 4 && words.some(w => Math.min(editDistance(t, w), editDistance(t, w.slice(0, t.length))) <= limit)) { score += 3; continue; }
        ok = false;
        break;
      }
      if (ok) {
        if (key.startsWith(tokens.join(''))) score -= 1; // Name beginnt genau mit der Eingabe
        scored.push({ e, score });
      }
    }
    scored.sort((a, b) => a.score - b.score || a.e.name.localeCompare(b.e.name, 'de'));
    return scored.map(x => x.e);
  }

  // Scrollt so, dass `el` nicht hinter der Bildschirmtastatur verschwindet (wichtig auf dem iPhone)
  function keepVisible(el) {
    const vv = window.visualViewport;
    const visibleBottom = vv ? vv.offsetTop + vv.height : window.innerHeight;
    const overflow = el.getBoundingClientRect().bottom - visibleBottom + 12;
    if (overflow > 0) window.scrollBy({ top: overflow, behavior: 'smooth' });
  }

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
  function addExerciseToDraft(id) {
    hideUndo(); // ein neues Training hat begonnen → das abgebrochene nicht mehr zurückholbar
    const last = lastPerformed(id);
    const first = last ? firstWorkingSet(last.sets) : { weight: '', reps: '' };
    draft.exercises.push({ exerciseId: id, sets: [{ weight: first.weight, reps: first.reps }] });
    saveDraft();
    renderTrain();
  }

  // Einfaches Auswahlfenster (Dialog) mit Schließen-Button; Tipp daneben schließt es ebenfalls
  function openSheet(title, ...body) {
    const dlg = h('dialog', { class: 'dlg' },
      h('h2', {}, title), body,
      h('button', { class: 'btn ghost', type: 'button', onclick: () => dlg.close() }, 'Schließen'));
    dlg.addEventListener('close', () => dlg.remove());
    dlg.addEventListener('click', e => { if (e.target === dlg) dlg.close(); });
    document.body.append(dlg);
    dlg.showModal();
    return dlg;
  }

  // Tipp auf die Satznummer: Art des Satzes wählen
  function openSetMenu(ex, j) {
    const s = ex.sets[j];
    const current = SET_TYPES[s.type] ? s.type : 'normal';
    const dlg = openSheet(`Satz ${j + 1}`,
      h('div', { class: 'opts' }, Object.entries(SET_TYPES).map(([key, t]) =>
        h('button', {
          class: 'opt' + (key === current ? ' active' : ''), type: 'button',
          onclick: () => {
            if (key === 'normal') delete s.type; else s.type = key;
            saveDraft(); dlg.close(); renderTrain();
          }
        },
        h('span', { class: 'setbadge t-' + key }, t.letter || 'N'),
        h('span', { class: 'optlabel' }, h('b', {}, t.label), h('small', {}, t.desc))))));
  }

  // Tipp auf "RPE": Anstrengung des Satzes eintragen (6 bis 10, dazu 11 = Super Saiyan Mode)
  function openRpeDialog(s) {
    const dlg = openSheet('RPE – wie hart war der Satz?',
      h('p', { class: 'hint' }, '10 = Muskelversagen, 9 = noch 1 Wiederholung möglich, 8 = noch 2, 7 = noch 3, 6 = noch 4 oder mehr.'),
      h('div', { class: 'rpegrid' }, RPE_VALUES.map(v =>
        h('button', {
          class: 'btn rpeopt' + (s.rpe === v ? ' active' : ''), type: 'button',
          onclick: () => { s.rpe = v; saveDraft(); dlg.close(); renderTrain(); }
        }, fmtNum(v)))),
      h('button', {
        class: 'btn rpeopt ssj' + (s.rpe === RPE_SSJ ? ' active' : ''), type: 'button',
        onclick: () => { s.rpe = RPE_SSJ; saveDraft(); dlg.close(); renderTrain(); }
      }, h('b', null, '11 · Super Saiyan Mode'), h('small', null, 'über das Versagen hinaus')),
      s.rpe != null ? h('button', {
        class: 'btn', type: 'button',
        onclick: () => { delete s.rpe; saveDraft(); dlg.close(); renderTrain(); }
      }, 'RPE entfernen') : null);
  }

  function exerciseCard(ex, i) {
    const last = lastPerformed(ex.exerciseId);
    const name = exName(ex.exerciseId);
    const card = h('div', { class: 'card ex' });
    const exInfo = exById.get(ex.exerciseId) || { category: DEFAULT_CATEGORY };
    card.append(h('div', { class: 'row between' },
      h('div', {}, h('h2', {}, name), ...exTags(exInfo)),
      h('button', {
        class: 'icon', type: 'button', 'aria-label': 'Übung entfernen',
        onclick: () => {
          if (confirm(`Die ganze Übung „${name}“ mit allen ${ex.sets.length} Sätzen aus diesem Training entfernen?`)) {
            draft.exercises.splice(i, 1); saveDraft(); renderTrain();
          }
        }
      }, '✕')));
    if (last) card.append(h('p', { class: 'hint' }, `Letztes Mal (${fmtShort(last.date)}): ${summarize(last.sets)}`));
    card.append(exInfo.note
      ? h('button', { class: 'exnote', type: 'button', onclick: () => editExerciseNote(ex.exerciseId), 'aria-label': 'Notiz bearbeiten' }, '📝 ', exInfo.note)
      : h('button', { class: 'exnote empty', type: 'button', onclick: () => editExerciseNote(ex.exerciseId) }, '＋ Notiz'));

    let workNo = 0; // nur normale Sätze werden durchnummeriert, die anderen zeigen ihren Buchstaben
    ex.sets.forEach((s, j) => {
      const type = SET_TYPES[s.type] ? s.type : 'normal';
      if (type === 'normal') workNo++;
      card.append(h('div', { class: 'setrow' },
        h('button', {
          class: 'setbadge t-' + type, type: 'button',
          'aria-label': `Satz ${j + 1} (${SET_TYPES[type].label}): Typ ändern oder löschen`,
          onclick: () => openSetMenu(ex, j)
        }, type === 'normal' ? String(workNo) : SET_TYPES[type].letter),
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
          class: 'rpebtn' + (s.rpe != null ? ' set' : '') + (s.rpe === RPE_SSJ ? ' ssj' : ''), type: 'button',
          'aria-label': s.rpe != null ? `Satz ${j + 1}: RPE ${s.rpe === RPE_SSJ ? '11, Super Saiyan Mode' : fmtNum(s.rpe)}` : `Satz ${j + 1}: RPE eintragen`,
          onclick: () => openRpeDialog(s)
        }, s.rpe != null ? rpeText(s.rpe) : 'RPE')));
    });

    card.append(h('div', { class: 'row setbtns' },
      h('button', {
        class: 'btn add', type: 'button',
        onclick: () => {
          const prev = ex.sets[ex.sets.length - 1] || (last && firstWorkingSet(last.sets)) || { weight: '', reps: '' };
          ex.sets.push({ weight: prev.weight, reps: prev.reps });
          saveDraft(); renderTrain();
        }
      }, '+ Satz'),
      // Letzten Satz entfernen (mit Rückfrage). Nur sichtbar, wenn mehr als ein Satz da ist;
      // die ganze Übung entfernt man mit dem ✕ oben rechts.
      ex.sets.length > 1 ? h('button', {
        class: 'btn danger', type: 'button',
        onclick: async () => {
          const n = ex.sets.length, s = ex.sets[n - 1];
          const detail = (toNum(s.weight) != null || toNum(s.reps) != null) ? ` (${s.weight === '' ? '–' : s.weight} kg × ${s.reps === '' ? '–' : s.reps})` : '';
          if (!await choose('Letzten Satz löschen?', `Satz ${n}${detail} wird aus diesem Training entfernt.`, 'Ja, Satz löschen', 'Nein, behalten')) return;
          ex.sets.pop(); saveDraft(); renderTrain();
        }
      }, '− Satz') : null));
    return card;
  }

  // Karte "Übung hinzufügen": erst Kategorie, dann Übung aus der Liste (oder neu anlegen)
  function addExerciseCard() {
    const catSel = h('select', { 'aria-label': 'Kategorie' },
      CATEGORIES.map(c => h('option', { value: c, selected: c === lastCategory() }, c)));
    const exSel = h('select', { 'aria-label': 'Übung' });
    const nameIn = h('input', {
      type: 'text', placeholder: 'Name der neuen Übung', maxlength: '60',
      autocapitalize: 'words', autocomplete: 'off', enterkeyhint: 'done', 'aria-label': 'Name der neuen Übung'
    });

    const createNew = async () => {
      const id = await createExercise(nameIn.value, catSel.value);
      if (id) addExerciseToDraft(id);
    };
    const newBox = h('div', { class: 'row newbox', hidden: true },
      nameIn, h('button', { class: 'btn add solid', type: 'button', onclick: createNew }, 'Anlegen'));
    nameIn.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); createNew(); } });

    // --- Suchfeld mit Vorschlägen: Tippen → Liste → Antippen fügt die Übung sofort hinzu
    const searchIn = h('input', {
      type: 'search', placeholder: 'z. B. Incline …', autocomplete: 'off', autocorrect: 'off',
      autocapitalize: 'off', spellcheck: 'false', enterkeyhint: 'search',
      role: 'combobox', 'aria-autocomplete': 'list', 'aria-expanded': 'false', 'aria-label': 'Übung suchen'
    });
    const results = h('div', { class: 'suggest', role: 'listbox', hidden: true });

    const createFromSearch = async text => {
      const id = await createExercise(text, catSel.value);
      if (id) addExerciseToDraft(id);
    };
    const renderSuggestions = () => {
      const text = cleanName(searchIn.value);
      results.replaceChildren();
      if (text) {
        for (const e of searchExercises(text)) {
          results.append(h('button', { class: 'sugg', type: 'button', role: 'option', onclick: () => addExerciseToDraft(e.id) },
            h('span', { class: 'sname' }, e.name), h('span', { class: 'tags' }, ...exTags(e))));
        }
        // Gibt es genau diesen Namen noch nicht, kann man ihn direkt neu anlegen
        if (!exercises.some(e => exKey(e) === exKey({ name: text, gym: activeGym() }))) {
          results.append(h('button', { class: 'sugg new', type: 'button', role: 'option', onclick: () => createFromSearch(text) },
            h('span', { class: 'sname' }, `＋ „${text}“ neu anlegen`), h('span', { class: 'tags' }, ...exTags({ category: catSel.value, gym: activeGym() }))));
        }
      }
      results.hidden = !results.children.length;
      searchIn.setAttribute('aria-expanded', String(!results.hidden));
      if (!results.hidden) keepVisible(results);
    };
    searchIn.addEventListener('input', renderSuggestions);
    searchIn.addEventListener('keydown', e => {
      if (e.key === 'Enter') { e.preventDefault(); const first = results.querySelector('.sugg'); if (first) first.click(); }
      else if (e.key === 'Escape') { searchIn.value = ''; renderSuggestions(); }
    });

    const fillExercises = () => {
      const inCat = exercises.filter(e => e.category === catSel.value && inScope(e));
      exSel.replaceChildren(
        h('option', { value: '' }, inCat.length ? 'Übung wählen …' : 'Noch keine Übungen hier'),
        ...inCat.map(e => h('option', { value: e.id }, withGym(e))),
        h('option', { value: '__new__' }, '＋ Neue Übung anlegen …'));
      exSel.value = '';
      newBox.hidden = true;
    };
    fillExercises();

    // --- Gym: Standard (überall) oder ein bestimmtes Gym; gilt für das laufende Training
    const gymSel = h('select', { 'aria-label': 'Gym' },
      h('option', { value: '' }, 'Standard (überall)'),
      ...gymList().map(g => h('option', { value: g, selected: normKey(g) === normKey(activeGym()) }, g)),
      h('option', { value: '__new__' }, '＋ Neues Gym …'));
    gymSel.addEventListener('change', async () => {
      let value = gymSel.value;
      if (value === '__new__') {
        value = cleanName(await askText('Neues Gym', 'Name des Gyms, z. B. FitnessFirst Paderborn', ''));
        if (!value) { gymSel.value = activeGym(); return; }
        // Gibt es das Gym schon (andere Schreibweise)? Dann dessen Schreibweise nehmen.
        const known = gymList().find(g => normKey(g) === normKey(value));
        if (known) value = known;
      }
      if (value) draft.gym = value; else delete draft.gym;
      saveDraft();
      renderTrain();
    });

    catSel.addEventListener('change', () => {
      try { localStorage.setItem(LASTCAT_KEY, catSel.value); } catch (e) { /* egal */ }
      fillExercises();
      renderSuggestions(); // "neu anlegen in …" zeigt die neue Kategorie
    });
    exSel.addEventListener('change', () => {
      if (exSel.value === '__new__') { newBox.hidden = false; nameIn.focus(); }
      else if (exSel.value) addExerciseToDraft(exSel.value);
    });

    return h('div', { class: 'card addcard' },
      h('label', { class: 'field gymfield' }, 'Gym', gymSel),
      h('label', { class: 'field' }, 'Übung suchen', searchIn),
      results,
      h('div', { class: 'or' }, 'oder aus der Liste wählen'),
      h('label', { class: 'field' }, 'Kategorie', catSel),
      h('label', { class: 'field' }, 'Übung', exSel),
      newBox);
  }

  function timerCard() {
    return h('div', { class: 'card timercard' },
      h('h3', {}, 'Pausentimer'),
      h('div', { class: 'chips' },
        [60, 90, 120, 180, 300].map(sec =>
          h('button', { class: 'btn timer', type: 'button', onclick: () => startTimer(sec) },
            sec < 120 ? `${sec} s` : `${sec / 60} min`))));
  }

  async function finishWorkout() {
    const list = [];
    for (const ex of draft.exercises) {
      const sets = [];
      for (const s of ex.sets) {
        const reps = toNum(s.reps);
        const weight = toNum(s.weight) ?? 0; // leer = Körpergewicht → 0
        if (reps && reps > 0 && weight >= 0) {
          const set = { weight, reps };
          if (s.type && s.type !== 'normal' && SET_TYPES[s.type]) set.type = s.type;
          if (Number.isFinite(s.rpe)) set.rpe = s.rpe;
          sets.push(set);
        }
      }
      if (sets.length && exById.has(ex.exerciseId)) list.push({ exerciseId: ex.exerciseId, sets });
    }
    if (!list.length) { toast('Trage mindestens einen Satz mit Wiederholungen ein.'); return; }
    const wasEditing = !!draft.editing, id = draft.id;
    const workout = { id, date: draft.date, exercises: list };
    const note = cleanName(draft.note || '') ? String(draft.note).trim().slice(0, 500) : '';
    if (note) workout.note = note;
    await Storage.saveWorkout(workout);
    draft = newDraft();
    saveDraft();
    await refresh();
    // Neue Bestleistung in diesem Training?
    const rec = computeRecords().get(id);
    if (rec && rec.size) {
      toast(`🏆 Neue Bestleistung: ${[...rec.keys()].map(exName).join(', ')}`);
    } else {
      toast(wasEditing ? 'Änderungen gespeichert ✓' : 'Training gespeichert ✓');
    }
    show('history');
  }

  // Abbrechen: erst nachfragen, dann leeren – und für kurze Zeit "Rückgängig" anbieten.
  function cancelWorkout() {
    const msg = draft.editing
      ? 'Bearbeitung abbrechen?\n\nDeine Änderungen werden verworfen. Das gespeicherte Training bleibt unverändert.'
      : 'Training abbrechen?\n\nAlles, was du in diesem Training eingetragen hast, wird gelöscht. Es wird nichts gespeichert.';
    if (!confirm(msg)) return;
    undoSnapshot = JSON.parse(JSON.stringify(draft)); // Kopie VOR dem Leeren
    draft = newDraft();
    saveDraft();
    stopTimer(false);
    renderTrain();
    showUndo();
  }

  function showUndo() {
    clearTimeout(undoTimer);
    $('#undo').hidden = false;
    undoTimer = setTimeout(hideUndo, UNDO_MS);
  }

  function hideUndo() {
    clearTimeout(undoTimer);
    undoTimer = null;
    undoSnapshot = null;
    $('#undo').hidden = true;
  }

  function undoCancel() {
    const snapshot = undoSnapshot;
    hideUndo();
    if (!snapshot) return;
    if (draft.exercises.length) { toast('Rückgängig ist nicht mehr möglich.'); return; }
    // Übungen, die inzwischen gelöscht wurden, nicht wiederherstellen
    snapshot.exercises = snapshot.exercises.filter(ex => exById.has(ex.exerciseId));
    draft = snapshot;
    saveDraft();
    show('train');
    toast('Training wiederhergestellt ✓');
  }
  $('#undoBtn').addEventListener('click', undoCancel);

  function renderTrain() {
    const v = $('#view');
    v.replaceChildren();

    const exCount = draft.exercises.length;
    const setCount = draft.exercises.reduce((n, ex) => n + ex.sets.length, 0);
    const summary = exCount
      ? `${exCount} Übung${exCount === 1 ? '' : 'en'} · ${setCount} ${setCount === 1 ? 'Satz' : 'Sätze'}`
      : 'Noch nichts eingetragen';

    // Bereich 1: das Training, das gerade läuft
    v.append(h('section', { class: 'section' },
      h('div', { class: 'section-head' },
        h('div', {},
          h('h2', { class: 'section-title' }, 'Aktuelles Training'),
          h('div', { class: 'section-sub' }, summary))),
      draft.editing ? h('div', { class: 'editbanner' }, `✏️ Du bearbeitest das Training vom ${fmtDate(draft.date)}. Beim Speichern wird es überschrieben.`) : null,
      h('div', { class: 'card' },
        h('label', { class: 'row' }, 'Datum',
          h('input', {
            type: 'date', value: draft.date,
            onchange: e => { draft.date = e.target.value || todayStr(); saveDraft(); }
          })),
        h('textarea', {
          class: 'wknote-in', rows: '2', maxlength: '500', placeholder: 'Notiz zum Training (optional)', 'aria-label': 'Notiz zum Training',
          oninput: e => { draft.note = e.target.value; saveDraft(); }
        }, draft.note || '')),
      exCount
        ? draft.exercises.map((ex, i) => exerciseCard(ex, i))
        : h('div', { class: 'empty-train' }, 'Hier erscheinen deine Übungen.', h('br'), 'Füge unten die erste hinzu.')));

    // Bereich 2: Übung hinzufügen
    v.append(h('section', { class: 'section' },
      h('div', { class: 'section-head' },
        h('div', {},
          h('h2', { class: 'section-title' }, 'Übung hinzufügen'),
          h('div', { class: 'section-sub' }, 'Suchen oder aus der Liste wählen'))),
      addExerciseCard()));

    // Bereich 3: Pause und Abschluss
    v.append(timerCard());
    v.append(h('div', { class: 'actions' },
      h('button', { class: 'btn primary big', type: 'button', disabled: !exCount, onclick: finishWorkout }, draft.editing ? 'Änderungen speichern' : 'Training speichern'),
      exCount ? h('button', { class: 'btn danger small cancel-btn', type: 'button', onclick: cancelWorkout }, draft.editing ? 'Bearbeitung abbrechen' : 'Training abbrechen') : null));
  }

  /* ---------- Tab: Verlauf ---------- */
  function repeatWorkout(w) {
    if (draft.exercises.length && !confirm('Das aktuelle, noch nicht gespeicherte Training wird ersetzt. Fortfahren?')) return;
    hideUndo();
    draft = {
      id: Storage.newId(), date: todayStr(),
      exercises: w.exercises.map(ex => ({ exerciseId: ex.exerciseId, sets: ex.sets.map(s => (s.type ? { weight: s.weight, reps: s.reps, type: s.type } : { weight: s.weight, reps: s.reps })) }))
    };
    saveDraft();
    show('train');
    toast('Training als Vorlage geladen');
  }

  // Gespeichertes Training zum Bearbeiten öffnen: es landet im Tab "Training" und wird beim Speichern überschrieben
  function editWorkout(w) {
    if (draft.exercises.length && !confirm('Das aktuelle, noch nicht gespeicherte Training wird ersetzt. Fortfahren?')) return;
    hideUndo();
    draft = {
      id: w.id, date: w.date, editing: true, note: w.note || '',
      exercises: w.exercises.map(ex => ({ exerciseId: ex.exerciseId, sets: ex.sets.map(s => ({ ...s })) }))
    };
    saveDraft();
    show('train');
    toast('Training zum Bearbeiten geöffnet');
  }

  // Bestleistungen: pro Training und Übung "weight" (neues Bestgewicht) oder "e1rm" (neues geschätztes 1RM).
  // Das allererste Training einer Übung ist keine "Bestleistung". Aufwärmsätze zählen nicht.
  function computeRecords() {
    const best = new Map();   // Übung -> bisher bestes Gewicht / 1RM
    const result = new Map(); // Trainings-ID -> Map(Übungs-ID -> Art)
    for (const w of [...workouts].reverse()) { // älteste zuerst
      for (const ex of w.exercises) {
        const sets = ex.sets.filter(s => s.type !== 'warmup' && s.weight > 0);
        if (!sets.length) continue;
        const max = Math.max(...sets.map(s => s.weight));
        const est = Math.max(...sets.map(s => e1rm(s.weight, s.reps)));
        const b = best.get(ex.exerciseId);
        if (b) {
          const kind = max > b.max ? 'weight' : (est > b.est + 0.01 ? 'e1rm' : null);
          if (kind) {
            if (!result.has(w.id)) result.set(w.id, new Map());
            result.get(w.id).set(ex.exerciseId, kind);
          }
        }
        best.set(ex.exerciseId, { max: Math.max(b ? b.max : 0, max), est: Math.max(b ? b.est : 0, est) });
      }
    }
    return result;
  }

  function renderHistory() {
    const v = $('#view');
    v.replaceChildren();
    if (!workouts.length) {
      v.append(h('p', { class: 'empty' }, 'Noch keine Trainings gespeichert.'));
      return;
    }
    const records = computeRecords();
    for (const w of workouts) {
      const rec = records.get(w.id);
      v.append(h('div', { class: 'card wk' },
        h('div', { class: 'date' }, fmtDate(w.date)),
        w.note ? h('p', { class: 'wknote' }, '📝 ', w.note) : null,
        h('ul', {}, w.exercises.map(ex => h('li', {},
          h('b', {}, exName(ex.exerciseId), ' ', ...exTags(exById.get(ex.exerciseId) || { category: DEFAULT_CATEGORY }),
            rec && rec.has(ex.exerciseId)
              ? h('span', { class: 'pr' }, rec.get(ex.exerciseId) === 'weight' ? '🏆 Bestgewicht' : '🏆 Bestes 1RM')
              : null),
          h('span', {}, summarize(ex.sets))))),
        h('div', { class: 'btns' },
          h('button', { class: 'btn small', type: 'button', onclick: () => editWorkout(w) }, 'Bearbeiten'),
          h('button', { class: 'btn small', type: 'button', onclick: () => repeatWorkout(w) }, 'Wiederholen'),
          h('button', {
            class: 'btn small danger', type: 'button',
            onclick: async () => {
              if (!confirm(`Training vom ${fmtDate(w.date)} löschen?`)) return;
              await Storage.deleteWorkout(w.id);
              if (draft.editing && draft.id === w.id) { draft = newDraft(); saveDraft(); } // Bearbeitung eines gelöschten Trainings beenden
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

  function seriesFor(id) {
    const pts = [];
    for (const w of [...workouts].reverse()) { // älteste zuerst
      const sets = setsOf(w, id).filter(s => s.type !== 'warmup'); // Aufwärmsätze zählen nicht
      if (!sets.length) continue;
      let max = 0, best = 0;
      for (const s of sets) {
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

    const used = new Set();
    workouts.forEach(w => w.exercises.forEach(e => used.add(e.exerciseId)));
    const usable = exercises.filter(e => used.has(e.id));
    if (!usable.length) {
      v.append(h('p', { class: 'empty' }, 'Sobald du Trainings gespeichert hast, siehst du hier deinen Fortschritt.'));
      return;
    }
    if (!used.has(progressExerciseId) || !exById.has(progressExerciseId)) {
      const firstCat = CATEGORIES.find(c => usable.some(e => e.category === c));
      progressExerciseId = usable.find(e => e.category === firstCat).id;
    }

    const select = h('select', {
      'aria-label': 'Übung wählen',
      onchange: e => { progressExerciseId = e.target.value; renderProgress(); }
    }, CATEGORIES.map(cat => {
      const items = usable.filter(e => e.category === cat);
      return items.length
        ? h('optgroup', { label: cat }, items.map(e => h('option', { value: e.id, selected: e.id === progressExerciseId }, withGym(e))))
        : null;
    }));

    const pts = seriesFor(progressExerciseId);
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

  /* ---------- Tab: Mehr ---------- */

  // Dialog zum Umbenennen, Verschieben, Zusammenführen und Löschen einer Übung
  function openExerciseDialog(ex) {
    const usage = workouts.filter(w => w.exercises.some(e => e.exerciseId === ex.id)).length;
    const dlg = h('dialog', { class: 'dlg' });
    const nameIn = h('input', { type: 'text', value: ex.name, maxlength: '60', 'aria-label': 'Name' });
    const catIn = h('select', { 'aria-label': 'Kategorie' },
      CATEGORIES.map(c => h('option', { value: c, selected: c === ex.category }, c)));
    const noteIn = h('textarea', { rows: '3', maxlength: '300', placeholder: 'z. B. Sitz auf Stufe 4', 'aria-label': 'Notiz' }, ex.note || '');
    const gymDl = h('datalist', { id: 'gymlist' }, gymList().map(g => h('option', { value: g })));
    const gymIn = h('input', { type: 'text', value: ex.gym || '', maxlength: '60', list: 'gymlist', placeholder: 'leer = Standard (überall)', autocapitalize: 'words', autocomplete: 'off', 'aria-label': 'Gym' });
    const others = exercises.filter(o => o.id !== ex.id);
    const mergeSel = h('select', { 'aria-label': 'Zusammenführen mit' },
      h('option', { value: '' }, '– andere Übung wählen –'),
      others.map(o => h('option', { value: o.id }, `${withGym(o)} (${o.category})`)));

    const done = async msg => {
      await refresh();
      dlg.close();
      renderSettings();
      if (msg) toast(msg);
    };

    const save = async () => {
      const name = cleanName(nameIn.value);
      if (!name) { alert('Bitte einen Namen eingeben.'); return; }
      let gym = cleanName(gymIn.value);
      const knownGym = gymList().find(g => normKey(g) === normKey(gym));
      if (knownGym) gym = knownGym; // gleiche Schreibweise wie das vorhandene Gym
      const clash = others.find(o => exKey(o) === exKey({ name, gym }));
      if (clash) {
        alert(`„${withGym(clash)}“ (${clash.category}) gibt es schon.\nWenn es dieselbe Übung ist, nutze unten „Zusammenführen“.`);
        return;
      }
      await Storage.saveExercise({ id: ex.id, name, category: catIn.value, gym, note: noteIn.value });
      await done('Gespeichert ✓');
    };

    const merge = async () => {
      const target = exById.get(mergeSel.value);
      if (!target) { toast('Bitte zuerst die Ziel-Übung wählen.'); return; }
      if (!confirm(`Alle Sätze von „${withGym(ex)}“ (${usage} Training${usage === 1 ? '' : 'e'}) werden zu „${withGym(target)}“ übernommen und „${withGym(ex)}“ wird entfernt.\n\nDas lässt sich nicht rückgängig machen. Fortfahren?`)) return;
      await Storage.mergeExercises(ex.id, target.id);
      draft.exercises.forEach(d => { if (d.exerciseId === ex.id) d.exerciseId = target.id; });
      saveDraft();
      await done('Zusammengeführt ✓');
    };

    const remove = async () => {
      if (usage > 0) {
        alert(`„${ex.name}“ wird noch in ${usage} Training${usage === 1 ? '' : 's'} verwendet und kann deshalb nicht gelöscht werden.\n\nFühre sie stattdessen mit einer anderen Übung zusammen.`);
        return;
      }
      if (!confirm(`„${ex.name}“ löschen?`)) return;
      await Storage.deleteExercise(ex.id);
      draft.exercises = draft.exercises.filter(d => d.exerciseId !== ex.id);
      saveDraft();
      await done('Übung gelöscht');
    };

    dlg.append(
      h('h2', {}, 'Übung bearbeiten'),
      h('label', { class: 'field' }, 'Name', nameIn),
      h('label', { class: 'field' }, 'Kategorie', catIn),
      h('label', { class: 'field' }, 'Gym', gymIn), gymDl,
      h('label', { class: 'field' }, 'Notiz', noteIn),
      h('button', { class: 'btn primary', type: 'button', onclick: save }, 'Speichern'),
      h('hr'),
      h('p', { class: 'hint' }, 'Falsch geschrieben oder doppelt angelegt? Übernimm alle Sätze dieser Übung in eine andere:'),
      mergeSel,
      h('button', { class: 'btn', type: 'button', onclick: merge }, 'Zusammenführen'),
      h('hr'),
      h('button', { class: 'btn danger', type: 'button', onclick: remove }, 'Löschen'),
      h('button', { class: 'btn ghost', type: 'button', onclick: () => dlg.close() }, 'Schließen'));
    dlg.addEventListener('close', () => dlg.remove());
    document.body.append(dlg);
    dlg.showModal();
  }

  // Gyms umbenennen und einfärben
  function openGymDialog(name) {
    const count = exercises.filter(e => normKey(e.gym) === normKey(name)).length;
    let color = gymColor(name);
    const dlg = h('dialog', { class: 'dlg' });
    const nameIn = h('input', { type: 'text', value: name, maxlength: '60', 'aria-label': 'Name des Gyms', autocapitalize: 'words', autocomplete: 'off' });
    const swatches = h('div', { class: 'swatches' }, GYM_COLORS.map(c =>
      h('button', {
        class: 'swatch' + (c === color ? ' active' : ''), type: 'button', style: `background:${c}`, 'aria-label': 'Farbe ' + c,
        onclick: ev => {
          color = c;
          swatches.querySelectorAll('.swatch').forEach(b => b.classList.remove('active'));
          ev.currentTarget.classList.add('active');
        }
      })));
    const save = async () => {
      const newName = cleanName(nameIn.value);
      if (!newName) { alert('Bitte einen Namen eingeben.'); return; }
      const sameName = normKey(newName) === normKey(name);
      if (!sameName) {
        // Umbenennen darf keine zwei gleichen Übungen im selben Gym erzeugen
        const clash = exercises.find(e => normKey(e.gym) === normKey(name) &&
          exercises.some(o => o.id !== e.id && exKey(o) === exKey({ name: e.name, gym: newName })));
        if (clash) {
          alert(`Das Gym „${newName}“ hat schon eine Übung „${clash.name}“.\nFühre die beiden Übungen zuerst unter „Übungen verwalten“ zusammen.`);
          return;
        }
        for (const e of exercises.filter(e => normKey(e.gym) === normKey(name))) await Storage.saveExercise({ ...e, gym: newName });
        if (normKey(draft.gym) === normKey(name)) { draft.gym = newName; saveDraft(); }
        delete gymColors[normKey(name)];
      }
      gymColors[normKey(newName)] = color; saveGymColors();
      await refresh();
      dlg.close();
      renderSettings();
      toast('Gespeichert ✓');
    };
    dlg.append(
      h('h2', {}, 'Gym bearbeiten'),
      h('p', { class: 'hint' }, `${count} Übung${count === 1 ? '' : 'en'} in diesem Gym.`),
      h('label', { class: 'field' }, 'Name', nameIn),
      h('div', { class: 'field' }, 'Farbe', swatches),
      h('button', { class: 'btn primary', type: 'button', onclick: save }, 'Speichern'),
      h('button', { class: 'btn ghost', type: 'button', onclick: () => dlg.close() }, 'Schließen'));
    dlg.addEventListener('close', () => dlg.remove());
    document.body.append(dlg);
    dlg.showModal();
  }

  function gymsCard() {
    const card = h('div', { class: 'card' }, h('h3', {}, 'Gyms'));
    const list = gymList();
    if (!list.length) {
      card.append(h('p', { class: 'hint' }, 'Noch keine Gyms. Wähle im Tab „Training“ bei „Gym“ den Eintrag „＋ Neues Gym …“.'));
      return card;
    }
    card.append(h('p', { class: 'hint' }, 'Tippe auf ein Gym, um es umzubenennen oder ihm eine andere Farbe zu geben.'));
    for (const g of list) {
      const n = exercises.filter(e => normKey(e.gym) === normKey(g)).length;
      card.append(h('button', { class: 'exrow', type: 'button', onclick: () => openGymDialog(g) },
        h('span', {}, gymTag(g)), h('span', { class: 'muted' }, `${n} Übung${n === 1 ? '' : 'en'}`)));
    }
    return card;
  }

  function manageExercisesCard() {
    const card = h('div', { class: 'card' }, h('h3', {}, 'Übungen verwalten'));
    if (!exercises.length) {
      card.append(h('p', { class: 'hint' }, 'Noch keine Übungen. Lege sie im Tab „Training“ an.'));
      return card;
    }
    card.append(h('p', { class: 'hint' }, 'Tippe auf eine Übung, um sie umzubenennen, die Kategorie oder das Gym zu ändern oder sie mit einer anderen zusammenzuführen.'));
    for (const cat of CATEGORIES) {
      const items = exercises.filter(e => e.category === cat);
      if (!items.length) continue;
      card.append(h('div', { class: 'group' }, cat),
        ...items.map(e => {
          const n = workouts.filter(w => w.exercises.some(x => x.exerciseId === e.id)).length;
          return h('button', { class: 'exrow', type: 'button', onclick: () => openExerciseDialog(e) },
            h('span', {}, e.name, ' ', gymTag(e.gym)), h('span', { class: 'muted' }, `${n}×`));
        }));
    }
    return card;
  }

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
      toast(`${n} Training${n === 1 ? '' : 's'} importiert ✓`);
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

    v.append(gymsCard());
    v.append(manageExercisesCard());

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
          if (!confirm('ALLE gespeicherten Trainings und Übungen unwiderruflich löschen?')) return;
          if (!confirm('Wirklich sicher? Ohne Backup sind die Daten weg.')) return;
          await Storage.deleteAll();
          draft = newDraft(); saveDraft();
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
    $('#title').textContent = TITLES[tab];
    document.querySelectorAll('#tabs button').forEach(b => b.classList.toggle('active', b.dataset.tab === tab));
    RENDER[tab]();
    window.scrollTo(0, 0);
  }
  document.querySelectorAll('#tabs button').forEach(b => b.addEventListener('click', () => show(b.dataset.tab)));

  /* ---------- Start ---------- */

  // Ein angefangenes Training aus der alten App-Version enthält Übungsnamen statt IDs.
  async function migrateDraft() {
    let changed = false;
    for (const ex of draft.exercises) {
      if (!ex.exerciseId && typeof ex.name === 'string') {
        ex.exerciseId = await ensureExercise(ex.name, DEFAULT_CATEGORY);
        delete ex.name;
        changed = true;
      }
    }
    const before = draft.exercises.length;
    draft.exercises = draft.exercises.filter(ex => exById.has(ex.exerciseId));
    if (changed || draft.exercises.length !== before) saveDraft();
  }

  // Version 6 kannte noch den Satz-Typ "Failure". Er ist weggefallen: alte Sätze werden normal, mit RPE 10.
  function fixFailure(s) {
    if (s && s.type === 'failure') {
      delete s.type;
      if (s.rpe == null || s.rpe === '') s.rpe = 10;
      return true;
    }
    return false;
  }
  async function migrateFailure() {
    let draftChanged = false;
    for (const ex of draft.exercises) for (const s of ex.sets || []) if (fixFailure(s)) draftChanged = true;
    if (draftChanged) saveDraft();
    let stored = false;
    for (const w of workouts) {
      let changed = false;
      for (const ex of w.exercises) for (const s of ex.sets) if (fixFailure(s)) changed = true;
      if (changed) { await Storage.saveWorkout(w); stored = true; }
    }
    if (stored) await refresh();
  }

  (async function init() {
    try {
      await refresh();
      await migrateDraft();
      await migrateFailure();
    } catch (e) {
      console.error(e);
      alert('Der lokale Speicher ist nicht verfügbar (privater Modus?). Die App kann Daten so nicht speichern.');
    }
    show('train');
    Storage.requestPersistence();
  })();
})();
