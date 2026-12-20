// Exercise actual cell input, recalculation and XLSX round trips, even when
// the WebKit test window is hidden and the grid is not being painted.
const qs = selector => document.querySelector(selector)
const dispatch = async action => {
  if (!await window.desk(action)) throw Error(action+' failed. '+qs('#notice').textContent)
}
const enter = el => el.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}))
function go(ref) {
  const address=qs('.ps-addr')
  address.value=ref
  enter(address)
}
function write(ref, value) {
  go(ref)
  const formula=qs('.ps-fx')
  formula.value=value
  formula.dispatchEvent(new InputEvent('input',{bubbles:true,inputType:'insertText'}))
  enter(formula)
}
function expect(ref, value) {
  go(ref)
  const copy=new Event('copy',{bubbles:true,cancelable:true})
  let text
  Object.defineProperty(copy,'clipboardData',{value:{setData(type,contents){text=contents}}})
  qs('.ps-edit').dispatchEvent(copy)
  if (text!==String(value)) throw Error(ref+' '+qs('.ps-fx').value+' gave '+text+', expected '+value)
}

await dispatch('xlsx')
write('B1','10')
write('C1','Label')
write('D1','TRUE')
write('E1',"'25")
write('F1','#N/A')
write('G1','0')
write('H1','-3')
const checks=[
  ['AVERAGE(A1,B1)',10],
  ['AVERAGE(A1:B1)',10],
  ['COUNT(A1)',0],
  ['COUNT(A1:A1)',0],
  ['MIN(A1,B1)',10],
  ['MAX(A1,H1)',-3],
  ['SUM(A1,B1,C1,D1,E1)',10],
  ['COUNT(A1:H1)',3],
  ['COUNT(B1,F1,G1)',2],
  ['AVERAGE(A1:E1,G1)',5],
  ['AVERAGE($A$1,C1,D1,E1)','#DIV/0!'],
  ['AVERAGE(A1+0,B1)',5],
  ['MAX(F1:H1)','#N/A'],
  ['MIN(D1,E1)',0],
  ['ROUND(-1.005,2)',-1.01],
  ['SUM(TRUE, D1, "2", E1)',3],
  ['(B1+A1)*2',20],
  ['D1','TRUE'],
  ['C1','Label'],
  ['B1/A1','#DIV/0!'],
  ['COUNT(A21)',0],
  ['C1+1','#VALUE!'],
  ['COUNT(A23)',0],
  ['SUM(A23,B1)','#VALUE!']
]
for (const [i,[expression]] of checks.entries()) write('A'+(i+2),'='+expression)
function verify() {
  for (const [i,[,value]] of checks.entries()) expect('A'+(i+2),value)
}
verify()
await dispatch('save')
await dispatch('home')
await dispatch('open')
verify()
// A cached error must stop propagating when the input becomes valid again.
write('A1','2')
expect('A2',6)
expect('A4',1)
expect('A21',5)
expect('A22',1)
write('C1','4')
expect('A23',5)
expect('A24',1)
expect('A25',15)
await dispatch('save')
await dispatch('home')
await dispatch('open')
expect('A21',5)
expect('A22',1)
expect('A25',15)
write('C1','Label')
expect('A25','#VALUE!')
write('A1','')
verify()
await dispatch('save')
await dispatch('home')
return 'Spreadsheet formulas OK'
