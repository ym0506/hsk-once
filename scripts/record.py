# Records the demo video: title cards, a live side-by-side run on the
# dashboard with captions, the chat, and the measured table.
# Usage: python scripts/record.py [runDir] [fault]
# Output: video/<timestamp>/*.webm (convert with ffmpeg afterwards).
# Needs the dashboard running on :8700 and Python Playwright.
import sys, time, json, html, base64, urllib.request, pathlib
from playwright.sync_api import sync_playwright

URL = "http://localhost:8700"
EXPLORER = "https://testnet-explorer.hskchain.net"
RUN = sys.argv[1] if len(sys.argv) > 1 else "runs/main"
FAULT = sys.argv[2] if len(sys.argv) > 2 else "lagging-rpc"
OUT = f"video/{time.strftime('%Y%m%d-%H%M%S')}"
W, H = 1440, 860

CARD = """<html><body style="margin:0;height:100vh;display:flex;align-items:center;justify-content:center;
background:#f6f5f2;color:#1c1b19;font:28px/1.5 -apple-system,'Segoe UI',system-ui,sans-serif">
<div style="max-width:1100px">{body}</div></body></html>"""

def state():
    with urllib.request.urlopen(URL + "/api/state") as r:
        return json.load(r)

def card(page, body, secs):
    page.set_content(CARD.format(body=body))
    time.sleep(secs)

def caption(page, text):
    page.evaluate("""(t) => {
      let c = document.getElementById('cap');
      if (!c) { c = document.createElement('div'); c.id = 'cap';
        c.style.cssText = 'position:fixed;left:50%;bottom:22px;transform:translateX(-50%);max-width:1100px;background:rgba(28,27,25,.88);color:#fff;font:22px/1.4 -apple-system,system-ui,sans-serif;padding:12px 20px;border-radius:8px;z-index:9;text-align:center';
        document.body.appendChild(c); }
      c.textContent = t; }""", text)

def results_table(run):
    p = pathlib.Path(run) / "summary.md"
    rows = [l for l in p.read_text().splitlines() if l.startswith("| ") and not l.startswith("| Fault")]
    names = {"naive": "Naive retry", "rebroadcast": "Rebroadcast only", "guarded": "Once"}
    td = "padding:7px 18px"
    out, prev = [], None
    for l in rows:
        c = [x.strip() for x in l.strip("|").split("|")]
        if c[0] == "none":
            continue
        first = c[0] != prev
        prev = c[0]
        top = "border-top:2px solid #d8d4cc;" if first else ""
        bold = "font-weight:700;" if c[1] == "guarded" else ""
        dup = int(c[3])
        color = "color:#b4321f;" if dup > 0 else "color:#1f7a4d;"
        out.append(f"<tr style='{top}{bold}'><td style='{td}'>{html.escape(c[0]) if first else ''}</td><td style='{td}'>{names.get(c[1], c[1])}</td>"
                   f"<td style='{td};text-align:right;{color}'>{c[3]} of {c[2]}</td><td style='{td};text-align:right'>{c[4]}</td><td style='{td};text-align:right'>{c[5]}</td></tr>")
    return ("<table style='border-collapse:collapse;font-size:22px;width:100%'>"
            f"<tr style='color:#6b6862;text-align:left;font-size:18px'><th style='{td}'>Fault</th><th style='{td}'>Agent</th><th style='{td};text-align:right'>Runs with a duplicate buy</th><th style='{td};text-align:right'>Buys on-chain</th><th style='{td};text-align:right'>Buys the agent believes</th></tr>"
            + "".join(out) + "</table>")

