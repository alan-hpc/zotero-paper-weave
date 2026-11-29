import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,access,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createHash} from 'node:crypto';
import vm from 'node:vm';
import {fingerprintUI} from './ui-assets.mjs';

export async function verifyUIAssets(){
  const root=await mkdtemp(join(tmpdir(),'paperweave-ui-assets-'));
  const bootstrap=await readFile('addon/bootstrap.js','utf8');
  const markup=await readFile('addon/chrome/content/workbench.xhtml','utf8');
  const style=await readFile('addon/chrome/content/workbench.css','utf8');
  async function stage(name,version='alpha54',changes={}){
    const path=join(root,name);await mkdir(join(path,'chrome/content'),{recursive:true});
    const sources={'bootstrap.js':bootstrap,'controller.js':'/* controller */','chrome/content/workbench.xhtml':markup,
      'chrome/content/workbench.css':style,'chrome/content/workbench.js':'/* workbench */',...changes};
    for(const [file,value]of Object.entries(sources))await writeFile(join(path,file),value);
    return {path,sources,graph:await fingerprintUI(path,version)};
  }
  try{
    const old=await stage('old','alpha53'),current=await stage('current');
    const same=await stage('repeat'),css=await stage('changed-css','alpha54',{'chrome/content/workbench.css':style+'\nbody{color:red}'});
    const js=await stage('changed-script','alpha54',{'chrome/content/workbench.js':'/* changed script */'});
    assert.equal(current.graph.revision,same.graph.revision,'identical builds have a deterministic UI revision');
    for(const next of [current,css,js])assert.notEqual(old.graph.revision,next.graph.revision);
    assert.notEqual(css.graph.revision,current.graph.revision,'same-version rebuilds with changed CSS also bypass old resource caches');
    assert.notEqual(js.graph.revision,current.graph.revision);
    // Reproduce the upgrade failure: Gecko retains old bytes by chrome URL.
    const canonical='chrome://paperweave/content/workbench.css';
    const assetURL=file=>file.startsWith('chrome/content/')?'chrome://paperweave/content/'+file.slice('chrome/content/'.length):'jar:file:///paperweave.xpi!/'+file;
    const cache=new Map([[canonical,'old two-column stylesheet'],...Object.entries(old.graph.assets).map(([file])=>[assetURL(file),'old cached resource'])]);
    const disk=new Map([[canonical,style]]);
    assert.equal(cache.get(canonical)||disk.get(canonical),'old two-column stylesheet','unchanged chrome URLs can still serve old styling after disk contents change');
    for(const [file,expected]of Object.entries(current.graph.assets)){
      const bytes=await readFile(join(current.path,file));
      assert.equal(createHash('sha256').update(bytes).digest('hex'),expected);
      assert.equal(cache.has(assetURL(file)),false,'new resource graph cannot hit an old exact-URL cache');
    }
    const html=await readFile(join(current.path,'chrome/content',current.graph.document),'utf8');
    assert.ok(html.includes(`href="${current.graph.style}"`));assert.ok(html.includes(`src="${current.graph.script}"`));
    for(const file of ['controller.js','chrome/content/workbench.xhtml','chrome/content/workbench.css','chrome/content/workbench.js'])
      await assert.rejects(access(join(current.path,file)),{code:'ENOENT'});
    const metadata=JSON.parse(await readFile(join(current.path,'ui-assets.json'),'utf8'));
    assert.deepEqual(metadata,current.graph);
    const subScripts=[],starts=[];
    const sandbox={Zotero:{initializationPromise:Promise.resolve(),getMainWindows:()=>[]},IOUtils:{},PathUtils:{},URL,
      Services:{io:{newURI:v=>v},appShell:{hiddenDOMWindow:{AbortController,XMLHttpRequest:class{}}},scriptloader:{loadSubScript:(url,scope)=>{
        subScripts.push(url);scope.PaperWeaveController={start:async value=>starts.push(value),stop:async()=>{}};
      }}},Components:{classes:{'@mozilla.org/addons/addon-manager-startup;1':{getService:()=>({registerChrome:()=>({destruct(){}})})}},interfaces:{},utils:{}},
      ChromeUtils:{importESModule:()=>({setTimeout,clearTimeout})}};
    vm.createContext(sandbox);vm.runInContext(await readFile(join(current.path,'bootstrap.js'),'utf8'),sandbox);
    await sandbox.startup({id:'test',version:'alpha54',rootURI:'file:///addon/'});await sandbox.shutdown();
    assert.deepEqual(subScripts,['file:///addon/'+current.graph.controller]);
    assert.equal(starts[0].uiRevision,current.graph.revision,'the native opener receives the same revision as CSS and JavaScript');
  }finally{await rm(root,{recursive:true,force:true});}
  console.log('PASS immutable UI resources: reproduce old-URL caching, fresh document/CSS/JS/controller paths, coherent bootstrap, version/content changes, deterministic builds and no mutable aliases');
}
