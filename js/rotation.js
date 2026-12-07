// rotation.js - Rotační čtyřhra (Americano / Mexicano)
//
// Hráči se přihlašují jednotlivě, páry se skládají každé kolo znovu.
// Losování je optimalizace: z mnoha možných rozdělení hráčů na kurty a do párů
// se vybere to s nejnižší „cenou“ (trestnými body):
//   - stejný spoluhráč jako dřív          → velmi drahé (prakticky zákaz)
//   - stejní soupeři jako dřív             → středně drahé, roste s počtem opakování
//   - nevyrovnané páry na kurtu (Americano) → podle rozdílu síly
//   - hráči daleko od sebe v pořadí (Mexicano) → podle rozdílu pořadí
//   - složení párů podle pohlaví (volitelně)
// Síla hráče vychází z nasazení (1–10) a po každém dohraném zápase se upraví podle výsledku.

const Rotation = {
    WEIGHTS: {
        partner: 1000,
        opponent: { americano: 30, mexicano: 8 },
        balance: { americano: 12, mexicano: 0 },
        rankSpread: 25,
        rankSplit: [0, 15, 60], // Mexicano: 1.+4. vs 2.+3. je ideál, pak 1.+3. vs 2.+4., nakonec 1.+2. vs 3.+4.
        gender: 250
    },

    // Tři způsoby, jak rozdělit čtyři hráče do dvou párů
    SPLITS: [[0, 3, 1, 2], [0, 2, 1, 3], [0, 1, 2, 3]],

    isActive() {
        return State.current.system === 'rotation';
    },

    pairKey(a, b) {
        return a < b ? `${a}\u0000${b}` : `${b}\u0000${a}`;
    },

    members(team) {
        if (!team) return [];
        if (Array.isArray(team.members)) return team.members;
        return [team.name, team.partner].filter(Boolean);
    },

    makeTeam(a, b) {
        return { name: a.name, partner: b.name, members: [a.name, b.name], rotationTeam: true };
    },

    // Výsledek zápasu z pohledu páru 1: { done, win1, win2, pts1, pts2 }
    matchOutcome(m) {
        let s1 = 0, s2 = 0, p1 = 0, p2 = 0;
        (m.sets || []).forEach(s => {
            if (s && s.score1 !== null && s.score2 !== null && s.score1 !== undefined && s.score2 !== undefined) {
                p1 += s.score1; p2 += s.score2;
                if (s.score1 > s.score2) s1++; else if (s.score2 > s.score1) s2++;
            }
        });
        return { s1, s2, p1, p2 };
    },

    // Historie spoluhráčů a soupeřů ze všech už vylosovaných zápasů (i nedohraných)
    history(matches) {
        const partner = new Map();
        const opponent = new Map();
        const inc = (map, k) => map.set(k, (map.get(k) || 0) + 1);
        matches.forEach(m => {
            const t1 = this.members(m.player1), t2 = this.members(m.player2);
            if (t1.length === 2) inc(partner, this.pairKey(t1[0], t1[1]));
            if (t2.length === 2) inc(partner, this.pairKey(t2[0], t2[1]));
            t1.forEach(a => t2.forEach(b => inc(opponent, this.pairKey(a, b))));
        });
        return { partner, opponent };
    },

    // Síla hráčů: nasazení + úprava podle dohraných zápasů (zjednodušené Elo pro páry)
    ratings(players, matches) {
        const r = {};
        players.forEach(p => { r[p.name] = Number(p.seed) || 5; });
        const ordered = matches.filter(m => m.completed).sort((a, b) => (a.round || 0) - (b.round || 0));
        ordered.forEach(m => {
            const t1 = this.members(m.player1), t2 = this.members(m.player2);
            if (t1.length !== 2 || t2.length !== 2) return;
            t1.concat(t2).forEach(n => { if (r[n] === undefined) r[n] = 5; });
            const o = this.matchOutcome(m);
            const total = o.p1 + o.p2;
            if (!total && o.s1 === o.s2) return;
            const win = o.s1 > o.s2 ? 1 : o.s2 > o.s1 ? 0 : 0.5;
            const share = total ? o.p1 / total : win;
            const actual = 0.5 * win + 0.5 * share;
            const diff = (r[t1[0]] + r[t1[1]]) - (r[t2[0]] + r[t2[1]]);
            const expected = 1 / (1 + Math.pow(10, -diff / 4));
            const delta = 1.2 * (actual - expected);
            t1.forEach(n => { r[n] += delta; });
            t2.forEach(n => { r[n] -= delta; });
        });
        return r;
    },

    // Kolikrát hráč odehrál / seděl
    // credit: pozdní příchozí dostanou „odehrané“ zápasy na úroveň ostatních, aby nemuseli hrát všechno
    // bez pauzy a ostatní kvůli nim neseděli víc (stejně to řeší aplikace Racquet Time)
    playCounts(players, matches, sitOuts, credit = {}) {
        const played = {}, sat = {}, lastSat = {};
        players.forEach(p => { played[p.name] = credit[p.name] || 0; sat[p.name] = 0; lastSat[p.name] = -1; });
        matches.forEach(m => {
            this.members(m.player1).concat(this.members(m.player2)).forEach(n => {
                if (played[n] !== undefined) played[n]++;
            });
        });
        Object.entries(sitOuts || {}).forEach(([round, names]) => {
            (names || []).forEach(n => {
                if (sat[n] !== undefined) { sat[n]++; lastSat[n] = Math.max(lastSat[n], Number(round)); }
            });
        });
        return { played, sat, lastSat };
    },

    // Kdo toto kolo sedí: kdo odehrál nejvíc, neseděl naposledy a seděl nejméně
    chooseSitOuts(players, count, counts, lastRound, rnd) {
        if (count <= 0) return [];
        const keyed = players.map(p => ({
            p,
            satLast: counts.lastSat[p.name] === lastRound ? 1 : 0,
            played: counts.played[p.name],
            sat: counts.sat[p.name],
            r: rnd()
        }));
        keyed.sort((a, b) => a.satLast - b.satLast || b.played - a.played || a.sat - b.sat || a.r - b.r);
        return keyed.slice(0, count).map(k => k.p);
    },

    // Cena jednoho kurtu pro konkrétní rozdělení do párů
    courtCost(q, split, ctx) {
        const W = this.WEIGHTS;
        const a = q[split[0]], b = q[split[1]], c = q[split[2]], d = q[split[3]];
        let cost = 0;

        cost += W.partner * ((ctx.hist.partner.get(this.pairKey(a.name, b.name)) || 0) +
                             (ctx.hist.partner.get(this.pairKey(c.name, d.name)) || 0));

        const wo = W.opponent[ctx.mode];
        [[a, c], [a, d], [b, c], [b, d]].forEach(([x, y]) => {
            const n = ctx.hist.opponent.get(this.pairKey(x.name, y.name)) || 0;
            cost += wo * n * n;
        });

        const wb = W.balance[ctx.mode];
        if (wb) {
            const diff = (ctx.rating[a.name] + ctx.rating[b.name]) - (ctx.rating[c.name] + ctx.rating[d.name]);
            cost += wb * diff * diff;
        }

        if (ctx.gender !== 'ignore') {
            const g = p => p.gender === 'M' || p.gender === 'F' ? p.gender : null;
            const known = [a, b, c, d].every(g);
            if (ctx.gender === 'mixed') {
                if (g(a) && g(b) && g(a) === g(b)) cost += W.gender;
                if (g(c) && g(d) && g(c) === g(d)) cost += W.gender;
            } else if (ctx.gender === 'balance' && known) {
                const women = (x, y) => (g(x) === 'F' ? 1 : 0) + (g(y) === 'F' ? 1 : 0);
                cost += W.gender * Math.abs(women(a, b) - women(c, d));
            }
        }
        return cost;
    },

    // Mexicano: hráči na kurtu by měli být v pořadí blízko sebe; rozdělení 1.+4. vs 2.+3.
    rankCost(q, splitIdx, ctx) {
        if (ctx.mode !== 'mexicano') return 0;
        const ranks = q.map(p => ctx.rank[p.name]);
        const spread = Math.max(...ranks) - Math.min(...ranks);
        let cost = this.WEIGHTS.rankSpread * Math.pow(Math.max(0, spread - 3), 2);
        // Jak moc se rozdělení liší od ideálu 1.+4. vs 2.+3. (podle pořadí uvnitř čtveřice)
        const split = this.SPLITS[splitIdx];
        const order = [0, 1, 2, 3].sort((x, y) => ranks[x] - ranks[y]);
        const pos = {};
        order.forEach((qi, i) => { pos[qi] = i; });
        const team1 = [pos[split[0]], pos[split[1]]].sort().join('');
        const team2 = [pos[split[2]], pos[split[3]]].sort().join('');
        const kind = (team1 === '03' || team2 === '03') ? 0 : (team1 === '02' || team2 === '02') ? 1 : 2;
        return cost + this.WEIGHTS.rankSplit[kind];
    },

    bestSplit(q, ctx) {
        let best = { cost: Infinity, split: 0 };
        for (let s = 0; s < 3; s++) {
            const cost = this.courtCost(q, this.SPLITS[s], ctx) + this.rankCost(q, s, ctx);
            if (cost < best.cost) best = { cost, split: s };
        }
        return best;
    },

    // Hlavní optimalizace: hráče rozdělí do čtveřic a ty do párů
    optimize(playing, ctx, rnd) {
        const courts = playing.length / 4;
        const evalCourt = (perm, c) => this.bestSplit(perm.slice(c * 4, c * 4 + 4), ctx).cost;
        const shuffle = arr => {
            const a = [...arr];
            for (let i = a.length - 1; i > 0; i--) {
                const j = Math.floor(rnd() * (i + 1));
                [a[i], a[j]] = [a[j], a[i]];
            }
            return a;
        };

        let best = null, bestCost = Infinity;
        const restarts = courts <= 1 ? 3 : 40;
        const deadline = Date.now() + 400;

        for (let r = 0; r < restarts && (r < 3 || Date.now() < deadline); r++) {
            // Mexicano začíná od seřazeného pořadí, další pokusy jsou náhodné
            let perm = ctx.mode === 'mexicano' && r === 0
                ? [...playing].sort((x, y) => ctx.rank[x.name] - ctx.rank[y.name])
                : shuffle(playing);
            const costs = [];
            for (let c = 0; c < courts; c++) costs.push(evalCourt(perm, c));

            // Zlepšování prohazováním dvou hráčů mezi kurty, dokud to pomáhá
            let improved = true;
            while (improved) {
                improved = false;
                for (let i = 0; i < perm.length; i++) {
                    for (let j = i + 1; j < perm.length; j++) {
                        const ci = Math.floor(i / 4), cj = Math.floor(j / 4);
                        if (ci === cj) continue;
                        [perm[i], perm[j]] = [perm[j], perm[i]];
                        const ni = evalCourt(perm, ci), nj = evalCourt(perm, cj);
                        if (ni + nj < costs[ci] + costs[cj] - 1e-9) {
                            costs[ci] = ni; costs[cj] = nj;
                            improved = true;
                        } else {
                            [perm[i], perm[j]] = [perm[j], perm[i]];
                        }
                    }
                }
            }
            const total = costs.reduce((s, x) => s + x, 0);
            if (total < bestCost) { bestCost = total; best = perm; }
            if (bestCost === 0) break;
        }

        const result = [];
        for (let c = 0; c < courts; c++) {
            const q = best.slice(c * 4, c * 4 + 4);
            const s = this.SPLITS[this.bestSplit(q, ctx).split];
            result.push([[q[s[0]], q[s[1]]], [q[s[2]], q[s[3]]]]);
        }
        return { courts: result, cost: bestCost };
    },

    // Finálové kolo: čtveřice přesně podle pořadí (1.–4. na kurtu 1, 5.–8. na kurtu 2…),
    // uvnitř ideálně 1.+4. proti 2.+3.; opakovaný pár se obejde jiným rozdělením
    finalsPlan(playing, ctx) {
        const sorted = [...playing].sort((a, b) => ctx.rank[a.name] - ctx.rank[b.name]);
        const courts = [];
        let cost = 0;
        for (let i = 0; i + 4 <= sorted.length; i += 4) {
            const q = sorted.slice(i, i + 4);
            const best = this.bestSplit(q, ctx);
            const s = this.SPLITS[best.split];
            cost += best.cost;
            courts.push([[q[s[0]], q[s[1]]], [q[s[2]], q[s[3]]]]);
        }
        return { courts, cost };
    },

    // Průběžné pořadí pro Mexicano (index 0 = první); bez výsledků podle síly
    rankOrder(players, matches, rating) {
        const st = this.individualStats(players, matches);
        const sorted = [...players].sort((a, b) => {
            const sa = st[a.name], sb = st[b.name];
            return this.compareStats(sb, sa) || rating[b.name] - rating[a.name];
        });
        const rank = {};
        sorted.forEach((p, i) => { rank[p.name] = i; });
        return rank;
    },

    // Čistá funkce: naplánuje jedno kolo. Používá se v aplikaci i v testech.
    // Kdo ještě nemá žádnou historii, přestože už se hrálo: kredit = nejmenší počet zápasů ostatních
    lateCredits(players, matches, sitOuts, credit = {}) {
        if (!matches.length) return {};
        const counts = this.playCounts(players, matches, sitOuts, credit);
        const seen = new Set();
        matches.forEach(m => this.members(m.player1).concat(this.members(m.player2)).forEach(n => seen.add(n)));
        Object.values(sitOuts || {}).forEach(list => (list || []).forEach(n => seen.add(n)));
        const veterans = players.filter(p => seen.has(p.name) || credit[p.name] !== undefined);
        if (!veterans.length) return {};
        const floor = Math.min(...veterans.map(p => counts.played[p.name]));
        const add = {};
        players.forEach(p => { if (!seen.has(p.name) && credit[p.name] === undefined) add[p.name] = floor; });
        return add;
    },

    planRound({ players, matches, sitOuts, numCourts, mode = 'americano', gender = 'ignore', ranking = 'wins', credit = {}, finals = false, rnd = Math.random }) {
        const courts = Math.min(numCourts, Math.floor(players.length / 4));
        if (courts < 1) return null;
        const prevRounds = Object.keys(sitOuts || {}).map(Number);
        const lastRound = matches.length ? Math.max(...matches.map(m => m.round || 0)) : (prevRounds.length ? Math.max(...prevRounds) : -1);

        const counts = this.playCounts(players, matches, sitOuts, credit);
        const rating = this.ratings(players, matches);
        this._ranking = ranking;
        const rank = (mode === 'mexicano' || finals) ? this.rankOrder(players, matches, rating) : {};

        // Ve finálovém kole nesmí sedět první čtyři
        const sitPool = finals ? players.filter(p => rank[p.name] >= 4) : players;
        const sitting = this.chooseSitOuts(sitPool, players.length - courts * 4, counts, lastRound, rnd);
        const playing = players.filter(p => !sitting.includes(p));

        const ctx = { mode: finals ? 'mexicano' : mode, gender, rating, hist: this.history(matches), rank };
        const plan = finals ? this.finalsPlan(playing, ctx) : this.optimize(playing, ctx, rnd);

        // Souhrn kvality losu
        let partnerRepeats = 0, opponentRepeats = 0;
        plan.courts.forEach(([t1, t2]) => {
            if (ctx.hist.partner.get(this.pairKey(t1[0].name, t1[1].name))) partnerRepeats++;
            if (ctx.hist.partner.get(this.pairKey(t2[0].name, t2[1].name))) partnerRepeats++;
            t1.forEach(x => t2.forEach(y => { if (ctx.hist.opponent.get(this.pairKey(x.name, y.name))) opponentRepeats++; }));
        });
        return { courts: plan.courts, sitting, partnerRepeats, opponentRepeats, round: lastRound + 1 };
    },

    // Statistiky jednotlivců z dohraných zápasů
    individualStats(players, matches) {
        const c = typeof State !== 'undefined' ? State.current : {};
        const pw = c.pointsForWin ?? 2, pd = c.pointsForDraw ?? 1;
        const st = {};
        const ensure = (name, ref) => {
            if (!st[name]) st[name] = { player: name, playerRef: ref || { name }, played: 0, wins: 0, draws: 0, losses: 0, setsWon: 0, setsLost: 0, pointsWon: 0, pointsLost: 0, points: 0, avg: 0, avgDiff: 0 };
            return st[name];
        };
        players.forEach(p => ensure(p.name, p));
        matches.forEach(m => {
            if (!m.completed) return;
            const t1 = this.members(m.player1), t2 = this.members(m.player2);
            if (t1.length !== 2 || t2.length !== 2) return;
            const o = this.matchOutcome(m);
            const apply = (team, sw, sl, pwon, plost) => team.forEach(n => {
                const s = ensure(n);
                s.played++;
                s.setsWon += sw; s.setsLost += sl;
                s.pointsWon += pwon; s.pointsLost += plost;
                if (sw > sl) { s.wins++; s.points += pw; }
                else if (sl > sw) { s.losses++; }
                else { s.draws++; s.points += pd; }
            });
            apply(t1, o.s1, o.s2, o.p1, o.p2);
            apply(t2, o.s2, o.s1, o.p2, o.p1);
        });
        const ranking = (typeof State !== 'undefined' && State.current.rotationRanking) || this._ranking || 'wins';
        Object.values(st).forEach(s => {
            const n = s.played || 1;
            s.avg = s.played ? (ranking === 'points' ? s.pointsWon : s.points) / n : 0;
            s.avgDiff = s.played ? (s.pointsWon - s.pointsLost) / n : 0;
        });
        return st;
    },

    // Řazení: průměr na zápas (spravedlivé, když někdo seděl častěji), pak rozdíl míčů na zápas
    compareStats(a, b) {
        if ((a.played > 0) !== (b.played > 0)) return a.played > 0 ? 1 : -1;
        // Shoda: průměrný rozdíl míčů, pak podíl výher, pak méně odehraných zápasů (kdo méně seděl, je výš jen při úplné shodě)
        const winRate = s => s.played ? s.wins / s.played : 0;
        return (a.avg - b.avg) || (a.avgDiff - b.avgDiff) || (winRate(a) - winRate(b)) || (a.pointsWon - b.pointsWon);
    },

    standings() {
        const c = State.current;
        const players = [];
        c.participants.filter(p => !p.partner).forEach(p => {
            if (!p.absent || c.matches.some(m => this.members(m.player1).concat(this.members(m.player2)).includes(p.name))) {
                players.push(p);
            }
        });
        const st = this.individualStats(players, c.matches);
        return Object.values(st).sort((a, b) => this.compareStats(b, a));
    },

    // ===== Napojení na aplikaci =====

    players() {
        return Utils.filterParticipantsByDiscipline(State.current.participants);
    },

    generateRound(finals = false) {
        const c = State.current;
        const players = this.players();
        if (players.length < 4) {
            Utils.showNotification('Na rotační čtyřhru jsou potřeba alespoň 4 přítomní hráči.', 'error');
            return false;
        }
        if (!c.rotationSitOuts) c.rotationSitOuts = {};
        if (!c.rotationCredit) c.rotationCredit = {};
        Object.assign(c.rotationCredit, this.lateCredits(players, c.matches, c.rotationSitOuts, c.rotationCredit));

        const plan = this.planRound({
            players,
            matches: c.matches,
            sitOuts: c.rotationSitOuts,
            numCourts: c.numCourts || 1,
            mode: c.rotationMode || 'americano',
            gender: c.rotationGender || 'ignore',
            ranking: c.rotationRanking || 'points',
            credit: c.rotationCredit,
            finals
        });
        if (!plan) return false;

        const round = plan.round;
        plan.courts.forEach(([t1, t2], i) => {
            const m = Matches.createMatch(this.makeTeam(t1[0], t1[1]), this.makeTeam(t2[0], t2[1]), round, i + 1);
            if (finals) {
                m.roundName = 'Finálové kolo';
                m.finalsCourt = i === 0 ? 'Finále o 1. místo' : `O ${i * 4 + 1}.–${i * 4 + 4}. místo`;
            }
            c.matches.push(m);
        });
        if (finals) c.rotationFinalsRound = round;
        c.rotationSitOuts[round] = plan.sitting.map(p => p.name);
        if (!c.rounds.includes(round)) c.rounds.push(round);
        this.lastQuality = plan;
        return plan;
    },

    describeQuality(plan) {
        const parts = [];
        parts.push(plan.partnerRepeats === 0 ? 'všichni mají nového spoluhráče' : `${plan.partnerRepeats} ${Utils.plural(plan.partnerRepeats, 'pár se opakuje', 'páry se opakují', 'párů se opakuje')}`);
        if (plan.opponentRepeats) parts.push(`${plan.opponentRepeats}× opakovaný soupeř`);
        if (plan.sitting.length) parts.push(`pauza: ${plan.sitting.map(p => p.name).join(', ')}`);
        return parts.join(', ');
    },

    nextRound() {
        const c = State.current;
        const lastRound = c.rounds.length ? Math.max(...c.rounds) : -1;
        const unfinished = c.matches.filter(m => m.round === lastRound && !m.completed).length;
        if (unfinished && !confirm(`V ${lastRound + 1}. kole ještě ${unfinished} ${Utils.plural(unfinished, 'zápas není dohraný', 'zápasy nejsou dohrané', 'zápasů není dohraných')}. Losování počítá jen s dohranými výsledky. Vylosovat další kolo i tak?`)) return;
        const plan = this.generateRound();
        if (!plan) return;
        State.save();
        UI.render();
        Utils.showNotification(`${plan.round + 1}. kolo vylosováno: ${this.describeQuality(plan)}`);
    },

    // Finálové kolo: první čtyři z tabulky spolu na kurtu 1 (1.+4. proti 2.+3.), další čtveřice podle pořadí
    finalsRound() {
        const c = State.current;
        const lastRound = c.rounds.length ? Math.max(...c.rounds) : -1;
        const unfinished = c.matches.filter(m => m.round === lastRound && !m.completed).length;
        if (unfinished) {
            Utils.showNotification('Finálové kolo se losuje podle konečného pořadí. Nejdřív dohrajte všechny zápasy.', 'error');
            return;
        }
        if (!confirm('Vylosovat finálové kolo? První čtyři z tabulky si to rozdají na kurtu 1 (1.+4. proti 2.+3.), další hrají po čtveřicích podle pořadí. Body z finále se započítají do tabulky.')) return;
        const plan = this.generateRound(true);
        if (!plan) return;
        State.save();
        UI.render();
        Utils.showNotification('Finálové kolo vylosováno');
    },

    hasFinals() {
        const c = State.current;
        return c.rotationFinalsRound !== undefined && c.rotationFinalsRound !== null && c.rounds.includes(c.rotationFinalsRound);
    },

    // Poslední kolo jde přelosovat, dokud se v něm nezačalo hrát
    canRedraw() {
        const c = State.current;
        if (!c.rounds.length) return false;
        const last = Math.max(...c.rounds);
        const ms = c.matches.filter(m => m.round === last);
        return ms.length > 0 && ms.every(m => !m.playing && !m.completed && !(m.sets || []).some(s => s.score1 !== null || s.score2 !== null));
    },

    redrawLast() {
        const c = State.current;
        if (!this.canRedraw()) return;
        const last = Math.max(...c.rounds);
        c.matches = c.matches.filter(m => m.round !== last);
        c.rounds = c.rounds.filter(r => r !== last);
        if (c.rotationSitOuts) delete c.rotationSitOuts[last];
        const wasFinals = c.rotationFinalsRound === last;
        if (wasFinals) delete c.rotationFinalsRound;
        const plan = this.generateRound(wasFinals);
        State.save();
        UI.render();
        if (plan) Utils.showNotification(`${plan.round + 1}. kolo přelosováno: ${this.describeQuality(plan)}`);
    },

    // Kolik kol jde odehrát bez opakování spoluhráče (horní mez)
    maxFreshRounds(n) {
        return Math.max(0, n - 1);
    },

    setupHint() {
        const c = State.current;
        const n = this.players().length;
        const courts = Math.min(c.numCourts || 1, Math.floor(n / 4));
        if (n < 4) return 'Potřebujete alespoň 4 přítomné hráče.';
        const sit = n - courts * 4;
        const parts = [`${n} ${Utils.plural(n, 'hráč', 'hráči', 'hráčů')} na ${courts} ${Utils.plural(courts, 'kurtu', 'kurtech', 'kurtech')}`];
        parts.push(sit ? `každé kolo ${sit} ${Utils.plural(sit, 'hráč sedí', 'hráči sedí', 'hráčů sedí')} (střídají se)` : 'nikdo nesedí');
        parts.push(`bez opakování spoluhráče až ${this.maxFreshRounds(n)} kol`);
        return parts.join(', ') + '.';
    }
};

if (typeof module !== 'undefined') module.exports = Rotation;
