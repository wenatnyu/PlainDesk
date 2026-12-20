import { xml, writeXML, all, first, children, attr, rels, imageURL } from './xml.js';

const ppt = 'http://schemas.openxmlformats.org/presentationml/2006/main';
const art = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const namespaces = { ppt, art, rel };
const strict = {
  ppt:'http://purl.oclc.org/ooxml/presentationml/main',
  art:'http://purl.oclc.org/ooxml/drawingml/main',
  rel:'http://purl.oclc.org/ooxml/officeDocument/relationships'
};
const schema = doc => doc.documentElement.namespaceURI === strict.ppt ? strict : namespaces;
const base = 'ppt/presentation.xml';
const links = 'ppt/_rels/presentation.xml.rels';
const types = '[Content_Types].xml';
const EMU = 12700; // one typographic point
const child = (n, k) => n && children(n, k)[0];
const get = (n, k, fallback = '') => n?.getAttribute(k) ?? fallback;
const num = (n, k, fallback = 0) => Number(get(n, k, fallback)) || 0;
const flag = (node, key) => ['1','true','on'].includes(get(node,key));
const px = n => n + 'px';

function element(parent, cls, tag = 'div') {
  const el = document.createElement(tag);
  el.className = cls;
  parent.append(el);
  return el;
}
function add(parent, name, attrs = {}, ns) {
  const doc = parent.ownerDocument;
  const node = doc.createElementNS(ns || schema(doc)[name.startsWith('p:') ? 'ppt' : 'art'], name);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  parent.append(node);
  return node;
}
function ensure(parent, name) {
  const existing = child(parent, name);
  if (existing) return existing;
  const node = add(parent, 'a:' + name);
  parent.prepend(node);
  return node;
}
function color(fill, palette) {
  const source = child(fill, 'srgbClr') || child(fill, 'sysClr') || child(fill, 'schemeClr');
  if (!source) return;
  const token = get(source, 'lastClr', get(source, 'val'));
  const hex = source.localName === 'schemeClr' ? palette?.get(token)?.slice(1) : token;
  if (!/^[0-9a-f]{6}$/i.test(hex)) return;
  if (!source.childElementCount) return '#' + hex;
  const clamp = x => Math.max(0, Math.min(x, 1));
  let rgb = hex.match(/../g).map(v => parseInt(v, 16) / 255);
  let alpha = 1;
  for (const transform of children(source)) {
    const op = transform.localName;
    const n = num(transform, 'val') / 100000;
    if (op === 'alpha') alpha = clamp(n);
    if (op === 'tint') rgb = rgb.map(x => x*n + 1-n);
    if (op === 'shade') rgb = rgb.map(x => x*n);
    if (op === 'lumMod' || op === 'lumOff') {
      // Preserve hue and saturation while scaling HSL lightness.
      const light = (Math.max(...rgb) + Math.min(...rgb)) / 2;
      const next = clamp(op === 'lumMod' ? light*n : light+n);
      const scale = Math.min(next,1-next) / (Math.min(light,1-light) || 1);
      rgb = rgb.map(x => next + (x-light)*scale);
    }
  }
  if (alpha < 1) rgb.push(alpha);
  return '#' + rgb.map(x => Math.round(clamp(x)*255).toString(16).padStart(2,'0')).join('');
}
function paletteOf(theme, master, layout, slide) {
  const map = new Map([['dk1', '#000000'], ['lt1', '#ffffff']]);
  if (theme) {
    for (const swatch of first(theme, 'clrScheme')?.children || []) {
      const value = color(swatch);
      if (value) map.set(swatch.localName, value);
    }
  }
  const mapping = first(slide,'overrideClrMapping') || first(layout,'overrideClrMapping') || first(master, 'clrMap');
  const original = new Map(map);
  const aliases = { bg1:'lt1', tx1:'dk1', bg2:'lt2', tx2:'dk2' };
  for (const key of [...Object.keys(aliases), ...original.keys()]) {
    map.set(key, original.get(get(mapping, key, aliases[key] || key)));
  }
  return map;
}
function rect(xf, group) {
  const off = child(xf, 'off'), ext = child(xf, 'ext');
  return {
    x: group.x + num(off, 'x') * group.sx,
    y: group.y + num(off, 'y') * group.sy,
    w: num(ext, 'cx') * group.sx,
    h: num(ext, 'cy') * group.sy
  };
}
function inherited(sh, layout, master) {
  const ph = first(sh, 'ph');
  if (!ph) return [sh];
  const key = num(ph, 'idx');
  const parent = layout && all(layout, 'sp').find(n => first(n, 'ph') && num(first(n, 'ph'), 'idx') === key);
  const kind = get(ph, 'type') || get(first(parent,'ph'), 'type', 'obj');
  const masterKind = ['title', 'ctrTitle'].includes(kind) ? 'title' :
    ['dt', 'ftr', 'sldNum'].includes(kind) ? kind : 'body';
  const ancestor = master && all(master, 'sp').find(n => get(first(n, 'ph'), 'type') === masterKind);
  return [sh, parent, ancestor].filter(Boolean);
}

