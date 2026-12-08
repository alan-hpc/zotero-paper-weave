import type {Block,InlineMathSpan,TextRange} from './model';
import {scriptLatex,inlineMathText,mathReviewRequired} from './inlineMath';
import {latexBox} from './latex';
import {formulaImagesCurrent} from './formulaImages';
import type {OriginalMathMetrics} from './typography';
import {styledRuns} from './typography';
import {headingTextSpan} from './mathRecognition';
import {containsBox,rectBox,validBox} from './sourceBounds';

const symbols:Record<string,string>={
  α:'alpha',β:'beta',γ:'gamma',δ:'delta',ε:'epsilon',ζ:'zeta',η:'eta',θ:'theta',ι:'iota',κ:'kappa',λ:'lambda',μ:'mu',ν:'nu',ξ:'xi',π:'pi',ρ:'rho',σ:'sigma',τ:'tau',υ:'upsilon',φ:'phi',χ:'chi',ψ:'psi',ω:'omega',
  Γ:'Gamma',Δ:'Delta',Θ:'Theta',Λ:'Lambda',Ξ:'Xi',Π:'Pi',Σ:'Sigma',Υ:'Upsilon',Φ:'Phi',Ψ:'Psi',Ω:'Omega',
  '×':'times','÷':'div','≤':'le','≥':'ge','≪':'ll','≫':'gg','≠':'ne','≈':'approx','∈':'in','∉':'notin','⊤':'top','∅':'emptyset','∞':'infty','→':'to','←':'leftarrow','⊙':'odot','⋅':'cdot','±':'pm'
};
const functions=new Set(['diag','log','ln','exp','sin','cos','tan','min','max','det','rank','trace','abs','sign','round','floor','ceil']);

