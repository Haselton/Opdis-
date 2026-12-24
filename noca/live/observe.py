# SPDX-License-Identifier: MIT
"""Inspect only the existing Chrome tab opened by NOCA. No navigation or input."""
import json
import os
from playwright.sync_api import sync_playwright

with sync_playwright() as playwright:
    chrome = playwright.chromium.connect_over_cdp(os.environ["BROWSER_CDP_URL"], timeout=10000)
    pages = [p for context in chrome.contexts for p in context.pages
             if p.url == "https://haseltonmediagroup.com/apps/"]
    if len(pages) != 1:
        raise RuntimeError("Expected one matching catalog tab")
    page = pages[0]
    status = page.evaluate("performance.getEntriesByType('navigation')[0]?.responseStatus")
    heading = page.get_by_role("heading", name="Free Android apps", exact=True)
    links = page.locator('a[href^="https://play.google.com/store/apps/details?id="]')
    print(json.dumps({"status": status, "catalog": heading.count() > 0, "links": links.count(),
                      "titleMatches": "Haselton Media Group" in page.title()}))
