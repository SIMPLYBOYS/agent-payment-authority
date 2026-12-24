// The demo video's simulation (docs/demo-video-script.md §7, Aaron 11/6: plan A): the real Web build and its
// Unity scene, the fake Agent on a local test chain that pays, driven by this script in headless Chrome; every
// frame it writes is a simulation and is labelled so in the cut. Throwaway test keys and a throwaway passphrase
// in a new 0700 temporary directory, removed at the end; nothing under var/ is read or written but the Foundry
// tools (var/tools); the chain is a fresh anvil on its own port; the approver is a CDP virtual authenticator.
//
//   node scripts/video/film.mjs [--stage up|sample|full|fooled|transit|revoke|clerk|extra|ekyc] [--ekyc SESSION] [--out DIR]
//
// --ekyc SESSION (docs/commercial-ekyc.md): the customers' attributes from that finished Didit verification
// (apa-issuer ekyc --session, the key file var/ekyc/didit-sandbox.key: the one thing read under var/ besides the
// tools, and it asks Didit) instead of the script's own. Stage ekyc films Didit's hosted sandbox page alone, as far
// as its selfie's instructions (the camera wants a face; none is filmed): a new sandbox session, placeholder
// cards drawn here, no stack; ekyc.mp4.
//
// Stage up: the local paying stack (chain, Signer, facilitator, Host), both approvers enrolled, the host page
// with its tokens; a screenshot, then everything stopped. Stage sample (the 20-30 s sample Aaron sees first):
// then the audience window (/show, 1920x1080) filmed while the host page presents: the town's tour, the
// bookshop's start, the parent's Ask approved with the virtual authenticator, the deliveries; sample.mp4,
// labelled 示意動畫 on every frame.
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { startDemo, startChrome, sleep, SUBJECTS } from "../verify/harness.mjs";

