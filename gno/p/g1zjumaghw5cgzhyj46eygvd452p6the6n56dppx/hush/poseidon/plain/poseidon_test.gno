package plain

import "testing"

// The gas of this test, less the 0.35M of an empty one, is the gas of one hash: run it with
// gno test -v.
func TestHash2(t *testing.T) {
	a, ok1 := FromDecimal("1")
	b, ok2 := FromDecimal("2")
	if !ok1 || !ok2 {
		t.Fatal("parse")
	}
	// circomlibjs poseidon([1, 2])
	if got := Hash2(a, b).Decimal(); got != "7853200120776062878684798364095072458815029376092732009249414926327459813530" {
		t.Fatalf("poseidon(1, 2) = %s", got)
	}
}

// The gas of this test over 1000 is the gas of one 256-bit modular multiplication.
func TestMul1000(t *testing.T) {
	a := rc[0]
	for i := 0; i < 1000; i++ {
		a = mul(a, rc[1])
	}
	if a == (elem{}) {
		t.Fatal("zero")
	}
}

func TestEmpty(t *testing.T) {}
