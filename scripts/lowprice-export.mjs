import { createReadStream } from "node:fs";
import { createInterface } from "node:readline";

const endpoint = "https://glviocheljvkqqegwant.supabase.co/functions/v1/lowprice-aaprice-import";
const otpUrl = new URL(process.env.ACTIONS_ID_TOKEN_REQUEST_URL);
otpUrl.searchParams.set("audience","lowprice-aaprice-import");
const oidc = await fetch(otpUrl, {headers: {authorization: "Bearer " + process.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN}});
if(!oidc.ok) throw Error("OIDC: " + oidc.status);
let token = (await oidc.json()).value;
const products = new Map();
const storeRules = new Map();
const priceKeys = new Set();
const grouped = {stores:new Map(), products:new Map(), prices:new Map()};
const seen = {stores:0, products:0, prices:0};

function normalizeJan(raw) {
  let jan=String(raw??"").normalize("NFKC").trim();
  if (/^\d{12}$/.test(jan)) jan="0"+jan;
  if (/^0\d{13}$/.test(jan)) jan=jan.slice(1);
  if (!/^(\d{8}|\d{13})$/.test(jan)) return null;
  const sum=Array.from(jan).reverse().reduce((n,d,i)=>n+Number(d)*(i%2?3:1),0);
  return sum%10===0?jan:null;
}
function categoryFor(raw) {
  const c=String(raw??"").toLowerCase();
  if (/ヘルス|健康|医薬|保健|衛生|介護|サプリ|health|medicine/.test(c)) return "health";
  if (/美妆|美容|化粧|スキン|メイク|ビューティ|ヘアケア|コスメ|beauty/.test(c)) return "beauty";
  if (/食品|飲料|饮料|菓子|食料|food|drink|beverage/.test(c)) return "food";
  return "daily";
}
for await (const line of createInterface({input:createReadStream(process.argv[2]),crlfDelay:Infinity})) {
  if (!line.trim()) continue;
  const [kind,id,a,b,c,d,online]=JSON.parse(line);
  seen[kind]++;
  if(kind==="stores") {
    const name=String(a??"").trim();
    let area=online ? "线上" : String(c??"").trim() || String(b??"").trim();
    if(!name || !area) continue;
    area=area.replace(/^(.+市).+区$/,"$1").slice(0,50);
    let row={area,name:name.slice(0,100)};
    let key=JSON.stringify(row);
    const previous=grouped.stores.get(key);
    if(previous && previous.address && d && previous.address!==d) {
      row={area,name:name.slice(0,72)+" · "+String(d).trim().slice(-24)};
      key=JSON.stringify(row);
    }
    grouped.stores.set(key,{...row,address:String(d??"").trim()});
    storeRules.set(id,row);
  } else if(kind==="products") {
    const jan=normalizeJan(a), name=String(b??"").trim();
    if(!jan || !name) continue;
    products.set(id,jan);
    if(!grouped.products.has(jan)) grouped.products.set(jan,{jan,name:name.slice(0,150),category:categoryFor(c),size:String(d??"").trim().slice(0,60)||null});
  } else {
    const jan=products.get(id), store=storeRules.get(a);
    if(!jan || !store) continue;
    const key=JSON.stringify([jan,store.area,store.name]);
    if(priceKeys.has(key)) continue;
    priceKeys.add(key);
    grouped.prices.set(key,{jan,...store,yen:b,observed_on:c});
  }
}

async function upload(kind,items) {
  const body=JSON.stringify({kind,items});
  for(let attempt=0;attempt<3;attempt++){
    const response=await fetch(endpoint,{method:"POST",headers:{authorization:"Bearer "+token,"content-type":"application/json"},body});
    if(response.ok) return Number(await response.json());
    if(response.status<500||attempt===2) throw Error(kind+" import HTTP "+response.status+" "+(await response.text()).slice(0,150));
    await new Promise(resolve=>setTimeout(resolve,500*(attempt+1)));
  }
}
console.log("Source rows:",JSON.stringify(seen));
for(const [kind,rows] of Object.entries(grouped)) {
  const items=[...rows.values()].filter((row) => kind !== "products").map(({address,...row})=>row);
  let applied=0;
  for(let i=0;i<items.length;i+=2400){
    if(i>0 && i%24000===0){
      const renewal=await fetch(otpUrl,{headers:{authorization:"Bearer "+process.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN}});
      if(!renewal.ok) throw Error("OIDC renewal: "+renewal.status);
      token=(await renewal.json()).value;
    }
    const calls=[items.slice(i,i+800),items.slice(i+800,i+1600),items.slice(i+1600,i+2400)].filter(x=>x.length).map(x=>upload(kind,x));
    for(const n of await Promise.all(calls)) applied+=n;
  }
  console.log(kind+": "+items.length+" eligible, "+applied+" inserted or updated");
}
