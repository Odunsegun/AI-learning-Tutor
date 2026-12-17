const {test} = require('node:test');
const assert = require('node:assert/strict');

async function fixture(send) {
  const {Drafts} = await import('../frontend/shared/drafts.js');
  const memory = new Map();
  const storage = {getItem:k=>memory.get(k),setItem:(k,v)=>memory.set(k,v),removeItem:k=>memory.delete(k)};
  const attempt = {items:[{id:'q1',options:[{id:'a'},{id:'b'}],selected_option_id:null,flagged:false}]};
  return {state:new Drafts(attempt,send,storage,'test'),attempt,storage,Drafts};
}
test('a newer selection is written after an in-flight save, with its flag',async()=>{
  const calls=[];
  let release;
  const {state,attempt,storage}=await fixture(async batch=>{
    calls.push(batch);
    if(calls.length===1) await new Promise(done=>{release=done;});
  });
  const item=attempt.items[0];
  const first=state.edit(item,{selected_option_id:'a'});
  await Promise.resolve();
  state.edit(item,{selected_option_id:'b',flagged:true});
  release();
  assert.equal(await first,true);
  assert.deepEqual(calls,[[{item_id:'q1',selected_option_id:'a',flagged:false}],
    [{item_id:'q1',selected_option_id:'b',flagged:true}]]);
  assert.equal(storage.getItem('test'),undefined);
});
test('failed drafts survive reload and retry with no grading data',async()=>{
  const {state,attempt,storage,Drafts}=await fixture(async()=>{throw new Error('Offline');});
  assert.equal(await state.edit(attempt.items[0],{selected_option_id:'b'}),false);
  assert.match(state.error,/Offline/);
  const fresh=structuredClone(attempt);
  fresh.items[0].selected_option_id=null;
  let sent;
  const restored=new Drafts(fresh,async batch=>{sent=batch;},storage,'test');
  assert.equal(fresh.items[0].selected_option_id,'b');
  assert.equal(await restored.flush(),true);
  assert.deepEqual(sent,[{item_id:'q1',selected_option_id:'b',flagged:false}]);
});