with sync_playwright() as p:
    b = p.chromium.launch()
    ctx = b.new_context(viewport={"width": W, "height": H}, record_video_dir=OUT, record_video_size={"width": W, "height": H})
    page = ctx.new_page()

    card(page, """<div style="font-size:64px;font-weight:700">Once</div>
      <p>An AI trading agent on HSKSwap that waits instead of buying again when it can't tell whether its last order went through.</p>
      <p style="color:#6b6862;font-size:22px">HSK Chain Horizon Hackathon, Track 1 (AI Agent Trading). The demo below runs on HSK Chain testnet.</p>""", 8)
    card(page, """<p style="font-size:34px;font-weight:700">The problem</p>
      <p>A trading agent sends a swap. The RPC call times out.</p>
      <p>Retry code treats that as "not sent" and signs a new transaction with a new nonce.
      If the first one went out after all, both execute.</p>
      <p>The agent believes it bought once. The chain shows two buys.</p>""", 13)

    page.goto(URL)
    page.add_style_tag(content="body{zoom:1.15}")
    time.sleep(2)
    caption(page, "Left: an agent with ordinary retry code. Right: Once. Same strategy code, different execution layer.")
    time.sleep(6)
    page.select_option("#fault", FAULT)
    caption(page, "Both get the same 0.5 tUSDT buy. A local RPC proxy forwards the transaction to the node but drops the answer, then acts like a node 10 s behind.")
    time.sleep(6)
    page.click("#go")

    # Wait until Once has an order without an answer, then ask the chat for another buy.
    asked = False
    t0 = time.time()
    while time.time() - t0 < 60 and not asked:
        o = state()["agents"]["guarded"]["orders"]
        if o and o[-1]["state"] not in ("INTENT", "CONFIRMED", "REVERTED", "CANCELLED", "GAVE_UP") and "SEND_ERROR" in o[-1]["history"]:
            caption(page, "Once's order has no answer yet. Asking it for another buy from the chat:")
            time.sleep(2.5)
            page.fill("#msg", "buy 0.5")
            page.press("#msg", "Enter")
            asked = True
        time.sleep(0.3)
    time.sleep(1.5)
    caption(page, "Refused. While any order's outcome is unknown, no new order goes out, whether the strategy or the chat asks.")
    t0 = time.time()
    while time.time() - t0 < 120:
        c = state()["compares"]
        if c and c[-1]["state"] == "done":
            break
        time.sleep(1)
    time.sleep(1.5)
    last = state()["compares"][-1]
    n, g = len(last["fills"]["naive"]), len(last["fills"]["guarded"])
    times = {1: "once", 2: "twice"}
    caption(page, f"Counted on-chain afterwards: the naive agent bought {times.get(n, f'{n} times')}, Once bought {times.get(g, f'{g} times')}. Both believe they bought once.")
    # While that caption is up, grab the naive agent's buys from the explorer
    # in a separate, unrecorded browser context.
    t_cap = time.time()
    shots = []
    side = b.new_context(viewport={"width": 1440, "height": 860})
    sp = side.new_page()
    for h in last["fills"]["naive"][:2]:
        try:
            sp.goto(f"{EXPLORER}/tx/{h}", wait_until="networkidle", timeout=30000)
            time.sleep(1.5)
            shots.append(base64.b64encode(sp.screenshot(clip={"x": 270, "y": 175, "width": 1150, "height": 590})).decode())
        except Exception as e:
            print("explorer screenshot failed:", e)
    side.close()
    time.sleep(max(0, 8 - (time.time() - t_cap)))
    page.fill("#msg", "why")
    page.press("#msg", "Enter")
    caption(page, "Once keeps every order in a journal on disk, written before the transaction leaves. \"why\" shows how the last order moved.")
    time.sleep(8)

    if len(shots) == 2:
        orders = state()["agents"]["naive"]["orders"]
        for i, (h, x) in enumerate(zip(last["fills"]["naive"][:2], shots)):
            o = next((o for o in orders if h in (o.get("hash"), o.get("minedHash"))), None)
            rec = f"order {o['orderId'].split('/')[-1]}, nonce {o['nonce']}, the agent's record says {o['state']}" if o else ""
            note = " (counted as not filled)" if o and o["state"] == "GAVE_UP" else ""
            card(page, f"""<p style="font-size:26px;font-weight:700;margin:0 0 4px">The naive agent's buy {i + 1} of 2 on the HSK testnet explorer</p>
              <p style="font-size:20px;color:#6b6862;margin:0 0 12px">{html.escape(rec)}{note}</p>
              <img src='data:image/png;base64,{x}' style='width:1100px;border:1px solid #d8d4cc;border-radius:6px'>""", 6)

    card(page, f"""<p style="font-size:30px;font-weight:700;margin-bottom:6px">Measured on HSK testnet, 10 runs per row</p>
      <p style="font-size:20px;color:#6b6862;margin-top:0">Real transactions, buys counted from the pool's Swap events. The fault was injected in every run, so these are not failure rates: they show what each agent does when the fault happens.</p>
      {results_table(RUN)}""", 16)
    card(page, """<p style="font-size:30px;font-weight:700">What Once does differently</p>
      <ol style="font-size:24px">
      <li>Writes the signed transaction to disk before sending it.</li>
      <li>On a send error, resends the same signed bytes. Same nonce, so it can land only once.</li>
      <li>Treats "no receipt" as unknown and places no new order until it is known.</li>
      <li>Never signs below the highest nonce in its own journal, even if the node says otherwise.</li>
      <li>Swaps through SwapRouter02 with a deadline and a minimum output from QuoterV2.</li></ol>""", 14)
    card(page, """<p style="font-size:30px;font-weight:700">Once</p>
      <p>github.com/ym0506/hsk-once</p>
      <p style="font-size:22px;color:#6b6862">Testnet only, so no P&amp;L claims. The same-nonce cancel is built but not measured.
      Relayers and broker order systems already work this way. I put the idea under an AI trading agent and counted what goes wrong without it.</p>""", 7)
    ctx.close()
    b.close()
print("saved to", OUT)
