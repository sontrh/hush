// Package plain is circomlib's Poseidon hash with two inputs (t = 3) written in plain Gno: Montgomery
// multiplication on 64-bit limbs with math/bits, and the textbook round structure (a full matrix in
// every round). It is the baseline that hush/poseidon/v1 is measured against: its tests report
// about 770k gas for one multiplication and 672M gas for one hash.
//
// It is a test-only package and is not deployed.
package plain

const (
	fullRounds    = 8
	partialRounds = 57
)

// Hash2 returns Poseidon([a, b]).
func Hash2(a, b Elem) Elem {
	s := [3]elem{{}, a.v, b.v}
	for r := 0; r < fullRounds+partialRounds; r++ {
		for i := 0; i < 3; i++ {
			s[i] = add(s[i], rc[r*3+i])
		}
		if r < fullRounds/2 || r >= fullRounds/2+partialRounds {
			for i := 0; i < 3; i++ {
				s[i] = pow5(s[i])
			}
		} else {
			s[0] = pow5(s[0])
		}
		var n [3]elem
		for i := 0; i < 3; i++ {
			n[i] = add(add(mul(mds[i][0], s[0]), mul(mds[i][1], s[1])), mul(mds[i][2], s[2]))
		}
		s = n
	}
	return Elem{s[0]}
}
