// All parts are kept in memory. No document relationships are fetched over the network.
const parser = new DOMParser()
const serializer = new XMLSerializer()
const encoder = new TextEncoder()
export function xml(files, path) {
  const data = Object.hasOwn(files, path) && files[path]
  if (!data) throw Error('Missing document component — ' + path)
  const utf16 = data[0] === 255 && data[1] === 254 ? 'utf-16le' : data[0] === 254 && data[1] === 255 ? 'utf-16be' : 'utf-8'
  const text = new TextDecoder(utf16, {fatal:true}).decode(data)
  if (/<!DOCTYPE|<!ENTITY/i.test(text)) throw Error('This document contains an unsupported XML declaration.')
  const doc = parser.parseFromString(text, 'application/xml')
  if (doc.getElementsByTagName('parsererror').length) throw Error('Cannot parse ' + path)
  return doc
}
export function writeXML(files, path, doc) {
  const value = serializer.serializeToString(doc).replace(/^<\?xml[^>]*\?>/, '')
  files[path] = encoder.encode('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' + value)
}
export const all = (node, name) => node ? Array.from(node.getElementsByTagNameNS('*', name)) : []
export const first = (node, name) => node?.getElementsByTagNameNS('*', name)[0] || null
export const children = (node, name) => Array.from(node?.children || []).filter(n => !name || n.localName === name)
export function attr(node, name) {
  if (!node?.attributes) return null
  return node.getAttribute(name) ?? Array.from(node.attributes).find(a => a.localName === name)?.value ?? null
}
export function resolvePath(base, target) {
  const parts = target.startsWith('/') ? [] : base.split('/').slice(0, -1)
  for (const part of target.split('/')) {
    if (part === '..') parts.pop()
    else if (part && part !== '.') parts.push(part)
  }
  return parts.join('/')
}
export function rels(files, base) {
  const path = base.replace(/([^/]+)$/, '_rels/$1.rels')
  const map = new Map()
  if (files[path]) {
    for (const r of all(xml(files, path), 'Relationship')) {
      const t = attr(r, 'Target')
      if (!t || attr(r, 'TargetMode') === 'External' || /^\w+:|^\/\//.test(t)) continue
      let part = resolvePath(base, t)
      if (!files[part]) { try { part = decodeURI(part) } catch {} }
      map.set(attr(r, 'Id'), part)
    }
  }
  return map
}
export function base64(bytes) {
  const parts = []
  for (let i=0; i<bytes.length; i+=24576) parts.push(btoa(String.fromCharCode(...bytes.subarray(i, i+24576))))
  return parts.join('')
}
export function imageURL(files, path) {
  if (!path || !Object.hasOwn(files, path)) return ''
  const ext = /\.(png|jpe?g|gif|webp|bmp|tiff?)$/i.exec(path)?.[1].toLowerCase()
  return ext ? 'data:image/' + (ext === 'jpg' ? 'jpeg' : ext) + ';base64,' + base64(files[path]) : ''
}
