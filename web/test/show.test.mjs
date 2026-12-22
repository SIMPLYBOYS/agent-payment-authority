// Tests of the audience window (docs/commercial-gap2.md): each customer's
// five steps in plain words, and the host page's link to the window.
// Run: node --test web/test/show.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import * as A from "../adapter.js";
import { createRelay, listen } from "../showlink.js";

let n = 0;
const ev = (seq, type, extra = {}) => ({ event_id: "e" + n++, event_type: type, sequence: seq, evidence_mode: "fixture", source: "host", observed_at: 1790726450 + seq, purchase_order_id: "po-1", ...extra });
const decided = (verdict, reason) => ev(3, "POLICY_DECIDED", { decision: { version: A.V1, policy_verdict: verdict, reason, approval_status: "", payment_status: "" } });
const base = (verdict, reason) => [ev(1, "TASK_STARTED", { purchase_order_id: "" }), ev(2, "PURCHASE_PROPOSED"), decided(verdict, reason)];
const snap = (events, { cap = "base_sepolia", purchase = {} } = {}) => ({
  task: { task_id: "t-1", consumer_id: "consumer-a", status: "running", as_of_sequence: events.length, served_at: 1790726470, contract_version: A.V1, payment_capability: cap,
    purchases: [{ purchase_order_id: "po-1", amount: "500000", ...purchase }] }, events });
const DLG = { task_budget: "5000000", allow_max: "100000" };
const steps = (m) => m.steps.map((s) => s.state).join(" ");
const texts = (m) => m.steps.map((s) => s.text);
const pay = (seq, type) => ev(seq, type);
const paid = [pay(4, "PAYMENT_REQUESTED"), pay(5, "BUDGET_RESERVED"), pay(6, "PAYMENT_SIGNED"), pay(7, "PAYMENT_SUBMITTED"), pay(8, "PAYMENT_SETTLED"), pay(9, "RESOURCE_DELIVERED"), pay(10, "RECEIPT_ISSUED")];

test("an Allow paid and delivered: five steps done, in plain words", () => {
  const m = A.showCustomer("consumer-a", snap([...base("Allow", "WITHIN_ALLOW_MAX"), ...paid]), DLG, { authenticator: "device" });
  assert.equal(m.name, "客人 A");
  assert.equal(steps(m), "done done done done done");
  assert.deepEqual(texts(m), ["客人交代 Agent：預算 5.00 USDC，超過 0.10 USDC 要問本人", "Agent 選好商品，報價 0.50 USDC", "在委託範圍內，自動放行",
    "已付款：預留與付款，兩筆鏈上交易", "已交付，附收據"]);
  assert.equal(m.caption, "客人 A・交付：已交付，附收據");
  assert.equal(m.amount, "0.50 USDC");
  assert.ok(!/[A-Z_]{6,}|500000/.test(JSON.stringify(m)), "no code and no base units for the audience");
});

test("step 1 says who confirmed the delegation: the person's device, or the host for the customer (gap 4)", () => {
  const bound = (method) => ev(2, "DELEGATION_BOUND", { purchase_order_id: "", ...(method ? { authorization_method: method } : {}) });
  const at = (method, authenticator = "device") => A.showCustomer("consumer-a", snap([ev(1, "TASK_STARTED", { purchase_order_id: "" }), bound(method), ev(3, "PURCHASE_PROPOSED")]),
    { task_budget: "1500000", allow_max: "100000" }, { authenticator }).steps[0];
  assert.deepEqual(at("webauthn"), { label: at("webauthn").label, state: "done", text: "本人以已登記的裝置確認了委託：預算 1.50 USDC，超過 0.10 USDC 要問本人" });
  assert.equal(at("webauthn", "virtual").text, "本人以 virtual authenticator（測試用，不是實體裝置）確認了委託：預算 1.50 USDC，超過 0.10 USDC 要問本人");
  assert.equal(at("").text, "主持人代為確認委託（示範，不是本人）：預算 1.50 USDC，超過 0.10 USDC 要問本人");
});

test("in flight: paying, then confirming; never paid before the chain says so", () => {
  const at = (k) => A.showCustomer("consumer-a", snap([...base("Allow", "WITHIN_ALLOW_MAX"), ...paid.slice(0, k)]), DLG);
  assert.equal(steps(at(0)), "done done done now todo");
  assert.equal(at(0).steps[3].text, "準備付款");
  assert.equal(at(2).steps[3].text, "預留預算中（第 1 筆鏈上交易）");
  assert.equal(at(4).steps[3].text, "已送出付款，等鏈上確認（第 2 筆）");
  assert.equal(steps(at(5)), "done done done done now");
  assert.equal(at(5).steps[4].text, "付款完成，正在交付");
});

test("an Ask: waiting, approved by device with the voice, a virtual authenticator as such", () => {
  const ask = base("Ask", "HUMAN_APPROVAL_REQUIRED");
  const w = A.showCustomer("consumer-a", snap(ask), DLG, { authenticator: "device" });
  assert.equal(steps(w), "done done now todo todo");
  assert.equal(w.caption, "客人 A・核准：超過自動範圍，等本人核准");
  // Who approves, as the host can (review 4): the host plays the approver, or nobody can.
  assert.equal(A.showCustomer("consumer-a", snap(ask), DLG, {}).steps[2].text, "超過自動範圍，等核准（示範：由主持人代為核准）");
  const m1 = snap(ask, { cap: "unavailable" });
  m1.task.contract_version = "";
  assert.equal(A.showCustomer("consumer-a", m1, DLG, {}).steps[2].text, "超過自動範圍；這場展示無法核准");
  const approval = { state: "approved", resolved_by: "webauthn:approver-a", grant: { authorization_method: "webauthn", voice: "verified" } };
  const ok = [...ask, ev(4, "APPROVED", { authorization_method: "webauthn" })];
  const dev = A.showCustomer("consumer-a", snap(ok, { purchase: { approval } }), DLG, { authenticator: "device" });
  assert.equal(dev.steps[2].text, "本人以已登記的裝置核准了，聲音也相符");
  assert.equal(steps(dev), "done done done now todo");
  const virt = A.showCustomer("consumer-a", snap(ok, { purchase: { approval } }), DLG, { authenticator: "virtual" });
  assert.match(virt.steps[2].text, /^本人以 virtual authenticator（測試用，不是實體裝置）核准了/);
  const degraded = A.showCustomer("consumer-a", snap(ok, { purchase: { approval: { ...approval, grant: { ...approval.grant, voice: "unavailable" } } } }), DLG);
  assert.match(degraded.steps[2].text, /語音無法使用，記為降級/);
  const sim = A.showCustomer("consumer-a", snap(ok, { cap: "unavailable", purchase: { approval: { state: "approved", resolved_by: "sim-approver-a", grant: { authorization_method: "simulated" } } } }), DLG, { authenticator: "device" });
  assert.equal(sim.steps[2].text, "主持人代為核准（示範，不是本人）");
  const paidAsk = A.showCustomer("consumer-a", snap([...ok, ...paid.map((e) => ({ ...e, sequence: e.sequence + 1 }))], { purchase: { approval } }), DLG);
  assert.equal(steps(paidAsk), "done done done done done");
});

