# Hush

Anonymous polls for groups on gno.land. Members prove with a zero-knowledge proof that they are in the
group, without saying who they are, and each member votes once per poll.

- Web client: https://sontrh.github.io/hush/
- Realm on the Onyx testnet: [`gno.land/r/g1zjumag…/hush/v2`](https://onyx.testnets.gno.land/r/g1zjumaghw5cgzhyj46eygvd452p6the6n56dppx/hush/v2)
- A live poll with anonymous votes: [What should the tavern pour on Friday?](https://onyx.testnets.gno.land/r/g1zjumaghw5cgzhyj46eygvd452p6the6n56dppx/hush/v2:poll/1)
- Demo video (2:45, English captions): https://youtu.be/o6m-SbWGqs8

The group's Merkle tree is built by the realm itself, on chain, with a Poseidon hash made cheap
enough for gno.land. Nobody publishes a group root that everyone has to trust.

![Left: the Hush web client makes the proof in the browser and sends the vote from a throwaway wallet. Right: the poll on gnoweb with three anonymous votes, and a poll set to start later.](docs/hush.png)

*Left, the web client: the proof is made in the browser and sent from a throwaway wallet. Right, the
realm on gnoweb: poll 1 after the vote, and poll 2, set to start later for everyone who joins first.*

## Why

Everything on gno.land is tied to an address: a GovDAO vote, a board post, a poll answer. That is
right for governance, and wrong for a team retro, a salary survey or a "should we ship on Friday?":
people answer differently when everyone can see who said what.

Hush brings [Semaphore](https://semaphore.pse.dev) to gno.land. A member proves "my identity is one
of this group's members, and this is my one vote" and the realm checks the proof on chain. Nobody,
including the realm, learns which member voted for what.

A proof of membership is only as good as the group root it is checked against. Semaphore's tree is
hashed with Poseidon, which costs 672M gas per hash in plain Gno, so the easy way out is to keep the
tree off chain and have someone publish its root, and then everyone has to trust that publisher not
to slip in members of their own. Hush computes Poseidon with gno.land's native `modexp` for 45.6M
gas per hash and builds the tree in the realm: a group's root is only ever what its joins made.

## How it works

1. **Identity.** A member makes a Semaphore identity in the browser. Its secret stays there; the
   chain only ever sees its *commitment*, a hash of the public key.
2. **Group.** Commitments go into a group, an append-only Merkle tree (zk-kit's LeanIMT, hashed with
   Poseidon) that the realm builds on chain. In an open group anyone joins once per address; in a
   closed group the admin adds members.
3. **Poll.** A poll is for the members who joined its group before it started, so joining later
   cannot stuff it. It starts when it is created or at a time set in advance, which lets people
   join first: each join records the root it made, and the poll uses the last root from before its
   start.
4. **Vote.** The member's browser makes a Semaphore proof that their commitment is in the snapshot,
   bound to the option they chose and to the poll. It comes with a *nullifier*, which is the same
   every time one identity votes in one poll and unrelated across polls. The realm verifies the proof
   with the native BN254 pairing, refuses a nullifier it has seen, and counts the vote. Every proof
   for a poll is made at the same tree depth, fixed when the poll opens, so a proof says nothing
   about where in the tree its member sits.

Anyone can send a vote: the proof, not the sender, decides who may vote, and nobody can change the
option inside it. So the vote never has to come from the address that joined: the web client keeps
a throwaway wallet in the browser, funded from the faucet, that only ever sends votes.

## For other realms

The three packages are general and independent of the poll realm:

| Package | What it is |
|---|---|
| `p/.../hush/poseidon/v1` | circomlib's Poseidon hash (2 inputs), equal to circomlibjs `poseidon2` |
| `p/.../hush/leanimt/v1` | the LeanIMT Merkle tree that a Semaphore group is |
| `p/.../hush/semaphore/v1` | verification of Semaphore v4 proofs (tree depths 1 to 32) |

Any realm can add anonymous actions with them: keep a `leanimt.Tree` of members, choose a scope per
action, fix the depth proofs must use, and accept a proof once per nullifier:

```go
depth := members.Depth() // the same for every prover: a shorter proof would point at its member
if depth < 1 {
	depth = 1
}
proof := semaphore.Proof{Depth: depth, Root: members.Root(), Nullifier: n, Message: msg, Scope: scope, Points: pts}
if err := semaphore.Verify(proof); err != nil || used[string(n)] {
	panic("not a member, or already done")
}
used[string(n)] = true
```

## Making Poseidon affordable

Semaphore's tree uses Poseidon, which is built from 256-bit modular multiplications. Written in plain
Gno, one multiplication costs about 770k gas and one hash 672M gas, more than a fifth of a block.
Hush never multiplies in Gno code. It uses the native `crypto/modexp` for all the arithmetic:

- the S-box `x^5 mod p` is one `ModExp(x, 5, p)`;
- a product `y·s` is the middle 64-byte window of the exact square `(y·2^512 + s)^2`, taken
  modulo `2^1536` so nothing wraps;
- a sum is one `ModExp(concat(slots), 1, p)`: each 64-byte slot of a concatenation counts `ρ^k`
  times (`ρ = 2^512 mod p`), so the stored multipliers are divided by `ρ^k` in advance.

With circomlib's sparse partial rounds that is 45.6M gas per hash, 15 times less. The constants are
generated from circomlibjs by [`tools/gen_poseidon.py`](tools/gen_poseidon.py), which first checks the
scheme against circomlib's reference permutation.

Gas in real transactions (local chain, gno v1.8.0-rc.1, the Onyx version):

| Transaction | Gas |
|---|---:|
| Join a group (one hash per tree level that changes; at most ⌈log2 n⌉) | ~56M per hash |
| Open a poll (now, or set to start later) | 7.8M |
| Vote (verify the proof, record the nullifier) | 31M |

## Try it

On the web: open the client, create an identity, join a group from its page, make a throwaway
wallet and fund it from the faucet, and vote in a poll. A group's page also opens the realm's form
for a new poll, which can be set to start later so that people can join first. The client makes the proof in the browser
(about a second; the first time it also downloads the Semaphore keys) and sends it from the
throwaway wallet. It can also open the realm's form on gnoweb with the arguments filled in, or print
the gnokey command, for a vote someone else sends.

On the command line:

```sh
npm ci
node client/cli.mjs identity new me.id                  # prints your commitment
node client/cli.mjs poll 1                              # the poll, its options and tally
node client/cli.mjs vote me.id 1 0 --key mykey --chainid onyx-1   # prints the gnokey command
node client/cli.mjs burner new spare.key                # a throwaway key; fund it from the faucet
node client/cli.mjs vote me.id 1 0 --send spare.key     # prove and send from the throwaway key
```

## Tests

```sh
make tools      # gno, gnokey and gnodev at the Onyx version, in .tools/
npm ci
make test       # unit tests of the packages and the realm
make e2e        # real transactions on a local gnodev chain
make web-e2e    # the web client in headless Chromium against a local chain
```

- Poseidon is checked against circomlibjs on random inputs; the tree against the roots
  `@semaphore-protocol/group` computes after each of 20 insertions; the verifier against real proofs
  from `@semaphore-protocol/core` at depths 1 to 5, and against tampered ones.
- The realm tests vote with real proofs: a double vote, a proof for another option, another poll or a
  later group root, and a member who joined after the poll started are all refused, for a poll that
  starts at once and for one set to start later.
- `make e2e`: three members join from their own addresses, an account that never joined sends all
  three votes, a repeated vote and a vote before a poll's start are refused, and the tally is right.
- `make e2e` also sends one vote from a throwaway key with the JavaScript signer the web client uses.
- `make web-e2e`: identity, join, throwaway wallet, proof in the page, vote sent from the throwaway
  wallet, tally, a poll set to start later, and the gnoweb form link.

CI runs all of it on every push.

## Limits

- **Trusted setup.** Proofs are checked with the keys of the Semaphore v4 trusted-setup ceremony.
- **Sender address.** The chain shows which address sent each Vote. Send from the throwaway wallet
  (or have someone else send), never from the address you joined with. Votes sent from one throwaway
  wallet can be linked to each other, though not to a member; fund it from the faucet, not from your
  own address.
- **Open groups** are limited to one commitment per address, which does not stop one person with many
  addresses. Use a closed group when that matters.
- **No removal.** Groups only grow; a poll's snapshot fixes who may vote in it.
- **Join times are public.** Joins are transactions, so anyone can see who joined before a poll
  started; the proof still hides which of them voted for what.
- **Cost of joining** on Onyx: about 0.06 GNOT of gas per tree level hashed (at most ⌈log2 n⌉),
  plus a storage deposit for the new tree nodes and records, 0.6 to 1.5 GNOT for the demo's joins.
  A vote stores only its nullifier.

## Deployment

Live on the Onyx testnet (`onyx-1`) since 2026-11-29, published with
[`scripts/deploy-onyx.sh`](scripts/deploy-onyx.sh). Realm v2, which adds polls that start later,
replaced v1 on 2026-12-03; v1 and its demo poll stay on chain, and the web client still opens them
from v1's links.

| Path | Deploy gas | Storage |
|---|---:|---:|
| [`p/g1zjumag…/hush/poseidon/v1`](https://onyx.testnets.gno.land/p/g1zjumaghw5cgzhyj46eygvd452p6the6n56dppx/hush/poseidon/v1) | 103M | 32 KB |
| [`p/g1zjumag…/hush/leanimt/v1`](https://onyx.testnets.gno.land/p/g1zjumaghw5cgzhyj46eygvd452p6the6n56dppx/hush/leanimt/v1) | 12M | 3 KB |
| [`p/g1zjumag…/hush/semaphore/v1`](https://onyx.testnets.gno.land/p/g1zjumaghw5cgzhyj46eygvd452p6the6n56dppx/hush/semaphore/v1) | 57M | 68 KB |
| [`r/g1zjumag…/hush/v2`](https://onyx.testnets.gno.land/r/g1zjumaghw5cgzhyj46eygvd452p6the6n56dppx/hush/v2) | 49M | 37 KB |
| [`r/g1zjumag…/hush/v1`](https://onyx.testnets.gno.land/r/g1zjumaghw5cgzhyj46eygvd452p6the6n56dppx/hush/v1) (first version) | 37M | 33 KB |

The demo on realm v2: the open group *Gnome Tavern*, which three members joined from their own
addresses (Join used 9M, 57M and 60M gas: no hash for the first member, then one and two levels),
poll 1, where they voted from throwaway wallets, and poll 2, *What should Hush build next?*, set to
start on 2026-12-10 at 23:59 UTC for everyone who joins the group before then. Opening each poll
used 7.8M gas.

## License

MIT
