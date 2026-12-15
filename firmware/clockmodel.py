# firmware/clockmodel.py
# London local time, the working-day schedule and the Mallows' activity level. Integer maths only, MicroPython
# and CPython compatible. TypeScript twin: web/src/lib/clock.ts (tests/golden/clock_hashes.json keeps them equal).
#
# The board has no RTC and no timezone database. It learns UTC from the server (server_time in every config
# response, see app.py) and applies the UK rule itself: British Summer Time runs from 01:00 UTC on the last
# Sunday of March to 01:00 UTC on the last Sunday of October (valid for the years the project will run).
#
# Schedule (owner brief, Monday to Friday only, London time):
#   09:00           the day starts: activity ramps from 10 to 100 over 30 minutes (each Mallow wakes at its own level)
#   :15 and :45     GREEN gradient for 2 minutes   (09:15 .. 16:45)
#   :00 and :30     FOOD wordmark for 3 minutes    (09:30 .. 16:30; none at 09:00 or 17:00)
#   19:00           wind down: activity ramps from 100 to 10 over 45 minutes (owner, 2026-12-15: was 17:00;
#                   the Mallows stay lively until 19:00, the gradient/FOOD takeovers still stop at 17:00)
#   otherwise       the quiet world: no takeovers; activity 10 at night, 20 at weekends
import isotime

QUIET = 10
WEEKEND = 20
GREEN_S = 120
FOOD_S = 180
WIND_START = 1140  # 19:00, minutes after midnight: when the Mallows start to drift to sleep
UNSYNCED_ACTIVITY = 60  # clock not learnt yet: behave like a normal day, no takeovers


def days_from_civil(y, m, d):
    return isotime._days_from_civil(y, m, d)


def civil_from_days(z):
    z += 719468
    era = (z if z >= 0 else z - 146096) // 146097
    doe = z - era * 146097
    yoe = (doe - doe // 1460 + doe // 36524 - doe // 146096) // 365
    y = yoe + era * 400
    doy = doe - (365 * yoe + yoe // 4 - yoe // 100)
    mp = (5 * doy + 2) // 153
    d = doy - (153 * mp + 2) // 5 + 1
    m = mp + 3 if mp < 10 else mp - 9
    return (y + 1 if m <= 2 else y), m, d


def weekday(days):
    """0 = Monday .. 6 = Sunday for a day count since 1970-01-01 (a Thursday)."""
    return (days + 3) % 7


def last_sunday(y, m):
    """Day of month of the last Sunday of March or October (both months have 31 days)."""
    wd = weekday(days_from_civil(y, m, 31))
    return 31 - ((wd + 1) % 7)


def london_offset_min(utc_ms):
    days = utc_ms // 86400000
    y = civil_from_days(days)[0]
    start = (days_from_civil(y, 3, last_sunday(y, 3)) * 24 + 1) * 3600000
    end = (days_from_civil(y, 10, last_sunday(y, 10)) * 24 + 1) * 3600000
    return 60 if start <= utc_ms < end else 0


def london(utc_ms):
    """-> (year, month, day, hour, minute, second, weekday 0=Mon, offset_min)"""
    off = london_offset_min(utc_ms)
    local = utc_ms + off * 60000
    days = local // 86400000
    rem = (local - days * 86400000) // 1000
    y, m, d = civil_from_days(days)
    return (y, m, d, rem // 3600, (rem // 60) % 60, rem % 60, weekday(days), off)


def activity(hour, minute, wd):
    """0..100: how awake the Mallows are. Weekends and out of hours are quiet."""
    if wd >= 5:
        return WEEKEND
    m = hour * 60 + minute
    if m < 540:
        return QUIET
    if m < 570:
        return QUIET + (m - 540) * 90 // 30
    if m < WIND_START:
        return 100
    if m < WIND_START + 45:
        return 100 - (m - WIND_START) * 90 // 45
    return QUIET


def phase(hour, minute, wd):
    """A word for the UI: asleep, waking, active, winding_down, weekend"""
    if wd >= 5:
        return "weekend"
    m = hour * 60 + minute
    if m < 540 or m >= WIND_START + 45:
        return "asleep"
    if m < 570:
        return "waking"
    if m < WIND_START:
        return "active"
    return "winding_down"


def takeover(hour, minute, second, wd):
    """('green'|'food', seconds_left) while a scheduled takeover is on, else None."""
    if wd >= 5:
        return None
    m = hour * 60 + minute
    if m < 555 or m >= 1020:  # first is 09:15, last ends before 17:00
        return None
    r = minute % 15
    slot = minute - r  # 0, 15, 30 or 45
    if slot == 15 or slot == 45:
        length, kind = GREEN_S, "green"
    else:
        length, kind = FOOD_S, "food"
        if m - r == 540:  # 09:00 is the wake-up, never a FOOD slot
            return None
    into = r * 60 + second
    return (kind, length - into) if into < length else None


def next_start(utc_ms, kind):
    """Seconds from utc_ms until the next scheduled start of 'green' or 'food' (None if none within 10 days).
    Used by the control room (and tests); the board only needs takeover()."""
    t = (utc_ms // 900000 + 1) * 900000  # next quarter hour
    for _ in range(10 * 96):
        y, mo, d, h, mi, s, wd, off = london(t)
        m = h * 60 + mi
        if wd < 5 and 555 <= m < 1020:
            if (kind == "green" and mi in (15, 45)) or (kind == "food" and mi in (0, 30) and m != 540):
                return (t - utc_ms) // 1000
        t += 900000
    return None


class TimeKeeper:
    """UTC from the server, advanced by the board's monotonic clock. Never trusted across a reboot: until the
    first config response arrives (utc_ms() is None) the world behaves like an ordinary day with no takeovers."""

    def __init__(self, clock):
        self.clock = clock
        self.base = None
        self.mark = None

    def set(self, utc_ms):
        self.base = utc_ms
        self.mark = self.clock.ms()

    def utc_ms(self):
        if self.base is None:
            return None
        now = self.clock.ms()
        self.base += self.clock.diff(now, self.mark)  # fold, so a wrapping tick counter never matters
        self.mark = now
        return self.base