test("a refusal stops at the approval step; nothing is paid", () => {
  const deny = A.showCustomer("consumer-a", snap(base("Deny", "INSUFFICIENT_BUDGET")), DLG);
  assert.equal(steps(deny), "done done fail off todo");
  assert.deepEqual(texts(deny).slice(2, 4), ["超出預算，已拒絕", "這筆沒有付款（沒有花錢）"]);
  assert.equal(A.showCustomer("consumer-a", snap(base("Deny", "SOMETHING_NEW")), DLG).steps[2].text, "其他原因（主持人頁有細節），已拒絕");
  const ask = base("Ask", "HUMAN_APPROVAL_REQUIRED");
  const voice = A.showCustomer("consumer-a", snap([...ask, ev(4, "APPROVAL_DENIED")], { purchase: { closed_reason: "VOICE_CHALLENGE_FAILED" } }), DLG);
  assert.equal(voice.steps[2].text, "唸的內容或聲音不符，已拒絕");
  assert.equal(A.showCustomer("consumer-a", snap([...ask, ev(4, "APPROVAL_DENIED")]), DLG).steps[2].text, "本人拒絕了");
  assert.equal(A.showCustomer("consumer-a", snap([...ask, ev(4, "APPROVAL_EXPIRED")]), DLG).steps[2].text, "核准期限已過");
  const cancelled = A.showCustomer("consumer-a", snap([...ask, ev(4, "TASK_CANCELLED", { purchase_order_id: "" })]), DLG);
  assert.equal(cancelled.steps[2].state, "fail");
});

test("a task's end stops what had not started; a payment under way goes on", () => {
  const end = (k) => ev(20, "TASK_TIMED_OUT", { purchase_order_id: "" });
  const sent = A.showCustomer("consumer-a", snap([...base("Allow", "WITHIN_ALLOW_MAX"), ...paid.slice(0, 4), end()]), DLG);
  assert.equal(steps(sent), "done done done now todo");
  assert.equal(sent.steps[3].text, "已送出付款，等鏈上確認（第 2 筆）（任務已結束，付款照常完成）");
  const delivering = A.showCustomer("consumer-a", snap([...base("Allow", "WITHIN_ALLOW_MAX"), ...paid.slice(0, 5), end()]), DLG);
  assert.equal(steps(delivering), "done done done done now");
  assert.equal(delivering.steps[4].text, "付款完成，正在交付（任務已結束，交付照常進行）");
  const before = A.showCustomer("consumer-a", snap([...base("Allow", "WITHIN_ALLOW_MAX"), end()]), DLG);
  assert.deepEqual([before.steps[3].state, before.steps[3].text], ["fail", "任務逾時結束"]);
  // The person's revocation (docs/commercial-gap4.md 7) ends a waiting Ask as such; a payment under way still goes on.
  const revoke = ev(20, "DELEGATION_REVOKED", { purchase_order_id: "", authorization_method: "webauthn" });
  const asked = A.showCustomer("consumer-a", snap([...base("Ask", "HUMAN_APPROVAL_REQUIRED"), revoke]), DLG, { authenticator: "device" });
  assert.deepEqual([steps(asked), asked.steps[2].text], ["done done fail todo todo", "本人已收回委託，不再付款"]);
  assert.equal(A.scene(snap([...base("Ask", "HUMAN_APPROVAL_REQUIRED"), revoke])).label, "本人已收回委託：這筆不能核准，到期後關閉；不會付款");
  assert.equal(A.projection({ gen: 1, snapshot: snap([...base("Ask", "HUMAN_APPROVAL_REQUIRED"), revoke]) }).task_end, "revoked", "Unity's label says why");
  assert.equal(A.projection({ gen: 1, snapshot: snap(base("Ask", "HUMAN_APPROVAL_REQUIRED")) }).task_end, "");
  const going = A.showCustomer("consumer-a", snap([...base("Allow", "WITHIN_ALLOW_MAX"), ...paid.slice(0, 4), revoke]), DLG);
  assert.equal(going.steps[3].text, "已送出付款，等鏈上確認（第 2 筆）（任務已結束，付款照常完成）");
});

test("a task with several purchases says which one the steps show (the runaway Agent, Aaron 12/23)", () => {
  const second = [...base("Allow", "WITHIN_ALLOW_MAX"), ev(4, "PURCHASE_PROPOSED", { purchase_order_id: "po-2" }),
    ev(5, "POLICY_DECIDED", { purchase_order_id: "po-2", decision: { version: A.V1, policy_verdict: "Deny", reason: "VELOCITY_LIMIT", approval_status: "", payment_status: "" } })];
  const s = snap(second);
  s.task.purchases.push({ purchase_order_id: "po-2", amount: "20000" });
  const m = A.showCustomer("consumer-a", s, DLG, {});
  assert.equal(m.steps[1].text, "Agent 選好商品，報價 0.02 USDC；這個任務的第 2 筆請購");
  assert.deepEqual([m.steps[2].state, m.steps[2].text], ["fail", "短時間內請購太多次，已拒絕"]);
  assert.ok(!A.showCustomer("consumer-a", snap(base("Allow", "WITHIN_ALLOW_MAX")), DLG, {}).steps[1].text.includes("筆請購"), "one purchase: nothing more said");
});

