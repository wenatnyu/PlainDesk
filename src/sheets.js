import { xml, writeXML, all, first, children, attr, rels } from './xml.js'

const BOOK = 'xl/workbook.xml', REL = 'xl/_rels/workbook.xml.rels', TYPES = '[Content_Types].xml'
const ROWS = 1048576, COLS = 16384, LEFT = 54, TOP = 30, ROW = 30, COL = 116
const number = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[Ee][+-]?\d+)?$/
const clamp = (v, lo, hi) => Math.min(hi, Math.max(v, lo))
function letters(c) {
  let out = ''
  while (c > 0) { c--; out = String.fromCharCode(65 + c % 26) + out; c = Math.floor(c / 26) }
  return out
}
function coord(ref = '') {
  const parts = /^\$?([a-z]{1,3})\$?(\d{1,7})$/i.exec(ref)
  if (!parts) return null
  let c = 0
  for (const s of parts[1].toUpperCase()) c = c * 26 + s.charCodeAt(0) - 64
  const r = +parts[2]
  return r && c <= COLS && r <= ROWS ? {r, c} : null
}
const addr = (r,c) => letters(c) + r
const area = (a,b) => ({
  r: Math.min(a.r,b.r), c: Math.min(a.c,b.c),
  bottom: Math.max(a.r,b.r), right: Math.max(a.c,b.c)
})
const contains = (box,r,c) => box.r <= r && r <= box.bottom && box.c <= c && c <= box.right
const txt = n => n?.textContent ?? ''
const textRuns = item => all(item,'t').filter(n => n.parentNode.localName !== 'rPh').map(txt).join('')
function make(parent, name, attrs = {}) {
  const el = parent.ownerDocument.createElementNS(parent.namespaceURI, name)
  for (const [k,v] of Object.entries(attrs)) el.setAttribute(k, v)
  return el
}

// Carry Excel errors as values. A parser failure instead means that we must
// leave an unsupported formula and its original cached result alone.
class CellError {
  constructor(code) { this.code = code }
  toString() { return this.code }
}
const errorCode = /^#(?:N\/A|DIV\/0!|REF!|VALUE!|NUM!|NULL!|NAME\?)$/i
const numericText = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/
function valueText(value) {
  return typeof value === 'boolean' ? (value ? 'TRUE' : 'FALSE') : String(value ?? '')
}

function rounded(value, places) {
  // Shift in decimal, so a value such as 1.005 rounds to 1.01 at two places.
  const shift = (n,p) => {
    const [digits,exponent='0'] = String(n).split('e')
    return Number(digits+'e'+(+exponent+p))
  }
  const p = Math.trunc(places)
  const scaled = shift(Math.abs(value),p)
  if (!Number.isFinite(scaled) || scaled >= 1e15) return value
  if (!scaled) return 0
  return Math.sign(value)*shift(Math.round(scaled),-p)
}