/** Only linear, explicitly scripted expressions can be reconstructed without inventing layout. */
export function sourceMathLatex(text:string,span:InlineMathSpan):string|undefined {
  if(!text.trim()||text.length>512||span.features.includes('stacked-layout'))return;
  if(/[^-A-Za-z0-9\sα-ωΑ-Ω_^{}()[\],.:=+*/|<>−–×÷≤≥≪≫≠≈∈∉⊤∅∞→←⊙⋅±'′″ℝℂℕℤ]/u.test(text))return;
  // Plain prose must never become a mathematical label. Script labels are explicit data.
  const outsideScripts=text.replace(/[_^]\{[^{}]*\}/gu,' ');
  if([...outsideScripts.matchAll(/[A-Za-z]{2,}/gu)].some(m=>!functions.has(m[0])&&!/^[A-Z]{2,8}$/u.test(m[0])))return;
  // SDT can split the pieces of one comma-separated subscript into separate runs.
  const joined=text.trim().replace(/_\{([A-Za-z0-9]+,)\}\s*_\{([A-Za-z0-9]+)\}/gu,'_{$1$2}');
  let tex=scriptLatex(joined).replace(/−|–/gu,'-').replace(/′/gu,"'").replace(/″/gu,"''");
  tex=tex.replace(/\b(?:diag|log|ln|exp|sin|cos|tan|min|max|det|rank|trace|abs|sign|round|floor|ceil)\b/gu,name=>`\\operatorname{${name}}`);
  tex=tex.replace(/(?:\.\s*){2,}/gu,'\\ldots ');
  tex=tex.replace(/[α-ωΑ-Ω×÷≤≥≪≫≠≈∈∉⊤∅∞→←⊙⋅±]/gu,c=>symbols[c]?`\\${symbols[c]} `:c);
  tex=tex.replace(/[ℝℂℕℤ]/gu,c=>`\\mathbb{${({ℝ:'R',ℂ:'C',ℕ:'N',ℤ:'Z'} as Record<string,string>)[c]}}`);
  return tex;
}

/** Use the same review decision in the editor, vision repair and PDF renderer. */
export function inlineMathPlan(block:Block,ranges:TextRange[]=[],limits?:{size:number;width:number}) {
  const imageProof=formulaImagesCurrent(block),originals=new Map<string,OriginalMathMetrics>();
  const headingText=new Set<number>();
  if(block.kind==='heading'&&!imageProof)for(const [i,span] of (block.mathSpans||[]).entries()){
    if(headingTextSpan(block.source,span))headingText.add(i);
  }
  if(headingText.size){
    const indices=new Map<number,number>(),mathSpans=block.mathSpans!.filter((_span,i)=>{
      if(headingText.has(i))return false;
      indices.set(i,indices.size);return true;
    });
    block={...block,mathSpans,translationMathRefs:block.translationMathRefs?.flatMap(ref=>{
      const sourceIndex=indices.get(ref.sourceIndex);return sourceIndex===undefined?[]:[{...ref,sourceIndex}];
    })};
  }
  const automaticLatex=new Map<number,string>();
  for(const [index,span]of (block.mathSpans||[]).entries()){
    const tex=sourceMathLatex(block.source.slice(span.start,span.end),span);if(!tex)continue;
    try{latexBox(tex);automaticLatex.set(index,tex);}catch{/* Unverified structure remains reviewable. */}
  }
  const keyFor=(index:number)=>`\uE000PWMS${index}\uE001`;
  if(imageProof)for(const c of block.formulaImages!.crops){
    const s=block.mathSpans![c.index],r=c.rect,key=keyFor(c.index),baseline=s.baselines[0];
    if(c.latex){const box=latexBox(c.latex);originals.set(key,{key,index:c.index,width:box.width,ascent:box.ascent,descent:box.descent,latex:c.latex});continue;}
    originals.set(key,{key,index:c.index,width:(r[3]-r[1])/s.fontSize,ascent:(r[4]-baseline)/s.fontSize,descent:(baseline-r[2])/s.fontSize,
      crop:{pageIndex:r[0],left:r[1],bottom:r[2],right:r[3],top:r[4],fontSize:s.fontSize,baseline}});
  }
  // A saved wording edit may keep an unchanged formula that has no faithful
  // linear TeX form. Reuse precise source glyphs only at its exact bound occurrence.
  if(block.edited&&!imageProof)for(const ref of block.translationMathRefs||[]){
    const index=ref.sourceIndex,span=block.mathSpans?.[index];
    if(!span||automaticLatex.has(index)||span.representation!=='source'||span.rects.length!==1||span.baselines.length!==1||
      !Number.isFinite(span.fontSize)||span.fontSize<=0||block.translation.slice(ref.start,ref.end)!==block.source.slice(span.start,span.end))continue;
    const r=span.rects[0],box=rectBox(r),baseline=span.baselines[0],size=span.fontSize;
    if(!validBox(box)||!(baseline>=box.bottom&&baseline<=box.top)||!block.rects.some(owner=>owner[0]===r[0]&&containsBox(rectBox(owner),box,2)))continue;
    const crowded=block.mathSpans!.some((other,i)=>i!==index&&other.rects.some(v=>v[0]===r[0]&&
      Math.min(v[4],box.top)>Math.max(v[2],box.bottom)&&Math.max(v[1]-box.right,box.left-v[3])<size*.25));
    if(crowded)continue;
    const key=keyFor(index);
    originals.set(key,{key,index,width:(box.right-box.left)/size,ascent:(box.top-baseline)/size,descent:(baseline-box.bottom)/size,
      crop:{pageIndex:r[0],...box,fontSize:size,baseline}});
  }
  const rewritten=inlineMathText(block,block.translation,ranges,(_span,index)=>
    !imageProof&&automaticLatex.has(index)?`\\(${automaticLatex.get(index)}\\)`:keyFor(index));
  if(block.kind==='heading'){
    const at=rewritten.text.match(/^\s*(?:\d+|[A-Z])(?:\.\d+)+\.(?=\p{L})/u)?.[0].length;
    if(at){
      rewritten.text=rewritten.text.slice(0,at)+' '+rewritten.text.slice(at);
      rewritten.ranges=rewritten.ranges.map(r=>({start:r.start+(r.start>=at?1:0),end:r.end+(r.end>at?1:0)}));
    }
  }
  const matched=(rewritten.matchedMath||[]).filter(index=>!rewritten.retainedMath?.includes(index));
  const uncertainInline=!imageProof&&matched.some(index=>!automaticLatex.has(index)&&!originals.has(keyFor(index)));
  const oversized=!!limits&&matched.some(index=>{
    const span=block.mathSpans![index],widths=span.rects.map(r=>(r[3]-r[1])/span.fontSize);
    return (span.flow==='wrapped'?widths.reduce((a,b)=>a+b,0):Math.max(...widths,0))*limits.size>limits.width*2;
  });
  const sourceReview=!!block.sourceRepairReason&&!!block.translationNeedsRefresh;
  // Preflight the exact runs used by PDF layout, including explicit saved TeX
  // and legacy scripts. A local glyph failure must become a recoverable review
  // decision, not an unlabelled crash after the UI reported zero pending items.
  const latexIssues:string[]=[];
  const prose=rewritten.text.replace(/\uE000PWMS[0-9]+\uE001/gu,m=>' '.repeat(m.length));
  for(const run of styledRuns(prose,rewritten.ranges)){
    if(!run.math)continue;
    try{latexBox(run.math);}catch(e:any){latexIssues.push(`${run.math.slice(0,120)}：${e.message}`);}
  }
  const checked=imageProof?{...block,mathSpans:block.mathSpans!.map(s=>({...s,representation:'source' as const}))}:block;
  return{rewritten,originals,uncertainInline,oversized,sourceReview,latexIssues,
    needsReview:mathReviewRequired(checked,rewritten)||uncertainInline||oversized||sourceReview||latexIssues.length>0};
}
