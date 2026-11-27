// Tongenerator – Rechenkern der Handy-Version: Übertragung von Synth, Noten und Vorlage aus Tongenerator.cs.
// Dieselbe Datei läuft
//   - als AudioWorklet (registriert den Prozessor 'tongenerator'),
//   - auf der Seite selbst (WAV-Export, Notennamen, Vorlagen),
//   - in Node für die Tests (test-synth.js).
'use strict';

const WELLEN = ['Sinus', 'Rechteck', 'Dreieck', 'Saegezahn'];
const RAUSCHARTEN = ['Aus', 'Weiss', 'Rosa', 'Braun'];
const MAX_TOENE = 16;
const ROSA_FAKTOR = 0.125, BRAUN_FAKTOR = 3.8;

function begrenzen(v, min, max) { return v < min ? min : v > max ? max : v; }

// ------------------------------------------------------------------
// Klangerzeugung (wie Synth.Render in C#)
// ------------------------------------------------------------------

class Synth {
  constructor(abtastrate) {
    this.sr = abtastrate || 48000;
    this.toene = [];          // { id, an, frequenz, lautstaerke, balance, phase, form, _phase, _gain, _phOff, _panL, _panR, _neu }
    this.ausklang = [];
    this.master = 0.3; this.normalisieren = true; this.blendeMs = 30;
    this.rauschen = 0; this.rauschPegel = 0.3;
    this.pulsieren = false; this.pulsAnMs = 500; this.pulsAusMs = 500;
    this.gleitAn = false; this.gleitZielId = 0;
    this.gleitVon = 20; this.gleitBis = 20000; this.gleitDauer = 10; this.gleitLog = true; this.gleitArt = 0;
    this.gleitFortschritt = 0;
    this._gleitNeu = false; this._gleitT = 0;
    this.spielen = false;
    this._blende = 0; this._gate = 1; this._pulsT = 0; this._norm = 1; this._rauschGain = 0; this._zeit = 0;
    this._rng = 2463534242;
    this._b = [0, 0, 0, 0, 0, 0, 0]; this._braun = 0;
    this._zG = new Float64Array(32); this._zL = new Float64Array(32); this._zR = new Float64Array(32); this._zP = new Float64Array(32);
    this.spitzeL = 0; this.spitzeR = 0; this.uebersteuert = false;
  }

  get istStill() { return this._blende <= 0; }
  starteGleiten() { this._gleitNeu = true; this.gleitAn = true; }
  zuruecksetzen() { this._blende = 0; this._gate = 1; this._pulsT = 0; }

  // Einstellungen übernehmen; Töne werden über ihre id zugeordnet (Glättung bleibt erhalten),
  // entfernte Töne klingen kurz aus. Die Frequenz eines gerade gleitenden Tons bleibt unangetastet.
  setzen(z) {
    const alt = new Map(this.toene.map(t => [t.id, t]));
    const neu = [];
    for (const d of z.toene || []) {
      let t = alt.get(d.id);
      if (t) alt.delete(d.id);
      else t = { id: d.id, frequenz: d.frequenz, _phase: 0, _gain: 0, _phOff: 0, _panL: 1, _panR: 1, _neu: true };
      t.an = !!d.an;
      if (!(this.gleitAn && t.id === this.gleitZielId)) t.frequenz = d.frequenz;
      t.lautstaerke = d.lautstaerke; t.balance = d.balance; t.phase = d.phase; t.form = d.form | 0;
      neu.push(t);
    }
    for (const t of alt.values()) if (!t._neu) this.ausklang.push(t);
    this.toene = neu;
    const felder = ['master', 'normalisieren', 'blendeMs', 'rauschen', 'rauschPegel', 'pulsieren', 'pulsAnMs', 'pulsAusMs',
                    'gleitZielId', 'gleitVon', 'gleitBis', 'gleitDauer', 'gleitLog', 'gleitArt'];
    for (const f of felder) if (z[f] !== undefined) this[f] = z[f];
  }

