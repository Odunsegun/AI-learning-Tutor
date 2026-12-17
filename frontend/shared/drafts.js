export class Drafts {
  constructor(attempt, send, storage, key) {
    this.attempt = attempt;
    this.send = send;
    this.storage = storage;
    this.key = key;
    this.changed = new Map();
    this.error = '';
    this.inFlight = null;
    this.notify = () => {};
    // Keep unacknowledged selections in this tab across a reload or failed write.
    let pending;
    try { pending = JSON.parse(storage.getItem(key)); } catch {}
    for (const edit of Array.isArray(pending)?pending:[]) {
      const item = attempt.items.find(i=>i.id===edit?.item_id);
      if (item && typeof edit.flagged==='boolean' &&
          (edit.selected_option_id===null || item.options.some(o=>o.id===edit.selected_option_id))) {
        this.apply(item,edit);
      }
    }
  }
  apply(item, edit) {
    item.selected_option_id = edit.selected_option_id;
    item.flagged = edit.flagged;
    this.changed.set(item.id,edit);
  }
  remember() {
    if (this.changed.size) this.storage.setItem(this.key,JSON.stringify([...this.changed.values()]));
    else this.storage.removeItem(this.key);
  }
  edit(item, fields) {
    this.apply(item,{item_id:item.id,selected_option_id:item.selected_option_id,flagged:item.flagged,...fields});
    this.remember();
    return this.flush();
  }
  flush() {
    if (this.inFlight) return this.inFlight;
    if (!this.changed.size) return Promise.resolve(true);
    this.error='';
    this.inFlight=Promise.resolve().then(async ()=>{
      while (this.changed.size) {
        const batch=[...this.changed.values()];
        await this.send(batch);
        for (const edit of batch) {
          if (this.changed.get(edit.item_id)===edit) this.changed.delete(edit.item_id);
        }
        this.remember();
      }
      return true;
    }).catch(error=>{this.error=error.message; return false;}).finally(()=>{
      this.inFlight=null;
      this.notify();
    });
    this.notify();
    return this.inFlight;
  }
}
