import {api, back, countField, esc, heading, icon, levels, note, prefs, segments, title} from './ui.js';

let connection=null;
let checking=null;
export async function settings(ctx) {
  const {root}=ctx, p=prefs();
  root.innerHTML=heading('Settings')+back()+`<div class="settings-panels"><form class="panel stack">
    <h2>${icon('sliders')} Practice preferences</h2>
    ${countField(p.count)}${segments('Default difficulty','difficulty',levels,p.difficulty)}
    ${segments('Text size','size',['Standard','Large'],p.size)}
    <div><button class="primary">Save preferences</button></div><p role="status"></p></form>
    <section class="panel stack"><h2>${icon('studio')} AI availability <span class="pill" id="connection"></span></h2>
    <p>Check whether the configured model can respond to a short request.</p>
    <div><button class="secondary" id="check">Check connection</button></div><p id="ai-status" role="status"></p>
    <p class="hint">Saved quizzes and results are available when AI is offline.</p></section></div>`;
  const form=root.querySelector('form');
  form.onsubmit=e=>{
    e.preventDefault();
    const data=new FormData(form);
    const value={count:Number(data.get('count')),difficulty:data.get('difficulty'),size:data.get('size')};
    localStorage.setItem('insight:prefs',JSON.stringify(value));
    document.documentElement.dataset.size=value.size;
    note(form.querySelector('[role=status]'),'Preferences saved.');
  };
  const check=root.querySelector('#check'), pill=root.querySelector('#connection'), status=root.querySelector('#ai-status');
  function paint() {
    if (connection && Date.now()-connection.at>300000) connection=null;
    pill.textContent=checking?'Checking…':connection?.label || 'Not checked';
    pill.classList.toggle('green',!checking && connection?.label==='Available');
    check.disabled=!!checking;
    note(status,checking?'Contacting the model…':connection?.message || '',!checking && connection?.label==='Unavailable');
  }
  check.onclick=async()=>{
    if (checking) return;
    checking=api('/ai/check','POST',{}).then(data=>{
      if (data.connected!==true) throw new Error('The model did not confirm connectivity.');
      connection={label:'Available',message:'The model responded to this check.',at:Date.now()};
    }).catch(error=>{connection={label:'Unavailable',message:error.message,at:Date.now()};}).finally(()=>{checking=null;});
    paint();
    await checking;
    paint();
  };
  paint();
  if (checking) checking.then(paint);
}

