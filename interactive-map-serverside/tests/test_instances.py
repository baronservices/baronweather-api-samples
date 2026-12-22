"""Tests for instance paging. The fake below copies the real service:
newest first, at most 100 rows, and strictly older than `older_than`."""

import asyncio
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import instances

FORMAT = "%Y-%m-%dT%H:%M:%SZ"


def utc(text):
    return datetime.strptime(text, FORMAT).replace(tzinfo=timezone.utc)


def every_minute(first, last, step=timedelta(minutes=1)):
    times, now = [], utc(first)
    while now <= utc(last):
        times.append(now.strftime(FORMAT))
        now += step
    return times


class FakeService:
    def __init__(self, times):
        self.times = sorted(times, reverse=True)
        self.calls = []

    async def fetch(self, older_than):
        self.calls.append(older_than)
        rows = [t for t in self.times if older_than is None or t < older_than]
        return rows[:100]


def period(service, start, end):
    return asyncio.run(instances.in_period(service.fetch, utc(start), utc(end)))


def newest(service, at):
    return asyncio.run(
        instances.at_or_before(service.fetch, utc(at) if at else None)
    )


def test_period_includes_both_ends():
    service = FakeService(every_minute("2026-12-22T11:00:00Z", "2026-12-22T14:00:00Z"))
    times = period(service, "2026-12-22T12:00:00Z", "2026-12-22T13:00:00Z")
    assert len(times) == 61
    assert times[0] == "2026-12-22T12:00:00Z"
    assert times[-1] == "2026-12-22T13:00:00Z"


def test_twelve_hours_of_one_minute_data():
    service = FakeService(every_minute("2026-12-21T00:00:00Z", "2026-12-22T00:00:00Z"))
    times = period(service, "2026-12-21T06:00:00Z", "2026-12-21T18:00:00Z")
    assert len(times) == 721
    assert times == sorted(set(times))


def test_first_request_adds_one_second():
    # older_than is exclusive. Without the extra second, the last frame is lost.
    service = FakeService(every_minute("2026-12-22T11:00:00Z", "2026-12-22T14:00:00Z"))
    period(service, "2026-12-22T12:00:00Z", "2026-12-22T13:00:00Z")
    assert service.calls[0] == "2026-12-22T13:00:01Z"


def test_empty_period_returns_an_empty_list():
    service = FakeService(["2026-12-20T00:00:00Z"])
    assert period(service, "2026-12-22T12:00:00Z", "2026-12-22T13:00:00Z") == []


def test_a_page_with_no_older_time_stops():
    calls = []

    async def same_page(older_than):
        calls.append(older_than)
        return ["2026-12-22T12:30:00Z"]

    times = asyncio.run(instances.in_period(
        same_page, utc("2026-12-22T12:00:00Z"), utc("2026-12-22T13:00:00Z")))
    assert times == ["2026-12-22T12:30:00Z"]
    assert len(calls) == 2


def test_the_page_limit_raises_an_error():
    second = timedelta(seconds=1)
    service = FakeService(every_minute("2026-12-22T10:00:00Z", "2026-12-22T13:00:00Z", second))
    with pytest.raises(instances.PageLimitError):
        period(service, "2026-12-22T10:00:00Z", "2026-12-22T13:00:00Z")
    assert len(service.calls) == instances.MAX_PAGES


def test_at_includes_the_exact_time():
    service = FakeService(every_minute("2026-12-22T12:00:00Z", "2026-12-22T13:00:00Z"))
    assert newest(service, "2026-12-22T12:30:00Z") == "2026-12-22T12:30:00Z"


def test_at_returns_the_newest_earlier_time():
    service = FakeService(["2026-12-22T12:00:00Z", "2026-12-22T12:10:00Z"])
    assert newest(service, "2026-12-22T12:09:59Z") == "2026-12-22T12:00:00Z"


@pytest.mark.parametrize("at, expected", [
    ("2026-12-22T13:00:00Z", "2026-12-22T12:00:00Z"),
    ("2026-12-22T13:01:00Z", None),
])
def test_at_accepts_an_instance_up_to_60_minutes_old(at, expected):
    assert newest(FakeService(["2026-12-22T12:00:00Z"]), at) == expected


def test_latest_has_no_60_minute_limit():
    service = FakeService(["2020-01-01T00:00:00Z"])
    assert newest(service, None) == "2020-01-01T00:00:00Z"
    assert service.calls == [None]


def test_no_instances_at_all_is_none():
    assert newest(FakeService([]), None) is None
