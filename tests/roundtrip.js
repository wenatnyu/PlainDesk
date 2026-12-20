// Run in a WKWebView with a temporary test-only save destination.
const results=[]
const probe = action=>window.webkit.messageHandlers.desk.postMessage({action})
const qs = selector=>document.querySelector(selector)
const expect = (ok,message) => {if (!ok) throw Error(message+' '+qs('#notice').textContent)}
const send = (el,text) => {
  if (el.matches('input')) el.value=text
  else el.textContent=text
  el.dispatchEvent(new InputEvent('input',{bubbles:true,data:text,inputType:'insertText'}))
}
const marker = 'PlainDesk editing test'
for (const ext of ['docx','xlsx','pptx']) {
  const count = await probe('count')
  const selector={docx:'.pd-page p',xlsx:'.ps-fx',pptx:'.pd-stage .pd-layer div'}[ext]
  expect(await window.desk(ext),ext+' create')
  const el = qs(selector)
  expect(el,'editor for '+ext)
  el.focus()
  send(el,marker)
  expect(qs('#state').textContent==='Unsaved changes',ext+' dirty')
  expect(await window.desk('save'), ext+' save')
  expect(await window.desk('home'), ext+' home')
  expect(await window.desk('open'), ext+' reopen')
  const value = qs(selector)
  expect((value?.value || value?.textContent || '').includes(marker),ext+' content '+(value?.textContent||value?.value))
  expect(await window.desk('home'), ext+' home after open')
  expect(await window.desk('open'),ext+' second open')
  const file = qs('#name').textContent
  send(qs(selector),'First edit')
  expect(await window.desk('save'),ext+' in place')
  expect(qs('#name').textContent===file && await probe('count')===count+1,'unwanted picker')
  expect(await window.desk('open'),ext+' read saved data')
  const edited=qs(selector)
  expect((edited?.value||edited?.textContent||'').includes('First edit'),'missing edit')
  send(edited,'Modified again')
  await probe('cancelNext')
  expect(!await window.desk('saveAs'),'cancel Save As')
  expect(qs('#name').textContent===file && qs('#state').textContent==='Unsaved changes','lost original')
  expect(await window.desk('saveAs'),'Save As')
  const copy=qs('#name').textContent
  expect(copy!==file,'new location')
  send(qs(selector),'Keep new destination')
  expect(await window.desk('save'),'after Save As')
  expect(qs('#name').textContent===copy && await probe('count')===count+3,'lost new location')
  send(qs(selector),'Recoverable change')
  await probe('conflict')
  expect(!await window.desk('save'),'external changes overwritten')
  expect(await probe('verifyConflict') && qs('#state').textContent==='Unsaved changes','conflict')
  expect(await window.desk('saveAs'),'recover as new file')
  expect(await window.desk('home'),'home')
  results.push(ext+' OK')
}
return results.join(', ')