export async function studio(ctx) {
  const [topics,saved]=await Promise.all([api('/topics'),api('/questions')]);
  if (!ctx.current()) return;
  const {root}=ctx;
  const letters=['A','B','C','D'];
  const states={supported:'Supported',ambiguous:'Multiple possible answers',no_valid_option:'No valid option',
    conflicting:'Conflicting evidence',provisional:'Needs further review',insufficient:'Insufficient evidence'};
  root.innerHTML=heading('Question studio','Create and edit questions in your local library.')+back()+
    `<div class="studio-grid"><form class="panel stack">
    <label>Open a question<select id="saved"></select></label>
    <div class="author-fields"><label>Topic<select name="topic">${topics.map(t=>`<option value="${esc(t.topic)}">${esc(title(t.topic))}</option>`).join('')}</select></label>
    <label>Concept<input name="concept" placeholder="e.g. Authentication" maxlength="70" required></label></div>
    ${segments('Difficulty','difficulty',levels,'Easy')}
    <label>Question text<textarea name="question" rows="2" maxlength="450" required></textarea></label>
    <fieldset><legend>Answer options</legend><div class="studio-options">${letters.map((letter,i)=>`<label><span>${letter}</span><input name="option${i}" required maxlength="200" aria-label="Option ${letter}"></label>`).join('')}</div></fieldset>
    <label>Correct option<select name="correct">${letters.map((l,i)=>`<option value="${i}">${l}</option>`).join('')}</select></label>
    <label>Rationale<textarea name="rationale" rows="3" maxlength="500" required placeholder="Explain why this option is correct."></textarea></label>
    <label>Source URL (optional)<input type="url" name="source_url" maxlength="1500" placeholder="https://"></label>
    <p class="hint">Sources are suggestions. Saving a factual claim may send its text and options for a paid evidence check. Keep personal information out of questions.</p>
    <div class="studio-buttons"><button class="primary" type="submit">Save question</button><button type="button" class="secondary" id="new">New question</button></div>
    <p role="status"></p></form>
    <aside class="panel preview"><h2>Authoring preview</h2><div id="preview"></div>
    <button class="secondary" id="practise" hidden>Practise this question ${icon('arrow')}</button></aside></div>`;
  const form=root.querySelector('form'), preview=root.querySelector('#preview'), status=form.querySelector('[role=status]');
  const selector=form.querySelector('#saved'), practise=root.querySelector('#practise');
  const submit=form.querySelector('[type=submit]');
  let editing=null;
  function choices() {
    selector.replaceChildren(new Option('Create a new question',''),...saved.map(q=>new Option(q.question,q.id)));
    selector.value=editing?.id || '';
  }
  function values() {
    const data=new FormData(form);
    const options=letters.map((_,i)=>data.get('option'+i).trim());
    return {question:data.get('question').trim(),options,topic:data.get('topic'),difficulty:data.get('difficulty').toLowerCase(),
      answer:options[Number(data.get('correct'))],concept:data.get('concept').trim(),rationale:data.get('rationale').trim(),
      source_url:data.get('source_url').trim()};
  }
  function update() {
    const q=values();
    preview.innerHTML=`<p class="hint">${esc(title(q.topic))} · ${esc(q.difficulty)} · ${esc(q.concept || 'Concept')}</p>
      <h3>${esc(q.question || 'Your question will appear here.')}</h3>${q.options.map((o,i)=>
      `<div class="preview-option ${o && Number(form.elements.correct.value)===i?'selected':''}"><b>${letters[i]}</b>${esc(o || 'Option '+letters[i])}
      ${o && Number(form.elements.correct.value)===i?'<small>Correct</small>':''}</div>`).join('')}
      <h3>Rationale</h3><p>${esc(q.rationale || 'Explain your choice.')}</p>
      ${q.source_url?`<p class="hint">Suggested source · ${esc(q.source_url)}</p>`:''}
      ${editing?`<p class="pill ${editing.state==='supported'?'green':''}">Saved v${editing.version} · ${esc(states[editing.state])}</p>`:''}`;
  }
  function load(row) {
    editing=row || null;
    form.reset();
    choices();
    if (row) {
      for (const field of ['topic','question','concept','rationale','source_url']) form.elements[field].value=row[field] || '';
      form.elements.difficulty.value=levels.find(l=>l.toLowerCase()===row.difficulty);
      row.options.forEach((o,i)=>form.elements['option'+i].value=o);
      form.elements.correct.value=row.options.indexOf(row.answer);
    }
    practise.hidden=row?.state!=='supported';
    submit.textContent=row?'Save changes':'Save question';
    update();
    note(status,'');
  }
  selector.onchange=()=>load(saved.find(q=>q.id===selector.value));
  root.querySelector('#new').onclick=()=>load(null);
  form.oninput=e=>{
    if (e.target===selector) return;
    practise.hidden=true;
    update(); note(status,'');
  };
  load(null);
  form.onsubmit=async e=>{
    e.preventDefault();
    if (submit.disabled) return;
    const q=values();
    if (!q.question || q.options.some(o=>!o) || new Set(q.options).size!==4) {
      note(status,'Enter a question and four distinct answer options.',true); return;
    }
    const fields=[...form.elements,practise];
    fields.forEach(el=>el.disabled=true);
    note(status,'Checking your question…');
    try {
      const data=editing?await api('/questions/'+editing.id,'PUT',{...q,version:editing.version}):await api('/questions','POST',q);
      if (!ctx.current()) return;
      const row={...q,...data};
      if (editing) saved.splice(saved.indexOf(editing),1);
      saved.unshift(row);
      fields.forEach(el=>el.disabled=false);
      load(row);
      const supported=row.state==='supported';
      note(status,supported?(row.adjusted?'Saved with a corrected answer or rationale. '+row.reason:'Question saved to the library.'):
        `Saved for editing. ${states[row.state]}. ${row.reason} This question is withheld from practice.`,!supported);
    } catch (error) {note(status,error.message,true);}
    finally {fields.forEach(el=>el.disabled=false);}
  };
  practise.onclick=async()=>{
    practise.disabled=true;
    try {
      const quiz=await api('/quizzes','POST',{topic:editing.topic,question_id:editing.id,count:1});
      const attempt=await api('/attempts','POST',{quiz_id:quiz.id});
      ctx.go('quiz',attempt.id,1);
    } catch (error) { note(status,error.message,true); }
    finally {practise.disabled=false;}
  };
}
