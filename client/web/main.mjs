// The Hush web client. It keeps the identity in this browser, reads groups and polls from the chain,
// makes Semaphore proofs locally, and hands the transaction to gnoweb's form for the realm function
// (sign with a wallet there) or to gnokey. Nothing secret leaves the page.
import { Identity, commitmentOf, groupInfo, pollInfo, members, qevalInt, makeVote, voteArgs, gnokeyCall, helpLink, newBurnerKey, burner, balanceOf, sendCall } from "../lib.mjs"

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
const VOTED = "hush.voted"
const VOTE_GAS = 100_000_000 // gas wanted for a vote; it uses about 31M
const VOTE_FEE = VOTE_GAS / 1000 // ugnot; the chain charges the fee asked for, not the gas used
const VOTE_DEPOSIT = 220_000 // ugnot; a vote stores about 1 to 2 KB, at 100 ugnot a byte
const VOTE_COST = VOTE_FEE + VOTE_DEPOSIT
const VOTE_MAX_DEPOSIT = "500000ugnot" // the most a vote may lock, whatever the realm does
const BURNER_SENT = "hush.burner.sent" // the polls the throwaway wallet has sent a vote in
const BURNER_OLD = "hush.burner.old" // wallets that were replaced, kept so that their coins are not lost
const SMALL_GROUP = 5

// A confirmation to show the next time a poll's page is drawn: { poll, text }.
let flash = null

const $ = (id) => document.getElementById(id)
const gnot = (ugnot) => (ugnot / 1e6).toFixed(2)
const params = () => new URLSearchParams(location.hash.slice(1))
const net = () => NETWORKS[params().get("net")] || NETWORKS.onyx
// version is the realm version a link is for, or null for one this client does not know.
const version = () => {
	const q = params()
	if (q.has("v")) return REALMS[q.get("v")] ? q.get("v") : null
	return q.has("poll") || q.has("group") ? "1" : "2"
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
			el("p", { class: "warn" }, "Anyone with this secret can vote as you, and can tell how you voted in every poll. Keep a copy somewhere safe: without it you cannot vote in your groups from another browser."),
			codeBlock(id.export()),
			el("button", { class: "small danger", onclick: removeIdentity }, "Remove from this browser")))
}

