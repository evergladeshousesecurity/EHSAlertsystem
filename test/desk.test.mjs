import {test} from "node:test";
import assert from "node:assert/strict";
import {randomBytes} from "node:crypto";
import {setTimeout as sleep} from "node:timers/promises";
import {runtime,door,code} from "./runtime.mjs";
import {makeSign} from "../lib/sign.mjs";
import {mkdtempSync,rmSync} from "node:fs";
import {join} from "node:path";
import {tmpdir} from "node:os";

const id=()=>randomBytes(16).toString("hex");
const origin="https://local.example";
function app(mf){
  async function request(path,body,cookie="",from=origin){
    const r=await mf.dispatchFetch(origin+path,{
      method:body===undefined?"GET":"POST",
      headers:{origin:from,cookie,"Content-Type":"application/json"},
      body:body===undefined?undefined:JSON.stringify(body)
    });
    const data=r.headers.get("content-type")?.includes("application/json")?await r.json():await r.text();
    assert.ok(r.status<500,JSON.stringify(data).slice(0,300));
    return {status:r.status,data,cookie:(r.headers.get("set-cookie")||"").split(";")[0]};
  }
  async function login(value=code,seed){
    const device=seed||(await request("/desk")).cookie;
    assert.match(device,/__Host-bell=/);
    const auth=await request("/desk/sign-in",{code:value},device);
    assert.equal(auth.status,200);
    const cookie=device+"; "+auth.cookie;
    const state=async b=>(await request("/desk/state",b||{},cookie)).data;
    const viewer=(await state()).me.id;
    const call=async(op,b={})=>request("/desk/"+op,{viewer,...b},cookie);
    return {call,device,state,viewer,cookie,duty:(on=true,alone=false)=>call("duty",{on,alone})};
  }
  const ring=async(key=id())=>request("/ring/"+door,{id:key});
  return {request,login,ring};
}

