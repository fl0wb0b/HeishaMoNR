// == ENGINE-VIEW ==
// Anzeige der Entscheidungsmaschine (Seite "Optimierer"): reine Funktionen, die aus Zustand und letzter Auswertung die Karten-Daten bauen.
// Wird vom Generator hinter den Kern in opt_engine eingebettet und in tools/engine_sim.js sowie tools/engine_ui_preview.js direkt getestet.
//   ENGVIEW.track(V, res, rules, now)   Episoden fuer die Karte "Entscheidungen": je Regel ein Eintrag von "alle Bedingungen erfuellt" (wartet,
//                                       gesperrt, Vorschlag) bis zum Ende; Dauerzustaende ("prueft", "ruht") erzeugen keine Zeilen
//   ENGVIEW.build(o)                    -> {card, rules, score, mess, log, cop}
var ENGVIEW = (function (E) {
    var MIN = 60000;
    var STAGE = {wartet: 1, gesperrt: 2, abgelaufen: 3, vorschlag: 3, hinweis: 3};
    var COL = {quiet_freigabe: '#1976d2', quiet_strecken: '#00897b', raum_offset: '#ef6c00', heizgrenze_hinweis: '#8e24aa', vorausschau: '#6d4c41', heizregelung: '#c2185b'};   // heizgrenze_hinweis: stillgelegt (alte Episoden behalten ihre Farbe)
    var CHIP = {vorschlag: 'Vorschlag', hinweis: 'Hinweis', wartet: 'wartet', gesperrt: 'gesperrt', bereit: 'prüft', inaktiv: 'ruht', abgelaufen: 'abgelaufen'};
    var CLS = {vorschlag: 'act', hinweis: 'act', wartet: 'warn', gesperrt: 'warn', bereit: 'mute', inaktiv: 'mute', abgelaufen: 'mute'};
    var LK = {}; E.LOCKS.forEach(function (l) { LK[l.id] = l.kurz; });
    function have(v) { return typeof v === 'number' && isFinite(v); }
    function hm(ts) { return ts ? E.hhmm(ts) : '–'; }
    function p2(x) { return (x < 10 ? '0' : '') + x; }
    function dm(ts) { var d = new Date(ts); return p2(d.getDate()) + '.' + p2(d.getMonth() + 1) + '.'; }
    function dg(u) { return (u === 'min' || u === 'Hz' || u === 'W') ? 0 : 1; }
    function dur(m) { return !have(m) ? '–' : (m < 120 ? E.de(m, 0) + ' min' : Math.floor(m / 60) + ' h ' + p2(Math.round(m % 60)) + ' min'); }
    function num2(v, s, u) { return E.de(v, Number.isInteger(v) && Number.isInteger(s) ? 0 : dg(u)); }
    function clamp(x) { return Math.max(0, Math.min(1, x)); }
    function isDaten(r) { return r.st === 'gesperrt' && r.naechste && r.naechste.b === 'daten'; }
    function short(t) {
        return String(t || '').replace(/^kein Vorschlag: /, '').replace(/^Bedingung entfallen: /, '').replace(/^würde schalten, aber gesperrt: /, '').replace(/^gesperrt: /, '')
            .replace(/^Räume brauchen keine Verschiebung: [\s\S]*$/, 'keine Verschiebung nötig').replace(/^Wärmeverteilungsproblem, keine Verschiebung: [\s\S]*$/, 'Wärmeverteilung (Hinweis)')   // Raumeinfluss v3: kurzer Grund in der Kachel
            .replace(/^(Verschiebung \S+ K) \(Raumeinfluss\) steht; [\s\S]*$/, '$1 steht, Rückweg offen').replace(/\s*\([^()]*\)\s*$/, '');
    }
    function endeText(r) {                                                          // Ende einer Episode: bei Dauersperre (Modell-Gate) zaehlt die fehlende Bedingung nach "außerdem"
        var g = String(r.ende || (isDaten(r) ? 'keine HeishaMon-Daten' : r.grund) || ''), i = g.indexOf('; außerdem ');
        return short(r.dauer && i >= 0 ? g.slice(i + 11) : g);
    }
    // Regelname fuer Episoden: aktive Regel (kurz), sonst stillgelegte Regel aus ENGINE.STILLGELEGT (Name ohne Klammerzusatz), nie die interne ID (UI-Optik 14.10.)
    function regelName(id) { var R = E.RULE[id], X = (E.STILLGELEGT || []).filter(function (x) { return x.id === id; })[0]; return R ? (R.kurz || R.kachel || id) : (X ? X.kurz || ohneKlammern(X.name) : id); }
    function ohneKlammern(t) { return String(t || '').replace(/\s*\([^()]*\)/g, '').replace(/\s+([,;.])/g, '$1').trim(); }   // Kernaussage; der volle Text steht im Tooltip

    // ---------------------------------------------------------------- Episoden
    function track(V, res, rules, now) {
        V.ep = Array.isArray(V.ep) ? V.ep : []; V.open = V.open || {};
        res.forEach(function (r) {
            var rel = STAGE[r.st] && !isDaten(r) && !r.dauer, op = V.open[r.id];          // Modell-Gate mit fehlender Bedingung: Dauerzustand, keine Zeile
            if (rel) {
                var lock = r.st === 'gesperrt' && r.naechste ? r.naechste.b : '', pr = rules && rules[r.id] && rules[r.id].prop;
                if (!op) { op = V.open[r.id] = {id: r.id, t0: now, t1: now, st: []}; }
                var last = op.st[op.st.length - 1];
                if (!last || last[0] !== r.st || last[2] !== lock) { op.st.push([r.st, now, lock, (r.st === 'vorschlag' || r.st === 'hinweis') && pr ? pr.was : '']); if (op.st.length > 8) { op.st.splice(1, op.st.length - 8); } }
                op.t1 = now;
            } else if (op) {
                op.t1 = now; op.end = endeText(r);
                V.ep.push(op); delete V.open[r.id];
            }
        });
        Object.keys(V.open).forEach(function (id) {                                   // Regel nicht mehr im Regelwerk (stillgelegt, Review-Paket 13.10.2026): offene Episode beenden
            if (!res.some(function (r) { return r.id === id; })) { var op = V.open[id]; op.t1 = now; op.end = 'Regel stillgelegt'; V.ep.push(op); delete V.open[id]; }
        });
        if (V.ep.length > 100) { V.ep = V.ep.slice(-100); }
        return V;
    }
    function maxStage(ep) { return ep.st.reduce(function (a, s) { return Math.max(a, STAGE[s[0]] || 0); }, 0); }
    function logRows(V, now, n) {
        var all = (V.ep || []).concat(Object.keys(V.open || {}).map(function (k) { return V.open[k]; }));
        all = all.filter(function (ep) { return maxStage(ep) >= 2 || ep.t1 - ep.t0 >= 5 * MIN; }).sort(function (a, b) { return b.t0 - a.t0; }).slice(0, n || 12);
        return all.map(function (ep) {
            var R = E.RULE[ep.id] || {}, open = !ep.end && V.open && V.open[ep.id] === ep;
            var steps = ep.st.map(function (s) {
                var t = CHIP[s[0]] || s[0];
                if (s[0] === 'gesperrt' && s[2]) { t += ': ' + (LK[s[2]] || s[2]); }
                if (s[0] === 'vorschlag' || s[0] === 'hinweis') { t += ' ' + hm(s[1]); }
                return [t, CLS[s[0]] || 'mute'];
            });
            var prop = ep.st.filter(function (s) { return s[3]; })[0];
            return {t: dm(ep.t0) + ' ' + hm(ep.t0) + (ep.t1 > ep.t0 ? '–' + hm(ep.t1) : ''), dauer: Math.round((ep.t1 - ep.t0) / MIN), n: regelName(ep.id), c: COL[ep.id] || '#607d8b',
                    steps: steps, was: prop ? prop[3] : '', ende: open ? 'läuft' : (ep.end || ''), offen: open};
        });
    }
    function letzterVorschlag(V) {                                                   // juengste Episode mit Vorschlag oder Hinweis (Karte "Aktueller Vorschlag" ohne Vorschlag)
        var all = ((V && V.ep) || []).concat(Object.keys((V && V.open) || {}).map(function (k) { return V.open[k]; }));
        var best = null, bs = null;
        all.forEach(function (ep) { ep.st.forEach(function (s) { if ((s[0] === 'vorschlag' || s[0] === 'hinweis') && (!bs || s[1] > bs[1])) { best = ep; bs = s; } }); });
        if (!best) { return null; }
        var R = E.RULE[best.id] || {}, open = !best.end && V.open && V.open[best.id] === best;
        return {name: regelName(best.id), c: COL[best.id] || '#607d8b', was: bs[3] || '', t: dm(bs[1]) + ' ' + hm(bs[1]) + (best.t1 > bs[1] ? '–' + hm(best.t1) : ''), ende: open ? 'läuft' : (best.end || '')};
    }
    function zaehle24h(V, now) {                                                    // Vorschlaege und Hinweise, die in den letzten 24 h begannen
        var all = ((V && V.ep) || []).concat(Object.keys((V && V.open) || {}).map(function (k) { return V.open[k]; })), n = {vorschlag: 0, hinweis: 0};
        all.forEach(function (ep) { ep.st.forEach(function (s) { if ((s[0] === 'vorschlag' || s[0] === 'hinweis') && s[1] >= now - 24 * 60 * MIN) { n[s[0]]++; } }); });
        return n;
    }

    // ---------------------------------------------------------------- Regelkacheln
    function lineOf(r, prop, now) {
        var n = r.naechste || {};
        if (r.st === 'inaktiv') { return {l: short(r.grund), v: '', f: null}; }
        if (isDaten(r)) { return {l: 'keine HeishaMon-Daten', v: '', f: null}; }
        if (r.st === 'gesperrt') { return {l: LK[n.b] || short(r.grund), v: n.bis ? 'bis ' + hm(n.bis) : (have(n.ist) && have(n.s) ? E.de(n.ist, 0) + ' / ' + E.de(n.s, 0) + (n.u ? ' ' + n.u : '') : ''), f: n.bis || !(have(n.ist) && have(n.s)) ? null : clamp(n.ist / n.s), lock: true}; }
        if ((r.st === 'vorschlag' || r.st === 'hinweis') && prop) { return {l: 'seit ' + hm(prop.ts), v: 'gültig bis ' + hm(prop.bis), f: clamp((now - prop.ts) / Math.max(1, prop.bis - prop.ts))}; }
        if (r.st === 'abgelaufen') { return {l: 'abgelaufen', v: '', f: null}; }
        if (have(n.ist) && have(n.s)) {
            var f = n.op === '<=' ? (n.ist <= n.s ? 1 : (n.ist > 0 ? n.s / n.ist : 0)) : (n.s > 0 ? n.ist / n.s : (n.ist >= n.s ? 1 : 0));
            return {l: n.kz || n.b, v: num2(n.ist, n.s, n.u) + ' / ' + (n.op === '<=' ? '≤ ' : '') + num2(n.s, n.ist, n.u) + (n.u ? ' ' + n.u : ''), f: clamp(f)};
        }
        var miss = (r.bed || []).filter(function (b) { return !b[1]; })[0];
        return {l: miss ? miss[0] : short(r.grund), v: '', f: null};
    }

    // ---------------------------------------------------------------- Karte "Aktueller Vorschlag": Zielwert, Rueckweg, Zustand des Knopfs
    function zielTxt(name, v) {
        if (!have(v)) { return '–'; }
        if (name === 'SetQuietMode') { return 'Quiet ' + v; }
        if (name === 'SetZ1HeatRequestTemperature') { return 'Verschiebung ' + E.sg(v, 0) + ' K'; }
        if (name === 'SetHeatingOffOutdoorTemp') { return 'Heizgrenze ' + E.de(v, 0) + ' °C'; }
        if (name === 'SetHeatingControl') { return v === 0 ? 'Comfort' : (v === 1 ? 'Efficiency' : 'Heizregelung ' + v); }
        return name + ' ' + v;
    }
    // Der Knopf zeigt, was die Pruefkette des Servers (ENGINE.applyRequest) ablehnen wuerde; entscheidend bleibt der Server.
    function knopfOf(p, AP, en, knoten, rel, now) {
        var R = E.RULE[p.rule] || {}, X = E.APPLY, heute = AP.day === E.ymd(now) ? (AP.n || 0) : 0;
        function zu(g) { return {ok: false, text: 'Übernehmen', grund: g}; }
        if (p.art === 'hinweis') { return zu('nur Hinweis, von Hand einstellen'); }
        if (!en) { return zu('gesperrt: Hauptschalter aus'); }
        if (!knoten) { return zu('gesperrt: Sendeknoten deaktiviert'); }
        if (rel.indexOf(p.rule) < 0) { return zu('gesperrt: Regel nicht freigegeben'); }
        if (AP.pending) { return zu('wartet auf Bestätigung der Anlage'); }
        var gP = p.cmd && p.cmd.name ? E.gOfCmd(p.cmd.name) : (p.groesse || R.groesse), a0 = akOf(AP)[gP] || null, fort = E.fortsetzung(a0, p);   // je Groesse eine Uebernahme; dieselbe Regel darf in derselben Richtung fortsetzen
        if (a0 && !fort) { return zu('gesperrt: Übernahme ' + ((E.RULE[a0.rule] || {}).kachel || a0.name) + ' läuft'); }
        if (AP.lastSend && now - AP.lastSend < X.abstandMin * MIN) { return zu('gesperrt bis ' + hm(AP.lastSend + X.abstandMin * MIN) + ' (Abstand ' + X.abstandMin + ' min)'); }
        if (heute >= X.proTag) { return zu('gesperrt: Tageslimit ' + heute + '/' + X.proTag + ' Befehle'); }
        return {ok: true, text: fort ? 'Fortsetzen' : 'Übernehmen', grund: (fort ? 'Fortsetzung, Rückweg auf ' + a0.von + ' · ' : 'frei · ') + 'heute ' + heute + '/' + X.proTag + ' Befehle'};
    }
    function vonTxt(a) { return a.name === 'SetHeatingControl' ? zielTxt(a.name, a.von) : a.von; }       // Ausgangswert in der Statuszeile (Heizregelung als Wort)
    function akOf(AP) {                                                                 // Uebernahmen je Groesse (OPT_apply.ak; aeltere Zustaende: nur aktiv)
        var o = {}; if (AP.ak && typeof AP.ak === 'object') { ['quiet', 'shift', 'hc'].forEach(function (g) { if (AP.ak[g]) { o[g] = AP.ak[g]; } }); }
        else if (AP.aktiv) { o[AP.aktiv.name ? E.gOfCmd(AP.aktiv.name) : (AP.aktiv.groesse || 'quiet')] = AP.aktiv; }
        return o;
    }

    // ---------------------------------------------------------------- Karte "Messwerte & Lernen"
    function copMatrix(TK, tc, now, kw, zq) {                                         // Zeilen = Aussenband, Spalten = vorhandene Kombinationen Modus x Quiet ("?" zaehlt nicht); COP mit Stromkorrektur (kw, E.COP_KORR) bzw. Zaehlerstrom (zq)
        kw = E.copKw({cop: {pelKorrW: kw}});
        var S = E.copSumme(TK, tc, now, kw, zq), bands = [], cols = {}, rows = {}, x0;
        for (x0 = -40; x0 <= 45; x0++) { if (bands.indexOf(E.bandOf(x0)) < 0) { bands.push(E.bandOf(x0)); } }       // Reihenfolge der Baender aus dem Kern (kalt -> warm)
        Object.keys(S).forEach(function (k) {
            var p = k.split('|'); if (p.length !== 3 || (p[0] !== 'Comfort' && p[0] !== 'Efficiency') || !/^[0-3]$/.test(p[1])) { return; }
            var a = S[k]; if (!(a[2] > 0)) { return; }
            cols[p[0] + '|' + p[1]] = 1; (rows[p[2]] = rows[p[2]] || {})[p[0] + '|' + p[1]] = a;
        });
        var sp = Object.keys(cols).sort(function (a, b) { var x = a.split('|'), y = b.split('|'); return x[0] < y[0] ? -1 : (x[0] > y[0] ? 1 : +x[1] - +y[1]); });   // Comfort vor Efficiency, Quiet aufsteigend
        if (!sp.length) { return null; }
        Object.keys(rows).forEach(function (b) { if (bands.indexOf(b) < 0) { bands.push(b); } });
        var zeilen = bands.filter(function (b) { return rows[b]; }).map(function (b) {
            var zellen = sp.map(function (k) {
                var a = rows[b][k]; if (!a) { return null; }
                var cop = a[0] > 0 ? Math.round(a[1] / a[0] * 100) / 100 : null, roh = a[6] > 0 ? a[1] / a[6] : null, x = k.split('|');
                return {cop: cop, v: have(cop) ? E.de(cop, 2) : '–', h: E.de(a[2] / 60, 1) + ' h', grau: a[2] < tc.copMinMin || !have(cop), best: false,
                        title: x[0] + ' Quiet ' + x[1] + ' · ' + b + ' °C: COP ' + (have(cop) ? E.de(cop, 2) : '–') + ' aus ' + Math.round(a[2]) + ' stabilen Minuten (mindestens ' + tc.copMinMin + ')' +
                               (a[3] ? ' · Ø ' + E.de(a[3] / a[2], 0) + ' Hz' : '') + (have(a[4]) ? ' · max ' + E.de(a[4], 0) + ' Hz' : '') + (have(a[5]) ? ' · gehalten ' + E.de(a[5], 0) + ' Hz' : '') + ' · ' + E.de(a[0] / 1000, 1) + ' kWh el / ' + E.de(a[1] / 1000, 1) + ' kWh th · Strom ' + E.korrTxt(kw) + ' (roh COP ' + E.de(roh, 2) + ')'};
            });
            var ok = zellen.filter(function (z) { return z && !z.grau; });
            if (ok.length >= 2) { var mx = Math.max.apply(null, ok.map(function (z) { return z.cop; })); ok.forEach(function (z) { z.best = z.cop === mx; }); }   // bester Wert nur, wenn es etwas zu vergleichen gibt
            return {band: b + ' °C', zellen: zellen};
        });
        return {spalten: sp.map(function (k) { var x = k.split('|'); return x[0] + ' Q' + x[1]; }), zeilen: zeilen, minMin: tc.copMinMin, kw: kw,
                title: 'COP = Wärme ÷ Strom, Strom ' + (zq ? 'vom Zähler (Shelly), Minuten ohne Zähler ' : '') + E.korrTxt(kw) + ': TOP16 untertreibt im Lauf (Pumpe, Lüfter, Elektronik fehlen; Forum 189605, L5 70–90 W unter Shelly); nur Laufminuten, im Stillstand roh'};
    }
    function messBuild(S, now, cfg, plan) {
        var tc = cfg.takt || E.taktCfg(null), TK = S.takt || {}, nl = TK.nl || null, laedt = !!(nl && nl.laeuft);
        var kw = E.copKw(cfg), tk = E.taktKennzahlen(TK, now, tc), hgB = E.heizgrenzeBeob(TK, now), ub = E.uebSumme(S || {}, now, kw), takt;
        if (laedt) {
            var nlT = 'liest quiet-*.csv: ' + (nl.zeilen || 0) + ' Zeilen' + (nl.von ? ' ab ' + dm(nl.von) : '');
            takt = [{k: 'Takt', v: '–', chip: 'lädt', c: 'mute', title: nlT}, {k: 'Läufe 24 h', v: '–', title: nlT}, {k: 'Pausen 24 h', v: '–', title: nlT}];
        } else {
            takt = [{k: 'Takt', v: tk.takt ? 'Takt' : 'ruhig', vc: tk.takt ? 'warn' : 'ok', s: tk.starts24h + ' Starts in 24 h',
                     title: 'Starts 24 h ' + tk.starts24h + ' (' + E.de(tk.startsH, 2) + '/h) · „Takt“ ab mehr als ' + tc.startsTagWarn + ' Starts in 24 h oder mehr als ' + E.de(tc.kurzAnteilWarn * 100, 0) + ' % kurzen Läufen (ab 4 Läufen)'},
                    {k: 'Läufe 24 h', v: String(tk.laeufe), s: (have(tk.mittelLaufMin) ? 'Ø ' + tk.mittelLaufMin + ' min · ' : '') + 'kurz ' + tk.kurz, title: 'kurz = unter ' + tc.kurzMin + ' min'},
                    {k: 'Pausen 24 h', v: String(tk.minutenPausen + tk.bedarfPausen), s: 'unter ' + tc.minutenPauseMin + ' min: ' + tk.minutenPausen, title: 'Minutenpause = unter ' + tc.minutenPauseMin + ' min, sonst Bedarfspause'}];
        }
        takt.push({k: 'Heizgrenze beobachtet', v: hgB ? E.de(hgB.at, 1) + ' °C' : '–', s: hgB ? 'max ' + E.de(hgB.max, 1) + ' °C · ' + hgB.n + ' Läufe' : 'noch kein Lauf ≥ ' + E.HG.laufMin + ' min',
                   title: 'Außentemperatur am Ende von Läufen ≥ ' + E.HG.laufMin + ' min, Mittel der letzten ' + E.HG.tage + ' Tage'});
        // Ueberheizpotenzial bei milder Witterung (ersetzt den stillgelegten Heizgrenze-Hinweis, Review-Paket 13.10.2026)
        takt.push({k: 'Überheizt ab ' + E.UEB.atC + ' °C', v: E.de(ub.el, 2) + ' kWh', vc: ub.el > 0.05 ? 'warn' : '', s: ub.minAlle ? E.de(ub.min, 0) + ' von ' + E.de(ub.minAlle, 0) + ' min' : 'kein Lauf ab ' + E.UEB.atC + ' °C',
                   title: 'Laufenergie (Strom) bei Außentemperatur ≥ ' + E.UEB.atC + ' °C, während ALLE Räume über ihrer Bandmitte lagen, letzte ' + E.UEB.tage + ' Tage: ' + E.de(ub.el, 2) + ' kWh Strom (' + E.korrTxt(kw) + ', roh ' + E.de(ub.elRoh, 2) + ' kWh), ' + E.de(ub.th, 1) + ' kWh Wärme, ' + ub.min + ' min; ' +
                          'Laufenergie ab ' + E.UEB.atC + ' °C insgesamt ' + E.de(ub.elAlle, 2) + ' kWh in ' + ub.minAlle + ' min' + (ub.minOhne ? ' (davon ' + ub.minOhne + ' min ohne Raumwerte)' : '') + '. Nur diese Energie wäre mit einer niedrigeren Heizgrenze eingespart, ohne dass ein Raum unter seine Bandmitte fällt (echtes Überheizpotenzial; der Heizgrenze-Hinweis ist stillgelegt)'});
        var hl = E.hochlaufSumme(S || {}), hz0 = ((cfg.rules || E.defaults().rules).quiet_strecken || {}).hzTakt;        // Hochlauf nach dem Start: nur Kennzahl (Nutzer vorlaeufig 13.10.)
        takt.push({k: 'Hochlauf nach Start', v: (hl.Comfort[0] + hl.Efficiency[0]) + ' min', s: 'C ' + hl.Comfort[0] + ' min · E ' + hl.Efficiency[0] + ' min · ' + (hl.Comfort[1] + hl.Efficiency[1]) + ' Starts',
                   title: 'Minuten mit mindestens ' + hz0 + ' Hz in den ersten ' + E.HL.min + ' Laufminuten, ' + E.HL.tage + ' Tage: Comfort ' + hl.Comfort[0] + ' min bei ' + hl.Comfort[1] + ' Starts, Efficiency ' + hl.Efficiency[0] + ' min bei ' + hl.Efficiency[1] + ' Starts. Der Hochlauf nach dem Start wird nicht gedeckelt, nur gemessen (Nutzer vorläufig, 13.10.). ' +
                          'Befund 07.–13.10. (ersetzt die gestrichene Messaufgabe Comfort/Efficiency): Comfort fährt nach dem Start sofort auf 30–35 Hz, Efficiency bleibt bei 16–17 Hz und geht erst ab Laufminute 39–46 zeitweise auf 21–26 Hz; ein Wechsel im Lauf hebt die Pumpe in ≤ 1 min von 1750 auf 2850–2900 U/min'});
        // Winterpaket 16.10.2026: COP korrigiert um Abtauen (Waerme beim Abtauen und Wiederaufheizen ist keine Nutzwaerme; der interne Zaehler bucht Abtauwaerme positiv)
        var AK = laedt ? null : E.abtauKennzahl(TK, tc, now, kw), ag = AK && AK.alle ? AK.alle : null, akB = AK ? Object.keys(AK).filter(function (b) { return b !== 'alle' && AK[b].n > 0; }) : [];
        takt.push({k: 'COP mit Abtau-Abzug', v: ag && ag.n ? E.de(ag.copMit, 2) : '–', vc: ag && ag.n && ag.abzug > 0.1 ? 'warn' : '', s: laedt ? 'lädt' : (ag && ag.n ? 'ohne Abtauen ' + E.de(ag.copOhne, 2) + ' · ' + ag.n + ' Abtauungen' : 'noch keine Abtauung'),
                   title: 'COP korrigiert um Abtauen = Wärme der Laufminuten ohne Abtauen und Wiederaufheizen ÷ Strom aller Laufminuten (Strom ' + E.korrTxt(kw) + ', letzte ' + tc.copTage + ' Tage, ohne Warmwasser). Wärme beim Abtauen und beim Wiederaufheizen danach (bis der Vorlauf wieder ' + E.de(E.ABZ.wdK, 1) + ' K unter dem Wert vor dem Abtauen liegt, höchstens ' + E.ABZ.wdMaxMin + ' min) ist keine Nutzwärme; der interne Zähler bucht Abtauwärme sogar positiv (Forum 4074654, 4752841). Erwartet an feuchten Tagen 0…2 °C: −5…−15 % (je Abtauung 0,3–1,6 kWh, 3810731, 4076731)' +
                          (akB.length ? ' · je Außenband: ' + akB.map(function (b) { var a = AK[b]; return b + ' °C: ' + a.n + ' Abtauungen, COP ' + E.de(a.copOhne, 2) + ' → ' + E.de(a.copMit, 2) + ' (−' + E.de((a.abzug || 0) * 100, 0) + ' %), Wiederaufheizen ' + E.de(a.wdKWh, 1) + ' kWh in ' + a.minWd + ' min, Abtauen ' + a.minAb + ' min'; }).join(' · ') : ' · bisher keine Abtauung')});
        var ml = laedt ? [] : E.mindestLeistung(TK, tc).map(function (b) {
            return {band: E.de(b[0], 0) + '…' + E.de(b[0] + E.TAKT.binK, 0) + ' °C', v: E.de(b[3] / 1000, 1) + ' kW',
                    title: E.de(b[0], 0) + '…' + E.de(b[0] + E.TAKT.binK, 0) + ' °C: 10-%-Quantil ' + E.de(b[1] / 1000, 2) + ' kW, laufendes Minimum von warm nach kalt ' + E.de(b[3] / 1000, 2) + ' kW, ' + b[2] + ' stabile Minuten'};
        });
        // Lernen: Wirkzeit, Heizkurven-Bias (Kern) und Gebaeudemodell, Lern-Gate, Drift (Waermefahrplan, OPT_plan)
        var LG = S.lag && S.lag.res, puf = (S.lag && S.lag.o) ? S.lag.o.length : 0, pufN = Math.round(E.LAG.fensterMin / E.LAG.stepMin) + 2;
        var wz = function (x, k) {                                                     // Kennzahl + kurzer Status-Chip, Einzelheiten im Tooltip
            var n = x ? x.n : 0, t = 'Sollsprung ≥ ' + E.LAG.sollK + ' K bis zur halben Raumreaktion im ' + E.de(E.LAG.fensterMin / 60, 0) + '-h-Fenster, Median aus mindestens ' + E.LAG.minEreignisse + ' Ereignissen · Puffer ' + puf + ' von ' + pufN + ' Proben (15 min; fehlt ein Raumwert, beginnt er neu)';
            return x && have(x.min) ? {k: k, v: E.de(x.min, 0) + ' min', chip: 'gemessen', c: 'ok', s: n + ' Ereignisse', title: t} : {k: k, v: '–', chip: 'sammelt', c: 'mute', s: n + '/' + E.LAG.minEreignisse + ' Ereignisse', title: t};
        };
        var K = S.kb || null, kb = K && have(K.bias)
            ? {k: 'Heizkurven-Bias', v: E.sg(K.bias, 1) + ' K', chip: K.bias < 0 ? 'Absenkung' : 'sammelt', c: K.bias < 0 ? 'ok' : 'mute', s: K.bias < 0 ? K.resets + ' Rücksetzungen' : Math.min(K.tage, E.KB.tage) + '/' + E.KB.tage + ' Tage',
               title: 'Tage in Folge mit ≥ ' + E.de(E.KB.luftK, 1) + ' K Luft in allen Räumen: ' + K.tage + ' von ' + E.KB.tage + ' · Rücksetzungen ' + K.resets + ' · ausgewertet ' + (K.tageGesamt || 0) + ' Tage' + (have(K.luft) ? ' · knappste Luft heute ' + E.sg(K.luft, 1) + ' K' : '') + ' · nur Anzeige'}
            : {k: 'Heizkurven-Bias', v: '–', chip: 'keine Daten', c: 'mute'};
        var M = (plan && plan.model) || null, LN = (plan && plan.lern) || null, lern = [];
        lern.push(M ? {k: 'Gebäudemodell', v: (M.n || 0) + '/' + (M.minDays || 10) + ' Tage', chip: M.gate ? (M.aktiv ? 'aktiv' : 'Gate offen') : 'Gate zu', c: M.gate ? 'ok' : 'mute', title: (M.why || []).join(' · ')}
                    : {k: 'Gebäudemodell', v: '–', chip: 'keine Daten', c: 'mute'});
        if (LN) {
            var dr = LN.drift || {}, an = dr.upAn ? 'Mehrbedarf' : (dr.dnAn ? 'Minderbedarf' : (dr.n ? 'ruhig' : '–'));
            lern.push({k: 'Lern-Gate heute', v: LN.heute ? 'gesperrt' : 'frei', vc: LN.heute ? 'warn' : 'ok', s: (LN.verw || 0) + ' Tage verworfen',
                       title: (LN.heute ? 'heute gesperrt: ' + LN.heuteTxt : 'heute frei') + (LN.verw ? ' · verworfen: ' + LN.verwTxt : '')});
            lern.push({k: 'Bedarfsmodell Drift', v: an, vc: (dr.upAn || dr.dnAn) ? 'warn' : (dr.n ? 'ok' : ''), s: dr.n ? 'CUSUM ' + E.de(Math.max(dr.up || 0, dr.dn || 0), 1) + ' von ' + E.de(dr.h, 0) + ' · ' + dr.n + ' Tage' : 'noch kein A/B-Tag',
                       title: 'Mehrbedarf ' + E.de(dr.up || 0, 1) + ' · Minderbedarf ' + E.de(dr.dn || 0, 1) + ' (Alarm ab ' + E.de(dr.h, 0) + ')' + (LN.rueckfall ? ' · Kandidat zurückgenommen, gesperrt bis ' + dm(LN.rueckfall.bis) : '') + (LN.rb ? ' · Rückfall-CUSUM ' + E.de(LN.rb.s, 1) + ' von ' + E.de(LN.rb.h, 0) : '')});
        } else {
            lern.push({k: 'Lern-Gate heute', v: '–', chip: 'keine Daten', c: 'mute'}, {k: 'Bedarfsmodell Drift', v: '–', chip: 'keine Daten', c: 'mute'});
        }
        lern.push(wz(LG && LG.auf, 'Wirkzeit Raum ↑'), wz(LG && LG.ab, 'Wirkzeit Raum ↓'), kb);
        return {takt: takt, ml: ml, mlLeer: laedt ? 'lädt' : 'sammelt', cop: laedt ? null : copMatrix(TK, tc, now, kw, E.zqOf(cfg)), lern: lern, raum: raumKacheln(S, now, cfg)};
    }
    // ---------------------------------------------------------------- Karte "COP: Ziel und Ist" (cop-ziel 17.10.2026): Ist gegen Ziel je letzter Stunde / heute / gestern, Posten, Gütegrad-Stand
    function chipDiff(d) { return !have(d) ? {t: '–', c: 'mute'} : (d <= 5 ? {t: (d > 0 ? '−' : '+') + E.de(Math.abs(d), 1) + ' %', c: 'ok'} : (d <= 15 ? {t: '−' + E.de(d, 1) + ' %', c: 'warn'} : {t: '−' + E.de(d, 1) + ' %', c: 'bad'})); }
    function tsOfIso(s) { var m = /^(\d{4})-(\d\d)-(\d\d)[ T](\d\d):(\d\d)/.exec(String(s || '')); return m ? new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]).getTime() : null; }
    function copBuild(S, now, cfg) {
        var Z = E.copZielSumme(S || {}, now), P = E.czParam(cfg), kw = E.copKw(cfg), h0 = new Date(now - 60 * MIN).getHours();
        var strom = function (A) { var q = A ? A.quelle || {} : {}, z = q.zaehler || 0, h = q.heishamon || 0; return z && !h ? 'Zähler' : (z ? 'Zähler ' + Math.round(100 * z / (z + h)) + ' % der Minuten' : 'TOP16 + ' + E.de(kw, 0) + ' W'); };
        var tip = function (A, name) {
            if (!A) { return name + ': keine Daten'; }
            return name + ': Wärme ' + E.de(A.q, 2) + ' kWh, Strom ' + E.de(A.e, 2) + ' kWh (' + strom(A) + '), Strom bei Ziel-COP ' + E.de(A.ez, 2) + ' kWh · ' + A.lauf + ' Laufminuten, ' + A.starts + ' Starts, ' + A.abtauungen + ' Abtauungen' +
                   (A.min.stand ? ', Stillstand ' + A.min.stand + ' min' : '') + (A.eWW ? ' · Warmwasser ' + E.de(A.eWW, 2) + ' kWh (nicht enthalten)' : '') + (A.eHS ? ' · Heizstab ' + E.de(A.eHS, 2) + ' kWh (nicht enthalten)' : '') +
                   (A.rueckfall ? ' · ' + A.rueckfall + ' min Rückfall auf HeishaMon (Zähler älter als ' + E.CZ.zMaxAlterMin + ' min)' : '') + (A.nZ ? ' · Zähler ' + E.de(A.eZ, 2) + ' kWh gegen TOP16 + ' + E.de(kw, 0) + ' W ' + E.de(A.eHMz, 2) + ' kWh in ' + A.nZ + ' min' : '');
        };
        var kpi = function (A, k) {
            var c = chipDiff(A ? A.diff : null);
            return {k: k, v: A && have(A.cist) ? E.de(A.cist, 2) + ' / ' + E.de(A.cz, 2) : '–', s: 'Ist / Ziel', chip: A && have(A.diff) ? c.t : null, c: c.c, title: tip(A, k) + ' · Ziel = Gütegrad × Carnot(Soll-Vorlauf, Außen) × Abtau- × Frequenzfaktor; Differenz bis 5 % ok, bis 15 % Warnung'};
        };
        var spalten = [['Letzte Stunde', Z.stunde], ['Heute', Z.heute], ['Gestern', Z.gestern]], zeilen = [];
        E.CZ_POSTEN.forEach(function (x) {
            var zellen = spalten.map(function (sp) { var A = sp[1], p = A ? A.posten.filter(function (y) { return y.id === x[0]; })[0] : null; return p ? {kwh: p.kwh, pct: p.pct, cop: p.cop} : null; });
            var rest = x[0] === 'rest', zeig = rest || zellen.some(function (z) { return z && z.kwh > 0.004; });
            if (!zeig) { return; }
            var warn = rest && zellen.some(function (z) { return z && have(z.pct) && Math.abs(z.pct) > 5; });
            var extra = x[0] === 'vl' && Z.heute ? ' · heute über Soll ' + E.de(Z.heute.vlPlus, 2) + ' kWh, unter Soll ' + E.de(Z.heute.vlMinus, 2) + ' kWh' : (x[0] === 'abtau' && Z.heute ? ' · heute Abtauen ' + E.de(Z.heute.abIst, 2) + ' kWh, im Ziel erwartet ' + E.de(Z.heute.abErw, 2) + ' kWh' : '');
            zeilen.push({name: x[1], warn: warn, title: E.CZ_HERKUNFT[x[0]] + extra, zellen: zellen.map(function (z, i) {
                return !z || (!rest && z.kwh <= 0.004) ? {v: '–', p: ''} : {v: E.de(z.kwh, 2), p: E.de(z.pct, 1) + ' %', t: spalten[i][0] + ': ' + E.de(z.kwh, 2) + ' kWh = ' + E.de(z.pct, 1) + ' % des Stroms, ' + E.sg(-z.cop, 2) + ' COP-Punkte'};
            })});
        });
        var et = E.CZ.hzBins, etaTs = tsOfIso(P.stand), alterH = etaTs ? (now - etaTs) / 3600000 : null;
        var etaTxt = E.KF.baender.map(function (b) { return E.de(P.eta[b[2]], 2); }).join(' · ');                                       // je Band < 4 / 4…8 / 8…11 / ≥ 11 °C (Untertext)
        var eta = {k: 'Gütegrad η', v: etaTxt, chip: etaTs ? (alterH <= 26 ? 'nachts kalibriert' : 'veraltet') : 'Startwerte', c: etaTs ? (alterH <= 26 ? 'ok' : 'warn') : 'mute',
                   s: '< 4 · 4…8 · 8…11 · ≥ 11 °C · ' + (etaTs ? 'Stand ' + dm(etaTs) + ' ' + hm(etaTs) + ', ' + (alterH < 48 ? E.de(alterH, 0) + ' h alt' : E.de(alterH / 24, 0) + ' Tage alt') : 'cop_physik, dT_verd ' + E.de(E.CZ.dTverd, 1) + ' K'),
                   title: 'dT_verd je Band ' + E.KF.baender.map(function (b) { return b[2] + ' °C ' + E.de(P.dT[b[2]], 1) + ' K'; }).join(' · ') + ' (' + P.herkunft.dT + ') · Spreizung je Band ' + E.KF.baender.map(function (b) { return E.de(P.spr[b[2]], 2); }).join('/') + ' K · Frequenzfaktor ' +
                          et.map(function (b) { return b[0] + '–' + b[1] + ' Hz ' + E.de(E.czFreq(P, b[0] === 16 ? 16 : (b[0] + Math.min(b[1], 60)) / 2), 3); }).join(', ') + ' (' + P.herkunft.freq + ') · Abtauen aMax ' + E.de(P.aMax * 100, 0) + ' % (' + P.herkunft.abtau + ') · Sonne +1…+2 K (Annahme)' +
                          (Z.heute && Z.heute.sonne.min ? ' · Rest heute in Sonnenminuten ' + E.de(Z.heute.sonne.rest, 1) + ' % (' + Z.heute.sonne.min + ' min), ohne Sonne ' + E.de(Z.heute.ohneSonne.rest, 1) + ' %' : '')};
        var L = Z.letzte, zq = E.zqOf(cfg), quelle = {k: 'Strom', v: zq ? (L && L.rueckfall ? 'HeishaMon (Rückfall)' : 'Zähler') : 'TOP16 + ' + E.de(kw, 0) + ' W', chip: zq ? (L && L.rueckfall ? 'Zähler fehlt' : 'Zähler') : 'HeishaMon', c: zq ? (L && L.rueckfall ? 'bad' : 'ok') : 'mute',
                      s: L && have(L.cz) ? 'jetzt Ziel ' + E.de(L.cz, 2) + (have(L.cist) ? ' · Ist ' + E.de(L.cist, 2) : '') : (L ? ({stand: 'Stillstand', ww: 'Warmwasser', heizstab: 'Heizstab', abtau: 'Abtauen', wieder: 'Wiederaufheizen', keine: 'keine Daten'}[L.art] || L.art) : '–'),
                      title: zq ? 'Strom vom Zähler (OPT_cfg.zaehler.quelle = zaehler); ist der Zähler älter als ' + E.CZ.zMaxAlterMin + ' min, rechnet die Karte mit TOP16 + ' + E.de(kw, 0) + ' W' : 'Strom = TOP16 (Heat_Energy_Consumption) + ' + E.de(kw, 0) + ' W im Lauf, roh im Stillstand (Umschalten auf den Zähler: Daten & Güte, Stromzähler)'};
        return {kpi: [kpi(Z.stunde, 'Letzte Stunde ' + p2(h0) + '–' + p2((h0 + 1) % 24) + ' Uhr'), kpi(Z.heute, 'Heute'), kpi(Z.gestern, 'Gestern')], spalten: spalten.map(function (s) { return s[0]; }), zeilen: zeilen, info: [eta, quelle],
                leer: !Z.heute && !Z.gestern && !Z.stunde};
    }
    // Raeume und Waechter (14.10.2026): Raumlage des Raumeinflusses v3, Waermeverteilung, Kurvenform, Vergleich Phase 2, Startschwelle, Mindestfrequenz, Stoerung, Dornroeschenschlaf
    function raumKacheln(S, now, cfg) {
        S = S || {}; var R3 = S.raum3 || {}, LA = R3.lage || null, H = S.hw || {}, out = [], c = (cfg.rules || E.defaults().rules).raum_offset || E.defaults().rules.raum_offset;
        var dirT = LA && have(LA.dir) ? (LA.dir > 0 ? 'Bedarf +1 K' : (LA.dir < 0 ? 'Überschuss −1 K' : 'im Band')) : '–';
        var hdb = H.dauerbedarf || {}, son = LA && Array.isArray(LA.sonne) && LA.sonne.length ? LA.sonne : null;   // Paket 2: Dauerbedarf (Frist ruhte 24 h), Sonnenfenster in der Sonne
        out.push({k: 'Raumlage (v' + E.RULE.raum_offset.ver + ')', v: hdb.an ? 'Kurve prüfen' : dirT, vc: hdb.an || (LA && LA.dir) ? 'warn' : (LA && LA.dir === 0 ? 'ok' : ''),
                  s: (LA && have(LA.reserve) ? 'Reserve ' + E.de(LA.reserve, 1) + ' K · Mitte ' + E.sg(LA.mitte, 1) + ' K' : '') + (son ? ' · Sonne: ' + son.join(', ') : ''),
                  title: (hdb.an ? hdb.txt + ' · ' : '') + (LA ? LA.code : 'noch keine Raumlage') + ' · Entscheidung direkt aus den Räumen (Band, geglätteter Wert, Verlauf, Lüften); Haltezeit ' + c.stabilMin + ' min; Raum mit Sonnenfenster in der Sonne kein Überschuss; Frist von +1 K ruht bei Dauerbedarf (höchstens ' + E.de(c.dauerMaxMin / 60, 0) + ' h)'});
        var hv = H.verteilung || {};
        out.push({k: 'Wärmeverteilung', v: hv.an ? 'Hinweis' : 'ok', vc: hv.an ? 'warn' : 'ok', s: (hv.n || 0) + (hv.n === 1 ? ' Episode' : ' Episoden') + (hv.seit ? ' · zuletzt ' + dm(hv.seit) : ''),
                  title: hv.an ? hv.txt : 'Ein Raum über Maximum und einer unter Minimum, 30 min am Stück: Hinweis „hydraulischer Abgleich/Thermostatventile“ statt Verschiebung (Regel-Review RE-8)' + (hv.txt ? ' · zuletzt: ' + hv.txt : '')});
        var KF = E.kurvenform(S, cfg), kb = KF.baender.map(function (x) { return x.band + ' ' + E.de((have(x.abw) ? x.abw : x.ueber) * 100, 0) + ' %'; });
        out.push({k: 'Kurvenform', v: KF.hinweis ? ({'1': 'anheben?', '2': 'prüfen'}[KF.dir] || 'senken?') : (KF.baender.length ? 'passt' : '–'), vc: KF.hinweis ? 'warn' : '', s: kb.length ? 'Überschuss/−1 K ' + kb.join(' · ') : 'sammelt',
                  title: (KF.hinweis || 'kein Hinweis') + (KF.info ? ' · ' + KF.info : '') + ' · je Außenband (7 Tage, nur mit allen Räumen): ' + KF.baender.map(function (x) { return x.band + ' °C: ' + x.min + ' min, Überschuss ' + E.de(x.ueber * 100, 0) + ' %, Überschuss oder −1 K ' + E.de((x.abw || 0) * 100, 0) + ' %, Bedarf ' + E.de(x.bedarf * 100, 0) + ' %, Reserve Ø ' + E.de(x.reserve, 1) + ' K, Mitte Ø ' + E.sg(x.mitte, 1) + ' K'; }).join('; ') + (KF.sig ? ' · Heizkurve ' + KF.sig + ' seit ' + dm(KF.seit) : '')});
        var LB = S.lambda;                                                          // Lambda-Eingang (05.11.2026): nur mit Werten, sonst keine Kacheln
        if (LB && have(LB.at)) { out.push({k: 'Gewichtete Außentemp.', v: E.de(LB.at, 1) + ' °C', s: 'Korrektur ' + E.sg(LB.korr, 1) + ' K · ' + ({warming: 'wärmer', cooling: 'kälter', stable: 'stabil'}[LB.mode] || LB.mode || '–'),
                  title: 'predictive-heating: Fühlerwert der WP und OWM-Tagesmittel heute/morgen gewichtet 4/2/1 (Vorbild: Lambda-Wärmepumpen); nur Vergleich zur Vorausschau v5, kein Befehl'}); }
        if (LB && have(LB.shift)) { out.push({k: 'Kurve gelernt', v: E.sg(LB.shift, 2) + ' K', vc: Math.abs(LB.shift) >= E.LAMBDA.hinweisK ? 'warn' : '', s: have(LB.err) ? 'Räume Ø ' + E.sg(-LB.err, 1) + ' K zur Bandmitte' : 'lernt nicht (keine Räume)',
                  title: 'adaptive-curve: lernt aus dem Mittel der aktiven Räume ohne eigene Nachheizung gegen die Bandmitte (Totband 0,3 K, 0,0002 K je K und Minute, höchstens ±3 K, nur unter 15 °C außen und ohne eigene Verschiebung). Ab ±' + E.de(E.LAMBDA.hinweisK, 1) + ' K Hinweis in „Kurvenform“, kein Befehl'}); }
        var P2 = E.p2Summe(S);
        out.push({k: 'Phase 2 (Vergleich)', v: have(P2.anteil) ? E.de(P2.anteil * 100, 0) + ' % gleich' : '–', s: P2.min ? P2.min + ' min · anders ' + P2.anders + ' · nur v3 ' + P2.nurV3 : 'keine Daten',
                  title: 'Raumvorschlag der Phase 2 nur noch als Vergleich: Minuten, in denen seine Richtung mit der Raumlage v3 übereinstimmt (7 Tage); „nur v3“: v3 will ändern, Phase 2 nicht; „anders“: Phase 2 will ändern, v3 nicht oder in Gegenrichtung'});
        var SM = E.startModell(S, now);
        out.push({k: 'Startschwelle', v: SM.modell === 'rl' ? 'RL −3 K' : 'Soll −3,25 K', s: 'Verzug ~' + E.de(SM.verzug, 0) + ' min · ' + SM.n + ' Pausen',
                  title: 'Start, sobald der Vorlauf die Schwelle erreicht, plus Verzug. Soll-Modell: Vorlauf ≤ Soll −3,25 K (Fehler ' + (have(SM.maeSoll) ? E.de(SM.maeSoll, 1) + ' min' : '–') + '); Forum-Modell: Vorlauf < Rücklauf beim Abschalten −3 K (Fehler ' + (have(SM.maeRl) ? E.de(SM.maeRl, 1) + ' min' : '–') + '). Quelle: ' + SM.quelle + '. Messung 07.–13.10.: Soll-Modell 1,8 min, RL-Regel 24,6 min Fehler (14 Pausen)'});
        var mt = E.MINHZ.filter(function (x) { return x.atBis < 100; }).map(function (x) { return '≤ ' + x.atBis + ' °C ' + x.hz + ' Hz'; }), mlern = Object.keys((S.takt && S.takt.hzB) || {}).length;
        out.push({k: 'Mindestfrequenz', v: '16 Hz', s: mt.join(' · '), title: 'Mindestfrequenz je Außentemperatur (Fühlerwert der WP): Tabelle aus dem Forum 189605 (L5: ab −4 °C 25 Hz, ab −10 °C 35 Hz, auch mit Flüstermodus), gelernte Werte haben Vorrang (' + mlern + ' Bänder mit Daten). Wirkt auf Quiet-Deckel, Kälte-Vorsorge, Effizienz-Deckel und Mindestleistung'});
        var hs = H.stoerung || {}, hd = H.dornroeschen || {};
        out.push({k: 'Störung (TOP44)', v: hs.an ? 'Fehler' : 'keine', vc: hs.an ? 'bad' : 'ok', s: hs.n ? hs.n + ' × seit Start' : '', title: hs.an ? hs.txt : 'HeishaMon Error: bei einem Fehlercode (z. B. H23) Alarm, keine Vorschläge, keine Übernahme' + (hs.txt ? ' · zuletzt: ' + hs.txt : '')});
        out.push({k: 'Dornröschenschlaf', v: hd.an ? 'Hinweis' : 'ruhig', vc: hd.an ? 'warn' : 'ok', s: (hd.n || 0) + ' Hinweise' + (hd.seit ? ' · zuletzt ' + dm(hd.seit) : ''), title: hd.an ? hd.txt : 'Verdichter steht ≥ ' + E.HW.dornPauseMin + ' min in der Pause, obwohl die Startschwelle seit ≥ ' + E.HW.dornUeberMin + ' min erreicht ist: nur Hinweis (Sollsprung +2/+3 K von Hand startet sofort)' + (hd.txt ? ' · zuletzt: ' + hd.txt : '')});
        return out;
    }

    // ---------------------------------------------------------------- alle Karten
    // o = {now, last: {t, res, prop, anl}, S, V, AP (OPT_apply), enabled, cfg, plan (OPT_plan)}
    function build(o) {
        var now = o.now, L = o.last, S = o.S, AP = o.AP || {}, en = o.enabled === true, knoten = AP.knoten !== false, rel = Array.isArray(AP.rules) ? AP.rules : [], cfg = o.cfg || E.defaults();
        var p = L.prop, verw = !!(p && Array.isArray(AP.verworfen) && AP.verworfen.indexOf(p.id) >= 0), heute = AP.day === E.ymd(now) ? (AP.n || 0) : 0;
        // Statuszeile
        var st = [], born = S.born || 0, anl = born + cfg.locks.warmupMin * MIN, A = L.anl || {};
        if (now - L.t > 3 * MIN) { st.push({t: 'Maschine rechnet nicht · Stand ' + hm(L.t), c: 'bad'}); }
        else if (L.res.some(isDaten)) { st.push({t: 'keine HeishaMon-Daten', c: 'bad'}); }
        else if (L.t < anl) { st.push({t: 'Anlaufsperre bis ' + hm(anl), c: 'warn'}); }
        else { st.push({t: 'Maschine läuft · ' + hm(L.t), c: 'ok'}); }
        if (A.z === 'lauf') { st.push({t: 'Lauf ' + dur(A.lauf) + ' · ' + E.de(A.hz, 0) + ' Hz · Quiet ' + (have(A.q) ? A.q : '–') + ' · Vorlauf ' + E.sg(have(A.vlR) ? -A.vlR : null, 1) + ' K', c: 'mute'}); }
        else if (A.z === 'pause' || A.z === 'heizgrenze') { st.push({t: (A.z === 'pause' ? 'Pause' : 'Heizgrenze-Aus') + ' · Quiet ' + (have(A.q) ? A.q : '–'), c: 'mute'}); }
        if (AP.pending) { st.push({t: 'Befehl ' + hm(AP.pending.ts) + ' gesendet · wartet auf Bestätigung', c: 'warn'}); }
        var akL = akOf(AP);
        ['quiet', 'shift', 'hc'].forEach(function (g) { var a = akL[g]; if (a && !(AP.pending && (AP.pending.g || E.gOfCmd(AP.pending.name)) === g)) { st.push({t: 'Übernommen ' + hm(a.ts) + ': ' + zielTxt(a.name, a.value) + (a.einmal ? ' · Normalzustand' : (a.bis ? ' · zurück auf ' + vonTxt(a) + ' um ' + hm(a.bis) : ' · zurück auf ' + vonTxt(a))), c: a.rueckFehl ? 'bad' : (a.bestaetigt ? 'ok' : 'warn')}); } });
        if (!en) { st.push({t: 'Übernahme gesperrt', c: 'lock'}); }
        else if (!knoten) { st.push({t: 'Übernahme gesperrt: Sendeknoten deaktiviert', c: 'lock'}); }
        else { st.push({t: rel.length ? 'Übernahme frei: ' + rel.map(function (x) { return (E.RULE[x] && E.RULE[x].kachel) || x; }).join(', ') + (Array.isArray(AP.auto) && AP.auto.length ? ' · selbsttätig ab 0 K: ' + AP.auto.map(function (x) { return (E.RULE[x] && E.RULE[x].kachel) || x; }).join(', ') + (AP.hand && now - AP.hand < E.APPLY.handPauseMin * 60000 ? ' (Pause bis ' + E.hhmm(AP.hand + E.APPLY.handPauseMin * 60000) + ')' : '') : '') + ' · heute ' + heute + '/' + E.APPLY.proTag : 'Übernahme frei: keine Regel', c: rel.length ? 'ok' : 'mute'}); }
        var alInfo = AP.alarm && (AP.alarm.stufe === 'info' || / wurde von außen auf /.test(AP.alarm.text));   // fremde Aenderung = Betrieb, kein Fehler (alter Zustand ohne stufe: am Text erkannt)
        if (AP.alarm && !(alInfo && now - AP.alarm.ts > 12 * 60 * MIN)) { st.push({t: AP.alarm.text, c: alInfo ? 'mute' : 'bad'}); }
        if (verw) { st.push({t: 'verworfen: ' + p.was, c: 'mute'}); }
        var card = {status: st, prop: null, knopf: {ok: false, text: 'Übernehmen', grund: 'kein Vorschlag'}, reset: Object.keys(akL).length > 0, enabled: en, verworfen: verw ? p.id : null, leer: null};
        if (p && !verw) {
            var R = E.RULE[p.rule] || {}, cr = cfg.rules[p.rule] || {}, hinweis = p.art === 'hinweis', von = zielTxt(p.cmd.name, p.von), maxD = have(p.maxDauerMin) ? p.maxDauerMin : cr.maxDauerMin;
            var a0 = akL[E.gOfCmd(p.cmd.name)], fort = E.fortsetzung(a0, p);                                    // zweiter Schritt: Ausgangswert und (Heizkurve) Frist des ersten
            if (fort) { von = zielTxt(p.cmd.name, a0.von); }
            card.prop = {id: p.id, sum: p.sum, rule: p.rule, name: R.kurz || p.rule, c: COL[p.rule] || '#1976d2', hinweis: hinweis, was: p.was, warum: p.warum,
                         befehl: p.cmd.name + ' = ' + p.cmd.value, ziel: zielTxt(p.cmd.name, p.cmd.value) + (have(p.von) ? ' (jetzt ' + zielTxt(p.cmd.name, p.von) + ')' : ''),
                         seit: hm(p.ts), bis: hm(p.bis), erwartung: ohneKlammern(p.erwartung), erwartungLang: p.erwartung,
                         rueck: hinweis ? 'von Hand (Saisoneinstellung)' : (p.einmal ? 'keiner: ' + zielTxt(p.cmd.name, p.cmd.value) + ' ist der Normalzustand' : (have(maxD) ? 'automatisch zurück auf ' + von + (fort && a0.bis && E.WHITELIST[p.cmd.name].heizkurve ? ', spätestens um ' + hm(a0.bis) : ', spätestens nach ' + E.de(maxD / 60, 0) + ' h') : 'kein automatischer · „Zurücksetzen“ stellt ' + von + ' wieder her')),
                         rueckweg: p.rueckweg};
            card.knopf = knopfOf(p, AP, en, knoten, rel, now);
        } else {
            var z24 = zaehle24h(o.V || {}, now);
            card.leer = {letzter: letzterVorschlag(o.V || {}), h24: z24.vorschlag + (z24.vorschlag === 1 ? ' Vorschlag' : ' Vorschläge') + ' · ' + z24.hinweis + (z24.hinweis === 1 ? ' Hinweis' : ' Hinweise'),
                         uebernahme: !en ? 'gesperrt · Hauptschalter aus (apply.json)' : (!knoten ? 'gesperrt · Sendeknoten deaktiviert' :
                                     (rel.length ? 'frei für ' + rel.map(function (x) { return (E.RULE[x] && E.RULE[x].kachel) || x; }).join(', ') : 'frei, aber keine Regel freigegeben') + ' · heute ' + heute + '/' + E.APPLY.proTag + ' Befehle'), lock: !en || !knoten};
        }
        // Regelkacheln
        var rules = L.res.map(function (r) {
            var R = E.RULE[r.id] || {}, pr = S.rules && S.rules[r.id] ? S.rules[r.id].prop : null, dat = isDaten(r);
            return {id: r.id, name: R.kachel || R.kurz || r.id, c: COL[r.id] || '#607d8b', st: r.st, chip: dat ? 'keine Daten' : (CHIP[r.st] || r.st), cls: dat ? 'bad' : (CLS[r.st] || 'mute'),
                    bed: r.st === 'inaktiv' || dat ? [] : (r.bed || []), line: lineOf(r, pr, now), grund: r.st === 'vorschlag' || r.st === 'hinweis' ? '' : r.grund};   // Begruendung des Vorschlags nur in Karte 1
        });
        // Punkte
        var sv = (S.sc && S.sc.sv) || E.SCORE_VER, rep = E.report(S, sv);
        var hist = ((S.sc && S.sc.hist) || []).filter(function (h) { return h[0] >= now - 30 * 24 * 60 * MIN && (h[3] || 1) === sv; });   // nur die aktuelle Bewertungsversion
        var t0 = hist.length ? Math.min(hist[0][0] - 60 * MIN, now - 24 * 60 * MIN) : now - 7 * 24 * 60 * MIN;
        var series = E.RULES.filter(function (R) { return sv < 4 || R.art !== 'hinweis'; }).map(function (R) {   // ab v4: Hinweise ohne Punkte, nicht im Diagramm
            var pts = hist.filter(function (h) { return h[1] === R.id; }).map(function (h) { return [h[0], h[2]]; });
            if (pts.length) { pts.unshift([t0, 0]); pts.push([now, pts[pts.length - 1][1]]); }
            return {id: R.id, n: R.kurz, c: COL[R.id], d: pts};
        }).filter(function (x) { return x.d.length; });
        var tiles = rep.map(function (r) {
            var sub = r.faelle ? r.faelle + ' ' + (r.faelle === 1 ? 'Fall' : 'Fälle') + ' · ' + r.treffer + ' Treffer · ' + r.fehlalarm + ' Fehlalarm' : 'noch kein Fall', more = [];
            if (r.trefferNeutral) { more.push('davon ' + r.trefferNeutral + ' Treffer neutral (Basisrate ≥ Prognose)'); }     // v5: Treffer bei hoher Basisrate 0 Punkte
            if (r.skill !== null) { more.push('Skill ' + E.de(r.skill, 2)); }
            var wn = r.wirkung.n - r.wirkung.kalib;
            if (r.art === 'befehl' && wn) { more.push('Wirkung ' + E.sg(r.wirkung.punkte, 0) + ' aus ' + wn + (wn === 1 ? ' Fall' : ' Fällen')); }
            if (r.art === 'befehl' && r.wirkung.kalib) { more.push(r.wirkung.kalib + ' Kalibrierfall' + (r.wirkung.kalib === 1 ? '' : 'e')); }
            if (r.natur && r.natur.n) { more.push(r.natur.n + ' Naturexperiment' + (r.natur.n === 1 ? '' : 'e') + ' von Hand (gemessen ' + E.sg(r.natur.roh, 0) + ', 0 Punkte)'); }   // v6: getrennt, keine Regel-Wirkung
            var warn = []; if (r.schaden) { warn.push(r.schaden + ' × Schaden'); } if (r.verpasst) { warn.push(r.verpasst + ' × verpasst'); }
            var ok = r.kriterien.filter(function (k) { return k.ok; }).length;
            return {id: r.regel, name: (E.RULE[r.regel] || {}).kachel || (E.RULE[r.regel] || {}).kurz || r.regel, c: COL[r.regel], punkte: r.ohnePunkte ? '–' : E.sg(r.punkte, 1).replace(/^0,0$/, '0'), neg: !r.ohnePunkte && r.punkte < 0, sub: sub, more: more.join(' · '), warn: warn.join(' · '),
                    sperre: r.art === 'befehl' ? (r.verpasstSperre || 0) : null,                                     // "verpasst" waehrend eigener Sperre (v2, neutral)
                    reife: r.art === 'befehl' ? {n: ok, m: r.kriterien.length, reif: r.reif} : null, krit: r.kriterien.map(function (k) { return [k.kurz, k.ok ? 1 : 0, k.text]; })};
        });
        var score = {now: now, t0: t0, series: series, tiles: tiles, sv: sv};
        return {card: card, rules: {rules: rules}, score: score, mess: messBuild(S, now, cfg, o.plan || null), log: {rows: logRows(o.V || {}, now, 12)}, cop: copBuild(S, now, cfg)};
    }
    return {track: track, build: build, logRows: logRows, copMatrix: copMatrix, copBuild: copBuild, chipDiff: chipDiff, messBuild: messBuild, raumKacheln: raumKacheln, zielTxt: zielTxt, knopfOf: knopfOf, COL: COL, CHIP: CHIP};
})(typeof ENGINE !== 'undefined' ? ENGINE : require('./engine_core.js'));
if (typeof module !== 'undefined' && module.exports) { module.exports = ENGVIEW; }
// == ENGINE-VIEW-ENDE ==
