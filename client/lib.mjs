// Shared by the Hush command line (cli.mjs) and the web client (web/main.mjs): read a poll from
// the chain, rebuild its group, make the Semaphore proof, and format the Vote arguments.
import { Identity, Group, generateProof } from "@semaphore-protocol/core"
import { GnoWallet, GnoJSONRPCProvider } from "@gnolang/gno-js-client"
import { TransactionEndpoint } from "@gnolang/tm2-js-client"

export { Identity }

export const hex32 = (x) => BigInt(x).toString(16).padStart(64, "0")

const b64 = (s) => (typeof Buffer !== "undefined" ? Buffer.from(s).toString("base64") : btoa(unescape(encodeURIComponent(s))))
const unb64 = (s) => (typeof Buffer !== "undefined" ? Buffer.from(s, "base64").toString() : decodeURIComponent(escape(atob(s))))

// abciQuery runs a Tendermint2 ABCI query and returns the response data as text.
export async function abciQuery(rpc, path, data) {
	const res = await fetch(rpc, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "abci_query", params: { path, data: b64(data) } }),
	})
	const body = await res.json()
	if (body.error) throw new Error(`${path}: ${body.error.message} ${body.error.data || ""}`)
	const r = body.result.response.ResponseBase
	// The realm's own words ("no such poll") are in Error.value; Log is a stack trace.
	if (r.Error) throw new Error(r.Error.value || refusal(r.Log) || `${path}: ${JSON.stringify(r.Error)}`)
	return r.Data ? unb64(r.Data) : ""
}

// refusal returns the realm's own words for a refused call, from the chain's log, or "".
export const refusal = (log) => (String(log || "").match(/VM panic: ([^\n]*)/) || ["", ""])[1].trim()

// qevalString evaluates a call that returns a string in the realm, read-only, and returns the string.
export async function qevalString(rpc, realm, expr) {
	const out = await abciQuery(rpc, "vm/qeval", `${realm}.${expr}`)
	const m = out.match(/^\("([\s\S]*)" string\)\s*$/)
	if (!m) throw new Error(`unexpected qeval result: ${out.slice(0, 200)}`)
	return JSON.parse(`"${m[1]}"`)
}

// qevalInt evaluates a call that returns an int in the realm, read-only.
export async function qevalInt(rpc, realm, expr) {
	const out = await abciQuery(rpc, "vm/qeval", `${realm}.${expr}`)
	const m = out.match(/^\((\d+) int\)\s*$/)
	if (!m) throw new Error(`unexpected qeval result: ${out.slice(0, 200)}`)
	return Number(m[1])
}

export const pollInfo = async (rpc, realm, id) => JSON.parse(await qevalString(rpc, realm, `PollJSON(${id})`))
export const groupInfo = async (rpc, realm, id) => JSON.parse(await qevalString(rpc, realm, `GroupJSON(${id})`))

export async function members(rpc, realm, groupID, n) {
	const s = await qevalString(rpc, realm, `Members(${groupID}, ${n})`)
	return s ? s.split(",") : []
}

// commitmentOf returns an identity's commitment as 64 hex digits: what Join and AddMember take.
export const commitmentOf = (identity) => hex32(identity.commitment)

// makeVote proves that identity is in the poll's snapshot and returns the Vote arguments.
// The proof is made locally; nothing secret leaves this function.
export async function makeVote(identity, rpc, realm, pollID, option) {
	const poll = await pollInfo(rpc, realm, pollID)
	if (poll.started === false) throw new Error(`the poll starts at ${new Date(poll.starts * 1000).toISOString()}`)
	if (!poll.open) throw new Error("the poll is closed")
	if (poll.members === 0) throw new Error("nobody had joined the group when the poll started")
	if (!(option >= 0 && option < poll.options.length)) throw new Error("no such option")
	const leaves = await members(rpc, realm, poll.group, poll.members)
	const group = new Group(leaves.map((h) => BigInt("0x" + h)))
	if (hex32(group.root) !== poll.root) throw new Error("the members on chain do not give the poll's root")
	if (group.indexOf(identity.commitment) < 0) throw new Error("this identity is not among the members who had joined when the poll started")
	// Every proof for a poll is made at the poll's depth: the depth of a shorter proof would tell
	// where in the tree the voter is.
	const proof = await generateProof(identity, group, BigInt(option), BigInt("0x" + poll.scope), poll.depth)
	if (proof.merkleTreeDepth !== poll.depth) throw new Error("the proof was not made at the poll's depth")
	return {
		poll: pollID,
		option,
		nullifier: hex32(proof.nullifier),
		points: proof.points.map(hex32).join(","),
	}
}

// voteArgs is the argument list of the realm's Vote function, in order.
export const voteArgs = (v) => [String(v.poll), String(v.option), v.nullifier, v.points]

// gnokeyCall returns the gnokey command that sends a call; key and chain are the caller's.
export function gnokeyCall(realm, func, args, { key = "<key>", chainid = "<chain-id>", remote = "<rpc>", gas = 100000000 } = {}) {
	const a = args.map((x) => `-args "${x}"`).join(" ")
	return `gnokey maketx call -pkgpath ${realm} -func ${func} ${a} -gas-fee ${Math.ceil(gas / 1000)}ugnot -gas-wanted ${gas} -broadcast -chainid ${chainid} -remote ${remote} ${key}`
}

// helpLink returns a gnoweb link to the realm's form for func with its arguments filled in, where
// the user can sign with a wallet or copy the gnokey command.
export function helpLink(web, realm, func, params) {
	const q = Object.entries(params).map(([k, v]) => `&${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join("")
	return `${web.replace(/\/$/, "")}${realm.replace(/^gno\.land/, "")}$help&func=${func}${q}`
}

// A throwaway wallet: a key used only to pay for sending votes, so that the address that joined a
// group never sends a vote. Its private key is 32 random bytes in hex.
export const newBurnerKey = () => Array.from(crypto.getRandomValues(new Uint8Array(32)), (b) => b.toString(16).padStart(2, "0")).join("")

export async function burner(rpc, keyHex) {
	const key = Uint8Array.from(keyHex.match(/../g).map((h) => parseInt(h, 16)))
	const wallet = await GnoWallet.fromPrivateKey(key)
	wallet.connect(await GnoJSONRPCProvider.create(rpc))
	return wallet
}

// balanceOf returns an address's ugnot balance.
export async function balanceOf(rpc, address) {
	const out = await abciQuery(rpc, `bank/balances/${address}`, "")
	const m = out.match(/(\d+)ugnot/)
	return m ? Number(m[1]) : 0
}

// sendCall signs a call to the realm with wallet and waits for it to be committed. If the realm
// refuses the call, it throws with the realm's reason ("already voted", "the poll is closed").
export async function sendCall(wallet, realm, func, args, gas = 100_000_000) {
	try {
		return await wallet.callMethod(realm, func, args, TransactionEndpoint.BROADCAST_TX_COMMIT, undefined, undefined,
			{ gas_wanted: BigInt(gas), gas_fee: `${Math.ceil(gas / 1000)}ugnot` })
	} catch (e) {
		throw new Error(refusal(e.log) || e.message)
	}
}