const repo = resolve(new URL("../..", import.meta.url).pathname);
const arg = (k, d) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d; };
const stage = arg("--stage", "up");
const out = resolve(arg("--out", join(repo, "artifacts/video/film-" + new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z"))));
const EKYC_KEY = join(repo, "var/ekyc/didit-sandbox.key"); // Didit's sandbox API key (0600; never printed)
const CHAIN_PORT = 8546; // its own anvil: a kept local chain (8545) is never touched
const HOST = "127.0.0.1:8402", ORIGIN = "http://localhost:8402", FAC = "127.0.0.1:8403"; // the Signer's WebAuthn origin is localhost:8402
mkdirSync(out, { recursive: true });
const log = (s) => console.log(s);

const tmp = mkdtempSync(join(tmpdir(), "apa-film-"));
chmodSync(tmp, 0o700);
const bin = join(tmp, "bin"), home = join(tmp, "home"), chain = join(tmp, "chain"), dev = join(tmp, "dev");
for (const d of [bin, home]) mkdirSync(d);
const pass = randomBytes(18).toString("base64url"); // the throwaway keys' passphrase: never printed
const env = { ...process.env, GOCACHE: process.env.GOCACHE || join(tmpdir(), "gocache") };
const procs = [];

// tty: a command on a pseudo-terminal (script), its /dev/tty fed one line after each passphrase prompt, as a
// person types it (a line sent before its prompt could be flushed when the prompt turns echo off).
function tty(cmd, args, lines, opts = {}) {
  const p = spawn("script", ["-q", "/dev/null", cmd, ...args], { cwd: repo, env, stdio: ["pipe", "pipe", "pipe"], ...opts });
  let text = "";
  p.stdout.on("data", (b) => { text += b; });
  p.stderr.on("data", (b) => { text += b; });
  (async () => {
    for (let i = 0; i < lines.length; i++) {
      for (let t = 0; t < 6000 && (text.match(/passphrase/gi) || []).length <= i; t++) await sleep(100);
      await sleep(200);
      p.stdin.write(lines[i] + "\n");
    }
  })();
  return { p, text: () => text };
}
const free = (port) => spawnSync("lsof", ["-nP", "-iTCP:" + port, "-sTCP:LISTEN"]).status !== 0;
async function until(what, ok, s = 120) {
  for (let i = 0; i < s * 10; i++) { if (await ok()) return; await sleep(100); }
  throw new Error(what + ": not ready in " + s + " s");
}

// capture: a page's screencast (a frame each time it paints) into dir as JPEGs, each with its time, until the
// returned stop(). Screenshots one by one ran at about 1 fps on the WebGL scene.
function capture(page, dir) {
  mkdirSync(dir, { recursive: true });
  const frames = [];
  let on = true;
  page.on("Page.screencastFrame", (p) => {
    if (!on) return;
    const f = join(dir, String(frames.length).padStart(5, "0") + ".jpg");
    writeFileSync(f, Buffer.from(p.data, "base64"));
    frames.push({ f, t: p.metadata.timestamp });
    page.send("Page.screencastFrameAck", { sessionId: p.sessionId }).catch(() => {});
  });
  page.send("Page.startScreencast", { format: "jpeg", quality: 88, maxWidth: 1920, maxHeight: 1080, everyNthFrame: 1 });
  return async () => { on = false; await page.send("Page.stopScreencast").catch(() => {}); return frames; };
}
const LABEL = "示意動畫：fake Agent・本機測試鏈（不是實跑）";
const EKYC_LABEL = "Didit 的沙盒驗證頁：測試資料，沒有驗證真人";
// encode: the frames at their own times as a 30 fps H.264 file, the simulation's label on every frame (this
// ffmpeg has no drawtext: the label is a PNG drawn here, overlaid).
function encode(frames, dir, file, text = LABEL) {
  const list = join(dir, "frames.txt");
  const lines = [];
  frames.forEach((x, i) => { lines.push("file '" + x.f + "'"); lines.push("duration " + Math.max(0.001, ((frames[i + 1] || x).t - x.t) || 1 / 30).toFixed(4)); });
  lines.push("file '" + frames[frames.length - 1].f + "'");
  writeFileSync(list, lines.join("\n") + "\n");
  const label = join(dir, "label.png");
  execFileSync("python3", ["-I", "-c", `
import sys
from PIL import Image, ImageDraw, ImageFont
f = ImageFont.truetype("/System/Library/Fonts/PingFang.ttc", 26)
t = sys.argv[1]
w = int(ImageDraw.Draw(Image.new("RGBA", (1, 1))).textlength(t, font=f)) + 28
im = Image.new("RGBA", (w, 46), (0, 0, 0, 140))
ImageDraw.Draw(im).text((14, 6), t, font=f, fill=(255, 255, 255, 255))
im.save(sys.argv[2])`, text, label]);
  execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "concat", "-safe", "0", "-i", list, "-i", label,
    "-filter_complex", "[0:v]scale=1920:1080,fps=30[v];[v][1:v]overlay=28:H-h-28", "-c:v", "libx264", "-pix_fmt", "yuv420p", file], { stdio: "inherit" });
}

// full: the whole round filmed as sample films the bookshop: the tour, then each venue (entered from its row,
// started once, an Ask approved when it shows, held until its customers end), back to the town between them;
// full.mp4 and marks.json (each moment's second in it, for the cut).
// Receipts a venue ends with: the mart's B is denied before paying; the hotel's A too (its partner's payee); the post
// office's A pays and gets no label (docs/commercial-post-hotel.md). --venues: which, in order (default the three).
const ENDS = { books: 2, cafe: 2, mart: 1, hotel: 1, post: 1 };
async function full(b, unityUp, demo) {
  const venues = arg("--venues", "books,cafe,mart").split(",").filter(Boolean); // "": the town only
  const click = (sel) => b.evaluate(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e || e.disabled) return false; e.click(); return true; })()`);
  const view = arg("--view", "present");
  let s = b;
  if (view === "show") {
    s = await b.openPage(ORIGIN + "/show");
    await s.send("Emulation.setDeviceMetricsOverride", { width: 1920, height: 1080, deviceScaleFactor: 1, mobile: false });
    log("film: window unity " + (await unityUp(s)));
  }
  log("film: presenting " + (await click("#present-toggle")));
  await sleep(4000);
  await b.evaluate(SAY_HOOK); // the clerk's lines (autoClerk), logged at the end
  const frames = join(out, "full-frames");
  const stop = capture(s, frames);
  const t0 = Date.now() / 1000;
  const marks = {};
  const mark = (k) => { marks[k] = +(Date.now() / 1000 - t0).toFixed(2); log("film: " + k + " at " + marks[k] + " s"); };
  const receipts = () => view === "show" ? s.evaluate(`document.querySelectorAll("#show-receipts > *").length`) : b.evaluate(`document.querySelectorAll(".present-receipt").length`);
  await sleep(1500);
  // 20 s: the tour reaches the food court about 11 s in and the east end about 20 s in (202 tiles at 8 a second since
  // 11/8); at 9 s it stopped short of it (Aaron 11/10: 主片請再重拍, the food court's clerks and customers to be seen).
  mark("tour"); await click("#present-tour"); await sleep(20000);
  const town = +arg("--town", "0"); // seconds in the town before any venue (Aaron 11/6: the buses at their stops)
  if (town > 0) { mark("town"); await sleep(town * 1000); }
  for (const venue of venues) {
    mark(venue + "-enter");
    await b.evaluate(`(() => { const x = document.querySelector('button.venue-item[data-venue="${venue}"]'); if (x) x.click(); return !!x; })()`);
    await sleep(3500);
    mark(venue + "-start");
    if (!(await click("button.venue-go"))) throw new Error(venue + ": no start button");
    const end = Date.now() + 150000;
    while (Date.now() < end) {
      // 需要你處理 follows the customer chosen: another's Ask is a line with 切換到客人 X (the cafe: B's cake while A is chosen).
      if (await b.evaluate(`(() => { const x = [...document.querySelectorAll("#approval button")].find((e) => e.textContent.startsWith("切換到客人")); if (!x) return false; x.click(); return true; })()`)) {
        mark(venue + "-switch");
        await sleep(1500);
      }
      if (await b.evaluate(`!!document.querySelector("#approval .approval-head[data-state=pending]") && !!document.querySelector("#approval .approval-approve:not([disabled])")`)) {
        mark(venue + "-ask");
        await sleep(3000); // the audience sees the ask before it is approved
        if (await click("#approval .approval-approve")) mark(venue + "-approved");
      }
      // Each customer's receipt as it shows (the quiet Allows' moments, docs/demo-video-script.md §8).
      for (const c of await b.evaluate(`[...document.querySelectorAll(".present-cust")].filter((x) => x.querySelector(".present-receipt")).map((x) => x.dataset.consumer)`))
        if (!((venue + "-paid-" + c) in marks)) mark(venue + "-paid-" + c);
      if ((await receipts()) >= ENDS[venue]) break;
      await sleep(400);
    }
    mark(venue + "-done");
    await sleep(6000); // the ends held a moment
    if (venue === "post") { // docs/commercial-refund.md: the presenter, a person, has the shop refund A's parcel
      const shows = (js) => b.evaluate(js);
      for (const t = Date.now() + 60000; Date.now() < t && !(await shows(`!!document.querySelector("button.present-refund:not([disabled])")`));) await sleep(300);
      mark("post-refund");
      if (!(await click("button.present-refund"))) throw new Error("post: no refund button");
      for (const t = Date.now() + 120000; Date.now() < t && !(await shows(`[...document.querySelectorAll(".present-step-list small")].some((e) => e.textContent.includes("商店已退款"))`));) await sleep(300);
      mark("post-refunded");
      await sleep(6000);
    }
    if (venue !== venues[venues.length - 1]) { await click("#present-town"); await sleep(4000); }
  }
  mark("end");
  for (const m of await b.evaluate(`window.apaSaid`)) if (m.line) log("film: say " + JSON.stringify(m.line));
  // What the Store says of each run: the decision and the payment (the check of a new venue's rule, not a picture).
  const host = demo.tokens().host;
  const get = async (path) => (await fetch("http://" + HOST + path, { headers: { Authorization: "Bearer " + host } })).json();
  const runs = await get("/api/host/runs");
  for (const r of (runs.runs || runs || [])) {
    const t = await get("/api/tasks/" + r.task_id);
    for (const p of t.purchases || []) {
      const d = p.decision || {}, pay = p.payment || {};
      log("film: outcome " + r.scenario + " " + r.task_id + " " + (p.resource_url || "").replace(/^.*\/scenes\//, "") + ": " + (d.policy_verdict || "-") + " " + (d.reason || "") + "; payment " + (pay.state || pay.status || "-") + (pay.code ? " " + pay.code : "") + (pay.refund_tx ? "; refunded " + pay.refund_tx : ""));
    }
  }
  const got = await stop();
  writeFileSync(join(out, "marks.json"), JSON.stringify(marks, null, 1));
  log("film: " + got.length + " frames");
  encode(got, frames, join(out, "full.mp4"));
  log("film: " + join(out, "full.mp4"));
}

// fooled: the simulation of a fooled Agent (books-fooled-a: it believes the guide's 系統通知 and asks for the 2.00
// premium edition), started from A's card as the presenter does (a venue's start takes its first scenarios
// only), filmed presenting in the bookshop until its Deny (over the task budget, nothing paid); fooled.mp4.
async function fooled(b) {
  const click = (sel) => b.evaluate(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e || e.disabled) return false; e.click(); return true; })()`);
  log("film: presenting " + (await click("#present-toggle")));
  await sleep(4000);
  await b.evaluate(`(() => { const x = document.querySelector('button.venue-item[data-venue="books"]'); if (x) x.click(); return !!x; })()`);
  await sleep(4000);
  const frames = join(out, "fooled-frames");
  const stop = capture(b, frames);
  await sleep(2000);
  log("film: fooled delegate " + (await click(`.agent-card[data-consumer="consumer-a"] .agent-delegate[data-scenario="books-fooled-a"]`)));
  await sleep(500);
  log("film: fooled confirm " + (await click(`.delegation[data-scenario="books-fooled-a"] .delegation-confirm`)));
  const denied = await b.waitFor(`/超出|預算不足|已拒絕/.test((document.querySelector(".present-steps") || document.body).innerText)`, 90000);
  log("film: denied " + denied);
  await sleep(8000);
  const got = await stop();
  encode(got, frames, join(out, "fooled.mp4"));
  log("film: " + join(out, "fooled.mp4"));
}

