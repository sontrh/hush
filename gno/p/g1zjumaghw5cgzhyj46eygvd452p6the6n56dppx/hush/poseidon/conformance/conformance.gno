// Package conformance holds tests that compare hush/poseidon/v1 with circomlibjs on edge values
// (0, 1, p-1 and others, in every pairing) and on fixed pseudo-random inputs. The vectors are
// written by tools/gen_conformance.mjs.
//
// It is a test-only package and is not deployed: it lives beside the Poseidon package so that the
// deployed package's files stay exactly what is on chain.
package conformance
