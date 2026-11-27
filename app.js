// Tongenerator – Handy-Version: Oberfläche, Tonausgabe (AudioWorklet aus synth.js), Oszilloskop/Spektrum,
// Vorlagen, Timer, WAV-Export, Speichern in localStorage.
'use strict';

const $ = id => document.getElementById(id);
const SPEICHER = 'tongenerator.einstellungen', EIGENE = 'tongenerator.vorlagen';
const N = 8192;                       // Punkte für Spektrum und Oszilloskop-Puffer
let naechsteId = 1;

// Gesamter Zustand (Töne + Einstellungen); wird bei jeder Änderung an das Worklet geschickt und gespeichert
const z = {
  toene: [], master: 0.3, normalisieren: true, blendeMs: 30,
  rauschen: 0, rauschPegel: 0.3, pulsieren: false, pulsAnMs: 500, pulsAusMs: 500,
  gleitZiel: 0, gleitVon: 20, gleitBis: 20000, gleitDauer: 10, gleitLog: true, gleitArt: 0,
  kammerton: 440, timerAn: false, timerMin: 10, exportSek: 10, wach: true, schritt: '1',
};

let ctx = null, knoten = null, anaL = null, anaR = null;
let spielt = false, aktiv = false, gleitLaeuft = false, stoppUm = 0, wachSperre = null;
let pegelL = 0, pegelR = 0, clipBis = 0, spL = 0, spR = 0;

// ------------------------------------------------------------------
// Hilfen
// ------------------------------------------------------------------

const kurzDe = (v, st) => v.toLocaleString('de-DE', { maximumFractionDigits: st, useGrouping: false });
const obergrenze = () => (ctx ? ctx.sampleRate : 48000) * 0.49;

function workletZustand() {
  const zt = z.toene[z.gleitZiel];
  return Object.assign({}, z, { gleitZielId: zt ? zt.id : 0 });
}

let speicherUhr = 0;
function senden() {
  if (knoten) knoten.port.postMessage({ zustand: workletZustand() });
  clearTimeout(speicherUhr);
  speicherUhr = setTimeout(speichern, 400);
}

function speichern() {
  try {
    const opt = {};
    for (const k of ['master', 'normalisieren', 'blendeMs', 'kammerton', 'timerAn', 'timerMin', 'exportSek', 'wach', 'schritt']) opt[k] = z[k];
    localStorage.setItem(SPEICHER, JSON.stringify({ vorlage: vorlageText(Object.assign({}, z, { gleitLaeuft: false })), opt }));
  } catch (e) { }
}

function eigeneVorlagen() {
  try { return JSON.parse(localStorage.getItem(EIGENE) || '{}') || {}; } catch (e) { return {}; }
}

// ------------------------------------------------------------------
// Tonausgabe
// ------------------------------------------------------------------

async function audioStarten() {
  if (!ctx) {
    const AC = window.AudioContext || window.webkitAudioContext;
    ctx = new AC({ latencyHint: 'interactive' });
    await ctx.audioWorklet.addModule('synth.js');
    knoten = new AudioWorkletNode(ctx, 'tongenerator', { numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [2] });
    const teiler = ctx.createChannelSplitter(2);
    anaL = ctx.createAnalyser(); anaR = ctx.createAnalyser();
    for (const a of [anaL, anaR]) { a.fftSize = N; a.smoothingTimeConstant = 0; }
    knoten.connect(ctx.destination);
    knoten.connect(teiler);
    teiler.connect(anaL, 0); teiler.connect(anaR, 1);
    knoten.port.onmessage = e => vomWorklet(e.data);
    $('rateInfo').textContent = 'Abtastrate des Geräts: ' + ctx.sampleRate.toLocaleString('de-DE') + ' Hz (höchste Frequenz ' +
      kurzDe(obergrenze(), 0) + ' Hz). Vorsicht mit Kopfhörern: lieber leise anfangen. Frequenz als Zahl oder Note (A4, C#5, H3; B = B♭).';
  }
  if (ctx.state !== 'running') await ctx.resume();
}

async function starten() {
  if (document.activeElement && document.activeElement.blur) document.activeElement.blur();   // offene Eingaben übernehmen
  try { await audioStarten(); }
  catch (e) { alert('Die Tonausgabe ließ sich nicht starten: ' + e.message); return; }
  knoten.port.postMessage({ zustand: workletZustand(), spielen: true });
  if (gleitLaeuft) knoten.port.postMessage({ gleiten: 'start' });
  spielt = true; aktiv = true;
  stoppUm = Date.now() + z.timerMin * 60000;
  wachHalten();
  startAnzeigen();
  anstossen();
}

function stoppen() {
  spielt = false;
  if (knoten) knoten.port.postMessage({ spielen: false });
  startAnzeigen();
}

