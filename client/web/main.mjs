// The Hush web client. It keeps the identity in this browser, reads groups and polls from the chain,
// makes Semaphore proofs locally, and hands the transaction to gnoweb's form for the realm function
// (sign with a wallet there) or to gnokey. Nothing secret leaves the page.
import { Identity, commitmentOf, groupInfo, pollInfo, makeVote, voteArgs, gnokeyCall, helpLink } from "../lib.mjs"

const NETWORKS = {
	onyx: { name: "Onyx testnet", rpc: "https://rpc.onyx.testnets.gno.land:443", web: "https://onyx.testnets.gno.land", chainid: "onyx-1" },
	local: { name: "Local gnodev", rpc: "http://127.0.0.1:36657", web: "http://127.0.0.1:8888", chainid: "dev" },
}
const REALM = "gno.land/r/g1zjumaghw5cgzhyj46eygvd452p6the6n56dppx/hush/v1"
const STORE = "hush.identity"

const $ = (id) => document.getElementById(id)
const params = () => new URLSearchParams(location.hash.slice(1))
const net = () => NETWORKS[params().get("net")] || NETWORKS.onyx

function el(tag, attrs = {}, ...children) {
	const e = document.createElement(tag)
	for (const [k, v] of Object.entries(attrs)) {
		if (k === "onclick") e.onclick = v
		else e.setAttribute(k, v)
	}
	for (const c of children) e.append(c)
	return e
}

function show(id, ...nodes) {
	$(id).replaceChildren(...nodes)
}

function codeBlock(text) {
	const pre = el("pre", {}, text)
	const copy = el("button", { class: "small", onclick: () => navigator.clipboard.writeText(text) }, "Copy")
	return el("div", { class: "code" }, pre, copy)
}

// Identity

function identity() {
	const s = localStorage.getItem(STORE)
	return s ? Identity.import(s) : null
}

function renderIdentity() {
	const id = identity()
	if (!id) {
		show("identity",
			el("p", {}, "You have no identity in this browser yet. It is a secret key that stays here; the chain only ever sees its commitment."),
			el("button", { onclick: () => { localStorage.setItem(STORE, new Identity().export()); route() } }, "Create an identity"),
			el("details", {}, el("summary", {}, "Import a saved identity"),
				el("textarea", { id: "import", rows: "2", placeholder: "secret key (base64)" }),
				el("button", { class: "small", onclick: importIdentity }, "Import")))
		return
	}
	show("identity",
		el("p", {}, "Your commitment (safe to share; groups store it):"),
		codeBlock(commitmentOf(id)),
		el("details", {}, el("summary", {}, "Back up or remove"),
			el("p", { class: "warn" }, "Anyone with this secret can vote as you. Keep a copy somewhere safe: without it you cannot vote in your groups from another browser."),
			codeBlock(id.export()),
			el("button", { class: "small danger", onclick: () => { if (confirm("Remove the identity from this browser?")) { localStorage.removeItem(STORE); route() } } }, "Remove from this browser")))
}

function importIdentity() {
	const s = $("import").value.trim()
	try {
		Identity.import(s)
		localStorage.setItem(STORE, s)
		route()
	} catch (e) {
		alert("That is not a Semaphore identity: " + e.message)
	}
}

// Group and poll

async function renderGroup(gid) {
	const n = net()
	const g = await groupInfo(n.rpc, REALM, gid)
	const id = identity()
	const parts = [el("h2", {}, g.name), el("p", {}, `Group ${g.id}: ${g.members} members, ${g.open ? "open to anyone" : "members added by the admin"}.`)]
	if (id && g.open) {
		const args = { groupID: String(gid), commitment: commitmentOf(id) }
		parts.push(
			el("p", {}, "Join with your commitment. Sign with your wallet on the realm's page, or with gnokey:"),
			el("a", { class: "button", href: helpLink(n.web, REALM, "Join", args), target: "_blank", rel: "noopener" }, "Join on gnoweb"),
			codeBlock(gnokeyCall(REALM, "Join", Object.values(args), { chainid: n.chainid, remote: n.rpc, gas: 1000000000 })))
	} else if (id) {
		parts.push(el("p", {}, "This group is closed. Send your commitment to its admin, " + g.admin + ", to be added."))
	}
	show("view", ...parts)
}

async function renderPoll(pid) {
	const n = net()
	const p = await pollInfo(n.rpc, REALM, pid)
	const total = p.tally.reduce((a, b) => a + b, 0)
	const rows = p.options.map((o, i) => el("tr", {}, el("td", {}, o), el("td", { class: "num" }, String(p.tally[i])),
		el("td", {}, el("span", { class: "bar", style: `width:${total ? (p.tally[i] * 100) / total : 0}%` }))))
	const parts = [
		el("h2", {}, p.question),
		el("p", {}, `Poll ${p.id}, group ${p.group}: open to its ${p.members} members as of the poll's start. ${p.open ? "Open until" : "Closed"} ${new Date(p.ends * 1000).toLocaleString()}.`),
		el("table", {}, ...rows),
		el("p", {}, `${total} of ${p.members} members have voted.`),
	]
	if (p.open && identity()) {
		const select = el("select", { id: "option" }, ...p.options.map((o, i) => el("option", { value: String(i) }, o)))
		parts.push(el("div", { class: "vote" }, select, el("button", { id: "prove", onclick: () => prove(pid) }, "Make my anonymous vote")), el("div", { id: "proof" }))
	} else if (p.open) {
		parts.push(el("p", {}, "Create or import your identity above to vote."))
	}
	show("view", ...parts)
}

async function prove(pid) {
	const n = net()
	const option = Number($("option").value)
	$("prove").disabled = true
	show("proof", el("p", {}, "Making the proof in this browser…"))
	try {
		const t = performance.now()
		const v = await makeVote(identity(), n.rpc, REALM, pid, option)
		const secs = ((performance.now() - t) / 1000).toFixed(1)
		const args = { pollID: String(v.poll), option: String(v.option), nullifier: v.nullifier, points: v.points }
		show("proof",
			el("p", { class: "ok" }, `Proof made in ${secs} s. It shows you are a member and fixes your vote; it does not show who you are.`),
			el("p", { class: "warn" }, "Send it from an address that is not the one you joined with, or ask someone to send it for you: the proof is all the realm checks, so anyone can send it, and nobody can change the vote inside."),
			el("a", { class: "button", href: helpLink(n.web, REALM, "Vote", args), target: "_blank", rel: "noopener" }, "Send on gnoweb"),
			codeBlock(gnokeyCall(REALM, "Vote", voteArgs(v), { chainid: n.chainid, remote: n.rpc })),
			el("details", {}, el("summary", {}, "Vote as JSON (for a relayer)"), codeBlock(JSON.stringify(v))))
		$("proof").dataset.vote = JSON.stringify(v)
	} catch (e) {
		show("proof", el("p", { class: "error" }, e.message))
	} finally {
		$("prove").disabled = false
	}
}

async function route() {
	renderIdentity()
	const q = params()
	$("network").textContent = net().name
	try {
		if (q.get("poll")) await renderPoll(Number(q.get("poll")))
		else if (q.get("group")) await renderGroup(Number(q.get("group")))
		else show("view", el("p", {}, "Open a poll or a group from the "), el("a", { href: net().web + REALM.replace(/^gno\.land/, "") }, "Hush realm"), el("span", {}, ", or add #poll=<id> or #group=<id> to this address."))
	} catch (e) {
		show("view", el("p", { class: "error" }, "Could not read the chain: " + e.message))
	}
}

window.addEventListener("hashchange", route)
route()
