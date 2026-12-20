import './base.css'
import {previewLimit} from './compatibility.js'
import {initLibrary} from './library.js'
import './writer.css'
import './sheets.css'
import './slides.css'
import {zipSync, unzipSync} from 'fflate'
import {ArrowLeft, FolderOpen, CopyPlus, Bold, Italic, Underline, AlignLeft, AlignCenter, AlignRight, Undo2, Redo2, Plus, Minus, Type, Move} from 'lucide'
import {openWriter} from './writer.js'
import {openSheets} from './sheets.js'
import {openSlides} from './slides.js'
import {base64, xml} from './xml.js'
import docx from '../templates/blank.docx'
import xlsx from '../templates/blank.xlsx'
import pptx from '../templates/blank.pptx'

const editors = {
  docx: {title:'Document', create:docx, open:openWriter, part:'word/document.xml'},
  xlsx: {title:'Spreadsheet', create:xlsx, open:openSheets, part:'xl/workbook.xml'},
  pptx: {title:'Presentation', create:pptx, open:openSlides, part:'ppt/presentation.xml'}
}
const icons = {back:ArrowLeft, folder:FolderOpen, copy:CopyPlus, bold:Bold, italic:Italic, underline:Underline,
  'align-left':AlignLeft, 'align-center':AlignCenter, 'align-right':AlignRight, 'undo-2':Undo2, 'redo-2':Redo2,
  plus:Plus, minus:Minus, type:Type, move:Move}
function icon(name) {
  function render([tag, attrs, children]) {
    return '<'+tag+' '+Object.entries(attrs).map(([k,v])=>k+'="'+v+'"').join(' ')+'>'+(children||[]).map(render).join('')+'</'+tag+'>'
  }
  return render(icons[name])
}
const $ = id => document.getElementById(id)
for (const x of document.querySelectorAll('[data-icon]')) x.innerHTML = icon(x.dataset.icon)
function button(name, title, onclick) {
  const b = document.createElement('button')
  b.title = title
  b.setAttribute('aria-label',title)
  b.innerHTML = icon(name)
  b.onclick = onclick
  return b
}

