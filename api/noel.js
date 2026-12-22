// API du tableau de famille /noel. Un seul document JSON, dans un store Vercel Blob privé.
import { get, put, BlobPreconditionFailedError } from '@vercel/blob';
import { createHash } from 'node:crypto';

const KEY_HASH = '2b6868d3d1c7db9cf89cbb15f088a0c6fccabfa761eab7f5ddc1363be64d1e51';
const PATH = 'noel-2026.json';
const DAYS = ['2026-12-22', '2026-12-23', '2026-12-24', '2026-12-25', '2026-12-26'];
const SLOTS = ['matin', 'midi', 'aprem', 'soir'];
const fail = m => { throw Object.assign(new Error(m), { user: true }); };
const text = (v, n) => { const s = String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, n); return s || fail('Texte manquant'); };
const int = (v, a, b) => Math.min(b, Math.max(a, Math.round(Number(v)) || a));

// Points par adulte. Les enfants aident sans prendre de place ni compter dans le partage.
export function loads(s) {
  const l = new Map(s.people.filter(p => !p.kid).map(p => [p.id, 0]));
  for (const t of s.tasks) for (const w of t.who) if (l.has(w.id)) l.set(w.id, l.get(w.id) + t.pts);
  return l;
}
export const places = (s, t) => t.need - t.who.filter(w => !s.people.find(p => p.id === w.id)?.kid).length;

// Les tâches lourdes d'abord, toujours à la personne la moins chargée ;
// on évite deux tâches au même moment.
export function share(s) {
  const l = loads(s);
  if (!l.size) fail('Ajoutez au moins un adulte');
  const open = s.tasks.filter(t => !t.done).flatMap(t => Array(Math.max(0, places(s, t))).fill(t));
  open.map(t => [t, Math.random()]).sort((a, b) => b[0].pts - a[0].pts || a[1] - b[1]).forEach(([t]) => {
    const busy = id => s.tasks.some(o => o !== t && o.day === t.day && o.slot === t.slot && o.who.some(w => w.id === id));
    const today = id => s.tasks.filter(o => o.day === t.day && o.who.some(w => w.id === id)).length;
    const best = [...l].filter(([id]) => !t.who.some(w => w.id === id))
      .map(([id, n]) => ({ id, n: n + (busy(id) ? 1.5 : 0) + today(id) * 0.1 + Math.random() * 0.05 }))
      .sort((a, b) => a.n - b.n)[0];
    if (best) { t.who.push({ id: best.id, auto: true }); l.set(best.id, l.get(best.id) + t.pts); }
  });
}

export function apply(s, b) {
  const task = () => s.tasks.find(t => t.id === b.task) || fail("Cette tâche n'existe plus");
  const person = () => s.people.find(p => p.id === b.person) || fail("Cette personne n'est plus dans la liste");
  switch (b.do) {
    case 'join': {
      const t = task(), p = person();
      if (t.who.some(w => w.id === p.id)) return;
      if (!p.kid && places(s, t) < 1) fail('Trop tard, cette tâche est complète');
      t.who.push({ id: p.id }); return;
    }
    case 'leave': { const t = task(); t.who = t.who.filter(w => w.id !== b.person); return; }
    case 'done': task().done = !!b.on; return;
    case 'addPerson': {
      const name = text(b.name, 30);
      if (s.people.length >= 60) fail('Liste pleine');
      if (s.people.some(p => p.name.toLowerCase() === name.toLowerCase())) fail('Ce prénom est déjà dans la liste');
      s.people.push({ id: s.next++, name, kid: !!b.kid }); return;
    }
    case 'editPerson': person().kid = !!b.kid; return;
    case 'delPerson': person(); s.people = s.people.filter(p => p.id !== b.person); for (const t of s.tasks) t.who = t.who.filter(w => w.id !== b.person); return;
    case 'addTask': {
      if (s.tasks.length >= 150) fail('Trop de tâches');
      if (!DAYS.includes(b.day) || !SLOTS.includes(b.slot)) fail('Jour ou moment invalide');
      s.tasks.push({ id: s.next++, day: b.day, slot: b.slot, title: text(b.title, 80), need: int(b.need, 1, 10), pts: int(b.pts, 1, 4), done: false, who: [] }); return;
    }
    case 'delTask': task(); s.tasks = s.tasks.filter(t => t.id !== b.task); return;
    case 'share': share(s); return;
    case 'unshare': for (const t of s.tasks) if (!t.done) t.who = t.who.filter(w => !w.auto); return;
    default: fail('Action inconnue');
  }
}

let cache = null;
const store = {
  async read() {
    const r = await get(PATH, { access: 'private', useCache: false });
    if (!r || r.statusCode !== 200) return null;
    return { s: JSON.parse(await new Response(r.stream).text()), etag: r.blob.etag.replace(/^W\//, '') };
  },
  write: (s, etag) => put(PATH, JSON.stringify(s), {
    access: 'private', contentType: 'application/json', addRandomSuffix: false,
    ...(etag ? { allowOverwrite: true, ifMatch: etag } : { allowOverwrite: false }),
  }),
};

const json = (o, status = 200) => Response.json(o, { status, headers: { 'Cache-Control': 'no-store' } });

export async function POST(request) {
  try {
    const raw = await request.text();
    if (raw.length > 20000) return json({ error: 'Message trop long' }, 413);
    const b = JSON.parse(raw);
    if (createHash('sha256').update(String(b.key)).digest('hex') !== KEY_HASH) return json({ error: 'cle' }, 403);
    if (b.do === 'get') {
      // Petit cache pour les rafraîchissements automatiques.
      if (!b.fresh && cache && Date.now() - cache.at < 15000) return json(cache.s);
      const r = await store.read();
      if (!r) return json({ error: 'vide' }, 404);
      cache = { s: r.s, at: Date.now() };
      return json(r.s);
    }
    if (b.do === 'seed') { // uniquement si rien n'existe encore
      if (await store.read()) return json({ error: 'Déjà initialisé' }, 409);
      await store.write({ rev: 1, next: b.next, people: b.people, tasks: b.tasks }, null);
      return json({ ok: true });
    }
    for (let i = 0; i < 6; i++) {
      const r = await store.read();
      if (!r) return json({ error: 'vide' }, 404);
      apply(r.s, b);
      r.s.rev++;
      try { await store.write(r.s, r.etag); } catch (e) {
        if (!(e instanceof BlobPreconditionFailedError)) throw e;
        console.warn('conflit', i, r.etag, e.message);
        await new Promise(f => setTimeout(f, 80 + Math.random() * 250)); continue;
      }
      cache = { s: r.s, at: Date.now() };
      return json(r.s);
    }
    return json({ error: 'Trop de monde en même temps, réessayez' }, 409);
  } catch (e) {
    if (e.user) return json({ error: e.message }, 400);
    console.error(e);
    return json({ error: 'Petit souci technique, réessayez' }, 500);
  }
}
