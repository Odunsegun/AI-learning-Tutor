const {test,before,after} = require('node:test');
const assert = require('node:assert/strict');
const {once} = require('node:events');
const {createInterface} = require('node:readline');
const {spawn} = require('node:child_process');
const path = require('node:path');
const {chromium} = require('playwright');

let server,browser,base;
before(async()=>{
  const python = process.env.TUTOR_PYTHON || path.resolve(process.platform==='win32'?'.venv/Scripts/python.exe':'.venv/bin/python');
  server=spawn(python,['-u','tests/serve_workspace.py'],{stdio:['pipe','pipe','inherit'],windowsHide:true});
  const lines=createInterface({input:server.stdout});
  const [url]=await Promise.race([once(lines,'line'),once(server,'exit').then(()=>{throw Error('Fixture failed to start');})]);
  base=url.trim();
  browser=await chromium.launch({channel:process.env.INSIGHT_BROWSER || 'chrome',headless:true});
});
after(async()=>{
  try { await browser?.close(); }
  finally { if(server && server.exitCode===null) {const done=once(server,'exit'); server.stdin.end(); await done;} }
});
async function pageFor(width) {
  const ctx=await browser.newContext({viewport:{width,height:860},deviceScaleFactor:process.env.INSIGHT_CAPTURE_DIR?2:1});
  const page=await ctx.newPage();
  page.setDefaultTimeout(7000);
  return page;
}
async function navigate(page,label) {
  if(await page.locator('#menu').isVisible()) await page.locator('#menu').click();
  await page.locator('#sidebar').getByRole('link',{name:label,exact:true}).click();
}
async function fit(page) {
  const size=await page.evaluate(()=>[document.documentElement.scrollWidth,innerWidth]);
  assert.ok(size[0]<=size[1], 'Horizontal overflow: '+size);
  const clippedTable=await page.locator('.table-panel').evaluateAll(panels=>
    panels.some(panel=>panel.scrollWidth>panel.clientWidth+1));
  assert.equal(clippedTable,false,'Table extends outside its panel at '+size[1]+'px');
  for (const segment of await page.locator('.segments span:visible').all()) {
    const problem=await segment.evaluate(span=>{
      const range=document.createRange();
      range.selectNodeContents(span);
      const text=range.getBoundingClientRect();
      const box=span.getBoundingClientRect();
      const group=span.closest('.segments').getBoundingClientRect();
      if (range.getClientRects().length!==1) return 'wrapped';
      if (Math.abs(box.top-group.top-1)>1 || Math.abs(group.bottom-box.bottom-1)>1) return 'unfilled';
      if (Math.abs(text.left+text.width/2-box.left-box.width/2)>1 ||
          Math.abs(text.top+text.height/2-box.top-box.height/2)>2) return 'off-center';
      return null;
    });
    assert.equal(problem,null,'Segment '+await segment.textContent()+' at '+size[1]+'px: '+problem);
  }
  const brokenWord=await page.locator('main').evaluate(main=>{
    const walker=document.createTreeWalker(main,NodeFilter.SHOW_TEXT);
    const range=document.createRange();
    while (walker.nextNode()) {
      const node=walker.currentNode;
      if (node.parentElement.closest('select,textarea,.sr-only')) continue;
      for (const match of node.data.matchAll(/[\p{L}\p{N}]+/gu)) {
        range.setStart(node,match.index);
        range.setEnd(node,match.index+match[0].length);
        const rects=Array.from(range.getClientRects());
        if (rects.some(rect=>rect.top!==rects[0].top)) return match[0];
      }
    }
    return null;
  });
  assert.equal(brokenWord,null,'Word split across lines at '+size[1]+'px on '+page.url()+': '+brokenWord);
}
async function screenshot(page,file) {
  if(process.env.INSIGHT_QA_DIR) await page.screenshot({path:path.join(process.env.INSIGHT_QA_DIR,file+'.png'),fullPage:true});
}
async function capture(page,name) {
  await fit(page);
  if (!process.env.INSIGHT_CAPTURE_DIR) return;
  // Fit the whole page in the viewport so the fixed navigation rail spans the capture.
  const viewport=page.viewportSize();
  const height=await page.evaluate(()=>document.documentElement.scrollHeight);
  if (viewport.width>760 && height>viewport.height) await page.setViewportSize({...viewport,height});
  await page.mouse.move(0,0);
  await page.evaluate(()=>window.scrollTo(0,0));
  await page.screenshot({path:path.join(process.env.INSIGHT_CAPTURE_DIR,name+'.png'),fullPage:true});
  await page.setViewportSize(viewport);
}

