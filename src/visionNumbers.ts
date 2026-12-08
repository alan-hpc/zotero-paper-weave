/** Compare numeric occurrences without losing Unicode footnotes or joining a
 * base number to an exponent. Formatting differences do not excuse omissions.
 */
function normalizeNumbers(text:string):string {
  return text.replace(/[⁰¹²³⁴⁵⁶⁷⁸⁹]+/gu,s=>'^{'+s.normalize('NFKC')+'}')
    .replace(/[₀₁₂₃₄₅₆₇₈₉]+/gu,s=>'_{'+s.normalize('NFKC')+'}').normalize('NFKC');
}
export function visionNumbers(text:string):string[] {
  return normalizeNumbers(text).match(/\d+(?:\.\d+)?/gu)||[];
}
const decimalSplit=/^(\d+)[\p{Zs}\t]+\.(\d+)$/u;
function extractedNumberTokens(text:string):string[] {
  return normalizeNumbers(text).match(/\d+(?:[\p{Zs}\t]*\.\d+)?/gu)||[];
}
export function hasSplitDecimal(source:string):boolean {
  return extractedNumberTokens(source).some(token=>decimalSplit.test(token));
}

/** Require an image reading of the exact digits and decimal point at the same
 * occurrence. Compare all other numbers in order, including duplicates. */
export function reconcilesSplitDecimals(source:string,recognized:string):boolean {
  const numbers=visionNumbers(recognized);
  let index=0,merged=false;
  for(const token of extractedNumberTokens(source)){
    const split=decimalSplit.exec(token);
    if(!split){if(numbers[index++]!==token)return false;continue;}
    const [,whole,fraction]=split;
    if(numbers[index]===`${whole}.${fraction}`){merged=true;index++;continue;}
    if(numbers[index++]!==whole||numbers[index++]!==fraction)return false;
  }
  return merged&&index===numbers.length;
}
export function numericCoverage(source:string,recognized:string){
  const remaining=new Map<string,number>();
  for(const n of visionNumbers(source))remaining.set(n,(remaining.get(n)||0)+1);
  const extra:string[]=[];
  for(const n of visionNumbers(recognized)){
    const count=remaining.get(n)||0;
    if(count)remaining.set(n,count-1);else extra.push(n);
  }
  const missing=[...remaining].flatMap(([n,count])=>Array(count).fill(n) as string[]);
  return{missing,extra,matches:!missing.length&&!extra.length};
}
