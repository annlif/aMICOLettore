// GUIDA A DIALOGO CON L'INTELLIGENZA ARTIFICIALE: l'IA decide ogni domanda, come un insegnante, in base a quello che
// Micol risponde. L'app le fornisce solo le FORME delle parole (dal vocabolario controllato: sono certe) e mostra
// domanda, riscontro e pulsanti: Micol risponde toccando le parole o scegliendo un'opzione, non c'è una chat libera.
// L'IA non traduce. Se non risponde, la guida torna alle regole dell'app.
import { $, esc } from './ui.js';
import { lexicon } from './vocab.js';
import { tokenize } from './testo.js';
import { chiamaJSON, modelloIA } from './ai.js';
import { sbloccaAudio, parlaGuida, zittisciGuida } from './voce.js';

import { ISTRUZIONI_TUTOR, SCHEMA_TUTOR, validaTurno, schedaForme, controlliGrammaticali, problemiTurno, correggiTurno } from './tutor-ia.js';

let T = null;   // dialogo in corso
let cb = {};

export const tutorActive = () => !!T;
export const tutorSentenceId = () => T?.s.id;

const md = (t) => esc(t).replace(/\*\*(.+?)\*\*/g, '<b lang="la">$1</b>');
const MAX_STORIA = 40; // righe di dialogo ricordate per frase

// ---------- domande a voce ----------
const VOCE_KEY = 'amicolatino.guidaVoce';
const voceOn = () => { try { return localStorage.getItem(VOCE_KEY) === '1'; } catch { return false; } };
function mostraVoce() {
  const b = $('guide-voce');
  b.hidden = false;
  b.setAttribute('aria-pressed', String(voceOn()));
  b.textContent = voceOn() ? '🔊 A voce: sì' : '🔈 A voce: no';
}
let voceInit = false;
function initVoce() {
  if (voceInit) return;
  voceInit = true;
  $('guide-voce').addEventListener('click', () => {
    const on = !voceOn();
    try { localStorage.setItem(VOCE_KEY, on ? '1' : '0'); } catch { /* ignora */ }
    mostraVoce();
    if (on) { sbloccaAudio(); leggi(); } else zittisciGuida();
  });
}
/** Legge riscontro e domanda del passo attuale. */
function leggi() {
  if (!T?.turno) return;
  const r = T.turno;
  parlaGuida([r.riscontro, r.domanda].filter(Boolean).join('. ')).catch(() => {});
}

/**
 * Avvia il dialogo sulla frase s. modo: 'aiuto' (bloccata) oppure 'controlla' (controllo della traduzione).
 * Restituisce { ok: true } se l'IA ha risposto, { ok: false, msg } se bisogna usare le regole.
 */
