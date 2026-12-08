import type {Rect} from './model';

export interface SourceBox {left:number;bottom:number;right:number;top:number}

export const viewBox=([left,bottom,right,top]:readonly number[]):SourceBox=>({left,bottom,right,top});
export const rectBox=([,left,bottom,right,top]:Rect):SourceBox=>({left,bottom,right,top});
export const validBox=(b:SourceBox)=>[b.left,b.bottom,b.right,b.top].every(Number.isFinite)&&b.left<b.right&&b.bottom<b.top;
export const unionBox=(a:SourceBox,b:SourceBox):SourceBox=>({left:Math.min(a.left,b.left),bottom:Math.min(a.bottom,b.bottom),
  right:Math.max(a.right,b.right),top:Math.max(a.top,b.top)});
export const containsBox=(outer:SourceBox,inner:SourceBox,tolerance=0)=>inner.left>=outer.left-tolerance&&
  inner.bottom>=outer.bottom-tolerance&&inner.right<=outer.right+tolerance&&inner.top<=outer.top+tolerance;

/** Only the physical page may trim required content. A proposed extension can
 * supply missing whitespace or glyphs outside an extraction box. */
export function sourceCrop(page:SourceBox,required:SourceBox,proposal=required):SourceBox|undefined {
  if(!validBox(page)||!validBox(required))return;
  const visible={left:Math.max(page.left,required.left),bottom:Math.max(page.bottom,required.bottom),
    right:Math.min(page.right,required.right),top:Math.min(page.top,required.top)};
  if(!validBox(visible)||!validBox(proposal))return validBox(visible)?visible:undefined;
  const full=unionBox(visible,proposal);
  return {left:Math.max(page.left,full.left),bottom:Math.max(page.bottom,full.bottom),
    right:Math.min(page.right,full.right),top:Math.min(page.top,full.top)};
}
