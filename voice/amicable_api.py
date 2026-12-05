"""Tiny client for the Amicable app's API, so the voice bot can book real appointments.

Signs in like a normal user (session cookie), then calls the same endpoints the
Appointments page uses, so the server's own checks (overlaps, permissions,
business scoping) still apply. Standard library only.

Settings (voice/.env):
    AMICABLE_URL=http://127.0.0.1:3001      # the Amicable API server (npm run dev)
    AMICABLE_EMAIL=you@example.com
    AMICABLE_PASSWORD=...
    AMICABLE_BUSINESS_ID=                   # optional; only if your account has several businesses
"""

from __future__ import annotations

import json
import os
import urllib.error
import urllib.request
from datetime import datetime, timedelta
from http.cookiejar import CookieJar
from zoneinfo import ZoneInfo


class AmicableError(Exception):
    """A problem worth saying out loud (bad login, server down, time taken...)."""


class Amicable:
    def __init__(self, base_url: str, email: str, password: str, business_id: str | None = None) -> None:
        self.base_url = base_url.rstrip("/")
        self.email, self.password = email, password
        self.business_id = business_id or None
        self.business_name = ""
        self.tz = ZoneInfo("America/New_York")
        self._http = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(CookieJar()))

    @classmethod
    def from_env(cls) -> "Amicable | None":
        """None when the calendar settings aren't filled in."""
        email, password = os.getenv("AMICABLE_EMAIL", "").strip(), os.getenv("AMICABLE_PASSWORD", "").strip()
        if not email or not password or password == "your-amicable-password":
            return None
        return cls(os.getenv("AMICABLE_URL", "http://127.0.0.1:3001"), email, password,
                   os.getenv("AMICABLE_BUSINESS_ID", "").strip())

    # --- HTTP -------------------------------------------------------------------------

    def _request(self, method: str, path: str, body: dict | None = None):
        data = json.dumps(body).encode() if body is not None else None
        req = urllib.request.Request(self.base_url + path, data=data, method=method,
                                     headers={"Content-Type": "application/json"} if data else {})
        try:
            with self._http.open(req, timeout=10) as r:
                return json.loads(r.read() or b"null")
        except urllib.error.HTTPError as e:
            try:
                err = json.loads(e.read() or b"{}")
                msg = err.get("error") or err.get("message") or str(e)
            except ValueError:
                msg = str(e)
            raise AmicableError(msg if isinstance(msg, str) else json.dumps(msg)) from e
        except urllib.error.URLError as e:
            raise AmicableError(f"Can't reach the Amicable server at {self.base_url}. Is it running?") from e

    # --- session ----------------------------------------------------------------------

    def connect(self) -> None:
        """Sign in, pick the business and learn its time zone."""
        me = self._request("POST", "/api/auth/login", {"email": self.email, "password": self.password})
        businesses = me.get("businesses") or []
        if not businesses:
            raise AmicableError("This Amicable account has no business yet.")
        if self.business_id:
            match = [b for b in businesses if b["id"] == self.business_id]
            if not match:
                raise AmicableError("AMICABLE_BUSINESS_ID isn't one of this account's businesses.")
            biz = match[0]
        else:
            biz = businesses[0]
        self.business_id, self.business_name = biz["id"], biz["name"]
        detail = self._request("GET", f"/api/b/{self.business_id}")
        tz = (detail.get("business") or {}).get("timezone")
        if tz:
            self.tz = ZoneInfo(tz)

    def now(self) -> datetime:
        return datetime.now(self.tz)

    # --- appointments -----------------------------------------------------------------

    def _when(self, date: str, time: str) -> datetime:
        try:
            return datetime.strptime(f"{date} {time}", "%Y-%m-%d %H:%M").replace(tzinfo=self.tz)
        except ValueError as e:
            raise AmicableError("Date must be YYYY-MM-DD and time HH:MM (24-hour).") from e

    def _describe(self, a: dict) -> dict:
        start = datetime.fromtimestamp(a["startsAt"] / 1000, self.tz)
        end = datetime.fromtimestamp(a["endsAt"] / 1000, self.tz) if a.get("endsAt") else None
        return {"who": a["customerName"], "what": a["service"], "status": a.get("status"),
                "starts": start.strftime("%A %B %-d at %-I:%M %p"),
                "ends": end.strftime("%-I:%M %p") if end else None, "notes": a.get("notes")}

    def book(self, who: str, what: str, date: str, time: str, duration_minutes: int = 60,
             contact: str = "", notes: str = "") -> dict:
        start = self._when(date, time)
        if start < self.now() - timedelta(minutes=5):
            raise AmicableError(f"{start:%A %B %-d at %-I:%M %p} is in the past.")
        body = {"customerName": who, "service": what, "startsAt": int(start.timestamp() * 1000),
                "durationMin": int(duration_minutes), "contact": contact or None, "notes": notes or None}
        return self._describe(self._request("POST", f"/api/b/{self.business_id}/appointments", body))

    def on_date(self, date: str) -> list[dict]:
        start = self._when(date, "00:00")
        end = start + timedelta(days=1)
        rows = self._request("GET", f"/api/b/{self.business_id}/appointments"
                                    f"?from={int(start.timestamp() * 1000)}&to={int(end.timestamp() * 1000)}")
        return [self._describe(a) for a in rows if a.get("status") != "cancelled"]
