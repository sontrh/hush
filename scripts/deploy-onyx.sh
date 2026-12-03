#!/usr/bin/env bash
# Publish the Hush packages and realm to the Onyx testnet.
#
# Onyx stores new code inert: a submitted package is parked until the chain's package approver
# enables it (status: https://gpas.onyx.testnets.gno.land). Run this again to see where each
# package stands; a package that is already active or parked is skipped, and if the node cannot
# say which, the script stops rather than pay for a second submission.
#
# It signs with a testnet hot key whose password is read from a file outside the repository
# straight into gnokey, and never printed.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
source "$ROOT/env.sh"

KEYS="${HUSH_KEYS:-$HOME/.gnome-tavern-keys}" # gnokey home; also holds the file "password"
KEY="${HUSH_KEY:-tavern}"
CHAIN=onyx-1
RPC="${ONYX_RPC:-https://rpc.onyx.testnets.gno.land:443}"

NS="$(gnokey list -home "$KEYS" | sed -n "s/.* $KEY (local) - addr: \(g1[a-z0-9]*\).*/\1/p")"
[[ -n "$NS" ]] || {
	echo "no key named '$KEY' in $KEYS"
	exit 1
}
# path and gas wanted, in dependency order
PACKAGES=(
	"gno.land/p/$NS/hush/poseidon/v1 300000000"
	"gno.land/p/$NS/hush/leanimt/v1 100000000"
	"gno.land/p/$NS/hush/semaphore/v1 200000000"
	"gno.land/r/$NS/hush/v2 200000000"
)
[[ -d "$ROOT/gno/r/$NS/hush/v2" ]] || {
	echo "the source tree is not under the namespace of key '$KEY' ($NS)"
	exit 1
}
[[ -r "$KEYS/password" ]] || {
	echo "$KEYS/password is missing: a file holding only the key's password"
	exit 1
}

# state prints active, parked or absent for a package path, and fails if the node's answers do
# not settle it.
state() {
	local files parked
	files="$(gnokey query vm/qfile -data "$1" -remote "$RPC" 2>&1 || true)"
	if grep -q '^data: ' <<<"$files" && grep -q 'gnomod.toml' <<<"$files"; then
		echo active
		return
	fi
	parked="$(gnokey query vm/qinertpaths -data "$1" -remote "$RPC" 2>&1 || true)"
	grep -q '^height: ' <<<"$parked" || return 1
	if sed 's/^data: //' <<<"$parked" | grep -Fxq "$1"; then
		echo parked
		return
	fi
	grep -q 'is not available' <<<"$files" || return 1
	echo absent
}

tx() { # tx <gnokey maketx args...>: broadcast, print a summary, fail unless it succeeded
	local out
	out="$(gnokey maketx "$@" -broadcast -chainid "$CHAIN" -remote "$RPC" \
		-insecure-password-stdin -home "$KEYS" "$KEY" <"$KEYS/password" 2>&1 || true)"
	out="$(grep -v -i 'enter password' <<<"$out" || true)"
	if [[ "$out" == *"OK!"* ]]; then
		grep -E 'OK!|GAS USED|HEIGHT|STORAGE|TOTAL TX COST|TX HASH' <<<"$out" | sed 's/^/    /' || true
		return 0
	fi
	echo "    transaction failed:"
	head -12 <<<"$out" | sed 's/^/    /'
	return 1
}

balance() { gnokey query "bank/balances/$NS" -remote "$RPC" 2>&1 | sed -n 's/^data: "\(.*\)"/\1/p'; }

echo "key $KEY = $NS, balance $(balance) on $CHAIN"
for entry in "${PACKAGES[@]}"; do
	read -r pkg gas <<<"$entry"
	st="$(state "$pkg")" || {
		echo "cannot tell whether $pkg is already submitted; try again later"
		exit 1
	}
	case "$st" in
	active) echo "active:  $pkg" ;;
	parked) echo "waiting for the approver: $pkg" ;;
	absent)
		echo "submitting $pkg"
		tx addpkg -pkgpath "$pkg" -pkgdir "$ROOT/gno/${pkg#gno.land/}" -gas-fee "$((gas / 1000))ugnot" -gas-wanted "$gas"
		;;
	esac
done
echo "balance now $(balance)"