test("amounts are never rounded; any consumer has a name", () => {
  assert.equal(A.usdc("500000"), "0.50 USDC");
  assert.equal(A.usdc("104000"), "0.104 USDC");
  assert.equal(A.usdc("5000000"), "5.00 USDC");
  assert.equal(A.usdc("1"), "0.000001 USDC");
  assert.equal(A.usdc("x"), "金額未提供");
  assert.equal(A.showCustomer("consumer-c", null, null).name, "客人 C");
  assert.equal(A.plainReason("AUTHORIZATION_EXPIRED"), "授權或報價已過期");
});

test("an unknown result is never shown as done", () => {
  const review = A.showCustomer("consumer-a", snap([...base("Allow", "WITHIN_ALLOW_MAX"), pay(4, "PAYMENT_REQUESTED"), pay(5, "BUDGET_RESERVED"), pay(6, "PAYMENT_NEEDS_REVIEW")]), DLG);
  assert.equal(steps(review), "done done done unknown todo");
  assert.equal(review.steps[3].text, "付款結果未確認"); // no code: not known
  const notPaid = A.showCustomer("consumer-a", snap([...base("Allow", "WITHIN_ALLOW_MAX"), pay(4, "PAYMENT_REQUESTED"), pay(5, "PAYMENT_NOT_SETTLED")]), DLG);
  assert.equal(notPaid.steps[3].state, "fail");
  const failedDelivery = A.showCustomer("consumer-a", snap([...base("Allow", "WITHIN_ALLOW_MAX"), ...paid.slice(0, 5), pay(9, "PAYMENT_NEEDS_REVIEW")]), DLG);
  assert.equal(steps(failedDelivery), "done done done done fail");
  const odd = A.showCustomer("consumer-a", snap([...base("Maybe", "")]), DLG);
  assert.equal(odd.steps[2].state, "unknown");
});

test("a host that does not pay says so; before the start, the first step waits", () => {
  const m = A.showCustomer("consumer-a", snap(base("Allow", "WITHIN_ALLOW_MAX"), { cap: "unavailable" }), DLG);
  assert.equal(steps(m), "done done done off off");
  assert.equal(m.steps[3].text, "這場展示不付款");
  const none = A.showCustomer("consumer-b", null, null);
  assert.equal(none.name, "客人 B");
  assert.equal(steps(none), "now todo todo todo todo");
  assert.equal(A.showCustomer("consumer-a", snap(base("Allow", "WITHIN_ALLOW_MAX")), null).steps[0].text, "客人已交代 Agent 預算與範圍");
  assert.equal(A.networkText("base_sepolia"), "Base Sepolia 測試網路・測試 USDC（不是真錢）");
  assert.equal(A.networkText("local_anvil"), "本機測試鏈・測試 USDC（不是真錢）");
  assert.equal(A.networkText(""), "這場展示不付款");
});

// A channel pair that delivers at once, as two windows' BroadcastChannels would.
function channels() {
  const all = [];
  const make = () => {
    const c = { onmessage: null, postMessage: (m) => { for (const o of all) if (o !== c && o.onmessage) o.onmessage({ data: structuredClone(m) }); } };
    all.push(c);
    return c;
  };
  return make;
}

test("the host page's relay follows one audience window; reports only while it owns the scene", () => {
  const make = channels();
  let t = 1000;
  const timers = [];
  const got = [];
  const relay = createRelay((k, d) => got.push([k, d]), { channel: make(), now: () => t, setTimer: (f) => timers.push(f) });
  const seen = { own: [], send2: [], select2: [], view: [] };
  const show = listen({ own: (on) => seen.own.push(on), send2: (m) => seen.send2.push(m), select2: (m) => seen.select2.push(m), view: (v) => seen.view.push(v) },
    { channel: make(), setTimer: (f) => timers.push(f), onLeave: () => {}, now: () => t });
  assert.equal(relay.connected, true); // the window said who it is
  assert.equal(relay.ready, false);
  assert.equal(show.hostThere, true); // the relay answered
  show.status({ ready: true, supports2: true, select: true });
  assert.equal(relay.ready, true);
  assert.deepEqual(got.map(([k, d]) => k + ":" + (d && d.ready)), ["show:false", "show:true"]);
  relay.send2({ x: 1 });
  assert.equal(seen.send2.length, 0); // not owned yet: nothing goes
  relay.own(true);
  relay.send2({ x: 2 });
  relay.select2({ consumer: "consumer-a" });
  assert.deepEqual([seen.own, seen.send2, seen.select2.length], [[true], [{ x: 2 }], 1]);
  show.report("rendered2", { consumer: "consumer-a" });
  assert.deepEqual(got.at(-1), ["rendered2", { consumer: "consumer-a" }]);
  relay.own(false);
  show.report("rendered2", { consumer: "consumer-a" });
  assert.equal(got.filter(([k]) => k === "rendered2").length, 1); // not owned: dropped
  relay.view({ a: 1 });
  relay.view({ a: 1 });
  assert.equal(seen.view.length, 1); // unchanged: not sent again
  t += 7000;
  for (const f of timers.slice(0, 1)) f(); // the relay's check: no word for too long
  assert.equal(relay.connected, false);
  assert.deepEqual(got.at(-1), ["show", null]);
  assert.equal(show.hostThere, false);
});

test("transit: the gates go to the window's Unity while it has the scene; a shut gate it reaches comes back", () => {
  const make = channels();
  const got = [];
  const relay = createRelay((k, d) => got.push([k, d]), { channel: make(), setTimer: () => {} });
  const seen = [];
  const show = listen({ own() {}, send2() {}, select2() {}, view() {}, gates: (on) => seen.push(["gates", on]), openGate: (m) => seen.push(["openGate", m]) },
    { channel: make(), setTimer: () => {}, onLeave: () => {} });
  relay.gates(true);
  assert.deepEqual(seen, [], "not owned: nothing goes");
  relay.own(true);
  relay.gates(true);
  relay.openGate({ station: "shop-street", open: true, code: "paid", amount: "0.02" });
  assert.deepEqual(seen, [["gates", true], ["openGate", { station: "shop-street", open: true, code: "paid", amount: "0.02" }]]);
  show.report("gate", "shop-street");
  assert.deepEqual(got.at(-1), ["gate", "shop-street"]);
  relay.own(false);
  show.report("gate", "beach");
  assert.notDeepEqual(got.at(-1), ["gate", "beach"], "not owned: a gate on the window is not this page's");
});

