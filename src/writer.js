import {xml, writeXML, all, first, children, attr, rels, imageURL} from './xml.js'

const part = 'word/document.xml'
const child = (node, name) => node ? children(node, name)[0] : null
const get = (node, name) => node ? attr(node, name) : null
const val = (node, name) => get(child(node, name), 'val')
const on = node => !['false','0','none','off'].includes(get(node, 'val'))
const element = tag => document.createElement(tag)
const color = hex => /^[0-9a-f]{6}$/i.test(hex) ? '#' + hex : ''
const highlights = {
  black:'000000', blue:'0000FF', cyan:'00FFFF', green:'00FF00', magenta:'FF00FF', red:'FF0000', yellow:'FFFF00',
  white:'FFFFFF', darkBlue:'000080', darkCyan:'008080', darkGreen:'008000', darkMagenta:'800080',
  darkRed:'800000', darkYellow:'808000', darkGray:'808080', lightGray:'C0C0C0'
}
const alignments = {left:'left', start:'left', center:'center', right:'right', end:'right', both:'justify'}
const px = twips => Math.max(-150, Math.min(300, Number(twips) / 15)) + 'px'

function styleText(el, props) {
  if (!props) return
  const s = el.style
  if (child(props, 'b')) s.fontWeight = on(child(props, 'b')) ? 'bold' : 'normal'
  if (child(props, 'i')) s.fontStyle = on(child(props, 'i')) ? 'italic' : 'normal'
  const lines = []
  if (child(props,'u') && on(child(props,'u'))) lines.push('underline')
  if (child(props,'strike') && on(child(props,'strike'))) lines.push('line-through')
  if (lines.length) s.textDecoration = lines.join(' ')
  const size = Number(val(props,'sz')) / 2
  if (size >= 3 && size <= 200) s.fontSize = size + 'pt'
  if (color(val(props, 'color'))) s.color = color(val(props, 'color'))
  const fill = highlights[val(props, 'highlight')] || get(child(props,'shd'),'fill')
  if (color(fill)) s.backgroundColor = color(fill)
  const fonts = child(props,'rFonts')
  const families = [...new Set(['ascii','hAnsi','eastAsia'].map(k=>get(fonts,k)).filter(f=>f && /^[\p{L}\d ._-]{1,80}$/u.test(f)))]
  if (families.length) s.fontFamily = families.map(f=>'"'+f+'"').join(', ') + ', sans-serif'
  if (child(props,'caps')) s.textTransform = on(child(props,'caps')) ? 'uppercase' : 'none'
  if (child(props,'smallCaps')) s.fontVariantCaps = on(child(props,'smallCaps')) ? 'small-caps' : 'normal'
  if (child(props,'vanish')) el.hidden = on(child(props,'vanish'))
  const position = val(props, 'vertAlign')
  if (position === 'superscript' || position === 'subscript') s.verticalAlign = position.slice(0, -6)
}

function styleParagraph(el, props) {
  if (!props) return
  const s = el.style
  const align = alignments[val(props, 'jc')]
  if (align) s.textAlign = align
  const sp = child(props, 'spacing')
  if (get(sp, 'before')) s.marginTop = px(get(sp, 'before'))
  if (get(sp, 'after')) s.marginBottom = px(get(sp, 'after'))
  const line = Number(get(sp,'line'))
  if (line > 0) {
    const fixed = ['exact','atLeast'].includes(get(sp,'lineRule'))
    s.lineHeight = fixed ? px(line) : String(Math.min(10, Math.max(.7,line/240) * 1.2))
  }
  const ind = child(props, 'ind')
  for (const [side,key] of [['Left','start'],['Right','end']]) {
    const value = get(ind,key) ?? get(ind,side.toLowerCase())
    if (value != null) s['margin'+side] = px(value)
  }
  if (get(ind, 'hanging')) s.textIndent = px(-Number(get(ind,'hanging')))
  else if (get(ind, 'firstLine')) s.textIndent = px(get(ind,'firstLine'))
  const pageStart = child(props,'pageBreakBefore')
  if (pageStart) el.toggleAttribute('data-page-start',on(pageStart))
  const fill = get(child(props,'shd'),'fill')
  if (color(fill)) s.backgroundColor = color(fill)
  if (child(props,'bidi')) el.dir = on(child(props,'bidi')) ? 'rtl' : 'ltr'
}

