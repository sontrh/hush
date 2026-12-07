// The Hush web client. It keeps the identity in this browser, reads groups and polls from the chain,
// makes Semaphore proofs locally, and hands the transaction to gnoweb's form for the realm function
// (sign with a wallet there) or to gnokey. Nothing secret leaves the page.
import { Identity, commitmentOf, groupInfo, pollInfo, makeVote, voteArgs, gnokeyCall, helpLink, newBurnerKey, burner, balanceOf, sendCall } from "../lib.mjs"

const NETWORKS = {
	onyx: { name: "Onyx testnet", rpc: "https://rpc.onyx.testnets.gno.land:443", web: "https://onyx.testnets.gno.land", chainid: "onyx-1", faucet: "https://faucet.gno.land" },
	local: { name: "Local gnodev", rpc: "http://127.0.0.1:36657", web: "http://127.0.0.1:8888", chainid: "dev" },
}
// The realm versions. v2 adds polls that start later; v1 stays on chain, and its pages link here
// without a version, so a poll or group link with no version is a v1 one.
const REALMS = {
	1: "gno.land/r/g1zjumaghw5cgzhyj46eygvd452p6the6n56dppx/hush/v1",
	2: "gno.land/r/g1zjumaghw5cgzhyj46eygvd452p6the6n56dppx/hush/v2",
}
const STORE = "hush.identity"
const BURNER = "hush.burner"
const VOTE_GAS = 100_000_000 // gas wanted for a vote; it uses about 31M
const VOTE_FEE = VOTE_GAS / 1000 // ugnot

const $ = (id) => document.getElementById(id)
const params = () => new URLSearchParams(location.hash.slice(1))
const net = () => NETWORKS[params().get("net")] || NETWORKS.onyx
const version = () => {
	const q = params()
	return REALMS[q.get("v")] ? q.get("v") : q.has("poll") || q.has("group") ? "1" : "2"
}
const realm = () => REALMS[version()]
// link returns a link to a poll or group in this client, on the same network and realm version.
const link = (kind, id) => {
	const q = new URLSearchParams()
	if (params().get("net")) q.set("net", params().get("net"))
	q.set("v", version())
	q.set(kind, String(id))
	return "#" + q.toString()
}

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

// Throwaway wallet: a key in this browser that only ever sends votes, so the address that joined a
// group never does.

async function renderBurner() {
	const n = net()
	const key = localStorage.getItem(BURNER)
	if (!key) {
		show("burner",
			el("p", {}, "A vote sent from the address you joined with would show who you are. Hush can keep a throwaway wallet in this browser that only sends votes."),
			el("button", { class: "small", onclick: () => { localStorage.setItem(BURNER, newBurnerKey()); route() } }, "Make a throwaway wallet"))
		return
	}
	const wallet = await burner(n.rpc, key)
	const address = await wallet.getAddress()
	const ugnot = await balanceOf(n.rpc, address).catch(() => 0)
	const parts = [
		el("p", {}, "Throwaway wallet:"),
		codeBlock(address),
		el("p", { id: "burner-balance", "data-ugnot": String(ugnot) }, `Balance ${(ugnot / 1e6).toFixed(2)} GNOT; a vote costs ${(VOTE_FEE / 1e6).toFixed(2)}. `,
			n.faucet ? el("a", { href: n.faucet, target: "_blank", rel: "noopener" }, "Get test GNOT from the faucet") : "",
			" ", el("button", { class: "small", onclick: () => route() }, "Refresh")),
		el("p", { class: "warn" }, "Fund it from the faucet, not from your own address, and never join a group with it. Votes sent from the same throwaway wallet can be linked to each other, though not to you."),
	]
	show("burner", ...parts)
}

async function sendFromBurner(v) {
	const n = net()
	$("send").disabled = true
	show("sent", el("p", {}, "Sending from the throwaway wallet…"))
	try {
		const wallet = await burner(n.rpc, localStorage.getItem(BURNER))
		const res = await sendCall(wallet, realm(), "Vote", voteArgs(v), VOTE_GAS)
		show("sent", el("p", { class: "ok" }, `Vote counted (transaction ${res.hash}).`))
		setTimeout(() => route(), 1500)
	} catch (e) {
		show("sent", el("p", { class: "error" }, "Not sent: " + e.message))
		$("send").disabled = false
	}
}

// Group and poll

const when = (unix) =>
  new Date(unix * 1000).toLocaleString(undefined, {
    year: "numeric", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", timeZoneName: "short",
  })