async function tabTo(page,locator,reverse=false) {
  await locator.waitFor({state:'attached'});
  for (let n=0;n<32;n++) {
    if (await locator.evaluate(el=>el===document.activeElement)) {
      assert.ok(await locator.evaluate(el=>el.matches(':focus-visible')));
      return;
    }
    await page.keyboard.press(reverse?'Shift+Tab':'Tab');
  }
  assert.fail('Unreachable by keyboard: '+locator);
}

function publicAttempt(attempt) {
  assert.equal(attempt.status,'in_progress');
  assert.equal(attempt.items.length,5);
  assert.deepEqual(Object.keys(attempt).sort(),['id','items','quiz_id','source','source_attempt_id','status','topic']);
  for (const item of attempt.items) {
    assert.deepEqual(Object.keys(item).sort(),['flagged','id','options','question','selected_option_id']);
    assert.equal(item.options.length,4);
    for (const option of item.options) assert.deepEqual(Object.keys(option).sort(),['id','text']);
  }
}

test('release journey in Chrome with keyboard, private drafts, mock coaching and saved follow-up',async()=>{
  const page=await pageFor(1440);
  const errors=[],posts=[];
  const link=name=>page.getByRole('link',{name,exact:true});
  const button=name=>page.getByRole('button',{name,exact:true});
  const text=value=>page.getByText(value,{exact:true});
  const enter=async locator=>{await tabTo(page,locator);await page.keyboard.press('Enter');};
  const mock={'X-Test-Provider':'identity'};
  page.on('pageerror',e=>errors.push(e.message));
  page.on('console',m=>{
    if (/sk-[\w-]{16,}|Bearer\s+\S+|OPENAI_API_KEY\s*=/i.test(m.text())) errors.push('Possible credential in browser console');
  });
  page.on('request',r=>{
    if (r.method()==='POST') posts.push(new URL(r.url()).pathname);
    if (new URL(r.url()).origin!==base) errors.push('Unexpected external request');
  });
  // Simulated learner choices. Authentication is deliberately confused with authorization.
  const choices=new Map([
    ['What is the main purpose of authentication?', 'Grant access to resources'],
    ['What is the difference between authentication and authorization?', 'Authentication verifies identity, authorization grants access'],
    ['Which model assumes that no device or user is trusted by default, even inside the network?', 'Zero Trust'],
    ['Which service provides identity and access management in Microsoft solutions?', 'Microsoft Entra ID'],
    ['What is Active Directory primarily used for?', 'Managing domain-based identity and access'],
    ['Which of the following best describes federation in identity management?', 'Linking identity systems across organizations'],
    ["What is the concept of 'identity as the security perimeter' referring to?", 'Using identity verification to secure access to all systems'],
  ]);
  try {
    console.log('Release browser',page.context().browser().version());
    await page.setExtraHTTPHeaders(mock);
    await page.goto(base);
    await page.getByRole('heading',{name:'What will you practise today?'}).waitFor();
    assert.equal(await page.locator('.resume').count(),0);
    await enter(page.getByRole('link',{name:/Cybersecurity/}));
    await enter(page.getByRole('link',{name:/Identity fundamentals/}));
    await page.getByRole('heading',{name:'Identity fundamentals',exact:true}).waitFor();
    await tabTo(page,page.locator('[name=difficulty]:checked'));
    await page.keyboard.press('ArrowLeft');
    assert.equal(await page.locator('[name=difficulty]:checked').inputValue(),'Easy');
    await tabTo(page,page.getByLabel('Questions',{exact:true}));
    assert.equal(await page.locator('[name=count]').inputValue(),'5');
    const started=page.waitForResponse(r=>r.url()===base+'/api/attempts' && r.request().method()==='POST');
    await enter(button('Start quiz'));
    const response=await started, attempt=await response.json();
    publicAttempt(attempt);
    const headers={'X-Learner-ID':response.request().headers()['x-learner-id']};
    const path=base+'/api/attempts/'+attempt.id;
    const checkDraft=async()=>{
      const draft=await page.request.get(path,{headers});
      assert.match(draft.headers()['cache-control'],/no-store/);
      const data=await draft.json();
      publicAttempt(data);
      for (const suffix of ['/result','/feedback','/items/'+attempt.items[0].id+'/review']) {
        const blocked=await page.request.get(path+suffix,{headers});
        assert.equal(blocked.status(),409);
        assert.deepEqual(Object.keys(await blocked.json()),['error']);
      }
      return data;
    };
    await checkDraft();
    for (let i=0;i<5;i++) {
      await text('Question '+(i+1)+' of 5').waitFor();
      const label=choices.get(await page.locator('.options legend').innerText());
      assert.ok(label);
      const index=(await page.locator('.answer span').allTextContents()).indexOf(label);
      assert.ok(index>=0);
      await tabTo(page,page.locator('.answer input').first());
      if (!index) await page.keyboard.press('Space');
      for (let n=0;n<index;n++) await page.keyboard.press('ArrowDown');
      await text((i+1)+' of 5 answered').waitFor();
      if (i===1) {
        await tabTo(page,page.getByLabel('Flag for review'));
        await page.keyboard.press('Space');
      }
      await text('Changes saved').waitFor();
      if (i===2) {
        await enter(link('Previous'));
        await text('Question 2 of 5').waitFor();
        assert.ok(await page.getByLabel('Flag for review').isChecked());
        await enter(link('Next'));
        await text('Question 3 of 5').waitFor();
        await enter(link('Back to practice'));
        await link('Resume quiz').waitFor();
        await capture(page,'practice');
        await page.reload();
        await enter(link('Resume quiz'));
        await text('Question 3 of 5').waitFor();
        await text('Changes saved').waitFor();
        assert.ok(await page.locator('.answer input').nth(index).isChecked());
        await capture(page,'quiz');
        await page.setViewportSize({width:390,height:844});
        await capture(page,'quiz-mobile');
        await tabTo(page,page.locator('#menu'),true);
        await page.keyboard.press('Enter');
        await page.locator('#sidebar.open').waitFor();
        await page.keyboard.press('Escape');
        assert.ok(await page.locator('#menu').evaluate(el=>document.activeElement===el));
        await page.setViewportSize({width:1440,height:860});
      }
      await enter(link(i===4?'Review answers':'Next'));
    }
    await text('5 of 5 questions answered').waitFor();
    for (const width of [1440,1024,800,390,320]) {
      await page.setViewportSize({width,height:860});
      await fit(page);
    }
    await page.setViewportSize({width:1440,height:860});
    await capture(page,'review');
    const finalDraft=await checkDraft();
    assert.ok(finalDraft.items.every(q=>q.selected_option_id));
    assert.ok(finalDraft.items[1].flagged);
    assert.equal(posts.filter(p=>p.endsWith('/submit')).length,0);
    await enter(button('Submit quiz'));
    await text('4 of 5 correct').waitFor();
    assert.equal(posts.filter(p=>p.endsWith('/submit')).length,1);
    const original=await (await page.request.get(path+'/result',{headers})).json();
    assert.deepEqual(original.missed_concepts,[{concept:'Authentication',missed:1,answered:1}]);
    await enter(button('Explain this answer'));
    await page.getByText(/AI coaching .*Mock response/).waitFor();
    await page.reload();
    await page.getByText(/AI coaching .*Mock response/).waitFor();
    assert.equal(posts.filter(p=>p.endsWith('/feedback')).length,1);
    await capture(page,'results-mock');
    const child=page.waitForResponse(r=>r.url()===path+'/follow-up');
    await enter(button('Generate follow-up'));
    const followUp=await (await child).json();
    assert.equal(followUp.source_attempt_id,attempt.id);
    await text('Question 1 of 5').waitFor();
    const next=await (await page.request.get(base+'/api/attempts/'+followUp.attempt_id,{headers})).json();
    publicAttempt(next);
    assert.equal(next.source_attempt_id,attempt.id);
    await page.setExtraHTTPHeaders({});
    await link('View original result').click();
    await page.getByText(/AI is unavailable/).waitFor();
    await page.getByText(/AI coaching .*Mock response/).waitFor();
    await text('4 of 5 correct').waitFor();
    await link('Resume follow-up').click();
    await text('Question 1 of 5').waitFor();
    assert.equal(posts.filter(p=>p.endsWith('/follow-up')).length,1);
    assert.deepEqual(await (await page.request.get(path+'/result',{headers})).json(),original);
    await navigate(page,'History');
    await link('View results').waitFor();
    await capture(page,'history');
    await navigate(page,'Question studio');
    const form=page.locator('form');
    await form.locator('[name=topic]').selectOption('identity');
    await form.getByLabel('Concept',{exact:true}).fill('Authorization');
    await form.getByLabel('Question text').fill('What does authorization determine?');
    const options=['How a user proves their identity','Whether data is encrypted',
      'Which resources a user may access','How long a password must be'];
    for (const [i,option] of options.entries()) await form.locator('[name=option'+i+']').fill(option);
    await form.getByLabel('Correct option').selectOption('2');
    await form.getByLabel('Rationale',{exact:true}).fill('Authorization determines which actions a user can take on a resource, such as reading or editing a file.');
    await form.getByLabel('Source URL (optional)').fill('https://learn.microsoft.com/en-us/entra/identity-platform/authentication-vs-authorization');
    await page.locator('.preview-option.selected').getByText('Correct').waitFor();
    await page.keyboard.press('Tab');
    await capture(page,'studio');
    assert.deepEqual(errors,[]);
  } finally {await page.context().close();}
});