  render(L, R, frames) {
    const sr = this.sr, dtS = 1 / sr;
    const tt = this.toene;
    this.ausklang = this.ausklang.filter(t => t._gain > 0);
    const ak = this.ausklang;
    const n = tt.length, m = ak.length, alle = n + m;

    const kG = 1 - Math.exp(-1 / (0.006 * sr));      // Glättung Lautstärke/Balance/Phase (~6 ms)
    const kGate = 1 - Math.exp(-1 / (0.0015 * sr));  // Flanken beim Pulsieren (~1,5 ms)
    const schritt = this.blendeMs < 0.5 ? 1 : 1 / (this.blendeMs * 0.001 * sr);

    // Start aus der Stille: gemeinsamer Zeitpunkt 0 für alle Töne
    if (this.spielen && this._blende <= 0) {
      this._zeit = 0; this._pulsT = 0; this._gate = 1;
      for (const t of tt) t._phase = 0;
    }

    if (this._zG.length < alle) {
      const k = alle * 2;
      this._zG = new Float64Array(k); this._zL = new Float64Array(k); this._zR = new Float64Array(k); this._zP = new Float64Array(k);
    }
    const zG = this._zG, zL = this._zL, zR = this._zR, zP = this._zP;
    let summe = 0;
    for (let k = 0; k < alle; k++) {
      const t = k < n ? tt[k] : ak[k - n];
      const b = begrenzen(t.balance, -1, 1);
      zG[k] = k < n && t.an ? begrenzen(t.lautstaerke, 0, 1) : 0;
      zL[k] = b > 0 ? 1 - b : 1;
      zR[k] = b < 0 ? 1 + b : 1;
      zP[k] = t.phase / 360;
      if (t._neu) {
        t._neu = false;
        t._gain = 0;
        t._phase = this._zeit * t.frequenz; t._phase -= Math.floor(t._phase);
        t._phOff = zP[k]; t._panL = zL[k]; t._panR = zR[k];
      }
      summe += zG[k];
    }
    const ra = this.rauschen;
    const rauschZiel = ra !== 0 ? begrenzen(this.rauschPegel, 0, 1) : 0;
    summe += rauschZiel;
    const normZiel = this.normalisieren && summe > 1 ? 1 / summe : 1;
    if (this._blende <= 0) this._norm = normZiel;

    const puls = this.pulsieren;
    const pAn = Math.max(1, this.pulsAnMs) * 0.001, pPer = pAn + Math.max(1, this.pulsAusMs) * 0.001;

    if (this._gleitNeu) { this._gleitNeu = false; this._gleitT = 0; }
    let gz = null;
    if (this.gleitAn) {
      gz = tt.find(t => t.id === this.gleitZielId) || null;
      if (!gz) this.gleitAn = false;
    }
    const gVon = Math.max(0.1, this.gleitVon), gBis = Math.max(0.1, this.gleitBis), gDauer = Math.max(0.01, this.gleitDauer);
    const gArt = this.gleitArt, gLog = this.gleitLog;

    const master = begrenzen(this.master, 0, 1);
    let spL = this.spitzeL, spR = this.spitzeR, clip = false;

    for (let i = 0; i < frames; i++) {
      if (gz) {
        let x = this._gleitT / gDauer, fertig = false;
        if (gArt === 0) { if (x >= 1) { x = 1; fertig = true; } }
        else if (gArt === 1) x -= Math.floor(x);
        else { x -= 2 * Math.floor(x / 2); if (x > 1) x = 2 - x; }
        gz.frequenz = gLog ? gVon * Math.pow(gBis / gVon, x) : gVon + (gBis - gVon) * x;
        this.gleitFortschritt = x;
        this._gleitT += dtS;
        if (fertig) { this.gleitAn = false; gz = null; }
      }

      if (this.spielen) { this._blende += schritt; if (this._blende > 1) this._blende = 1; }
      else { this._blende -= schritt; if (this._blende < 0) this._blende = 0; }

      let gateZiel = 1;
      if (puls) {
        if (this._pulsT >= pAn) gateZiel = 0;
        this._pulsT += dtS;
        if (this._pulsT >= pPer) this._pulsT -= pPer;
      }
      this._gate += (gateZiel - this._gate) * kGate;
      this._norm += (normZiel - this._norm) * kG;
      this._zeit += dtS;

      let l = 0, r = 0;
      for (let k = 0; k < alle; k++) {
        const t = k < n ? tt[k] : ak[k - n];
        t._gain += (zG[k] - t._gain) * kG;
        if (zG[k] === 0 && t._gain < 1e-6) { t._gain = 0; continue; }
        t._phOff += (zP[k] - t._phOff) * kG;
        t._panL += (zL[k] - t._panL) * kG;
        t._panR += (zR[k] - t._panR) * kG;
        let dt = t.frequenz * dtS;
        if (dt > 0.499) dt = 0.499; else if (dt < 0) dt = 0;
        let p = t._phase + t._phOff;
        p -= Math.floor(p);
        const s = welle(t.form, p, dt) * t._gain;
        t._phase += dt;
        if (t._phase >= 1) t._phase -= 1;
        l += s * t._panL;
        r += s * t._panR;
      }
      this._rauschGain += (rauschZiel - this._rauschGain) * kG;
      if (this._rauschGain > 1e-6) {
        const rs = this._rauschwert(ra) * this._rauschGain;
        l += rs; r += rs;
      }

      const g = master * this._blende * this._gate * this._norm;
      l *= g; r *= g;
      const al = Math.abs(l), ar = Math.abs(r);
      if (al > spL) spL = al;
      if (ar > spR) spR = ar;
      if (al > 1) { l = l > 0 ? 1 : -1; clip = true; }
      if (ar > 1) { r = r > 0 ? 1 : -1; clip = true; }
      L[i] = l;
      R[i] = r;
    }
    this.spitzeL = spL; this.spitzeR = spR;
    if (clip) this.uebersteuert = true;
  }

