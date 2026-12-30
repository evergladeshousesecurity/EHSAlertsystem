import qrcode from "./qrcode.mjs";
import { readFileSync } from "node:fs";

const esc = s => s.replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const fonts = readFileSync(new URL("../src/visitor.html", import.meta.url), "utf8").match(/@font-face\{.*?\}/gs).join("\n");

export function qrSvg(text) {
  const qr = qrcode(0, "Q"); // survives about 25% damage or dirt
  qr.addData(text); qr.make();
  const n = qr.getModuleCount(), q = 4;
  let d = "";
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (qr.isDark(y, x)) d += `M${x + q} ${y + q}h1v1h-1z`;
  return `<svg class="qr" viewBox="0 0 ${n + 2 * q} ${n + 2 * q}" shape-rendering="crispEdges" role="img" aria-label="QR code"><path fill="#fff" d="M0 0h${n + 2 * q}v${n + 2 * q}H0z"/><path fill="#000" d="${d}"/></svg>`;
}

export function makeSign(name, link, backup="") {
  return makeBook([{name,link}],backup);
}

export function makeBook(doors,backup="") {
  const single=doors.length===1;
  const {name,link}=doors[0];
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${single?"Sign · "+esc(name):"Security · "+doors.length+" locations"}</title>
<style>
${fonts}
@page { size: letter portrait; margin: 0; }
* { box-sizing: border-box; margin: 0; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
html { background: #d9dde3; }
body { margin: 0; }
.paper { width: 8.5in; height: 11in; margin: 0 auto; padding: .5in; background: #fff; color: #0b3f94; font-family: "Barlow Semi Condensed", "Arial Narrow", sans-serif; }
.sign { height: 100%; padding: .11in; background: #0b3f94; border-radius: .5in; display: flex; flex-direction: column; text-align: center; }
header { color:#fff; padding:.17in .12in .24in; }
header p {font-size:52pt;font-weight:700;line-height:1;}
header .sub {font-size:24pt;font-weight:600;margin-top:.10in;}
header .sub span+span::before{content:" · ";color:#a8d4ff;}
.panel { flex:1; background:#fff; border-radius:0 0 .4in .4in; display:flex;flex-direction:column;align-items:center;justify-content:space-between;padding:0 .25in .16in; }
.qr { width:4.72in;height:4.72in; }
.tagged .qr { width:4.48in;height:4.48in; }
.do { width:100%; font-weight:600; font-size:22pt; line-height:1.19; color:#102443; margin-top:-.14in; }
.do p:first-child {font-weight:700;color:#0b3f94;font-size:25pt}
.do p+p {margin-top:.04in}
.tagged .do p {font-size:18pt}
.end {width:100%; display:flex;justify-content:space-between;align-items:center;gap:.14in;border-top:2px solid #c5d3e5;padding-top:.1in;text-align:left;font-size:16pt;font-weight:600;line-height:1.12}
.end .where {overflow-wrap:anywhere}
.end .sos {text-align:right;color:#84291d;font-size:14pt;white-space:nowrap}
.end .sos b {display:block;font-size:25pt;font-weight:700}
.tool { max-width: 8.5in; margin: 0 auto; padding: 18px; background: #fff; color: #000; font: 500 18px/1.45 "Barlow Semi Condensed", sans-serif; display: grid; gap: 10px; }
.tool code { font: 600 17px/1.4 ui-monospace, monospace; background: #eef2f8; padding: 8px 10px; overflow-wrap: anywhere; user-select: all; }
.tool button { justify-self: start; font: inherit; font-weight: 700; padding: 10px 18px; border: 0; border-radius: 8px; background: #0b3f94; color: #fff; cursor: pointer; }
.nfc { display: none; } .tagged .nfc { display: inline; } .tagged .normal {display:none}
@media screen { .paper+.paper {margin-top:16px} }
@media print { .tool { display:none } .paper+.paper {break-before:page} .paper {break-inside:avoid} }
</style></head>
<body><div class="tool"><b>${single?esc(name):doors.length+" location signs · one per page"}</b>
<label><input type="checkbox" id="tag"> Include NFC instructions on ${single?"this sign":"every sign"}</label>
${single?"<div>Link to write on the tag</div><code>"+esc(link)+"</code>":"<div>For individual NFC settings, open the separate sign files.</div>"}
<button type="button" id="print">${single?"Print this sign":"Print all signs"}</button></div>
${doors.map(({name,link})=>`<div class="paper"><div class="sign">
<header><p>Call security</p>
<p class="sub"><span lang="es">Llamar a seguridad</span><span lang="fr">Appeler la sécurité</span></p></header>
<div class="panel">${qrSvg(link)}
<div class="do">
<p><span class="normal">Scan the code and open the link.</span><span class="nfc">Scan the code or tap your phone here. Open the link.</span></p>
<p lang="es"><span class="normal">Escanee el código y abra el enlace.</span><span class="nfc">Escanee el código o acerque el teléfono. Abra el enlace.</span></p>
<p lang="fr"><span class="normal">Scannez le code et ouvrez le lien.</span><span class="nfc">Scannez le code ou approchez votre téléphone. Ouvrez le lien.</span></p>
</div>
<div class="end"><span class="where">${esc(name)}${backup ? "<br>Tel. "+esc(backup) : ""}</span>
<span class="sos">Emergency · <span lang="es">Emergencia</span> · <span lang="fr">Urgence</span><b>911</b></span></div></div>
</div></div>`).join("")}
<script>
document.getElementById("print").onclick = () => print();
document.getElementById("tag").onchange = e => document.body.classList.toggle("tagged", e.target.checked);
</script></body></html>
`;
}
