"""Generate the constants of gno's Poseidon (t = 3) from circomlibjs, and check the scheme in Python first.

    python3 tools/gen_poseidon.py <package dir>

The Gno code never multiplies two field elements itself: every product is read out of an exact square
done by the native crypto/modexp, and every sum is one modexp reduction of a concatenation. This script
folds circomlib's optimized constants (C, M, P, S) into the multipliers that scheme needs, checks the
result against circomlib's reference permutation, and writes constants.gno.
"""

import json
import pathlib
import random
import sys

HERE = pathlib.Path(__file__).resolve().parent
LIB = HERE.parent / "node_modules" / "circomlibjs" / "src"

P = 21888242871839275222246405745257275088548364400416034343698204186575808495617
RHO = pow(2, 512, P)  # weight of one 64-byte slot in a concatenation
INV2 = pow(2, -1, P)
SQMOD = 1 << 1536


def rho(k):
    return pow(RHO, k, P)


def load(name):
    d = json.loads((LIB / name).read_text())
    conv = lambda v: [conv(x) for x in v] if isinstance(v, list) else int(v, 16)
    return {k: conv(v[1]) for k, v in d.items()}  # index 1: t = 3


OPT = load("poseidon_constants_opt.json")
REF = load("poseidon_constants.json")
T, RF, RP = 3, 8, 57


def reference(a, b):
    """circomlibjs poseidon_reference, t = 3."""
    C, M = REF["C"], REF["M"]
    s = [0, a, b]
    for r in range(RF + RP):
        s = [(x + C[r * T + i]) % P for i, x in enumerate(s)]
        if r < RF // 2 or r >= RF // 2 + RP:
            s = [pow(x, 5, P) for x in s]
        else:
            s[0] = pow(s[0], 5, P)
        s = [sum(M[i][j] * s[j] for j in range(T)) % P for i in range(T)]
    return s[0]


# The schedule, in the order the Gno code consumes it.
#   init:     s_i += C_i                                 -> 3 values: C_i / rho
#   full:     s = Mix^T pow5(s) + Mix^T c                -> per row: 3 multipliers, 1 constant
#   partial:  x = pow5(s0); s0' = S0 x + S1 s1 + S2 s2 + S0 c; s_k' = s_k + S_{2+k} x + S_{2+k} c
#                                                        -> 3 multipliers, 1 constant, then (multiplier, constant) x 2
def schedule():
    C, M, Pm, S = OPT["C"], OPT["M"], OPT["P"], OPT["S"]
    init = [C[i] * rho(-1) % P for i in range(T)]
    full = []

    def full_layer(mix, c):
        rows = []
        for i in range(T):
            ys = [mix[j][i] * rho(-(3 - j)) * INV2 % P for j in range(T)]
            const = sum(mix[j][i] * c[j] for j in range(T)) % P
            rows.append(ys + [const])
        return rows

    for r in range(RF // 2 - 1):
        full.append(full_layer(M, C[(r + 1) * T:(r + 2) * T]))
    full.append(full_layer(Pm, C[(RF // 2) * T:(RF // 2 + 1) * T]))
    partial = []
    for r in range(RP):
        c = C[(RF // 2 + 1) * T + r]
        s = S[(2 * T - 1) * r:(2 * T - 1) * (r + 1)]
        row = [s[0] * rho(-3) * INV2 % P, s[1] * rho(-2) * INV2 % P, s[2] * rho(-1) * INV2 % P, s[0] * c % P]
        for k in (1, 2):
            row += [s[2 + k] * rho(-2) * INV2 % P, s[2 + k] * c * rho(-1) % P]
        partial.append(row)
    base = (RF // 2 + 1) * T + RP
    for r in range(RF // 2 - 1):
        full.append(full_layer(M, C[base + r * T:base + (r + 1) * T]))
    full.append(full_layer(M, [0, 0, 0]))
    return init, full, partial


def b32(x):
    return x.to_bytes(32, "big")


def slot(x):  # a 64-byte slot holding a 32-byte value
    return bytes(32) + x


def product(y, s):
    """y*s*2 as the middle 64-byte window of the exact square (y*2^512 + s)^2, as Gno computes it."""
    z = int.from_bytes(b32(y) + bytes(32) + s, "big")
    return pow(z, 2, SQMOD).to_bytes(193, "big")[65:129]


def reduce(parts):
    return b32(int.from_bytes(b"".join(parts), "big") % P)


def model(a, b):
    """The Gno algorithm, step for step."""
    init, full, partial = schedule()
    s = [b32(0), b32(a), b32(b)]
    s = [reduce([slot(b32(init[i])), slot(s[i])]) for i in range(T)]

    def full_round(layer, s):
        x = [b32(pow(int.from_bytes(v, "big"), 5, P)) for v in s]
        return [reduce([product(row[j], x[j]) for j in range(T)] + [slot(b32(row[3]))]) for row in layer]

    for layer in full[:RF // 2]:
        s = full_round(layer, s)
    for row in partial:
        x = b32(pow(int.from_bytes(s[0], "big"), 5, P))
        s0 = reduce([product(row[0], x), product(row[1], s[1]), product(row[2], s[2]), slot(b32(row[3]))])
        s1 = reduce([product(row[4], x), slot(b32(row[5])), slot(s[1])])
        s2 = reduce([product(row[6], x), slot(b32(row[7])), slot(s[2])])
        s = [s0, s1, s2]
    for layer in full[RF // 2:]:
        s = full_round(layer, s)
    return int.from_bytes(s[0], "big")


def emit(path):
    """Write the constants as one binary string, read in place: no decoding when the package loads."""
    init, full, partial = schedule()
    data = b"".join(b32(v) for v in init)
    data += b"".join(b32(v) for layer in full for row in layer for v in row)
    data += b"".join(b32(v) for row in partial for v in row)
    lit = "".join("\\x%02x" % c for c in data)
    lines = [
        "// Code generated by tools/gen_poseidon.py from circomlibjs poseidon_constants_opt.json (t = 3). DO NOT EDIT.",
        "",
        "package poseidon",
        "",
        "// constants holds 32-byte big-endian values: C_i / rho for the first addition (3), then each full",
        "// layer's rows (8 layers x 3 rows x [three multipliers Mix[j][i] / (2 rho^(3-j)), folded constant]),",
        "// then each partial round (57 x [S0..S2 multipliers, S0*c, then (S_{2+k} multiplier, S_{2+k}*c / rho)",
        "// for k = 1, 2]).",
        "const constants = \"" + lit + "\"",
        "",
        "const (",
        "\tinitOffset    = 0",
        "\tfullOffset    = %d" % (3 * 32),
        "\tpartialOffset = %d" % (3 * 32 + len(full) * 3 * 4 * 32),
        ")",
        "",
    ]
    path.write_text("\n".join(lines))


if __name__ == "__main__":
    assert reference(1, 2) == 7853200120776062878684798364095072458815029376092732009249414926327459813530
    rng = random.Random(7)
    for a, b in [(1, 2), (0, 0), (P - 1, P - 1)] + [(rng.randrange(P), rng.randrange(P)) for _ in range(20)]:
        assert model(a, b) == reference(a, b), (a, b)
    emit(pathlib.Path(sys.argv[1]) / "constants.gno")
    print("model matches circomlib on 23 inputs; wrote", pathlib.Path(sys.argv[1]) / "constants.gno")
