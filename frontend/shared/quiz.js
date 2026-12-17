import {api, back, cyber, esc, heading, icon, levels, note, prefs, route, segments, title} from './ui.js';
import {Drafts} from './drafts.js';

const sessions = new Map();
const itemLabel = (item,id) => item.options.find(o=>o.id===id)?.text || 'No answer selected';
const answered = attempt => attempt.items.filter(i=>i.selected_option_id!==null).length;
const keyFor = id => 'insight:draft:'+localStorage.getItem('user_id')+':'+id;

export function releaseIdleAttempts() {
  for (const [id,state] of sessions) {
    if (!state.inFlight && !state.changed.size && !state.finalizing) sessions.delete(id);
  }
}

async function session(ctx) {
  const id=ctx.parts[0];
  const path='/attempts/'+encodeURIComponent(id);
  let state=sessions.get(id);
  if (state?.finalizing) {
    await state.finalizing.catch(()=>{});
    if (!ctx.current()) return;
    state=sessions.get(id);
  }
  if (!state) {
    const attempt=await api(path);
    if (!ctx.current()) return;
    if (attempt.status==='submitted') { ctx.go('results',id); return; }
    state=new Drafts(attempt, answers=>api(path+'/answers','PUT',{answers}),sessionStorage,keyFor(id));
    sessions.set(id,state);
    if (state.changed.size) state.flush();
  }
  return state;
}
function saveInfo() {
  return '<div class="save-info"><span role="status" class="save-message"></span><button class="text-button retry-save" hidden>Retry save</button></div>';
}
function bindSave(ctx, state, onChange=()=>{}) {
  const {root}=ctx;
  state.notify=()=>{
    if (!ctx.current()) return;
    const status=root.querySelector('.save-message');
    const message=state.error?'Changes unsaved. '+state.error:state.inFlight?'Saving…':'Changes saved';
    note(status,message,!!state.error);
    root.querySelector('.retry-save').hidden=!state.error;
    onChange();
  };
  root.querySelector('.retry-save').onclick=()=>state.flush();
  state.notify();
}
export async function player(ctx) {
  const state=await session(ctx);
  if (!state || !ctx.current()) return;
  const {attempt}=state;
  const id=attempt.id;
  const last=Number(sessionStorage.getItem('insight:position:'+id)) || 1;
  const requested=Number(ctx.parts[1] || last);
  const n=Number.isInteger(requested)?Math.max(1,Math.min(attempt.items.length,requested)):1;
  const item=attempt.items[n-1];
  sessionStorage.setItem('insight:position:'+id,String(n));
  ctx.crumb(title(attempt.topic));
  const count=attempt.items.length;
  const {root}=ctx;
  root.innerHTML=back()+heading(title(attempt.topic),`Question ${n} of ${count}`)+
    generationLabel(attempt)+
    `<div class="quiz-grid"><section class="panel question-panel"><fieldset class="options"><legend>${esc(item.question)}</legend>
      ${item.options.map((o,index)=>`<label class="answer"><input type="radio" name="choice" value="${esc(o.id)}" ${o.id===item.selected_option_id?'checked':''}>
        <b class="letter">${String.fromCharCode(65+index)}</b><span>${esc(o.text)}</span></label>`).join('')}</fieldset></section>
      <aside class="panel navigator"><h2>Question navigator</h2><nav class="numbers" aria-label="Question navigator"></nav>
      <p class="progress-text"></p><div class="progress-track"><i></i></div>
      <label class="flag">${icon('flag')}Flag for review<input type="checkbox" ${item.flagged?'checked':''}></label></aside></div>
    <footer class="player-bar"><div>${n>1?`<a class="secondary" href="${route('quiz',id,n-1)}">${icon('back')}Previous</a>`:'<button class="secondary" disabled>Previous</button>'}
    ${saveInfo()}</div><div>${n<count?`<a class="primary" href="${route('quiz',id,n+1)}">Next ${icon('arrow')}</a>`:''}
    <a class="${n===count?'primary':'secondary'}" href="${route('review',id)}">Review answers</a></div></footer>`;
  function updateNavigator() {
    root.querySelector('.numbers').innerHTML=attempt.items.map((q,i)=>{
      const label=`Question ${i+1}, ${q.selected_option_id?'answered':'unanswered'}${q.flagged?', flagged':''}`;
      return `<a class="number ${q.selected_option_id?'filled':''}" href="${route('quiz',id,i+1)}" aria-label="${esc(label)}" title="${esc(label)}"
        ${i===n-1?'aria-current="step"':''}>${i+1}${q.flagged?icon('flag'):q.selected_option_id?'<i class="dot"></i>':''}</a>`;
    }).join('');
    root.querySelector('.progress-text').textContent=`${answered(attempt)} of ${count} answered`;
    root.querySelector('.progress-track i').style.width=(answered(attempt)/count*100)+'%';
  }
  root.querySelector('.options').onchange=e=>state.edit(item,{selected_option_id:e.target.value});
  root.querySelector('.flag input').onchange=e=>state.edit(item,{flagged:e.target.checked});
  bindSave(ctx,state,updateNavigator);
}