function removeIdentity() {
	if (!confirm("Remove the identity from this browser?")) return
	localStorage.removeItem(STORE)
	localStorage.removeItem(VOTED) // the note of what it voted in goes with it
	route()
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

// The polls this browser's identity has voted in, so that the page says so instead of offering a
// second vote, which the realm would refuse after taking the fee. The note stays in this browser:
// the chain does not know which member sent which vote.
const votedKey = (pid) => [net().chainid, version(), pid, commitmentOf(identity())].join("/")
const votedIn = () => JSON.parse(localStorage.getItem(VOTED) || "{}")
const hasVoted = (pid) => Boolean(votedIn()[votedKey(pid)])
function rememberVote(pid) {
	localStorage.setItem(VOTED, JSON.stringify({ ...votedIn(), [votedKey(pid)]: true }))
}

// Throwaway wallet: a key in this browser that only ever sends votes, so the address that joined a
// group never does. Votes sent from one wallet are linked to each other on chain, and the members
// their polls have in common narrow down who sent them, so the page asks for a new wallet per poll.

const list = (key) => JSON.parse(localStorage.getItem(key) || "[]")

// newBurner replaces the throwaway wallet. The old key is kept aside, not shown, so that coins
// left in it are not lost.
function newBurner() {
	const old = localStorage.getItem(BURNER)
	if (old) localStorage.setItem(BURNER_OLD, JSON.stringify([...list(BURNER_OLD), old]))
	localStorage.setItem(BURNER, newBurnerKey())
	localStorage.removeItem(BURNER_SENT)
	route()
}

// renderBurner shows the wallet. Its balance is read from the chain only when asked for, and when
// a vote is about to be sent: asking on every page would tell the RPC node, again and again, that
// this browser cares about this address.
async function renderBurner(ugnot = null) {
	const n = net()
	const key = localStorage.getItem(BURNER)
	if (!key) {
		show("burner",
			el("p", {}, "A vote sent from the address you joined with would show who you are. Hush can keep a throwaway wallet in this browser that only sends votes."),
			el("button", { class: "small", onclick: newBurner }, "Make a throwaway wallet"))
		return
	}
	const address = await (await burner(n.rpc, key)).getAddress()
	const sent = list(BURNER_SENT).length
	const cost = `A vote takes about ${gnot(VOTE_COST)} GNOT: a ${gnot(VOTE_FEE)} fee and a storage deposit of 0.1 to 0.2. `
	const parts = [
		el("p", {}, "Throwaway wallet:"),
		codeBlock(address),
		el("p", ugnot === null ? { id: "burner-balance" } : { id: "burner-balance", "data-ugnot": String(ugnot) },
			ugnot === null ? cost : `Balance ${gnot(ugnot)} GNOT. ` + cost,
			n.faucet ? el("a", { href: n.faucet, target: "_blank", rel: "noopener" }, "Get test GNOT from the faucet") : "",
			" ", el("button", { class: "small", onclick: refreshBurner }, "Check balance")),
		el("p", { class: "warn" }, "Fund it from the faucet, not from your own address, and never join a group with it."),
	]
	if (sent) {
		parts.push(el("p", { id: "burner-used", class: "warn" },
			`This wallet has sent a vote in ${sent} poll${sent > 1 ? "s" : ""}. Votes from one wallet are linked to each other on chain, and the members those polls have in common narrow down who sent them. Use a new wallet for each poll. `,
			el("button", { class: "small", onclick: newBurner }, "Make a new throwaway wallet")))
	}
	show("burner", ...parts)
}

// refreshBurner reads the balance from the chain and, if a proof is waiting, offers to send it.
// The rest of the page, and the proof, stay as they are.
async function refreshBurner() {
	const key = localStorage.getItem(BURNER)
	if (!key) return
	const n = net()
	const address = await (await burner(n.rpc, key)).getAddress()
	await renderBurner(await balanceOf(n.rpc, address).catch(() => 0))
	const waiting = $("proof")?.dataset.vote
	if (waiting) showProof(JSON.parse(waiting), $("proof").dataset.secs)
}

const funded = () => Number($("burner-balance")?.dataset.ugnot || 0) >= VOTE_COST

async function sendFromBurner(v) {
	const n = net()
	$("send").disabled = true
	show("sent", el("p", {}, "Sending from the throwaway wallet…"))
	try {
		const wallet = await burner(n.rpc, localStorage.getItem(BURNER))
		const res = await sendCall(wallet, realm(), "Vote", voteArgs(v), VOTE_GAS, VOTE_MAX_DEPOSIT)
		const text = `Vote counted (transaction ${res.hash}).`
		rememberVote(v.poll)
		localStorage.setItem(BURNER_SENT, JSON.stringify([...list(BURNER_SENT), votedKey(v.poll)]))
		show("sent", el("p", { class: "ok" }, text))
		// Draw the page again for the new tally and balance, and keep the confirmation on it.
		flash = { poll: v.poll, text }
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

const pollState = (p) => (p.started === false ? "starts " + when(p.starts) : p.open ? "open" : "closed")

// joinGas is the gas to ask for when joining a group of n members. A join hashes at most once per
// tree level, at about 57M gas a hash, and the chain charges the fee asked for, not the gas used.
const joinGas = (n) => (40 + 70 * Math.max(1, Math.ceil(Math.log2(n + 1)))) * 1_000_000

// newPoll returns a link to the realm's form for a poll in a group that starts in startsIn minutes
// and runs for a day. The question and the options are written on the form.
const newPoll = (gid, startsIn) => helpLink(net().web, realm(), "CreatePoll", { groupID: String(gid), startsIn: String(startsIn), minutes: "1440" })

async function renderGroup(gid) {
	const n = net()
	const g = await groupInfo(n.rpc, realm(), gid)
	const id = identity()
	const parts = [el("h2", {}, g.name), el("p", {}, `Group ${g.id}: ${g.members} members, ${g.open ? "open to anyone" : "members added by the admin"}.`)]
	const joined = id ? (await members(n.rpc, realm(), gid, 0)).includes(commitmentOf(id)) : false
	if (joined) {
		parts.push(el("p", { id: "joined", class: "ok" }, "Your identity is a member of this group."))
	} else if (id && g.open) {
		const args = { groupID: String(gid), commitment: commitmentOf(id) }
		const gas = joinGas(g.members)
		parts.push(
			el("p", {}, "Join with your commitment. Sign with your wallet on the realm's page, or with gnokey:"),
			el("a", { class: "button", href: helpLink(n.web, realm(), "Join", args), target: "_blank", rel: "noopener" }, "Join on gnoweb"),
			codeBlock(gnokeyCall(realm(), "Join", Object.values(args), { chainid: n.chainid, remote: n.rpc, gas })),
			el("p", {}, `Joining takes the fee you set (${gnot(gas / 1000)} GNOT in this command) and a storage deposit that grows with the group: 0.6 to 1.5 GNOT for the first members.`))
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
			el("li", {}, el("a", { href: link("poll", p.id) }, p.question), ` (${pollState(p)})`))))
	}
	if (g.open && version() === "2") {
		parts.push(el("p", { id: "new-poll" }, "Anyone can open a poll in an open group. A poll is for the members who had joined before it starts, so join first. ",
			el("a", { href: newPoll(gid, 0), target: "_blank", rel: "noopener" }, "Open a poll that starts now"),
			" to vote at once, or ",
			el("a", { href: newPoll(gid, 1440), target: "_blank", rel: "noopener" }, "one that starts in a day"),
			" to give people time to join. On the realm's form, write the question and the options, separated by |."))
	}
	show("view", ...parts)
}

