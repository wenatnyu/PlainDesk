// Home screen receives display names and opaque identifiers only.
export function initLibrary(send, restore, toast) {
  const $ = id => document.getElementById(id)
  let update=0
  const perform = async (action,id) => {
    try { await send(action,{id}) } catch (err) { toast(err.message || String(err)) }
  }
  const discard = async item => {
    const dialog=$('discardDraft')
    dialog.querySelector('p').textContent='The recovery draft for “'+item.name+'” will be deleted. The original file will stay unchanged.'
    dialog.returnValue='cancel'
    dialog.showModal()
    if (await new Promise(resolve=>{dialog.onclose=()=>resolve(dialog.returnValue==='discard')})) {
      await perform('discardRecovery',item.id)
    }
  }
  function render(id, rows, recovery) {
    const container=$(id)
    container.hidden=!rows.length
    const list=container.querySelector('ul')
    list.replaceChildren()
    for (const item of rows) {
      const line=document.createElement('li')
      const open=document.createElement('button')
      const badge=document.createElement('small')
      const name=document.createElement('span')
      const info=document.createElement('span')
      const remove=document.createElement('button')
      const ext=item.name.split('.').pop().toLowerCase()
      badge.textContent=ext.toUpperCase()
      badge.dataset.family=ext.slice(0,3)
      name.textContent=item.name
      info.textContent=recovery ? new Date(item.timestamp*1000).toLocaleString('en-US',{month:'short',day:'numeric',hour:'numeric',minute:'2-digit'}) : item.folder
      open.append(badge,name,info)
      open.title=(recovery?'Recover ':'Open ')+item.name
      open.onclick=()=>recovery ? restore(item.id) : perform('recent',item.id)
      remove.textContent='×'
      remove.title=recovery?'Discard recovery draft':'Remove from Recents'
      remove.setAttribute('aria-label',remove.title+' — '+item.name)
      remove.onclick=()=>recovery ? discard(item) : perform('removeRecent',item.id)
      line.append(open,remove)
      list.append(line)
    }
  }
  $('clearRecent').onclick=()=>perform('clearRecent',null)
  window.refreshLibrary=async()=>{
    if ($('home').hidden) return
    const version=++update
    try {
      const {recent,drafts}=await send('library')
      if (version!==update) return
      $('home').classList.toggle('has-files',!!(recent.length || drafts.length))
      render('recents',recent,false)
      render('recovery',drafts,true)
    } catch (err) {toast(err.message || String(err))}
  }
}