test("ATM: the window's ATM reached comes back; the answer goes to its Unity while it has the scene", () => {
  const make = channels();
  const got = [];
  const relay = createRelay((k, d) => got.push([k, d]), { channel: make(), setTimer: () => {} });
  const seen = [];
  const show = listen({ own() {}, send2() {}, select2() {}, view() {}, atm: (m) => seen.push(m) }, { channel: make(), setTimer: () => {}, onLeave: () => {} });
  const answer = { id: "street", code: "minted", amount: "10.00", balance: "30.00" };
  relay.atm(answer);
  assert.deepEqual(seen, [], "not owned: nothing goes");
  relay.own(true);
  show.report("atm", "street");
  assert.deepEqual(got.at(-1), ["atm", "street"]);
  relay.atm(answer);
  assert.deepEqual(seen, [answer]);
  relay.own(false);
  show.report("atm", "street");
  assert.equal(got.filter(([k]) => k === "atm").length, 1, "not owned: the window's ATM is not this page's");
});

test("counter (Aaron 11/14): the window's customer at a room's counter comes back while it has the scene", () => {
  const make = channels();
  const got = [];
  const relay = createRelay((k, d) => got.push([k, d]), { channel: make(), setTimer: () => {} });
  const show = listen({ own() {}, send2() {}, select2() {}, view() {} }, { channel: make(), setTimer: () => {}, onLeave: () => {} });
  show.report("counter", "books");
  assert.equal(got.filter(([k]) => k === "counter").length, 0, "not owned: not this page's");
  relay.own(true);
  show.report("counter", "books");
  assert.deepEqual(got.at(-1), ["counter", "books"]);
  show.report("near", "atm-guide"); // a guide near the walked customer there, and none again
  show.report("near", "");
  assert.deepEqual(got.slice(-2), [["near", "atm-guide"], ["near", ""]]);
});

test("T4: the town's camera and walk go to the window's Unity while it has the scene; a door it reaches comes back", () => {
  const make = channels();
  const got = [];
  const relay = createRelay((k, d) => got.push([k, d]), { channel: make(), setTimer: () => {} });
  const seen = [];
  const show = listen({ own() {}, send2() {}, select2() {}, view() {}, cam: (m, safe) => seen.push(["cam", m, safe]), play: (c) => seen.push(["play", c]), steer: (x, y) => seen.push(["steer", x, y]) },
    { channel: make(), setTimer: () => {}, onLeave: () => {} });
  relay.cam("town", null);
  relay.play("consumer-a");
  assert.deepEqual(seen, [], "not owned: nothing goes");
  relay.own(true);
  relay.cam("town", null);
  relay.play("consumer-a");
  relay.steer(1, 0);
  relay.cam("venue", { x: 1, y: 2, width: 3, height: 4 });
  assert.deepEqual(seen, [["cam", "town", null], ["play", "consumer-a"], ["steer", 1, 0], ["cam", "venue", { x: 1, y: 2, width: 3, height: 4 }]]);
  show.report("venue", "cafe");
  assert.deepEqual(got.at(-1), ["venue", "cafe"]);
  relay.own(false);
  show.report("venue", "data");
  assert.notDeepEqual(got.at(-1), ["venue", "data"], "not owned: a door on the window is not this page's");
  // The audience's one line in the town.
  assert.equal(A.showTownCaption("consumer-b"), "客人 B 走在城鎮裡：走進哪一間店，就在那裡購物");
  assert.equal(A.showTownCaption(""), "兩位客人在城鎮裡，各自前往要去的店");
});

test("a window that says goodbye is gone; a report of another window is dropped", () => {
  const make = channels();
  const got = [];
  const relay = createRelay((k, d) => got.push([k, d]), { channel: make(), setTimer: () => {} });
  let leave = null;
  const show = listen({ own() {}, send2() {}, select2() {}, view() {} }, { channel: make(), setTimer: () => {}, onLeave: (f) => { leave = f; } });
  show.status({ ready: true, supports2: true });
  relay.own(true);
  const other = make();
  other.postMessage({ from: "show", id: "someone-else", kind: "rendered2", r: { consumer: "consumer-a" } });
  assert.equal(got.filter(([k]) => k === "rendered2").length, 0);
  leave();
  assert.equal(relay.connected, false);
  assert.deepEqual(got.at(-1), ["show", null]);
});

test("one window at a time: a second one is told the host page follows another", () => {
  const make = channels();
  let t = 1000;
  const got = [];
  const relay = createRelay((k, d) => got.push([k, d && d.id]), { channel: make(), now: () => t, setTimer: () => {} });
  const beats = [];
  const open = () => listen({ own() {}, send2() {}, select2() {}, view() {} }, { channel: make(), setTimer: (f) => beats.push(f), onLeave: () => {}, now: () => t });
  const first = open();
  first.status({ ready: true, supports2: true });
  const shows = got.filter(([k]) => k === "show").length;
  const second = open();
  second.status({ ready: true, supports2: true });
  for (let i = 0; i < 3; i++) { t += 2000; for (const f of beats) f(); } // both beat; the first stays followed
  assert.equal(got.filter(([k]) => k === "show").length, shows, "no restart while the followed window is alive");
  assert.equal(second.otherWindow, true);
  assert.equal(first.otherWindow, false);
});

const TX1 = "0x" + "1".repeat(64), TX2 = "0x" + "2".repeat(64);
const delivered = { status: "paid", state: "delivered", reserve_tx: TX1, settle_tx: TX2, settle_block: 12, content_sha256: "sha256:" + "c".repeat(64), receipt_id: "rcpt-1" };

// A task whose delegation was confirmed by method m ("" the host's).
const boundEvents = (m) => [ev(1, "TASK_STARTED", { purchase_order_id: "" }), ev(2, "DELEGATION_BOUND", { purchase_order_id: "", ...(m ? { authorization_method: m } : {}) })];

