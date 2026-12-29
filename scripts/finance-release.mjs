import {readFileSync,writeFileSync,existsSync} from 'node:fs'
import {createHash} from 'node:crypto'
import {execFileSync} from 'node:child_process'
import {fileURLToPath} from 'node:url'
const root=fileURLToPath(new URL('..',import.meta.url))
process.chdir(root)
const list=`
app.js package.json package-lock.json
src/app.js src/constants/finance.js src/middleware/financePolicy.js
src/controllers/accountingController.js src/controllers/books053.js src/controllers/expensesController.js
src/controllers/ownerCenter.js src/controllers/ownerTrip.js src/controllers/settingsController.js src/controllers/tripsController.js
src/routes/accounting.js src/routes/capital.js src/routes/expenses.js src/routes/trips.js
src/services/accountingDays.js src/services/accountingService.js src/services/books053.js src/services/revenuePilot.js src/services/tripProgress.js
views/accounting-days.ejs views/accounting-entry.ejs views/accounting-history.ejs views/accounting.ejs views/books053.ejs
views/owner-center.ejs views/components/sidebar.ejs views/expenses/index.ejs views/expenses/new.ejs views/trips/detail.ejs
public/js/accounting.js public/css/accounting-records.css
database/053-check.sql database/053-schema.sql database/053-D4.sql database/053-D5.sql
database/054-source.sql database/055-trip-review.sql database/056-owner.sql database/057-period.sql
database/upgrade-finance.sql
scripts/preflight053.mjs scripts/finance-release.mjs docs/finance-release.md
`.trim().split(/\s+/)
const manifest='SNG-finance-manifest.json'
const digest=p=>createHash('sha256').update(readFileSync(p)).digest('hex')
const cmd=process.argv[2]||'verify'
if(cmd==='build'){
  const sql=['053-schema','054-source','056-owner','057-period'].map(p=>readFileSync('database/'+p+'.sql','utf8').trim()).join('\n\n')
  if(/\b(DROP|TRUNCATE|DELETE)\b/i.test(sql))throw Error('Unexpected destructive SQL')
  writeFileSync('database/upgrade-finance.sql',sql+'\n')
  const sums=Object.fromEntries(list.map(p=>[p,digest(p)]))
  writeFileSync(manifest,JSON.stringify({release:'053-058 integrated',sums},null,2))
  execFileSync('tar',['-a','-cf','SNG-Integrated-Plesk.zip',manifest,...list])
}else if(cmd==='verify'){
  const {sums}=JSON.parse(readFileSync(manifest,'utf8'))
  const bad=list.filter(p=>!existsSync(p)||digest(p)!==sums[p])
  if(bad.length)throw Error('Missing or changed files: '+bad.join(', '))
  console.log('PASS release files:',list.length)
  await import('./preflight053.mjs')
}else throw Error('Use build or verify')
