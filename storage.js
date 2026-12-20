/*
 * storage.js – die EINZIGE Stelle, die weiß, wo die Daten liegen.
 *
 * Heute: IndexedDB im Browser (lokal auf dem Gerät).
 * Später: Hier könnte stattdessen ein Backend (z. B. Supabase) angesprochen werden.
 * Der Rest der App benutzt nur die Funktionen von `Storage` unten.
 *
 * Datenformat eines Trainings:
 * {
 *   id: "…",                 // eindeutig
 *   date: "2026-12-20",      // lokales Datum, YYYY-MM-DD
 *   exercises: [
 *     { name: "Kniebeuge", sets: [ { weight: 100, reps: 5 }, … ] }
 *   ]
 * }
 */
const Storage = (() => {
  const DB_NAME = 'lift-tracker';
  const DB_VERSION = 1;
  const STORE = 'workouts';
  const SCHEMA_VERSION = 1; // für Export/Import; bei Formatänderungen erhöhen

  let dbPromise = null;

  function open() {
    if (!dbPromise) {
      dbPromise = new Promise((resolve, reject) => {
        const req = indexedDB.open(DB_NAME, DB_VERSION);
        req.onupgradeneeded = () => {
          req.result.createObjectStore(STORE, { keyPath: 'id' });
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
    }
    return dbPromise;
  }

  // Führt eine Operation in einer Transaktion aus und liefert das Ergebnis,
  // sobald die Transaktion wirklich abgeschlossen ist.
  function run(mode, fn) {
    return open().then(db => new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, mode);
      const req = fn(tx.objectStore(STORE));
      tx.oncomplete = () => resolve(req ? req.result : undefined);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    }));
  }

  function sortNewestFirst(list) {
    return list.sort((a, b) => b.date.localeCompare(a.date) || b.id.localeCompare(a.id));
  }

  // Prüft und bereinigt ein importiertes Training. Gibt null zurück, wenn unbrauchbar.
  function cleanWorkout(w) {
    if (!w || typeof w.id !== 'string' || !w.id || w.id.length > 100) return null;
    if (typeof w.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(w.date)) return null;
    if (!Array.isArray(w.exercises)) return null;
    const exercises = [];
    for (const ex of w.exercises) {
      if (!ex || typeof ex.name !== 'string' || !ex.name.trim() || !Array.isArray(ex.sets)) continue;
      const sets = [];
      for (const s of ex.sets) {
        const weight = Number(s && s.weight);
        const reps = Number(s && s.reps);
        if (Number.isFinite(weight) && Number.isFinite(reps) && weight >= 0 && reps > 0) {
          sets.push({ weight, reps });
        }
      }
      if (sets.length) exercises.push({ name: ex.name.trim().slice(0, 80), sets });
    }
    if (!exercises.length) return null;
    return { id: w.id, date: w.date, exercises };
  }

  return {
    saveWorkout: workout => run('readwrite', s => s.put(workout)),

    deleteWorkout: id => run('readwrite', s => s.delete(id)),

    getWorkouts: () => run('readonly', s => s.getAll()).then(sortNewestFirst),

    deleteAll: () => run('readwrite', s => s.clear()),

    async exportAll() {
      return {
        app: 'lift-tracker',
        schemaVersion: SCHEMA_VERSION,
        exportedAt: new Date().toISOString(),
        workouts: await this.getWorkouts()
      };
    },

    // Fügt Trainings aus einer Exportdatei hinzu (gleiche id = wird überschrieben).
    async importAll(data) {
      if (!data || data.app !== 'lift-tracker' || !Array.isArray(data.workouts)) {
        throw new Error('Das ist keine gültige Lift-Tracker-Datei.');
      }
      if (typeof data.schemaVersion === 'number' && data.schemaVersion > SCHEMA_VERSION) {
        throw new Error('Die Datei stammt aus einer neueren App-Version.');
      }
      const cleaned = data.workouts.map(cleanWorkout).filter(Boolean);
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
