import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import {isBuiltin,createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import ejs from 'ejs';
const root=path.resolve(fileURLToPath(new URL('..',import.meta.url)));
process.chdir(root);
const paths=new Set(['app.js','package.json','package-lock.json','scripts/check-release.mjs']);
function collect(dir){
 for(const file of fs.readdirSync(dir,{withFileTypes:true})){
   const f=dir+'/'+file.name;
   if(file.name.startsWith('.')||f==='public/uploads'||f==='public/diagnosis.txt')continue;
   if(file.isDirectory())collect(f);
   else if(file.isFile()&&/\.(?:js|mjs|json|css|ejs|png|ico|webmanifest)$/.test(f))paths.add(f);
   else throw Error('Review unrecognised file '+f);
 }
}
for(const dir of ['src','views','public'])collect(dir);
const errors=[],refs=new Set(),deps=new Set(),mods=new Map();
const pkg=JSON.parse(fs.readFileSync('package.json'));
const lock=JSON.parse(fs.readFileSync('package-lock.json'));
const require=createRequire(import.meta.url);
const check=(file,target)=>{
 const name=path.posix.normalize(target);
 if(!paths.has(name))errors.push(file+' -> '+name);
 else refs.add(name);
};
for(const f of paths){
 if(!/\.(js|ejs|json|webmanifest|mjs)$/.test(f))continue;
 const code=fs.readFileSync(f,'utf8');
 if(/\.(json|webmanifest)$/.test(f)){JSON.parse(code);continue}
 if(f.endsWith('.ejs')){
  ejs.compile(code,{filename:f});
  for(const [,s] of code.matchAll(/\binclude\(\s*['"]([^'"]+)['"]\s*[,)]/g))
    check(f,path.posix.join(path.posix.dirname(f),s.endsWith('.ejs')?s:s+'.ejs'));
  for(const [,s] of code.matchAll(/(?:src|href)=["']\/(?!socket\.io|uploads)([\w./-]+\.(?:js|css|png|ico|webmanifest))(?=["'?])/g))check(f,'public/'+s);
  continue;
 }
 const mod=new vm.SourceTextModule(code,{identifier:f});
 if(f.startsWith('public/'))continue;
 mods.set(f,mod);
 const specs=mod.moduleRequests?.map(r=>r.specifier)??mod.dependencySpecifiers;
 for(const dep of [...specs,...Array.from(code.matchAll(/import\(['"]([^'"]+)['"]\)/g),m=>m[1])]){
  if(dep.startsWith('.')){
   if(!/\.(js|mjs|json)$/.test(dep))errors.push('missing extension: '+f+' '+dep);
   check(f,path.posix.join(path.posix.dirname(f),dep));
  }else if(!isBuiltin(dep)){
   const name=dep.split('/').slice(0,dep.startsWith('@')?2:1).join('/');
   if(!pkg.dependencies[name]||!lock.packages['node_modules/'+name])errors.push('undeclared '+name);
   const resolved=import.meta.resolve(dep);
   if(!fs.existsSync(fileURLToPath(resolved)))errors.push('uninstalled '+dep);
   deps.add(name);
  }
 }
 for(const [,v] of code.matchAll(/\bres\.render\(\s*['"]([\w/-]+)['"]/g))check(f,'views/'+v+'.ejs');
}
for(const lang of ['thai','latin'])require.resolve('@fontsource/sarabun/files/sarabun-'+lang+'-400-normal.woff');
if(!fs.existsSync('node_modules/socket.io/client-dist/socket.io.js'))errors.push('missing socket client');
if(new Set([...paths].map(x=>x.toLowerCase())).size!==paths.size)errors.push('case collision');
if(!errors.length){
 // Link without evaluating any application module, starting workers or opening MySQL.
 const external=new Map();
 const link=(specifier,owner)=>{
   if(specifier.startsWith('.'))return mods.get(path.posix.join(path.posix.dirname(owner.identifier),specifier));
   if(!external.has(specifier)){
     external.set(specifier,(async()=>{
       const exports=specifier==='dotenv/config'?[]:Object.keys(await import(specifier));
       return new vm.SyntheticModule(exports,()=>{},{identifier:specifier});
     })());
   }
   return external.get(specifier);
 };
 for(const m of mods.values())if(m.status==='unlinked')await m.link(link);
}
if(!process.argv.includes('--manifest')&&fs.existsSync('release.sha256')){
 for(const line of fs.readFileSync('release.sha256','utf8').trim().split(/\r?\n/)){
  const f=line.slice(66);
  if(!paths.has(f)||createHash('sha256').update(fs.readFileSync(f)).digest('hex')!==line.slice(0,64))errors.push('missing or changed: '+f);
 }
}
console.log({files:paths.size,modules:mods.size,templates:[...paths].filter(f=>f.endsWith('.ejs')).length,targets:refs.size,packages:deps.size});
if(errors.length){console.error([...new Set(errors)]);process.exitCode=1}
else if(process.argv.includes('--manifest'))fs.writeFileSync('release.sha256',[...paths].sort().map(f=>createHash('sha256').update(fs.readFileSync(f)).digest('hex')+'  '+f).join('\n')+'\n');
