/*
 * storage.js – die EINZIGE Stelle, die weiß, wo die Daten liegen.
 *
 * Heute: IndexedDB im Browser (lokal auf dem Gerät).
 * Später: Hier könnte stattdessen ein Backend (z. B. Supabase) angesprochen werden.
 * Der Rest der App benutzt nur die Funktionen von `Storage` unten.
 *
 * Datenmodell (ab Version 2):
 *
 *  Übung (Store "exercises"):     { id, name: "Kniebeuge", category: "Beine", gym?: "FitnessFirst Paderborn", note?: "Sitz Stufe 4" }
 *  Training (Store "workouts"):   {
 *     id, date: "2026-12-20",     // lokales Datum, YYYY-MM-DD
 *     exercises: [ { exerciseId, sets: [ { weight: 100, reps: 5, type?: "warmup"|"drop", rpe?: 8.5 }, … ] } ]
 *  }
 *
 * Trainings verweisen nur per ID auf eine Übung. Benennst du eine Übung um,
 * ändert sich der Name dadurch überall – und Tippfehler können nicht mehr
 * dazu führen, dass dieselbe Übung doppelt getrackt wird.
 */
const Storage = (() => {
  const DB_NAME = 'lift-tracker';
  const DB_VERSION = 2;
  const WORKOUTS = 'workouts';
  const EXERCISES = 'exercises';
  const SCHEMA_VERSION = 5; // für Export/Import; bei Formatänderungen erhöhen (3 = Satz-Typ und RPE, 4 = Gym je Übung, 5 = Notizen)

  const CATEGORIES = ['Brust', 'Rücken', 'Schultern', 'Bizeps', 'Trizeps', 'Beine', 'Gesäß', 'Bauch', 'Ganzkörper', 'Sonstiges'];
  const DEFAULT_CATEGORY = 'Sonstiges';
  const SET_TYPES = ['normal', 'warmup', 'drop']; // Art eines Satzes

  const newId = () =>
    (self.crypto && crypto.randomUUID)
      ? crypto.randomUUID()
      : Date.now().toString(36) + Math.random().toString(36).slice(2, 10);

  const cleanName = n => String(n == null ? '' : n).replace(/\s+/g, ' ').trim().slice(0, 60);

  // Vergleichsschlüssel: ignoriert Groß-/Kleinschreibung, Leerzeichen, Bindestriche und Umlaut-Punkte.
  // "Bank-Drücken", "bankdrücken" und "Bankdrucken" ergeben alle denselben Schlüssel.
  const normKey = n => String(n == null ? '' : n)
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase().replace(/[\s\-_.]+/g, '');

  // Identität einer Übung: Name UND Gym. "Bench Press Machine" in zwei Gyms sind zwei verschiedene Übungen.
  // Ohne Gym (leer) = Standard, überall nutzbar.
  const exKey = e => normKey(e.name) + '|' + normKey(e.gym)

  // Notizen: Text mit Zeilenumbrüchen, begrenzt
  const cleanNote = (n, max) => String(n == null ? '' : n).replace(/\r/g, '').trim().slice(0, max);

  // Fasst mehrere Einträge derselben Übung innerhalb eines Trainings zusammen.
  function mergeSame(list) {
    const out = [];
    const index = new Map();
    for (const ex of list) {
      if (index.has(ex.exerciseId)) out[index.get(ex.exerciseId)].sets.push(...ex.sets);
      else { index.set(ex.exerciseId, out.length); out.push({ exerciseId: ex.exerciseId, sets: [...ex.sets] }); }
    }
    return out;
  }

  /* ---------- Datenbank öffnen (inkl. Migration von Version 1) ---------- */

  // Version 1 speicherte den Übungsnamen direkt im Training. Hier werden daraus
  // Einträge im Übungskatalog (Kategorie "Sonstiges") und Verweise per ID.
  function migrateToV2(tx) {
    const ws = tx.objectStore(WORKOUTS);
    const es = tx.objectStore(EXERCISES);
    const byKey = new Map();
    ws.openCursor().onsuccess = e => {
      const cursor = e.target.result;
      if (!cursor) return;
      const w = cursor.value;
      const exercises = [];
      for (const ex of w.exercises || []) {
        if (ex.exerciseId) { exercises.push(ex); continue; }
        const name = cleanName(ex.name);
        if (!name) continue;
        const key = normKey(name);
        let id = byKey.get(key);
        if (!id) {
          id = newId();
          byKey.set(key, id);
          es.put({ id, name, category: DEFAULT_CATEGORY });
        }
        exercises.push({ exerciseId: id, sets: ex.sets || [] });
      }
      w.exercises = mergeSame(exercises);
      cursor.update(w);
      cursor.continue();
    };
  }

  let dbPromise = null;
  function open() {
    if (!dbPromise) {
      dbPromise = new Promise((resolve, reject) => {
        const req = indexedDB.open(DB_NAME, DB_VERSION);
        req.onupgradeneeded = ev => {
          const db = req.result;
          if (ev.oldVersion < 1) db.createObjectStore(WORKOUTS, { keyPath: 'id' });
          if (ev.oldVersion < 2) {
            db.createObjectStore(EXERCISES, { keyPath: 'id' });
            if (ev.oldVersion >= 1) migrateToV2(req.transaction);
          }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
    }
    return dbPromise;
  }

  // Führt eine Operation auf einem Store aus und liefert das Ergebnis,
  // sobald die Transaktion wirklich abgeschlossen ist.
  function run(store, mode, fn) {
    return open().then(db => new Promise((resolve, reject) => {
      const tx = db.transaction(store, mode);
      const req = fn(tx.objectStore(store));
      tx.oncomplete = () => resolve(req ? req.result : undefined);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    }));
  }

  const sortNewestFirst = list => list.sort((a, b) => b.date.localeCompare(a.date) || b.id.localeCompare(a.id));

  /* ---------- Import: Prüfen und Bereinigen ---------- */

  // Prüft und bereinigt ein importiertes Training. `resolve` liefert die lokale Übungs-ID.
  function cleanWorkout(w, resolve) {
    if (!w || typeof w.id !== 'string' || !w.id || w.id.length > 100) return null;
    if (typeof w.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(w.date)) return null;
    if (!Array.isArray(w.exercises)) return null;
    const exercises = [];
    for (const ex of w.exercises) {
      if (!ex || !Array.isArray(ex.sets)) continue;
      const sets = [];
      for (const s of ex.sets) {
        const weight = Number(s && s.weight);
        const reps = Number(s && s.reps);
        if (Number.isFinite(weight) && Number.isFinite(reps) && weight >= 0 && reps > 0) {
          const set = { weight, reps };
          // Optional: Satz-Typ (nur bekannte Werte) und RPE (1–11, in 0,5er-Schritten; 11 = Super Saiyan Mode)
          // Alt (Version 6): Typ "failure" gibt es nicht mehr, er wird zu einem normalen Satz mit RPE 10.
          const legacyFailure = s.type === 'failure';
          if (typeof s.type === 'string' && s.type !== 'normal' && SET_TYPES.includes(s.type)) set.type = s.type;
          const rpe = Number(s.rpe);
          if (s.rpe != null && s.rpe !== '' && Number.isFinite(rpe) && rpe >= 1 && rpe <= 11) set.rpe = Math.round(rpe * 2) / 2;
          if (legacyFailure && set.rpe == null) set.rpe = 10;
          sets.push(set);
        }
      }
      if (!sets.length) continue;
      const exerciseId = resolve(ex);
      if (exerciseId) exercises.push({ exerciseId, sets });
    }
    if (!exercises.length) return null;
    const out = { id: w.id, date: w.date, exercises: mergeSame(exercises) };
    const note = cleanNote(w.note, 500);
    if (note) out.note = note;
    return out;
  }

  /* ---------- Öffentliche Schnittstelle ---------- */
  return {
    CATEGORIES, DEFAULT_CATEGORY, SET_TYPES, newId, cleanName, normKey, exKey,

    // Trainings
    saveWorkout: workout => run(WORKOUTS, 'readwrite', s => s.put({ ...workout, exercises: mergeSame(workout.exercises) })),
    deleteWorkout: id => run(WORKOUTS, 'readwrite', s => s.delete(id)),
    getWorkouts: () => run(WORKOUTS, 'readonly', s => s.getAll()).then(sortNewestFirst),

    // Übungskatalog
    getExercises: () => run(EXERCISES, 'readonly', s => s.getAll()),
    saveExercise(ex) {
      const clean = {
        id: ex.id,
        name: cleanName(ex.name),
        category: CATEGORIES.includes(ex.category) ? ex.category : DEFAULT_CATEGORY
      };
      const gym = cleanName(ex.gym);
      if (gym) clean.gym = gym; // ohne Gym = Standard (kein Feld speichern)
      const note = cleanNote(ex.note, 300);
      if (note) clean.note = note;
      if (!clean.id || !clean.name) return Promise.reject(new Error('Ungültige Übung.'));
      return run(EXERCISES, 'readwrite', s => s.put(clean));
    },

    // Löschen geht nur, wenn die Übung in keinem Training mehr vorkommt.
    async deleteExercise(id) {
      const used = (await this.getWorkouts()).some(w => w.exercises.some(e => e.exerciseId === id));
      if (used) throw new Error('Die Übung wird noch in Trainings verwendet.');
      return run(EXERCISES, 'readwrite', s => s.delete(id));
    },

    // Überträgt alle Sätze der Übung `fromId` auf `toId` und entfernt `fromId`.
    // Alles in EINER Transaktion: entweder passiert alles oder nichts.
    async mergeExercises(fromId, toId) {
      if (fromId === toId) return;
      const db = await open();
      return new Promise((resolve, reject) => {
        const tx = db.transaction([WORKOUTS, EXERCISES], 'readwrite');
        tx.objectStore(WORKOUTS).openCursor().onsuccess = e => {
          const cursor = e.target.result;
          if (!cursor) return;
          const w = cursor.value;
          let changed = false;
          for (const ex of w.exercises) if (ex.exerciseId === fromId) { ex.exerciseId = toId; changed = true; }
          if (changed) { w.exercises = mergeSame(w.exercises); cursor.update(w); }
          cursor.continue();
        };
        tx.objectStore(EXERCISES).delete(fromId);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error);
      });
    },

    async deleteAll() {
      await run(WORKOUTS, 'readwrite', s => s.clear());
      await run(EXERCISES, 'readwrite', s => s.clear());
    },

    async exportAll() {
      return {
        app: 'lift-tracker',
        schemaVersion: SCHEMA_VERSION,
        exportedAt: new Date().toISOString(),
        exercises: await this.getExercises(),
        workouts: await this.getWorkouts()
      };
    },

    // Fügt Übungen und Trainings aus einer Exportdatei hinzu.
    // Versteht auch das alte Format (Version 1, Übungsname direkt im Training).
    // Übungen mit gleichem Namen werden nicht doppelt angelegt.
    async importAll(data) {
      if (!data || data.app !== 'lift-tracker' || !Array.isArray(data.workouts)) {
        throw new Error('Das ist keine gültige Lift-Tracker-Datei.');
      }
      if (typeof data.schemaVersion === 'number' && data.schemaVersion > SCHEMA_VERSION) {
        throw new Error('Die Datei stammt aus einer neueren App-Version.');
      }

      const local = await this.getExercises();
      const byId = new Map(local.map(e => [e.id, e]));
      const byKey = new Map(local.map(e => [exKey(e), e]));
      const idMap = new Map();   // importierte ID -> lokale ID
      const toSave = [];

      for (const e of Array.isArray(data.exercises) ? data.exercises : []) {
        if (!e || typeof e.id !== 'string' || !e.id) continue;
        const name = cleanName(e.name);
        if (!name) continue;
        if (byId.has(e.id)) { idMap.set(e.id, e.id); continue; }
        const gym = cleanName(e.gym);
        const key = exKey({ name, gym });
        if (byKey.has(key)) { idMap.set(e.id, byKey.get(key).id); continue; }
        const ex = { id: e.id, name, category: CATEGORIES.includes(e.category) ? e.category : DEFAULT_CATEGORY };
        if (gym) ex.gym = gym;
        const note = cleanNote(e.note, 300);
        if (note) ex.note = note;
        byId.set(ex.id, ex); byKey.set(key, ex); idMap.set(e.id, ex.id); toSave.push(ex);
      }

      const resolve = ex => {
        if (typeof ex.exerciseId === 'string') {
          if (idMap.has(ex.exerciseId)) return idMap.get(ex.exerciseId);
          if (byId.has(ex.exerciseId)) return ex.exerciseId;
        }
        if (typeof ex.name === 'string') { // altes Format
          const name = cleanName(ex.name);
          if (!name) return null;
          const key = exKey({ name });
          if (byKey.has(key)) return byKey.get(key).id;
          const created = { id: newId(), name, category: DEFAULT_CATEGORY };
          byId.set(created.id, created); byKey.set(key, created); toSave.push(created);
          return created.id;
        }
        return null;
      };

      const cleaned = data.workouts.map(w => cleanWorkout(w, resolve)).filter(Boolean);
      for (const ex of toSave) await this.saveExercise(ex);
      for (const w of cleaned) await this.saveWorkout(w);
      return cleaned.length;
    },

    // Bittet den Browser, die Daten nicht automatisch zu löschen.
    async requestPersistence() {
      try {
        if (navigator.storage && navigator.storage.persist) return await navigator.storage.persist();
      } catch (e) { /* egal */ }
      return false;
    }
  };
})();
