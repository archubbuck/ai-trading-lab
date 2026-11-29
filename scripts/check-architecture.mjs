import {readdir,readFile} from 'node:fs/promises';
import {dirname,relative,resolve,sep} from 'node:path';
import {fileURLToPath} from 'node:url';
import {catalog} from '@accelerate/sdk';
import ts from 'typescript';

const root=fileURLToPath(new URL('../',import.meta.url));
const pure=new Set([
 'lib/analytics.mjs','lib/benchmark-controls.mjs','lib/catalog-evaluation.mjs','lib/engine.mjs','lib/paper-accounting.mjs',
 'lib/paper-risk.mjs','lib/point-in-time-inputs.mjs','lib/portfolio-engine.mjs','lib/portfolio-ranking.mjs','lib/research-universe.mjs','lib/strategy-specs.mjs','lib/walk-forward.mjs'
]);
const manifest=JSON.parse(await readFile(resolve(root,'package.json'),'utf8'));
const families=new Set(Object.keys(catalog.families));
const errors=[];

async function* sources(dir){
 for(const entry of await readdir(dir,{withFileTypes:true})){
  const path=resolve(dir,entry.name);
  if(entry.isDirectory())yield* sources(path);
  else if(/\.(?:mjs|cjs|js|jsx|ts|tsx)$/.test(path))yield path;
 }
}
const pathFor=absolute=>relative(root,absolute).split(sep).join('/');
function checkImport(file, node, source){
 const path=pathFor(file);
 if(!node||!ts.isStringLiteralLike(node)){
  if(pure.has(path))errors.push(path+': domain imports must use literal module paths');
  return;
 }
 const specifier=node.text;
 const line=source.getLineAndCharacterOfPosition(node.getStart()).line+1;
 const location=path+':'+line;
 if(specifier.startsWith('@accelerate/')){
  const family=specifier.split('/').slice(0,2).join('/');
  if(!families.has(family)||Object.hasOwn(catalog.imports,specifier)){
   errors.push(location+': use the SDK family entry point for '+specifier);
  }else if(!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(manifest.dependencies[family]??'')){
   errors.push(location+': pin '+family+' to a published version');
  }else{
   try{import.meta.resolve(specifier)}catch{errors.push(location+': package does not export '+specifier)}
  }
 }
 if(pure.has(path)){
  const local=specifier.startsWith('.')&&pure.has(pathFor(resolve(dirname(file),specifier)));
  if(!local)errors.push(location+': inject external adapters into domain modules ('+specifier+')');
 }
}

for(const directory of ['app','lib','scripts','test']){
 for await(const file of sources(resolve(root,directory))){
  const source=ts.createSourceFile(file,await readFile(file,'utf8'),ts.ScriptTarget.Latest,true);
  const visit=node=>{
   if(ts.isImportDeclaration(node)||ts.isExportDeclaration(node)&&node.moduleSpecifier){
    checkImport(file,node.moduleSpecifier,source);
   }else if(ts.isCallExpression(node)&&(node.expression.kind===ts.SyntaxKind.ImportKeyword||
     ts.isIdentifier(node.expression)&&node.expression.text==='require')){
    checkImport(file,node.arguments[0],source);
   }
   ts.forEachChild(node,visit);
  };
  visit(source);
 }
}
if(errors.length){console.error(errors.join('\n'));process.exitCode=1}
else console.log('Canonical SDK imports and domain boundaries verified');