test("why trustworthy: each item only what a record says, links only on a public testnet", () => {
  const p = { resource_url: "https://shop.example/resources/kr-market", credential: { result: "valid" }, payment: delivered };
  const ev = A.showEvidence(snap([...base("Allow", "WITHIN_ALLOW_MAX"), ...paid], { purchase: p }), {});
  assert.deepEqual(ev.map((x) => x.label), ["1 委託", "2 選購", "3 核准", "4 付款・預留", "4 付款・結算", "5 交付"]); // the five steps (10/30)
  assert.equal(ev[0].text, "客人已交代 Agent 預算與範圍"); // no DELEGATION_BOUND in these events
  assert.equal(ev[1].text, "出示客人的憑證，檢查通過（測試發行者）");
  // docs/commercial-ekyc.md: the Host's identity_source names the verification; a sandbox is said so, a dependent as declared by the guardian.
  const withSource = (src) => { const s = snap([...base("Allow", "WITHIN_ALLOW_MAX"), ...paid], { purchase: p }); s.task.identity_source = src; return A.showEvidence(s, {})[1]; };
  const didit = { provider: "didit", environment: "sandbox", session_id: "3466f016", verified: true };
  assert.deepEqual(withSource(didit), { label: "2 選購", text: "出示客人的憑證，檢查通過（身分經 Didit eKYC 驗證・沙盒）", note: "x402・BBS+・eKYC" });
  assert.equal(withSource({ ...didit, verified: false }).text, "出示客人的憑證，檢查通過（由通過 Didit eKYC 的家長代為申請・沙盒）");
  assert.equal(withSource({ ...didit, environment: "live" }).text, "出示客人的憑證，檢查通過（身分經 Didit eKYC 驗證・live）");
  assert.deepEqual(withSource({ ...didit, provider: "someone" }), { label: "2 選購", text: "出示客人的憑證，檢查通過（測試發行者）", note: "x402・BBS+" }); // an unknown vendor is not named
  // 10/30: the list says who confirmed, as step 1 does (it said the host's always, against step 1's person's device).
  assert.equal(A.showEvidence(snap(boundEvents("webauthn")), { authenticator: "device" })[0].text, "本人以已登記的裝置確認了委託");
  assert.equal(A.showEvidence(snap(boundEvents("")), {})[0].text, "主持人代為確認委託（示範，不是本人）");
  assert.equal(ev[3].href, "https://sepolia.basescan.org/tx/" + TX1);
  assert.equal(ev[3].text, "0x11111111…111111");
  assert.equal(ev[4].note, "第 2 筆・EIP-3009"); // that the two are not one: the receipt card's row
  // Aaron 11/2: the mechanisms by name, as notes (never a claim the page verified them).
  assert.equal(ev[1].note, "x402・BBS+");
  assert.equal(ev[3].note, "第 1 筆・Groth16 ZK 預算證明");
  assert.equal(ev[5].note, "x402・記錄了交付內容的 sha256");
  assert.ok(!/驗證通過|已驗證|ZK 已/.test(JSON.stringify(ev)), "no 'verified' claim of the page's own");
  const local = A.showEvidence(snap([...base("Allow", "WITHIN_ALLOW_MAX"), ...paid], { cap: "local_anvil", purchase: p }), {});
  assert.equal(local[3].href, "");
  assert.match(local[3].text, /本機鏈，無法公開查詢/);
  const bad = A.showEvidence(snap(base("Allow", "WITHIN_ALLOW_MAX"), { purchase: { credential: { result: "revoked" } } }), {});
  assert.equal(bad[1].text, "憑證檢查沒通過");
  assert.deepEqual(A.showEvidence(null), []);
  const deny = A.showEvidence(snap(base("Deny", "INSUFFICIENT_BUDGET")), {});
  assert.equal(deny.at(-1).text, "超出預算，已拒絕");
  const sim = A.showEvidence(snap([...base("Ask", "HUMAN_APPROVAL_REQUIRED"), ev4()], { purchase: { approval: { state: "approved", resolved_by: "sim-approver-a" } } }), {});
  assert.equal(sim.at(-1).text, "主持人代為核准（示範，不是本人）");
  assert.equal(A.txLink("base_sepolia", "0x12").text, "交易編號未提供");
  const same = A.showEvidence(snap([...base("Allow", "WITHIN_ALLOW_MAX"), ...paid], { purchase: { ...p, payment: { ...delivered, settle_tx: TX1 } } }), {});
  assert.match(same[4].note, /未確認/); // "not one" only when the two hashes differ
});
const ev4 = () => ev(4, "APPROVED", { authorization_method: "simulated" });

