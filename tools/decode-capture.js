/**
 * tools/decode-capture.js — giải mã log batchexecute của Flow (flow.google.com) cho dễ đọc.
 * node tools/decode-capture.js <file.json> [rpc1,rpc2] > out.txt
 */
'use strict';
const fs = require('fs');
const file = process.argv[2];
const only = process.argv[3] ? process.argv[3].split(',') : null;
const { items } = JSON.parse(fs.readFileSync(file, 'utf8'));

function decodeReq(body) {
  if (!body) return null;
  const p = new URLSearchParams(body);
  const f = p.get('f.req');
  if (!f) return null;
  return JSON.parse(f)[0].map(([rpc, inner]) => ({ rpc, args: safe(inner) }));
}
function decodeRes(text) {
  if (!text) return null;
  const out = [];
  // dạng: )]}'\n\n<len>\n[["wrb.fr","rpc","<json>",...]]...
  for (const m of text.matchAll(/\[\["wrb\.fr","([^"]+)",("(?:[^"\\]|\\.)*"|null)/g)) {
    out.push({ rpc: m[1], data: m[2] === 'null' ? null : safe(JSON.parse(m[2])) });
  }
  return out.length ? out : text.slice(0, 500);
}
function safe(s) { try { return JSON.parse(s); } catch { return s; } }

for (const it of items) {
  if (!/batchexecute/.test(it.url)) continue;
  const rpcids = new URL(it.url).searchParams.get('rpcids');
  if (only && !only.includes(rpcids)) continue;
  console.log(`\n===== ${it.t} ${rpcids} (${it.status}) =====`);
  const short = (s) => s.replace(/"0cAF[\w-]{50,}"/g, '"<RECAPTCHA>"').replace(/"(VIDEO OBJECTIVE|[A-Z][^"]{300,})[^"]*"/g, '"<PROMPT>"');
  console.log('REQ:', short(JSON.stringify(decodeReq(it.reqBody))));
  console.log('RES:', short(JSON.stringify(decodeRes(it.resBody))).slice(0, 2500));
}
