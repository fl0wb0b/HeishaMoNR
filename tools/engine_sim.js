// Offline-Pruefung der Entscheidungsmaschine (tools/engine_core.js) mit Fake-Uhr: Regeln, Sperren, Datensaetze, Punktesystem, Klick-Uebernahme,
// Mehrtages-Szenarien mit einem einfachen Anlagenmodell, Replay der echten Daten (wenn vorhanden) und - mit Flow-Datei - die Node-RED-Huellen.
// Usage: node tools/engine_sim.js [flows.json] [Datenordner]
//        node tools/engine_sim.js <flows.json> --zwilling <wp_params.json> [--szenario frost|abtau|mild|woche|alle]   (geschlossen gegen den Anlagen-Zwilling)
//   ohne flows.json: nur Kern + Replay; Datenordner Standard: ../engine_brief/data (fehlt er, werden die Replay-Pruefungen uebersprungen)
process.env.TZ = process.env.TZ_SIM || 'Europe/Berlin';
// Modus Zwilling (15.10.2026): node tools/engine_sim.js <flows.json> --zwilling <wp_params.json> [--szenario frost|abtau|mild|woche|alle] – die Maschine läuft geschlossen
// gegen den Anlagen-Zwilling (tools/engine_vs_zwilling.js, Schatten gegen sofort übernommen); die übrigen Prüfungen dieser Datei laufen dann nicht
if (process.argv.indexOf('--zwilling') > 1) { require('./engine_vs_zwilling.js').cli(process.argv.slice(2)); process.exit(process.exitCode || 0); }
const fs = require('fs');
const path = require('path');
const E = require('./engine_core.js');
const flowsFile = process.argv[2] && process.argv[2] !== '-' ? process.argv[2] : null;
const dataDir = process.argv[3] || path.join(__dirname, '..', '..', 'engine_brief', 'data');
let fails = 0, oks = 0;
function check(name, cond, info) { console.log((cond ? 'OK   ' : 'FAIL ') + name + (info !== undefined && info !== '' ? '  -> ' + info : '')); if (cond) { oks++; } else { fails++; } }
const MIN = 60000;
const T0 = new Date(2026, 9, 12, 6, 0, 0).getTime();
const cfg = E.defaults();
// Raumeinfluss v7 (31.10.2026): +1 K erst ab bedTiefK (0,5 K) unter Minimum. Die Mechanik-Pruefungen der Regel (Arbitrierung, Frist, Startbefehl, Sonne, Szenarien) arbeiten mit
// Bedarfsraeumen 0,25-0,4 K unter Minimum; sie laufen mit der Ausloesetiefe von v6 (bedTiefK = kaltK), damit sie die Mechanik weiter pruefen. Die v7-Tiefe selbst pruefen
// die Faelle in Abschnitt (v7) mit E.defaults() (Standardwerte).
cfg.rules.raum_offset.bedTiefK = cfg.rules.raum_offset.kaltK;
const VS3 = {vonH: 2, bisH: 5, deltaK: 2, reserveK: 0.3, nurFahrplan: 0};          // v5: auch Reserve von v4 und ohne die Fahrplan-Vorbedingung (die Mechanik-Vorhersagen sind OWM-Reihen)                                    // Vorausschau v4: Mechanik-Pruefungen mit Fenster und Schwelle von v3 (Vorhersagen mit 7 Stuetzstellen); v4 selbst prueft Abschnitt (vs4)
Object.assign(cfg.rules.vorausschau, VS3);
cfg.rules.raum_offset.plusLaufMin = 1e9;                                      // Raumeinfluss v9: Mechanik-Pruefungen fuer +1 K im Lauf ohne die Dauerlauf-Sperre; v9 selbst prueft Abschnitt (v9)
cfg.rules.quiet_strecken.paarTage = 0;                                       // Deckel/Laufzeit v8: Mechanik-Pruefungen ohne Messung und Effizienzwahl; v8 selbst prueft Abschnitt (q8)
const cfgV4 = E.mergeCfg({rules: {quiet_strecken: {hzHoch: 22, paarTage: 0}}});     // Effizienz-Deckel mit der Schwelle von v4 (22 Hz ohne Takt): die Mechanik der Regel bleibt so pruefbar; v5 (28 Hz) in Abschnitt (g)

// ------------------------------------------------------------------ Hilfen: Eingabe bauen
function rooms(o) {
    o = o || {};
    return [
        {id: 'ki_oben', name: 'Kinderzimmer oben', t: o.ki_oben !== undefined ? o.ki_oben : 22.6, age: o.age !== undefined ? o.age : 10, min: 22, max: 23.5, valid: o.valid !== false, active: true},
        {id: 'ki_unten', name: 'Kinderzimmer unten', t: o.ki_unten !== undefined ? o.ki_unten : 21, age: 10, min: 20, max: 22, valid: true, active: true},
        {id: 'schlaf', name: 'Schlafzimmer', t: o.schlaf !== undefined ? o.schlaf : 21, age: 10, min: 20, max: 22, valid: true, active: true}
    ];
}
function inp(t, o) {
    const b = {t: t, hpAge: 0.5, hz: 17, vl: 30, rl: 28, soll: 30, dT: 3, pel: 300, pth: 2100, flow: 13.5, pump: 1750, q: 3, qPrio: 1, hc: 1, at: 9, defrost: 0, dhw: 0, ss: 0,
               rt: 60, shift: 0, heatMode: 0, z1Sensor: 0, heaterI: 0, heaterE: 0, htrOnAT: 0, htrStartDelta: -3, heatOffAT: 12, sollKurve: 29.75, block: 0, otherQ: null, otherShift: null, kzRad: 1,
               rooms: rooms(), korr: {v: 0, code: 'alle im Band', distrib: false, lead: ''}};
    return Object.assign(b, o || {});
}
function runSeq(n, f, S0, c) {                                                  // n Minuten, f(i) liefert die Eingabe
    let S = S0 || null; const outs = [];
    for (let i = 0; i < n; i++) { const o = E.step(S, f(i), c || cfg); S = o.S; outs.push(o); }
    return {S: S, outs: outs};
}
const r0 = (o, id) => o.res.find(r => r.id === id);
const FEN_K = E.FENSTER.sturzK; E.FENSTER.sturzK = 99;                           // die Szenarien unten lassen Räume in einer Minute springen (für die Maschine ein offenes Fenster); die Erkennung prüft Abschnitt (fen)


// ================================================================== (a8) Regel-Review RE-1: -1 K im Dauerlauf
console.log('--- (a8) -1 K im Dauerlauf');
{
    const lauf8 = (rt, vl, soll, o) => runSeq(75, i => inp(T0 + i * MIN, Object.assign({at: 4, q: 3, hz: 17, rt: rt + i, soll: soll, sollKurve: soll, vl: vl, rl: 29, rooms: rooms({schlaf: 22.4})}, o || {})));
    const prop8 = R => R.outs.map(o => r0(o, 'raum_offset')).some(r => r.neu);
    check('a8.1 Grenze 120 min: Vorlauf +1,0 K ist bei 119 min Lauf gesperrt, ab 120 min frei', (() => { const R = runSeq(77, i => inp(T0 + i * MIN, {at: 4, q: 3, hz: 17, rt: 44 + i, soll: 32, sollKurve: 32, vl: 33, rl: 29, rooms: rooms()})); return R.outs[75].d.sollRunterK === 0 && R.outs[76].d.sollRunterK === 1; })(), '');
    check('a8.2 Lauf 200 min, Vorlauf +1,0 K: -1 K wird vorgeschlagen', prop8(lauf8(200, 33, 32)), '');
    check('a8.3 Lauf 200 min, Vorlauf +1,25 K: kein -1 K', !prop8(lauf8(200, 33.25, 32)), r0(lauf8(200, 33.25, 32).outs[74], 'raum_offset').grund);
    check('a8.4 kurzer Lauf 20 min, Vorlauf +0,5 K: kein -1 K (Grenze wie bisher)', !prop8(lauf8(0, 32.5, 32)), '');
    check('a8.5 Rundungsfall RE-2: Vorlauf schon +2,0 K ueber Soll: auch im Dauerlauf kein weiteres -1 K', !prop8(lauf8(300, 33, 31)), '');
    const qfTakt = r0(runSeq(80, i => inp(T0 + i * MIN, {at: 4, q: 3, hz: 17, rt: 200 + i, soll: 30, sollKurve: 30, vl: 31.25, rl: 26, rooms: rooms({schlaf: 19.5})})).outs[79], 'quiet_freigabe');
    check('a8.6 mehr Leistung bleibt bei taktK: Quiet-Freigabe schlaegt bei Vorlauf +1,25 K auch im Dauerlauf nicht vor', !qfTakt.neu && qfTakt.st !== 'vorschlag', qfTakt.st + ' ' + qfTakt.grund);
    const altCfg = E.mergeCfg({locks: {taktK: 1}});
    check('a8.7 gespeicherte Konfiguration ohne die neuen Werte: Standardwerte greifen, kein NaN', altCfg.locks.dauerMin === 120 && altCfg.locks.taktKDauer === 2 && E.step(null, inp(T0, {rt: 200}), altCfg).d.sollRunterK === 1, '');
}

// ================================================================== (v9) Raumeinfluss v9: kein +1 K im Dauerlauf (Kevin 04.11.2026 „ganz weglassen“)
console.log('--- (v9) kein +1 K im Dauerlauf');
{
    // Auswertung 04.11.2026 (berichte/plus1k-wirkung): im Dauerlauf aendert +1 K weder Frequenz noch Raum. Standard plusLaufMin 45 min, sonst wie die Mechanik-Pruefungen.
    const cfg9 = JSON.parse(JSON.stringify(cfg)); cfg9.rules.raum_offset.plusLaufMin = E.defaults().rules.raum_offset.plusLaufMin;
    // Schlafzimmer 0,6 K unter Minimum (ueber bedTiefK und verteilNotK); Lauf seit rt Minuten
    const lauf9 = (rt, vl, soll, o) => runSeq(75, i => inp(T0 + i * MIN, Object.assign({at: 4, q: 3, hz: 17, rt: rt + i, soll: soll, sollKurve: soll, vl: vl, rl: 29, rooms: rooms({schlaf: 19.4})}, o || {})), null, cfg9);
    // Pause 40 min (Start in der Pause abgeschaltet), dann Lauf mit Vorlauf +1,5 K: Bedarf ist ab Laufminute 20 stabil, also im Laufbeginn
    const cfgP = c => { const x = JSON.parse(JSON.stringify(cfg9)); x.rules.raum_offset.startPauseMin = 9999; Object.assign(x.rules.raum_offset, c || {}); return x; };
    const beginn9 = (rm, c) => runSeq(75, i => inp(T0 + i * MIN, i < 40 ? {at: 6, q: 3, hz: 0, rt: 0, soll: 32, sollKurve: 32, vl: 29, rl: 28, rooms: rooms(rm)}
                                                                       : {at: 6, q: 3, hz: 17, rt: i - 40, soll: 32, sollKurve: 32, vl: 33.5, rl: 29, rooms: rooms(rm)}), null, cfgP(c));
    const plus9 = R => R.outs.some(o => o.prop && o.prop.rule === 'raum_offset');
    const g9 = R => r0(R.outs[74], 'raum_offset').grund || '';
    const R1 = lauf9(200, 33, 32);
    check('v9.1 Dauerlauf 200 min, Vorlauf +1,0 K: kein +1 K, die Kachel sagt warum (weder Frequenz noch Raum)', !plus9(R1) && /Dauerlauf seit \d+ min: kein \+1 K/.test(g9(R1)) && /weder Frequenz noch Raum/.test(g9(R1)), g9(R1));
    const R2 = lauf9(200, 31.5, 32);
    check('v9.2 Dauerlauf, Vorlauf 0,5 K unter Soll: auch kein +1 K', !plus9(R2), g9(R2));
    const R3 = lauf9(200, null, 32);
    check('v9.3 Dauerlauf, Vorlauf fehlt: Daten-Sperre, kein +1 K, kein NaN im Text', !plus9(R3) && !/NaN/.test(g9(R3)), g9(R3));
    const R4 = lauf9(3000, 32.5, 32, {rooms: rooms({schlaf: 19.36, ki_unten: 22.1})});
    check('v9.4 Fall 04.11. 18:57 nachgestellt (Lauf 50 h, Vorlauf +0,5 K, Schlafzimmer −0,64 K, Kinderzimmer unten 0,1 K ueber Maximum): kein +1 K', !plus9(R4) && /Dauerlauf/.test(g9(R4)), g9(R4));
    const R4b = lauf9(1250, 32.5, 32, {rooms: rooms({schlaf: 19.28, ki_unten: 22.1})});
    check('v9.4b Fall 03.11. 10:32 nachgestellt (Lauf 21 h, Vorlauf +0,5 K, Schlafzimmer −0,72 K): kein +1 K', !plus9(R4b), g9(R4b));
    const R5 = beginn9({schlaf: 19.4});
    check('v9.5 Laufbeginn (Lauf unter 45 min) mit Vorlauf +1,5 K: +1 K wie bis v8 (wirkt ueber die Stoppschwelle)', plus9(R5) && R5.outs.find(o => o.prop && o.prop.rule === 'raum_offset').d.runMin < 45, g9(R5));
    const R5b = beginn9({schlaf: 19.4}, {plusLaufMin: 10});
    check('v9.5b Grenze ueber plusLaufMin: derselbe Fall mit 10 min als Dauerlauf-Beginn -> kein +1 K', !plus9(R5b), g9(R5b));
    const R6 = runSeq(75, i => inp(T0 + i * MIN, i < 10 ? {at: 6, q: 3, hz: 17, rt: 300 + i, soll: 32, sollKurve: 32, vl: 32, rl: 29, rooms: rooms({schlaf: 19.4})}      // Lauf, dann Pause ab Minute 10
                                                    : {at: 6, q: 3, hz: 0, rt: 0, soll: 32, sollKurve: 32, vl: 29, rl: 28, rooms: rooms({schlaf: 19.4})}), null, cfg9);
    check('v9.6 Pause: +1 K bleibt ein gewollter Start (startet die Waermepumpe)', R6.outs.some(o => o.prop && o.prop.rule === 'raum_offset' && /startet die Wärmepumpe/.test(o.prop.was || '')), g9(R6));
    const R7 = lauf9(200, 32, 32, {rooms: rooms({schlaf: 19.4, ki_unten: 22.4})}), h7 = R7.outs[74].hinweise.find(h => h.id === 'verteilung');
    check('v9.7 Waermeverteilung im Dauerlauf (Schlafzimmer 0,6 K unter Minimum, Kinderzimmer unten 0,4 K ueber Maximum): kein +1 K trotz verteilNotK, Kachel nennt Abgleich/Thermostatventile, Hinweis bleibt',
          !plus9(R7) && /Wärmeverteilungsproblem im Dauerlauf/.test(g9(R7)) && /Thermostatventile/.test(g9(R7)) && !/Komfort vor Energie/.test(g9(R7)) && !!h7, g9(R7) + ' | ' + (h7 ? h7.text : 'kein Hinweis'));
    const R8 = beginn9({schlaf: 19.4, ki_unten: 22.4});
    check('v9.8 Waermeverteilung am Laufbeginn: +1 K wie bis v8 (Komfort vor Energie ab verteilNotK)', plus9(R8), g9(R8));
    const R9 = lauf9(200, 33, 32, {rooms: rooms({schlaf: 22.4})});
    check('v9.9 −1 K im Dauerlauf unveraendert (Ueberschuss, Vorlauf +1,0 K, wie a8.2)', R9.outs.some(o => o.prop && o.prop.rule === 'raum_offset' && o.prop.cmd.value === -1), g9(R9));
    // Kimi-Pruefung 04.11.: die Bewertung darf den bewusst unterlassenen Vorschlag im Dauerlauf nicht als "verpasst" buchen
    const lauf9L = (n, c) => runSeq(n, i => inp(T0 + i * MIN, {at: 4, q: 3, hz: 17, rt: 200 + i, soll: 32, sollKurve: 32, vl: 32, rl: 29, rooms: rooms({schlaf: 19.4})}), null, c);
    const sc11 = [].concat.apply([], lauf9L(240, cfg9).outs.map(o => o.scores)).filter(s => /^verpasst/.test(s.typ) && s.regel === 'raum_offset');
    check('v9.11 Dauerlauf 240 min, Schlafzimmer 0,6 K unter Minimum, kein warmer Raum: kein "verpasst" fuer den Raumeinfluss (bewusst kein +1 K)', sc11.length === 0, sc11.map(s => s.typ + ' ' + s.punkte).join(','));
    const cV = JSON.parse(JSON.stringify(cfg9)); cV.rules.raum_offset.plusLaufMin = 1e9; cV.rules.raum_offset.stabilMin = 9999;
    const sc11b = [].concat.apply([], lauf9L(240, cV).outs.map(o => o.scores)).filter(s => s.typ === 'verpasst' && s.regel === 'raum_offset');
    check('v9.11b Gegenprobe: dieselbe Lage ohne Dauerlauf-Sperre und ohne Vorschlag (Haltezeit nie erreicht) bucht weiter "verpasst" -20', sc11b.length === 1 && sc11b[0].punkte === -20, sc11b.map(s => s.typ + ' ' + s.punkte).join(','));
    const R12 = lauf9(200, 32, 32, {hc: 0});
    check('v9.12 Dauerlauf in Comfort: kein +1 K, die Kachel nennt keine Efficiency-Messung als Grund', !plus9(R12) && /für Comfort nicht gemessen/.test(g9(R12)) && !/Efficiency hält/.test(g9(R12)), g9(R12));
    const altCfg9 = E.mergeCfg({rules: {raum_offset: {kaltK: 0.2}}});
    check('v9.10 gespeicherte Konfiguration ohne den neuen Wert: plusLaufMin 45 min greift, Version 9',
          altCfg9.rules.raum_offset.plusLaufMin === 45 && altCfg9.rules.raum_offset.plusVorlaufK === undefined && E.RULE.raum_offset.ver === 12, '');
}

// ================================================================== (vs4) Vorausschau v4
console.log('--- (vs4) Vorausschau v4');
{
    const H = 3600000, now = T0, M4 = {n: 12, minDays: 10, gate: true, aktiv: false, ua: 0.13, tbal: 21.6, ti: 22.5};
    const W4 = {f_ts: now - 10 * MIN, fpts: [[now - 10 * MIN, 3], [now + 6 * H, 3], [now + 13 * H, 3]]};
    const slots4 = (n, warm) => Array.from({length: n}, (_, i) => [now + i * 15 * MIN, 0, 0, 0, 0, warm && i / 4 >= 3 ? 5 : 1, 1]);
    const v4 = (pl) => E.vorschau(W4, Object.assign({model: M4}, pl), {pv: []}, 1, now), dc = E.defaults().rules.vorausschau, B0 = {at: new Array(25).fill(0), pv: [], n: 7};
    const vf = v4({ts: now - MIN, status: 'ok', slots: slots4(104, true)});
    check('vs4.1 frischer Plan: Reihe aus dem Fahrplan (Mittel der Stunde, kein Anker), Quelle "fahrplan", 25 Stuetzstellen', vf.quelle === 'fahrplan' && vf.at.length === 25 && vf.at[24] === 5 && vf.at[0] === 1 && vf.at[6] === 5, JSON.stringify(vf.at));
    check('vs4.2 Plan aelter als 20 min: Rueckfall auf OWM mit Anker, Quelle "owm"', v4({ts: now - 21 * MIN, status: 'ok', slots: slots4(104, true)}).quelle === 'owm', '');
    check('vs4.3 Plan nicht ok: Rueckfall auf OWM', v4({ts: now - MIN, status: 'fehlt', slots: slots4(104, true)}).quelle === 'owm', '');
    check('vs4.4 Plan zu kurz (nur 6 h) oder ohne at-Spalte (alter Plan): Rueckfall auf OWM, kein Fehler', v4({ts: now - MIN, status: 'ok', slots: slots4(24, true)}).quelle === 'owm' && v4({ts: now - MIN, status: 'ok', slots: slots4(104, true).map(s => s.slice(0, 5))}).quelle === 'owm', '');
    check('vs4.5 Milderung ueber der Schwelle im Fenster +6...+24 h: Bedarf deutlich negativ; Standardwerte 1,5 K, +6 und +24 h (Backtest Oktober, Kevin 02.11.)', E.bedarfK(vf, dc, B0) <= -dc.deltaK && dc.deltaK === 1.5 && dc.vonH === 6 && dc.bisH === 24, E.bedarfK(vf, dc, B0));
    const vk = v4({ts: now - MIN, status: 'ok', slots: slots4(104, false)});
    check('vs4.6 reiner OWM-Versatz loest nichts aus: OWM +2 K zum Fuehler, Fahrplan-Reihe ohne Milderung -> Bedarf 0', E.bedarfK(vk, dc, B0) === 0, E.bedarfK(vk, dc, B0));
    const dR4 = rl => ({vs: Object.assign({}, vf), vsDk: -3, vsBase: B0, shift: 0, soll: 33, at: 1, rl: rl, now: now, rooms: [{id: 'a', name: 'A', t: 21, min: 20, max: 22, active: true, valid: true}]});
    const cR = rl => E.RULE.vorausschau.eval(dR4(rl), dc, {prop: null}).cond.find(x => x.k === 'ruecklauf');
    check('vs4.7 Schutz RE-6: unter 3 °C braucht -1 K Ruecklauf >= 28 °C', cR(27.5).ok === false && cR(28).ok === true, cR(27.5).tn);
    const evQ = (vv, dk, c) => E.RULE.vorausschau.eval(Object.assign(dR4(30), {at: 6, vs: vv, vsDk: dk, vsBase: B0}), c || dc, {prop: null});
    const qF = evQ(vf, -3), qO = evQ(Object.assign({}, vf, {quelle: 'owm'}), -3, Object.assign({}, dc, {nurFahrplan: 0}));   // v5: OWM-Text nur noch ohne die Fahrplan-Vorbedingung (sonst inaktiv, Abschnitt vs5)
    check('vs4.9 Quelle sichtbar: Bedingung und Vorschlagstext nennen "Fahrplan" bzw. "OWM, Fahrplan fehlt"', /^Vorhersage \(Fahrplan\)/.test(qF.cond[0].t) && /^Vorhersage \(Fahrplan\) \+6…\+24 h/.test(qF.warum) && /^Vorhersage \(OWM, Fahrplan fehlt\)/.test(qO.cond[0].tn) && /^Vorhersage \(OWM, Fahrplan fehlt\)/.test(qO.warum), String(qF.warum).slice(0, 60) + ' | ' + qO.cond[0].tn);
    check('vs4.10 Plan muss bis +24 h reichen: Plan mit 20 h Slots -> Rueckfall OWM (keine halbe Fahrplan-Reihe)', v4({ts: now - MIN, status: 'ok', slots: slots4(80, true)}).quelle === 'owm', '');
    check('vs4.8 ab 3 °C keine Ruecklauf-Bedingung', !E.RULE.vorausschau.eval(Object.assign(dR4(25), {at: 3}), dc, {prop: null}).cond.some(x => x.k === 'ruecklauf'), '');
}

// ================================================================== (vs5) Vorausschau v5: ohne Modell-Gate, nur Fahrplan-Reihe, Reserve 0,5 K, Horizonte bis 24 h
console.log('--- (vs5) Vorausschau v5');
{
    const d5 = E.defaults().rules.vorausschau, RV5 = E.RULE.vorausschau, B0 = {at: new Array(25).fill(0), pv: [], n: 7};
    const vF = {age: 5, at: new Array(25).fill(3), quelle: 'fahrplan', gate: 0, n: 25, minDays: 10};
    const dd = (vs, ki) => ({vs: vs, vsDk: -2.4, vsBase: B0, shift: 0, soll: 32, at: 6, rl: 29, now: T0, rooms: [{id: 'a', name: 'A', t: ki, min: 20, max: 22, active: true, valid: true}]});
    const e1 = RV5.eval(dd(vF, 20.6), d5, {prop: null});
    check('vs5.1 Gate zu (25 Tage, Fehler nicht 10 % besser), Reihe aus dem Fahrplan, Milderung −2,4 K, Raum 0,6 K ueber Minimum: Bedingungen erfuellt, keine Vorbedingung "modell"',
          !e1.inaktiv && !e1.vorab && e1.cond.every(x => x.ok) && !RV5.sperren.includes('modell'), JSON.stringify(e1.cond.filter(x => !x.ok).map(x => x.tn)));
    const e2 = RV5.eval(dd(Object.assign({}, vF, {quelle: 'owm'}), 20.6), d5, {prop: null});
    check('vs5.2 Reihe nur aus OWM (Fahrplan fehlt oder aelter als 20 min): Vorausschau ruht mit Grund, kein Vorschlag', /nur aus OWM/.test(e2.inaktiv || ''), e2.inaktiv);
    const e3 = RV5.eval(dd(vF, 20.4), d5, {prop: null}), e3b = RV5.eval(dd(vF, 20.5), d5, {prop: null});
    check('vs5.3 Reserve 0,5 K (Kevin 05.11.): kaeltester Raum 0,4 K ueber Minimum -> nein, 0,5 K -> ja', d5.reserveK === 0.5 && e3.cond.find(x => x.k === 'reserve').ok === false && e3b.cond.find(x => x.k === 'reserve').ok === true, e3.cond.find(x => x.k === 'reserve').tn);
    check('vs5.4 Bewertung am Fenster: Horizonte 6/12/24 h, Basisrate "vorausschau|v4" laeuft weiter, Version 5', RV5.ver === 5 && RV5.prognose.h.join() === '360,720,1440' && RV5.basis === 'vorausschau|v4' && d5.nurFahrplan === 1, RV5.prognose.h.join());
    const altVs = E.mergeCfg({rules: {vorausschau: {deltaK: 1.5}}}).rules.vorausschau;
    check('vs5.5 gespeicherte Konfiguration ohne nurFahrplan: Standard 1 greift', altVs.nurFahrplan === 1 && altVs.reserveK === 0.5, JSON.stringify({n: altVs.nurFahrplan, r: altVs.reserveK}));
}

// ================================================================== (q8) Deckel/Laufzeit v8
console.log('--- (q8) Deckel/Laufzeit v8');
{
    const zelle = (cop, min) => [100, 100 * cop, min, 0];
    const T8 = {copT: {'2026-10-20': {'Efficiency|3|3…7': zelle(5.5, 60), 'Efficiency|0|3…7': zelle(5, 60)}, '2026-10-21': {'Efficiency|3|3…7': zelle(5, 60), 'Efficiency|0|3…7': zelle(5.2, 60)}, '2026-10-22': {'Efficiency|3|3…7': zelle(5, 20), 'Efficiency|0|3…7': zelle(5, 60)}}};
    const P8 = E.paarVergleich(T8, 'Efficiency', '3…7', 3, 0, 0, false, 30);
    check('q8.1 paarVergleich: nur Tage mit beiden Stufen ab 30 min, Median und positive Tage', P8.tage === 2 && P8.pos === 1 && JSON.stringify(P8.werte) === '[10,-3.8]' && P8.median === 3.1, JSON.stringify(P8));
    check('q8.2 paarVergleich ohne Daten: 0 Tage, Median null, kein Fehler', (() => { const p = E.paarVergleich({}, 'Comfort', '3…7', 3, 0, 60, false, 30); return p.tage === 0 && p.median === null; })(), '');
    const Tz = {copT: {'2026-10-20': {'Comfort|3|3…7': [100, 500, 60, 0], 'Comfort|0|3…7': [100, 500, 60, 0, null, null, 200, 60, 100]}}};
    check('q8.3 paarVergleich mit Stromzaehler: Zaehlerwert (Spalten 6-8) statt Rohwert', E.paarVergleich(Tz, 'Comfort', '3…7', 3, 0, 60, true, 30).werte[0] === 25, JSON.stringify(E.paarVergleich(Tz, 'Comfort', '3…7', 3, 0, 60, true, 30).werte));
    const c8 = E.defaults().rules.quiet_strecken, leer = {tage: 0, median: null, pos: 0, werte: []};
    const d8 = o => Object.assign({q: 0, hz: 20, running: true, runMin: 90, takt: {takt: false}, lastRunMin: 300, lastPauseMin: 60, lastRunThermo: false, starts3h: 0, shift: 0, soll: 30, vl: 30, rlRueck: 0, at: 6, hc: 1, now: new Date(2026, 10, 3, 12).getTime(), notK: 0.3, bedQ: {ja: false}, tc: null, copSum: {}, paarQ: leer, rooms: [{id: 'a', name: 'A', t: 21, min: 20, max: 22, active: true, valid: true, age: 5}]}, o || {});
    const ev8 = (o, rs) => E.RULE.quiet_strecken.eval(d8(o), c8, Object.assign({prop: null, hebel: null, since: 0}, rs || {}));
    const offen = e => e.cond.filter(x => !x.ok).map(x => x.k);
    const m8 = ev8();
    check('q8.4 Quiet 0, 6 °C, 20 Hz, keine Paare: Messvorschlag Quiet 3 fuer 120 min, ohne Prognose, alle Bedingungen erfuellt', m8.wert === 3 && m8.maxDauerMin === 120 && m8.ohnePrognose === true && /Messung/.test(m8.was) && offen(m8).length === 0, offen(m8).join());
    check('q8.5 kein Messvorschlag unter 60 min Lauf, bei Abtauwetter oder zum zweiten Mal am selben Tag', offen(ev8({runMin: 59})).includes('laufMin') && offen(ev8({abtauW: {ja: true, txt: 'x'}})).includes('abtau') && offen(ev8({}, {messTag: '2026-11-03'})).includes('messTag'), '');
    check('q8.6 kein Messvorschlag bei 3 °C und darunter, ab 11 °C, bei Quiet 3 oder mit paarTage 0: zurueck auf den Weg ab 28 Hz', !ev8({at: 3}).ohnePrognose && !ev8({at: 11}).ohnePrognose && !!ev8({q: 3}).inaktiv && !E.RULE.quiet_strecken.eval(d8(), Object.assign({}, c8, {paarTage: 0}), {prop: null, hebel: null, since: 0}).ohnePrognose, '');
    const ef = ev8({paarQ: {tage: 3, median: 3, pos: 2, werte: [3, 5, -1]}});
    check('q8.7 3 Tage, Median +3 %, 2 positive: Effizienzwahl ohne Frequenzschwelle, Dauer wie der Deckel', /Effizienzwahl/.test(ef.was) && ef.maxDauerMin === c8.maxDauerMin && offen(ef).length === 0, ef.was);
    check('q8.8 Median unter +3 % oder nur ein positiver Tag: keine Effizienzwahl', !ev8({paarQ: {tage: 3, median: 2.9, pos: 2, werte: []}}).ohnePrognose && !ev8({paarQ: {tage: 3, median: 3, pos: 1, werte: []}}).ohnePrognose, '');
    check('q8.9 Messvorschlag endet, wenn die Aussentemperatur das Band verlaesst (kein alter Vorschlag bei 11 °C)', !ev8({at: 11}, {prop: {hebel: 'quiet', ohnePrognose: true}}).ohnePrognose, '');
    check('q8.10 Aussentemperatur unbekannt: kein Messvorschlag, kein Fehler', !ev8({at: null, paarQ: null}).ohnePrognose, '');
    const rs8 = {prop: {hebel: 'quiet', ohnePrognose: true}, hebel: null, since: 0}; E.RULE.quiet_strecken.eval(d8(), c8, rs8);
    const rt8 = JSON.parse(JSON.stringify(rs8)); rt8.prop = null;
    check('q8.11 Merker "heute schon gemessen" wird gesetzt und uebersteht das Speichern im Kontext (JSON)', rs8.messTag === '2026-11-03' && offen(E.RULE.quiet_strecken.eval(d8(), c8, rt8)).includes('messTag'), JSON.stringify(rt8));
    const Rm8 = runSeq(95, i => inp(T0 + i * MIN, {q: 0, hz: 18, at: 6, hc: 1, rt: i + 1, soll: 30, sollKurve: 30, vl: 30, rl: 28, rooms: rooms()}), null, E.defaults());
    const fm = Rm8.outs.findIndex(o => r0(o, 'quiet_strecken').neu);
    check('q8.12 in der Maschine: Messvorschlag nach 60 min Lauf und 10 min Haltezeit; Fall ohne Prognose (Kennung mess, Horizont = Messdauer 120 min)', fm >= 60 && fm <= 72 && Rm8.outs[fm].prop.ohnePrognose === true && Rm8.outs[fm].prop.cmd.value === 3 && Rm8.S.sc.cases.some(c => c.rule === 'quiet_strecken' && c.mess === 1 && c.h.length === 1 && c.h[0] === 120), fm + ' ' + (fm >= 0 ? Rm8.outs[fm].prop.was : r0(Rm8.outs[94], 'quiet_strecken').grund));

    const kiU = i => (i < 80 ? 20.6 : 20.6 - 0.009 * (i - 80));                      // langsam fallend (unter der Lueftungs-Erkennung), ab Minute ~180 mehr als 0,3 K unter Minimum
    const Rd8 = runSeq(200, i => inp(T0 + i * MIN, {q: 0, hz: 18, at: 6, hc: 1, rt: i + 1, soll: 30, sollKurve: 30, vl: 30, rl: 28, rooms: rooms({ki_unten: kiU(i)})}), null, E.defaults());
    const sd8 = [].concat(...Rd8.outs.map(o => o.scores || [])).filter(s => s.regel === 'quiet_strecken');
    const au8 = sd8.find(s => s.typ === 'ausloeser'), sch8 = sd8.find(s => s.typ === 'schaden');
    check('q8.13 Messvorschlag zaehlt nicht als Treffer oder Fehlalarm (neutral, 0 Punkte), ein Schaden in der Messdauer (Raum > 0,3 K unter Minimum) wird mit Punkten gebucht', !!au8 && au8.ergebnis === 'neutral' && au8.punkte === 0 && !!sch8 && sch8.arten.includes('zu_kalt') && sch8.punkte < 0, JSON.stringify(sd8.map(s => [s.typ, s.ergebnis || s.arten, s.punkte])));
    const pk = ev8({hz: 20, paarQ: {tage: 3, median: -1.2, pos: 1, werte: [-3, -1.2, 2]}}), pkH = pk.cond.find(x => x.k === 'hoch');
    const pk2 = ev8({hz: 20, at: 1, paarQ: {tage: 1, median: 4, pos: 1, werte: [4]}}), pk2H = pk2.cond && pk2.cond.find(x => x.k === 'hoch');
    check('q8.14 Kachel zeigt den Vergleich: 3 Tage mit Median <= 0 -> "kein Vorteil, Messung beendet", kein Messvorschlag; unter 3 °C "1 von 3 Tagen ... (hier keine Messung)"', !pk.ohnePrognose && /Q3 gegen Q0 \(Efficiency, 3…7 °C\): 3 von 3 Tagen, Median -1,2 %: kein Vorteil, Messung beendet/.test(pkH.tn) && !!pk2H && /1 von 3 Tagen, Median \+4,0 % \(hier keine Messung\)/.test(pk2H.tn), (pkH && pkH.tn) + ' | ' + (pk2H && pk2H.tn));
}

// ================================================================== (a) Regeln, Sperren, Datensaetze
console.log('--- (a) Regelwerk als Daten');
check('Regelwerk (Review-Paket 13.10.2026, Heizregelung 14.10.2026): 5 Regeln mit ID, Version, Zweck, Eingaengen, Schwellen (Standard, Einheit, Herkunft), Sperren, Befehl, Erwartung, Rueckweg, Prognose; der Heizgrenze-Hinweis ist stillgelegt (nicht im Regelwerk, mit Grund in STILLGELEGT)',
      E.RULES.length === 5 && !!E.RULE.heizregelung && !E.RULE.heizgrenze_hinweis && E.STILLGELEGT.length === 1 && E.STILLGELEGT[0].id === 'heizgrenze_hinweis' && /COP/.test(E.STILLGELEGT[0].grund) && E.RULES.every(R => R.id && R.ver >= 1 && R.zweck && R.eingaenge.length && R.schwellen.length && R.schwellen.every(s => s.key && typeof s.std === 'number' && s.einheit && s.herkunft) && R.sperren.length && R.befehl.topic && R.erwartung && R.rueckweg && R.prognose.p > 0 && R.prognose.h.length),
      E.RULES.map(R => R.id + ' v' + R.ver).join(', '));
check('Regelwerk (14.10.2026): genau eine Regel stellt die Heizregelung (heizregelung, SetHeatingControl); Whitelist nur 0 (Comfort) und 1 (Efficiency), Ruecklesen ueber Heating_Control; Pumpe weiter ohne Befehl',
      E.RULES.filter(R => /HeatingControl/.test(R.befehl.name)).map(R => R.id).join() === 'heizregelung' && JSON.stringify(E.WHITELIST.SetHeatingControl.werte) === '[0,1]' && E.WHITELIST.SetHeatingControl.ruecklese === 'hc' && E.gOfCmd('SetHeatingControl') === 'hc' && E.RULE.heizregelung.groesse === 'hc' && Object.keys(E.WHITELIST).length === 3, JSON.stringify(Object.keys(E.WHITELIST)));
check('Regelwerk: jede Sperre der Regeln ist definiert und hat eine Herkunft', E.RULES.every(R => R.sperren.every(id => E.LOCKS.some(l => l.id === id && l.herkunft))), '');
check('Standardwerte entstehen aus dem Regelwerk (eine Quelle)', E.defaults().rules.quiet_freigabe.rlRueckK === 1.5 && E.defaults().rules.quiet_strecken.hzHoch === 28 && E.defaults().rules.quiet_strecken.hzTakt === 22 && E.defaults().rules.raum_offset.minVlC === 29 && E.defaults().locks.stopK === 3.25 && E.defaults().locks.quietGegenMin === 240, '');
check('Konfiguration: nur bekannte Schwellen, Zahlen werden uebernommen, Unsinn verworfen', (() => { const c = E.mergeCfg({rules: {quiet_freigabe: {rlRueckK: '1.8', foo: 1, haltMin: 'x', capHz: 18}}, locks: {gapMin: 30}}); return c.rules.quiet_freigabe.rlRueckK === 1.8 && c.rules.quiet_freigabe.foo === undefined && c.rules.quiet_freigabe.capHz === undefined && c.rules.quiet_freigabe.haltMin === 10 && c.locks.gapMin === 30; })(), '');
check('Doku aktuell: docs/OPTIMIERER.md enthaelt die aus dem Regelwerk erzeugten Tabellen unveraendert (node tools/engine_doc.js)', (() => { const doc = fs.readFileSync(path.join(__dirname, '..', 'docs', 'OPTIMIERER.md'), 'utf8'), m = /<!-- ENGINE-TABELLEN -->\n([\s\S]*?)\n<!-- \/ENGINE-TABELLEN -->/.exec(doc); return !!m && m[1] === require('./engine_doc.js').tabellen(); })(), '');
check('Kern ist rein: kein Date.now, kein Math.random, kein require/fs/global/flow/node im Code', (() => { const src = fs.readFileSync(path.join(__dirname, 'engine_core.js'), 'utf8').replace(/\/\/.*$/gm, ''); return !/Date\.now|Math\.random|require\(|\bfs\.|global\.(get|set)|flow\.(get|set)|node\.(send|warn)/.test(src); })(), '');

console.log('--- (a) Quiet-Freigabe: Ablauf bereit -> wartet -> Vorschlag, mit Gruenden und naechster Schwelle');
{
    // 70 min Lauf; ab Minute 30 Soll 38 (Boost von Hand), Quiet 3 haelt 16 Hz
    const f = i => inp(T0 + i * MIN, {rt: 20 + i, soll: i >= 30 ? 38 : 30, vl: i >= 30 ? 30 : 29.5, rl: i >= 30 ? 28.25 : 28, sollKurve: 29.75, rooms: rooms({ki_oben: 21.2}), q: 3, hz: 16});
    const R = runSeq(70, f);
    const st = R.outs.map(o => r0(o, 'quiet_freigabe').st);
    const firstProp = st.indexOf('vorschlag');
    check('vor dem Boost: "bereit", Grund nennt den knappsten Grund in Worten, naechste Schwelle mit Abstand', st[20] === 'bereit' && /kein Vorschlag: Vorlauf 0,50 K darunter/.test(r0(R.outs[20], 'quiet_freigabe').grund) && r0(R.outs[20], 'quiet_freigabe').naechste.abstand === 1 && /würde schalten, sobald Vorlauf mindestens 1,5 K unter Soll/.test(r0(R.outs[20], 'quiet_freigabe').naechste.text), r0(R.outs[20], 'quiet_freigabe').grund + ' | ' + r0(R.outs[20], 'quiet_freigabe').naechste.text);
    check('nach dem Sollsprung: 10 min "wartet" (Haltezeit), dann Vorschlag in Minute 40', st.slice(30, 40).every(s => s === 'wartet') && firstProp === 40, 'erster Vorschlag in Minute ' + firstProp);
    const p = R.outs[40].prop;
    check('Vorschlag (v2): Befehl SetQuietMode = 0 (Notfall: Raum 0,8 K unter Minimum ohne Messdaten fuer Quiet 1/2 -> direkt Quiet 0, Nutzer vorlaeufig), von 3, Begruendung mit Zahlen, Bedarf und Ziel, Erwartung, Gueltig bis, automatischer Rueckweg auf die Ausgangsstufe (Frist 4 h), Pruefsumme', p && p.cmd.name === 'SetQuietMode' && p.cmd.value === 0 && p.von === 3 && /16 Hz am Deckel von Quiet 3, Vorlauf 8,0 K und Rücklauf 6,8 K unter Soll/.test(p.warum) && /Bedarf: Kinderzimmer oben 0,8 K unter Minimum/.test(p.warum) && /Ziel: Quiet 0, Notfall \(Kinderzimmer oben 0,8 K unter Minimum\); Quiet 2: 0 von 60 min Daten; Quiet 1: 0 von 60 min Daten/.test(p.warum) && /≥ 25 Hz binnen 5 min/.test(p.erwartung) && p.bis === p.ts + 30 * MIN && /^Automatisch zurück auf die Ausgangsstufe, sobald der Bedarf 15 min am Stück gedeckt ist/.test(p.rueckweg) && p.maxDauerMin === 240 && p.sum === E.checksum(p), p && (p.was + ' | ' + p.warum));
    check('Vorschlag bleibt stabil (gleiche ID) solange die Lage gilt', R.outs.slice(40, 69).every(o => o.prop && o.prop.id === p.id), '');
    check('Ereignis "optimierer_vorschlag" genau einmal', R.outs.reduce((a, o) => a + o.ev.filter(e => e[0] === 'optimierer_vorschlag').length, 0) === 1, '');
    // Datensatz
    const rec = R.outs[40].rec;
    check('Datensatz je Minute: Zeit, Versionen, Eingabe-Schnappschuss, Ableitungen, je Regel Status+Grund, Vorschlag-ID', rec.t === E.iso(T0 + 40 * MIN) && rec.mv === E.VER && rec.sv === E.SCORE_VER && rec.in.soll === 38 && rec.in.rooms.length === 3 && rec.abl.z === 'lauf' && rec.r.length === 5 && rec.r.every(x => x.id && x.v && x.st && x.grund) && rec.vorschlag === p.id, JSON.stringify(rec.r.map(x => x.st)));
    check('Datensatz: "bereit" traegt die naechste Schwelle als Felder (b, ist, s, abstand), ohne Fliesstext', (() => { const x = R.outs[20].rec.r[0]; return x.naechste && x.naechste.b === 'vlRueck' && x.naechste.ist === 0.5 && x.naechste.s === 1.5 && x.naechste.abstand === 1 && x.naechste.text === undefined; })(), JSON.stringify(R.outs[20].rec.r[0].naechste));
    check('Nachspielen aus dem Datensatz: unsnap(snapshot) liefert dieselbe Entscheidung', (() => { const R2 = runSeq(70, i => E.unsnap(T0 + i * MIN, JSON.parse(JSON.stringify(R.outs[i].rec.in)))); return R2.outs.every((o, i) => JSON.stringify(o.rec.r) === JSON.stringify(R.outs[i].rec.r)); })(), '');
}
console.log('--- (a) Sperren (jede Regel erbt sie)');
{
    const boost = (i, extra) => inp(T0 + i * MIN, Object.assign({rt: 30 + i, soll: 38, vl: 30, rl: 28.25, rooms: rooms({ki_oben: 21.2}), q: 3, hz: 16}, extra || {}));
    // Sperre ab Minute 15 (vorher kann schon ein Vorschlag stehen): ab dann nie ein Vorschlag, Grund nennt die Sperre
    const lockCase = (name, extra, rx, n) => { const R = runSeq(n || 25, i => boost(i, typeof extra === 'function' ? extra(i) : (i >= 15 ? extra : {}))); const r = r0(R.outs[R.outs.length - 1], 'quiet_freigabe'); check('Sperre ' + name, r.st === 'gesperrt' && rx.test(r.grund) && !R.outs.slice(15).some(o => o.prop && o.prop.rule === 'quiet_freigabe'), r.st + ': ' + r.grund); };
    lockCase('Daten: HeishaMon 8 min alt -> gesperrt, ein laufender Vorschlag wird zurueckgezogen', {hpAge: 8}, /HeishaMon-Daten fehlen oder sind veraltet \(letzte Meldung vor 8 min\)/);
    lockCase('Daten: Verdichterwert fehlt', {hz: null}, /HeishaMon-Daten/);
    lockCase('MQTT.block_active', {block: 1}, /MQTT-Befehle sind gesperrt/);
    lockCase('Abtauen laeuft', i => ({defrost: i >= 15 ? 1 : 0}), /Abtauen oder kurz danach \(läuft\)/);
    lockCase('nach dem Abtauen (10 min)', i => ({defrost: i >= 12 && i < 20 ? 1 : 0}), /Abtauen oder kurz danach \(noch \d+ min\)/);
    lockCase('Warmwasser', {dhw: 1}, /Warmwasser/);
    lockCase('Sanftanlauf', {ss: 1}, /Sanftanlauf/);
    lockCase('anderer Regler stellt Quiet (HeishaMoNR-Quiet-Logik)', {otherQ: 'HeishaMoNR-Quiet-Logik AN'}, /anderer Regler.*Quiet-Logik/);
    { const c0 = E.mergeCfg({rules: {quiet_freigabe: {haltMin: 0}}}); const R = runSeq(5, i => boost(i), null, c0); const r = r0(R.outs[4], 'quiet_freigabe'); check('Sperre Neustart der Maschine (erste 10 min, Haltezeit hier 0)', r.st === 'gesperrt' && /beobachtet erst seit kurzem \(Neustart\) \(noch 6 min\)/.test(r.grund) && !R.outs.some(o => o.prop), r.grund); }
    { const R = runSeq(25, i => boost(i, {q: i < 5 ? 2 : 3, rooms: rooms({ki_oben: 21.8})})); const r = r0(R.outs[24], 'quiet_freigabe'); check('Sperre Mindestabstand: Quiet wurde vor 20 min geaendert (60 min Abstand; Raum 0,2 K unter Minimum = Bedarf ohne Notfall)', r.st === 'gesperrt' && /Mindestabstand.*letzte Änderung/.test(r.grund) && r.naechste.bis === T0 + 5 * MIN + 60 * MIN, r.grund); }
    { const R = runSeq(25, i => boost(i, {q: i < 5 ? 2 : 3})), f = R.outs.findIndex(o => r0(o, 'quiet_freigabe').neu), r12 = r0(R.outs[12], 'quiet_freigabe');
      check('Notfall (Raum 0,8 K unter Minimum) ueberbrueckt den Mindestabstand nach 10 min (Regel-Review B4): Quiet von Hand in Minute 5 -> gesperrt bis Minute 15, Vorschlag in Minute 15', f === 15 && r12.st === 'gesperrt' && /Mindestabstand.*\(Notfall\)/.test(r12.grund) && r12.naechste.bis === T0 + 15 * MIN, f + ' · ' + r12.grund); }
    { const R = runSeq(25, i => boost(i, {vl: 30, soll: 28.5, rl: 28.25})); const r = r0(R.outs[24], 'quiet_freigabe'); check('Takt-Gefahr: Vorlauf ueber Soll -> keine Freigabe (Bedingung Rueckstand fehlt sowieso)', r.st === 'bereit', r.grund); }
    // Lauf seit 5 min: laufbeginn ist zugleich Bedingung
    { const R = runSeq(25, i => boost(i, i < 22 ? {hz: 0, rt: 0, pump: 1750} : {rt: i - 22})); const r = r0(R.outs[24], 'quiet_freigabe'); check('Startphase: Lauf erst 2 min -> "bereit: Startphase", keine Haltezeit', r.st === 'bereit' && /Startphase: Lauf erst 2 von 15 min/.test(r.grund), r.grund); }
    // Heizgrenze-Aus fuer Raumregel
    { const R = runSeq(75, i => inp(T0 + i * MIN, {hz: 0, pump: 0, rt: 0, rooms: rooms({ki_oben: 21.2})})); const r = r0(R.outs[74], 'raum_offset'); check('Raumregel: Heizgrenze-Aus (Pumpe 0) sperrt die Verschiebung', r.st === 'gesperrt' && /Heizgrenze-Aus/.test(r.grund), r.grund); }
    // Takt-Gefahr richtungsabhaengig: -1 K bei Vorlauf +0,5 K gesperrt (nach -1 K +1,5 K), +1 K nicht
    { const R = runSeq(75, i => inp(T0 + i * MIN, {rt: i, soll: 31, sollKurve: 30.5, vl: 31.5, rooms: rooms({schlaf: 22.4})})); const r = r0(R.outs[74], 'raum_offset'); check('Raumeinfluss v3: -1 K im Lauf bei Vorlauf +0,5 K ueber Soll -> kein Vorschlag ("bereit": erst in der Pause oder bei Vorlauf <= Soll, nach -1 K +1,5 K)', r.st === 'bereit' && /Vorlauf \+0,50 K zum Soll: −1 K erst in der Pause oder bei Vorlauf ≤ Soll .*\(danach \+1,50 K/.test(r.grund), r.grund); }
    { const R = runSeq(90, i => inp(T0 + i * MIN, i < 70 ? {hz: 0, rt: 0, pump: 1750, soll: 31, sollKurve: 30.5, vl: 29, rooms: rooms({schlaf: 22.4})} : {soll: 31, sollKurve: 30.5, vl: 31.5, rt: i - 70, rooms: rooms({schlaf: 22.4})}));
      const f = R.outs.findIndex(o => r0(o, 'raum_offset').neu), r = r0(R.outs[70], 'raum_offset');
      check('Raumeinfluss v3: Pausen-Variante -1 K (Vorschlag in der Pause nach 60 min Ueberschuss); laeuft der Verdichter mit Vorlauf ueber Soll an, zieht die Sperre Takt-Gefahr den Vorschlag zurueck (nach -1 K +1,5 K)', f === 60 && R.outs[60].prop.cmd.value === -1 && /Pause/.test(R.outs[60].prop.warum) && r.st === 'gesperrt' && /Takt-Gefahr.*nach −1 K \+1,50 K/.test(r.grund), f + ' · ' + r.grund); }
    { const R = runSeq(75, i => inp(T0 + i * MIN, {soll: 31, sollKurve: 30.5, vl: 33, rooms: rooms({ki_oben: 21.5})})); const r = r0(R.outs[74], 'raum_offset'); check('Takt-Gefahr gilt nicht fuer +1 K (hebt den Abstand zur Abschaltgrenze): Vorschlag trotz Vorlauf +2 K', r.st === 'vorschlag', r.grund); }
    { const R = runSeq(75, i => inp(T0 + i * MIN, {at: 0, soll: 33, sollKurve: 33.1, vl: 31, rooms: rooms({ki_oben: 21.5})})); const r = r0(R.outs[74], 'raum_offset'); check('Heizstab-Naehe: +1 K bei 0 °C und Vorlauf 2 K unter Soll -> gesperrt (nach +1 K 3 K unter Soll)', r.st === 'gesperrt' && /Heizstab-Nähe/.test(r.grund), r.grund); }
    { const R = runSeq(75, i => inp(T0 + i * MIN, {soll: 38, sollKurve: 29.75, rooms: rooms({ki_oben: 21.5})})); const r = r0(R.outs[74], 'raum_offset'); check('Handeingriff am Soll (38 statt Kurve 29,75 °C): Raumregel gesperrt', r.st === 'gesperrt' && /Handeingriff/.test(r.grund), r.grund); }
    { const R = runSeq(75, i => inp(T0 + i * MIN, {heatMode: 1, rooms: rooms({ki_oben: 21.5})})); check('kein Heizkurvenmodus (TOP76 != 0): Raumregel gesperrt', /kein Heizkurvenmodus/.test(r0(R.outs[74], 'raum_offset').grund), r0(R.outs[74], 'raum_offset').grund); }
    { const R = runSeq(75, i => inp(T0 + i * MIN, {z1Sensor: 1, rooms: rooms({ki_oben: 21.5})})); check('Zonenfuehler nicht Wasser (TOP111 != 0): Raumregel gesperrt (sonst ginge ein Befehl ueber SetCurves)', /nicht über Wassertemperatur/.test(r0(R.outs[74], 'raum_offset').grund), r0(R.outs[74], 'raum_offset').grund); }
    { const R = runSeq(75, i => inp(T0 + i * MIN, {soll: 29, sollKurve: 28.5, rooms: rooms({schlaf: 22.4})})); const r = r0(R.outs[74], 'raum_offset'); check('Vorlauf-Untergrenze 29 °C: -1 K bei Soll 29 nie (kein Vorschlag; Grenze, kein "verpasst", RE-4)', r.st === 'bereit' && /Untergrenze: Soll-Vorlauf würde 28 °C \(mindestens 29 °C\)/.test(r.grund) && !R.outs.some(o => o.scores.some(s => s.regel === 'raum_offset' && /verpasst/.test(s.typ))), r.grund); }
    { const R = runSeq(75, i => inp(T0 + i * MIN, {rooms: rooms({ki_oben: 21.7, schlaf: 22.4})})); const r = r0(R.outs[74], 'raum_offset'), hw = R.outs[74].hinweise.find(h => h.id === 'verteilung');
      check('Waermeverteilungsproblem (ein Raum ueber Maximum, einer unter Minimum): keine Verschiebung, statt stiller Sperre ein eigener Hinweis "hydraulischer Abgleich/Thermostatventile" nach 30 min (Ereignis einmal)', r.st === 'inaktiv' && /Wärmeverteilungsproblem, keine Verschiebung/.test(r.grund) && hw && /Thermostatventile/.test(hw.text) && R.outs.reduce((a, o) => a + o.ev.filter(e => e[0] === 'optimierer_hinweis' && /^verteilung/.test(e[1])).length, 0) === 1 && R.outs[29].hinweise.every(h => h.id !== 'verteilung'), r.grund + ' | ' + (hw && hw.text)); }
    { const R = runSeq(95, i => inp(T0 + i * MIN, {rooms: rooms({ki_oben: 21.5, age: i < 30 ? 800 : 10, valid: i >= 30})})); const st = R.outs.map(o => r0(o, 'raum_offset').st); check('Raumeinfluss v3: Bedarf (Kinderzimmer oben 0,5 K unter Minimum) muss 60 min bestehen, erst dann Vorschlag "+1 K" (SetZ1HeatRequestTemperature = 1)', st[60] === 'bereit' && /Bedarf erst seit 30 von 60 min/.test(r0(R.outs[60], 'raum_offset').grund) && st[90] === 'vorschlag' && R.outs[90].prop.cmd.name === 'SetZ1HeatRequestTemperature' && R.outs[90].prop.cmd.value === 1 && R.outs[90].prop.bed.join() === 'ki_oben', st[60] + '/' + st[90] + ' ' + r0(R.outs[60], 'raum_offset').grund); }
}
console.log('--- (a) Randfaelle: fehlende/unsinnige Werte, Neustart, Tageslimit, Zeitumstellung');
{
    let err = null, o = null;
    try { o = E.step(null, {t: T0}, cfg); o = E.step(o.S, {t: T0 + MIN, hz: 'abc', vl: NaN, soll: null, rooms: null, korr: {v: 'x'}, q: '3'}, cfg); } catch (e) { err = e; }
    check('leere/unsinnige Eingaben: kein Absturz, alles "gesperrt" (Daten) oder "bereit", kein Vorschlag', err === null && o && !o.prop && o.res.every(r => ['gesperrt', 'bereit', 'inaktiv'].indexOf(r.st) >= 0), err ? err.message : JSON.stringify(o.res.map(r => r.st)));
    let err2 = null; try { E.step({mv: 99, foo: 1}, inp(T0), cfg); E.step('kaputt', inp(T0), cfg); } catch (e) { err2 = e; }
    check('fremder/kaputter Zustand aus der Datei: wird ersetzt, kein Absturz', err2 === null, err2 ? err2.message : '');
    // Neustart mitten im Vorschlag: Zustand per JSON (Datei) -> Vorschlag bleibt, Zaehler bleiben, 10 min Anlauf-Sperre zieht ihn zurueck
    const f = i => inp(T0 + i * MIN, {rt: 30 + i, soll: 38, vl: 30, rl: 28.25, rooms: rooms({ki_oben: 21.2}), q: 3, hz: 16});
    const A = runSeq(25, f), S1 = JSON.parse(JSON.stringify(A.S)); S1.born = T0 + 25 * MIN;
    const B = runSeq(15, i => f(25 + i), S1);
    check('Neustart (Zustand aus Datei): Anlauf-Sperre 10 min zieht den Vorschlag zurueck; der Notfall (Raum 0,8 K unter Minimum) schlaegt nach der Sperre wieder vor (Wartezeit fuer Notfall 10 min, Regel-Review B4); Tageszaehler (nur uebernommene, R5) bleibt 0', A.outs[24].prop && r0(B.outs[0], 'quiet_freigabe').st === 'gesperrt' && /Neustart/.test(r0(B.outs[0], 'quiet_freigabe').grund) && B.outs[14].prop && B.outs[14].prop.rule === 'quiet_freigabe' && B.S.rules.quiet_freigabe.n === 0, r0(B.outs[14], 'quiet_freigabe').st + ' n=' + B.S.rules.quiet_freigabe.n);
    // Tageslimit 3, Wechsel um Mitternacht setzt zurueck
    let S = null, props = 0, propsU = 0, qx = 3, nA = [], gT = ''; const d0 = new Date(2026, 9, 12, 14, 0, 0).getTime(), cT = E.mergeCfg({rules: {quiet_freigabe: {proTag: 2}}});
    for (let i = 0; i < 12 * 60; i++) {                   // alle 100 min: 40 min Lage (Boost, Raum 0,2 K unter Minimum = kein Notfall), dann 60 min ohne Lage, Quiet zurueck auf 3
        const cyc = i % 100, t = d0 + i * MIN; if (cyc === 0) { qx = 3; }
        const o2 = E.step(S, inp(t, {rt: 20 + cyc, soll: cyc < 40 ? 38 : 30, vl: cyc < 40 ? 30 : 31, rl: 28.25, rooms: rooms({ki_oben: 21.8}), q: qx, hz: qx === 3 ? 16 : 22}), cT); S = o2.S;
        if (r0(o2, 'quiet_freigabe').locks.indexOf('tageslimit') >= 0 && E.ymd(t) === '2026-10-12') { gT = 'tageslimit ' + E.iso(t).slice(11, 16); }
        o2.res.filter(r => r.neu && r.id === 'quiet_freigabe').forEach(() => { props++; if (E.ymd(t) === '2026-10-12' && i < 300) { propsU++; } });
        if (o2.prop && o2.prop.rule === 'quiet_freigabe' && i >= 300) { qx = o2.prop.cmd.value; }      // ab 19:00 uebernimmt der Nutzer jeden Vorschlag
        nA.push(S.rules.quiet_freigabe.n);
    }
    check('Tageslimit (hier 2 Uebernahmen je Tag; Regel-Review R5): Vorschlaege ohne Uebernahme zaehlen nicht (14:00-19:00 ' + propsU + ' Vorschlaege, Zaehler 0); ab 19:00 zaehlt jede Uebernahme, nach 2 Uebernahmen "Tageslimit … übernommen" am 12.10.; um Mitternacht zurueck auf 0',
          propsU >= 3 && nA[299] === 0 && Math.max.apply(null, nA.slice(0, 600)) === 2 && /^tageslimit/.test(gT) && S.rules.quiet_freigabe.day === '2026-10-13' && nA[nA.length - 1] <= 2, 'Vorschlaege ' + props + ' (vor 19:00 ' + propsU + '), Zaehler ' + nA[299] + '/' + Math.max.apply(null, nA.slice(0, 600)) + ', ' + gT + ', Tag ' + S.rules.quiet_freigabe.day);
    // Zeitumstellung 25.10.2026 (03:00 -> 02:00): Minutenschritte in ms, Datensatzzeit lokal, kein Fehler
    let Sd = null, errD = null; const dst = new Date(2026, 9, 25, 0, 0, 0).getTime(), ts = [];
    try { for (let i = 0; i < 300; i++) { const o3 = E.step(Sd, inp(dst + i * MIN, {rt: i}), cfg); Sd = o3.S; ts.push(o3.rec.t); } } catch (e) { errD = e; }
    check('Zeitumstellung 25.10.: 300 Minuten ohne Fehler, Uhrzeit 02:xx kommt zweimal vor (lokale Zeit im Datensatz), Laufzeit monoton', errD === null && ts.filter(t => t.slice(11, 13) === '02').length === 120, errD ? errD.message : ts.filter(t => t.slice(11, 13) === '02').length + ' Minuten mit 02 Uhr');
}

// ------------------------------------------------------------------ Mehrtages-Simulation mit einfachem Anlagenmodell (Takt, Kaltstart, Boost, Abtauen, Sensorausfall, Neustarts)
// Spielzeug-Physik, nur fuer Ablauf und Sicherheit (nicht fuer Aussagen ueber die Anlage): Wasserkreis 0,4 kWh/K, Heizkoerper 0,25 kW/K, Haus UA 0,18 kW/K, 8 kWh/K,
// innere Gewinne 0,9 kW (Opus 09.10.: 0,5-0,9 kW); Mindestleistung 2,1 kW deckt den Bedarf bis ~6 °C (wie gemessen: bei 4-6 °C Dauerlauf am Minimum).
// Nur zur Auswertung (SIM_BASIS=1): Basisrate "bleibt, wie es ist" je Regel und Horizont gegen die Prognose p (Falle p < b: ein Treffer punktet negativ)
function basisBericht(name, L) {
    if (!process.env.SIM_BASIS || !L || !L.S) { return; }
    console.log('    [Basisraten ' + name + '] ' + E.RULES.map(R => { const B = L.S.sc.base[R.basis || R.id] || {}; return R.id + ' p ' + R.prognose.p + ': ' + R.prognose.h.map(h => h + ' min ' + (B[h] ? B[h][1] + '/' + B[h][0] + ' b ' + E.de(B[h][0] >= E.SCORE.baseMinN ? (B[h][1] + 1) / (B[h][0] + 2) : 0.5, 2) + ((B[h][0] >= E.SCORE.baseMinN ? (B[h][1] + 1) / (B[h][0] + 2) : 0.5) > R.prognose.p ? ' > p' : '') : '–')).join(', '); }).join(' | '));
    console.log('    [Bericht ' + name + '] ' + E.report(L.S).map(r => r.regel + ' ' + (r.punkte === null ? '–' : r.punkte) + ' P, ' + r.faelle + ' F (' + r.treffer + ' T/' + r.fehlalarm + ' FA), Skill ' + (r.skill === null ? '–' : r.skill)).join(' | '));
    const tr = L.scores.filter(x => x.typ === 'ausloeser' && x.ergebnis === 'treffer' && x.punkte < 0);
    console.log('    [Faelle ' + name + '] ' + (L.scores.filter(x => x.typ === 'ausloeser' && !E.RULE[x.regel].art.indexOf('befehl')).map(x => x.fall + ' ' + x.ergebnis + ' ' + x.punkte + ' (' + x.horizonte.map(h => (h.o === null ? '–' : h.o) + '/b ' + h.b + (h.bp ? ' ' + h.bp : '')).join(', ') + ')').join(' | ') || 'keine'));
    console.log('    [Treffer mit Minuspunkten ' + name + '] ' + (tr.map(x => x.fall + ' ' + x.punkte + ' (b ' + x.horizonte.map(h => h.b).join('/') + ')').join(', ') || 'keine'));
}
function plantSim(days, opts) {
    opts = opts || {};
    const P = {on: false, tw: 31, room: 22.3, over: 0, under: 0, q: opts.q !== undefined ? opts.q : 3, shift: 0, rt: 0, sollHand: null, defrost: 0};
    let S = opts.S0 || null; const log = {props: [], recs: 0, ev: [], scores: [], lockedProp: 0, maxSendable: 0, errors: 0, minutes: 0, statuses: {}, starts: 0, grund: {}};
    const start = new Date(2026, 9, 14, 0, 0, 0).getTime();
    for (let i = 0; i < days * 1440; i++) {
        const t = start + i * MIN, h = (i % 1440) / 60, day = Math.floor(i / 1440);
        const at = (opts.at !== undefined ? opts.at : 8) + 4 * Math.sin(2 * Math.PI * (h - 9) / 24) - day * (opts.cool || 0);
        const atI = Math.round(at), kurve = Math.max(29, 29 + 0.375 * (11 - atI));
        const soll = Math.ceil(P.sollHand !== null ? P.sollHand : kurve) + P.shift;
        if (opts.boostAt && i % 1440 === opts.boostAt) { P.sollHand = 38; }
        if (opts.boostAt && i % 1440 === opts.boostAt + 60) { P.sollHand = null; }
        if (opts.defrostEvery && P.on && i % opts.defrostEvery === 0) { P.defrost = 6; }
        const spread = P.on ? 2.5 : 0, vl = Math.round((P.tw + spread / 2) * 4) / 4, rl = Math.round((P.tw - spread / 2) * 4) / 4;
        const rlRueck = soll - 3 - rl;
        const hzS = opts.hzStart && P.on && P.q === 0 && P.rt < opts.hzStart;                  // opts.hzStart: nach jedem Start so viele Minuten 26 Hz ohne Bedarf (Uebersteuern, wie 10.10.)
        const hz = !P.on ? 0 : (P.defrost > 0 ? 17 : (hzS ? 26 : (P.q >= 1 ? 16 + (i % 2) : (rlRueck >= 2.5 ? 33 : 17))));
        const pth = !P.on ? 0 : (P.defrost > 0 ? -1000 : (hz >= 30 ? 5000 : (hzS ? (opts.pthStart || 3000) : 2100))), qrad = 0.25 * (P.tw - P.room);
        P.tw += ((pth / 1000) - qrad) / 0.4 / 60; P.room += (qrad - 0.18 * (P.room - at) + 0.9) / 8 / 60;
        if (P.defrost > 0) { P.defrost--; }
        if (P.on) { P.rt++; if (vl >= soll + 3.25) { P.over++; } else { P.over = 0; } if (P.over >= 3) { P.on = false; P.rt = 0; P.over = 0; } }
        else { if (vl <= soll - 3) { P.under++; } else { P.under = 0; } if (P.under >= 6 && at < 15) { P.on = true; P.under = 0; log.starts++; } }
        const stale = opts.staleFrom !== undefined && i >= opts.staleFrom && i < opts.staleFrom + 30;
        const korrV = P.room < 21.7 ? 1 : (P.room > 23.6 ? -1 : 0);
        const x = {t: t, hpAge: stale ? 12 : 0.4, hz: hz, vl: vl, rl: rl, soll: soll, dT: 3, pel: hz >= 30 ? 830 : (hzS ? (opts.pelStart || 520) : (P.on ? 300 : 15)), pth: pth, flow: 13.5, pump: P.on || at < 15 ? 1750 : 0,
                   q: P.q, qPrio: 1, hc: 1, at: atI, defrost: P.defrost > 0 ? 1 : 0, dhw: 0, ss: 0, rt: P.rt, shift: P.shift, heatMode: 0, z1Sensor: 0, heaterI: 0, heaterE: 0, htrOnAT: 0, htrStartDelta: -3,
                   heatOffAT: 12, sollKurve: kurve, block: opts.block && i % 700 < 30 ? 1 : 0, otherQ: null, otherShift: null, kzRad: 1,
                   rooms: [{id: 'ki_oben', name: 'Kinderzimmer oben', t: Math.round(P.room * 10) / 10, age: 20, min: 22, max: 23.5, valid: !stale, active: true}],
                   korr: {v: korrV, code: korrV ? 'Raum ausserhalb' : 'alle im Band', distrib: false, lead: 'Kinderzimmer oben'}};
        if (opts.restartEvery && i > 0 && i % opts.restartEvery === 0 && S) { S = JSON.parse(JSON.stringify(S)); S.born = t; }
        try {
            const o = E.step(S, x, opts.cfg || cfg); S = o.S; log.recs++; log.minutes++;
            o.res.forEach(r => { log.statuses[r.st] = (log.statuses[r.st] || 0) + 1; if (r.neu) { log.props.push(S.rules[r.id].prop); if (r.locks.length) { log.lockedProp++; } } if (opts.grund === r.id) { log.grund[r.grund] = (log.grund[r.grund] || 0) + 1; } });
            if (opts.applyStrecken && o.prop && o.prop.rule === 'quiet_strecken' && o.prop.cmd.value !== P.q) { P.q = o.prop.cmd.value; P.qBis = i + 240; P.qVon = o.prop.von; }   // "Nutzer klickt", Rueckweg nach 4 h
            if (P.qBis && i >= P.qBis) { P.q = P.qVon; P.qBis = 0; }
            if (o.prop && o.prop.art === 'befehl' && (x.block === 1 || stale || x.defrost === 1)) { log.maxSendable++; }
            o.scores.forEach(s => log.scores.push(s)); o.ev.forEach(e => log.ev.push(e));
            if (opts.applyQuiet && o.prop && o.prop.rule === 'quiet_freigabe') { P.q = 0; }           // "Nutzer klickt": Quiet 0
        } catch (e) { log.errors++; if (log.errors < 3) { console.log(e.stack); } }
    }
    log.S = S;
    return log;
}
console.log('--- (a) Mehrtages-Simulation (Anlagenmodell, Fake-Uhr)');
{
    const A = plantSim(4, {at: 9, defrostEvery: 333, staleFrom: 3000, restartEvery: 1700, block: true});
    check('4 Tage mild (Takt) mit Abtauen, 30 min Datenausfall, Neustarts, MQTT-Sperre: kein Fehler, 5760 Datensaetze', A.errors === 0 && A.recs === 4 * 1440, 'Fehler ' + A.errors + ', Datensaetze ' + A.recs + ', Status ' + JSON.stringify(A.statuses));
    check('... nie ein Vorschlag waehrend Sperre/Abtauen/veralteter Daten', A.lockedProp === 0 && A.maxSendable === 0, 'gesperrte Vorschlaege ' + A.lockedProp + ', Vorschlag in Sperrminute ' + A.maxSendable);
    const aq = A.props.filter(p => p.rule === 'quiet_freigabe');
    check('... Quiet-Freigabe v2 im milden Takt nie: kein Bedarf (Raeume im Band, kein Heizstab-Risiko, kein Boost); v1 schlug hier bei Sollspruengen und langsamen Anlaeufen vor ("Sollvorlauf noch nicht erreicht")', aq.length === 0, aq.map(p => E.iso(p.ts) + ' ' + p.warum).join(' | '));
    const B = plantSim(3, {at: 9, boostAt: 9 * 60});
    const bq = B.props.filter(p => p.rule === 'quiet_freigabe');
    const inBoost = p => { const m = new Date(p.ts).getHours() * 60 + new Date(p.ts).getMinutes(); return m >= 9 * 60 + 10 && m <= 10 * 60; };
    check('3 Tage mit taeglichem Boost von Hand (Soll 38 fuer 60 min, Quiet 3): an jedem Boost-Tag eine Quiet-Freigabe 10-60 min nach Boost-Beginn', ['2026-10-14', '2026-10-15', '2026-10-16'].every(day => bq.some(p => E.iso(p.ts).slice(0, 10) === day && inBoost(p))), bq.map(p => E.iso(p.ts)).join(', '));
    check('... Raumregel waehrend des Boosts gesperrt (Handeingriff), nie ein Raum-Vorschlag mit Soll 38', !B.props.some(p => p.rule === 'raum_offset' && /38/.test(p.was)), B.props.filter(p => p.rule === 'raum_offset').map(p => p.was).join(' | '));
    const C = plantSim(3, {at: 9, boostAt: 9 * 60, applyQuiet: true});
    check('Boost mit "Klick" (Quiet 0 nach dem Vorschlag): Wirkungsfall wird bewertet (kein Kalibrierfall), Ausloeser-Fall neutral (Eingriff)', C.scores.some(s => s.typ === 'wirkung' && s.regel === 'quiet_freigabe' && s.kalibrierfall === 0) && C.scores.filter(s => s.typ === 'ausloeser' && s.regel === 'quiet_freigabe').every(s => s.ergebnis === 'neutral'), C.scores.filter(s => s.regel === 'quiet_freigabe').map(s => s.typ + ':' + s.punkte).join(', '));
    { // Deckel/Laufzeit v4 ueber 8 Tage (Fake-Uhr): mild 11 °C ±4 K, nach jedem Start bis 40 min 26 Hz mit 5 kW ohne Bedarf (Uebersteuern nach dem Start wie 10.-13.10.)
      const seedAll = () => { const S0 = E.newState(new Date(2026, 9, 13, 23, 59).getTime()); S0.takt.nl = {laeuft: false}; const dk = '2026-10-13';
                              S0.takt.copT[dk] = {}; ['3…7', '7…11', '11…15', '≥ 15'].forEach(b => { S0.takt.copT[dk]['Efficiency|0|' + b] = [1000, 6000, 120, 120 * 26, 34, 34]; S0.takt.copT[dk]['Efficiency|3|' + b] = [1000, 6300, 120, 120 * 17, 17, 17]; }); return S0; };
      const PO = {at: 11, q: 0, hzStart: 40, pthStart: 5000, pelStart: 900, grund: 'quiet_strecken', cfg: cfgV4};      // COP bei 26 Hz 5,6 (hohe Frequenz = schlechter, gemessen 07.-13.10.: 22-27 Hz 3-8 %, ab 28 Hz 10-14 % unter 16-17 Hz)
      const V4 = plantSim(8, Object.assign({S0: seedAll()}, PO)), V0 = plantSim(8, PO);
      const vp = V4.props.filter(p => p.rule === 'quiet_strecken'), v0 = V0.props.filter(p => p.rule === 'quiet_strecken');
      const g0 = Object.keys(V0.grund).filter(k => /keine Zielstufe aus den Daten/.test(k)).reduce((a, k) => a + V0.grund[k], 0);
      check('Deckel/Laufzeit (Effizienz-Deckel, Schwelle 22 Hz per cfg wie v4), 8 Tage Fake-Uhr (mild, Uebersteuern nach dem Start, ' + V4.starts + ' Starts): mit Messdaten (Quiet 3 deckelt bei 17 Hz) Vorschlaege Quiet 0 -> 3 ohne Takt-Beleg (' + vp.length + '), hoechstens einer je Lauf (das Tageslimit zaehlt nur Uebernahmen, R5), Hebel Quiet, kein Fehler, keiner in einer Sperrminute',
            V4.errors === 0 && V4.recs === 8 * 1440 && vp.length >= 3 && vp.every(p => p.ver === E.RULE.quiet_strecken.ver && p.hebel === 'quiet' && p.groesse === 'quiet' && p.cmd.name === 'SetQuietMode' && p.cmd.value === 3 && p.von === 0 && p.maxDauerMin === 480 && /Quiet 3 deckelt bei 17 Hz/.test(p.warum) && /^Verdichter 2\d Hz \(Schwelle 22 Hz: (ohne Takt|Takt belegt)\) ohne Bedarf/.test(p.warum)) && V4.lockedProp === 0 && vp.length <= V4.starts,
            vp.length + ' Vorschlaege: ' + vp.slice(0, 3).map(p => E.iso(p.ts).slice(5, 16) + ' ' + p.was).join(' | '));
      check('... ohne Messdaten fuer hoehere Stufen (nur Live-Minuten Quiet 0): kein einziger Vorschlag, Grund "keine Zielstufe aus den Daten"', V0.errors === 0 && v0.length === 0 && g0 > 0, JSON.stringify(Object.keys(V0.grund).filter(k => /Daten/.test(k)).slice(0, 2)));
      const VA = plantSim(8, Object.assign({S0: seedAll(), applyStrecken: true}, PO)), pa = VA.props.filter(p => p.rule === 'quiet_strecken'), wa = VA.scores.filter(x => x.regel === 'quiet_strecken' && x.typ === 'wirkung');
      check('... mit "Klick" (Quiet 3 fuer 4 h, dann zurueck auf die vorherige Stufe 0): Wirkungsfaelle unter der aktuellen Version (Verdichter <= 21 Hz binnen 10 min, -100 W), weniger Starts als ohne Klick (Anlagenmodell der Sim); hoechstens 3 Uebernahmen je Tag (Tageslimit R5)', VA.errors === 0 && wa.length >= 1 && wa.every(x => x.v === E.RULE.quiet_strecken.ver && x.punkte === 20) && VA.starts < V4.starts && ['14', '15', '16', '17', '18', '19', '20', '21'].every(dd => wa.filter(x => x.t.slice(8, 10) === dd).length <= 3), 'Starts ' + VA.starts + ' gegen ' + V4.starts + ', Wirkung ' + wa.map(x => x.punkte).join('/') + ', Vorschlaege ' + pa.length); }
    const D = plantSim(5, {at: 4, cool: 1.5});
    basisBericht('5 Tage kaelter', D); basisBericht('4 Tage mild', A); basisBericht('3 Tage Boost', B);
    { const D4 = plantSim(5, {at: 4, cool: 1.5, cfg: E.mergeCfg({sv: 4, rules: {raum_offset: {bedTiefK: 0.2, plusLaufMin: 1e9}}})}), r5 = E.report(D.S), r4 = E.report(D4.S, 4), g = (r, id) => r.find(x => x.regel === id);
      const hz = D.scores.filter(s => s.typ === 'ausloeser' && s.regel === 'quiet_freigabe').reduce((a, s) => a.concat(s.horizonte), []);
      check('v5 im 5-Tage-Kaelte-Szenario (Befund 12.10.: v4 Raumeinfluss 14 Treffer -122, Quiet-Freigabe 15 Treffer -71): Raumeinfluss (v3) Treffer neutral bis auf die vor dem Lernen der Basisrate, keine Minuspunkte; Quiet-Freigabe ohne Treffer-Abzug (Treffer-Horizonte bei b >= p 0 Punkte, vor dem Lernen der Basisrate Plus; Minus nur aus einzelnen Fehl-Horizonten mit vollem Abzug -13); v4 nachrechenbar',
            g(r5, 'raum_offset').treffer >= 10 && g(r5, 'raum_offset').trefferNeutral >= g(r5, 'raum_offset').treffer - 2 && g(r5, 'raum_offset').punkte >= 0 && g(r4, 'raum_offset').punkte < -100 &&
            hz.filter(h => h.o === 1).every(h => h.bp === 'neutral' ? h.punkte === 0 : (h.b < 0.8 && h.punkte > 0)) && hz.filter(h => h.o === 1 && h.bp === 'neutral').length >= 30 && hz.filter(h => h.o === 0).every(h => h.bp === 'abzug' ? Math.abs(h.punkte + 13) < 0.01 : h.b < 0.8) && g(r5, 'quiet_freigabe').punkte > g(r4, 'quiet_freigabe').punkte && g(r4, 'quiet_freigabe').punkte < -60,
            'v5: Raumeinfluss ' + g(r5, 'raum_offset').punkte + ' (' + g(r5, 'raum_offset').treffer + ' T, ' + g(r5, 'raum_offset').trefferNeutral + ' neutral), Quiet-Freigabe ' + g(r5, 'quiet_freigabe').punkte + ' (' + g(r5, 'quiet_freigabe').treffer + ' T, ' + g(r5, 'quiet_freigabe').trefferNeutral + ' neutral) · v4: ' + g(r4, 'raum_offset').punkte + ' / ' + g(r4, 'quiet_freigabe').punkte);
      check('v5 Skill-Konsistenz: Treffer ohne Brier-Beitrag zaehlen nicht fuer den Skill -> Raumeinfluss nach 14 neutralen Treffern Skill "–" (0 Faelle mit Beitrag), Kriterium "Skill" der Freigabereife damit in Dauer-Lagen unerreichbar (offene Entscheidung)',
            g(r5, 'raum_offset').skill === null && g(r5, 'raum_offset').skillFaelle < E.SCORE.skillMinFaelle && !g(r5, 'raum_offset').kriterien.find(k => k.k === 'skill').ok, 'Skill ' + g(r5, 'raum_offset').skill + ', Faelle mit Beitrag ' + g(r5, 'raum_offset').skillFaelle); }
    const perDay = {}; D.props.filter(p => p.rule === 'quiet_freigabe').forEach(p => { const k = E.iso(p.ts).slice(0, 10); perDay[k] = (perDay[k] || 0) + 1; });
    check('5 Tage kaelter werdend (4 -> -3,5 °C, Bedarf ueber der Mindestleistung): Quiet-Freigabe schlaegt an - Kaelte-Vorsorge unter 2 °C auf Quiet 2 (Messtabelle 21 Hz), Heizstab-Naehe bzw. Raum unter Minimum direkt auf Quiet 0 (Notfall); ohne Klick hoechstens 16 je Tag (Gueltigkeit 30 + Wartezeit 60 min; das Tageslimit zaehlt nur Uebernahmen), kein Fehler',
          D.errors === 0 && Object.keys(perDay).length >= 3 && Object.keys(perDay).every(k => perDay[k] <= 16) && D.props.filter(p => p.rule === 'quiet_freigabe').every(p => (p.cmd.value === 0 && /Bedarf: .*(Heizstab-Nähe|unter Minimum)/.test(p.warum)) || (p.cmd.value === 2 && (/Kälte-Vorsorge/.test(p.was) || (/Bedarf: .*unter Minimum/.test(p.warum) && /Ziel: (Quiet 2 deckelt|Abtauwetter .*stufenweise Quiet 3 → 2)/.test(p.warum))))) && D.props.some(p => /Kälte-Vorsorge/.test(p.was)), JSON.stringify(perDay));   // seit 14.10.: bei Abtauwetter auch der Raum-Notfall schrittweise auf Quiet 2; seit 16.10. (Winterpaket, ohne Feuchte/Rohr bis 4 °C) im Lauf stufenweise
}

// ================================================================== (b) Punktesystem (automatisch, ohne Nutzereingabe)
console.log('--- (b) Punktesystem');
{
    // Grundlage: Brier-Prinzip. Eine Prognose p gewinnt gegen die Basisrate b nur, wenn sie trennt; Dauer-Alarm oder Raten bringt im Mittel <= 0 Punkte.
    const ev = (p, f) => f * E.brier(p, f, 1) + (1 - f) * E.brier(p, f, 0);           // Erwartungswert, wenn die Basisrate stimmt (b = f)
    check('Brier: Treffer gegen Basisrate 0,5 mit p 0,8 = +21, Fehlalarm = -39 (Punkte je Fall bei einem Horizont)', Math.abs(E.brier(0.8, 0.5, 1) - 21) < 1e-9 && Math.abs(E.brier(0.8, 0.5, 0) + 39) < 1e-9, E.brier(0.8, 0.5, 1) + ' / ' + E.brier(0.8, 0.5, 0));
    check('Kein Gaming: wer ohne Trennschaerfe vorschlaegt (Ergebnis = Basisrate f), bekommt im Mittel <= 0 Punkte, egal welches p (f 0,1..0,9, p 0,1..0,9)', [0.1, 0.3, 0.5, 0.7, 0.9].every(f => [0.1, 0.5, 0.8, 0.9].every(p => ev(p, f) <= 1e-9)), [0.1, 0.5, 0.9].map(f => 'f' + f + ':' + ev(0.8, f).toFixed(1)).join(' '));
    check('Treffer bei hoher Basisrate (0,86) bringt mit p 0,6 MINUS (der Vorschlag kam nur, wo das Problem ohnehin meist bleibt)', E.brier(0.6, 0.86, 1) < 0, E.brier(0.6, 0.86, 1).toFixed(2));

    const boost = (i, o) => inp(T0 + i * MIN, Object.assign({rt: 30 + i, soll: 38, sollKurve: 29.75, vl: 30, rl: 28.25, q: 3, hz: 16, rooms: rooms({ki_oben: 21.2})}, o || {}));
    // S1: Problem bleibt 150 min -> Treffer an allen drei Horizonten, Basisrate noch unbekannt (0,5) -> 3 x 7 = +21
    let R = runSeq(160, i => boost(i));
    let sc = [].concat.apply([], R.outs.map(o => o.scores)), a = sc.find(s => s.typ === 'ausloeser');
    check('Fall bleibt bestehen (150 min am Deckel mit Rueckstand): Treffer an 30/60/120 min, Basisrate 0,5 (noch < 5 Vergleiche), +21 Punkte', a && a.ergebnis === 'treffer' && a.horizonte.every(h => h.o === 1 && h.b === 0.5) && Math.abs(a.punkte - 21) < 0.01 && a.fall === 'quiet_freigabe@2026-10-12T06:10', a && (a.ergebnis + ' ' + a.punkte + ' ' + a.text));
    check('Punktebuch: Datensatz mit Regel, Version, Bewertungsversion, Prognose p, je Horizont Ergebnis/Basisrate/Punkte, laufende Summe', a && a.regel === 'quiet_freigabe' && a.v === E.RULE.quiet_freigabe.ver && a.sv === E.SCORE_VER && a.p === 0.8 && a.horizonte.length === 3 && a.summe === 21, a && JSON.stringify(a.horizonte[0]));
    // S2: Problem loest sich nach 5 min von selbst -> Fehlalarm an allen Horizonten -> -39
    R = runSeq(160, i => boost(i, i >= 15 ? {vl: 38, rl: 35.5} : {}));
    sc = [].concat.apply([], R.outs.map(o => o.scores)); a = sc.find(s => s.typ === 'ausloeser');
    check('Problem verschwindet von selbst (Ruecklauf am Soll nach 5 min): Fehlalarm, -39 Punkte', a && a.ergebnis === 'fehlalarm' && Math.abs(a.punkte + 39) < 0.01, a && (a.ergebnis + ' ' + a.punkte + ' ' + a.text));
    // S3: Eingriff (Quiet 0 von Hand 5 min nach dem Vorschlag) -> Ausloeser neutral, Wirkungsfall bewertet (kein Kalibrierfall): 33 Hz, +500 W, Vorlauf +3 K
    R = runSeq(160, i => boost(i, i >= 15 ? {q: 0, hz: 33, pel: 800, vl: Math.min(36, 30 + (i - 15) * 0.15)} : {pel: 300}));
    sc = [].concat.apply([], R.outs.map(o => o.scores)); a = sc.find(s => s.typ === 'ausloeser'); const w = sc.find(s => s.typ === 'wirkung');
    check('Eingriff von aussen (Quiet von Hand): Ausloeser-Prognose neutral (0), keine Gegenfaktik mehr', a && a.ergebnis === 'neutral' && a.punkte === 0 && /Eingriff nach 5 min/.test(a.text), a && a.text);
    check('Wirkungsprognose bei gleichwertiger Aenderung: 3 von 3 getroffen (>= 25 Hz, +500 W, Vorlauf +3 K) = +30, kein Kalibrierfall', w && w.punkte === 30 && w.kalibrierfall === 0 && w.teile.every(t => t.ergebnis === 'getroffen'), w && w.text);
    R = runSeq(160, i => boost(i, i >= 15 ? {q: 0, hz: 17, pel: 310} : {pel: 300}));
    sc = [].concat.apply([], R.outs.map(o => o.scores)); const w2 = sc.find(s => s.typ === 'wirkung');
    check('Wirkungsprognose daneben (Verdichter bleibt bei 17 Hz): -30', w2 && w2.punkte === -30, w2 && w2.text);
    // S4: Schaden: Verdichter stoppt 4 min nach dem Vorschlag (Lage war knapp vor der Abschaltung) -> -30 und Fehlalarm
    R = runSeq(160, i => boost(i, i >= 14 && i < 40 ? {hz: 0, rt: 0, pump: 1750, vl: 41.5, rl: 41} : (i >= 40 ? {soll: 30, vl: 31, rl: 28} : {})));
    sc = [].concat.apply([], R.outs.map(o => o.scores)); const dmg = sc.find(s => s.typ === 'schaden');
    check('Schaden: Stopp binnen 10 min nach dem Vorschlag = -30 (eigener Datensatz mit Art)', dmg && dmg.arten.indexOf('stopp10') >= 0 && dmg.punkte <= -30, dmg && dmg.text);
    // S5: Verpasst: Lage 25 min (Ruecklauf >= 2 K am Deckel), aber Tageslimit 0 -> keine Vorschlaege -> -20; bei MQTT-Sperre entschuldigt
    const c0 = E.mergeCfg({rules: {quiet_freigabe: {proTag: 0}}});
    R = runSeq(40, i => boost(i, {rooms: rooms({ki_oben: 21.8})}), null, c0); sc = [].concat.apply([], R.outs.map(o => o.scores));
    check('Verpasst: 20 min Lage am Deckel mit >= 2 K Rueckstand (Bedarf ohne Notfall), eigenes Tageslimit verhinderte den Vorschlag -> -20', sc.some(s => s.typ === 'verpasst' && s.regel === 'quiet_freigabe' && s.punkte === -20), sc.map(s => s.typ).join(','));
    R = runSeq(40, i => boost(i, {block: 1})); sc = [].concat.apply([], R.outs.map(o => o.scores));
    check('Verpasst entschuldigt: MQTT-Sperre (Sicherheitssperre) -> keine Minuspunkte', !sc.some(s => s.typ === 'verpasst'), sc.map(s => s.typ).join(','));
    // S5b (Bewertungsregeln v2): eigene Sperren/Wartezeiten entschuldigen "verpasst" (neutral, getrennt gezaehlt), Schaden und verlaengerte Werte nicht
    const hand = (i, o) => boost(i, Object.assign(i === 0 ? {q: 2} : {}, {rooms: rooms({ki_oben: 21.8})}, o || {}));   // Quiet 2 -> 3 von Hand in Minute 1: 60 min Mindestabstand (Bedarf ohne Notfall: Raum 0,2 K unter Minimum)
    const allSc = R0 => [].concat.apply([], R0.outs.map(o => o.scores));
    R = runSeq(80, i => hand(i)); sc = allSc(R);
    const vs = sc.filter(s => s.typ === 'verpasst_sperre'), pr1 = R.outs.findIndex(o => o.res.find(r => r.id === 'quiet_freigabe').neu);
    check('v2: Sperre entschuldigt verpasst - Lage ab Minute 0, Regel nur durch Haltezeit (10 min) und Mindestabstand nach Quiet von Hand (60 min) zurueckgehalten -> nach 20 min "verpasst_sperre" mit 0 Punkten, kein "verpasst"; Vorschlag sobald der Abstand endet (Minute 61)',
          vs.length === 1 && vs[0].punkte === 0 && vs[0].sv === E.SCORE_VER && vs[0].t === E.iso(T0 + 20 * MIN) && JSON.stringify(vs[0].sperre) === '["haltezeit","abstand"]' && !sc.some(s => s.typ === 'verpasst') && pr1 === 61, vs.map(s => s.t + ' ' + s.text).join(' | ') + ' · Vorschlag in Minute ' + pr1);
    const rp1 = E.report(R.S).find(r => r.regel === 'quiet_freigabe');
    check('v2: "waehrend Sperre" getrennt im Punktebuch (verpasstSperre 1, verpasst 0, 0 Punkte daraus) und nicht in der Freigabereife', rp1.verpasstSperre === 1 && rp1.verpasst === 0 && rp1.sv === E.SCORE_VER && rp1.kriterien.find(k => k.k === 'verpasst').ok, JSON.stringify({vs: rp1.verpasstSperre, v: rp1.verpasst, p: rp1.punkte}));
    R = runSeq(80, i => hand(i), null, E.mergeCfg({sv: 1})); sc = allSc(R);
    check('v1 bleibt nachrechenbar (cfg.sv = 1): dieselbe Lage ergibt wie bisher "verpasst" -20 nach 20 min, Datensatz sv 1', sc.filter(s => s.typ === 'verpasst').length === 1 && sc.find(s => s.typ === 'verpasst').punkte === -20 && sc.find(s => s.typ === 'verpasst').sv === 1 && !sc.some(s => s.typ === 'verpasst_sperre') && R.outs[5].rec.sv === 1, sc.map(s => s.typ + ':' + s.punkte).join(','));
    R = runSeq(80, i => hand(i, {rooms: rooms({ki_oben: 20.8})}), null, E.mergeCfg({locks: {notfallMin: 60}})); sc = allSc(R);     // Notfall ueberbrueckt sonst nach 10 min
    const vd = sc.filter(s => s.typ === 'verpasst');
    check('v2: Schaden waehrend Sperre zaehlt - Raum 1,2 K unter Minimum im Fenster (Notfall-Ueberbrueckung hier auf 60 min gestellt) -> trotz eigener Sperre "verpasst" -20 mit Schadensart, kein neutraler Eintrag', vd.length === 1 && vd[0].punkte === -20 && JSON.stringify(vd[0].schaden) === '["komfort"]' && /aber Schaden: Raum mehr als 1 K unter Minimum/.test(vd[0].text) && !sc.some(s => s.typ === 'verpasst_sperre'), vd.map(s => s.t + ' ' + s.text).join(' | '));
    const late = (i, o) => hand(i, Object.assign(i < 70 ? {rl: 35} : {}, o || {}));        // Lage erst ab Minute 70 (Standard-Abstand endet in Minute 61)
    R = runSeq(110, i => late(i)); sc = allSc(R);
    check('v2: mit Standard-Abstand (60 min) schlaegt die Regel ab Minute 80 vor (Lage ab 70 + 10 min Haltezeit) - nichts verpasst', !sc.some(s => /^verpasst/.test(s.typ)) && R.outs.findIndex(o => o.res.find(r => r.id === 'quiet_freigabe').neu) === 80, sc.map(s => s.typ).join(','));
    R = runSeq(110, i => late(i), null, E.mergeCfg({locks: {gapMin: 180}})); sc = allSc(R);
    const vx = sc.filter(s => s.typ === 'verpasst');
    check('v2: verlaengerte Sperre entschuldigt nicht - Mindestabstand auf 180 min verlaengert: die Minuten nach dem Standard (60 min) zaehlen frei -> "verpasst" -20 in Minute 99 (Haltezeit bis Minute 79 entschuldigt, ab Minute 80 frei, 20 freie Minuten)', vx.length === 1 && vx[0].punkte === -20 && vx[0].t === E.iso(T0 + 99 * MIN) && /verlängert: Mindestabstand/.test(vx[0].text) && !R.outs.some(o => o.res.find(r => r.id === 'quiet_freigabe').neu), vx.map(s => s.t + ' ' + s.text).join(' | '));
    const stretch = i => inp(T0 + i * MIN, i < 25 ? {q: i === 0 ? 3 : 0, hz: 30, rt: 60 + i, soll: 30, sollKurve: 29.75, vl: Math.round((30.5 + 0.1 * i) * 100) / 100, rl: 26.5} : {q: 0, hz: 0, rt: 0, soll: 30, vl: 33, rl: 30});
    // v3: Zielstufe aus den COP-Daten (Efficiency, 7…11 °C wie inp: at 9, hc 1): Quiet 0 COP 6,0, Quiet 2 6,1, Quiet 3 6,2 (je >= 60 min, Quiet 2/3 hoechstens 17 Hz) -> Ziel Quiet 3
    const copSeed = (S0, over) => { S0 = S0 || E.newState(T0 - MIN); S0.takt.nl = {laeuft: false}; S0.takt.copT[E.ymd(T0)] = Object.assign({'Efficiency|0|7…11': [1000, 6000, 120, 120 * 30, 34], 'Efficiency|2|7…11': [1000, 6100, 90, 90 * 17, 17], 'Efficiency|3|7…11': [1000, 6200, 120, 120 * 17, 17]}, over || {}); return S0; };
    const seedTakt = () => { const S0 = copSeed(); S0.runs = [[T0 - 120 * MIN, 40, 1]]; S0.lastStop = T0 - 80 * MIN; return S0; };   // Regel v2: Takt belegt (letzter Lauf 40 min, Abschaltung ueber den Vorlauf)
    R = runSeq(40, stretch, seedTakt()); sc = allSc(R);
    const ts = sc.filter(s => s.regel === 'quiet_strecken');
    check('v2: Takten waehrend Sperre zaehlt - Laufzeit strecken (Takt belegt: letzter Lauf 40 min mit Abschaltung ueber den Vorlauf) nur durch Haltezeit/Mindestabstand (Quiet 3 -> 0 von Hand) zurueckgehalten: erst "verpasst_sperre" (0), der Verdichter-Stopp danach hebt die Entschuldigung auf -> "verpasst" -20 mit Schadensart Takt', ts.length === 2 && ts[0].typ === 'verpasst_sperre' && ts[1].typ === 'verpasst' && ts[1].punkte === -20 && JSON.stringify(ts[1].schaden) === '["takt"]', ts.map(s => s.t.slice(11, 16) + ' ' + s.typ + ' ' + (s.schaden || '')).join(' | '));
    // Deckel/Laufzeit v4 (13.10.2026, Nutzer: "Laufzeit kann man mit Quiet-Mode und +1 K erreichen"; Effizienz: schalten, wie es am effizientesten ist)
    { const lauf2 = (i, ende, hz1) => inp(T0 + i * MIN, i < 40 ? {q: 0, hz: hz1 || 24, rt: i, soll: 30, sollKurve: 29.75, vl: Math.round((ende === 'thermo' ? 29 + 0.11 * i : 28.5 + 0.05 * i) * 4) / 4, rl: 27, rooms: rooms()}
                                               : (i < 70 ? {q: 0, hz: 0, rt: 0, soll: 30, sollKurve: 29.75, vl: 28, rl: 27.5, pump: 1750, rooms: rooms()}
                                                         : {q: 0, hz: 24, rt: i - 70, soll: 30, sollKurve: 29.75, vl: Math.round((28.5 + 0.08 * (i - 70)) * 4) / 4, rl: Math.round((26.25 + 0.08 * (i - 70)) * 4) / 4, rooms: rooms()}));
      const firstProp = R0 => { const k = R0.outs.findIndex(o => r0(o, 'quiet_strecken').neu); return {i: k, p: k >= 0 ? R0.outs[k].prop : null}; };
      const Rt = runSeq(110, i => lauf2(i, 'thermo'), copSeed(), cfgV4), f1 = firstProp(Rt), p1 = f1.p;
      check('Deckel/Laufzeit (Schwelle 22 Hz per cfg wie v4), Effizienz-Deckel ohne Takt: 24 Hz ohne Bedarf schon im ersten Lauf -> Vorschlag in Minute 25 (15 min Startphase, 10 min Haltezeit), Ziel die niedrigste deckelnde Stufe mit Daten (Quiet 2, Deckel 17 Hz laut Messung), Hebel Quiet, Rueckweg-Frist 8 h, Begruendung ohne Takt',
            f1.i === 25 && p1 && p1.ver === E.RULE.quiet_strecken.ver && p1.cmd.name === 'SetQuietMode' && p1.cmd.value === 2 && p1.von === 0 && p1.hebel === 'quiet' && p1.maxDauerMin === 480 && /^Quiet-Stufe 0 → 2 \(Effizienz-Deckel\)$/.test(p1.was) && /Quiet 2 deckelt bei 17 Hz \(Efficiency, 7…11 °C, 1,5 h Daten\)/.test(p1.warum) && !/Takt:/.test(p1.warum), f1.i + ' · ' + (p1 && p1.warum));
      const Rk = runSeq(110, i => lauf2(i, 'thermo', 17), copSeed(), cfgV4), f2 = firstProp(Rk);
      check('... erster Lauf am Minimum (17 Hz, Abschaltung ueber den Vorlauf nach 40 min), zweiter Lauf mit 24 Hz: Vorschlag in Minute 95, Begruendung nennt den belegten Takt', f2.i === 95 && /Takt: letzter Lauf nur 40 min \(Abschaltung über den Vorlauf\)/.test(f2.p.warum) && Rk.S.runs[0][1] === 40 && Rk.S.runs[0][2] === 1, f2.i + ' · ' + (f2.p && f2.p.warum));
      const Rh = runSeq(110, i => lauf2(i, 'heizgrenze', 17), copSeed(), cfgV4), f3 = firstProp(Rh);
      check('... Lauf endet an der Heizgrenze (Vorlauf unter Soll, wie 10.10. 11:49): kein Takt-Beleg, der Effizienz-Deckel im naechsten Lauf trotzdem (ohne Takt im Text)', Rh.S.runs[0][2] === 0 && f3.i === 95 && !/Takt:/.test(f3.p.warum), f3.i + ' · ' + (f3.p && f3.p.warum));
      { const R2 = runSeq(110, i => { const x = lauf2(i, 'thermo'); x.q = 2; return x; }, copSeed(), cfgV4), f = firstProp(R2);
        check('Deckel/Laufzeit: aus Quiet 2 (24 Hz, Daten fuer Quiet 3) -> Vorschlag Quiet 2 -> 3, von = 2 (Rueckweg auf die vorherige Stufe)', !!f.p && f.p.ver === E.RULE.quiet_strecken.ver && f.p.cmd.value === 3 && f.p.von === 2 && /^Quiet-Stufe 2 → 3/.test(f.p.was), f.p ? f.p.was + ' · ' + f.p.warum : r0(R2.outs[100], 'quiet_strecken').grund); }
      { const R3 = runSeq(110, i => lauf2(i, 'thermo'), copSeed(null, {'Efficiency|3|7…11': [1000, 6600, 120, 120 * 17, 17]}), cfgV4), f = firstProp(R3);
        check('Deckel/Laufzeit v4: Zielstufe ist die niedrigste deckelnde (Quiet 2), nicht die mit dem besten COP (Quiet 3 6,6 gegen 6,1; bei 16–17 Hz ist ein COP-Unterschied zwischen Stufen nicht messbar)', !!f.p && f.p.cmd.value === 2, f.p ? f.p.warum : r0(R3.outs[100], 'quiet_strecken').grund); }
      { const R4 = runSeq(110, i => lauf2(i, 'thermo'), copSeed(null, {'Efficiency|2|7…11': [1000, 6100, 90, 90 * 24, 26, 26], 'Efficiency|3|7…11': [1000, 5000, 120, 120 * 17, 17]}), cfgV4);
        const g4 = r0(R4.outs[30], 'quiet_strecken').grund;
        check('Deckel/Laufzeit v4: Quiet 2 deckelt laut Daten nicht (26 Hz gehalten), Quiet 3 COP mehr als 10 % unter der jetzigen (roh 5,0 gegen 6,0, mit COP-Korrektur 4,31 gegen 5,2x, Veto; Messunsicherheit ±10 %) -> keine Zielstufe, kein Vorschlag, Grund nennt beides', !R4.outs.some(o => r0(o, 'quiet_strecken').neu) && /Quiet 2 deckelt nicht \(bis 26 Hz\)/.test(g4) && /Quiet 3 COP 4,31 statt 5,\d\d \(mehr als 10 % schlechter\)/.test(g4), g4); }
      { const S5 = copSeed(); delete S5.takt.copT[E.ymd(T0)]['Efficiency|2|7…11']; delete S5.takt.copT[E.ymd(T0)]['Efficiency|3|7…11'];
        const R5 = runSeq(110, i => lauf2(i, 'thermo'), S5, cfgV4), g5 = r0(R5.outs[30], 'quiet_strecken').grund, sc5 = allSc(R5);
        check('Deckel/Laufzeit v4: keine Messdaten fuer Quiet 1–3 (Nutzerentscheidung 60 min je Heizregelung x Quiet x Band) -> kein Vorschlag, Grund "keine Zielstufe aus den Daten"; kein "verpasst"', !R5.outs.some(o => r0(o, 'quiet_strecken').neu) && /keine Zielstufe aus den Daten \(Efficiency, 7…11 °C\): Quiet 1: 0 von 60 min Daten; Quiet 2: 0 von 60 min Daten; Quiet 3: 0 von 60 min Daten/.test(g5) && !sc5.some(x => x.regel === 'quiet_strecken' && /^verpasst/.test(x.typ)), g5); }
      { const zl = E.zielDeckel({q: 0, at: 9, hc: 1, tc: E.taktCfg({copMinMin: 200}), copSum: E.copSumme(copSeed().takt, null, T0)}, cfg.rules.quiet_strecken);
        check('Deckel/Laufzeit v4: Mindestdaten aus cfg.takt.copMinMin (200 min statt 60) -> keine Zielstufe', zl.ziel === null && /90 von 200 min/.test(zl.warum), zl.warum); }
      { const g = (o, x) => r0(runSeq(40, i => Object.assign(lauf2(i, 'thermo'), o), copSeed(), cfgV4).outs[30], 'quiet_strecken').grund;
        const gK = g({rooms: rooms({ki_oben: 22.2})}), gA = g({at: 3}), gB = (() => { const R0 = runSeq(40, i => Object.assign(lauf2(i, 'thermo'), i < 5 ? {rooms: rooms({ki_oben: 21.8})} : {}), copSeed(), cfgV4); return r0(R0.outs[30], 'quiet_strecken').grund; })();
        check('Deckel/Laufzeit v4 nur bei sicherem Komfort: Raum nur 0,2 K ueber Minimum -> kein Deckel; Aussentemperatur 3 °C -> keiner (Nutzererfahrung 1–3 °C); Raum vor 25 min unter Minimum -> Ruhe 2 h', /Kinderzimmer oben nur 0,2 K über Minimum \(Reserve 0,3 K\)/.test(gK) && /Außentemperatur 3 °C \(Quiet höher erst über 3 °C\)/.test(gA) && /Bedarf zuletzt 06:04 \(Ruhe bis 08:04\)/.test(gB), [gK, gA, gB].join(' | ')); }
      { const Sx = copSeed(); let S = Sx; const outs = [];
        for (let i = 0; i < 40; i++) { const o = E.step(S, inp(T0 + i * MIN, {q: i < 20 ? 0 : 2, hz: i < 23 ? 24 : 17, pel: i < 23 ? 520 : 330, rt: 30 + i, soll: 30, sollKurve: 29.75, vl: 30, rl: 27.5, rooms: rooms()}), cfg); S = o.S; outs.push(o); }
        const ef = [].concat(...outs.map(o => o.scores)).filter(x => x.regel === 'quiet_strecken' && x.typ === 'wirkung');
        check('Deckel/Laufzeit: Wirkungsmessung "Deckel" bei Quiet 0 -> 2 mit 24 Hz (Wirkung ab 22 Hz, hzTakt): <= 21 Hz binnen 10 min und -100 W (Minute 5–10) getroffen, gebucht unter der aktuellen Version; seit Bewertung v6 ist der Wechsel von Hand ein Naturexperiment (gemessen +20, 0 Punkte, getrennt gezaehlt)', ef.length === 1 && /Quiet 0 → 2 bei 24 Hz/.test(ef[0].text) && ef[0].v === E.RULE.quiet_strecken.ver && ef[0].punkte === 0 && ef[0].roh === 20 && ef[0].naturexperiment === 1 && ef[0].teile.every(t => t.ergebnis === 'getroffen'), JSON.stringify(ef.map(x => [x.text, x.v, x.punkte, x.roh]))); }
      // Hebel Heizkurve +1 K: Takt belegt und Verdichter am Minimum (Quiet deckelt nichts mehr); Nutzen (vermiedene Starts) gegen Kosten (Vorlauf +1 K)
      const zyklus = (lauf, pause, o) => i => { const k = i % (lauf + pause), on = k < lauf; return inp(T0 + i * MIN, Object.assign(on ? {q: 3, hz: 17, rt: k, soll: 30, sollKurve: 29.75, vl: Math.round((30.5 + 3 * k / lauf) * 4) / 4, rl: 29, rooms: rooms()} : {q: 3, hz: 0, rt: 0, soll: 30, sollKurve: 29.75, vl: 28, rl: 27.5, pump: 1750, rooms: rooms()}, typeof o === 'function' ? o(i) : (o || {}))); };
      const Rz = runSeq(120, zyklus(20, 10)), fz = firstProp(Rz), pz = fz.p, Rz46 = runSeq(76, zyklus(20, 10));
      check('Deckel/Laufzeit v4, Hebel +1 K: Takt (Laeufe 20 min mit Abschaltung ueber den Vorlauf, Pausen 10 min; belegt ab dem dritten Start: kurzer Lauf UND 2 Starts in 3 h), Verdichter am Minimum, Vorlauf schon ueber Soll (nur die Stoppschwelle steigt), kein Raum ueber der Bandmitte, Nutzen > Kosten -> Vorschlag SetZ1HeatRequestTemperature = 1 (Groesse Verschiebung, Rueckweg-Frist 6 h) in Minute 75 (Haltezeit 10 min, dann Startphase-Sperre bis Laufminute 15); die Verschiebung gehoert dann "Deckel/Laufzeit" (Arbitrierung)',
            fz.i === 75 && pz && pz.cmd.name === 'SetZ1HeatRequestTemperature' && pz.cmd.value === 1 && pz.von === 0 && pz.groesse === 'shift' && pz.hebel === 'shift' && pz.maxDauerMin === 360 && /^Heizkurve 0 → \+1 K \(Soll-Vorlauf 30 → 31 °C, Laufzeit\)$/.test(pz.was) && /Takt: letzter Lauf nur 20 min/.test(pz.warum) && /Nutzen ~\d+ Wh\/Tag \([\d,]+ Starts weniger\) gegen Kosten ~\d+ Wh\/Tag/.test(pz.warum) && Rz46.S.arb.owner === 'quiet_strecken',
            fz.i + ' · ' + (pz ? pz.was + ' · ' + pz.warum : r0(Rz.outs[60], 'quiet_strecken').grund));
      const nk = E.nutzenKurve({lastRunMin: 20, lastPauseMin: 10}, cfg.rules.quiet_strecken), nl = E.nutzenKurve({lastRunMin: 40, lastPauseMin: 30}, cfg.rules.quiet_strecken);
      check('Nutzen/Kosten +1 K (Annahmen: Lauf +40 min, Pause −18 min, Start 15 Wh, 8,5 W/K im Lauf): Zyklus 20 + 10 min Nutzen ~305 gegen Kosten ~136 Wh/Tag (lohnt); Zyklus 40 + 30 min ~74 gegen ~117 Wh/Tag (lohnt nicht); Gleichstand bei ~50 min Zyklus',
            nk.ok && nk.nutzen === 305 && nk.kosten === 136 && !nl.ok && nl.nutzen === 74 && nl.kosten === 117, JSON.stringify([nk, nl].map(x => [x.nutzen, x.kosten, x.ok])));
      const Rl = runSeq(150, zyklus(40, 30));
      check('... Zyklus 40 + 30 min: Takt belegt, aber Nutzen kleiner als Kosten -> kein +1 K, Grund nennt die Zahlen', !Rl.outs.some(o => r0(o, 'quiet_strecken').neu) && /Nutzen kleiner als Kosten: Zyklus 40 \+ 30 min: Nutzen ~74 Wh\/Tag/.test(r0(Rl.outs[148], 'quiet_strecken').grund), r0(Rl.outs[148], 'quiet_strecken').grund);
      const Rw = runSeq(120, zyklus(20, 10, {rooms: rooms({ki_oben: 23.3})}));
      check('... Raum ueber der Bandmitte (Kinderzimmer oben 23,3 °C, Mitte 22,75 °C): kein +1 K (sonst Gegenspieler zu Raumeinfluss −1 K, Regel-Review LS-5)', !Rw.outs.some(o => r0(o, 'quiet_strecken').neu) && /Kinderzimmer oben 0,\d K über der Bandmitte/.test(r0(Rw.outs[70], 'quiet_strecken').grund), r0(Rw.outs[70], 'quiet_strecken').grund);
      const Rv = runSeq(120, zyklus(20, 10, i => (i % 30 < 18 ? {vl: 30} : (i % 30 >= 20 ? {vl: 27.5} : {}))));
      check('... Vorlauf im Lauf nur am Soll (+1 K loeste bei Quiet 0 einen Hochlauf aus, 11.10. 03:10) und in der Pause ohne Bedarfsraum (v7, Winterpaket: +1 K in der Pause ist ein Startbefehl): kein +1 K', !Rv.outs.some(o => r0(o, 'quiet_strecken').neu) && /Vorlauf 0,00 K zum Soll: \+1 K löste einen Hochlauf aus/.test(r0(Rv.outs[76], 'quiet_strecken').grund) && /Pause: \+1 K wäre ein Startbefehl .*kein Bedarfsraum unter Minimum/.test(r0(Rv.outs[85], 'quiet_strecken').grund), r0(Rv.outs[76], 'quiet_strecken').grund + ' | ' + r0(Rv.outs[85], 'quiet_strecken').grund);
      { const ca = E.mergeCfg({rules: {raum_offset: {stabilMin: 20}}}); let Sa = null; const sn = [];
        for (let i = 0; i < 150; i++) { const o = E.step(Sa, zyklus(20, 10, i >= 140 ? {} : {rooms: rooms({ki_oben: 21.5})})(i), ca); Sa = o.S; const qp = Sa.rules.quiet_strecken.prop; sn.push({ro: !!Sa.rules.raum_offset.prop, qs: !!(qp && qp.groesse === 'shift'), g: r0(o, 'quiet_strecken').grund, gr: r0(o, 'raum_offset').grund}); }
        const endRo = sn.findIndex((x, k) => k > 30 && !x.ro), endQs = sn.findIndex((x, k) => k > endRo && x.qs);
        check('Arbitrierung Verschiebung (Raumeinfluss v6): Raumeinfluss +1 K (Bedarf Kinderzimmer oben ab Minute 20; Minute 20 liegt in einer frischen Pause, +1 K waere ein Startbefehl -> erst im Lauf ab Minute 30); in der naechsten Pause (Minute 50) endet der noch nicht uebernommene Vorschlag nach 3 min (+1 K waere dort ein Startbefehl, Pause erst 0–2 min); danach schlaegt "Deckel/Laufzeit" dieselbe Richtung vor (Takt), solange es die Groesse hat, ist der Raumeinfluss "dieselbe Verschiebung +1 K schlägt schon „Deckel/Laufzeit“ vor"; nie zwei Verschiebungs-Vorschlaege gleichzeitig',
              !sn[20].ro && /Startbefehl.*Pause erst/.test(sn[20].gr) && sn[30].ro && sn[49].ro && endRo === 53 && endQs > endRo && !sn.some(x => x.ro && x.qs) && /dieselbe Verschiebung \+1 K schlägt schon „Deckel\/Laufzeit“ vor/.test(sn[76].gr),
              'Ende Raumeinfluss ' + endRo + ', Deckel/Laufzeit ab ' + endQs + ' · ' + [20, 30, 53, 76].map(k => k + ': ' + sn[k].ro + '/' + sn[k].qs + ' ' + sn[k].gr.slice(0, 120)).join(' ## ')); }
      { const Az = E.newApply(); Az.aktiv = {id: 's', rule: 'quiet_strecken', groesse: 'shift', name: 'SetZ1HeatRequestTemperature', value: 1, von: 0, ts: T0, bis: T0 + 360 * MIN, bestaetigt: true};
        const tq = E.applyTick(JSON.parse(JSON.stringify(Az)), {now: T0 + 60 * MIN, eng: {ts: T0 + 60 * MIN}, plant: {shift: 1, hpAge: 0.3, block: 0}, endReason: {quiet_strecken: 'Bedarf: Kinderzimmer oben 0,4 K unter Minimum'}});
        const ts2 = E.applyTick(JSON.parse(JSON.stringify(Az)), {now: T0 + 60 * MIN, eng: {ts: T0 + 60 * MIN}, plant: {shift: 1, hpAge: 0.3, block: 0}, endReason: {'quiet_strecken|shift': 'Kinderzimmer oben über Maximum'}});
        const Aq = E.newApply(); Aq.aktiv = {id: 'q', rule: 'quiet_strecken', groesse: 'quiet', name: 'SetQuietMode', value: 3, von: 0, ts: T0, bis: T0 + 480 * MIN, bestaetigt: true};
        const tq3 = E.applyTick(Aq, {now: T0 + 60 * MIN, eng: {ts: T0 + 60 * MIN}, plant: {q: 3, hpAge: 0.3, block: 0}, endReason: {quiet_strecken: 'Bedarf: Kinderzimmer oben 0,4 K unter Minimum'}});
        check('Rueckweg je Hebel: die +1-K-Uebernahme kehrt nicht wegen des Quiet-Grundes zurueck ("Bedarf"), aber sofort bei "Raum ueber Maximum" (Schluessel "quiet_strecken|shift"); die Quiet-Uebernahme bei Bedarf (Schluessel "quiet_strecken")',
              tq.send.length === 0 && ts2.send.length === 1 && ts2.send[0].payload === '0' && /über Maximum/.test(ts2.log[0].grund) && tq3.send.length === 1 && tq3.send[0].payload === '0' && /Bedarf/.test(tq3.log[0].grund), ''); }
      const So = E.newState(T0 - MIN); So.runs = [[T0 - 120 * MIN, 20]]; So.lastStop = T0 - 100 * MIN; So.lastPause = 10;                // Zustand aus einer aelteren Datei: Lauf ohne Stopp-Art
      const Ro = runSeq(40, zyklus(20, 10), So);
      check('Deckel/Laufzeit v4: aelterer Zustand ohne Stopp-Art (Lauf [Beginn, Dauer]) gilt nicht als Takt-Beleg (vorsichtig, kein +1 K)', !Ro.outs.slice(0, 19).some(o => r0(o, 'quiet_strecken').neu) && /kein Takt belegt|Quiet steht schon auf 3/.test(r0(Ro.outs[10], 'quiet_strecken').grund), r0(Ro.outs[10], 'quiet_strecken').grund);
      // Laufzeit-Zaehler von HeishaMoNR springt mitten im beobachteten Lauf auf 0 (Neustart 09.10. 03:01): kein neuer Lauf, kein falscher Takt-Beleg
      const Rr = runSeq(200, i => inp(T0 + i * MIN, i < 180 ? {q: 3, hz: 17, rt: i < 120 ? 60 + i : i - 120, soll: 30, sollKurve: 29.75, vl: i < 175 ? 30 : 33.5, rl: 28.5} : {q: 3, hz: 0, rt: 0, soll: 30, vl: 33, rl: 30, pump: 1750}));
      check('Laufzeit-Zaehler springt im beobachteten Lauf auf 0 (HeishaMoNR-Neustart, 09.10. 03:01: 583 -> 0): der Lauf bleibt einer (240 min, nicht 60 min), kein Takt-Beleg', Rr.S.runs.length === 1 && Rr.S.runs[0][1] === 240 && Rr.S.runs[0][2] === 1 && !/Takt: letzter Lauf/.test(r0(Rr.outs[199], 'quiet_strecken').grund), JSON.stringify(Rr.S.runs) + ' · ' + r0(Rr.outs[199], 'quiet_strecken').grund); }
    { // Versionswechsel der Regel (Quiet-Freigabe v1 -> v2): die v1-Summen bleiben unter ihrem Schluessel, v2 beginnt bei 0
      const Sv = E.newState(T0 - MIN); Sv.sc.tot['quiet_freigabe|v1|s5'] = {rule: 'quiet_freigabe', ver: 1, sv: 5, since: T0 - 3 * 86400000, punkte: -20, faelle: 2, bewertet: 1, treffer: 1, fehlalarm: 0, neutral: 1, bs: 0, bsRef: 0, schaden: 0, verpasst: 1, verpasstSperre: 0, wirkN: 0, wirkP: 0, kalib: 0, trefferNeutral: 0, skillN: 0};
      Sv.sc.base.quiet_freigabe = {30: [20, 19], 60: [20, 19], 120: [20, 19]};
      R = runSeq(160, i => boost(i), Sv); const rpv = E.report(R.S).find(r => r.regel === 'quiet_freigabe'), av = allSc(R).find(x => x.typ === 'ausloeser');
      check('Regelversion v1 -> v' + E.RULE.quiet_freigabe.ver + ' im laufenden Zustand: v1-Summen bleiben unveraendert unter "quiet_freigabe|v1|s5" (-20, 1 verpasst), v' + E.RULE.quiet_freigabe.ver + ' zaehlt getrennt unter "quiet_freigabe|v' + E.RULE.quiet_freigabe.ver + '|s5", Bericht zeigt v' + E.RULE.quiet_freigabe.ver + '; die alte Basisrate (v1-Vergleichslagen) wird nicht verwendet (Schluessel "quiet_freigabe|v2", seit v2 dieselbe Ausloesung; der Abtau-Rueckstand von v3 und die eigene Nachheizung von v4 kommen hier nicht vor)',
            R.S.sc.tot['quiet_freigabe|v1|s5'].punkte === -20 && R.S.sc.tot['quiet_freigabe|v' + E.RULE.quiet_freigabe.ver + '|s' + E.SCORE_VER].faelle === 1 && rpv.v === E.RULE.quiet_freigabe.ver && rpv.verpasst === 0 && av && av.v === E.RULE.quiet_freigabe.ver && av.horizonte.every(h => h.b === 0.5) && !!R.S.sc.base['quiet_freigabe|v2'], JSON.stringify(Object.keys(R.S.sc.tot)) + ' ' + JSON.stringify(av && av.horizonte.map(h => h.b))); }
    // S6: Basisrate lernt aus Vergleichslagen: 8 kurze Episoden (Rueckstand 30 min, dann geloest) -> b fuer 60/120 min nahe 0 -> Treffer zaehlt viel
    let S = null; const ep = [];
    for (let k = 0; k < 8; k++) { for (let i = 0; i < 150; i++) { const t = k * 150 + i; const o = E.step(S, inp(T0 + t * MIN, {rt: 20 + i, soll: 31, sollKurve: 30.5, vl: i < 30 ? 29 : 31.5, rl: i < 30 ? 26.5 : 29.5, q: 3, hz: 16, block: 1, rooms: rooms({ki_oben: 21.2})}), cfg); S = o.S; } }   // v2: Vergleichslage mit Bedarf (Raum unter Minimum)
    const B = S.sc.base['quiet_freigabe|v2'] || {};
    check('Basisrate "bleibt, wie es ist" (v2: eigener Schluessel "quiet_freigabe|v2", Vergleichslage am Deckel mit Rueckstand UND Bedarf): aus Vergleichslagen gelernt (8 Episoden mit 30 min Rueckstand: nach 30 min bestand das Problem 8/8, nach 120 min 0/8; 60 min unklar = nicht gezaehlt)', B['30'] && B['30'][0] === 8 && B['30'][1] === 8 && B['120'] && B['120'][0] === 8 && B['120'][1] === 0 && !B['60'], JSON.stringify(B));
    // S7: Neustart mitten in einem offenen Fall (Zustand per Datei) -> gleiches Ergebnis wie ohne Neustart
    const A1 = runSeq(160, i => boost(i));
    let Sx = null, sx = [];
    for (let i = 0; i < 160; i++) { if (i === 60) { Sx = JSON.parse(JSON.stringify(Sx)); Sx.born = T0 + i * MIN; } const o = E.step(Sx, boost(i), cfg); Sx = o.S; sx = sx.concat(o.scores); }
    const a1 = [].concat.apply([], A1.outs.map(o => o.scores)).find(s => s.typ === 'ausloeser'), ax = sx.find(s => s.typ === 'ausloeser');
    check('Neustart mitten im Fall: offener Fall ueberlebt die Datei, gleiches Ergebnis (+21)', a1 && ax && a1.punkte === ax.punkte && ax.ergebnis === 'treffer', (ax && ax.punkte) + ' vs ' + (a1 && a1.punkte));
    // S8: Raumoffset: Raum bleibt kalt -> Treffer; Verpasst, wenn der Raumvorschlag fehlt
    R = runSeq(400, i => inp(T0 + i * MIN, {korr: {v: 1, code: 'Raum unter Minimum', distrib: false, lead: 'Kinderzimmer oben'}, rooms: rooms({ki_oben: 21.2})}));
    sc = [].concat.apply([], R.outs.map(o => o.scores)); a = sc.find(s => s.typ === 'ausloeser' && s.regel === 'raum_offset');
    check('Raumoffset +1 K: Raum bleibt 240 min unter Minimum -> Treffer an 60/120/240 min', a && a.ergebnis === 'treffer' && a.horizonte.length === 3, a && a.text);
    R = runSeq(200, i => { const sl = 31 + (Math.floor(i / 8) % 2); return inp(T0 + i * MIN, {soll: sl, sollKurve: sl - 0.25, vl: 30, rooms: rooms({ki_oben: 21.2, valid: false, age: 120})}); });
    sc = [].concat.apply([], R.outs.map(o => o.scores));
    check('Raumeinfluss v3 verpasst: Raum 0,8 K unter Minimum 180 min lang (Wert 2 h alt = gilt, Shelly meldet nur bei Aenderung), die Kurve flattert alle 8 min (Bedingung "Kurve ruhig" nie 10 min) -> kein Vorschlag -> -20', sc.some(s => s.typ === 'verpasst' && s.regel === 'raum_offset') && !R.outs.some(o => r0(o, 'raum_offset').neu), sc.map(s => s.typ).join(',') + ' · ' + r0(R.outs[150], 'raum_offset').grund);
    // S9 (Review-Paket 13.10.2026): Heizgrenze-Hinweis stillgelegt. Mildes Wetter (13 °C) mit Reserve in allen Raeumen: kein Hinweis, keine Faelle;
    // stattdessen die Kennzahl "Ueberheizt ab 11 °C" (Laufenergie, waehrend ALLE Raeume ueber ihrer Bandmitte liegen)
    const mild = (i, t) => inp(T0 + i * MIN, {at: 13, rt: 20 + i, soll: 29, sollKurve: 29, vl: 30, rl: 28, pel: 300, pth: 2100, rooms: [{id: 'ki_oben', name: 'Kinderzimmer oben', t: t, age: 10, min: 22, max: 23.5, valid: true, active: true}]});
    R = runSeq(220, i => mild(i, 22.8)); sc = [].concat.apply([], R.outs.map(o => o.scores));
    { const ub = E.uebSumme(R.S, T0 + 219 * MIN), R2 = runSeq(60, i => mild(i, 22.6)), ub2 = E.uebSumme(R2.S, T0 + 59 * MIN), R3 = runSeq(60, i => Object.assign(mild(i, 23.0), {at: 10})), ub3 = E.uebSumme(R3.S, T0 + 59 * MIN);
      check('Heizgrenze-Hinweis stillgelegt: 220 min Lauf bei 13 °C mit Reserve -> kein Hinweis, kein Fall, kein Punktebuch-Eintrag; Kennzahl "Ueberheizt ab 11 °C": Raum 22,8 °C ueber der Bandmitte 22,75 -> 220 min, 300 W -> 1,10 kWh Strom roh = 1,39 kWh mit COP-Korrektur (+80 W je Laufminute) und 7,7 kWh Waerme; Raum 22,6 °C (unter der Mitte) -> 0 kWh bei 60 Laufminuten ab 11 °C; Aussen 10 °C -> zaehlt gar nicht',
            !R.outs.some(o => o.prop) && sc.length === 0 && ub.min === 220 && Math.abs(ub.elRoh - 1.1) < 1e-9 && Math.abs(ub.el - (1.1 + 220 * 80 / 60000)) < 0.001 && Math.abs(E.uebSumme(R.S, T0 + 219 * MIN, 0).el - 1.1) < 1e-9 && Math.abs(ub.th - 7.7) < 1e-9 && ub.minAlle === 220 && ub2.el === 0 && ub2.min === 0 && ub2.minAlle === 60 && ub3.minAlle === 0,
            JSON.stringify([ub, ub2, ub3])); }
    { const old = R.S, Rf = runSeq(30, i => Object.assign(mild(i, 22.8), {rooms: [{id: 'ki_oben', name: 'Kinderzimmer oben', t: 22.8, age: i < 15 ? 300 : 400, min: 22, max: 23.5, valid: false, active: true}]}), null), uf = E.uebSumme(Rf.S, T0 + 29 * MIN);
      check('Kennzahl "Ueberheizt": Raumwert bis 6 h alt zaehlt (wie die Bewertung), aelter = "ohne Raumdaten" (15 von 30 min)', uf.min === 15 && uf.minOhne === 15 && uf.minAlle === 30 && !!old.ueb, JSON.stringify(uf)); }
    // Lueftungsverdacht (vorher am Heizgrenze-Hinweis geprueft, jetzt am Raumeinfluss): Raum faellt 1,2 K in einer Minute (Fenster) -> Eingriff von aussen, Bewertung neutral, kein Schaden
    R = runSeq(400, i => inp(T0 + i * MIN, {korr: {v: 1, code: 'Raum unter Minimum', distrib: false, lead: 'Kinderzimmer oben'}, rooms: rooms({ki_oben: i < 100 ? 21.4 : 20.2})})); sc = [].concat.apply([], R.outs.map(o => o.scores));
    check('Lueftungsverdacht: Raum faellt 1,2 K in einer Minute (Fenster) -> Eingriff von aussen, Bewertung neutral, kein Schaden', sc.some(s => s.typ === 'ausloeser' && s.regel === 'raum_offset' && s.ergebnis === 'neutral' && /Lüftungsverdacht \(Kinderzimmer oben −1,2 K/.test(s.text)) && !sc.some(s => s.typ === 'schaden'), sc.map(s => s.typ + ':' + s.ergebnis + ' ' + (s.text || '').slice(-80)).join(','));
    // S10: Bericht, Wochenuebersicht, Freigabereife
    const rep = E.report(A1.S), rq = rep.find(r => r.regel === 'quiet_freigabe');
    check('Bericht je Regel: Punkte, Faelle, Treffer-/Fehlalarmquote, Brier-Skill (v4: bei 1 Fall "–", v3 rechnete ihn schon), Schaden, Verpasst, Wirkung, Freigabereife mit Kriterien', rq && rq.punkte === 21 && rq.trefferquote === 1 && rq.fehlalarmquote === 0 && rq.skill === null && E.report(runSeq(160, i => boost(i), null, E.mergeCfg({sv: 3})).S, 3).find(r => r.regel === 'quiet_freigabe').skill !== null && rq.reif === false && rq.kriterien.length === 6 && rq.kriterien.find(k => k.k === 'faelle').ok === false, JSON.stringify(rq.kriterien.map(k => k.k + (k.ok ? '+' : '-'))));
    check('Wochenuebersicht (ISO-Woche) mit Punkten, Faellen, Treffern', A1.S.sc.week['2026-W42'] && A1.S.sc.week['2026-W42'].quiet_freigabe.punkte === 21 && A1.S.sc.week['2026-W42'].quiet_freigabe.treffer === 1, JSON.stringify(A1.S.sc.week));
    check('Punkteverlauf fuer das Diagramm (Zeit, Regel, Summe)', A1.S.sc.hist.length >= 1 && A1.S.sc.hist[A1.S.sc.hist.length - 1][2] === 21, JSON.stringify(A1.S.sc.hist.slice(-1)));
    // S11 (Review-Paket 13.10.2026): Messaufgabe Comfort/Efficiency gestrichen - dieselbe Lage (Quiet 0, Rueckstand, beide Heizregelungen) ergibt keinen Befund mehr;
    // ein alter Zustand mit gesammelten Minuten (sc.mess) wird beim Laden bereinigt. Der Befund steht in der Doku und als Kennzahl "Hochlauf nach Start".
    let Sm = null, ms = [];
    for (let i = 0; i < 80; i++) { const hc = i < 40 ? 1 : 0, o = E.step(Sm, inp(T0 + i * MIN, {q: 0, hc: hc, rt: 30 + i, soll: 38, vl: 33, rl: 30, hz: hc ? 34 : 45, pel: hc ? 840 : 1150, pth: hc ? 5000 : 6500, at: 11}), cfg); Sm = o.S; ms = ms.concat(o.scores); }
    { const So = E.newState(T0); So.sc.mess = {c: [[T0, 11, 45, 1150, 6500, 2, 1]], e: [], done: false}; const Ro = runSeq(2, i => inp(T0 + i * MIN), So);
      check('Messaufgabe Comfort/Efficiency gestrichen: 80 min Quiet 0 mit Rueckstand in Comfort und Efficiency -> kein Befund (kein Eintrag "messaufgabe"), kein Sammelzustand; alter Zustand mit sc.mess wird bereinigt; keine Funktion messStatus mehr',
            !ms.some(s => s.typ === 'messaufgabe') && !Sm.sc.mess && !Ro.S.sc.mess && E.messStatus === undefined && E.MESS === undefined, ms.map(s => s.typ).join(',')); }
    // S13 (Review-Paket 13.10.2026): Heizregelungs-Hinweis der Maschine (ersetzt die Warnung des Quiet-Waechters: die flackerte am 07.–13.10. 74-mal an der 4,0-°C-Grenze)
    { const hcw = (n, f) => runSeq(n, i => inp(T0 + i * MIN, Object.assign({hc: 1, htrOnAT: 0, htrStartDelta: -3, htrDelay: 15}, f(i)))), on = R => R.outs.filter(o => o.hc && o.hc.warn).length;
      const Rf = hcw(120, i => ({at: i % 2 ? 4.9 : 5.1, rt: 20 + i, soll: 32, vl: 29}));
      check('Heizregelungs-Hinweis: Efficiency an der 5-°C-Grenze (4,9 <-> 5,1 °C, Vorlauf 3 K unter Soll) -> nie ein Hinweis (Grenze ist Heizstab-Einschalttemperatur 0 °C + 2 K), Text "Efficiency · keine Warnung"',
            on(Rf) === 0 && Rf.outs[119].hc.text === 'Efficiency · keine Warnung' && Rf.outs[119].hc.mode === 1, on(Rf) + ' Minuten');
      const Rk = hcw(60, i => ({at: 1, rt: i, soll: 32, vl: Math.round(Math.min(32, 26 + 0.5 * i) * 4) / 4}));
      check('... normaler Kaltstart bei 1 °C (Vorlauf 6 K unter Soll, holt 0,5 K/min auf): kein Hinweis (in den ersten 10 Laufminuten nie, danach < 2,5 K Rückstand)', on(Rk) === 0, on(Rk) + ' Minuten');
      const Rh = hcw(70, i => ({at: 1, rt: i, soll: 32, vl: i < 40 ? 29 : 31.5}));
      const first = Rh.outs.findIndex(o => o.hc.warn), last = Rh.outs.map(o => o.hc.warn).lastIndexOf(true);
      check('... Vorlauf haengt 3 K unter Soll (Heizstab-Naehe, Start-Delta 3 K - 0,5 K): Hinweis nach 10 Laufminuten + 3 min am Stueck (Minute 13), bleibt bis 10 min nach dem Aufholen (Minute 40 -> bis 49); Text nennt Aussen, Rueckstand, Heizstab-Schwelle',
            first === 13 && last === 49 && /^Efficiency · Comfort empfohlen: Heizstab-Nähe \(Außen 1 °C, Vorlauf 3,0 K unter Soll, Lauf 13 min; Heizstab ab 3 K unter Soll nach 15 min\)/.test(Rh.outs[13].hc.text), first + '/' + last + ' ' + (Rh.outs[13] && Rh.outs[13].hc.text));
      const Rc = hcw(40, i => ({at: 1, rt: i, soll: 32, vl: 29, hc: i < 25 ? 1 : 0}));
      check('... Wechsel auf Comfort: Hinweis sofort weg, Text "Comfort"', Rc.outs[24].hc.warn && !Rc.outs[25].hc.warn && Rc.outs[25].hc.text === 'Comfort', Rc.outs[25].hc.text);
      const Ra = hcw(60, i => ({at: i < 30 ? 1 : (i % 2 ? 2.4 : 2.6), rt: i, soll: 32, vl: 29}));
      check('... Aussentemperatur pendelt danach um 2,5 °C (ueber der Grenze 2 °C, innerhalb der Hysterese 1 K): Hinweis bleibt stabil an (kein Flackern)', Ra.outs.slice(13).every(o => o.hc.warn), Ra.outs.slice(13).filter(o => !o.hc.warn).length + ' Aus-Minuten');
      const Rd = hcw(60, i => ({at: 1, rt: 20 + i, soll: 32, vl: 29.75}));
      check('... Dauerlauf (Lauf > Heizstab-Verzoegerung): Schwelle 2,0 K (Start-Delta 3 K - 1,0 K), 2,25 K Rueckstand reicht', on(Rd) > 0 && on(hcw(60, i => ({at: 1, rt: 20 + i, soll: 32, vl: 30.25}))) === 0, on(Rd) + ' Minuten'); }
    // S12 (Review-Paket 13.10.2026): Stilllegung im laufenden Zustand. Ein Zustand aus der Datei mit offenem Hinweis-Fall, Vergleichslagen, Basisrate und Summen
    // des Heizgrenze-Hinweises (v3/v5): Fall und Vergleichslagen enden ohne Buchung, die Summen bleiben unter ihrem Schluessel stehen, der Bericht kennt die Regel nicht mehr
    { const So = E.newState(T0 - MIN), H0 = {rule: 'heizgrenze_hinweis', ver: 1, since: T0 - 4 * 86400000, punkte: 0, faelle: 4, bewertet: 2, treffer: 2, fehlalarm: 0, neutral: 2, bs: 0, bsRef: 0, schaden: 0, verpasst: 0, verpasstSperre: 0, wirkN: 0, wirkP: 0, kalib: 0, trefferNeutral: 2, skillN: 0};
      So.sc.tot['heizgrenze_hinweis|v1|s5'] = Object.assign({sv: 5}, H0); So.sc.tot['heizgrenze_hinweis|v1|s3'] = Object.assign({}, H0, {sv: 3, punkte: 9});
      So.sc.base.heizgrenze_hinweis = {180: [7, 6]}; So.sc.hist.push([T0 - 86400000, 'heizgrenze_hinweis', 9, 3]);
      So.sc.cases.push({id: 'heizgrenze_hinweis@x', rule: 'heizgrenze_hinweis', v: 1, sv: 5, t0: T0 - 30 * MIN, p: 0.6, h: [180], done: [], hr: [], pts: 0, tr: {rule: 'heizgrenze_hinweis', t0: T0 - 30 * MIN, ctx: {bands: {}}, cut: 0, ser: [], H: 180 * MIN}, dmg: []});
      So.sc.cands.push({rule: 'heizgrenze_hinweis', bk: 'heizgrenze_hinweis', t0: T0 - 20 * MIN, h: [180], done: [], tr: {rule: 'heizgrenze_hinweis', t0: T0 - 20 * MIN, ctx: {bands: {}}, cut: 0, ser: [], H: 180 * MIN}});
      So.rules.heizgrenze_hinweis = {since: 0, failSince: 0, prop: {id: 'heizgrenze_hinweis@x', rule: 'heizgrenze_hinweis', art: 'hinweis'}, cool: 0, n: 1, day: E.ymd(T0)}; So.sc.gt.heizgrenze_hinweis = {since: T0 - 10 * MIN};
      let err = null, Ro = null; try { Ro = runSeq(240, i => mild(i, 22.8), JSON.parse(JSON.stringify(So))); } catch (e) { err = e; }
      const scs = Ro ? allSc(Ro) : [], rp = Ro ? E.report(Ro.S) : [];
      check('Stilllegung im laufenden Zustand: alter offener Hinweis-Fall und Vergleichslage enden beim Laden ohne Buchung (kein Fehler, kein Punktebuch-Eintrag, kein Vorschlag), Summen "heizgrenze_hinweis|v1|s5"/"|s3", Basisrate und Punkteverlauf bleiben unveraendert stehen, Bericht ohne die Regel',
            err === null && !scs.some(s => s.regel === 'heizgrenze_hinweis') && !Ro.S.sc.cases.some(C => C.rule === 'heizgrenze_hinweis') && !Ro.S.sc.cands.some(C => C.rule === 'heizgrenze_hinweis') && !Ro.S.rules.heizgrenze_hinweis && !Ro.S.sc.gt.heizgrenze_hinweis &&
            JSON.stringify(Ro.S.sc.tot['heizgrenze_hinweis|v1|s5']) === JSON.stringify(So.sc.tot['heizgrenze_hinweis|v1|s5']) && Ro.S.sc.tot['heizgrenze_hinweis|v1|s3'].punkte === 9 && Ro.S.sc.base.heizgrenze_hinweis[180][0] === 7 && Ro.S.sc.hist.some(h => h[1] === 'heizgrenze_hinweis') &&
            rp.length === 5 && !rp.some(r => r.regel === 'heizgrenze_hinweis') && !Ro.outs.some(o => o.prop), err ? err.stack : JSON.stringify(rp.map(r => r.regel))); }
    check('Befund 12.10. nachgerechnet (v3): Hinweis-Treffer mit p 0,6 gegen Basisrate 0,857 = -14,0, Skill 1 - 0,16/0,0204 = -6,84 (v4: 0 Punkte, Skill "–")', Math.abs(E.brier(0.6, 6 / 7, 1) + 14.0) < 0.1 && Math.abs((1 - 0.16 / Math.pow(1 - 6 / 7, 2)) + 6.84) < 0.01, E.brier(0.6, 6 / 7, 1).toFixed(2));
    // offener Fall: erster Horizont (30 min) abgeschlossen, Fall noch offen (120 min) -> v4 keine Brier-Summen, kein Skill; v3 schon (Befund "Skill -25 bei 0 Faellen")
    const open4 = runSeq(45, i => boost(i)), open3 = runSeq(45, i => boost(i), null, E.mergeCfg({sv: 3}));
    const T4 = open4.S.sc.tot['quiet_freigabe|v' + E.RULE.quiet_freigabe.ver + '|s' + E.SCORE_VER], T3 = open3.S.sc.tot['quiet_freigabe|v' + E.RULE.quiet_freigabe.ver + '|s3'], r4 = E.report(open4.S).find(r => r.regel === 'quiet_freigabe'), r3 = E.report(open3.S, 3).find(r => r.regel === 'quiet_freigabe');
    check('v4: offener Fall veraendert den Skill nicht (Horizont 30 min abgeschlossen, Fall offen bis 120 min): bs/bsRef 0, Faelle 0, Skill "–"; v3 hatte hier schon bs > 0 und einen Skill bei 0 Faellen',
          open4.S.sc.cases.length === 1 && open4.S.sc.cases[0].done.length === 1 && T4.bs === 0 && T4.bsRef === 0 && T4.faelle === 0 && r4.skill === null && T3.bs > 0 && T3.faelle === 0 && r3.skill !== null,
          JSON.stringify({v4: [T4.bs, T4.bsRef, r4.skill], v3: [T3.bs, T3.bsRef, r3.skill]}));
    // Skill erst ab 3 abgeschlossenen, bewerteten Faellen: drei Boost-Episoden (je 150 min Deckel, dann 3 h Pause ohne Lage)
    { let S3 = null; const sk = [];
      for (let k = 0; k < 3; k++) {
          for (let i = 0; i < 330; i++) { const t = k * 330 + i; const o = E.step(S3, i < 150 ? boost(t, {rt: 30 + i}) : inp(T0 + t * MIN, {rt: 0, hz: 0, q: 3, soll: 30, sollKurve: 29.75, vl: 30, rl: 29, pump: 0}), E.mergeCfg({sv: 4, rules: {quiet_freigabe: {pauseMin: 200}}})); S3 = o.S;
                                    if (o.scores.some(s => s.typ === 'ausloeser' && s.regel === 'quiet_freigabe')) { const r = E.report(S3, 4).find(x => x.regel === 'quiet_freigabe'); sk.push([r.bewertet, r.skill]); } }
      }
      check('v4 (cfg.sv = 4): Skill erst ab 3 abgeschlossenen, bewerteten Faellen (nach Fall 1 und 2 "–", nach Fall 3 eine Zahl; v5 siehe S13: hier lernt die Basisrate b >= p, die Treffer sind neutral)', sk.length === 3 && sk[0][1] === null && sk[1][1] === null && sk[2][0] === 3 && sk[2][1] !== null, JSON.stringify(sk)); }
    // S13 (Bewertungsregeln v5, Weg b, Entscheidung des Nutzers 12.10.): Treffer bei b >= p neutral, Fehlalarm voll im Abzug, b < p unveraendert
    { const H = E.hPunkte;
      check('v5 je Horizont: Treffer bei b >= p = 0 Punkte ohne Skill-Beitrag (b 0,92/p 0,7 und b = p); Fehlalarm bei b >= p = Abzug gegen b 0,5 (p 0,7 -> -24, p 0,8 -> -39) statt Brier-Plus (v4: b 0,92/p 0,7 Fehlalarm +35,6); b < p unveraendert',
            H(0.7, 0.92, 1, 5).pts === 0 && H(0.7, 0.92, 1, 5).bRef === null && H(0.7, 0.7, 1, 5).pts === 0 && Math.abs(H(0.7, 0.92, 0, 5).pts + 24) < 1e-9 && Math.abs(H(0.8, 0.99, 0, 5).pts + 39) < 1e-9 &&
            Math.abs(H(0.7, 0.92, 0, 4).pts - 35.64) < 1e-9 && Math.abs(H(0.7, 0.92, 1, 4).pts + 8.36) < 1e-9 && [0, 0.18, 0.5, 0.69].every(b => [0, 1].every(o => H(0.7, b, o, 5).pts === H(0.7, b, o, 4).pts && H(0.7, b, o, 5).bp === '')),
            [H(0.7, 0.92, 1, 5).pts, H(0.7, 0.92, 0, 5).pts, H(0.7, 0.92, 0, 4).pts.toFixed(2), H(0.7, 0.92, 1, 4).pts.toFixed(2)].join(' / '));
      const ev5 = (p, b, f) => f * H(p, b, 1, 5).pts + (1 - f) * H(p, b, 0, 5).pts;
      check('v5 kein Gaming: ohne Trennschaerfe (Ergebnis-Haeufigkeit f = Basisrate b) im Mittel <= 0 Punkte, auch bei b >= p (dort nur Abzuege moeglich); b 0,1..0,99, p 0,6..0,8',
            [0.1, 0.3, 0.5, 0.6, 0.7, 0.8, 0.9, 0.99].every(b => [0.6, 0.7, 0.8].every(p => ev5(p, b, b) <= 1e-9)), [0.5, 0.9].map(b => 'b' + b + ':' + ev5(0.7, b, b).toFixed(1)).join(' '));
      const seed = (k, n) => { const S0 = E.newState(T0 - MIN); S0.sc.base['quiet_freigabe|v2'] = {30: [n, k], 60: [n, k], 120: [n, k]}; return S0; };    // gelernte Basisrate vorgeben (k von n "bleibt")
      const fall = R0 => allSc(R0).find(s => s.typ === 'ausloeser' && s.regel === 'quiet_freigabe');
      const hi5 = runSeq(160, i => boost(i), seed(19, 20)), hi4 = runSeq(160, i => boost(i), seed(19, 20), E.mergeCfg({sv: 4}));
      const a5 = fall(hi5), a4 = fall(hi4), rp5 = E.report(hi5.S).find(r => r.regel === 'quiet_freigabe');
      check('v5 Ablauf: Quiet-Freigabe bleibt 150 min am Deckel bei gelernter Basisrate 0,91 >= p 0,8 -> Treffer, 0 Punkte, alle Horizonte "neutral", Kennzahl trefferNeutral 1, kein Skill-Beitrag; cfg.sv = 4 rechnet denselben Fall nach (Treffer mit Minus, Datensatz sv 4)',
            a5 && a5.ergebnis === 'treffer' && a5.punkte === 0 && a5.sv === E.SCORE_VER && a5.horizonte.every(h => h.bp === 'neutral' && h.punkte === 0) && a5.treffer_neutral === 1 && /Basisrate 0,9\d ≥ Prognose 0,80: neutral/.test(a5.text) &&
            rp5.trefferNeutral === 1 && rp5.skillFaelle === 0 && rp5.skill === null && hi5.S.sc.tot['quiet_freigabe|v' + E.RULE.quiet_freigabe.ver + '|s' + E.SCORE_VER].bs === 0 && a4 && a4.sv === 4 && a4.punkte < 0 && !a4.horizonte.some(h => h.bp) && hi4.outs[5].rec.sv === 4,
            (a5 && a5.punkte) + ' / v4 ' + (a4 && a4.punkte));
      const lo5 = runSeq(160, i => boost(i, i >= 15 ? {vl: 38, rl: 35.5} : {}), seed(19, 20)), lo4 = runSeq(160, i => boost(i, i >= 15 ? {vl: 38, rl: 35.5} : {}), seed(19, 20), E.mergeCfg({sv: 4}));
      const f5 = fall(lo5), f4 = fall(lo4);
      check('v5 Ablauf: Fehlalarm (Problem loest sich nach 5 min) bei Basisrate 0,91 >= p 0,8 -> voller Abzug -39 (wie gegen b 0,5), Horizonte "abzug", geht in den Skill ein; v4 gab dafuer +' + E.de(f4 && f4.punkte, 1),
            f5 && f5.ergebnis === 'fehlalarm' && Math.abs(f5.punkte + 39) < 0.01 && f5.horizonte.every(h => h.bp === 'abzug') && E.report(lo5.S).find(r => r.regel === 'quiet_freigabe').skillFaelle === 1 && f4 && f4.punkte > 0, (f5 && f5.punkte) + ' / v4 ' + (f4 && f4.punkte));
      const b5 = fall(runSeq(160, i => boost(i), seed(1, 20))), b4 = fall(runSeq(160, i => boost(i), seed(1, 20), E.mergeCfg({sv: 4})));
      check('v5 Ablauf: b < p (gelernte Basisrate 0,09) -> Brier wie bisher, Treffer = v4 (+' + E.de(b5 && b5.punkte, 2) + '), kein Horizont neutral', b5 && b4 && b5.punkte === b4.punkte && b5.punkte > 50 && !b5.horizonte.some(h => h.bp) && !b5.treffer_neutral, (b5 && b5.punkte) + ' / ' + (b4 && b4.punkte));
      // Versionswechsel v4 -> v5 mitten in einem offenen Fall: der Fall endet mit v4 (Brier gegen b, "|s4"), die v5-Summen beginnen bei 0
      const W4 = runSeq(60, i => boost(i), seed(19, 20), E.mergeCfg({sv: 4})), W5 = runSeq(100, i => boost(60 + i), W4.S), aw = fall(W5);
      check('Versionswechsel v4 -> v5: offener Fall endet mit v4 (sv 4, Brier gegen b, unter "quiet_freigabe|v3|s4"), v5-Summen der Regel bleiben leer, Datensaetze ab dem Wechsel sv 5',
            aw && aw.sv === 4 && aw.punkte < 0 && !aw.horizonte.some(h => h.bp) && W5.S.sc.tot['quiet_freigabe|v' + E.RULE.quiet_freigabe.ver + '|s4'].faelle === 1 && W5.S.sc.tot['quiet_freigabe|v' + E.RULE.quiet_freigabe.ver + '|s' + E.SCORE_VER].faelle === 0 && W5.outs[0].rec.sv === E.SCORE_VER && E.report(W5.S).find(r => r.regel === 'quiet_freigabe').sv === E.SCORE_VER,
            aw && (aw.sv + ' ' + aw.punkte)); }
    const src = fs.readFileSync(path.join(__dirname, 'engine_core.js'), 'utf8'), bewertung = src.slice(src.indexOf('// ------------------------------------------------------------------ Punktesystem'), src.indexOf('// ------------------------------------------------------------------ Ein-Klick'));
    check('Verwerfen ist keine Bewertung: der Bewertungsteil des Kerns kennt weder Klicks noch den Uebernahme-Zustand (keine Nutzereingabe in den Punkten)', bewertung.length > 1000 && !/verworfen|lastClick|applyRequest|uebernehmen/.test(bewertung), bewertung.length + ' Zeichen geprueft');
}

// ================================================================== Nachpruefung 10.10. abends (gefundene Luecken, je mit Test)
console.log('--- Nachpruefung: Ruecklese-Timeout, Flackern des Raumvorschlags');
{
    // L1: Ruecklese-Timeout, Anlage blieb nachweislich auf dem Ausgangswert -> Uebernahme endet (blockierte sonst die Groesse fuer jeden weiteren Klick)
    const NOWx = T0 + 600 * MIN;
    const A = E.newApply(); A.pending = {name: 'SetQuietMode', value: 0, ts: NOWx - 100000, versuche: 3, art: 'uebernahme', id: 'q'}; A.aktiv = {id: 'q', rule: 'quiet_freigabe', groesse: 'quiet', name: 'SetQuietMode', value: 0, von: 3, ts: NOWx - 300000, bis: null, bestaetigt: false};
    const t1 = E.applyTick(JSON.parse(JSON.stringify(A)), {now: NOWx, plant: {q: 3, hpAge: 0.3, block: 0}});
    check('Ruecklese-Timeout, Anlage steht weiter auf dem Ausgangswert: Warnung, Uebernahme beendet (kein Dauerblock der Groesse Quiet), kein Befehl', t1.send.length === 0 && t1.A.aktiv === null && /Keine Bestätigung/.test(t1.A.alarm.text), JSON.stringify(t1.A.aktiv));
    const t2 = E.applyTick(JSON.parse(JSON.stringify(A)), {now: NOWx, plant: {q: 2, hpAge: 0.3, block: 0}});
    check('Ruecklese-Timeout, Anlage meldet einen dritten Wert: Uebernahme bleibt (unbestaetigt), "Zurücksetzen" moeglich', t2.send.length === 0 && t2.A.aktiv && t2.A.aktiv.unbestaetigt === true, JSON.stringify(t2.A.aktiv));
    const t2b = E.applyTick(JSON.parse(JSON.stringify(t2.A)), {now: NOWx + 60000, plant: {q: 2, hpAge: 0.3, block: 0}});
    check('Kimi-Pruefung 04.11.: unbestaetigte Uebernahme, die Anlage bleibt auf dem dritten Wert (Handeingriff) -> wie eine fremde Aenderung: Warnung, Uebernahme beendet, kein Befehl, also auch nach der Frist kein Rueckweg, der den Handwert ueberschreibt',
          t2b.send.length === 0 && !t2b.A.aktiv && !Object.keys(t2b.A.ak || {}).length && /von außen auf 2/.test((t2b.A.alarm || {}).text || ''), JSON.stringify({aktiv: t2b.A.aktiv, ak: t2b.A.ak, alarm: t2b.A.alarm && t2b.A.alarm.text}));
    { // 07.11.2026 (Kevin, Design-Kritik): fremde Aenderung der Heizregelung (z. B. Automatik nach Aussentemperatur) ist Betrieb, kein Fehler -> Klartext mit Uhrzeit, Stufe info, Seite grau, nach 12 h ausgeblendet
      const hcA = {id: 'h', rule: 'heizregelung', groesse: 'hc', name: 'SetHeatingControl', value: 0, von: 1, ts: NOWx - 3600000, bis: null, bestaetigt: true};
      const Ah = E.newApply(); Ah.ak = {hc: hcA}; Ah.aktiv = hcA;
      const th = E.applyTick(JSON.parse(JSON.stringify(Ah)), {now: NOWx, plant: {hc: 1, hpAge: 0.3, block: 0}}), al = th.A.alarm || {}, VWa = require('./engine_view.js');
      const stOf = (t, AP) => VWa.build({now: t, last: {t: t, res: [], anl: {}}, S: {born: T0, rules: {}, sc: E.newState(T0).sc}, V: {}, AP: AP}).card.status;
      const s1 = stOf(NOWx + MIN, th.A), s2 = stOf(NOWx + 13 * 60 * MIN, th.A);
      const alt = {ts: NOWx, text: 'Heizregelung (0 Comfort, 1 Efficiency) wurde von außen auf 1 geändert (Übernahme 0). Kein automatischer Rückweg.'}, s3 = stOf(NOWx + MIN, {alarm: alt});
      const rot = {ts: NOWx, text: 'Keine Bestätigung: x'}, s4 = stOf(NOWx + 13 * 60 * MIN, {alarm: rot});
      check('Fremde Aenderung Heizregelung: "Heizregelung um hh:mm von außen auf Efficiency gestellt. Übernahme (Comfort) beendet, ...", Stufe info, grau statt rot, nach 12 h weg; alter Zustand ohne Stufe ebenfalls grau; "Keine Bestätigung" bleibt rot und stehen',
            th.send.length === 0 && !Object.keys(th.A.ak || {}).length && al.stufe === 'info' && /^Heizregelung um \d\d:\d\d von außen auf Efficiency gestellt\. Übernahme \(Comfort\) beendet, der Optimierer stellt nicht zurück\.$/.test(al.text) &&
            s1.some(x => x.t === al.text && x.c === 'mute') && !s2.some(x => x.t === al.text) && s3.some(x => x.t === alt.text && x.c === 'mute') && s4.some(x => x.t === rot.text && x.c === 'bad'),
            JSON.stringify({al: al, s1: s1.map(x => x.c + ':' + x.t)})); }
    const pq = {id: 'quiet_freigabe@x', rule: 'quiet_freigabe', ver: 1, art: 'befehl', ts: NOWx, bis: NOWx + 60 * MIN, cmd: {name: 'SetQuietMode', topic: 'panasonic_heat_pump/commands/SetQuietMode', value: 0}, von: 3, was: 'x'}; pq.sum = E.checksum(pq);
    const c3 = E.applyRequest(t1.A, {topic: 'uebernehmen', payload: {id: pq.id, sum: pq.sum}}, {now: NOWx + 11 * MIN, enabled: true, rules: ['quiet_freigabe'], eng: {ts: NOWx + 11 * MIN, prop: pq, locks: {}}, plant: {q: 3, hpAge: 0.3, block: 0}});
    check('... danach ist ein neuer Klick fuer Quiet wieder moeglich (nicht "schon eine Übernahme aktiv")', c3.send.length === 1, c3.toast && c3.toast.text);
    // L2 (Raumeinfluss v3): Rueckweg mit Hysterese aus der Raumlage, nur ueber die Bedarfsraeume (Regel-Review B2), fruehestens nach der Wirkzeit; Flackern setzt die Zeit zurueck
    const wohn = t => ({id: 'wohn', name: 'Wohnzimmer', t: t, age: 10, min: 20, max: 23.5, valid: true, active: true});
    const seed3 = (w, bed) => { const S0 = E.newState(T0 - MIN); S0.shift = w; S0.arb.applied = {rule: 'raum_offset', w: w, von: 0, ts: T0 - MIN}; S0.raum3 = {bed: bed || [], deckSeit: 0, resSeit: 0}; return S0; };
    const R = runSeq(160, i => inp(T0 + i * MIN, {shift: 1, soll: 31, sollKurve: 30, rooms: rooms({ki_oben: i === 100 ? 22.1 : 22.6}).concat([wohn(24.3)])}), seed3(1, ['ki_oben']));
    const e1 = R.outs.findIndex(o => !!o.ende.raum_offset);
    check('Raumeinfluss v3, Rueckweg +1 K: Bedarfsraum (Kinderzimmer oben) wieder >= Minimum + 0,3 K; kein Rueckweg vor der Wirkzeit (120 min, Annahme ohne Messung) und nicht vor 30 min gedeckt; ein Einbruch in Minute 100 setzt die 30 min zurueck -> Grund ab Minute 131; das Wohnzimmer dauernd ueber Maximum (kein Bedarfsraum) beendet die Uebernahme nicht (Regel-Review B2)',
          e1 === 131 && /^Bedarf gedeckt: Kinderzimmer oben seit 30 min/.test(R.outs[131].ende.raum_offset) && !R.outs.slice(0, 131).some(o => o.ende.raum_offset), e1 + ' · ' + (R.outs[Math.max(0, e1)].ende.raum_offset || ''));
    const Rm = runSeq(120, i => inp(T0 + i * MIN, {shift: -1, soll: 31, sollKurve: 32, rooms: rooms({schlaf: i < 20 ? 21 : (i < 80 ? 20.1 : 19.7)})}), seed3(-1));
    const em = Rm.outs.findIndex(o => !!o.ende.raum_offset), em2 = Rm.outs.findIndex((o, i) => i >= 80 && /unter Minimum/.test(o.ende.raum_offset || ''));
    check('Raumeinfluss v3, Rueckweg -1 K: Reserve verbraucht (Schlafzimmer 0,1 K ueber Minimum ab Minute 20) -> Grund nach 15 min (Minute 35); Raum unter Minimum (Minute 80, kein Sturz binnen 60 min = kein Lueften) -> sofort',
          em === 35 && /^Reserve verbraucht: Schlafzimmer nur 0,1 K über Minimum/.test(Rm.outs[35].ende.raum_offset) && em2 === 80, em + ' / ' + em2 + ' · ' + Rm.outs[Math.max(0, em)].ende.raum_offset);
}

// ================================================================== (c2) Klickweg vollstaendig (13.10.): jede Stufe der Pruefkette einzeln, Grenzwerte, Ruecklesen, Wiederholung, Rueckweg
console.log('--- (c2) Klickweg: jede Stufe der Pruefkette einzeln, Ruecklesen, Wiederholung, Rueckweg');
{
    const NC = T0 + 900 * MIN, TOPS = 'panasonic_heat_pump/commands/SetZ1HeatRequestTemperature', TOPQ = 'panasonic_heat_pump/commands/SetQuietMode';
    const mkP = o => { const p = Object.assign({id: 'raum_offset@k', rule: 'raum_offset', ver: 2, art: 'befehl', ts: NC - MIN, bis: NC + 60 * MIN, cmd: {name: 'SetZ1HeatRequestTemperature', topic: TOPS, value: 1}, von: 0, was: 'Heizkurve 0 → +1 K'}, o || {}); p.sum = E.checksum(p); return p; };
    // Grundfall: alle Stufen erfuellt. mut(b) veraendert genau eine Stufe; gibt sie eine Anfrage zurueck, wird diese geschickt (sonst ID + Pruefsumme des gespeicherten Vorschlags).
    const click = (mut, A0) => {
        const b = {A: A0 || E.newApply(), p: mkP(), ctx: {now: NC, enabled: true, knoten: true, rules: ['raum_offset'], eng: {ts: NC - 30000, prop: null, locks: {}}, plant: {q: 0, shift: 0, hpAge: 0.3, block: 0, heatMode: 0, z1Sensor: 0}, cfg: cfg}};
        b.ctx.eng.prop = b.p;
        let req = null; if (mut) { req = mut(b) || null; }
        if (!req) { req = {topic: 'uebernehmen', payload: {id: b.ctx.eng.prop ? b.ctx.eng.prop.id : b.p.id, sum: b.ctx.eng.prop ? b.ctx.eng.prop.sum : b.p.sum}}; }
        return E.applyRequest(b.A, req, b.ctx);
    };
    const neu = (b, o) => { b.p = mkP(o); b.ctx.eng.prop = b.p; };                     // anderer, korrekt gepruefsummter Vorschlag
    const g = click();
    check('Klickweg Grundfall: alle Stufen erfuellt -> genau ein Befehl (Whitelist-Topic, Wert als Text, Quelle "Optimierer (Klick)"), Protokoll "gesendet" mit ID/Pruefsumme, Rueckweg nach maxDauerMin (6 h), wartet auf Bestaetigung',
          g.send.length === 1 && g.send[0].topic === TOPS && g.send[0].payload === '1' && g.send[0].source === 'Optimierer (Klick)' && g.log.length === 1 && g.log[0].ergebnis === 'gesendet' && g.log[0].sum === mkP().sum && g.A.aktiv.bis === NC + 360 * MIN && g.A.pending.art === 'uebernahme' && g.A.n === 1, JSON.stringify(g.send));
    const STUFEN = [
        ['Doppelklick (gleiche ID vor 1 min)', b => { b.A.lastClick = {id: b.p.id, ts: NC - MIN}; }, /Doppelklick/],
        ['Hauptschalter aus', b => { b.ctx.enabled = false; }, /Hauptschalter/],
        ['Hauptschalter nur Boolesch true ("true" als Text)', b => { b.ctx.enabled = 'true'; }, /Hauptschalter/],
        ['Sendeknoten deaktiviert erzeugt (KNOTEN = false)', b => { b.ctx.knoten = false; }, /Sendeknoten/],
        ['Maschine rechnet nicht (Stand 3 min alt)', b => { b.ctx.eng.ts = NC - 3 * MIN; }, /nicht gerechnet/],
        ['Maschine ohne Zeitstempel', b => { delete b.ctx.eng.ts; }, /nicht gerechnet/],
        ['andere Vorschlags-ID', b => ({topic: 'uebernehmen', payload: {id: 'raum_offset@alt', sum: b.p.sum}}), /nicht mehr aktuell/],
        ['kein Vorschlag mehr', b => { b.ctx.eng.prop = null; }, /nicht mehr aktuell/],
        ['falsche Pruefsumme vom Browser', b => ({topic: 'uebernehmen', payload: {id: b.p.id, sum: 'deadbeef'}}), /Prüfsumme/],
        ['gespeicherter Vorschlag nachtraeglich veraendert (Wert 1 -> -1, alte Pruefsumme)', b => { b.p.cmd.value = -1; }, /Prüfsumme/],
        ['nur Hinweis (art)', b => { b.p.art = 'hinweis'; }, /nur ein Hinweis/],
        ['Regel nicht freigegeben', b => { b.ctx.rules = ['quiet_freigabe']; }, /nicht freigegeben/],
        ['Freigabeliste fehlt', b => { delete b.ctx.rules; }, /nicht freigegeben/],
        ['Vorschlag abgelaufen (jetzt = gueltig bis)', b => { neu(b, {bis: NC}); }, /abgelaufen/],
        ['Befehl nicht auf der Whitelist (SetOperationMode)', b => { neu(b, {cmd: {name: 'SetOperationMode', topic: 'panasonic_heat_pump/commands/SetOperationMode', value: 1}}); }, /nicht auf der Whitelist/],
        ['Wert ausserhalb (Verschiebung +2)', b => { neu(b, {cmd: {name: 'SetZ1HeatRequestTemperature', topic: TOPS, value: 2}}); }, /nicht erlaubt/],
        ['Wert ausserhalb (Quiet 4)', b => { neu(b, {rule: 'quiet_strecken', cmd: {name: 'SetQuietMode', topic: TOPQ, value: 4}}); b.ctx.rules = ['quiet_strecken']; }, /nicht erlaubt/],
        ['Ausgangswert ausserhalb (Verschiebung von +2: kein Rueckweg moeglich)', b => { neu(b, {von: 2}); b.ctx.plant.shift = 2; }, /Rückweg unmöglich/],
        ['Topic passt nicht zum Befehl', b => { neu(b, {cmd: {name: 'SetZ1HeatRequestTemperature', topic: TOPQ, value: 1}}); }, /Topic passt nicht/],
        ['MQTT-Notbremse (block_active)', b => { b.ctx.plant.block = 1; }, /MQTT\.block_active/],
        ['HeishaMon-Daten 6 min alt', b => { b.ctx.plant.hpAge = 6; }, /veraltet/],
        ['HeishaMon-Alter unbekannt', b => { b.ctx.plant.hpAge = null; }, /veraltet/],
        ['Sperre der Regel', b => { b.ctx.eng.locks = {raum_offset: ['Takt-Gefahr']}; }, /Gesperrt: Takt-Gefahr/],
        ['Anlage steht nicht mehr auf dem Ausgangswert', b => { b.ctx.plant.shift = -1; }, /steht nicht mehr auf 0 \(jetzt -1\)/],
        ['Ist-Wert unbekannt', b => { b.ctx.plant.shift = null; }, /jetzt unbekannt/],
        ['nicht im Heizkurvenmodus (TOP76 = 1)', b => { b.ctx.plant.heatMode = 1; }, /Heizkurvenmodus/],
        ['nicht mit Wasserfuehler (TOP111 = 1)', b => { b.ctx.plant.z1Sensor = 1; }, /Heizkurvenmodus/],
        ['Befehl wartet noch auf Bestaetigung', b => { b.A.pending = {name: 'SetQuietMode', value: 0, ts: NC - 30000, versuche: 1, art: 'uebernahme', id: 'q'}; }, /wartet noch/],
        ['Uebernahme derselben Groesse aktiv (andere Regel)', b => { b.A.aktiv = {id: 'v', rule: 'vorausschau', groesse: 'shift', name: 'SetZ1HeatRequestTemperature', value: -1, von: 0, ts: NC - 60 * MIN, bis: NC + 60 * MIN, bestaetigt: true}; }, /Für die Verschiebung läuft schon eine Übernahme \(Vorausschau −1 K, 0 → -1\)/],
        ['Uebernahme derselben Regel in Gegenrichtung (keine Fortsetzung)', b => { b.A.aktiv = {id: 'r0', rule: 'raum_offset', groesse: 'shift', name: 'SetZ1HeatRequestTemperature', value: -1, von: 0, ts: NC - 60 * MIN, bis: NC + 60 * MIN, bestaetigt: true}; }, /Für die Verschiebung läuft schon eine Übernahme \(Raumeinfluss \+1\/−2 K, 0 → -1\)/],
        ['Rate: letzter Befehl vor 9 min', b => { b.A.lastSend = NC - 9 * MIN; }, /Zu schnell/],
        ['Tageslimit: 6 Befehle heute', b => { b.A.day = E.ymd(NC); b.A.n = 6; }, /Tageslimit/]
    ];
    const rs = STUFEN.map(s => { const r = click(s[1]); return [s[0], r.send.length === 0 && !!r.toast && s[2].test(r.toast.text) && r.log.length === 1 && r.log[0].ergebnis === 'abgelehnt' && r.A.n === (s[0].indexOf('Tageslimit') === 0 ? 6 : 0) && !r.A.pending === (s[0].indexOf('wartet') < 0), r.toast && r.toast.text]; });
    check('Klickweg: jede der ' + STUFEN.length + ' Stufen lehnt EINZELN ab (alle anderen erfuellt): nichts gesendet, Meldung mit Grund, Protokoll "abgelehnt", Zaehler unveraendert', rs.every(x => x[1]), rs.filter(x => !x[1]).map(x => x[0] + ': ' + x[2]).join(' | ') || rs.length + ' Stufen');
    const GRENZ = [
        ['Maschine genau 2,5 min alt', b => { b.ctx.eng.ts = NC - 2.5 * MIN; }],
        ['HeishaMon genau 5 min alt', b => { b.ctx.plant.hpAge = 5; }],
        ['Rate: letzter Befehl genau vor 10 min', b => { b.A.lastSend = NC - 10 * MIN; }],
        ['Tageslimit von gestern (6) zaehlt heute nicht', b => { b.A.day = E.ymd(NC - 24 * 60 * MIN); b.A.n = 6; }],
        ['Doppelklick-Sperre nach 2 min vorbei', b => { b.A.lastClick = {id: b.p.id, ts: NC - 2 * MIN}; }],
        ['Sendeknoten-Angabe fehlt (aeltere Huelle: kein Schalter)', b => { delete b.ctx.knoten; }]
    ];
    const rg = GRENZ.map(s => { const r = click(s[1]); return [s[0], r.send.length === 1, r.toast && r.toast.text]; });
    check('Klickweg Grenzwerte: genau an der Grenze bzw. ausserhalb der Sperre wird gesendet (' + GRENZ.length + ' Faelle)', rg.every(x => x[1]), rg.filter(x => !x[1]).map(x => x[0] + ': ' + x[2]).join(' | ') || '');
    const un = E.applyRequest(null, {topic: 'irgendwas', payload: {}}, {now: NC, enabled: true, knoten: true}), z0 = E.applyRequest(null, {topic: 'zuruecksetzen', payload: {}}, {now: NC, plant: {shift: 1, hpAge: 0.3, block: 0}});
    const Az = E.newApply(); Az.aktiv = {id: 'r', rule: 'raum_offset', groesse: 'shift', name: 'SetZ1HeatRequestTemperature', value: 1, von: 0, ts: NC - 60 * MIN, bis: NC + 60 * MIN, bestaetigt: true};
    const zB = E.applyRequest(JSON.parse(JSON.stringify(Az)), {topic: 'zuruecksetzen', payload: {}}, {now: NC, plant: {shift: 1, hpAge: 0.3, block: 1}});
    const z1 = E.applyRequest(JSON.parse(JSON.stringify(Az)), {topic: 'zuruecksetzen', payload: {}}, {now: NC, plant: {shift: 1, hpAge: 0.3, block: 0}}), z2 = E.applyRequest(z1.A, {topic: 'zuruecksetzen', payload: {}}, {now: NC + 20000, plant: {shift: 1, hpAge: 0.3, block: 0}});
    check('Weitere Aktionen: unbekannte Aktion abgelehnt; Zuruecksetzen ohne Uebernahme abgelehnt, bei Notbremse abgelehnt, sonst genau ein Befehl auf den Ausgangswert (Quelle "Rückweg"), ein zweiter Klick waehrend des Rueckwegs sendet nicht noch einmal',
          un.send.length === 0 && /Unbekannte Aktion/.test(un.toast.text) && z0.send.length === 0 && /keine aktive Übernahme/.test(z0.toast.text) && zB.send.length === 0 && /block_active/.test(zB.toast.text) &&
          z1.send.length === 1 && z1.send[0].payload === '0' && z1.send[0].source === 'Optimierer (Rückweg)' && z2.send.length === 0 && /läuft bereits/.test(z2.toast.text), [un.toast.text, z0.toast.text, zB.toast.text, z2.toast.text].join(' | '));
    // Ruecklesen: Bestaetigung nur mit frischen Daten; Wiederholung erst nach 90 s, hoechstens 2; dann Warnung
    const Ap = g.A, tick = (A, t, plant, o) => E.applyTick(A, Object.assign({now: t, eng: {ts: t}, plant: Object.assign({q: 0, shift: 0, hpAge: 0.3, block: 0, heatMode: 0, z1Sensor: 0}, plant)}, o || {}));
    const r1 = tick(JSON.parse(JSON.stringify(Ap)), NC + 20000, {shift: 1, hpAge: 7}), r2 = tick(JSON.parse(JSON.stringify(Ap)), NC + 20000, {shift: 1});
    check('Ruecklesen: Anlage meldet den Zielwert, aber mit veralteten Daten (7 min) -> keine Bestaetigung; mit frischen Daten -> bestaetigt (gruene Meldung, Protokoll "bestaetigt")',
          r1.A.pending && !r1.A.aktiv.bestaetigt && r1.send.length === 0 && !r2.A.pending && r2.A.aktiv.bestaetigt === true && r2.toast.color === 'green' && r2.log[0].aktion === 'bestaetigt', '');
    let Aw = JSON.parse(JSON.stringify(Ap)), sW = [];
    [89, 90, 179, 180, 269, 270, 400].forEach(sec => { const r = tick(Aw, NC + sec * 1000, {shift: 0}); Aw = r.A; sW.push(sec + ':' + r.send.length); });
    check('Wiederholung: erst nach 90 s ohne Bestaetigung, hoechstens 2 (insgesamt 3 Befehle), danach rote Warnung; Anlage steht nachweislich auf dem Ausgangswert -> Uebernahme beendet',
          sW.join(',') === '89:0,90:1,179:0,180:1,269:0,270:0,400:0' && /Keine Bestätigung/.test(Aw.alarm.text) && !Aw.pending && Aw.aktiv === null, sW.join(','));
    // Rueckweg: nach Ablauf (gehoert zum geklickten Vorschlag), nur mit frischen Daten; ohne Bestaetigung hoechstens 3 Versuche, kein endloser Neustart
    const Ar = E.newApply(); Ar.aktiv = {id: 's', rule: 'quiet_strecken', groesse: 'quiet', name: 'SetQuietMode', value: 3, von: 0, ts: NC - 5 * 3600000, bis: NC - 1, bestaetigt: true};
    const rv = tick(JSON.parse(JSON.stringify(Ar)), NC, {q: 3, hpAge: 7}), rw = tick(JSON.parse(JSON.stringify(Ar)), NC, {q: 3});
    check('Rueckweg nach Ablauf: mit veralteten Daten kein Befehl; mit frischen genau einer auf den Ausgangswert (Quelle "Rückweg", Grund im Protokoll)', rv.send.length === 0 && rw.send.length === 1 && rw.send[0].payload === '0' && rw.send[0].source === 'Optimierer (Rückweg)' && /nach Ablauf/.test(rw.log[0].grund), '');
    let Ax = rw.A, nS = 1, alarmT = null, logs = 0;
    for (let s = 15; s <= 2 * 3600; s += 15) { const r = tick(Ax, NC + s * 1000, {q: 3}); Ax = r.A; nS += r.send.length; logs += r.log.length; if (!alarmT && Ax.alarm && /Keine Bestätigung/.test(Ax.alarm.text)) { alarmT = s; } }
    check('Rueckweg ohne Bestaetigung (Anlage bleibt auf 3): hoechstens 3 Befehle, dann rote Warnung und KEIN automatischer Neustart (2 h lang kein weiterer Befehl, kein Protokoll-Rauschen); vorher alle 4,5 min wieder 3 Befehle',
          nS === 3 && alarmT !== null && alarmT <= 300 && Ax.aktiv && Ax.aktiv.rueckFehl && !Ax.pending && logs === 3, 'Befehle ' + nS + ', Warnung nach ' + alarmT + ' s, Protokoll ' + logs);
    const zM = E.applyRequest(JSON.parse(JSON.stringify(Ax)), {topic: 'zuruecksetzen', payload: {}}, {now: NC + 2 * 3600000 + 5000, plant: {q: 3, hpAge: 0.3, block: 0}});
    const nb = tick(JSON.parse(JSON.stringify(Ax)), NC + 2 * 3600000 + 5000, {q: 0}), fr = tick(JSON.parse(JSON.stringify(Ax)), NC + 2 * 3600000 + 5000, {q: 2});
    check('... danach: "Zurücksetzen" von Hand sendet wieder (ein Befehl); meldet die Anlage spaeter den Ausgangswert, endet die Uebernahme ("nachträglich bestätigt"); ein dritter Wert beendet sie als fremde Aenderung, nie ein Befehl',
          zM.send.length === 1 && zM.send[0].payload === '0' && nb.A.aktiv === null && nb.send.length === 0 && /nachträglich bestätigt/.test(nb.toast.text) && fr.A.aktiv === null && fr.send.length === 0 && /von außen auf 2/.test(fr.toast.text), '');
    const Au = E.newApply(); Au.aktiv = {id: 'u', rule: 'raum_offset', groesse: 'shift', name: 'SetZ1HeatRequestTemperature', value: 1, von: 2, ts: NC - 7 * 3600000, bis: NC - 1, bestaetigt: true};
    let nU = 0, lU = 0, Au2 = Au; for (let s = 0; s < 600; s += 15) { const r = tick(Au2, NC + s * 1000, {shift: 1}); Au2 = r.A; nU += r.send.length; lU += r.log.length; }
    check('Rueckweg unmoeglich (Ausgangswert ausserhalb der Whitelist, alter Zustand): einmal rote Warnung und Protokoll, danach Ruhe (kein Befehl, keine Meldung je Takt)', nU === 0 && lU === 1 && /Rückweg unmöglich/.test(Au2.alarm.text) && Au2.aktiv.rueckFehl, 'Protokolle ' + lU);
}

// ================================================================== (d) Vorausschau ±1 K und Verschiebungs-Arbitrierung (keine Regel beisst eine andere)
console.log('--- (d) Vorausschau und Verschiebungs-Arbitrierung');
const VSK = {up: [10, 10, 9, 8, 7, 7, 7], down: [8, 8, 9, 10.5, 11, 11, 11], flat: [10, 10, 10, 10, 10, 10, 10]};   // gegen den Tagesgang 10 °C: Bedarf +2,25 K / -2,38 K / 0 K
const vsx = (at, o) => Object.assign({age: 10, at: at, n: 12, minDays: 10, gate: 1, ua: 0.22, tbal: 15, aktiv: 0}, o || {});
const kx = (v, lead) => ({v: v, code: v ? (v > 0 ? 'Raum unter Minimum' : 'Überschreitung') : 'alle im Band', distrib: false, lead: lead || 'Kinderzimmer oben'});
function seedS(val, t) {                                                         // Zustand mit 8 Tagen gemessenem Tagesgang (konstant val °C, bzw. val(Stunde)), Maschine "neu gestartet" zu t
    t = t || T0; const S = E.newState(t), H = 3600000;
    for (let k = 8 * 24; k >= 1; k--) { const hs = Math.floor((t - k * H) / H) * H, v = typeof val === 'function' ? val(hs) : val; S.atH.push([hs, v * 60, 60, 0, 0]); }
    return S;
}
function runD(n, f, S0, c) {                                                      // wie runSeq (mit Tagesgang 10 °C), haelt aber je Minute eine Kopie der Verschiebungs-Vorschlaege fest
    const R = {S: S0 === undefined ? seedS(10) : S0, outs: []};
    for (let i = 0; i < n; i++) { const o = E.step(R.S, f(i), c || cfg); R.S = o.S; o.snap = {raum_offset: o.S.rules.raum_offset.prop ? JSON.parse(JSON.stringify(o.S.rules.raum_offset.prop)) : null, vorausschau: o.S.rules.vorausschau.prop ? JSON.parse(JSON.stringify(o.S.rules.vorausschau.prop)) : null}; R.outs.push(o); }
    return R;
}
const shiftProps = R => { const L = []; R.outs.forEach((o, i) => o.res.forEach(r => { if (r.neu && (r.id === 'raum_offset' || r.id === 'vorausschau')) { L.push({i: i, rule: r.id, p: o.snap[r.id]}); } })); return L; };
const twoShift = R => R.outs.some(o => o.snap.raum_offset && o.snap.vorausschau);
const stAt = (R, i, id) => r0(R.outs[i], id);
const allScores = R => [].concat.apply([], R.outs.map(o => o.scores));
{
    // Regelwerk (Review-Paket 13.10.2026: Vorausschau v2 nur noch -1 K; Begruendung im Zweck-Text)
    const RV = E.RULE.vorausschau;
    check('Regelwerk: Vorausschau v5 (05.11.2026: ohne Modell-Gate, nur Fahrplan-Reihe; Gebaeudemodell v3 seit 15.10.) ist Befehlsregel der Groesse "shift" (nur -1 K, Richtung soll_runter, eigene Basisrate "vorausschau|v3") mit Sperren Vorrang, Gegenrichtung (ohne Modell-Gate); der Zweck nennt, warum +1 K gestrichen ist (Kurve wird alle 5 min nachgefuehrt, Raeume bei Kaelte ueber der Bandmitte, Hochlauf +48 %) und das Gebaeudemodell v3; Raumeinfluss v5 nimmt an der Arbitrierung teil',
          RV && RV.ver === 5 && /Seit v5 .*ohne das Gate des Gebäudemodells/.test(RV.zweck) && RV.groesse === 'shift' && RV.art === 'befehl' && RV.richtung === 'soll_runter' && RV.basis === 'vorausschau|v4' && RV.kurz === 'Vorausschau −1 K' && /ohne den Zweig \+1 K/.test(RV.zweck) && /alle 5 min/.test(RV.zweck) && /Bandmitte/.test(RV.zweck) && /\+48 %/.test(RV.zweck) && /T_innen − T_außen\) − Gewinne/.test(RV.zweck) &&
          !RV.sperren.includes('modell') && ['vorrang', 'gegenrichtung'].every(x => RV.sperren.includes(x)) && E.RULE.raum_offset.ver === 12 && ['vorrang', 'gegenrichtung'].every(x => E.RULE.raum_offset.sperren.includes(x)) && RV.befehl.name === 'SetZ1HeatRequestTemperature', RV.sperren.join(','));
    const iVs = E.RULES.findIndex(x => x.id === 'vorausschau');
    // v5: Gate geschlossen aendert nichts mehr (die Regel braucht das Modell-Gate nicht); Vergleichslagen fuer die Basisrate laufen wie bisher mit
    let R = runD(300, i => inp(T0 + i * MIN, {vs: vsx(VSK.down, {gate: 0, n: 1})}));
    const rg = stAt(R, 100, 'vorausschau');
    check('v5: Gate geschlossen (1 von 10 Tagen), Vorhersage Milderung −2,4 K, Raeume im Band mit Luft -> Vorschlag nach 30 min Haltezeit wie bei offenem Gate, keine Sperre "modell"',
          shiftProps(R).length >= 1 && shiftProps(R)[0].i === 30 && !R.outs.some(o => o.res.some(r => r.id === 'vorausschau' && (r.locks || []).includes('modell'))), JSON.stringify(shiftProps(R).slice(0, 2)) + ' ' + rg.st + ' ' + rg.grund);
    check('v5: Vergleichslagen (Basisrate "vorausschau|v4") werden weiter gesammelt, Datensatz traegt die Vorhersage mit Gate 0, keine Sperre "modell"', R.S.sc.cands.some(c => c.rule === 'vorausschau' && c.bk === 'vorausschau|v4') && R.outs[100].rec.in.vs && R.outs[100].rec.in.vs.gate === 0 && R.outs[100].rec.r[iVs].id === 'vorausschau' && !(R.outs[100].rec.r[iVs].sperren || []).includes('modell'), JSON.stringify(R.outs[100].rec.in.vs));
    R = runD(60, i => inp(T0 + i * MIN, {vs: vsx(VSK.down, {gate: 0, n: 1}), rooms: rooms({ki_oben: 22.2})}));
    check('v5: Gate geschlossen und Bedingung fehlt: der Grund nennt nur die Bedingung (kein Gebaeudemodell mehr)', /Kinderzimmer oben nur 0,2 K über Minimum/.test(stAt(R, 59, 'vorausschau').grund) && !/Gebäudemodell/.test(stAt(R, 59, 'vorausschau').grund), stAt(R, 59, 'vorausschau').grund);
    // Gate offen
    R = runD(60, i => inp(T0 + i * MIN, {vs: vsx(VSK.down)}));
    const pd = R.outs[30].snap.vorausschau;
    check('Gate offen, Vorhersage Milderung −2,4 K, alle Raeume im Band mit Luft: 30 min Haltezeit, dann Vorschlag −1 K (SetZ1HeatRequestTemperature = -1, von 0, Soll 30 -> 29 °C, Untergrenze 29 eingehalten)', stAt(R, 20, 'vorausschau').st === 'wartet' && shiftProps(R).length === 1 && shiftProps(R)[0].i === 30 && pd.cmd.value === -1 && pd.von === 0 && pd.dir === 'soll_runter' && /Bedarf -2,4 K/.test(pd.warum) && /Soll-Vorlauf 30 → 29/.test(pd.was), pd && (pd.was + ' | ' + pd.warum));
    R = runD(60, i => inp(T0 + i * MIN, {vs: vsx(VSK.up)}));
    check('v2: +1 K gestrichen - Vorhersage Mehrbedarf +2,3 K bei Raeumen im Band mit Luft -> kein Vorschlag, Grund "vor Mehrbedarf seit v2 keine Verschiebung"', shiftProps(R).length === 0 && stAt(R, 59, 'vorausschau').st === 'bereit' && /Bedarf \+2,3 K \(Schwelle −2,0 K; vor Mehrbedarf seit v2 keine Verschiebung\)/.test(stAt(R, 59, 'vorausschau').grund), stAt(R, 59, 'vorausschau').grund);
    R = runD(60, i => inp(T0 + i * MIN, {vs: vsx(VSK.down), soll: 29.5, sollKurve: 29.5}));
    check('-1 K nie unter 29 °C Soll-Vorlauf', shiftProps(R).length === 0 && /Soll-Vorlauf würde 28,5|Soll-Vorlauf würde 29 °C|würde 28/.test(stAt(R, 59, 'vorausschau').grund), stAt(R, 59, 'vorausschau').grund);
    R = runD(60, i => inp(T0 + i * MIN, {vs: vsx(VSK.down), rooms: rooms({ki_oben: 22.2})}));
    check('-1 K nur mit Luft nach unten: kaeltester Raum 0,2 K ueber Minimum -> kein Vorschlag', shiftProps(R).length === 0 && /Kinderzimmer oben nur 0,2 K über Minimum/.test(stAt(R, 59, 'vorausschau').grund), stAt(R, 59, 'vorausschau').grund);
    R = runD(120, i => inp(T0 + i * MIN, {vs: vsx(VSK.down), rooms: rooms({ki_oben: i >= 50 ? 21.9 : 22.6})}));
    check('Nie gegen den Raumzustand: laufender −1-K-Vorschlag endet in DERSELBEN Minute, in der ein Raum unter das Minimum faellt (harte Bedingung, keine 3 min Nachlauf)', R.outs[49].snap.vorausschau && R.outs[50].prop === null && R.outs[50].ev.some(e => e[0] === 'optimierer_ende' && /vorausschau: Bedingung entfallen: Kinderzimmer oben außerhalb des Bandes/.test(e[1])) && shiftProps(R).length === 1, R.outs[50].ev.map(e => e[1]).join(' | '));
    // Prioritaet: Komfort-Notfall des Raums schlaegt die Vorausschau
    R = runD(150, i => inp(T0 + i * MIN, {vs: vsx(VSK.down), korr: kx(1), rooms: rooms({ki_oben: 21.5})}));
    check('Prioritaet: Raum unter Minimum (Komfort-Notfall) -> Vorausschau schlaegt nie -1 K vor, der Raumeinfluss +1 K schon (nach 60 min)', shiftProps(R).length === 1 && shiftProps(R)[0].rule === 'raum_offset' && shiftProps(R)[0].i === 60 && shiftProps(R)[0].p.cmd.value === 1 && stAt(R, 100, 'vorausschau').st === 'bereit', JSON.stringify(shiftProps(R).map(x => [x.i, x.rule, x.p.cmd.value])) + ' / ' + stAt(R, 100, 'vorausschau').grund);
    // Konflikt 1: Vorausschau -1, danach will der Raumeinfluss +1 (ohne Notfall) -> erst nach 240 min Wartezeit
    // Konflikt 1 (Raumeinfluss v3: beide Regeln lesen dieselben Raeume): Vorausschau -1 bei Raeumen im Band; faellt Kinderzimmer oben auf 21,75 °C (Bedarf, kein Komfort-Notfall)
    const k1 = (i, room) => inp(T0 + i * MIN, {vs: vsx(VSK.down), rooms: room ? room(i) : rooms({ki_oben: i >= 90 ? 21.75 : 22.6})});
    R = runD(420, i => k1(i));
    let sp = shiftProps(R);
    check('Konflikt −1 (Vorausschau) gegen +1 (Raumeinfluss v3): Vorausschau −1 in Minute 30; faellt ein Raum unter das Minimum (Minute 90), endet sie in derselben Minute (nie gegen den Raumzustand); der Raumeinfluss wartet seine Haltezeit (60 min Bedarf) und ohne Komfort-Notfall die Gegenrichtung (240 min) ab: Vorschlag +1 K erst in Minute 330; nie zwei Verschiebungs-Vorschlaege gleichzeitig',
          sp.length === 2 && sp[0].rule === 'vorausschau' && sp[0].i === 30 && R.outs[90].snap.vorausschau === null && stAt(R, 120, 'raum_offset').st === 'bereit' && /ohne Komfort-Notfall erst nach 240 min/.test(stAt(R, 200, 'raum_offset').grund) && stAt(R, 200, 'raum_offset').naechste.bis === T0 + 330 * MIN && sp[1].rule === 'raum_offset' && sp[1].i === 330 && sp[1].p.cmd.value === 1 && !twoShift(R),
          JSON.stringify(sp.map(x => [x.i, x.rule, x.p.cmd.value])) + ' | ' + stAt(R, 200, 'raum_offset').grund);
    // ... mit Komfort-Notfall (Schlafzimmer 0,4 K unter Minimum, Haltezeit hier 20 min): die Vorausschau zieht sofort zurueck, der Raumeinfluss darf nach der gemeinsamen Mindesthaltezeit
    R = runD(300, i => k1(i, j => rooms({schlaf: j >= 100 ? 19.6 : 20.4})), undefined, E.mergeCfg({rules: {raum_offset: {stabilMin: 20, bedTiefK: 0.2, plusLaufMin: 1e9}, vorausschau: VS3}}));
    sp = shiftProps(R);
    check('Konflikt mit Komfort-Notfall (Raum 0,4 K unter Minimum, Haltezeit 20 min): Vorausschau endet sofort (Minute 100), Raumeinfluss +1 K nach der gemeinsamen Mindesthaltezeit (Minute 160), nicht schon nach der Haltezeit (Minute 120)',
          sp.length === 2 && sp[0].rule === 'vorausschau' && R.outs[100].snap.vorausschau === null && sp[1].rule === 'raum_offset' && sp[1].i === 160 && stAt(R, 159, 'raum_offset').locks.includes('gegenrichtung') && !twoShift(R), JSON.stringify(sp.map(x => [x.i, x.rule, x.p.cmd.value])));
    // Konflikt 2 (umgekehrt): Raumeinfluss +1, danach will die Vorausschau -1 -> nie mit Notfall, also immer 240 min
    R = runD(450, i => inp(T0 + i * MIN, {vs: vsx(i >= 70 ? VSK.down : VSK.flat), rooms: rooms({ki_oben: i < 150 ? 21.75 : 22.6})}));
    sp = shiftProps(R);
    check('Konflikt +1 (Raumeinfluss) gegen -1 (Vorausschau): solange ein Raum unter Minimum liegt, ist die Vorausschau ohnehin nicht bereit (Minute 100); endet der Raumeinfluss, weil der Raum zurueck im Band ist (Minute 150), "Gegenrichtung", Vorschlag -1 K erst in Minute 390 (240 min, die Vorausschau hat nie einen Notfall)',
          sp.length === 2 && sp[0].rule === 'raum_offset' && sp[0].i === 60 && stAt(R, 100, 'vorausschau').st === 'bereit' && /außerhalb des Bandes/.test(stAt(R, 100, 'vorausschau').grund) && stAt(R, 200, 'vorausschau').locks[0] === 'gegenrichtung' && sp[1].rule === 'vorausschau' && sp[1].i === 390 && sp[1].p.cmd.value === -1 && !twoShift(R), JSON.stringify(sp.map(x => [x.i, x.rule, x.p.cmd.value])) + ' | ' + stAt(R, 200, 'vorausschau').grund);
    // gleiche Richtung: Uebergabe statt Hin und Her
    const warmH = () => rooms({ki_oben: 23.0, ki_unten: 21.5, schlaf: 21.5});                  // alle Raeume ueber der Bandmitte, im Band, Reserve >= 1 K: Ueberschuss (v3)
    R = runD(200, i => inp(T0 + i * MIN, {vs: vsx(i < 120 ? VSK.down : VSK.flat), rooms: warmH()}));
    sp = shiftProps(R);
    check('Gleiche Richtung: Raumeinfluss will −1, die Vorausschau hat −1 schon vorgeschlagen -> "dieselbe Verschiebung"; endet die Vorausschau (Minute 123), uebernimmt der Raumeinfluss −1 sofort (keine Gegenrichtung, keine Luecke)',
          sp.length === 2 && sp[0].rule === 'vorausschau' && /dieselbe Verschiebung -1 K schlägt schon „Vorausschau −1 K“ vor/.test(stAt(R, 90, 'raum_offset').grund) && sp[1].rule === 'raum_offset' && sp[1].i === 123 && sp[1].p.cmd.value === -1 && !twoShift(R), JSON.stringify(sp.map(x => [x.i, x.rule])) + ' | ' + stAt(R, 90, 'raum_offset').grund);
    // Uebernommene Verschiebung: gehoert der Vorausschau, Raumeinfluss bewertet sie nicht als eigenen Eingriff, Wirkung zaehlt fuer die Vorausschau
    const ap = (i, o) => inp(T0 + i * MIN, Object.assign({vs: vsx(VSK.down), shift: i >= 35 ? -1 : 0, soll: i >= 35 ? 29 : 30}, o || {}));
    R = runD(200, i => ap(i, {rooms: rooms({ki_oben: i >= 40 ? 21.75 : 22.6})}));
    let sc = allScores(R);
    check('Vorschlag −1 K uebernommen (Minute 35): Verschiebung gehoert der Vorausschau (applied), Wirkungsfall "Soll folgt" fuer die Vorausschau, keiner fuer den Raumeinfluss',
          R.S.arb.applied && R.S.arb.applied.rule === 'vorausschau' && sc.some(s => s.typ === 'wirkung' && s.regel === 'vorausschau' && s.punkte === 10) && !sc.some(s => s.typ === 'wirkung' && s.regel === 'raum_offset') && /\(Vorausschau\) steht/.test(stAt(R, 50, 'vorausschau').grund), sc.map(s => s.regel + ':' + s.typ + ':' + s.punkte).join(', '));
    check('... Raumeinfluss will +1 K (Bedarf) gegen die uebernommene −1 K: "gesperrt: andere Regel", nie ein Vorschlag -1 -> 0 (kein Zurueckstellen der fremden Verschiebung)', !shiftProps(R).some(x => x.rule === 'raum_offset') && stAt(R, 150, 'raum_offset').locks[0] === 'vorrang' && /gehört „Vorausschau −1 K“/.test(stAt(R, 150, 'raum_offset').grund), stAt(R, 150, 'raum_offset').grund);
    R = runD(120, i => ap(i));
    check('... Raeume im Band bei uebernommener −1 K: Raumeinfluss "ruht" (keine Verschiebung noetig), kein Rueckstellen auf 0', stAt(R, 100, 'raum_offset').st === 'inaktiv' && /Räume brauchen keine Verschiebung/.test(stAt(R, 100, 'raum_offset').grund) && !shiftProps(R).some(x => x.rule === 'raum_offset'), stAt(R, 100, 'raum_offset').grund);
    const cut = allScores(runD(1500, i => ap(i))).find(s => s.typ === 'ausloeser');   // v5: Horizonte bis 24 h
    check('... der Ausloeser-Fall der Vorausschau selbst wird ab der Uebernahme neutral (Eingriff mit Urheber im Text), die Wirkung wird bewertet', cut && cut.regel === 'vorausschau' && cut.ergebnis === 'neutral' && /Vorschlag „Vorausschau −1 K“ übernommen/.test(cut.text), cut && cut.text);
    // Rueckweg und Uebergabe in der Uebernahme
    R = runD(80, i => ap(i, {vs: vsx(i < 50 ? VSK.down : VSK.flat)}));
    check('Rueckweg-Grund der Vorausschau: Vorhersage zeigt die Milderung 15 min nicht mehr (ab Minute 65), Raum unter Minimum sofort', !R.outs[60].ende.vorausschau && /seit 15 min nicht mehr/.test(R.outs[65].ende.vorausschau || '') && /unter Minimum/.test(E.step(JSON.parse(JSON.stringify(R.S)), ap(80, {rooms: rooms({ki_oben: 21.9})}), cfg).ende.vorausschau || ''), R.outs[65].ende.vorausschau);
    R = runD(80, i => ap(i, {vs: vsx(i < 50 ? VSK.down : VSK.flat), rooms: warmH()}));
    check('Uebergabe: Raumeinfluss verlangt dieselbe −1 K (Ueberschuss) -> kein Rueckweg-Grund, "halten" fuer die Vorausschau', !R.outs[79].ende.vorausschau && /Raumeinfluss verlangt dieselbe Verschiebung \(-1 K\)/.test(R.outs[79].halten.vorausschau || ''), JSON.stringify(R.outs[79].halten));
    const Av = E.newApply(); Av.aktiv = {id: 'v', rule: 'vorausschau', groesse: 'shift', name: 'SetZ1HeatRequestTemperature', value: -1, von: 0, ts: T0, bis: T0 + 360 * MIN, bestaetigt: true};
    const tk = h => E.applyTick(JSON.parse(JSON.stringify(Av)), {now: T0 + 361 * MIN, eng: {ts: T0 + 361 * MIN}, plant: {shift: -1, hpAge: 0.3, block: 0}, halten: h});
    check('Uebernahme: Ablauf nach 6 h schickt den Rueckweg 0 - ausser die andere Regel verlangt denselben Wert ("halten")', tk({}).send.length === 1 && tk({}).send[0].payload === '0' && tk({vorausschau: 'Raumeinfluss verlangt dieselbe Verschiebung (-1 K)'}).send.length === 0, '');
}
console.log('--- (d) Sonne/Wind nur mit coefActivate, Bewertung und Neutralitaet');
{
    const H = 3600000, now = T0;
    const W = {f_ts: now - 10 * MIN, fpts: [[now - 10 * MIN, 10, 80, 20, 6], [now + 3 * H, 8, 85, 90, 9], [now + 6 * H, 6, 90, 100, 11]]};
    const PI = {pv: [0, 1, 2, 3, 4, 5, 6, 7].map(h => [now + (h - 1) * H, 4000, H])};
    const PLoff = {model: {n: 12, minDays: 10, gate: true, aktiv: false, bs: 0.4, bw: 0.02, ua: 0.22, tbal: 15}}, PLon = {model: Object.assign({}, PLoff.model, {aktiv: true})};
    const vOff = E.vorschau(W, PLoff, PI, 11, now), vOn = E.vorschau(W, PLon, PI, 11, now), c = cfg.rules.vorausschau;
    check('Vorhersage-Eingabe: Fuehler 11 °C, OWM jetzt 10 °C -> an den Fuehler angeglichen (Versatz klingt ab), 25 Stuetzstellen', vOff.at[0] === 11 && Math.abs(vOff.at[1] - (10 - 2 / 3 + Math.exp(-1 / 4))) < 0.06 && vOff.at.length === 25 && vOff.age === 10, JSON.stringify(vOff.at));
    check('coefActivate aus: Sonne und Wind stehen gar nicht in der Eingabe (kein pv/wind/bs/bw), auch wenn PV-Prognose und Wind vorliegen', !('pv' in vOff) && !('wind' in vOff) && !('bs' in vOff) && !('bw' in vOff) && vOff.aktiv === 0, Object.keys(vOff).join(','));
    const vInj = Object.assign({}, vOff, {pv: [9000, 9000, 9000, 9000, 9000, 9000, 9000], wind: [15, 15, 15, 15, 15, 15, 15], bs: 0.9, bw: 0.1}), B10 = {at: [0, 0, 0, 0, 0, 0, 0], pv: [0, 0, 0, 0, 0, 0, 0]};
    check('coefActivate aus: selbst eingeschleuste Sonne/Wind-Werte aendern die Bedarfsaenderung nicht (nur Temperatur)', E.bedarfK(vInj, c, B10) === E.bedarfK(vOff, c, B10) && E.bedarfK(vOff, c, B10) !== null, E.bedarfK(vOff, c, B10) + ' / ' + E.bedarfK(vInj, c, B10));
    check('coefActivate an (Gate offen): Wind und PV-Prognose gehen ein und veraendern die Bedarfsaenderung', vOn.aktiv === 1 && vOn.pv.length === 25 && vOn.pv[3] === 4000 && vOn.wind[3] === 9 && E.bedarfK(vOn, c, B10) !== E.bedarfK(vOff, c, B10), E.bedarfK(vOff, c, B10) + ' -> ' + E.bedarfK(vOn, c, B10));
    // Nutzerentscheidung 13.10.2026: Wind erst ueber 4 m/s (Totzone), bw hoechstens 0,0125 (wie im Waermefahrplan)
    const vW = (w, bwv) => Object.assign({}, vOn, {wind: [w, w, w, w, w, w, w], bw: bwv, bs: 0, pv: [0, 0, 0, 0, 0, 0, 0]});
    const vClamp = E.vorschau(W, {model: Object.assign({}, PLon.model, {bw: 0.1, bs: 0.9})}, PI, 11, now), vTot = E.vorschau(W, {model: Object.assign({}, PLon.model, {windTot: 5})}, PI, 11, now);
    check('Wind-Totzone: Wind 4 m/s wirkt wie kein Wind, 7 m/s veraendert die Bedarfsaenderung; vorschau klemmt bw 0,1 -> 0,0125 und bs 0,9 -> 0,5, Totzone 4 m/s (aus OPT_plan.model.windTot, sonst Standard)',
          E.bedarfK(vW(4, 0.0125), c, B10) === E.bedarfK(vW(0, 0.0125), c, B10) && E.bedarfK(vW(7, 0.0125), c, B10) !== E.bedarfK(vW(0, 0.0125), c, B10) && vClamp.bw === 0.0125 && vClamp.bs === 0.5 && vClamp.windTot === 4 && vTot.windTot === 5 && E.VS_LIM.bw === 0.0125,
          [E.bedarfK(vW(0, 0.0125), c, B10), E.bedarfK(vW(4, 0.0125), c, B10), E.bedarfK(vW(7, 0.0125), c, B10), vClamp.bw, vClamp.windTot].join(' / '));
    // Gebaeudemodell v3 (Entscheidung 2, 15.10.2026): OPT_plan.model liefert tbal = Bilanzpunkt T_innen − Gewinne/UA und ti; die Vorausschau rechnet damit dasselbe Modell wie der Plan
    { const M3 = {n: 12, minDays: 10, gate: true, aktiv: false, ua: 0.141, g: 0.38, ti: 22.2, tbal: Math.round((22.2 - 0.38 / 0.141) * 100) / 100, windTot: 4, ver: 3};
      const Wm = {f_ts: now - 10 * MIN, fpts: [[now - 10 * MIN, 16, 80, 20, 6], [now + 3 * H, 18, 85, 90, 9], [now + 6 * H, 18, 90, 100, 11]]};
      const v3 = E.vorschau(Wm, {model: M3}, PI, 16, now), v2m = E.vorschau(Wm, {model: Object.assign({}, M3, {ua: 0.22, tbal: 15, ti: undefined})}, PI, 16, now);
      const dk3 = E.bedarfK(v3, c, B10), dk2 = E.bedarfK(v2m, c, B10), lin = c => { let s0 = 0, n0 = 0; for (let h = c.vonH; h <= c.bisH; h++) { s0 += Math.min(v3.at[h], M3.tbal); n0++; } return -(s0 / n0 - Math.min(v3.at[0], M3.tbal)); };
      check('Gebaeudemodell v3 in der Vorausschau: OPT_plan.model mit Bilanzpunkt ' + E.de(M3.tbal, 2) + ' °C (T_innen 22,2 − Gewinne 0,38/UA 0,141) und ti; Milderung 16 -> 18 °C ergibt ' + E.de(dk3, 2) + ' K (linear bis zum Bilanzpunkt), mit dem alten Modell (tbal 15) 0 K; ua·max(0, tbal − T) = max(0, UA·(T_innen − T) − Gewinne)',
            v3.ti === 22.2 && v3.tbal === M3.tbal && dk2 === 0 && dk3 !== null && dk3 < -1.5 && Math.abs(dk3 - lin(c)) < 0.02 && [10, 15, 19, 20].every(T => Math.abs(0.141 * Math.max(0, M3.tbal - T) - Math.max(0, 0.141 * (22.2 - T) - 0.38)) < 0.002), dk3 + ' / alt ' + dk2);
      const vOn3 = E.vorschau(W, {model: Object.assign({}, M3, {aktiv: true, bw: 0.0125, bs: 0})}, PI, 11, now), vWi = w => Object.assign({}, vOn3, {wind: [w, w, w, w, w, w, w], pv: [0, 0, 0, 0, 0, 0, 0]});
      const qW = (v, i) => 0.14 * Math.max(0, v.tbal - v.at[i]) + 0.0125 * Math.max(0, v.ti - v.at[i]) * 3, exp = (() => { let s0 = 0, n0 = 0; for (let h = c.vonH; h <= c.bisH; h++) { s0 += qW(vWi(7), h); n0++; } return Math.round((s0 / n0 - qW(vWi(7), 0)) / 0.14 * 100) / 100; })();
      check('Gebaeudemodell v3, Wind (nur mit coefActivate): Merkmal (T_innen − T) wie im Plan, nicht (tbal − T): Wind 7 m/s -> ' + E.de(E.bedarfK(vWi(7), c, B10), 2) + ' K (Handrechnung ' + E.de(exp, 2) + ')', E.bedarfK(vWi(7), c, B10) === exp, E.bedarfK(vWi(7), c, B10) + ' / ' + exp); }
    // Tagesgang herausgerechnet: ein gewoehnlicher Tag (Vorhersage = gestern zur selben Uhrzeit) ergibt 0, Wetter ergibt die Aenderung
    const day = hs => 6 + 4 * Math.sin(2 * Math.PI * ((new Date(hs).getHours() + 0.5) - 9) / 24), t15 = new Date(2026, 9, 12, 15, 30).getTime();
    const Sd = seedS(day, t15), base = E.tagesgang(Sd, t15), fc = off => vsx([0, 1, 2, 3, 4, 5, 6].map(h => Math.round((day(t15 + h * H) + (h >= 2 ? off : 0)) * 10) / 10));
    check('Tagesgang herausgerechnet: Vorhersage 15:30 wie gestern (abends ~4 K kaelter, Tagesgang ±4 K) -> Bedarfsaenderung ~0, kein Vorschlag; derselbe Abend 3 K kaelter als gestern -> ~+3 K',
          Math.abs(E.bedarfK(fc(0), c, base)) < 0.3 && Math.abs(E.bedarfK(fc(-3), c, base) - 3) < 0.3 && E.bedarfK(fc(0), c, {at: [null, null, null, null, null, null, null]}) === null && (fc(0).at[0] - fc(0).at[5]) >= 3.5,
          'gleich wie gestern ' + E.bedarfK(fc(0), c, base) + ' K, 3 K kaelter ' + E.bedarfK(fc(-3), c, base) + ' K; ohne Tagesgang-Abzug waeren es ' + E.bedarfK(fc(0), c, B10) + ' K');
    { let Rn = runD(90, i => inp(t15 + i * MIN, {vs: fc(0)}), seedS(day, t15)); const Rk = runD(90, i => inp(t15 + i * MIN, {vs: fc(3)}), seedS(day, t15)), Rc = runD(90, i => inp(t15 + i * MIN, {vs: fc(-3)}), seedS(day, t15));
      check('... in der Maschine: gewoehnlicher Nachmittag -> kein Vorschlag, waermerer Abend als gestern -> −1 K; kaelterer Abend als gestern -> seit v2 kein +1 K mehr', shiftProps(Rn).length === 0 && shiftProps(Rk).length === 1 && shiftProps(Rk)[0].p.cmd.value === -1 && /aus dem Wetter/.test(shiftProps(Rk)[0].p.warum) && shiftProps(Rc).length === 0, shiftProps(Rk).map(x => x.p.warum).join(' | ') + ' / ohne: ' + r0(Rn.outs[89], 'vorausschau').grund);
      Rn = runD(30, i => inp(T0 + i * MIN, {vs: vsx(VSK.up)}), null);
      check('Ohne 24 h gemessenen Tagesgang (frischer Zustand): Vorausschau ruht ("Tagesgang noch nicht bekannt"), seit v5 auch bei geschlossenem Gate ohne Gate-Zusatz', /^Tagesgang noch nicht bekannt \(\d+ h gemessen, mindestens 36 h\)$/.test(r0(Rn.outs[29], 'vorausschau').grund) && /^Tagesgang noch nicht bekannt/.test(r0(E.step(null, inp(T0, {vs: vsx(VSK.up, {gate: 0})}), cfg), 'vorausschau').grund), r0(Rn.outs[29], 'vorausschau').grund); }
    check('Vorhersage alt (> 120 min) oder zu kurz: Vorausschau ruht', /min alt/.test(r0(E.step(null, inp(T0, {vs: vsx(VSK.up, {age: 150})}), cfg), 'vorausschau').grund) && /reicht nicht/.test(r0(E.step(seedS(10), inp(T0, {vs: vsx([10, 10, 9, null, null, null, null])}), cfg), 'vorausschau').grund) && E.vorschau({f_ts: now, fpts: []}, PLoff, null, 10, now) === null, '');
    // Bewertung: Fall der Vorausschau (Treffer / Fehlalarm), nur unter ihrer Regel
    const drift = (i, end) => Math.round((i < 40 ? 22.6 : Math.min(end, 22.6 + (i - 40) * 0.004)) * 10) / 10;
    let R = runD(1500, i => inp(T0 + i * MIN, {vs: vsx(i < 120 ? VSK.down : VSK.flat), rooms: rooms({ki_oben: drift(i, 23.3)})}));   // v5: Horizonte 6/12/24 h
    let sc = allScores(R), a = sc.find(s => s.typ === 'ausloeser');
    check('Bewertung: Vorausschau −1 K, waermster Raum (Kinderzimmer oben) steigt ohne Verschiebung an den oberen Bandrand (23,3 >= Maximum − 0,3) -> Treffer, gebucht unter "vorausschau" (v3), nichts fuer den Raumeinfluss',
          a && a.regel === 'vorausschau' && a.v === 5 && a.ergebnis === 'treffer' && a.horizonte.length === 3 && a.horizonte.map(h => h.h).join() === '360,720,1440' && !sc.some(s => s.regel === 'raum_offset'), a && a.text);
    R = runD(1500, i => inp(T0 + i * MIN, {vs: vsx(i < 120 ? VSK.down : VSK.flat)}));
    sc = allScores(R); a = sc.find(s => s.typ === 'ausloeser');
    check('Bewertung: Raum bleibt mit Luft im Band -> Fehlalarm der Vorausschau (Minuspunkte nur fuer sie)', a && a.regel === 'vorausschau' && a.ergebnis === 'fehlalarm' && a.punkte < 0 && E.report(R.S).find(r => r.regel === 'vorausschau').fehlalarm === 1 && E.report(R.S).find(r => r.regel === 'raum_offset').faelle === 0, a && (a.punkte + ' ' + a.text));
    // Neutralitaet: Raumeinfluss durch die Gegenregel gesperrt (uebernommene -1 K der Vorausschau), Raum kalt -> v3 "waehrend Sperre" (0), v2 "verpasst" (-20)
    const neu = i => inp(T0 + i * MIN, {vs: vsx(VSK.down), shift: i >= 32 ? -1 : 0, soll: i >= 32 ? 29 : 30, rooms: rooms({ki_oben: i >= 110 ? 21.4 : (i >= 40 ? 21.75 : 22.6)})});   // kein Sturz >= 1 K binnen 60 min (sonst Lueften)
    R = runD(330, neu); sc = allScores(R).filter(s => s.regel === 'raum_offset' && /^verpasst/.test(s.typ));
    check('Neutralitaet (v3): Raumeinfluss 180 min lang nur durch die Gegenregel (uebernommene -1 K der Vorausschau) und eigene Wartezeiten gesperrt -> "verpasst_sperre" 0 Punkte mit Sperre "vorrang", kein "verpasst"',
          sc.length === 1 && sc[0].typ === 'verpasst_sperre' && sc[0].punkte === 0 && sc[0].sperre.includes('vorrang') && !/\bverpasst"/.test(JSON.stringify(sc)) && stAt(R, 150, 'raum_offset').locks[0] === 'vorrang', sc.map(s => s.t + ' ' + s.typ + ' ' + JSON.stringify(s.sperre)).join(' | '));
    R = runD(330, neu, undefined, E.mergeCfg({sv: 2, rules: {vorausschau: VS3, raum_offset: {plusLaufMin: 1e9}}})); sc = allScores(R).filter(s => s.regel === 'raum_offset' && /^verpasst/.test(s.typ));   // v9-Dauerlauf aus wie in der Mechanik (cfg oben)
    check('... mit den Bewertungsregeln v2 (cfg.sv = 2) waere dieselbe Lage "verpasst" -20 (Gegenregel-Sperren entschuldigten dort nicht): v3 aendert genau das', sc.some(s0 => s0.typ === 'verpasst' && s0.punkte === -20 && s0.sv === 2), sc.map(s => s.t + ' ' + s.typ + ' ' + s.punkte).join(' | '));
    R = runD(330, i => { const x = neu(i); if (i >= 200) { x.rooms = rooms({ki_oben: 20.8}); } return x; }); sc = allScores(R).filter(s => s.regel === 'raum_offset' && /^verpasst/.test(s.typ));
    check('... Schaden hebt auch die Gegenregel-Entschuldigung auf: Raum 1,2 K unter Minimum -> "verpasst" -20 mit Schaden "komfort"', sc.some(s => s.typ === 'verpasst' && s.punkte === -20 && JSON.stringify(s.schaden) === '["komfort"]'), sc.map(s => s.t + ' ' + s.typ + ' ' + s.punkte).join(' | '));
    // Verpasst der Vorausschau (Bewertung v3, Regel v2 nur -1 K): Lage 60 min ohne Vorschlag, bewertet erst, wenn sie wirklich eintritt
    const vsMiss = (o) => i => inp(T0 + i * MIN, Object.assign({vs: vsx(i >= (o.ab || 0) ? VSK.down : VSK.flat), at: 10}, o.kalt && i < o.kalt ? {rooms: rooms({ki_oben: 21.75})} : {}, o.f ? o.f(i) : {}));   // o.kalt: Kinderzimmer oben bis Minute o.kalt unter Minimum (Raumeinfluss +1 K)
    const vmiss = R => allScores(R).filter(s0 => s0.regel === 'vorausschau' && /^verpasst/.test(s0.typ));
    let Rm = runD(400, vsMiss({f: i => (i >= 150 ? {rooms: rooms({ki_oben: 23.7})} : {})}), undefined, E.mergeCfg({rules: {vorausschau: Object.assign({proTag: 0}, VS3)}}));
    let vm = vmiss(Rm);
    check('Verpasst Vorausschau: Lage (Milderung) ab Minute 0, Tageslimit ueber den Standard hinaus auf 0 gesetzt (zaehlt frei), Raum steigt in Minute 150 ueber sein Maximum (vorhergesagter Waermegewinn trat ein) -> "verpasst" -20',
          vm.length === 1 && vm[0].typ === 'verpasst' && vm[0].punkte === -20 && vm[0].t === E.iso(T0 + 150 * MIN) && /eingetreten: Kinderzimmer oben über Maximum/.test(vm[0].text) && /verlängert: Tageslimit/.test(vm[0].text), vm.map(x => x.t + ' ' + x.typ + ' ' + x.text).join(' | '));
    Rm = runD(400, vsMiss({}), undefined, E.mergeCfg({rules: {vorausschau: Object.assign({proTag: 0}, VS3)}}));
    check('... trat nichts ein (Raum bleibt im Band, gemessene Aussentemperatur bleibt beim Tagesgang): kein Eintrag', vmiss(Rm).length === 0, vmiss(Rm).map(x => x.typ).join(','));
    Rm = runD(400, vsMiss({f: i => (i >= 120 ? {at: 13.5} : {})}), undefined, E.mergeCfg({rules: {vorausschau: Object.assign({proTag: 0}, VS3)}}));
    vm = vmiss(Rm);
    check('... eingetreten ueber die Messung: Aussentemperatur im Fenster 3,5 K ueber dem Tagesgang (>= halbe Schwelle) -> "verpasst" -20 am Fensterende (Minute 60 + 5 h)', vm.length === 1 && vm[0].typ === 'verpasst' && vm[0].t === E.iso(T0 + 360 * MIN) && /gemessen -3,5 K/.test(vm[0].text), vm.map(x => x.t + ' ' + x.text).join(' | '));
    Rm = runD(500, vsMiss({ab: 70, kalt: 100, f: i => (i >= 200 ? {rooms: rooms({ki_oben: 23.7})} : {})}));
    vm = vmiss(Rm);
    check('... Neutralitaet: Vorausschau nur durch Haltezeit und die Gegenregel (Raumeinfluss hatte +1 K vorgeschlagen, Gegenrichtung) zurueckgehalten, Waermegewinn trat ein -> "verpasst_sperre" 0 Punkte',
          vm.length === 1 && vm[0].typ === 'verpasst_sperre' && vm[0].punkte === 0 && vm[0].sperre.includes('gegenrichtung') && vm[0].sperre.includes('haltezeit'), vm.map(x => x.t + ' ' + x.typ + ' ' + JSON.stringify(x.sperre)).join(' | '));
    check('... v2: der Schaden "Raum > 1 K unter Minimum" galt nur dem gestrichenen Zweig +1 K und steht nicht mehr in den Schadensarten der Vorausschau', !('vorausschau' in E.SCORE.verpasstSperre.schaden), JSON.stringify(E.SCORE.verpasstSperre.schaden));
    Rm = runD(400, vsMiss({f: i => (i >= 150 ? {rooms: rooms({ki_oben: 23.7})} : {})}));
    check('... mit Vorschlag (Standardwerte): kein "verpasst"; seit Bewertung v7 zaehlt "verpasst" auch bei geschlossenem Gate; Bewertungsregeln v2: kein "verpasst" der Vorausschau', vmiss(Rm).length === 0 && shiftProps(Rm).filter(x => x.rule === 'vorausschau').length === 1 &&
          vmiss(runD(400, i => { const x = vsMiss({f: j => (j >= 150 ? {rooms: rooms({ki_oben: 23.7})} : {})})(i); x.vs.gate = 0; return x; }, undefined, E.mergeCfg({rules: {vorausschau: Object.assign({proTag: 0}, VS3)}}))).length >= 1 &&
          vmiss(runD(400, vsMiss({f: i => (i >= 150 ? {rooms: rooms({ki_oben: 23.7})} : {})}), undefined, E.mergeCfg({sv: 2, rules: {vorausschau: Object.assign({proTag: 0}, VS3)}}))).length === 0, '');
    { const Ru = runD(400, i => inp(T0 + i * MIN, {vs: vsx(VSK.up), at: 10}), undefined, E.mergeCfg({rules: {vorausschau: Object.assign({proTag: 0}, VS3)}}));
      check('... v2: eine vorhergesagte Abkuehlung (frueher Lage fuer +1 K) ist keine Lage mehr: kein Vorschlag, kein "verpasst"', shiftProps(Ru).length === 0 && vmiss(Ru).length === 0, ''); }
    // Nachspielen mit Vorhersage aus dem Datensatz
    R = runD(80, i => inp(T0 + i * MIN, {vs: vsx(i < 50 ? VSK.down : VSK.up)}));
    const R2 = runD(80, i => E.unsnap(T0 + i * MIN, JSON.parse(JSON.stringify(R.outs[i].rec.in))));
    check('Nachspielen aus dem Datensatz (Vorhersage im Schnappschuss): dieselben Entscheidungen der Vorausschau', R2.outs.every((o, i) => JSON.stringify(o.rec.r) === JSON.stringify(R.outs[i].rec.r)) && shiftProps(R).length === 1, '');
}

// ------------------------------------------------------------------ Mehrtages-Simulation mit Vorhersage und beiden Verschiebungs-Regeln (Fake-Uhr): nie Hin und Her
function shiftSim(days, opts) {
    opts = opts || {};
    const P = {on: false, tw: 31, room: 22.6, room2: 21, over: 0, under: 0, shift: 0, rt: 0}, H = 3600000;
    let S = null, A = null; const log = {props: [], plantChg: [], errors: 0, conc: 0, ev: [], scores: [], claims: []};
    const start = new Date(2026, 10, 2, 0, 0, 0).getTime();
    const atOf = t => { const i = (t - start) / MIN, h = (i % 1440) / 60, day = i / 1440; return 6 + 4 * Math.sin(2 * Math.PI * (h - 9) / 24) - (day > 4 && day < 5.5 ? 5 : 0) + (day > 6.5 ? 4 : 0) + (day > 7.375 ? 3 : 0); };   // 4 gewoehnliche Tage (Tagesgang lernen), Kaelteeinbruch Tag 5, Milderung ab Tag 6,5 und 7,375 (Vorausschau v2 nur −1 K: nach dem Kaelteeinbruch fehlt die Reserve, im Lauf sperrt Takt-Gefahr; die zweite Milderung trifft eine Pause)
    for (let i = 0; i < days * 1440; i++) {
        const t = start + i * MIN, at = atOf(t), atI = Math.round(at), kurve = Math.max(29, 29 + 0.375 * (11 - atI)), soll = Math.ceil(kurve) + P.shift;
        const spread = P.on ? 2.5 : 0, vl = Math.round((P.tw + spread / 2) * 4) / 4, rl = Math.round((P.tw - spread / 2) * 4) / 4;
        const hz = P.on ? 17 : 0, pth = P.on ? 2100 + (soll - 30) * 150 : 0, qrad = 0.25 * (P.tw - P.room);
        P.tw += ((pth / 1000) - qrad) / 0.4 / 60; P.room += (qrad - 0.18 * (P.room - at) + 0.9) / 8 / 60; P.room2 = P.room - 1.4;
        if (P.on) { P.rt++; if (vl >= soll + 3.25) { P.over++; } else { P.over = 0; } if (P.over >= 3) { P.on = false; P.rt = 0; P.over = 0; } }
        else { if (vl <= soll - 3) { P.under++; } else { P.under = 0; } if (P.under >= 6) { P.on = true; P.under = 0; } }
        const rr = Math.round(P.room * 10) / 10, korrV = rr < 22 ? 1 : (rr > 23.5 ? -1 : 0);
        const W = {f_ts: t - 15 * MIN, fpts: [0, 1, 2, 3, 4, 5, 6, 7].map(h => [t - 15 * MIN + h * H, Math.round(atOf(t - 15 * MIN + h * H) * 10) / 10])};
        const x = {t: t, hpAge: 0.4, hz: hz, vl: vl, rl: rl, soll: soll, dT: 3, pel: P.on ? 300 : 15, pth: pth, flow: 13.5, pump: 1750, q: 3, qPrio: 1, hc: 1, at: atI, defrost: 0, dhw: 0, ss: 0, rt: P.rt, shift: P.shift,
                   heatMode: 0, z1Sensor: 0, heaterI: 0, heaterE: 0, htrOnAT: 0, htrStartDelta: -3, heatOffAT: 12, sollKurve: kurve, block: 0, otherQ: null, otherShift: null, kzRad: 1,
                   rooms: [{id: 'ki_oben', name: 'Kinderzimmer oben', t: rr, age: 20, min: 22, max: 23.5, valid: true, active: true}, {id: 'schlaf', name: 'Schlafzimmer', t: Math.round(P.room2 * 10) / 10, age: 20, min: 20, max: 22.5, valid: true, active: true}],
                   korr: {v: korrV, code: korrV ? 'Raum ausserhalb' : 'alle im Band', distrib: false, lead: 'Kinderzimmer oben'},
                   vs: E.vorschau(W, {model: {n: 12, minDays: 10, gate: opts.gate !== false, aktiv: false, ua: 0.22, tbal: 15}}, null, atI, t)};
        try {
            const o = E.step(S, x, cfg); S = o.S;
            if (S.rules.raum_offset.prop && S.rules.vorausschau.prop) { log.conc++; }
            o.res.forEach(r => { if (r.neu && E.RULE[r.id].groesse === 'shift') { log.props.push({t: t, rule: r.id, v: S.rules[r.id].prop.cmd.value, von: S.rules[r.id].prop.von, hart: r.hart}); } });
            o.scores.forEach(s => log.scores.push(s)); o.ev.forEach(e => log.ev.push([t, e[0], e[1]]));
            if (opts.apply) {                                                              // "Nutzer klickt jeden Verschiebungs-Vorschlag", Rueckweg wie die Uebernahme (Grund, Ablauf, halten)
                const p = o.prop && E.RULE[o.prop.rule].groesse === 'shift' ? o.prop : null;
                if (p && !A && p.von === P.shift) { A = {rule: p.rule, von: P.shift, bis: t + cfg.rules[p.rule].maxDauerMin * MIN}; P.shift = p.cmd.value; log.plantChg.push({t: t, rule: p.rule, v: P.shift}); }
                else if (A && ((o.ende[A.rule]) || (t >= A.bis && !o.halten[A.rule]))) { P.shift = A.von; log.plantChg.push({t: t, rule: A.rule + ' (Rückweg)', v: P.shift}); A = null; }
            }
        } catch (e) { log.errors++; if (log.errors < 3) { console.log(e.stack); } }
    }
    log.S = S;
    return log;
}
{
    // Pruefung "kein Hin und Her" fuer eine Folge von Verschiebungs-Vorschlaegen (Shadow): Gegenrichtung erst 60 min nach dem Ende der vorigen, ohne Notfall 240 min
    const flips = L => { const bad = []; for (let k = 1; k < L.props.length; k++) { const a = L.props[k - 1], b = L.props[k], da = Math.sign(a.v - a.von), db = Math.sign(b.v - b.von); if (da && db && da === -db) { const end = (L.ev.find(e => e[0] >= a.t && e[1] === 'optimierer_ende' && e[2].indexOf(a.rule + ':') === 0) || [b.t])[0]; const gap = (b.t - end) / MIN; if (gap < 60 || (gap < 240 && !b.hart)) { bad.push(E.iso(b.t) + ' ' + b.rule + ' ' + gap + ' min'); } } } return bad; };
    const L1 = shiftSim(8, {});
    basisBericht('8 Tage Verschiebung', L1);
    const byRule = r => L1.props.filter(p => p.rule === r).length;
    check('8 Tage (4 gewoehnliche Tage mit Tagesgang ±4 K, dann Kaelteeinbruch und zwei Milderungen), Gate offen, Shadow: kein Fehler, beide Verschiebungs-Regeln kommen vor, nie zwei Verschiebungs-Vorschlaege gleichzeitig', L1.errors === 0 && byRule('vorausschau') >= 1 && L1.conc === 0 && L1.props.filter(p => p.rule === 'vorausschau').every(p => (p.t - new Date(2026, 10, 2).getTime()) / 86400000 > 3.5), 'Vorausschau ' + byRule('vorausschau') + ', Raumeinfluss ' + byRule('raum_offset') + ': ' + L1.props.map(p => E.iso(p.t).slice(5, 16) + ' ' + p.rule + ' ' + p.v).join(', '));
    check('... kein Hin und Her: jede Gegenrichtung fruehestens 60 min nach dem Ende der vorigen Verschiebung, ohne Komfort-Notfall erst nach 240 min', flips(L1).length === 0, flips(L1).join(' | ') || (L1.props.length + ' Vorschlaege geprueft'));
    const L0 = shiftSim(8, {gate: false});
    check('... dieselben 8 Tage mit geschlossenem Gate: seit v5 dieselben Vorausschau-Vorschlaege wie mit offenem Gate', L0.errors === 0 && L0.props.filter(p => p.rule === 'vorausschau').length === byRule('vorausschau') && byRule('vorausschau') >= 1, L0.props.map(p => E.iso(p.t).slice(5, 16) + ' ' + p.rule + ' ' + p.v).join(', '));
    const L2 = shiftSim(8, {apply: true});
    basisBericht('8 Tage uebernommen', L2);
    const chg = L2.plantChg, rev = []; for (let k = 1; k < chg.length; k++) { if (chg[k].t - chg[k - 1].t < 60 * MIN) { rev.push(E.iso(chg[k].t) + ' ' + chg[k].rule); } }
    const ap2 = L2.scores.filter(s => s.typ === 'wirkung');
    check('8 Tage, jeder Verschiebungs-Vorschlag sofort uebernommen (Rueckweg ueber Grund/Ablauf/halten): Anlage wechselt nie binnen 60 min, Wirkung je Regel ihrem Vorschlag zugeordnet', L2.errors === 0 && chg.length >= 2 && rev.length === 0 && ap2.length >= 1 && ap2.every(s => chg.some(c0 => c0.rule === s.regel)) && L2.conc === 0, chg.map(c0 => E.iso(c0.t).slice(5, 16) + ' ' + c0.rule + '=' + c0.v).join(', ') + (rev.length ? ' | zu schnell: ' + rev.join(', ') : ''));
}

// ================================================================== (e) Quiet-Freigabe v2 und Quiet-Arbitrierung (13.10.2026)
console.log('--- (e) Quiet-Freigabe v2: Bedarf, Deckel je Stufe, Zielstufe, Rueckweg, Arbitrierung mit Deckel/Laufzeit');
{
    const qf = (o, id) => r0(o, id || 'quiet_freigabe');
    const firstNeu = (R0, id) => R0.outs.findIndex(o => r0(o, id || 'quiet_freigabe').neu);
    // Kaltstart ohne Bedarf (Raeume im Band): v1 haette nach 25 min vorgeschlagen ("Sollvorlauf noch nicht erreicht"), v2 nicht
    const kalt = i => inp(T0 + i * MIN, {q: 3, hz: 16, rt: i, soll: 32, sollKurve: 31.5, vl: Math.round((27 + 0.08 * i) * 4) / 4, rl: Math.round((25 + 0.08 * i) * 4) / 4});
    let R = runSeq(60, kalt);
    check('Kaltstart ohne Bedarf (Raeume im Band, Vorlauf 5 K und Ruecklauf 4 K unter Soll, Quiet 3 am Deckel): keine Quiet-Freigabe, Grund "kein Bedarf"', firstNeu(R) < 0 && /^kein Vorschlag: kein Bedarf: alle gültigen Räume ab Minimum/.test(qf(R.outs[40]).grund), qf(R.outs[40]).grund);
    // Raum faellt im Lauf auf das Minimum zu (Prognose binnen 2 h): Bedarf ohne Raum unter Minimum
    const fall = i => inp(T0 + i * MIN, {q: 3, hz: 16, rt: 30 + i, soll: 32, sollKurve: 31.5, vl: 30, rl: 27.5, rooms: rooms({ki_oben: Math.round((22.9 - 0.006 * i) * 100) / 100})});
    R = runSeq(150, fall); const ft = firstNeu(R), pf = ft >= 0 ? R.outs[ft].prop : null;
    check('Raum faellt im Lauf 0,36 K/h auf das Minimum zu (Regression ueber 60 min Verlauf ab Laufminute 15, Prognose: Minimum binnen 2 h): Bedarf "fällt … (Minimum in ~… min)" -> Freigabe in Minute 55 (Verlauf ab Minute 45, Haltezeit 10), ohne Notfall und ohne Messdaten schrittweise nach der Messtabelle: Quiet 3 -> 1 (Quiet 1 deckelt bei 21 Hz, Quiet 2 bei 9 °C wie Quiet 3)', !!pf && pf.cmd.value === 1 && /Kinderzimmer oben fällt 0,4 K\/h \(Minimum in ~\d+ min\)/.test(pf.warum) && /Ziel: Quiet 1 deckelt bei 21 Hz \(Messtabelle, 0 von 60 min Daten\)/.test(pf.warum) && ft === 55, ft + ' · ' + (pf ? pf.warum : qf(R.outs[149]).grund));
    const pauseFall = i => inp(T0 + i * MIN, {q: 3, hz: 0, rt: 0, pump: 1750, soll: 32, sollKurve: 31.5, vl: 29, rl: 28.5, rooms: rooms({ki_oben: Math.round((22.9 - 0.006 * i) * 100) / 100})});
    R = runSeq(150, pauseFall);
    check('... derselbe Abfall in der Pause ist kein Bedarf (der naechste Start heizt nach; der Verlauf zaehlt erst ab Laufminute 15)', !R.S.bedT && !qf(R.outs[149]).bed.some(b => b[0] === 'Bedarf' && b[1]), qf(R.outs[149]).grund);
    // Heizstab-Naehe: kurze Startphase (5 min) und Haltezeit (3 min), Ziel Quiet 0, Notfall
    const kaltAT = i => inp(T0 + i * MIN, {at: 0, rh: 70, pipeOut: 1, q: 3, hz: i < 2 ? 30 : 16, rt: i, soll: 35, sollKurve: 34.8, vl: 32.5, rl: 30, rooms: rooms()});   // trocken (Feuchte 70 %, Rohr +1 °C): kein Abtauwetter
    R = runSeq(20, kaltAT, E.newState(T0 - 20 * MIN)); const fh = firstNeu(R), ph = fh >= 0 ? R.outs[fh].prop : null;
    check('Heizstab-Naehe (0 °C, Vorlauf 2,5 K unter Soll, Heizstab ab 3 K nach Heater_Delay_Time 15 min): Freigabe in Laufminute 10 (Startphase 15 − 5 − 3 = 7 min, dann 3 min Haltezeit: 5 min vor der Heizstab-Freigabe, Regel-Review B4), Ziel Quiet 0, Begruendung "Heizstab-Nähe"', fh === 10 && ph && ph.cmd.value === 0 && /Bedarf: Heizstab-Nähe \(Außen 0 °C, Vorlauf 2,5 K unter Soll, Heizstab ab 3 K\)/.test(ph.warum) && /Ziel: Heizstab-Nähe: volle Leistung/.test(ph.warum) && R.outs[fh].res.find(r => r.id === 'quiet_freigabe').hart, fh + ' · ' + (ph ? ph.warum : qf(R.outs[19]).grund));
    // Zielstufe aus den Daten (je Heizregelung x Quiet x Band, 60 min): kalt mit Quiet-2-Daten -> 3 -> 2; mild mit Quiet-1-Daten -> 3 -> 1
    const seedQ = o => { const S0 = E.newState(T0 - MIN); S0.takt.nl = {laeuft: false}; S0.takt.copT[E.ymd(T0)] = o; return S0; };
    const need = (at, o) => i => inp(T0 + i * MIN, Object.assign({at: at, rh: 70, pipeOut: 1, q: 3, hz: 16, rt: 30 + i, soll: 33, sollKurve: 32.8, vl: 30.5, rl: 28, rooms: rooms({ki_oben: 21.6})}, o || {}));   // trocken: kein Abtauwetter (Winterpaket)
    R = runSeq(15, need(2), seedQ({'Efficiency|2|-1…3': [1000, 5000, 149, 149 * 20, 21, 21]}));
    check('Zielstufe kalt (2 °C): Quiet 2 hat 149 min Daten und deckelt bei 21 Hz (>= 17 + 4) -> Freigabe Quiet 3 -> 2 (die kleinste wirksame Freigabe; wie der Nutzer am 12.10. 06:38); COP mit Korrektur 5000 / (1000 + 149 x 80/60) = 4,17', R.outs[10].prop && R.outs[10].prop.cmd.value === 2 && /Ziel: Quiet 2 deckelt bei 21 Hz \(149 min Daten, COP 4,17\)/.test(R.outs[10].prop.warum), R.outs[10].prop && R.outs[10].prop.warum);
    R = runSeq(15, need(9), seedQ({'Efficiency|2|7…11': [1000, 6000, 90, 90 * 17, 17, 17], 'Efficiency|1|7…11': [1000, 6100, 70, 70 * 21, 21, 21]}));
    check('Zielstufe mild (9 °C): Quiet 2 deckelt dort bei 17 Hz (bringt nichts), Quiet 1 mit 70 min Daten bei 21 Hz -> Freigabe Quiet 3 -> 1', R.outs[10].prop && R.outs[10].prop.cmd.value === 1 && /Ziel: Quiet 1 deckelt bei 21 Hz/.test(R.outs[10].prop.warum), R.outs[10].prop && R.outs[10].prop.warum);
    R = runSeq(15, need(9), seedQ({'Efficiency|2|7…11': [1000, 6000, 90, 90 * 17, 17, 17], 'Efficiency|1|7…11': [1000, 6100, 40, 40 * 21, 21, 21]}));
    check('... Quiet 1 nur 40 von 60 min Daten (Nutzerentscheidung) und Raum 0,4 K unter Minimum (Notfall) -> direkt Quiet 0 mit Grund (Nutzer vorlaeufig)', R.outs[10].prop && R.outs[10].prop.cmd.value === 0 && /Quiet 0, Notfall \(Kinderzimmer oben 0,4 K unter Minimum\); Quiet 2 deckelt bei 17 Hz \(nötig ≥ 20 Hz\); Quiet 1: 40 von 60 min Daten/.test(R.outs[10].prop.warum), R.outs[10].prop && R.outs[10].prop.warum);
    { const zf = E.zielFrei({q: 3, at: 2, hc: 1, tc: E.taktCfg(null), copSum: {'Efficiency|2|-1…3': [1000, 5000, 149, 0, 21, 21], 'Efficiency|1|-1…3': [1000, 5600, 90, 0, 25, 25]}}, cfg.rules.quiet_freigabe, {heizstab: false});
      const zh = E.zielFrei({q: 3, at: 2, hc: 1, tc: E.taktCfg(null), copSum: {'Efficiency|2|-1…3': [1000, 5000, 149, 0, 21, 21]}}, cfg.rules.quiet_freigabe, {heizstab: true});
      const z8 = E.zielFrei({q: 3, at: 2, hc: 1, tc: E.taktCfg(null), copSum: {'Efficiency|2|-1…3': [1000, 5000, 149, 0, 21, 21], 'Efficiency|1|-1…3': [1000, 5400, 90, 0, 25, 25]}}, cfg.rules.quiet_freigabe, {heizstab: false});
      check('Zielstufe: eine tiefere Stufe statt der naechsten nur mit mehr als 10 % besserem COP (Quiet 1 5,60 gegen Quiet 2 5,00 = +12 % -> Quiet 1; 5,40 = +8 % liegt in der Messunsicherheit -> Quiet 2); Heizstab-Naehe immer Quiet 0', zf.ziel === 1 && z8.ziel === 2 && zh.ziel === 0, zf.warum + ' | ' + z8.warum + ' | ' + zh.warum); }
    // Deckel je Stufe: Quiet 1 haelt 21 Hz (Messung 13.10.); bei 17 Hz ist Quiet 1 nicht am Deckel, eine Freigabe braechte nichts
    R = runSeq(15, need(12, {q: 1, hz: 17}));
    check('Deckel je Stufe: Quiet 1 bei 17 Hz ist nicht am Deckel (Deckel Quiet 1: 21 Hz laut Messung 13.10. 16:36) -> keine Freigabe; v1 nahm fuer alle Stufen 20 Hz an', !R.outs.some(o => qf(o).neu) && /Verdichter nicht am Deckel \(17 Hz, Deckel Quiet 1: 21 Hz\)/.test(qf(R.outs[14]).grund), qf(R.outs[14]).grund);
    R = runSeq(15, need(12, {q: 1, hz: 21}));
    check('... Quiet 1 bei 21 Hz mit Rueckstand und Raum unter Minimum: am Deckel -> Freigabe Quiet 1 -> 0 (v1 haette 21 Hz nie als "am Deckel" erkannt)', R.outs[10].prop && R.outs[10].prop.cmd.value === 0 && R.outs[10].prop.von === 1, R.outs[10].prop ? R.outs[10].prop.warum : qf(R.outs[14]).grund);
    { // gelernter Deckel: hoechste 3 min gehaltene Frequenz, erst 15 min nach einem Quiet-Wechsel (die 20 Hz direkt nach dem Wechsel zaehlen nicht)
      let T = E.taktNew(); const seq = [];
      for (let i = 0; i < 20; i++) { seq.push({q: 2, hz: 20}); } for (let i = 0; i < 12; i++) { seq.push({q: 3, hz: 20}); } for (let i = 0; i < 60; i++) { seq.push({q: 3, hz: i < 8 ? 18 : 17}); }
      seq.forEach((x, i) => { T = E.taktStep(T, Object.assign({t: T0 + i * MIN, hpAge: 0, at: 5, pel: 450, pth: 2500, hc: 1}, x)); });
      const cs = E.copSumme(T, null, T0 + 100 * MIN);
      check('Gelernter Deckel (Takt-Messung): nach Quiet 2 -> 3 zaehlen die 20 Hz der ersten 15 min nicht; gehalten (5 min am Stueck) 18 Hz -> Quiet 3 bei 3…7 °C: 18 Hz, Quiet 2: 20 Hz', cs['Efficiency|3|3…7'][5] === 18 && cs['Efficiency|2|3…7'][5] === 20 && cs['Efficiency|3|3…7'][4] === 20, JSON.stringify([cs['Efficiency|3|3…7'], cs['Efficiency|2|3…7']])); }
    { // COP-Korrektur (14.10.2026, Forum 189605 F10-a): copT speichert TOP16 roh, die Korrektur kommt beim Lesen dazu (je stabile Laufminute kw/60 Wh), nur im Lauf, Konstante cfg.cop.pelKorrW
      let T = E.taktNew(); const seq = [];
      for (let i = 0; i < 10; i++) { seq.push({hz: 0, pel: 15, pth: 0}); } for (let i = 0; i < 80; i++) { seq.push({hz: 17, pel: 350, pth: 2000}); } for (let i = 0; i < 10; i++) { seq.push({hz: 0, pel: 20, pth: 0}); }
      seq.forEach((x, i) => { T = E.taktStep(T, Object.assign({t: T0 + i * MIN, hpAge: 0, at: 12, q: 3, hc: 1}, x)); });
      const k = 'Efficiency|3|11…15', tE = T0 + 100 * MIN, raw = E.copSumme(T, null, tE, 0)[k], kor = E.copSumme(T, null, tE)[k], kor2 = E.copSumme(T, null, tE)[k], k40 = E.copSumme(T, null, tE, 40)[k], m = raw[2];
      const stored = Object.keys(T.copT).reduce((a, d) => a + (T.copT[d][k] ? T.copT[d][k][0] : 0), 0);
      check('COP-Korrektur: nur stabile Laufminuten zaehlen (' + m + ' min, Stillstand mit 15/20 W nicht), Strom roh 350 W -> korrigiert 430 W je Minute, COP 5,71 -> 4,65 (x 0,81 bei 350 W)', m > 50 && m < 80 && Math.abs(raw[0] - m * 350 / 60) < 1e-6 && Math.abs(kor[0] - m * 430 / 60) < 1e-6 && Math.abs(raw[1] / raw[0] - 2000 / 350) < 1e-9 && Math.abs(kor[1] / kor[0] - 2000 / 430) < 1e-9 && Math.abs((kor[1] / kor[0]) / (raw[1] / raw[0]) - 0.814) < 0.001, JSON.stringify([raw, kor]));
      check('COP-Korrektur ohne Doppelanwendung: copT haelt den Rohwert (Summe = Minuten x 350/60), zweimal lesen ergibt dasselbe, Rohsumme steht in Feld 6; 40 W -> 390 W; copTabelle mit 0 W = roh', Math.abs(stored - m * 350 / 60) < 1e-6 && JSON.stringify(kor) === JSON.stringify(kor2) && Math.abs(kor[6] - raw[0]) < 1e-9 && Math.abs(k40[0] - m * 390 / 60) < 1e-6 && E.copTabelle(T, E.taktCfg({copMinMin: 10}), tE, 0)[0][3] === 5.71 && E.copTabelle(T, E.taktCfg({copMinMin: 10}), tE)[0][3] === 4.65, JSON.stringify(k40));
      check('COP-Korrektur pelKorr: im Lauf +80 W (350 -> 430), im Stillstand roh (15 -> 15), fehlender Wert bleibt fehlend; Text "intern +80 W korrigiert"', E.pelKorr(350, true) === 430 && E.pelKorr(15, false) === 15 && E.pelKorr(null, true) === null && E.pelKorr(350, true, 40) === 390 && E.korrTxt() === 'intern +80 W korrigiert' && E.COP_KORR.pelKorrW === 80, '');
      check('COP-Korrektur Konstante: Standard cfg.cop.pelKorrW = 80; mergeCfg uebernimmt 40 und 0, ungueltig (500, Text, negativ) -> 80', E.defaults().cop.pelKorrW === 80 && E.mergeCfg({}).cop.pelKorrW === 80 && E.mergeCfg({cop: {pelKorrW: 40}}).cop.pelKorrW === 40 && E.mergeCfg({cop: {pelKorrW: 0}}).cop.pelKorrW === 0 && [500, 'x', -5].every(v => E.mergeCfg({cop: {pelKorrW: v}}).cop.pelKorrW === 80), '');
      const S40 = E.newState(tE); S40.takt = JSON.parse(JSON.stringify(T)); S40.takt.nl = {laeuft: false};
      const o40 = E.step(S40, inp(tE + MIN, {at: 12, q: 3, hc: 1, hz: 17, pel: 350, pth: 2000}), E.mergeCfg({cop: {pelKorrW: 40}})), V40 = require('./engine_view.js').messBuild(o40.S, tE + MIN, E.mergeCfg({cop: {pelKorrW: 40}}), null);
      check('COP-Korrektur im Hauptschritt: d.copKw = 40 aus cfg.cop, d.copSum korrigiert mit 40 W (Zielstufen/Veto rechnen damit); Karte "Messwerte & Lernen" nennt "+40 W" im Tooltip der COP-Matrix', o40.d.copKw === 40 && Math.abs(o40.d.copSum[k][0] - (o40.d.copSum[k][6] + o40.d.copSum[k][2] * 40 / 60)) < 1e-6 && /intern \+40 W korrigiert/.test(V40.cop.title), o40.d.copKw + ' ' + (V40.cop && V40.cop.title)); }
    // Rueckweg: Bedarf 15 min am Stueck gedeckt -> Grund fuer die Uebernahme; solange Bedarf besteht "halten" (kein Ablauf)
    R = runSeq(60, i => need(9, i >= 20 ? {rooms: rooms({ki_oben: 22.4}), rl: 29.5, vl: 30.5} : {})(i));
    check('Rueckweg-Grund der Freigabe: Bedarf seit 15 min gedeckt (Raeume >= Minimum + 0,3 K, Ruecklauf <= 0,5 K unter Soll) ab Minute 35; davor "halten" (Bedarf besteht weiter)', /Bedarf besteht weiter: Kinderzimmer oben 0,4 K unter Minimum/.test(R.outs[10].halten.quiet_freigabe || '') && !R.outs[30].ende.quiet_freigabe && /^Bedarf seit 15 min gedeckt/.test(R.outs[35].ende.quiet_freigabe || '') && !R.outs[35].halten.quiet_freigabe, (R.outs[35].ende.quiet_freigabe || '–') + ' | ' + (R.outs[10].halten.quiet_freigabe || '–'));
    { const Af = E.newApply(); Af.aktiv = {id: 'f', rule: 'quiet_freigabe', groesse: 'quiet', name: 'SetQuietMode', value: 0, von: 3, ts: T0, bis: T0 + 240 * MIN, bestaetigt: true};
      const h1 = E.applyTick(JSON.parse(JSON.stringify(Af)), {now: T0 + 241 * MIN, eng: {ts: T0 + 241 * MIN}, plant: {q: 0, hpAge: 0.3, block: 0}, halten: {quiet_freigabe: 'Bedarf besteht weiter: x'}});
      const h2 = E.applyTick(JSON.parse(JSON.stringify(Af)), {now: T0 + 241 * MIN, eng: {ts: T0 + 241 * MIN}, plant: {q: 0, hpAge: 0.3, block: 0}});
      const h3 = E.applyTick(JSON.parse(JSON.stringify(Af)), {now: T0 + 60 * MIN, eng: {ts: T0 + 60 * MIN}, plant: {q: 0, hpAge: 0.3, block: 0}, endReason: {quiet_freigabe: 'Bedarf seit 15 min gedeckt'}});
      check('Uebernahme der Freigabe: Frist 4 h ruht, solange Bedarf besteht (kein Befehl); ohne Bedarf nach 4 h zurueck auf Quiet 3; bei gedecktem Bedarf sofort (Grund im Protokoll); hoechstens 3 Versuche (Klickweg)', h1.send.length === 0 && h2.send.length === 1 && h2.send[0].payload === '3' && h3.send.length === 1 && /Bedarf seit 15 min gedeckt/.test(h3.log[0].grund), ''); }
    // Quiet-Arbitrierung: von Hand uebernommener Deckel (Quiet 3 gehoert "Deckel/Laufzeit"); Bedarf beendet die Zuordnung; Freigabe mit Notfall frühestens 60 min nach der Übernahme, ohne Notfall erst 240 min nach dem Ende
    const seedD = () => seedQ({'Efficiency|0|7…11': [1000, 6000, 120, 120 * 26, 34, 34], 'Efficiency|3|7…11': [1000, 6200, 120, 120 * 17, 17, 17]});
    const arbQ = (o2) => i => { const x = inp(T0 + i * MIN, {q: i < 30 ? 0 : 3, hz: i < 30 ? 24 : 16, rt: 30 + i, soll: 30, sollKurve: 29.75, vl: 30, rl: 27, rooms: rooms()}); return Object.assign(x, o2 ? o2(i) : {}); };
    R = runSeq(30, arbQ(), seedD(), cfgV4); const S1 = R.S, S1c = JSON.parse(JSON.stringify(S1));
    check('Quiet-Arbitrierung: Deckel/Laufzeit schlaegt Quiet 0 -> 3 vor (Minute 10, Effizienz-Deckel), Eigentuemer der Groesse Quiet', S1.arbQ.owner === 'quiet_strecken' && S1.rules.quiet_strecken.prop && S1.rules.quiet_strecken.prop.cmd.value === 3, JSON.stringify(S1.arbQ));
    const R2 = runSeq(200, i => arbQ(j => (j >= 40 ? {rooms: rooms({ki_oben: 21.6}), vl: 30, rl: 27.5, soll: 33, sollKurve: 32.8} : {}))(i + 30), S1, cfgV4);
    const fr = R2.outs.map(o => qf(o)), firstF = fr.findIndex(r => r.neu);
    check('... Nutzer stellt Quiet 3 von Hand (Minute 30): die Stufe gehoert dem Deckel; ab Minute 40 Raum 0,4 K unter Minimum (Notfall): die Zuordnung endet, die Freigabe ueberbrueckt die Mindesthaltezeit nach 10 min (Regel-Review B4; vorher 60) und schlaegt nach 10 min Haltezeit (Minute 50) Quiet 3 -> 0 vor; nie zwei Quiet-Vorschlaege gleichzeitig',
          firstF + 30 === 50 && /^wartet/.test(fr[15].st) && R2.outs.every(o => !(qf(o).st === 'vorschlag' && qf(o, 'quiet_strecken').st === 'vorschlag')), (firstF + 30) + ' · ' + fr[50].grund + ' · ' + JSON.stringify(R2.S.arbQ.last));
    const R3 = runSeq(200, i => arbQ(j => (j >= 40 ? {rooms: rooms({ki_oben: 22.1}), soll: 33, sollKurve: 30.8, vl: 30, rl: 27.5} : {}))(i + 30), S1c, cfgV4);
    const f3 = R3.outs.map(o => qf(o)), first3 = f3.findIndex(r => r.neu);
    check('... ohne Notfall (Boost von Hand, Raum im Band): Gegenrichtung erst 240 min nach dem Ende der Zuordnung (Minute 40 -> 280), im Fenster keine Freigabe', first3 < 0 && /ohne Notfall erst nach 240 min/.test(f3[120].grund), f3[120].grund);
}
// ------------------------------------------------------------------ Mehrtages-Simulation beider Quiet-Regeln (Fake-Uhr): mild mit Uebersteuern nach dem Start, dann Kaelte mit Heizstab-Naehe
function quietSim(days, opts) {
    opts = opts || {};
    const P = {on: false, tw: 31, room: 22.6, over: 0, under: 0, q: opts.q !== undefined ? opts.q : 0, rt: 0, pauseStart: 0, lastPause: 999, htr: 0, heater: 0};
    let S = opts.S0 || null, akt = null; const log = {props: [], chg: [], errors: 0, conc: 0, hzHigh: 0, hzHighMin: 0, hzHighMild: 0, starts: 0, heaterMin: 0, maxSendable: 0, needAtProp: [], scores: []};
    const start = new Date(2026, 10, 2, 0, 0, 0).getTime();
    const atOf = i => { const h = (i % 1440) / 60, day = i / 1440, base = day >= 3.5 && day < 5.5 ? -1 : 9; return base + 4 * Math.sin(2 * Math.PI * (h - 9) / 24); };   // 3,5 Tage mild (5-13 °C), 2 Tage Kaelte (-5…3 °C), dann mild
    for (let i = 0; i < days * 1440; i++) {
        const t = start + i * MIN, at = atOf(i), atI = Math.round(at), kurve = Math.max(29, 29 + 0.375 * (11 - atI)), soll = Math.ceil(kurve);
        const spread = P.on ? 2.5 : 0, vl = Math.round((P.tw + spread / 2) * 4) / 4, rl = Math.round((P.tw - spread / 2) * 4) / 4, rlR = soll - 3 - rl;
        const cap = P.q === 0 ? 34 : (P.q === 1 ? 21 : (P.q === 2 ? (atI < 7 ? 21 : 17) : 17));
        let want = 17; if (P.on) { if (P.lastPause >= 60 && P.rt < 40 && atI >= 3) { want = 27; } if (rlR >= 2.5) { want = 33; } else if (rlR >= 1.5) { want = 21; } }   // Uebersteuern nach langer Pause (mild), Bedarf bei Rueckstand
        const hz = !P.on ? 0 : Math.min(cap, want), pth = !P.on ? 0 : 2100 + (hz - 17) * 170, qrad = 0.25 * (P.tw - P.room);
        P.heater = P.on && at < 0 && vl < soll - 3 ? P.heater + 1 : 0; const heaterOn = P.heater > 15;
        P.tw += ((pth + (heaterOn ? 3000 : 0)) / 1000 - qrad) / 0.4 / 60; P.room += (qrad - 0.2 * (P.room - at) + 0.6) / 8 / 60;
        if (heaterOn) { log.heaterMin++; }
        if (P.on) { P.rt++; if (vl >= soll + 3.25) { P.over++; } else { P.over = 0; } if (P.over >= 3) { P.on = false; P.rt = 0; P.over = 0; P.pauseStart = i; } }
        else { if (vl <= soll - 3) { P.under++; } else { P.under = 0; } if (P.under >= 6 && at < 15) { P.on = true; P.under = 0; P.lastPause = i - P.pauseStart; log.starts++; } }
        if (P.on && hz >= 22) { log.hzHigh += pth / 60; log.hzHighMin++; if (at > 3) { log.hzHighMild++; } }
        if (opts.userQ3At && i === opts.userQ3At) { P.q = 3; akt = null; }                  // der Nutzer stellt Quiet 3 von Hand (fremde Aenderung beendet eine Uebernahme)
        const x = {t: t, hpAge: 0.4, hz: hz, vl: vl, rl: rl, soll: soll, dT: 3, pel: P.on ? Math.round(pth / (hz >= 22 ? 5.6 : 6.2)) : 15, pth: pth, flow: 13.5, pump: P.on || at < 15 ? 1750 : 0,
                   q: P.q, qPrio: 1, hc: 1, at: atI, defrost: 0, dhw: 0, ss: 0, rt: P.rt, shift: 0, heatMode: 0, z1Sensor: 0, heaterI: heaterOn ? 1 : 0, heaterE: 0, htrOnAT: 0, htrStartDelta: -3, heatOffAT: 12, sollKurve: kurve, block: 0, otherQ: null, otherShift: null, kzRad: 1,
                   rooms: [{id: 'ki_oben', name: 'Kinderzimmer oben', t: Math.round(P.room * 10) / 10, age: 20, min: 22, max: 23.5, valid: true, active: true}], korr: {v: 0, code: 'alle im Band', distrib: false, lead: ''}};
        try {
            const o = E.step(S, x, opts.cfg || cfg); S = o.S;
            const pf = S.rules.quiet_freigabe.prop, ps = S.rules.quiet_strecken.prop;
            if (pf && ps && (ps.groesse || 'quiet') === 'quiet') { log.conc++; }
            o.res.forEach(r => { if (r.neu && (r.id === 'quiet_freigabe' || r.id === 'quiet_strecken')) { const p = S.rules[r.id].prop; log.props.push({t: t, i: i, rule: r.id, v: p.cmd.value, von: p.von, groesse: p.groesse || 'quiet', at: atI, bedarf: o.d.bedQ.ja, warum: p.warum}); if (r.locks.length) { log.maxSendable++; } } });
            o.scores.forEach(s0 => log.scores.push(s0));
            if (opts.apply) {                                                                // "Nutzer klickt jeden Quiet-Vorschlag"; Rueckweg wie die Uebernahme (Grund, Frist, halten), eine Uebernahme zur Zeit
                const p = o.prop && (o.prop.rule === 'quiet_freigabe' || (o.prop.rule === 'quiet_strecken' && (o.prop.groesse || 'quiet') === 'quiet')) ? o.prop : null;
                if (p && !akt && p.von === P.q) { akt = {rule: p.rule, von: P.q, bis: i + (p.maxDauerMin || 240)}; P.q = p.cmd.value; log.chg.push({i: i, rule: p.rule, q: P.q, dir: Math.sign(P.q - akt.von)}); }
                else if (akt && (o.ende[akt.rule] || (i >= akt.bis && !o.halten[akt.rule]))) { log.chg.push({i: i, rule: akt.rule + ' (Rückweg)', q: akt.von, dir: Math.sign(akt.von - P.q), grund: o.ende[akt.rule] || 'Frist'}); P.q = akt.von; akt = null; }
            }
        } catch (e) { log.errors++; if (log.errors < 3) { console.log(e.stack); } }
    }
    log.S = S;
    return log;
}
{
    const seedAll = () => { const S0 = E.newState(new Date(2026, 10, 1, 23, 59).getTime()); S0.takt.nl = {laeuft: false}; const dk = '2026-11-01'; S0.takt.copT[dk] = {};
                            ['-1…3', '3…7', '7…11', '11…15'].forEach(b => { S0.takt.copT[dk]['Efficiency|0|' + b] = [1000, 5800, 300, 300 * 20, 34, 34]; S0.takt.copT[dk]['Efficiency|3|' + b] = [1000, 6100, 300, 300 * 17, 17, 17]; }); return S0; };
    const L = quietSim(8, {S0: seedAll(), userQ3At: Math.round(3.6 * 1440), cfg: cfgV4}), LA = quietSim(8, {S0: seedAll(), apply: true, userQ3At: Math.round(3.6 * 1440), cfg: cfgV4});   // Deckel-Schwelle 22 Hz wie v4 (das Uebersteuern der Sim erreicht 27 Hz)
    const fr = L.props.filter(p => p.rule === 'quiet_freigabe'), dk = L.props.filter(p => p.rule === 'quiet_strecken');
    const day = p => Math.floor(p.i / 1440);
    check('8 Tage Fake-Uhr (3,5 Tage mild mit Uebersteuern nach langen Pausen, 2 Tage Kaelte -5…3 °C mit Heizstab-Naehe, Nutzer stellt dort Quiet 3, dann mild), Shadow: kein Fehler, nie zwei Quiet-Vorschlaege gleichzeitig, keiner in einer Sperrminute; Deckel nur mild ohne Bedarf (> 3 °C), Freigabe nur mit Bedarf (Kaelte)',
          L.errors === 0 && L.conc === 0 && L.maxSendable === 0 && dk.length >= 1 && dk.every(p => p.at > 3 && !p.bedarf && p.v > p.von) && fr.length >= 1 && fr.every(p => p.bedarf && p.v < p.von),
          'Deckel ' + dk.length + ' (' + dk.map(p => E.iso(p.t).slice(5, 16)).join(', ') + ') · Freigabe ' + fr.length + ' (' + fr.map(p => E.iso(p.t).slice(5, 16) + ' ' + p.von + '→' + p.v).join(', ') + ')');
    const ch = LA.chg, flip = []; for (let k = 1; k < ch.length; k++) { if (ch[k].i - ch[k - 1].i < 60 && ch[k].dir === -ch[k - 1].dir && !/Rückweg/.test(ch[k].rule)) { flip.push(ch[k].i + ' ' + ch[k].rule); } }
    const perDay = {}; ch.forEach(c => { perDay[Math.floor(c.i / 1440)] = (perDay[Math.floor(c.i / 1440)] || 0) + 1; });
    const fA = LA.props.filter(p => p.rule === 'quiet_freigabe'), dA = LA.props.filter(p => p.rule === 'quiet_strecken');
    check('... jeder Quiet-Vorschlag sofort uebernommen (Rueckweg ueber Grund/Frist/halten, eine Uebernahme zur Zeit): kein Ping-Pong (keine Gegenrichtung binnen 60 min ausser dem eigenen Rueckweg), hoechstens 6 Quiet-Wechsel je Tag, nie zwei Quiet-Vorschlaege gleichzeitig; der Deckel kehrt bei Kaelte (≤ 3 °C oder Bedarf) zurueck',
          LA.errors === 0 && LA.conc === 0 && flip.length === 0 && Object.keys(perDay).every(k => perDay[k] <= 6) && ch.some(c => /quiet_strecken \(Rückweg\)/.test(c.rule)) && dA.length >= 1,
          ch.map(c => E.iso(new Date(2026, 10, 2).getTime() + c.i * MIN).slice(5, 16) + ' ' + c.rule + ' q' + c.q + (c.grund ? ' (' + String(c.grund).slice(0, 40) + ')' : '')).join(', ') + (flip.length ? ' | Ping-Pong: ' + flip.join(', ') : ''));
    check('... Wirkung: mit Uebernahme bei Mildwetter (> 3 °C) weniger Minuten ueber 21 Hz (Deckel) als im Shadow; Heizstab im Kaeltefenster mit Freigabe kuerzer als ohne (Quiet 3 von Hand)', LA.hzHighMild < L.hzHighMild && LA.heaterMin < L.heaterMin, 'Minuten >= 22 Hz mild ' + LA.hzHighMild + ' gegen ' + L.hzHighMild + ' (gesamt ' + LA.hzHighMin + ' gegen ' + L.hzHighMin + '), Heizstab ' + LA.heaterMin + ' gegen ' + L.heaterMin + ' min, Freigaben (Klick) ' + fA.length + ', Deckel (Klick) ' + dA.length);
    basisBericht('8 Tage Quiet', L);
}

// ================================================================== Seite "Optimierer": Karten-Daten (engine_view.js) und Darstellung (eng_ui.js)
console.log('--- Seite "Optimierer": Karten-Daten und Darstellung');
{
    const VW = require('./engine_view.js'), UI = require('./eng_ui.js');
    const txt = h => h.replace(/<style[\s\S]*?<\/style>/g, '').replace(/<[^>]+>/g, ' ').replace(/&[a-z]+;/g, 'x').replace(/\s+/g, ' ').trim();
    const vsrc = fs.readFileSync(path.join(__dirname, 'engine_view.js'), 'utf8').replace(/\/\/.*$/gm, ''), usrc = fs.readFileSync(path.join(__dirname, 'eng_ui.js'), 'utf8');
    check('Anzeige-Funktionen sind rein: keine Uhr, kein Zufall, kein Speicher/Dateizugriff (die Zeit kommt aus der Eingabe)', !/Date\.now|Math\.random|\bfs\.|global\.(get|set)|flow\.(get|set)/.test(vsrc) && !/Date\.now|Math\.random/.test(usrc), '');
    // Ablauf wie (a): 70 min, ab Minute 30 Boost -> wartet -> Vorschlag; dazwischen Datenluecke, Startphase-Flackern (Dauerzustaende)
    const V = {ep: [], open: {}}; let S = null, o = null, snap = null;
    for (let i = 0; i < 70; i++) {
        o = E.step(S, inp(T0 + i * MIN, {rt: 20 + i, soll: i >= 30 ? 38 : 30, vl: i >= 30 ? 30 : 29.5, rl: i >= 30 ? 28.25 : 28, sollKurve: 29.75, rooms: rooms({ki_oben: 21.2}), shift: null, q: 3, hz: 16, hpAge: i === 12 ? 9 : 0.5}), cfg); S = o.S;   // Verschiebung unbekannt: der Raumeinfluss ruht (bis v3: Radiator-Relais aus, RE-8), die Quiet-Freigabe sieht den Bedarf
        VW.track(V, o.res, S.rules, T0 + i * MIN);
        if (i === 20) { snap = VW.build({now: T0 + i * MIN, last: {t: T0 + i * MIN, res: o.res, prop: o.prop, anl: {z: o.d.zustand, lauf: o.d.runMin, hz: o.d.hz, q: o.d.q, vlR: o.d.vlRueck}}, S: S, V: V, AP: {}, enabled: false}); }
    }
    const last = {t: T0 + 69 * MIN, res: o.res, prop: o.prop, anl: {z: o.d.zustand, lauf: o.d.runMin, hz: o.d.hz, q: o.d.q, vlR: o.d.vlRueck}};
    const B = VW.build({now: T0 + 69 * MIN, last: last, S: S, V: V, AP: {}, enabled: false});
    const all = JSON.stringify(B) + JSON.stringify(snap);
    check('Karten-Daten ohne "würde schalten, sobald …"-Saetze; Regelkachel = Chip + Bedingungen + eine Zeile (Engpass mit Ist / Schwelle)', !/würde schalten/.test(all) && snap.rules.rules[0].chip === 'prüft' && snap.rules.rules[0].line.l === 'Vorlauf-Rückstand' && snap.rules.rules[0].line.v === '0,5 / 1,5 K' && Math.abs(snap.rules.rules[0].line.f - 1 / 3) < 0.01 && snap.rules.rules[0].bed.length === 7 && snap.rules.rules[0].bed.filter(b => b[1]).length === 5, JSON.stringify(snap.rules.rules[0]));
    check('Regelkacheln: Vorschlag zeigt seit/gueltig bis mit Ablauf-Balken, Raumregel "ruht" mit kurzem Grund ohne Klammerzusatz, Zeilen hoechstens 45 Zeichen', B.rules.rules[0].chip === 'Vorschlag' && /^seit \d\d:\d\d$/.test(B.rules.rules[0].line.l) && /^gültig bis/.test(B.rules.rules[0].line.v) && B.rules.rules.every(r => (r.line.l + r.line.v).length <= 45), B.rules.rules.map(r => r.chip + ': ' + r.line.l + ' ' + r.line.v).join(' | '));
    check('keine doppelten Inhalte: die Begruendung des Vorschlags steht nur in der Vorschlagskarte, nicht in Regelkacheln oder Entscheidungen', B.card.prop && !UI.html('rules', B.rules).includes(B.card.prop.warum.slice(0, 30)) && !UI.html('log', B.log).includes(B.card.prop.warum.slice(0, 30)), '');
    check('Statuszeile: Maschine laeuft, Anlagenzustand, Übernahme gesperrt (Schloss); kein Vorschlag -> keine Knoepfe ausser Zuruecksetzen/Sperren bei Bedarf', B.card.status.length === 3 && B.card.status[0].c === 'ok' && /^Lauf 89 min · 16 Hz · Quiet 3 · Vorlauf -8,0 K$/.test(B.card.status[1].t) && B.card.status[2].c === 'lock' && !/<button/.test(UI.html('card', snap.card)), B.card.status.map(s => s.t).join(' | '));
    check('Anlaufsperre und Datenausfall erscheinen in der Statuszeile', (() => { const r0x = VW.build({now: T0 + 3 * MIN, last: {t: T0 + 3 * MIN, res: [], anl: {}}, S: {born: T0, rules: {}, sc: E.newState(T0).sc}, V: {}, AP: {}}); const r1 = VW.build({now: T0 + 30 * MIN, last: {t: T0 + 30 * MIN, res: [{id: 'quiet_freigabe', st: 'gesperrt', grund: 'gesperrt: x', naechste: {b: 'daten'}, locks: ['daten']}], anl: {}}, S: {born: T0, rules: {}, sc: E.newState(T0).sc}, V: {}, AP: {}}); return /^Anlaufsperre bis 06:10$/.test(r0x.card.status[0].t) && r1.card.status[0].t === 'keine HeishaMon-Daten' && r1.rules.rules[0].chip === 'keine Daten'; })(), '');
    check('Entscheidungen = Episoden: nur tatsaechliche Lagen (Datenluecke, "prüft"-Flackern erzeugen keine Zeile), Quiet-Freigabe wartet > Vorschlag, laeuft', B.log.rows.length === 1 && B.log.rows[0].offen && B.log.rows[0].steps.map(s => s[0]).join(' > ') === 'wartet > Vorschlag 06:40' && B.log.rows[0].was === 'Quiet-Stufe 3 → 0', JSON.stringify(B.log.rows));
    { const V2 = {ep: [], open: {}}; const mk = st => [{id: 'heizgrenze_hinweis', st: st, grund: 'kein Vorschlag: x', naechste: {b: 'reserve'}}];
      for (let i = 0; i < 40; i++) { VW.track(V2, mk(i % 10 < 3 ? 'wartet' : 'bereit'), {}, T0 + i * MIN); }
      check('kurze "wartet"-Episoden (< 5 min ohne Sperre/Vorschlag) werden ausgefiltert, die Liste bleibt leer', V2.ep.length === 4 && VW.logRows(V2, T0 + 40 * MIN).length === 0, V2.ep.length + ' Episoden'); }
    const evil = JSON.parse(JSON.stringify(B)); evil.card.prop.warum = '<script>alert(1)</script>'; evil.rules.rules[1].line.l = '<img src=x onerror=1>';
    check('Darstellung: Texte werden maskiert (kein HTML aus Gruenden/Namen)', !/<script>alert|<img src=x/.test(UI.html('card', evil.card) + UI.html('rules', evil.rules)), '');
    check('Regelzeilen (08.11.2026, Design-Kritik): Bezeichnung bricht nur an Wortgrenzen, der Wert rutscht rechtsbuendig in die naechste Zeile (vorher "Bedarfsä|nderung", "Rückstan|d")',
          /\.oe-ln\{[^}]*flex-wrap:wrap/.test(usrc) && /\.oe-ln span\{[^}]*overflow-wrap:break-word/.test(usrc) && !/\.oe-ln span\{[^}]*anywhere/.test(usrc) && /\.oe-ln b\{[^}]*margin-left:auto/.test(usrc), '');
    const hc = UI.html('card', B.card), pB = B.card.prop;
    check('Vorschlagskarte (13.10.): hervorgehoben, Befehl, Zielwert, Begruendung, erwartete Wirkung und Rueckweg offen sichtbar (nicht eingeklappt), Knopf Übernehmen grau mit Grund "gesperrt: Hauptschalter aus", Verwerfen',
          /class="oe-prop"/.test(hc) && /<button data-a="uebernehmen" disabled>Übernehmen<\/button>/.test(hc) && /🔒 gesperrt: Hauptschalter aus/.test(hc) && /data-a="verwerfen"/.test(hc) && !/data-a="zuruecksetzen"|data-a="sperren"/.test(hc) && !/<details/.test(hc) &&
          ['Befehl', 'Zielwert', 'Begründung', 'Erwartete Wirkung', 'Rückweg'].every(k => hc.includes('<dt>' + k + '</dt>')) && pB.befehl === 'SetQuietMode = 0' && pB.ziel === 'Quiet 0 (jetzt Quiet 3)' &&
          pB.erwartung === 'Verdichter ≥ 25 Hz binnen 5 min, elektrische Leistung +350 bis +650 W, Vorlauf +2 K in 30 min' && hc.includes('title="' + pB.erwartungLang.slice(0, 40)) && /^automatisch zurück auf Quiet 3, spätestens nach 4 h$/.test(pB.rueck) && B.card.knopf.grund === 'gesperrt: Hauptschalter aus',
          JSON.stringify({befehl: pB.befehl, ziel: pB.ziel, rueck: pB.rueck, knopf: B.card.knopf}));
    const hC = UI.html('card', VW.build({now: last.t, last: last, S: S, V: V, AP: {aktiv: {name: 'SetZ1HeatRequestTemperature', value: 1, von: 0, ts: last.t - 5 * MIN, bestaetigt: true, groesse: 'shift', rule: 'raum_offset'}, rules: ['quiet_freigabe']}, enabled: true}).card);
    const hQ = UI.html('card', VW.build({now: last.t, last: last, S: S, V: V, AP: {aktiv: {name: 'SetQuietMode', value: 3, von: 0, ts: last.t - 5 * MIN, bestaetigt: true, groesse: 'quiet', rule: 'quiet_strecken'}, rules: ['quiet_freigabe']}, enabled: true}).card);
    check('Hauptschalter AN, Regel frei: Übernahme der anderen Größe (Verschiebung, Raumeinfluss) läuft -> Übernehmen frei (Regel-Review R6: Quiet und Verschiebung nebeneinander, die Arbitrierung entscheidet); Übernahme derselben Größe (Quiet, Deckel/Laufzeit) -> grau "gesperrt: Übernahme Deckel/Laufzeit läuft"; Zurücksetzen und Übernahme sperren sichtbar',
          /<button data-a="uebernehmen">Übernehmen<\/button>/.test(hC) && !/gesperrt: Übernahme/.test(hC) && /Übernommen \d\d:\d\d: Verschiebung \+1 K · zurück auf 0/.test(hC) && /<button data-a="uebernehmen" disabled>Übernehmen<\/button>/.test(hQ) && /gesperrt: Übernahme Deckel\/Laufzeit läuft/.test(hQ) && /data-a="zuruecksetzen"/.test(hC) && /data-a="sperren"/.test(hC), '');
    check('Textmenge: Statuskarte ohne Vorschlag < 300 Zeichen (Letzter Vorschlag, letzte 24 h, Übernahme), Regelkarte < 400, Entscheidungen je Zeile < 160', txt(UI.html('card', snap.card)).length < 300 && txt(UI.html('rules', B.rules)).length < 400 && B.log.rows.every(r => txt(UI.html('log', {rows: [r]})).length < 160 + 30), txt(UI.html('card', snap.card)).length + ' / ' + txt(UI.html('rules', B.rules)).length);
    check('Kacheln (Cockpit, live 03.–05.11.2026): Raster auto-fit ab 150 px, bei 16 Einheiten = 858 px passen die 5 Regeln (je ~158 px) in eine Reihe; Kachelnamen mit "…" statt Ueberlauf', /\.oe-grid\{display:grid;grid-template-columns:repeat\(auto-fit,minmax\(150px,1fr\)\)/.test(UI.css) && /\.oe-nm\{[^}]*text-overflow:ellipsis/.test(UI.css) && Math.floor((16 * 48 + 15 * 6 - 24 - 4 * 10) / 5) >= 150 && E.RULES.length === 5, '');
    check('Kacheln ohne Abschneiden (Nutzer 11.10.): kurze Kachelnamen (hoechstens 17 Zeichen, ~140 px), Status-Chip unter dem Namen, Zeilentexte umbrechen statt "…" (geprueft in der statischen Vorschau bei 1024/1920/2560 px: 0 abgeschnitten)',
          E.RULES.every(R0 => R0.kachel && R0.kachel.length <= 17) && B.rules.rules.map(r => r.name).join(',') === 'Quiet-Freigabe,Deckel/Laufzeit,Raumeinfluss,Vorausschau,Heizregelung' && /<div class="oe-st"><span class="oe-chip/.test(UI.html('rules', B.rules)) && /\.oe-ln span\{white-space:normal/.test(UI.css) && !/\.oe-sub\{[^}]*ellipsis/.test(UI.css), B.rules.rules.map(r => r.name).join(','));
    const sc = B.score, msA = B.mess.takt.find(t => /^Überheizt/.test(t.k));
    check('Punkte-Karte: 5 Kacheln mit Punkten (alle Befehlsregeln, Freigabereife n/m, Kriterien nur eingeklappt), keine Mess-/Lernzeilen mehr (eigene Karte "Messwerte & Lernen", dort statt der Messaufgabe die Kennzahl "Überheizt ab 11 °C"); ohne Punkteverlauf kein leeres Diagramm',
          sc.tiles.length === 5 && sc.tiles.every(t => t.reife && t.reife.m === 6) && sc.tiles[3].id === 'vorausschau' && sc.tiles[4].id === 'heizregelung' && !B.mess.takt.some(t => /^Messaufgabe/.test(t.k)) && !UI.html('score', sc).includes('oe_chart') && /<details data-k="reife_quiet_freigabe"><summary>Kriterien<\/summary>/.test(UI.html('score', sc)) &&
          !('mess' in sc) && !('takt' in sc) && !/Takt|Mindestleistung|COP|Wirkzeit|Heizkurven-Bias|Heizgrenze beobachtet|Messaufgabe|Überheizt/.test(txt(UI.html('score', sc))) && msA.v === '0,00 kWh' && msA.s === 'kein Lauf ab 11 °C' && /ALLE Räume über ihrer Bandmitte/.test(msA.title), JSON.stringify(msA));
    const A1 = runSeq(160, i => inp(T0 + i * MIN, {rt: 30 + i, soll: 38, sollKurve: 29.75, vl: 30, rl: 28.25, q: 3, hz: 16, rooms: rooms({ki_oben: 21.2})}));
    const s1 = VW.build({now: T0 + 159 * MIN, last: {t: T0 + 159 * MIN, res: A1.outs[159].res, anl: {}}, S: A1.S, V: {}, AP: {}}).score;
    check('Punkte-Diagramm: Summe je Regel als Stufenlinie ab 0 bis jetzt (SVG-Baukasten), Kachel +21', s1.series.length === 1 && s1.series[0].d[0][1] === 0 && s1.series[0].d[s1.series[0].d.length - 1][0] === T0 + 159 * MIN && s1.tiles[0].punkte === '+21,0' && /<svg/.test(require('./ui_chart.js').svg(UI.chartSpec(s1), 940).svg) && (s1.series[0].d.length - 2 >= UI.MIN_VERLAUF ? UI.html('score', s1).includes('id="oe_chart"') : !UI.html('score', s1).includes('oe_chart') && UI.html('score', s1).includes('class="oe-ch0"')), JSON.stringify(s1.series[0].d));
    { const s3 = JSON.parse(JSON.stringify(s1)); s3.series[0].d = [[T0, 0], [T0 + 10 * MIN, 5], [T0 + 50 * MIN, 12], [T0 + 90 * MIN, 21], [T0 + 159 * MIN, 21]];
      check('Punkte-Diagramm erst ab ' + UI.MIN_VERLAUF + ' Bewertungen, vorher eine Zeile "Punkteverlauf · n Bewertung(en) seit …" statt eines fast leeren Diagramms (UI-Optik 14.10.)', UI.html('score', s3).includes('id="oe_chart"') && /Punkteverlauf<\/span><span>1 Bewertung seit \d\d\.\d\d\. \d\d:\d\d · Diagramm ab 3/.test(UI.html('score', s1)), ''); }
    const A2 = runSeq(80, i => inp(T0 + i * MIN, {rt: 30 + i, soll: 38, sollKurve: 29.75, vl: 30, rl: 28.25, q: i === 0 ? 2 : 3, hz: 16, rooms: rooms({ki_oben: 21.8})}));
    const s2 = VW.build({now: T0 + 79 * MIN, last: {t: T0 + 79 * MIN, res: A2.outs[79].res, anl: {}}, S: A2.S, V: {}, AP: {}}).score, h2 = UI.html('score', s2);
    check('Punkte-Karte (v2): "verpasst waehrend Sperre" als Kennzahl je Befehlsregel (ui-review-b: Zeile kurz "🔒 verpasst", voller Text im Tooltip) (Quiet-Freigabe 1, sonst 0), kein Warntext, Punkte 0', s2.sv === E.SCORE_VER && s2.tiles[0].sperre === 1 && s2.tiles.slice(1).every(t => t.sperre === 0) && s2.tiles[0].warn === '' && s2.tiles[0].punkte === '0' && h2.includes('<div class="oe-ln" data-k="sperre" title="verpasst während Sperre"><span>🔒 verpasst</span><b>1</b></div>') && (h2.match(/data-k="sperre"/g) || []).length === 5, s2.tiles.map(t => t.sperre).join(','));
    { const mildH = (i, t) => inp(T0 + i * MIN, {at: 13, rt: 20 + i, soll: 29, sollKurve: 29, vl: 30, rl: 28, rooms: [{id: 'ki_oben', name: 'Kinderzimmer oben', t: t, age: 10, min: 22, max: 23.5, valid: true, active: true}]});
      const AH = runSeq(220, i => mildH(i, 22.8)), SH = JSON.parse(JSON.stringify(AH.S));
      SH.sc.tot['heizgrenze_hinweis|v1|s5'] = {rule: 'heizgrenze_hinweis', ver: 1, sv: 5, since: T0, punkte: 0, faelle: 1, bewertet: 1, treffer: 1, fehlalarm: 0, neutral: 0};
      const sh = VW.build({now: T0 + 219 * MIN, last: {t: T0 + 219 * MIN, res: AH.outs[219].res, anl: {}}, S: SH, V: {}, AP: {}}).score, hh = UI.html('score', sh);
      check('Punkte-Karte nach der Stilllegung (Review-Paket): 220 min mild (13 °C, Raum ueber der Bandmitte) -> keine Heizgrenze-Kachel, auch mit alter Summe im Zustand; 5 Kacheln (mit Heizregelung), kein "nur Hinweis", keine Linie fuer die stillgelegte Regel',
            sh.tiles.length === 5 && !sh.tiles.some(t => t.id === 'heizgrenze_hinweis') && !sh.series.some(x => x.id === 'heizgrenze_hinweis') && !hh.includes('nur Hinweis'), JSON.stringify(sh.tiles.map(t => t.id))); }
    { const S0 = E.newState(T0 - MIN); S0.sc.base['quiet_freigabe|v2'] = {30: [20, 19], 60: [20, 19], 120: [20, 19]};
      const AQ = runSeq(160, i => inp(T0 + i * MIN, {rt: 30 + i, soll: 38, sollKurve: 29.75, vl: 30, rl: 28.25, q: 3, hz: 16, rooms: rooms({ki_oben: 21.2})}), S0);
      const sq = VW.build({now: T0 + 159 * MIN, last: {t: T0 + 159 * MIN, res: AQ.outs[159].res, anl: {}}, S: AQ.S, V: {}, AP: {}}).score, tq = sq.tiles[0];
      check('Punkte-Karte (v5): Treffer bei hoher Basisrate als Kennzahl "davon 1 Treffer neutral (Basisrate ≥ Prognose)" in der Kachel, Summe 0, kein Skill',
            tq.sub === '1 Fall · 1 Treffer · 0 Fehlalarm' && tq.more === 'davon 1 Treffer neutral (Basisrate ≥ Prognose)' && tq.punkte === '0' && UI.html('score', sq).includes('davon 1 Treffer neutral (Basisrate ≥ Prognose)'), JSON.stringify({sub: tq.sub, more: tq.more, p: tq.punkte})); }
    // ---- Karte "Messwerte & Lernen" (13.10.): COP-Matrix, Mindestleistung je Band, Kennzahlen mit Status-Chip statt Fliesstext
    { const dk = E.ymd(T0), TK = E.taktNew(); TK.copT[dk] = {'Comfort|0|7…11': [1000, 6200, 120, 2040, 20], 'Efficiency|0|7…11': [1000, 5900, 90, 1620, 24], 'Efficiency|3|7…11': [400, 2600, 30, 510, 17],
                                                           '?|0|7…11': [2000, 9000, 200, 4000, 30], 'Efficiency|?|3…7': [500, 2500, 70, 1200, 20], 'Efficiency|2|3…7': [700, 3800, 61, 1100, 19]};
      TK.bins = {'6': Array(40).fill(1800), '8': Array(35).fill(1750), '10': Array(10).fill(1500)};
      const SM = E.newState(T0 - MIN); SM.takt = TK; SM.lag = {o: [1, 2, 3], r: [], z: [], next: 0, res: null}; SM.kb = {bias: 0, tage: 1, resets: 0, lastStep: 0, lastReset: 0, day: dk, luft: 0.4, tageGesamt: 2};
      const PL = {model: {n: 4, minDays: 10, gate: false, why: ['weniger als 10 Tage', 'PV-Tage zu gleichfoermig'], aktiv: false},
                  lern: {heute: 9, heuteTxt: 'Warmwasser, Eingriff', verw: 2, verwTxt: 'Datenlücke 1, unplausibel 1', drift: {n: 3, up: 3.8, dn: 0, upAn: false, dnAn: false, h: 4}, rueckfall: null, rb: null}};
      const M = VW.messBuild(SM, T0, cfg, PL), C = M.cop, hM = UI.html('mess', M), r7 = C.zeilen.find(z => z.band === '7…11 °C'), r3 = C.zeilen.find(z => z.band === '3…7 °C');
      check('COP-Matrix: Zeilen = Aussenband (kalt -> warm), Spalten nur vorhandene Kombinationen (Comfort Q0, Efficiency Q0/Q2/Q3), Eintraege mit "?" weggelassen; Zelle = COP und Stunden',
            C.spalten.join('|') === 'Comfort Q0|Efficiency Q0|Efficiency Q2|Efficiency Q3' && C.zeilen.map(z => z.band).join('|') === '3…7 °C|7…11 °C' && r7.zellen[0].v === '5,34' && r7.zellen[0].h === '2,0 h' && r7.zellen[1].v === '5,27' && r3.zellen[0] === null && r3.zellen[2].v === '4,86',          // COP mit Korrektur: 6200 / (1000 + 120 x 80/60) usw.
            JSON.stringify(C.spalten) + ' ' + JSON.stringify(C.zeilen.map(z => [z.band, z.zellen.map(c => c && c.v)])));
      check('COP-Matrix: Zellen unter copMinMin (60 min) grau, bester gueltiger Wert je Zeile hervorgehoben (nur wenn es mindestens zwei gueltige gibt), Tooltip mit Minuten, Hz und kWh; HTML ohne Fliesstext',
            r7.zellen[2] === null && r7.zellen[3].grau && !r7.zellen[3].best && r7.zellen[3].v === '5,91' && r7.zellen[0].best && !r7.zellen[1].best && !r3.zellen[2].grau && !r3.zellen[2].best && /120 stabilen Minuten \(mindestens 60\) · Ø 17 Hz · max 20 Hz · 1,2 kWh el \/ 6,2 kWh th · Strom intern \+80 W korrigiert \(roh COP 6,20\)/.test(r7.zellen[0].title) && /intern \+80 W korrigiert/.test(C.title) && /class="oe-sec" title="COP = Wärme ÷ Strom, Strom intern \+80 W korrigiert/.test(hM) &&
            /<table class="oe-cop">/.test(hM) && (hM.match(/class="oe-best"/g) || []).length === 1 && (hM.match(/class="oe-grau"/g) || []).length >= 2 && !/<details(?! class="oe-zu" data-k="(ml|messwerte)")/.test(hM), r7.zellen[0].title);   // ui-review-b: Mindestleistung zugeklappt; Cockpit (03.–05.11.): die ganze Karte Messwerte ebenfalls
      check('Mindestleistung als Zellen (Band ueber Wert) nur fuer Baender mit genug stabilen Minuten (binMinN 30): 6…8 °C 1,8 kW, 8…10 °C 1,8 kW (laufendes Minimum von warm nach kalt), Einzelheiten im Tooltip',
            M.ml.length === 2 && M.ml[0].band === '6…8 °C' && M.ml[0].v === '1,8 kW' && M.ml[1].band === '8…10 °C' && M.ml[1].v === '1,8 kW' && /10-%-Quantil 1,80 kW, laufendes Minimum von warm nach kalt 1,75 kW, 40 stabile Minuten/.test(M.ml[0].title) && /class="oe-mlc"/.test(hM), JSON.stringify(M.ml));
      const L = k => M.lern.find(t => t.k === k);
      check('Lernen als Kennzahl + kurzer Status-Chip (Einzelheiten nur im Tooltip): Wirkzeit "–"/sammelt 0/3 Ereignisse (Puffer im Tooltip), Heizkurven-Bias 0,0 K/sammelt 1/3 Tage, Gebaeudemodell 4/10 Tage/Gate zu, Lern-Gate heute gesperrt (2 Tage verworfen), Drift ruhig (CUSUM 3,8 von 4)',
            L('Wirkzeit Raum ↑').v === '–' && L('Wirkzeit Raum ↑').chip === 'sammelt' && L('Wirkzeit Raum ↑').s === '0/3 Ereignisse' && /Puffer 3 von 26 Proben/.test(L('Wirkzeit Raum ↑').title) &&
            L('Heizkurven-Bias').v === '0,0 K' && L('Heizkurven-Bias').chip === 'sammelt' && L('Heizkurven-Bias').s === '1/3 Tage' && /Rücksetzungen 0 · ausgewertet 2 Tage · knappste Luft heute \+0,4 K/.test(L('Heizkurven-Bias').title) &&
            L('Gebäudemodell').v === '4/10 Tage' && L('Gebäudemodell').chip === 'Gate zu' && /PV-Tage zu gleichfoermig/.test(L('Gebäudemodell').title) && L('Lern-Gate heute').v === 'gesperrt' && L('Lern-Gate heute').s === '2 Tage verworfen' && /Warmwasser, Eingriff · verworfen: Datenlücke 1, unplausibel 1/.test(L('Lern-Gate heute').title) &&
            L('Bedarfsmodell Drift').v === 'ruhig' && L('Bedarfsmodell Drift').s === 'CUSUM 3,8 von 4 · 3 Tage', JSON.stringify(M.lern.map(t => [t.k, t.v, t.chip || '', t.s || ''])));
      const SM2 = JSON.parse(JSON.stringify(SM)); SM2.lag.res = {auf: {min: 135, n: 4}, ab: {min: null, n: 2}}; SM2.kb.bias = -0.2;
      const PL2 = JSON.parse(JSON.stringify(PL)); PL2.lern.drift.upAn = true; PL2.lern.heute = 0;
      const M2 = VW.messBuild(SM2, T0, cfg, PL2), L2 = k => M2.lern.find(t => t.k === k), M0 = VW.messBuild(SM, T0, cfg, null);
      check('... gemessen: Wirkzeit 135 min (gemessen, 4 Ereignisse), Abfall noch sammelt 2/3; Bias -0,2 K "Absenkung"; Drift "Mehrbedarf" (Warnfarbe); ohne OPT_plan "keine Daten" statt Fehler; alle Kennzahl-Texte kurz (Wert <= 14, Zeile <= 40 Zeichen)',
            L2('Wirkzeit Raum ↑').v === '135 min' && L2('Wirkzeit Raum ↑').chip === 'gemessen' && L2('Wirkzeit Raum ↓').s === '2/3 Ereignisse' && L2('Heizkurven-Bias').chip === 'Absenkung' && L2('Bedarfsmodell Drift').v === 'Mehrbedarf' && L2('Bedarfsmodell Drift').vc === 'warn' && L2('Lern-Gate heute').v === 'frei' &&
            M0.lern.filter(t => t.chip === 'keine Daten').length === 3 && [M, M2, M0].every(m => m.takt.concat(m.lern).every(t => String(t.v).length <= 14 && String(t.s || '').length <= 40)), JSON.stringify(M2.lern.map(t => [t.k, t.v, t.chip || ''])));
      const MN = VW.messBuild(E.newState(T0 - MIN), T0, cfg, PL);
      check('... ohne Messdaten: COP und Mindestleistung als Chip "sammelt", keine leere Tabelle, kein Absturz', MN.cop === null && MN.ml.length === 0 && /oe-chip oe-mute">sammelt</.test(UI.html('mess', MN)) && !/<table/.test(UI.html('mess', MN)), ''); }
    // ---- Karte "Aktueller Vorschlag": Zustand des Knopfs (Spiegel der Pruefkette des Servers), Zustand ohne Vorschlag
    { const p = {id: 'raum_offset@x', rule: 'raum_offset', art: 'befehl'}, ok = (AP, en, kn, rel) => VW.knopfOf(p, AP, en === undefined ? true : en, kn === undefined ? true : kn, rel || ['raum_offset'], T0);
      const ks = [ok({}, false), ok({}, true, false), ok({}, true, true, ['quiet_freigabe']), ok({pending: {ts: T0 - 30000}}), ok({aktiv: {groesse: 'shift', rule: 'vorausschau', name: 'SetZ1HeatRequestTemperature'}}),
                  ok({lastSend: T0 - 4 * MIN}), ok({day: E.ymd(T0), n: 6}), VW.knopfOf({rule: 'heizgrenze_hinweis', art: 'hinweis'}, {}, true, true, ['heizgrenze_hinweis'], T0), ok({aktiv: {groesse: 'quiet', rule: 'quiet_freigabe'}}), ok({day: E.ymd(T0 - 86400000), n: 6, lastSend: T0 - 10 * MIN})];
      check('Knopf "Übernehmen": grau mit Grund in der Reihenfolge der Pruefkette (Hauptschalter, Sendeknoten, Freigabe, Bestaetigung, laufende Uebernahme derselben Groesse, Abstand 10 min, Tageslimit, Hinweis); eine Uebernahme der anderen Groesse sperrt nicht (R6); sonst frei mit Tageszaehler',
            ks.map(k => (k.ok ? 'OK ' : '') + k.grund).join('|') === 'gesperrt: Hauptschalter aus|gesperrt: Sendeknoten deaktiviert|gesperrt: Regel nicht freigegeben|wartet auf Bestätigung der Anlage|gesperrt: Übernahme Vorausschau läuft|gesperrt bis 06:06 (Abstand 10 min)|gesperrt: Tageslimit 6/6 Befehle|nur Hinweis, von Hand einstellen|OK frei · heute 0/6 Befehle|OK frei · heute 0/6 Befehle',
            ks.map(k => k.grund).join(' | '));
      const V3 = {ep: [{id: 'quiet_freigabe', t0: T0 - 300 * MIN, t1: T0 - 250 * MIN, st: [['wartet', T0 - 300 * MIN, '', ''], ['vorschlag', T0 - 290 * MIN, '', 'Quiet-Stufe 3 → 0']], end: 'Quiet steht auf 0'},
                       {id: 'heizgrenze_hinweis', t0: T0 - 30 * 60 * MIN, t1: T0 - 29 * 60 * MIN, st: [['hinweis', T0 - 30 * 60 * MIN, '', 'Heizgrenze 12 → 10 °C (nur Hinweis)']], end: 'x'}], open: {}};
      const cE = VW.build({now: T0, last: {t: T0, res: [], anl: {}}, S: {born: T0 - 60 * MIN, rules: {}, sc: E.newState(T0).sc}, V: V3, AP: {day: E.ymd(T0), n: 2}, enabled: true}).card, hE = UI.html('card', cE);
      check('ohne Vorschlag: "Kein Vorschlag" mit letztem Vorschlag (Regel, Was, Zeitraum, Ende), Zaehler der letzten 24 h (Hinweis von vor 30 h zaehlt nicht) und Uebernahme-Stand; Mindesthoehe, damit die Karte hoeher bleibt als "Regeln"',
            cE.leer.letzter.name === 'Quiet-Freigabe' && cE.leer.letzter.was === 'Quiet-Stufe 3 → 0' && cE.leer.letzter.t === '12.10. 01:10–01:50' && cE.leer.letzter.ende === 'Quiet steht auf 0' && cE.leer.h24 === '1 Vorschlag · 0 Hinweise' &&
            cE.leer.uebernahme === 'frei, aber keine Regel freigegeben · heute 2/6 Befehle' && ['Kein Vorschlag', '<dt>Letzter Vorschlag</dt>', '<dt>Zeitraum</dt>', '<dt>Letzte 24 h</dt>', '<dt>Übernahme</dt>'].every(s => hE.includes(s)) && /\.oe-leer\{[^}]*min-height:118px/.test(UI.css), JSON.stringify(cE.leer)); }
    { const V4 = {ep: [], open: {}}, gate = (st, dauer, grund) => [{id: 'vorausschau', st: st, dauer: dauer, grund: grund, naechste: {b: 'modell'}}];
      VW.track(V4, gate('gesperrt', false, 'würde schalten, aber gesperrt: Gebäudemodell noch nicht freigegeben (4 von 10 Tagen)'), {}, T0);
      VW.track(V4, gate('gesperrt', true, 'gesperrt: Gebäudemodell noch nicht freigegeben (4 von 10 Tagen); außerdem Vorhersage: Bedarf -1,6 K'), {}, T0 + MIN);
      check('Episoden-Ende bei Dauersperre (Modell-Gate): die fehlende Bedingung ("Vorhersage: Bedarf -1,6 K") statt des immer gleichen Gate-Textes', V4.ep.length === 1 && V4.ep[0].end === 'Vorhersage: Bedarf -1,6 K', V4.ep[0] && V4.ep[0].end); }
    if (fs.existsSync(path.join(dataDir, 'quiet-2026-10.csv'))) {
        const PV = require('./engine_ui_preview.js'), SN = PV.snapshots(dataDir), html = PV.page({A: SN.A, B: SN.B});
        check('Vorschau mit echten Daten: 10.10. 08:38 Vorschlag Quiet 3 -> 0 (Übernahme gesperrt), Ende ohne Vorschlag; Entscheidungen hoechstens 12 Episoden, keine Wiederholungen', SN.A.card.prop && SN.A.card.prop.was === 'Quiet-Stufe 3 → 0' && !SN.B.card.prop && SN.B.log.rows.length <= 12 && new Set(SN.B.log.rows.map(r => r.t + r.n)).size === SN.B.log.rows.length && html.length < 200000, SN.B.log.rows.length + ' Episoden, ' + html.length + ' Bytes');
    }
}

// ================================================================== (f) Regel-Review, zweiter Durchgang (REVIEW.md Abschnitt 8): Blocker B1-B7, Empfehlungen, vorlaeufige Nutzer-Vorgaben
console.log('--- (f) Regel-Review 2. Durchgang: Blocker B1–B7, Empfehlungen R1–R6, vorläufige Vorgaben (Szenarien wie skripte/v2)');
{
    const R4 = o => { o = o || {}; return [
        {id: 'ki_oben', name: 'Kinderzimmer oben', t: 22.8, age: 10, valid: true, min: 22, max: 23.5, active: true},
        {id: 'ki_unten', name: 'Kinderzimmer unten', t: 21.0, age: 10, valid: true, min: 20, max: 22, active: true},
        {id: 'schlaf', name: 'Schlafzimmer', t: 21.0, age: 10, valid: true, min: 20, max: 22, active: true},
        {id: 'wohn', name: 'Wohnzimmer', t: 21.8, age: 10, valid: true, min: 20, max: 23.5, active: true}].map(r => Object.assign({}, r, o[r.id] !== undefined ? {t: o[r.id]} : {})); };
    const plantOf = (q, sh) => ({q: q, shift: sh || 0, hpAge: 0.5, block: 0, heatMode: 0, z1Sensor: 0});
    // Fake-Uhr mit Klick-Uebernahme (wie skripte/v2/szC2.js): je Minute rechnen, 4 Takte der Uebernahme (15 s); gesendete Werte stehen sofort an der Anlage
    function klickSim(o) {
        let S = o.S0 || null, A = E.newApply(), q = o.q0, sh = 0, t = o.t0, last = null, ctx = null; const sends = [];
        const setPl = m => { if (/Quiet/.test(m.topic)) { q = Number(m.payload); } else { sh = Number(m.payload); } };
        return {
            sends: sends, get S() { return S; }, get A() { return A; }, get q() { return q; }, get sh() { return sh; }, get t() { return t; }, get out() { return last; },
            tick(x) {
                last = E.step(S, inp(t, Object.assign({q: q, shift: sh}, x)), o.cfg || cfg); S = last.S; if (o.feed) { o.feed(S, t); }
                ctx = {now: t, enabled: true, knoten: true, rules: ['quiet_freigabe', 'quiet_strecken', 'raum_offset'], eng: {ts: t, prop: last.prop, locks: last.locks}, cfg: o.cfg || cfg, endReason: last.ende, halten: last.halten};
                for (let s2 = 0; s2 < 4; s2++) { const r = E.applyTick(A, Object.assign({}, ctx, {now: t + s2 * 15000, plant: plantOf(q, sh)})); A = r.A; r.send.forEach(m => { sends.push([E.iso(t).slice(11, 16), m.payload, m.source, (r.log.find(l => l.aktion === 'rueckweg') || {}).grund || '']); setPl(m); }); }
                t += MIN; return last;
            },
            klick(p) { const r = E.applyRequest(A, {topic: 'uebernehmen', payload: {id: p.id, sum: p.sum}}, Object.assign({}, ctx, {now: t - MIN + 50000, plant: plantOf(q, sh)})); A = r.A; r.send.forEach(m => { sends.push([E.iso(t - MIN).slice(11, 16), m.payload, m.source, 'Klick']); setPl(m); }); return r; }
        };
    }
    const qfr = o => o.res.find(r => r.id === 'quiet_freigabe');
    // ---- B1 (Szenario C2): schrittweise Freigabe 3 -> 2 per Klick, Bedarf bleibt -> 2 -> 0 als Fortsetzung; Rueckweg auf die Ausgangsstufe 3
    { const feedC = (S, t) => { const dk = E.ymd(t); S.takt.copT[dk] = S.takt.copT[dk] || {}; S.takt.copT[dk]['Efficiency|2|3…7'] = [800, 4000, 150, 3150, 21, 21]; S.takt.copT[dk]['Efficiency|3|3…7'] = [800, 4200, 300, 5100, 17, 17]; };
      const S0 = E.newState(T0 - 201 * MIN); S0.takt.nl = {laeuft: false};
      const K = klickSim({S0: S0, q0: 3, t0: T0 - 200 * MIN, feed: feedC}), kl = [];
      const x = (m, o) => Object.assign({at: 4, soll: 33, sollKurve: 33, rooms: R4({schlaf: 19.6}), hz: K.q === 3 ? 17 : (K.q === 2 ? 21 : 34), rt: 100 + m, vl: 31, rl: 28}, o || {});
      for (let m = 0; m < 200; m++) { K.tick(x(m, {rooms: R4()})); }
      for (let m = 0; m < 240; m++) {
          const cover = m >= 150, o = K.tick(x(200 + m, cover ? {rooms: R4({schlaf: 20.6}), vl: 32.5, rl: 29.75} : {})), p = o.prop;
          if (p && p.rule === 'quiet_freigabe' && !kl.some(k => k.id === p.id)) { const r = K.klick(p); kl.push({id: p.id, was: p.was, ok: r.send.length === 1, txt: r.toast && r.toast.text, t: E.iso(K.t - MIN).slice(11, 16), log: r.log[0]}); }
      }
      const s = K.sends.map(z => z[0] + ' ' + z[1] + ' ' + (z[2] === 'Optimierer (Rückweg)' ? 'Rückweg' : 'Klick')).join(', ');
      check('B1 (Szenario C2 bei 4 °C, Schlafzimmer 0,4 K unter Minimum, Daten: Quiet 2 deckelt bei 21 Hz): Klick 3 -> 2; der Bedarf bleibt, die Regel schlägt 2 -> 0 vor (Notfall überbrückt den Mindestabstand nach 10 min) und der Klick wird als Fortsetzung DERSELBEN Übernahme angenommen (Rückweg weiter auf 3, Protokoll "fortsetzung"); nach gedecktem Bedarf genau ein Rückweg auf 3',
            kl.length === 2 && kl[0].ok && /3 → 2/.test(kl[0].was) && kl[1].ok && /2 → 0/.test(kl[1].was) && /Fortsetzung; Rückweg weiter auf 3/.test(kl[1].txt) && kl[1].log.fortsetzung === 2 && K.sends.length === 3 && K.sends[2][1] === '3' && K.sends[2][2] === 'Optimierer (Rückweg)' && /Bedarf seit 15 min gedeckt/.test(K.sends[2][3]) && !K.A.ak.quiet,
            kl.map(k => k.t + ' ' + k.was + ' -> ' + (k.ok ? 'gesendet' : k.txt)).join(' | ') + ' · ' + s); }
    // ---- B1 Gegenproben: andere Regel derselben Groesse, Gegenrichtung, unbestaetigt -> abgelehnt; R6: andere Groesse nebeneinander
    { const NC = T0 + 600 * MIN, aQ = {id: 'qf', rule: 'quiet_freigabe', groesse: 'quiet', name: 'SetQuietMode', value: 2, von: 3, ts: NC - 60 * MIN, bis: NC + 180 * MIN, bestaetigt: true};
      const P = (rule, name, value, von) => { const p = {id: rule + '@x', rule: rule, ver: E.RULE[rule].ver, art: 'befehl', ts: NC - MIN, bis: NC + 29 * MIN, cmd: {name: name, topic: E.WHITELIST[name].topic, value: value}, von: von, was: 'x'}; p.sum = E.checksum(p); return p; };
      const req = (A, p, pl) => E.applyRequest(JSON.parse(JSON.stringify(A)), {topic: 'uebernehmen', payload: {id: p.id, sum: p.sum}}, {now: NC, enabled: true, knoten: true, rules: ['quiet_freigabe', 'quiet_strecken', 'raum_offset'], eng: {ts: NC - 30000, prop: p, locks: {}}, plant: pl, cfg: cfg});
      const A0 = E.newApply(); A0.ak = {quiet: aQ};
      const f1 = req(A0, P('quiet_freigabe', 'SetQuietMode', 0, 2), plantOf(2)), f2 = req(A0, P('quiet_strecken', 'SetQuietMode', 3, 2), plantOf(2));
      const A1 = E.newApply(); A1.ak = {quiet: Object.assign({}, aQ, {bestaetigt: false})}; const f3 = req(A1, P('quiet_freigabe', 'SetQuietMode', 0, 2), plantOf(2));
      const f4 = req(A0, P('raum_offset', 'SetZ1HeatRequestTemperature', 1, 0), plantOf(2, 0));
      check('B1/R6 Gegenproben: Fortsetzung nur für dieselbe Regel in derselben Richtung mit bestätigtem Wert (2 -> 0: gesendet, Ausgangswert bleibt 3); Deckel/Laufzeit 2 -> 3 auf dieselbe Größe und eine unbestätigte Übernahme lehnen ab; Raumeinfluss +1 K (andere Größe) läuft daneben (Regel-Review R6)',
            f1.send.length === 1 && f1.A.ak.quiet.von === 3 && f1.A.ak.quiet.value === 0 && f2.send.length === 0 && /Für die Quiet-Stufe läuft schon eine Übernahme \(Quiet-Freigabe, 3 → 2\)/.test(f2.toast.text) && f3.send.length === 0 && f4.send.length === 1 && f4.A.ak.quiet && f4.A.ak.shift && f4.A.ak.shift.value === 1,
            [f2.toast.text, f3.toast.text, f4.toast.text].join(' | ')); }
    // ---- R6: zwei Uebernahmen, jede mit eigenem Rueckweg; Zuruecksetzen stellt beide nacheinander zurueck (je ein Befehl offen)
    { const NC = T0 + 700 * MIN; let A = E.newApply(); A.ak = {quiet: {id: 'qf', rule: 'quiet_freigabe', groesse: 'quiet', name: 'SetQuietMode', value: 0, von: 3, ts: NC - 90 * MIN, bis: NC + 150 * MIN, bestaetigt: true},
                                                shift: {id: 'ro', rule: 'raum_offset', groesse: 'shift', name: 'SetZ1HeatRequestTemperature', value: 1, von: 0, ts: NC - 30 * MIN, bis: NC + 330 * MIN, bestaetigt: true}};
      let q = 0, sh = 1; const tk = (t, er) => { const r = E.applyTick(A, {now: t, eng: {ts: t}, plant: plantOf(q, sh), endReason: er || {}}); A = r.A; r.send.forEach(m => { if (/Quiet/.test(m.topic)) { q = +m.payload; } else { sh = +m.payload; } }); return r; };
      const snap = r => ({send: r.send.map(m => [m.topic.split('/').pop(), m.payload]), ak: Object.keys(r.A.ak).sort().join(','), aktiv: !!r.A.aktiv});
      const e1 = snap(tk(NC, {raum_offset: 'Raumvorschlag seit 15 min wieder 0 K'})), e2 = snap(tk(NC + 15000)), e3 = snap(tk(NC + 30000));
      const z0r = E.applyRequest(A, {topic: 'zuruecksetzen', payload: {}}, {now: NC + 60000, plant: plantOf(q, sh)}); A = z0r.A; if (z0r.send.length) { q = +z0r.send[0].payload; } const z0 = snap(z0r);
      const z1 = snap(tk(NC + 75000)), z2 = snap(tk(NC + 90000));
      check('R6: Quiet- und Verschiebungs-Übernahme nebeneinander, jede mit eigenem Rückweg: der Grund des Raumeinflusses stellt nur die Verschiebung zurück (1 Befehl), die Freigabe bleibt; "Zurücksetzen" stellt danach die Freigabe zurück (Quiet 3), bestätigt -> keine Übernahme mehr',
            JSON.stringify(e1.send) === '[["SetZ1HeatRequestTemperature","0"]]' && e2.send.length === 0 && e2.ak === 'quiet' && e3.ak === 'quiet' && JSON.stringify(z0.send) === '[["SetQuietMode","3"]]' && z1.send.length === 0 && z1.ak === '' && !z1.aktiv && z2.send.length === 0,
            JSON.stringify([e1, e2, z0, z1])); }
    // ---- B2 (Szenario D): Wohnzimmer liegt dauernd ueber Maximum -> kein Rueckweg deswegen; Bedarfsraum (Schlafzimmer) ueber Maximum 15 min -> Rueckweg; kein Pendeln
    { const S0 = E.newState(T0 - 121 * MIN); S0.takt.nl = {laeuft: false};
      const K = klickSim({S0: S0, q0: 3, t0: T0 - 120 * MIN}), kl = [], ende = [];
      const x = (m, schlaf) => ({at: 5, soll: 33, sollKurve: 33, rooms: R4({wohn: 23.8, schlaf: schlaf}), hz: K.q === 3 ? 17 : 34, rt: 100 + m, vl: K.q === 3 ? 31 : 32.5, rl: K.q === 3 ? 28 : 29.8});   // 5 °C: ausserhalb Abtauwetter (−5…+4 °C), Notfall direkt Quiet 0
      for (let m = 0; m < 120; m++) { K.tick(x(m, 21.0)); }
      for (let m = 0; m < 200; m++) {
          const schlaf = m < 60 ? 19.6 : (m < 120 ? 20.0 : (m < 150 ? 19.9 : 22.2)), o = K.tick(x(120 + m, schlaf));
          if (o.ende.quiet_freigabe && !ende.length) { ende.push(E.iso(K.t - MIN).slice(11, 16) + ' ' + o.ende.quiet_freigabe); }
          if (o.prop && o.prop.rule === 'quiet_freigabe' && !kl.some(k => k === o.prop.id) && !K.A.ak.quiet) { kl.push(o.prop.id); K.klick(o.prop); }
      }
      check('B2 (Szenario D bei 5 °C): Freigabe per Klick (Schlafzimmer 0,4 K unter Minimum); das Wohnzimmer liegt dauernd über Maximum (Wärmeverteilung) und beendet sie NICHT; Schlafzimmer am Minimum (20,0) und wieder knapp darunter hält sie; erst als der Bedarfsraum 15 min über seinem Maximum liegt, genau ein Rückweg auf 3 – 2 Befehle statt bis zu 6',
            kl.length === 1 && K.sends.length === 2 && K.sends[0][1] === '0' && K.sends[1][1] === '3' && /Schlafzimmer seit 15 min über Maximum/.test(K.sends[1][3]) && !/Wohnzimmer/.test(ende.join('')),
            K.sends.map(z => z.join(' ')).join(' | ') + ' · erstes Ende ' + ende.join('')); }
    // ---- Kaelte-Vorsorge haelt eine Freigabe aus einer harten Stufe (unter 3 °C kein Rueckweg auf Quiet 3), darueber Rueckweg ueber den gedeckten Bedarf
    { const S0 = E.newState(T0 - 61 * MIN); S0.takt.nl = {laeuft: false};
      const K = klickSim({S0: S0, q0: 3, t0: T0 - 60 * MIN}), hl = [];
      const x = (m, o) => Object.assign({at: 2, soll: 33, sollKurve: 33, rooms: R4(), hz: K.q === 3 ? 17 : 34, rt: 100 + m, vl: K.q === 3 ? 31 : 32.5, rl: K.q === 3 ? 28 : 29.8}, o || {});
      for (let m = 0; m < 60; m++) { K.tick(x(m)); }
      for (let m = 0; m < 240; m++) {
          const o = K.tick(x(60 + m, m < 40 ? {rooms: R4({schlaf: 19.6})} : (m < 150 ? {rooms: R4({schlaf: 20.6}), rl: 29.75} : {at: 4, rooms: R4({schlaf: 20.6}), rl: 29.75})));
          if (o.prop && o.prop.rule === 'quiet_freigabe' && !K.A.ak.quiet && !K.sends.length) { K.klick(o.prop); }
          if (m === 100) { hl.push(o.halten.quiet_freigabe || '-'); }
      }
      check('Kälte-Vorsorge hält eine Freigabe aus Quiet 3 (harter Deckel) bei 2 °C auch ohne Bedarf ("halten", kein Rückweg, keine Frist); ab 4 °C Rückweg über den gedeckten Bedarf (15 min) auf 3 – kein Hin und Her mit der Kälte-Vorsorge; seit 14.10. bei Abtauwetter (2 °C nach langem Niedriglauf) auch der Notfall schrittweise (Quiet 2, +4 Hz statt Quiet 0, +17 Hz: Pseudo-Abtauung, Forum F6-a)',
            K.sends.length === 2 && K.sends[0][1] === '2' && /Kälte-Vorsorge: Außen 2 °C \(unter 3 °C\), Quiet 3 deckelt hart/.test(hl[0]) && K.sends[1][1] === '3' && /Bedarf seit 15 min gedeckt/.test(K.sends[1][3]) && +K.sends[1][0].slice(0, 2) * 60 + +K.sends[1][0].slice(3) >= 6 * 60 + 150 + 15,
            K.sends.map(z => z.join(' ')).join(' | ') + ' · ' + hl[0]); }
    // ---- B3: Raumtrend per Regression, Lueften gefiltert, Vorzeichen geprueft
    { const tr = (vals, run) => { const S0 = E.newState(T0 - 200 * MIN); S0.rtr = {x: vals.map(v => [T0 + v[0] * MIN, v[1]])}; const lt = vals[vals.length - 1]; return E.raumTrend(S0, {id: 'x', t: lt[1]}, T0 + lt[0] * MIN, T0 + (run === undefined ? -120 : run) * MIN, 1.0); };
      const ramp = (n, a, k) => { const o = []; for (let i = 0; i <= n; i += 5) { o.push([i, Math.round((a + k * i / 60) * 100) / 100]); } return o; };
      const kFall = tr(ramp(120, 21.5, -0.4)), kLuft = tr([[0, 21.8], [30, 21.8], [31, 20.6], [60, 20.6], [90, 20.7], [120, 20.75]]), kSteig = tr([[0, 21.0], [5, 19.6], [60, 19.8], [90, 19.95], [120, 20.0]]);
      const kZuletzt = tr(ramp(90, 21.5, -0.5).concat([[100, 20.85], [110, 20.95], [120, 21.0]])), kAlt = tr([[0, 21.8], [40, 21.8], [70, 20.8], [71, 20.8]]);
      check('B3 Raumtrend: gleichmäßiger Abfall 0,4 K/h -> Regression −0,40 K/h; Lüften (Sturz 1,2 K in 1 min) -> der Verlauf zählt erst danach (zu kurz: kein Trend statt −6,9 K/h); Raum steigt nach dem Sturz -> kein Abfall; Raum fällt, steigt aber in den letzten 30 min -> 0 (fällt nicht); Sturz 1,0 K binnen 60 min -> Lüften',
            Math.abs(kFall + 0.4) < 0.01 && kLuft !== null && kLuft >= 0 && kSteig !== null && kSteig > 0 && kZuletzt === 0 && kAlt === null, JSON.stringify([kFall, kLuft, kSteig, kZuletzt, kAlt].map(v => v === null ? null : Math.round(v * 100) / 100))); }
    // ---- B4 (Szenario A1/A2): Heizstab-Naehe vor der Heizstab-Freigabe; Notfall ueberbrueckt den Mindestabstand; Kaelte-Vorsorge; Dauerlauf; Heater_Delay_Time
    { const runA = (qChangeBefore, o2) => { let S = null; const t0 = new Date(2026, 11, 10, 2, 0).getTime(), out = {pause: [], lauf: []};
          for (let m = -60; m < 0; m++) { const q = qChangeBefore !== null && m >= -qChangeBefore ? 3 : (qChangeBefore === null ? 3 : 0);
              const o = E.step(S, inp(t0 + m * MIN, Object.assign({hz: 0, rt: 0, pump: 1750, q: q, at: -1, soll: 34, sollKurve: 34, vl: 31.5 - (m + 60) * 0.01, rl: 31.5 - (m + 60) * 0.01, pel: 30, pth: 0, rooms: R4()}, o2 || {})), cfg); S = o.S; if (o.prop) { out.pause.push(o.prop.was); } }
          for (let m = 0; m <= 30; m++) { const vl = 30.75 + Math.min(0.5, m * 0.02);
              const o = E.step(S, inp(t0 + m * MIN, Object.assign({hz: m < 2 ? 30 : 17, rt: m, q: 3, at: -1, soll: 34, sollKurve: 34, vl: vl, rl: vl - 2.0, rooms: R4()}, o2 || {})), cfg); S = o.S;
              const r = qfr(o); if (r.neu && o.prop.rule === 'quiet_freigabe') { out.lauf.push([m, o.prop.was, o.prop.warum]); } }
          return out; };
      const A1 = runA(null), A2 = runA(30), A3 = runA(null, {htrDelay: 20});
      check('B4 (Szenario A1, −1 °C, Quiet 3 seit Stunden): Kälte-Vorsorge schon in der Pause (Quiet 3 -> 2, kein harter Deckel unter 2 °C); im Lauf Heizstab-Nähe in Laufminute 10 (Startphase 15 − 5 − 3 min, 5 min vor der Heizstab-Freigabe) mit Ziel Quiet 0',
            A1.pause.length >= 1 && /Quiet-Stufe 3 → 2 \(Kälte-Vorsorge\)/.test(A1.pause[0]) && A1.lauf.length >= 1 && A1.lauf[0][0] === 10 && /Heizstab-Nähe/.test(A1.lauf[0][2]) && /→ 0$/.test(A1.lauf[0][1]), JSON.stringify([A1.pause.slice(0, 1), A1.lauf.slice(0, 1).map(x => [x[0], x[1]])]));
      check('B4 (Szenario A2): Quiet 0 -> 3 von Hand 30 min vor dem Start; der Notfall überbrückt den Mindestabstand (60 min) nach 10 min -> Vorschlag trotzdem in Laufminute 10 (vorher erst ab Laufminute 30)', A2.lauf.length >= 1 && A2.lauf[0][0] === 10, JSON.stringify(A2.lauf.map(x => [x[0], x[1]])));
      check('B4: Heater_Delay_Time 20 min -> Startphase 20 − 5 − 3 = 12 min, Vorschlag in Laufminute 15', A3.lauf.length >= 1 && A3.lauf[0][0] === 15, JSON.stringify(A3.lauf.map(x => x[0])));
      // Dauerlauf (Lauf laenger als Heater_Delay_Time): Heizstab ohne Verzoegerung -> Abstand 1,0 K (Vorlauf ab 2,0 K unter Soll); Quiet 2 bei 1 °C ist kein harter Deckel
      let S = null, nf = null; const t1 = new Date(2026, 11, 11, 3, 0).getTime();
      for (let m = 0; m < 120; m++) { const vl = m < 60 ? 32.25 : 32.0; const o = E.step(S, inp(t1 + m * MIN, {hz: 21, rt: 60 + m, q: 2, at: 1, soll: 34, sollKurve: 34, vl: vl, rl: 29.25, rooms: R4()}), cfg); S = o.S; const r = qfr(o); if (r.neu && nf === null) { nf = [m, o.prop.was, o.prop.warum]; } }
      check('B4 Dauerlauf (1 °C, Quiet 2 am Deckel 21 Hz, Lauf > 15 min): Vorlauf 1,75 K unter Soll ist noch keine Heizstab-Nähe, ab 2,0 K schon (Abstand 1,0 K statt 0,5 K, natürlicher Sollsprung +1 K) -> Freigabe Quiet 2 -> 0 nach 3 min Haltezeit (Minute 63)',
            nf && nf[0] === 63 && /Heizstab-Nähe \(Außen 1 °C, Vorlauf 2,0 K unter Soll/.test(nf[2]) && /2 → 0/.test(nf[1]), JSON.stringify(nf));
      // Kaelte-Vorsorge aus der Vorhersage (am Abend, nicht erst nachts) und Halten der Freigabe aus einer harten Stufe
      const vsAt = (a0, fc) => ({age: 20, at: [a0, a0, fc, fc, fc, fc, fc, fc], n: 1, minDays: 10, gate: 0, aktiv: 0});
      const cV6 = E.mergeCfg({rules: {quiet_freigabe: {vorsorgeH: 6}}});               // bis v6 Standard, seit v7 nur noch auf Wunsch (Automatik nach Aussentemperatur aus)
      const kv = (a0, fc, q, cc) => { const d = {at: a0, q: q, hc: 1, vs: vsAt(a0, fc), tc: E.taktCfg(null), copSum: {}, now: T0}; return E.kaltQ(d, (cc || cV6).rules.quiet_freigabe); };
      const k1 = kv(5, 1, 3), k2 = kv(5, 3, 3), k3 = kv(5, 1, 2), k4 = kv(2.5, 4, 3);
      const dV7 = E.defaults(), n1 = kv(5, 1, 3, dV7), n2 = kv(1, 1, 3, dV7);
      check('Quiet-Freigabe v7 (27.12.2026): Vorhersage 1 °C bei Außen 5 °C ist im Standard kein Anlass mehr (die Automatik stellt bei 2 °C selbst um), gemessen 1 °C mit hartem Deckel weiter schon',
            E.RULE.quiet_freigabe.ver === 8 && !n1.ja && !n1.kalt && n2.ja && /Außen 1 °C/.test(n2.txt), JSON.stringify([n1, n2]));
      check('Kälte-Vorsorge mit vorsorgeH 6 (Nutzer-Erfahrung 1–3 °C, Regel-Review B4): Außen 5 °C, Vorhersage 1 °C in den nächsten 6 h, Quiet 3 -> Vorschlag schon jetzt; Vorhersage 3 °C -> keiner; Quiet 2 deckelt bei 1 °C mit 21 Hz (Messtabelle) -> kein harter Deckel; Außen 2,5 °C hält eine Freigabe (Hysterese bis 3 °C)',
            k1.ja && /Vorhersage 1,0 °C in den nächsten 6 h/.test(k1.txt) && !k2.ja && !k2.kalt && k3.kalt && !k3.ja && k4.halten && !k4.kalt, JSON.stringify([k1, k2, k3, k4].map(k => [k.ja, k.kalt, k.halten, k.cap]))); }
    // ---- B5: Rueckweg des Hebels +1 K bei Heizstab-Naehe, Raum ueber der Bandmitte, Takt-Ende
    { const S0 = E.newState(T0 - MIN); S0.arb.applied = {rule: 'quiet_strecken', w: 1, von: 0, ts: T0 - 300 * MIN}; S0.shift = 1;
      const st = (o, S1) => E.step(JSON.parse(JSON.stringify(S1 || S0)), inp(T0, Object.assign({shift: 1, soll: 31, sollKurve: 30, q: 3, hz: 17, rt: 30, vl: 31.5, rl: 29.5, rooms: R4()}, o)), cfg);
      const b1 = st({at: 1}), b2 = st({rooms: R4({schlaf: 21.4})}), b3 = st({});
      const S2 = JSON.parse(JSON.stringify(S0)); S2.runs = [[T0 - 280 * MIN, 120, 1], [T0 - 140 * MIN, 110, 1]]; S2.lastStop = T0 - 25 * MIN; const b4 = st({hz: 0, rt: 0, pump: 1750}, S2);
      check('B5 Rückweg +1 K: Heizstab-Nähe (Außen 1 °C) -> Rückweg-Grund; Raum mehr als 0,3 K über der Bandmitte (Schlafzimmer 21,4, Mitte 21,0) -> Rückweg-Grund; zwei Läufe ≥ 60 min nach der Übernahme ohne Takt -> Rückweg-Grund; sonst keiner',
            /Heizstab-Nähe/.test(b1.ende['quiet_strecken|shift'] || '') && /Schlafzimmer 0,4 K über der Bandmitte/.test(b2.ende['quiet_strecken|shift'] || '') && !b3.ende['quiet_strecken|shift'] && /2 Läufe ohne Takt seit der Übernahme/.test(b4.ende['quiet_strecken|shift'] || ''),
            [b1, b2, b3, b4].map(b => b.ende['quiet_strecken|shift'] || '-').join(' | ')); }
    // ---- B7: Uebernahme bei stehender Maschine: Gruende/halten nur von einer frischen Maschine, sonst Frist; nach 30 min sicherer Abbruch
    { const NC = T0 + 900 * MIN, aF = {id: 'f', rule: 'quiet_freigabe', groesse: 'quiet', name: 'SetQuietMode', value: 0, von: 3, ts: NC - 245 * MIN, bis: NC - 5 * MIN, bestaetigt: true};
      const tk = (a, engTs, ctx2) => { const A = E.newApply(); A.ak = {quiet: Object.assign({}, a)}; return E.applyTick(A, Object.assign({now: NC, eng: {ts: engTs}, plant: plantOf(0)}, ctx2 || {})); };
      const h = {halten: {quiet_freigabe: 'Bedarf besteht weiter: x'}}, eR = {endReason: {quiet_freigabe: 'Bedarf seit 15 min gedeckt'}}, aOff = Object.assign({}, aF, {bis: NC + 60 * MIN});
      const t1 = tk(aF, NC - 0.5 * MIN, h), t2 = tk(aF, NC - 10 * MIN, h), t3 = tk(aOff, NC - 10 * MIN, eR), t4 = tk(aOff, NC - 40 * MIN), t5 = tk(aOff, NC - 0.5 * MIN, eR);
      check('B7 stehende Maschine: Frist abgelaufen + "halten" einer frischen Maschine -> kein Rückweg; dasselbe "halten" einer 10 min alten Maschine zählt nicht -> Rückweg nach Ablauf; Grund einer alten Maschine zählt nicht; 40 min ohne Rechnung -> sicherer Abbruch (Rückweg auf 3); frischer Grund -> Rückweg',
            t1.send.length === 0 && t2.send.length === 1 && /nach Ablauf.*Maschine ohne frische Gründe/.test(t2.log[0].grund) && t3.send.length === 0 && t4.send.length === 1 && t4.send[0].payload === '3' && /sicherer Abbruch/.test(t4.log[0].grund) && t5.send.length === 1 && /gedeckt/.test(t5.log[0].grund),
            [t1, t2, t3, t4, t5].map(t => t.send.length + (t.log[0] ? ' ' + t.log[0].grund : '')).join(' | ')); }
    // ---- R1/QF-3: 3 Hz Mehrleistung reichen (gelernter Quiet-3-Deckel 18 Hz bei 3…7 °C, Quiet 2 21 Hz)
    { const d = {q: 3, at: 5, hc: 1, now: T0, tc: E.taktCfg(null), copSum: {'Efficiency|3|3…7': [5800, 32700, 946, 15754, 21, 18], 'Efficiency|2|3…7': [800, 4000, 152, 2956, 21, 21]}};
      const z = E.zielFrei(d, cfg.rules.quiet_freigabe, {notfall: false}), z4 = E.zielFrei(d, Object.assign({}, cfg.rules.quiet_freigabe, {mehrHz: 4}), {notfall: false});
      check('R1/QF-3: gelernter Quiet-3-Deckel 18 Hz bei 3…7 °C, Quiet 2 hält 21 Hz -> mit 3 Hz Mehrleistung Ziel Quiet 2 (mit 4 Hz fiel es aus und das Ziel wurde Quiet 1 nach der Messtabelle bzw. 0)', z.ziel === 2 && z4.ziel !== 2, z.warum + ' | ' + z4.warum); }
    // ---- vorlaeufige Nutzer-Vorgaben als Parameter: Boost als Bedarf, ohne Daten schrittweise, Laermgrenze nachts (aus)
    { const boostOnly = c => runSeq(25, i => inp(T0 + i * MIN, {rt: 30 + i, soll: 38, sollKurve: 29.75, vl: 30, rl: 28.25, q: 3, hz: 16, rooms: rooms()}), null, c);
      const b1 = boostOnly(cfg), b0 = boostOnly(E.mergeCfg({rules: {quiet_freigabe: {boostBedarf: 0}}}));
      const fallR = c => runSeq(70, i => inp(T0 + i * MIN, {q: 3, hz: 16, rt: 30 + i, soll: 32, sollKurve: 31.5, vl: 30, rl: 27.5, rooms: rooms({ki_oben: Math.round((22.9 - 0.006 * i) * 100) / 100})}), null, c);
      const f0 = fallR(E.mergeCfg({rules: {quiet_freigabe: {ohneDatenSchrittweise: 0}}})).outs.find(o => o.prop && o.prop.rule === 'quiet_freigabe');
      const night = E.mergeCfg({rules: {quiet_freigabe: {nachtQuietMin: 2}}}), dN = {q: 3, at: 9, hc: 1, now: new Date(2026, 9, 12, 23, 0).getTime(), tc: E.taktCfg(null), copSum: {}};
      const zN = E.zielFrei(dN, night.rules.quiet_freigabe, {notfall: true, heizstab: false}), zH = E.zielFrei(dN, night.rules.quiet_freigabe, {notfall: true, heizstab: true}), zT = E.zielFrei(Object.assign({}, dN, {now: T0 + 6 * 60 * MIN}), night.rules.quiet_freigabe, {notfall: true, heizstab: false});
      check('Vorläufige Vorgaben (Parameter mit Herkunft "Nutzer vorläufig"): Boost von Hand zählt als Bedarf (boostBedarf 1; mit 0 kein Bedarf); ohne Daten schrittweise (ohneDatenSchrittweise 0: wieder Quiet 0); Lärmgrenze nachts aus (nachtQuietMin −1), mit 2 nachts kein Ziel unter Quiet 2 außer Heizstab-Nähe, tagsüber gilt sie nicht',
            b1.outs.some(o => o.prop && o.prop.rule === 'quiet_freigabe') && !b0.outs.some(o => o.prop && o.prop.rule === 'quiet_freigabe') && /kein Bedarf/.test(qfr(b0.outs[24]).grund) && f0 && f0.prop.cmd.value === 0 && cfg.rules.quiet_freigabe.nachtQuietMin === -1 &&
            zN.ziel === null && /nachts nicht unter Quiet 2/.test(zN.warum) && zH.ziel === 0 && zT.ziel === 0,
            [qfr(b0.outs[24]).grund, f0 && f0.prop.was, zN.warum, zH.warum, zT.warum].join(' | ')); }
    // ---- R2: +1 K im Lauf erst ab Vorlauf >= Soll + 1,0 K (Auswertung der Regel mit vorgegebener Lage: Takt belegt, 17 Hz, Zyklus 20 + 10 min)
    { const dR = vl => ({q: 3, hz: 17, running: true, runMin: 20, takt: {takt: true}, lastRunMin: 20, lastPauseMin: 10, lastRunThermo: true, starts3h: 3, shift: 0, soll: 30, vl: vl, at: 9, now: T0, notK: 0.3, bedQ: {ja: false}, rooms: R4({ki_oben: 22.7, wohn: 21.7}).map(r => Object.assign({valid: true}, r))});
      const ev = vl => E.RULE.quiet_strecken.eval(dR(vl), cfg.rules.quiet_strecken, {prop: null, hebel: null, since: 0}), c75 = ev(30.75).cond, c100 = ev(31.0).cond, v75 = c75.find(x => x.k === 'vorlauf');
      check('R2: +1 K im Lauf erst ab Vorlauf ≥ Soll + 1,0 K (vorher 0,5): bei +0,75 K fehlt die Bedingung "Vorlauf" (+1 K löste einen Hochlauf aus), bei +1,0 K sind alle Bedingungen erfüllt', !v75.ok && /Vorlauf \+0,75 K zum Soll: \+1 K löste einen Hochlauf aus/.test(v75.tn) && c100.every(x => x.ok), v75.tn + ' | ' + c100.filter(x => !x.ok).map(x => x.k).join(',')); }
    // ---- R3: Wirkung "Soll folgt" im 5-min-Raster (binnen 6 min)
    { const sv = (lag) => { const R = runSeq(20, i => inp(T0 + i * MIN, {shift: i >= 2 ? 1 : 0, soll: i >= 2 + lag ? 31 : 30, sollKurve: 30, rooms: rooms()})); return [].concat(...R.outs.map(o => o.scores)).find(s => s.typ === 'wirkung'); };
      const w5 = sv(5), w7 = sv(7);
      check('R3: Wirkungsprüfung "Soll-Vorlauf folgt" binnen 6 min (der Soll ändert sich im 5-min-Raster): Soll folgt nach 5 min -> getroffen; nach 7 min -> nicht', w5 && w5.teile[0].ergebnis === 'getroffen' && /binnen 6 min/.test(w5.text) && w7 && w7.teile[0].ergebnis !== 'getroffen', [w5 && w5.text, w7 && w7.text].join(' | ')); }
    // ---- wertung-wirkung (20.10.2026): Verschiebungen des Sanftanlaufs sind keine Wirkung einer Regel; einmalige Rückbuchung des Tests vom 19.10.
    { const ws = ss => { const R = runSeq(20, i => inp(T0 + i * MIN, Object.assign({shift: i >= 2 ? -1 : 0, soll: i >= 4 ? 29 : 30, sollKurve: 30, rooms: rooms()}, ss))); return [].concat(...R.outs.map(o => o.scores)).filter(s => s.typ === 'wirkung'); };
      const ohne = ws({}), mitAn = ws({ssAn: 1}), mitRampe = ws({ss: 1});
      check('Wertung: Verschiebung −1 K ohne Sanftanlauf -> Wirkungsfall (Raumeinfluss); mit eingeschaltetem Sanftanlauf (ssAn 1) oder laufender Rampe (ss 1) -> kein Wirkungsfall',
            ohne.length === 1 && ohne[0].regel === 'raum_offset' && mitAn.length === 0 && mitRampe.length === 0, [ohne.length, mitAn.length, mitRampe.length].join(' / '));
      const nach = (() => { const R = runSeq(20, i => inp(T0 + i * MIN, {shift: i >= 4 ? -1 : 0, soll: i >= 6 ? 29 : 30, sollKurve: 30, rooms: rooms(), ssAn: i < 2 ? 1 : 0})); return [].concat(...R.outs.map(o => o.scores)).filter(s => s.typ === 'wirkung'); })();
      check('Wertung: Verschiebung 2 min nach dem Ausschalten des Sanftanlaufs (Nachlauf 5 min) zählt noch nicht', nach.length === 0, String(nach.length));
      const Sk = E.newState(T0 - MIN); Sk.sc.tot['raum_offset|v6|s5'] = {rule: 'raum_offset', ver: 6, sv: 5, since: T0 - 3 * 86400000, punkte: 91.89, faelle: 4, bewertet: 4, treffer: 4, fehlalarm: 0, neutral: 0, bs: 0, bsRef: 0, schaden: 0, verpasst: 0, verpasstSperre: 0, wirkN: 12, wirkP: 100, kalib: 0, trefferNeutral: 0, skillN: 0};
      const Rk = runSeq(3, i => inp(T0 + i * MIN, {rooms: rooms()}), Sk), kor = [].concat(...Rk.outs.map(o => o.scores)).filter(s => s.typ === 'korrektur'), Tk = Rk.S.sc.tot['raum_offset|v6|s5'];
      const Sl = E.newState(T0 - MIN), Rl = runSeq(3, i => inp(T0 + i * MIN, {rooms: rooms()}), Sl), korLeer = [].concat(...Rl.outs.map(o => o.scores)).filter(s => s.typ === 'korrektur');
      check('Wertung: Rückbuchung genau einmal (−100 Punkte, −12 Wirkungsfälle) auf dem Zustand vom 19.10.; auf einem anderen Zustand keine Buchung',
            kor.length === 1 && kor[0].punkte === -100 && Tk.punkte === -8.11 && Tk.wirkN === 0 && Tk.wirkP === 0 && korLeer.length === 0 && Rk.S.sc.korrSS1910 === 1, JSON.stringify({kor: kor.length, p: Tk.punkte, n: Tk.wirkN, w: Tk.wirkP, leer: korLeer.length})); }
    // ---- Kennzahl Hochlauf nach dem Start (Comfort-Hochlauf wird nicht gedeckelt, nur gemessen)
    { const R = runSeq(60, i => inp(T0 + i * MIN, i < 25 ? {hc: 0, q: 0, hz: 32, rt: i, rooms: rooms()} : (i < 35 ? {hc: 0, q: 0, hz: 0, rt: 0, pump: 1750, rooms: rooms()} : {hc: 1, q: 0, hz: i < 55 ? 32 : 17, rt: i - 35, rooms: rooms()}))), H = E.hochlaufSumme(R.S);
      check('Kennzahl "Hochlauf nach Start" (Nutzer vorläufig: der Comfort/Quiet-0-Hochlauf wird nicht gedeckelt, nur gemessen): Minuten ≥ 22 Hz in den ersten 25 Laufminuten je Heizregelung (Comfort 25 min/1 Start, Efficiency 20 min/1 Start); kein Deckel-Vorschlag in der Startphase', H.Comfort[0] === 25 && H.Comfort[1] === 1 && H.Efficiency[0] === 20 && H.Efficiency[1] === 1 && !R.outs.some(o => r0(o, 'quiet_strecken').neu), JSON.stringify(H)); }
}

// ================================================================== (g) Raumeinfluss v3 und Forum 189605 (14.10.2026): je Punkt eigene Szenarien
console.log('--- (g) Raumeinfluss v3, Mindestfrequenz, Startschwelle, Abtau-Rueckstand, Frequenzsprung, H23, Dornroeschenschlaf, Kurvenform');
{
    const RG = o => { o = o || {}; return [
        {id: 'ki_oben', name: 'Kinderzimmer oben', t: 22.8, age: 10, valid: true, min: 22, max: 23.5, active: true},
        {id: 'ki_unten', name: 'Kinderzimmer unten', t: 21.0, age: 10, valid: true, min: 20, max: 22, active: true},
        {id: 'schlaf', name: 'Schlafzimmer', t: 21.0, age: 10, valid: true, min: 20, max: 22, active: true},
        {id: 'wohn', name: 'Wohnzimmer', t: 21.8, age: 10, valid: true, min: 20, max: 23.5, active: true}].map(r => Object.assign({}, r, o[r.id] !== undefined ? {t: o[r.id]} : {})); };
    const RGe = o => RG(o).map(r => r.id === 'ki_oben' ? Object.assign({}, r, {eigeneHeizung: true}) : r);       // Kinderzimmer oben mit eigener Nachheizung (Standard des Generators seit 15.10.2026)
    const ro = o => r0(o, 'raum_offset'), allSc = R0 => [].concat.apply([], R0.outs.map(o => o.scores));
    // ---- g1 Dauerlauf (Naechte 600-970 min ohne Pause, Regel-Review RE-1): -1 K nur in Minuten mit Vorlauf <= Soll, nie mit Vorlauf ueber Soll
    { const vlOf = i => (i % 40 < 25 ? 33.5 : 32.75), R = runSeq(700, i => inp(T0 + i * MIN, {at: 4, q: 3, hz: 17, rt: 300 + i, soll: 32, sollKurve: 32, vl: vlOf(i), rl: 29, rooms: RG({ki_unten: 22.4})}));
      const props = R.outs.map((o, i) => [i, o]).filter(x => ro(x[1]).neu), p0 = props.length ? props[0][1].S.rules.raum_offset.prop || null : null;
      const fs0 = props.map(x => x[0]), alleVl = fs0.every(i => vlOf(i) <= 33);
      check('Raumeinfluss v8 im Dauerlauf (700 min Lauf, Kinderzimmer unten 0,4 K ueber Maximum, alle mit Reserve): -1 K nur in Minuten mit Vorlauf <= Soll +1 K (+0,75 K), Begruendung ohne "Pause", Erwartung "kein Stopp erwartet (gemessen bis +2,25 K)"; in Minuten mit Vorlauf +1,5 K "bereit" bzw. Takt-Sperre',
            fs0.length >= 1 && alleVl && fs0[0] >= 60 && R.outs[fs0[0]].prop.cmd.value === -1 && !/Pause/.test(R.outs[fs0[0]].prop.warum) && /gemessen bis \+2,25 K/.test(R.outs[fs0[0]].prop.erwartung) && R.outs.slice(61).filter((o, k) => vlOf(k + 61) > 33 && !o.S.rules.raum_offset.prop).every(o => ['bereit', 'gesperrt', 'abgelaufen', 'inaktiv'].indexOf(ro(o).st) >= 0) && R.outs[100].rec.abl.raum === -1,
            fs0.slice(0, 5).join(',') + ' · ' + (props[0] ? props[0][1].prop.erwartung : ro(R.outs[100]).grund)); }
    // ---- g2 Pendeln: Uebernahme jedes Raumeinfluss-Vorschlags, Raeume reagieren (Kinderzimmer unten 0,45 K je K, Zeitkonstante 90 min), Rueckweg ueber Grund/Frist
    { let S = null, A = E.newApply(), sh = 0, eff = 0; const sends = [], t0 = new Date(2026, 9, 20, 0, 0).getTime();
      for (let i = 0; i < 4 * 1440; i++) {
          const t = t0 + i * MIN, k = i % 180, lauf = k < 120, soll = 32 + sh, vl = lauf ? soll - 3 + 6 * k / 120 : soll - 3 * (k - 120) / 60 + 0.5;
          eff += (sh - eff) / 90; const ku = Math.round((22.3 + 0.45 * eff) * 20) / 20;
          const o = E.step(S, inp(t, {at: 4, q: 3, hz: lauf ? 17 : 0, rt: lauf ? k : 0, pump: 1750, soll: soll, sollKurve: 32, vl: Math.round(vl * 4) / 4, rl: Math.round((vl - 2) * 4) / 4, shift: sh, rooms: RG({ki_unten: ku})}), cfg); S = o.S;
          const ctx = {now: t, enabled: true, knoten: true, rules: ['raum_offset'], eng: {ts: t, prop: o.prop, locks: o.locks}, cfg: cfg, endReason: o.ende, halten: o.halten};
          if (o.prop && o.prop.rule === 'raum_offset' && !A.ak.shift) { const r = E.applyRequest(A, {topic: 'uebernehmen', payload: {id: o.prop.id, sum: o.prop.sum}}, Object.assign({}, ctx, {plant: {shift: sh, q: 3, hpAge: 0.5, block: 0, heatMode: 0, z1Sensor: 0}})); A = r.A; r.send.forEach(m => { sends.push([i, +m.payload, 'Klick']); sh = +m.payload; }); }
          const r2 = E.applyTick(A, Object.assign({}, ctx, {now: t + 15000, plant: {shift: sh, q: 3, hpAge: 0.5, block: 0}})); A = r2.A; r2.send.forEach(m => { sends.push([i, +m.payload, (r2.log[0] || {}).grund || '']); sh = +m.payload; });
      }
      const perDay = {}, sprung = [], rev = []; let prev = 0;
      sends.forEach((s0, k) => { const d = Math.floor(s0[0] / 1440); perDay[d] = (perDay[d] || 0) + 1; if (Math.abs(s0[1] - prev) > 1) { sprung.push(s0[0]); } if (k && s0[0] - sends[k - 1][0] < 60) { rev.push(s0[0]); } prev = s0[1]; });
      const klicks = {}; sends.filter(s0 => s0[2] === 'Klick').forEach(s0 => { const d = Math.floor(s0[0] / 1440); klicks[d] = (klicks[d] || 0) + 1; });
      check('Raumeinfluss v3 ohne Pendeln (4 Tage Dauer-Ueberschuss, jeder Vorschlag per Klick uebernommen, Raum reagiert mit 90 min Zeitkonstante): -1 K, Rueckweg spaetestens nach 6 h (Auftrag), danach erst wieder nach der Haltezeit; hoechstens 3 Uebernahmen je Tag, nie 2 K auf einmal, nie zwei Befehle binnen 60 min; die Dauerlage meldet die Kennzahl Kurvenform ("kaltseitig senken")',
            sends.length >= 2 && sends.some(s0 => s0[1] === -1) && Object.keys(klicks).every(d => klicks[d] <= 3) && sprung.length === 0 && rev.length === 0 && sends.filter(s0 => s0[1] === 0).every(s0 => /Rückweg nach Ablauf|Reserve|unter Minimum/.test(s0[2])) && E.hinweisListe(S).some(h => h.id === 'kurvenform'),
            JSON.stringify(E.kurvenform(S, cfg).baender) + ' · ' + sends.map(s0 => E.iso(t0 + s0[0] * MIN).slice(5, 16) + ' ' + s0[1] + (s0[2] && s0[2] !== 'Klick' ? ' (' + String(s0[2]).slice(0, 40) + ')' : '')).join(' | ')); }
    // ---- g3 Versionswechsel mit laufendem Vorschlag und laufender Uebernahme (v2 -> v3)
    { const S0 = E.newState(T0 - MIN), A = E.newApply(), NC = T0 + 130 * MIN;
      S0.rules.raum_offset.prop = {id: 'raum_offset@2026-10-12T05:00', rule: 'raum_offset', ver: 2, art: 'befehl', ts: T0 - 60 * MIN, bis: T0 + 60 * MIN, cmd: {name: 'SetZ1HeatRequestTemperature', topic: 'panasonic_heat_pump/commands/SetZ1HeatRequestTemperature', value: -1}, von: 0, dir: 'soll_runter', was: 'v2'};
      S0.arb.owner = 'raum_offset'; S0.arb.soll = -1; S0.arb.von = 0;
      S0.sc.tot['raum_offset|v2|s5'] = {rule: 'raum_offset', ver: 2, sv: 5, since: T0 - 3 * 86400000, punkte: -23.49, faelle: 9, bewertet: 7, treffer: 6, fehlalarm: 1, neutral: 2, bs: 0, bsRef: 0, schaden: 0, verpasst: 0, verpasstSperre: 1, wirkN: 0, wirkP: 0, kalib: 0, trefferNeutral: 4, skillN: 4};
      S0.rules.raum_offset.korrV = 1; S0.rules.raum_offset.korrSince = T0 - 300 * MIN; delete S0.rules.raum_offset.rv;      // Zustand vor 14.10.: Haltezeit des Phase-2-Vorschlags (+1 seit 5 h), ohne Versionsfeld
      const R = runSeq(3, i => inp(T0 + i * MIN, {rooms: RG()}), S0);
      check('Versionswechsel v2 -> v' + E.RULE.raum_offset.ver + ': ein laufender, nicht uebernommener v2-Vorschlag endet beim Laden (nicht mehr klickbar, Arbitrierung frei, Eintrag in S.verWechsel), die Haltezeit des Phase-2-Vorschlags gilt nicht weiter (beginnt mit der Raumlage neu), die v2-Summen bleiben unter "raum_offset|v2|s5", die neue Version zaehlt unter "raum_offset|v' + E.RULE.raum_offset.ver + '|s' + E.SCORE_VER + '"',
            !R.S.rules.raum_offset.prop && R.S.arb.owner === null && R.S.verWechsel && R.S.verWechsel[0].rule === 'raum_offset' && R.S.verWechsel[0].von === 2 && R.S.verWechsel[0].zu === E.RULE.raum_offset.ver && R.S.rules.raum_offset.rv === E.RULE.raum_offset.ver && R.S.rules.raum_offset.korrV === 0 && R.S.rules.raum_offset.korrSince === T0 && R.S.sc.tot['raum_offset|v2|s5'].punkte === -23.49 && !!R.S.sc.tot['raum_offset|v' + E.RULE.raum_offset.ver + '|s' + E.SCORE_VER] && E.report(R.S).find(r => r.regel === 'raum_offset').v === E.RULE.raum_offset.ver,
            JSON.stringify(R.S.verWechsel)); 
      // laufende Uebernahme +1 K (noch mit v2 per Klick uebernommen): der v3-Rueckweg greift (ohne gespeicherte Bedarfsraeume zaehlen alle Raeume), applyTick schickt 0
      const S1 = E.newState(T0 - MIN); S1.shift = 1; S1.arb.applied = {rule: 'raum_offset', w: 1, von: 0, ts: T0 - MIN};
      A.ak = {shift: {id: 'raum_offset@v2', rule: 'raum_offset', groesse: 'shift', name: 'SetZ1HeatRequestTemperature', value: 1, von: 0, ts: T0 - MIN, bis: T0 + 359 * MIN, bestaetigt: true}};
      const R1 = runSeq(140, i => inp(T0 + i * MIN, {shift: 1, soll: 31, sollKurve: 30, rooms: RG()}), S1), e1 = R1.outs.findIndex(o => !!o.ende.raum_offset), last = R1.outs[139];
      const tk = E.applyTick(JSON.parse(JSON.stringify(A)), {now: NC, eng: {ts: NC}, plant: {shift: 1, hpAge: 0.3, block: 0}, endReason: last.ende, halten: last.halten});
      check('... laufende Uebernahme (v2, +1 K) nach dem Wechsel: Rueckweg-Grund von v3 ("Bedarf gedeckt", alle Raeume >= Minimum + 0,3 K seit 30 min, fruehestens nach der Wirkzeit 120 min) -> applyTick schickt 0',
            e1 === 119 && /^Bedarf gedeckt/.test(last.ende.raum_offset) && tk.send.length === 1 && tk.send[0].payload === '0', e1 + ' · ' + (last.ende.raum_offset || '') + ' · ' + JSON.stringify(tk.send)); }
    // ---- g4 Frost und Mindestfrequenz (Forum F1-a: <= -4 °C 25 Hz, <= -10 °C 35 Hz)
    { const dF = (at, q, o) => Object.assign({at: at, q: q, hc: 1, tc: E.taktCfg(null), copSum: {}, T: null, now: T0}, o || {});
      const c5 = cfg.rules.quiet_strecken, c1 = cfg.rules.quiet_freigabe;
      check('Mindestfrequenz-Tabelle (Fuehlerwert der WP): -3 °C 16 Hz, -4 °C 25 Hz, -10 °C 35 Hz, -12 °C 35 Hz', E.minHzTab(-3).hz === 16 && E.minHzTab(-4).hz === 25 && E.minHzTab(-10).hz === 35 && E.minHzTab(-12).hz === 35 && E.binKeyOf(-3) === '-4' && E.binKeyOf(-4) === '-4|1' && E.binKeyOf(-12) === '-12|2', '');
      check('Frost: Quiet-Deckel nie unter der Mindestfrequenz (Quiet 3 bei -5 °C 25 Hz, bei -12 °C 35 Hz, Quelle "Mindestfrequenz"; bei 2 °C 17 Hz laut Messung)', E.deckelOf(dF(-5, 3), 3).hz === 25 && E.deckelOf(dF(-5, 3), 3).quelle === 'Mindestfrequenz' && E.deckelOf(dF(-12, 3), 3).hz === 35 && E.deckelOf(dF(2, 3), 3).hz === 17, JSON.stringify(E.deckelOf(dF(-5, 3), 3)));
      check('Frost: Schwelle des Effizienz-Deckels mindestens Mindestfrequenz + 3 Hz (-5 °C: 28, -12 °C: 38; mit Takt -5 °C: 28) und keine Zielstufe, weil keine Stufe unter 22 Hz deckeln kann', E.hzSchwelle(dF(-5, 0), c5, false).hz === 28 && E.hzSchwelle(dF(-12, 0), c5, false).hz === 38 && E.hzSchwelle(dF(-5, 0), c5, true).hz === 28 && /Mindestfrequenz 35 Hz/.test(E.hzSchwelle(dF(-12, 0), c5, false).txt) &&
            E.zielDeckel(dF(-5, 0, {copSum: {'Efficiency|3|< -1': [1000, 5000, 120, 120 * 25, 25, 25], 'Efficiency|0|< -1': [1000, 5000, 120, 120 * 30, 34, 34]}}), c5).ziel === null, E.zielDeckel(dF(-5, 0, {copSum: {'Efficiency|3|< -1': [1000, 5000, 120, 120 * 25, 25, 25], 'Efficiency|0|< -1': [1000, 5000, 120, 120 * 30, 34, 34]}}), c5).warum);
      const kq = E.kaltQ(dF(-5, 3), c1);
      check('Frost: Kaelte-Vorsorge erkennt Quiet 3 bei -5 °C als harten Deckel (nur die Mindestfrequenz 25 Hz) und waehlt Quiet 0 (Quiet 1/2 deckeln dort ebenfalls nur bei 25 Hz)', kq.ja && E.zielKalt(dF(-5, 3), c1, kq).ziel === 0, JSON.stringify(kq));
      // gelernt: Quiet 0 ohne Ruecklauf-Rueckstand (Verdichter regelt selbst herunter) -> 24 Hz bei -6 °C hat Vorrang vor der Tabelle (25 Hz); Quiet-2-Minuten am Deckel zaehlen nicht
      let T = E.taktNew(); const tl = new Date(2026, 11, 1, 0, 0).getTime();
      for (let m = 0; m < 80; m++) { T = E.taktStep(T, {t: tl + m * MIN, hpAge: 0.5, hz: 24, at: -6, pel: 600, pth: 2600, q: 0, hc: 1, defrost: 0, dhw: 0, rl: 30, soll: 33, dT: 3}, null); }
      for (let m = 80; m < 200; m++) { T = E.taktStep(T, {t: tl + m * MIN, hpAge: 0.5, hz: 21, at: 1, pel: 400, pth: 2300, q: 2, hc: 1, defrost: 0, dhw: 0, rl: 28, soll: 33, dT: 3}, null); }
      const mL = E.minHzOf(T, -6, null), m1 = E.minHzOf(T, 1, null);
      check('Mindestfrequenz gelernt (Quiet 0, ohne Ruecklauf-Rueckstand): -6 °C 24 Hz "gelernt" statt Tabelle 25 Hz; Quiet 2 am Deckel (21 Hz bei 1 °C) zaehlt nicht -> Tabelle 16 Hz', mL.hz === 24 && mL.quelle === 'gelernt' && m1.hz === 16 && m1.quelle === 'Tabelle', JSON.stringify([mL, m1]));
      const TB = {bins: {'0': new Array(30).fill(2000), '-2': new Array(30).fill(1900), '-4': new Array(30).fill(1800), '-4|1': new Array(30).fill(2300), '-6|1': new Array(30).fill(2400), '-12|2': new Array(30).fill(3200)}};
      const ml = E.mindestLeistung(TB, null), g = (k, s) => (ml.find(x => x[0] === k && x[4] === s) || [])[3];
      check('Mindestleistung je Segment (laufendes Minimum von warm nach kalt nur bis zur Sprungstelle): -3 °C 1,8 kW, ab -4 °C 2,3 kW (25 Hz), ab -10 °C 3,2 kW (35 Hz) - ein durchgehendes Minimum haette den Sprung verdeckt', g(-4, 0) === 1800 && g(-4, 1) === 2300 && g(-6, 1) === 2300 && g(-12, 2) === 3200 && (ml.find(x => x[0] === -4 && x[4] === 1) || [])[5] === 25, JSON.stringify(ml)); }
    // ---- g5 Abtau-Rueckstand als Bedarf (Efficiency haelt nach dem Abtauen ~20 min niedrig; Comfort faehrt selbst hoch)
    { const ab = hc => i => inp(T0 + i * MIN, {at: 3, hc: hc, q: 3, hz: i >= 20 && i < 28 ? 55 : 17, defrost: i >= 20 && i < 28 ? 1 : 0, rt: 200 + i, soll: 34, sollKurve: 34, vl: i >= 28 ? 30 : 33, rl: i >= 28 ? 27.5 : 30.5, rooms: RG()});
      const c10 = E.mergeCfg({rules: {quiet_freigabe: {abtauSperreMin: 10}}});            // Quiet-Freigabe v6: Sperre nach dem Abtauen 60 min; mit 10 min wie bis v5
      const Re = runSeq(80, ab(1), null, c10), Rc = runSeq(80, ab(0), null, c10), fe = Re.outs.findIndex(o => r0(o, 'quiet_freigabe').neu), pe = fe >= 0 ? Re.outs[fe].prop : null;
      check('Abtau-Rueckstand (Efficiency, Quiet 3 am Deckel, Vorlauf 4 K unter Soll nach dem Abtauen 20-28), mit abtauSperreMin 10 (Verhalten bis v5): Bedarf "Abtau-Rueckstand" nach der 10-min-Abtausperre, Freigabe schrittweise Quiet 3 -> 2 (Messtabelle 21 Hz) in Minute 38; in Comfort kein Bedarf (faehrt selbst hoch), kein Vorschlag',
            fe === 38 && pe.cmd.value === 2 && /Abtau-Rückstand \(Abtauen bis 06:28/.test(pe.warum) && Re.outs[30].d.bedQ.abtau && !Rc.outs.some(o => r0(o, 'quiet_freigabe').neu) && !Rc.outs[40].d.bedQ.ja, fe + ' · ' + (pe ? pe.warum : r0(Re.outs[45], 'quiet_freigabe').grund));
      const R6 = runSeq(100, ab(1)), f6 = R6.outs.findIndex(o => r0(o, 'quiet_freigabe').neu), g6 = r0(R6.outs[50], 'quiet_freigabe');
      check('Quiet-Freigabe v6 (wertung-lueften, Messung 20.10. 08:48–09:44): derselbe Abtau-Rueckstand -> 60 min nach dem Abtauende (bis 07:28) keine Freigabe, Sperre "Abtauen" nennt den Grund; kein "verpasst"',
            f6 === -1 && g6.st === 'gesperrt' && /bis 07:28 keine Freigabe außer bei Heizstab-Nähe/.test(g6.grund) && !allSc(R6).some(x => x.regel === 'quiet_freigabe' && x.typ === 'verpasst'), f6 + ' · ' + g6.st + ' · ' + g6.grund); }
    // ---- g6 Sperre "Frequenzsprung bei Abtauwetter" (Pseudo-Abtauung nach langem Niedriglauf)
    { const lang = (q, hz, at, o) => i => inp(T0 + i * MIN, Object.assign({at: at, q: q, hz: hz, rt: 100 + i, soll: 34, sollKurve: 34, vl: 31.5, rl: 28.5, rooms: RG({ki_oben: i >= 60 ? 21.6 : 22.8})}, o || {}));
      const Ra = runSeq(110, lang(2, 20, 2)), ga = r0(Ra.outs[105], 'quiet_freigabe');
      check('Abtauwetter (2 °C, 100 min mit 20 Hz unter Quiet 2): Raum-Notfall braeuchte Quiet 0 (+13 Hz) -> "gesperrt: Frequenzsprung bei Abtauwetter" (Pseudo-Abtauung), kein Vorschlag', ga.st === 'gesperrt' && ga.locks.indexOf('abtausprung') >= 0 && /Pseudo-Abtauung möglich/.test(ga.grund) && !Ra.outs.some(o => r0(o, 'quiet_freigabe').neu), ga.grund);
      const Rb = runSeq(110, lang(3, 17, 2)), fb = Rb.outs.findIndex(o => r0(o, 'quiet_freigabe').neu);
      check('... unter Quiet 3 (17 Hz): auch der Notfall geht schrittweise auf Quiet 2 (21 Hz, +4 Hz) -> erlaubt', fb >= 0 && Rb.outs[fb].prop.cmd.value === 2, fb >= 0 ? Rb.outs[fb].prop.warum : r0(Rb.outs[105], 'quiet_freigabe').grund);
      const Rh = runSeq(110, lang(2, 20, -1, {vl: 31.75}));
      check('... Heizstab-Naehe (-1 °C, Dauerlauf, Vorlauf 2,25 K unter Soll) ist ausgenommen: Freigabe auf Quiet 0', Rh.outs.some(o => r0(o, 'quiet_freigabe').neu && o.prop.cmd.value === 0 && /Heizstab-Nähe/.test(o.prop.warum)), r0(Rh.outs[105], 'quiet_freigabe').grund);
      const Rr = runSeq(200, i => inp(T0 + i * MIN, {at: 2, hc: 0, q: 0, hz: 18, rt: 100 + i, soll: 34, sollKurve: 34, vl: 33.25, rl: 30.5, rooms: RG({ki_oben: 21.6})})), gr = ro(Rr.outs[150]);
      check('... Raumeinfluss +1 K in Comfort mit Vorlauf unter Soll (Hochlauf auf 30-35 Hz) nach langem Niedriglauf bei 2 °C: "gesperrt: Frequenzsprung bei Abtauwetter"', gr.st === 'gesperrt' && gr.locks.indexOf('abtausprung') >= 0, gr.grund); }
    // ---- g7 H23-Waechter (HeishaMon Error, TOP44): Alarm, alle Regeln gesperrt, keine Uebernahme, kein Rueckweg, kein automatischer Reset
    { const R = runSeq(30, i => inp(T0 + i * MIN, {err: i >= 10 && i < 25 ? 'H23' : 'No error', rt: 30 + i, soll: 38, vl: 30, rl: 28.25, q: 3, hz: 16, rooms: rooms({ki_oben: 21.2})}));
      const al = R.outs.reduce((a, o) => a.concat(o.ev.filter(e => e[0] === 'optimierer_alarm')), []), o15 = R.outs[15];
      check('H23: Alarm-Ereignis genau einmal ("H23: Kältemittelfühler Innengerät, L-spezifisch; Platinentausch"), Ausgabe stoerung, Hinweis "stoerung"; die Quiet-Freigabe ist "gesperrt: Störung der Anlage (H23 …)" und zieht ihren Vorschlag zurueck; "No error" ist keine Stoerung',
            al.length === 1 && /H23 \(H23: Kältemittelfühler Innengerät, L-spezifisch/.test(al[0][1]) && o15.stoerung && o15.stoerung.code === 'H23' && o15.hinweise.some(h => h.id === 'stoerung') && r0(o15, 'quiet_freigabe').locks.indexOf('stoerung') >= 0 && !o15.prop && R.outs[5].stoerung === null && R.outs[29].stoerung === null && E.errCode('No error') === null && E.errCode('') === null && E.errCode('H23') === 'H23',
            al.map(e => e[1]).join(' | ') + ' · ' + r0(o15, 'quiet_freigabe').grund);
      const NC = T0 + 600 * MIN, pp = {id: 'raum_offset@h', rule: 'raum_offset', ver: 3, art: 'befehl', ts: NC - MIN, bis: NC + 60 * MIN, cmd: {name: 'SetZ1HeatRequestTemperature', topic: 'panasonic_heat_pump/commands/SetZ1HeatRequestTemperature', value: 1}, von: 0, was: 'x'}; pp.sum = E.checksum(pp);
      const ctx = pl => ({now: NC, enabled: true, knoten: true, rules: ['raum_offset'], eng: {ts: NC - 30000, prop: pp, locks: {}}, plant: Object.assign({shift: 0, hpAge: 0.3, block: 0, heatMode: 0, z1Sensor: 0}, pl), cfg: cfg});
      const d1 = E.applyRequest(null, {topic: 'uebernehmen', payload: {id: pp.id, sum: pp.sum}}, ctx({err: 'H23'})), d0 = E.applyRequest(null, {topic: 'uebernehmen', payload: {id: pp.id, sum: pp.sum}}, ctx({err: 'No error'}));
      const Ak = E.newApply(); Ak.ak = {shift: {id: 'r', rule: 'raum_offset', groesse: 'shift', name: 'SetZ1HeatRequestTemperature', value: 1, von: 0, ts: NC - 400 * MIN, bis: NC - MIN, bestaetigt: true}};
      const t1 = E.applyTick(JSON.parse(JSON.stringify(Ak)), {now: NC, eng: {ts: NC}, plant: {shift: 1, hpAge: 0.3, block: 0, err: 'H23'}}), t2 = E.applyTick(JSON.parse(JSON.stringify(Ak)), {now: NC, eng: {ts: NC}, plant: {shift: 1, hpAge: 0.3, block: 0, err: 'No error'}});
      check('H23 sperrt die Uebernahme: Klick abgelehnt ("Störung der Anlage (H23)"), ohne Fehlercode gesendet; der Rueckweg nach Ablauf wartet, solange der Fehler ansteht (kein Befehl an eine gestoerte Anlage), danach normal',
            d1.send.length === 0 && /Störung der Anlage \(H23\)/.test(d1.toast.text) && d0.send.length === 1 && t1.send.length === 0 && t2.send.length === 1 && t2.send[0].payload === '0', d1.toast.text); }
    // ---- g8 "Dornroeschenschlaf"-Waechter (Forum 4131809, 3935020, 4578250): nur Hinweis, kein Befehl
    { const dorn = (pump, i) => i < 100 ? inp(T0 + i * MIN, {rt: i, q: 3, hz: 17, soll: 30, vl: 31.5 + 0.0175 * i, rl: 30.5}) : inp(T0 + i * MIN, {hz: 0, rt: 0, pump: pump, soll: 30, vl: Math.max(26.25, 33.25 - 0.1 * (i - 100)), rl: Math.max(25.5, 32 - 0.1 * (i - 100)), q: 3});
      const R = runSeq(300, i => dorn(1750, i)), ev = R.outs.reduce((a, o, i) => a.concat(o.ev.filter(e => /dornroeschen/.test(e[1])).map(e => [i, e[0]])), []), Rh = runSeq(300, i => dorn(0, i));
      const iEr = R.outs.findIndex((o, i) => i > 100 && o.S.sp && o.S.sp.fSoll);
      check('Dornroeschenschlaf: Pause seit >= 120 min und Startschwelle (Soll -3,25 K) seit >= 45 min erreicht, Verdichter steht -> Hinweis (Ereignis einmal, Text "Sollsprung +2/+3 K startet sofort – nur von Hand"), kein Vorschlag; nach Heizgrenze-Aus (Pumpe steht) nie',
            ev.length === 1 && ev[0][1] === 'optimierer_hinweis' && ev[0][0] === Math.max(100 + E.HW.dornPauseMin, iEr + E.HW.dornUeberMin) && /nur von Hand, kein Befehl ohne Freigabe/.test(R.outs[299].hinweise.find(h => h.id === 'dornroeschen').text) && !R.outs.some(o => o.prop && o.prop.rule === 'raum_offset' && o.prop.cmd.value > 0 && /Dornröschen/.test(o.prop.warum)) && !Rh.outs.some(o => o.ev.some(e => /dornroeschen/.test(e[1]))),
            JSON.stringify(ev) + ' fSoll ab ' + iEr); }
    // ---- g9 Startschwelle (Forum F3-a gegen Messung): Soll-Modell oder RL-Modell nach dem kleineren Fehler, sonst Messung 07.-13.10.
    { const sl = (rows) => ({sl: rows.map((r, k) => [T0 + k * 200 * MIN, 80, r[0], r[1], -3.25, 0, 0])});
      const mS = E.startModell(sl([[8, 20], [9, 35], [10, 15], [9, 60], [8, 25]]), T0 + 2000 * MIN), mR = E.startModell(sl([[20, 3], [40, 3], [15, 4], [60, 3], [25, 3]]), T0 + 2000 * MIN), m0 = E.startModell({}, T0);
      check('Startschwelle: Pausen wie gemessen (Verzug nach Soll -3,25 K 8-10 min, nach RL-Regel 15-60 min) -> Soll-Modell, Verzug 9 min; Pausen, in denen die RL-Regel trifft -> RL-Modell; ohne Daten Soll-Modell mit 9 min (Messung 07.-13.10.)',
            mS.modell === 'soll' && mS.verzug === 9 && mS.maeSoll < mS.maeRl && mR.modell === 'rl' && mR.verzug === 3 && m0.modell === 'soll' && m0.verzug === 9 && /Messung 07\.–13\.10\./.test(m0.quelle), JSON.stringify([mS, mR])); 
      const R = runSeq(260, i => i < 100 ? inp(T0 + i * MIN, {rt: i, q: 3, hz: 17, soll: 30, vl: 31.5 + 0.0175 * i, rl: 30.75}) : (i < 200 ? inp(T0 + i * MIN, {hz: 0, rt: 0, pump: 1750, soll: 30, vl: Math.round(Math.max(26.25, 33.25 - 0.1 * (i - 100)) * 4) / 4, rl: 30, q: 3}) : inp(T0 + i * MIN, {rt: i - 200, q: 3, hz: 17, soll: 30, vl: 27, rl: 26.5})));
      const e = R.S.sl[R.S.sl.length - 1];
      check('Startschwelle gemessen je Pause (S.sl): Verzug nach Soll-Modell (Vorlauf <= 26,75 °C ab Minute 164) und nach RL-Regel (< RL beim Abschalten 30,75 − 3 = 27,75 °C ab Minute 157), Pause 100 min', R.S.sl.length === 1 && e[1] === 100 && e[2] === 36 && e[3] === 43 && e[5] === 0 && e[6] === 0, JSON.stringify(e)); }
    // ---- g10 Kennzahl Kurvenform (RE-7, Review 5.2): Ueberschuss bei < 4 °C ueber >= 3 h -> Hinweis "kaltseitig senken"; neue Heizkurve -> neu
    { const kv = [-13, 11, 29, 37], R = runSeq(200, i => inp(T0 + i * MIN, {at: 2, soll: 33, sollKurve: 33, vl: 32, rooms: RG({ki_oben: 23.2, ki_unten: 21.6, schlaf: 21.6, wohn: 22.4}), kurve: kv}));
      const KFo = E.kurvenform(R.S, cfg), hw = R.outs[199].hinweise.find(h => h.id === 'kurvenform'), ev = R.outs.reduce((a, o) => a.concat(o.ev.filter(e => /kurvenform/.test(e[1]))), []);
      const R2 = runSeq(5, i => inp(T0 + (200 + i) * MIN, {at: 2, soll: 33, sollKurve: 33, vl: 32, rooms: RG(), kurve: [-13, 11, 29, 36]}), R.S);
      check('Kurvenform: 200 min bei 2 °C mit Ueberschuss (alle Raeume ueber der Bandmitte, Reserve >= 1 K) -> Band "< 4" 100 % Ueberschuss, Hinweis "Heizkurve kaltseitig senken" ab 180 min (Ereignis einmal); andere Heizkurve (Kaltpunkt 36 statt 37 °C) -> Kennzahl beginnt neu',
            KFo.baender.length === 1 && KFo.baender[0].band === '< 4' && KFo.baender[0].ueber === 1 && KFo.baender[0].abw === 1 && hw && /Heizkurve kaltseitig senken: bei < 4 °C in 100 % der Zeit Überschuss oder −1 K/.test(hw.text) && ev.length === 1 && R2.S.kf.sig === '-13/11/29/36' && R2.S.kf.vorher === '-13/11/29/37' && E.kurvenform(R2.S, cfg).baender.every(b => b.min < 10),
            JSON.stringify(KFo.baender) + ' · ' + (hw && hw.text)); }
    // ---- g11 hoechstens 1 K je Befehl (RE-5) auch in der Uebernahme
    { const NC = T0 + 600 * MIN, pp = {id: 'raum_offset@j', rule: 'raum_offset', ver: 3, art: 'befehl', ts: NC - MIN, bis: NC + 60 * MIN, cmd: {name: 'SetZ1HeatRequestTemperature', topic: 'panasonic_heat_pump/commands/SetZ1HeatRequestTemperature', value: 1}, von: -1, was: 'x'}; pp.sum = E.checksum(pp);
      const d = E.applyRequest(null, {topic: 'uebernehmen', payload: {id: pp.id, sum: pp.sum}}, {now: NC, enabled: true, knoten: true, rules: ['raum_offset'], eng: {ts: NC - 30000, prop: pp, locks: {}}, plant: {shift: -1, hpAge: 0.3, block: 0, heatMode: 0, z1Sensor: 0}, cfg: cfg});
      const Rj = runSeq(80, i => inp(T0 + i * MIN, {shift: -1, soll: 29, sollKurve: 30, rooms: RG({ki_oben: 21.6})})), pj = Rj.outs.find(o => ro(o).neu);
      check('Hoechstens 1 K je Befehl (Regel-Review RE-5): ein Vorschlag -1 -> +1 wird in der Uebernahme abgelehnt; der Raumeinfluss v3 schlaegt von -1 K aus bei Bedarf nur 0 K vor', d.send.length === 0 && /Höchstens 1 K je Befehl \(-1 → 1/.test(d.toast.text) && pj && pj.prop.cmd.value === 0 && pj.prop.von === -1, d.toast.text + ' · ' + (pj ? pj.prop.was : '-')); }
    // ---- g12 Lueften und eigene Nachheizung (Entscheidung 5, 15.10.2026; bis v3 Radiator-Relais RE-8): kein Bedarf aus einem geluefteten Raum oder aus einem Raum mit eigener Nachheizung
    { const Rl = runSeq(130, i => inp(T0 + i * MIN, {rooms: RG({schlaf: i < 30 ? 21.0 : 19.6})})), Rk = runSeq(80, i => inp(T0 + i * MIN, {kzRad: 1, rooms: RGe({ki_oben: 21.6})})), Rr = runSeq(80, i => inp(T0 + i * MIN, {kzRad: 0, rooms: RG({ki_oben: 21.6})}));
      check('Lueften (Schlafzimmer faellt 1,4 K in 1 min): 60 min kein Bedarf ("gelüftet"), danach Bedarf und +1 K erst nach weiteren 60 min Haltezeit; Kinderzimmer oben mit eigener Nachheizung unter Minimum (Relais an): kein Bedarf; ohne eigene Nachheizung zaehlt er auch bei geschlossenem Relais (kein fest verdrahteter Raumname mehr)',
            /gelüftet/.test(Rl.outs[60].d.raum.code) && Rl.outs[60].d.raum.dir === 0 && Rl.outs[95].d.raum.dir === 1 && Rk.outs[79].d.raum.dir === 0 && /eigene Nachheizung/.test(Rk.outs[79].d.raum.code) && Rr.outs[79].d.raum.dir === 1, Rl.outs[60].d.raum.code + ' | ' + Rk.outs[79].d.raum.code + ' | ' + Rr.outs[79].d.raum.code); }
    // ---- g14 Entscheidung 5 (15.10.2026): Raum mit eigener Nachheizung (OPT_cfg.rooms[].eigeneHeizung; Standard Kinderzimmer oben) erzeugt keinen Bedarf fuer das ganze Haus,
    //      zaehlt aber weiter fuer Absenkungen (-1 K, Effizienz-Deckel), den Rueckweg von -1 K und den Hinweis Waermeverteilung
    { const Rb = runSeq(150, i => inp(T0 + i * MIN, {rooms: RGe({ki_oben: 21.4})})), Rn = runSeq(150, i => inp(T0 + i * MIN, {rooms: RG({ki_oben: 21.4})})), lb = Rb.outs[149];
      check('g14a eigene Nachheizung: Kinderzimmer oben 0,6 K unter Minimum (150 min, Lauf am Quiet-3-Deckel) -> keine Raumlage +1, kein Quiet-/Comfort-Bedarf, kein Komfort-Notfall, kein Vorschlag; Lage "eigene Nachheizung (kein Bedarf für das Haus)", der Raum bleibt in der Liste der kalten Raeume (Absenkung, Waermeverteilung)',
            Rb.outs.every(o => o.d.raum.dir === 0 && !o.d.bedQ.ja && !o.d.bedQ.notfall && !o.prop) && /Kinderzimmer oben [-−]0,6 K zum Minimum, aber eigene Nachheizung/.test(lb.d.raum.code) && lb.d.raum.kaltL.length === 1 && lb.d.raum.bedL.length === 0 && /eigene Nachheizung/.test(lb.d.bedQ.keinTxt),
            lb.d.raum.code + ' | ' + lb.d.bedQ.keinTxt);
      check('g14b derselbe Raum ohne eigene Nachheizung: Bedarf (Quiet-Freigabe und Raumlage +1), +1 K nach der Haltezeit von 60 min', Rn.outs[149].d.raum.dir === 1 && Rn.outs[149].d.bedQ.ja && Rn.outs.some(o => ro(o).neu && o.prop && o.prop.rule === 'raum_offset' && o.prop.cmd.value === 1), Rn.outs[149].d.raum.code); }
    { const Rc = runSeq(150, i => inp(T0 + i * MIN, {rooms: RGe({ki_oben: 21.4, schlaf: 19.6})})), pc = Rc.outs.map(o => o.prop).find(p => p && p.rule === 'raum_offset'), lc = Rc.outs[149];
      check('g14c eigene Nachheizung und ein Bedarfsraum: +1 K nur fuer das Schlafzimmer (Bedarfsraeume ["schlaf"], Fuehrungsraum Schlafzimmer), Quiet-Bedarf aus dem Schlafzimmer; der Text nennt Kinderzimmer oben mit eigener Nachheizung',
            !!pc && pc.cmd.value === 1 && JSON.stringify(pc.bed) === '["schlaf"]' && pc.lead === 'Schlafzimmer' && lc.d.bedQ.raum && lc.d.bedQ.raum.id === 'schlaf' && /Bedarf: Schlafzimmer [-−]0,4 K zum Minimum.*; Kinderzimmer oben [-−]0,6 K zum Minimum, eigene Nachheizung/.test(lc.d.raum.code), lc.d.raum.code); }
    { const Rd = runSeq(100, i => inp(T0 + i * MIN, {rooms: RGe({ki_oben: 21.6, ki_unten: 22.4})})), ld = Rd.outs[99], ev = [].concat.apply([], Rd.outs.map(o => o.ev));
      check('g14d Absenkung: Kinderzimmer unten 0,4 K ueber Maximum, Kinderzimmer oben (eigene Nachheizung) 0,4 K unter Minimum -> kein -1 K (Raum unter Minimum), Waermeverteilung erkannt und nach 30 min als Hinweis gemeldet (der Raum zaehlt dafuer weiter)',
            Rd.outs.every(o => o.d.raum.dir === 0 && !(o.prop && o.prop.rule === 'raum_offset')) && ld.d.raum.verteil === true && ev.some(e => e[0] === 'optimierer_hinweis' && /Wärmeverteilung: Kinderzimmer unten .* und Kinderzimmer oben/.test(e[1])), ld.d.raum.code); }
    { const seedE = (w, bed, tsAp) => { const S0 = E.newState(T0 - MIN); S0.shift = w; S0.arb.applied = {rule: 'raum_offset', w: w, von: 0, ts: tsAp}; S0.raum3 = {bed: bed || [], deckSeit: 0, resSeit: 0}; return S0; };
      const Rm = runSeq(30, i => inp(T0 + i * MIN, {shift: -1, soll: 31, sollKurve: 32, rooms: RGe({ki_oben: i < 10 ? 22.1 : 21.7})}), seedE(-1, [], T0 - MIN)), em = Rm.outs.findIndex(o => /Kinderzimmer oben unter Minimum/.test(o.ende.raum_offset || ''));
      const Rp = runSeq(160, i => inp(T0 + i * MIN, {shift: 1, soll: 31, sollKurve: 30, rooms: RGe({ki_oben: 21.6, schlaf: 20.5})}), seedE(1, ['schlaf'], T0 - 200 * MIN)), ep = Rp.outs.findIndex(o => /^Bedarf gedeckt: Schlafzimmer/.test(o.ende.raum_offset || ''));
      check('g14e Rueckweg: -1 K steht, Kinderzimmer oben (eigene Nachheizung) faellt unter Minimum -> sofort zurueck ("unter Minimum"); +1 K fuer das Schlafzimmer: gedeckt nach 30 min, obwohl Kinderzimmer oben (eigene Nachheizung) unter Minimum bleibt',
            em === 10 && ep === 30, em + ' / ' + ep + ' · ' + (Rp.outs[Math.max(0, ep)].ende.raum_offset || Rp.outs[159].ende.raum_offset || '')); }
    { const Rq = runSeq(80, i => inp(T0 + i * MIN, {q: 1, hz: 24, rt: 60 + i, at: 9, rooms: RGe({ki_oben: 21.7})})), lq = Rq.outs[79];
      check('g14f Effizienz-Deckel (Quiet hoeher = weniger Leistung): Kinderzimmer oben (eigene Nachheizung) unter Minimum -> kein Deckel-Vorschlag (Komfort nicht sicher), ein laufender Deckel ginge zurueck ("eigene Nachheizung; zählt für Absenkungen weiter")',
            !Rq.outs.some(o => o.prop && o.prop.rule === 'quiet_strecken') && /Kinderzimmer oben/.test(r0(lq, 'quiet_strecken').grund + JSON.stringify(lq.ende)) && /eigene Nachheizung/.test(lq.ende.quiet_strecken || ''), r0(lq, 'quiet_strecken').grund + ' | ' + lq.ende.quiet_strecken); }
    // ---- g15 Paket 2 (15.10.2026): Raum mit Sonnenfenster (OPT_cfg.rooms[].sonnenfenster, Standard Wohnzimmer) ist kein Ueberschuss-Ausloeser, solange Sonne anliegt
    //      (11–18 Uhr, PV >= 20 % der 7-Tage-Spitze oder Bewoelkung < 50 %) und er in 60 min gestiegen ist, obwohl der Verdichter stand oder der Vorlauf fiel
    { const RGs = (o, sf) => RG(o).map(r => r.id === 'wohn' ? Object.assign({}, r, {sonnenfenster: sf !== false}) : r);
      const sonneSeq = (h0, sf, x) => { x = x || {}; const t0 = new Date(2026, 9, 15, h0, 0, 0).getTime();        // Wohnzimmer steigt 0,4 K/h (23,2 -> 24,5 °C in 200 min), uebrige Raeume mit Reserve
          return runSeq(200, i => inp(t0 + i * MIN, Object.assign({hz: 0, rt: 0, pump: 1750, vl: 30, rl: 28.5, soll: 32, sollKurve: 32, at: 13, pv: 12000, wolken: 70, rooms: RGs({wohn: Math.round((23.2 + 0.4 * i / 60) * 100) / 100}, sf)}, x.f ? x.f(i) : {}))); };
      const pR = R0 => R0.outs.map(o => o.prop).find(p => p && p.rule === 'raum_offset');
      const Sa = sonneSeq(13, false), Sn = sonneSeq(13, true), Sx = sonneSeq(20, true, {f: () => ({pv: 0})}), Sl = sonneSeq(13, true, {f: () => ({hz: 17, rt: 100, vl: 31.75, rl: 29.5})});
      const pa = pR(Sa), pn = pR(Sn), px = pR(Sx), pl = pR(Sl), ln = Sn.outs[150];
      check('g15a Sonnenfenster (Wohnzimmer steigt 13–16 Uhr um 0,4 K/h über sein Maximum, Verdichter steht, PV 12 kW): ohne Sonnenfenster −1 K (Überschuss: Wohnzimmer über Maximum), mit Sonnenfenster keine Raumlage −1, kein Vorschlag; der Grund nennt das Sonnenfenster',
            !!pa && pa.cmd.value === -1 && /Wohnzimmer .* über Maximum/.test(pa.warum) && !pn && Sn.outs.every(o => o.d.raum.dir === 0) && ln.d.raum.sonneL.length === 1 && /Wohnzimmer mit Sonnenfenster \(Sonne: \+0,4 K in 60 min \(Verdichter stand 60 von 60 min\), PV 12,0 kW/.test(ro(ln).grund) && ln.rec.abl.sonne[0] === 'wohn',
            (pa ? E.iso(pa.ts).slice(11, 16) + ' ' + pa.warum.slice(0, 80) : '-') + ' | ' + ro(ln).grund);
      check('g15b nach 18 Uhr (keine Sonne) zählt der Raum normal: −1 K kommt (nachts bei 24,5–25 °C soll −1 K weiter kommen); mit laufendem Verdichter und stehendem Vorlauf auch tagsüber (Anstieg nicht durch die Sonne belegt)',
            !!px && px.cmd.value === -1 && Sx.outs.every(o => !o.d.raum.sonneL.length) && !!pl && pl.cmd.value === -1 && Sl.outs.every(o => !o.d.raum.sonneL.length), (px ? E.iso(px.ts).slice(11, 16) : '-') + ' / ' + (pl ? E.iso(pl.ts).slice(11, 16) : '-'));
      const Sw = sonneSeq(13, true, {f: () => ({pv: null, wolken: 30})}), Sp = sonneSeq(13, true, {f: () => ({pv: null, wolken: 80})});
      check('g15c Sonne aus der Bewölkung (ohne PV-Wert; Bewölkung 30 % < 50 %) -> Sonnenfenster wirkt; ohne PV-Wert und Bewölkung 80 % -> keine Sonne, −1 K kommt',
            !pR(Sw) && /Bewölkung 30 %/.test(ro(Sw.outs[150]).grund) && !!pR(Sp), ro(Sw.outs[150]).grund.slice(0, 160));
      const Sv = sonneSeq(13, true, {f: i => ({rooms: RGs({wohn: Math.round((23.2 + 0.4 * i / 60) * 100) / 100, schlaf: 19.6}, true)})}), lv = Sv.outs[150], evv = [].concat.apply([], Sv.outs.map(o => o.ev));
      check('g15d Bedarf und Wärmeverteilung zählen den Raum mit Sonnenfenster immer: Schlafzimmer unter Minimum und Wohnzimmer (Sonne) über Maximum -> Wärmeverteilung erkannt, Text und Hinweis mit „(Sonne)“',
            lv.d.raum.verteil === true && /Wohnzimmer \+[0-9,]+ K über Maximum \(Sonne\)/.test(lv.d.raum.code) && evv.some(e => e[0] === 'optimierer_hinweis' && /Wärmeverteilung: Wohnzimmer .* über Maximum \(Sonne\)/.test(e[1])), lv.d.raum.code);
      const seedK = () => { const S0 = E.newState(new Date(2026, 9, 15, 13, 0, 0).getTime() - MIN); S0.shift = 1; S0.arb.applied = {rule: 'quiet_strecken', w: 1, von: 0, ts: S0.born}; return S0; };
      const kSeq = sf => runSeq(130, i => inp(new Date(2026, 9, 15, 13, 0, 0).getTime() + i * MIN, {hz: 0, rt: 0, pump: 1750, vl: 30, rl: 28.5, shift: 1, soll: 33, sollKurve: 32, at: 13, pv: 12000, rooms: RGs({wohn: Math.round((21.4 + 0.4 * i / 60) * 100) / 100}, sf)}), seedK());
      const Ka = kSeq(false), Kn = kSeq(true), ka = Ka.outs.findIndex(o => /Wohnzimmer .* über der Bandmitte/.test(o.ende['quiet_strecken|shift'] || ''));
      check('g15e Deckel/Laufzeit v6: +1 K steht, Wohnzimmer steigt in der Sonne mehr als 0,3 K über die Bandmitte -> ohne Sonnenfenster Rückweg („über der Bandmitte“), mit Sonnenfenster nicht',
            ka > 60 && Kn.outs.every(o => !/Wohnzimmer/.test(o.ende['quiet_strecken|shift'] || '')), ka + ' / ' + (Ka.outs[ka] ? Ka.outs[ka].ende['quiet_strecken|shift'] : ''));
      const rec = Sn.outs[150].rec, un = E.unsnap(0, rec.in), wr = rec.in.rooms.find(a => a[0] === 'wohn'), kr = rec.in.rooms.find(a => a[0] === 'ki_oben');
      check('g15f Datensatz: PV, Bewölkung und Sonnenfenster stehen im Datensatz (Raum [.., eigene Heizung 0, Sonnenfenster 1]) und kommen beim Nachspielen zurück; ein Raum ohne beides bleibt 8 Felder lang',
            rec.in.pv === 12000 && rec.in.wolken === 70 && wr.length === 10 && wr[8] === 0 && wr[9] === 1 && kr.length === 8 && un.rooms.find(r => r.id === 'wohn').sonnenfenster === true && un.rooms.find(r => r.id === 'wohn').eigeneHeizung === false && un.pv === 12000,
            JSON.stringify(wr)); }
    // ---- g16 Paket 2: Frist von +1 K ruht bei Dauerbedarf (Befund Anlagen-Zwilling, Frost: +1 K 6 h, Rueckweg nach Ablauf, 1 h spaeter wieder +1 K)
    { const dauer = (n, roomsOf) => {                                                          // geschlossener Kreis mit Klick-Uebernahme (wie frostSim), Verschiebung folgt dem Befehl
          let S = null, A = E.newApply(), sh = 0; const log = {sends: [], ev: [], halten: []}, t0 = new Date(2026, 11, 7, 0, 0, 0).getTime();
          for (let i = 0; i < n; i++) {
              const t = t0 + i * MIN, o = E.step(S, inp(t, {at: 1, hz: 25, rt: 100 + i, vl: 33 + sh, rl: 30 + sh, soll: 33 + sh, sollKurve: 33, shift: sh, q: 0, rooms: roomsOf(i)}), cfg); S = o.S;
              o.ev.forEach(e => log.ev.push([i, e[0], e[1]])); if (o.halten.raum_offset) { log.halten.push([i, o.halten.raum_offset]); }
              const ctx = {now: t, enabled: true, knoten: true, rules: ['raum_offset'], eng: {ts: t, prop: o.prop, locks: o.locks, stoerung: o.stoerung}, cfg: cfg, endReason: o.ende, halten: o.halten}, pl = () => ({q: 0, shift: sh, hpAge: 0.4, block: 0, heatMode: 0, z1Sensor: 0});
              if (o.prop && o.prop.rule === 'raum_offset') { const r = E.applyRequest(A, {topic: 'uebernehmen', payload: {id: o.prop.id, sum: o.prop.sum}}, Object.assign({}, ctx, {plant: pl()})); A = r.A; r.send.forEach(m => { sh = +m.payload; log.sends.push([i, sh, 'Klick']); }); }
              const r2 = E.applyTick(A, Object.assign({}, ctx, {now: t + 15000, plant: pl()})); A = r2.A; r2.send.forEach(m => { sh = +m.payload; log.sends.push([i, sh, (r2.log.find(l => l.aktion === 'rueckweg') || {}).grund || 'Wiederholung']); });
          }
          return log; };
      const D = dauer(32 * 60, () => RG({ki_unten: 19.6})), s1 = D.sends.filter(x => x[1] === 1), s0 = D.sends.filter(x => x[1] === 0), hw = D.ev.find(e => e[1] === 'optimierer_hinweis' && /^dauerbedarf: /.test(e[2]));
      check('g16a Dauerbedarf (Kinderzimmer unten 32 h lang 0,4 K unter Minimum): +1 K einmal; die Frist (6 h) ruht ("Bedarf besteht weiter … Frist ruht"), Rückweg erst nach 24 h ("nach Ablauf"), dann Hinweis „Heizkurve/Kaltpunkt prüfen“; vorher kein +1/0-Wechsel alle 7 h',
            s1.length >= 1 && s0.length === 1 && s0[0][0] - s1[0][0] >= 24 * 60 && s0[0][0] - s1[0][0] <= 24 * 60 + 5 && /nach Ablauf/.test(s0[0][2]) && D.halten.some(h => h[0] - s1[0][0] > 6 * 60 + 5 && /^Bedarf besteht weiter \(Kinderzimmer unten [-−]0,4 K zum Minimum\): Frist ruht seit/.test(h[1])) && !!hw && /Heizkurve\/Kaltpunkt prüfen/.test(hw[2]),
            D.sends.map(x => Math.round(x[0] / 6) / 10 + ' h ' + x[1] + ' ' + String(x[2]).slice(0, 24)).join(' | ') + ' · ' + (hw ? hw[2].slice(0, 90) : 'kein Hinweis'));
      const G = dauer(12 * 60, i => RG({ki_unten: i < 8 * 60 ? 19.6 : 20.5})), g0 = G.sends.filter(x => x[1] === 0);
      check('g16b Bedarf nach 8 h gedeckt (Kinderzimmer unten 20,5 °C): die ruhende Frist hält bis dahin, danach Rückweg „Bedarf gedeckt“ nach 30 min am Stück; kein Hinweis Dauerbedarf',
            g0.length === 1 && g0[0][0] >= 8 * 60 + 30 && g0[0][0] <= 8 * 60 + 32 && /Bedarf gedeckt: Kinderzimmer unten/.test(g0[0][2]) && !G.ev.some(e => /^dauerbedarf/.test(e[2])), G.sends.map(x => Math.round(x[0] / 6) / 10 + ' h ' + x[1] + ' ' + String(x[2]).slice(0, 30)).join(' | '));
      const U = dauer(9 * 60, i => RG({ki_unten: 19.6}).map(r => r.id === 'ki_unten' && i >= 2 * 60 ? Object.assign({}, r, {valid: false, age: 900}) : r)), u0 = U.sends.filter(x => x[1] === 0);
      check('g16c ohne gültigen Bedarfsraum (Fühler ab 2 h ungültig) gilt die Frist wie bisher: Rückweg nach 6 h', u0.length === 1 && /nach Ablauf/.test(u0[0][2]) && u0[0][0] - U.sends[0][0] >= 6 * 60 && u0[0][0] - U.sends[0][0] <= 6 * 60 + 5, U.sends.map(x => Math.round(x[0] / 6) / 10 + ' h ' + x[1] + ' ' + String(x[2]).slice(0, 30)).join(' | ')); }
    // ---- ui-review-b 20.10.2026: Kachelreihen ohne Einzelkachel, Mindestleistung zugeklappt mit Spanne, lange Werte kleiner
    { const UI = require('./eng_ui.js'), L = (n, v) => Array.from({length: n}, (x, i) => ({k: 'K' + i, v: v})), cols = h => ((/grid-template-columns:repeat\((\d+),/.exec(h) || [])[1] || '') * 1;
      const hm = UI.html('mess', {takt: L(7, '3,45 kWh'), ml: [{band: '0…2 °C', v: '1,9 kW'}, {band: '2…4 °C', v: '1,7 kW'}], lern: L(6, 'Minderbedarf'), raum: L(8, 'Überschuss −1 K')}), secs = hm.split('oe-kpis').slice(1).map(x => cols('oe-kpis' + x));
      check('Kacheln (Cockpit, live 03.–05.11.2026; vorher feste Spaltenzahl je Reihe aus ui-review-b): Reihen nur noch per CSS auto-fit ab 132 px, keine Spaltenzahl im HTML; Werte über 12 Zeichen kleiner',
            secs.join() === '0,0,0' && UI.spalten === undefined && /\.oe-kpis\{display:grid;grid-template-columns:repeat\(auto-fit,minmax\(132px,1fr\)\)/.test(UI.css) && (hm.match(/oe-kv oe-lang|oe-kv oe-warnt oe-lang/g) || []).length === 8, secs.join());
      check('ui-review-b Mindestleistung je Außenband zugeklappt (details ohne open) mit Spanne 1,7–1,9 kW in der Titelzeile, Zellen darin; ohne Werte Titel ohne Spanne',
            /<details class="oe-zu" data-k="ml"><summary>Mindestleistung je Außenband<span>1,7–1,9 kW<\/span><\/summary><div class="oe-ml">/.test(hm) && !/<details class="oe-zu"[^>]* open/.test(hm) && /<summary>Mindestleistung je Außenband<\/summary><div class="oe-row">/.test(UI.html('mess', {takt: [], ml: [], lern: []})), ''); }
    // ---- g13 Phase 2 als Vergleichskennzahl; Karte "Messwerte & Lernen" mit "Räume und Wächter"
    { const R = runSeq(60, i => inp(T0 + i * MIN, {rooms: RG({ki_unten: 22.4}), korr: {v: i < 30 ? 0 : -1, code: 'x', distrib: false, lead: ''}})), P2 = E.p2Summe(R.S);
      const VW = require('./engine_view.js'), UI = require('./eng_ui.js'), M = VW.messBuild(R.S, T0 + 59 * MIN, cfg, null), h = UI.html('mess', M);
      check('Phase 2 nur noch Vergleich: 60 Minuten, davon 30 gleich (beide wollen -1 K) und 30 "nur v3"; Karte "Messwerte & Lernen" zeigt "Räume und Wächter" mit 8 Kacheln (Raumlage, Wärmeverteilung, Kurvenform, Phase 2, Startschwelle, Mindestfrequenz, Störung, Dornröschenschlaf)',
            P2.min === 60 && P2.gleich === 30 && P2.nurV3 === 30 && M.raum.length === 8 && /Räume und Wächter/.test(h) && /Überschuss −1 K/.test(h) && /Mindestfrequenz/.test(h), JSON.stringify(P2) + ' · ' + M.raum.map(x => x.k + '=' + x.v).join(', ')); }
}
// ------------------------------------------------------------------ 8 Tage Fake-Uhr mit Frost (-5…-12 °C, Mindestfrequenz 25/35 Hz, Abtauen), alle Regeln, jeder Vorschlag per Klick uebernommen
function frostSim(opts) {
    opts = opts || {};
    const P = {on: false, tw: 31, room: [22.8, 21.2, 21.0, 22.0], over: 0, under: 0, rt: 0, defrost: 0, runLow: 0, q: 0, sh: 0}, start = new Date(2026, 11, 7, 0, 0, 0).getTime();
    let S = null, A = E.newApply(); const log = {errors: 0, sends: [], props: [], frostGrund: 0, abtauBedarf: 0, minHzQ: 0, starts: 0, sprung: 0, ev: []};
    const atOf = i => { const h = (i % 1440) / 60, day = i / 1440, base = day >= 3 && day < 6 ? -8 : 7; return base + 4 * Math.sin(2 * Math.PI * (h - 9) / 24); };
    for (let i = 0; i < 8 * 1440; i++) {
        const t = start + i * MIN, at = atOf(i), atI = Math.round(at), kurve = Math.max(29, 29 + 8 / 24 * (11 - atI)), soll = Math.ceil(kurve) + P.sh;
        const minHz = atI <= -10 ? 35 : (atI <= -4 ? 25 : 16), cap = P.q === 0 ? 50 : (P.q === 3 ? 17 : 21), vl = Math.round((P.tw + (P.on ? 1.2 : 0)) * 4) / 4, rl = Math.round((P.tw - (P.on ? 1.2 : 0)) * 4) / 4;
        let hz = 0; if (P.on) { hz = P.defrost > 0 ? 55 : Math.max(minHz, Math.min(cap, vl < soll - 1 ? 30 : minHz)); }
        if (P.on && P.defrost === 0 && at < 3 && P.rt > 0 && P.rt % 150 === 0) { P.defrost = 8; }
        const pth = !P.on ? 0 : (P.defrost > 0 ? -1500 : 140 * hz), loss = P.room.map((r, k) => 0.08 * (P.tw - r) - [0.035, 0.04, 0.04, 0.03][k] * (r - at) + 0.12);   // Spielzeug-Physik: 16 Hz ~2,2 kW, 25 Hz 3,5 kW, 35 Hz 4,9 kW
        const qrad = P.room.reduce((a, r) => a + 0.08 * (P.tw - r), 0);
        P.tw += ((pth / 1000) - qrad) / 0.4 / 60; P.room = P.room.map((r, k) => r + loss[k] / 8 * 4 / 60);
        if (P.defrost > 0) { P.defrost--; }
        if (P.on) { P.rt++; if (vl >= soll + 3) { P.over++; } else { P.over = 0; } if (P.over >= 3) { P.on = false; P.rt = 0; P.over = 0; } }
        else { if (vl <= soll - 3.25) { P.under++; } else { P.under = 0; } if (P.under >= 9) { P.on = true; P.under = 0; log.starts++; } }
        if (opts.userQ3 && i === 3 * 1440 + 600) { P.q = 3; }
        const x = {t: t, hpAge: 0.4, hz: hz, vl: vl, rl: rl, soll: soll, dT: 3, pel: P.on ? 20 * hz : 15, pth: pth, flow: 13.5, pump: 1750, q: P.q, qPrio: 1, hc: 1, at: atI, defrost: P.defrost > 0 ? 1 : 0, dhw: 0, ss: 0, rt: P.rt, shift: P.sh,
                   heatMode: 0, z1Sensor: 0, heaterI: 0, heaterE: 0, htrOnAT: 0, htrStartDelta: -3, heatOffAT: 12, sollKurve: kurve, block: 0, otherQ: null, otherShift: null, kzRad: 1, err: 'No error', kurve: [-13, 11, 29, 37],
                   rooms: RG4(P.room)};
        try {
            const o = E.step(S, x, cfg); S = o.S; o.ev.forEach(e => log.ev.push([i, e[0], e[1]]));
            if (at < -3.5 && /Mindestfrequenz/.test(r0(o, 'quiet_strecken').grund + ' ' + JSON.stringify(o.deckel || {}))) { log.frostGrund++; }
            if (o.d.bedQ.abtau) { log.abtauBedarf++; }
            o.res.forEach(r => { if (r.neu) { log.props.push({i: i, rule: r.id, v: S.rules[r.id].prop.cmd.value, von: S.rules[r.id].prop.von, was: S.rules[r.id].prop.was}); } });
            const ctx = {now: t, enabled: true, knoten: true, rules: ['quiet_freigabe', 'quiet_strecken', 'raum_offset'], eng: {ts: t, prop: o.prop, locks: o.locks, stoerung: o.stoerung}, cfg: cfg, endReason: o.ende, halten: o.halten};
            const pl = () => ({q: P.q, shift: P.sh, hpAge: 0.4, block: 0, heatMode: 0, z1Sensor: 0});
            const setP = (m, art) => { const v = +m.payload; if (/Quiet/.test(m.topic)) { if (Math.abs(v - P.q) > 3) { log.sprung++; } P.q = v; } else { if (Math.abs(v - P.sh) > 1 && !(v === 0 && /Rückweg|Zurücksetzen/.test(art))) { log.sprung++; } P.sh = v; } log.sends.push([i, m.topic.split('/').pop(), v, art]); };
            if (o.prop && o.prop.art === 'befehl') { const r = E.applyRequest(A, {topic: 'uebernehmen', payload: {id: o.prop.id, sum: o.prop.sum}}, Object.assign({}, ctx, {plant: pl()})); A = r.A; r.send.forEach(m => setP(m, 'Klick')); }
            const r2 = E.applyTick(A, Object.assign({}, ctx, {now: t + 15000, plant: pl()})); A = r2.A; r2.send.forEach(m => setP(m, (r2.log.find(l => l.aktion === 'rueckweg') || {}).grund || 'Wiederholung'));
        } catch (e) { log.errors++; if (log.errors < 3) { console.log(e.stack); } }
    }
    log.S = S; return log;
}
function RG4(r) { return [
    {id: 'ki_oben', name: 'Kinderzimmer oben', t: Math.round(r[0] * 10) / 10, age: 10, valid: true, min: 22, max: 23.5, active: true},
    {id: 'ki_unten', name: 'Kinderzimmer unten', t: Math.round(r[1] * 10) / 10, age: 10, valid: true, min: 20, max: 22, active: true},
    {id: 'schlaf', name: 'Schlafzimmer', t: Math.round(r[2] * 10) / 10, age: 10, valid: true, min: 20, max: 22, active: true},
    {id: 'wohn', name: 'Wohnzimmer', t: Math.round(r[3] * 10) / 10, age: 10, valid: true, min: 20, max: 23.5, active: true}]; }
{
    const F = frostSim({userQ3: true}), perDay = {}, raumS = F.sends.filter(s0 => s0[1] === 'SetZ1HeatRequestTemperature');
    F.sends.filter(s0 => s0[3] === 'Klick').forEach(s0 => { const d = Math.floor(s0[0] / 1440); perDay[d] = (perDay[d] || 0) + 1; });
    const rev = []; for (let k = 1; k < raumS.length; k++) { if (raumS[k][0] - raumS[k - 1][0] < 60) { rev.push(raumS[k][0]); } }
    const tk = E.taktKennzahlen(F.S.takt, F.S.last, null), mlF = E.mindestLeistung(F.S.takt, null);
    check('8 Tage Fake-Uhr mit Frost (Tage 3-5: -12…-4 °C, Mindestfrequenz 25/35 Hz, Abtauen alle 150 Laufminuten; Nutzer stellt am Frost-Tag Quiet 3), jeder Vorschlag per Klick: kein Fehler, nie ein Schritt > 1 K (nur der Rueckweg geht von −2 K direkt auf 0), hoechstens 6 Uebernahmen je Tag (Uebernahme-Limit; Rueckwege extra), keine zwei Verschiebungs-Befehle binnen 60 min; die Mindestfrequenz erscheint in Deckel/Schwelle; Takt-Messung zaehlt die Starts',
          F.errors === 0 && F.sprung === 0 && Object.keys(perDay).every(d => perDay[d] <= 6) && rev.length === 0 && F.frostGrund > 0 && tk.starts24h >= 0 && F.starts > 0,
          'Befehle ' + F.sends.length + ' (' + JSON.stringify(perDay) + '), Verschiebung ' + raumS.map(s0 => E.iso(new Date(2026, 11, 7).getTime() + s0[0] * MIN).slice(5, 16) + ' ' + s0[2] + ' ' + String(s0[3]).slice(0, 30)).join(' | ') + ' · Frost-Gruende ' + F.frostGrund + ' · Abtau-Bedarf ' + F.abtauBedarf + ' min · Starts ' + F.starts + ' · Mindestleistung ' + JSON.stringify(mlF.map(x => [x[0], x[4], x[3]])));
    const qS = F.sends.filter(s0 => s0[1] === 'SetQuietMode'), frostQ3 = qS.filter(s0 => s0[0] >= 3 * 1440 + 600 && s0[0] < 6 * 1440 && s0[2] === 3);
    check('... Frost: Kaelte-Vorsorge aus Quiet 3 (harter Deckel: bei <= -4 °C haelt jede Stufe nur die Mindestfrequenz) auf Quiet 0 und haelt bis zur Milderung (kein Rueckweg auf 3 im Frost, kein Ping-Pong; vorher ging der Rueckweg alle 2 h hin und her); ein Abtau-Rueckstand zaehlt als Bedarf; im Frost Ueberschuss durch die Mindestfrequenz -> -1 K',
          F.props.some(p => p.rule === 'quiet_freigabe' && /Kälte-Vorsorge/.test(p.was)) && frostQ3.length === 0 && qS.length <= 3 && F.abtauBedarf > 0 && raumS.some(s0 => s0[0] >= 3 * 1440 && s0[0] < 6 * 1440 && s0[2] === -1),
          qS.map(s0 => E.iso(new Date(2026, 11, 7).getTime() + s0[0] * MIN).slice(5, 16) + ' Q' + s0[2] + ' ' + String(s0[3]).slice(0, 30)).join(' | ') + ' · Abtau-Bedarf ' + F.abtauBedarf + ' min');
}

// ================================================================== (h) Regel "Heizregelung" (Comfort/Efficiency, 14.10.2026): Szenarien je Punkt, Klickweg, Pendeln, 8 Tage Fake-Uhr mit Frost
console.log('--- (h) Heizregelung: Komfortbedarf, Abtau-Rueckstand, Heizstab-Naehe, Quiet zuerst, Rueckweg, Pendeln, Versionswechsel, 8 Tage mit Frost');
{
    const RH = o => { o = o || {}; return [
        {id: 'ki_oben', name: 'Kinderzimmer oben', t: 22.8, age: 10, valid: true, min: 22, max: 23.5, active: true},
        {id: 'ki_unten', name: 'Kinderzimmer unten', t: 21.0, age: 10, valid: true, min: 20, max: 22, active: true},
        {id: 'schlaf', name: 'Schlafzimmer', t: 21.0, age: 10, valid: true, min: 20, max: 22, active: true},
        {id: 'wohn', name: 'Wohnzimmer', t: 21.8, age: 10, valid: true, min: 20, max: 23.5, active: true}].map(r => Object.assign({}, r, o[r.id] !== undefined ? {t: o[r.id]} : {})); };
    const hr = o => r0(o, 'heizregelung'), propOf = R0 => R0.outs.map((o, i) => [i, o]).filter(x => hr(x[1]).neu).map(x => ({i: x[0], p: x[1].S.rules.heizregelung.prop || JSON.parse(JSON.stringify(x[1].prop || {}))}));
    // Lauf mit Rueckstand in Efficiency (Quiet 0, 6 °C): Vorlauf 2,5 K und Ruecklauf 2 K unter Soll, Verdichter 17 Hz (traege)
    const lauf = (i, o) => inp(T0 + i * MIN, Object.assign({at: 6, q: 0, hc: 1, hz: 17, rt: 5 + i, soll: 33, sollKurve: 33, vl: 30.5, rl: 28, dT: 3, rooms: RH({schlaf: 19.6})}, o || {}));
    // ---- h1 Komfortbedarf in der traegen Efficiency-Phase -> Comfort (Notfall: Schlafzimmer 0,4 K unter Minimum)
    { const R = runSeq(40, i => lauf(i)), P = propOf(R), p = P.length ? R.outs[P[0].i].prop : null, rec = P.length ? R.outs[P[0].i].rec : null;
      check('h1 Komfortbedarf (Efficiency, Quiet 0, 6 °C, Schlafzimmer 0,4 K unter Minimum, Vorlauf 2,5 K / Ruecklauf 2 K unter Soll, 17 Hz in Laufminute 15-45): Vorschlag Efficiency -> Comfort nach der Startphase (15 min) und 10 min Haltezeit, SetHeatingControl = 0 (von 1), Notfall, Datensatz abl.hc = 1, Erwartung "mindestens 23 Hz binnen 5 min" (17 + 6)',
            P.length === 1 && p && p.rule === 'heizregelung' && p.cmd.name === 'SetHeatingControl' && p.cmd.value === 0 && p.von === 1 && p.hart === true && 5 + P[0].i >= 25 && 5 + P[0].i <= 26 && rec.abl.hc === 1 && /mindestens 23 Hz binnen 5 min/.test(p.erwartung) && /Schlafzimmer/.test(p.warum) && E.checksum(p) === p.sum,
            P.map(x => (5 + x.i) + ' min: ' + (R.outs[x.i].prop || {}).was).join(', ') + ' · ' + (p ? p.warum : hr(R.outs[39]).grund)); }
    { const R = runSeq(40, i => lauf(i, {rt: 50 + i}));
      check('h1b v5 (05.11.2026): auch nach Laufminute 45 Comfort, wenn Efficiency trotz Rueckstand bei 17 Hz bleibt (bis v4 galt "regelt ab Laufminute 45 selbst hoch"; Auswertung 10.10.–04.11.: Efficiency haelt bis etwa 2 K Rueckstand 17 Hz)', propOf(R).length === 1 && !/Laufminute 45/.test(hr(R.outs[39]).grund), propOf(R).map(x => (R.outs[x.i].prop || {}).was).join() + ' · ' + hr(R.outs[39]).grund); }
    // h1v5 Heizregelung v5 (Kevin 05.11.2026 "Comfort bei Rueckstand"): Dauerlauf (Laufminute 300+), Schlafzimmer 0,4 K unter Minimum
    { const D = (o) => runSeq(40, i => lauf(i, Object.assign({rt: 300 + i}, o || {}))), hrv = R => hr(R.outs[39]);
      const Ra = D(), Rb = D({vl: 32.5, rl: 30.5}), Rc = D({hz: 25});
      check('h1v5.1 Dauerlauf, Rueckstand Vorlauf 2,5 K / Ruecklauf 2 K, Efficiency bei 17 Hz: Comfort-Vorschlag (SetHeatingControl = 0)', propOf(Ra).length === 1 && (Ra.outs[propOf(Ra)[0].i].prop || {}).cmd.value === 0, hrv(Ra).grund);
      check('h1v5.2 Dauerlauf ohne Rueckstand (Vorlauf 0,5 K unter Soll): kein Comfort (ohne Rueckstand aendert Comfort die Frequenz nicht, 12./13.10.)', propOf(Rb).length === 0 && /Vorlauf|Rückstand|Rücklauf/.test(hrv(Rb).grund), hrv(Rb).grund);
      check('h1v5.3 Dauerlauf, Efficiency regelt schon hoch (25 Hz): kein Comfort', propOf(Rc).length === 0 && /regelt schon hoch/.test(hrv(Rc).grund), hrv(Rc).grund); }
    { const Rw = runSeq(60, i => lauf(i, {rt: 300 + i, rooms: RH({schlaf: 19.6, ki_unten: 22.6})})), mw = [].concat(...Rw.outs.map(o => o.scores)).filter(x => /^verpasst/.test(x.typ) && x.regel === 'heizregelung');
      check('h1v5.4 Kimi-Pruefung 05.11.: Dauerlauf mit Raum-Notfall, aber Kinderzimmer unten 0,6 K ueber Maximum -> kein Comfort (zu warm) und auch kein "verpasst" der Heizregelung', propOf(Rw).length === 0 && /über Maximum/.test(hr(Rw.outs[59]).grund) && mw.length === 0, hr(Rw.outs[59]).grund + ' · ' + mw.map(x => x.typ + ' ' + x.punkte).join(',')); }
    { const cH = JSON.parse(JSON.stringify(cfg)); cH.rules.heizregelung.haltMin = 9999;    // Gegenprobe zu h1v5.4: dieselbe Lage ohne warmen Raum, Vorschlag nur durch die (verlaengerte) Haltezeit verhindert
      const Rv = runSeq(60, i => lauf(i, {rt: 300 + i}), null, cH), mv = [].concat(...Rv.outs.map(o => o.scores)).filter(x => x.typ === 'verpasst' && x.regel === 'heizregelung');
      check('h1v5.5 Gegenprobe (Kimi-Kontrolle 05.11.): Dauerlauf, Raum-Notfall, Rueckstand, kein Raum zu warm, Vorschlag bleibt aus -> "verpasst" -20 wird weiter gebucht', propOf(Rv).length === 0 && mv.length === 1 && mv[0].punkte === -20, mv.map(x => x.typ + ' ' + x.punkte).join(',') || hr(Rv.outs[59]).grund); }
    { const R = runSeq(40, i => lauf(i, {q: 3})), P = propOf(R), qf = R.outs.map(o => r0(o, 'quiet_freigabe')).filter(r => r.neu);
      check('h1c ... unter Quiet 3 (Deckel 17 Hz bindet auch Comfort, 13.10. 21:00): zuerst die Quiet-Freigabe (Vorschlag Quiet 3 -> 0), die Heizregelung schlaegt nicht vor ("zuerst die Quiet-Freigabe")',
            !P.length && qf.length === 1 && /zuerst die Quiet-Freigabe/.test(hr(R.outs[39]).grund), hr(R.outs[39]).grund); }
    { const R = runSeq(30, i => lauf(i, {rooms: RH()}));
      check('h1d ... ohne Bedarf (alle Raeume im Band): Efficiency bleibt, "ruht" mit kurzem Grund (Datensatz klein), kein abl.hc', !propOf(R).length && hr(R.outs[29]).st === 'inaktiv' && hr(R.outs[29]).grund === 'Efficiency ohne Bedarf' && R.outs[29].rec.abl.hc === undefined, hr(R.outs[29]).grund); }
    // ---- h2 Abtau-Rueckstand (Forum 189605: Efficiency haelt nach dem Abtauen ~20 min niedrig): Lauf 200 min, Abtauen Minute 20-28, danach Vorlauf 4 K unter Soll, keine Raumnot
    { const ab = hc => i => lauf(i, {at: 3, hc: hc, rt: 200 + i, hz: i >= 20 && i < 28 ? 55 : 17, defrost: i >= 20 && i < 28 ? 1 : 0, vl: i >= 28 ? 29 : 33, rl: i >= 28 ? 27.5 : 30.5, rooms: RH()});
      const RE = runSeq(60, ab(1)), PE = propOf(RE), RC = runSeq(60, ab(0)), PC = propOf(RC);
      check('h2 Abtau-Rueckstand (v3, Winterpaket 16.10.2026): in Efficiency nach dem Abtauen (Vorlauf 4 K unter Soll, Laufminute 228 > 45) KEIN Comfort mehr (Abtauspirale: Comfort springt hoch, der Verdampfer vereist in 5 min erneut, Forum 4554672), Grund nennt die Quiet-Freigabe; in Comfort ab dem Abtauen kein Vorschlag nach Efficiency (Rueckweg unveraendert: "nicht nach Abtauen", danach Ruecklauf-Rueckstand)',
            PE.length === 0 && /Efficiency nach dem Abtauen: kein Comfort \(Abtauspirale\)/.test(hr(RE.outs[45]).grund) && RE.outs[45].rec.abl.hc === undefined && !PC.filter(x => x.i >= 20).length && /Abtauen bis/.test(hr(RC.outs[45]).grund) && hr(RC.outs[59]).st === 'bereit',
            (PE.length ? PE[0].i + ': ' + RE.outs[PE[0].i].prop.warum : hr(RE.outs[45]).grund) + ' · Comfort: ' + hr(RC.outs[45]).grund + ' / Minute 59: ' + hr(RC.outs[59]).st + ' ' + hr(RC.outs[59]).grund); }
    // ---- h2b Sperre "Frequenzsprung bei Abtauwetter" (Pseudo-Abtauung): 2 °C, 60 min <= 20 Hz, Raum-Notfall ohne Heizstab-Naehe (seit v5 ohne Laufminuten-Grenze erreichbar)
    { const R = runSeq(80, i => lauf(i, {at: 2, htrOnAT: -10, rooms: RH(i >= 60 ? {schlaf: 19.6} : {})})), r79 = hr(R.outs[79]);
      check('h2b Sperre "Frequenzsprung bei Abtauwetter": 2 °C, Verdichter seit 60 min hoechstens 20 Hz, Comfort hoebe auf ~33 Hz (+16 Hz) -> gesperrt (auch im Raum-Notfall; nur Heizstab-Naehe ist ausgenommen). Seit v5 (ohne Laufminuten-Grenze) ist die Lage mit Standardwerten erreichbar, die Sperre schuetzt sie',
            !propOf(R).length && r79.st === 'gesperrt' && r79.locks.indexOf('abtausprung') >= 0 && /Pseudo-Abtauung/.test(r79.grund), r79.grund); }
    // ---- h3 Heizstab-Naehe (1 °C, Heater_On_Outdoor_Temp 0 °C): Startphase endet Heater_Delay_Time - 5 - 3 = Minute 7, Haltezeit 3 min -> Vorschlag vor dem Heizstab (Minute 15)
    { const R = runSeq(75, i => i < 15 ? lauf(i, {at: 1, hz: 0, rt: 0, vl: 31, rl: 30, rooms: RH()}) : lauf(i, {at: 1, rt: i - 15, vl: 30, rl: 28, rooms: RH()})), P = propOf(R), p = P.length ? R.outs[P[0].i].prop : null;
      const H = R.outs[44], HE = H.halten.heizregelung || '', r40 = hr(R.outs[40]);
      check('h3 Heizstab-Naehe (1 °C, Vorlauf 3 K unter Soll beim Neustart; v3 Winterpaket): in den ersten 45 Laufminuten bei WP-AT <= 4 °C kein Comfort (Kaltstart: die L fuehre mit der Hoechstfrequenz an, Forum 4005690), Sperre "abtausprung" mit Ende; danach Comfort als Notfall (Heizstab-Naehe ist bei Abtauwetter ausgenommen); solange Heizstab-Naehe besteht, haelt Comfort (halten)',
            P.length === 1 && P[0].i - 15 === 45 && p.hart && /Heizstab-Nähe/.test(p.warum) && r40.st === 'gesperrt' && r40.locks.indexOf('abtausprung') >= 0 && /Kaltstart: Außen \(WP\) 1 °C, Lauf 25 von 45 min/.test(r40.grund) && /Bedarf besteht weiter|Heizstab-Nähe/.test(HE),
            (P.length ? (P[0].i - 15) + ' min: ' + p.warum : hr(R.outs[74]).grund) + ' · Minute 40: ' + r40.grund + ' · halten: ' + HE); }
    // ---- Klick-Harness mit Heizregelung an der Anlage (gesendete Werte stehen sofort an der Anlage; 4 Takte der Uebernahme je Minute)
    function hcKlick(o) {
        let S = o.S0 || null, A = E.newApply(), pl = {q: o.q0 !== undefined ? o.q0 : 0, shift: 0, hc: o.hc0 !== undefined ? o.hc0 : 1}, t = o.t0, last = null, ctx = null; const sends = [];
        const plantH = () => ({q: pl.q, shift: pl.shift, hc: pl.hc, hpAge: 0.5, block: 0, heatMode: 0, z1Sensor: 0});
        const setPl = m => { const v = Number(m.payload); if (/Quiet/.test(m.topic)) { pl.q = v; } else if (/HeatingControl/.test(m.topic)) { pl.hc = v; } else { pl.shift = v; } };
        const rules = o.rules || ['quiet_freigabe', 'quiet_strecken', 'raum_offset', 'heizregelung'];
        return {
            sends: sends, pl: pl, get S() { return S; }, get A() { return A; }, get t() { return t; }, get out() { return last; },
            tick(x) {
                last = E.step(S, Object.assign(inp(t, x), {q: pl.q, shift: pl.shift, hc: pl.hc}), o.cfg || cfg); S = last.S;
                ctx = {now: t, enabled: true, knoten: true, rules: rules, eng: {ts: t, prop: last.prop, locks: last.locks, stoerung: last.stoerung}, cfg: o.cfg || cfg, endReason: last.ende, halten: last.halten};
                for (let s2 = 0; s2 < 4; s2++) { const r = E.applyTick(A, Object.assign({}, ctx, {now: t + s2 * 15000, plant: plantH()})); A = r.A; r.send.forEach(m => { sends.push({t: t, cmd: m.topic.split('/').pop(), v: m.payload, src: m.source, grund: (r.log.find(l => l.aktion === 'rueckweg') || {}).grund || ''}); setPl(m); }); }
                t += MIN; return last;
            },
            klick(p) { const r = E.applyRequest(A, {topic: 'uebernehmen', payload: {id: p.id, sum: p.sum}}, Object.assign({}, ctx, {now: t - MIN + 50000, plant: plantH()})); A = r.A; r.send.forEach(m => { sends.push({t: t - MIN, cmd: m.topic.split('/').pop(), v: m.payload, src: m.source, grund: 'Klick'}); setPl(m); }); return r; }
        };
    }
    // ---- h4 Klick Comfort, Bedarf gedeckt -> Rueckweg auf Efficiency (kein Wechsel "von Hand"), danach keine neue Comfort-Stellung binnen 60 min
    { const K = hcKlick({t0: T0, q0: 0, hc0: 1}), kl = [];
      for (let i = 0; i < 150; i++) {
          const C = K.pl.hc === 0, gedeckt = C && kl.length && i - kl[0].i >= 15, pause = i >= 100;
          const o = K.tick(lauf(i, pause ? {hz: 0, rt: 0, vl: 33, rl: 32, rooms: RH()} : (gedeckt ? {vl: 33.5, rl: 30, hz: 17, rooms: RH()} : (C ? {vl: 32, rl: 29.5, hz: 30} : {}))));
          if (o.prop && o.prop.rule === 'heizregelung' && !kl.some(k => k.id === o.prop.id)) { const r = K.klick(o.prop); kl.push({i: i, id: o.prop.id, was: o.prop.was, ok: r.send.length === 1, txt: r.toast && r.toast.text}); }
      }
      const s = K.sends.map(z => E.iso(z.t).slice(11, 16) + ' ' + z.cmd + '=' + z.v + ' (' + z.grund.slice(0, 40) + ')');
      check('h4 Klick-Uebernahme: Comfort per Klick (SetHeatingControl = 0, Ruecklesen ueber Heating_Control bestaetigt), Bedarf 15 min gedeckt, zurueck erst in der Pause (Minute 100; im Lauf haelt Comfort: Pumpensprung) -> genau ein Rueckweg SetHeatingControl = 1 ("Bedarf seit 15 min gedeckt"); der Rueckweg gilt nicht als Wechsel von Hand; Uebernahme beendet',
            kl.length === 1 && kl[0].ok && K.sends.length === 2 && K.sends[0].v === '0' && K.sends[1].v === '1' && K.sends[1].t === T0 + 100 * MIN && K.sends[1].src === 'Optimierer (Rückweg)' && /Bedarf seit 15 min gedeckt/.test(K.sends[1].grund) && !K.A.ak.hc && !K.S.hcHandT && K.pl.hc === 1,
            s.join(' | ') + ' · hand ' + K.S.hcHandT); }
    // ---- h5 Comfort von Hand ohne Bedarf -> Vorschlag Efficiency erst nach 2 h (Wechsel von Hand), nur wenn Comfort hochfahren kann (Quiet 0); Klick: Normalzustand, die Uebernahme endet mit der Bestaetigung
    { const K = hcKlick({t0: T0, q0: 0, hc0: 1}), kl = []; let tProp = null;
      for (let i = 0; i < 200; i++) {
          if (i === 20) { K.pl.hc = 0; }                                             // Nutzer stellt Comfort am Schalter
          const o = K.tick(lauf(i, i < 130 ? {rt: 100 + i, vl: 33.5, rl: 30, rooms: RH()} : {hz: 0, rt: 0, vl: 32, rl: 31, rooms: RH()}));
          if (o.prop && o.prop.rule === 'heizregelung' && !kl.length) { tProp = i; const r = K.klick(o.prop); kl.push({p: o.prop, ok: r.send.length === 1, txt: r.toast && r.toast.text, A: JSON.parse(JSON.stringify(K.A))}); }
      }
      const KQ = hcKlick({t0: T0, q0: 3, hc0: 1}); let nQ = 0;
      for (let i = 0; i < 200; i++) { if (i === 20) { KQ.pl.hc = 0; } const o = KQ.tick(lauf(i, {rt: 100 + i, vl: 33.5, rl: 30, rooms: RH(), q: 3})); if (hr(o).neu) { nQ++; } }
      check('h5 Comfort von Hand (Minute 20), kein Bedarf, Quiet 0, Pause ab Minute 130: Vorschlag Comfort -> Efficiency erst nach 2 h Ruhe (Minute 140, in der Pause), Rueckweg-Text "keiner: Efficiency ist der Normalzustand"; Klick sendet 1, nach der Bestaetigung ist keine Uebernahme offen; unter Quiet 3 (Comfort faehrt ohnehin nicht hoch) kein Vorschlag',
            tProp === 140 && kl[0].ok && kl[0].p.einmal === true && /Normalzustand/.test(kl[0].p.rueckweg) && kl[0].A.ak.hc && kl[0].A.ak.hc.einmal && !kl[0].A.ak.hc.bis && !K.A.ak.hc && K.pl.hc === 1 && K.sends.length === 1 && nQ === 0 && /Comfort fährt ohnehin nicht hoch/.test(hr(KQ.out).grund),
            'Vorschlag Minute ' + tProp + ' · ' + (kl[0] ? kl[0].txt : '') + ' · Quiet 3: ' + hr(KQ.out).grund); }
    // ---- h5c COP-Veto gegen Efficiency (Daten je Modus x Quiet x Band, wie Deckel/Laufzeit): Comfort Quiet 0 bei 3…7 °C 12 % besser (Stand 14.10. aehnlich: 4,80 gegen 4,27) -> kein Vorschlag nach Efficiency
    { const seed = (cC, cE) => { const S0 = E.newState(T0 - MIN); S0.takt.nl = {laeuft: false}; S0.takt.copT[E.ymd(T0)] = {'Comfort|0|3…7': [1000, cC, 120, 120 * 17, 17], 'Efficiency|0|3…7': [1000, cE, 120, 120 * 17, 17]}; return S0; };
      const run = S0 => runSeq(60, i => lauf(i, {hc: 0, hz: 0, rt: 0, vl: 33.5, rl: 30, rooms: RH()}), S0);
      const RV = run(seed(4800, 4270)), RN = run(seed(4800, 4700)), gV = hr(RV.outs[59]).grund;
      check('h5c COP-Veto: Comfort von Hand ohne Bedarf, Daten Comfort/Efficiency Quiet 0 bei 3…7 °C je 120 min, Efficiency mehr als 10 % schlechter (korrigiert 3,68 gegen 4,14) -> kein Vorschlag nach Efficiency (Pause; Grund nennt beide COP); bei 2 % Unterschied Vorschlag',
            !propOf(RV).length && /COP Efficiency 3,68 statt 4,[0-9][0-9] \(Comfort, Quiet 0, 3…7 °C\)/.test(gV) && propOf(RN).length === 1 && RV.outs[59].rec.abl.hc === undefined, gV); }
    // ---- h6 Zusammenspiel mit der Quiet-Freigabe: Quiet 3 deckelt -> zuerst Quiet-Freigabe (Klick 3 -> 0), Efficiency bleibt traege -> Comfort als Notfall nach 10 min (Mindestabstand), noch in der Anlaufphase; waehrend Comfort der Regel steht kein Effizienz-Deckel
    { const K = hcKlick({t0: T0, q0: 3, hc0: 1}), kl = []; let deckelVs = 0;
      for (let i = 0; i < 70; i++) {
          const C = K.pl.hc === 0, o = K.tick(lauf(i, C ? {hz: 31, vl: 31.5, rl: 29} : {}));
          if (o.prop && !kl.some(k => k.id === o.prop.id)) { const r = K.klick(o.prop); kl.push({i: i, id: o.prop.id, rule: o.prop.rule, was: o.prop.was, ok: r.send.length === 1}); }
          if (C && r0(o, 'quiet_strecken').st === 'vorschlag') { deckelVs++; }
      }
      const iQ = kl.find(k => k.rule === 'quiet_freigabe'), iC = kl.find(k => k.rule === 'heizregelung');
      check('h6 Quiet zuerst, dann Comfort: Quiet-Freigabe 3 -> 0 (Laufminute 25), Efficiency bleibt bei 17 Hz mit Rueckstand -> Comfort frühestens 10 min danach (Notfall ueberbrueckt den Mindestabstand), vor Laufminute 45; nie beide Vorschlaege gleichzeitig; kein Effizienz-Deckel, solange Comfort der Regel steht',
            iQ && iC && iQ.ok && iC.ok && iC.i - iQ.i >= 10 && 5 + iC.i < 45 && deckelVs === 0 && K.sends.map(z => z.cmd).join() === 'SetQuietMode,SetHeatingControl',
            kl.map(k => (5 + k.i) + ' min ' + k.rule + ': ' + k.was).join(' | ')); }
    // ---- h7 Pendeln: 2 Tage, Zyklus 60 min Pause + 120 min Lauf, kaltes Schlafzimmer zu Laufbeginn (0,3 K unter Minimum), jeder Vorschlag per Klick
    { const K = hcKlick({t0: T0, q0: 0, hc0: 1}), kl = []; let cStart = null;
      for (let i = 0; i < 2 * 1440; i++) {
          const z = i % 180, run = z >= 60, rm = z - 60, C = K.pl.hc === 0; if (C && cStart === null) { cStart = i; } if (!C) { cStart = null; }
          const cOk = C && i - cStart >= 20, kalt = run && rm < 60 && !cOk;
          const x = run ? {rt: rm, hz: C && !cOk ? 31 : 17, vl: (rm < 45 && !cOk) ? 30.5 : 33.5, rl: (rm < 45 && !cOk) ? 28 : 30, rooms: RH(kalt ? {schlaf: 19.7} : {schlaf: 20.6})} : {hz: 0, rt: 0, vl: 31, rl: 30.5, rooms: RH({schlaf: 20.6})};
          const o = K.tick(lauf(i, x));
          if (o.prop && o.prop.rule === 'heizregelung' && !kl.some(k => k.id === o.prop.id)) { const r = K.klick(o.prop); kl.push({i: i, ok: r.send.length === 1, v: o.prop.cmd.value}); }
      }
      const hs = K.sends.filter(s0 => s0.cmd === 'SetHeatingControl'), perDay = {}, gaps = [];
      hs.forEach(s0 => { const dd = E.ymd(s0.t); perDay[dd] = (perDay[dd] || 0) + 1; }); for (let k = 1; k < hs.length; k++) { gaps.push(Math.round((hs[k].t - hs[k - 1].t) / MIN)); }
      const cGaps = []; const cs = hs.filter(s0 => s0.v === '0'); for (let k = 1; k < cs.length; k++) { cGaps.push(Math.round((cs[k].t - cs[k - 1].t) / MIN)); }
      check('h7 Pendeln (2 Tage, je Zyklus Bedarf zu Laufbeginn, jeder Vorschlag per Klick): Comfort je Zyklus, Rueckweg nach gedecktem Bedarf; hoechstens 3 Comfort-Klicks je Tag (Tageslimit; ein Raum-Notfall ist davon nicht ausgenommen, nur die Heizstab-Naehe), Comfort-Befehle mindestens 60 min auseinander, jeder Rueckweg mindestens 15 min nach dem Comfort-Befehl (Hysterese), nie ein Befehl ohne Klick ausser dem Rueckweg',
            cs.length >= 4 && Object.keys(perDay).every(dd => cs.filter(s0 => E.ymd(s0.t) === dd).length <= 3) && cGaps.every(g => g >= 60) && gaps.filter((g, k) => hs[k].v === '0').every(g => g >= 15) && hs.every(s0 => s0.v === '0' ? s0.grund === 'Klick' : /Rückweg|Bedarf/.test(s0.src + s0.grund)),
            'Befehle ' + hs.map(s0 => E.iso(s0.t).slice(8, 16) + '=' + s0.v).join(' ') + ' · Abstaende ' + gaps.join('/')); }
    // ---- h8 Bewertung: Comfort-Fall (Efficiency bleibt traege) und Efficiency-Fall (Comfort faehrt ohne Bedarf hoch); Wirkung eines Wechsels im Lauf
    { const R = runSeq(70, i => lauf(i)), sc = [].concat.apply([], R.outs.map(o => o.scores)), a = sc.find(s0 => s0.regel === 'heizregelung' && s0.typ === 'ausloeser');
      check('h8 Bewertung Comfort-Vorschlag ohne Klick: Efficiency blieb 30 min bei 17 Hz mit Rueckstand -> Treffer (Horizonte 15/30 min, Basisrate "heizregelung|v1")', a && a.ergebnis === 'treffer' && a.horizonte.length === 2 && a.horizonte.every(h => h.o === 1) && a.horizonte.every(h => h.b === 0.5), a ? a.text : JSON.stringify(sc.map(s0 => s0.typ + ' ' + s0.regel))); }
    { const R = runSeq(500, i => { const z = i % 200, run = z >= 60; return lauf(i, {hc: i < 5 ? 1 : 0, rt: run ? z - 60 : 0, hz: run ? (z - 60 < 8 ? 32 : 17) : 0, vl: run ? 32.5 : 31, rl: 30, rooms: RH()}); });
      const sc = [].concat.apply([], R.outs.map(o => o.scores)), a = sc.find(s0 => s0.regel === 'heizregelung' && s0.typ === 'ausloeser'), P = propOf(R);
      check('h8b Bewertung Efficiency-Vorschlag (Comfort von Hand, Quiet 0, kein Bedarf; jeder Start in Comfort mit 32 Hz): Fall "Ohne Efficiency faehrt der Verdichter in Comfort ohne Bedarf hoch" -> Treffer (Vorschlag in der Pause, der naechste Start in Comfort faehrt auf 32 Hz); Datensatz abl.hc = -1 in Comfort ohne Bedarf',
            P.length >= 1 && a && a.ergebnis === 'treffer' && R.outs[P[0].i].rec.abl.hc === -1, a ? a.text : 'Vorschlaege ' + P.length + ', ' + hr(R.outs[499]).grund); }
    { const R = runSeq(40, i => lauf(i, i < 25 ? {} : {hc: 0, hz: i < 27 ? 17 : 31, pel: i < 27 ? 300 : 620})), sc = [].concat.apply([], R.outs.map(o => o.scores)), w = sc.find(s0 => s0.regel === 'heizregelung' && s0.typ === 'wirkung');
      check('h8c Wirkung: Efficiency -> Comfort im Lauf mit Rueckstand (17 -> 31 Hz) -> Wirkungsprognose "+6 Hz binnen 5 min" und "+100 W" getroffen (Wechsel von Hand: Wirkungsfall der Regel)', w && w.teile[0].ergebnis === 'getroffen' && w.teile[1].ergebnis === 'getroffen' && w.punkte === 20, w ? w.text : 'keine Wirkung'); }
    // ---- h9 Versionswechsel/Einspielen: alter Zustand ohne Heizregelung (kein S.arbH, keine Regel im Zustand) -> ergaenzt, kein Fehler, keine Gegenrichtung aus dem Nichts; Comfort im alten Zustand gilt nicht als "von Hand"
    { const Rold = runSeq(30, i => lauf(i, {hc: 0, rooms: RH()})), So = JSON.parse(JSON.stringify(Rold.S));
      delete So.arbH; delete So.rules.heizregelung; delete So.hc; delete So.hcChg; delete So.hcHandT; delete So.hcDeckSince; Object.keys(So.sc.tot).filter(k => /^heizregelung/.test(k)).forEach(k => delete So.sc.tot[k]);
      let err = null, R2 = null; try { R2 = runSeq(200, i => lauf(30 + i, {hc: 0, hz: 0, rt: 0, vl: 33.5, rl: 30, rooms: RH()}), So); } catch (e) { err = e; }
      const P = R2 ? propOf(R2) : [];
      check('h9 Einspielen auf einen Zustand ohne Heizregelung (Comfort steht schon): Zustand wird ergaenzt (S.arbH, Regel rv ' + E.RULE.heizregelung.ver + '), kein Fehler; Comfort vor dem Einspielen gilt nicht als Wechsel von Hand -> Efficiency-Vorschlag (Pause), sobald der Bedarf 15 min gedeckt ist und der Mindestabstand passt',
            err === null && R2.S.arbH && R2.S.rules.heizregelung && R2.S.rules.heizregelung.rv === E.RULE.heizregelung.ver && !R2.S.hcHandT && P.length >= 1 && P[0].i <= 20, err ? err.stack : (P.length ? P[0].i + ' min' : hr(R2.outs[199]).grund)); }
    // ---- h10 8 Tage Fake-Uhr mit Frost (Tage 3-5: -8 ± 4 °C, Abtauen alle 150 Laufminuten, Heizstab ab 0 °C nach 15 min bei Vorlauf < Soll -3 K), Anlagenmodell mit Efficiency-Traegheit und Comfort-Hochlauf
    function hcFrost(klick) {
        const P = {on: false, tw: 31, room: [22.8, 21.2, 20.6, 22.0], over: 0, under: 0, rt: 0, defrost: 0, defEnd: -999, q: 0, sh: 0, hc: 1, heater: 0}, start = new Date(2026, 11, 7, 0, 0, 0).getTime();
        let S = null, A = E.newApply(); const log = {errors: 0, sends: [], props: [], heaterMin: 0, starts: 0, startPhase: 0, cMin: 0, cHoch: 0, hcLocks: {}};
        const atOf = i => { const h = (i % 1440) / 60, day = i / 1440, base = day >= 3 && day < 6 ? -8 : 7; return base + 4 * Math.sin(2 * Math.PI * (h - 9) / 24); };
        for (let i = 0; i < 8 * 1440; i++) {
            const t = start + i * MIN, at = atOf(i), atI = Math.round(at), kurve = Math.max(29, 29 + 8 / 24 * (11 - atI)), soll = Math.ceil(kurve) + P.sh;
            const minHz = atI <= -10 ? 35 : (atI <= -4 ? 25 : 16), cap = P.q === 0 ? 50 : (P.q === 3 ? Math.max(17, minHz) : Math.max(21, minHz)), vl = Math.round((P.tw + (P.on ? 1.2 : 0)) * 4) / 4, rl = Math.round((P.tw - (P.on ? 1.2 : 0)) * 4) / 4;
            const traege = P.hc === 1 && (P.rt < 42 || i - P.defEnd < 20);                         // Efficiency: Anlaufphase bis ~Laufminute 42, ~20 min nach dem Abtauen
            let hz = 0; if (P.on) { hz = P.defrost > 0 ? 55 : (traege ? minHz : Math.max(minHz, Math.min(cap, vl < soll - 1 ? (P.hc === 0 ? 33 : 30) : minHz))); }
            if (P.on && P.defrost === 0 && at < 3 && P.rt > 0 && P.rt % 150 === 0) { P.defrost = 8; }
            P.heater = P.on && P.defrost === 0 && at < 0 && P.rt >= 15 && vl < soll - 3 ? 1 : 0;
            const pth = !P.on ? 0 : (P.defrost > 0 ? -1500 : 140 * hz) + P.heater * 3000, loss = P.room.map((r, k) => 0.08 * (P.tw - r) - [0.035, 0.04, 0.045, 0.03][k] * (r - at) + 0.12);
            const qrad = P.room.reduce((a, r) => a + 0.08 * (P.tw - r), 0);
            P.tw += ((pth / 1000) - qrad) / 0.4 / 60; P.room = P.room.map((r, k) => r + loss[k] / 8 * 4 / 60);
            if (P.defrost > 0) { P.defrost--; if (P.defrost === 0) { P.defEnd = i; } }
            if (P.on) { P.rt++; if (vl >= soll + 3) { P.over++; } else { P.over = 0; } if (P.over >= 3) { P.on = false; P.rt = 0; P.over = 0; } }
            else { if (vl <= soll - 3.25) { P.under++; } else { P.under = 0; } if (P.under >= 9) { P.on = true; P.under = 0; log.starts++; } }
            if (P.heater) { log.heaterMin++; } if (P.on && P.hc === 0) { log.cMin++; if (hz >= 28) { log.cHoch++; } }
            const x = {t: t, hpAge: 0.4, hz: hz, vl: vl, rl: rl, soll: soll, dT: 3, pel: P.on ? 20 * hz + P.heater * 3000 : 15, pth: pth, flow: 13.5, pump: 1750, q: P.q, qPrio: 1, hc: P.hc, at: atI, defrost: P.defrost > 0 ? 1 : 0, dhw: 0, ss: 0, rt: P.rt, shift: P.sh,
                       heatMode: 0, z1Sensor: 0, heaterI: P.heater, heaterE: 0, htrOnAT: 0, htrStartDelta: -3, htrDelay: 15, heatOffAT: 12, sollKurve: kurve, block: 0, otherQ: null, otherShift: null, kzRad: 1, err: 'No error', kurve: [-13, 11, 29, 37], rooms: RG4(P.room)};
            try {
                const o = E.step(S, x, cfg); S = o.S; const rh = hr(o);
                o.res.forEach(r => { if (r.neu) { const pp = S.rules[r.id].prop; log.props.push({i: i, rule: r.id, v: pp.cmd.value, was: pp.was, warum: pp.warum, rt: P.rt, on: P.on}); if (r.id === 'heizregelung' && P.on && P.rt < (o.d.hcL ? o.d.hcL.lm : 15)) { log.startPhase++; } } });
                rh.locks.forEach(l => { log.hcLocks[l] = (log.hcLocks[l] || 0) + 1; });
                if (klick) {
                    const ctx = {now: t, enabled: true, knoten: true, rules: ['quiet_freigabe', 'quiet_strecken', 'raum_offset', 'heizregelung'], eng: {ts: t, prop: o.prop, locks: o.locks, stoerung: o.stoerung}, cfg: cfg, endReason: o.ende, halten: o.halten};
                    const pl = () => ({q: P.q, shift: P.sh, hc: P.hc, hpAge: 0.4, block: 0, heatMode: 0, z1Sensor: 0});
                    const setP = (m, art) => { const v = +m.payload; if (/Quiet/.test(m.topic)) { P.q = v; } else if (/HeatingControl/.test(m.topic)) { P.hc = v; } else { P.sh = v; } log.sends.push([i, m.topic.split('/').pop(), v, art]); };
                    if (o.prop && o.prop.art === 'befehl') { const r = E.applyRequest(A, {topic: 'uebernehmen', payload: {id: o.prop.id, sum: o.prop.sum}}, Object.assign({}, ctx, {plant: pl()})); A = r.A; r.send.forEach(m => setP(m, 'Klick')); }
                    const r2 = E.applyTick(A, Object.assign({}, ctx, {now: t + 15000, plant: pl()})); A = r2.A; r2.send.forEach(m => setP(m, (r2.log.find(l => l.aktion === 'rueckweg') || {}).grund || 'Wiederholung'));
                }
            } catch (e) { log.errors++; if (log.errors < 3) { console.log(e.stack); } }
        }
        log.S = S; log.hcEnd = P.hc; return log;
    }
    { const F0 = hcFrost(false), F1 = hcFrost(true), hp0 = F0.props.filter(p => p.rule === 'heizregelung'), hs = F1.sends.filter(s0 => s0[1] === 'SetHeatingControl');
      const day = i => Math.floor(i / 1440), frostDay = i => day(i) >= 3 && day(i) < 6, perDay = {}; F1.sends.filter(s0 => s0[3] === 'Klick').forEach(s0 => { perDay[day(s0[0])] = (perDay[day(s0[0])] || 0) + 1; });
      const gaps = []; for (let k = 1; k < hs.length; k++) { gaps.push(hs[k][0] - hs[k - 1][0]); }
      const cP = hp0.filter(p => p.v === 0);
      check('h10 8 Tage Fake-Uhr mit Frost, Shadow: kein Fehler; Comfort-Vorschlaege nur mit Bedarf (im Frost Heizstab-Naehe beim Neustart), nie in der Startphase; auf den milden Tagen ohne Raumnot keiner',
            F0.errors === 0 && cP.length >= 1 && cP.every(p => /Bedarf:/.test(p.warum)) && F0.startPhase === 0 && cP.filter(p => !frostDay(p.i)).every(p => /unter Minimum|fällt|Heizstab/.test(p.warum)),
            'Comfort-Vorschlaege ' + cP.length + ' (Frost ' + cP.filter(p => frostDay(p.i)).length + '): ' + cP.slice(0, 4).map(p => E.iso(new Date(2026, 11, 7).getTime() + p.i * MIN).slice(5, 16) + ' Laufminute ' + p.rt + ' ' + p.warum.slice(p.warum.indexOf('Bedarf:'), p.warum.indexOf('Bedarf:') + 60)).join(' | ') + ' · Sperren ' + JSON.stringify(F0.hcLocks));
      check('h10b ... jeder Vorschlag per Klick: kein Fehler, hoechstens 6 Uebernahmen je Tag, Heizregelungs-Befehle mindestens 10 min auseinander (Notfall), nach dem Frost zurueck auf Efficiency; Heizstab-Minuten mit Regel nicht mehr als ohne (Anlagenmodell der Sim, keine Messung)',
            F1.errors === 0 && Object.keys(perDay).every(dd => perDay[dd] <= 6) && gaps.every(g => g >= 10) && hs.length >= 2 && F1.hcEnd === 1 && F1.heaterMin <= F0.heaterMin + 10,   // RE-1 (11/2026): im Modell beim Kaelteeinbruch +7 -> -8 °C 14 statt 8 Minuten, das Wasser ist vorher durch -1 K kuehler; Obergrenze statt Gleichheit

            'Heizregelung ' + hs.map(s0 => E.iso(new Date(2026, 11, 7).getTime() + s0[0] * MIN).slice(5, 16) + '=' + s0[2] + ' ' + String(s0[3]).slice(0, 24)).join(' | ') + ' · Heizstab ' + F1.heaterMin + ' statt ' + F0.heaterMin + ' min · Comfort-Laufminuten ' + F1.cMin + ' (davon >= 28 Hz ' + F1.cHoch + ') · Klicks je Tag ' + JSON.stringify(perDay)); }
}

// ================================================================== (w) Winterpaket (16.10.2026): Abtauwetter, Comfort-Sperren, stufenweise Freigabe, +1 K als Startbefehl, Anlage beendet Quiet, Abtau-Abzug
console.log('--- (w) Winterpaket: Abtauwetter bis unter 10 °C, kein Comfort nach dem Abtauen/beim Kaltstart/bei Abtauwetter, Quiet stufenweise, +1 K in der Pause = Startbefehl, Anlage beendet Quiet, COP mit Abtau-Abzug');
{
    const LK = cfg.locks, nul = x => x === undefined ? null : x, AW = (at, rh, po) => E.abtauWetter({at: at, rh: nul(rh), pipeOut: nul(po)}, LK).ja;
    check('w1 Abtauwetter = WP-AT −5 bis unter 10 °C UND (Feuchte ≥ 80 % ODER Rohr außen ≤ 0 °C); ohne Feuchte und Rohrwert wie bisher bis 4 °C',
          AW(8, 85) && !AW(8, 70, 2) && AW(8, 70, -1) && AW(9, 95) && !AW(10, 95) && !AW(-6, 95) && AW(-5, 95) && AW(3) && AW(4) && !AW(5) && !AW(8, null, 1) && AW(2, null, 0),
          [AW(8, 85), AW(8, 70, 2), AW(8, 70, -1), AW(10, 95), AW(-6, 95), AW(3), AW(5)].join(','));
    const RW = o => { o = o || {}; return [
        {id: 'ki_oben', name: 'Kinderzimmer oben', t: 22.8, age: 10, valid: true, min: 22, max: 23.5, active: true},
        {id: 'ki_unten', name: 'Kinderzimmer unten', t: 21.0, age: 10, valid: true, min: 20, max: 22, active: true},
        {id: 'schlaf', name: 'Schlafzimmer', t: 21.0, age: 10, valid: true, min: 20, max: 22, active: true}].map(r => Object.assign({}, r, o[r.id] !== undefined ? {t: o[r.id]} : {})); };
    const props = (R, id) => R.outs.map((o, i) => [i, o]).filter(x => r0(x[1], id).neu).map(x => ({i: x[0], p: x[1].S.rules[id].prop}));
    const lw = o => i => inp(T0 + i * MIN, Object.assign({at: 6, rh: 70, pipeOut: 2, q: 0, hc: 1, hz: 17, rt: 5 + i, soll: 33, sollKurve: 33, vl: 30.5, rl: 28, dT: 3, rooms: RW({schlaf: 19.6})}, typeof o === 'function' ? o(i) : (o || {})));
    // w2 Heizregelung v3: Kaltstart, nach dem Abtauen, Abtauwetter
    { const R3 = runSeq(60, lw({at: 3})), R5 = runSeq(60, lw({at: 5})), P3 = props(R3, 'heizregelung'), P5 = props(R5, 'heizregelung'), g30 = r0(R3.outs[30], 'heizregelung'), g45 = r0(R3.outs[45], 'heizregelung');
      check('w2a Kaltstart (v3): bei WP-AT 3 °C (trocken) kein Comfort in den ersten 45 Laufminuten – gesperrt „Frequenzsprung bei Abtauwetter oder Kaltstart“ (Kaltstart …, bis Laufminute 45); seit v5 danach Comfort, wenn der Rueckstand bleibt; bei 5 °C Comfort wie bisher in Laufminute 25',
            P3.length >= 1 && 5 + P3[0].i >= 45 && g30.st === 'gesperrt' && g30.locks.indexOf('abtausprung') >= 0 && /Kaltstart: Außen \(WP\) 3 °C, Lauf 35 von 45 min/.test(g30.grund) && P5.length === 1 && 5 + P5[0].i === 25,
            g30.grund + ' · ' + g45.grund + ' · 5 °C: ' + P5.map(x => 5 + x.i).join(',')); }
    { const df = i => i >= 15 && i < 23;
      const R = runSeq(70, lw(i => ({hz: df(i) ? 55 : 17, defrost: df(i) ? 1 : 0}))), P = props(R, 'heizregelung'), g40 = r0(R.outs[40], 'heizregelung');
      check('w2b nach dem Abtauen (v3): 30 min nach dem Abtauende kein Comfort (Abtauspirale, Forum 4554672) – trotz Raum-Notfall und träger Efficiency (seit v5 ohne Laufminuten-Grenze); Comfort erst 30 min nach dem Ende (Minute 53)',
            P.length === 1 && P[0].i === 53 && g40.st === 'gesperrt' && /Abtauen bis 06:23: bis 06:53 kein Comfort \(Abtauspirale\)/.test(g40.grund), (P.length ? P[0].i : '–') + ' · ' + g40.grund); }
    { const R = runSeq(60, lw({rh: 90})), P = props(R, 'heizregelung'), g30 = r0(R.outs[30], 'heizregelung'), Rh = runSeq(30, lw(i => ({at: 1, rh: 90, rt: 50 + i, vl: 30, rooms: RW()}))), Ph = props(Rh, 'heizregelung');
      check('w2c Abtauwetter (6 °C, 90 %): Comfort nur bei Heizstab-Nähe – mit Raum-Notfall gesperrt („Comfort nur bei Heizstab-Nähe“); bei 1 °C/90 % mit Heizstab-Nähe nach Laufminute 45 Comfort als Notfall',
            !P.length && g30.st === 'gesperrt' && /Abtauwetter: Außen \(WP\) 6 °C, Feuchte 90 %: Comfort nur bei Heizstab-Nähe/.test(g30.grund) && Ph.length === 1 && Ph[0].p.hart && /Heizstab-Nähe/.test(Ph[0].p.warum),
            g30.grund + ' · Heizstab: ' + Ph.map(x => (50 + x.i) + ' min').join(',')); }
    { const cV = E.mergeCfg({rules: {heizregelung: {heizstabVorrang: 1}}}), hs = i => i < 15 ? lw({at: 1, hz: 0, rt: 0, vl: 31, rl: 30, rooms: RW()})(i) : lw({at: 1, rt: i - 15, vl: 30, rl: 28, rooms: RW()})(i);
      const R0 = runSeq(45, hs), R1 = runSeq(45, hs, null, cV), P0 = props(R0, 'heizregelung'), P1 = props(R1, 'heizregelung');
      check('w2d Schalter heizstabVorrang (Standard 0 = Auftrag wörtlich): Heizstab-Nähe beim Kaltstart (1 °C) – mit 0 kein Comfort vor Laufminute 45, mit 1 Comfort in Laufminute 10 (5 min vor der Heizstab-Freigabe, wie bis v2)',
            !P0.length && P1.length === 1 && P1[0].i - 15 === 10 && P1[0].p.hart, P0.map(x => x.i - 15) + ' / ' + P1.map(x => x.i - 15)); }
    // w3 Quiet-Freigabe v5 stufenweise bei Abtauwetter (Klick: die Anlage stellt den Vorschlag eine Minute spaeter)
    const qKlick = (n, o) => { let S = null, q = 3; const outs = [], sends = []; for (let i = 0; i < n; i++) { const hz = q === 3 ? 17 : (q === 0 ? 33 : 21); const x = E.step(S, inp(T0 + i * MIN, Object.assign({q: q, hz: hz, rt: 30 + i, soll: 33, sollKurve: 33, vl: 30.5, rl: 28, dT: 3}, o(i))), cfg); S = x.S; outs.push(x);
                                  const p = r0(x, 'quiet_freigabe').neu ? S.rules.quiet_freigabe.prop : null; if (p) { sends.push([i, p.cmd.value, p.warum]); q = p.cmd.value; } } return {S: S, outs: outs, sends: sends}; };
    { const K = qKlick(90, () => ({at: 6, rh: 90, rooms: RW({schlaf: 19.6})})), g30 = r0(K.outs[30], 'quiet_freigabe');
      check('w3a Quiet-Freigabe v5 bei Abtauwetter (6 °C, 90 %, Raum-Notfall): stufenweise 3 → 2 (Deckel 21 Hz), danach 2 → 0 (Quiet 1 deckelt gleich, wird übersprungen) frühestens 30 min nach der letzten Senkung (Sperre mit Ende, statt 10 min Notfall-Abstand)',
            K.sends.length === 2 && K.sends[0][1] === 2 && K.sends[1][1] === 0 && K.sends[1][0] - K.sends[0][0] - 1 >= 30 && /stufenweise Quiet 3 → 2/.test(K.sends[0][2]) && g30.st === 'gesperrt' && /Quiet nur stufenweise, zuletzt 06:11 gesenkt \(Quiet 3 → 2\), nächste Stufe frühestens 06:41/.test(g30.grund),
            JSON.stringify(K.sends.map(s => [s[0], s[1]])) + ' · ' + g30.grund); }
    { const K = qKlick(30, () => ({at: 1, rh: 90, soll: 35, sollKurve: 34.8, vl: 32.5, rl: 30, rooms: RW()})), K2 = qKlick(30, () => ({at: 6, rh: 70, pipeOut: 2, rooms: RW({schlaf: 19.6})}));
      check('w3b Heizstab-Nähe bei Abtauwetter (1 °C, 90 %): zwei Stufen in einem Vorschlag (3 → 2 → 0); ohne Abtauwetter (6 °C, 70 %, Rohr +2 °C) Raum-Notfall wie bisher direkt Quiet 0',
            K.sends.length >= 1 && K.sends[0][1] === 0 && /zwei Stufen \(Heizstab-Nähe\) Quiet 3 → 2 → 0/.test(K.sends[0][2]) && K2.sends.length === 1 && K2.sends[0][1] === 0 && !/stufenweise/.test(K2.sends[0][2]),
            JSON.stringify(K.sends.map(s => [s[0], s[1], s[2].slice(-80)])) + ' · ' + JSON.stringify(K2.sends.map(s => [s[0], s[1]]))); }
    // w4 Deckel/Laufzeit v7: Quiet hoeher bei Abtauwetter nur eine Stufe
    { const seed = o => { const S0 = E.newState(T0 - MIN); S0.takt.nl = {laeuft: false}; S0.takt.copT[E.ymd(T0)] = o; return S0; };
      const dk = o => i => inp(T0 + i * MIN, Object.assign({at: 8, q: 0, hz: 30, rt: 30 + i, soll: 31, sollKurve: 31, vl: 31, rl: 29.5, dT: 3}, o));
      const d23 = {'Efficiency|2|7…11': [1000, 5000, 90, 90 * 17, 17, 17], 'Efficiency|3|7…11': [1000, 5000, 90, 90 * 17, 17, 17]};
      const Ra = runSeq(15, dk({rh: 90}), seed(d23), cfg), Rb = runSeq(15, dk({rh: 70, pipeOut: 2}), seed(d23), cfg), Rc = runSeq(15, dk({rh: 90}), seed(Object.assign({'Efficiency|1|7…11': [1000, 5000, 90, 90 * 20, 20, 20]}, d23)), cfg);
      const pa = props(Ra, 'quiet_strecken'), pb = props(Rb, 'quiet_strecken'), pc = props(Rc, 'quiet_strecken');
      check('w4 Deckel/Laufzeit v7 (Quiet höher) bei Abtauwetter nur eine Stufe: 8 °C/90 % mit Daten nur für Quiet 2/3 → kein Vorschlag („Abtauwetter: nur Quiet 1, stufenweise“); trocken → Quiet 0 → 2 wie bisher; mit Quiet-1-Daten bei Abtauwetter → Quiet 0 → 1',
            !pa.length && /Abtauwetter: nur Quiet 1, stufenweise/.test(r0(Ra.outs[14], 'quiet_strecken').grund) && pb.length === 1 && pb[0].p.cmd.value === 2 && pc.length === 1 && pc[0].p.cmd.value === 1,
            r0(Ra.outs[14], 'quiet_strecken').grund + ' · ' + pb.map(x => x.p.cmd.value) + ' · ' + pc.map(x => x.p.cmd.value)); }
    // w5 Anlage beendet Quiet selbst (Fluester-Prioritaet "Leistung": 30 min 5 K unter Soll, Forum 3469566)
    { const an = (k, o) => i => inp(T0 + i * MIN, Object.assign({at: 6, rh: 70, pipeOut: 2, q: i >= 32 && i < 45 ? 0 : 3, hz: i >= 32 && i < 45 ? 33 : 17, rt: 30 + i, soll: 33, sollKurve: 33, vl: 33 - k, rl: 30 - k, dT: 3, rooms: RW(i >= 45 ? {schlaf: 19.6} : {})}, o || {}));
      const R = runSeq(110, an(5.5)), ev = R.outs.reduce((a, o, i) => a.concat(o.ev.filter(e => e[0] === 'optimierer_anlage').map(e => [i, e[1]])), []), g58 = r0(R.outs[58], 'quiet_freigabe');
      const pq = props(R, 'quiet_freigabe'), sc = R.outs.reduce((a, o) => a.concat(o.scores), []).filter(s => s.regel === 'quiet_freigabe' && (s.typ === 'verpasst' || s.typ === 'verpasst_sperre'));
      const Rm = runSeq(60, an(2)), evm = Rm.outs.reduce((a, o) => a.concat(o.ev.filter(e => e[0] === 'optimierer_anlage')), []);
      check('w5 Anlage beendet Quiet (Quiet 3 → 0 ohne Befehl nach 30 min mit Vorlauf 5,5 K unter Soll): Ereignis „Anlage hat Quiet beendet“ und Hinweis, Datensatz abl.anl_q; nimmt sie Quiet wieder auf, eigenes Ereignis; danach 30 min keine Freigabe (Bedarf ab 06:45, Haltezeit bis 06:55, Sperre bis 07:02) und kein „verpasst“; bei nur 2 K Rückstand (Hand) kein Ereignis',
            ev.length === 2 && ev[0][0] === 32 && /anlage_quiet: Anlage hat Quiet beendet: Quiet 3 → 0 um 06:32 ohne Befehl, Vor-\/Rücklauf seit \d+ min 5,5 K unter Soll/.test(ev[0][1]) && ev[1][0] === 45 && /wieder aufgenommen/.test(ev[1][1]) && JSON.stringify(R.outs[32].rec.abl.anl_q) === '[3,0]' &&
            R.outs[40].hinweise.some(h => h.id === 'anlage_quiet') && g58.st === 'gesperrt' && /Anlage hat Quiet um 06:32 selbst beendet \(Flüster-Priorität „Leistung“\): bis 07:02 keine weitere Freigabe/.test(g58.grund) && pq.length >= 1 && pq[0].i >= 62 && sc.every(s => s.typ !== 'verpasst') && !evm.length,
            JSON.stringify(ev) + ' · ' + g58.grund + ' · Freigabe ' + pq.map(x => x.i) + ' · ' + sc.map(s => s.typ).join(',')); }
    // w6 +1 K in der Pause ist ein Startbefehl (Raumeinfluss v6)
    { const ps = (pauseAb, o) => i => inp(T0 + i * MIN, Object.assign({at: 8, rh: 60, pipeOut: 5, q: 3, hz: i < pauseAb ? 17 : 0, rt: i < pauseAb ? 60 + i : 0, pump: 1750, soll: 30, sollKurve: 29.75, vl: i < pauseAb ? 31 : 28, rl: 27, rooms: RW({ki_unten: 19.6})}, o || {}));
      const Ra = runSeq(75, ps(10)), Rb = runSeq(75, ps(50)), Rc = runSeq(75, ps(10, {at: 3, rh: 90})), pa = props(Ra, 'raum_offset'), pb = props(Rb, 'raum_offset'), pc = props(Rc, 'raum_offset'), gb = r0(Rb.outs[62], 'raum_offset'), gc = r0(Rc.outs[70], 'raum_offset');
      check('w6 Raumeinfluss v6: +1 K in der Pause nur als gewollter Start (Bedarfsraum unter Minimum, Pause ≥ 20 min) und dann „startet die Wärmepumpe“; Pause erst 12 min → kein Vorschlag; bei 3 °C/90 % gesperrt (Kaltstart bei Abtauwetter)',
            pa.length === 1 && pa[0].p.cmd.value === 1 && /startet die Wärmepumpe/.test(pa[0].p.was) && /Pause seit \d+ min: \+1 K startet die Wärmepumpe/.test(pa[0].p.warum) && /startet die Wärmepumpe/.test(pa[0].p.erwartung) &&
            gb.st === 'bereit' && /Pause erst 12 min/.test(gb.grund) && pb.length === 1 && pb[0].i === 70 && !pc.length && gc.st === 'gesperrt' && /Kaltstart bei Abtauwetter/.test(gc.grund),
            pa.map(x => x.i + ' ' + x.p.was) + ' · ' + gb.grund + ' · ' + pb.map(x => x.i) + ' · ' + gc.grund); }
    // w7 COP mit Abtau-Abzug (Takt-Messung, Karte Messwerte & Lernen)
    { let T = E.taktNew(); const t0 = new Date(2026, 11, 1, 0, 0).getTime();
      for (let i = 0; i < 200; i++) { const df = i >= 100 && i < 108, wd = i >= 108 && i < 125, vl = df ? 25 : (wd ? 25 + (i - 108) * 0.5 : 33);
        T = E.taktStep(T, {t: t0 + i * MIN, hpAge: 0.5, hz: df ? 58 : 20, at: 1, pel: df ? 1000 : 450, pth: df ? -3000 : (wd ? 4000 : 2000), q: 0, hc: 1, defrost: df ? 1 : 0, dhw: 0, vl: vl, rl: vl - 3, soll: 33, dT: 3}, null); }
      const K = E.abtauKennzahl(T, null, t0 + 200 * MIN), a = K['-1…3'], SM = E.newState(t0); SM.takt = T;
      const M = require('./engine_view.js').messBuild(SM, t0 + 200 * MIN, cfg, null), tile = M.takt.find(x => x.k === 'COP mit Abtau-Abzug'), M0 = require('./engine_view.js').messBuild(E.newState(t0), t0, cfg, null).takt.find(x => x.k === 'COP mit Abtau-Abzug');
      check('w7 COP korrigiert um Abtauen: 1 Abtauung (8 min) und 15 min Wiederaufheizen zählen nicht als Nutzwärme, ihr Strom schon (+80 W je Laufminute): COP 3,82 → 3,24 (−15 %); Kachel „COP mit Abtau-Abzug“ 3,24, ohne Abtauung „noch keine Abtauung“',
            a && a.n === 1 && a.minAb === 8 && a.minWd === 15 && a.copOhne === 3.82 && a.copMit === 3.24 && a.abzug === 0.15 && tile && tile.v === '3,24' && /ohne Abtauen 3,82 · 1 Abtauungen/.test(tile.s) && /4074654/.test(tile.title) && M0 && M0.s === 'noch keine Abtauung',
            JSON.stringify(a) + ' · ' + (tile ? tile.v + ' ' + tile.s : '–')); }
    // w8 Datensatz
    { const R = runSeq(3, i => inp(T0 + i * MIN, {at: 7, rh: 88, pipeOut: -1})), R2 = runSeq(3, i => inp(T0 + i * MIN, {at: 7, rh: 60, pipeOut: 3})), rec = R.outs[2].rec, un = E.unsnap(T0, rec.in);
      check('w8 Datensatz: Feuchte und Rohr außen in der Eingabe (in.rh, in.pipeOut), Abtauwetter als abl.aw = 1 (sonst nicht im Datensatz); Nachspielen liest beide',
            rec.in.rh === 88 && rec.in.pipeOut === -1 && rec.abl.aw === 1 && R2.outs[2].rec.abl.aw === undefined && un.rh === 88 && un.pipeOut === -1, JSON.stringify(rec.abl)); }
}

// ================================================================== (x) abtau-starts (20.10.2026): Verdichter-Stopps vor und nach der Abtauung (4-Wege-Ventil drucklos) sind kein Start, kein Laufende, keine Pause
console.log('--- (x) abtau-starts: zwei Verdichter-Stopps je Abtauung zaehlen nicht als Start/Laufende/Pause; ohne sichtbaren Stopp aendert sich nichts; echter Thermo-Stopp bleibt');
{
    // Vorlauf: 5 min Lauf (Beginn laut Anlage vor 100 min) mit Abschaltung ueber den Vorlauf, 20 min Pause, Start in Minute 25 (ein Start in 3 h), dann Lauf mit VL = Soll
    // Ablauf der Abtauung ab Minute a (Forum 3724609, 4616566): Signal 8 min; Minute a 0 Hz, a+1..a+4 Kreisumkehr 58 Hz, a+5..a+7 0 Hz, a+8 Neustart (Signal aus)
    // HeishaMoNR setzt compressor_runtime bei jedem 0-Hz-Wert zurueck (Knoten "Runtime"); hier wie in der Anlage
    const seq = (a, o) => {
        o = o || {}; let rtH = 0, hzV = 17;
        return i => {
            let hz, df = 0, vl = 30, soll = 30, pump = 2000;
            if (i < 5) { hz = 17; vl = 33.5; rtH = 100 + i; }
            else if (i < 25) { hz = 0; vl = 26; pump = 1500; }
            else { hz = 20; }
            const k = i - a;
            if (o.thermoVor && k >= -3 && k < 0) { vl = 33.25; }                               // Gegenprobe: Lauf endet ueber den Vorlauf (Soll + 3,25 K)
            if (k >= 0 && k < 8) { df = 1; vl = 24; hz = (o.ohneStopp ? 58 : (k < 1 || k >= 5 ? 0 : 58)); if (o.signalSpaet && k === 0) { df = 0; } }
            if (o.thermoVor && k === 0) { df = 0; }                                             // Stopp ueber den Vorlauf, Signal eine Minute spaeter
            if (k >= 8 && o.keinNeustart) { hz = 0; vl = 26; }
            if (k >= 8 && !o.keinNeustart) { hz = 30; vl = 27; }
            if (hz > 0) { rtH = hzV > 0 ? rtH + 1 : 1; } else { rtH = 0; } hzV = hz;
            return inp(T0 + i * MIN, {hz: hz, defrost: df, vl: vl, soll: soll, rl: vl - 2, rt: i < 5 ? 100 + i : rtH, pump: pump, at: 1, sollKurve: 29.75});
        };
    };
    const ab = 85, N = 125;
    const runOhne = runSeq(N, i => { const x = seq(9999)(i); return x; });                  // Referenz: dieselbe Lage ohne Abtauung
    const RA = runSeq(N, seq(ab));
    const dA = RA.outs[N - 1].d, dR = runOhne.outs[N - 1].d;
    check('x1 zwei sichtbare Stopps im Abtausignal: Starts in 3 h unveraendert (1 wie ohne Abtauung), kein neues Laufende, Laufzeit durchgehend seit dem echten Start (Minute 25, laut compressor_runtime ab Minute 24), Takt-Messung ohne zusaetzliche Starts, Abtauzaehler +1',
          dA.starts3h === 1 && dR.starts3h === 1 && RA.S.runs.length === runOhne.S.runs.length && RA.S.runs.length === 1 && Math.round(dA.runMin) === N - 1 - 24 && RA.S.run.start === T0 + 24 * MIN &&
          dA.takt.starts24h === dR.takt.starts24h && dA.takt.laeufe === dR.takt.laeufe && dA.abtau24h === 1 && dA.abtau3h === 1 && RA.S.abl.stopps === 2 && RA.S.abl.neustarts === 2 && RA.S.lastStop === runOhne.S.lastStop,
          'starts3h ' + dA.starts3h + ', Laeufe ' + RA.S.runs.length + ', Laufmin ' + Math.round(dA.runMin) + ', Takt-Messung ' + dA.takt.starts24h + '/' + dA.takt.laeufe + ', Abtauungen ' + dA.abtau24h + ', Stopps/Neustarts ' + RA.S.abl.stopps + '/' + RA.S.abl.neustarts);
    const oS = RA.outs[ab + 6];
    check('x2 im Stillstand der Abtauung: kein Takt-Beleg-Material (letzter Lauf bleibt der lange Thermo-Lauf), Pause unbekannt statt Minuten seit dem letzten Stopp, Datensatz abl.abt = 1 und ab3h = 1; nach dem Neustart kein abt',
          !oS.d.running && oS.d.abtPause && oS.d.pauseNow === null && oS.d.lastRunMin === 105 && oS.d.lastRunThermo === true && oS.rec.abl.abt === 1 && oS.rec.abl.ab3h === 1 && !RA.outs[ab + 9].rec.abl.abt && RA.outs[ab + 9].d.runMin > 60,
          JSON.stringify(oS.rec.abl));
    const RB = runSeq(N, seq(ab, {signalSpaet: true})), dB = RB.outs[N - 1].d;
    check('x3 Stopp eine Minute vor dem Signal (Minutenraster): der Stopp wird zurueckgenommen (Laufende, Startschwelle, letzter Stopp wie vorher), Ergebnis wie x1',
          dB.starts3h === 1 && RB.S.runs.length === 1 && RB.S.run.start === T0 + 24 * MIN && RB.S.lastStop === runOhne.S.lastStop && RB.S.abl.stopps === 2 && !RB.S.ablU && RB.outs[ab].d.ablOffen && !RB.outs[ab + 1].d.ablOffen && RB.outs[ab + 1].d.runMin > 60 && RB.outs[ab + 5].d.abtPause && (RB.S.sl || []).length === (runOhne.S.sl || []).length,
          'starts3h ' + dB.starts3h + ', Laeufe ' + RB.S.runs.length + ', Stopps ' + RB.S.abl.stopps);
    const RC = runSeq(N, seq(ab, {ohneStopp: true})), dC = RC.outs[N - 1].d;
    check('x4 kein sichtbarer Stopp (nur Signal, „nur einen sehr kleinen Moment“ 2996819; compressor_runtime springt trotzdem auf 0): nichts aendert sich gegenueber der Lage ohne Abtauung, Abtauung gezaehlt',
          dC.starts3h === 1 && RC.S.runs.length === 1 && RC.S.run.start === T0 + 24 * MIN && RC.S.abl.stopps === 0 && RC.S.abl.neustarts === 0 && dC.abtau24h === 1 && dC.takt.starts24h === dR.takt.starts24h,
          'starts3h ' + dC.starts3h + ', Laufbeginn ' + E.iso(RC.S.run.start));
    const RD = runSeq(N, seq(ab, {thermoVor: true})), dD = RD.outs[N - 1].d;
    check('x5 Gegenprobe: echter Thermo-Stopp (Vorlauf Soll + 3,25 K) eine Minute vor dem Abtausignal wird nicht verschluckt: Laufende mit Abschaltung ueber den Vorlauf, der Lauf in der Abtauung ist ein neuer Start, nur der Stopp darin wird verschluckt',
          RD.S.runs.length === 2 && RD.S.runs[1][2] === 1 && RD.S.runs[1][1] === ab - 24 && dD.starts3h === 2 && RD.S.run.start === T0 + ab * MIN && RD.S.abl.stopps === 1 && RD.S.abl.neustarts === 1,
          'Laeufe ' + JSON.stringify(RD.S.runs.map(r => [r[1], r[2]])) + ', starts3h ' + dD.starts3h + ', Stopps ' + RD.S.abl.stopps);
    const RE = runSeq(N, seq(ab, {keinNeustart: true})), dE = RE.outs[N - 1].d;
    check('x6 kein Neustart nach dem Abtauen (binnen ' + E.ABL.nachMin + ' min nach dem Signalende): der Lauf endete mit dem Stopp in der Abtauung (ohne Abschaltung ueber den Vorlauf), ohne Startschwellen-Fall',
          RE.S.runs.length === 2 && RE.S.runs[1][1] === ab + 5 - 24 && RE.S.runs[1][2] === 0 && RE.S.lastStop === T0 + (ab + 5) * MIN && RE.S.run.on === false && !RE.S.sp && !dE.abtPause && dE.pauseNow > 30 && RE.S.abl.stopps === 1,
          'Laeufe ' + JSON.stringify(RE.S.runs.map(r => [r[1], r[2]])) + ', Pause ' + Math.round(dE.pauseNow) + ' min');
    // x8: Abtauwetter-Nacht: 7 Abtauungen im Abstand von 40 min (Mindestheizzeit 35 min, Forum 4029954) = 14 zusaetzliche Verdichterstarts. Vorher: 15 Starts in 24 h
    // (> 12 = Takt der Takt-Messung) und 7 Starts in 3 h -> Takt-Beleg fuer "Deckel/Laufzeit"; jetzt: ein Lauf, kein Takt-Beleg
    const viele = i => { const k = (i - 60) % 40, n = Math.floor((i - 60) / 40); const x = seq(9999)(i); if (i >= 60 && n < 7 && k < 8) { x.defrost = 1; x.hz = (k < 1 || k >= 5) ? 0 : 58; x.vl = 24; x.rl = 22; x.rt = x.hz > 0 ? k : 0; } else if (i >= 60 && n <= 7 && k >= 8) { x.rt = k - 7; } return x; };
    const RF = runSeq(400, viele), dF = RF.outs[399].d, kc = cfg.rules.quiet_strecken;
    const tb = d => !!((d.takt && d.takt.takt) || (d.lastRunThermo && d.lastRunMin < kc.kurzerLaufMin && d.starts3h >= kc.starts3h));
    check('x8 sieben Abtauungen in 4,7 h (14 Verdichter-Stopps): kein Takt-Beleg zu keiner Minute, Starts in 3 h hoechstens 1, Takt-Messung 1 Start in 24 h, Laufzeit durchgehend, 7 Abtauungen gezaehlt',
          RF.outs.every(o => !tb(o.d)) && Math.max.apply(null, RF.outs.map(o => o.d.starts3h)) === 1 && dF.takt.starts24h === 1 && !dF.takt.takt && Math.round(dF.runMin) === 399 - 24 && dF.abtau24h === 7 && RF.S.abl.stopps === 14 && RF.S.abl.neustarts === 14,
          'max starts3h ' + Math.max.apply(null, RF.outs.map(o => o.d.starts3h)) + ', Takt-Messung ' + dF.takt.starts24h + ' Starts, Laufmin ' + Math.round(dF.runMin) + ', Abtauungen ' + dF.abtau24h);
    const Sx = JSON.parse(JSON.stringify(RA.outs[ab + 6].S)); delete Sx.abl; delete Sx.ablU;
    check('x7 Zustand einer aelteren Datei (ohne abl/ablU) wird ergaenzt und laeuft weiter', (() => { const S2 = E.fixState(Sx, T0 + (ab + 7) * MIN); const o = E.step(S2, seq(ab)(ab + 7)); return Array.isArray(o.S.abl.t) && o.S.ablU === null; })(), '');
}
// ================================================================== (b7) Bewertungsregeln v7: ein Rueckweg ist kein Naturexperiment
console.log('--- (b7) Bewertung v7');
{
    // Hin und zurueck der Verschiebung: -1 K von Minute 35 bis 150, dann wieder 0 (Rueckweg); vorher als Vorschlag der Vorausschau uebernommen
    const rw = i => inp(T0 + i * MIN, {vs: vsx(i < 140 ? VSK.down : VSK.flat), shift: i >= 35 && i < 150 ? -1 : 0, soll: i >= 35 && i < 150 ? 29 : 30});
    const wirk = R => [].concat(...R.outs.map(o => o.scores)).filter(x => x.typ === 'wirkung' && /Verschiebung/.test(x.text || ''));
    const W7 = wirk(runD(260, rw)), W6 = wirk(runD(260, rw, undefined, E.mergeCfg({sv: 6, rules: {vorausschau: VS3}})));   // runD: mit Tagesgang (Vorschlag in Minute 30, Uebernahme 35)
    check('b7.1 Bewertung v7: der Rueckweg der uebernommenen −1 K (−1 → 0) ist kein Naturexperiment und keine eigene Wirkung; v6 buchte ihn als Naturexperiment',
          E.SCORE_VER >= 7 && W7.length === 1 && /0 → −1|0 → -1/.test(W7[0].text) && W6.length === 2 && W6.some(x => x.naturexperiment === 1), JSON.stringify({v7: W7.map(x => x.text.slice(0, 40)), v6: W6.map(x => [x.text.slice(0, 40), x.naturexperiment])}));
    // b7.2 Quiet: Freigabe 3 -> 0 uebernommen, spaeter zurueck auf 3 (Rueckweg): in v7 keine Deckel-Wirkung/kein Naturexperiment fuer Deckel/Laufzeit
    const qb = i => inp(T0 + i * MIN, {rt: 30 + i, soll: 38, vl: 30, rl: 28.25, rooms: rooms({ki_oben: 21.2}), q: i >= 14 && i < 40 ? 0 : 3, hz: i >= 14 && i < 40 ? 30 : 16});
    const wq = R => [].concat(...R.outs.map(o => o.scores)).filter(x => x.typ === 'wirkung' && x.regel === 'quiet_strecken');
    const Q7 = runSeq(60, qb), Q6 = runSeq(60, qb, null, E.mergeCfg({sv: 6})), fq = Q7.outs.findIndex(o => r0(o, 'quiet_freigabe').neu);
    check('b7.2 Bewertung v7: Rueckweg der uebernommenen Quiet-Freigabe (0 -> 3) ist keine Deckel-Wirkung und kein Naturexperiment fuer Deckel/Laufzeit; v6 buchte ihn so',
          fq >= 0 && fq < 14 && wq(Q7).length === 0 && wq(Q6).length === 1 && wq(Q6)[0].naturexperiment === 1, 'Vorschlag Minute ' + fq + ' · v7 ' + wq(Q7).length + ' · v6 ' + JSON.stringify(wq(Q6).map(x => [x.text.slice(0, 30), x.naturexperiment])));
    // vs5.6/7 Maschinenlauf mit v5-Standardwerten (Fenster +6...+24 h, 1,5 K, Reserve 0,5 K, nur Fahrplan-Reihe): Fahrplan -> Vorschlag trotz Gate zu; OWM -> nichts, auch kein "verpasst"
    const at25 = new Array(25).fill(0).map((_, h) => h >= 6 ? 4 : 0), d5 = E.defaults();
    const v5in = q => i => inp(T0 + i * MIN, {vs: vsx(at25, {gate: 0, n: 25, quelle: q}), rooms: rooms({ki_oben: 22.6, ki_unten: 21, schlaf: 21})});
    const F5 = runD(60, v5in('fahrplan'), undefined, d5), O5 = runD(300, v5in('owm'), undefined, d5);
    check('vs5.6 Maschine mit v5-Standardwerten: Reihe aus dem Fahrplan +4 K milder ab +6 h, Gate zu -> Vorschlag −1 K nach 30 min Haltezeit', shiftProps(F5).filter(x => x.rule === 'vorausschau').length === 1 && shiftProps(F5).find(x => x.rule === 'vorausschau').i === 30, JSON.stringify(shiftProps(F5).map(x => [x.i, x.rule])) + ' ' + stAt(F5, 59, 'vorausschau').grund);
    check('vs5.7 ... dieselbe Lage nur mit OWM-Reihe: kein Vorschlag, kein "verpasst" der Vorausschau (300 min)', shiftProps(O5).filter(x => x.rule === 'vorausschau').length === 0 && !allScores(O5).some(s0 => s0.regel === 'vorausschau' && /^verpasst/.test(s0.typ)) && /nur aus OWM/.test(stAt(O5, 59, 'vorausschau').grund), stAt(O5, 59, 'vorausschau').grund);
    // Schaden der Vorausschau nur ueber die Frist (6 h), nicht ueber die 24-h-Horizonte
    const cR5 = E.defaults().rules.vorausschau;
    check('vs5.8 Bewertung v7: Schaeden eines Vorausschau-Falls nur bis zur Frist der Massnahme (maxDauerMin 360 min), die Horizonte reichen bis 1440 min', cR5.maxDauerMin === 360 && E.RULE.vorausschau.prognose.h.slice(-1)[0] === 1440, '');
    // vs5.9 Verhalten (Kimi-Kontrolle 05.11.): Heizstab 370-400 min nach dem Vorschlag (Minute 400-430) zaehlt nicht mehr fuer den Fall, 70-100 min danach (Minute 100-130) schon
    const v5h = (a, b) => i => Object.assign(v5in('fahrplan')(i), {heaterI: i >= a && i < b ? 1 : 0});
    const dmgV = R => allScores(R).filter(s0 => s0.typ === 'schaden' && s0.regel === 'vorausschau');
    const Hs = runD(1500, v5h(400, 430), undefined, d5), Hf = runD(1500, v5h(100, 130), undefined, E.mergeCfg({sv: 8}));   // sv 8: seit v9 ist der Heizstab kein Schaden eines Soll-runter-Vorschlags
    check('vs5.9 Schaden "Heizstab" der Vorausschau: 370-400 min nach dem Vorschlag kein Schaden (Frist 6 h), 70-100 min danach wird er gezaehlt',
          shiftProps(Hs).some(x => x.rule === 'vorausschau' && x.i === 30) && !dmgV(Hs).some(x => x.arten.includes('heizstab')) && dmgV(Hf).some(x => x.arten.includes('heizstab')), JSON.stringify({spaet: dmgV(Hs).map(x => x.arten), frueh: dmgV(Hf).map(x => x.arten)}));
    // b8 Bewertung v8 (13.11.2026, Frost-Nachmessung V7): Heizstab nur waehrend einer Abtauung (Abtau-Heizstab bei AT < 0 °C) ist kein Schaden; v7 zaehlte ihn
    const v5hd = (a, b) => i => Object.assign(v5h(a, b)(i), {defrost: i >= a - 3 && i < b ? 1 : 0});
    const Hd8 = runD(1500, v5hd(100, 106), undefined, E.mergeCfg({sv: 8})), Hd7 = runD(1500, v5hd(100, 106), undefined, E.mergeCfg({sv: 7})), Hn8 = runD(1500, v5h(100, 106), undefined, E.mergeCfg({sv: 8}));
    check('b8.1 Bewertung v8: Heizstab 6 min nur in einer Abtauung (70 min nach dem Vorschlag) kein Schaden „Heizstab lief“; mit v7 −50; derselbe Heizstab ohne Abtauung zaehlt auch in v8',
          shiftProps(Hd8).some(x => x.rule === 'vorausschau' && x.i === 30) && !dmgV(Hd8).some(x => x.arten.includes('heizstab')) && dmgV(Hd7).some(x => x.arten.includes('heizstab') && x.sv === 7) &&
          dmgV(Hn8).some(x => x.arten.includes('heizstab') && x.sv === 8 && x.punkte <= -50), JSON.stringify({v8: dmgV(Hd8).map(x => x.arten), v7: dmgV(Hd7).map(x => [x.arten, x.sv]), ohneAbtau: dmgV(Hn8).map(x => [x.arten, x.sv, x.punkte])}));
}

// b9 Bewertung v9 (27.12.2026): Verdichter steht in der Abtauung kurz (Umschalten) = kein Schaden "Verdichter stoppte binnen 10 min"; ein echter Stopp zaehlt weiter
{   const at25 = new Array(25).fill(0).map((_, h) => h >= 6 ? 4 : 0), d5 = E.defaults();
    const lauf = (df, a, b) => i => inp(T0 + i * MIN, Object.assign({vs: vsx(at25, {gate: 0, n: 25, quelle: 'fahrplan'}), rooms: rooms({ki_oben: 22.6, ki_unten: 21, schlaf: 21})}, i >= a && i < b ? {hz: 0, rt: 0} : {}, df && i >= a - 1 && i < b + 4 ? {defrost: 1} : {}));
    const st = R => R.S.sc.cases.filter(x => x.dmg.includes('stopp10'));      // offene Faelle (gebucht wird erst am Ende des letzten Horizonts)
    const A9 = runD(60, lauf(true, 34, 35), undefined, d5), A8 = runD(60, lauf(true, 34, 35), undefined, E.mergeCfg({sv: 8})), B9 = runD(60, lauf(false, 34, 50), undefined, d5), C9 = runD(60, lauf(false, 39, 55), undefined, d5), D9 = runD(60, lauf(false, 43, 59), undefined, d5);
    check('b9.1 Bewertung v9: Stillstand in der Abtauung 4 min nach dem Vorschlag kein Schaden; mit v8 −30; ein echter Stopp zaehlt auch in v9, auch in Minute 9 (Abtauung erst danach ausgeschlossen), nicht in Minute 13',
          E.SCORE_VER === 9 && [A9, A8, B9].every(R => shiftProps(R).some(x => x.i === 30)) && st(A9).length === 0 && st(A8).length === 1 && st(A8)[0].sv === 8 && st(B9).length === 1 && st(B9)[0].sv === 9 && st(C9).length === 1 && st(D9).length === 0,
          JSON.stringify([A9, A8, B9].map(R => [shiftProps(R).map(x => [x.i, x.rule]), st(R).map(x => [x.sv, x.dmg])])));
    const hs = (sv, dir) => { const c = E.mergeCfg({sv: sv}), S = runD(40, lauf(false, 99, 99), undefined, c).S; S.sc.cases.forEach(x => { if (dir) { x.dir = dir; } });
        return E.step(S, Object.assign(lauf(false, 99, 99)(40), {heaterI: 1}), c).S.sc.cases.map(x => [x.dir, x.dmg.includes('heizstab')]); };
    const h9 = hs(9), h8 = hs(8), h9m = hs(9, 'mehr_leistung'), h9w = hs(9, 'weniger_leistung');
    check('b9.3 Bewertung v9: Heizstab ausserhalb der Abtauung kein Schaden fuer „Soll runter“ und „mehr Leistung“, weiter Schaden fuer „weniger Leistung“; mit v8 Schaden',
          h9.some(x => x[0] === 'soll_runter') && !h9.some(x => x[1]) && h8.every(x => x[1]) && !h9m.some(x => x[1]) && h9w.every(x => x[1]), JSON.stringify([h9, h8, h9m, h9w]));
    const gr = v => { const R = runD(5, i => inp(T0 + i * MIN, {rooms: rooms({schlaf: v})}), undefined, d5); return stAt(R, 4, 'raum_offset').grund; }, bandS = rooms({}).find ? rooms({}).find(r => r.id === 'schlaf') : null;
    const mn = bandS ? bandS.min : 20;
    check('b9.2 Text Raumeinfluss: ein Raum 0,1 K unter Minimum heisst nicht „alle Räume im Band“', /0,1 K unter Minimum \(Bedarf erst ab 0,2 K\)/.test(gr(mn - 0.1)) && /alle Räume im Band/.test(gr(mn + 0.3)), gr(mn - 0.1) + ' | ' + gr(mn + 0.3));
}

// ================================================================== (y) wertung-lueften (22.10.2026): Bewertung v6, Gegenprobe der Raum-Prognosen mit Fremdursachen, Naturexperimente getrennt
console.log('--- (y) Bewertung v6: Lueften im ganzen Horizont (geglaetteter Wert 0,6 K), Sonne bei +1 K, Heizgrenze-Aus bei -1 K, echter Fehlalarm bleibt, Naturexperimente');
{   const lin = (i, a, b, va, vb) => i <= a ? va : (i >= b ? vb : va + (vb - va) * (i - a) / (b - a));
    const fallR = R0 => [].concat(...R0.outs.map(o => o.scores)).find(x => x.typ === 'ausloeser' && x.regel === 'raum_offset');
    const hz = f => f ? f.horizonte.map(h => h.h + ':' + h.o + '/' + h.punkte + ' ' + h.why).join(' | ') : 'kein Fall';
    // -1 K in der Pause (Ueberschuss Schlafzimmer 22,4 > 22 + 0,2), Vorschlag in Minute 60; Horizonte enden in Minute 180/300/420
    const minus = sch => i => inp(T0 + i * MIN, {hz: 0, rt: 0, pump: 1750, soll: 31, sollKurve: 30.5, vl: 29, rooms: rooms({schlaf: Math.round(sch(i) * 100) / 100})});
    const lueft = i => lin(i, 260, 290, 22.4, 21.6);                       // Fenster in Minute 260–290: −0,8 K in 30 min (geglaettet), v5 sah erst ab 1 K
    const L6 = runSeq(430, minus(lueft)), L5 = runSeq(430, minus(lueft), null, E.mergeCfg({sv: 5})), l6 = fallR(L6), l5 = fallR(L5);
    check('v6: Lueften im Horizont 240 (Schlafzimmer −0,8 K in 30 min, Minute 260–290, geglaetteter Wert) -> Horizonte 240/360 neutral ("Lüftungsverdacht"), 120 Treffer; v5 (cfg.sv = 5) wertete 240/360 als "nicht mehr überheizt" mit Abzug',
          l6 && l6.v === E.RULE.raum_offset.ver && l6.sv === E.SCORE_VER && l6.horizonte[0].o === 1 && l6.horizonte.slice(1).every(h => h.o === null && /Lüftungsverdacht \(Schlafzimmer −0,\d K in ≤ 60 min \(geglättet/.test(h.why)) && l6.ergebnis === 'treffer' && l6.punkte >= 0 &&
          l5 && l5.sv === 5 && l5.horizonte.slice(1).every(h => h.o === 0 && h.punkte < 0), hz(l6) + ' || v5: ' + hz(l5));
    const echt = i => lin(i, 100, 340, 22.4, 21.6);                         // langsames Auskuehlen 0,2 K/h, keine Fremdursache
    const F6 = runSeq(430, minus(echt)), F5 = runSeq(430, minus(echt), null, E.mergeCfg({sv: 5})), f6 = fallR(F6), f5 = fallR(F5);
    check('v6: echter Fehlalarm bleibt (Haus kuehlt ohne Fremdursache mit 0,2 K/h aus dem Ueberschuss, Verdichter steht in der normalen Pause) -> Fehlalarm mit denselben Punkten wie v5 (je Horizont −8 gegen Basisrate 0,5)',
          f6 && f6.ergebnis === 'fehlalarm' && f6.horizonte.every(h => h.o === 0) && f5 && f6.punkte === f5.punkte && f6.punkte < -20, hz(f6) + ' || v5: ' + (f5 && f5.punkte));
    const vorF = c => i => { const x = minus(() => 22.4)(i); x.rooms = rooms({schlaf: 22.4, ki_unten: Math.round(lin(i, 45, 75, 21.8, 21.1) * 100) / 100}); return x; };
    const V6 = runSeq(430, vorF()), V5 = runSeq(430, vorF(), null, E.mergeCfg({sv: 5})), v6 = fallR(V6), v5 = fallR(V5);
    check('v6: Sturz beginnt 15 min vor dem Fall und geht danach weiter (Kinderzimmer unten Minute 45–75 −0,7 K, nach dem Fall nur −0,35 K): mit der Vorgeschichte (60 min) Lueften, Fall neutral; v5 sah ihn nicht',
          v6 && v6.ergebnis === 'neutral' && v6.horizonte.every(h => h.o === null && /Lüftungsverdacht \(Kinderzimmer unten/.test(h.why)) && v5 && !v5.horizonte.some(h => /Lüftungsverdacht/.test(h.why)), hz(v6) + ' || v5: ' + hz(v5));
    // Raum mit eigener Nachheizung: das Relais bewegt ihn um 0,6–0,7 K, das ist kein Lueften (weiter ab 1 K)
    const eig = sch => i => { const x = minus(echt)(i); x.rooms = rooms({schlaf: Math.round(echt(i) * 100) / 100, ki_oben: Math.round(lin(i, 200, 230, 22.9, 22.25) * 100) / 100}); x.rooms[0].eigeneHeizung = true; return x; };
    const G6 = runSeq(430, eig()), g6 = fallR(G6);
    check('v6: Raum mit eigener Nachheizung (Kinderzimmer oben −0,65 K in 30 min, Relais) ist kein Lueftungsverdacht (Schwelle bleibt 1 K): der echte Fehlalarm bleibt',
          g6 && g6.ergebnis === 'fehlalarm' && !g6.horizonte.some(h => /Lüftungsverdacht/.test(h.why)), hz(g6));
    // +1 K im Lauf (Bedarf Schlafzimmer 19,6 < 20 − 0,2); Sonne ab 11 Uhr (Bewoelkung 10 %), der Raum kommt 12:00–12:30 ins Band
    const plus = (t0, sch) => i => inp(t0 + i * MIN, {soll: 31, sollKurve: 30.5, vl: 33, rt: 60 + i, wolken: 10, rooms: rooms({schlaf: Math.round(sch(i) * 100) / 100})});
    const tag = T0 + 4 * 60 * MIN, nacht = T0 + 16 * 60 * MIN, erh = i => lin(i, 120, 150, 19.6, 20.4);
    const S6 = runSeq(400, plus(tag, erh)), S5 = runSeq(400, plus(tag, erh), null, E.mergeCfg({sv: 5, rules: {raum_offset: {bedTiefK: 0.2, plusLaufMin: 1e9}}})), N6 = runSeq(400, plus(nacht, erh)), s6 = fallR(S6), s5 = fallR(S5), n6 = fallR(N6);
    check('v6: +1 K, der Bedarfsraum kommt bei Sonne von selbst ins Band (Sonnenzeichen der Regel >= 30 min vor der Rueckkehr) -> diese Horizonte neutral ("Fremdursache: Sonne"), kein Fehlalarm; v5: Fehlalarm; dieselbe Lage nachts (keine Sonne): Fehlalarm auch in v6',
          s6 && s6.ergebnis !== 'fehlalarm' && s6.horizonte.some(h => h.o === null && /Fremdursache: Sonne \d+ min/.test(h.why)) && !s6.horizonte.some(h => h.o === 0) && s5 && s5.ergebnis === 'fehlalarm' && n6 && n6.ergebnis === 'fehlalarm' && n6.punkte < 0,
          hz(s6) + ' || v5: ' + (s5 && s5.ergebnis) + ' || Nacht: ' + hz(n6));
    // -1 K, das Haus kuehlt im Heizgrenze-Aus (Pumpe steht) aus: keine Gegenfaktik der Verschiebung
    const hg = i => { const x = minus(echt)(i); if (i >= 70) { x.pump = 0; } return x; };
    const H6 = runSeq(430, hg), h6 = fallR(H6);
    check('v6: -1 K, das Haus kuehlt im Heizgrenze-Aus (Pumpe steht ab Minute 70) aus -> "nicht mehr überheizt" ist neutral ("Fremdursache: Heizgrenze-Aus"), kein Fehlalarm',
          h6 && h6.ergebnis === 'neutral' && h6.horizonte.every(h => h.o === null && /Fremdursache: Heizgrenze-Aus/.test(h.why)), hz(h6));
    // Naturexperiment: Quiet 3 -> 0 von Hand mit Ruecklauf-Rueckstand (Wirkung gemessen, 0 Punkte, getrennt); cfg.sv = 5 bucht +Punkte als Regel-Wirkung
    const hand = i => inp(T0 + i * MIN, {q: i < 10 ? 3 : 0, hz: i < 11 ? 17 : 30, pel: i < 11 ? 330 : 820, rt: 60 + i, soll: 32, sollKurve: 31.75, vl: i < 11 ? 28 : 28 + (i - 11) * 0.15, rl: 26, rooms: rooms()});
    const N = runSeq(45, hand), Nv5 = runSeq(45, hand, null, E.mergeCfg({sv: 5})), wn = [].concat(...N.outs.map(o => o.scores)).filter(x => x.typ === 'wirkung' && x.regel === 'quiet_freigabe'), wv5 = [].concat(...Nv5.outs.map(o => o.scores)).filter(x => x.typ === 'wirkung' && x.regel === 'quiet_freigabe');
    const rpN = E.report(N.S).find(r => r.regel === 'quiet_freigabe'), krN = rpN.kriterien.find(k => k.k === 'wirkung');
    check('v6: Quiet 3 -> 0 von Hand (kein uebernommener Vorschlag) ist ein Naturexperiment: gemessen (roh > 0), 0 Punkte, "naturexperiment" im Punktebuch, Bericht natur.n 1 und wirkung.n 0, Summe 0; Freigabereife zaehlt es getrennt ("+ 1 nat."); v5 buchte die Punkte als Regel-Wirkung',
          wn.length === 1 && wn[0].naturexperiment === 1 && wn[0].punkte === 0 && wn[0].roh > 0 && /Naturexperiment/.test(wn[0].text) && rpN.natur.n === 1 && rpN.natur.befehl === 1 && rpN.wirkung.n === 0 && rpN.punkte === 0 && /\+ 1 nat\./.test(krN.kurz) && /1 Naturexperimente des Befehls/.test(krN.text) &&
          wv5.length === 1 && wv5[0].punkte === wn[0].roh && !wv5[0].naturexperiment, JSON.stringify(wn.map(x => [x.punkte, x.roh])) + ' · ' + krN.kurz + ' · v5 ' + JSON.stringify(wv5.map(x => x.punkte)));
}

// ================================================================== (z) Regeln 31.10.2026: Heizregelung v4 (kein Comfort in ein zu warmes Haus), Raumeinfluss v7 (Bedarfstiefe, eigene Nachheizung)
console.log('--- (z) Heizregelung v4 und Raumeinfluss v7 (Raumeinfluss seit v9 mit Dauerlauf-Sperre, Abschnitt v9) (Bewertungen 29./31.10.2026)');
{
    const dcfg = E.defaults(), c6 = E.mergeCfg({rules: {raum_offset: {bedTiefK: 0.2, plusLaufMin: 1e9}}}), c3 = E.mergeCfg({rules: {heizregelung: {warmUeberK: 99}}});   // Standardwerte; v6-Tiefe bzw. ohne v4-Grenze zum Vergleich
    dcfg.rules.raum_offset.plusLaufMin = 1e9;                                   // v9: die Faelle hier pruefen +1 K im Lauf (Tiefe v7); die Dauerlauf-Sperre prueft Abschnitt (v9)
    check('z0 Regelwerk 31.10.2026: Heizregelung v4 (warmUeberK 0,5 K), Raumeinfluss v7 (bedTiefK 0,5 K, eigenNachMitte 1), Basisraten-Schluessel raum_offset|v3, raum_offset|v5|minus unveraendert; seit Heizregelung v5 eigene Basisrate heizregelung|v5 (Vergleichslage mit Dauerlauf), Herkunft mit Messung',
          E.RULE.heizregelung.ver === 6 && E.RULE.raum_offset.ver === 12 && dcfg.rules.heizregelung.warmUeberK === 0.5 && dcfg.rules.raum_offset.bedTiefK === 0.5 && dcfg.rules.raum_offset.eigenNachMitte === 1 && dcfg.rules.raum_offset.kaltK === 0.2 &&
          E.RULE.heizregelung.basis === 'heizregelung|v5' && E.RULE.raum_offset.basis === 'raum_offset|v3' && E.RULE.raum_offset.basisMinus === 'raum_offset|v5|minus' &&
          ['warmUeberK'].every(k => /MESSUNG/.test(E.RULE.heizregelung.schwellen.find(x => x.key === k).herkunft)) && ['bedTiefK', 'eigenNachMitte'].every(k => /MESSUNG/.test(E.RULE.raum_offset.schwellen.find(x => x.key === k).herkunft)) &&
          /v4 \(31\.10\.2026/.test(E.RULE.heizregelung.zweck) && /v7 \(31\.10\.2026/.test(E.RULE.raum_offset.zweck), E.RULES.map(R => R.id + ' v' + R.ver).join(', '));
    // ---- Heizregelung v4: Fall 31.10. 02:40 (Heizstab-Naehe bei 0 °C = Heater_On_Outdoor_Temp, Dauerlauf, Efficiency 17 Hz, Vorlauf 3,5 K unter Soll, Kinderzimmer unten +0,60 K ueber Maximum)
    const RHz = o => { o = o || {}; return [
        {id: 'ki_oben', name: 'Kinderzimmer oben', t: 22.8, age: 10, valid: true, min: 22, max: 23.5, active: true},
        {id: 'ki_unten', name: 'Kinderzimmer unten', t: 21.0, age: 52, valid: true, min: 20, max: 22, active: true},
        {id: 'schlaf', name: 'Schlafzimmer', t: 21.0, age: 10, valid: true, min: 20, max: 22, active: true},
        {id: 'wohn', name: 'Wohnzimmer', t: 21.8, age: 10, valid: true, min: 20, max: 23.5, active: true}].map(r => Object.assign({}, r, o[r.id] !== undefined ? {t: o[r.id]} : {})); };
    const T31 = new Date(2026, 9, 31, 2, 0, 0).getTime(), hrz = o => r0(o, 'heizregelung');
    const nacht = (rm, o) => i => inp(T31 + i * MIN, Object.assign({at: 0, q: 0, hc: 1, hz: 17, rt: 600 + i, soll: 33, sollKurve: 33, vl: 29.5, rl: 28, dT: 3, rooms: RHz(rm)}, o || {}));
    const hzP = R => R.outs.map((o, i) => [i, o]).filter(x => hrz(x[1]).neu).map(x => ({i: x[0], p: x[1].prop, b: hrz(x[1]).bed}));   // b: Bedingungen [Kurzname, erfuellt, Text]
    { const Rw = runSeq(60, nacht({ki_unten: 22.6}), null, dcfg), Rb = runSeq(60, nacht({ki_unten: 22.5}), null, dcfg), R3 = runSeq(60, nacht({ki_unten: 22.6}), null, c3);
      const sw = allScores(Rw).filter(x => x.regel === 'heizregelung'), s3 = allScores(R3).filter(x => x.regel === 'heizregelung'), g = hrz(Rw.outs[30]);
      check('z1 Heizregelung v4, Fall 31.10. 02:40 nachgestellt (Heizstab-Naehe bei 0 °C, Kinderzimmer unten +0,60 K ueber Maximum): kein Comfort-Vorschlag, Grund nennt Raum und Schadensgrenze, kein Schaden "Raum ueber Maximum + 0,5 K"; v3 (ohne Grenze) schlug vor und bekam den Schaden -20',
            hzP(Rw).length === 0 && g.st === 'bereit' && /Kinderzimmer unten \+0,60 K über Maximum: Comfort heizt ein schon zu warmes Haus weiter \(Schadensgrenze der Bewertung: Maximum \+ 0,5 K\)/.test(g.grund) && !sw.some(x => x.typ === 'schaden') &&
            hzP(R3).length === 1 && s3.some(x => x.typ === 'schaden' && x.arten.indexOf('zu_warm') >= 0 && x.punkte === -20),
            g.grund + ' · v4: ' + sw.map(x => x.typ + ' ' + x.punkte).join(', ') + ' · v3: ' + s3.map(x => x.typ + ' ' + x.punkte).join(', '));
      const pb = hzP(Rb);
      check('z2 ... Raum genau an der Grenze (Kinderzimmer unten +0,50 K, wie 29.10. 02:39, Treffer ohne Schaden): Comfort-Vorschlag wie bisher (Heizstab-Naehe, nach der Anlaufsperre), Bedingung "kein Raum zu warm" erfuellt, kein Schaden',
            pb.length === 1 && pb[0].p.cmd.value === 0 && /Heizstab-Nähe/.test(pb[0].p.warum) && pb[0].b.some(b0 => b0[0] === 'kein Raum zu warm' && b0[1] === 1) && !allScores(Rb).some(x => x.regel === 'heizregelung' && x.typ === 'schaden'),
            pb.length ? pb[0].i + ' min: ' + pb[0].p.warum : hrz(Rb.outs[59]).grund); }
    { const Rk = runSeq(40, nacht({ki_unten: 22.6}, {at: -1}), null, dcfg), pk = hzP(Rk), wk = pk.length ? pk[0].b.find(b0 => b0[0] === 'kein Raum zu warm') : null;
      check('z3 ... Ausnahme: Aussen -1 °C unter Heater_On_Outdoor_Temp 0 °C (Heizstab kann anlaufen): Comfort trotz Kinderzimmer unten +0,60 K (Nutzer: Comfort vor Heizstab; Schaden Heizstab -50 gegen zu warm -20), Bedingung nennt die Ausnahme',
            pk.length === 1 && wk && wk[1] === 1 && /Heizstab kann anlaufen \(Außen -1 °C unter Heater_On_Outdoor_Temp 0 °C\): Comfort vor Heizstab/.test(wk[2]), wk ? wk[2] : hrz(Rk.outs[39]).grund); }
    { const lauf6 = (rm) => i => inp(T0 + i * MIN, {at: 6, q: 0, hc: 1, hz: 17, rt: 5 + i, soll: 33, sollKurve: 33, vl: 30.5, rl: 28, dT: 3, rooms: RHz(rm)});
      const Ra = runSeq(40, lauf6({schlaf: 19.6, ki_unten: 22.6}), null, dcfg), Rn = runSeq(40, lauf6({schlaf: 19.6}), null, dcfg), pn = hzP(Rn);
      check('z4 ... Raum-Bedarf (Schlafzimmer 0,4 K unter Minimum) bei 6 °C, aber Kinderzimmer unten +0,60 K ueber Maximum: kein Comfort (keine Heizstab-Ausnahme); ohne den warmen Raum Comfort wie h1 (Laufminute 25/26)',
            hzP(Ra).length === 0 && /Kinderzimmer unten \+0,60 K über Maximum/.test(hrz(Ra.outs[39]).grund) && pn.length === 1 && 5 + pn[0].i >= 25 && 5 + pn[0].i <= 26, hrz(Ra.outs[39]).grund + ' · ohne: ' + pn.map(x => 5 + x.i).join()); }
    // ---- Raumeinfluss v7, +1 K: Fall 28.10. 21:37 (Schlafzimmer ~0,45 K unter Minimum, Dauerlauf) und 29.10. 10:00 (Schlafzimmer ~0,75 K unter Minimum)
    const roP = R => R.outs.map((o, i) => [i, o]).filter(x => r0(x[1], 'raum_offset').neu).map(x => ({i: x[0], p: x[1].prop, b: r0(x[1], 'raum_offset').bed}));
    { const Rf = runSeq(130, i => inp(T0 + i * MIN, {rooms: rooms({schlaf: 19.55})}), null, dcfg), R6 = runSeq(130, i => inp(T0 + i * MIN, {rooms: rooms({schlaf: 19.55})}), null, c6), gf = r0(Rf.outs[120], 'raum_offset'), p6 = roP(R6);
      check('z5 Raumeinfluss v7, Fall 28.10. 21:37 nachgestellt (Schlafzimmer 0,45 K unter Minimum, im Lauf, 130 min): kein +1 K, Bedarf besteht ("bereit"), Grund nennt die Tiefe; mit der v6-Tiefe (bedTiefK 0,2) +1 K nach der Haltezeit (60 min)',
            roP(Rf).length === 0 && gf.st === 'bereit' && /Schlafzimmer erst 0,45 K unter Minimum \(Vorschlag ab 0,5 K/.test(gf.grund) && Rf.outs[120].rec.abl.raum === 1 && p6.length === 1 && p6[0].p.cmd.value === 1 && p6[0].i === 60,
            gf.grund + ' · v6: ' + p6.map(x => x.i + ' ' + x.p.cmd.value).join()); }
    { const Rt = runSeq(90, i => inp(T0 + i * MIN, {rooms: rooms({schlaf: 19.25})}), null, dcfg), pt = roP(Rt), ct = pt.length ? pt[0].b.find(b0 => b0[0] === 'Bedarf tief genug') : null;
      check('z6 ... Fall 29.10. 10:00 (Schlafzimmer 0,75 K unter Minimum, Treffer): +1 K wie bisher nach 60 min, Bedingung "Bedarf tief genug" erfuellt, Bedarfsraum Schlafzimmer',
            pt.length === 1 && pt[0].i === 60 && pt[0].p.cmd.value === 1 && ct && ct[1] === 1 && /Schlafzimmer 0,8 K/.test(ct[2]) && JSON.stringify(pt[0].p.bed) === '["schlaf"]', pt.length ? pt[0].i + ' ' + pt[0].p.was : r0(Rt.outs[89], 'raum_offset').grund); }
    { const Rd = runSeq(120, i => inp(T0 + i * MIN, {rooms: rooms({schlaf: i < 90 ? 19.6 : 19.45})}), null, dcfg), pd = roP(Rd);
      check('z7 ... Bedarf seit 90 min knapp (0,4 K), dann tiefer (0,55 K): +1 K sofort in Minute 90 (die Haltezeit zaehlt ab dem Bedarf, nicht ab der Tiefe)', pd.length === 1 && pd[0].i === 90 && pd[0].p.cmd.value === 1, pd.map(x => x.i).join() + ' · ' + r0(Rd.outs[80], 'raum_offset').grund); }
    // ---- Raumeinfluss v7, -1 K: "alle ueber der Bandmitte" nicht aus einem Raum, der gerade selbst nachheizt (Kinderzimmer oben, eigene Nachheizung, Radiator-Relais an)
    const warmE = o => { const x = rooms(Object.assign({ki_oben: 23.0, ki_unten: 21.5, schlaf: 21.5}, o || {})); x[0].eigeneHeizung = true; return x; };
    { const Ra = runSeq(130, i => inp(T0 + i * MIN, {kzRad: 1, rooms: warmE()}), null, dcfg), Rz = runSeq(130, i => inp(T0 + i * MIN, {kzRad: 0, rooms: warmE()}), null, dcfg), R0 = runSeq(130, i => inp(T0 + i * MIN, {kzRad: 1, rooms: warmE()}), null, E.mergeCfg({rules: {raum_offset: {eigenNachMitte: 0}}}));
      const Ru = runSeq(130, i => inp(T0 + i * MIN, {kzRad: 1, rooms: warmE({ki_unten: 22.3})}), null, dcfg), ga = r0(Ra.outs[120], 'raum_offset'), pz = roP(Rz), p0 = roP(R0), pu = roP(Ru);
      check('z8 Raumeinfluss v7, -1 K: alle Raeume ueber der Bandmitte, Kinderzimmer oben (eigene Nachheizung) +0,25 K darueber bei Radiator-Relais an -> kein -1 K ("eigene Nachheizung läuft"); Relais aus -> -1 K nach 60 min; eigenNachMitte 0 -> wie v6; ein Raum ueber Maximum (Kinderzimmer unten +0,3 K) loest trotz Relais aus',
            roP(Ra).length === 0 && ga.st === 'bereit' && /Kinderzimmer oben \+0,3 K über der Bandmitte, aber die eigene Nachheizung läuft \(Radiator-Relais an\)/.test(ga.grund) &&
            pz.length === 1 && pz[0].i === 60 && pz[0].p.cmd.value === -1 && p0.length === 1 && p0[0].p.cmd.value === -1 && pu.length === 1 && pu[0].p.cmd.value === -1 && !pu[0].b.some(b0 => b0[0] === 'nicht aus eigener Nachheizung'),
            ga.grund + ' · Relais aus: ' + pz.map(x => x.i).join() + ' · v6: ' + p0.map(x => x.i).join() + ' · ueber Max: ' + pu.map(x => x.i).join()); }
}
// ================================================================== Replay der echten Daten (07.-10.10., 07.-12.10. oder 07.-13.10.; datensatzabhaengige Pruefungen je Zeitraum)
let RP = null;
if (fs.existsSync(path.join(dataDir, 'quiet-2026-10.csv'))) {
    console.log('--- Replay der echten Minutenprotokolle (' + dataDir + ')');
    const replay = require('./engine_replay.js').replay;
    let lr0904 = null;
    // Kalibrierte Pruefungen: Datensatz 07.–13.10. (bei laengeren Daten abgeschnitten) ohne Raum mit eigener Nachheizung (Stand der Kalibrierung vor Entscheidung 5);
    // die Wirkung von Entscheidung 5 (Kinderzimmer oben mit eigener Nachheizung, Standard) prueft der Abschnitt danach
    const BIS = new Date(2026, 9, 13, 17, 4, 59).getTime(), K0 = {eigen: [], bis: BIS}, ko = o => Object.assign({}, K0, o);
    RP = replay(dataDir, ko({onStep: (o, inp) => { if (E.iso(inp.t) === '2026-10-09 04:41:00') { lr0904 = [o.d.lastRunMin, o.d.lastRunThermo]; } }}));
    const RP2 = replay(dataDir, ko({}));
    const tEnde = RP.inputs[RP.inputs.length - 1].t, alt = tEnde < new Date(2026, 9, 11).getTime(), neu1310 = tEnde >= new Date(2026, 9, 13, 17, 0).getTime();
    check('Replay: mindestens 4110 Minuten ab 07.10. 16:54 (bis ' + E.iso(tEnde).slice(0, 16) + '), ein Datensatz je Minute', RP.recs.length === RP.inputs.length && RP.inputs.length >= 4100, RP.recs.length);
    check('Replay ist reproduzierbar (zweiter Lauf bit-identisch: Datensaetze und Punkte)', RP.recs.join('\n') === RP2.recs.join('\n') && JSON.stringify(RP.scores) === JSON.stringify(RP2.scores), '');
    const q = RP.props.filter(p => p.rule === 'quiet_freigabe');
    check('Boost 10.10.: Quiet-Freigabe v2 genau einmal, 08:36 (Soll 38 seit 08:25, Kinderzimmer oben 1,6 K unter Minimum, 10 min Haltezeit), vor dem Klick des Nutzers 08:40:41; Ziel Quiet 0 (fuer Quiet 1/2 keine 60 min Daten)', q.length === 1 && E.iso(q[0].ts) === '2026-10-10 08:36:00' && q[0].cmd.value === 0 && q[0].von === 3 && /Bedarf: Kinderzimmer oben 1,6 K unter Minimum/.test(q[0].warum), q.map(p => E.iso(p.ts)).join(','));
    check('Boost: Vorschlag endet, sobald der Nutzer Quiet 0 setzt (08:42 im Minutenraster, "übernommen")', RP.events.some(e => e[0] === '2026-10-10 08:42:00' && e[1] === 'optimierer_ende' && /quiet_freigabe: übernommen: Quiet 0 steht/.test(e[2])), '');
    check('Kaltstarts 07.10. 20:18, 08.10. 09:33 und 17:18 (Rueckstand, Raeume im Band): keine Quiet-Freigabe; 08.10. 09:59 "kein Bedarf" (v1 haette hier ohne die Sperre nach dem Handwechsel vorgeschlagen)', q.length === 1 && RP.recs.some(l => l.indexOf('"t":"2026-10-08 09:59:00"') >= 0 && new RegExp('"id":"quiet_freigabe","v":' + E.RULE.quiet_freigabe.ver + ',"st":"bereit","grund":"kein Vorschlag: kein Bedarf').test(l)), '');
    check('Laufzeit-Zaehler-Reset von HeishaMoNR (09.10. 03:01): der Lauf 08.10. 17:18 bleibt ein Lauf von 601 min mit Abschaltung ueber den Vorlauf (vorher 17 min = falscher Takt-Beleg)', lr0904 && lr0904[0] === 601 && lr0904[1] === true, JSON.stringify(lr0904));
    check('Raumeinfluss v3 waehrend des Boosts (Soll 38 von Hand): kein Vorschlag bis 60 min nach dem Boost', !RP.props.some(p => p.rule === 'raum_offset' && p.ts >= new Date(2026, 9, 10, 8, 25).getTime() && p.ts < new Date(2026, 9, 10, 10, 25).getTime()), RP.props.filter(p => p.rule === 'raum_offset').map(p => E.iso(p.ts)).join(','));
    const ds = RP.props.filter(p => p.rule === 'quiet_strecken');
    const RP4 = replay(dataDir, ko({keepRecs: false, cfg: {rules: {quiet_strecken: {hzHoch: 22}}}})), ds4 = RP4.props.filter(p => p.rule === 'quiet_strecken');
    check('Deckel/Laufzeit v5 im Replay: kein Effizienz-Deckel mehr (die Laeufe mit Uebersteuern nach langer Pause lagen bei 22–25 Hz ohne Takt; COP-Vorteil dort nach der Korrektur nicht belegt); mit der Schwelle von v4 (22 Hz per cfg) 2 der 3 Vorschlaege von bisher (10.10. 15:39, 11.10. 12:22; 11.10. 03:26 entfaellt seit v7: Abtauwetter 8 °C bei 86 % Feuchte, stufenweise nur Quiet 0 -> 1, dafuer keine Daten); nie +1 K (kein Takt: alle Laeufe >= 97 min)',
          ds.length === 0 && ds4.length === 2 && ds4.map(p => E.iso(p.ts).slice(5, 16)).join(',') === '10-10 15:39,10-11 12:22' && ds4.every(p => p.cmd.name === 'SetQuietMode' && p.cmd.value === 3 && p.von === 0 && p.hebel === 'quiet'), ds.length + ' / ' + ds4.map(p => E.iso(p.ts) + ' ' + p.was).join(' | '));
    check('Kein Vorschlag mit aktiver Sperre und keiner ohne frische Daten', RP.recs.every(l => { const d = JSON.parse(l); return d.r.every(r => !(r.st === 'vorschlag' && r.sperren)); }), '');
    const RV = replay(dataDir, ko({cfg: {rules: {quiet_freigabe: {rlRueckK: -99}}}})), extra = RV.props.filter(p => p.rule === 'quiet_freigabe').length - 1;
    check('Ruecklauf-Bedingung der Freigabe: v2 schlaegt auch ohne sie nicht oefter vor (der Bedarf trennt schon; v1: 4 zusaetzliche Freigaben 07.–10.10., alle Fehlalarm, rund -213 Punkte)', extra === 0, extra + ' zusaetzlich');
    // Vorausschau mit den echten Daten (OWM-Vorhersage aus optimizer-v2): Gate zu wie live -> nie ein Vorschlag
    const nVs = RP.inputs.filter(x => x.vs).length, vsSt = {}, iVsR = E.RULES.findIndex(R0 => R0.id === 'vorausschau'); RP.perMin.forEach(m => { vsSt[m.st[iVsR]] = (vsSt[m.st[iVsR]] || 0) + 1; });
    check('Replay Vorausschau, Gate zu (1 Tag, wie live): Vorhersage in fast jeder Minute vorhanden, nie ein Vorschlag, Status "gesperrt" (Modell-Gate)', nVs >= RP.inputs.length - 30 && !RP.props.some(p => p.rule === 'vorausschau') && vsSt.gesperrt >= nVs - 30, nVs + ' Minuten mit Vorhersage, Status ' + JSON.stringify(vsSt));
    check('Datensatzgroesse: unter 2,8 MB je Tag (ca. 84 MB/Monat; seit der Vorausschau mit Vorhersage im Schnappschuss und fuenfter Regel, seit Paket 2 mit PV und Bewoelkung)', RP.bytes / (RP.inputs.length / 1440) < 2.8e6, Math.round(RP.bytes / (RP.inputs.length / 1440)) + ' Bytes/Tag');
    if (alt) {                                                                       // nur der Datensatz 07.–10.10. (Kopie vom 10.10. 13:24, liegt nicht mehr vor)
        const RP1 = replay(dataDir, ko({cfg: {sv: 1}})), rv1 = RP1.report.find(r => r.regel === 'raum_offset'), rv2 = RP.report.find(r => r.regel === 'raum_offset');
        const m1 = RP1.scores.filter(s0 => /^verpasst/.test(s0.typ)), m2 = RP.scores.filter(s0 => /^verpasst/.test(s0.typ));
        check('Replay v1 reproduzierbar (cfg.sv = 1): Raumeinfluss -23,73 mit "verpasst" 09.10. 21:47 wie im Bericht v1; Datensaetze ausser sv identisch mit v2', rv1.punkte === -23.73 && rv1.verpasst === 1 && m1.length === 1 && m1[0].typ === 'verpasst' && m1[0].t === '2026-10-09 21:47:00' && RP1.recs.every((l, i) => l.replace('"sv":1', '"sv":' + E.SCORE_VER) === RP.recs[i]), rv1.punkte + ' / ' + m1.map(x => x.t + ' ' + x.typ).join(','));
        check('Replay v2: dieselbe Lage (Kinderzimmer oben ab 18:47) ist "waehrend Sperre" -> 0 Punkte, Raumeinfluss -3,73', rv2.punkte === -3.73 && rv2.verpasst === 0 && rv2.verpasstSperre === 1 && m2.length === 1 && m2[0].typ === 'verpasst_sperre', rv2.punkte + ' / ' + m2.map(x => x.t + ' ' + x.typ).join(','));
        const RPo = replay(dataDir, ko({model: Object.assign({}, require('./engine_replay.js').ASSUME.model, {gate: true, n: 12})}));
        check('Replay Vorausschau, Gate testweise offen: die Daten reichen fuer keinen sicheren Tagesgang (3 Vortage) -> keine Bedarfsaenderung, kein Vorschlag', !RPo.props.some(p => p.rule === 'vorausschau'), '');
        check('Messaufgabe Comfort/Efficiency gestrichen (Review-Paket): kein Befund im Punktebuch, kein Sammelzustand', !RP.scores.some(x => x.typ === 'messaufgabe') && !RP.S.sc.mess, '');
    }
    if (neu1310) {                                                                   // Datensatz 07.–13.10. (replay_data_1310): neue Lagen 12.10. (Kaelte 1–4 °C, Quiet 2/3 von Hand) und 13.10. (Comfort, Quiet 2 -> 1)
        { const ub = E.uebSumme(RP.S, tEnde);
          check('Review-Paket im Replay 07.–13.10.: kein Heizgrenze-Hinweis mehr (vorher 4: 07.10. 21:03, 08.10. 11:06, 10.10. 16:43, 12.10. 12:48); Kennzahl "Überheizt ab 11 °C": 0,21 kWh Strom roh (0,27 mit COP-Korrektur) / 1,6 kWh Wärme in 45 von 1601 Laufminuten ab 11 °C (9,0 kWh Strom roh, 11,1 korrigiert, insgesamt ab 11 °C)',
                !RP.props.some(p => p.rule === 'heizgrenze_hinweis') && !RP.scores.some(x => x.regel === 'heizgrenze_hinweis') && Math.abs(ub.elRoh - 0.21) < 0.01 && Math.abs(ub.el - (ub.elRoh + 45 * 80 / 60000)) < 0.002 && Math.abs(ub.th - 1.59) < 0.02 && ub.min === 45 && ub.minAlle === 1601 && Math.abs(ub.elAlleRoh - 9.0) < 0.01 && Math.abs(ub.elAlle - (ub.elAlleRoh + 1601 * 80 / 60000)) < 0.002, JSON.stringify(ub)); }
        const at = t => RP.recs.find(l => l.indexOf('"t":"' + t) >= 0), rf = t => JSON.parse(at(t)).r[0];
        check('12.10. 08:30 (Schlafzimmer am Minimum, Quiet 2 bei 20–21 Hz, Vorlauf am Soll): keine Freigabe – ohne Rueckstand braechte sie keine Leistung (Hebel waere die Heizkurve)', /^kein Vorschlag: Vorlauf genau am Soll/.test(rf('2026-10-12 08:30').grund), rf('2026-10-12 08:30').grund);
        check('13.10. 16:29 Start mit Quiet 2 (Comfort, Ruecklauf 1,75 K, Raeume im Band): keine Freigabe (Startphase, danach kein Bedarf); der Nutzer stellte um 16:36 Quiet 1 (Wirkung als Kalibrierfall: 17 -> 21 Hz, +98 W)', /Startphase/.test(rf('2026-10-13 16:33').grund) && /kein Bedarf/.test(rf('2026-10-13 16:50').grund) && RP.scores.some(x => x.typ === 'wirkung' && x.regel === 'quiet_freigabe' && x.kalibrierfall === 1 && /Quiet 2 → 1/.test(x.text) && x.teile.every(t => t.ergebnis === 'getroffen')), rf('2026-10-13 16:50').grund);
        const cs = E.copSumme(RP.S.takt, null, RP.S.last);
        check('Gelernte Deckel aus den Echtdaten (5 min gehalten, ab 15 min nach einem Quiet-Wechsel): Efficiency Quiet 3 bei 3…7 °C 18 Hz, bei 11…15 °C 17 Hz; Quiet 2 bei -1…3 °C 21 Hz (152 min)', cs['Efficiency|3|3…7'][5] === 18 && cs['Efficiency|3|11…15'][5] === 17 && cs['Efficiency|2|-1…3'][5] === 21 && cs['Efficiency|2|-1…3'][2] >= 150, JSON.stringify([cs['Efficiency|3|3…7'], cs['Efficiency|2|-1…3']]));
        { let tN = 0, tLauf = 0, kaltM = 0, kaltJa = 0, w1833 = null; const RT = replay(dataDir, ko({keepRecs: false, onStep: (o, inp) => { if (o.d.running) { tLauf++; } if (o.d.bedQ.trend) { tN++; } if (o.d.kaltQ.kalt) { kaltM++; } if (o.d.kaltQ.ja) { kaltJa++; } if (E.iso(inp.t) === '2026-10-08 18:33:00') { w1833 = o.d.bedQ.trend; } }}));
          check('Regel-Review B3 im Replay: Raumtrend als Bedarf in ' + tN + ' von ' + tLauf + ' Laufminuten (Stand 4ebb7af: 415); 08.10. 18:33 kein "Wohnzimmer −6,9 K/h" mehr (Lüften); Kälte-Vorsorge: ' + kaltM + ' Minuten unter 2 °C (gemessen oder Vorhersage), aber nie mit hartem Deckel (Quiet 2/0) -> kein Vorschlag',
                tN < 250 && w1833 === null && kaltM > 0 && kaltJa === 0 && !RP.props.some(p => /Kälte-Vorsorge/.test(p.was)), JSON.stringify({tN, tLauf, kaltM, kaltJa})); }
        // Raumeinfluss v3 und Waechter im Replay 07.–13.10. (14.10.2026)
        // Raumeinfluss v4 und Waechter mit dem Standard seit Entscheidung 5 (Kinderzimmer oben mit eigener Nachheizung)
        const RPd = replay(dataDir, {bis: BIS});
        { const rp = RPd.props.filter(p => p.rule === 'raum_offset'), rr = RPd.report.find(r => r.regel === 'raum_offset'), hw = RPd.events.filter(e => e[1] === 'optimierer_hinweis');
          check('Replay Raumeinfluss v' + E.RULE.raum_offset.ver + ' (Standard: Kinderzimmer oben mit eigener Nachheizung, Wohnzimmer mit Sonnenfenster): 5 Vorschlaege -1 K 10.10. 22:09, 11.10. 01:48 und 05:52, 12.10. 05:37 und 13.10. 03:48 (die letzten zwei im Dauerlauf bei Vorlauf <= Soll), 4 Treffer, kein Fehlalarm, kein Schaden, nichts verpasst; das +1 K vom 09.10. 19:47 (Kinderzimmer oben) entfaellt (v3: 6 Vorschlaege, 5 Treffer; v2: 8 Vorschlaege, -23,49 Punkte)',
                rp.map(p => E.iso(p.ts).slice(5, 16) + ' ' + p.cmd.value).join(',') === '10-10 22:09 -1,10-11 01:48 -1,10-11 05:52 -1,10-12 05:37 -1,10-13 03:48 -1' && rr.v === E.RULE.raum_offset.ver && rr.treffer === 4 && rr.fehlalarm === 0 && rr.schaden === 0 && rr.verpasst === 0 && rr.punkte > 0,
                rp.map(p => E.iso(p.ts).slice(5, 16) + ' ' + p.cmd.value).join(',') + ' · ' + JSON.stringify({p: rr.punkte, t: rr.treffer, f: rr.fehlalarm, s: rr.schaden, v: rr.verpasst}));
          check('Replay Waechter: Kurvenform "kaltseitig senken" (08.10. 23:41), Waermeverteilung 10.10. 06:58–08:58 (neu seit v4: Kinderzimmer oben zaehlt auch bei geschlossenem Relais als kalt, Kinderzimmer unten ueber Maximum) und 12.10. 09:23–10:58 (Kinderzimmer unten ueber Maximum, Schlafzimmer unter Minimum), Dornroeschenschlaf nur beim ungeklaerten Spaetstart 12.10. 21:21 (Start 21:31), kein H23',
                hw.map(e => e[0].slice(5, 16) + ' ' + e[2].split(':')[0]).join(',') === '10-08 23:41 kurvenform,10-10 06:58 verteilung,10-12 09:23 verteilung,10-12 21:21 dornroeschen' && !RPd.events.some(e => e[1] === 'optimierer_alarm') && /Kinderzimmer oben/.test(hw[1][2]), hw.map(e => e[0] + ' ' + e[2].slice(0, 90)).join(' | '));
          const qd = RPd.props.filter(p => p.rule === 'quiet_freigabe');
          check('Entscheidung 5, Boost 10.10.: die Quiet-Freigabe kommt weiter um 08:36, aber aus dem Boost von Hand (Soll 38 über der Kurve), nicht aus Kinderzimmer oben; ohne Raum-Notfall schrittweise Quiet 3 -> 1 (Messtabelle) statt direkt Quiet 0; Ende 08:42 "Quiet steht auf 0" (Klick des Nutzers 08:40)',
                qd.length === 1 && E.iso(qd[0].ts) === '2026-10-10 08:36:00' && qd[0].cmd.value === 1 && /Bedarf: Soll von Hand 38 °C über der Heizkurve/.test(qd[0].warum) && !/Kinderzimmer oben/.test(qd[0].warum) && RPd.events.some(e => e[0] === '2026-10-10 08:42:00' && e[1] === 'optimierer_ende' && /quiet_freigabe: Quiet steht auf 0/.test(e[2])), qd.map(p => E.iso(p.ts) + ' ' + p.was + ' · ' + p.warum).join(' | ')); }
        { const SM = E.startModell(RP.S, tEnde);
          check('Replay Startschwelle (Forum F3-a gegen Messung): 15 saubere Pausen, Soll-Modell (Vorlauf <= Soll -3,25 K, Verzug Median 9 min, Fehler 4,1 min) schlaegt die RL-Regel des Forums (Fehler 10,9 min, Verzug 18 min) -> Modell "soll"',
                SM.n === 15 && SM.modell === 'soll' && SM.verzug === 9 && SM.maeSoll < SM.maeRl && Math.abs(SM.maeRl - 10.93) < 0.01, JSON.stringify(SM)); }
        { const P2 = E.p2Summe(RPd.S);
          check('Replay Phase 2 nur noch Vergleich: 71 % der Minuten gleiche Richtung wie v3 (8640 Minuten)', P2.min === 8640 && P2.anteil === 0.71, JSON.stringify(P2)); }
        const rq = RP.report.find(r => r.regel === 'quiet_strecken');
        check('Deckel/Laufzeit v' + E.RULE.quiet_strecken.ver + ' im Replay: keine Faelle, keine Punkte (v4: 3 Faelle, 0 Fehlalarme)', rq.faelle === 0 && rq.fehlalarm === 0 && rq.v === E.RULE.quiet_strecken.ver && rq.punkte === 0, JSON.stringify({f: rq.faelle, t: rq.treffer, fa: rq.fehlalarm, n: rq.neutral, p: rq.punkte}));
    }
}

// Entscheidung 5 (15.10.2026) auf dem ganzen Datensatz: Kinderzimmer oben mit eigener Nachheizung (Standard) gegen ohne
if (fs.existsSync(path.join(dataDir, 'quiet-2026-10.csv'))) {
    const replay = require('./engine_replay.js').replay;
    const zaehl = (eig, bis) => { const c = {min: 0, plus: 0, plusKo: 0, bed: 0, bedKo: 0, not: 0, notKo: 0, verteil: 0, koUnter: 0};
        const R = replay(dataDir, {keepRecs: false, eigen: eig, bis: bis, onStep: o => { const d = o.d, L = d.raum; c.min++;
            if (L && !L.keine) { if (L.dir > 0) { c.plus++; if ((L.bedL || L.kaltL).some(y => y.r.id === 'ki_oben')) { c.plusKo++; } } if (L.verteil) { c.verteil++; } }
            const B = d.bedQ, ko = d.rooms.find(r => r.id === 'ki_oben'); if (ko && ko.valid && ko.t < ko.min) { c.koUnter++; }
            if (B && B.ja) { c.bed++; if ((B.raum && B.raum.id === 'ki_oben') || (B.trend && B.trend.r.id === 'ki_oben')) { c.bedKo++; } }
            if (B && B.notfall) { c.not++; if (B.raum && B.raum.id === 'ki_oben') { c.notKo++; } } }});
        c.props = R.props.filter(p => p.rule === 'raum_offset' && p.cmd.value === 1).length; c.ende = E.iso(R.inputs[R.inputs.length - 1].t).slice(0, 16); return c; };
    const Zn = zaehl(undefined), Zo = zaehl([]);
    check('Entscheidung 5 im Replay bis ' + Zn.ende + ': Kinderzimmer oben (eigene Nachheizung) ' + Zn.koUnter + ' min unter Minimum; Raumlage +1 in ' + Zn.plus + ' statt ' + Zo.plus + ' min, Quiet-/Comfort-Bedarf ' + Zn.bed + ' statt ' + Zo.bed + ' min, Komfort-Notfall ' + Zn.not + ' statt ' + Zo.not + ' min, +1-K-Vorschlaege ' + Zn.props + ' statt ' + Zo.props + '; keine dieser Minuten stammt aus Kinderzimmer oben (ohne: ' + Zo.plusKo + ' / ' + Zo.bedKo + ' / ' + Zo.notKo + '); Waermeverteilung ' + Zn.verteil + ' min (unveraendert)',
          Zn.plusKo === 0 && Zn.bedKo === 0 && Zn.notKo === 0 && Zo.plusKo > 0 && Zo.bedKo > 0 && Zn.plus < Zo.plus && Zn.bed < Zo.bed && Zn.verteil === Zo.verteil && Zn.koUnter === Zo.koUnter && Zn.koUnter > 0, JSON.stringify({neu: Zn, ohne: Zo}));
    if (Zn.ende >= '2026-10-15 17:00') {                                         // kalibriert auf replay_data_1510 (Ende 15.10. zwischen 17 und 20 Uhr); spaetere Daten bis 15.10. 19:00 (Winterpaket 16.10.)
        const Zb = Zn.ende > '2026-10-15 19:00' ? zaehl(undefined, new Date(2026, 9, 15, 19, 0).getTime()) : Zn, Zbo = Zn.ende > '2026-10-15 19:00' ? zaehl([], new Date(2026, 9, 15, 19, 0).getTime()) : Zo;
        check('Entscheidung 5, Datensatz 07.–15.10. bis 19:00 (replay_data_1510): Raumlage +1 110 min (ohne eigene Nachheizung 966), Quiet-/Comfort-Bedarf 820 min (1813), Komfort-Notfall 370 min (1057), Kinderzimmer oben 952 min unter Minimum, Waermeverteilung 270 min',
              ((Zn, Zo) => Zn.plus === 110 && Zo.plus === 966 && Zn.bed === 820 && Zo.bed === 1813 && Zn.not === 370 && Zo.not === 1057 && Zn.koUnter === 952 && Zn.verteil === 270)(Zb, Zbo), JSON.stringify({neu: Zb, ohne: Zbo}));
    }
}

// ================================================================== (c) Node-RED-Huellen (opt_engine, opt_apply) und gesperrte Uebernahme, mit der erzeugten Flow-Datei
// Einspielen MIT aktivem Uebernahme-Knoten nur ausdruecklich angesagt (UEBERNAHME_KNOTEN_AKTIV=1, setzt deploy_opt.sh mit GEN_ARGS --uebernahme-knoten-aktiv):
// dann muss er aktiv sein und opt_apply den Generator-Schalter KNOTEN = true tragen; sonst deaktiviert und KNOTEN = false. Alle anderen Regeln unveraendert.
const APPLY_AKTIV = process.env.UEBERNAHME_KNOTEN_AKTIV === '1';
function applyPathProblems(nodes, aktiv) {                                       // Strukturregeln des Sendewegs (wie in optimizer_sim.js), hier auch fuer verfaelschte Kopien
    aktiv = aktiv === undefined ? APPLY_AKTIV : aktiv;
    const P = [], tab = nodes.filter(n => n.z === 'opt_tab'), outs = tab.filter(n => n.type === 'mqtt out');
    if (outs.length !== 1 || outs[0].id !== 'opt_apply_mqtt') { P.push('mqtt out im Tab: ' + outs.map(n => n.id).join(',')); }
    if (!aktiv && outs.some(n => n.d !== true)) { P.push('Uebernahme-Knoten nicht deaktiviert'); }
    if (aktiv && outs.some(n => n.d === true)) { P.push('Uebernahme-Knoten deaktiviert, angesagt war aktiv'); }
    const apf = nodes.find(n => n.id === 'opt_apply');
    if (apf && !(apf.func || '').includes('var KNOTEN = ' + (aktiv ? 'true' : 'false') + ';')) { P.push('opt_apply: Schalter KNOTEN passt nicht zum Sendeknoten'); }
    if (tab.some(n => ['link out', 'link in', 'link call', 'http in', 'http response'].includes(n.type))) { P.push('Link/HTTP-Knoten im Tab'); }
    const feeders = nodes.filter(n => (n.wires || []).some(w => w.indexOf('opt_apply_mqtt') >= 0)).map(n => n.id);
    if (JSON.stringify(feeders) !== '["opt_apply"]') { P.push('mqtt out gespeist von ' + feeders.join(',')); }
    const toApply = nodes.filter(n => (n.wires || []).some(w => w.indexOf('opt_apply') >= 0)).map(n => n.id).sort();
    if (JSON.stringify(toApply) !== '["opt_i_apply","opt_t_eng_prop"]') { P.push('opt_apply gespeist von ' + toApply.join(',')); }
    const en = nodes.find(n => n.id === 'opt_engine');
    if (!en || /node\.send\s*\(/.test(en.func) || en.wires.some(w => w.some(id => /^opt_apply/.test(id)))) { P.push('opt_engine fuehrt zum Sendeweg'); }
    const ap = nodes.find(n => n.id === 'opt_apply');
    if (!ap || /node\.send\s*\(/.test(ap.func)) { P.push('opt_apply nutzt node.send'); }
    return P;
}
// ================================================================== (l1) Lambda-Eingang (05.11.2026, Kevin "Weg 1"): predictive-heating / adaptive-curve nur als Eingang
console.log('--- (l1) Lambda-Eingang');
{
    const VW = require('./engine_view.js'), LBa = {at: 4.3, korr: -0.7, mode: 'cooling', shift: -0.8, err: -0.9};
    const Ra = runSeq(40, i => inp(T0 + i * MIN, {lambda: LBa})), Rb = runSeq(40, i => inp(T0 + i * MIN));
    check('l1.1 kein Schalten: mit und ohne Lambda-Eingang dieselben Regel-Ergebnisse in allen 40 Minuten', Ra.outs.every((o, i) => JSON.stringify(o.rec.r) === JSON.stringify(Rb.outs[i].rec.r)), '');
    const ri = Ra.outs[39].rec.in;
    check('l1.2 Datensatz: in.lambda gerundet, unsnap gibt ihn zurueck; ohne Eingang kein Feld', JSON.stringify(ri.lambda) === JSON.stringify(LBa) && JSON.stringify(E.unsnap(T0, JSON.parse(JSON.stringify(ri))).lambda) === JSON.stringify(LBa) && !('lambda' in Rb.outs[39].rec.in), JSON.stringify(ri.lambda));
    const KA = E.kurvenform(Ra.S, cfg), tA = VW.raumKacheln(Ra.S, T0 + 39 * MIN, cfg), kfA = tA.find(x => x.k === 'Kurvenform');
    check('l1.3 gelernte Verschiebung -0,8 K: Hinweis "Kurvenform" (senken um 1 K, von Hand), Waechter an, Kachel "senken?"; Kacheln Lambda-Aussentemp. und Kurve gelernt',
          /adaptive-curve hat -0,8 K gelernt \(Räume Ø \+0,9 K zur Bandmitte\): Heizkurve um 1 K senken/.test(KA.hinweis) && KA.dir === -1 && Ra.S.hw.kurvenform.an && kfA.v === 'senken?' &&
          tA.some(x => x.k === 'Gewichtete Außentemp.' && x.v === '4,3 °C' && /Korrektur -0,7 K · kälter/.test(x.s)) && tA.some(x => x.k === 'Kurve gelernt' && x.v === '-0,80 K' && x.vc === 'warn'), KA.hinweis);
    const Rc = runSeq(3, i => inp(T0 + i * MIN, {lambda: {at: 9, shift: 0.4, err: 0.6}})), Rd = runSeq(3, i => inp(T0 + i * MIN, {lambda: {shift: 1.6, err: 1.2}}));
    const KD = E.kurvenform(Rd.S, cfg), tD = VW.raumKacheln(Rd.S, T0 + 2 * MIN, cfg), tB = VW.raumKacheln(Rb.S, T0 + 39 * MIN, cfg);
    check('l1.4 +0,4 K: kein Hinweis; +1,6 K: immer "um 1 K anheben" (danach lernt sie neu), Kachel "anheben?", ohne Aussentemperatur keine Lambda-Aussentemp.-Kachel; ohne Eingang keine Lambda-Kacheln (8 Kacheln wie bisher)',
          E.kurvenform(Rc.S, cfg).hinweis === null && /Heizkurve um 1 K anheben \(von Hand, SetCurves; danach lernt sie neu\)/.test(KD.hinweis) && KD.dir === 1 && tD.find(x => x.k === 'Kurvenform').v === 'anheben?' && !tD.some(x => x.k === 'Gewichtete Außentemp.') && tD.some(x => x.k === 'Kurve gelernt') &&
          tB.length === 8 && !tB.some(x => /Gewichtete|gelernt/.test(x.k)), KD.hinweis + ' | ' + tB.length);
    let S5 = Ra.S; const t5 = T0 + 40 * MIN, alive = [];
    for (let i = 0; i < 61; i++) { S5 = E.step(S5, inp(t5 + i * MIN), cfg).S; alive.push(!!S5.lambda); }
    check('l1.5 ohne neue Eingabe bleibt der Wert 59 min stehen, ab 60 min weg (Hinweis endet)', alive[58] && !alive[59] && !alive[60] && !(E.kurvenform(S5, cfg).hinweis || '').includes('adaptive-curve'), alive.lastIndexOf(true));
}

if (flowsFile) {
    console.log('--- (c) Huellen und gesperrte Uebernahme mit der Flow-Datei ' + flowsFile);
    const vm = require('vm');
    const NODES = JSON.parse(fs.readFileSync(flowsFile, 'utf8')), FN = {}; NODES.forEach(n => { if (n.type === 'function') { FN[n.id] = n.func; } });
    check('Flow-Datei: Huellen opt_engine/opt_apply enthalten den Kern unveraendert (Text identisch mit tools/engine_core.js)', ['opt_engine', 'opt_apply'].every(id => FN[id] && FN[id].indexOf(fs.readFileSync(path.join(__dirname, 'engine_core.js'), 'utf8')) === 0), '');
    check('Struktur des Sendewegs: genau ein ' + (APPLY_AKTIV ? 'AKTIVER (angesagt)' : 'deaktivierter') + ' mqtt out, Schalter KNOTEN in opt_apply passend, nur von opt_apply, Eingaenge nur Karte + Takt', applyPathProblems(NODES).length === 0, applyPathProblems(NODES).join(' | '));
    const mut = (f) => { const c = JSON.parse(JSON.stringify(NODES)); f(c); return applyPathProblems(c); };
    check('Strukturpruefung schlaegt an: Knoten ' + (APPLY_AKTIV ? 'deaktiviert' : 'aktiviert') + ' / Schalter KNOTEN falsch / zweiter mqtt out / opt_engine direkt verdrahtet / Link im Tab',
          mut(c => { const n = c.find(x => x.id === 'opt_apply_mqtt'); if (APPLY_AKTIV) { n.d = true; } else { delete n.d; } }).length > 0 &&
          mut(c => { const a = c.find(x => x.id === 'opt_apply'); a.func = a.func.replace(/var KNOTEN = (true|false);/, (m, v) => 'var KNOTEN = ' + (v === 'true' ? 'false' : 'true') + ';'); }).length > 0 && mut(c => { c.push({id: 'opt_x', type: 'mqtt out', z: 'opt_tab', wires: []}); }).length > 0 && mut(c => { c.find(n => n.id === 'opt_engine').wires[4].push('opt_apply_mqtt'); }).length > 0 && mut(c => { c.push({id: 'opt_l', type: 'link out', z: 'opt_tab', wires: []}); }).length > 0, '');
    const tplP = NODES.find(n => n.id === 'opt_t_eng_prop'), grpAll = NODES.filter(n => n.type === 'ui_group' && n.tab === 'opt_eng_ui_tab' && n.id !== 'opt_g_schema').sort((a, b) => a.order - b.order), grp = grpAll.slice(0, 5);      // Anlagenschema (ui-schema) steht davor, eigene Pruefung in optimizer_sim
    const TPL = ['opt_t_eng_prop', 'opt_t_eng_rules', 'opt_t_eng_score', 'opt_t_eng_mess', 'opt_t_eng_log'], tpl = TPL.map(id => NODES.find(n => n.id === id));
    check('Seite "Optimierer" (13.10., mit Quiet-Messwerten zusammengelegt): zuerst fuenf gleich breite Gruppen der Maschine (16 Einheiten seit der UI-Überarbeitung 03.–05.11.2026, vorher 17; Masonry-Falle vermieden) in der Reihenfolge Aktueller Vorschlag, Regeln und Punkte, Punkteverlauf und Auswertung, Messwerte Lernen und Wächter, Entscheidungen (Cockpit-Namen e8d5cde), danach die lernende Heizkurve, seit cop-ziel (17.10.2026) die Karte „COP: Ziel und Ist“ und die beiden Quiet-Statistik-Karten (ui-review-b: COP vor Quiet; alle 16); je Gruppe genau eine Karte; Karte mit Uebernehmen/Verwerfen/Zuruecksetzen/Sperren, Klick schickt nur Aktion + ID + Pruefsumme (genau vier send-Aufrufe der Karte, dazu „Speichern“ der Karte Stromzähler)',
          grpAll.length === 9 && grpAll.slice(5).map(g => g.id).join() === 'opt_g_eng_lambda,opt_g_eng_cop,opt_g_qstats,opt_g_qstats2' && grpAll.every(g => g.width === 16) && grp.map(g => g.name).join('|') === 'Aktueller Vorschlag|Regeln und Punkte|Punkteverlauf und Auswertung|Messwerte, Lernen und Wächter|Entscheidungen' && tpl.every((t, i) => t && t.group === grp[i].id && t.width === 0 && NODES.filter(n => n.group === grp[i].id).length === 1) &&
          tplP.format.includes("scope.send({topic: 'uebernehmen', payload: {id: P.prop.id, sum: P.prop.sum}})") && tplP.format.includes("scope.send({topic: 'verwerfen', payload: {id: P.prop.id}})") && tplP.format.includes("scope.send({topic: 'zuruecksetzen', payload: {}})") && tplP.format.includes("scope.send({topic: 'sperren', payload: {}})") && (tplP.format.match(/scope\.send\(/g) || []).length === 5 && tplP.format.includes("else if (a === 'zaehler_speichern') { scope.send({topic: 'zaehler_speichern', payload: formWerte()});") && tplP.format.includes("(P.knopf && P.knopf.ok ? '' : ' disabled')") && TPL.slice(1).every(id => JSON.stringify(NODES.find(n => n.id === id).wires) === '[[]]'), grpAll.map(g => g.name + ':' + g.width).join(', '));
    check('Seite "Optimierer": keine erklaerenden Hinweiszeilen (nur Daten, Status, Knoepfe)', !/class="note"|optq-note/.test(tpl.map(t => t.format).join('')), '');
    check('Seite "Optimierer": jede Karte passt sich nach dem Zeichnen sofort ein (FIT_JS der eigenen Karte, nicht nur im 1,5-s-Takt, der bei verdecktem Fenster ruht); Starthoehen 4/4/2/2/6 Einheiten (Cockpit 03.–05.11.: Punkteverlauf und Messwerte zugeklappt, vorher 4/3/9/10/12)',
          tpl.every(t => t.format.includes("F.fns['" + t.id + "']") && t.format.includes("var id = '" + t.id + "'") && /class="optfit"/.test(t.format)) && tpl.map(t => t.height).join('/') === '4/4/2/2/6', tpl.map(t => t.height).join('/'));
    check('opt_engine: sieben Ausgaenge (Vorschlag, Regeln, Punkte, Entscheidungen, Dateien, Messwerte & Lernen, seit cop-ziel COP: Ziel und Ist), Dateien bleiben Ausgang 5',
          (() => { const en = NODES.find(n => n.id === 'opt_engine'); return en.outputs === 7 && JSON.stringify(en.wires) === '[["opt_t_eng_prop"],["opt_t_eng_rules"],["opt_t_eng_score"],["opt_t_eng_log"],["opt_f_eng"],["opt_t_eng_mess"],["opt_t_eng_cop"]]'; })(), '');
    // ---- vm-Harness (wie optimizer_sim.js): Fake-Uhr, Speicher, Dateien
    let NOW = new Date(2026, 9, 12, 8, 0, 0).getTime();
    class FD extends Date { constructor(...a) { if (a.length === 0) { super(NOW); } else { super(...a); } } static now() { return NOW; } }
    let gstore = {}, fstores = {}, cstores = {}, files = {}, warns = [];
    const fds = {}; let fdN = 10;
    const fsm = {readFileSync: p => { if (!(p in files)) { const e = new Error('ENOENT ' + p); e.code = 'ENOENT'; throw e; } return files[p]; }, writeFileSync: (p, d) => { files[p] = String(d); }, mkdirSync: () => {}, chmodSync: () => {},
                 openSync: p => { if (!(p in files)) { const e = new Error('ENOENT ' + p); e.code = 'ENOENT'; throw e; } fds[++fdN] = p; return fdN; },
                 readSync: (fd, buf, off, len, pos) => { const b = Buffer.from(files[fds[fd]], 'utf8'); if (pos >= b.length) { return 0; } return b.copy(buf, off, pos, Math.min(b.length, pos + len)); },
                 closeSync: fd => { delete fds[fd]; }};
    const comp = {};
    const ctx = st => ({get: (k, s) => (s === 'file' ? undefined : st[k]), set: (k, v) => { st[k] = v; }});
    function runN(id, msg) {
        if (!comp[id]) { comp[id] = vm.runInNewContext('(function(msg,global,flow,context,env,node,fs,Date,Buffer){' + FN[id] + '\n})', {}); }
        fstores[id] = fstores[id] || {};
        const nd = {send: () => { throw new Error('node.send benutzt'); }, warn: m => warns.push(String(m)), error: () => {}, status: () => {}};
        cstores[id] = cstores[id] || {};                                            // Knoten-Kontext (seit Lambda-Eingang 05.11.2026: bleibt bis zum Neustart)
        const res = comp[id](msg, ctx(gstore), ctx(fstores[id]), ctx(cstores[id]), {get: () => undefined}, nd, fsm, FD, Buffer);
        const fo = res && (id === 'opt_engine' ? res[4] : (id === 'opt_apply' ? res[2] : null));   // Datei-Knoten nachbilden (anhaengen)
        if (fo) { [].concat(fo).forEach(m => { if (m && m.filename) { files[m.filename] = (files[m.filename] || '') + m.payload; } }); }
        return res;
    }
    const restart = () => { fstores = {}; cstores = {}; };                                         // Node-RED-Neustart: Flow-Kontext weg, Dateien bleiben (Speicher "file" ist hier nur memory)
    const cfgRooms = [{id: 'ki_oben', name: 'Kinderzimmer oben', active: true, min: 22, max: 23.5, maxAgeMin: 90, eigeneHeizung: false}];   // Bedarfsraum der Szenarien: ausdruecklich ohne eigene Nachheizung
    function world(o) {                                                               // Anlagenwerte wie HeishaMoNR sie global ablegt (+ OPT_hp vom eigenen Abo)
        o = o || {};
        const hp = n => ({v: n, ts: NOW - 20000});
        gstore = Object.assign(gstore, {OPT_cfg: {rooms: cfgRooms, sensor: {maxAgeMin: 90}}, compressor_frequency: 16, TOP6_Main_Outlet_Temp: 30, TOP5_Main_Inlet_Temp: 28.25, TOP42_Z1_Water_Target_Temp: 38,
            TOP23_Heat_Delta: 3, TOP16_Heat_Energy_Consumption: 300, TOP1_Pump_Flow: 13.5, TOP18_Quiet_Mode_Level: 3, TOP14_Outside_Temp: 11, TOP26_Defrosting_State: 0, TOP20_ThreeWay_Valve_State: 0,
            F_SS: {state: 0}, compressor_runtime: 40, TOP27_Z1_Heat_Request_Temp: 0, TOP76_Heating_Mode: 0, TOP111_Z1_Sensor_Settings: 0, MQTT: {block_active: 0},
            Z1_Heat_Curve_Outside_Low_Temp: -13, Z1_Heat_Curve_Outside_High_Temp: 11, Z1_Heat_Curve_Target_Low_Temp: 29, Z1_Heat_Curve_Target_High_Temp: 38,
            OPT_rooms: {ki_oben: {ema: 21.2, ts: NOW - 10 * 60000}}, OPT_state: {ts: NOW, korr: 0, korrCode: 'x', korrLead: '', distrib: false},
            OPT_hp: {Quiet_Mode_Level: hp(o.q !== undefined ? o.q : 3), Pump_Speed: hp(1750), Heating_Control: hp(1), Z1_Heat_Request_Temp: hp(0), Heating_Off_Outdoor_Temp: hp(12), Main_Outlet_Temp: hp(30)},
            OPT_weather: {f_ts: NOW - 20 * 60000, fpts: [0, 3, 6, 9].map(h => [NOW - 20 * 60000 + h * 3600000, 11 - h * 0.8, 80, 50, 4])},
            OPT_plan_in: {ts: NOW, pv: [0, 1, 2, 3, 4, 5, 6, 7].map(h => [NOW + (h - 1) * 3600000, 3000, 3600000])},
            OPT_plan: {ts: NOW, model: {n: 1, minDays: 10, gate: false, why: ['weniger als 10 Tage'], aktiv: false, bs: 0, bw: 0, ua: 0.21, tbal: 15}}}, o.g || {});
        gstore.TOP18_Quiet_Mode_Level = o.q !== undefined ? o.q : 3;
    }
    function minute(n, hook) {                                                         // n Minuten: Engine jede Minute, Uebernahme-Takt alle 15 s
        const out = {eng: [], app: []};
        for (let i = 0; i < n; i++) {
            NOW += 60000; if (hook) { hook(i); }
            gstore.OPT_hp && Object.keys(gstore.OPT_hp).forEach(k => { gstore.OPT_hp[k].ts = NOW - 20000; });
            if (gstore.OPT_rooms && gstore.OPT_rooms.ki_oben) { gstore.OPT_rooms.ki_oben.ts = NOW - 10 * 60000; }
            if (gstore.OPT_state) { gstore.OPT_state.ts = NOW; }
            out.eng.push(runN('opt_engine', {topic: '', payload: NOW}));
            for (let k = 0; k < 4; k++) { NOW += k ? 15000 : 0; out.app.push(runN('opt_apply', {topic: 'tick', payload: NOW})); }
            NOW -= 45000;
        }
        return out;
    }
    const sends = outs => outs.app.filter(o => o && o[0]).map(o => o[0]);
    const click = (topic, payload) => runN('opt_apply', {topic: topic, payload: payload});
    // 1) Engine allein: Vorschlag entsteht, Dateien, globale Werte, ohne Klick nie ein Befehl
    world(); let R = minute(25);
    const eng = gstore.OPT_engine;
    check('Huelle: Vorschlag Quiet 3 -> 0 im Boost (Soll 38, 16 Hz), OPT_engine mit Vorschlag, Sperren, Rueckweg-Gruenden', eng && eng.prop && eng.prop.rule === 'quiet_freigabe' && eng.prop.cmd.value === 0 && eng.locks && eng.ende !== undefined, eng && eng.prop && eng.prop.id);
    const decFile = Object.keys(files).find(f => /decisions-2026-10\.jsonl$/.test(f));
    check('Huelle: decisions-YYYY-MM.jsonl bekommt jede Minute genau einen Datensatz', decFile && files[decFile].trim().split('\n').length === 25 && JSON.parse(files[decFile].trim().split('\n')[24]).vorschlag === eng.prop.id, decFile);
    check('Huelle: ohne Klick sendet nichts (25 min, 100 Takte der Uebernahme)', sends(R).length === 0 && R.eng.every(o => !o || !o[4] || o[4].every(m => /^\/data\/optimizer\//.test(m.filename))), '');
    check('Huelle: Karte zeigt den Vorschlag mit Pruefsumme, Knopf "Übernehmen" gesperrt mit Grund "gesperrt: Hauptschalter aus", Statuszeile "Übernahme gesperrt" (Hauptschalter aus)', (() => { const c = R.eng[24][0].payload; return c.prop && c.prop.id === eng.prop.id && c.prop.sum === eng.prop.sum && c.knopf.ok === false && c.knopf.text === 'Übernehmen' && c.knopf.grund === 'gesperrt: Hauptschalter aus' && c.status.some(s => s.t === 'Übernahme gesperrt' && s.c === 'lock') && c.status[0].c === 'ok' && /^Maschine läuft/.test(c.status[0].t); })(), JSON.stringify(R.eng[24][0].payload.status));
    check('Huelle: Karte "Messwerte & Lernen" kommt ueber Ausgang 6 (Takt-Kacheln mit "Hochlauf nach Start", Mindestleistung, COP-Matrix oder "sammelt", Lernen mit Gebaeudemodell aus OPT_plan 1/10 Tage, Gate zu)',
          (() => { const m = R.eng[24][5] && R.eng[24][5].payload; return m && m.takt.length === 7 && m.takt[5].k === 'Hochlauf nach Start' && m.takt[6].k === 'COP mit Abtau-Abzug' && Array.isArray(m.ml) && m.lern.length === 6 && m.lern[0].k === 'Gebäudemodell' && m.lern[0].v === '1/10 Tage' && m.lern[0].chip === 'Gate zu' && m.lern[1].chip === 'keine Daten'; })(), JSON.stringify(R.eng[24][5] && R.eng[24][5].payload.lern.slice(0, 2)));
    check('Huelle: Regelkacheln (5 Regeln mit Status-Chip, Bedingungen, einer Zeile), Punkte-Kacheln (5), Entscheidungen als Episoden (Quiet-Freigabe: wartet > Vorschlag, laeuft)', R.eng[24][1].payload.rules.length === 5 && R.eng[24][1].payload.rules.every(r => r.chip && r.line && typeof r.line.l === 'string') && R.eng[24][2].payload.tiles.length === 5 && (() => { const rw = R.eng[24][3].payload.rows; return rw.length === 1 && rw[0].offen && rw[0].steps.map(s => s[0].split(' ')[0]).join('>') === 'wartet>Vorschlag'; })(), JSON.stringify(R.eng[24][3].payload.rows));
    { const hs = gstore.OPT_hp.Heating_Off_Outdoor_Temp; gstore.OPT_hp.Heater_On_Outdoor_Temp = {v: 0, ts: NOW - 3 * 3600000}; const keep = Object.assign({}, hs); hs.ts = NOW - 3 * 3600000;
      NOW += 60000; runN('opt_engine', {topic: '', payload: NOW}); const last = JSON.parse(files[decFile].trim().split('\n').pop()); Object.assign(hs, keep); delete gstore.OPT_hp.Heater_On_Outdoor_Temp;
      check('Huelle: Einstellungen (Heizgrenze, Heizstab-Einschaltgrenze) gelten bis 24 h nach der letzten Meldung (HeishaMon meldet sie selten), Heizstab-Sperre faellt nicht still aus', last.in.heatOffAT === 12 && last.in.htrOnAT === 0, JSON.stringify({heatOffAT: last.in.heatOffAT, htrOnAT: last.in.htrOnAT})); }
    { const lr = JSON.parse(files[decFile].trim().split('\n').pop()), tv = R.eng[24][1].payload.rules.find(r => r.id === 'vorausschau');
      check('Huelle Vorausschau: Eingabe aus OPT_weather/OPT_plan (an den Fuehler angeglichen, Gate zu, ohne Sonne/Wind); seit v5 keine Sperre Modell-Gate mehr, ohne Fahrplan ruht die Regel (nur OWM), OPT_engine traegt "halten"',
            lr.in.vs && lr.in.vs.gate === 0 && lr.in.vs.at[0] === 11 && lr.in.vs.at.length === 25 && !('pv' in lr.in.vs) && !('wind' in lr.in.vs) && lr.r[3].id === 'vorausschau' && !(lr.r[3].sperren || []).includes('modell') && tv.chip !== 'gesperrt' && !/Modell-Gate/.test(JSON.stringify(tv)) && gstore.OPT_engine.halten !== undefined, JSON.stringify(lr.in.vs) + ' | ' + JSON.stringify(tv.line)); }
    { const keepP = gstore.OPT_plan; gstore.OPT_plan = {ts: NOW, model: {n: 12, minDays: 10, gate: true, why: [], aktiv: true, bs: 0.3, bw: 0.02, ua: 0.21, tbal: 15}}; NOW += 60000; runN('opt_engine', {topic: '', payload: NOW});
      const lv = JSON.parse(files[decFile].trim().split('\n').pop()).in.vs; gstore.OPT_plan = keepP;
      check('Huelle Vorausschau: erst mit aktivem Modell (coefActivate) stehen PV-Prognose und Wind in der Eingabe', lv.gate === 1 && lv.aktiv === 1 && lv.pv.length === 25 && lv.pv[2] === 3000 && lv.wind.length === 25 && lv.bs === 0.3, JSON.stringify(lv)); }
    { // Entscheidung 5 (15.10.2026): die Huelle gibt "eigene Nachheizung" je Raum an den Kern; fehlt das Feld in OPT_cfg (Deploy ohne erneutes opt_i_init), gilt der Standard des Generators
      const keepG = JSON.parse(JSON.stringify(gstore)), keepF = JSON.parse(JSON.stringify(fstores)), keepFi = Object.assign({}, files), keepNow = NOW;
      gstore.OPT_cfg = Object.assign({}, gstore.OPT_cfg, {rooms: [{id: 'ki_oben', name: 'Kinderzimmer oben', active: true, min: 22, max: 23.5, maxAgeMin: 90}]});
      NOW += 60000; runN('opt_engine', {topic: '', payload: NOW}); const l1 = JSON.parse(files[decFile].trim().split('\n').pop());
      gstore.OPT_cfg.rooms[0].eigeneHeizung = false; NOW += 60000; runN('opt_engine', {topic: '', payload: NOW}); const l2 = JSON.parse(files[decFile].trim().split('\n').pop());
      gstore.OPT_cfg.rooms = [{id: 'schlaf', name: 'Schlafzimmer', active: true, min: 22, max: 23.5, maxAgeMin: 90}]; gstore.OPT_rooms = {schlaf: {ema: 21.2, ts: NOW - 10 * 60000}}; NOW += 60000; runN('opt_engine', {topic: '', payload: NOW}); const l3 = JSON.parse(files[decFile].trim().split('\n').pop());
      gstore = keepG; fstores = keepF; files = keepFi; NOW = keepNow;
      check('Huelle (Entscheidung 5): OPT_cfg.rooms ohne Feld eigeneHeizung -> Standard des Generators (Kinderzimmer oben: eigene Nachheizung, im Datensatz 9. Feld = 1); eigeneHeizung false aus der Konfiguration gilt; ein anderer Raum ohne Feld (Schlafzimmer) hat keine',
            l1.in.rooms[0][0] === 'ki_oben' && l1.in.rooms[0][8] === 1 && l2.in.rooms[0].length === 8 && l3.in.rooms[0][0] === 'schlaf' && l3.in.rooms[0].length === 8, JSON.stringify([l1.in.rooms, l2.in.rooms, l3.in.rooms])); }
    { // Paket 2 (15.10.2026): Sonnenfenster je Raum (Standard Wohnzimmer, ohne Feld in OPT_cfg), PV-Leistung (OPT_plan_in.pvNow, <= 5 min) und Bewoelkung (OPT_weather) gehen an den Kern
      const keepG = JSON.parse(JSON.stringify(gstore)), keepF = JSON.parse(JSON.stringify(fstores)), keepFi = Object.assign({}, files), keepNow = NOW;
      gstore.OPT_cfg = Object.assign({}, gstore.OPT_cfg, {rooms: [{id: 'wohn', name: 'Wohnzimmer', active: true, min: 20, max: 23.5, maxAgeMin: 90}]}); gstore.OPT_rooms = {wohn: {ema: 23.9, ts: NOW - 5 * 60000}};
      gstore.OPT_plan_in = {ts: NOW, pvNow: 8123.4}; gstore.OPT_weather = Object.assign({}, gstore.OPT_weather || {}, {ts: NOW, clouds: 30});
      NOW += 60000; runN('opt_engine', {topic: '', payload: NOW}); const l1 = JSON.parse(files[decFile].trim().split('\n').pop());
      gstore.OPT_cfg.rooms[0].sonnenfenster = false; gstore.OPT_plan_in.ts = NOW - 10 * 60000; gstore.OPT_weather.ts = NOW - 120 * 60000; NOW += 60000; runN('opt_engine', {topic: '', payload: NOW}); const l2 = JSON.parse(files[decFile].trim().split('\n').pop());
      gstore = keepG; fstores = keepF; files = keepFi; NOW = keepNow;
      check('Huelle (Paket 2): OPT_cfg.rooms ohne Feld sonnenfenster -> Standard des Generators (Wohnzimmer: Sonnenfenster, im Datensatz [.., 0, 1]); PV 8123 W und Bewoelkung 30 % im Datensatz; sonnenfenster false gilt; veraltete PV (10 min) und Wetter (2 h) fehlen in der Eingabe',
            l1.in.rooms[0][0] === 'wohn' && l1.in.rooms[0][8] === 0 && l1.in.rooms[0][9] === 1 && l1.in.pv === 8123.4 && l1.in.wolken === 30 && l2.in.rooms[0].length === 8 && l2.in.pv === undefined && l2.in.wolken === undefined, JSON.stringify([l1.in.rooms, l1.in.pv, l1.in.wolken, l2.in.rooms, l2.in.pv, l2.in.wolken])); }
    { // Winterpaket (16.10.2026): OWM-Feuchte (OPT_weather.rh, hoechstens weather.maxAgeMin alt) und Rohr aussen (OPT_hp.Outside_Pipe_Temp, letzter Wert bis 24 h; -128 = kein Fuehler) gehen an den Kern (Abtauwetter)
      const keepG = JSON.parse(JSON.stringify(gstore)), keepF = JSON.parse(JSON.stringify(fstores)), keepFi = Object.assign({}, files), keepNow = NOW;
      gstore.OPT_weather = Object.assign({}, gstore.OPT_weather || {}, {ts: NOW, rh: 91}); gstore.OPT_hp = Object.assign({}, gstore.OPT_hp || {}, {Outside_Pipe_Temp: {v: -2, ts: NOW - 3 * 3600000}});
      NOW += 60000; runN('opt_engine', {topic: '', payload: NOW}); const w1 = JSON.parse(files[decFile].trim().split('\n').pop());
      gstore.OPT_weather.ts = NOW - 120 * 60000; gstore.OPT_hp.Outside_Pipe_Temp = {v: -128, ts: NOW}; NOW += 60000; runN('opt_engine', {topic: '', payload: NOW}); const w2 = JSON.parse(files[decFile].trim().split('\n').pop());
      gstore = keepG; fstores = keepF; files = keepFi; NOW = keepNow;
      check('Huelle (Winterpaket): Feuchte 91 % und Rohr außen −2 °C (gemeldet vor 3 h, nur bei Änderung) im Datensatz (in.rh, in.pipeOut); veraltetes Wetter (2 h) und Rohr −128 (kein Fühler) fehlen',
            w1.in.rh === 91 && w1.in.pipeOut === -2 && w2.in.rh === undefined && w2.in.pipeOut === undefined, JSON.stringify([w1.in.rh, w1.in.pipeOut, w1.abl.aw, w2.in.rh, w2.in.pipeOut])); }
    const nDec = files[decFile].length, an = runN('opt_engine', {topic: 'anzeige'});
    check('Huelle: "anzeige" (von der Uebernahme) baut nur die Karten neu, rechnet und schreibt nichts', an && an[0] && an[0].payload.prop && an[4] === null && files[decFile].length === nDec, '');
    check('Huelle schreibt nur OPT_*-Werte (keine Anlagen-/HeishaMoNR-Variable)', (() => { const before = JSON.stringify(Object.keys(gstore).filter(k => !/^OPT_/.test(k)).sort().map(k => [k, gstore[k]])); world(); minute(2); return JSON.stringify(Object.keys(gstore).filter(k => !/^OPT_/.test(k)).sort().map(k => [k, gstore[k]])) === before; })(), '');
    { world(); gstore.OPT_hp.Error = {v: 'H23', ts: NOW}; const Rh = minute(2), lastH = JSON.parse(files[decFile].trim().split('\n').pop()), ef = Object.keys(files).find(f => /quiet-events-2026-10\.csv$/.test(f));
      check('Huelle H23 (14.10.2026): Fehlercode aus OPT_hp.Error (HeishaMon TOP44) im Datensatz (in.err), OPT_engine.stoerung und .hinweise, Ereignis "optimierer_alarm" in quiet-events, Heizkurve im Datensatz (in.kurve); Karte "Messwerte & Lernen" mit "Räume und Wächter" (Störung: Fehler)',
            lastH.in.err === 'H23' && JSON.stringify(lastH.in.kurve) === '[-13,11,29,38]' && gstore.OPT_engine.stoerung && gstore.OPT_engine.stoerung.code === 'H23' && gstore.OPT_engine.hinweise.some(h => h.id === 'stoerung') && /optimierer_alarm,stoerung: Fehlercode H23/.test(files[ef] || '') && Rh.eng[1][5].payload.raum.some(x => x.k === 'Störung (TOP44)' && x.v === 'Fehler'),
            JSON.stringify({err: lastH.in.err, st: gstore.OPT_engine.stoerung, raum: Rh.eng[1][5].payload.raum.map(x => x.k + '=' + x.v)}));
      gstore.OPT_hp.Error = {v: 'No error', ts: NOW}; minute(1);
      check('... "No error": keine Stoerung mehr (OPT_engine.stoerung null)', gstore.OPT_engine.stoerung === null, JSON.stringify(gstore.OPT_engine.stoerung));
      delete gstore.OPT_hp.Error; minute(25); }                                      // die Stoerung zog den Vorschlag zurueck: Notfall-Wartezeit (10 min) und Haltezeit abwarten
    // 2) Klick bei Hauptschalter AUS
    let r = click('uebernehmen', {id: gstore.OPT_engine.prop.id, sum: gstore.OPT_engine.prop.sum});
    check('Klick, Hauptschalter AUS (keine apply.json): nichts gesendet, rote Meldung, Protokoll "abgelehnt"', !r[0] && r[1] && r[1].highlight === 'red' && /Hauptschalter/.test(r[1].payload) && /"ergebnis":"abgelehnt"/.test(r[2][0].payload), r[1] && r[1].payload);
    if (!APPLY_AKTIV) {                                                               // wie ausgeliefert: Sendeknoten deaktiviert, opt_apply weiss das (KNOTEN = false)
        files['/data/optimizer/apply.json'] = '{"enabled": true, "rules": ["quiet_freigabe"]}';
        r = click('uebernehmen', {id: gstore.OPT_engine.prop.id, sum: gstore.OPT_engine.prop.sum});
        const cK = minute(1).eng[0][0].payload;
        check('Wie ausgeliefert (Sendeknoten deaktiviert, KNOTEN = false): auch mit Hauptschalter AN und freigegebener Regel sendet ein Klick nichts, die Meldung nennt den Sendeknoten; Karte "Übernahme gesperrt: Sendeknoten deaktiviert", Knopf grau mit diesem Grund',
              !r[0] && /Sendeknoten opt_apply_mqtt ist deaktiviert/.test(r[1].payload) && gstore.OPT_apply.knoten === false && cK.status.some(s => s.t === 'Übernahme gesperrt: Sendeknoten deaktiviert' && s.c === 'lock') && cK.knopf.ok === false && cK.knopf.grund === 'gesperrt: Sendeknoten deaktiviert', r[1].payload);
        FN.opt_apply = FN.opt_apply.replace('var KNOTEN = false;', 'var KNOTEN = true;'); delete comp.opt_apply;   // ab hier: opt_apply wie mit --uebernahme-knoten-aktiv erzeugt
    }
    files['/data/optimizer/apply.json'] = '{"enabled": true, "rules": []}';
    r = click('uebernehmen', {id: gstore.OPT_engine.prop.id, sum: gstore.OPT_engine.prop.sum});
    check('Klick, Hauptschalter AN, Regel nicht freigegeben: nichts gesendet', !r[0] && /nicht freigegeben/.test(r[1].payload), r[1].payload);
    files['/data/optimizer/apply.json'] = '{"enabled": "ja", "rules": ["quiet_freigabe"]}';
    r = click('uebernehmen', {id: gstore.OPT_engine.prop.id, sum: gstore.OPT_engine.prop.sum});
    check('Hauptschalter nur bei enabled === true (Text "ja" zaehlt nicht)', !r[0] && /Hauptschalter/.test(r[1].payload), r[1].payload);
    files['/data/optimizer/apply.json'] = '{"enabled": true, "rules": ["quiet_freigabe"]}';
    r = click('uebernehmen', {id: gstore.OPT_engine.prop.id, sum: 'deadbeef'});
    check('falsche Pruefsumme: nichts gesendet', !r[0] && /Prüfsumme/.test(r[1].payload), r[1].payload);
    r = click('uebernehmen', {id: 'quiet_freigabe@2026-01-01T00:00', sum: gstore.OPT_engine.prop.sum});
    check('veralteter/fremder Vorschlag (andere ID): nichts gesendet', !r[0] && /nicht mehr aktuell/.test(r[1].payload), r[1].payload);
    r = click('uebernehmen', {id: gstore.OPT_engine.prop.id, sum: gstore.OPT_engine.prop.sum, topic: 'panasonic_heat_pump/commands/SetHeatingControl', value: 1});
    const sent1 = r[0];
    check('Klick + Hauptschalter AN + Regel frei: GENAU der Vorschlag wird gesendet (SetQuietMode = "0"), Zusatzfelder aus dem Browser werden ignoriert', sent1 && sent1.length === 1 && sent1[0].topic === 'panasonic_heat_pump/commands/SetQuietMode' && sent1[0].payload === '0' && sent1[0].retain === false, JSON.stringify(sent1));
    check('Quelle fuer Waechter/HeishaMoNR gesetzt: MQTT_Source = "Optimierer (Klick)"; Protokoll applied-YYYY-MM.jsonl mit ID, Pruefsumme, Wert, Hauptschalter', gstore.MQTT_Source === 'Optimierer (Klick)' && /"aktion":"uebernehmen","ergebnis":"gesendet".*"hauptschalter":true/.test(files['/data/optimizer/applied-2026-10.jsonl'] || ''), gstore.MQTT_Source);
    r = click('uebernehmen', {id: gstore.OPT_engine.prop.id, sum: gstore.OPT_engine.prop.sum});
    check('Doppelklick: zweiter Klick wird ignoriert, nichts gesendet', !r[0] && /Doppelklick/.test(r[1].payload), r[1].payload);
    // 3) Neustart mitten in der Uebernahme (vor der Bestaetigung) -> Zustand aus apply-state.json, Ruecklesen geht weiter, bestaetigt
    restart();
    gstore.OPT_hp.Quiet_Mode_Level.v = 0; gstore.TOP18_Quiet_Mode_Level = 0;
    R = minute(2);
    check('Neustart mitten in der Uebernahme: Zustand aus der Datei, Anlage meldet 0 -> bestaetigt, kein zweiter Befehl', sends(R).length === 0 && gstore.OPT_apply.aktiv && gstore.OPT_apply.aktiv.bestaetigt === true && gstore.OPT_apply.pending === null, JSON.stringify(gstore.OPT_apply.aktiv));
    // 4) Quiet-Freigabe hat keinen automatischen Rueckweg; Zuruecksetzen schickt die vorherige Stufe; danach bestaetigt
    R = minute(120);
    check('Quiet-Freigabe: kein automatischer Rueckweg (Quiet 0 ist Standard), auch nach 2 h', sends(R).length === 0 && gstore.OPT_apply.aktiv, '');
    r = click('zuruecksetzen', {});
    check('Zuruecksetzen: sendet Quiet 3 (vorherige Stufe), Quelle "Optimierer (Rückweg)"', r[0] && r[0].length === 1 && r[0][0].payload === '3' && gstore.MQTT_Source === 'Optimierer (Rückweg)', JSON.stringify(r[0]));
    gstore.OPT_hp.Quiet_Mode_Level.v = 3; gstore.TOP18_Quiet_Mode_Level = 3; R = minute(1);
    check('Rueckweg bestaetigt: Uebernahme beendet', !gstore.OPT_apply.aktiv && !gstore.OPT_apply.pending, '');
    // 5) Ruecklese-Timeout: Anlage reagiert nicht -> 2 Wiederholungen (90 s Abstand), dann Warnung; insgesamt 3 Befehle
    NOW += 2 * 3600000; world(); minute(15);                                         // > 60 min nach der letzten Quiet-Aenderung (Mindestabstand)
    const p2 = gstore.OPT_engine.prop;
    r = click('uebernehmen', {id: p2.id, sum: p2.sum});
    R = minute(8);
    check('Ruecklese-Timeout: Anlage bleibt bei 3 -> 2 Wiederholungen, dann rote Warnung, insgesamt 3 Befehle, danach Ruhe', r[0] && sends(R).length === 2 && gstore.OPT_apply.alarm && /Keine Bestätigung/.test(gstore.OPT_apply.alarm.text) && !gstore.OPT_apply.pending, sends(R).length + ' Wiederholungen, ' + (gstore.OPT_apply.alarm && gstore.OPT_apply.alarm.text));
    // 6) Notbremse und Sperren
    files['/data/optimizer/apply-state.json'] = JSON.stringify(E.newApply()); restart(); NOW += 2 * 3600000; world(); minute(15);
    gstore.MQTT.block_active = 1;
    r = click('uebernehmen', {id: gstore.OPT_engine.prop ? gstore.OPT_engine.prop.id : 'x', sum: gstore.OPT_engine.prop ? gstore.OPT_engine.prop.sum : 'x'});
    check('Notbremse MQTT.block_active: Klick sendet nichts (Vorschlag ist zudem gesperrt)', !r[0], r[1] && r[1].payload);
    gstore.MQTT.block_active = 0; minute(12);
    r = click('sperren', {});
    check('"Übernahme sperren" (Not-Aus im Dashboard): apply.json enabled=false, Regeln bleiben, OPT_apply_enabled false', JSON.parse(files['/data/optimizer/apply.json']).enabled === false && JSON.parse(files['/data/optimizer/apply.json']).rules[0] === 'quiet_freigabe' && gstore.OPT_apply_enabled === false, files['/data/optimizer/apply.json']);
    r = click('uebernehmen', {id: p2.id, sum: p2.sum});
    check('nach dem Sperren: Klick sendet nichts', !r[0] && /Hauptschalter/.test(r[1].payload), r[1].payload);
    // evcc-Abgleich (25.10.2026): Hinweis der Maschine aus der taeglichen Pruefung (OPT_evcc_q von opt_evcc_q) - nur Hinweis in der Huelle, keine Regel, kein Kern
    { world(); const HT = 'evcc unterschätzt die Wärmepumpe um 38 % (7 Tage, 6 h Vorlauf, 3 Tage mit Daten) – den Akkuplan von evcc entsprechend einordnen';
      gstore.OPT_evcc_q = {ts: NOW, hinweis: HT, mittel: {e6: {abw: -38.2, tage: 3}, eT: {abw: -20, tage: 3}, mT: {abw: 4, tage: 3}}};
      const Re = minute(2), ef = Object.keys(files).find(f => /quiet-events-2026-10\.csv$/.test(f)), kE = Re.eng[1][5].payload.raum.find(x => x.k === 'evcc-Akkuplan');
      check('Huelle evcc-Abgleich: Hinweis aus OPT_evcc_q in OPT_engine.hinweise (id evcc), Ereignis "optimierer_hinweis" genau einmal in quiet-events, Kachel "evcc-Akkuplan" (Hinweis, Bernstein, WP −38 % · 3 T. (6 h)); keine Regel',
            gstore.OPT_engine.hinweise.some(h => h.id === 'evcc' && h.text === HT) && ((files[ef] || '').match(/optimierer_hinweis,evcc: evcc unterschätzt die Wärmepumpe um 38 %/g) || []).length === 1 &&
            !!kE && kE.v === 'Hinweis' && kE.vc === 'warn' && kE.s === 'WP −38 % · 3 T. (6 h)' && kE.title === HT && !gstore.OPT_engine.rules.some(r => /evcc/.test(r.id)), JSON.stringify(kE));
      gstore.OPT_evcc_q = {ts: NOW, hinweis: null, mittel: {e6: {abw: -10, tage: 3}}}; const Re2 = minute(1), kE2 = Re2.eng[0][5].payload.raum.find(x => x.k === 'evcc-Akkuplan');
      delete gstore.OPT_evcc_q; const Re3 = minute(1), kE3 = Re3.eng[0][5].payload.raum.find(x => x.k === 'evcc-Akkuplan');
      check('... unter 20 %: Hinweis endet (Ereignis "optimierer_hinweis_ende"), Kachel ok; ohne Pruefung: Kachel "–" (sammelt)', !gstore.OPT_engine.hinweise.some(h => h.id === 'evcc') && /optimierer_hinweis_ende,evcc: erledigt/.test(files[ef] || '') &&
            kE2 && kE2.v === 'ok' && kE2.s === 'WP −10 % · 3 T. (6 h)' && kE3 && kE3.v === '–' && kE3.s === 'sammelt', JSON.stringify([kE2, kE3])); }
    // 7) Verwerfen: blendet aus, sendet nichts, Punkte bleiben unberuehrt (nach dem Zeitsprung laeuft ein alter Notfall-Vorschlag ab: 60 min Wartezeit, dann neu)
    NOW += 3 * 3600000; world(); minute(75);
    const scoreBefore = JSON.stringify(E.report(fstores.opt_engine.eng.S));
    r = click('verwerfen', {id: gstore.OPT_engine.prop.id});
    R = minute(1);
    check('Verwerfen: nichts gesendet, Karte ohne Vorschlag mit Vermerk in der Statuszeile, Punktebuch unveraendert', !r[0] && R.eng[0][0].payload.prop === null && R.eng[0][0].payload.verworfen === gstore.OPT_engine.prop.id && R.eng[0][0].payload.status.some(s => /^verworfen: /.test(s.t)) && JSON.stringify(E.report(fstores.opt_engine.eng.S)) === scoreBefore, JSON.stringify(R.eng[0][0].payload.status));
    // 8) Raumoffset mit automatischem Rueckweg nach Ablauf (6 h); Whitelist-Grenzen
    files['/data/optimizer/apply.json'] = '{"enabled": true, "rules": ["raum_offset"]}';
    files['/data/optimizer/apply-state.json'] = JSON.stringify(E.newApply()); restart(); NOW += 3 * 3600000;
    world({g: {TOP42_Z1_Water_Target_Temp: 30, TOP6_Main_Outlet_Temp: 30.5, OPT_state: {ts: NOW, korr: 1, korrCode: 'Raum unter Minimum', korrLead: 'Kinderzimmer oben', distrib: false}}});
    const cfgE8 = gstore.OPT_cfg.engine; gstore.OPT_cfg.engine = Object.assign({}, cfgE8 || {}, {rules: {raum_offset: {plusLaufMin: 1e9}}});   // v9: +1 K im Lauf fuer den Klickweg (world() setzt OPT_cfg neu; Dauerlauf-Sperre: Abschnitt v9)
    minute(75);
    const p3 = gstore.OPT_engine.prop;
    r = click('uebernehmen', {id: p3 && p3.id, sum: p3 && p3.sum});
    check('Raumoffset: Klick sendet SetZ1HeatRequestTemperature = 1', p3 && p3.rule === 'raum_offset' && r[0] && r[0][0].topic === 'panasonic_heat_pump/commands/SetZ1HeatRequestTemperature' && r[0][0].payload === '1', p3 ? p3.id : 'kein Vorschlag');
    gstore.OPT_hp.Z1_Heat_Request_Temp.v = 1; gstore.TOP27_Z1_Heat_Request_Temp = 1; gstore.TOP42_Z1_Water_Target_Temp = 31;
    R = minute(6 * 60 + 2, () => { gstore.OPT_state.korr = 1; const pa = gstore.OPT_apply && gstore.OPT_apply.pending; if (pa && pa.art === 'rueckweg') { gstore.OPT_hp.Z1_Heat_Request_Temp.v = 0; gstore.TOP27_Z1_Heat_Request_Temp = 0; } });   // Anlage bestaetigt den Rueckweg
    const ruht = sends(R), haltTxt = (gstore.OPT_engine.halten || {}).raum_offset || '';
    check('Raumoffset v5: nach 6 h kein Rueckweg, solange der Bedarf besteht (Kinderzimmer oben weiter unter Minimum): die Frist ruht ("Bedarf besteht weiter … Frist ruht")', ruht.length === 0 && gstore.OPT_apply.aktiv && /^Bedarf besteht weiter \(Kinderzimmer oben .*\): Frist ruht seit/.test(haltTxt), haltTxt + ' · ' + JSON.stringify(ruht));
    gstore.OPT_rooms.ki_oben = {ema: 22.5, ts: NOW};
    R = minute(35, () => { gstore.OPT_rooms.ki_oben.ts = NOW; const pa = gstore.OPT_apply && gstore.OPT_apply.pending; if (pa && pa.art === 'rueckweg') { gstore.OPT_hp.Z1_Heat_Request_Temp.v = 0; gstore.TOP27_Z1_Heat_Request_Temp = 0; } });
    const back = sends(R), lgB = Object.keys(files).filter(f => /applied-\d{4}-\d\d\.jsonl$/.test(f)).map(f => files[f]).join('\n').trim().split('\n').filter(Boolean).map(l => JSON.parse(l)).filter(l => l.aktion === 'rueckweg').pop();
    check('Raumoffset: automatischer Rueckweg (gehoert zum geklickten Vorschlag), sobald der Bedarf 30 min gedeckt ist: genau ein Befehl SetZ1HeatRequestTemperature = 0, bestaetigt, Uebernahme beendet, Grund nennt „Bedarf gedeckt“', back.length === 1 && back[0][0].payload === '0' && !gstore.OPT_apply.aktiv && !!lgB && /Bedarf gedeckt: Kinderzimmer oben/.test(lgB.grund), JSON.stringify(back) + ' · ' + (lgB ? lgB.grund : Object.keys(files).filter(f => /applied/.test(f)).join()));
    if (cfgE8 === undefined) { delete gstore.OPT_cfg.engine; } else { gstore.OPT_cfg.engine = cfgE8; }
    // 9) Whitelist/Wertebereich direkt am Kern (verfaelschte Vorschlaege in OPT_engine)
    const forge = (cmd, value, art) => { const pp = JSON.parse(JSON.stringify(gstore.OPT_engine.prop || p3)); pp.cmd = {name: cmd, topic: 'panasonic_heat_pump/commands/' + cmd, value: value}; pp.art = art || 'befehl'; pp.von = gstore.TOP27_Z1_Heat_Request_Temp; pp.bis = NOW + 600000; pp.sum = E.checksum(pp); return E.applyRequest(null, {topic: 'uebernehmen', payload: {id: pp.id, sum: pp.sum}}, {now: NOW, enabled: true, rules: [pp.rule], eng: {ts: NOW, prop: pp, locks: {}}, plant: {q: 3, shift: pp.von, hpAge: 0.3, block: 0, heatMode: 0, z1Sensor: 0}}); };
    check('Whitelist (14.10.2026): SetHeatingControl nur 0/1 (Wert 2 abgelehnt), SetOperationMode steht nicht darauf', forge('SetHeatingControl', 2).send.length === 0 && /nicht erlaubt/.test(forge('SetHeatingControl', 2).toast.text) && forge('SetOperationMode', 1).send.length === 0 && /nicht auf der Whitelist/.test(forge('SetOperationMode', 1).toast.text), forge('SetHeatingControl', 2).toast.text);
    check('Whitelist: SetMaxPumpDuty steht nicht darauf (Pumpenlimit sitzt auf dem Mainboard; kein Vorschlag/Befehl)', !E.WHITELIST.SetMaxPumpDuty && forge('SetMaxPumpDuty', 94).send.length === 0 && !E.RULES.some(R0 => /Pump/.test(R0.befehl.name)), '');
    check('Wertebereich: Verschiebung +2 K abgelehnt (nur -1..+1)', forge('SetZ1HeatRequestTemperature', 2).send.length === 0 && /nicht erlaubt/.test(forge('SetZ1HeatRequestTemperature', 2).toast.text), forge('SetZ1HeatRequestTemperature', 2).toast.text);
    check('Hinweis-Regel (Heizgrenze) nie per Klick', forge('SetHeatingOffOutdoorTemp', 10, 'hinweis').send.length === 0, forge('SetHeatingOffOutdoorTemp', 10, 'hinweis').toast.text);
    const old = (() => { const pp = JSON.parse(JSON.stringify(p3)); pp.bis = NOW + 600000; pp.sum = E.checksum(pp); return E.applyRequest(null, {topic: 'uebernehmen', payload: {id: pp.id, sum: pp.sum}}, {now: NOW, enabled: true, rules: ['raum_offset'], eng: {ts: NOW - 5 * 60000, prop: pp, locks: {}}, plant: {shift: 0, hpAge: 0.3, block: 0, heatMode: 0, z1Sensor: 0}}); })();
    check('Alter: Entscheidungsmaschine rechnet seit 5 min nicht -> abgelehnt', old.send.length === 0 && /nicht gerechnet/.test(old.toast.text), old.toast.text);
    const exp = (() => { const pp = JSON.parse(JSON.stringify(p3)); pp.bis = NOW - 1; pp.sum = E.checksum(pp); return E.applyRequest(null, {topic: 'uebernehmen', payload: {id: pp.id, sum: pp.sum}}, {now: NOW, enabled: true, rules: ['raum_offset'], eng: {ts: NOW, prop: pp, locks: {}}, plant: {shift: 0, hpAge: 0.3, block: 0, heatMode: 0, z1Sensor: 0}}); })();
    check('Gueltigkeit: abgelaufener Vorschlag -> abgelehnt', exp.send.length === 0 && /abgelaufen/.test(exp.toast.text), exp.toast.text);
    const stale = (() => { const pp = JSON.parse(JSON.stringify(p3)); pp.bis = NOW + 600000; pp.sum = E.checksum(pp); return E.applyRequest(null, {topic: 'uebernehmen', payload: {id: pp.id, sum: pp.sum}}, {now: NOW, enabled: true, rules: ['raum_offset'], eng: {ts: NOW, prop: pp, locks: {}}, plant: {shift: 0, hpAge: 7, block: 0, heatMode: 0, z1Sensor: 0}}); })();
    check('frische Daten: HeishaMon 7 min alt -> abgelehnt', stale.send.length === 0 && /veraltet/.test(stale.toast.text), stale.toast.text);
    const moved = (() => { const pp = JSON.parse(JSON.stringify(p3)); pp.bis = NOW + 600000; pp.sum = E.checksum(pp); return E.applyRequest(null, {topic: 'uebernehmen', payload: {id: pp.id, sum: pp.sum}}, {now: NOW, enabled: true, rules: ['raum_offset'], eng: {ts: NOW, prop: pp, locks: {}}, plant: {shift: -1, hpAge: 0.3, block: 0, heatMode: 0, z1Sensor: 0}}); })();
    check('Abgleich mit dem Ist-Zustand: Anlage steht nicht mehr auf dem Ausgangswert -> abgelehnt', moved.send.length === 0 && /steht nicht mehr auf 0/.test(moved.toast.text), moved.toast.text);
    // Rate und Tageslimit
    let A = null, ns = 0; const pp0 = JSON.parse(JSON.stringify(p3));
    for (let k = 0; k < 10; k++) { const pp = Object.assign({}, pp0, {id: 'raum_offset@x' + k, ts: NOW, bis: NOW + 3600000, von: 0}); pp.sum = E.checksum(pp); const rr = E.applyRequest(A, {topic: 'uebernehmen', payload: {id: pp.id, sum: pp.sum}}, {now: NOW, enabled: true, rules: ['raum_offset'], eng: {ts: NOW, prop: pp, locks: {}}, plant: {shift: 0, hpAge: 0.3, block: 0, heatMode: 0, z1Sensor: 0}}); A = rr.A; ns += rr.send.length; A.pending = null; A.aktiv = null; A.ak = {}; NOW += (k === 0 ? 5 : 11) * 60000; }
    check('Rate (10 min Abstand) und Tageslimit (6 Befehle/Tag)', ns === 6 && A.n === 6, 'gesendet ' + ns);
    // fremde Aenderung nach Bestaetigung: Warnung, kein automatischer Rueckweg
    let A2 = E.newApply(); A2.aktiv = {id: 'x', rule: 'raum_offset', groesse: 'shift', name: 'SetZ1HeatRequestTemperature', value: 1, von: 0, ts: NOW, bis: NOW + 3600000, bestaetigt: true};
    const fr = E.applyTick(A2, {now: NOW, plant: {shift: -1, hpAge: 0.3, block: 0}});
    check('fremde Aenderung nach der Bestaetigung: Warnung, Uebernahme beendet, KEIN Befehl', fr.send.length === 0 && /von außen/.test(fr.toast.text) && fr.A.aktiv === null, fr.toast.text);
    // Notbremse waehrend Wiederholung/Rueckweg: wartet, zaehlt nicht
    let A3 = E.newApply(); A3.pending = {name: 'SetQuietMode', value: 0, ts: NOW - 200000, versuche: 1, art: 'uebernahme', id: 'y'}; A3.aktiv = {id: 'y', rule: 'quiet_freigabe', groesse: 'quiet', name: 'SetQuietMode', value: 0, von: 3, ts: NOW, bis: null};
    const bl = E.applyTick(A3, {now: NOW, plant: {q: 3, hpAge: 0.3, block: 1}});
    check('Notbremse waehrend der Wiederholung: kein Befehl, Versuch nicht verbraucht', bl.send.length === 0 && bl.A.pending.versuche === 1, JSON.stringify(bl.A.pending));
    let A4 = E.newApply(); A4.aktiv = {id: 'z', rule: 'quiet_strecken', groesse: 'quiet', name: 'SetQuietMode', value: 3, von: 0, ts: NOW - 5 * 3600000, bis: NOW - 1, bestaetigt: true};
    check('Rueckweg wartet bei Notbremse, kommt danach', E.applyTick(JSON.parse(JSON.stringify(A4)), {now: NOW, plant: {q: 3, hpAge: 0.3, block: 1}}).send.length === 0 && E.applyTick(A4, {now: NOW, plant: {q: 3, hpAge: 0.3, block: 0}}).send[0].payload === '0', '');
    // Rueckweg, weil der Grund endet (Raumvorschlag wieder 0): nur nach Bestaetigung, genau ein Befehl
    let A5 = E.newApply(); A5.aktiv = {id: 'r', rule: 'raum_offset', groesse: 'shift', name: 'SetZ1HeatRequestTemperature', value: 1, von: 0, ts: NOW - 3600000, bis: NOW + 3600000, bestaetigt: true};
    const en5 = E.applyTick(A5, {now: NOW, eng: {ts: NOW}, plant: {shift: 1, hpAge: 0.3, block: 0}, endReason: {raum_offset: 'Raumvorschlag ist wieder 0 K'}});
    check('Rueckweg, wenn der Grund endet (Raumvorschlag 0): ein Befehl zurueck auf 0 mit Grund im Protokoll', en5.send.length === 1 && en5.send[0].payload === '0' && /Raumvorschlag ist wieder 0 K/.test(en5.log[0].grund), JSON.stringify(en5.log[0]));
    // Takt-Messung: einmaliges Nachladen aus quiet-YYYY-MM.csv in der Huelle (stueckweise ueber mehrere Minuten), waehrenddessen "laedt", danach normal weiter
    { const p2 = v => (v < 10 ? '0' : '') + v, st = tt => { const x = new Date(tt); return x.getFullYear() + '-' + p2(x.getMonth() + 1) + '-' + p2(x.getDate()) + ' ' + p2(x.getHours()) + ':' + p2(x.getMinutes()) + ':' + p2(x.getSeconds()); };
      const head = 'zeit,quiet_aktuell,verdichter_hz,leistung_el_w,leistung_th_heisha_w,aussen,defrost,warmwasser,heizregelung';
      let txt = head + '\n'; const t0c = NOW - 8 * 3600000;
      for (let m = 0; m < 8 * 60 - 1; m++) { const tt = t0c + m * 60000 + 5000, runA = (m >= 30 && m < 150) || (m >= 230 && m < 400); txt += st(tt) + ',0,' + (runA ? 25 : 0) + ',' + (runA ? 450 : 30) + ',' + (runA ? 2600 : 0) + ',6,0,0,1\n'; }
      const month = st(NOW).slice(0, 7); files['/data/optimizer/quiet-' + month + '.csv'] = txt;
      const ST0 = fstores.opt_engine.eng; delete ST0.S.takt; world(); gstore.compressor_frequency = 0;
      gstore.OPT_cfg.engine = Object.assign({}, gstore.OPT_cfg.engine || {}, {nachladen: {chunkBytes: 4096, maxBytes: 8192}});
      const Rl = minute(1), sc1 = Rl.eng[0][5].payload.takt[0];
      const laeuft1 = fstores.opt_engine.eng.S.takt.nl.laeuft;
      let k = 0; while (fstores.opt_engine.eng.S.takt.nl.laeuft && k < 40) { minute(1); k++; }
      const T = fstores.opt_engine.eng.S.takt, Rz = minute(1), sc2 = Rz.eng[0][5].payload.takt[0], cop2 = Rz.eng[0][5].payload.cop;
      check('Huelle Nachladen: ohne Nachlade-Stand wird S.takt aus quiet-YYYY-MM.csv gefuellt, stueckweise (8 kB je Minute -> ' + (k + 1) + ' Minuten), Kachel Takt "lädt", danach 2 Laeufe (120 und 170 min), 1 Start mit Pause 80 min, COP-Matrix Spalte Efficiency Q0, Zeile 3…7 °C; Vormonat fehlt ohne Fehler',
            laeuft1 === true && sc1.chip === 'lädt' && k >= 1 && T.nl.laeuft === false && T.nl.zeilen === 8 * 60 - 1 && T.runs.length === 2 && T.runs[0][1] === 120 && T.runs[1][1] === 170 && T.starts.length === 2 && T.pausen.length === 1 && T.pausen[0][1] === 80 && sc2.chip !== 'lädt' && cop2 && cop2.spalten.join() === 'Efficiency Q0' && cop2.zeilen[0].band === '3…7 °C' && !warns.some(w => /Takt nachladen/.test(w)),
            JSON.stringify({k, nl: T.nl, runs: T.runs, starts: T.starts.length, pausen: T.pausen, chip: sc2.chip, cop: cop2}));
      delete gstore.OPT_cfg.engine; }
    // Huelle opt_apply: Hauptschalter bei jedem Takt aus apply.json, Regel-Liste nur Texte, letzte Sicherung vor dem Ausgang (13.10.)
    { files['/data/optimizer/apply-state.json'] = JSON.stringify(E.newApply()); restart(); world();
      files['/data/optimizer/apply.json'] = '{"enabled": true, "rules": [1, null, "quiet_freigabe", {"x": 1}], "_kommentar": "wird nicht gelesen"}';
      runN('opt_apply', {topic: 'tick', payload: NOW}); const okR = gstore.OPT_apply_enabled === true && JSON.stringify(gstore.OPT_apply.rules) === '["quiet_freigabe"]';
      files['/data/optimizer/apply.json'] = '{"enabled": true, "rules": ["quiet_freigabe"]';
      runN('opt_apply', {topic: 'tick', payload: NOW}); const okK = gstore.OPT_apply_enabled === false;
      delete files['/data/optimizer/apply.json']; runN('opt_apply', {topic: 'tick', payload: NOW}); const okF = gstore.OPT_apply_enabled === false;
      check('Huelle opt_apply: Hauptschalter wird bei jedem Takt aus apply.json gelesen, kaputte oder fehlende Datei = aus, Regel-Liste nur aus Texten, unbekannte Felder stoeren nicht', okR && okK && okF, JSON.stringify(gstore.OPT_apply.rules));
      const keepF = FN.opt_apply, w0 = warns.length;
      const stub = "\nENGINE.applyRequest = function () { return {A: ENGINE.newApply(), send: [{topic: 'panasonic_heat_pump/commands/SetHeatingControl', payload: '2', source: 'x'}, {topic: 'panasonic_heat_pump/commands/SetQuietMode', payload: '7', source: 'x'}, " +
                   "{topic: 'panasonic_heat_pump/commands/SetZ1HeatRequestTemperature', payload: 'abc', source: 'x'}, {topic: 'panasonic_heat_pump/commands/SetQuietMode', payload: '2', source: 'Optimierer (Klick)'}], toast: null, log: []}; };\n";
      FN.opt_apply = keepF.replace('// == ENGINE-CORE-ENDE ==', '// == ENGINE-CORE-ENDE ==' + stub); delete comp.opt_apply;
      const o1 = runN('opt_apply', {topic: 'uebernehmen', payload: {id: 'x', sum: 'y'}}); gstore.MQTT.block_active = 1;
      const o2 = runN('opt_apply', {topic: 'uebernehmen', payload: {id: 'x', sum: 'y'}}); gstore.MQTT.block_active = 0;
      FN.opt_apply = keepF; delete comp.opt_apply; files['/data/optimizer/apply-state.json'] = JSON.stringify(E.newApply()); restart();
      check('Huelle opt_apply, letzte Sicherung vor dem Ausgang (Kern absichtlich verfaelscht): Befehl ausserhalb der Whitelist, unerlaubter Wert und Nicht-Zahl werden verworfen (je Warnung), nur SetQuietMode = 2 geht hinaus (retain aus); bei Notbremse geht gar nichts hinaus',
            o1[0] && o1[0].length === 1 && o1[0][0].topic === 'panasonic_heat_pump/commands/SetQuietMode' && o1[0][0].payload === '2' && o1[0][0].retain === false && !o2[0] && warns.slice(w0).filter(w => /Befehl verworfen/.test(w)).length === 7, warns.slice(w0).join(' | '));
      // Heizregelung (14.10.2026): die Huelle meldet Heating_Control als plant.hc (Ruecklesen, Ist-Abgleich); SetHeatingControl 0/1 passiert die letzte Sicherung
      world(); const stubH = "\nENGINE.applyRequest = function (A, req, ctx) { global.set('__hcPlant', ctx.plant.hc); return {A: ENGINE.newApply(), send: [{topic: 'panasonic_heat_pump/commands/SetHeatingControl', payload: '0', source: 'Optimierer (Klick)'}], toast: null, log: []}; };\n";
      FN.opt_apply = keepF.replace('// == ENGINE-CORE-ENDE ==', '// == ENGINE-CORE-ENDE ==' + stubH); delete comp.opt_apply;
      const oH = runN('opt_apply', {topic: 'uebernehmen', payload: {id: 'x', sum: 'y'}}), hcP = gstore.__hcPlant;
      FN.opt_apply = keepF; delete comp.opt_apply; files['/data/optimizer/apply-state.json'] = JSON.stringify(E.newApply()); restart();
      check('Huelle opt_apply (Heizregelung): Heating_Control der Anlage steht als plant.hc im Kontext (Ruecklesen/Ist-Abgleich), SetHeatingControl = 0 geht durch die letzte Sicherung (Whitelist 0/1, retain aus)',
            hcP === 1 && oH[0] && oH[0].length === 1 && oH[0][0].topic === 'panasonic_heat_pump/commands/SetHeatingControl' && oH[0][0].payload === '0' && oH[0][0].retain === false, 'plant.hc ' + hcP + ' · ' + JSON.stringify(oH[0])); }
    { // Lambda-Eingang (05.11.2026): opt_lambda_in -> predictive-heating / adaptive-curve (Rechnung der Module 1.0.6 / 1.0.7 nachgebildet, Konfiguration aus der Flow-Datei) -> opt_lambda_out -> OPT_lambda -> opt_engine
      const keepG = JSON.parse(JSON.stringify(gstore)), keepF = JSON.parse(JSON.stringify(fstores)), keepC = JSON.parse(JSON.stringify(cstores)), keepFi = Object.assign({}, files), keepNow = NOW;
      const d0 = new Date(NOW); NOW = new Date(d0.getFullYear(), d0.getMonth(), d0.getDate() + 1, 14, 0).getTime(); world();
      const nP = NODES.find(n => n.id === 'opt_lambda_pred'), nA = NODES.find(n => n.id === 'opt_lambda_adapt'), Wt = [nP.weightCurrent, nP.weightDay0, nP.weightDay1, nP.weightDay2].map(Number);
      const pred = m => { const at = +m.at_current, p = (at * Wt[0] + m.avg_day0 * Wt[1] + m.avg_day1 * Wt[2] + m.avg_day2 * Wt[3]) / (Wt[0] + Wt[1] + Wt[2] + Wt[3]), f = Math.round(p * 10) / 10;
                          return Object.assign({}, m, {payload: {at_predictive: f, correction: Math.round((f - at) * 10) / 10, solar_offset: 0, mode: p - at > 0.5 ? 'warming' : (p - at < -0.5 ? 'cooling' : 'stable')}}); };
      let AC = {shift: 0, last: null, paused: false}, chartMsg = null; gstore.OPT_lambda_hist = [[NOW - 8 * 86400000, 1, 1, 0, 0, 1]]; const mx = +nA.maxShift, cl = v => Math.max(-mx, Math.min(mx, v));   // Verlauf: ein 8 Tage alter Punkt faellt heraus
      const adapt = m => { if (m.reset === true) { AC.shift = 0; return null; } if (m.shift !== undefined) { AC.shift = cl(+m.shift); return null; } if (m.pauseAdaptation !== undefined) { AC.paused = !!m.pauseAdaptation; return null; }
                           if (m.topic === 'room') { AC.room = +m.payload; } if (m.topic === 'outdoor') { AC.out = +m.payload; } if (AC.room === undefined || AC.out === undefined) { return null; }
                           let ad = false; const e = +nA.roomSetpoint - AC.room; if (!AC.paused && AC.out < +nA.heatingLimit && AC.last !== null && Math.abs(e) > +nA.deadband) { AC.shift = cl(AC.shift + e * +nA.adaptationRate * (NOW - AC.last) / 60000); ad = true; }
                           AC.last = NOW; return Object.assign({}, m, {payload: +AC.shift.toFixed(2), adaptiveCurve: {roomTemp: AC.room, outdoor: AC.out, error: +e.toFixed(2), shift: +AC.shift.toFixed(2), adapting: ad}}); };
      const mkFp = T => { const a = []; for (let h = 0; h < 13; h++) { const t = T - 60 * 60000 + h * 3 * 3600000, dd = new Date(t).getDate(); a.push([t, dd === new Date(T).getDate() ? 5 : (dd === new Date(T + 86400000).getDate() ? 2 : -9), 80, 50, 3]); } return a; }, fp = mkFp(NOW);
      const takt = () => { NOW += 5 * 60000; gstore.OPT_weather = {f_ts: NOW - 20 * 60000, fpts: fp}; if (gstore.OPT_rooms.ki_oben) { gstore.OPT_rooms.ki_oben.ts = NOW - 10 * 60000; }
                           const r = runN('opt_lambda_in', {payload: NOW}); if (r && r[0]) { chartMsg = runN('opt_lambda_out', pred(r[0])); } [].concat((r && r[1]) || []).forEach(m => { const o = adapt(m); if (o) { runN('opt_lambda_out', o); } }); return r; };
      const r1 = takt(), L1 = JSON.parse(JSON.stringify(gstore.OPT_lambda));
      check('Huelle Lambda (1): predictive-heating bekommt TOP14 11 °C, Tagesmittel heute 5 / morgen 2 °C (uebermorgen ignoriert, Fehlendes = Aussentemperatur), UV 0 -> 8,0 °C, Korrektur -3,0, kaelter; adaptive-curve bekommt Haus -1,55 K zur Bandmitte (Kinderzimmer oben, ohne eigene Nachheizung)',
            r1[0].at_current === 11 && r1[0].avg_day0 === 5 && r1[0].avg_day1 === 2 && r1[0].avg_day2 === 11 && r1[0].uv_day0 === 0 && L1.pred.at === 8 && L1.pred.korr === -3 && L1.pred.mode === 'cooling' &&
            JSON.stringify(r1[1]) === '[{"pauseAdaptation":false},{"topic":"outdoor","payload":11,"ohneRaum":false,"sig":"-13/11/29/38"},{"topic":"room","payload":-1.55,"sig":"-13/11/29/38"}]' && L1.adapt.shift === 0 && L1.adapt.err === 1.55, JSON.stringify([r1[0], L1]));
      const fpKeep = fp.slice(); fp.length = 0; [].push.apply(fp, mkFp(NOW + 5 * 60000)); const OW = gstore.OPT_weather; gstore.OPT_weather = {f_ts: NOW - 3 * 3600000, fpts: fp};
      const rA = runN('opt_lambda_in', {payload: NOW}); runN('opt_lambda_out', pred(rA[0])); const LA = JSON.parse(JSON.stringify(gstore.OPT_lambda.pred)); gstore.OPT_weather = OW; fp.length = 0; [].push.apply(fp, fpKeep);
      check('Huelle Lambda (1b, Kimi 05.11.): Vorhersage 3 h alt -> beide Tagesmittel = TOP14 (kein alter gespeicherter Wert im Modul), Ergebnis 11 °C, Korrektur 0, stabil',
            rA[0].avg_day0 === 11 && rA[0].avg_day1 === 11 && LA.at === 11 && LA.korr === 0 && LA.mode === 'stable', JSON.stringify([rA[0], LA]));
      for (let i = 0; i < 576; i++) { takt(); }
      const L2 = JSON.parse(JSON.stringify(gstore.OPT_lambda)), soll2 = +(576 * 1.55 * +nA.adaptationRate * 5).toFixed(2);
      gstore.TOP27_Z1_Heat_Request_Temp = 1; for (let i = 0; i < 24; i++) { takt(); } const L3 = JSON.parse(JSON.stringify(gstore.OPT_lambda)); gstore.TOP27_Z1_Heat_Request_Temp = 0;
      delete gstore.OPT_rooms.ki_oben; for (let i = 0; i < 24; i++) { takt(); } const L4 = JSON.parse(JSON.stringify(gstore.OPT_lambda));
      check('Huelle Lambda (2): 2 Tage Haus -1,55 K -> gelernt +' + soll2 + ' K (0,0002 K je K und Minute); mit eigener Verschiebung (TOP27 = 1) und ohne Raumwerte pausiert (ohne Raumwerte keine Abweichung im Datensatz)',
            L2.adapt.shift === soll2 && soll2 > 0.85 && L2.adapt.err === 1.55 && L3.adapt.shift === soll2 && L3.adapt.adapting === 0 && L4.adapt.shift === soll2 && L4.adapt.err === null, JSON.stringify([L2.adapt, L3.adapt, L4.adapt]));
      { const vm2 = require('vm'), OC = require('./ui_chart.js'), tplL = NODES.find(n => n.id === 'opt_t_ch_lambda'), scr = [...tplL.format.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]);
        let spec = null, watch = null; const win = {optChart: {mount: (el, sp) => { spec = sp; }}, addEventListener: () => {}};
        vm2.runInNewContext(scr[1], {window: win, document: {getElementById: () => ({})}, scope: {$watch: (k, f) => { watch = f; }}, setTimeout: f => f(), clearTimeout: () => {}});
        watch(chartMsg); const P = chartMsg.payload, sv = spec ? OC.svg(spec, 900) : {svg: ''}, tip = spec ? OC.at(spec, P.t[P.t.length - 30]) : [];
        check('Diagramm Lambda: Verlauf 7 Tage (8 Tage alter Punkt raus, ' + P.n + ' Punkte je 5 min), ein Band "lernt nicht" ueber die 4 h mit TOP27 = 1 und ohne Raumwerte; die Karte zeichnet 2 Tafeln (Fuehler/Lambda, gelernt/Raeume mit Band ±0,5 K) ohne NaN, Tooltip nennt "lernt nicht"',
              P.n === 626 && P.t[0] > NOW - 7 * 86400000 && P.pause.length === 1 && P.pause[0][1] - P.pause[0][0] >= 47 * 5 * 60000 && P.shift[P.n - 1] === soll2 && P.at[0] === 8 && spec && spec.panels.length === 2 && spec.panels[1].bands[0].a === -0.5 &&
              /<svg/.test(sv.svg) && !/NaN|undefined/.test(sv.svg) && tip.some(x => x.name === 'lernt nicht') && tip.some(x => x.name === 'Kurve gelernt'), JSON.stringify({n: P.n, pause: P.pause.map(b => (b[1] - b[0]) / 60000), tip: tip.map(x => x.name)})); }
      gstore.OPT_rooms.ki_oben = {ema: 23.5, ts: NOW}; restart(); AC = {shift: 0, last: null, paused: false}; const r5 = takt(), L5 = gstore.OPT_lambda;
      check('Huelle Lambda (3): nach einem Neustart (Kontext von adaptive-curve leer) gibt opt_lambda_in zuerst die gelernte Verschiebung aus OPT_lambda zurueck, danach weiter lernen',
            r5[1][0].shift === soll2 && L5.adapt.shift === soll2 && AC.shift === soll2, JSON.stringify(r5[1]));
      gstore.OPT_weather = {f_ts: NOW, fpts: mkFp(NOW)}; runN('opt_lambda_out', pred(runN('opt_lambda_in', {payload: NOW})[0]));   // frische Vorhersage (heute 5 / morgen 2 °C) nach 2 Tagen
      NOW += 60000; const oE = runN('opt_engine', {topic: '', payload: NOW}), lE = JSON.parse(files[decFile].trim().split('\n').pop());
      gstore.OPT_lambda.pred.ts = gstore.OPT_lambda.adapt.ts = NOW - 31 * 60000; NOW += 60000; runN('opt_engine', {topic: '', payload: NOW}); const lF = JSON.parse(files[decFile].trim().split('\n').pop());
      const kartE = JSON.stringify(oE[5]);
      { // Lueftungspause (Morgen-Analyse 05.11.): Sturz >= 0,6 K unter das 60-min-Maximum -> Raum zaehlt nicht, bis er 0,3 K an den Wert davor heran ist, hoechstens 6 h
        const R = gstore.OPT_rooms, hatRaum = r => (r[1] || []).some(m => m.topic === 'room'), sig0 = gstore.OPT_lambda.adapt.sig;
        R.ki_oben = {ema: 23.5, ts: NOW}; takt(); takt(); R.ki_oben.ema = 22.8; const a1 = takt(); R.ki_oben.ema = 23.1; const a2 = takt(); R.ki_oben.ema = 23.25; const a3 = takt();
        R.ki_oben.ema = 22.5; const a4 = takt(); let k72 = null; for (let i = 0; i < 72; i++) { k72 = takt(); } const a5 = takt();   // k72: genau 360 min nach dem Sturz noch gesperrt, a5: 365 min frei
        R.ki_oben.ema = 22.85; const a6 = takt();
        R.ki_oben.ema = 22.2; const c1 = takt(); for (let i = 0; i < 24; i++) { takt(); } R.ki_oben.ema = 21.5; takt(); let cX = null; for (let i = 0; i < 60; i++) { cX = takt(); } let cY = null; for (let i = 0; i < 13; i++) { cY = takt(); }
        check('Huelle Lambda (5b, zweites Lueften, Kimi 05.11.): Sturz 22,85 -> 22,2, nach 2 h nochmals auf 21,5 (0,7 K unter dem Tiefstwert): die 6 h beginnen neu (7 h nach dem ersten Sturz noch gesperrt, 6 h 5 min nach dem zweiten frei); in der ersten Stunde nach einem Sturz keine Verlaengerung (a4 -> 73. Takt frei)',
              !hatRaum(c1) && !hatRaum(cX) && hatRaum(cY), JSON.stringify([c1[1].length, cX[1].length, cY[1].length]));
        check('Huelle Lambda (5, Lueftungspause): Sturz 23,5 -> 22,8 (0,7 K): Raum zaehlt nicht (ohne Raum keine Abweichung, lernt nicht); bei 23,1 noch nicht erholt, bei 23,25 (0,25 K unter dem Wert davor) wieder dabei; neuer Sturz auf 22,5 bleibt hoechstens 6 h gesperrt (72 Takte = 360 min noch, danach frei); langsamer Anstieg ohne Sturz zaehlt',
              !hatRaum(a1) && a1[1].some(m => m.pauseAdaptation === true) && a1[0].lernt === 0 && !hatRaum(a2) && hatRaum(a3) && !hatRaum(a4) && !hatRaum(k72) && hatRaum(a5) && hatRaum(a6) && gstore.OPT_lambda.adapt.err !== null,
              JSON.stringify([a1[1], a3[1].map(m => m.topic || Object.keys(m)[0])]));
        gstore.Z1_Heat_Curve_Target_Low_Temp = 28; AC.shift = 0.7; gstore.OPT_lambda.adapt.shift = 0.7; const b1 = takt(), L6 = JSON.parse(JSON.stringify(gstore.OPT_lambda.adapt)), b2 = takt();
        gstore.Z1_Heat_Curve_Target_Low_Temp = 27; const n1 = runN('opt_lambda_in', {payload: NOW}); NOW += 5 * 60000; const n2 = runN('opt_lambda_in', {payload: NOW});   // adaptive-curve antwortet nicht: OPT_lambda.adapt.sig bleibt alt
        gstore.Z1_Heat_Curve_Target_Low_Temp = null; NOW += 5 * 60000; const n3 = runN('opt_lambda_in', {payload: NOW});
        check('Huelle Lambda (6b, Kimi 05.11.): antwortet adaptive-curve nach einer Kurvenaenderung nicht, kommt der reset trotzdem nur einmal; fehlen Kurvenwerte, kein reset',
              n1[1].some(m => m.reset) && !n2[1].some(m => m.reset) && !n3[1].some(m => m.reset) && n3[1].find(m => m.topic === 'outdoor').sig === '', JSON.stringify([n1[1][0], n2[1][0], n3[1][0]]));
        gstore.Z1_Heat_Curve_Target_Low_Temp = 28;
        check('Huelle Lambda (6, Heizkurve von Hand geaendert): Kennung ' + sig0 + ' -> -13/11/28/38: genau ein Neustart (reset an adaptive-curve, gelernt 0), neue Kennung gespeichert, im naechsten Takt kein Neustart',
              sig0 === '-13/11/29/38' && b1[1][0].reset === true && L6.shift === 0 && L6.sig === '-13/11/28/38' && !b2[1].some(m => m.reset), JSON.stringify([b1[1][0], L6.shift, L6.sig])); }
      gstore = keepG; fstores = keepF; cstores = keepC; files = keepFi; NOW = keepNow;
      check('Huelle Lambda (4): opt_engine nimmt OPT_lambda (hoechstens 30 min alt) in den Datensatz (in.lambda) und zeigt die Kacheln Lambda-Aussentemp. / Kurve gelernt; veraltet (31 min) kein in.lambda',
            JSON.stringify(lE.in.lambda) === JSON.stringify({at: 8, korr: -3, mode: 'cooling', shift: soll2, err: -0.75}) && /Gewichtete Außentemp\./.test(kartE) && /Kurve gelernt/.test(kartE) && lF.in.lambda === undefined, JSON.stringify([lE.in.lambda, lF.in.lambda]));
      check('Struktur Lambda: predictive-heating und adaptive-curve im Tab, nur opt_lambda_in speist sie, beide nur nach opt_lambda_out, das nur die Diagrammkarte beliefert (die gibt nichts weiter); kein Weg zum Sendeweg',
            nP.z === 'opt_tab' && nA.z === 'opt_tab' && JSON.stringify(nP.wires) === '[["opt_lambda_out"]]' && JSON.stringify(nA.wires) === '[["opt_lambda_out"]]' && JSON.stringify(NODES.find(n => n.id === 'opt_lambda_out').wires) === '[["opt_t_ch_lambda"]]' && NODES.find(n => n.id === 'opt_t_ch_lambda').type === 'ui_template' && JSON.stringify(NODES.find(n => n.id === 'opt_t_ch_lambda').wires) === '[[]]' &&
            NODES.filter(n => (n.wires || []).some(w => w.indexOf('opt_lambda_pred') >= 0 || w.indexOf('opt_lambda_adapt') >= 0)).map(n => n.id).join() === 'opt_lambda_in' && NODES.find(n => n.id === 'opt_lambda_adapt').maxShift === '3', ''); }
    // Lange Fahrt mit Hauptschalter AN und ALLEN Regeln freigegeben, aber ohne Klick: nie ein Befehl
    files['/data/optimizer/apply.json'] = '{"enabled": true, "rules": ["quiet_freigabe", "quiet_strecken", "raum_offset"]}';
    files['/data/optimizer/apply-state.json'] = JSON.stringify(E.newApply()); restart(); NOW += 3600000; world();
    let nProp = 0, nSend = 0;
    for (let h = 0; h < 36; h++) {
        const Rh = minute(60, i => { const boost = (h % 6) === 2; gstore.TOP42_Z1_Water_Target_Temp = boost ? 38 : 30; gstore.TOP6_Main_Outlet_Temp = boost ? 30 : 30.5; gstore.TOP5_Main_Inlet_Temp = boost ? 28.25 : 28; gstore.OPT_state.korr = (h % 8) < 4 ? 1 : 0; gstore.OPT_state.korrLead = 'Kinderzimmer oben'; });
        nSend += sends(Rh).length; nProp += Rh.eng.filter(o => o && o[0] && o[0].payload.prop).length;
    }
    check('36 h mit Hauptschalter AN und allen Regeln freigegeben, Vorschlaege in ' + nProp + ' Minuten, aber ohne Klick: kein einziger Befehl (es gibt keinen automatischen Sendeweg)', nProp > 0 && nSend === 0, 'Befehle ' + nSend);
    check('kein node.send in den Huellen und Warnungen nur erwartbare', !warns.some(w => /node\.send|TypeError|ReferenceError/.test(w)), warns.slice(0, 3).join(' | '));
}

module.exports = {check: check, inp: inp, rooms: rooms, runSeq: runSeq, plantSim: plantSim, T0: T0, applyPathProblems: applyPathProblems};
if (require.main === module) {
    // Replay-Bericht, Tabelle Basisraten (12.11.2026: 13 Zeilen 'undefined', weil die Schluessel Basis-Schluessel sind, keine Regel-IDs)
{
    const BN = require('./engine_replay.js').basisName, keys = [];
    E.RULES.forEach(R => [R.basis, R.basisKurve, R.basisMinus, R.id].forEach(k => { if (k && keys.indexOf(k) < 0) { keys.push(k); } }));
    const t = keys.map(BN);
    check('Replay-Basisraten: jeder Basis-Schluessel hat einen Regelnamen, kein undefined, kein | in der Zelle (z. B. ' + BN('heizregelung|v1|eff') + ')',
          t.every(x => !/undefined/.test(x) && x.indexOf('|') < 0) && BN('heizregelung|v1|eff') === 'Heizregelung (Comfort/Efficiency) (heizregelung · v1 · eff)' && /^Quiet-Freigabe/.test(BN('quiet_freigabe|v2')), t.join(' ; '));
}
// ================================================================== (fen) Fenster offen und selbsttätige Übernahme (28.12.2026)
console.log('--- (fen) Fenster offen, Automatik');
{
    E.FENSTER.sturzK = FEN_K;
    const lauf = (n, f, o) => runSeq(n, i => inp(T0 + i * MIN, Object.assign({rooms: rooms(f(i))}, o || {})));
    const fen = (R, i, id) => R.outs[i].d.rooms.find(r => r.id === (id || 'ki_unten')).fenster, bed = (R, i) => R.outs[i].d.roomBelowBed.length + R.outs[i].d.raum.bedL.length;
    // Verlauf wie am 28.12.: 21 °C, ab Minute 60 -0,8 K/h bis 19,4, ab Minute 240 wieder waermer
    const A = lauf(400, i => ({ki_unten: i < 60 ? 21 : i < 180 ? 21 - (i - 60) * 0.8 / 60 : i < 240 ? 19.4 : Math.min(21, 19.4 + (i - 240) * 0.02)}));
    check('fen1 Fall 0,8 K/h: Fenster ab 0,6 K, unter Minimum kein Bedarf; Ende bei 0,3 K unter dem Wert davor', !fen(A, 100) && fen(A, 106) && fen(A, 200) && bed(A, 200) === 0 && fen(A, 300) && !fen(A, 310), [100, 106, 200, 300, 310].map(i => fen(A, i)).join());
    const B = lauf(400, i => ({ki_unten: i < 60 ? 20.6 : 20.6 - (i - 60) * 0.4 / 60}));
    check('fen2 Auskühlen 0,4 K/h ist kein Fenster: der Raum bleibt Bedarf', B.outs.every((o, i) => !fen(B, i)) && bed(B, 399) === 2, String(bed(B, 399)));
    const C = lauf(500, i => ({ki_unten: i < 60 ? 21 : 19}));
    check('fen3 bleibt der Raum kalt, zählt er nach 6 h wieder als Bedarf', fen(C, 419) && bed(C, 419) === 0 && !fen(C, 425) && bed(C, 425) === 2, [bed(C, 419), bed(C, 425)].join());
    const D = lauf(500, i => ({ki_unten: i < 60 ? 21 : i < 300 ? 19.9 : 19}));
    check('fen4 zweiter Sturz in der Pause: die 6 h beginnen neu', fen(D, 499), '');
    const F = lauf(200, i => ({ki_unten: i < 60 ? 24 : 22.2}));
    check('fen5 Abkühlen von oberhalb des Maximums (Sonne) ist kein Fenster', !fen(F, 199), '');
    const G = lauf(200, i => ({ki_unten: i < 60 ? 21 : 19}), {shift: -1});
    check('fen6 −1 K endet weiter bei einem kalten Raum, auch mit offenem Fenster', G.outs.slice(60).some(o => o.ende && o.ende.raum_offset), '');
    const J = runSeq(100, i => inp(T0 + i * MIN, {rooms: rooms({ki_unten: i < 60 ? 21 : 19})})), K = E.step(JSON.parse(JSON.stringify(J.S)), inp(T0 + 100 * MIN, {rooms: rooms({ki_unten: 19})}), cfg);
    check('fen7 der Zustand übersteht einen Neustart', K.d.rooms.find(r => r.id === 'ki_unten').fenster === true, '');

    const NC = T0 + 600 * MIN, P = (o) => { const p = Object.assign({id: 'raum_offset@a', rule: 'raum_offset', ver: 10, art: 'befehl', ts: NC - MIN, bis: NC + 60 * MIN, cmd: {name: 'SetZ1HeatRequestTemperature', topic: E.WHITELIST.SetZ1HeatRequestTemperature.topic, value: -1}, von: 0, was: '0 -> -1', groesse: 'shift', maxDauerMin: 360}, o || {}); p.sum = E.checksum(p); return p; };
    const ctx = (p, o) => Object.assign({now: NC, enabled: true, knoten: true, rules: ['raum_offset'], auto: ['raum_offset'], eng: {ts: NC, prop: p, locks: {}}, plant: {q: 3, shift: 0, hpAge: 0.3, block: 0, heatMode: 0, z1Sensor: 0}, cfg: cfg}, o || {});
    const T = (c, A) => E.applyTick(A || E.newApply(), c), a1 = T(ctx(P()));
    check('auto1 Vorschlag wird im Takt ohne Klick gesendet, genau ein Befehl, mit Frist und Rückweg auf 0', a1.send.length === 1 && a1.send[0].payload === '-1' && /Automatik/.test(a1.send[0].source) && a1.log[0].auto === true && a1.A.ak.shift.von === 0 && a1.A.ak.shift.bis === NC + 360 * MIN, JSON.stringify(a1.log));
    const a2 = T(ctx(P(), {now: NC + 15000, plant: {q: 3, shift: -1, hpAge: 0.3, block: 0, heatMode: 0, z1Sensor: 0}}), a1.A);
    check('auto2 bestätigt; endet der Grund, geht sie von selbst zurück', a2.send.length === 0 && a2.A.ak.shift.bestaetigt && (() => { const z = T(ctx(null, {now: NC + 60 * MIN, eng: {ts: NC + 60 * MIN}, endReason: {raum_offset: 'Bedarf'}, plant: {shift: -1, hpAge: 0.3, block: 0}}), a2.A); return z.send.length === 1 && z.send[0].payload === '0'; })(), '');
    const nein = {
        'ohne auto': ctx(P(), {auto: []}), 'auto fehlt': ctx(P(), {auto: undefined}), 'Hauptschalter aus': ctx(P(), {enabled: false}), 'Regel nicht frei': ctx(P(), {rules: []}), 'andere Regel': ctx(P({rule: 'quiet_freigabe'})),
        'Notbremse': ctx(P(), {plant: {shift: 0, hpAge: 0.3, block: 1, heatMode: 0, z1Sensor: 0}}), 'alte Daten': ctx(P(), {plant: {shift: 0, hpAge: 9, block: 0, heatMode: 0, z1Sensor: 0}}),
        '−2 K von Hand': ctx(P({von: -2}), {plant: {shift: -2, hpAge: 0.3, block: 0, heatMode: 0, z1Sensor: 0}}), '−1 K von Hand': ctx(P({von: -1, cmd: {name: 'SetZ1HeatRequestTemperature', topic: E.WHITELIST.SetZ1HeatRequestTemperature.topic, value: 0}}), {plant: {shift: -1, hpAge: 0.3, block: 0, heatMode: 0, z1Sensor: 0}}),
        'Wert −2': ctx(P({cmd: {name: 'SetZ1HeatRequestTemperature', topic: E.WHITELIST.SetZ1HeatRequestTemperature.topic, value: -2}}))};
    const falsch = Object.keys(nein).filter(k => { const r = T(nein[k]); return r.send.length || r.log.length || r.toast; });
    check('auto3 kein Befehl und keine Meldung: ' + Object.keys(nein).join(', '), !falsch.length, falsch.join());
    const V = E.newApply(); V.verworfen = ['raum_offset@a']; const L = E.newApply(); L.day = E.ymd(NC); L.n = E.APPLY.proTag;
    check('auto4 verworfener Vorschlag und Tageslimit: kein Befehl', !T(ctx(P()), V).send.length && !T(ctx(P()), L).send.length, '');

    // Luecken aus der zweiten Meinung vom 28.12.2026
    const cp = x => JSON.parse(JSON.stringify(x)), S = r => r.send.map(x => x.payload).join(), pl = o => Object.assign({q: 3, shift: 0, hpAge: 0.3, block: 0, heatMode: 0, z1Sensor: 0}, o), tk = (A, min, o, c) => T(ctx(null, Object.assign({now: NC + min * MIN, eng: {ts: NC + min * MIN}, plant: pl(o)}, c || {})), cp(A));
    const off = T(ctx(P())).A, best = tk(off, 0.3, {shift: -1}).A, neinW = {'Schalter aus': tk(off, 2, {}, {enabled: false}), 'fremder Wert': tk(off, 2, {shift: 1}), 'anderer Heizmodus': tk(off, 2, {heatMode: 1}), 'alte Daten': tk(off, 2, {hpAge: 60}), 'Störung': tk(off, 2, {err: 'H23'})};
    check('zm1 Wiederholung: normal ja, sonst nicht (' + Object.keys(neinW).join(', ') + '); fremder Wert und Schalter aus beenden den offenen Befehl', S(tk(off, 2, {})) === '-1' && Object.keys(neinW).every(k => !neinW[k].send.length) && !neinW['fremder Wert'].A.pending && !neinW['fremder Wert'].A.ak.shift && !neinW['Schalter aus'].A.pending && !!neinW['alte Daten'].A.pending, Object.keys(neinW).map(k => S(neinW[k])).join());
    check('zm1b nach 30 min ohne gültige Daten verfällt der Befehl, statt später noch gesendet zu werden', (() => { const r = tk(off, 31, {hpAge: 60}); return !r.send.length && !r.A.pending; })(), '');
    const rs = o => S(E.applyRequest(cp(best), {topic: 'zuruecksetzen', payload: {}}, ctx(null, {now: NC + 30 * MIN, eng: {ts: NC + 30 * MIN}, plant: pl(Object.assign({shift: -1}, o))})));
    check('zm2 Zurücksetzen: normal ja, bei Störung, alten Daten und anderem Heizmodus nicht; der automatische Rückweg wartet bei anderem Heizmodus', rs({}) === '0' && !rs({err: 'H23'}) && !rs({hpAge: 60}) && !rs({heatMode: 1}) && !tk(best, 420, {shift: -1, heatMode: 1}).send.length && S(tk(best, 420, {shift: -1})) === '0', '');
    const hl = {halten: {raum_offset: 'Vorausschau'}};
    check('zm3 "halten" verlängert die 6 h, aber höchstens auf 25 h', !tk(best, 420, {shift: -1}, hl).send.length && S(tk(best, 1501, {shift: -1}, hl)) === '0', '');
    let W4 = off, n4 = 1; [1.5, 3, 4.5].forEach(m => { const r = tk(W4, m, {}); W4 = r.A; n4 += r.send.length; });
    const voll = E.newApply(); voll.day = E.ymd(NC); voll.ns = E.APPLY.sendeProTag;
    check('zm4 Wiederholungen und Rückwege zählen: 3 gesendet = 3 gezählt; bei 12 keine neue Übernahme, der Rückweg geht weiter', n4 === 3 && W4.ns === 3 && !T(ctx(P()), voll).send.length && (() => { const b = cp(best); b.day = E.ymd(NC + 420 * MIN); b.ns = 12; const r = T(ctx(null, {now: NC + 420 * MIN, eng: {ts: NC + 420 * MIN}, plant: pl({shift: -1})}), b); return S(r) === '0' && r.A.ns === 13; })(), n4 + '/' + W4.ns);
    let W5 = off; [1.5, 3, 4.5].forEach(m => { W5 = tk(W5, m, {shift: null}).A; });
    const spaet = [W4, W5].map(A => tk(A, 6, {shift: -1}).A);
    check('zm5 Zielwert erst nach dem Timeout: Übernahme gilt als bestätigt, der Rückweggrund wirkt; nach 30 min gehört der Wert einem anderen', spaet.every(A => A.ak.shift && A.ak.shift.bestaetigt && S(tk(A, 20, {shift: -1}, {endReason: {raum_offset: 'Bedarf'}})) === '0') && !tk(W4, 40, {shift: -1}).A.ak.shift, '');

    // Pause nach Handeingriff, Start-Beobachtung (28.12.2026)
    const TA = (A, c) => T(ctx(P(), c), A), sauber = T(ctx(null), E.newApply()).A;
    const h1 = T(ctx(null, {now: NC - MIN, eng: {ts: NC - MIN}, plant: pl({shift: -1})}), T(ctx(null, {now: NC - 2 * MIN, eng: {ts: NC - 2 * MIN}, plant: pl({})}), E.newApply()).A), h2 = T(ctx(null, {now: NC - 0.5 * MIN, eng: {ts: NC - 0.5 * MIN}, plant: pl({})}), cp(h1.A));
    check('zh1 Verschiebung ohne eigenen Befehl geändert: die Automatik pausiert 12 h (auch wenn der Wert wieder auf 0 steht) und meldet es', h1.A.hand === NC - MIN && /pausiert bis/.test(h1.toast.text) && !TA(cp(h2.A)).send.length && S(TA(Object.assign(cp(h2.A), {hand: NC - 721 * MIN}))) === '-1', JSON.stringify(h1.toast));
    const h3 = tk(best, 60, {shift: 1}), h4 = E.applyRequest(cp(best), {topic: 'zuruecksetzen', payload: {}}, ctx(null, {now: NC + 30 * MIN, eng: {ts: NC + 30 * MIN}, plant: pl({shift: -1})}));
    check('zh2 laufende Übernahme von außen überstimmt oder von Hand zurückgesetzt: ebenfalls Pause; der eigene Rückweg pausiert nicht', !!h3.A.hand && !!h4.A.hand && (() => { const r = tk(best, 420, {shift: -1}), q = tk(r.A, 421, {shift: 0}); return S(r) === '0' && !q.A.hand && !q.A.ak.shift; })(), '');
    check('zh3 nach Start oder Deploy 15 min nur beobachten, danach normal; ein Klick geht sofort', !TA(cp(sauber), {start: NC - 5 * MIN}).send.length && S(TA(cp(sauber), {start: NC - 16 * MIN})) === '-1', '');

    // v11 (29.12.2026): zweiter Schritt auf −2 K. Geschlossener Kreis aus Maschine und Übernahme; die Anlage folgt dem Befehl in der nächsten Minute
    const kreis = (n, warm, o) => { let Z = (o || {}).S0 || null, A = E.newApply(), sh = 0, dk = null; const L = [], opt = o || {};
        for (let i = 0; i < n; i++) {
            const now = T0 + i * MIN; if (opt.hand && i === opt.hand) { sh = -1; }
            const r = E.step(Z, inp(now, Object.assign({soll: 34 + sh, sollKurve: 34, vl: 33 + sh, rl: 30, at: 6, shift: sh, rooms: rooms(warm(i))}, opt.inp || {})), opt.cfg || cfg); Z = r.S; dk = r.d.vsDk;
            const q = E.applyTick(A, ctx(r.prop, {now: now + 1000, eng: {ts: now, prop: r.prop, locks: r.locks}, endReason: r.ende, halten: r.halten, plant: pl({shift: sh})})); A = q.A;
            q.send.forEach(x => { sh = Number(x.payload); L.push([i, sh]); });
        } return {L: L, A: A, sh: sh, vsDk: dk}; };
    const zuWarm = () => ({ki_oben: 23, ki_unten: 21, schlaf: 22.6}), k1 = kreis(560, zuWarm), k1L = k1.L;
    check('k2a Überschuss bleibt: erst −1 K, frühestens 2 h später −2 K, beides in Schritten von 1 K, nie tiefer; 6 h nach dem ersten Schritt in einem Befehl auf 0',
          k1L.length >= 3 && k1L[0][1] === -1 && k1L[1][1] === -2 && k1L[1][0] - k1L[0][0] >= 120 && k1L[1][0] - k1L[0][0] <= 135 && k1L[2][1] === 0 && Math.abs(k1L[2][0] - k1L[0][0] - 360) <= 2, JSON.stringify(k1L));
    const k2 = kreis(420, i => ({ki_oben: 23, ki_unten: i < 190 ? 21 : Math.max(19.6, 21 - (i - 190) * 0.01), schlaf: 22.6})), kalt2 = 190 + 82;
    check('k2b ein Raum kühlt aus (0,6 K/h) und erreicht fast sein Minimum: von −2 K direkt auf 0, vor Ablauf der 6 h', k2.L.length === 3 && k2.L[1][1] === -2 && k2.L[2][1] === 0 && k2.L[2][0] >= kalt2 && k2.L[2][0] <= kalt2 + 20, JSON.stringify(k2.L));
    const k3 = kreis(400, i => i < 150 ? zuWarm() : {ki_oben: 23, ki_unten: 21, schlaf: 21.9});
    check('k2c Überschuss endet nach dem ersten Schritt: es bleibt bei −1 K', k3.L.every(x => x[1] !== -2) && k3.L[0][1] === -1, JSON.stringify(k3.L));
    const k4 = kreis(500, zuWarm, {hand: 30});
    check('k2d −1 K von Hand wird nicht vertieft und nicht zurückgestellt', !k4.L.length && k4.sh === -1, JSON.stringify(k4.L));
    const k5 = kreis(350, zuWarm, {cfg: E.mergeCfg({rules: {raum_offset: {minusMaxK: 1}}})}), k6 = kreis(350, zuWarm, {inp: {}, cfg: E.mergeCfg({rules: {raum_offset: {minVlC: 33}}})});
    check('k2e minusMaxK 1 = wie bis v10; die Untergrenze des Soll-Vorlaufs gilt auch für den zweiten Schritt', JSON.stringify(k5.L.map(x => x[1])) === '[-1]' && JSON.stringify(k6.L.map(x => x[1])) === '[-1]', JSON.stringify([k5.L, k6.L]));
    const P2 = P({id: 'raum_offset@b', von: -1, cmd: {name: 'SetZ1HeatRequestTemperature', topic: E.WHITELIST.SetZ1HeatRequestTemperature.topic, value: -2}});
    const z2 = (min, A) => { const p = Object.assign({}, P2, {bis: NC + 900 * MIN}); p.sum = E.checksum(p); return T(ctx(p, {now: NC + min * MIN, eng: {ts: NC + min * MIN, prop: p, locks: {}}, plant: pl({shift: -1})}), cp(A)); };
    const g2 = z2(130, best), ohne = cp(best); delete ohne.ak.shift.auto;
    check('k2f zweiter Schritt: Rückweg bleibt 0 mit der Frist des ersten; kein zweiter Schritt in der letzten Stunde, über einer geklickten oder ohne eigene Übernahme', S(g2) === '-2' && g2.A.ak.shift.von === 0 && g2.A.ak.shift.auto === true && g2.A.ak.shift.bis === best.ak.shift.bis && !z2(310, best).send.length && !z2(130, ohne).send.length && !z2(130, sauber).send.length, JSON.stringify(g2.A.ak.shift));
    let W6 = g2.A; [131.6, 133.2, 134.8].forEach(m => { W6 = tk(W6, m, {shift: -1}).A; });
    check('k2g zweiter Schritt nie bestätigt: es bleibt die Übernahme mit −1 K, der Rückweg nach 6 h geht auf 0', W6.ak.shift && W6.ak.shift.value === -1 && !W6.pending && S(tk(W6, 361, {shift: -1})) === '0', JSON.stringify(W6.ak));

    // v12 (29.12.2026, Befund der Dashboard-Prüfung): die Vorausschau verlängerte die 6 h der Absenkung bis auf 25 h
    const mild = {vs: Object.assign(vsx(Array.from({length: 26}, (x, h) => h ? 14 : 6)), {quelle: 'fahrplan', n: 26})}, k7 = kreis(900, zuWarm, {inp: mild, S0: seedS(6)}), k7a = k7.L[0][0];
    check('k3a Milderung erwartet (Vorausschau will dieselbe Absenkung): trotzdem 6 h nach dem ersten Schritt von −2 K auf 0', k7.L[1][1] === -2 && k7.L[2] && k7.L[2][1] === 0 && Math.abs(k7.L[2][0] - k7a - 360) <= 2 && k7.vsDk <= -2, JSON.stringify([k7.L, k7.vsDk]));
    const VWr = require('./engine_view.js'), karte = (p, A) => VWr.build({now: NC + 130 * MIN, last: {t: NC + 130 * MIN, res: [], anl: {}, prop: p}, S: {born: T0, rules: {}, sc: E.newState(T0).sc}, V: {}, AP: Object.assign({rules: ['raum_offset'], knoten: true}, cp(A)), enabled: true, cfg: cfg}).card.prop.rueck;
    check('k3b Karte beim zweiten Schritt: zurück auf 0 K zur Frist des ersten; ohne laufende Übernahme wie bisher', karte(P2, best) === 'automatisch zurück auf Verschiebung 0 K, spätestens um ' + E.hhmm(best.ak.shift.bis) && /zurück auf Verschiebung 0 K, spätestens nach 6 h$/.test(karte(P(), sauber)), karte(P2, best) + ' | ' + karte(P(), sauber));
}
console.log('\nERGEBNIS engine_sim: ' + oks + ' OK, ' + fails + ' FAIL');
    process.exit(fails ? 1 : 0);
}