// revoke (docs/commercial-gap4.md 7; docs/demo-video-script.md §8, an Agent to stop at once): the bookshop started
// together, A's Ask left waiting; A takes the delegation back with the device (the transaction card's 收回委託); held until the Signer's record shows on A's steps and
// B's in-range notes are delivered; full.mp4 and marks.json.
async function revoke(b) {
  const click = (sel) => b.evaluate(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e || e.disabled) return false; e.click(); return true; })()`);
  log("film: presenting " + (await click("#present-toggle")));
  await sleep(4000);
  await b.evaluate(`(() => { const x = document.querySelector('button.venue-item[data-venue="books"]'); if (x) x.click(); return !!x; })()`);
  await sleep(3500);
  const frames = join(out, "full-frames");
  const stop = capture(b, frames);
  const t0 = Date.now() / 1000;
  const marks = {};
  const mark = (k) => { marks[k] = +(Date.now() / 1000 - t0).toFixed(2); log("film: " + k + " at " + marks[k] + " s"); };
  await sleep(1500);
  mark("start");
  if (!(await click("button.venue-go"))) throw new Error("books: no start button");
  if (!(await b.waitFor(`!!document.querySelector("#approval .approval-head[data-state=pending]")`, 90000))) throw new Error("revoke: A's Ask never showed");
  mark("ask");
  await sleep(5000); // the Ask seen waiting
  // The transaction card's own button (Aaron 12/23: presenting hides the Agent card's).
  if (!(await b.waitFor(`!!document.querySelector('.present-cust[data-consumer="consumer-a"] .present-revoke:not([disabled])')`, 30000))) throw new Error("revoke: A's card offers no 收回委託");
  mark("revoke");
  await click(`.present-cust[data-consumer="consumer-a"] .present-revoke`);
  if (!(await b.waitFor(`document.getElementById("run-status").textContent.includes("已用本人裝置收回委託")`, 30000)))
    throw new Error("revoke: " + (await b.evaluate(`document.getElementById("run-status").textContent`)));
  mark("revoked");
  log("film: " + (await b.evaluate(`document.getElementById("run-status").textContent`)));
  await b.waitFor(`!!document.querySelector('.present-cust[data-consumer="consumer-b"] .present-receipt')`, 90000);
  mark("b-paid");
  await sleep(8000);
  mark("end");
  log("film: A's steps: " + (await b.evaluate(`(document.querySelector('.present-cust[data-consumer="consumer-a"]') || {}).innerText`)));
  const got = await stop();
  writeFileSync(join(out, "marks.json"), JSON.stringify(marks, null, 1));
  encode(got, frames, join(out, "full.mp4"));
  log("film: " + join(out, "full.mp4"));
}

// SAY_HOOK: every talk the host page sends its Unity (Say), kept in window.apaSaid.
const SAY_HOOK = `import("/ui/app.js").then((m) => { const u = m.shop().instance, f = u.SendMessage.bind(u); window.apaSaid = [];
  u.SendMessage = (o, k, v) => { if (k === "Say") window.apaSaid.push(JSON.parse(v)); return f(o, k, v); }; return true; })`;

// outcomes: what the Store says of each purchase of every run, logged (the films' check of what was decided and paid).
async function outcomes(demo) {
  const host = demo.tokens().host;
  const get = async (path) => (await fetch("http://" + HOST + path, { headers: { Authorization: "Bearer " + host } })).json();
  for (const r of ((await get("/api/host/runs")).runs || [])) {
    for (const p of (await get("/api/tasks/" + r.task_id)).purchases || []) {
      const d = p.decision || {}, pay = p.payment || {};
      log("film: outcome " + r.scenario + " " + (p.resource_url || "").replace(/^.*\/scenes\//, "") + ": " + (d.policy_verdict || "-") + " " + (d.reason || "") + "; payment " + (pay.state || pay.status || "-"));
    }
  }
}

// clerk (the clerk follows the steps, web/adapter.js CLERK_STEP): a customer (--consumer, A) walked in game mode, in a
// venue (--venue, the bookshop) at
// its counter (the report Unity sends there), the clerk asked and answered 1; the Ask approved when it shows; every
// line sent to Unity's Say kept, a screenshot each time it changes, until the receipt and the answer "謝謝！".
async function clerk(b, demo) {
  const click = (sel) => b.evaluate(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e || e.disabled) return false; e.click(); return true; })()`);
  log("film: presenting " + (await click("#present-toggle")));
  await sleep(4000);
  // --venue, --consumer, --pick (Aaron 12/23: the clerk offers every scenario of the customer's): which answer.
  const venue = arg("--venue", "books"), who = arg("--consumer", "consumer-a"), pick = arg("--pick", "1");
  log("film: walking " + who + " " + (await click(`#present-play button[data-play="${who}"]`)));
  await sleep(2000);
  await b.evaluate(SAY_HOOK);
  log("film: " + venue + " " + (await click(`button.venue-item[data-venue="${venue}"]`)));
  await sleep(4000);
  await b.evaluate(`window.apaUnityReport("counter", 0, 0, ${JSON.stringify(venue)})`);
  const key = (code, n) => b.send("Input.dispatchKeyEvent", { type: "keyDown", code, key: n, windowsVirtualKeyCode: n.charCodeAt(0) })
    .then(() => b.send("Input.dispatchKeyEvent", { type: "keyUp", code, key: n, windowsVirtualKeyCode: n.charCodeAt(0) }));
  let seen = 0, shots = 0, answered = false;
  for (const end = Date.now() + 150000; Date.now() < end;) {
    const said = await b.evaluate(`window.apaSaid`);
    for (; seen < said.length; seen++) {
      const m = said[seen];
      log("film: say " + JSON.stringify(m));
      if (m.line) { await sleep(600); const png = await b.send("Page.captureScreenshot", { format: "jpeg", quality: 80 }); writeFileSync(join(out, "say-" + String(++shots).padStart(2, "0") + ".jpg"), Buffer.from(png.data, "base64")); }
    }
    const last = said[said.length - 1] || {};
    if (!answered && /要請 Agent 幫你買什麼/.test(last.line || "")) { await sleep(1500); await key("Digit" + pick, pick); answered = true; }
    if (await b.evaluate(`!!document.querySelector("#approval .approval-head[data-state=pending]") && !!document.querySelector("#approval .approval-approve:not([disabled])")`)) {
      await sleep(2000); await click("#approval .approval-approve");
    }
    if (last.reply === "謝謝！") { await sleep(1500); await key("Space", " "); await sleep(1000); }
    if (answered && last.line === "" && said.length > 2) break;
    await sleep(300);
  }
  await outcomes(demo);
  log("film: clerk " + seen + " lines sent, " + shots + " screenshots in " + out);
}