function listNumber(n, kind) {
  if (!Number.isInteger(n) || n < 1 || n > 3999) return String(n)
  let label = ''
  if (kind === 'lowerLetter' || kind === 'upperLetter') {
    while (n) { n--; label = String.fromCharCode(65+n%26) + label; n = Math.floor(n/26) }
  } else if (kind === 'lowerRoman' || kind === 'upperRoman') {
    for (const [amount,glyph] of [[1000,'M'],[900,'CM'],[500,'D'],[400,'CD'],[100,'C'],[90,'XC'],[50,'L'],[40,'XL'],[10,'X'],[9,'IX'],[5,'V'],[4,'IV'],[1,'I']]) {
      while (n >= amount) {label += glyph; n -= amount}
    }
  } else return kind === 'decimalZero' ? String(n).padStart(2,'0') : String(n)
  return kind.startsWith('lower') ? label.toLowerCase() : label
}

export async function openWriter({host, tools, files, dirty, status, button}) {
  const doc = xml(files, part)
  const body = child(doc.documentElement, 'body')
  if (!body) throw Error('The document body is missing.')
  const ns = body.namespaceURI
  const prefix = (body.prefix || 'w') + ':'
  const word = name => doc.createElementNS(ns, prefix + name)
  const setVal = (node, v) => node.setAttributeNS(ns, prefix + 'val', String(v))
  const paths = rels(files, part)
  const styles = new Map(), lists = new Map(), counts = new Map()
  let defaultStyle = 'Normal', defaultText, defaultParagraph
  if (files['word/styles.xml']) {
    const sheet = xml(files, 'word/styles.xml')
    defaultText = child(first(sheet, 'rPrDefault'),'rPr')
    defaultParagraph = child(first(sheet,'pPrDefault'),'pPr')
    for (const st of all(sheet, 'style')) {
      const id = attr(st, 'styleId')
      if (get(st,'type') === 'paragraph' && ['1','true'].includes(get(st,'default'))) defaultStyle = id
      styles.set(id, st)
    }
  }
  if (files['word/numbering.xml']) {
    const numbers = xml(files, 'word/numbering.xml')
    const patterns = new Map(all(numbers,'abstractNum').map(n => [attr(n,'abstractNumId'), n]))
    for (const num of all(numbers,'num')) {
      const pattern = patterns.get(val(num,'abstractNumId'))
      const overrides = children(num,'lvlOverride')
      const levels = new Map()
      for (const level of children(pattern,'lvl')) {
        const i = get(level,'ilvl')
        const override = overrides.find(o=>get(o,'ilvl') === i)
        const def = child(override,'lvl') || level
        levels.set(+i, {
          start:Number(val(override,'startOverride') ?? val(def,'start') ?? 1),
          format:val(def,'numFmt') || 'decimal', text:val(def,'lvlText'), restart:val(def,'lvlRestart')
        })
      }
      lists.set(attr(num,'numId'),levels)
    }
  }
  function applyStyle(el, id) {
    const chain = []
    while (styles.has(id) && chain.length < 16) {
      const st = styles.get(id)
      chain.unshift(st)
      id = val(st,'basedOn')
    }
    for (const st of chain) {
      styleText(el, child(st, 'rPr'))
      if (el.tagName === 'P') styleParagraph(el, child(st, 'pPr'))
    }
    return chain
  }
  function marker(p) {
    const id = p.dataset.list, i = Number(p.dataset.level)
    const levels = lists.get(id)
    const def = levels?.get(i)
    if (!def || def.format === 'bullet') return def?.text && !/[\uE000-\uF8FF]/.test(def.text) ? def.text : '•'
    if (def.format === 'none') return ''
    if (!counts.has(id)) counts.set(id,[])
    const nums = counts.get(id)
    nums[i] = nums[i] == null ? def.start : nums[i] + 1
    for (let j=i+1; j<nums.length; j++) {
      if (i < Number(levels.get(j)?.restart ?? j)) nums[j] = undefined
    }
    return (def.text ?? '%'+(i+1)+'.').replace(/%([1-9])/g, (_,index)=>{
      const level = levels.get(index-1)
      return listNumber(nums[index-1] ?? level?.start ?? 1, level?.format)
    })
  }
  function addMarker(p, props, chain) {
    const sources = [props,...chain.slice().reverse().map(s=>child(s,'pPr'))].map(s=>child(s,'numPr')).filter(Boolean)
    const id = sources.map(n=>val(n,'numId')).find(Boolean)
    if (!id || id === '0') return
    const level = Math.max(0,Math.min(8,Number(sources.map(n=>val(n,'ilvl')).find(Boolean)) || 0))
    p.dataset.list = id
    p.dataset.level = level
    p.dataset.marker = marker(p)
    if (!p.style.marginLeft) p.style.paddingLeft = 1 + level + 'em'
  }
  function renumber() {
    if (!lists.size) return
    counts.clear()
    for (const p of page.querySelectorAll('p[data-list]')) {
      const text = marker(p)
      if (p.dataset.marker !== text) p.dataset.marker = text
    }
  }

  // Indices keep the editable DOM separate from the original XML. Unsupported
  // objects survive a save even when adjacent text in their paragraph changes.
  const source = [], snapshots = new Map(), inlineStyles = new WeakMap(), images = new Map()
  const runSnapshots = new WeakMap()
  function remember(node) { return String(source.push(node) - 1) }
  function preserve(node, block = false) {
    const el = element(block ? 'div' : 'span')
    el.dataset.keep = remember(node)
    el.contentEditable = 'false'
    const pic = first(node,'blip') || first(node,'imagedata')
    if (pic) {
      const path = paths.get(get(pic,'embed') || get(pic,'id'))
      if (path && !images.has(path)) images.set(path, imageURL(files, path))
      const url = images.get(path)
      if (url) {
        const image = element('img')
        image.src = url
        image.draggable = false
        image.alt = get(first(node,'docPr'),'descr') || 'Document image'
        const width = Number(get(first(node,'extent'),'cx')) / 9525
        if (width > 0) image.width = Math.min(width, 3000)
        el.append(image)
        return el
      }
    }
    const text = all(node,'t').map(n => n.textContent).join('')
    if (text || block || ['drawing','object','pict','oMath'].includes(node.localName)) {
      el.className = 'pd-opaque'
      el.textContent = text || '[Embedded object]'
      el.title = 'Read-only. The original content will be preserved.'
    } else el.hidden = true
    return el
  }
  function renderRun(run) {
    const span = element('span')
    span.dataset.run = remember(run)
    const props = child(run, 'rPr')
    applyStyle(span, val(props, 'rStyle'))
    styleText(span, props)
    inlineStyles.set(run, span.style.cssText)
    for (const item of children(run)) {
      switch (item.localName) {
        case 'rPr': break
        case 't': span.append(item.textContent); break
        case 'tab': span.append('\t'); break
        case 'noBreakHyphen': case 'softHyphen': {
          const hyphen = preserve(item)
          hyphen.hidden = false
          hyphen.textContent = item.localName === 'noBreakHyphen' ? '\u2011' : '\u00ad'
          span.append(hyphen)
          break
        }
        case 'cr':
        case 'br': {
          const kind = get(item,'type')
          if (kind === 'page' || kind === 'column') {
            const mark = preserve(item)
            mark.hidden = false
            mark.dataset.break = kind === 'page' ? 'Page break' : 'Column break'
            span.append(mark)
            break
          }
          const br = element('br')
          br.dataset.br = remember(item)
          span.append(br)
          break
        }
        default: span.append(preserve(item))
      }
    }
    return span
  }
  function renderInline(parent, item) {
    if (item.localName === 'r') parent.append(renderRun(item))
    else if (item.localName === 'hyperlink') {
      const link = element('span')
      link.dataset.link = remember(item)
      for (const n of children(item)) renderInline(link, n)
      parent.append(link)
    } else if (item.localName !== 'pPr') parent.append(preserve(item))
  }
  function renderParagraph(node) {
    const p = element('p')
    p.dataset.paragraph = remember(node)
    const props = child(node, 'pPr')
    styleParagraph(p,defaultParagraph)
    const chain = applyStyle(p, val(props,'pStyle') || defaultStyle)
    styleParagraph(p, props)
    addMarker(p, props, chain)
    for (const item of children(node)) renderInline(p, item)
    if (!p.textContent && !p.querySelector('img,br')) p.append(element('br'))
    const copy = p.cloneNode(true)
    snapshots.set(p.dataset.paragraph, copy)
    for (const span of copy.querySelectorAll('[data-run]')) runSnapshots.set(source[span.dataset.run],span)
    return p
  }
  function renderTable(node) {
    const table = element('table')
    table.dataset.table = remember(node)
    const widths = children(child(node,'tblGrid'),'gridCol').map(n=>+get(n,'w'))
    const sum = widths.reduce((a,b)=>a+b,0)
    if (sum && widths.every(w=>w>0)) {
      const group = element('colgroup')
      table.append(group)
      for (const width of widths) {
        const col = element('col')
        col.style.width = 100 * width / sum + '%'
        group.append(col)
      }
    }
    // Word stores a cell for each continuation of a vertical merge. HTML omits it.
    let prior = new Map()
    for (const row of children(node, 'tr')) {
      const tr = table.insertRow()
      const next = new Map()
      let col = Number(val(child(row,'trPr'),'gridBefore')) || 0
      if (col>0) {
        const gap=tr.insertCell()
        gap.colSpan = Math.min(100,col)
        gap.contentEditable = 'false'
      }
      for (const [index,cell] of children(row,'tc').entries()) {
        const props = child(cell,'tcPr')
        const width = Math.max(1,Math.min(100,Number(val(props,'gridSpan')) || 1))
        const merge = child(props,'vMerge')
        const start = prior.get(col)
        if (merge && get(merge,'val') !== 'restart' && start && start.colSpan === width) {
          start.rowSpan++
          next.set(col,start)
        } else {
          const td = tr.insertCell()
          td.dataset.cell = index
          td.colSpan = width
          if (merge) next.set(col,td)
          td.style.backgroundColor = color(get(child(props,'shd'),'fill'))
          const alignment = val(props,'vAlign')
          if (alignment === 'center' || alignment === 'bottom') td.style.verticalAlign = alignment === 'center' ? 'middle' : 'bottom'
          renderBlocks(td,cell)
        }
        col += width
      }
      prior = next
    }
    return table
  }
  function renderBlocks(parent, container) {
    for (const block of children(container)) {
      if (block.localName === 'p') parent.append(renderParagraph(block))
      else if (block.localName === 'tbl') parent.append(renderTable(block))
      else if (!['sectPr','tcPr'].includes(block.localName)) parent.append(preserve(block, true))
    }
  }

  const page = element('article'), viewport = element('section')
  page.className = 'pd-page'
  page.setAttribute('aria-label','Document body')
  page.contentEditable = 'true'
  page.spellcheck = false
  page.autocapitalize = 'off'
  page.setAttribute('autocorrect','off')
  const section = child(body,'sectPr')
  const pageWidth = +get(child(section,'pgSz'),'w') / 15
  if (pageWidth > 300 && pageWidth <= 2000) page.style.setProperty('--page-width',pageWidth+'px')
  for (const side of ['left','right','top','bottom']) {
    const margin = get(child(section,'pgMar'),side)
    if (margin != null && Number(margin)>=0) page.style.setProperty('--margin-'+side,px(Math.max(120,Number(margin))))
  }
  styleText(page, defaultText)
  viewport.className = 'pd-writer'
  renderBlocks(page, body)
  if (!page.childNodes.length) page.append(renderParagraph(word('p')))
  viewport.append(page)
  host.append(viewport)

  // Rebuild only paragraphs that changed. Keep run properties in ECMA-376
  // order, even for styles we don't expose in the toolbar.
  const runOrder = 'rStyle rFonts b bCs i iCs caps smallCaps strike dstrike outline shadow emboss imprint noProof snapToGrid vanish webHidden color spacing w kern position sz szCs highlight u effect bdr shd fitText vertAlign rtl cs em lang eastAsianLayout specVanish oMath rPrChange'.split(' ')
  function format(props, key, v) {
    let node = child(props, key)
    if (!node) {
      node = word(key)
      const after = children(props).find(n => runOrder.indexOf(n.localName) > runOrder.indexOf(key))
      props.insertBefore(node, after || null)
    }
    if (v != null) setVal(node, v)
    return node
  }
  // Replacing a whole styled run can leave WebKit's inline font markup on a
  // neighbouring run. Restore explicitly set attributes without freezing theme defaults.
  function copyInlineFont(props,context) {
    let family, foreground, background
    for (let n = context; n && n !== page; n = n.parentElement) {
      if (n.matches('p,div,[data-link]')) break
      if (!family && (n.style.fontFamily || n.hasAttribute('face'))) family = getComputedStyle(n).fontFamily.split(',')[0].replace(/["']/g,'').trim()
      if (!foreground && (n.style.color || n.hasAttribute('color'))) foreground = getComputedStyle(n).color
      if (!background && (n.style.backgroundColor || n.hasAttribute('bgcolor'))) background = getComputedStyle(n).backgroundColor
    }
    if (family && /^[\p{L}\d ._-]{1,80}$/u.test(family)) {
      const fonts = format(props,'rFonts')
      for (const key of ['ascii','hAnsi']) {
        fonts.removeAttributeNS(ns,key+'Theme')
        fonts.setAttributeNS(ns,prefix+key,family)
      }
    }
    function toHex(value) {
      const rgb = /^rgb\((\d+),\s*(\d+),\s*(\d+)\)$/.exec(value)
      return rgb && rgb.slice(1).map(v=>(+v).toString(16).padStart(2,'0')).join('').toUpperCase()
    }
    const rgb = toHex(foreground)
    if (rgb && rgb !== val(props,'color')?.toUpperCase()) {
      const c = format(props,'color',rgb)
      for (const attr of ['themeColor','themeTint','themeShade']) c.removeAttributeNS(ns,attr)
    }
    const fill = toHex(background)
    if (fill && !child(props,'highlight')) {
      const highlight = Object.keys(highlights).find(k=>highlights[k]===fill)
      if (highlight) format(props,'highlight',highlight)
      else format(props,'shd','clear').setAttributeNS(ns,prefix+'fill',fill)
    }
  }
  function textRun(parent, context, sourceRun, text) {
    const run = sourceRun?.cloneNode(false) || word('r')
    const props = child(sourceRun,'rPr')?.cloneNode(true) || word('rPr')
    // Typing inside an existing run should preserve inherited formatting,
    // including theme fonts and sizes, rather than bake in screen defaults.
    const inherited = sourceRun && context.dataset.run && context.parentElement.matches('p,[data-link]')
      && context.style.cssText === inlineStyles.get(sourceRun)
    if (!inherited) {
      copyInlineFont(props,context)
      const style = getComputedStyle(context)
      const weight = parseInt(style.fontWeight) >= 600
      const italic = style.fontStyle !== 'normal'
      let underline = false
      for (let n = context; n && n !== page; n = n.parentElement) {
        if (n.hasAttribute('data-link')) break
        if (getComputedStyle(n).textDecorationLine.includes('underline')) { underline = true; break }
      }
      format(props, 'b', weight ? 1 : 0)
      format(props, 'i', italic ? 1 : 0)
      if (!underline || !child(props,'u') || !on(child(props,'u'))) format(props, 'u', underline ? 'single' : 'none')
      format(props, 'sz', Math.max(2, Math.round(parseFloat(style.fontSize) * 1.5)))
    }
    if (props.childElementCount) run.append(props)
    for (const piece of text.split(/([\t\n])/)) {
      if (!piece) continue
      if (piece === '\t' || piece === '\n') run.append(word(piece === '\t' ? 'tab' : 'br'))
      else {
        const t = word('t')
        t.setAttributeNS('http://www.w3.org/XML/1998/namespace','xml:space','preserve')
        t.textContent = piece.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g,'')
        run.append(t)
      }
    }
    parent.append(run)
  }
  function appendInlines(parent, nodes, run = null) {
    for (const n of nodes) {
      if (n.nodeType === Node.TEXT_NODE) {
        if (n.data) textRun(parent, n.parentElement, run, n.data)
        continue
      }
      if (!n.dataset) continue
      if (n.dataset.run && n.parentElement.matches('p,[data-link]') && runSnapshots.get(source[n.dataset.run])?.isEqualNode(n)) {
        parent.append(source[n.dataset.run].cloneNode(true))
      } else if (n.dataset.link) {
        const link = source[n.dataset.link].cloneNode(false)
        appendInlines(link, n.childNodes)
        parent.append(link)
      } else if (n.dataset.keep || n.tagName === 'BR') {
        // A trailing <br> is the browser's empty-line caret, not a Word break.
        if (n.tagName === 'BR' && !n.dataset.br && !n.nextSibling) continue
        const obj = source[n.dataset.keep || n.dataset.br]?.cloneNode(true) || word('br')
        if (run || n.tagName === 'BR' || source[n.dataset.keep]?.parentElement?.localName === 'r') {
          const wrapper = word('r')
          if (child(run,'rPr')) wrapper.append(child(run,'rPr').cloneNode(true))
          wrapper.append(obj)
          parent.append(wrapper)
        } else parent.append(obj)
      } else appendInlines(parent, n.childNodes, source[n.dataset.run] || run)
    }
  }
  let written
  function paragraph(el, nodes = el.childNodes) {
    const key = el.dataset.paragraph, original = source[key]
    const snapshot = snapshots.get(key)
    const duplicate = written.has(key)
    written.add(key)
    if (original && !duplicate && snapshot.isEqualNode(el)) return original.cloneNode(true)
    const p = original && !duplicate ? original.cloneNode(false) : word('p')
    const props = child(original, 'pPr')?.cloneNode(true) || word('pPr')
    if (duplicate) child(props, 'sectPr')?.remove()
    const align = el.style.textAlign
    if (align && align !== snapshot?.style.textAlign) {
      const jc = child(props,'jc') || word('jc')
      setVal(jc, align === 'justify' ? 'both' : align)
      if (!jc.parentElement) {
        const after = children(props).find(n => /^(textDirection|textAlignment|outlineLvl|rPr|sectPr|pPrChange)$/.test(n.localName))
        props.insertBefore(jc, after || null)
      }
    }
    if (props.childElementCount) p.append(props)
    appendInlines(p, nodes)
    return p
  }
  function table(el) {
    const out = source[el.dataset.table].cloneNode(true)
    children(out, 'tr').forEach((row, r) => {
      const visible = new Map(Array.from(el.rows[r]?.cells || []).filter(td=>td.hasAttribute('data-cell')).map(td=>[+td.dataset.cell,td]))
      children(row, 'tc').forEach((cell, c) => {
        const td = visible.get(c)
        if (!td) return
        const items = blocks(td)
        if (items.at(-1)?.localName !== 'p') items.push(word('p'))
        const props = child(cell, 'tcPr')
        cell.replaceChildren(...(props ? [props] : []), ...items)
      })
    })
    return out
  }
  function blocks(container) {
    const result = []
    let loose = []
    function pushLoose() {
      if (loose.length) result.push(paragraph(container, loose))
      loose = []
    }
    for (const item of container.childNodes) {
      if (!['P','DIV','TABLE'].includes(item.nodeName)) { loose.push(item); continue }
      pushLoose()
      if (item.dataset.keep) result.push(source[item.dataset.keep].cloneNode(true))
      else if (item.dataset.table) result.push(table(item))
      else if (item.tagName === 'DIV' && item.querySelector('p,div,table')) result.push(...blocks(item))
      else result.push(paragraph(item))
    }
    pushLoose()
    if (!result.length) result.push(word('p'))
    return result
  }

  let changed = false, timer
  const count = () => {
    const n = page.textContent.replace(/\s/g,'').length
    status(n.toLocaleString('en-US') + (n === 1 ? ' character' : ' characters'))
  }
  const buttons = new Map()
  function markChange() {
    changed = true
    dirty()
    clearTimeout(timer)
    timer = setTimeout(()=>{count(); renumber()}, 100)
  }
  page.addEventListener('input', markChange)
  page.addEventListener('paste', event => {
    event.preventDefault()
    const text = event.clipboardData?.getData('text/plain')
    if (text) document.execCommand('insertText',false,text.replace(/\r\n?/g,'\n'))
  })
  page.addEventListener('drop', event => event.preventDefault())
  page.addEventListener('dragstart', event => event.preventDefault())
  function updateTools() {
    const sel = window.getSelection()
    if (!sel || !page.contains(sel.anchorNode)) return
    for (const [cmd, b] of buttons) {
      if (cmd === 'undo' || cmd === 'redo') b.disabled = !document.queryCommandEnabled(cmd)
      else {
        const active = document.queryCommandState(cmd)
        b.classList.toggle('active', active)
        b.setAttribute('aria-pressed', String(active))
      }
    }
    size.selectedIndex = 0
  }
  function command(cmd, value) {
    page.focus({preventScroll:true})
    document.execCommand('styleWithCSS', false, true)
    document.execCommand(cmd, false, value)
    updateTools()
  }
  function add(name, label, cmd) {
    const b = button(name, label, () => command(cmd))
    b.addEventListener('mousedown', e => e.preventDefault())
    buttons.set(cmd,b)
    tools.append(b)
  }
  function divider() {
    const el = element('span')
    el.className = 'pd-write-divider'
    tools.append(el)
  }
  add('undo-2','Undo ⌘Z','undo')
  add('redo-2','Redo ⇧⌘Z','redo')
  divider()
  const size = element('select')
  size.className = 'pd-write-size'
  size.setAttribute('aria-label','Font size')
  for (const [index, label] of ['Size','XS','S','M','L','XL','2XL','3XL'].entries()) {
    const option = element('option')
    option.textContent = label
    option.value = String(index)
    option.disabled = !index
    size.append(option)
  }
  size.selectedIndex = 0
  size.addEventListener('change', () => command('fontSize',size.value))
  tools.append(size)
  divider()
  add('bold','Bold ⌘B','bold')
  add('italic','Italic ⌘I','italic')
  add('underline','Underline ⌘U','underline')
  divider()
  add('align-left','Align left','justifyLeft')
  add('align-center','Center','justifyCenter')
  add('align-right','Align right','justifyRight')

  page.addEventListener('keydown', event => {
    if (event.isComposing) return
    if ((event.metaKey || event.ctrlKey) && !event.altKey) {
      const cmd = {b:'bold', i:'italic', u:'underline'}[event.key.toLowerCase()]
      if (cmd) { event.preventDefault(); command(cmd) }
    }
  })
  document.addEventListener('selectionchange', updateTools)
  page.focus({preventScroll:true})
  document.execCommand('defaultParagraphSeparator', false, 'p')
  count()
  updateTools()
  return {
    flush() {
      if (!changed) return
      written = new Set()
      const content = blocks(page)
      const section = child(body, 'sectPr')
      if (section) content.push(section)
      body.replaceChildren(...content)
      writeXML(files, part, doc)
      changed = false
    },
    destroy() {
      clearTimeout(timer)
      document.removeEventListener('selectionchange',updateTools)
      document.execCommand('defaultParagraphSeparator', false, 'div')
      document.execCommand('styleWithCSS', false, false)
    }
  }
}