for (const width of [1360,375]) {
  test('bank journey with reload, review, saved flags, history and preferences at '+width+'px',async()=>{
    const page=await pageFor(width);
    const errors=[];
    let submits=0, creations=0;
    page.on('pageerror',e=>errors.push(e.message));
    page.on('request',r=>{
      if(r.method()==='POST' && r.url().endsWith('/submit')) submits++;
      if(r.method()==='POST' && r.url().endsWith('/quizzes')) creations++;
    });
    try {
      await page.goto(base);
      await page.getByRole('heading',{name:'What will you practise today?'}).waitFor();
      assert.equal(creations,0);
      await screenshot(page,'practice-'+width);
      await fit(page);
      await page.getByLabel('Search subjects or topics').fill('Entra');
      assert.equal(await page.locator('.subject-grid .topic-card').count(),1);
      await page.getByRole('link',{name:/Cybersecurity/}).click();
      await page.getByRole('link',{name:/Identity fundamentals/}).click();
      await page.getByRole('heading',{name:'Identity fundamentals',exact:true}).waitFor();
      await page.getByLabel('Questions',{exact:true}).selectOption('3');
      await page.getByRole('button',{name:'Start quiz'}).click();
      await page.getByText('Question 1 of 3',{exact:true}).waitFor();
      const first=page.locator('.answer input').first();
      const value=await first.inputValue();
      await first.check();
      await page.getByLabel('Flag for review').check();
      await page.getByText('Changes saved',{exact:true}).waitFor();
      await page.getByRole('link',{name:'Next',exact:true}).click();
      await page.getByText('Question 2 of 3',{exact:true}).waitFor();
      await page.getByRole('link',{name:'Previous',exact:true}).click();
      await page.getByText('Question 1 of 3',{exact:true}).waitFor();
      await page.reload();
      await page.getByText('Question 1 of 3',{exact:true}).waitFor();
      assert.equal(await page.locator('input[name=choice]:checked').inputValue(),value);
      assert.ok(await page.getByLabel('Flag for review').isChecked());
      await fit(page);
      await screenshot(page,'player-'+width);
      await page.getByRole('link',{name:'Back to practice',exact:true}).click();
      await page.getByRole('link',{name:'Resume quiz'}).waitFor();
      await navigate(page,'History');
      await page.getByRole('link',{name:'Resume quiz'}).click();
      await page.getByRole('link',{name:'Review answers'}).click();
      await page.getByRole('button',{name:'Submit with 2 unanswered'}).waitFor();
      await fit(page);
      await page.getByRole('link',{name:'Edit question 2'}).click();
      await page.locator('.answer input').nth(1).check();
      await page.getByRole('link',{name:'Review answers'}).click();
      await page.getByRole('button',{name:'Submit with 1 unanswered'}).click();
      await page.getByRole('heading',{name:'Quiz results'}).waitFor();
      assert.equal(submits,1);
      const id=new URL(page.url()).hash.split('/').at(-1);
      const serverResult=await page.evaluate(async id=>(await fetch('/api/attempts/'+id+'/result',
        {headers:{'X-Learner-ID':localStorage.getItem('user_id')}})).json(),id);
      assert.equal(serverResult.unanswered,1);
      assert.equal(await page.locator('.score strong').textContent(),serverResult.correct+' of 3 correct');
      await fit(page);
      await page.getByRole('link',{name:'View history'}).click();
      await page.getByRole('link',{name:'View results'}).waitFor();
      await fit(page);
      await navigate(page,'Settings');
      await page.getByLabel('Questions',{exact:true}).selectOption('3');
      await page.getByText('Hard',{exact:true}).click();
      await page.getByText('Large',{exact:true}).click();
      await page.getByRole('button',{name:'Save preferences'}).click();
      await page.reload();
      await page.getByText('Not checked',{exact:true}).waitFor();
      assert.equal(await page.getByLabel('Questions',{exact:true}).inputValue(),'3');
      assert.equal(await page.locator('html').getAttribute('data-size'),'Large');
      await page.getByRole('button',{name:'Check connection'}).click();
      await page.getByText('Unavailable',{exact:true}).waitFor();
      await fit(page);
      await page.goto(base+'/teacher.html');
      await page.getByRole('heading',{name:'Question studio'}).waitFor();
      await fit(page);
      assert.deepEqual(errors,[]);
    } catch(error) {
      console.error('Page at failure',page.url(),await page.locator('main').innerText(),errors);
      throw error;
    } finally {await page.context().close();}
  });
}
test('unsaved selection survives an offline save and reload', async()=>{
  const page=await pageFor(375);
  try {
    await page.goto(base+'/Cybersecurity/Entra/entra.html');
    await page.getByRole('button',{name:'Start quiz'}).click();
    await page.route('**/answers',r=>r.abort());
    await page.locator('.answer input').first().check();
    await page.getByRole('button',{name:'Retry save'}).waitFor();
    await page.reload();
    await page.getByRole('button',{name:'Retry save'}).waitFor();
    assert.ok(await page.locator('.answer input').first().isChecked());
    await page.unroute('**/answers');
    await page.getByRole('button',{name:'Retry save'}).click();
    await page.getByText('Changes saved',{exact:true}).waitFor();
    await page.reload();
    await page.locator('.answer input:checked').waitFor();
  } finally {await page.context().close();}
});
test('studio saves to the live bank and a fully answered quiz submits from review',async()=>{
  const page=await pageFor(1024);
  try {
    await page.goto(base+'/teacher.html');
    const countMath=async()=> (await (await page.request.get(base+'/api/topics')).json()).find(r=>r.topic==='math').count;
    const before=await countMath();
    const form=page.locator('form');
    await form.locator('[name=topic]').selectOption('math');
    await form.getByLabel('Concept',{exact:true}).fill('Parity');
    await form.getByLabel('Rationale',{exact:true}).fill('An even number is divisible by two.');
    await form.getByLabel('Question text').fill('Which integer is even?');
    for (const [i,letter] of ['A','B','C','D'].entries()) {
      await form.getByLabel('Option '+letter,{exact:true}).fill(['2','3','5','7'][i]);
    }
    await page.getByRole('heading',{name:'Which integer is even?'}).waitFor();
    await page.getByRole('button',{name:'Save question'}).click();
    await page.getByText('Question saved to the library.').waitFor();
    assert.equal(await countMath(),before+1);
    await page.getByRole('link',{name:'Back to practice'}).click();
    await page.getByRole('link',{name:/Mathematics/}).click();
    await page.getByRole('heading',{name:'Choose your practice'}).waitFor();
    await page.getByLabel('Questions',{exact:true}).selectOption('1');
    await page.getByRole('button',{name:'Start quiz'}).click();
    await page.locator('.answer input').first().check();
    await page.getByText('1 of 1 answered',{exact:true}).waitFor();
    await page.getByText('Changes saved',{exact:true}).waitFor();
    await page.getByRole('link',{name:'Review answers'}).click();
    await page.getByRole('button',{name:'Submit quiz',exact:true}).click();
    await page.getByRole('heading',{name:'Quiz results'}).waitFor();
    assert.match(await page.locator('.score').innerText(),/0 unanswered/);
  } catch(error) {
    console.error(page.url(),await page.locator('main').innerText());
    throw error;
  } finally {await page.context().close();}
});
test('generation failure preserves the topic and navigation ignores late responses',async()=>{
  const page=await pageFor(1280);
  try {
    await page.route('**/api/ai/status',r=>r.fulfill({json:{configured:true}}));
    let submitted;
    await page.route('**/api/quizzes',r=>{
      submitted=r.request().postDataJSON();
      return r.fulfill({status:502,json:{error:'Generation failed. Retry.'}});
    });
    await page.goto(base);
    await page.getByLabel('Topic',{exact:true}).fill('Python decorators');
    await page.getByLabel('Questions',{exact:true}).selectOption('7');
    await page.getByText('Hard',{exact:true}).click();
    await page.getByRole('button',{name:'Generate quiz'}).click();
    await page.getByText('Generation failed. Retry.').waitFor();
    assert.deepEqual(submitted,{topic:'Python decorators',source:'generated',difficulty:'hard',count:7});
    assert.equal(await page.getByLabel('Topic',{exact:true}).inputValue(),'Python decorators');
    await page.unroute('**/api/quizzes');
    let release,started;
    const called=new Promise(resolve=>{started=resolve;});
    const hold=new Promise(resolve=>{release=resolve;});
    await page.route('**/api/quizzes',async r=>{started();await hold;await r.fulfill({json:{id:'stale'}});});
    let starts=0;
    page.on('request',r=>{if(r.url().endsWith('/api/attempts')) starts++;});
    await page.getByRole('button',{name:'Retry'}).click();
    await called;
    assert.ok(await page.getByRole('button',{name:'Generating…'}).isDisabled());
    await navigate(page,'History');
    release();
    await page.getByRole('heading',{name:'Your quiz history'}).waitFor();
    assert.equal(starts,0);
  } finally {await page.context().close();}
});