  _weiss() {
    let x = this._rng;
    x ^= x << 13; x ^= x >>> 17; x ^= x << 5;
    x >>>= 0;
    this._rng = x;
    return x * (2 / 4294967296) - 1;
  }

  // Rauschen, jeweils auf einen Effektivwert von etwa 0,25 skaliert
  _rauschwert(a) {
    const w = this._weiss(), b = this._b;
    if (a === 1) return w * 0.433;
    if (a === 2) {
      b[0] = 0.99886 * b[0] + w * 0.0555179;
      b[1] = 0.99332 * b[1] + w * 0.0750759;
      b[2] = 0.96900 * b[2] + w * 0.1538520;
      b[3] = 0.86650 * b[3] + w * 0.3104856;
      b[4] = 0.55000 * b[4] + w * 0.5329522;
      b[5] = -0.7616 * b[5] - w * 0.0168980;
      const pink = b[0] + b[1] + b[2] + b[3] + b[4] + b[5] + b[6] + w * 0.5362;
      b[6] = w * 0.115926;
      return pink * ROSA_FAKTOR;
    }
    if (a === 3) {
      this._braun = (this._braun + 0.02 * w) / 1.02;
      return this._braun * BRAUN_FAKTOR;
    }
    return 0;
  }
}

// Wellenformen; Rechteck und Sägezahn mit PolyBLEP
function welle(form, p, dt) {
  switch (form) {
    case 1: {
      const v = p < 0.5 ? 1 : -1;
      let q = p + 0.5; if (q >= 1) q -= 1;
      return v + blep(p, dt) - blep(q, dt);
    }
    case 2: {
      let q = p + 0.25; if (q >= 1) q -= 1;
      return 1 - 4 * Math.abs(q - 0.5);
    }
    case 3: {
      let q = p + 0.5; if (q >= 1) q -= 1;
      return 2 * q - 1 - blep(q, dt);
    }
    default:
      return Math.sin(2 * Math.PI * p);
  }
}

function blep(t, dt) {
  if (dt <= 0) return 0;
  if (t < dt) { t /= dt; return t + t - t * t - 1; }
  if (t > 1 - dt) { t = (t - 1) / dt; return t * t + t + t + 1; }
  return 0;
}

// ------------------------------------------------------------------
// Notennamen (deutsch: H = B♮, B = B♭) und Zahlen
// ------------------------------------------------------------------

const NOTEN = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'B', 'H'];

function notenFrequenz(midi, kammerton) { return kammerton * Math.pow(2, (midi - 69) / 12); }

// „A4   +3 ct“
function notenBeschreibung(f, kammerton) {
  if (!(f >= 8) || !isFinite(f)) return '';
  const n = 12 * Math.log2(f / kammerton) + 69;
  const k = Math.round(n);
  const c = Math.round((n - k) * 100);
  const okt = Math.floor(k / 12) - 1;
  return NOTEN[((k % 12) + 12) % 12] + okt + '   ' + (c > 0 ? '+' + c : c < 0 ? '−' + (-c) : '±0') + ' ct';
}

function zahlLesen(s) {
  s = String(s).trim().replace(',', '.');
  if (!/^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(s)) return null;
  const v = parseFloat(s);
  return isFinite(v) ? v : null;
}

