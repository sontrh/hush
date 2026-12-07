#!/usr/bin/env bash
# End-to-end run on a local gnodev chain: three members join an open group with their own
# addresses, a poll opens, each member makes a Semaphore proof with the command-line client, an
# unrelated account sends two of the votes and a throwaway key sends the third. A repeated vote,
# and a vote in a poll set to start later, must be refused, and the tally must be right. Prints
# the gas of each step.
#
# Needs gno, gnodev and gnokey on PATH, and node with the dependencies installed (npm ci).
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PORT="${PORT:-36657}" # not 26657, so it can run next to a real node
RPC="http://127.0.0.1:$PORT"
NS=g1zjumaghw5cgzhyj46eygvd452p6the6n56dppx
REALM="gno.land/r/$NS/hush/v2"
WORK="$(mktemp -d)"
export GNOHOME="$WORK/gnohome"
# gnodev's well-known public test key, funded at genesis.
TEST1_MNEMONIC="source bonus chronic canvas draft south burst lottery vacant surface solve popular case indicate oppose farm nothing bullet exhibit title speed wink action roast"

cleanup() {
	[[ -n "${DEV:-}" ]] && kill "$DEV" 2>/dev/null || true
	rm -rf "$WORK"
}
trap cleanup EXIT

(cd "$ROOT/gno" && exec gnodev local -no-web -no-watch -node-rpc-listener "127.0.0.1:$PORT" >"$WORK/gnodev.log" 2>&1) &
DEV=$!
for _ in $(seq 1 60); do
	curl -sf "$RPC/status" >/dev/null && break
	sleep 2
done
curl -sf "$RPC/status" >/dev/null || {
	cat "$WORK/gnodev.log"
	exit 1
}

addkey() { printf '%s\n\n\n' "$2" | gnokey add "$1" -recover -insecure-password-stdin -home "$GNOHOME" >/dev/null 2>&1; }
newkey() { printf '\n\n' | gnokey add "$1" -insecure-password-stdin -home "$GNOHOME" >/dev/null 2>&1; }
addr() { gnokey list -home "$GNOHOME" | sed -n "s/.* $1 (local) - addr: \(g1[a-z0-9]*\).*/\1/p"; }

addkey test1 "$TEST1_MNEMONIC"

FAILS=0
GAS_LOG="$WORK/gas"
# tx <key> <gas> <gnokey args...>: prints gnokey's output; records the gas used
tx() {
	local key=$1 gas=$2
	shift 2
	echo "" | gnokey maketx "$@" -gas-fee "$((gas / 1000 + 1))ugnot" -gas-wanted "$gas" -broadcast -chainid dev \
		-remote "$RPC" -insecure-password-stdin -home "$GNOHOME" "$key" 2>&1 || true
}
call() { # call <key> <gas> <label> <func> [args...]
	local key=$1 gas=$2 label=$3 fn=$4
	shift 4
	local a=() out
	for x in "$@"; do a+=(-args "$x"); done
	out="$(tx "$key" "$gas" call -pkgpath "$REALM" -func "$fn" "${a[@]}")"
	echo "$label $(echo "$out" | sed -n 's/GAS USED: *//p')" >>"$GAS_LOG"
	echo "$out"
}
check() { # check <name> <output> <expected substring>
	if grep -qF -- "$3" <<<"$2"; then echo "ok   $1"; else
		echo "FAIL $1"
		echo "$2" | grep -E "^panic|^Data:|log:" | head -4
		FAILS=$((FAILS + 1))
	fi
}
hush() { node "$ROOT/client/cli.mjs" --rpc "$RPC" --realm "$REALM" "$@"; }

# Three members, each with an address of their own, funded by test1.
for m in m1 m2 m3; do
	newkey "$m"
	tx test1 2000000 send -to "$(addr "$m")" -send 1000000000ugnot >/dev/null
	hush identity new "$WORK/$m.id" >"$WORK/$m.commitment"
done

check "create an open group" "$(call test1 20000000 CreateGroup CreateGroup "Gnome Tavern" true)" "OK!"
for m in m1 m2 m3; do
	check "$m joins" "$(call "$m" 500000000 "Join($m)" Join 1 "$(cat "$WORK/$m.commitment")")" "OK!"
done
check "an address joins once" "$(call m1 500000000 rejected Join 1 "$(cat "$WORK/m2.commitment")")" "already joined"
check "open a poll" "$(call test1 20000000 CreatePoll CreatePoll 1 "Pizza or pho?" "Pizza|Pho|Both" 0 60)" "OK!"
check "set a poll to start in an hour" "$(call test1 20000000 "CreatePoll(later)" CreatePoll 1 "Tea or coffee?" "Tea|Coffee" 60 60)" "OK!"
check "the client will not prove before the start" "$(hush vote "$WORK/m1.id" 2 0 --json 2>&1)" "the poll starts at"

# Each member proves locally; test1, which never joined, sends every vote.
vote_args() { hush vote "$WORK/$1.id" 1 "$2" --json | node -e 'const v=JSON.parse(require("fs").readFileSync(0));console.log([v.poll,v.option,v.nullifier,v.points].join(" "))'; }
read -r P O N PTS < <(vote_args m1 1)
check "m1's proof does not fit another option" "$(call test1 100000000 rejected Vote "$P" 0 "$N" "$PTS")" "not valid"
check "m1 votes (sent by test1)" "$(call test1 100000000 Vote Vote "$P" "$O" "$N" "$PTS")" "OK!"
check "m1 cannot vote again" "$(call test1 100000000 rejected Vote "$P" "$O" "$N" "$PTS")" "already voted"
check "no vote before a poll starts" "$(call test1 100000000 rejected Vote 2 "$O" "$N" "$PTS")" "the poll starts at"
read -r P O N PTS < <(vote_args m2 1)
check "m2 votes" "$(call test1 100000000 Vote Vote "$P" "$O" "$N" "$PTS")" "OK!"
# m3 sends from a throwaway key of its own (funded here by test1; on a testnet, by the faucet).
burner="$(hush burner new "$WORK/m3.burner")"
tx test1 2000000 send -to "$burner" -send 200000000ugnot >/dev/null
check "m3 votes from a throwaway key" "$(hush vote "$WORK/m3.id" 1 2 --send "$WORK/m3.burner" 2>&1)" "sent from $burner"
before="$(hush burner show "$WORK/m3.burner")"
check "a second vote is refused in the realm's words" "$(hush vote "$WORK/m3.id" 1 2 --send "$WORK/m3.burner" 2>&1)" "hush: this identity has already voted in this poll"
check "and is not sent: it costs the throwaway key nothing" "$(hush burner show "$WORK/m3.burner")" "$before"
check "a poll that does not exist is named plainly" "$(hush poll 99 2>&1)" "hush: no such poll"
check "the tally is 0 / 2 / 1" "$(hush poll 1)" '"tally": [
    0,
    2,
    1
  ]'

echo
echo "gas used:"
grep -v '^rejected' "$GAS_LOG" | awk '{printf "  %-18s %12s\n", $1, $2}'
[[ $FAILS -eq 0 ]] && echo "all checks passed" || {
	echo "$FAILS checks failed"
	exit 1
}