function decorateText(layer, model, editable) {
  const { chain, master, palette, body, sy, theme, textDefaults } = model;
  const kind = chain.map(s => get(first(s, 'ph'), 'type')).find(Boolean);
  const title = ['title', 'ctrTitle'].includes(kind);
  const bodyPlaceholder = first(chain[0],'ph') && !['dt','ftr','sldNum'].includes(kind);
  const style = first(master, title ? 'titleStyle' : bodyPlaceholder ? 'bodyStyle' : 'otherStyle');
  const shapeColor = color(first(chain[0], 'fontRef'), palette);
  const fallbackColor = shapeColor || palette.get('tx1');
  const fontScale = num(first(body, 'normAutofit'), 'fontScale', 100000) / 100000 * sy;
  model.paragraphs = children(body, 'p');
  model.runs = [];
  model.originals = [];
  const counters = [];
  layer.replaceChildren();
  for (const [index, paragraph] of model.paragraphs.entries()) {
    const p = element(layer, '');
    p.dataset.para = index;
    const props = child(paragraph, 'pPr');
    const depth = Math.max(0,Math.min(8,Math.floor(num(props, 'lvl'))));
    const level = 'lvl' + (depth + 1) + 'pPr';
    const sources = [...chain.map(s => first(s, 'lstStyle')), !shapeColor && style, !shapeColor && textDefaults].filter(Boolean);
    const hierarchy = [props, ...sources.flatMap(n => [child(n,level),child(n,'defPPr')])].filter(Boolean);
    const setting = key => hierarchy.map(n => get(n,key)).find(Boolean);
    const defaults = hierarchy.map(n => child(n, 'defRPr')).filter(Boolean);
    const alignment = setting('algn') || (first(chain[0], 'fillRef') ? 'ctr':'l');
    p.style.textAlign = ({ ctr: 'center', r: 'right', just: 'justify', dist: 'justify' })[alignment] || 'left';
    if (['1','true'].includes(setting('rtl'))) p.dir='rtl';
    const bullet = hierarchy.find(n => child(n,'buAutoNum') || child(n, 'buChar') || child(n, 'buNone'));
    if (child(bullet, 'buChar')) p.dataset.bullet = get(child(bullet, 'buChar'), 'char');
    const numbering = child(bullet,'buAutoNum');
    counters.length = depth+1;
    if (numbering) {
      const n = counters[depth] = (counters[depth] ?? num(numbering,'startAt',1)-1)+1;
      const mode = get(numbering,'type');
      const label = mode.startsWith('alpha') && n <= 26 ? String.fromCharCode((mode.startsWith('alphaLc') ? 96 : 64)+n) : n;
      p.dataset.bullet = mode.endsWith('ParenBoth') ? '('+label+')' : label + (mode.endsWith('ParenR') ? ')' : mode.endsWith('Plain') ? '' : '.');
    } else counters[depth] = undefined;
    p.style.paddingLeft = px((Number(setting('marL')) || 0) / EMU);
    p.style.paddingRight = px((Number(setting('marR')) || 0) / EMU);
    p.style.textIndent = px((Number(setting('indent')) || 0) / EMU);
    for (const [key,property] of [['lnSpc','lineHeight'],['spcBef','marginTop'],['spcAft','marginBottom']]) {
      if (index === 0 && key === 'spcBef') continue;
      const spacing = hierarchy.map(n=>child(n,key)).find(Boolean);
      const pts = child(spacing,'spcPts'), pct = child(spacing,'spcPct');
      if (pts) p.style[property] = px(num(pts,'val') * fontScale / 100);
      if (pct) p.style[property] = num(pct,'val') / 100000 + 'em';
    }
    function font(target, prop) {
      const list = [prop, ...defaults].filter(Boolean);
      const value = (key, fallback) => list.map(n => get(n, key)).find(Boolean) || fallback;
      const size = Number(value('sz', title ? 3600 : 1800)) / 100;
      target.style.fontSize = px(size * fontScale);
      target.style.fontWeight = ['1','true'].includes(value('b')) ? 'bold' : 'normal';
      target.style.fontStyle = ['1','true'].includes(value('i')) ? 'italic' : 'normal';
      target.style.color = list.map(n => color(child(n, 'solidFill'), palette)).find(Boolean) || fallbackColor || '#111';
      let face = list.map(n => get(child(n, 'latin'), 'typeface')).find(Boolean);
      if (face?.startsWith('+')) face = get(child(first(theme, face.startsWith('+mj') ? 'majorFont' : 'minorFont'), 'latin'), 'typeface');
      if (face && !face.startsWith('+')) target.style.fontFamily = JSON.stringify(face) + ', Arial, sans-serif';
      if (target !== p) {
        const lines = [];
        if (value('u', 'none') !== 'none') lines.push('underline');
        if (value('strike','noStrike') !== 'noStrike') lines.push('line-through');
        target.style.textDecoration = lines.join(' ');
      }
      return size;
    }
    const end = child(paragraph, 'endParaRPr');
    const firstRun = child(paragraph, 'r');
    const size = font(p, firstRun ? child(firstRun, 'rPr') : end);
    if (!index) model.size = size;
    for (const run of children(paragraph)) {
      if (run.localName === 'br') {
        element(p, '', 'br').dataset.run = model.runs.push(run)-1;
        continue;
      }
      if (!['r', 'fld'].includes(run.localName)) continue;
      const span = element(p, '', 'span');
      span.dataset.run = model.runs.push(run) - 1;
      font(span, child(run, 'rPr'));
      span.textContent = child(run, 't')?.textContent || '';
    }
    if (!p.childNodes.length) element(p, '', 'br');
    if (editable) model.originals.push(p.cloneNode(true));
  }
  if (editable) {
    layer.contentEditable = 'true';
    layer.spellcheck = false;
    layer.setAttribute('role', 'textbox');
    layer.setAttribute('aria-label', get(first(chain[0], 'cNvPr'), 'name', 'Slide text'));
  }
}

