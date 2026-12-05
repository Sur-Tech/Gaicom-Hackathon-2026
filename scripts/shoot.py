"""Screenshot every page of the running app, at desktop and phone sizes.

    uv run streamlit run src/app.py          # in one terminal
    uv run python scripts/shoot.py           # all pages -> screenshots/
    uv run python scripts/shoot.py orders    # just some pages

For each page and size it saves NAME_SIZE.png (what fits on screen) and NAME_SIZE_full.png
(the whole page), and prints any Streamlit error boxes it finds.
"""

from __future__ import annotations

import os
import sys
from pathlib import Path

from playwright.sync_api import sync_playwright

# SHOOT_BASE / SHOOT_OUT point it at another copy of the app (e.g. one running on a test database).
BASE = os.getenv("SHOOT_BASE", "http://localhost:8501")
OUT = Path(os.getenv("SHOOT_OUT") or Path(__file__).resolve().parent.parent / "screenshots")
PAGES = {
    "home": "/", "chat": "/ask", "orders": "/orders", "inventory": "/inventory", "bills": "/bills",
    "automations": "/automations", "reports": "/reports", "staff": "/staff", "compliance": "/compliance",
}
SIZES = {"desktop": (1440, 900), "phone": (390, 844)}


def settle(page) -> None:
    """Wait until Streamlit has drawn the page and stopped running the script."""
    page.wait_for_selector('[data-testid="stMainBlockContainer"]', timeout=30_000)
    page.wait_for_timeout(800)
    # Streamlit marks the app "notRunning" once the script has finished (its own e2e tests wait on this).
    page.wait_for_selector('[data-testid="stApp"][data-test-script-state="notRunning"]', timeout=60_000)
    page.wait_for_function("() => !document.querySelector('[data-testid=\"stSkeleton\"]')", timeout=30_000)
    page.wait_for_timeout(1500)   # fonts, charts


def shoot(names: list[str]) -> int:
    OUT.mkdir(exist_ok=True)
    problems = 0
    with sync_playwright() as p:
        browser = p.chromium.launch()
        for size, (w, h) in SIZES.items():
            ctx = browser.new_context(viewport={"width": w, "height": h}, device_scale_factor=2 if size == "phone" else 1)
            page = ctx.new_page()
            for name in names:
                page.set_viewport_size({"width": w, "height": h})
                page.goto(BASE + PAGES[name])
                settle(page)
                if not page.url.rstrip("/").endswith(PAGES[name].rstrip("/")):   # first hit after a restart
                    page.goto(BASE + PAGES[name])
                    settle(page)
                page.screenshot(path=OUT / f"{name}_{size}.png")
                # Streamlit scrolls inside its own container, so grow the window to the content to get it all.
                full = page.evaluate(
                    "() => { const m = document.querySelector('[data-testid=\"stMain\"]');"
                    " return Math.max(m ? m.scrollHeight : 0, document.body.scrollHeight); }")
                page.set_viewport_size({"width": w, "height": min(max(full, h), 6000)})
                page.wait_for_timeout(700)
                page.screenshot(path=OUT / f"{name}_{size}_full.png")
                errors = page.locator('[data-testid="stException"]').count()
                problems += errors
                print(f"{name:12} {size:8} {'OK' if not errors else f'{errors} ERROR(S)'}")
            ctx.close()
        browser.close()
    return problems


def extras() -> None:
    """Interactive states worth checking (and good for slides). None of them saves anything."""
    with sync_playwright() as p:
        browser = p.chromium.launch()
        page = browser.new_page(viewport={"width": 1440, "height": 900})

        # Orders: two items picked, so the total and ready-time line show.
        page.goto(BASE + "/orders")
        settle(page)
        for item in ("Large Pepperoni", "Garlic Knots"):
            box = page.locator('[data-testid="stMultiSelect"] input').first
            box.click()
            box.fill(item)
            page.keyboard.press("Enter")
            page.wait_for_timeout(1200)
        page.keyboard.press("Escape")
        settle(page)
        page.screenshot(path=OUT / "extra_order_form.png")

        # Inventory: reorder drafts (template emails when the assistant is off).
        page.goto(BASE + "/inventory")
        settle(page)
        page.get_by_role("button", name="Draft reorder emails").click()
        settle(page)
        page.screenshot(path=OUT / "extra_reorder_drafts.png", full_page=False)

        # Command center: the edit dialog on the first approval.
        page.goto(BASE + "/")
        settle(page)
        page.locator('[class*="st-key-edit_"] button').first.click()
        page.wait_for_selector('[data-testid="stDialog"]', timeout=15_000)
        page.wait_for_timeout(1500)
        page.screenshot(path=OUT / "extra_edit_dialog.png")

        # Chat: one question (without an API key the reply is the "add your key" notice).
        page.goto(BASE + "/ask")
        settle(page)
        page.locator('[data-testid="stChatInputTextArea"]').fill("Are we low on anything?")
        page.keyboard.press("Enter")
        settle(page)
        page.screenshot(path=OUT / "extra_chat.png")
        browser.close()
    print("extras saved")


if __name__ == "__main__":
    if sys.argv[1:] == ["extras"]:
        extras()
        sys.exit(0)
    wanted = sys.argv[1:] or list(PAGES)
    sys.exit(1 if shoot([n for n in wanted if n in PAGES]) else 0)