for (const width of [1360,375]) {
  test('stored notes, coaching retry, reload and linked practice with a mocked provider at '+width+'px',async()=>{
    const page=await pageFor(width);
    let coaching=0, generations=0;
    const errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    page.on('request',r=>{
      if (r.method()!=='POST') return;
      if (r.url().endsWith('/feedback')) coaching++;
      if (r.url().endsWith('/follow-up')) generations++;
    });
    try {
      await page.goto(base);
      await page.getByRole('heading',{name:'What will you practise today?'}).waitFor();
      const attempt=await page.evaluate(async()=>{
        const {api}=await import('/shared/ui.js');
        const quiz=await api('/quizzes','POST',{topic:'math',count:50});
        const attempt=await api('/attempts','POST',{quiz_id:quiz.id});
        const item=attempt.items.find(q=>q.question==='What is 2 + 2?');
        const path='/attempts/'+attempt.id;
        await api(path+'/answers','PUT',{answers:[{item_id:item.id,selected_option_id:item.options.find(o=>o.text==='3').id}]});
        await api(path+'/submit','POST',{});
        return attempt.id;
      });
      await page.goto(base+'/#/results/'+attempt);
      await page.getByText('Missed 1 of 1 answered').waitFor();
      await page.getByText(/Start at 2 and count forward/).waitFor();
      await page.getByText(/AI is unavailable/).waitFor();
      assert.equal(coaching,0);
      await page.getByRole('button',{name:'Explain this answer'}).first().click();
      await page.getByRole('button',{name:'Retry explanation'}).waitFor();
      await page.getByRole('link',{name:'Saved practice'}).waitFor();
      await page.getByText('Hard',{exact:true}).click();
      await page.getByRole('button',{name:'Generate follow-up'}).click();
      await page.getByRole('button',{name:'Retry follow-up'}).waitFor();
      await page.getByText(/Start at 2 and count forward/).waitFor();
      await page.setExtraHTTPHeaders({'X-Test-Provider':'arithmetic'});
      await page.route('**/api/ai/status',r=>r.fulfill({json:{configured:true}}));
      await page.getByRole('button',{name:'Retry explanation'}).click();
      await page.getByText(/AI coaching .*You chose 3/).waitFor();
      await page.reload();
      await page.getByText(/AI coaching .*You chose 3/).waitFor();
      assert.equal(coaching,2);
      await fit(page);
      await screenshot(page,'mock-coaching-'+width);
      await page.getByText('Hard',{exact:true}).click();
      await page.getByRole('button',{name:'Generate follow-up'}).click();
      await page.getByText('Question 1 of 5',{exact:true}).waitFor();
      await page.getByText('AI-generated follow-up').waitFor();
      await fit(page);
      await page.getByRole('link',{name:'View original result'}).click();
      await page.getByRole('link',{name:'Resume follow-up'}).click();
      await page.locator('.answer input').first().check();
      await page.getByRole('link',{name:'Review answers'}).click();
      await page.getByRole('button',{name:'Submit with 4 unanswered'}).click();
      await page.getByText('1 of 5 correct',{exact:true}).waitFor();
      await page.getByText(/Calculation checked/).first().waitFor();
      await page.getByRole('link',{name:'View original result'}).click();
      await page.getByRole('link',{name:'View follow-up results'}).waitFor();
      assert.equal(generations,2);
      assert.equal(coaching,2);
      assert.deepEqual(errors,[]);
    } finally {await page.context().close();}
  });
}