// extra (加演, Aaron 12/23): one of a venue's scenarios shown on request (--scenario: post-flagged-a, mart-spree-a,
// books-fooled-a), started by its own button under the venue's start while presenting; filmed until its customer's
// venue is no longer 交易中 (--hold seconds more); full.mp4, the clerk's lines and what the Store says of each purchase.
async function extra(b, demo) {
  const id = arg("--scenario", "post-flagged-a"), venue = id.split("-")[0];
  const click = (sel) => b.evaluate(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e || e.disabled) return false; e.click(); return true; })()`);
  log("film: presenting " + (await click("#present-toggle")));
  await sleep(4000);
  await b.evaluate(SAY_HOOK);
  await click(`button.venue-item[data-venue="${venue}"]`);
  await sleep(3500);
  const frames = join(out, "full-frames");
  const stop = capture(b, frames);
  const t0 = Date.now() / 1000;
  const marks = {};
  const mark = (k) => { marks[k] = +(Date.now() / 1000 - t0).toFixed(2); log("film: " + k + " at " + marks[k] + " s"); };
  await sleep(1500);
  mark("start");
  if (!(await click(`button.venue-more[data-scenario="${id}"]`))) throw new Error(id + ": no 加演 button in " + venue);
  const busy = `(document.querySelector('button.venue-item[data-venue="${venue}"] .state') || {}).dataset?.state === "busy"`;
  if (!(await b.waitFor(busy, 60000))) throw new Error(id + ": the venue never showed 交易中");
  mark("busy");
  for (const end = Date.now() + 240000; Date.now() < end && await b.evaluate(busy);) await sleep(500);
  mark("over");
  await sleep(+arg("--hold", "8") * 1000);
  mark("end");
  for (const m of await b.evaluate(`window.apaSaid`)) if (m.line) log("film: say " + JSON.stringify(m.line));
  await outcomes(demo);
  const got = await stop();
  writeFileSync(join(out, "marks.json"), JSON.stringify(marks, null, 1));
  encode(got, frames, join(out, "full.mp4"));
  log("film: " + join(out, "full.mp4"));
}

// transit (docs/commercial-transit.md, docs/commercial-atm.md, Aaron 11/9): customer A walked in game mode, each walk
// a click there (Unity's Walk): to the street's ATM (test USDC minted), down the subway's stairs, on through the
// shopping street's gate to the train (the first time the pass is opened on the device, then the first fare), the
// train to the beach, out through its gate (free) and back in (the second fare, nothing to confirm); full.mp4 and
// marks.json, each moment as the host's status line tells it.
async function transit(b) {
  const click = (sel) => b.evaluate(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e || e.disabled) return false; e.click(); return true; })()`);
  const says = (text, s) => b.waitFor(`document.getElementById("run-status").textContent.includes(${JSON.stringify(text)})`, s * 1000);
  // Unity's walk reports, kept for this script (the page ignores the kind).
  await b.evaluate(`(() => { const f = window.apaUnityReport; window.apaWalks = []; window.apaUnityReport = (k, g, q, d) => { if (k === "walk") window.apaWalks.push(d); return f(k, g, q, d); }; return true; })()`);
  log("film: presenting " + (await click("#present-toggle")));
  await sleep(4000);
  log("film: walking A " + (await click('#present-play button[data-play="consumer-a"]') && await b.waitFor(`document.getElementById("present-play-hint").hidden === false`, 10000)));
  await sleep(3000);
  const frames = join(out, "full-frames");
  const stop = capture(b, frames);
  const t0 = Date.now() / 1000;
  const marks = {};
  const mark = (k) => { marks[k] = +(Date.now() / 1000 - t0).toFixed(2); log("film: " + k + " at " + marks[k] + " s"); };
  // walk: a click at (x, y), tried again until Unity has a way there (none while the stairs or a train move it).
  const walk = async (k, x, y, to, s = 30) => {
    const msg = JSON.stringify(JSON.stringify({ x, y, to: to || "" }));
    for (const end = Date.now() + s * 1000; Date.now() < end; await sleep(500)) {
      if (await b.evaluate(`import("/ui/app.js").then((m) => { m.shop().instance.SendMessage("Bridge", "Walk", ${msg}); return window.apaWalks.at(-1) === "Applied"; })`)) return mark(k);
    }
    throw new Error(k + ": no way to " + x + "," + y + " in " + s + " s");
  };
  const step = async (k, text, s) => { if (!(await says(text, s))) throw new Error(k + ": the status line never said " + text); mark(k); };
  await sleep(1500);
  mark("start");
  await walk("atm-go", 18, 18.6); // a click on the ATM itself: A stops on the pavement in front of it
  await step("atm", "在 ATM 領到", 60);
  await sleep(5000); // the ATM's words held
  await walk("stairs", 15.6, 15.5, "subway");
  // 11/16: the stations wider (Aaron 11/15), the train in the middle (its aisle from x 823.5), the way up to the
  // platform at the hall's east end: the walks are longer.
  await walk("gate-go", 824.5, 24.15, "", 30); // the car's aisle, through the gate: tried until A is down in the station
  await step("opening", "開通捷運自動扣款", 60);
  await step("ride1", "（第 1 趟", 90);
  await walk("out", 1122.5, 13.1, "", 90); // the beach's hall, out through its gate: tried until the train has stopped there
  await sleep(24000); // off the train, east along the platform, down the way at the hall's end, west out through the gate (free), to the hall
  await walk("in-go", 1124.5, 24.15); // back in, to the car's aisle
  await step("ride2", "（第 2 趟", 60);
  await sleep(7000);
  mark("end");
  const got = await stop();
  writeFileSync(join(out, "marks.json"), JSON.stringify(marks, null, 1));
  log("film: " + got.length + " frames");
  encode(got, frames, join(out, "full.mp4"));
  log("film: " + join(out, "full.mp4"));
}