function vomWorklet(m) {
  spL = Math.max(spL, m.spL); spR = Math.max(spR, m.spR);
  if (m.clip) clipBis = Date.now() + 1500;
  if (m.gleitAn) {
    const t = z.toene.find(x => x.id === m.gleitId);
    if (t) { t.frequenz = m.gleitFreq; karteAnzeigen(t); }
  }
  if (gleitLaeuft && !m.gleitAn && spielt) {
    // Gleitton ist zu Ende (einmal): Endfrequenz übernehmen
    gleitLaeuft = false;
    const t = z.toene.find(x => x.id === m.gleitId);
    if (t) { t.frequenz = z.gleitBis; karteAnzeigen(t); }
    gleitAnzeigen();
    senden();
  }
  if (m.still && !spielt && ctx && ctx.state === 'running') {
    ctx.suspend();                // spart Akku; der nächste Start weckt die Ausgabe wieder
    aktiv = false;
    wachFreigeben();
    anstossen();
  }
}

async function wachHalten() {
  if (!z.wach || !('wakeLock' in navigator) || wachSperre) return;
  try { wachSperre = await navigator.wakeLock.request('screen'); wachSperre.addEventListener('release', () => { wachSperre = null; }); }
  catch (e) { wachSperre = null; }
}
function wachFreigeben() { if (wachSperre) { wachSperre.release().catch(() => { }); wachSperre = null; } }
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && spielt) wachHalten(); });

function startAnzeigen() {
  const b = $('start');
  b.querySelector('span').textContent = spielt ? 'Stopp' : 'Start';
  b.querySelector('svg').innerHTML = spielt ? '<rect x="0.5" y="0.5" width="9" height="9" rx="1.2" fill="currentColor"/>'
                                            : '<path d="M1.2 0 L10 5 L1.2 10 Z" fill="currentColor"/>';
}

// ------------------------------------------------------------------
// Tonkarten
// ------------------------------------------------------------------

const F_MIN = 10, F_MAX = 20000;
const fZuRegler = f => Math.round(1000 * Math.log(Math.max(F_MIN, Math.min(F_MAX, f)) / F_MIN) / Math.log(F_MAX / F_MIN));
const reglerZuF = v => F_MIN * Math.pow(F_MAX / F_MIN, v / 1000);

function karteBauen(t, i) {
  const d = document.createElement('div');
  d.className = 'ton';
  d.dataset.id = t.id;
  d.innerHTML = `
    <div class="z1">
      <button class="schalter" aria-label="Ton an/aus"></button>
      <span class="name">Ton ${i + 1}</span>
      <span class="note"></span>
      <select class="feld form" aria-label="Wellenform"><option value="0">Sinus</option><option value="1">Rechteck</option>
        <option value="2">Dreieck</option><option value="3">Sägezahn</option></select>
      <button class="weg" aria-label="Ton entfernen">×</button>
    </div>
    <div class="z2">
      <button class="knopf klein okt" data-f="0.5" aria-label="Oktave tiefer">÷2</button>
      <button class="knopf klein minus" aria-label="tiefer">−</button>
      <input class="feld freq" autocomplete="off" autocapitalize="off" spellcheck="false" enterkeyhint="done" aria-label="Frequenz">
      <span class="hz">Hz</span>
      <button class="knopf klein plus" aria-label="höher">+</button>
      <button class="knopf klein okt" data-f="2" aria-label="Oktave höher">×2</button>
    </div>
    <input type="range" class="fregler" min="0" max="1000" aria-label="Frequenz (logarithmisch)">
    <div class="zeilen3">
      <div class="z3"><label>Lautst.</label><input type="range" class="laut" min="0" max="100"><span class="wert lautTxt"></span></div>
      <div class="z3"><label>Balance</label><input type="range" class="bal" min="-100" max="100"><span class="wert balTxt"></span></div>
      <div class="z3"><label>Phase</label><input class="feld phase" inputmode="decimal"><span class="grad">°</span></div>
    </div>`;
  const q = s => d.querySelector(s);

  q('.schalter').onclick = () => { t.an = !t.an; karteAnzeigen(t); senden(); };
  q('.weg').onclick = () => tonEntfernen(t);
  q('.form').onchange = e => { t.form = +e.target.value; senden(); };
  const freq = q('.freq');
  const lesen = () => {
    const f = frequenzLesen(freq.value, z.kammerton);
    if (f !== null) frequenzSetzen(t, f); else karteAnzeigen(t);
  };
  freq.addEventListener('change', lesen);
  freq.addEventListener('keydown', e => { if (e.key === 'Enter') { freq.blur(); } });
  freq.addEventListener('focus', () => freq.select());
  for (const b of d.querySelectorAll('.okt')) b.onclick = () => frequenzSetzen(t, t.frequenz * +b.dataset.f);
  wiederholen(q('.minus'), () => schritt(t, -1));
  wiederholen(q('.plus'), () => schritt(t, 1));
  q('.fregler').addEventListener('input', e => {
    let f = reglerZuF(+e.target.value);
    f = f < 100 ? Math.round(f * 10) / 10 : Math.round(f);
    frequenzSetzen(t, f, false);
  });
  q('.fregler').addEventListener('dblclick', () => frequenzSetzen(t, 440));
  q('.laut').addEventListener('input', e => { t.lautstaerke = +e.target.value / 100; karteAnzeigen(t); senden(); });
  q('.laut').addEventListener('dblclick', () => { t.lautstaerke = 0.5; karteAnzeigen(t); senden(); });
  q('.bal').addEventListener('input', e => { t.balance = +e.target.value / 100; karteAnzeigen(t); senden(); });
  q('.bal').addEventListener('dblclick', () => { t.balance = 0; karteAnzeigen(t); senden(); });
  q('.phase').addEventListener('change', e => {
    const v = zahlLesen(e.target.value);
    if (v !== null) t.phase = ((v % 360) + 360) % 360;
    karteAnzeigen(t); senden();
  });
  return d;
}

