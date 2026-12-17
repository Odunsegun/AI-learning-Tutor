import {api, back, countField, cyber, esc, heading, icon, levels, note, prefs, route, searchBox, segments, title} from './ui.js';

const descriptions = {math:'Numbers, algebra and calculus.',science:'Explore the natural world.',cybersecurity:'Security, identity and compliance.',
  intro:'Core security principles and terminology.', identity:'Authentication, authorization and identity concepts.',
  entra:'Identity and access management with Microsoft Entra.',security:'Microsoft security solutions and services.',priva:'Privacy, governance and compliance.'};
const describe = key => Object.hasOwn(descriptions,key) ? descriptions[key] : '';
function card(name, count, url, description, active=false) {
  return `<a class="topic-card ${active?'selected':''}" href="${esc(url)}" ${active?'aria-current="true"':''}>
    <span class="icon-tile">${icon('book')}</span><span class="card-copy"><strong>${esc(name)}</strong>
    ${description?`<span>${esc(description)}</span>`:''}<small>${count} question${count===1?'':'s'}</small></span>${icon('right')}</a>`;
}
function searchList(root, update) {
  const input = root.querySelector('input[type=search]');
  input.oninput = () => update(input.value.trim().toLowerCase());
  update(input.value.trim().toLowerCase());
}

function wireStart(ctx, form, source, makeData) {
  const button = form.querySelector('button[type=submit]');
  const status = form.querySelector('[role=status]');
  let busy = false;
  let savedQuiz = null;
  let signature = '';
  form.onsubmit = async event => {
    event.preventDefault();
    if (busy || button.disabled) return;
    const data = makeData(new FormData(form));
    if (!data.topic.trim()) { note(status,'Enter a topic to practise.',true); return; }
    busy = true;
    const fields = [...form.querySelectorAll('input,select,button[type=submit]')].filter(el=>!el.disabled);
    fields.forEach(el=>el.disabled=true);
    const original = button.textContent;
    button.textContent = source==='generated'?'Generating…':'Starting…';
    note(status, source==='generated'?'Creating questions and checking the answers…':'Opening your quiz…');
    try {
      const key = JSON.stringify(data);
      if (signature!==key || !savedQuiz) {
        savedQuiz = await api('/quizzes','POST',{...data,source});
        signature = key;
      }
      if (!ctx.current()) return;
      const attempt = await api('/attempts','POST',{quiz_id:savedQuiz.id});
      ctx.go('quiz',attempt.id,1);
    } catch (error) {
      note(status,error.message,true);
      button.textContent='Retry';
    } finally {
      fields.forEach(el=>el.disabled=false);
      if (button.textContent!=='Retry') button.textContent=original;
      busy = false;
    }
  };
}

export async function practice(ctx) {
  const {root} = ctx;
  const [topics, history, availability] = await Promise.all([api('/topics'),api('/history').catch(()=>null),api('/ai/status').catch(()=>null)]);
  if (!ctx.current()) return;
  const latest = history?.find(a=>a.status==='in_progress' && !a.unchecked);
  const settings = prefs();
  root.innerHTML = heading('What will you practise today?', 'Create a focused quiz, or choose a saved subject.')+
    `<section class="panel generator"><div class="section-title"><span class="icon-tile solid">${icon('spark')}</span><div><h2>Create a quiz</h2><p>Choose a specific topic for AI practice. We check each answer before you start.</p></div></div>
    <form><label for="custom-topic">Topic</label><input id="custom-topic" name="topic" required placeholder="e.g. Python decorators" maxlength="300">
    <div class="generator-controls">${countField(settings.count,10,true)}${segments('Difficulty','difficulty',levels,settings.difficulty)}
    <button type="submit" class="primary">${icon('spark')}Generate quiz</button></div>
    <p role="status"></p></form></section>
    <section class="library"><div class="section-bar"><div><h2>Subject library</h2><p>Practise with saved questions.</p></div>${searchBox('Search subjects or topics')}</div><div id="subjects" class="subject-grid"></div></section>
    ${latest?`<section class="panel resume"><span class="icon-tile">${icon('history')}</span><div><h2>Continue your quiz</h2><p>${esc(title(latest.topic))} · ${latest.answered} of ${latest.total} answered</p></div><a class="secondary" href="${route('quiz',latest.id)}">Resume quiz ${icon('arrow')}</a></section>`:''}`;
  const form = root.querySelector('form');
  const topic = form.elements.topic;
  topic.value = sessionStorage.getItem('insight:custom-topic') || '';
  topic.oninput = ()=>sessionStorage.setItem('insight:custom-topic',topic.value);
  wireStart(ctx,form,'generated',data=>({topic:data.get('topic').trim(),count:Number(data.get('count')),difficulty:data.get('difficulty').toLowerCase()}));
  if (availability?.configured===false) {
    form.querySelector('button').disabled=true;
    form.querySelector('[role=status]').innerHTML='AI generation is unavailable. Choose a saved subject or open <a href="#/settings">Settings</a>.';
  }
  const groups = new Map();
  for (const row of topics) {
    const key = cyber.includes(row.topic)?'cybersecurity':row.topic;
    if (!groups.has(key)) groups.set(key,[]);
    groups.get(key).push(row);
  }
  const sorted = [...groups].sort(([a],[b])=> {
    const order=['math','science','cybersecurity'];
    return (order.includes(a)?order.indexOf(a):3)-(order.includes(b)?order.indexOf(b):3) || title(a).localeCompare(title(b));
  });
  searchList(root, query=>{
    const shown = sorted.filter(([key,rows])=>[title(key),...rows.map(r=>title(r.topic))].join(' ').toLowerCase().includes(query));
    root.querySelector('#subjects').innerHTML = shown.map(([key,rows])=>card(title(key),
      rows.reduce((sum,r)=>sum+r.count,0),route('setup',key),describe(key))).join('') || '<p class="muted">No matching subjects.</p>';
  });
}

