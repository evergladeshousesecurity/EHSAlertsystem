// A local stand-in for Wrangler exercises interrupted deployments without
// logging in, touching the user's real configuration, or uploading anything.
import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync,writeFileSync,existsSync,mkdirSync,cpSync,mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {spawnSync} from "node:child_process";
import {fileURLToPath} from "node:url";

test("Setup · recovery keeps live signs and retries the exact staged configuration",t=>{
  const cwd=mkdtempSync(join(tmpdir(),"bell-fixture-"));
  t.after(()=>rmSync(cwd,{recursive:true,force:true}));
  const root=fileURLToPath(new URL("../",import.meta.url));
  for(const path of ["src","lib","setup.mjs"])cpSync(join(root,path),join(cwd,path),{recursive:true});
  const bin=join(cwd,"node_modules/wrangler/bin");mkdirSync(bin,{recursive:true});
  writeFileSync(join(bin,"wrangler.js"),`
    const fs=require("node:fs");
    const file=process.argv[process.argv.indexOf("--secrets-file")+1];
    JSON.parse(fs.readFileSync(file,"utf8"));
    fs.writeFileSync("last-path",file);
    if(process.env.MOCK_FAILURE)process.exit(1);
    fs.writeFileSync(process.env.WRANGLER_OUTPUT_FILE_PATH,JSON.stringify({type:"deploy",targets:["https://qr-doorbell.demo.workers.dev"]}));
  `);
  const path=join(cwd,"doorbell-secrets.json"),pending=join(cwd,"doorbell-pending.json");
  const get=name=>JSON.parse(readFileSync(name,"utf8"));
  const original={name:"Supervisor",channel:"demo",deskCode:"TEST-2468-ABCD",signingKey:"test",doors:[{name:"Security Desk",code:"SampleDeskForTestOnly2026"}]};
  writeFileSync(path,JSON.stringify(original));
  const run=(args,fail=false)=>spawnSync(process.execPath,["setup.mjs",...args],{cwd,encoding:"utf8",
    env:{...process.env,BELL_DRY_RUN:"",MOCK_FAILURE:fail?"yes":""}});
  assert.equal(run(["--add","Gate"],true).status,1);
  assert.deepEqual(get(path),original);
  const saved=get(pending);
  assert.equal(saved.doors.length,2);
  assert.ok(!existsSync(readFileSync(join(cwd,"last-path"),"utf8")));
  const done=run([]);
  assert.equal(done.status,0,done.stderr);
  assert.deepEqual(get(path).doors,saved.doors);
  assert.equal(existsSync(pending),false);
  const sign=readFileSync(join(cwd,"sign-gate.html"),"utf8");
  assert.ok(sign.includes("https://qr-doorbell.demo.workers.dev/d/"+saved.doors[1].code));
  for(const f of [sign,readFileSync(join(cwd,"desk-access.html"),"utf8")]) {
    assert.ok(!f.includes(original.deskCode));
    assert.ok(!f.includes("@gmail.com"));
  }
  assert.equal(run(["--add","Gate!"]).status,1);
  assert.equal(run(["--check"]).status,0);
  assert.deepEqual(get(path).doors,saved.doors);
  assert.equal(run(["--remove","Gate"]).status,0);
  assert.equal(existsSync(join(cwd,"sign-gate.html")),false);
  const names=["Security Desk",...Array.from({length:11},(_,i)=>"Gate "+(i+1))];
  writeFileSync(join(cwd,"DOORS.txt"),"# Example\r\n"+names.join("\r\n"));
  assert.equal(run(["--add-list"]).status,0);
  const list=get(path).doors;
  assert.equal(list[0].code,original.doors[0].code);
  assert.equal(new Set(list.map(d=>d.code)).size,12);
  const book=readFileSync(join(cwd,"print-all.html"),"utf8");
  assert.equal((book.match(/class="paper"/g)||[]).length,12);
  assert.match(book,/Appeler la sécurité/);
  assert.match(book,/Llamar a seguridad/);
  assert.equal(run(["--add-list"]).status,0);
  assert.deepEqual(get(path).doors,list);
  assert.equal(run(["--new-code","Gate 1"]).status,0);
  const rotated=get(path).doors;
  assert.notEqual(rotated[1].code,list[1].code);
  assert.deepEqual(rotated.slice(2),list.slice(2));
});