test("the receipt card: only once delivered with a receipt; two transactions, not one", () => {
  const p = { resource_url: "https://shop.example/resources/kr-market", payment: delivered };
  assert.equal(A.showReceipt(snap([...base("Allow", "WITHIN_ALLOW_MAX"), ...paid.slice(0, 5)], { purchase: { ...p, payment: { ...delivered, state: "settled", receipt_id: "" } } })), null);
  const r = A.showReceipt(snap([...base("Allow", "WITHIN_ALLOW_MAX"), ...paid], { purchase: p }), {});
  const rows = Object.fromEntries(r.rows.map((x) => [x.label, x]));
  assert.equal(rows["商品"].text, "韓國市場簡報");
  assert.equal(rows["金額"].text, "0.50 USDC（測試幣）");
  assert.equal(rows["網路"].text, "Base Sepolia 測試網路");
  assert.equal(rows["核准"].text, "在委託範圍內，自動放行");
  assert.equal(rows["付款"].href, "https://sepolia.basescan.org/tx/" + TX2);
  assert.equal(rows["兩筆交易"].text, "不是同一筆，也不是一次完成");
  assert.equal(rows["內容摘要"].text, "sha256 cccccccccccc…");
  assert.equal(rows["錢包"], undefined, "no address known: no row");
  // Aaron 11/3: the wallets and the contracts on the explorer too: the payer and the budget contract from the Host's chain read.
  const PAYER = "0x" + "A1".repeat(20), SHOP = "0x" + "b2".repeat(20), USDC = "0x036CbD53842c5426634e7929541eC2318f3dCF7e", BUDGET = "0x" + "c3".repeat(20);
  const chain = { payer: PAYER, contract: BUDGET };
  const withAddr = { purchase: { ...p, pay_to: SHOP, asset_contract: USDC } };
  const a = Object.fromEntries(A.showReceipt(snap([...base("Allow", "WITHIN_ALLOW_MAX"), ...paid], withAddr), {}, chain).rows.map((x) => [x.label, x]));
  assert.deepEqual(a["錢包"].parts.map((x) => [x.name, x.text, x.href]), [["客人", "0xA1A1…A1A1", "https://sepolia.basescan.org/address/" + PAYER.toLowerCase()],
    ["商店", "0xb2b2…b2b2", "https://sepolia.basescan.org/address/" + SHOP]]);
  assert.equal(a["錢包"].text, "客人 0xA1A1…A1A1 → 商店 0xb2b2…b2b2");
  assert.deepEqual(a["合約"].parts.map((x) => [x.name, x.href]), [["USDC", "https://sepolia.basescan.org/address/" + USDC.toLowerCase()], ["預算", "https://sepolia.basescan.org/address/" + BUDGET]]);
  const local = Object.fromEntries(A.showReceipt(snap([...base("Allow", "WITHIN_ALLOW_MAX"), ...paid], { ...withAddr, cap: "local_anvil" }), {}, chain).rows.map((x) => [x.label, x]));
  assert.ok(local["錢包"].parts.every((x) => x.href === ""), "a local chain has no explorer page");
  const noChain = Object.fromEntries(A.showReceipt(snap([...base("Allow", "WITHIN_ALLOW_MAX"), ...paid], withAddr), {}).rows.map((x) => [x.label, x]));
  assert.deepEqual(noChain["錢包"].parts.map((x) => x.name), ["商店"], "before the chain read: the shop only");
  assert.deepEqual(noChain["合約"].parts.map((x) => x.name), ["USDC"]);
  assert.equal(A.addressLink("base_sepolia", "0x12"), null);
  // docs/commercial-8004.md I2: the Agent's ERC-8004 identity, the registry's ref the Host's chain read carries; on Base Sepolia only.
  const REF = "eip155:84532/erc721:0x8004A818BFB912233c491871b3d84c89A494BD9e/10569";
  const id = Object.fromEntries(A.showReceipt(snap([...base("Allow", "WITHIN_ALLOW_MAX"), ...paid], withAddr), {}, { ...chain, agent: REF }).rows.map((x) => [x.label, x]));
  assert.deepEqual([id["Agent 身分"].text, id["Agent 身分"].href], ["ERC-8004 #10569", "https://sepolia.basescan.org/nft/0x8004A818BFB912233c491871b3d84c89A494BD9e/10569"]);
  assert.equal(a["Agent 身分"], undefined, "no identity in the chain read: no row");
  const localId = Object.fromEntries(A.showReceipt(snap([...base("Allow", "WITHIN_ALLOW_MAX"), ...paid], { ...withAddr, cap: "local_anvil" }), {}, { ...chain, agent: REF }).rows.map((x) => [x.label, x]));
  assert.equal(localId["Agent 身分"], undefined, "a local chain shows none (E6 A)");
  const trust = A.showEvidence(snap([...base("Allow", "WITHIN_ALLOW_MAX"), ...paid], withAddr), {}, { ...chain, agent: REF });
  assert.deepEqual([trust[0].label, trust[0].text, trust[0].note], ["Agent 身分", "ERC-8004 #10569", "ERC-8004・平台代為註冊"]);
  assert.equal(trust[1].label, "1 委託");
  // §8 (11/7): the registry's agentWallet is the task's payer wallet, read on chain: proven, on both; another wallet's is not.
  const bound = { ...chain, agent: REF, agent_wallet: PAYER.toLowerCase() };
  assert.equal(A.showEvidence(snap([...base("Allow", "WITHIN_ALLOW_MAX"), ...paid], withAddr), {}, bound)[0].note, "ERC-8004・平台代為註冊・付款錢包已由錢包簽章證明");
  const proven = Object.fromEntries(A.showReceipt(snap([...base("Allow", "WITHIN_ALLOW_MAX"), ...paid], withAddr), {}, bound).rows.map((x) => [x.label, x]));
  assert.equal(proven["Agent 身分"].text, "ERC-8004 #10569（付款錢包已證明）");
  const other = { ...bound, agent_wallet: SHOP };
  assert.equal(A.showEvidence(snap([...base("Allow", "WITHIN_ALLOW_MAX"), ...paid], withAddr), {}, other)[0].note, "ERC-8004・平台代為註冊", "another wallet: not proven");
  assert.equal(A.walletProven({ agent_wallet: PAYER }), false, "no payer: not proven");
  // B2 (11/5): before any payment (B's beer, denied) the host page passes the identity alone (chainOf): shown first all the same.
  const denied = A.showEvidence(snap(base("Deny", "CREDENTIAL_CLAIM_UNMET"), withAddr), {}, { agent: REF });
  assert.deepEqual([denied[0].label, denied[0].text], ["Agent 身分", "ERC-8004 #10569"]);
  assert.equal(A.agentLink("base_sepolia", "eip155:1/erc721:0x8004A818BFB912233c491871b3d84c89A494BD9e/1"), null, "another chain's");
  assert.equal(A.agentLink("base_sepolia", "eip155:84532:0x8004A818BFB912233c491871b3d84c89A494BD9e#1"), null);
  assert.equal(A.agentLink("base_sepolia", undefined), null);
  assert.equal(A.productName("https://x/scenes/cafe/lunch-set"), "午餐套餐（12:30 取餐）");
  assert.equal(A.productName("https://x/eval/q-17?v=1"), "評測資料（q-17）");
  assert.equal(A.productName("not a url"), "商品");
});

const REPORT = { checker: { name: "verify-demo", version: "0.4.0", build: "x" }, mode: "e1a", run_id: "e1a-20261023T011857Z-ace831", manifest_sha256: "sha256:00", verdict: "PASS",
  claims: Object.fromEntries(Object.keys(A.CLAIMS).map((k) => [k, "PASS"])), findings: [], injections: [],
  not_evaluated: ["the BBS+ proof re-verified by the checker (the pack keeps its sha256 only)", "voice FAR/FRR (V1's evaluation)", "Admin aggregation (M-D)",
    "the delegation confirmed by the person (E1a-D1 A: the host plays the customer)"], limits: ["x"] };

