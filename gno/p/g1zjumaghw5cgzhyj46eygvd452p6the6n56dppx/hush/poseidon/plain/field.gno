package plain

import "math/bits"

// elem is an element of the BN254 scalar field in Montgomery form, little-endian 64-bit limbs.
type elem [4]uint64

var (
	modulus = elem{0x43e1f593f0000001, 0x2833e84879b97091, 0xb85045b68181585d, 0x30644e72e131a029}
	r2      = elem{0x1bb8e645ae216da7, 0x53fe3ab1e35c59e3, 0x8c49833d53bb8085, 0x216d0b17f4e44a5}
	plain1  = elem{1, 0, 0, 0}
)

const inv = 0xc2e1f593efffffff // -p^-1 mod 2^64

// madd returns hi, lo of a*b + c + d.
func madd(a, b, c, d uint64) (uint64, uint64) {
	hi, lo := bits.Mul64(a, b)
	var carry uint64
	lo, carry = bits.Add64(lo, c, 0)
	hi += carry
	lo, carry = bits.Add64(lo, d, 0)
	hi += carry
	return hi, lo
}

// mul returns a*b*R^-1 mod p (CIOS Montgomery multiplication).
func mul(a, b elem) elem {
	var t [6]uint64
	for i := 0; i < 4; i++ {
		var c uint64
		for j := 0; j < 4; j++ {
			c, t[j] = madd(a[j], b[i], t[j], c)
		}
		var carry uint64
		t[4], carry = bits.Add64(t[4], c, 0)
		t[5] = carry
		m := t[0] * inv
		c, _ = madd(m, modulus[0], t[0], 0)
		for j := 1; j < 4; j++ {
			c, t[j-1] = madd(m, modulus[j], t[j], c)
		}
		t[3], carry = bits.Add64(t[4], c, 0)
		t[4] = t[5] + carry
	}
	z := elem{t[0], t[1], t[2], t[3]}
	if t[4] != 0 || !less(z, modulus) {
		z = sub(z, modulus)
	}
	return z
}

func less(a, b elem) bool {
	for i := 3; i >= 0; i-- {
		if a[i] != b[i] {
			return a[i] < b[i]
		}
	}
	return false
}

func sub(a, b elem) elem {
	var z elem
	var borrow uint64
	for i := 0; i < 4; i++ {
		z[i], borrow = bits.Sub64(a[i], b[i], borrow)
	}
	return z
}

func add(a, b elem) elem {
	var z elem
	var carry uint64
	for i := 0; i < 4; i++ {
		z[i], carry = bits.Add64(a[i], b[i], carry)
	}
	if carry != 0 || !less(z, modulus) {
		z = sub(z, modulus)
	}
	return z
}

func pow5(a elem) elem {
	a2 := mul(a, a)
	return mul(a, mul(a2, a2))
}

// FromDecimal parses a base-10 field element. It fails on non-digits and values >= p.
func FromDecimal(s string) (Elem, bool) {
	if len(s) == 0 || len(s) > 78 {
		return Elem{}, false
	}
	var x elem
	for i := 0; i < len(s); i++ {
		d := s[i]
		if d < '0' || d > '9' {
			return Elem{}, false
		}
		var c uint64 = uint64(d - '0')
		for j := 0; j < 4; j++ {
			c, x[j] = madd(x[j], 10, c, 0)
		}
		if c != 0 {
			return Elem{}, false
		}
	}
	if !less(x, modulus) {
		return Elem{}, false
	}
	return Elem{mul(x, r2)}, true
}

// Elem is a public field element.
type Elem struct{ v elem }

// Decimal returns the base-10 form.
func (e Elem) Decimal() string {
	x := mul(e.v, plain1)
	if x == (elem{}) {
		return "0"
	}
	var digits []byte
	for x != (elem{}) {
		var rem uint64
		for i := 3; i >= 0; i-- {
			x[i], rem = bits.Div64(rem, x[i], 10)
		}
		digits = append(digits, byte('0'+rem))
	}
	for i, j := 0, len(digits)-1; i < j; i, j = i+1, j-1 {
		digits[i], digits[j] = digits[j], digits[i]
	}
	return string(digits)
}

// Bytes32 returns the 32-byte big-endian form.
func (e Elem) Bytes32() []byte {
	x := mul(e.v, plain1)
	out := make([]byte, 32)
	for i := 0; i < 4; i++ {
		for k := 0; k < 8; k++ {
			out[31-(i*8+k)] = byte(x[i] >> (8 * k))
		}
	}
	return out
}