export async function setup(ctx) {
  const {root,parts} = ctx;
  const group = parts[0];
  const topics = await api('/topics');
  if (!ctx.current()) return;
  const rows = topics.filter(r=>group==='cybersecurity'?cyber.includes(r.topic):r.topic===group)
    .sort((a,b)=>cyber.indexOf(a.topic)-cyber.indexOf(b.topic));
  const selected = parts[1] || rows[0]?.topic;
  const row = rows.find(r=>r.topic===selected);
  if (!row) throw new Error('This topic is unavailable.');
  const settings=prefs();
  ctx.crumb(title(group));
  root.innerHTML=heading('Choose your practice')+back('Back to subjects')+
    `<div class="setup-grid"><section class="panel">${searchBox('Search topics')}<div class="topic-list"></div></section>
    <form class="panel stack"><header><h2>${esc(title(selected))}</h2><p>${esc(describe(selected))}</p></header>
    ${segments('Preferred difficulty','difficulty',levels,settings.difficulty)}${countField(settings.count,Math.min(row.count,50))}
    <p class="hint">If there are too few questions at this level, other levels fill the set.</p>
    <button class="primary" type="submit">Start quiz ${icon('arrow')}</button><p role="status"></p></form></div>`;
  searchList(root, query=>{
    root.querySelector('.topic-list').innerHTML=rows.filter(r=>title(r.topic).toLowerCase().includes(query)).map(r=>
      card(title(r.topic),r.count,route('setup',group,r.topic),'',r.topic===selected)).join('') || '<p>No matching topics.</p>';
  });
  wireStart(ctx,root.querySelector('form'),'bank',data=>({topic:selected,count:Number(data.get('count')),difficulty:data.get('difficulty').toLowerCase()}));
}

export async function historyView(ctx) {
  const rows=await api('/history');
  if (!ctx.current()) return;
  const {root}=ctx;
  root.innerHTML=heading('Your quiz history','Revisit a result or continue an unfinished quiz.')+
    `<div class="filters">${searchBox('Search quizzes')}${segments('Status','status',['All','Completed','In progress'],'All')}</div>
    <section><h2>Recent attempts</h2><div class="panel table-panel" id="attempts"></div></section>`+back();
  const update=()=>{
    const query=root.querySelector('[type=search]').value.trim().toLowerCase();
    const filter=root.querySelector('[name=status]:checked').value;
    const shown=rows.filter(a=>title(a.topic).toLowerCase().includes(query) &&
      (filter==='All' || (filter==='Completed')===(a.status==='submitted')));
    root.querySelector('#attempts').innerHTML=shown.length?`<table><thead><tr><th>Quiz</th><th>Source</th><th>Status</th><th>Result</th><th><span class="sr-only">Action</span></th></tr></thead>
      <tbody>${shown.map(a=>{
        const done=a.status==='submitted';
        return `<tr><th scope="row">${esc(title(a.topic))}</th><td data-label="Source">${a.source==='bank'?'Saved library':a.source_attempt_id?'AI follow-up':'AI generated'}</td>
          <td data-label="Status"><span class="pill ${done?'green':''}">${done?'Completed':a.unchecked?'Unchecked key':'In progress'}</span></td>
          <td data-label="Result">${done?a.correct:a.answered} of ${a.total} ${done?'correct':'answered'}</td>
          <td>${!done && a.unchecked?'<a href="#/practice">Create new quiz</a>':`<a href="${route(done?'results':'quiz',a.id)}">${done?'View results':'Resume quiz'}</a>`}</td></tr>`;
      }).join('')}</tbody></table>`:
      `<div class="empty">${icon('history')}<h3>${rows.length?'No matching attempts':'No quizzes yet'}</h3><p>${rows.length?'Try another search or status.':'Your quizzes will appear here once you start practising.'}</p></div>`;
  };
  root.querySelector('.filters').oninput=update;
  update();
}
