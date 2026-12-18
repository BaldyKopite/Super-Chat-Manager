/**
 * SuperChat Manager 2.0 — offscreen document.
 *
 * Plays the alert chime for new paid events. The tone is synthesized with
 * Web Audio (two-note "ding") so the extension ships no audio assets. The
 * service worker creates this document on demand (reason: AUDIO_PLAYBACK),
 * pings it, and closes it again after the chime completes.
 */

(() => {
  'use strict';

  let ctx = null;

  function playChime(volume) {
    const vol = Math.max(0, Math.min(1, typeof volume === 'number' ? volume : 0.7));
    try {
      ctx = ctx || new AudioContext();

      const now = ctx.currentTime;

      // Note 1: E6 (1318.5 Hz) — bright "ding".
      // Note 2: A6 (1760 Hz) — a pleasant fifth above.
      const notes = [
        { freq: 1318.5, at: 0.00, dur: 0.55 },
        { freq: 1760.0, at: 0.12, dur: 0.65 },
      ];

      for (const note of notes) {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.value = note.freq;

        const t0 = now + note.at;
        gain.gain.setValueAtTime(0.0001, t0);
        gain.gain.exponentialRampToValueAtTime(0.35 * vol, t0 + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.0001, t0 + note.dur);

        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(t0);
        osc.stop(t0 + note.dur + 0.05);
      }

      // Tell the SW we're done so it can close this document.
      setTimeout(() => {
        try { chrome.runtime.sendMessage({ type: 'scm:chime-done' }); } catch (_) {}
      }, 1200);
    } catch (_) { /* audio unavailable */ }
  }

  chrome.runtime.onMessage.addListener((msg) => {
    if (msg && msg.type === 'scm:play-chime') {
      playChime(msg.volume);
    }
  });
})();