// Match browser-edited spans to original runs. Never write the HTML back into a package.
function commitText(model) {
  if (!model.pending) return;
  const { body, layer, paragraphs, runs, originals } = model;
  const lines = [];
  const seen = new Set();
  let current;
  function line(el) {
    const index = el?.dataset.para;
    const template = paragraphs[index] || paragraphs[Math.min(lines.length, paragraphs.length - 1)];
    const unique = !!paragraphs[index] && !seen.has(index);
    if (unique) seen.add(index);
    current = { template, unique, entries: [] };
    lines.push(current);
    if (unique && originals[index]?.isEqualNode(el)) current.unchanged = true;
  }
  function walk(node, original) {
    if (node.nodeType === 3) {
      if (!current) line();
      const text = node.data.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '');
      if (text) {
        const previous = current.entries.at(-1);
        if (previous?.text && previous.original === original) previous.text += text;
        else current.entries.push({ text, original });
      }
      return;
    }
    if (node.nodeType !== 1) return;
    const block = ['DIV','P'].includes(node.tagName);
    if (block) {
      line(node);
      if (current.unchanged) { current = null; return; }
    }
    if (node.tagName === 'BR') {
      if (!current) line();
      const br = runs[node.dataset.run];
      if (br || node.nextSibling) current.entries.push({ br });
      return;
    }
    for (const sub of node.childNodes) walk(sub, runs[node.dataset.run] || original);
    if (block) current = null;
  }
  for (const node of layer.childNodes) walk(node);
  if (!lines.length) line();
  for (const p of children(body, 'p')) p.remove();
  for (const {template, entries, unique, unchanged} of lines) {
    if (unchanged) { body.append(template.cloneNode(true)); continue; }
    const p = unique ? template.cloneNode(false) : add(body, 'a:p');
    if (unique) body.append(p);
    const props = child(template, 'pPr'), end = child(template, 'endParaRPr');
    if (props) p.append(props.cloneNode(true));
    for (const item of entries) {
      if ('br' in item) {
        if (item.br) p.append(item.br.cloneNode(true));
        else add(p, 'a:br');
        continue;
      }
      if (item.original?.localName === 'r' && child(item.original,'t')) {
        const run = item.original.cloneNode(true);
        child(run,'t').textContent = item.text;
        p.append(run);
        continue;
      }
      if (item.original?.localName === 'fld' && item.text === child(item.original, 't')?.textContent) {
        p.append(item.original.cloneNode(true));
        continue;
      }
      const run = add(p, 'a:r');
      const fmt = child(item.original || child(template, 'r'), 'rPr') || end;
      if (fmt && fmt === end) {
        const props = add(run, 'a:rPr');
        for (const a of end.attributes) props.setAttributeNS(a.namespaceURI,a.name,a.value);
        for (const node of end.children) props.append(node.cloneNode(true));
      } else if (fmt) run.append(fmt.cloneNode(true));
      add(run, 'a:t').textContent = item.text;
    }
    if (end) p.append(end.cloneNode(true));
    else if (!entries.length && child(child(template, 'r'), 'rPr')) {
      const ending = add(p, 'a:endParaRPr');
      const source = child(child(template, 'r'), 'rPr');
      for (const key of ['sz', 'b', 'i']) if (get(source, key)) ending.setAttribute(key, get(source, key));
    }
  }
  model.pending = false;
}