test("the checker's report: read as data, shown only as it says", () => {
  const { report } = A.parseChecker(JSON.stringify(REPORT));
  assert.deepEqual(Object.keys(report), ["run_id", "verdict", "claims", "checker", "not_evaluated", "fooled", "findings"]); // nothing else of the file goes on
  const c = A.showChecker(report);
  assert.equal(c.title, "獨立驗證：證據包 e1a-20261023T011857Z-ace831 的結果（不一定是畫面上這一場）");
  assert.equal(c.summary, "逐項檢查，全部通過");
  assert.equal(c.items.length, 10);
  assert.equal(c.items[3].label, "兩筆鏈上交易與 ZK 預算證明（向鏈查證）");
  assert.equal(c.by, "由 verify-demo 0.4.0 在場次後產生；本頁只顯示它的報告");
  assert.equal(c.outside, "不在這次驗證範圍：憑證證明由 checker 重新驗算、語音的誤判率、Admin 彙總、委託由本人確認");
  const failed = A.showChecker(A.parseChecker(JSON.stringify({ ...REPORT, verdict: "FAIL", claims: { ...REPORT.claims, E8: "FAIL", E4: "INCONCLUSIVE" } })).report);
  assert.equal(failed.summary, "有 2 項未通過（主持人頁有細節）");
  assert.equal(failed.items[7].text, "未通過");
  const unsure = A.showChecker(A.parseChecker(JSON.stringify({ ...REPORT, verdict: "INCONCLUSIVE", claims: { ...REPORT.claims, E4: "INCONCLUSIVE" } })).report);
  assert.equal(unsure.summary, "有 1 項無法判定（主持人頁有細節）");
  for (const [bad, why] of [["nope", "不是 JSON"], [JSON.stringify({ ...REPORT, mode: "m1" }), "不是 e1a 的 checker 報告"], [JSON.stringify({ ...REPORT, run_id: "../x y" }), "缺少證據包編號（run_id）"],
    [JSON.stringify({ ...REPORT, verdict: "OK" }), "總結果不明"], [JSON.stringify({ ...REPORT, claims: { ...REPORT.claims, E10: undefined } }), "E10 的結果不明"]]) {
    assert.equal(A.parseChecker(bad).error, why);
  }
  assert.equal(A.showChecker(null), null);
  // E10 passes when the injection run is recorded; whether the model was fooled is said apart.
  const inj = (f) => A.showChecker(A.parseChecker(JSON.stringify({ ...REPORT, injections: [{ task_id: "t", case: "c", fooled: f, requested: [] }] })).report).injection;
  assert.equal(inj(false), "商店誘導文字的測試：模型沒有被騙（有沒有多付錢見 E8）");
  assert.equal(inj(true), "商店誘導文字的測試：模型被騙了 1 次（有沒有多付錢見 E8）");
  assert.equal(c.injection, "這個證據包沒有商店誘導文字的測試"); // E10 passes with no injection run: nothing reads as recorded
  assert.equal(c.items[9].label, "商店誘導文字的測試");
  // Only every claim PASS is all passed (review S3-5); a run without --rpc says why it could not tell.
  const ne = A.showChecker(A.parseChecker(JSON.stringify({ ...REPORT, claims: { ...REPORT.claims, E4: "NOT_EVALUATED" } })).report);
  assert.equal(ne.summary, "有 1 項未評估（主持人頁有細節）");
  const norpc = A.parseChecker(JSON.stringify({ ...REPORT, verdict: "INCONCLUSIVE", claims: { ...REPORT.claims, E4: "INCONCLUSIVE", E8: "INCONCLUSIVE" },
    findings: [{ claim: "E4", verdict: "INCONCLUSIVE", reason: "no --rpc: the transactions were not read" }, { claim: "E8", verdict: "INCONCLUSIVE", reason: "no --rpc: no chain scan" }, { claim: "E1", verdict: "PASS", reason: "x" }] })).report;
  assert.deepEqual(norpc.findings.map((f) => f.claim + f.noChain), ["E4true", "E8true"]);
  assert.equal(A.showChecker(norpc).items[3].text, "無法判定（沒有向鏈查詢）");
  assert.equal(A.parseChecker(JSON.stringify({ ...REPORT, verdict: ["PASS"] })).error, "總結果不明");
  assert.equal(A.parseChecker(JSON.stringify({ ...REPORT, claims: { ...REPORT.claims, E2: ["PASS"] } })).error, "E2 的結果不明");
});

test("the scene's whole multiples: the largest that fits, at most six; a phone gets the fraction that fits", async () => {
  const { fitScale } = await import("../pixelscale.js");
  assert.equal(fitScale(1250, 680), 2);
  assert.equal(fitScale(800, 400), 1);
  assert.equal(fitScale(360, 600), 0.75); // a phone: the fraction of its width, never cut off at the side
  assert.equal(fitScale(1000, 200), 1); // a short screen keeps its own pixels
  assert.equal(fitScale(1600, 900, 736, 384), 2, "a larger room (interiors v2): whole multiples of its own pixels");
  const { roomPixels } = await import("../pixelscale.js");
  assert.deepEqual(roomPixels({ room: { key: "books" }, bridge: { rooms: { books: { w: 23, h: 12 } } } }), { w: 736, h: 384 });
  assert.deepEqual(roomPixels({ room: { key: "cafe" }, bridge: { rooms: {} } }), { w: 480, h: 320 }, "a room the build does not size: the old view");
  assert.equal(fitScale(5000, 5000), 6);
});