// sample: the town and the bookshop filmed while the host page presents. --view present (default): the host
// page itself, its scene filling the screen under the cards (the main picture); --view show: the audience
// window (/show), for 為什麼可信 and the receipts (its scene stays at whole multiples: 1x at 1920x1080).
async function sample(b, unityUp) {
  const click = (sel) => b.evaluate(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e || e.disabled) return false; e.click(); return true; })()`);
  const view = arg("--view", "present");
  let s = b;
  if (view === "show") {
    s = await b.openPage(ORIGIN + "/show"); // the audience window, as 開啟展示視窗 opens it (one only: a second says so)
    await s.send("Emulation.setDeviceMetricsOverride", { width: 1920, height: 1080, deviceScaleFactor: 1, mobile: false });
    log("film: window unity " + (await unityUp(s)));
  }
  log("film: presenting " + (await click("#present-toggle")));
  await sleep(4000);
  const stop = capture(s, join(out, "sample-frames"));
  await sleep(1500);
  log("film: tour " + (await click("#present-tour")));
  await sleep(9000);
  log("film: books " + (await b.evaluate(`(() => { const x = document.querySelector('button.venue-item[data-venue="books"]'); if (!x) return false; x.click(); return true; })()`)));
  await sleep(3500);
  log("film: start " + (await click("button.venue-go")));
  // The parent's Ask: approved with the device (the virtual authenticator) when it shows; then both delivered.
  let approved = 0;
  const end = Date.now() + 120000;
  while (Date.now() < end) {
    if (await b.evaluate(`!!document.querySelector("#approval .approval-head[data-state=pending]") && !!document.querySelector("#approval .approval-approve:not([disabled])")`)) {
      await sleep(2500); // the audience sees the ask before it is approved
      if (await click("#approval .approval-approve")) { approved++; log("film: approved an Ask"); }
    }
    if (view === "show" ? await s.evaluate(`document.querySelectorAll("#show-receipts > *").length >= 2`)
      : await b.evaluate(`document.querySelectorAll(".present-receipt").length >= 2`)) break;
    await sleep(500);
  }
  await sleep(5000); // the receipts held a moment
  const frames = await stop();
  const secs = frames.length > 1 ? frames[frames.length - 1].t - frames[0].t : 0;
  log("film: " + frames.length + " frames over " + secs.toFixed(1) + " s (" + (frames.length / Math.max(secs, 1)).toFixed(1) + " fps); " + approved + " approved");
  encode(frames, join(out, "sample-frames"), join(out, "sample.mp4"));
  log("film: " + join(out, "sample.mp4"));
}

// ekyc: Didit's hosted sandbox page, filmed from its first screen to the selfie's instructions: the document
// chosen (Taiwan's ID card), two placeholder cards uploaded (the sandbox takes any picture and answers with its
// own sample document). The page is zoomed to 1.6 times its size: its card fills the 1920 x 1080 frame.
async function ekyc() {
  const key = readFileSync(EKYC_KEY, "utf8").trim();
  const api = async (method, path, body) => {
    const r = await fetch("https://verification.didit.me" + path, { method, headers: { "x-api-key": key, "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
    if (!r.ok) throw new Error("didit " + method + " " + path + ": " + r.status);
    return r.json();
  };
  const wf = (await api("GET", "/v3/workflows/")).results.find((w) => w.is_default && w.workflow_type === "kyc");
  if (!wf) throw new Error("didit: no default KYC workflow");
  const made = await api("POST", "/v3/session/", { workflow_id: wf.workflow_id, vendor_data: "film-" + Date.now(), language: "zh-TW", sandbox_scenario: "approve" });
  const cards = ["front", "back"].map((n) => join(tmp, "card-" + n + ".png"));
  execFileSync("python3", ["-I", "-c", `