window.showProgress = () => { $('loading').hidden=false }
const native = window.webkit?.messageHandlers?.desk
const desktop = !!native && !!window.isPlainDeskApp
const send = (action, params={}) => native.postMessage({action,...params})
const from64 = s => Uint8Array.from(atob(s), c=>c.charCodeAt(0))
const MAX = 64*1024*1024
let current, busy=false, timer
function toast(message) {
  const el = $('notice')
  el.textContent = message
  el.hidden = false
  clearTimeout(timer)
  timer = setTimeout(()=>{el.hidden=true},3600)
}
function statusText(d) {
  if (d.modified && d.draftError) return 'Autosave failed · Press ⌘S'
  if (d.modified && d.conflict) return d.drafted===d.revision ? 'Draft saved · Use Save As' : 'Unsaved changes · Use Save As'
  if (d.modified) return d.drafted === d.revision ? 'Draft saved' : 'Unsaved changes'
  return d.saved ? (d.auto ? 'Autosaved' : 'Saved') : d.fresh ? 'New file' : 'Ready'
}
function state() {
  const d = current
  $('desk').hidden = !d
  $('home').hidden = !!d
  if (d) {
    $('name').textContent = d.name
    $('format').textContent = d.name.split('.').pop().toUpperCase()
    $('format').dataset.type = d.ext
    $('status').textContent = d.status
    $('state').textContent = statusText(d)
  }
  if (native) send('state', {modified:!!d?.modified, opened:!!d, fileID:d?.fileID ?? null, name:d?.name ?? null, recovery:d?.recovery ?? null}).catch(err=>toast(String(err)))
}
function unpack(bytes, ext) {
  if (bytes.length>MAX) throw Error('Choose a file up to 64 MB.')
  if (bytes[0]!==80 || bytes[1]!==75) throw Error('Cannot open this file. Check the format or remove password protection first.')
  const names = new Set()
  let total=0
  const files = unzipSync(bytes, {filter(entry) {
    const path = entry.name
    total += entry.originalSize
    if (total>180*1024*1024 || names.size>12000) throw Error('This file is too large to unpack.')
    if (path.split(/[\\/]/).some(p=>['..','__proto__','constructor','prototype'].includes(p)) ||
      path.startsWith('/') || names.has(path)) throw Error('The document contains an invalid path.')
    if (/vbaProject\.bin$|^_xmlsignatures\//i.test(path)) throw Error('Files with macros or digital signatures are unsupported.')
    names.add(path)
    return !path.endsWith('/')
  }})
  if (!files['[Content_Types].xml'] || !files[editors[ext].part]) throw Error('The file contents do not match its extension.')
  xml(files, '[Content_Types].xml')
  return Object.assign(Object.create(null), files)
}
async function show({name, data, fresh=false, legacy=false, fileID=null, editorType, recovery=null}, beforeReplace=null) {
  const ext = editorType || name.split('.').pop().toLowerCase()
  if (!Object.hasOwn(editors,ext)) throw Error('Choose a Word, Excel, or PowerPoint file.')
  const files = unpack(typeof data==='string'?from64(data):data, ext)
  const d = {files,name,ext,fileID,modified:!!recovery,revision:0,status:'',fresh:fresh||!!recovery,saved:false,recovery,drafted:recovery?0:-1}
  d.limited=previewLimit(files)
  d.legacy=legacy
  const root = document.createElement('section')
  root.className='sheet-root'
  const host=document.createElement('section'), tools=document.createElement('section')
  host.className='editor'
  tools.className='toolbar'
  root.append(tools,host)
  const prev = current
  if (prev) prev.root.hidden=true
  $('workspace').append(root)
  $('home').hidden = true
  $('desk').hidden = false
  d.root=root
  try {
    d.editor = await editors[ext].open({host, tools, files, button, icon, toast,
      dirty() {
        d.revision++
        if (d===current) {
          scheduleDraft(d)
          if (d.modified && !d.job) $('state').textContent=statusText(d)
        }
        if (!d.modified) {d.modified=true; if (d===current) state()}
      },
      status(msg) {d.status=msg; if (d===current) $('status').textContent=msg}
    })
    if (beforeReplace) await beforeReplace(d)
  } catch (err) {
    d.editor?.destroy?.()
    root.remove()
    if (prev) prev.root.hidden=false
    state()
    throw err
  }
  prev?.editor.destroy?.()
  if (ext === 'docx') document.execCommand('defaultParagraphSeparator', false, 'p')
  prev?.root.remove()
  current = d
  $('notice').hidden=true
  state()
  if (recovery) toast('Draft recovered. Save to choose a location.')
  else if (legacy) toast('Legacy format. Check the layout before saving. Auto Save uses drafts only.')
  else if (d.limited) toast('Limited preview of '+d.limited+'. Auto Save uses drafts only.')
}
// Checkpoints preserve uncommitted spreadsheet text and never open a save panel.
let composing=false, autoWrite=false
function stopDraft(d) {
  if (!d) return
  clearTimeout(d.timer)
  clearTimeout(d.maximum)
  clearTimeout(d.autoTimer)
  d.timer=d.maximum=d.autoTimer=null
}
function canAutoWrite(d) {
  return autoWrite && !!d.fileID && !d.conflict && !d.legacy && !d.limited
}
function scheduleDraft(d) {
  if (!desktop || d!==current) return
  clearTimeout(d.timer)
  clearTimeout(d.autoTimer)
  d.timer=setTimeout(()=>checkpoint(d),1500)
  if (!d.maximum) d.maximum=setTimeout(()=>checkpoint(d),12000)
  if (canAutoWrite(d)) d.autoTimer=setTimeout(()=>autoSave(d),8000)
}
async function writeDraft(d,version,bytes) {
  if (bytes.length>MAX) throw Error('File exceeds the recovery size limit.')
  await send('draft',{fileID:d.fileID,name:d.name,ext:d.ext,data:base64(bytes)})
  d.drafted=version
  d.draftError=false
}
async function checkpoint(d,modal=false) {
  if (!desktop || !d || current!==d || !d.modified || d.drafted===d.revision) return
  if (composing || (busy && !modal) || d.job) return
  clearTimeout(d.timer)
  clearTimeout(d.maximum)
  d.timer=d.maximum=null
  const version=d.revision
  d.job=(async()=>{
    try {
      const archive=d.editor.snapshot ? await d.editor.snapshot() : (await d.editor.flush(),d.files)
      const bytes=zipSync(archive,{level:2})
      await writeDraft(d,version,bytes)
    } catch(err) {
      d.draftError=true
      console.error(err)
    }
  })()
  await d.job
  d.job=null
  if (d===current && d.modified) {
    $('state').textContent=statusText(d)
    if (d.revision!==version && !busy) scheduleDraft(d)
  }
}
window.checkpoint=()=>checkpoint(current)
window.setAutoWrite=flag=>{
  autoWrite=flag
  if (current?.modified) scheduleDraft(current)
}
document.addEventListener('compositionstart',()=>{composing=true})
document.addEventListener('compositionend',()=>{
  composing=false
  if (current?.modified) scheduleDraft(current)
})
async function clearDraft(d) {
  stopDraft(d)
  await d?.job
  if (desktop && d && (d.drafted>=0 || d.recovery)) {
    try { await send('forget');d.drafted=-1;d.recovery=null }
    catch {toast('Could not remove the previous recovery draft.')}
  }
}
async function autoSave(d) {
  if (current!==d || !d.modified || !canAutoWrite(d) || busy || composing) return
  if (d.editor.pendingInput?.()) return
  if (d.drafted !== d.revision) {
    if (!d.draftError) scheduleDraft(d)
    return
  }
  await dispatch('autosave')
}
function ask(id,text) {
  const box=$(id)
  box.querySelector('p').textContent=text
  box.returnValue='cancel'
  return new Promise(resolve=>{
    box.onclose=()=>resolve(box.returnValue)
    box.showModal()
  })
}
async function revert() {
  const old=current
  if (!desktop || !old?.fileID || composing) return false
  stopDraft(old)
  const question=ask('revert','Replace “'+old.name+'” with its local backup? Unsaved changes will be discarded. You can revert again to restore the last saved version.')
  void checkpoint(old,true)
  if (await question!=='revert') return false
  old.root.inert=true
  $('loading').textContent='Restoring original…'
  $('loading').hidden=false
  try {
    await old.job
    const fileID=old.fileID
    const item=await send('prepareRevert',{fileID})
    await show(item, candidate=>send('commitRevert',{fileID,candidate:candidate.fileID}))
    await clearDraft(old)
    toast('Original restored')
    return true
  } catch(err) {
    await send('cancelRevert').catch(()=>{})
    throw err
  } finally {
    old.root.inert=false
    $('loading').textContent='Opening file…'
  }
}
async function save(as=false,automatic=false) {
  const d = current
  if (!d || (automatic && !canAutoWrite(d))) return false
  if (desktop && !as && d.fileID && d.modified && !d.confirmed && (d.legacy || d.limited)) {
    const warning=d.legacy ? 'Converting this legacy file may change formatting or remove features.'
      : 'This file contains '+d.limited+'. Some details may change when saved.'
    const question=ask('compatibility',warning+' PlainDesk will keep a local backup.')
    void checkpoint(d,true)
    const answer=await question
    if (answer==='copy') as=true
    else if (answer!=='save') return false
  }
  stopDraft(d)
  await d.job
  let archive=d.files
  if (automatic && d.editor.snapshot) archive=await d.editor.snapshot()
  else await d.editor.flush()
  if (!d.modified && !as && d.fileID) {toast('No changes to save');return true}
  const version=d.revision
  const output = d.name.split('.').pop().toLowerCase()
  if (!as && output==='xls') d.editor.checkLegacySize()
  const bytes = zipSync(archive,{level:5})
  if (bytes.length>MAX) throw Error('Cannot save a file larger than 64 MB.')
  const name = as && !d.fresh ? d.name.replace(/(\.[^.]+)$/, ' copy$1') : d.name
  if (native) {
    $('state').textContent='Saving…'
    // Reuse the finished archive to protect edits during a save panel or long conversion.
    if (desktop && d.modified && d.drafted!==version) {
      try {await writeDraft(d,version,bytes)} catch {d.draftError=true}
    }
    try {
      const result = await send('save', {name, ext:d.ext, data:base64(bytes), fileID:d.fileID,
        choose:as||!d.fileID, automatic, modernOnly:output==='xls' && !d.editor.fitsLegacySize()})
      if (!result) return false
      d.name=result.name
      d.fileID=result.fileID
      d.legacy=['doc','xls','ppt'].includes(d.name.split('.').pop().toLowerCase())
      d.confirmed=true
    } finally {
      state()
    }
  } else {
    const a = document.createElement('a')
    a.href=URL.createObjectURL(new Blob([bytes],{type:'application/octet-stream'}))
    a.download=name
    a.click()
    setTimeout(()=>URL.revokeObjectURL(a.href),30000)
    d.name=name
  }
  d.saved=true
  d.auto=automatic
  d.conflict=false
  d.draftError=false
  d.fresh=false
  d.modified=d.revision!==version
  if (!d.modified) await clearDraft(d)
  d.modified=d.revision!==version
  state()
  if (!automatic) toast(native?'Saved locally':'File exported')
  return !d.modified
}
async function confirmChange() {
  if (!current?.modified) return true
  const dialog=$('ask')
  dialog.querySelector('p').textContent='“'+current.name+'” has unsaved changes.'
  dialog.returnValue='cancel'
  const result=await new Promise(resolve=>{
    dialog.onclose=()=>resolve(dialog.returnValue)
    dialog.showModal()
    void checkpoint(current,true)
  })
  return result==='discard' || result==='save' && await save()
}
async function dropped(file) {
  if (file.size>MAX) throw Error('Choose a file up to 64 MB.')
  const data=new Uint8Array(await file.arrayBuffer())
  if (native) throw Error('Use Open File to select this item from disk.')
  return {data,name:file.name}
}
async function dispatch(action, file) {
  if (busy) return false
  if (desktop && action==='newWindow') return await send('newWindow')
  if (desktop && action==='open') return await send('openPicker')
  if (action==='newWindow') action='home'
  let exiting=false
  busy=true
  try {
    if (action==='revert') return await revert()
    if (action==='save' || action==='saveAs' || action==='autosave') return await save(action==='saveAs',action==='autosave')
    if (action==='open' && !native) { $('pick').click(); return true }
    if (!await confirmChange()) return false
    if (action==='close' || action==='home') await clearDraft(current)
    if (action==='close') {exiting=true;return true}
    if (action==='home') {
      current?.editor.destroy?.()
      current?.root.remove()
      current=null
      state()
      if (desktop) window.refreshLibrary()
    } else if (Object.hasOwn(editors,action)) {
      const suffix=desktop ? await send('untitled',{ext:action}) : ''
      await show({name:'Untitled '+editors[action].title+suffix+'.'+action,data:editors[action].create,fresh:true})
    } else {
      const startVersion = current?.revision
      if (action !== 'open') $('loading').hidden=false
      const item = action==='drop' ? await dropped(file) : await send(action,action==='restore'?{id:file}:{})
      $('loading').hidden=true
      if (item && current?.revision !== startVersion && !await confirmChange()) return false
      if (item) await show(item)
    }
    return true
  } catch (err) {
    if (action==='restore' && desktop) await send('releaseRecovery')
    if (action==='autosave' && current) {
      current.conflict=true
      state()
    }
    console.error(err)
    toast(err.message || String(err))
    return false
  } finally {
    busy=false
    $('loading').hidden=true
    if (current?.modified && !exiting && (current.drafted!==current.revision || canAutoWrite(current))) {
      scheduleDraft(current)
    }
  }
}
if (desktop) initLibrary(send,id=>dispatch('restore',id),toast)
window.desk=dispatch
$('homeBtn').onclick=()=>dispatch('home')
for (const id of ['open','openBtn','save','saveAs']) $(id).onclick=()=>dispatch(id==='openBtn'?'open':id)
for (const el of document.querySelectorAll('[data-new]')) el.onclick=()=>dispatch(el.dataset.new)
$('pick').onchange=e=>{
  const file=e.target.files[0]
  if (file) dispatch('drop',file)
  e.target.value=''
}
window.addEventListener('keydown', e=>{
  if (!(e.metaKey || e.ctrlKey) || e.altKey) return
  const action={s:e.shiftKey?'saveAs':'save',o:'open',n:'newWindow'}[e.key.toLowerCase()]
  if (action) {e.preventDefault(); dispatch(action)}
})
function fileDrag(e) { return Array.from(e.dataTransfer?.types||[]).includes('Files') }
window.addEventListener('dragover',e=>{
  if (!fileDrag(e)) return
  e.preventDefault()
  $('drop').hidden=false
  e.dataTransfer.dropEffect='copy'
},true)
window.addEventListener('dragleave',e=>{if(!e.relatedTarget) $('drop').hidden=true},true)
window.addEventListener('drop',e=>{
  e.preventDefault()
  e.stopPropagation()
  $('drop').hidden=true
  if (e.dataTransfer.files.length===1) dispatch('drop',e.dataTransfer.files[0])
  else if (e.dataTransfer.files.length) toast('Open one file at a time.')
},true)
if (!native) window.addEventListener('beforeunload',e=>{if(current?.modified){e.preventDefault();e.returnValue=''}})
state()