export async function review(ctx) {
  const state=await session(ctx);
  if (!state || !ctx.current()) return;
  const {attempt}=state, {id,items}=attempt;
  const missing=items.length-answered(attempt);
  const firstMissing=items.findIndex(i=>!i.selected_option_id)+1;
  const {root}=ctx;
  root.innerHTML=heading('Review your answers',`${answered(attempt)} of ${items.length} questions answered`)+
    `<div class="panel table-panel"><table class="review-table"><thead><tr><th>#</th><th>Question</th><th>Your answer</th><th>Status</th><th><span class="sr-only">Edit</span></th></tr></thead>
    <tbody>${items.map((q,i)=>`<tr><td data-label="Question">${i+1}</td><th scope="row">${esc(q.question)}</th>
      <td class="review-answer" data-label="Your answer">${esc(itemLabel(q,q.selected_option_id))}</td><td data-label="Status">${q.selected_option_id?'Answered':'Unanswered'}${q.flagged?' · Flagged':''}</td>
      <td><a href="${route('quiz',id,i+1)}" aria-label="Edit question ${i+1}">Edit</a></td></tr>`).join('')}</tbody></table></div>
    ${missing?`<div class="notice warning">${icon('warning')}<div><strong>${missing} question${missing===1?' is':'s are'} unanswered.</strong><p>Return to finish, or submit with these items earning zero credit.</p></div></div>`:''}
    <div class="actions">${missing?`<a class="primary" href="${route('quiz',id,firstMissing)}">Keep answering</a>`:''}
      <button class="${missing?'secondary':'primary'}" id="finish">${missing?`Submit with ${missing} unanswered`:'Submit quiz'}</button>${saveInfo()}</div>
    <p class="submit-status" role="status"></p>${back('Back to quiz',route('quiz',id))}`;
  bindSave(ctx,state);
  const submit=root.querySelector('#finish');
  submit.onclick=async()=>{
    if (state.finalizing) return;
    submit.disabled=true;
    const status=root.querySelector('.submit-status');
    note(status,'Submitting your quiz…');
    state.finalizing=(async()=>{
      if (!await state.flush()) throw new Error('Save your changes before submitting.');
      await api('/attempts/'+id+'/submit','POST',{});
      sessions.delete(id);
      sessionStorage.removeItem(keyFor(id));
    })();
    try {
      await state.finalizing;
      ctx.go('results',id);
    } catch (error) { note(status,error.message,true); }
    finally { state.finalizing=null; submit.disabled=false; }
  };
}

function generationLabel(quiz) {
  if (quiz.source!=='generated') return '';
  const origin=quiz.source_attempt_id?` <a href="${route('results',quiz.source_attempt_id)}">View original result</a>`:'';
  const type=quiz.source_attempt_id?'AI-generated follow-up':'AI-generated quiz';
  const details=quiz.unchecked?'This historical score predates answer checks. The key is unavailable.':'Automated checks can miss mistakes.';
  return `<p class="generation-label">${icon('spark')}<span><b>${type}</b> · ${details}${origin}</span></p>`;
}

function studyNote(q) {
  const source=q.source_url?.startsWith('https://') ?
    `<a href="${esc(q.source_url)}" target="_blank" rel="noopener noreferrer">${esc(q.evidence?.publisher || 'Microsoft Learn')}</a>`:'';
  const check=q.evidence?.kind==='calculation'?'Calculation checked':q.evidence?.kind==='web'?'Source checked by AI':
    q.review_state==='unreviewed'?'Unreviewed question':'Reviewed note';
  if (!q.rationale) return '<small>Saved question · Unreviewed</small>';
  return `<p>${esc(q.rationale)}</p><small>${esc(q.concept)} · ${check}${source?' · '+source:''}</small>`;
}

function answerReview(result) {
  const open=Math.max(0,result.items.findIndex(q=>q.outcome==='incorrect'));
  return result.items.map((q,i)=>`<details class="panel" ${i===open?'open':''}>
    <summary><small>Q${i+1}</small><strong>${esc(q.question)}</strong><span class="outcome ${esc(q.outcome)}">${esc(q.outcome)}</span>${icon('down')}</summary>
    <div class="result-body"><p><b>Your answer</b> ${esc(itemLabel(q,q.selected_option_id))}</p>
    ${result.unchecked?'':q.review_notice?`<p>Content review · ${esc(q.review_notice.replaceAll('_',' '))}. Excluded from recommendations.</p>`:`<p class="key"><b>Correct answer</b> ${esc(itemLabel(q,q.correct_option_id))}</p>${studyNote(q)}`}
    ${!result.unchecked && !q.review_notice && q.outcome==='incorrect'?`<button class="secondary explain" data-index="${i}">${icon('spark')}Explain this answer</button><p role="status"></p>`:''}
    ${result.unchecked?'':`<a class="review-link" href="${route('evidence',result.attempt_id,q.id)}">Question review and reports ${icon('right')}</a>`}
    </div></details>`).join('');
}