test("Visitor and desk · routing, accountability, privacy and handoff",async t=>{
  const out=[],status=[];
  const mf=runtime({send:msg=>{out.push(msg);return status.shift()||200;}});
  t.after(()=>mf.dispose());
  const {request,login,ring}=app(mf);
  const owner=await login();
  let second,firstRef,firstVisit;
  await t.test("No notification from GET. Off-duty request recorded. Same-origin writes required.",async()=>{
    const {data}=await request("/d/"+door);
    assert.match(data,/Test desk/);assert.doesNotMatch(data,/@gmail|__Host-desk/);
    assert.equal((await request("/desk/state",{},owner.device)).status,401);
    assert.equal((await request("/ring/"+door,{id:id()},"","https://wrong.example")).status,403);
    assert.equal((await request("/d/inactive")).status,404);
    assert.equal((await ring()).data.outcome,"off");
    assert.equal(out.length,0);
    assert.equal((await owner.state()).entries[0].outcome,"off");
  });
  await t.test("One immediate max-priority alert, retry deduplication and no bearer actions",async()=>{
    await owner.duty();const key=id();
    const a=await ring(key),b=await ring(key);
    assert.equal(a.data.outcome,"accepted");assert.equal(a.data.visit,b.data.visit);assert.equal(out.length,1);
    const state=await owner.state();firstRef=state.entries.find(e=>e.outcome==="accepted").ref;
    firstVisit=a.data.visit;
    assert.equal(out[0].priority,5);assert.equal(out[0].topic,state.me.channel);
    assert.equal(out[0].click,origin+"/desk#"+firstRef);
    assert.equal(out[0].actions,undefined);assert.ok(!JSON.stringify(out[0]).includes(firstVisit));
    assert.ok(!JSON.stringify(state).includes(firstVisit));
    assert.equal((await owner.state({revision:state.revision,viewer:"owner",here:true})).same,true);
  });
  await t.test("Optional resident details, input limits, before/after history and search",async()=>{
    const path="/details/"+door+"/"+firstVisit;
    assert.equal((await request(path,{kind:3,name:""})).status,400);
    for(const name of ["Sample","New\nName"])assert.equal((await request(path,{kind:3,name,unit:"1207"})).status,200);
    const state=await owner.state({q:"1207"});
    assert.equal(state.entries.length,1);assert.equal(state.entries[0].name,"New Name");
    assert.equal(state.entries[0].history.filter(e=>e.action==="Self-reported details").length,2);
    assert.equal((await request("/reply/"+door+"/"+firstVisit)).data.name,undefined);
  });
  await t.test("A second device works alongside. First acknowledgment wins.",async()=>{
    const added=await owner.call("add-officer",{name:"Officer Two"});
    second=await login(added.data.code);
    assert.notEqual((await owner.state()).me.channel,(await second.state()).me.channel);
    assert.equal((await second.state()).entries.length,0);
    await second.duty();
    const b={action:"answer",ref:firstRef,reply:0};
    const answers=await Promise.all([owner.call("action",b),second.call("action",{...b,reply:1})]);
    assert.deepEqual(answers.map(r=>r.status).sort(),[200,409]);
    const original=(await owner.state({focus:firstRef})).entries[0];
    assert.equal(original.history.filter(h=>h.action==="Acknowledged").length,1);
    assert.equal(original.history.filter(h=>h.action==="On duty at request").length,1);
    assert.equal((await request("/reply/"+door+"/"+firstVisit)).data.reply,original.reply);
    assert.equal((await second.call("export")).status,403);
    assert.equal((await second.call("add-officer",{name:"Invalid"})).status,403);
  });
  await t.test("Per-device failures, permanent refusals, retry and mixed acceptance",async()=>{
    status.push(429,200);const start=out.length;
    assert.equal((await ring()).data.outcome,"partial");assert.equal(out.length,start+2);
    const row=(await owner.state()).entries.find(e=>e.outcome==="partial");
    assert.equal(row.history.filter(h=>h.action==="On duty at request").length,2);
    assert.ok(row.history.some(h=>h.info==="HTTP 429"));
    assert.equal(new Set(out.slice(-2).map(m=>m.topic)).size,2);
    await second.duty(false);
    status.push(503,200);
    assert.equal((await ring()).data.outcome,"accepted");
    assert.equal(out.length,start+4);
    status.push(403);assert.equal((await ring()).data.outcome,"rejected");
    assert.ok((await owner.state()).entries.find(e=>e.outcome==="rejected"));
  });
  await t.test("Arrival, disposition, preservation, export and no manual call deletion",async()=>{
    for(const action of ["arrive","note","close","hold"])
      assert.equal((await owner.call("action",{ref:firstRef,action,note:"Sample assistance"})).status,200);
    assert.equal((await request("/details/"+door+"/"+firstVisit,{kind:3,name:"Changed"})).status,410);
    const kept=(await owner.call("export",{mode:"held"})).data.entries;
    assert.equal(kept.length,1);assert.equal(kept[0].ref,firstRef);assert.ok(kept[0].closed);
    assert.equal((await owner.call("remove",{ref:firstRef})).status,404);
    assert.ok(!JSON.stringify(kept).includes("bell-"));
  });
  await t.test("Take over, reset, revoked session, sign-out and device reuse",async()=>{
    await second.duty(true,true);
    assert.equal((await owner.state()).me.until,0);
    assert.equal((await owner.state({mode:"shifts"})).entries.filter(s=>!s.ended).length,1);
    const r=await owner.call("reset-officer",{id:second.viewer});
    assert.equal((await second.call("state")).status,401);
    const replacement=await login(r.data.code,owner.device);
    assert.equal((await replacement.state()).me.channel,(await owner.state()).me.channel);
    await replacement.duty();
    assert.equal((await replacement.call("sign-out")).status,200);
    assert.equal((await replacement.call("state")).status,401);
    assert.equal((await owner.state()).others.length,0);
    assert.ok((await owner.state({mode:"shifts"})).entries.some(s=>s.reason==="Signed out"));
  });
  await t.test("Seventh request at one sign in one minute is refused",async()=>{
    assert.equal((await ring()).status,200);
    assert.equal((await ring()).status,429);
  });
});

