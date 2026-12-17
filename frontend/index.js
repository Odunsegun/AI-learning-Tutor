import {back, esc, heading, icon, prefs, route} from './shared/ui.js';
import {practice, setup, historyView} from './shared/library.js';
import {player, review, results, releaseIdleAttempts} from './shared/quiz.js';
import {settings, studio} from './shared/tools.js';
import {evidenceReview} from './shared/evidence.js';

const main = document.querySelector('main');
const sidebar = document.querySelector('#sidebar');
const menu = document.querySelector('#menu');
const sections = [['practice','Practice'],['history','History'],['studio','Question studio']];
document.querySelector('#navigation').innerHTML = sections.map(([id,label]) =>
  `<a class="nav-link" data-section="${id}" href="${route(id)}">${icon(id)}${label}</a>`).join('');
document.querySelectorAll('[data-icon]').forEach(node=>node.replaceWith(
  document.createRange().createContextualFragment(icon(node.dataset.icon))));
function toggleMenu(open) {
  sidebar.classList.toggle('open', open);
  menu.setAttribute('aria-expanded', String(open));
  menu.setAttribute('aria-label', open?'Close navigation':'Open navigation');
}
menu.onclick = () => {
  const open = !sidebar.classList.contains('open');
  toggleMenu(open);
  if (open) sidebar.querySelector('.nav-link').focus();
};
document.addEventListener('keydown', e=>{
  if (e.key==='Escape' && sidebar.classList.contains('open')) { toggleMenu(false); menu.focus(); }
});
document.addEventListener('click', event=>{
  if (!sidebar.contains(event.target) && !menu.contains(event.target) || event.target.closest('a[href^="#/"]')) toggleMenu(false);
});
document.querySelector('.skip').onclick = e => { e.preventDefault(); main.focus(); };
document.documentElement.dataset.size = prefs().size;
const views = {practice,setup,quiz:player,review,results,evidence:evidenceReview,history:historyView,settings,studio};
const labels = {practice:'Practice',setup:'Setup',quiz:'Quiz',review:'Review',results:'Results',evidence:'Question review',history:'History',settings:'Settings',studio:'Question studio'};
let serial = 0;
async function render() {
  const currentSerial = ++serial;
  const hash = location.hash;
  const current = () => currentSerial === serial && hash === location.hash;
  let parts;
  try { parts = hash.replace(/^#\/?/, '').split('/').map(decodeURIComponent); }
  catch { parts = ['unknown']; }
  const page = parts.shift() || 'practice';
  if (page!=='quiz' && page!=='review') releaseIdleAttempts();
  const section = ['settings','history','studio'].includes(page)?page:'practice';
  document.querySelectorAll('[data-section]').forEach(link=>{
    if(link.dataset.section===section) link.setAttribute('aria-current','page');
    else link.removeAttribute('aria-current');
  });
  const crumb = (label=labels[page] || 'Page')=>{
    if (!current()) return;
    let parent = section==='practice' && page!=='practice' ? `<a href="#/practice">Practice</a>${icon('right')}` : '';
    if (page==='evidence') parent+=`<a href="${route('results',parts[0])}">Results</a>${icon('right')}`;
    document.querySelector('#crumbs').innerHTML = `<a href="#/practice" aria-label="Practice home">${icon('home')}</a>${icon('right')}${parent}<span>${esc(label)}</span>`;
    document.title = `${label} · Insight`;
  };
  crumb();
  toggleMenu(false);
  const root = document.createElement('div');
  root.className = 'page';
  main.replaceChildren(root);
  root.innerHTML = '<p class="muted" role="status">Loading…</p>';
  const ctx = {root, current, crumb, parts, go:(...p)=>{ if(current()) location.hash=route(...p); }};
  try {
    if (!Object.hasOwn(views,page)) throw new Error('This page could not be found.');
    await views[page](ctx);
  } catch (e) {
    if (current()) {
      root.innerHTML = heading('Unable to open this page')+`<p role="alert">${esc(e.message)}</p><button class="secondary">Retry</button> `+back();
      root.querySelector('button').onclick = render;
    }
  }
  if (current()) {
    root.querySelector('h1')?.focus({preventScroll:true});
    window.scrollTo(0,0);
  }
}
window.addEventListener('hashchange', render);
render();