// Zahl („440“, „440,5“, „1,5k“, „2 kHz“) oder Note („A4“, „C#5“, „Eb3“, „H2“) → Hz oder null
function frequenzLesen(s, kammerton) {
  if (s == null) return null;
  s = String(s).trim().replace(/\s+/g, '');
  if (!s) return null;
  if (/hz$/i.test(s)) s = s.slice(0, -2);
  let faktor = 1;
  if (/k$/i.test(s)) { faktor = 1000; s = s.slice(0, -1); }
  if (!s) return null;
  const v = zahlLesen(s);
  if (v !== null) { const f = v * faktor; return f > 0 && isFinite(f) ? f : null; }
  if (faktor !== 1) return null;
  const basis = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 10, H: 11 }[s[0].toUpperCase()];
  if (basis === undefined) return null;
  let b = basis, i = 1;
  while (i < s.length && '#b♯♭'.includes(s[i])) { b += s[i] === '#' || s[i] === '♯' ? 1 : -1; i++; }
  let okt = 4;
  if (i < s.length) {
    if (!/^[+-]?\d+$/.test(s.slice(i))) return null;
    okt = parseInt(s.slice(i), 10);
  }
  if (okt < -1 || okt > 10) return null;
  return notenFrequenz((okt + 1) * 12 + b, kammerton);
}

function hzText(f) {
  return f.toLocaleString('de-DE', { maximumFractionDigits: f < 10 ? 3 : 2, useGrouping: false });
}

// ------------------------------------------------------------------
// Vorlagen (Textformat .ton, gleich wie in der Windows-App)
// ------------------------------------------------------------------

function d6(v) {
  const r = Math.round(v * 1e6) / 1e6;
  return Object.is(r, -0) ? '0' : String(r);
}

function vorlageText(z) {
  const zeilen = ['# Tongenerator-Vorlage', '# Ton=Frequenz;Lautstärke(0-1);Wellenform;Balance(-1..1);Phase(Grad);An(1/0)'];
  for (const t of z.toene)
    zeilen.push('Ton=' + d6(t.frequenz) + ';' + d6(t.lautstaerke) + ';' + WELLEN[t.form] + ';' + d6(t.balance) + ';' +
                d6(t.phase) + ';' + (t.an ? 1 : 0));
  zeilen.push('Rauschen=' + RAUSCHARTEN[z.rauschen] + ';' + d6(z.rauschPegel));
  zeilen.push('Pulsieren=' + (z.pulsieren ? 1 : 0) + ';' + d6(z.pulsAnMs) + ';' + d6(z.pulsAusMs));
  zeilen.push('# Gleitton=Ton-Nr(ab 0);Von;Bis;Dauer(s);Logarithmisch(1/0);Ablauf(0 einmal,1 wiederholen,2 hin und zurück);Läuft');
  zeilen.push('Gleitton=' + z.gleitZiel + ';' + d6(z.gleitVon) + ';' + d6(z.gleitBis) + ';' + d6(z.gleitDauer) + ';' +
              (z.gleitLog ? 1 : 0) + ';' + z.gleitArt + ';' + (z.gleitLaeuft ? 1 : 0));
  return zeilen.join('\r\n') + '\r\n';
}

function vorlageLesen(text) {
  const v = { toene: [], rauschen: 0, rauschPegel: 0.3, pulsieren: false, pulsAnMs: 500, pulsAusMs: 500,
              gleitZiel: 0, gleitVon: 20, gleitBis: 20000, gleitDauer: 10, gleitLog: true, gleitArt: 0, gleitLaeuft: false };
  const P = (t, i, std) => {
    if (i >= t.length) return std;
    const s = t[i].trim();
    const x = /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(s) ? parseFloat(s) : NaN;
    return isNaN(x) ? std : x;
  };
  const enumIndex = (liste, s) => liste.findIndex(x => x.toLowerCase() === String(s).trim().toLowerCase());
  for (const zeile of String(text).replace(/\r/g, '').split('\n')) {
    const zz = zeile.trim();
    if (!zz || zz.startsWith('#')) continue;
    const eq = zz.indexOf('=');
    if (eq < 0) continue;
    const key = zz.slice(0, eq).trim().toLowerCase();
    const t = zz.slice(eq + 1).split(';');
    if (key === 'ton') {
      const w = t.length > 2 ? enumIndex(WELLEN, t[2]) : -1;
      if (v.toene.length < MAX_TOENE)
        v.toene.push({ frequenz: Math.max(0.1, P(t, 0, 440)), lautstaerke: begrenzen(P(t, 1, 0.5), 0, 1), form: w >= 0 ? w : 0,
                       balance: begrenzen(P(t, 3, 0), -1, 1), phase: P(t, 4, 0), an: P(t, 5, 1) !== 0 });
    } else if (key === 'rauschen') {
      const r = t.length > 0 ? enumIndex(RAUSCHARTEN, t[0]) : -1;
      if (r >= 0) v.rauschen = r;
      v.rauschPegel = begrenzen(P(t, 1, 0.3), 0, 1);
    } else if (key === 'pulsieren') {
      v.pulsieren = P(t, 0, 0) !== 0; v.pulsAnMs = Math.max(1, P(t, 1, 500)); v.pulsAusMs = Math.max(1, P(t, 2, 500));
    } else if (key === 'gleitton') {
      v.gleitZiel = Math.trunc(P(t, 0, 0)); v.gleitVon = Math.max(0.1, P(t, 1, 20)); v.gleitBis = Math.max(0.1, P(t, 2, 20000));
      v.gleitDauer = Math.max(0.01, P(t, 3, 10)); v.gleitLog = P(t, 4, 1) !== 0;
      v.gleitArt = begrenzen(Math.trunc(P(t, 5, 0)), 0, 2); v.gleitLaeuft = P(t, 6, 0) !== 0;
    }
  }
  if (!(v.gleitZiel >= 0 && v.gleitZiel < v.toene.length)) v.gleitLaeuft = false;
  return v;
}

