import {api,back,esc,heading,icon,note,route} from './ui.js';

const reasons={incorrect:'Incorrect answer',ambiguous:'More than one valid answer',none:'No valid answer',unclear:'Unclear wording'};
const labels={supported:'Answer supported',corrected:'Question corrected',unreviewed:'Unreviewed question',
  ambiguous:'Multiple possible answers',no_valid_option:'No valid option',conflicting:'Conflicting evidence',
  provisional:'Further review needed',insufficient:'Insufficient evidence',inconsistent:'Inconsistent answer'};

function reference(s) {
  const link=s.url?.startsWith('https://')?`<a href="${esc(s.url)}" target="_blank" rel="noopener noreferrer">${esc(s.title || s.publisher)} ↗</a>${s.title?`<small> · ${esc(s.publisher)}</small>`:''}`:'Calculation';
  return `<div class="reference"><strong>${link}</strong><p>${esc(s.basis)}</p>
    ${s.kind==='web'?`<small>AI summary · Retrieved ${esc(s.retrieved_at.slice(0,10))}</small>`:''}</div>`;
}

export async function evidenceReview(ctx) {
  const [id,item]=ctx.parts, path='/attempts/'+encodeURIComponent(id)+'/items/'+encodeURIComponent(item);
  const {root}=ctx;
  const data=await api(path+'/review');
  if (!ctx.current()) return;
  const accepted=data.state==='supported';
  const label=data.report && accepted?'Answer retained':labels[data.state];
  root.innerHTML=heading('Question review')+back('Back to results',route('results',id))+
    `<div class="quiz-grid"><section class="panel stack">
      <h2><span class="question-tag">Q${data.position}</span>${esc(data.question)}</h2>
      <div><h3>Original answer</h3><p class="original-key">${esc(data.original_answer)}</p></div>
      ${data.report?`<p><strong>Reported concern</strong> · ${esc(reasons[data.report.reason])} ${esc(data.report.note)}</p>`:''}
      <div class="review-state ${accepted?'supported':''}">${icon(accepted?'check':'warning')}<strong>${esc(label)}</strong></div>
      ${data.correction?`<p><strong>Updated answer</strong> · ${esc(data.correction)}</p>`:''}
      <div><h3>Reasoning</h3><p>${esc(data.reason || data.rationale || 'No evidence check has been recorded.')}</p></div>
      <small>Version ${data.version}${data.checked_at?' · Checked '+esc(data.checked_at.slice(0,10)):''}</small>
    </section><aside class="panel stack"><h2>Sources</h2>${data.sources.map(reference).join('') || '<p>No supporting sources recorded.</p>'}</aside></div>
    <section class="panel review-next"><h2>What happens next</h2>
      <p>Your original score and selection stay saved. ${accepted || data.state==='unreviewed'?'':'This version is excluded from future recommendations.'}</p></section>
    ${data.current?`<form class="panel stack report"><h2>Report a problem</h2>
      <fieldset><legend>Reason</legend><div class="reason-grid">${Object.entries(reasons).map(([value,label])=>
        `<label><input required type="radio" name="reason" value="${value}">${label}</label>`).join('')}</div></fieldset>
      <label>Note (optional)<textarea name="note" maxlength="500" rows="2" placeholder="Add any details for local review."></textarea></label>
      <p class="hint">Submitting a report starts a check that may use paid search. Your note stays on this device.</p>
      <div><button class="primary">Submit report</button></div><p role="status"></p></form>`:
      '<p class="notice">A newer version is available for future quizzes.</p>'}`;
  const form=root.querySelector('form');
  if (!form) return;
  form.onsubmit=async e=>{
    e.preventDefault();
    const button=form.querySelector('button'), status=form.querySelector('[role=status]');
    if (button.disabled) return;
    button.disabled=true;
    note(status,'Checking the question against available evidence…');
    try {
      await api(path+'/reports','POST',Object.fromEntries(new FormData(form)));
      if (ctx.current()) {
        await evidenceReview(ctx);
        root.querySelector('h1')?.focus();
      }
    } catch (error) {note(status,error.message,true);button.disabled=false;}
  };
}
