// One command for everything:
//   node setup.mjs                       first run: makes the private codes, puts it online, makes the signs
//   node setup.mjs --add "Pool Gate"     adds a location with its own sign
//   node setup.mjs --remove "Pool Gate"  removes a location; its sign stops working
//   node setup.mjs --new-code "Pool Gate" cancels that sign and makes a new one
//   node setup.mjs --new-my-code         changes your own sign-in code and signs you out everywhere
//   node setup.mjs --new-channel         resets ALL phone subscriptions
import { spawnSync } from "node:child_process";
import { randomInt, randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync, rmSync, chmodSync, mkdtempSync, renameSync } from "node:fs";
import { createInterface } from "node:readline/promises";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { locations, validate } from "./lib/locations.mjs";
import { makeSign, makeBook, qrSvg } from "./lib/sign.mjs";

const here = dirname(fileURLToPath(import.meta.url));
process.chdir(here);
const FILE = "doorbell-secrets.json";
const ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789"; // no look-alikes
const random = n => Array.from({ length: n }, () => ALPHABET[randomInt(ALPHABET.length)]).join("");
const slug = s => s.normalize("NFD").replace(/\p{M}/gu,"").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "door";
const fail = m => { throw new Error(m); };
process.on("uncaughtException", error => { console.error("\n"+error.message+"\n"); process.exitCode=1; });

const [option, ...rest] = process.argv.slice(2);
const pending = "doorbell-pending.json";
const dry = option === "--check" || Boolean(process.env.BELL_DRY_RUN);
const resume = !dry && existsSync(pending);
if (resume && option && option!=="--resume") fail("A previous change is staged. Run node setup.mjs with no options to resume it.");
const flag = dry || resume ? "" : option;
const wanted = rest.join(" ").trim();
const wrangler = join(here, "node_modules", "wrangler", "bin", "wrangler.js");
if (!existsSync(wrangler)) fail("Run  npm install  in this folder first.");

const first = dry || (!existsSync(FILE) && !resume);
const s = first ? { channel: "", token: "", signingKey: randomBytes(32).toString("hex"), doors: [] } : JSON.parse(readFileSync(resume ? pending : FILE, "utf8"));
const pick = () => {
  const d = wanted ? s.doors.find(x => x.name.toLowerCase() === wanted.toLowerCase()) : s.doors[0];
  if (!d) fail(`No location called "${wanted}". You have: ${s.doors.map(x => x.name).join(", ")}`);
  if (!wanted && s.doors.length > 1) fail(`Say which location: ${s.doors.map(x => x.name).join(", ")}`);
  return d;
};

const newDeskCode = () => [random(4), random(4), random(4)].join("-");

if (dry) {
  Object.assign(s,{name:"Local check",channel:"bell-"+random(28),deskCode:newDeskCode(),backupPhone:"",doors:[{name:"Demo desk",code:random(24)}]});
} else if (first) {
  if (flag) fail("Run  node setup.mjs  once before using options.");
  console.log("QR Doorbell · use your approved property Cloudflare account. This will publish the Worker.");
  const list=locations();
  if(list.length)console.log("Using "+list.length+" sign locations from DOORS.txt\n"+list.join("\n"));
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const names = list.length ? list : (await rl.question("Where will signs go? Use commas, or press Enter for Security Desk.\nFor example, Front Entrance, Garage Gate, Loading Dock > "))
    .split(",").map(x => x.trim()).filter(Boolean);
  s.name = (await rl.question("\nYour name, for your own account: ")).trim().slice(0, 40) || "Supervisor";
  s.backupPhone = (await rl.question("\nPhone number to offer when nobody answers (or press Enter for none): ")).trim();
  console.log("\nOptional: enter a token from your ntfy.sh account. For a quick test, press Enter.\nWithout one, alerts share a public limit and can be refused at busy times.");
  s.token = (await rl.question("ntfy access token (or press Enter to skip): ")).trim();
  rl.close();
  if (s.backupPhone && !/^\+?[\d\s().-]{7,20}$/.test(s.backupPhone)) fail("That phone number doesn't look right.");
  if (s.token && !/^tk_[a-z0-9_-]{15,128}$/i.test(s.token)) fail("That doesn't look like an ntfy access token. They start with tk_");
  s.channel = "bell-" + random(28);
  s.deskCode = newDeskCode();
  for (const name of (names.length ? names : ["Security Desk"])) s.doors.push({ name, code: random(24) });
} else if (flag === "--add-list") {
  const names=locations();
  if(!names.length) fail("Add one or more names to DOORS.txt first.");
  for (const name of names) if (!s.doors.some(d=>d.name.toLowerCase()===name.toLowerCase())) s.doors.push({name,code:random(24)});
} else if (flag === "--add") {
  if (!wanted) fail('Name the location:  node setup.mjs --add "Pool Gate"');
  if (s.doors.some(d => d.name.toLowerCase() === wanted.toLowerCase())) fail("That location already exists.");
  s.doors.push({ name: wanted, code: random(24) });
} else if (flag === "--remove") { const d = pick(); if (s.doors.length === 1) fail("That's the only location. Add another one first."); s.doors = s.doors.filter(x => x !== d); }
else if (flag === "--new-code") pick().code = random(24);
else if (flag === "--new-my-code") s.deskCode = newDeskCode();
else if (flag === "--new-channel") s.channel = "bell-" + random(28);
else if (flag === "--backup") s.backupPhone = wanted;
else if (flag) fail("Unknown option " + flag);

