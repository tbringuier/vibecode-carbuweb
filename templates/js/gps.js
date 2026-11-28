// gps.js — Position, déplacement et sens de circulation.
//   - 3 positions successives donnent la vitesse et le cap (en voiture, plus fiable que la boussole,
//     perturbée par la carrosserie) ; la boussole ne sert qu'à l'arrêt ;
//   - la chaussée d'autoroute sous la position (WFS IGN) donne l'autoroute et le sens exact ;
//   - le terminus vers lequel on roule est celui dont la direction s'accorde avec le cap.
import { hav, bearing, angleDiff } from './helpers.js';

export const MOVING_KMH = 12;      // en dessous : à l'arrêt (aire, bouchon), cap peu fiable

// Fixes [{lat, lon, acc, t, speed?, heading?}] -> mouvement {lat, lon, acc, speed (km/h), heading|null, moving}.
export function motionFromFixes(fixes) {
  if (!fixes.length) return null;
  const a = fixes[0], z = fixes[fixes.length - 1];
  const dt = (z.t - a.t) / 1000;
  const dist = hav(a.lat, a.lon, z.lat, z.lon) * 1000;
  const noise = Math.max(a.acc || 0, z.acc || 0, 5);
  const moved = dist > Math.max(15, noise * 1.5);
  let speed = dt > 0 && moved ? dist / dt * 3.6 : 0;
  // Vitesse fournie par le GPS (Doppler, plus juste) quand elle existe ; certains appareils et
  // navigateurs renvoient 0 au lieu de « inconnue » : un déplacement mesuré l'emporte alors.
  const gs = fixes.map(f => f.speed).filter(v => Number.isFinite(v) && v >= 0);
  const gps = gs.length ? gs.reduce((x, y) => x + y, 0) / gs.length * 3.6 : null;
  if (gps != null && (gps > 1 || !moved)) speed = gps;
  let heading = null;
  if (moved) heading = bearing(a.lat, a.lon, z.lat, z.lon);
  else {
    const gh = fixes.map(f => f.heading).filter(v => Number.isFinite(v));
    if (gh.length && speed >= MOVING_KMH) heading = gh[gh.length - 1];
  }
  return { lat: z.lat, lon: z.lon, acc: z.acc || null, speed: Math.round(speed), heading, moving: speed >= MOVING_KMH && heading != null, t: z.t };
}

const fixOf = p => ({ lat: p.coords.latitude, lon: p.coords.longitude, acc: p.coords.accuracy, t: p.timestamp || Date.now(), speed: p.coords.speed ?? null, heading: p.coords.heading ?? null });

// Prend `n` positions (au moins `gapMs` d'écart) puis calcule le mouvement. onFix(i, n) : progression.
// Une erreur passagère (position indisponible, délai : tunnel, démarrage du GPS) n'interrompt pas la
// mesure ; seul un refus d'autorisation l'arrête. Au délai total, on conclut avec les positions reçues.
export function sampleMotion({ n = 3, gapMs = 1000, timeout = 15000, onFix } = {}) {
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) { reject(Object.assign(new Error('Géolocalisation non disponible'), { code: 0 })); return; }
    const fixes = [];
    let done = false, lastErr = null, id = null, timer = null;
    const finish = err => {
      if (done) return; done = true;
      if (id != null) navigator.geolocation.clearWatch(id);
      clearTimeout(timer);
      if (fixes.length && !err) resolve(motionFromFixes(fixes));
      else reject(err || lastErr || Object.assign(new Error('Position introuvable'), { code: 2 }));
    };
    timer = setTimeout(() => finish(fixes.length ? null : lastErr), timeout);
    id = navigator.geolocation.watchPosition(p => {
      const f = fixOf(p);
      if (fixes.length && f.t - fixes[fixes.length - 1].t < gapMs * 0.9) return;
      fixes.push(f);
      onFix?.(fixes.length, n);
      if (fixes.length >= n) finish(null);
    }, err => { lastErr = err; if (err?.code === 1) finish(err); }, { enableHighAccuracy: true, maximumAge: 0, timeout });
  });
}