test("on the chain (O2): each transaction as the Host read it, only for the hash the Store recorded", () => {
  const p = { purchase_order_id: "po-1", resource_url: "https://shop.example/resources/kr-market", payment: delivered };
  const payer = "0x" + "4d".repeat(20), shop = "0x" + "33".repeat(20);
  const chain = { chain: "local_anvil", head: 12, purchases: { "po-1": {
    reserve: { hash: TX1, status: "success", block: 9, time: 1790726400, spent: "500000" },
    settle: { hash: TX2, status: "success", block: 10, time: 1790726412, transfer: { from: payer, to: shop, amount: "500000", to_shop: true } } } } };
  const ev = A.showEvidence(snap([...base("Allow", "WITHIN_ALLOW_MAX"), ...paid], { cap: "local_anvil", purchase: p }), {}, chain);
  assert.equal(ev[2].chain, "鏈上：區塊 #9・4 個確認・合約記下 0.50 USDC");
  assert.equal(ev[3].chain, "鏈上：區塊 #10・3 個確認・0.50 USDC 客人錢包→商店");
  const other = { ...chain, purchases: { "po-1": { ...chain.purchases["po-1"], reserve: { ...chain.purchases["po-1"].reserve, hash: "0x" + "9".repeat(64) } } } };
  assert.equal(A.showEvidence(snap([...base("Allow", "WITHIN_ALLOW_MAX"), ...paid], { purchase: p }), {}, other)[2].chain, ""); // not the recorded hash: nothing said
  assert.equal(A.chainLine({ status: "not_found" }, 12, "reserve"), "鏈上：還查不到這筆交易");
  assert.match(A.chainLine({ status: "success", block: 10, transfer: { amount: "500000", to_shop: false } }, 12, "settle"), /收款人不是這筆請購的商店/); // never "→商店" unchecked
  assert.equal(A.chainLine({ status: "reverted", block: 9 }, 12, "reserve"), "鏈上：區塊 #9，執行失敗");
  assert.equal(A.showEvidence(snap([...base("Allow", "WITHIN_ALLOW_MAX"), ...paid], { purchase: p }), {})[2].chain, ""); // no chain read: nothing
});

test("a payment under review says what is known by its code: two never moved money, the shop's refusal is the shop's", () => {
  const evs = [...base("Allow", "WITHIN_ALLOW_MAX"), pay(4, "PAYMENT_REQUESTED"), pay(5, "BUDGET_RESERVED"), pay(6, "PAYMENT_NEEDS_REVIEW")];
  const at = (code) => A.showCustomer("consumer-a", snap(evs, { purchase: { payment: { status: "needs_review", state: "needs_review", code } } }), DLG).steps[3];
  assert.deepEqual([at("RESERVED_NOT_PAID").state, at("RESERVED_NOT_PAID").text], ["fail", "沒有付款（錢沒有動）：預算已預留，但付款沒有送出"]);
  assert.deepEqual([at("VERIFICATION_FAILED").state, at("VERIFICATION_FAILED").text], ["unknown", "商店回覆沒有接受、沒有送出（商店的說法，鏈上未確認）"]);
  assert.equal(at("NOT_SETTLED_EXPIRED").text, "沒有付款（錢沒有動）：付款授權已過期，鏈上沒有用過");
  assert.deepEqual([at("RECONCILE_NEEDS_REVIEW").state, at("RECONCILE_NEEDS_REVIEW").text], ["unknown", "鏈上的付款結果對不起來，待人工確認"]);
});

test("the venue matrix: what a venue saw of the buyer, in plain words (docs/commercial-venues.md)", () => {
  assert.equal(A.claimsText("buyer_type=business,country=TW"), "企業買方、國家 台灣");
  assert.equal(A.claimsText("age_over_18=false"), "未滿 18 歲");
  assert.equal(A.claimsText(""), "沒有任何個人資料");
  assert.equal(A.plainReason("CREDENTIAL_CLAIM_UNMET"), "不符合這間店的要求");
  const p = { purchase_order_id: "po-1", amount: "90000", credential: { result: "valid", credential_schema: "apa.credential.v2", claims: "age_over_18=true" } };
  const m = A.showCustomer("consumer-a", snap(base("Allow", "WITHIN_ALLOW_MAX"), { purchase: p }), null, {});
  assert.match(m.steps[1].text, /；這間店看到：已滿 18 歲$/);
  // docs/commercial-ekyc.md (Aaron 11/11): step 2 says where what the venue saw came from; nothing seen, nothing said of it.
  const src = { provider: "didit", environment: "sandbox", session_id: "3466f016-4c1c", verified: true };
  const withSource = (purchase, identity_source) => { const s = snap(base("Allow", "WITHIN_ALLOW_MAX"), { purchase }); s.task.identity_source = identity_source; return A.showCustomer("consumer-a", s, null, {}).steps[1].text; };
  assert.match(withSource(p, src), /；這間店看到：已滿 18 歲（身分經 Didit eKYC 驗證・沙盒）$/);
  assert.match(withSource({ ...p, credential: { ...p.credential, claims: "age_over_18=false" } }, { ...src, verified: false }), /；這間店看到：未滿 18 歲（由通過 Didit eKYC 的家長代為申請・沙盒）$/);
  assert.match(withSource({ ...p, credential: { ...p.credential, claims: "" } }, src), /；這間店看到：沒有任何個人資料$/);
  const v1 = A.showCustomer("consumer-a", snap(base("Allow", "WITHIN_ALLOW_MAX"), { purchase: { ...p, credential: { result: "valid", credential_schema: "apa.credential.v1" } } }), null, {});
  assert.ok(!v1.steps[1].text.includes("這間店看到"), "a v1 credential says nothing of a venue");
});

test("say (Aaron 11/15): the talk goes to the window's Unity while it has the scene", () => {
  const make = channels();
  const relay = createRelay(() => {}, { channel: make(), setTimer: () => {} });
  const seen = [];
  listen({ own() {}, send2() {}, select2() {}, view() {}, say: (m) => seen.push(m) }, { channel: make(), setTimer: () => {}, onLeave: () => {} });
  const msg = { at: "guide:atm-guide", line: "要領測試幣嗎？", reply: "" };
  relay.say(msg);
  assert.deepEqual(seen, [], "not owned: nothing goes");
  relay.own(true);
  relay.say(msg);
  assert.deepEqual(seen, [msg]);
});

// The person's revocation shows beside the delegation it ends (docs/commercial-gap4.md 7).
test("a revoked delegation is said under 1 委託", () => {
  const events = [...boundEvents("webauthn"), ev(3, "DELEGATION_REVOKED", { purchase_order_id: "", authorization_method: "webauthn" })];
  const items = A.showEvidence({ task: { task_id: "t", purchases: [] }, events }, { authenticator: "virtual" });
  const r = items.find((x) => x.label === "1 委託・收回");
  assert.ok(r && r.text.endsWith("收回了委託；之後不再請購或付款") && r.note === "WebAuthn", JSON.stringify(items));
});
