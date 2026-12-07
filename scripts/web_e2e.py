"""Browser end-to-end run of the web client against a local gnodev chain.

    python scripts/web_e2e.py [--shots DIR]

Starts gnodev (RPC on 127.0.0.1:36657, gnoweb on 127.0.0.1:8888) and a static server for
client/web/dist, then in headless Chromium: creates an identity, reads its commitment, has it join
(sent with gnokey, as a wallet would), opens a poll and one set to start later, makes a throwaway
wallet in the page and funds it, makes the proof in the page, sends the vote from the throwaway
wallet, and checks the tally the page shows. Also checks that the page's gnoweb link opens the Vote form.
Needs gnodev and gnokey on PATH, a built client (npm run build) and Python Playwright.
"""

import argparse
import functools
import http.server
import json
import os
import pathlib
import re
import subprocess
import sys
import tempfile
import threading
import time
import urllib.request

from playwright.sync_api import sync_playwright

ROOT = pathlib.Path(__file__).resolve().parent.parent
NS = "g1zjumaghw5cgzhyj46eygvd452p6the6n56dppx"
REALM = f"gno.land/r/{NS}/hush/v2"
RPC = "http://127.0.0.1:36657"
SITE_PORT = 38080
TEST1 = ("source bonus chronic canvas draft south burst lottery vacant surface solve popular case indicate "
         "oppose farm nothing bullet exhibit title speed wink action roast")


def run(*args, stdin="", env=None):
    return subprocess.run(args, input=stdin, capture_output=True, text=True, env=env).stdout


class Chain:
    def __init__(self, work):
        self.home = str(work / "gnohome")
        self.env = dict(os.environ, GNOHOME=self.home)
        log = open(work / "gnodev.log", "w")
        self.dev = subprocess.Popen(["gnodev", "local", "-no-watch", "-node-rpc-listener", "127.0.0.1:36657",
                                     "-web-listener", "127.0.0.1:8888"], cwd=ROOT / "gno", stdout=log, stderr=log)
        for _ in range(60):
            try:
                urllib.request.urlopen(RPC + "/status", timeout=2)
                break
            except OSError:
                time.sleep(2)
        run("gnokey", "add", "test1", "-recover", "-insecure-password-stdin", "-home", self.home, stdin=TEST1 + "\n\n\n")

    def key(self, name):
        run("gnokey", "add", name, "-insecure-password-stdin", "-home", self.home, stdin="\n\n")
        out = run("gnokey", "list", "-home", self.home)
        addr = re.search(rf" {name} \(local\) - addr: (g1[a-z0-9]+)", out).group(1)
        self.tx("test1", 2_000_000, "send", "-to", addr, "-send", "1000000000ugnot")

    def tx(self, key, gas, *args):
        return run("gnokey", "maketx", *args, "-gas-fee", f"{gas // 1000 + 1}ugnot", "-gas-wanted", str(gas), "-broadcast",
                   "-chainid", "dev", "-remote", RPC, "-insecure-password-stdin", "-home", self.home, key, stdin="\n")

    def call(self, key, gas, func, *args):
        a = [x for arg in args for x in ("-args", str(arg))]
        out = self.tx(key, gas, "call", "-pkgpath", REALM, "-func", func, *a)
        if "OK!" not in out:
            raise SystemExit(f"{func} failed:\n{out[-1500:]}")
        return out

    def stop(self):
        self.dev.terminate()