function nextPractice(result) {
  const misses=result.missed_concepts || [];
  const bank=result.source==='generated'?'#/practice':route('setup',cyber.includes(result.topic)?'cybersecurity':result.topic,result.topic);
  const fallback=`<a class="${misses.length?'secondary':'primary'}" href="${bank}">${icon('book')}Saved practice</a>`;
  if (!misses.length) {
    const message=result.total && result.correct===result.total?'All answers correct. Try a harder level or explore another subject.':
      result.unanswered?'Try another set and revisit the questions you skipped.':'Choose another saved set to keep practising.';
    return `<h2>Next practice</h2><p>${message}</p>${fallback}`;
  }
  return `<h2>Concepts to revisit</h2><p>From your answers in this quiz</p>
    <ul class="concepts">${misses.map(c=>`<li><strong>${esc(c.concept)}</strong>Missed ${c.missed} of ${c.answered} answered</li>`).join('')}</ul>
    <div class="targeted"></div>${fallback}`;
}

function targeted(ctx,path,saved,count) {
  const panel=ctx.root.querySelector('.targeted');
  if (!panel) return;
  if (saved) {
    panel.innerHTML=`<a class="primary" href="${route(saved.completed?'results':'quiz',saved.attempt_id)}">${saved.completed?'View follow-up results':'Resume follow-up'} ${icon('arrow')}</a>`;
    return;
  }
  panel.innerHTML=`<form class="stack"><h3>Targeted practice</h3>
    <p>Generate five new questions on ${count>5?'the first five concepts':count===1?'this concept':'these concepts'}.</p>
    ${segments('Difficulty','difficulty',levels,prefs().difficulty)}
    <button class="primary">${icon('spark')}Generate follow-up</button><p role="status"></p></form>`;
  const form=panel.querySelector('form'), button=form.querySelector('button'), status=form.querySelector('[role=status]');
  form.onsubmit=async event=>{
    event.preventDefault();
    if (button.disabled) return;
    const difficulty=form.elements.difficulty.value.toLowerCase();
    button.disabled=form.querySelector('fieldset').disabled=true;
    note(status,'Creating and checking five questions…');
    try {
      const next=await api(path+'/follow-up','POST',{difficulty});
      ctx.go(next.completed?'results':'quiz',next.attempt_id);
    } catch (error) {
      note(status,error.message,true);
      button.textContent='Retry follow-up';
      button.disabled=form.querySelector('fieldset').disabled=false;
    }
  };
}

function bindCoaching(ctx,result,path,saved) {
  ctx.root.querySelectorAll('.explain').forEach(button=>{
    const item=result.items[Number(button.dataset.index)];
    const status=button.nextElementSibling;
    const show=text=>{
      note(status,'AI coaching · '+text);
      button.hidden=true;
    };
    if (saved?.[item.id]) { show(saved[item.id]); return; }
    button.onclick=async()=>{
      if (button.disabled) return;
      button.disabled=true;
      note(status,'Preparing your explanation…');
      try {
        const data=await api(path+'/feedback','POST',{item_id:item.id});
        show(data.explanation);
      } catch (error) {
        note(status,error.message,true);
        button.textContent='Retry explanation';
        button.disabled=false;
      }
    };
  });
}

export async function results(ctx) {
  const path='/attempts/'+encodeURIComponent(ctx.parts[0]);
  const result=await api(path+'/result');
  if (!ctx.current()) return;
  const {root}=ctx;
  ctx.crumb('Results');
  root.innerHTML=heading('Quiz results',title(result.topic))+generationLabel(result)+
    `<div class="score"><strong>${result.correct} of ${result.total} correct</strong><span>${icon('check')}${result.correct} correct</span>
    <span>${icon('cross')}${result.incorrect} incorrect</span><span>${result.unanswered} unanswered</span>
    ${result.withheld?`<span>${result.withheld} withheld from scoring</span>`:''}</div>
    <div class="quiz-grid"><section><h2>Answer review</h2><div class="result-list">${answerReview(result)}</div></section>
    <aside class="panel next">${nextPractice(result)}</aside></div>
    <div class="actions">${back()}<a href="#/history">View history</a></div>`;
  if (!result.incorrect || result.unchecked) return;
  // This read is local only. The score and study notes are already on screen.
  root.querySelectorAll('.explain').forEach(button=>button.disabled=true);
  const saved=await api(path+'/feedback').catch(()=>null);
  if (!ctx.current()) return;
  targeted(ctx,path,saved?.follow_up,result.missed_concepts?.length);
  bindCoaching(ctx,result,path,saved?.explanations);
  root.querySelectorAll('.explain').forEach(button=>button.disabled=false);
  if (!saved || (await api('/ai/status').catch(()=>null))?.configured===false) {
    if (!ctx.current()) return;
    const message=document.createElement('p');
    message.className='hint';
    message.textContent=saved?'AI is unavailable. Saved practice and previous coaching still work.':
      'Could not load saved coaching. Retry an explanation or use saved practice.';
    root.querySelector('.next').append(message);
  }
}