// Cap de la boussole (degrés) ou null. Sur iOS, l'autorisation doit être demandée lors d'un geste.
export async function compassHeading(timeout = 1500) {
  if (typeof window === 'undefined' || !('DeviceOrientationEvent' in window)) return null;
  try { if (typeof DeviceOrientationEvent.requestPermission === 'function' && await DeviceOrientationEvent.requestPermission() !== 'granted') return null; } catch { return null; }
  return new Promise(resolve => {
    const evs = ['deviceorientationabsolute', 'deviceorientation'];
    const done = v => { evs.forEach(e => window.removeEventListener(e, on)); clearTimeout(t); resolve(v); };
    const on = e => {
      if (Number.isFinite(e.webkitCompassHeading)) done(e.webkitCompassHeading);
      else if (e.absolute && Number.isFinite(e.alpha)) done((360 - e.alpha) % 360);
    };
    evs.forEach(e => window.addEventListener(e, on));
    const t = setTimeout(() => done(null), timeout);
  });
}

// Direction(s) de circulation d'un segment selon le sens BD TOPO.
const travel = (sens, b) => (sens === 'Sens inverse' ? [(b + 180) % 360] : sens === 'Double sens' ? [b, (b + 180) % 360] : [b]);

/**
 * Chaussée d'autoroute la plus plausible sous la position.
 * features : sortie de ign.motorwaysNear ; heading : cap (null à l'arrêt).
 * Retour {ref, name, toll, bearing, d (m), sure} ou null.
 */
export function pickCarriageway(features, lat, lon, heading = null) {
  const kx = 111.195 * Math.cos(lat * Math.PI / 180);
  let best = null;
  for (const f of features) {
    if (!/^A\d{1,3}[A-Z]?$/.test(f.ref)) continue;
    for (const line of f.lines) {
      for (let k = 0; k + 1 < line.length; k++) {
        const [y1, x1] = [line[k][0] * 111.195, line[k][1] * kx], [y2, x2] = [line[k + 1][0] * 111.195, line[k + 1][1] * kx];
        const x = lon * kx, y = lat * 111.195, dx = x2 - x1, dy = y2 - y1, L2 = dx * dx + dy * dy;
        if (!L2) continue;
        const t = Math.max(0, Math.min(1, ((x - x1) * dx + (y - y1) * dy) / L2));
        const d = Math.hypot(x - (x1 + t * dx), y - (y1 + t * dy)) * 1000;
        const b = bearing(line[k][0], line[k][1], line[k + 1][0], line[k + 1][1]);
        for (const tb of travel(f.sens, b)) {
          // En mouvement : la chaussée dans le sens du cap ; à l'arrêt : la plus proche (sur une aire,
          // c'est celle qu'on rejoindra : les aires sont à droite de leur chaussée).
          const off = heading == null ? 0 : angleDiff(tb, heading);
          if (heading != null && off > 60) continue;
          const score = d + off * 2;
          if (!best || score < best.score) best = { score, ref: f.ref.replace(/^(A\d+)[A-Z]$/, '$1'), name: f.name, toll: f.toll, bearing: tb, d: Math.round(d), sure: heading != null || f.sens !== 'Double sens' };
        }
      }
    }
  }
  if (!best) return null;
  delete best.score;
  return best;
}

/**
 * Terminus vers lequel on roule (0 = a, 1 = b) d'après le cap.
 * Le terminus lointain est le plus fiable (le tracé local peut tourner près d'une extrémité).
 */
export function directionTo(hw, lat, lon, heading) {
  const da = hav(lat, lon, hw.a.lat, hw.a.lon), db = hav(lat, lon, hw.b.lat, hw.b.lon);
  const ga = angleDiff(bearing(lat, lon, hw.a.lat, hw.a.lon), heading), gb = angleDiff(bearing(lat, lon, hw.b.lat, hw.b.lon), heading);
  // Près d'une extrémité, la direction de ce terminus est instable : seul le terminus lointain compte.
  if (Math.min(da, db) < 8) { const far = da > db ? 0 : 1; return (far === 0 ? ga : gb) <= 90 ? far : 1 - far; }
  return ga <= gb ? 0 : 1;
}

// Suivi en direct (écran trajet ouvert) : rappel à chaque nouvelle position.
let watchId = null;
export function watchPosition(fn) {
  stopWatch();
  if (!navigator.geolocation) return false;
  watchId = navigator.geolocation.watchPosition(p => fn(fixOf(p)), () => {}, { enableHighAccuracy: true, maximumAge: 3000, timeout: 20000 });
  return true;
}
export function stopWatch() { if (watchId != null) { navigator.geolocation.clearWatch(watchId); watchId = null; } }