async function renderGroup(gid) {
	const n = net()
	const g = await groupInfo(n.rpc, realm(), gid)
	const id = identity()
	const parts = [el("h2", {}, g.name), el("p", {}, `Group ${g.id}: ${g.members} members, ${g.open ? "open to anyone" : "members added by the admin"}.`)]
	if (id && g.open) {
		const args = { groupID: String(gid), commitment: commitmentOf(id) }
		parts.push(
			el("p", {}, "Join with your commitment. Sign with your wallet on the realm's page, or with gnokey:"),
			el("a", { class: "button", href: helpLink(n.web, realm(), "Join", args), target: "_blank", rel: "noopener" }, "Join on gnoweb"),
			codeBlock(gnokeyCall(realm(), "Join", Object.values(args), { chainid: n.chainid, remote: n.rpc, gas: 1000000000 })))
	} else if (id) {
		parts.push(el("p", {}, "This group is closed. Send your commitment to its admin, " + g.admin + ", to be added."))
	} else {
		parts.push(el("p", {}, g.open ? "Create or import your identity above to join." :
			"This group is closed: create or import your identity above, then send your commitment to its admin, " + g.admin + ", to be added."))
	}
	if (g.polls.length) {
		const read = await Promise.allSettled(g.polls.slice(-10).reverse().map((pid) => pollInfo(n.rpc, realm(), pid)))
		const latest = read.filter((r) => r.status === "fulfilled").map((r) => r.value)
		parts.push(el("h3", {}, "Polls"), el("ul", {}, ...latest.map((p) =>
			el("li", {}, el("a", { href: link("poll", p.id) }, p.question),
				` (${p.started === false ? "starts " + when(p.starts) : p.open ? "open" : "closed"})`))))
	}
	if (g.open && version() === "2") {
		parts.push(el("p", {}, "Anyone in an open group can open a poll. Set it to start later to give people time to join: it is for the members who joined before it starts. ",
			el("a", { href: helpLink(n.web, realm(), "CreatePoll", { groupID: String(gid), startsIn: "1440", minutes: "1440" }), target: "_blank", rel: "noopener" }, "Open a poll on gnoweb")))
	}
	show("view", ...parts)
}

async function renderPoll(pid) {
	const n = net()
	const p = await pollInfo(n.rpc, realm(), pid)
	const total = p.tally.reduce((a, b) => a + b, 0)
	const rows = p.options.map((o, i) => el("tr", {}, el("td", {}, o), el("td", { class: "num" }, String(p.tally[i])),
		el("td", {}, el("span", { class: "bar", style: `width:${total ? (p.tally[i] * 100) / total : 0}%` }))))
	const groupLink = el("a", { href: link("group", p.group) }, `group ${p.group}`)
	const parts = [el("h2", {}, p.question)]
	if (version() === "1") parts.push(el("p", { class: "warn" }, "A poll in the first version of the Hush realm (v1)."))
	if (p.started === false) {
		parts.push(el("p", { id: "starts" }, `Poll ${p.id} in `, groupLink,
			`. Starts ${when(p.starts)}, closes ${when(p.ends)}. It is for the members who join the group before it starts: ${p.members} so far.`))
	} else {
		parts.push(el("p", {}, `Poll ${p.id} in `, groupLink,
			`: for the ${p.members} members who had joined when it started. ${p.open ? "Open until" : "Closed"} ${when(p.ends)}.`))
	}
	parts.push(el("table", {}, ...rows))
	if (p.started !== false) parts.push(el("p", {}, `${total} of ${p.members} members have voted.`))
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
		const v = await makeVote(identity(), n.rpc, realm(), pid, option)
		const secs = ((performance.now() - t) / 1000).toFixed(1)
		const args = { pollID: String(v.poll), option: String(v.option), nullifier: v.nullifier, points: v.points }
		const funded = Number($("burner-balance")?.dataset.ugnot || 0) >= VOTE_FEE
		show("proof",
			el("p", { class: "ok" }, `Proof made in ${secs} s. It shows you are a member and fixes your vote; it does not show who you are.`),
			funded
				? el("div", {}, el("button", { id: "send", onclick: () => sendFromBurner(v) }, "Send from my throwaway wallet"), el("div", { id: "sent" }))
				: el("p", { class: "warn" }, "Fund your throwaway wallet above to send it from there, or send it another way below."),
			el("details", {}, el("summary", {}, "Other ways to send it"),
				el("p", {}, "Anyone can send a vote: the proof is all the realm checks, and nobody can change the option inside. Do not send it from the address you joined with."),
				el("a", { class: "button", href: helpLink(n.web, realm(), "Vote", args), target: "_blank", rel: "noopener" }, "Send on gnoweb"),
				codeBlock(gnokeyCall(realm(), "Vote", voteArgs(v), { chainid: n.chainid, remote: n.rpc })),
				el("p", {}, "As JSON, for someone who sends it for you:"),
				codeBlock(JSON.stringify(v))))
		$("proof").dataset.vote = JSON.stringify(v)
	} catch (e) {
		show("proof", el("p", { class: "error" }, e.message))
	} finally {
		$("prove").disabled = false
	}
}

async function route() {
	renderIdentity()
	renderBurner().catch((e) => show("burner", el("p", { class: "error" }, "Throwaway wallet: " + e.message)))
	const q = params()
	$("network").textContent = net().name + (version() === "1" ? " · realm v1" : "")
	try {
		if (q.get("poll")) await renderPoll(Number(q.get("poll")))
		else if (q.get("group")) await renderGroup(Number(q.get("group")))
		else show("view", el("p", {}, "Open a poll or a group from the "), el("a", { href: net().web + realm().replace(/^gno\.land/, "") }, "Hush realm"), el("span", {}, ", or add #poll=<id> or #group=<id> to this address."))
	} catch (e) {
		show("view", el("p", { class: "error" }, "Could not read the chain: " + e.message))
	}
}

window.addEventListener("hashchange", route)
route()