def serve():
    class Quiet(http.server.SimpleHTTPRequestHandler):
        def log_message(self, *args):
            pass

    handler = functools.partial(Quiet, directory=str(ROOT / "client/web/dist"))
    srv = http.server.ThreadingHTTPServer(("127.0.0.1", SITE_PORT), handler)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return srv


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--shots", help="save screenshots here")
    a = ap.parse_args()
    shots = pathlib.Path(a.shots) if a.shots else None
    if shots:
        shots.mkdir(parents=True, exist_ok=True)
    work = pathlib.Path(tempfile.mkdtemp())
    chain = Chain(work)
    srv = serve()
    site = f"http://127.0.0.1:{SITE_PORT}/"
    try:
        chain.call("test1", 20_000_000, "CreateGroup", "Gnome Tavern", "true")
        with sync_playwright() as pw:
            browser = pw.chromium.launch()
            page = browser.new_page(viewport={"width": 900, "height": 1000})
            page.goto(site + "#net=local&v=2&group=1")
            page.get_by_text("Create an identity").click()
            commitment = page.locator("#identity pre").first.inner_text().strip()
            assert re.fullmatch(r"[0-9a-f]{64}", commitment), commitment
            join_link = page.get_by_text("Join on gnoweb").get_attribute("href")
            assert f"func=Join&groupID=1&commitment={commitment}" in join_link, join_link
            if shots:
                page.screenshot(path=str(shots / "group.png"), full_page=True)

            # The member joins from their own address; two more members join from theirs.
            chain.key("member")
            chain.call("member", 500_000_000, "Join", 1, commitment)
            for i in (1, 2):
                chain.key(f"m{i}")
                other = run("node", str(ROOT / "client/cli.mjs"), "identity", "new", str(work / f"m{i}.id")).strip()
                chain.call(f"m{i}", 500_000_000, "Join", 1, other)
            chain.call("test1", 20_000_000, "CreatePoll", 1, "Pizza or pho?", "Pizza|Pho", 0, 60)
            chain.call("test1", 20_000_000, "CreatePoll", 1, "Tea or coffee?", "Tea|Coffee", 60, 60)

            # A poll set to start later says when, and how many have joined so far.
            page.goto(site + "#net=local&v=2&poll=2")
            page.wait_for_selector("#starts")
            assert "join the group before it starts: 3 so far" in page.locator("#starts").inner_text()
            assert "you can vote here once the poll starts" in page.locator("#place").inner_text()
            assert page.locator("#prove").count() == 0
            page.goto(site + "#net=local&v=2&group=1")
            page.wait_for_selector("#view h3")
            assert "Tea or coffee? (starts " in page.locator("#view ul").inner_text()
            # A member is told so, and can open a poll that starts now or one that starts later.
            assert page.locator("#joined").count() == 1, "the group page does not know its member"
            assert page.get_by_text("Join on gnoweb").count() == 0
            new_polls = [a.get_attribute("href") for a in page.locator("#new-poll a").all()]
            assert "func=CreatePoll&groupID=1&startsIn=0&" in new_polls[0], new_polls
            assert "startsIn=1440&" in new_polls[1], new_polls
            if shots:
                page.screenshot(path=str(shots / "group-polls.png"), full_page=True)

            # The landing page lists the realm's groups and polls.
            page.goto(site + "#net=local")
            page.wait_for_selector("#polls")
            assert "Gnome Tavern (3 members, open to anyone)" in page.locator("#groups").inner_text()
            listed = page.locator("#polls").inner_text()
            assert "Pizza or pho? (open)" in listed and "Tea or coffee? (starts " in listed, listed
            if shots:
                page.screenshot(path=str(shots / "home.png"), full_page=True)

            page.goto(site + "#net=local&v=2&poll=1")
            # A throwaway wallet, funded by someone else (the faucet on a testnet), sends the vote.
            page.get_by_text("Make a throwaway wallet").click()
            page.wait_for_selector("#burner-balance")
            throwaway = page.locator("#burner pre").first.inner_text().strip()
            assert re.fullmatch(r"g1[a-z0-9]{38}", throwaway), throwaway
            chain.tx("test1", 2_000_000, "send", "-to", throwaway, "-send", "500000000ugnot")
            # The balance is read only when asked for.
            assert page.locator("#burner-balance").get_attribute("data-ugnot") is None
            page.get_by_text("Check balance").click()
            page.wait_for_selector('#burner-balance[data-ugnot="500000000"]', timeout=30_000)

            page.wait_for_selector("#option")
            assert "This poll is for 3 members" in page.locator("#small").inner_text()
            page.select_option("#option", "1")
            page.get_by_text("Make my anonymous vote").click()
            page.wait_for_selector("#proof .ok", timeout=120_000)
            print(page.locator("#proof .ok").inner_text())
            vote = json.loads(page.locator("#proof").get_attribute("data-vote"))
            vote_link = page.get_by_text("Send on gnoweb").get_attribute("href")
            if shots:
                page.screenshot(path=str(shots / "proof.png"), full_page=True)
            page.get_by_text("Send from my throwaway wallet").click()
            page.wait_for_selector("#sent .ok, #sent .error", timeout=60_000)
            sent = page.locator("#sent").inner_text()
            print(sent)
            assert page.locator("#sent .ok").count() == 1, sent
            # The page draws the new tally, keeps the confirmation, and offers no second vote.
            page.wait_for_selector("#counted")
            assert "Vote counted (transaction " in page.locator("#counted").inner_text()

            page.reload()
            page.wait_for_selector("table")
            rows = page.locator("table tr").all_inner_texts()
            assert rows[1].split("\t")[:2] == ["Pho", "1"], rows
            assert page.locator("#voted").count() == 1 and page.locator("#prove").count() == 0
            # A wallet that has sent a vote asks to be replaced before the next poll.
            used = page.locator("#burner pre").first.inner_text().strip()
            assert "has sent a vote in 1 poll" in page.locator("#burner-used").inner_text()
            page.get_by_text("Make a new throwaway wallet").click()
            page.wait_for_selector("#burner-balance")
            assert page.locator("#burner pre").first.inner_text().strip() != used
            assert page.locator("#burner-used").count() == 0
            if shots:
                page.screenshot(path=str(shots / "tally.png"), full_page=True)

            # The gnoweb link opens the realm's Vote form with the values filled in.
            page.goto(vote_link)
            page.wait_for_load_state("networkidle")
            body = page.content()
            assert vote["nullifier"] in body, "the gnoweb form does not carry the nullifier"
            if shots:
                page.screenshot(path=str(shots / "gnoweb-vote.png"), full_page=True)

            # Someone who is not one of the poll's members is told so before any proof is tried.
            other = browser.new_context().new_page()
            other.goto(site + "#net=local&v=2&poll=1")
            other.get_by_text("Create an identity").click()
            other.wait_for_selector("#outside")
            assert "join it, and open a poll that starts now" in other.locator("#outside").inner_text()
            assert other.locator("#prove").count() == 0
            if shots:
                other.screenshot(path=str(shots / "outside.png"), full_page=True)
            # A link for a realm version the client does not know says so.
            other.goto(site + "#net=local&v=9&poll=1")
            other.wait_for_selector("#view .error")
            assert "does not know" in other.locator("#view .error").inner_text()
            browser.close()
        print("web e2e: all checks passed")
    finally:
        srv.shutdown()
        chain.stop()


if __name__ == "__main__":
    sys.exit(main())