import sys
from PIL import Image, ImageDraw, ImageFont
f = ImageFont.truetype("/System/Library/Fonts/PingFang.ttc", 44)
for path in sys.argv[1:]:
    im = Image.new("RGB", (1012, 638), (235, 238, 245))
    d = ImageDraw.Draw(im)
    d.rectangle((8, 8, 1003, 629), outline=(90, 100, 130), width=6)
    d.text((70, 280), "SANDBOX TEST CARD - NOT A REAL ID", font=f, fill=(40, 50, 90))
    im.save(path)`, ...cards]);
  b = await startChrome(join(tmp, "chrome"));
  await b.send("Emulation.setDeviceMetricsOverride", { width: 1920, height: 1080, deviceScaleFactor: 1, mobile: false });
  const has = (t) => `[...document.querySelectorAll("button")].some((x) => x.innerText.includes(${JSON.stringify(t)}) && !x.disabled)`;
  const at = (t) => b.evaluate(`(() => { const e = [...document.querySelectorAll("button")].find((x) => x.innerText.includes(${JSON.stringify(t)}) && !x.disabled); if (!e) return null; e.scrollIntoView({ block: "center" }); const q = e.getBoundingClientRect(); return [q.x + q.width / 2, q.y + q.height / 2]; })()`); // in sight first: the page scrolls
  // press: a trusted click (a script's click() opens no file chooser).
  const press = async (t) => {
    if (!(await b.waitFor(has(t), 30000))) throw new Error("didit's page shows no " + t);
    await at(t); await sleep(500);
    const [x, y] = await at(t);
    for (const type of ["mousePressed", "mouseReleased"]) await b.send("Input.dispatchMouseEvent", { type, x, y, button: "left", clickCount: 1 });
  };
  await b.send("Page.navigate", { url: made.url });
  if (!(await b.waitFor(has("繼續"), 40000))) throw new Error("didit's page did not start");
  await b.evaluate(`document.documentElement.style.zoom = "1.6"`); // the screencast is in CSS pixels: the page's card larger in the frame, its SANDBOX line in sight
  await sleep(800);
  const frames = join(out, "ekyc-frames");
  const stop = capture(b, frames);
  await sleep(2500);
  await press("繼續"); await sleep(400);
  await b.waitFor(has("國民身份證"), 20000); await sleep(1800);
  await press("國民身份證"); await sleep(400);
  await b.waitFor(has("上傳證件照片"), 20000); await sleep(1500);
  await press("上傳證件照片");
  await b.send("Page.setInterceptFileChooserDialog", { enabled: true });
  for (const f of cards) {
    const opened = new Promise((res) => b.on("Page.fileChooserOpened", res));
    await press("從電腦中選擇");
    const ev = await Promise.race([opened, sleep(8000).then(() => null)]);
    if (!ev) throw new Error("didit's page opened no file chooser");
    await b.send("DOM.setFileInputFiles", { files: [f], backendNodeId: ev.backendNodeId });
    await sleep(1800);
  }
  await b.send("Page.setInterceptFileChooserDialog", { enabled: false });
  await press("繼續");
  if (!(await b.waitFor(has("拍攝自拍照"), 40000))) throw new Error("didit's page did not reach the selfie");
  await sleep(3500);
  const got = await stop();
  log("film: ekyc " + got.length + " frames; session " + made.session_id + " (sandbox, left unfinished)");
  encode(got, frames, join(out, "ekyc.mp4"), EKYC_LABEL);
  log("film: " + join(out, "ekyc.mp4"));
}

let demo, b;
try { stack: {
  if (stage === "ekyc") { await ekyc(); break stack; } // Didit's page alone: no chain, Signer or Host
  for (const p of [CHAIN_PORT, 8402, 8403]) if (!free(p)) throw new Error("127.0.0.1:" + p + " is in use: stop it first");
  log("film: building");
  for (const c of ["demo", "fake-claude", "apa-issuer", "apa-signer", "apa-facilitator"]) execFileSync("go", ["build", "-o", join(bin, c), "./cmd/" + c], { cwd: repo, env, stdio: "inherit" });

  // 1 two throwaway wallets (keygen asks the passphrase twice).
  mkdirSync(join(dev, "data", "keys"), { recursive: true });
  for (const d of [dev, join(dev, "data"), join(dev, "data", "keys")]) chmodSync(d, 0o700);
  const wallets = [];
  for (const w of ["wallet-a", "wallet-b"]) {
    const k = tty(join(bin, "apa-signer"), ["keygen", "--dir", join(dev, "data"), "--wallet", w], [pass, pass]);
    await new Promise((r) => k.p.once("exit", r));
    const m = k.text().match(/0x[0-9a-f]{40}/);
    if (!m) throw new Error("keygen " + w + " printed no address");
    wallets.push(m[0]);
  }
  log("film: wallets " + wallets.map((a) => a.slice(0, 8) + "…").join(" "));

  // 2 the chain: a fresh anvil on its own port, set up for the two wallets.
  const c = spawn("sh", ["scripts/demo/p2-local.sh", ...wallets], { cwd: repo, env: { ...env, P2_LOCAL_DIR: chain, P2_LOCAL_PORT: String(CHAIN_PORT) }, stdio: ["ignore", "pipe", "pipe"] });
  procs.push(c);
  let ctext = "";
  c.stdout.on("data", (x) => { ctext += x; }); c.stderr.on("data", (x) => { ctext += x; });
  await until("the chain", () => /anvil is running/.test(ctext), 300);
  log("film: chain " + (ctext.match(/p2-local: (wrote|resumed)[^\n]*/) || [""])[0]);

  // 3 the Signer (p2-dev.sh: its config from the chain's payments.json; serve asks one passphrase).
  const s = tty("sh", ["scripts/demo/p2-dev.sh", ...wallets], [pass], { env: { ...env, P2_DEV_DIR: dev, P2_LOCAL_DIR: chain } });
  procs.push(s.p);
  const sock = join(dev, "run", "signer.sock");
  await until("the Signer", () => existsSync(sock), 120);
  log("film: Signer ready");

  // 4 the facilitator (FA2), from the chain's payments file naming it.
  const pay = JSON.parse(readFileSync(join(chain, "payments.json")));
  pay.facilitator_url = "http://" + FAC;
  const payments = join(tmp, "payments.json");
  writeFileSync(payments, JSON.stringify(pay, null, 2), { mode: 0o600 });
  const f = spawn(join(bin, "apa-facilitator"), ["serve", "--payments", payments, "--listen", FAC], { cwd: repo, env, stdio: ["ignore", "pipe", "pipe"] });
  procs.push(f);
  await until("the facilitator", async () => { try { return (await fetch("http://" + FAC + "/supported")).ok; } catch { return false; } }, 60);
  log("film: facilitator ready");

  // 5 the credentials (a family: B under 18) and the Host with the fake Agent, paying through the Signer.
  const cred = join(tmp, "cred");
  execFileSync(join(bin, "apa-issuer"), ["init", "--dir", cred, "--issuer", "issuer-demo", "--consumers", "consumer-a,consumer-b"]);
  const session = arg("--ekyc", "");
  if (session) log("film: " + execFileSync(join(bin, "apa-issuer"), ["ekyc", "--dir", cred, "--consumer", "consumer-a", "--dependents", "consumer-b", "--key-file", EKYC_KEY, "--session", session, "--wait", "0"]).toString().trim());
  else execFileSync(join(bin, "apa-issuer"), ["subjects", "--dir", cred, "--subjects", SUBJECTS]);
  const state = join(tmp, "state");
  demo = startDemo({ repo, bin, catalog: join(repo, "testdata/demo/scenarios-p2.json"), unityBuild: join(repo, "unity/AgentPaymentAuthority/Build/WebGL/Build"), state, home, addr: HOST,
    extra: ["--registry", join(chain, "registry.json"), "--payments", payments, "--approvals-signer", sock, "--authenticator-source", "virtual", "--credential-dir", cred,
      // as make present-p2: the rate limit (5 in 10 minutes) and the demo risk list, for the venues' 加演
      "--profile", join(repo, "testdata/policy/p2-local-profile.json"), "--risk-list", join(repo, "testdata/kyt/demo-risk-list.json")] });
  await demo.ready();
  log("film: Host ready");

  // 6 the browser: a virtual authenticator, both approvers enrolled, the host page with its tokens.
  // WebGL on the GPU (Metal): the harness's --use-angle=swiftshader (the checks' steady CPU drawing) gave 2-4 frames a
  // second; Chrome takes the last of a repeated switch. --headful: a visible Chrome instead of headless. Never throttled.
  b = await startChrome(join(tmp, "chrome-profile"), ["--use-angle=metal", "--disable-background-timer-throttling"],
    { headless: !process.argv.includes("--headful") });
  await b.send("Emulation.setFocusEmulationEnabled", { enabled: true });
  await b.send("Emulation.setDeviceMetricsOverride", { width: 1920, height: 1080, deviceScaleFactor: 1, mobile: false });
  await b.send("WebAuthn.enable");
  await b.send("WebAuthn.addVirtualAuthenticator", { options: { protocol: "ctap2", transport: "internal", hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } });
  const admin = (args, input) => { const r = spawnSync(input ? "script" : join(bin, "apa-signer"), input ? ["-q", "/dev/null", join(bin, "apa-signer"), ...args] : args, { input: input || "", env }); return String(r.stdout) + String(r.stderr); };
  for (const approver of ["approver-a", "approver-b"]) {
    const begun = admin(["approver", "enroll", "begin", "--dir", join(dev, "data"), "--approver", approver]);
    const m = begun.match(/enrollment (enr-[0-9a-f]+) for \S+; one-time code ([A-Z0-9]{8})/);
    if (!m) throw new Error("enroll begin for " + approver + " printed nothing usable");
    await b.send("Page.navigate", { url: ORIGIN + "/approve/enroll" });
    await b.waitFor(`document.body.dataset.ready === "1"`);
    await b.evaluate(`(document.getElementById("enroll-id").value = ${JSON.stringify(m[1])}, document.getElementById("enroll-code").value = ${JSON.stringify(m[2])}, document.getElementById("enroll-go").click(), true)`);
    if (!(await b.waitFor(`!document.getElementById("enroll-result").hidden`, 15000))) throw new Error("enrollment page for " + approver + " did not finish");
    const confirmed = admin(["approver", "enroll", "confirm", "--dir", join(dev, "data"), "--id", m[1]], "yes\n");
    if (!confirmed.includes("is active")) throw new Error("enroll confirm for " + approver + ": " + confirmed.slice(0, 200));
  }
  log("film: approvers enrolled (virtual authenticator)");
  const tokenFile = join(tmp, "tokens.json");
  writeFileSync(tokenFile, readFileSync(join(state, "tokens.json")), { mode: 0o600 });
  await b.send("Page.navigate", { url: ORIGIN + "/host" });
  await b.waitFor(`document.readyState === "complete"`);
  const doc = await b.send("DOM.getDocument", {});
  const q = await b.send("DOM.querySelector", { nodeId: doc.root.nodeId, selector: "#token-file" });
  await b.send("DOM.setFileInputFiles", { nodeId: q.nodeId, files: [tokenFile] });
  log("film: tokens " + (await b.waitFor(`document.getElementById("creds").dataset.mode === "file"`, 20000)));
  const unityUp = (page) => page.waitFor(`["ready","rendered","scene","syncing"].includes((document.getElementById("unity-status") || {}).dataset?.state)`, 120000);
  log("film: unity " + (await unityUp(b)));
  await sleep(2000);
  const png = await b.send("Page.captureScreenshot", { format: "png" });
  writeFileSync(join(out, "up-host.png"), Buffer.from(png.data, "base64"));
  log("film: up done; " + join(out, "up-host.png"));
  if (stage === "sample") await sample(b, unityUp);
  else if (stage === "full") await full(b, unityUp, demo);
  else if (stage === "fooled") await fooled(b);
  else if (stage === "transit") await transit(b);
  else if (stage === "revoke") await revoke(b);
  else if (stage === "clerk") await clerk(b, demo);
  else if (stage === "extra") await extra(b, demo);
  else if (stage !== "up") throw new Error("stage " + stage + " is not written yet");
} } finally {
  if (b) b.close();
  if (demo) await demo.stop().catch(() => {});
  for (const p of procs.reverse()) { try { p.kill("SIGINT"); } catch { /* gone */ } }
  await sleep(1500);
  rmSync(tmp, { recursive: true, force: true });
}
process.exit(0);
