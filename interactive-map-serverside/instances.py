"""Find the published times of a product.

Baron publishes a new "instance" of a product every few minutes. The API
lists them newest first, 100 at a time. To go back in time, send older_than.

older_than is exclusive: older_than=12:00:00 does not return 12:00:00. These
functions add one second when the last moment must be part of the result.

fetch_page(older_than) gets one page and returns its times as text. The
format, 2026-08-11T16:20:38Z, sorts correctly as text.
"""

from collections.abc import Awaitable, Callable
from datetime import datetime, timedelta

FetchPage = Callable[[str | None], Awaitable[list[str]]]

TIME_FORMAT = "%Y-%m-%dT%H:%M:%SZ"
PAGE_SIZE = 100

# 12 hours of one-minute data is 8 pages. 20 leaves room and still prevents
# an endless loop.
MAX_PAGES = 20

# A static view of a selected time shows an instance at most this old.
STATIC_WINDOW = timedelta(minutes=60)

ONE_SECOND = timedelta(seconds=1)


class PageLimitError(Exception):
    """The period has more instances than MAX_PAGES pages can hold."""


async def in_period(fetch_page: FetchPage, start: datetime, end: datetime) -> list[str]:
    """All instance times from start to end, both included, oldest first."""
    first, last = start.strftime(TIME_FORMAT), end.strftime(TIME_FORMAT)
    older_than = (end + ONE_SECOND).strftime(TIME_FORMAT)
    found: set[str] = set()

    for _ in range(MAX_PAGES):
        page = await fetch_page(older_than)
        found.update(time for time in page if first <= time <= last)
        # Stop at the end of the archive, before the period starts, or when a
        # page does not go further back.
        if not page or min(page) < first or min(page) >= older_than:
            return sorted(found)
        older_than = min(page)

    raise PageLimitError


async def at_or_before(fetch_page: FetchPage, at: datetime | None) -> str | None:
    """The newest instance at or before `at`. With None, the newest of all."""
    if at is None:
        page = await fetch_page(None)
        return max(page, default=None)

    page = await fetch_page((at + ONE_SECOND).strftime(TIME_FORMAT))
    oldest_allowed = (at - STATIC_WINDOW).strftime(TIME_FORMAT)
    newest = max(page, default="")
    return newest if newest >= oldest_allowed else None
