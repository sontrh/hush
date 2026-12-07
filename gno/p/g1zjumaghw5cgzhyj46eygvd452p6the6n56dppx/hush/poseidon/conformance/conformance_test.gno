package conformance

import (
	"encoding/hex"
	"testing"

	"gno.land/p/g1zjumaghw5cgzhyj46eygvd452p6the6n56dppx/hush/poseidon/v1"
)

func TestHash2EqualsCircomlibjs(t *testing.T) {
	if len(vectors) < 80 {
		t.Fatalf("only %d vectors", len(vectors))
	}
	for i, v := range vectors {
		a, _ := hex.DecodeString(v[0])
		b, _ := hex.DecodeString(v[1])
		if got := hex.EncodeToString(poseidon.Hash2(a, b)); got != v[2] {
			t.Fatalf("vector %d: Hash2(%s, %s) = %s, circomlibjs gives %s", i, v[0], v[1], got, v[2])
		}
	}
}
