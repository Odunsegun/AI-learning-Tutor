const paths = {
  home: 'M3 10 12 3l9 7 M5 9v12h5v-7h4v7h5V9',
  practice: 'M6 4l14 8-14 8z',
  history: 'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0 M12 6v6l4 2',
  studio: 'm3 7 9-5 9 5-9 5z M3 12l9 5 9-5 M3 17l9 5 9-5',
  settings: 'm10 3 4 0 .7 2.3 2 .9 2.1-.7 2 3.5-1.6 1.7v2.6l1.6 1.7-2 3.5-2.1-.7-2 .9L14 21h-4l-.7-2.3-2-.9-2.1.7-2-3.5 1.6-1.7v-2.6L3.2 9l2-3.5 2.1.7 2-.9z M15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0',
  book: 'M12 6C9 4 6 4 2 5v14c4-1 7-1 10 1 3-2 6-2 10-1V5c-4-1-7-1-10 1z M12 6v14',
  arrow: 'M4 12h15m-6-6 6 6-6 6', back: 'M20 12H5m6-6-6 6 6 6',
  right: 'm9 5 7 7-7 7', down: 'm6 9 6 6 6-6', menu: 'M3 6h18 M3 12h18 M3 18h18',
  search: 'M16 10a6 6 0 1 1-12 0 6 6 0 0 1 12 0m-2 5 6 6',
  flag: 'M5 21V4c5-4 9 4 14 0v10c-5 4-9-4-14 0',
  spark: 'm10 3 2 6 6 2-6 2-2 6-2-6-6-2 6-2z M19 2v5m-2.5-2.5h5',
  sliders: 'M3 7h5m5 0h8M3 17h10m5 0h3 M13 7a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0 M18 17a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0',
  check: 'm4 12 5 5L20 6', warning: 'm12 3 10 18H2z M12 9v5m0 2v1',
  saved: 'M5 3h14v18l-7-4-7 4z', cross: 'm6 6 12 12 M18 6 6 18',
};
export function icon(name) {
  return `<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linejoin="round" stroke-linecap="round" aria-hidden="true"><path d="${paths[name]}"/></svg>`;
}
export const esc = value => String(value ?? '').replace(/[&<>"']/g, c =>
  ({'&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'})[c]);
export const route = (...parts) => '#/' + parts.map(encodeURIComponent).join('/');
export const names = {math:'Mathematics', science:'Science', intro:'Security fundamentals', identity:'Identity fundamentals',
  entra:'Microsoft Entra', security:'Microsoft Security', priva:'Privacy and compliance', cybersecurity:'Cybersecurity'};
export const cyber = ['intro','identity','entra','security','priva'];
export const title = key => Object.hasOwn(names, key) ? names[key] : key;
export const levels = ['Easy','Medium','Hard'];
export const back = (label='Back to practice', href='#/practice') => `<a class="back" href="${esc(href)}">${icon('back')}${esc(label)}</a>`;
export const heading = (name, subtitle='') => `<header class="page-heading"><h1 tabindex="-1">${esc(name)}</h1>${subtitle ? `<p>${esc(subtitle)}</p>` : ''}</header>`;
export function searchBox(label) {
  return `<label class="search">${icon('search')}<input type="search" aria-label="${esc(label)}" placeholder="${esc(label)}"></label>`;
}
export function segments(label, name, options, selected) {
  return `<fieldset><legend>${esc(label)}</legend><div class="segments">${options.map(value =>
    `<label><input type="radio" name="${esc(name)}" value="${esc(value)}" ${value===selected?'checked':''}><span>${esc(value)}</span></label>`).join('')}</div></fieldset>`;
}
export function countField(count, max=10, all=false) {
  const values = all ? Array.from({length:max},(_,i)=>i+1) :
    [...new Set([1,3,5,10,max,count])].filter(n=>n>0 && n<=max).sort((a,b)=>a-b);
  return `<div class="field"><label for="question-count">Questions</label><select id="question-count" name="count">${values.map(n=>`<option ${n===Math.min(count,max)?'selected':''}>${n}</option>`).join('')}</select></div>`;
}
export function prefs() {
  let stored;
  try { stored = JSON.parse(localStorage.getItem('insight:prefs')); } catch {}
  return {count:[1,3,5,10].includes(stored?.count)?stored.count:5, difficulty:levels.includes(stored?.difficulty)?stored.difficulty:'Medium',
    size:stored?.size==='Large'?'Large':'Standard'};
}
export async function api(path, method='GET', data) {
  const owner = localStorage.getItem('user_id') || crypto.randomUUID();
  localStorage.setItem('user_id', owner);
  const headers = {'X-Learner-ID':owner};
  if (data !== undefined) headers['Content-Type'] = 'application/json';
  let response;
  try { response = await fetch('/api'+path,{method,headers,body:JSON.stringify(data)}); }
  catch { throw new Error('Could not reach the tutor. Check your connection and retry.'); }
  if (response.status===204) return;
  const json = await response.json().catch(()=>({}));
  if (!response.ok) throw new Error(json.error || 'The request failed. Please retry.');
  return json;
}
export function note(el, message, error=false) {
  el.textContent = message;
  el.classList.toggle('error', error);
}