async function renderPoll(pid) {
	const n = net()
	const p = await pollInfo(n.rpc, realm(), pid)
	const id = identity()
	const total = p.tally.reduce((a, b) => a + b, 0)
	const rows = p.options.map((o, i) => el("tr", {}, el("td", {}, o), el("td", { class: "num" }, String(p.tally[i])),
		el("td", {}, el("span", { class: "bar", style: `width:${total ? (p.tally[i] * 100) / total : 0}%` }))))
	const groupLink = () => el("a", { href: link("group", p.group) }, `group ${p.group}`)
	// Where this identity is among the group's members, in the order they joined: a poll is for
	// the first p.members of them.
	const waiting = p.started === false
	// A very large group may not fit in one answer: then only the poll's own members are read.
	const everyone = () => members(n.rpc, realm(), p.group, 0).catch(() => members(n.rpc, realm(), p.group, p.members))
	const place = id && (p.open || waiting) ? (await everyone()).indexOf(commitmentOf(id)) : -1
	const parts = [el("h2", {}, p.question)]
	if (version() === "1") parts.push(el("p", { class: "warn" }, "A poll in the first version of the Hush realm (v1)."))
	if (waiting) {
		parts.push(el("p", { id: "starts" }, `Poll ${p.id} in `, groupLink(),
			`. Starts ${when(p.starts)}, closes ${when(p.ends)}. It is for the members who join the group before it starts: ${p.members} so far.`))
		if (id) parts.push(el("p", { id: "place" }, place >= 0 ? "Your identity is in the group, so you can vote here once the poll starts." :
			"Your identity is not in the group yet: join it before the poll starts to vote here."))
	} else {
		parts.push(el("p", {}, `Poll ${p.id} in `, groupLink(),
			`: for the ${p.members} members who had joined when it started. ${p.open ? "Open until" : "Closed"} ${when(p.ends)}.`))
	}
	parts.push(el("table", {}, ...rows))
	if (!waiting) parts.push(el("p", {}, `${total} of ${p.members} members have voted.`))
	if (flash && flash.poll === pid) parts.push(el("p", { id: "counted", class: "ok" }, flash.text))
	flash = null
	if (p.open && !id) {
		parts.push(el("p", {}, "Create or import your identity above to vote."))
	} else if (p.open && hasVoted(pid)) {
		parts.push(el("p", { id: "voted" }, "You have voted in this poll from this browser. The realm counts one vote per member, and nobody can tell which vote is yours."))
	} else if (p.open && place >= 0 && place < p.members) {
		const select = el("select", { id: "option" }, ...p.options.map((o, i) => el("option", { value: String(i) }, o)))
		if (p.members < SMALL_GROUP) {
			parts.push(el("p", { id: "small", class: "warn" }, `This poll is for ${p.members} member${p.members > 1 ? "s" : ""}. A proof hides you among the members who vote: in a group this small, and above all if few of them vote, the tally can show how you voted.`))
		}
		parts.push(el("div", { class: "vote" }, select, el("button", { id: "prove", onclick: () => prove(pid) }, "Make my anonymous vote")), el("div", { id: "proof" }))
	} else if (p.open) {
		// Not one of the poll's members: say so before any proof is tried, and say what does work.
		const g = await groupInfo(n.rpc, realm(), p.group)
		const why = place >= 0 ? "You joined the group after this poll started, and a poll is for the members who had joined when it started. " :
			"This poll is for the members who had joined its group when it started, and your identity is not one of them. "
		const how = !g.open ? [] : version() !== "2" ? [] :
			["To vote yourself, go to ", groupLink(), place >= 0 ? " and open a poll that starts now." : ", join it, and open a poll that starts now."]
		parts.push(el("p", { id: "outside", class: "warn" }, why, ...how))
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
		$("proof").dataset.vote = JSON.stringify(v)
		$("proof").dataset.secs = secs
		// The vote is about to go out through this RPC node anyway: read the wallet's balance now.
		if (localStorage.getItem(BURNER)) await refreshBurner()
		else showProof(v, secs)
	} catch (e) {
		show("proof", el("p", { class: "error" }, e.message))
	} finally {
		$("prove").disabled = false
	}
}