if (s.backupPhone && (!/^\+?[\d\s().-]{7,22}$/.test(s.backupPhone) || s.backupPhone.replace(/\D/g,"").length<7))
  fail("Use a valid approved backup telephone number.");
validate(s.doors.map(d=>d.name));
if (new Set(s.doors.map(d=>d.code)).size!==s.doors.length)fail("Repeated door code. Check the saved configuration.");
const files=s.doors.map(d=>"sign-"+slug(d.name)+".html");
if (new Set(files).size!==files.length) fail("Two names would produce the same sign file. Use distinct names.");
const doorSettings=JSON.stringify(Object.fromEntries(s.doors.map(d=>[d.code,{name:d.name}])));
if (Buffer.byteLength(doorSettings)>4800) fail("Too many signs for one Cloudflare setting.");
function save(file) {
  const temp=file+".tmp";
  writeFileSync(temp,JSON.stringify(s,null,2),{mode:0o600});
  try{chmodSync(temp,0o600);}catch{}
  renameSync(temp,file);
}
// Never change live local configuration or codes on a failed deploy. A retry
// reads the same staged values, even if the previous attempt reached Cloudflare.
if (!dry && !resume) save(pending);
if (resume) console.log("Resuming the previous change with exactly the same codes.");

// Hand the secrets to Cloudflare through a private temporary file, then remove it.
const tmp = mkdtempSync(join(tmpdir(), "bell-"));
const secretFile = join(tmp, "secrets.json"), outFile = join(tmp, "out.ndjson");
let targets = [];
try {
  writeFileSync(secretFile, JSON.stringify({
    DOORS: doorSettings,
    NTFY_TOKEN: s.token || "none", SIGNING_KEY: s.signingKey,
    OWNER_NAME: s.name, OWNER_CODE: s.deskCode.replace(/-/g, ""), OWNER_CHANNEL: s.channel, BACKUP_PHONE: s.backupPhone || "none"
  }), { mode: 0o600 });
  const run = spawnSync(process.execPath, [wrangler, "deploy", "--secrets-file", secretFile, ...(dry ? ["--dry-run"] : [])],
    { stdio: "inherit", env: { ...process.env, WRANGLER_OUTPUT_FILE_PATH: outFile, WRANGLER_SEND_METRICS: "false" } });
  if (run.status !== 0 && dry) fail("Build check failed. Nothing was uploaded.");
  if (run.status !== 0) fail("It didn't go online. Fix the issue above, then run node setup.mjs with no options.");
  if (existsSync(outFile))
    for (const line of readFileSync(outFile, "utf8").split("\n").filter(Boolean)) {
      const e = JSON.parse(line); if (e.type === "deploy" && e.targets) targets = e.targets;
    }
} finally { rmSync(tmp, { recursive: true, force: true }); }

if (dry) {
  console.log("Build check passed. Nothing was published or saved.");
} else {
  const urls=targets.map(t=>String(t).trim().replace(/\/$/,"")).filter(t=>/^(?:https:\/\/)?[a-z0-9.-]+\.workers\.dev$/i.test(t));
  const raw=urls[0] || s.address;
  if(!raw || !/^(?:https:\/\/)?[a-z0-9.-]+\.workers\.dev$/i.test(raw)) fail("No workers.dev address was confirmed. Check your deployment, set the address field in "+pending+" to its HTTPS URL, and run node setup.mjs.");
  s.address=raw.startsWith("https://")?raw:"https://"+raw;
  const old = existsSync(FILE) ? JSON.parse(readFileSync(FILE,"utf8")) : {doors:[]};
  const signs=s.doors.map(d=>makeSign(d.name,s.address+"/d/"+d.code,s.backupPhone));
  const book=makeBook(s.doors.map(d=>({name:d.name,link:s.address+"/d/"+d.code})),s.backupPhone);
  save(pending);
  writeFileSync("print-all.html",book);
  for(const [i,name] of files.entries())writeFileSync(name,signs[i]);
  for(const d of old.doors) {
    const name="sign-"+slug(d.name)+".html";
    if (!files.includes(name) && existsSync(name) && readFileSync(name,"utf8").includes("/d/"+d.code)) rmSync(name);
  }
  // This QR opens the staff login. It does not contain credentials.
  writeFileSync("desk-access.html",`<!doctype html><meta charset="utf-8"><title>Staff access</title>
    <style>body{max-width:560px;margin:6vh auto;padding:15px;text-align:center;font:20px/1.4 system-ui;color:#152b50}svg{width:min(80vw,330px)}a{overflow-wrap:anywhere}</style>
    <h1>QR Doorbell</h1><b>Staff sign-in · keep at the desk</b><p>${qrSvg(s.address+"/desk")}</p>
    <a href="${s.address}/desk">${s.address}/desk</a>
    <p>Open on your phone, enter your own code, then set up and test ntfy before starting your shift.</p>`);
  renameSync(pending,FILE);
  console.log(`
  QR Doorbell · Cloudflare deployment
  Staff page    ${s.address}/desk
  Owner code    ${s.deskCode}   (keep private)
  Open desk-access.html to scan the staff sign-in link on your phone.
  All signs     print-all.html (one page per location)
  Single signs  ${files.join(", ")}

  Install ntfy and follow “Set up or test this phone”. Start a shift only
  on a tested phone. Scan a public sign with another device before posting.
  ${s.backupPhone ? "Public backup number · "+s.backupPhone : "No public backup number configured."}
  `);
}
