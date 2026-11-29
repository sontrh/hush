#!/usr/bin/env node
// Hush on the command line.
//
//   node client/cli.mjs identity new <file>        make an identity, save its secret to <file> (mode 600)
//   node client/cli.mjs identity show <file>       print the identity's commitment (what Join takes)
//   node client/cli.mjs poll <id>                  print a poll
//   node client/cli.mjs vote <file> <poll> <option> [--key name --chainid id]
//                                                  prove membership and print the Vote arguments and gnokey command
//   node client/cli.mjs burner new|show <file>     a throwaway key that only pays for votes: print its address (and balance)
//   node client/cli.mjs vote <file> <poll> <option> --send <burner file>
//                                                  prove membership and send the vote from the throwaway key
//
// --rpc and --realm (or HUSH_RPC, HUSH_REALM) choose the chain; the default is the Onyx testnet.
import { readFileSync, writeFileSync, existsSync } from "fs"
import { Identity, commitmentOf, pollInfo, makeVote, voteArgs, gnokeyCall, newBurnerKey, burner, balanceOf, sendCall } from "./lib.mjs"

const DEFAULT_RPC = "https://rpc.onyx.testnets.gno.land:443"
const DEFAULT_REALM = "gno.land/r/g1zjumaghw5cgzhyj46eygvd452p6the6n56dppx/hush/v1"

const argv = process.argv.slice(2)
const flag = (name, fallback) => {
	const i = argv.indexOf(`--${name}`)
	if (i < 0) return fallback
	const v = argv[i + 1]
	argv.splice(i, 2)
	return v
}
const rpc = flag("rpc", process.env.HUSH_RPC || DEFAULT_RPC)
const realm = flag("realm", process.env.HUSH_REALM || DEFAULT_REALM)
const key = flag("key", "<key>")
const chainid = flag("chainid", "<chain-id>")
const send = flag("send", "")
const json = argv.includes("--json") && argv.splice(argv.indexOf("--json"), 1)

const load = (file) => Identity.import(readFileSync(file, "utf8").trim())

async function main() {
	const [cmd, sub, ...rest] = argv
	if (cmd === "identity" && sub === "new") {
		const [file] = rest
		if (!file) throw new Error("usage: identity new <file>")
		if (existsSync(file)) throw new Error(`${file} exists; not overwriting an identity`)
		const id = new Identity()
		writeFileSync(file, id.export() + "\n", { mode: 0o600 })
		console.log(commitmentOf(id))
	} else if (cmd === "identity" && sub === "show") {
		console.log(commitmentOf(load(rest[0])))
	} else if (cmd === "burner" && sub === "new") {
		const [file] = rest
		if (!file) throw new Error("usage: burner new <file>")
		if (existsSync(file)) throw new Error(`${file} exists; not overwriting a key`)
		const key = newBurnerKey()
		writeFileSync(file, key + "\n", { mode: 0o600 })
		console.log(await (await burner(rpc, key)).getAddress())
	} else if (cmd === "burner" && sub === "show") {
		const address = await (await burner(rpc, readFileSync(rest[0], "utf8").trim())).getAddress()
		console.log(address, (await balanceOf(rpc, address)) + "ugnot")
	} else if (cmd === "poll") {
		console.log(JSON.stringify(await pollInfo(rpc, realm, Number(sub)), null, 2))
	} else if (cmd === "vote") {
		const [poll, option] = rest
		const v = await makeVote(load(sub), rpc, realm, Number(poll), Number(option))
		if (send) {
			const wallet = await burner(rpc, readFileSync(send, "utf8").trim())
			const res = await sendCall(wallet, realm, "Vote", voteArgs(v))
			console.log(`sent from ${await wallet.getAddress()}: ${res.hash}`)
		} else if (json) console.log(JSON.stringify(v))
		else console.log(gnokeyCall(realm, "Vote", voteArgs(v), { key, chainid, remote: rpc }))
	} else {
		throw new Error("usage: identity new|show <file> | burner new|show <file> | poll <id> | vote <file> <poll> <option> [--send <burner file>]")
	}
}

main().then(() => process.exit(0), (e) => {
	console.error("hush:", e.message)
	process.exit(1)
})
