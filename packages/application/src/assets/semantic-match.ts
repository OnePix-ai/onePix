import { productionConcepts } from "./production-concepts.js";

type Metadata = {name:string; description?:string | undefined; tags?:readonly string[] | undefined};
type Match = {score:number; terms:string[]};
const stop=new Set("的 了 请 给 找 寻找 帮我 一个 一段 需要 使用 影片 视频 画面 素材 镜头 关于 和 与 用 a the in on an of to for and with please find video clip footage shot shots".split(" "));
const han=/\p{Script=Han}/u;
const segmenter=new Intl.Segmenter("zh",{granularity:"word"});
const normalize=(text:string)=>text.normalize("NFKC").toLowerCase()
  .replace(/[^\p{L}\p{N}]+/gu," ")
  .replace(/(\p{Script=Han})([a-z0-9])|([a-z0-9])(\p{Script=Han})/gu,"$1$3 $2$4").trim();
const aliases=new Map<string,string[][]>();
for(const group of productionConcepts)for(const word of group){
  const groups=aliases.get(word)??[];
  groups.push(group);
  aliases.set(word,groups);
}
// Compile the fixed vocabulary once. User input is only ever data.
const phrases=new RegExp([...aliases.keys()].sort((a,b)=>b.length-a.length)
  .map(term=>han.test(term)?term:"\\b"+term+"\\b").join("|"),"gu");
const contains=(field:string,phrase:string)=>han.test(phrase)?field.includes(phrase):field.includes(" "+phrase+" ");
const padded=(text:string)=>" "+normalize(text)+" ";

function concepts(query:string) {
  const features=new Set<string[]>();
  const remainder=query.replace(phrases,word=>{
    for(const group of aliases.get(word)!)features.add(group);
    return " ";
  });
  // Keep proper nouns and uncommon production terms searchable even when
  // the surrounding brief is in another language.
  const words=new Set<string>();
  for(const {segment,isWordLike} of segmenter.segment(remainder)){
    if(isWordLike && segment.length>1 && !stop.has(segment))words.add(segment);
  }
  return [...features,...Array.from(words,word=>[word])].slice(0,32);
}

/** Local concept coverage. One vote per concept, even with repeated keywords.
 * Return only the matched words, never a surrounding description or source. */
export function materialMatcher(raw:string) {
  const query=normalize(raw);
  const groups=concepts(query);
  return ({name,description,tags}:Metadata): Match | undefined=>{
    if(!query)return undefined;
    const title=padded(name);
    const fields=[title,...(tags??[]).map(padded),padded(description??"")];
    const exact=title.trim()===query;
    const phrase=fields.some(field=>contains(field,query));
    const terms=new Set<string>();
    let points=0;
    for(const group of groups) {
      for(const [i,field] of fields.entries()) {
        const term=group.find(word=>contains(field,word));
        if(term===undefined)continue;
        points+=i===0?1:i===fields.length-1?0.8:0.95;
        terms.add(term);
        break;
      }
    }
    if(!points&&!phrase)return undefined;
    if(!terms.size)terms.add(query);
    const coverage=points/Math.max(1,groups.length);
    const score=exact?1:phrase?0.9+0.09*coverage:0.89*coverage;
    return {score:Math.round(score*10000)/10000,terms:[...terms].slice(0,6).map(word=>
      word.length<=64?word:word.slice(0,64).replace(/[\uD800-\uDBFF]$/u,""))};
  };
}