test("Timed alerts · actual alarm fires on new shift, only once, and answered calls stay quiet",async t=>{
  const out=[];
  const mf=runtime({send:m=>{out.push(m);},transform:(s,path)=>path==="worker.js" && !process.env.BELL_REAL_TIME ? s.replace("REMIND_S = 30","REMIND_S = 4"):s});
  t.after(()=>mf.dispose());
  const {login,ring}=app(mf);
  const owner=await login();await owner.duty();
  const second=await login((await owner.call("add-officer",{name:"Relief"})).data.code);
  await ring();const first=(await owner.state()).entries[0].ref;
  await owner.call("action",{ref:first,action:"answer",reply:1});
  const start=Date.now();
  await ring();await second.duty(true,true);
  const next=(await second.state()).me.channel;
  const wait=process.env.BELL_REAL_TIME?30000:4000;
  while(out.length<3 && Date.now()-start<wait+7000)await sleep(150);
  assert.equal(out.length,3);
  assert.equal(out[2].topic,next);assert.ok(!out[2].message.includes(first));
  assert.match(out[2].title,/Still waiting/);
  const elapsed=Date.now()-start;
  assert.ok(elapsed>wait-1500);
  t.diagnostic("Local reminder observed after "+elapsed+" ms");
  await sleep(1200);assert.equal(out.length,3);
});

test("SQLite persists through restart, purges ordinary calls, preserves held cases and expires shifts",async t=>{
  const persist=mkdtempSync(join(tmpdir(),"bell-demo-"));
  let mf;
  t.after(async()=>{await mf.dispose();rmSync(persist,{recursive:true,force:true});});
  const create=offset=>runtime({persist,env:{SIGNING_KEY:"demo-persistence-key"},transform:(s,path)=>path==="worker.js"?
    s.replace("Math.floor(Date.now() / 1000)","Math.floor(Date.now() / 1000) + "+offset)
      .replace("const due = when * 1000;","const due = (when - "+offset+") * 1000;")
      .replaceAll("1800","2"):s});
  mf=create(0);
  let api=app(mf);
  let o=await api.login();await o.duty();
  await api.ring();await api.ring();
  const keep=(await o.state()).entries[0].ref;
  await o.call("action",{ref:keep,action:"hold"});
  await mf.dispose();mf=create(86400*91);
  api=app(mf);o=await api.login();
  assert.equal((await o.state()).me.until,0);
  await sleep(3500);
  assert.deepEqual((await o.state()).entries.map(e=>e.ref),[keep]);
  assert.equal((await o.state({mode:"shifts"})).entries.length,0);
  await o.call("action",{ref:keep,action:"release"});
  assert.equal((await o.state()).entries.length,0);
});

test("Sign renderer escapes names and includes fallback and QR",()=>{
  const text=makeSign('Desk <1>',origin+"/d/"+door,"555-0100");
  for(const fragment of ["Desk &lt;1&gt;","555-0100","<svg",door]) assert.ok(text.includes(fragment));
});

test("Twelve distinct sign codes ring from one phone, with matching location, response and history",async t=>{
  const out=[];
  const signs=Array.from({length:12},(_,i)=>[id().slice(0,24),{name:"Entrance "+String(i+1).padStart(2,"0")}]);
  const mf=runtime({env:{DOORS:JSON.stringify(Object.fromEntries(signs))},send:m=>{out.push(m);}});
  t.after(()=>mf.dispose());
  const {login,request}=app(mf);
  const owner=await login();await owner.duty();
  for(const [key,{name}] of signs){
    const r=await request("/ring/"+key,{id:id()});
    assert.equal(r.status,200);assert.equal(r.data.outcome,"accepted");
    const m=out.at(-1);
    assert.equal(m.title,name);assert.ok(m.message.includes(name));
    const ref=m.click.split("#")[1];
    const row=(await owner.state({focus:ref})).entries[0];
    assert.equal(row.place,name);
    await owner.call("action",{action:"answer",ref,reply:0});
    assert.equal((await request("/reply/"+key+"/"+r.data.visit)).data.reply,0);
    const other=signs.find(([k])=>k!==key)[0];
    assert.equal((await request("/reply/"+other+"/"+r.data.visit)).status,410);
  }
  assert.equal(out.length,12);
  const entries=(await owner.state()).entries;
  assert.equal(new Set(entries.map(e=>e.place)).size,12);
  assert.equal(new Set(entries.map(e=>e.ref)).size,12);
});
