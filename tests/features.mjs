import {readFileSync,writeFileSync,mkdirSync} from 'node:fs'
import {strToU8,strFromU8,unzipSync,zipSync} from 'fflate'
import {strict as assert} from 'node:assert'
import {previewLimit} from '../src/compatibility.js'

const sample=ext=>unzipSync(readFileSync('templates/blank.'+ext))
for (const ext of ['docx','xlsx','pptx']) assert.equal(previewLimit(sample(ext)),'')
const doc=sample('docx')
const part='word/document.xml'
doc[part]=strToU8(strFromU8(doc[part]).replace('<w:p/>',
  '<w:p><w:r><w:t>Notes</w:t></w:r></w:p><w:p><w:fldSimple w:instr="PAGE"><w:r><w:t>1</w:t></w:r></w:fldSimple></w:p>'))
assert.match(previewLimit(doc),/fields/)
mkdirSync('build',{recursive:true})
writeFileSync('build/field.docx',zipSync(doc))
for (const [path,content,expected] of [
  ['xl/worksheets/sheet1.xml','<f>SUM(A1:B3)</f>',/^$/],
  ['xl/worksheets/sheet1.xml','<f>SUM(Sheet2!B6)</f>',/formulas/],
  ['xl/worksheets/sheet1.xml','<f>VLOOKUP(A2,A3:B6,2,0)</f>',/formulas/],
  ['ppt/slides/slide1.xml','<p:timing/>',/animations/],
  ['word/header1.xml','<w:hdr/>',/headers/],
  ['ppt/charts/chart1.xml','<c:chart/>',/charts/]
]) assert.match(previewLimit({[path]:strToU8(content)}),expected)
console.log('Compatibility warnings OK')

function sampleWithFeature(ext, path, before, after) {
  const files=sample(ext)
  files[path]=strToU8(strFromU8(files[path]).replace(before,after))
  assert.ok(previewLimit(files))
  writeFileSync('build/field.'+ext,zipSync(files))
}
sampleWithFeature('xlsx','xl/worksheets/sheet1.xml','<sheetData/>',
  '<sheetData/><dataValidations count="1"><dataValidation type="whole" operator="greaterThan" sqref="B1"><formula1>0</formula1></dataValidation></dataValidations>')
sampleWithFeature('pptx','ppt/slides/slide1.xml','</p:sld>','<p:transition><p:fade/></p:transition></p:sld>')