function T(f, v, form, bal, ph) {
  return 'Ton=' + d6(f) + ';' + d6(v) + ';' + (form || 'Sinus') + ';' + d6(bal || 0) + ';' + d6(ph || 0) + ';1\n';
}

const EINGEBAUT = [
  ['Kammerton a¹ – 440 Hz', T(440, 0.5)],
  ['Testton 1 kHz', T(1000, 0.5)],
  ['Oktaven 220 · 440 · 880 Hz', T(220, 0.33) + T(440, 0.33) + T(880, 0.33)],
  ['Dur-Akkord C–E–G', T(261.6256, 0.33) + T(329.6276, 0.33) + T(391.9954, 0.33)],
  ['Moll-Akkord A–C–E', T(220, 0.33) + T(261.6256, 0.33) + T(329.6276, 0.33)],
  ['Schwebung 440 + 443 Hz', T(440, 0.5) + T(443, 0.5)],
  ['Binaurale Schläge 10 Hz (Kopfhörer)', T(200, 0.5, 'Sinus', -1) + T(210, 0.5, 'Sinus', 1)],
  ['Auslöschung 2 × 440 Hz gegenphasig', T(440, 0.5) + T(440, 0.5, 'Sinus', 0, 180)],
  ['Freizeichen 425 Hz (1 s an, 4 s aus)', T(425, 0.5) + 'Pulsieren=1;1000;4000\n'],
  ['Besetztzeichen 425 Hz', T(425, 0.5) + 'Pulsieren=1;480;480\n'],
  ['Pieptöne 1 kHz (100 ms)', T(1000, 0.5) + 'Pulsieren=1;100;400\n'],
  ['Wähltaste 5 (DTMF 770 + 1336 Hz)', T(770, 0.5) + T(1336, 0.5)],
  ['Rechteck 100 Hz (Obertöne)', T(100, 0.4, 'Rechteck')],
  ['Sägezahn 110 Hz', T(110, 0.4, 'Saegezahn')],
  ['Dreieck 220 Hz', T(220, 0.6, 'Dreieck')],
  ['Hörtest-Gleitton 20 Hz → 20 kHz (30 s)', T(20, 0.4) + 'Gleitton=0;20;20000;30;1;0;1\n'],
  ['Sirene 600 ↔ 1200 Hz', T(600, 0.4) + 'Gleitton=0;600;1200;1.5;0;2;1\n'],
  ['Rosa Rauschen', 'Rauschen=Rosa;0.6\n'],
  ['Weißes Rauschen', 'Rauschen=Weiss;0.6\n'],
  ['Braunes Rauschen', 'Rauschen=Braun;0.6\n'],
].map(([name, text]) => ({ name, text }));

// ------------------------------------------------------------------
// Analyse: FFT und Fensterfunktion (Spektrum)
// ------------------------------------------------------------------

function fft(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = -2 * Math.PI / len, wr = Math.cos(ang), wi = Math.sin(ang), half = len >> 1;
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0;
      for (let k = 0; k < half; k++) {
        const a = i + k, b = a + half;
        const xr = re[b] * cr - im[b] * ci, xi = re[b] * ci + im[b] * cr;
        re[b] = re[a] - xr; im[b] = im[a] - xi;
        re[a] += xr; im[a] += xi;
        const t = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = t;
      }
    }
  }
}

