/* Darts Counter – Effekte: Bust-Animation und Sieger-Hymne („Regio-Thor-Hymne“).
   Alles läuft lokal im Browser. Töne werden mit der Web-Audio-Schnittstelle erzeugt, es wird nichts geladen.
   Liegt später eine echte Aufnahme vor, HYMN_FILE auf den Pfad setzen (z. B. '/audio/regio-thor-hymne.mp3'),
   dann wird diese statt der eingebauten Melodie gespielt. */
(function () {
  'use strict';

  const HYMN_FILE = null;
  const KEY_MUTE = 'darts-fx-mute';

  let muted = false;
  try { muted = localStorage.getItem(KEY_MUTE) === '1'; } catch (e) { /* egal */ }

  let ac = null, master = null;
  /** AudioContext beim ersten Antippen anlegen – Browser erlauben Ton erst nach einer Berührung. */
  function ctx() {
    if (!ac) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return null;
      ac = new AC();
      master = ac.createGain();
      master.gain.value = 0.8;
      const comp = ac.createDynamicsCompressor(); // verhindert Übersteuern bei vielen Tönen gleichzeitig
      master.connect(comp); comp.connect(ac.destination);
    }
    if (ac.state === 'suspended') ac.resume().catch(() => {});
    return ac;
  }
  document.addEventListener('pointerdown', () => { if (!muted) ctx(); }, { capture: true, passive: true });

  const vibrate = (p) => { try { if (navigator.vibrate) navigator.vibrate(p); } catch (e) { /* egal */ } };
  const reduced = () => window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
  const freq = (midi) => 440 * Math.pow(2, (midi - 69) / 12);

  let noiseBuf = null;
  function noise() {
    if (!noiseBuf) {
      noiseBuf = ac.createBuffer(1, ac.sampleRate * 2, ac.sampleRate);
      const d = noiseBuf.getChannelData(0);
      for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    }
    const s = ac.createBufferSource();
    s.buffer = noiseBuf;
    return s;
  }

  /** Ein Ton mit Hüllkurve. out = Ziel (Gain), type = Wellenform. */
  function tone(out, f, t, dur, vol, type, cutoff) {
    const o = ac.createOscillator(), g = ac.createGain(), lp = ac.createBiquadFilter();
    o.type = type || 'sawtooth';
    o.frequency.value = f;
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(cutoff || 2400, t);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(vol, t + 0.03);
    g.gain.setValueAtTime(vol, t + Math.max(0.04, dur - 0.08));
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur + 0.05);
    o.connect(lp); lp.connect(g); g.connect(out);
    o.start(t); o.stop(t + dur + 0.1);
    return o;
  }

  /** Donnergrollen: gefiltertes Rauschen, das langsam ausklingt. */
  function thunder(out, t, len, vol) {
    const s = noise(), lp = ac.createBiquadFilter(), g = ac.createGain();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(900, t);
    lp.frequency.exponentialRampToValueAtTime(120, t + len);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(vol, t + 0.04);
    g.gain.exponentialRampToValueAtTime(vol * 0.4, t + 0.5);
    g.gain.exponentialRampToValueAtTime(0.0001, t + len);
    s.loop = true;
    s.connect(lp); lp.connect(g); g.connect(out);
    s.start(t); s.stop(t + len + 0.1);
  }

  /** Pauke: tiefer Sinus mit schnellem Abfall. */
  function drum(out, t, f, vol) {
    const o = ac.createOscillator(), g = ac.createGain();
    o.type = 'sine';
    o.frequency.setValueAtTime(f * 1.6, t);
    o.frequency.exponentialRampToValueAtTime(f, t + 0.08);
    g.gain.setValueAtTime(vol, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.6);
    o.connect(g); g.connect(out);
    o.start(t); o.stop(t + 0.7);
  }

  // ---------------------------------------------------------------- Bust

  function bustSound() {
    if (muted || !ctx()) return;
    const t = ac.currentTime + 0.01, out = ac.createGain();
    out.gain.value = 0.9;
    out.connect(master);
    // „Wah-wah-wah-waaah“: absteigende Posaune
    [[58, 0.22], [57, 0.22], [56, 0.22], [55, 0.9]].reduce((at, n) => {
      const o = tone(out, freq(n[0]), at, n[1], 0.32, 'sawtooth', 1100);
      if (n[1] > 0.5) { // letzter Ton wackelt nach unten
        o.frequency.setValueAtTime(freq(n[0]), at + 0.15);
        o.frequency.linearRampToValueAtTime(freq(n[0] - 1.2), at + n[1]);
      }
      tone(out, freq(n[0] - 12), at, n[1], 0.18, 'square', 600);
      return at + n[1] + 0.03;
    }, t + 0.12);
    drum(out, t, 55, 0.9);
    thunder(out, t, 0.6, 0.35);
  }

  let bustTimer = null;
  function bust(text) {
    bustSound();
    vibrate([70, 40, 70, 40, 260]);
    let el = document.getElementById('fx-bust');
    if (el) el.remove();
    clearTimeout(bustTimer);
    el = document.createElement('div');
    el.id = 'fx-bust';
    el.className = 'fx-bust' + (reduced() ? ' calm' : '');
    el.setAttribute('role', 'status');
    el.innerHTML = '<div class="fx-bust-word">BUST!</div>' + (text ? '<div class="fx-bust-sub">' + text.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]) + '</div>' : '');
    document.body.appendChild(el);
    const stage = document.querySelector('.stage');
    if (stage && !reduced()) stage.classList.add('fx-shake'); // wird beim nächsten Neuzeichnen von selbst entfernt
    bustTimer = setTimeout(() => { el.remove(); const s = document.querySelector('.stage.fx-shake'); if (s) s.classList.remove('fx-shake'); }, 1700);
  }

  // ---------------------------------------------------------------- Sieg: Regio-Thor-Hymne

  // Eigene Melodie (D-Dur, feierlich). [MIDI-Ton, Schläge]; 0 = Pause.
  const MELODY = [
    [62, 1], [69, 1], [74, 1.5], [74, 0.5],
    [78, 1], [76, 0.5], [74, 0.5], [69, 2],
    [71, 1], [73, 1], [74, 1], [76, 1],
    [78, 3], [0, 1],
    [79, 1], [78, 0.5], [76, 0.5], [74, 1], [71, 1],
    [76, 1], [78, 0.5], [76, 0.5], [69, 2],
    [71, 1], [73, 1], [74, 1], [76, 1],
    [74, 4]
  ];
  // Grundtöne der Begleitung je Takt (4 Schläge)
  const BASS = [50, 50, 55, 57, 55, 57, 55, 50];
  const CHORD = { 50: [62, 66, 69], 55: [62, 67, 71], 57: [61, 64, 69] };

  let hymn = null;
  function stopWin() {
    if (!hymn) return;
    const h = hymn; hymn = null;
    if (h.audio) { try { h.audio.pause(); } catch (e) { /* egal */ } }
    if (h.out && ac) {
      const t = ac.currentTime;
      h.out.gain.cancelScheduledValues(t);
      h.out.gain.setValueAtTime(h.out.gain.value, t);
      h.out.gain.linearRampToValueAtTime(0, t + 0.3);
      setTimeout(() => { try { h.out.disconnect(); } catch (e) { /* egal */ } }, 400);
    }
    const f = document.getElementById('fx-thor');
    if (f) f.remove();
  }

  function playSynthHymn() {
    if (!ctx()) return null;
    const out = ac.createGain();
    out.gain.value = 0.65;
    out.connect(master);
    const beat = 0.5, t0 = ac.currentTime + 0.05;
    thunder(out, t0, 2.6, 0.7);
    drum(out, t0, 45, 1);
    const start = t0 + 1.4;
    let t = start;
    for (const [m, b] of MELODY) {
      if (m) {
        tone(out, freq(m), t, b * beat * 0.95, 0.2, 'sawtooth', 2600);
        tone(out, freq(m) * 1.004, t, b * beat * 0.95, 0.12, 'sawtooth', 2000); // leicht verstimmt = voller
      }
      t += b * beat;
    }
    BASS.forEach((root, i) => {
      const bt = start + i * 4 * beat;
      tone(out, freq(root - 12), bt, 4 * beat * 0.95, 0.22, 'triangle', 800);
      for (const c of CHORD[root]) tone(out, freq(c - 12), bt, 4 * beat * 0.95, 0.05, 'sawtooth', 1200);
      for (let k = 0; k < 4; k++) drum(out, bt + k * beat, k === 0 ? 50 : 70, k === 0 ? 0.8 : 0.35);
    });
    // Schlussakkord mit Donner
    const end = t;
    for (const c of [62, 66, 69, 74]) tone(out, freq(c), end - 4 * beat, 4 * beat, 0.06, 'sawtooth', 1800);
    thunder(out, end - 0.3, 2.2, 0.5);
    drum(out, end - 4 * beat, 40, 1);
    return { out: out };
  }

  function win() {
    stopWin();
    vibrate([100, 60, 100, 60, 400]);
    if (!reduced()) {
      const f = document.createElement('div');
      f.id = 'fx-thor';
      f.className = 'fx-thor';
      f.innerHTML = '<svg viewBox="0 0 100 200" class="bolt b1"><path d="M60 0 25 95h22L30 200 80 80H56L75 0Z"/></svg>' +
        '<svg viewBox="0 0 100 200" class="bolt b2"><path d="M60 0 25 95h22L30 200 80 80H56L75 0Z"/></svg>';
      document.body.appendChild(f);
      setTimeout(() => f.remove(), 2600);
    }
    if (muted) return;
    if (HYMN_FILE) {
      const a = new Audio(HYMN_FILE);
      hymn = { audio: a };
      a.play().catch(() => { if (hymn && hymn.audio === a) hymn = playSynthHymn(); });
    } else {
      hymn = playSynthHymn();
    }
  }

  // ---------------------------------------------------------------- Ton an/aus

  const ICON_ON = '<svg class="i" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 9v6h4l5 4V5L8 9H4Z"/><path d="M16.5 8.5a5 5 0 0 1 0 7M19 6a8.5 8.5 0 0 1 0 12"/></svg>';
  const ICON_OFF = '<svg class="i" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 9v6h4l5 4V5L8 9H4Z"/><path d="m17 9 5 6M22 9l-5 6"/></svg>';
  function buttonHtml() {
    const label = muted ? 'Ton ist aus' : 'Ton ist an';
    return '<button class="snd-btn' + (muted ? ' off' : '') + '" data-a="toggleSound" aria-label="' + label + '" title="' + label + '">' + (muted ? ICON_OFF : ICON_ON) + '</button>';
  }
  function toggleMute() {
    muted = !muted;
    try { localStorage.setItem(KEY_MUTE, muted ? '1' : '0'); } catch (e) { /* egal */ }
    if (muted) stopWin(); else ctx();
  }

  window.DartFx = { bust: bust, win: win, stopWin: stopWin, buttonHtml: buttonHtml, toggleMute: toggleMute, get muted() { return muted; } };
})();