// Knopf, der beim Festhalten wiederholt
function wiederholen(knopf, aktion) {
  let uhr = 0, intervall = 0;
  const ende = () => { clearTimeout(uhr); clearInterval(intervall); };
  knopf.addEventListener('pointerdown', e => {
    e.preventDefault();
    aktion();
    uhr = setTimeout(() => { intervall = setInterval(aktion, 70); }, 420);
  });
  for (const ev of ['pointerup', 'pointerleave', 'pointercancel']) knopf.addEventListener(ev, ende);
  knopf.addEventListener('contextmenu', e => e.preventDefault());
}

function schritt(t, richtung) {
  let f = t.frequenz;
  if (z.schritt === 'ht') f *= Math.pow(2, richtung / 12);
  else { const s = +z.schritt; f = Math.round((f + richtung * s) / s) * s; }
  frequenzSetzen(t, f);
}

function frequenzSetzen(t, f, regler = true) {
  t.frequenz = Math.max(0.1, Math.min(obergrenze(), f));
  if (gleitLaeuft && z.toene[z.gleitZiel] === t) gleitStoppen();
  karteAnzeigen(t, regler);
  senden();
}

function karteAnzeigen(t, regler = true) {
  const d = document.querySelector(`.ton[data-id="${t.id}"]`);
  if (!d) return;
  const q = s => d.querySelector(s);
  d.classList.toggle('aus', !t.an);
  q('.schalter').classList.toggle('an', t.an);
  const freq = q('.freq');
  if (document.activeElement !== freq) freq.value = hzText(t.frequenz);
  q('.note').textContent = notenBeschreibung(t.frequenz, z.kammerton);
  if (regler) q('.fregler').value = fZuRegler(t.frequenz);
  q('.form').value = t.form;
  q('.laut').value = Math.round(t.lautstaerke * 100);
  q('.lautTxt').textContent = Math.round(t.lautstaerke * 100) + ' %';
  q('.bal').value = Math.round(t.balance * 100);
  const b = Math.round(t.balance * 100);
  q('.balTxt').textContent = b === 0 ? 'Mitte' : b < 0 ? 'L ' + (-b) : 'R ' + b;
  const ph = q('.phase');
  if (document.activeElement !== ph) ph.value = kurzDe(t.phase, 1);
}

function kartenNeu() {
  const box = $('toene');
  box.innerHTML = '';
  z.toene.forEach((t, i) => { box.appendChild(karteBauen(t, i)); karteAnzeigen(t); });
  $('leer').style.display = z.toene.length ? 'none' : '';
  $('plus').disabled = z.toene.length >= MAX_TOENE;
  gleitTonFuellen();
}