// Keep direct cell references until their context is known. A blank counts
// as zero in arithmetic, while aggregate functions ignore blank references.
function calculate(src, lookup, budget) {
  let pos = 0, depth = 0
  function take(pattern) {
    const m = pattern.exec(src.slice(pos))
    if (!m) return ''
    pos += m[0].length
    return m[1]
  }
  const resolve = v => v?.r ? lookup(v.r,v.c) ?? 0 : v
  function numeric(v) {
    const x = resolve(v)
    if (x instanceof CellError) return x
    if (typeof x === 'string' && !numericText.test(x.trim())) {
      // Leave date, currency and locale-dependent text conversions to Excel.
      if (/\d/.test(x)) throw Error()
      return new CellError('#VALUE!')
    }
    if (!Number.isFinite(+x)) throw Error()
    return +x
  }
  function aggregate(name) {
    if (!['SUM','COUNT','AVERAGE','MIN','MAX'].includes(name)) throw Error()
    let sum = 0, count = 0, min = Infinity, max = -Infinity, error
    function include(x) {
      if (x instanceof CellError && name !== 'COUNT') error ??= x
      if (typeof x !== 'number') return
      count++
      sum += x
      min = Math.min(min,x)
      max = Math.max(max,x)
    }
    do {
      const range = take(/^\s*(\$?[A-Z]{1,3}\$?\d+\s*:\s*\$?[A-Z]{1,3}\$?\d+)/i)
      if (range) {
        const [a,b] = range.split(/\s*:\s*/).map(coord)
        if (!a || !b) throw Error()
        const box = area(a,b)
        for (let r=box.r; r<=box.bottom; r++) for (let c=box.c; c<=box.right; c++) {
          if (--budget.left < 0) throw Error()
          include(lookup(r,c))
        }
      } else {
        const x = expression()
        if (x?.r) include(lookup(x.r,x.c))
        else include(numeric(x))
      }
    } while (take(/^\s*(,)/))
    if (error) return error
    switch (name) {
      case 'SUM': return sum
      case 'COUNT': return count
      case 'MIN': return count ? min : 0
      case 'MAX': return count ? max : 0
      case 'AVERAGE': return count ? sum / count : new CellError('#DIV/0!')
    }
  }
  function expression(min = 0) {
    if (++depth > 60 || --budget.left < 0) throw Error()
    const sign = take(/^\s*([+-])/)
    let v, literal
    if (sign) {
      v = numeric(expression(4))
      if (sign === '-' && !(v instanceof CellError)) v = -v
    } else if (take(/^\s*(\()/)) {
      v = expression()
      if (!take(/^\s*(\))/)) throw Error()
    } else if ((literal = take(/^\s*((?:\d+\.?\d*|\.\d+)(?:[Ee][+-]?\d+)?)/))) {
      v = +literal
    } else if ((literal = take(/^\s*("(?:[^"]|"")*")/))) {
      v = literal.slice(1,-1).replaceAll('""','"')
    } else {
      const name = take(/^\s*([a-z$][a-z0-9$]*)/i).toUpperCase()
      const cell = coord(name)
      if (cell) v = cell
      else if (name === 'TRUE' || name === 'FALSE') {
        v = name === 'TRUE'
        take(/^\s*(\(\s*\))/)
      } else {
        if (!take(/^\s*(\()/)) throw Error()
        if (name === 'ROUND') {
          const x = numeric(expression())
          if (!take(/^\s*(,)/)) throw Error()
          const p = numeric(expression())
          v = x instanceof CellError ? x : p instanceof CellError ? p : rounded(x,p)
        } else v = aggregate(name)
        if (!take(/^\s*(\))/)) throw Error()
      }
    }
    if (take(/^\s*(%)/)) {
      v = numeric(v)
      if (!(v instanceof CellError)) v /= 100
    }
    while (true) {
      const op = /^\s*([+\-*/^])/.exec(src.slice(pos))
      if (!op) break
      const p = { '+':1, '-':1, '*':2, '/':2, '^':3 }[op[1]]
      if (p < min) break
      pos += op[0].length
      v = numeric(v)
      const rhs = numeric(expression(p + 1))
      if (v instanceof CellError) continue
      if (rhs instanceof CellError) { v = rhs; continue }
      switch (op[1]) {
        case '+': v += rhs; break
        case '-': v -= rhs; break
        case '*': v *= rhs; break
        case '/': v = rhs === 0 ? new CellError('#DIV/0!') : v / rhs; break
        case '^': v **= rhs; break
      }
    }
    depth--
    if (typeof v === 'number' && !Number.isFinite(v)) throw Error()
    return v
  }
  const v = resolve(expression())
  if (src.slice(pos).trim()) throw Error()
  return v
}

// Resolve display colors only. The original font, fill and border tables stay in the file.
function luminance(hex) {
  const rgb = [1,3,5].map(i => parseInt(hex.slice(i,i+2),16)/255)
  const [r,g,b] = rgb.map(n => n<=.04045 ? n/12.92 : ((n+.055)/1.055)**2.4)
  return r*.2126 + g*.7152 + b*.0722
}
function styleTable(files) {
  if (!files['xl/styles.xml']) return []
  const doc = xml(files, 'xl/styles.xml')
  const part = n => children(first(doc,n))
  const theme = files['xl/theme/theme1.xml'] ? first(xml(files,'xl/theme/theme1.xml'),'clrScheme') : null
  const keys = ['lt1','dk1','lt2','dk2','accent1','accent2','accent3','accent4','accent5','accent6','hlink','folHlink']
  const palette = keys.map(key => {
    const entry = first(theme,key)?.firstElementChild
    return attr(entry,'lastClr') || attr(entry,'val')
  })
  const indexed = part('indexedColors').map(n=>attr(n,'rgb'))
  const basic = ['000000','FFFFFF','FF0000','00FF00','0000FF','FFFF00','FF00FF','00FFFF']
  function color(n) {
    if (!n) return ''
    let value = attr(n,'rgb')
    if (n.hasAttribute('theme')) value = palette[+attr(n,'theme')]
    if (n.hasAttribute('indexed')) {
      const i = +attr(n,'indexed')
      value = indexed[i] || (i<16 && basic[i%8])
    }
    if (!/^(?:[A-F\d]{2})?[A-F\d]{6}$/i.test(value)) return ''
    const tint = clamp(+attr(n,'tint')||0,-1,1)
    return '#' + value.slice(-6).replace(/../g, pair => {
      const channel = parseInt(pair,16)
      return Math.round(channel*(1-Math.abs(tint)) + 255*Math.max(0,tint)).toString(16).padStart(2,'0')
    })
  }
  const enabled = n => n && !['0','false','off','none'].includes(attr(n,'val'))
  const fonts = part('fonts').map(n => {
    const size = +attr(first(n,'sz'),'val')
    const lines=[]
    if (enabled(first(n,'u'))) lines.push('underline')
    if (enabled(first(n,'strike'))) lines.push('line-through')
    return {
      color:color(first(n,'color')),
      textDecoration:lines.join(' '),
      fontSize:size && size!==11 ? clamp(size*4/3,9,22)+'px' : '',
      fontWeight:enabled(first(n,'b')) ? '600' : '',
      fontStyle:enabled(first(n,'i')) ? 'italic' : ''
    }
  })
  const fills = part('fills').map(n => color(first(n,'fgColor')))
  const borders = part('borders').map(n => {
    const rules = {}
    for (const edge of ['left','right','top','bottom']) {
      const side = first(n,edge), style = attr(side,'style')
      if (!style || style==='none') continue
      const width = style==='double' || style==='thick' ? 3 : style.startsWith('medium') ? 2 : 1
      const line = /dash/i.test(style) ? 'dashed' : style==='dotted' || style==='double' ? style : 'solid'
      rules['border'+edge[0].toUpperCase()+edge.slice(1)] = width+'px '+line+' '+(color(first(side,'color'))||'var(--ink)')
    }
    return rules
  })
  const fmt = new Map(part('numFmts').map(n => [+attr(n,'numFmtId'),attr(n,'formatCode')]))
  return part('cellXfs').map((x,index) => {
    const id = +attr(x,'numFmtId')
    const code = (fmt.get(id) || '').split(';')[0]
    const custom = code.replace(/"[^"]*"|\[[^\]]*\]|\\.|_./g,'')
    const alignment = first(x,'alignment')
    const align = attr(alignment,'horizontal')
    const css = { ...fonts[+attr(x,'fontId')],...borders[+attr(x,'borderId')],
      textAlign:['left','center','right'].includes(align) ? align : '' }
    if (/^(1|true)$/.test(attr(alignment,'wrapText'))) Object.assign(css,{whiteSpace:'pre-wrap',overflowWrap:'anywhere',lineHeight:'1.22'})
    const fill = fills[+attr(x,'fillId')]
    if (fill) {
      const l = luminance(fill), ink = css.color ? luminance(css.color) : 0
      if (!css.color || (Math.max(l,ink)+.05)/(Math.min(l,ink)+.05)<2.7) css.color = l>.18 ? '#151515' : '#ffffff'
      css.backgroundColor = fill
    } else if (css.color) {
      const l = luminance(css.color)
      if (l<.025 || l>.9) css.color = 'var(--ink)'
      else if (l<.32) css.color = 'color-mix(in srgb, '+css.color+' var(--ps-font-mix, 100%), white)'
    }
    const datePart = /[yd]/i.test(custom)
    const elapsed = id===46 || /\[h+\]/i.test(code)
    const timePart = /[hs]/i.test(custom) || elapsed
    const symbol = code.match(/[$£€¥₹]/)?.[0]
    return {
      index, general:id===0,
      date: (id>=14 && id<=22) || (id>=45 && id<=47) || datePart || timePart,
      time: (id>=18 && id<=22) || (id>=45 && id<=47) || timePart,
      timeOnly: (id>=18 && id<=21) || (id>=45 && id<=47) || (timePart && !datePart),
      elapsed, seconds: [19,21,45,46,47].includes(id) || /s/i.test(custom),
      text: id===49 || custom==='@',
      pct: id===9 || id===10 || custom.includes('%'),
      currency: (id>=5 && id<=8) ? '$' : (code.match(/\[\$([$£€¥₹])/)?.[1] || (!code.includes('[$') && symbol) || ''),
      group: (id>=3 && id<=8) || (id>=37 && id<=44) || /#,##/.test(custom),
      digits: [2,4,7,8,10,39,40,43,44].includes(id) ? 2 : (custom.match(/\.(0+)/)?.[1].length ?? 0),
      optional: custom.match(/\.0*(#+)/)?.[1].length || 0,
      pad: /^0{2,}$/.test(custom) ? Math.min(custom.length,32) : 0,
      css
    }
  })
}

function dateText(value, style, offset, editing=false) {
  // Excel's 1900 calendar includes a fictitious February 29 at serial 60.
  const days = Math.floor(value), seconds = Math.round((value-days)*86400)
  const day = days + (offset===25569 && days<60 ? 1 : 0)
  const date = new Date(((day-offset)*86400+seconds)*1000)
  if (!Number.isFinite(date.getTime())) return String(value)
  const iso = date.toISOString()
  const ymd = offset===25569 && days===60 ? '1900-02-29' : iso.slice(0,10)
  let time = iso.slice(11,style.seconds || (editing && seconds%60) ? 19 : 16)
  if (style.elapsed) time = Math.floor(value*24)+time.slice(2)
  return style.timeOnly ? time : ymd + (style.time || (editing && seconds) ? ' '+time : '')
}

function readDate(input, style, offset) {
  const m = /^(?:(\d{4})-(\d\d?)-(\d\d?)(?:[ T]|$))?(\d{1,6}):(\d\d)(?::(\d\d))?$/.exec(input)
    || /^(\d{4})-(\d\d?)-(\d\d?)$/.exec(input)
  if (!m) return null
  const [y,mo,d,h,min,s] = Array.from({length:6},(_,i)=>+m[i+1]||0)
  if ((!style.elapsed && h>23) || min>59 || s>59) return null
  let days=0
  if (m[1]) {
    if (offset===25569 && y===1900 && mo===2 && d===29) days=60
    else {
      const dt = new Date(Date.UTC(y,mo-1,d))
      if (dt.getUTCFullYear()!==y || dt.getUTCMonth()!==mo-1 || dt.getUTCDate()!==d) return null
      days = dt.getTime()/86400000 + offset
      if (offset===25569 && days<=60) days--
    }
  }
  return days + (h*3600+min*60+s)/86400
}

function display(v, style, offset) {
  if (v == null) return ''
  if (typeof v !== 'number') return valueText(v)
  if (style?.date) return dateText(v,style,offset)
  const digits = Math.min(15,style?.digits||0)
  const maximum = Math.min(15,digits + (style?.optional||0))
  function format(value,group=false) {
    return value.toLocaleString('en-US',{useGrouping:group,minimumFractionDigits:digits,maximumFractionDigits:maximum})
  }
  if (style?.pct) return format(v*100)+'%'
  if (style?.pad && Number.isInteger(v)) return (v<0 ? '-' : '') + String(Math.abs(v)).padStart(style.pad,'0')
  if (style?.group || style?.currency) {
    const val = format(Math.abs(v),style.group)
    return (v<0 ? '-' : '') + (style.currency || '') + val
  }
  if (maximum) return format(v)
  return String(+v.toPrecision(15))
}

function parseInput(input,style,offset) {
  if (!input) return {value:null}
  if (input.startsWith("'")) return {value:input.slice(1)}
  if (style?.text) return {value:input}
  if (/^(true|false)$/i.test(input)) return {value:input.toUpperCase() === 'TRUE'}
  if (errorCode.test(input)) return {value:new CellError(input.toUpperCase())}
  if (input[0] === '=' && input.length > 1) return {formula:input.slice(1)}
  if (style?.date || style?.general) {
    const date = readDate(input,style,offset)
    if (date!=null) {
      if (style.date) return {value:date}
      const time = input.includes(':'), timeOnly = !input.includes('-')
      const format = timeOnly ? 21 : time ? 22 : 14
      return {value:date, style:{...style,format,general:false,date:true,time,timeOnly,seconds:timeOnly}}
    }
  }
  let raw = input.trim()
  if (style?.currency) raw=raw.replace(style.currency,'').trim()
  if (/^-?\d{1,3}(,\d{3})+(?:\.\d+)?%?$/.test(raw)) raw=raw.replaceAll(',','')
  const pct = raw.endsWith('%')
  if (pct) raw = raw.slice(0,-1)
  if (raw.startsWith('.')) raw='0'+raw
  if (number.test(raw) && raw.replace(/[^0-9]/g,'').length<=15 && Number.isFinite(+raw)) {
    if (pct && style?.general) {
      const digits = raw.includes('.') ? 2 : 0
      return {value:+raw/100, style:{...style,format:digits ? 10 : 9,general:false,pct:true,digits}}
    }
    return {value:+raw/(pct ? 100 : 1)}
  }
  return {value:input}
}

// Dates and percentages typed into General cells need a numeric style in the saved file.
// Reuse a matching style when possible. Existing cells keep their original format records.
function styleWriter(out) {
  let doc, xfs, records, added=false
  const assigned = new Map()
  return {
    apply(el,style) {
      if (!style?.format) {
        if (style?.index && !el.hasAttribute('s')) el.setAttribute('s',style.index)
        return
      }
      if (!doc) {
        doc = xml(out,'xl/styles.xml')
        xfs = first(doc,'cellXfs')
        records = children(xfs,'xf')
      }
      const key = style.index+':'+style.format
      if (!assigned.has(key)) {
        const xf = records[style.index].cloneNode(true)
        xf.setAttribute('numFmtId',style.format)
        xf.setAttribute('applyNumberFormat','1')
        let index = records.findIndex(item=>item.isEqualNode(xf))
        if (index<0) {
          index = records.length
          xfs.insertBefore(xf,children(xfs,'extLst')[0]||null)
          records.push(xf)
          xfs.setAttribute('count',records.length)
          added=true
        }
        assigned.set(key,index)
      }
      el.setAttribute('s',assigned.get(key))
    },
    finish() { if (added) writeXML(out,'xl/styles.xml',doc) }
  }
}

// Formula caches and direct cell values use different XML types for text.
function writeValue(el,node,value) {
  if (typeof value === 'boolean') el.setAttribute('t','b')
  else if (value instanceof CellError) el.setAttribute('t','e')
  else if (typeof value === 'string') el.setAttribute('t','str')
  else el.removeAttribute('t')
  node.textContent = typeof value === 'boolean' ? String(+value) : String(value)
}

// Keep the sheet tree intact. Only rewrite value children of cells the user edits.
function writeCell(el, cell, formats) {
  formats.apply(el,cell.style)
  for (const child of children(el)) if (['is','f','v'].includes(child.localName)) child.remove()
  el.removeAttribute('t')
  const put = name => el.insertBefore(make(el,name),children(el,'extLst')[0] || null)
  if (cell.formula) {
    put('f').textContent = cell.formula
  } else if (cell.value != null && typeof cell.value !== 'string') {
    writeValue(el,put('v'),cell.value)
  } else if (cell.value != null) {
    el.setAttribute('t','inlineStr')
    const is = put('is'), t = make(is,'t')
    t.setAttributeNS('http://www.w3.org/XML/1998/namespace', 'xml:space','preserve')
    t.textContent = cell.value
    is.append(t)
  }
}

export async function openSheets(ctx) {
  const {files, host, tools, dirty, status, toast, button} = ctx
  const book = xml(files,BOOK), sheets = first(book,'sheets'), paths = rels(files,BOOK)
  const offset = /^(1|true)$/.test(first(book,'workbookPr')?.getAttribute('date1904')) ? 24107 : 25569
  const strings = files['xl/sharedStrings.xml'] ? all(xml(files,'xl/sharedStrings.xml'),'si').map(textRuns) : []
  const styles = styleTable(files)
  const tabs = children(sheets,'sheet')
    .map((n,index) => ({index,name:attr(n,'name'),state:attr(n,'state'),path:paths.get(attr(n,'id')),r:1,c:1,top:0,left:0}))
    .filter(s => !['hidden','veryHidden'].includes(s.state))
    .filter(t => t.path && files[t.path] && t.path.includes('/worksheets/'))
  if (!tabs.length) throw Error('No editable sheets found.')
  function prepare(s) {
    if (s.cells) return
    const doc = s.doc || xml(files,s.path), data = first(doc,'sheetData')
    if (!data) throw Error('Unable to read this sheet.')
    const lock = first(doc,'sheetProtection')
    const widths = new Map(), columnStyles = new Map(), rows = new Map(), cells = new Map(), arrayAreas = []
    let nr = 500, nc = 26, r = 0
    for (const col of all(doc,'col')) {
      const width = +attr(col,'width')
      const style = attr(col,'style')
      for (let i=Math.max(1,+attr(col,'min')); i<=Math.min(COLS,+attr(col,'max')); i++) {
        if (width>0) widths.set(i,clamp(Math.round(width*7.5+6),56,460))
        if (style) columnStyles.set(i,+style)
      }
    }
    const inherited = (r,c) => styles[+(attr(rows.get(r),'s') ?? columnStyles.get(c) ?? 0)]
    for (const row of children(data,'row')) {
      r = +attr(row,'r') || r+1
      if (!row.hasAttribute('r')) row.setAttribute('r',r)
      rows.set(r,row)
      let c = 0
      for (const el of children(row,'c')) {
        c = coord(attr(el,'r'))?.c || c+1
        if (!el.hasAttribute('r')) el.setAttribute('r',addr(r,c))
        const t = attr(el,'t'), f = first(el,'f'), raw = txt(first(el,'v'))
        let value = raw || null
        if (t === 's') value = strings[+raw] ?? ''
        else if (t === 'inlineStr') value = textRuns(el)
        else if (t === 'b') value = raw === '1' || raw === 'true'
        else if (t === 'e') value = new CellError(raw)
        else if ((!t || t === 'n') && raw && Number.isFinite(+raw)) value = +raw
        const formula = txt(f)
        if (attr(f,'t') === 'array') {
          const [a,b] = (attr(f,'ref') || '').split(':').map(coord)
          if (a && b) arrayAreas.push(area(a,b))
        }
        const style = el.hasAttribute('s') ? styles[+attr(el,'s')] : inherited(r,c)
        let input = formula ? '=' + formula : valueText(value)
        if (!formula && typeof value === 'number') {
          if (style?.date) input=dateText(value,style,offset,true)
          else if (style?.pct) input=String(+(value*100).toPrecision(15))+'%'
        }
        cells.set(addr(r,c), {el, value, input, formula, r, c, style, fixed:!!f && !!attr(f,'t') && attr(f,'t') !== 'normal'})
        nr = Math.max(nr,r+20)
        nc = Math.max(nc,c+4)
      }
    }
    const merges = []
    for (const m of all(doc,'mergeCell')) {
      const [a,b] = (attr(m,'ref') || '').split(':').map(coord)
      if (a && b) merges.push(area(a,b))
    }
    const x = [0,LEFT]
    for (let i=1; i<=COLS; i++) x.push(x[i] + (widths.get(i) || COL))
    Object.assign(s,{doc, data, rows, cells, inherited, originals:new Map(), x, nr:Math.min(ROWS,nr), nc:Math.min(COLS,nc), merges, arrayAreas,
      locked:!!lock && !['0','false'].includes(attr(lock,'sheet')), cache:new Map(), updates:new Set()})
  }
  const activeIndex = +attr(first(book,'workbookView'),'activeTab')
  let sheet = tabs.find(tab=>tab.index===activeIndex) || tabs[0], anchor = {r:1,c:1}, editing = false, dragging = false, raf = 0
  prepare(sheet)

  function result(cell, owner = sheet, seen = new Set(), budget = {left:50000}) {
    if (seen.size && cell?.fixed) throw Error()
    if (!cell?.formula || cell.fixed) return cell?.value
    if (owner.cache.has(cell)) return owner.cache.get(cell)
    if (seen.has(cell) || seen.size > 80) throw Error()
    seen.add(cell)
    try {
      const v = calculate(cell.formula, (r,c) => result(owner.cells.get(addr(r,c)),owner,seen,budget), budget)
      owner.cache.set(cell,v)
      return v
    } finally { seen.delete(cell) }
  }
  function shown(cell) {
    if (!cell) return ''
    try { return display(result(cell),cell.style,offset) }
    catch { return display(cell.value ?? cell.input,cell.style,offset) }
  }

  const root = document.createElement('section')
  root.className = 'pd-sheet'
  root.innerHTML = '<div class="ps-view"><div class="ps-grid"><div class="ps-data"></div><input class="ps-edit" aria-label="Cell" autocomplete="off" spellcheck="false"><div class="ps-cols"></div><div class="ps-rows"></div><div class="ps-corner"></div></div></div><div class="ps-tabs"></div>'
  host.append(root)
  const $ = sel => root.querySelector('.ps-' + sel)
  const view = $('view'), grid = $('grid'), input = $('edit'), tabBar = $('tabs')
  const formula = document.createElement('input'), address = document.createElement('input')
  formula.className = 'ps-fx'
  formula.placeholder = 'Enter a value or formula'
  formula.setAttribute('aria-label','Formula bar')
  formula.autocomplete = 'off'
  formula.spellcheck = false
  address.className = 'ps-addr'
  address.title = 'Enter a cell address and press Return'
  address.setAttribute('aria-label','Cell address')
  const fx = document.createElement('em')
  fx.textContent = 'ƒx'
  fx.className = 'ps-label'
  const back = [], forward = []
  const undo = button('undo-2','Undo',() => history(back,forward))
  const redo = button('redo-2','Redo',() => history(forward,back))
  tools.append(undo,redo,address,fx,formula)
  const y = r => TOP + (r-1)*ROW
  const boxFor = (r,c) => sheet.merges.find(box => contains(box,r,c))
  const selection = () => area(anchor,sheet)
  const active = () => sheet.cells.get(addr(sheet.r,sheet.c))
  const fixed = (r,c) => sheet.cells.get(addr(r,c))?.fixed || sheet.arrayAreas.some(a=>contains(a,r,c))
  function extent() {
    grid.style.width = sheet.x[sheet.nc+1] + 'px'
    grid.style.height = y(sheet.nr+1) + 'px'
  }
  function position(node,r,c,bottom=r,right=c) {
    node.style.left = sheet.x[c] + 'px'
    node.style.top = y(r) + 'px'
    node.style.width = (sheet.x[right+1]-sheet.x[c]) + 'px'
    node.style.height = ((bottom-r+1)*ROW) + 'px'
  }
  function column(pixel) {
    let lo=1, hi=sheet.nc
    while (lo<hi) {
      const mid = (lo+hi+1) >> 1
      if (sheet.x[mid] > pixel) hi=mid-1
      else lo=mid
    }
    return lo
  }
  function render() {
    const {scrollTop:t, scrollLeft:l, clientWidth:w, clientHeight:h} = view
    const top = Math.max(1,Math.floor(t/ROW)), bottom = Math.min(sheet.nr,Math.ceil((t+h)/ROW)+1)
    const left = column(l+LEFT), right = column(l+w+1), box = selection()
    const cells = document.createDocumentFragment(), cols = document.createDocumentFragment(), rows = document.createDocumentFragment()
    const merges = sheet.merges.filter(b => b.r<=bottom && b.bottom>=top && b.c<=right && b.right>=left)
    function label(parent, label, active) {
      const el = document.createElement('div')
      el.textContent = label
      if (active) el.className = 'ps-on'
      parent.append(el)
      return el
    }
    for (let c=left; c<=right; c++) {
      const el = label(cols,letters(c),c>=box.c && c<=box.right)
      el.style.left = sheet.x[c]+'px'
      el.style.width = (sheet.x[c+1]-sheet.x[c])+'px'
    }
    function draw(r,c,merged) {
      const cell = sheet.cells.get(addr(r,c)), el = document.createElement('div')
      position(el,r,c,merged?.bottom,merged?.right)
      const style = (cell?.style || sheet.inherited(r,c))?.css
      if (style) Object.assign(el.style,style)
      if (cell && !style?.textAlign && (typeof cell.value === 'number' || cell.formula)) el.style.textAlign = 'right'
      if (contains(box,r,c)) el.className = 'ps-sel'
      if (merged && !style?.lineHeight) el.style.lineHeight = ROW*(merged.bottom-r+1)+'px'
      el.textContent = shown(cell)
      cells.append(el)
    }
    for (let r=top; r<=bottom; r++) {
      const el = label(rows,r,r>=box.r && r<=box.bottom)
      el.style.top = y(r)+'px'
      for (let c=left; c<=right; c++) if (!merges.some(m=>contains(m,r,c))) draw(r,c)
    }
    for (const m of merges) draw(m.r,m.c,m)
    $('data').replaceChildren(cells)
    $('cols').replaceChildren(cols)
    $('rows').replaceChildren(rows)
    const merge = boxFor(sheet.r,sheet.c)
    position(input,sheet.r,sheet.c,merge?.bottom,merge?.right)
  }
  function schedule() {
    if (!raf) raf = requestAnimationFrame(() => { raf = 0; render() })
  }
  function refresh() {
    address.value = addr(sheet.r,sheet.c)
    formula.value = active()?.input ?? ''
    formula.readOnly = input.readOnly = sheet.locked || fixed(sheet.r,sheet.c)
    input.value = ''
    input.classList.remove('ps-typing')
    undo.disabled = !back.length
    redo.disabled = !forward.length
    const box = selection(), count=(box.right-box.c+1)*(box.bottom-box.r+1)
    let note = sheet.locked ? ' · Protected sheet' : fixed(sheet.r,sheet.c) ? ' · Read-only shared or array formula' : ''
    if (!note && active()?.formula) {
      try { result(active()) } catch { note = active().value == null ? ' · Unsupported formula' : ' · Showing the last saved result' }
    }
    status(sheet.name + ' · ' + (count>1 ? count.toLocaleString('en-US') + ' cells selected' : address.value) + note)
    schedule()
  }
  function focusCell() { input.focus({preventScroll:true}) }
  function select(r,c,extend=false,focus=true) {
    r = clamp(r,1,ROWS); c = clamp(c,1,COLS)
    const merge = boxFor(r,c)
    if (merge) { r = merge.r; c = merge.c }
    if (!extend) anchor = {r,c}
    sheet.r = r; sheet.c = c
    sheet.nr = Math.min(ROWS,Math.max(sheet.nr,r+20))
    sheet.nc = Math.min(COLS,Math.max(sheet.nc,c+3))
    extent()
    if (focus) {
      if (sheet.x[c] < view.scrollLeft + LEFT) view.scrollLeft = sheet.x[c]-LEFT
      else if (sheet.x[c+1] > view.scrollLeft+view.clientWidth) view.scrollLeft = sheet.x[c+1]-view.clientWidth
      if (y(r) < view.scrollTop+TOP) view.scrollTop = y(r)-TOP
      else if (y(r+1) > view.scrollTop+view.clientHeight) view.scrollTop = y(r+1)-view.clientHeight
      focusCell()
    }
    refresh()
  }

  function apply(batch, key) {
    for (const change of batch.changes) {
      sheet.cells.set(change.ref, change[key])
      sheet.updates.add(change.ref)
    }
    sheet.cache.clear()
    dirty()
    refresh()
  }
  function history(from,to) {
    if (!from.length) return
    const batch = from.pop()
    activate(batch.sheet)
    to.push(batch)
    apply(batch,from === back ? 'prev' : 'next')
    select(batch.r,batch.c)
  }
  function editedCell(r,c,raw) {
    const ref = addr(r,c), prev = sheet.cells.get(ref) || {input:'',r,c}
    const input = raw.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g,'')
    if (input.length > 32767) throw Error('A cell can contain up to 32,767 characters.')
    const style = prev.style || sheet.inherited(r,c)
    const next = {r,c,input,style,edited:true,...parseInput(input,style,offset)}
    return {ref,prev,next}
  }
  function change(values) {
    if (sheet.locked) return toast('This sheet is protected.')
    const changes = []
    for (const [r,c,raw] of values) {
      const merge = boxFor(r,c)
      if (merge && (merge.r !== r || merge.c !== c) && !raw) continue
      if (fixed(r,c) || (merge && (merge.r !== r || merge.c !== c))) return toast('Cells in shared formulas, arrays or merged ranges are read-only.')
      let edit
      try { edit = editedCell(r,c,raw) } catch (error) { return toast(error.message) }
      const {ref,prev,next} = edit
      if (prev.input === next.input) continue
      if (prev.el) sheet.originals.set(ref,prev.el)
      changes.push({ref,prev,next})
    }
    if (!changes.length) return
    forward.length = 0
    back.push({changes,sheet,r:sheet.r,c:sheet.c})
    if (back.length > 100) back.shift()
    apply(back[back.length-1],'next')
    if (active()?.formula) {
      try { result(active()) } catch { toast('Unable to calculate this formula. It will be saved as entered.') }
    }
  }
  function commit() {
    if (!editing) return
    editing = false
    change([[sheet.r,sheet.c,formula.value]])
    refresh()
  }
  function start() {
    if (input.readOnly) return
    editing = true
    input.value = formula.value
    input.classList.add('ps-typing')
    focusCell()
    input.setSelectionRange(input.value.length,input.value.length)
  }
  function target(e) {
    const box = grid.getBoundingClientRect()
    const r = Math.floor((e.clientY-box.top-TOP)/ROW)+1
    const c = column(e.clientX-box.left)
    return {r:clamp(r,1,sheet.nr),c}
  }
  grid.addEventListener('mousedown', e => {
    if (e.button !== 0 || (e.target === input && editing) || !e.target.closest('.ps-data,.ps-edit')) return
    e.preventDefault()
    commit()
    dragging = true
    const {r,c} = target(e)
    select(r,c,e.shiftKey)
    if (e.detail === 2) start()
  })
  grid.addEventListener('mousemove',e => {
    if (!dragging || !e.buttons || editing) return
    const {r,c} = target(e)
    if (r !== sheet.r || c !== sheet.c) select(r,c,true)
  })
  const stop = () => { dragging = false }
  document.addEventListener('mouseup',stop)

  function withinSelection(fn) {
    const box = selection()
    if ((box.right-box.c+1)*(box.bottom-box.r+1) > 50000) {
      toast('Select up to 50,000 cells at a time.')
      return false
    }
    for (let r=box.r; r<=box.bottom; r++) for (let c=box.c; c<=box.right; c++) fn(r,c,box)
    return true
  }
  function clear() {
    const values = []
    if (withinSelection((r,c) => values.push([r,c,'']))) change(values)
  }
  function copy(e) {
    if (editing || !e.clipboardData) return
    const lines = []
    if (!withinSelection((r,c,box) => {
      if (c === box.c) lines.push([])
      lines[lines.length-1].push(shown(sheet.cells.get(addr(r,c))).replace(/[\t\n\r]/g,' '))
    })) return
    e.preventDefault()
    e.clipboardData.setData('text/plain',lines.map(row=>row.join('\t')).join('\n'))
    if (e.type === 'cut') clear()
  }
  input.addEventListener('copy',copy)
  input.addEventListener('cut',copy)
  input.addEventListener('paste', e => {
    if (editing || !e.clipboardData) return
    const text = e.clipboardData.getData('text/plain')
    e.preventDefault()
    if (!text) return
    const values = [], a = selection()
    let r=a.r,c=a.c, maxC = c
    for (const line of text.replace(/\r\n?/g,'\n').replace(/\n$/,'').split('\n')) {
      c = a.c
      for (const v of line.split('\t')) {
        if (values.length >= 50000 || r>ROWS || c>COLS) return toast('Paste a smaller range of cells.')
        values.push([r,c++,v])
      }
      maxC = Math.max(maxC,c-1)
      r++
    }
    change(values)
    sheet.nr = Math.min(ROWS,Math.max(sheet.nr,r+20))
    sheet.nc = Math.min(COLS,Math.max(sheet.nc,maxC+3))
    extent()
  })
  function keydown(e) {
    if (e.isComposing || e.keyCode === 229 || e.defaultPrevented || document.querySelector('dialog[open]')) return
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z' && !editing && e.target !== address) {
      e.preventDefault()
      return e.shiftKey ? history(forward,back) : history(back,forward)
    }
    if (e.target !== input && e.target !== formula) return
    if (e.key === 'Escape') {
      e.preventDefault()
      if (editing && formula.value !== (active()?.input ?? '')) dirty()
      editing = false
      refresh()
      return select(sheet.r,sheet.c)
    }
    if (e.key === 'F2' && e.target === input) { e.preventDefault(); return start() }
    const direct = !editing && e.target === input
    if (direct && (e.key === 'Backspace' || e.key === 'Delete')) { e.preventDefault(); return clear() }
    let dr=0, dc=0
    if (e.key === 'Enter') dr = e.shiftKey ? -1 : 1
    else if (e.key === 'Tab') dc = e.shiftKey ? -1 : 1
    else if (direct && e.key === 'ArrowRight') dc = 1
    else if (direct && e.key === 'ArrowLeft') dc = -1
    else if (direct && e.key === 'ArrowUp') dr = -1
    else if (direct && e.key === 'ArrowDown') dr = 1
    else return
    e.preventDefault()
    commit()
    const merged = boxFor(sheet.r,sheet.c)
    const r = dr>0 && merged ? merged.bottom : sheet.r
    const c = dc>0 && merged ? merged.right : sheet.c
    select(r+dr,c+dc,e.shiftKey && e.key.startsWith('Arrow'))
  }
  document.addEventListener('keydown',keydown)
  for (const el of [formula,input]) {
    el.addEventListener('input',() => {
      editing = true
      if (el === input) formula.value = input.value
      else input.value = formula.value
      input.classList.add('ps-typing')
      dirty()
    })
    el.addEventListener('blur',commit)
  }
  address.onfocus = () => address.select()
  address.onblur = () => { address.value = addr(sheet.r,sheet.c) }
  address.onkeydown = e => {
    if (e.key !== 'Enter' && e.key !== 'Escape') return
    e.preventDefault()
    const p = coord(address.value.trim())
    if (p && e.key === 'Enter') select(p.r,p.c)
    else focusCell()
  }
  view.addEventListener('scroll',schedule)
  const observer = new ResizeObserver(schedule)
  observer.observe(view)
  function activate(s) {
    commit()
    try { prepare(s) } catch (err) { toast(err.message); return }
    sheet.left = view.scrollLeft
    sheet.top = view.scrollTop
    sheet = s
    extent()
    view.scrollLeft = s.left
    view.scrollTop = s.top
    for (const tab of tabs) tab.btn.classList.toggle('ps-current',tab === s)
    s.btn.scrollIntoView({block:'nearest',inline:'nearest'})
    select(s.r,s.c)
  }
  function addTab(s) {
    const btn = document.createElement('button')
    btn.className = 'ps-tab'
    btn.textContent = s.name
    btn.onclick = () => activate(s)
    tabBar.insertBefore(btn,add)
    s.btn = btn
  }
  let changedTabs = false
  const relations = xml(files,REL), types = xml(files,TYPES)
  function newSheet() {
    if (/^(1|true)$/.test(first(book,'workbookProtection')?.getAttribute('lockStructure'))) return toast('The workbook structure is protected.')
    const existing = children(sheets,'sheet')
    let n = existing.length+1
    while (existing.some(el => attr(el,'name')?.toLowerCase() === 'sheet'+n) || files['xl/worksheets/sheet'+n+'.xml'] ||
        tabs.some(s => s.path === 'xl/worksheets/sheet'+n+'.xml') || all(relations,'Relationship').some(el => attr(el,'Id') === 'rIdPD'+n)) n++
    const rid = 'rIdPD'+n, name = 'Sheet'+n, path = 'xl/worksheets/sheet'+n+'.xml'
    const ns = existing[0].lookupNamespaceURI('r') || 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
    const node = make(sheets,'sheet',{name,sheetId:Math.max(...existing.map(el => +attr(el,'sheetId')))+1})
    node.setAttributeNS(ns,'r:id',rid)
    sheets.append(node)
    const rr = relations.documentElement, tr = types.documentElement
    rr.append(make(rr,'Relationship',{Id:rid,Type:ns+'/worksheet',Target:path.slice(3)}))
    tr.append(make(tr,'Override',{PartName:'/'+path,ContentType:'application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml'}))
    const doc = document.implementation.createDocument(sheets.namespaceURI,'worksheet')
    doc.documentElement.append(make(doc.documentElement,'sheetData'))
    const s = {doc,name,path,index:existing.length,r:1,c:1,left:0,top:0,created:true}
    tabs.push(s)
    addTab(s)
    changedTabs = true
    dirty()
    activate(s)
  }
  const add = button('plus','New Sheet',newSheet)
  tabBar.append(add)
  tabs.forEach(addTab)
  activate(sheet)
  // The shell can attach the editor after the document has finished loading.
  const initialFocus = requestAnimationFrame(() => {
    if (view.clientWidth && document.activeElement === document.body) focusCell()
  })

  // Recovery exports use private XML trees. Never blur a field or commit a partial IME edit.
  function saveSheet(s,out,draft,formats) {
    if (!s.updates.size && !s.created && !draft) return
    const copy = out !== files
    const doc = copy ? s.doc.cloneNode(true) : s.doc
    const data = first(doc,'sheetData')
    const rows = copy ? new Map(children(data,'row').map(row => [+attr(row,'r'),row])) : s.rows
    const dim = first(doc,'dimension')
    const endpoints = (dim?.getAttribute('ref') || '').split(':').map(coord).filter(Boolean)
    let min = endpoints[0], max = endpoints[1] || min
    const pending = new Set(s.updates)
    if (draft) pending.add(draft.ref)
    const owner = draft ? {...s, cells:new Map(s.cells).set(draft.ref,draft.next),cache:new Map()} : s
    const changed = Array.from(pending,ref => owner.cells.get(ref)).sort((a,b)=>a.r-b.r || a.c-b.c)
    for (const cell of changed) {
      const {r,c} = cell, ref = addr(r,c)
      let row = rows.get(r)
      if (!row) {
        if (!cell.edited && !cell.el) continue
        row = make(data,'row',{r})
        let next = data.lastElementChild
        while (next && +attr(next,'r')>r) next = next.previousElementSibling
        data.insertBefore(row,next ? next.nextElementSibling : data.firstElementChild)
        rows.set(r,row)
      }
      row.removeAttribute('spans')
      let el = row.lastElementChild
      while (el && (el.localName !== 'c' || coord(attr(el,'r'))?.c>c)) el = el.previousElementSibling
      const prior = el && attr(el,'r') === ref ? el : null
      const next = el ? el.nextElementSibling : row.firstElementChild
      if (prior) prior.remove()
      if (!cell.edited && !cell.el) continue
      const source = cell.el || s.originals.get(ref) || prior
      const node = source ? doc.importNode(source,true) : make(row,'c',{r:ref})
      if (cell.edited) writeCell(node,cell,formats)
      row.insertBefore(node,next)
      min = {r:Math.min(min?.r ?? r,r),c:Math.min(min?.c ?? c,c)}
      max = {r:Math.max(max?.r ?? r,r),c:Math.max(max?.c ?? c,c)}
    }
    // Resolve only formulas that can be safely evaluated with the local numeric grammar.
    const budget = { left:500000 }
    for (const formulaNode of all(data,'f')) {
      const node = formulaNode.parentElement
      const cell = owner.cells.get(attr(node,'r'))
      if (!cell?.formula || cell.fixed || budget.left <= 0) continue
      let value
      try { value = result(cell,owner,new Set(),budget) } catch { continue }
      const v = first(node,'v') || node.insertBefore(make(node,'v'),children(node,'extLst')[0] || null)
      writeValue(node,v,value)
    }
    if (dim && min && max) dim.setAttribute('ref',addr(min.r,min.c)+':'+addr(max.r,max.c))
    writeXML(out,s.path,doc)
    if (!copy) {
      s.updates.clear()
      s.created = false
    }
  }
  function serialize(out,draft) {
    if (!draft && !changedTabs && !tabs.some(s => s.updates?.size)) return out
    const copy = out !== files
    const wb = copy ? book.cloneNode(true) : book
    const links = copy ? relations.cloneNode(true) : relations
    const manifest = copy ? types.cloneNode(true) : types
    const formats = styleWriter(out)
    for (const tab of tabs) if (tab.cells) saveSheet(tab,out,tab===sheet ? draft : null,formats)
    formats.finish()
    if (copy) first(wb,'workbookView')?.setAttribute('activeTab',sheet.index)
    let calc = first(wb,'calcPr')
    if (!calc) {
      const root = wb.documentElement
      const after = children(root).find(n => /^(oleSize|customWorkbookViews|pivotCaches|smartTagPr|smartTagTypes|webPublishing|fileRecoveryPr|webPublishObjects|extLst)$/.test(n.localName))
      calc = root.insertBefore(make(root,'calcPr'),after || null)
    }
    calc.setAttribute('fullCalcOnLoad','1')
    let changedParts = changedTabs
    for (const rel of all(links,'Relationship')) {
      if (!attr(rel,'Type')?.endsWith('/calcChain')) continue
      const path = paths.get(attr(rel,'Id'))
      if (path === 'xl/calcChain.xml') {
        rel.remove()
        delete out[path]
        for (const type of all(manifest,'Override')) if (attr(type,'PartName') === '/'+path) type.remove()
        changedParts = true
      }
    }
    writeXML(out,BOOK,wb)
    if (changedParts) {
      writeXML(out,REL,links)
      writeXML(out,TYPES,manifest)
    }
    if (!copy) changedTabs = false
    return out
  }
  function fitsLegacySize() {
    for (const tab of tabs) if (tab.cells) {
      for (const cell of tab.cells.values()) {
        if ((cell.r > 65536 || cell.c > 256) && cell.input !== '') return false
      }
    }
    return true
  }
  return {
    fitsLegacySize,
    checkLegacySize() {
      if (!fitsLegacySize()) throw Error('This sheet exceeds the XLS size limit. Use Save As to save an XLSX file.')
    },
    pendingInput() {
      return editing && formula.value !== (active()?.input ?? '')
    },
    snapshot() {
      const draft = editing && !input.readOnly && formula.value !== (active()?.input ?? '')
        ? editedCell(sheet.r,sheet.c,formula.value) : null
      return serialize(Object.assign(Object.create(null),files),draft)
    },
    flush() {
      commit()
      serialize(files)
    },
    destroy() {
      document.removeEventListener('keydown',keydown)
      document.removeEventListener('mouseup',stop)
      observer.disconnect()
      cancelAnimationFrame(raf)
      cancelAnimationFrame(initialFocus)
    }
  }
}