for (const width of [1360,375]) {
  test('local authoring, validation, review and report at '+width+'px',async()=>{
    const page=await pageFor(width);
    const errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    try {
      await page.goto(base+'/#/studio');
      const form=page.locator('form');
      await form.locator('[name=topic]').selectOption('math');
      await form.getByLabel('Concept',{exact:true}).fill('Addition');
      await form.getByLabel('Rationale',{exact:true}).fill('Adding one to six gives seven.');
      await form.getByLabel('Question text').fill('What is 6 + 1?');
      for (const [i,letter] of ['A','B','C','D'].entries()) {
        await form.getByLabel('Option '+letter,{exact:true}).fill(['3','5','7','9'][i]);
      }
      await form.getByLabel('Correct option').selectOption('2');
      await form.getByLabel('Source URL (optional)').fill('https://invalid.example/');
      await page.getByRole('button',{name:'Save question'}).click();
      await page.getByText(/approved HTTPS/).waitFor();
      assert.equal(await form.getByLabel('Question text').inputValue(),'What is 6 + 1?');
      await form.getByLabel('Source URL (optional)').fill('');
      await page.getByRole('button',{name:'Save question'}).click();
      await page.getByText('Question saved to the library.').waitFor();
      await fit(page);
      await screenshot(page,'studio-'+width);
      await page.getByRole('button',{name:'Practise this question'}).click();
      await page.locator('.answer input').nth(2).check();
      await page.getByText('1 of 1 answered',{exact:true}).waitFor();
      await page.getByRole('link',{name:'Review answers'}).click();
      await page.getByRole('button',{name:'Submit quiz',exact:true}).click();
      await page.getByText('1 of 1 correct',{exact:true}).waitFor();
      await page.getByRole('link',{name:'Question review and reports'}).click();
      await page.getByLabel('Incorrect answer').check();
      await page.getByLabel('Note (optional)').fill('It should be 9. <script>ignored</script>');
      await page.getByRole('button',{name:'Submit report'}).click();
      await page.getByText('Answer retained').waitFor();
      await page.getByText(/It should be 9/).waitFor();
      assert.equal(await page.locator('main script').count(),0);
      await fit(page);
      await screenshot(page,'review-'+width);
      await page.getByRole('link',{name:'Back to results'}).click();
      await page.getByText('1 of 1 correct',{exact:true}).waitFor();
      await navigate(page,'Question studio');
      await page.locator('#saved').selectOption({label:'What is 6 + 1?'});
      await page.getByRole('button',{name:'Save changes'}).click();
      await page.getByText(/Saved v2/).waitFor();
      assert.deepEqual(errors,[]);
    } catch(error) {
      console.error(page.url(),await page.locator('main').innerText(),errors);
      throw error;
    } finally { await page.context().close(); }
  });
}