function blackmanHarris(n) {
  const w = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const x = 2 * Math.PI * i / (n - 1);
    w[i] = 0.35875 - 0.48829 * Math.cos(x) + 0.14128 * Math.cos(2 * x) - 0.01168 * Math.cos(3 * x);
  }
  return w;
}

// ------------------------------------------------------------------
// WAV (16 Bit Stereo) – rechnet mit voller Lautstärke, sanft ein-/ausgeblendet
// ------------------------------------------------------------------

function wavErzeugen(zustand, sekunden, sr, gleitLaeuft) {
  const s = new Synth(sr);
  s.setzen(Object.assign({}, zustand, { master: 1, blendeMs: Math.max(5, zustand.blendeMs) }));
  if (gleitLaeuft) s.starteGleiten();
  const total = Math.round(sekunden * sr);
  const ausAb = Math.max(0, total - Math.floor(s.blendeMs * 0.001 * sr));
  const buf = new ArrayBuffer(44 + total * 4);
  const dv = new DataView(buf);
  const txt = (o, t) => { for (let i = 0; i < t.length; i++) dv.setUint8(o + i, t.charCodeAt(i)); };
  txt(0, 'RIFF'); dv.setUint32(4, 36 + total * 4, true); txt(8, 'WAVE');
  txt(12, 'fmt '); dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, 2, true);
  dv.setUint32(24, sr, true); dv.setUint32(28, sr * 4, true); dv.setUint16(32, 4, true); dv.setUint16(34, 16, true);
  txt(36, 'data'); dv.setUint32(40, total * 4, true);
  s.spielen = true;
  const L = new Float32Array(4096), R = new Float32Array(4096);
  let fertig = 0, o = 44;
  const kurz = v => v >= 1 ? 32767 : v <= -1 ? -32767 : Math.trunc(v * 32767);
  while (fertig < total) {
    if (fertig >= ausAb) s.spielen = false;
    let n = Math.min(4096, total - fertig);
    if (s.spielen && fertig + n > ausAb) n = ausAb - fertig;
    s.render(L, R, n);
    for (let i = 0; i < n; i++) { dv.setInt16(o, kurz(L[i]), true); dv.setInt16(o + 2, kurz(R[i]), true); o += 4; }
    fertig += n;
  }
  return buf;
}

// ------------------------------------------------------------------
// AudioWorklet
// ------------------------------------------------------------------

if (typeof registerProcessor === 'function') {
  class TonProzessor extends AudioWorkletProcessor {
    constructor() {
      super();
      this.s = new Synth(sampleRate);
      this.zaehler = 0;
      this.warStill = true;
      this.port.onmessage = e => {
        const m = e.data;
        if (m.zustand) this.s.setzen(m.zustand);
        if (m.spielen !== undefined) this.s.spielen = m.spielen;
        if (m.gleiten === 'start') this.s.starteGleiten();
        else if (m.gleiten === 'stopp') this.s.gleitAn = false;
      };
    }

    process(inputs, outputs) {
      const out = outputs[0];
      const L = out[0], R = out.length > 1 ? out[1] : new Float32Array(L.length);
      this.s.render(L, R, L.length);
      this.zaehler += L.length;
      const still = this.s.istStill && !this.s.spielen;
      // rund 20× pro Sekunde (und sofort beim Verstummen) Pegel und Gleitton melden
      if (this.zaehler >= sampleRate / 20 || (still && !this.warStill)) {
        this.zaehler = 0;
        const s = this.s;
        const gz = s.toene.find(t => t.id === s.gleitZielId);
        this.port.postMessage({ spL: s.spitzeL, spR: s.spitzeR, clip: s.uebersteuert, still,
                                gleitAn: s.gleitAn, gleitId: s.gleitZielId, gleitFreq: gz ? gz.frequenz : 0 });
        s.spitzeL = 0; s.spitzeR = 0; s.uebersteuert = false;
      }
      this.warStill = still;
      return true;
    }
  }
  registerProcessor('tongenerator', TonProzessor);
}

if (typeof module !== 'undefined' && module.exports)
  module.exports = { Synth, welle, WELLEN, RAUSCHARTEN, MAX_TOENE, notenBeschreibung, frequenzLesen, zahlLesen, hzText,
                     vorlageText, vorlageLesen, EINGEBAUT, fft, blackmanHarris, wavErzeugen };
