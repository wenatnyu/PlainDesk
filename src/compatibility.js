// These checks identify common features that the editors cannot fully render.
// A file without a warning can still contain formatting we do not understand.
const parts = [
  [/^(word|xl|ppt)\/(embeddings|activeX|diagrams|charts)\//i, 'embedded objects or charts'],
  [/^word\/(header\d*|footer\d*|comments\d*|footnotes|endnotes)\.xml$/i, 'headers, notes or comments'],
  [/^xl\/(pivotTables|pivotCache|externalLinks|slicers|drawings)\//i, 'drawings, pivot tables or external links'],
  [/^ppt\/media\/.+\.(mov|mp4|m4a|mp3|wav|avi|wmv|wma|mpeg|m4v)$/i, 'audio or video']
]
const xmlFeatures = [
  [/^word\/document\.xml$/, /<(?:\w+:)?(?:ins|del|moveFrom|moveTo|sdt|fldChar|fldSimple|anchor|altChunk)\b/, 'revisions, fields or floating objects'],
  [/^ppt\/slides\/slide\d+\.xml$/, /<(?:\w+:)?(?:timing|transition|oleObj|videoFile|audioFile)\b/, 'animations, transitions or media'],
  [/^xl\/worksheets\/sheet\d+\.xml$/, /<(?:\w+:)?(?:conditionalFormatting|dataValidations|extLst)\b/, 'advanced formatting or validation']
]
export function previewLimit(files) {
  const paths=Object.keys(files)
  for (const [test,reason] of parts) if (paths.some(path=>test.test(path))) return reason
  for (const [pattern,feature,reason] of xmlFeatures) {
    for (const path of paths) {
      if (!pattern.test(path)) continue
      const data=files[path]
      if (data.length > 12*1024*1024) return 'large document sections'
      const encoding=data[0]===255?'utf-16le':data[0]===254?'utf-16be':'utf-8'
      const text=new TextDecoder(encoding).decode(data)
      if (feature.test(text)) return reason
      if (path.startsWith('xl/')) {
        for (const match of text.matchAll(/<(?:\w+:)?f(?:\s[^>]*)?>([^<]*)</g)) {
          if (/[!\[]/.test(match[1]) || /\b(?!(?:SUM|MIN|MAX|AVERAGE|COUNT|ROUND)\s*\()[A-Z_][A-Z0-9_.]*\s*\(/i.test(match[1])) {
            return 'complex or cross-sheet formulas'
          }
        }
      }
    }
  }
  return ''
}