export async function openSlides({files, host, tools, dirty, status, button, icon}) {
  const docs = new Map(), tables = new Map(), images = new Map(), changed = new Set();
  function read(path) {
    if (!path || (!files[path] && !docs.has(path))) return null;
    if (!docs.has(path)) docs.set(path, xml(files, path));
    return docs.get(path);
  }
  function targets(path) {
    if (!tables.has(path)) tables.set(path, rels(files, path));
    return tables.get(path);
  }
  function related(path, folder) {
    return path && [...targets(path).values()].find(x => x.startsWith('ppt/' + folder + '/'));
  }
  const presentation = read(base);
  if (!presentation) throw Error('The presentation is missing.');
  const { ppt, art, rel } = schema(presentation);
  const size = child(presentation.documentElement, 'sldSz');
  const width = num(size, 'cx', 12192000) / EMU, height = num(size, 'cy', 6858000) / EMU;
  if (!(width > 0 && height > 0)) throw Error('Invalid slide dimensions.');
  const slideIds = child(presentation.documentElement, 'sldIdLst');
  const textDefaults = child(presentation.documentElement, 'defaultTextStyle');
  const pages = children(slideIds, 'sldId').map(n => targets(base).get(n.getAttributeNS(rel, 'id') || get(n, 'r:id')));
  if (pages.some(p => !p || !files[p])) throw Error('A linked slide file is missing.');
  const rail = element(host, 'pd-slip', 'nav');
  rail.setAttribute('aria-label', 'Slides');
  const stage = element(host, 'pd-stage');
  stage.tabIndex = 0;
  const thumbs = [];
  let index = -1, selected, zoom = 1, canvas, models = [], repaint;
  function image(path, blip) {
    if (!blip) return '';
    const media = targets(path).get(attr(blip, 'embed'));
    if (!media) return '';
    if (!images.has(media)) images.set(media, imageURL(files, media));
    return images.get(media);
  }
  function render(slot, i, editable) {
    const path = pages[i], slide = read(path);
    const layoutPath = related(path, 'slideLayouts'), layout = read(layoutPath);
    const masterPath = related(layoutPath, 'slideMasters'), master = read(masterPath);
    const theme = read(related(masterPath, 'theme') || related(base,'theme'));
    const palette = paletteOf(theme, master, layout, slide);
    slot.replaceChildren();
    const paper = element(slot, 'pd-slide');
    Object.assign(paper.style, { width:px(width), height:px(height) });
    const group = { x:0, y:0, sx:1/EMU, sy:1/EMU };
    function renderText(frame, chain, body, group, foreground) {
      const layer = element(frame, 'pd-layer');
      const model = { chain, body, layer, frame, master, palette, theme, textDefaults, sy:group.sy*EMU };
      decorateText(layer, model, editable && foreground);
      if (!editable || !foreground) return;
      models.push(model);
      frame.classList.add('pd-edit');
      frame.onmousedown = e => { if (e.target === frame) { e.preventDefault(); layer.focus(); } };
      layer.onfocus = () => select(model);
      layer.onpaste = e => {
        e.preventDefault();
        document.execCommand('insertText', false, e.clipboardData.getData('text/plain'));
      };
      layer.ondrop = e => e.preventDefault();
      layer.onbeforeinput = e => { if (e.inputType?.startsWith('format')) e.preventDefault(); };
      layer.oninput = () => { model.pending = true; touch(); };
    }
    function drawTable(table, bounds, group, foreground, container) {
      const widths = children(child(table, 'tblGrid'), 'gridCol').map(c => num(c, 'w')*group.sx);
      const rows = children(table, 'tr');
      const heights = rows.map(r => num(r, 'h')*group.sy);
      const span = (sizes, i, count) => sizes.slice(i, i+count).reduce((a,b) => a+b, 0);
      let y = bounds.y;
      for (const [rowIdx, row] of rows.entries()) {
        let x = bounds.x;
        for (const [colIdx, cell] of children(row, 'tc').entries()) {
          const props = child(cell, 'tcPr');
          const body = child(cell, 'txBody');
          if (body && !flag(cell,'hMerge') && !flag(cell,'vMerge')) {
            const frame = element(container, 'pd-figure');
            Object.assign(frame.style, {
              left:px(x), top:px(y),
              width:px(span(widths, colIdx, num(cell,'gridSpan',1))),
              height:px(span(heights, rowIdx, num(cell,'rowSpan',1))),
              backgroundColor:color(child(props, 'solidFill'), palette) || 'transparent',
              boxShadow:'0 0 0 .5px #989898', padding:'3px 6px',
              justifyContent:({ctr:'center', b:'flex-end'})[get(props, 'anchor')] || 'flex-start'
            });
            renderText(frame, [cell], body, group, foreground);
          }
          x += widths[colIdx] || 0;
        }
        y += heights[rowIdx] || 0;
      }
    }
    function draw(tree, group, source, foreground, container = paper) {
      for (const sh of children(tree)) {
        if (flag(first(sh,'cNvPr'),'hidden')) continue;
        if (sh.localName === 'graphicFrame') {
          const table = first(sh, 'tbl');
          if (table) drawTable(table, rect(child(sh,'xfrm'), group), group, foreground, container);
          else paper.dataset.partial = 'true';
          continue;
        }
        if (!['pic', 'sp', 'grpSp', 'cxnSp'].includes(sh.localName)) continue;
        if (!foreground && first(sh, 'ph') && sh.localName !== 'grpSp') continue;
        const chain = foreground ? inherited(sh, layout, master) : [sh];
        const xf = chain.map(s => child(child(s, 'spPr') || child(s, 'grpSpPr'), 'xfrm')).find(n=>child(n,'ext'));
        if (!xf) {
          if (first(sh, 't')) paper.dataset.partial = 'true';
          continue;
        }
        const {x, y, w, h} = rect(xf, group);
        const rotate = 'rotate(' + num(xf, 'rot')/60000 + 'deg)';
        const flip = ' scale(' + (flag(xf,'flipH')?-1:1) + ',' + (flag(xf,'flipV')?-1:1) + ')';
        if (sh.localName === 'grpSp') {
          const off = child(xf, 'chOff'), ext = child(xf, 'chExt');
          const sx = num(ext,'cx') ? w/num(ext,'cx') : group.sx, sy = num(ext,'cy') ? h/num(ext,'cy') : group.sy;
          const wrapper = element(container,'pd-group');
          wrapper.style.transformOrigin = px(x+w/2) + ' ' + px(y+h/2);
          wrapper.style.transform = rotate+flip;
          draw(sh, { x:x-num(off, 'x')*sx, y:y-num(off, 'y')*sy, sx, sy }, source, foreground, wrapper);
          continue;
        }
        const frame = element(container, 'pd-figure');
        const props = child(sh, 'spPr'), geometry = get(child(props, 'prstGeom'), 'prst');
        const ref = first(sh, 'fillRef');
        const fill = child(props, 'solidFill') || (!child(props, 'noFill') && num(ref,'idx') && ref);
        Object.assign(frame.style, {
          left:px(x), top:px(y), width:px(w), height:px(h), transform:rotate,
          borderRadius: geometry === 'ellipse' ? '50%' : geometry === 'roundRect' ? px(Math.min(w, h)/8) : '0',
          backgroundColor: color(fill || null, palette) || 'transparent'
        });
        const ln = child(props, 'ln'), stroke = color(child(ln, 'solidFill'), palette);
        if (stroke) frame.style.border = px(num(ln, 'w', EMU)/EMU) + ' solid ' + stroke;
        const src = image(source, first(sh, 'blip'));
        if (src) {
          const img = element(frame, '', 'img');
          img.style.transform = flip;
          img.src = src;
          img.alt = '';
          frame.style.overflow = 'hidden';
          const crop = first(sh, 'srcRect');
          if (crop) {
            const sx = 100000 - num(crop,'l') - num(crop,'r');
            const sy = 100000 - num(crop,'t') - num(crop,'b');
            if (sx > 0 && sy > 0) Object.assign(img.style, {
              position:'absolute', width:px(w*100000/sx), height:px(h*100000/sy),
              left:px(-w*num(crop,'l')/sx), top:px(-h*num(crop,'t')/sy)
            });
          }
          continue;
        } else if (sh.localName === 'pic') {
          paper.dataset.partial = 'true';
        }
        const body = child(sh, 'txBody');
        if (!body || (!first(body, 't') && !first(sh, 'ph') && !get(first(sh, 'cNvSpPr'), 'txBox'))) continue;
        const attrs = chain.map(n => first(n, 'bodyPr')).filter(Boolean);
        const setting = (key, fallback) => attrs.map(n => get(n, key)).find(Boolean) ?? fallback;
        frame.style.justifyContent = ({ ctr:'center', b:'flex-end' })[setting('anchor')] || 'flex-start';
        frame.style.padding = ['t','r','b','l'].map((s,j) => px(setting(s+'Ins', j%2?91440:45720)/EMU)).join(' ');
        renderText(frame, chain, body, group, foreground);
        if (!editable || !foreground) continue;
        if (group.sx === 1/EMU && group.sy === 1/EMU && sh.parentElement.localName === 'spTree') {
          const grip = element(frame, 'pd-move');
          if (y < 27) grip.style.top = '0';
          grip.innerHTML = icon('move');
          grip.title = 'Drag to move the text box';
          grip.onpointerdown = event => {
            event.preventDefault();
            grip.setPointerCapture(event.pointerId);
            const dx = event.clientX, dy = event.clientY;
            const left = parseFloat(frame.style.left), top = parseFloat(frame.style.top);
            grip.onpointermove = e => {
              const x = Math.max(0, Math.min(width - w, left + (e.clientX-dx)/zoom));
              const y = Math.max(0, Math.min(height - h, top + (e.clientY-dy)/zoom));
              if (!child(props, 'xfrm')) props.prepend(xf.cloneNode(true));
              const off = ensure(child(props, 'xfrm'), 'off');
              off.setAttribute('x', Math.round(x*EMU));
              off.setAttribute('y', Math.round(y*EMU));
              frame.style.left = px(x);
              frame.style.top = px(y);
              grip.style.top = y < 27 ? '0' : '';
              touch();
            };
            grip.onlostpointercapture = () => { grip.onpointermove = null; };
          };
        }
      }
    }
    const layers = [[master, masterPath], [layout, layoutPath], [slide, path]];
    for (const [doc, src] of layers) {
      if (!doc) continue;
      const bg = first(doc, 'bg');
      if (!bg) continue;
      const bgImage = image(src, first(bg, 'blip'));
      paper.style.backgroundColor = color(first(bg, 'solidFill') || child(bg, 'bgRef'), palette) || '#fff';
      paper.style.backgroundImage = bgImage ? 'url("' + bgImage + '")' : 'none';
      paper.style.backgroundSize = '100% 100%';
    }
    for (const [doc, src] of layers) {
      if (!doc || (doc === master && [slide,layout].some(d=>['0','false'].includes(get(d?.documentElement,'showMasterSp'))))) continue;
      const tree = first(doc, 'spTree');
      if (tree) draw(tree, group, src, doc === slide);
    }
    return paper;
  }

  function layout() {
    if (!canvas) return;
    const { clientWidth:w, clientHeight:h } = stage;
    zoom = Math.max(.01, Math.min((w-64)/width, (h-64)/height));
    canvas.style.transform = 'scale(' + zoom + ')';
    canvas.style.left = px((w-width*zoom)/2);
    canvas.style.top = px((h-height*zoom)/2);
  }
  function commit() {
    for (const model of models) commitText(model);
  }
  function thumbnail(i) {
    const slot = thumbs[i].lastElementChild;
    const preview = render(slot, i, false);
    preview.style.transform = 'scale(' + (slot.clientWidth||108)/width + ')';
  }
  function touch() {
    changed.add(pages[index]);
    dirty();
    clearTimeout(repaint);
    repaint = setTimeout(() => { commit(); thumbnail(index); }, 220);
  }
  function show(i) {
    if (!pages[i]) return;
    clearTimeout(repaint);
    commit();
    if (index >= 0) {
      if (changed.has(pages[index]) || repaint) thumbnail(index);
      repaint = null;
      thumbs[index].removeAttribute('aria-current');
    }
    select(null);
    index = i;
    models = [];
    canvas = render(stage, index, true);
    layout();
    thumbs[index].setAttribute('aria-current', 'page');
    thumbs[index].scrollIntoView({block:'nearest'});
    const note = canvas.dataset.partial ? '  ·  Some objects are hidden in this preview and will be preserved.' : '';
    status('Slide ' + (index+1) + ' of ' + pages.length + note);
  }
  function insertText(event) {
    if (!pages[index]) return;
    const doc = read(pages[index]), tree = first(doc, 'spTree');
    const id = all(tree, 'cNvPr').reduce((m,n) => Math.max(m, num(n, 'id')), 1) + 1;
    const sp = add(tree, 'p:sp');
    if (child(tree, 'extLst')) tree.insertBefore(sp, child(tree, 'extLst'));
    const nv = add(sp, 'p:nvSpPr');
    add(nv, 'p:cNvPr', {id, name:'Text Box ' + id});
    add(nv, 'p:cNvSpPr', {txBox:1});
    add(nv, 'p:nvPr');
    const props = add(sp, 'p:spPr'), xf = add(props, 'a:xfrm');
    const w = width * .42, h = Math.min(height, 54);
    const bounds = canvas.getBoundingClientRect();
    const point = event?.type === 'dblclick';
    const count = models.filter(m => get(first(m.chain[0], 'cNvPr'), 'name').startsWith('Text Box ')).length;
    const left = point ? (event.clientX - bounds.left)/zoom : (width-w)/2;
    const top = point ? (event.clientY - bounds.top)/zoom : (height-h)/2 + h*(count%4);
    add(xf, 'a:off', {
      x:Math.round(Math.max(0, Math.min(width-w, left))*EMU),
      y:Math.round(Math.max(0, Math.min(height-h, top))*EMU)
    });
    add(xf, 'a:ext', {cx:Math.round(w*EMU), cy:Math.round(h*EMU)});
    add(add(props, 'a:prstGeom', {prst:'rect'}), 'a:avLst');
    add(props, 'a:noFill');
    const body = add(sp, 'p:txBody');
    add(add(body, 'a:bodyPr', {anchor:'ctr'}), 'a:spAutoFit');
    add(body, 'a:lstStyle');
    const p = add(body, 'a:p');
    add(p, 'a:pPr', {algn:'l'});
    const run = add(p, 'a:r');
    add(run, 'a:rPr', {sz:2400});
    add(run, 'a:t').textContent = 'Type here';
    touch();
    show(index);
    const layer = models.at(-1).layer;
    layer.focus();
    getSelection().selectAllChildren(layer);
  }

  function newPage() {
    const xmlNS = 'http://www.w3.org/2000/xmlns/';
    const relationships = read(links).documentElement;
    const contents = read(types).documentElement;
    const layouts = Object.keys(files).filter(path => /^ppt\/slideLayouts\/slideLayout\d+\.xml$/i.test(path));
    const layout = layouts.find(key => get(read(key).documentElement, 'type') === 'blank') ||
      related(pages[index], 'slideLayouts') || layouts[0];
    let n = pages.length + 1;
    while (files['ppt/slides/slide'+n+'.xml'] || docs.has('ppt/slides/slide'+n+'.xml')) n++;
    const path = 'ppt/slides/slide'+n+'.xml';
    const doc = document.implementation.createDocument(ppt, 'p:sld');
    doc.documentElement.setAttributeNS(xmlNS, 'xmlns:a', art);
    doc.documentElement.setAttributeNS(xmlNS, 'xmlns:r', rel);
    const tree = add(add(doc.documentElement, 'p:cSld'), 'p:spTree');
    const nv = add(tree, 'p:nvGrpSpPr');
    add(nv, 'p:cNvPr', {id:1, name:''});
    add(nv, 'p:cNvGrpSpPr');
    add(nv, 'p:nvPr');
    add(tree, 'p:grpSpPr');
    add(add(doc.documentElement, 'p:clrMapOvr'), 'a:masterClrMapping');
    docs.set(path, doc);
    if (layout) {
      const ns = relationships.namespaceURI;
      const relationshipsDoc = document.implementation.createDocument(ns, 'Relationships');
      add(relationshipsDoc.documentElement, 'Relationship', {
        Id:'rId1', Type:rel+'/slideLayout', Target:'../'+layout.slice(4)
      }, ns);
      writeXML(files, 'ppt/slides/_rels/slide'+n+'.xml.rels', relationshipsDoc);
    }
    const list = child(presentation.documentElement, 'sldIdLst') || add(presentation.documentElement, 'p:sldIdLst');
    if (!slideIds && first(presentation, 'sldSz')) presentation.documentElement.insertBefore(list, first(presentation, 'sldSz'));
    const id = children(list, 'sldId').reduce((m,n) => Math.max(m, num(n, 'id')), 255) + 1;
    const taken = new Set(children(relationships).map(n => get(n,'Id')));
    let k = taken.size + 1;
    while (taken.has('rId'+k)) k++;
    const rid = 'rId'+k;
    add(list, 'p:sldId', {id}).setAttributeNS(rel, 'r:id', rid);
    add(relationships, 'Relationship', {Id:rid, Type:rel+'/slide', Target:path.slice(4)}, relationships.namespaceURI);
    add(contents, 'Override', {PartName:'/'+path, ContentType:'application/vnd.openxmlformats-officedocument.presentationml.slide+xml'}, contents.namespaceURI);
    for (const part of [base, links, types, path]) changed.add(part);
    pages.push(path);
    appendThumb(pages.length-1);
    show(pages.length-1);
    touch();
  }

  const actions = [];
  function control(name, title, action, label) {
    const tool = button(name, title, action);
    if (label) {
      tool.append(document.createTextNode(label));
      tool.classList.add('pd-insert');
    } else actions.push(tool);
    tool.onmousedown = e => e.preventDefault();
    tools.append(tool);
    return tool;
  }
  function adjust(property, value) {
    if (!selected) return;
    commitText(selected);
    for (const p of children(selected.body, 'p')) {
      const props = ensure(p, 'pPr');
      if (property === 'algn') props.setAttribute(property, value);
      else {
        const formats = children(p).filter(n => ['r','fld'].includes(n.localName)).map(n => ensure(n, 'rPr'));
        formats.push(child(p, 'endParaRPr') || add(p, 'a:endParaRPr'));
        for (const r of formats) r.setAttribute(property, value);
      }
    }
    decorateText(selected.layer, selected, true);
    selected.layer.focus();
    select(selected);
    touch();
  }
  control('plus', 'Add a blank slide', newPage, 'New Slide');
  const addText = control('type', 'Insert a text box', insertText, 'Text Box');
  element(tools, 'pd-divider');
  const bold = control('bold', 'Bold all text in the box', () => adjust('b', bold.classList.contains('active') ? 0 : 1));
  const italic = control('italic', 'Italicize all text in the box', () => adjust('i', italic.classList.contains('active') ? 0 : 1));
  element(tools, 'pd-divider');
  control('minus', 'Decrease font size for the entire box', () => adjust('sz', Math.max(100, Math.round(selected.size-2)*100)));
  const fontSize = element(tools, 'pd-font', 'span');
  control('plus', 'Increase font size for the entire box', () => adjust('sz', Math.min(40000, Math.round(selected.size+2)*100)));
  element(tools, 'pd-divider');
  const align = [
    control('align-left', 'Align all text left', () => adjust('algn', 'l')),
    control('align-center', 'Center all text', () => adjust('algn', 'ctr')),
    control('align-right', 'Align all text right', () => adjust('algn', 'r'))
  ];
  function select(model) {
    selected?.frame.classList.remove('pd-selected');
    selected = model;
    selected?.frame.classList.add('pd-selected');
    for (const item of actions) item.disabled = !model;
    addText.disabled = !pages.length;
    const p = model?.layer.firstElementChild;
    bold.classList.toggle('active', p?.style.fontWeight === 'bold');
    italic.classList.toggle('active', p?.style.fontStyle === 'italic');
    fontSize.textContent = model ? String(Math.round(model.size)) : '—';
    align.forEach((node,i) => node.classList.toggle('active', p?.style.textAlign === ['left','center','right'][i]));
  }
  const observer = new IntersectionObserver(entries => {
    for (const {target,isIntersecting} of entries) {
      if (!isIntersecting) continue;
      thumbnail(Number(target.dataset.index));
      observer.unobserve(target);
    }
  }, {root:rail});
  function appendThumb(i) {
    const btn = element(rail, '', 'button');
    btn.dataset.index = i;
    btn.setAttribute('aria-label', 'Slide ' + (i+1));
    element(btn, '', 'span').textContent = i+1;
    element(btn, 'pd-mini').style.height = px(108 * height/width);
    btn.onclick = () => { if (i !== index) show(i); };
    thumbs.push(btn);
    observer.observe(btn);
  }
  const resize = new ResizeObserver(layout);
  resize.observe(stage);
  pages.forEach((_, i) => appendThumb(i));
  if (pages.length) show(0);
  else { select(null); status('Blank presentation'); }
  stage.ondblclick = e => { if (e.target === canvas) insertText(e); };
  stage.onmousedown = e => { if (e.target === stage || e.target === canvas) select(null); };
  rail.onkeydown = stage.onkeydown = e => {
    if (e.target.isContentEditable) {
      if (e.key === 'Escape') { stage.focus(); select(null); }
      return;
    }
    const delta = {ArrowDown:1,ArrowUp:-1,ArrowLeft:-1,ArrowRight:1,PageUp:-1,PageDown:1}[e.key];
    if (delta && pages[index+delta]) {
      e.preventDefault();
      show(index+delta);
      if (rail.contains(e.target)) thumbs[index].focus();
    }
  };
  return {
    flush() {
      commit();
      for (const path of changed) writeXML(files, path, docs.get(path));
      changed.clear();
    },
    destroy() {
      clearTimeout(repaint);
      observer.disconnect();
      resize.disconnect();
    }
  };
}