// showProof shows a finished proof and the ways to send it.
function showProof(v, secs) {
	const n = net()
	const args = { pollID: String(v.poll), option: String(v.option), nullifier: v.nullifier, points: v.points }
	show("proof",
		el("p", { class: "ok" }, `Proof made in ${secs} s. It shows you are a member and fixes your vote; it does not show who you are.`),
		funded()
			? el("div", {}, el("button", { id: "send", onclick: () => sendFromBurner(v) }, "Send from my throwaway wallet"), el("div", { id: "sent" }))
			: el("p", { class: "warn" }, `Fund your throwaway wallet above with at least ${gnot(VOTE_COST)} GNOT to send it from there, or send it another way below.`),
		el("details", {}, el("summary", {}, "Other ways to send it"),
			el("p", {}, "Anyone can send a vote: the proof is all the realm checks, and nobody can change the option inside. Do not send it from the address you joined with."),
			el("a", { class: "button", href: helpLink(n.web, realm(), "Vote", args), target: "_blank", rel: "noopener" }, "Send on gnoweb"),
			codeBlock(gnokeyCall(realm(), "Vote", voteArgs(v), { chainid: n.chainid, remote: n.rpc })),
			el("p", {}, "As JSON, for someone who sends it for you:"),
			codeBlock(JSON.stringify(v))))
	$("proof").dataset.vote = JSON.stringify(v)
	$("proof").dataset.secs = secs
}

// renderHome lists the realm's latest groups and polls.
async function renderHome() {
	const n = net()
	const latest = async (count, info) => {
		const total = await qevalInt(n.rpc, realm(), count)
		const ids = Array.from({ length: Math.min(total, 10) }, (_, i) => total - i)
		const read = await Promise.allSettled(ids.map((id) => info(n.rpc, realm(), id)))
		return read.filter((r) => r.status === "fulfilled").map((r) => r.value)
	}
	const [groups, polls] = await Promise.all([latest("GroupCount()", groupInfo), latest("PollCount()", pollInfo)])
	const parts = []
	if (groups.length) parts.push(el("h2", {}, "Groups"), el("ul", { id: "groups" }, ...groups.map((g) =>
		el("li", {}, el("a", { href: link("group", g.id) }, g.name), ` (${g.members} members, ${g.open ? "open to anyone" : "closed"})`))))
	if (polls.length) parts.push(el("h2", {}, "Polls"), el("ul", { id: "polls" }, ...polls.map((p) =>
		el("li", {}, el("a", { href: link("poll", p.id) }, p.question), ` (${pollState(p)})`))))
	parts.push(el("p", {}, groups.length ? "The latest on the " : "Nothing yet on the ",
		el("a", { href: n.web + realm().replace(/^gno\.land/, "") }, "Hush realm"),
		`. Any poll or group opens with #v=${version()}&poll=<id> or #v=${version()}&group=<id> after this address.`))
	show("view", ...parts)
}

async function route() {
	renderIdentity()
	renderBurner().catch((e) => show("burner", el("p", { class: "error" }, "Throwaway wallet: " + e.message)))
	const q = params()
	if (!version()) {
		$("network").textContent = net().name
		show("view", el("p", { class: "error" }, `This link is for version ${q.get("v")} of the Hush realm, which this client does not know.`))
		return
	}
	$("network").textContent = net().name + (version() === "1" ? " · realm v1" : "")
	try {
		if (q.get("poll")) await renderPoll(Number(q.get("poll")))
		else if (q.get("group")) await renderGroup(Number(q.get("group")))
		else await renderHome()
	} catch (e) {
		show("view", el("p", { class: "error" }, "Could not read the chain: " + e.message))
	}
}

window.addEventListener("hashchange", route)
route()
