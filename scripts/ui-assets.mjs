import {readFile,writeFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {createHash} from 'node:crypto';

/** One immutable URL graph per build. Query strings alone do not protect the
 * stylesheet and compiled chrome-document caches used by native Gecko windows. */
export async function fingerprintUI(stage,version){
  const paths=['bootstrap.js','controller.js','chrome/content/workbench.xhtml','chrome/content/workbench.css','chrome/content/workbench.js'];
  const files=new Map(await Promise.all(paths.map(async path=>[path,await readFile(join(stage,path))])));
  const hash=createHash('sha256').update(version);
  for(const [path,data]of files)hash.update('\0'+path+'\0').update(data);
  const revision=hash.digest('hex').slice(0,20);
  const names={controller:`controller-${revision}.js`,document:`workbench-${revision}.xhtml`,style:`workbench-${revision}.css`,script:`workbench-${revision}.js`};
  const replace=(text,from,to)=>{
    if(text.split(from).length!==2)throw new Error(`Expected one UI asset reference: ${from}`);
    return text.replace(from,to);
  };
  let document=files.get('chrome/content/workbench.xhtml').toString('utf8');
  document=replace(document,'href="workbench.css"',`href="${names.style}"`);
  document=replace(document,'src="workbench.js"',`src="${names.script}"`);
  let bootstrap=files.get('bootstrap.js').toString('utf8');
  bootstrap=replace(bootstrap,'const uiRevision = "";',`const uiRevision = "${revision}";`);
  bootstrap=replace(bootstrap,'rootURI + "controller.js"',`rootURI + "${names.controller}"`);
  const graph=new Map([
    [names.controller,files.get('controller.js')],
    ['chrome/content/'+names.document,Buffer.from(document)],
    ['chrome/content/'+names.style,files.get('chrome/content/workbench.css')],
    ['chrome/content/'+names.script,files.get('chrome/content/workbench.js')]
  ]);
  for(const [path,data]of graph)await writeFile(join(stage,path),data);
  await writeFile(join(stage,'bootstrap.js'),bootstrap);
  const assets=Object.fromEntries([...graph].map(([path,data])=>[path,createHash('sha256').update(data).digest('hex')]));
  await writeFile(join(stage,'ui-assets.json'),JSON.stringify({version,revision,...names,assets},null,2)+'\n');
  // Stable resource aliases are intentionally absent from the installation.
  for(const path of paths.slice(1))await rm(join(stage,path));
  return {version,revision,...names,assets};
}