export async function startTutor(s, callbacks, modo = 'aiuto') {
  cb = callbacks;
  const L = await lexicon();
  const parole = tokenize(s.la).filter((p) => p.w).map((p) => p.t);
  // il dialogo già fatto su questa frase resta: l'IA sa da dove si riparte
  const storia = s.dialogo?.la === s.la ? [...s.dialogo.storia] : [];
  T = { s, parole, forme: `${schedaForme(L, parole)}\n\nCONTROLLI GRAMMATICALI dell'app (affidabili):\n${controlliGrammaticali(L, s.la)}`, storia, attesa: false, ultimo: null, turno: null };
  if (!s.guida || !storia.length) s.guida = { items: [] };
  s.guida.items ??= [];
  document.body.classList.add('guiding');
  $('guide-bar').hidden = false;
  $('guide-mode').textContent = '🧠 a dialogo con l\'IA';
  initVoce();
  mostraVoce();
  if (voceOn()) sbloccaAudio();
  cb.refresh(s);
  $('guide-q').innerHTML = modo === 'controlla' ? 'Un momento: leggo la tua traduzione…' : 'Un momento: leggo la frase…';
  $('guide-fb').innerHTML = ''; $('guide-fb').className = 'guide-fb';
  $('guide-btns').className = 'guide-btns';
  $('guide-btns').innerHTML = '<button type="button" class="ghost" data-t="esci">Esci</button>';
  const it = s.it.trim();
  const azione = modo === 'controlla' ? `ha scritto la traduzione e chiede di controllarla: «${it}»`
    : storia.length ? `riapre la guida su questa frase e chiede ancora aiuto${it ? ` (nel riquadro ora c'è: «${it}»)` : ''}`
      : it ? `ha già scritto una parte della traduzione («${it}») e si è bloccata: chiede aiuto`
        : 'ha chiesto aiuto su questa frase: comincia';
  const ok = await turno(azione);
  if (!ok && T?.s === s && !T.turno) { const msg = T.errore; T = null; $('guide-voce').hidden = true; return { ok: false, msg }; }
  return { ok: !!T };
}

export function stopTutor() {
  if (!T) return;
  const s = T.s;
  T = null;
  zittisciGuida();
  $('guide-voce').hidden = true;
  document.body.classList.remove('guiding');
  $('guide-bar').hidden = true;
  cb.refresh(s);
  cb.save();
}

/** Un passo del dialogo: manda all'IA l'ultima azione di Micol (e la traduzione nel riquadro) e mostra la risposta. */
async function turno(azione) {
  if (!T || T.attesa) return false;
  const t0 = T;
  T.attesa = true;
  T.ultimo = azione;
  if (voceOn()) { sbloccaAudio(); zittisciGuida(); } // nel momento del tocco: la risposta potrà essere letta
  attesa(true);
  const storia = T.storia.map((x) => `${x.chi}: ${x.testo}`).join('\n') || '(nessuno)';
  const user = `Frase: ${T.s.la}\n\nParole numerate e FORME (certe, dal vocabolario dell'app):\n${T.forme}\n\nTraduzione che Micol ha scritto nel riquadro (ora): ${T.s.it.trim() ? `«${T.s.it.trim()}»` : '(vuota)'}\n\nDialogo finora:\n${storia}\n\nUltima azione di Micol: ${azione}`;
  let r;
  try {
    r = validaTurno(await chiamaJSON(ISTRUZIONI_TUTOR, user, SCHEMA_TUTOR, 'passo_guida', 0.2), T.parole.length);
    if (!r) throw new Error('Risposta dell\'intelligenza artificiale non valida.');
    // l'app controlla che l'IA rispetti le regole (niente complementi rivelati, niente parole come opzioni): un secondo tentativo, poi corregge da sola
    const prob = problemiTurno(r, T.parole, azione);
    if (prob.length && T === t0) {
      const r2 = validaTurno(await chiamaJSON(ISTRUZIONI_TUTOR, `${user}\n\nATTENZIONE: la tua risposta precedente non rispetta le regole: ${prob.join('; ')}. Rifai la risposta rispettandole.`, SCHEMA_TUTOR, 'passo_guida', 0.2).catch(() => null), T.parole.length);
      r = correggiTurno(r2 && !problemiTurno(r2, T.parole, azione).length ? r2 : (r2 || r), T.parole, azione);
    }
  } catch (e) {
    if (T !== t0) return false;
    T.attesa = false;
    T.errore = e.message;
    if (T.turno) mostraErrore(e.message);
    return false;
  }
  if (T !== t0) return false;
  T.attesa = false;
  T.storia.push({ chi: 'Micol', testo: azione });
  T.storia.push({ chi: 'Insegnante', testo: `${r.riscontro ? `${r.riscontro} ` : ''}${r.domanda}${r.tipo === 'scegli' ? ` [opzioni: ${r.opzioni.join(' / ')}]` : ''}` });
  T.storia = T.storia.slice(-MAX_STORIA);
  T.s.dialogo = { la: T.s.la, storia: T.storia };
  T.turno = r;
  applicaSegni(r.segna);
  if (r.analisi.length) salvaAnalisi(r.analisi);
  mostra(r);
  if (voceOn()) leggi();
  cb.save();
  return true;
}

function attesa(on) {
  for (const b of $('guide-btns').querySelectorAll('button, input')) if (b.dataset.t !== 'esci') b.disabled = on;
  if (on) { $('guide-fb').innerHTML = '<span class="muted">Sto pensando…</span>'; $('guide-fb').className = 'guide-fb'; }
}

const CHIP = (ruolo) => (/predicato/.test(ruolo) ? 'g-verb' : /soggetto/.test(ruolo) ? 'g-subj' : /attributo|apposizione/.test(ruolo) ? 'g-attr' : /subordinata/.test(ruolo) ? 'g-sub' : /oggetto|nome del predicato/.test(ruolo) ? 'g-obj' : 'g-prep');
const riepilogo = (rows) => `<ul class="g-sum">${rows.map((x) => `<li><span class="g-chip ${CHIP(x.ruolo)}">${esc(x.ruolo)}</span> <b lang="la">${esc(x.testo)}</b>${x.nota ? ` <span class="muted">(${esc(x.nota)})</span>` : ''}</li>`).join('')}</ul>`;

function mostra(r) {
  const fine = r.tipo === 'fine';
  const rows = (r.tipo === 'traduci' || fine) && r.analisi.length ? T.s.guida.rows : null;
  $('guide-q').innerHTML = `${rows ? `L'<b>analisi logica</b> <span class="muted">(tra parentesi la forma; la funzione è da verificare sul senso)</span>:${riepilogo(rows)}` : ''}${md(r.domanda)}`;
  $('guide-fb').innerHTML = r.riscontro ? `${r.esito === 'giusto' ? '✓ ' : r.esito === 'sbagliato' ? '✗ ' : ''}${md(r.riscontro)}` : '';
  $('guide-fb').className = `guide-fb ${{ giusto: 'ok', sbagliato: 'ko', parziale: 'hint' }[r.esito] || (r.riscontro ? 'hint' : '')}`;
  $('guide-btns').className = `guide-btns${r.opzioni.length ? ' chips-list' : ''}`;
  if (fine) {
    $('guide-btns').innerHTML = '<button type="button" class="primary" data-t="esci">Chiudi la guida</button>';
    return;
  }
  const opz = r.opzioni.map((o, i) => `<button type="button" class="chip-btn" data-t="opz" data-i="${i}">${md(o)}</button>`).join('');
  const scrivi = `<form class="tutor-scrivi" data-t-form><input type="text" id="tutor-input" maxlength="300" autocomplete="off" lang="it" placeholder="${r.tipo === 'scrivi' ? 'Scrivi qui la tua risposta' : 'Puoi anche scrivere una risposta o una domanda'}"><button type="submit" class="secondary" data-t="invia">Invia</button></form>`;
  const ripeti = voceOn() ? '<button type="button" class="secondary" data-t="ripeti">🔁 Ripeti</button>' : '';
  $('guide-btns').innerHTML = `${opz}${ripeti}${scrivi}${r.tipo === 'tocca' ? '<button type="button" class="secondary" data-t="finito">Ho analizzato tutto</button>' : ''}<button type="button" class="${r.tipo === 'traduci' ? 'primary' : 'secondary'}" data-t="controlla">✔︎ Controlla la mia traduzione</button><button type="button" class="secondary" data-t="capito">Non ho capito</button><button type="button" class="secondary" data-t="mostra">Mostrami</button><button type="button" class="ghost" data-t="esci">Esci</button>`;
  $('guide-btns').querySelector('[data-t-form]').addEventListener('submit', (e) => { e.preventDefault(); invia(); });
  if (r.tipo === 'scrivi') $('tutor-input').focus({ preventScroll: true });
  if (r.tipo === 'traduci') cb.focusTranslation(T.s);
}

function mostraErrore(msg) {
  $('guide-fb').innerHTML = `${esc(msg)} Riprova tra poco.`;
  $('guide-fb').className = 'guide-fb ko';
  for (const b of $('guide-btns').querySelectorAll('button, input')) b.disabled = false;
  if (!$('guide-btns').querySelector('[data-t="riprova"]')) $('guide-btns').insertAdjacentHTML('afterbegin', '<button type="button" class="primary" data-t="riprova">Riprova</button>');
}

/** I ruoli stabiliti colorano le parole come nella guida con le regole. */
function applicaSegni(segna) {
  const g = T.s.guida;
  for (const { parole, ruolo } of segna) {
    if (ruolo === 'verbo' && g.verb == null) g.verb = parole[0];
    else if (ruolo === 'soggetto') g.subj = parole[0];
    else if (ruolo === 'nome-predicato') g.pred = parole[0];
    else if (ruolo === 'oggetto') g.obj = parole[0];
    else if (ruolo !== 'verbo' && !g.items.some((it) => it.ks.join() === parole.join())) g.items.push({ ks: parole, id: ruolo, nome: ruolo });
  }
  cb.refresh(T.s);
}

function salvaAnalisi(analisi) {
  T.s.guida.rows = analisi.map((x) => ({ testo: x.parole.map((k) => T.parole[k]).join(' '), ruolo: x.funzione, nota: x.caso }));
  T.s.guida.modello = modelloIA();
  cb.refresh(T.s);
}

function invia() {
  const inp = $('tutor-input');
  const t = inp?.value.trim();
  if (!t || !T || T.attesa) return;
  turno(`ha scritto: «${t.slice(0, 300)}»`);
}

function controlla() {
  const it = T.s.it.trim();
  if (!it) {
    $('guide-fb').innerHTML = 'Scrivi prima la traduzione nel riquadro accanto alla frase, poi tocca di nuovo «Controlla».';
    $('guide-fb').className = 'guide-fb hint';
    cb.focusTranslation(T.s);
    return;
  }
  turno(`ha scritto la traduzione e chiede di controllarla: «${it}»`);
}

/** Micol ha toccato una parola della frase. */
export function tutorTap(k) {
  if (!T || T.attesa || !T.turno || T.turno.tipo === 'fine') return;
  turno(`ha toccato [${k}] ${T.parole[k]}`);
}

/** Pulsanti della barra della guida. */
export function tutorClick(b) {
  if (!T) return;
  const t = b.dataset.t;
  if (t === 'esci') return stopTutor();
  if (t === 'ripeti') { sbloccaAudio(); leggi(); return; }
  if (T.attesa || t === 'invia') return; // "Invia" passa dal modulo (anche con Invio da tastiera)
  if (t === 'opz') turno(`ha scelto «${T.turno.opzioni[Number(b.dataset.i)]}»`);
  else if (t === 'controlla') controlla();
  else if (t === 'finito') turno('dice di aver analizzato tutte le parole');
  else if (t === 'capito') turno('non ha capito la domanda: riformulala più semplice');
  else if (t === 'mostra') turno('chiede di vedere la risposta (Mostrami): dagliela spiegandola in breve, poi vai avanti');
  else if (t === 'riprova') turno(T.ultimo);
}