function tonHinzufuegen() {
  if (z.toene.length >= MAX_TOENE) return;
  let f = 440;
  if (z.toene.length) {
    const g = z.toene[z.toene.length - 1].frequenz * 1.5;
    if (g <= 20000 && g <= obergrenze()) f = Math.round(g * 100) / 100;
  }
  z.toene.push({ id: naechsteId++, an: true, frequenz: f, lautstaerke: 0.5, balance: 0, phase: 0, form: 0 });
  kartenNeu();
  senden();
  const letzte = $('toene').lastElementChild;
  if (letzte) letzte.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

function tonEntfernen(t) {
  const i = z.toene.indexOf(t);
  if (i < 0) return;
  if (gleitLaeuft && z.gleitZiel === i) gleitStoppen();
  z.toene.splice(i, 1);
  if (z.gleitZiel > i) z.gleitZiel--;
  kartenNeu();
  senden();
}

// ------------------------------------------------------------------
// Vorlagen
// ------------------------------------------------------------------

function vorlagenFuellen(auswahl) {
  const s = $('vorlagen');
  s.innerHTML = '<option value="">Vorlage wählen …</option>';
  const g1 = document.createElement('optgroup'); g1.label = 'Eingebaut';
  EINGEBAUT.forEach((v, i) => g1.appendChild(new Option(v.name, 'e' + i)));
  s.appendChild(g1);
  const eigene = eigeneVorlagen();
  const namen = Object.keys(eigene).sort((a, b) => a.localeCompare(b, 'de'));
  if (namen.length) {
    const g2 = document.createElement('optgroup'); g2.label = 'Eigene';
    for (const n of namen) g2.appendChild(new Option(n, 'u' + n));
    s.appendChild(g2);
  }
  s.value = auswahl || '';
  $('vLoeschen').disabled = !(s.value || '').startsWith('u');
}

function vorlageAnwenden(text, vonListe) {
  const v = vorlageLesen(text);
  if (gleitLaeuft) gleitStoppen();
  z.toene = v.toene.map(t => Object.assign({ id: naechsteId++ }, t));
  for (const k of ['rauschen', 'rauschPegel', 'pulsieren', 'pulsAnMs', 'pulsAusMs', 'gleitZiel', 'gleitVon', 'gleitBis', 'gleitDauer', 'gleitLog', 'gleitArt'])
    z[k] = v[k];
  kartenNeu();
  seiteAnzeigen();
  senden();
  if (vonListe && v.gleitLaeuft) gleitStarten();
}

$('vorlagen').onchange = e => {
  const w = e.target.value;
  $('vLoeschen').disabled = !w.startsWith('u');
  if (w.startsWith('e')) vorlageAnwenden(EINGEBAUT[+w.slice(1)].text, true);
  else if (w.startsWith('u')) { const t = eigeneVorlagen()[w.slice(1)]; if (t) vorlageAnwenden(t, true); }
};
$('vSpeichern').onclick = () => {
  const name = (prompt('Name der Vorlage:', 'Meine Vorlage') || '').trim();
  if (!name) return;
  const e = eigeneVorlagen();
  if (e[name] && !confirm('„' + name + '“ gibt es schon. Ersetzen?')) return;
  e[name] = vorlageText(Object.assign({}, z, { gleitLaeuft }));
  localStorage.setItem(EIGENE, JSON.stringify(e));
  vorlagenFuellen('u' + name);
};
$('vLoeschen').onclick = () => {
  const w = $('vorlagen').value;
  if (!w.startsWith('u')) return;
  const name = w.slice(1);
  if (!confirm('Vorlage „' + name + '“ löschen?')) return;
  const e = eigeneVorlagen();
  delete e[name];
  localStorage.setItem(EIGENE, JSON.stringify(e));
  vorlagenFuellen('');
};

// ------------------------------------------------------------------
// Seitenbereiche (Rauschen, Gleitton, Pulsieren, Timer, Export, Ausgabe)
// ------------------------------------------------------------------

function zahlFeld(id, holen, setzen, min, max, st, frequenz) {
  const f = $(id);
  const zeigen = () => { if (document.activeElement !== f) f.value = kurzDe(holen(), st); };
  f.addEventListener('change', () => {
    const v = frequenz ? frequenzLesen(f.value, z.kammerton) : zahlLesen(f.value);
    if (v !== null) setzen(Math.max(min, Math.min(max, v)));
    f.value = kurzDe(holen(), st);
    seiteAnzeigen();
    senden();
  });
  f.addEventListener('keydown', e => { if (e.key === 'Enter') f.blur(); });
  zahlFeld.alle.push(zeigen);
}
zahlFeld.alle = [];

function schalter(id, holen, setzen) {
  const b = $(id);
  b.onclick = () => { setzen(!holen()); seiteAnzeigen(); senden(); };
  schalter.alle.push(() => b.classList.toggle('an', !!holen()));
}
schalter.alle = [];

function gleitTonFuellen() {
  const s = $('gleitTon');
  s.innerHTML = '';
  z.toene.forEach((t, i) => s.appendChild(new Option('Ton ' + (i + 1), i)));
  if (z.gleitZiel >= z.toene.length) z.gleitZiel = Math.max(0, z.toene.length - 1);
  s.value = z.gleitZiel;
}

function gleitStarten() {
  if (!z.toene.length) tonHinzufuegen();
  if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
  gleitLaeuft = true;
  gleitAnzeigen();
  senden();
  if (knoten) knoten.port.postMessage({ gleiten: 'start' });
  if (!spielt) starten();
}

function gleitStoppen() {
  gleitLaeuft = false;
  if (knoten) knoten.port.postMessage({ gleiten: 'stopp' });
  gleitAnzeigen();
}

function gleitAnzeigen() {
  $('gleitStart').textContent = gleitLaeuft ? 'Gleitton stoppen' : 'Gleitton starten';
  const t = z.toene[z.gleitZiel];
  $('gleitZusatz').textContent = gleitLaeuft && t ? hzText(Math.round(t.frequenz * 10) / 10) + ' Hz' : '';
}

function seiteAnzeigen() {
  $('master').value = Math.round(z.master * 100);
  $('masterTxt').textContent = Math.round(z.master * 100) + ' %';
  $('rauschArt').value = z.rauschen;
  $('rauschPegel').value = Math.round(z.rauschPegel * 100);
  $('rauschTxt').textContent = Math.round(z.rauschPegel * 100) + ' %';
  $('rauschZusatz').textContent = z.rauschen ? ['', 'weiß', 'rosa', 'braun'][z.rauschen] + ' · ' + Math.round(z.rauschPegel * 100) + ' %' : '';
  $('gleitVerlauf').value = z.gleitLog ? 1 : 0;
  $('gleitArt').value = z.gleitArt;
  $('pulsZusatz').textContent = z.pulsieren ? z.pulsAnMs + ' / ' + z.pulsAusMs + ' ms' : '';
  $('schritt').value = z.schritt;
  for (const f of zahlFeld.alle) f();
  for (const s of schalter.alle) s();
  gleitTonFuellen();
  gleitAnzeigen();
}

function seiteEinrichten() {
  $('master').addEventListener('input', e => { z.master = +e.target.value / 100; $('masterTxt').textContent = e.target.value + ' %'; senden(); });
  $('rauschArt').onchange = e => { z.rauschen = +e.target.value; seiteAnzeigen(); senden(); };
  $('rauschPegel').addEventListener('input', e => { z.rauschPegel = +e.target.value / 100; seiteAnzeigen(); senden(); });
  $('gleitTon').onchange = e => { if (gleitLaeuft) gleitStoppen(); z.gleitZiel = +e.target.value; senden(); };
  zahlFeld('gleitVon', () => z.gleitVon, v => z.gleitVon = v, 0.1, 96000, 2, true);
  zahlFeld('gleitBis', () => z.gleitBis, v => z.gleitBis = v, 0.1, 96000, 2, true);
  zahlFeld('gleitDauer', () => z.gleitDauer, v => z.gleitDauer = v, 0.05, 3600, 2);
  $('gleitVerlauf').onchange = e => { z.gleitLog = e.target.value === '1'; senden(); };
  $('gleitArt').onchange = e => { z.gleitArt = +e.target.value; senden(); };
  $('gleitStart').onclick = () => gleitLaeuft ? gleitStoppen() : gleitStarten();
  schalter('pulsSchalter', () => z.pulsieren, v => z.pulsieren = v);
  zahlFeld('pulsAn', () => z.pulsAnMs, v => z.pulsAnMs = Math.round(v), 1, 600000, 0);
  zahlFeld('pulsAus', () => z.pulsAusMs, v => z.pulsAusMs = Math.round(v), 1, 600000, 0);
  schalter('timerSchalter', () => z.timerAn, v => { z.timerAn = v; stoppUm = Date.now() + z.timerMin * 60000; });
  zahlFeld('timerMin', () => z.timerMin, v => { z.timerMin = v; stoppUm = Date.now() + v * 60000; }, 0.1, 1440, 2);
  zahlFeld('exportSek', () => z.exportSek, v => z.exportSek = v, 0.1, 600, 2);
  zahlFeld('kammerton', () => z.kammerton, v => { z.kammerton = v; z.toene.forEach(t => karteAnzeigen(t)); }, 400, 480, 2);
  zahlFeld('blende', () => z.blendeMs, v => z.blendeMs = Math.round(v), 0, 5000, 0);
  schalter('normSchalter', () => z.normalisieren, v => z.normalisieren = v);
  schalter('wachSchalter', () => z.wach, v => { z.wach = v; if (v && spielt) wachHalten(); else if (!v) wachFreigeben(); });
  $('schritt').onchange = e => { z.schritt = e.target.value; speichern(); };
  $('plus').onclick = tonHinzufuegen;
  $('start').onclick = () => spielt ? stoppen() : starten();
  $('export').onclick = wavSpeichern;
  $('frieren').onclick = () => einfrieren(!eingefroren);

  // Leertaste/Esc bei Tastatur (Tablet, PC)
  document.addEventListener('keydown', e => {
    const el = document.activeElement;
    const tippen = el && (el.tagName === 'INPUT' && el.type !== 'range' || el.tagName === 'SELECT');
    if (e.key === ' ' && !tippen) { e.preventDefault(); spielt ? stoppen() : starten(); }
    else if (e.key === 'Escape' && spielt) stoppen();
  });
}

// ------------------------------------------------------------------
// WAV-Export
// ------------------------------------------------------------------

async function wavSpeichern() {
  if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
  if (!z.toene.length && !z.rauschen) { alert('Es ist kein Ton eingestellt.'); return; }
  const knopf = $('export');
  knopf.disabled = true; knopf.textContent = 'Wird berechnet …';
  await new Promise(r => setTimeout(r, 30));
  try {
    const buf = wavErzeugen(workletZustand(), z.exportSek, 48000, gleitLaeuft);
    const an = z.toene.filter(t => t.an).slice(0, 4).map(t => hzText(t.frequenz) + ' Hz').join(' + ');
    const name = (an || (z.rauschen ? 'Rauschen' : 'Ton')).replace(/[\\/:*?"<>|]/g, '_') + '.wav';
    const datei = new File([buf], name, { type: 'audio/wav' });
    if (navigator.canShare && navigator.canShare({ files: [datei] })) {
      try { await navigator.share({ files: [datei], title: name }); return; }
      catch (e) { if (e.name === 'AbortError') return; }
    }
    const url = URL.createObjectURL(datei);
    const a = document.createElement('a');
    a.href = url; a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  } catch (e) { alert('Speichern fehlgeschlagen: ' + e.message); }
  finally { knopf.disabled = false; knopf.textContent = 'WAV speichern / teilen'; }
}

// ------------------------------------------------------------------
// Oszilloskop, Spektrum, Pegel
// ------------------------------------------------------------------

const datL = new Float32Array(N), datR = new Float32Array(N);
const re = new Float64Array(N), im = new Float64Array(N), glatt = new Float64Array(N / 2).fill(-200), fenster = blackmanHarris(N);
let eingefroren = false, cursorX = -1;
let aus = { L: new Float32Array(0), R: new Float32Array(0), n: 0, sr: 48000, dauer: 0, zoom: 1, stereo: false };

function leinwand(c) {
  const dpr = window.devicePixelRatio || 1;
  const w = Math.max(1, Math.round(c.clientWidth * dpr)), h = Math.max(1, Math.round(c.clientHeight * dpr));
  if (c.width !== w || c.height !== h) { c.width = w; c.height = h; }
  const g = c.getContext('2d');
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  return [g, c.clientWidth, c.clientHeight];
}

// Ausschnitt mit Trigger auf steigenden Nulldurchgang, ≈ 3 Perioden des tiefsten Tons (wie in der Windows-App)
function erfassen() {
  anaL.getFloatTimeDomainData(datL);
  anaR.getFloatTimeDomainData(datR);
  const sr = ctx.sampleRate;
  let f0 = 0;
  for (const t of z.toene) if (t.an && t.lautstaerke > 0 && t.frequenz >= 1 && (f0 === 0 || t.frequenz < f0)) f0 = t.frequenz;
  let dauer = f0 > 0 ? 3 / f0 : 0.01;
  dauer = Math.max(0.0005, Math.min(0.05, dauer));
  const n = Math.max(16, Math.min(4096, Math.round(dauer * sr)));
  const suche = f0 > 0 ? Math.min(N - n - 2, Math.round(sr / f0 * 1.5 + 2)) : 0;
  const start = N - n - 1;
  let trig = start;
  for (let k = 0; k < suche; k++) {
    const i0 = start - k - 1, i1 = start - k;
    if (i0 < 0) break;
    if (datL[i0] + datR[i0] < 0 && datL[i1] + datR[i1] >= 0) { trig = i1; break; }
  }
  let spitze = 0, stereo = false;
  const L = new Float32Array(n), R = new Float32Array(n);
  for (let j = 0; j < n; j++) {
    L[j] = datL[trig + j]; R[j] = datR[trig + j];
    spitze = Math.max(spitze, Math.abs(L[j]), Math.abs(R[j]));
    if (Math.abs(L[j] - R[j]) > 1e-4) stereo = true;
  }
  let zoom = spitze > 1e-5 ? Math.min(1000, 0.95 / spitze) : 1;
  if (zoom < 1) zoom = 1;
  aus = { L, R, n, sr, dauer: n / sr, zoom, stereo };
}

function einfrieren(an) {
  if (an && aktiv) erfassen();
  eingefroren = an;
  const b = $('frieren');
  b.querySelector('span').textContent = an ? 'Weiter' : 'Einfrieren';
  b.querySelector('svg').innerHTML = an ? '<path d="M1.2 0 L10 5 L1.2 10 Z" fill="currentColor"/>'
    : '<rect x="1" y="0.5" width="3" height="9" fill="currentColor"/><rect x="6" y="0.5" width="3" height="9" fill="currentColor"/>';
  anstossen();
}

function oszZeichnen() {
  const [g, W, H] = leinwand($('osz'));
  g.fillStyle = '#141414'; g.fillRect(0, 0, W, H);
  const mid = H / 2, hh = H / 2 - 6;
  g.strokeStyle = eingefroren ? '#3A3A3A' : '#2A2A2A'; g.lineWidth = 1;
  g.beginPath();
  for (let i = 1; i < 10; i++) { const x = Math.round(W * i / 10) + 0.5; g.moveTo(x, 0); g.lineTo(x, H); }
  for (const y of [mid, mid - hh, mid + hh]) { g.moveTo(0, Math.round(y) + 0.5); g.lineTo(W, Math.round(y) + 0.5); }
  g.stroke();
  g.font = '12px ' + getComputedStyle(document.body).fontFamily;
  if (aktiv && !eingefroren) erfassen();
  if (aus.n < 2 || !(aktiv || eingefroren)) {
    g.fillStyle = '#6B6B6B'; g.textAlign = 'center'; g.fillText('Gestoppt', W / 2, mid + 4); g.textAlign = 'left';
    $('oszInfo').textContent = '';
    return;
  }
  const n = aus.n, X = j => W * j / (n - 1), Y = v => mid - v * aus.zoom * hh;
  const linie = (arr, farbe) => {
    g.strokeStyle = farbe; g.lineWidth = 1.5; g.beginPath();
    for (let j = 0; j < n; j++) { if (j) g.lineTo(X(j), Y(arr[j])); else g.moveTo(X(j), Y(arr[j])); }
    g.stroke();
  };
  if (aus.stereo) linie(aus.R, '#7A7A7A');
  linie(aus.L, '#EDEDED');

  let oben = eingefroren ? 'Standbild' : '';
  if (aus.stereo) oben += (oben ? ' · ' : '') + 'L hell, R grau';
  if (oben) {
    const w = g.measureText(oben).width;
    g.fillStyle = 'rgba(20,20,20,.86)'; g.fillRect(0, 0, w + 10, 19);
    g.fillStyle = eingefroren ? '#E3A857' : '#9E9E9E'; g.fillText(oben, 5, 14);
  }
  if (cursorX >= 0) {
    const j = Math.max(0, Math.min(n - 1, Math.round(cursorX / W * (n - 1))));
    const x = X(j);
    g.setLineDash([4, 3]); g.strokeStyle = '#8A8A8A'; g.lineWidth = 1;
    g.beginPath(); g.moveTo(x, 0); g.lineTo(x, H); g.stroke(); g.setLineDash([]);
    g.fillStyle = '#E6E6E6'; g.beginPath(); g.arc(x, Y(aus.L[j]), 3.5, 0, 7); g.fill();
    if (aus.stereo) { g.fillStyle = '#9A9A9A'; g.beginPath(); g.arc(x, Y(aus.R[j]), 3.5, 0, 7); g.fill(); }
    let t = 't ' + kurzDe(j * 1000 / aus.sr, 3) + ' ms   L ' + aus.L[j].toLocaleString('de-DE', { minimumFractionDigits: 3, maximumFractionDigits: 3 });
    if (aus.stereo) t += '   R ' + aus.R[j].toLocaleString('de-DE', { minimumFractionDigits: 3, maximumFractionDigits: 3 });
    const tw = g.measureText(t).width + 10;
    const bx = x + 8 + tw < W ? x + 8 : Math.max(0, x - 8 - tw);
    g.fillStyle = 'rgba(31,31,31,.92)'; g.fillRect(bx, H - 26, tw, 20);
    g.strokeStyle = '#333333'; g.strokeRect(bx + 0.5, H - 25.5, tw - 1, 19);
    g.fillStyle = '#EDEDED'; g.fillText(t, bx + 5, H - 12);
  }
  let info = kurzDe(aus.dauer * 1000, aus.dauer < 0.01 ? 1 : 0) + ' ms';
  if (aus.zoom > 1.05) info += ' · Zoom ×' + kurzDe(aus.zoom, aus.zoom < 10 ? 1 : 0);
  $('oszInfo').textContent = info;
}

function spekZeichnen() {
  const [g, W, H] = leinwand($('spek'));
  g.fillStyle = '#141414'; g.fillRect(0, 0, W, H);
  const sr = ctx ? ctx.sampleRate : 48000, fmin = 20, fmax = sr / 2, dbMin = -100;
  const unten = H - 16;
  const X = f => W * Math.log(f / fmin) / Math.log(fmax / fmin);
  const Y = d => unten * Math.max(0, Math.min(1, d / dbMin));
  g.strokeStyle = '#2A2A2A'; g.lineWidth = 1; g.beginPath();
  for (const f of [50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000]) if (f < fmax) { const x = Math.round(X(f)) + 0.5; g.moveTo(x, 0); g.lineTo(x, unten); }
  for (let d = -20; d > dbMin; d -= 20) { const y = Math.round(Y(d)) + 0.5; g.moveTo(0, y); g.lineTo(W, y); }
  g.moveTo(0, unten + 0.5); g.lineTo(W, unten + 0.5);
  g.stroke();
  g.font = '11px ' + getComputedStyle(document.body).fontFamily;
  g.fillStyle = '#6B6B6B';
  for (const f of [20, 100, 1000, 10000]) g.fillText(f >= 1000 ? f / 1000 + 'k' : String(f), Math.max(2, X(f) - (f === 20 ? 0 : 8)), H - 3);
  for (let d = -20; d > dbMin; d -= 20) g.fillText(String(d), 3, Y(d) - 3);
  if (!aktiv) {
    glatt.fill(-200);
    g.font = '12px ' + getComputedStyle(document.body).fontFamily;
    g.textAlign = 'center'; g.fillText('Gestoppt', W / 2, unten / 2 + 4); g.textAlign = 'left';
    $('spekInfo').textContent = '';
    return;
  }
  if (!(aktiv && !eingefroren && aus.n)) { anaL.getFloatTimeDomainData(datL); anaR.getFloatTimeDomainData(datR); }
  let summe = 0;
  for (let j = 0; j < N; j++) { re[j] = (datL[j] + datR[j]) * 0.5 * fenster[j]; im[j] = 0; summe += fenster[j]; }
  fft(re, im);
  const k2 = 2 / summe;
  for (let k = 0; k < N / 2; k++) {
    const d = 20 * Math.log10(Math.hypot(re[k], im[k]) * k2 + 1e-12);
    glatt[k] = d > glatt[k] ? d : glatt[k] + (d - glatt[k]) * 0.35;
  }
  const binHz = sr / N;
  let sk = -1;
  for (let k = Math.floor(fmin / binHz); k < N / 2 - 1; k++) if (sk < 0 || glatt[k] > glatt[sk]) sk = k;
  g.beginPath(); g.moveTo(0, unten);
  for (let px = 0; px <= W; px++) {
    const fa = fmin * Math.pow(fmax / fmin, px / W), fb = fmin * Math.pow(fmax / fmin, (px + 1) / W);
    let ka = Math.max(1, Math.min(N / 2 - 1, Math.floor(fa / binHz)));
    const kb = Math.max(ka, Math.min(N / 2 - 1, Math.floor(fb / binHz)));
    let v = -200;
    if (kb > ka) for (let k = ka; k <= kb; k++) v = Math.max(v, glatt[k]);
    else {
      const pos = fa / binHz, k0 = Math.max(1, Math.min(N / 2 - 2, Math.floor(pos))), t = Math.max(0, Math.min(1, pos - k0));
      v = glatt[k0] * (1 - t) + glatt[k0 + 1] * t;
    }
    g.lineTo(px, Y(v));
  }
  g.lineTo(W, unten); g.closePath();
  g.fillStyle = 'rgba(230,230,230,.27)'; g.fill();
  g.strokeStyle = '#EDEDED'; g.lineWidth = 1.2; g.stroke();
  if (sk > 0 && glatt[sk] > -90) {
    const a = glatt[sk - 1], b = glatt[sk], c = glatt[sk + 1], nn = a - 2 * b + c;
    const fs = (sk + (Math.abs(nn) > 1e-12 ? 0.5 * (a - c) / nn : 0)) * sr / N;
    $('spekInfo').textContent = 'Spitze ' + hzText(fs < 100 ? Math.round(fs * 10) / 10 : Math.round(fs)) + ' Hz · ' + Math.round(glatt[sk]) + ' dB';
  } else $('spekInfo').textContent = '';
}

function pegelZeichnen() {
  const [g, W, H] = leinwand($('pegel'));
  g.clearRect(0, 0, W, H);
  pegelL = Math.max(spL, pegelL * 0.86); pegelR = Math.max(spR, pegelR * 0.86); spL = spR = 0;
  if (!aktiv) pegelL = pegelR = 0;
  const clip = Date.now() < clipBis;
  const anteil = v => v <= 1e-6 ? 0 : Math.max(0, Math.min(1, (20 * Math.log10(v) + 60) / 60));
  const bh = 6, y0 = (H - 2 * bh - 4) / 2;
  [pegelL, pegelR].forEach((v, k) => {
    const y = y0 + k * (bh + 4);
    g.fillStyle = '#2A2A2A'; g.fillRect(0, y, W, bh);
    g.fillStyle = clip ? '#E3A857' : '#C8C8C8'; g.fillRect(0, y, W * anteil(v), bh);
    g.fillStyle = '#0E0E0E';
    for (const db of [-40, -20, -6]) g.fillRect(Math.round(W * (db + 60) / 60), y, 1, bh);
  });
}

function statusAnzeigen() {
  const an = z.toene.filter(t => t.an).length;
  let was = an === 1 ? '1 Ton' : an + ' Töne';
  if (z.rauschen) was = an ? was + ' + Rauschen' : 'Rauschen';
  let rest = '';
  if (spielt && z.timerAn) {
    const ms = stoppUm - Date.now();
    if (ms <= 0) { stoppen(); return; }
    const s = Math.ceil(ms / 1000);
    rest = Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
  }
  $('timerZusatz').textContent = rest ? 'noch ' + rest : z.timerAn ? z.timerMin + ' min' : '';
  $('status').textContent = spielt ? 'Spielt · ' + was + (rest ? ' · stoppt in ' + rest : '') : 'Gestoppt';
  gleitAnzeigen();
}

// Zeichnen nur, solange etwas läuft (spart Akku)
let rafLaeuft = false;
function anstossen() { if (!rafLaeuft) { rafLaeuft = true; requestAnimationFrame(schleife); } }
function schleife() {
  oszZeichnen();
  spekZeichnen();
  pegelZeichnen();
  statusAnzeigen();
  if (aktiv) requestAnimationFrame(schleife); else rafLaeuft = false;
}
setInterval(() => { if (spielt) statusAnzeigen(); }, 500);   // Timer auch bei verdecktem Bildschirm

// Messcursor: Maus darüber oder Finger ziehen; Mausklick = einfrieren/weiter
(() => {
  const c = $('osz');
  let finger = false;
  const setzen = e => { const r = c.getBoundingClientRect(); cursorX = Math.max(0, Math.min(r.width, e.clientX - r.left)); anstossen(); };
  c.addEventListener('pointerdown', e => { if (e.pointerType !== 'mouse') { finger = true; c.setPointerCapture(e.pointerId); setzen(e); } });
  c.addEventListener('pointermove', e => { if (e.pointerType === 'mouse' || finger) setzen(e); });
  c.addEventListener('pointerup', e => { if (e.pointerType !== 'mouse') { finger = false; } });
  c.addEventListener('pointerleave', e => { if (e.pointerType === 'mouse') { cursorX = -1; anstossen(); } });
  c.addEventListener('click', e => { if (e.pointerType === 'mouse' || e.pointerType === undefined) { if (aktiv || eingefroren) einfrieren(!eingefroren); } });
})();
window.addEventListener('resize', anstossen);

// ------------------------------------------------------------------
// Start
// ------------------------------------------------------------------

(function laden() {
  let gespeichert = null;
  try { gespeichert = JSON.parse(localStorage.getItem(SPEICHER) || 'null'); } catch (e) { }
  if (gespeichert && gespeichert.opt) Object.assign(z, gespeichert.opt);
  z.master = Math.max(0, Math.min(1, +z.master || 0));
  seiteEinrichten();
  vorlagenFuellen('');
  vorlageAnwenden(gespeichert && gespeichert.vorlage ? gespeichert.vorlage : EINGEBAUT[0].text, false);
  startAnzeigen();
  anstossen();
  if ('serviceWorker' in navigator && location.protocol !== 'file:') navigator.serviceWorker.register('sw.js').catch(() => { });
})();
