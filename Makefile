# Targets need the Gno toolchain in .tools (make tools) and node dependencies (npm ci).
SHELL := /bin/bash
NS := g1zjumaghw5cgzhyj46eygvd452p6the6n56dppx
PKGS := gno/p/$(NS)/hush/poseidon/v1 gno/p/$(NS)/hush/leanimt/v1 gno/p/$(NS)/hush/semaphore/v1 gno/r/$(NS)/hush/v2
# Test-only packages: not deployed.
CHECKS := gno/p/$(NS)/hush/poseidon/conformance gno/p/$(NS)/hush/poseidon/plain
ENV := source ./env.sh &&

.PHONY: tools test lint generated fixtures build e2e web-e2e

tools:
	./scripts/tools.sh

lint:
	$(ENV) for p in $(PKGS) $(CHECKS); do (cd $$p && gno lint .) || exit 1; done

test:
	$(ENV) for p in $(PKGS) $(CHECKS); do (cd $$p && gno test .) || exit 1; done

# Regenerate the constants and the conformance vectors from the reference libraries; CI fails if
# they differ from what is committed.
generated:
	python3 tools/gen_poseidon.py gno/p/$(NS)/hush/poseidon/v1
	python3 tools/gen_vk.py gno/p/$(NS)/hush/semaphore/v1
	node tools/gen_conformance.mjs gno/p/$(NS)/hush/poseidon/conformance
	python3 tools/gen_plain.py gno/p/$(NS)/hush/poseidon/plain
	git diff --exit-code -- gno

# Rewrite the test fixtures (new proofs each time: Groth16 proofs are randomized).
fixtures:
	node tools/fixtures.mjs gno $(NS)

build:
	node client/build.mjs

e2e:
	$(ENV) ./scripts/e2e.sh

web-e2e: build
	$(ENV) python3 scripts/web_e2e.py
