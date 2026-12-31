"""Collect the existing ten series. Network I/O is limited to main/update."""
import csv
import datetime as dt
import io
import json
import math
import os
from pathlib import Path
import re
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor, as_completed
from zoneinfo import ZoneInfo

FILE = Path(__file__).parent / "data" / "latest.json"
JP = "https://www.mof.go.jp/jgbs/reference/interest_rate/"
US = "https://home.treasury.gov/resource-center/data-chart-center/interest-rates/"
US_FIELDS = {"us2": "2 Yr", "us5": "5 Yr", "us10": "10 Yr"}
REAL_FIELDS = {"real10": "10 YR"}
JP_FIELDS = {"jp2": "2年", "jp10": "10年"}
MARKET = {"dxy": "DX-Y.NYB", "vix": "^VIX", "wti": "CL=F", "brent": "BZ=F"}
UNITS = {key: "%" for key in US_FIELDS | REAL_FIELDS | JP_FIELDS}
UNITS.update(dxy="指数", vix="指数", wti="USD/bbl", brent="USD/bbl", curve="ポイント", bei10="%")
DERIVED = {"curve": ("us10", "us2"), "bei10": ("us10", "real10")}
UTC = dt.timezone.utc


def now():
    return dt.datetime.now(UTC)


def get(url):
    request = urllib.request.Request(url, headers={
        "User-Agent": "USDJPY-Market-Dashboard/1.0 (+https://github.com/Daita1421/usdjpy-market-dashboard-)",
        "Cache-Control": "no-cache",
    })
    for attempt in range(3):
        delay = 2**attempt
        try:
            with urllib.request.urlopen(request, timeout=12) as response:
                raw = response.read(4_000_001)
                if len(raw) > 4_000_000:
                    raise ValueError("oversize response")
                if not raw:
                    raise OSError("empty response")
                return raw
        except urllib.error.HTTPError as exc:
            exc.close()
            if exc.code not in (408, 429, 500, 502, 503, 504) or attempt == 2:
                raise
            retry = exc.headers.get("Retry-After") if exc.headers else None
            if retry:
                if not retry.isdigit() or int(retry) > 30:
                    raise
                delay = max(delay, int(retry))
        except OSError:
            if attempt == 2:
                raise
        time.sleep(delay)


def japanese_date(value):
    value = value.strip().replace(" ", "")
    m = re.fullmatch(r"([RHS]?)(\d+)[./-](\d+)[./-](\d+)", value.upper())
    if not m:
        raise ValueError("invalid date")
    era, year, month, day = m.groups()
    if int(year) < 1 or (not era and len(year) != 4):
        raise ValueError("invalid year")
    base = {"R": 2018, "H": 1988, "S": 1925, "": 0}[era]
    date = dt.date(base + int(year), int(month), int(day))
    if era and era != ("R" if date >= dt.date(2019, 5, 1) else
                       "H" if date >= dt.date(1989, 1, 8) else "S"):
        raise ValueError("era mismatch")
    return date.isoformat()


def daily_rows(raw, japan=False, year=None):
    try:
        text = raw.decode("utf-8-sig")
    except UnicodeDecodeError:
        if not japan:
            raise
        text = raw.decode("cp932")
    if japan and not re.search(r"単位\s*[:：]\s*[%％]", text[:300]):
        raise ValueError("wrong interest rate unit")
    rows = csv.reader(io.StringIO(text))
    label = "基準日" if japan else "Date"
    for row in rows:
        if row and row[0].strip() == label:
            header = [s.strip().replace(" ", "") if japan else s.strip() for s in row]
            break
    else:
        raise ValueError("missing date header")
    result = []
    for row in rows:
        if not row or not row[0].strip() or (japan and row[0].startswith("※")):
            continue
        if japan:
            day = japanese_date(row[0])
        else:
            date = dt.datetime.strptime(row[0].strip(), "%m/%d/%Y").date()
            if date.year != year:
                raise ValueError("wrong Treasury year")
            day = date.isoformat()
        result.append((day, row))
    return header, sorted(result)


def field(table, column):
    header, rows = table
    if header.count(column) != 1:
        raise ValueError("missing or duplicate column")
    index = header.index(column)
    points = []
    for day, row in rows:
        raw = row[index].strip() if index < len(row) else ""
        if raw in ("", "N/A", ".", "-", "－"):
            if day == rows[-1][0]:
                raise ValueError("latest field missing")
            continue
        points.append((day, float(raw)))
    return points


def market_points(raw, key):
    chart = json.loads(raw)["chart"]
    if chart.get("error") or not chart.get("result"):
        raise ValueError("provider error")
    result = chart["result"][0]
    if not result.get("timestamp"):
        raise ValueError("missing timestamps")
    meta = result["meta"]
    if meta.get("symbol") != MARKET[key] or meta.get("dataGranularity") != "15m":
        raise ValueError("symbol or interval mismatch")
    if key in ("wti", "brent") and meta.get("currency") != "USD":
        raise ValueError("currency mismatch")
    timestamps = result["timestamp"]
    closes = result["indicators"]["quote"][0]["close"]
    if not closes or len(timestamps) != len(closes) or closes[-1] is None:
        raise ValueError("incomplete quote")
    return [(dt.datetime.fromtimestamp(t, UTC).isoformat(), v)
            for t, v in zip(timestamps, closes, strict=True) if v is not None]


def checked(key, points, clock):
    zone = ZoneInfo("Asia/Tokyo" if key in JP_FIELDS else "America/New_York")
    today = clock.astimezone(zone).date()
    lo, hi = {"dxy": (20, 300), "vix": (0, 300), "wti": (-200, 500),
              "brent": (-200, 500)}.get(key, (-15, 40))
    result = {}
    for t, v in points:
        if type(v) not in (float, int) or not math.isfinite(v) or not lo < v < hi:
            raise ValueError("invalid value")
        if key in MARKET:
            stamp = dt.datetime.fromisoformat(t)
            if stamp.tzinfo is None or stamp > clock or stamp.year < 1970:
                raise ValueError("invalid time")
            t = stamp.astimezone(UTC).isoformat()
        else:
            date = dt.date.fromisoformat(t)
            if t != date.isoformat() or date.year < 1974 or date > today:
                raise ValueError("invalid date")
        if t in result and result[t] != round(v, 5):
            raise ValueError("conflicting duplicate")
        result[t] = round(v, 5)
    if not result:
        raise ValueError("empty observations")
    return result


def build(key, old, points, source, url, clock):
    fresh = checked(key, points, clock)
    if old and max(fresh) < old["observed_at"]:
        raise ValueError("observations regressed")
    prior = {p["t"]: p["v"] for p in old.get("history", [])}
    if prior and key not in MARKET and key not in DERIVED:
        # Quarantine abrupt scale changes, never silently convert bp to percent.
        newest = max(fresh)
        neighbors = [t for t in fresh.keys() | prior.keys() if t < newest]
        if neighbors:
            last = max(neighbors)
            gap = (dt.date.fromisoformat(newest) - dt.date.fromisoformat(last)).days
            if gap <= 7 and abs(fresh[newest] - fresh.get(last, prior.get(last))) > 3:
                raise ValueError("yield jump")
        if any(abs(fresh[t]-prior[t]) > 3 for t in prior.keys() & fresh.keys()):
            raise ValueError("yield revision")
    # A provider's final partial bar can be a tick. Replace the overlapping window.
    if key in MARKET:
        prior = {t: v for t, v in prior.items() if t < min(fresh)}
    merged = prior | fresh
    limit = 100 if key in MARKET else 280
    history = [{"t": t, "v": merged[t]} for t in sorted(merged)[-limit:]]
    return dict(value=history[-1]["v"], previous=history[-2]["v"] if len(history) > 1 else None,
                observed_at=history[-1]["t"], history=history, source=source, url=url,
                unit=UNITS[key], frequency="15分足（配信遅延あり）" if key in MARKET else "日次",
                fetched_at=clock.isoformat())


def treasury_url(year, real):
    kind = "daily_treasury_real_yield_curve" if real else "daily_treasury_yield_curve"
    return (f"{US}daily-treasury-rates.csv/{year}/all"
            f"?type={kind}&field_tdr_date_value={year}&page&_format=csv")


def reason(exc):
    if isinstance(exc, urllib.error.HTTPError):
        return f"HTTP {exc.code}"
    if isinstance(exc, OSError):
        return "network"
    if type(exc) is ValueError and str(exc) in {
        "missing timestamps", "symbol or interval mismatch", "currency mismatch",
        "incomplete quote", "provider error", "latest field missing", "invalid value",
        "conflicting duplicate", "observations regressed", "wrong interest rate unit",
        "no current rows", "missing or duplicate column", "invalid time", "invalid date",
        "yield jump", "yield revision",
        "empty observations", "missing date header", "wrong Treasury year"
    }:
        return str(exc)
    return type(exc).__name__


def treasury_year(local):
    # Do not switch to a potentially empty CSV over the New Year closure.
    # The last US business day's close may not have been collected yet.
    first = dt.date(local.year, 1, 2)
    if first.weekday() == 0:  # Jan 1 on Sunday is observed the following Monday.
        first += dt.timedelta(days=1)
    while first.weekday() >= 5:
        first += dt.timedelta(days=1)
    start = dt.datetime.combine(first, dt.time(15, 30), tzinfo=local.tzinfo)
    return local.year - 1 if local < start else local.year


def collect(fields, old, clock, read, warnings):
    japan = fields == JP_FIELDS
    real = fields == REAL_FIELDS
    local = clock.astimezone(ZoneInfo("Asia/Tokyo" if japan else "America/New_York"))
    year = local.year if japan else treasury_year(local)
    url = JP + "jgbcm.csv" if japan else treasury_url(year, real)
    source = "日本財務省" if japan else "米国財務省"
    current = daily_rows(read(url), japan, year)
    archive = None
    # MOF keeps the previous month's data in jgbcm.csv until the first release.
    # Rotate the archive only once the current file actually starts a new month.
    if not current[1]:
        raise ValueError("no current rows")
    period = current[1][-1][0][:7] if japan else str(year)
    previous_period = ((dt.date.fromisoformat(period + "-01") - dt.timedelta(days=1)).strftime("%Y-%m")
                       if japan else str(year - 1))
    if any(old.get(k, {}).get("archive_period") != period for k in fields):
        older = JP + "data/jgbcm_all.csv" if japan else treasury_url(year - 1, real)
        try:
            archive = daily_rows(read(older), japan, year - 1)
        except Exception as exc:
            warnings.append(f"{','.join(fields)} archive {reason(exc)}")
    for key, column in fields.items():
        try:
            covered = old.get(key, {}).get("archive_period") == period
            points = field(current, column)
            if not points:
                raise ValueError("no current rows")
            if archive:
                try:
                    previous = field(archive, column)[-280:]
                    past = checked(key, previous, clock)
                    latest = checked(key, points, clock)
                    if max(past) > max(latest):
                        raise ValueError("archive newer than current")
                    points = list((past | latest).items())
                    covered = max(past).startswith(previous_period)
                    if not covered:
                        warnings.append(f"{key} archive delayed")
                except Exception as exc:
                    warnings.append(f"{key} archive {reason(exc)}")
            item = build(key, old.get(key, {}), points, source, url, clock)
            if covered:
                item["archive_period"] = period
            yield key, item
        except Exception as exc:
            yield key, reason(exc)


def update(before, read=get, clock=now, licensed=False):
    old = before["items"]
    items = old.copy()
    statuses, warnings = {}, []
    start = clock()
    if before.get("fetched_at") and dt.datetime.fromisoformat(before["fetched_at"]) > start:
        raise ValueError("clock precedes saved snapshot")
    for key, item in old.items():
        if key not in UNITS or item["unit"] != UNITS[key]:
            raise ValueError("unknown series or wrong unit")
        history = checked(key, [(p["t"], p["v"]) for p in item["history"]], start)
        expected = list(history.values())[-2] if len(history) > 1 else None
        if (max(history) != item["observed_at"] or history[max(history)] != item["value"]
                or expected != item["previous"]
                or list(history) != sorted(history) or len(history) != len(item["history"])):
            raise ValueError("inconsistent saved data")

    def save(key, value):
        if isinstance(value, str):
            statuses[key] = {"state": "error", "reason": value}
        else:
            items[key] = value
            statuses[key] = {"state": "ok"}

    def job(fields):
        if isinstance(fields, str):
            key = fields
            symbol = urllib.parse.quote(MARKET[key], safe="")
            url = f"https://query1.finance.yahoo.com/v8/finance/chart/{symbol}?range=5d&interval=15m"
            points = market_points(read(url), key)
            return [(key, build(key, old.get(key, {}), points, "Yahoo Finance（非公式取得）", url, clock()))]
        return list(collect(fields, old, start, read, warnings))

    jobs = [US_FIELDS, REAL_FIELDS, JP_FIELDS]
    if licensed:
        jobs.extend(MARKET)
    else:
        for key in MARKET:
            statuses[key] = {"state": "paused", "reason": "permission"}
    with ThreadPoolExecutor(max_workers=4) as pool:
        tasks = {pool.submit(job, fields): fields for fields in jobs}
        for task in as_completed(tasks):
            fields = tasks[task]
            try:
                for key, result in task.result():
                    if isinstance(result, dict):
                        result["fetched_at"] = clock().isoformat()
                    save(key, result)
            except Exception as exc:
                for key in ([fields] if isinstance(fields, str) else fields):
                    save(key, reason(exc))

    for key, inputs in DERIVED.items():
        if any(statuses[k]["state"] != "ok" for k in inputs):
            save(key, "input")
            continue
        a, b = [{p["t"]: p["v"] for p in items[k]["history"]} for k in inputs]
        try:
            points = [(t, a[t] - b[t]) for t in a.keys() & b.keys()]
            if not points or max(t for t, _ in points) < old.get(key, {}).get("observed_at", ""):
                save(key, "no common date")
                continue
            item = build(key, {}, points, "米国財務省データから計算", "", clock())
            item["input_dates"] = {k: items[k]["observed_at"] for k in inputs}
            save(key, item)
        except ValueError as exc:
            save(key, reason(exc))
    return dict(fetched_at=clock().isoformat(), items=items, statuses=dict(sorted(statuses.items())),
                warnings=sorted(warnings))


def write_atomic(path, snapshot):
    content = json.dumps(snapshot, ensure_ascii=False, indent=2, allow_nan=False) + "\n"
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as f:
        tmp = Path(f.name)
    try:
        tmp.write_text(content, encoding="utf-8")
        tmp.replace(path)
    finally:
        tmp.unlink(missing_ok=True)


def main():
    before = json.loads(FILE.read_bytes()) if FILE.exists() else {"items": {}}
    snapshot = update(before, licensed=os.environ.get("YAHOO_AUTHORIZED") == "true")
    write_atomic(FILE, snapshot)
    errors = []
    for k, status in snapshot["statuses"].items():
        state = status["state"]
        day = snapshot["items"].get(k, {}).get("observed_at", "-")
        print(k, state, status.get("reason", ""), day)
        if state != "ok":
            print(f"::warning::{k} {state} {status['reason']}")
        if state == "error":
            errors.append(k)
    for warning in snapshot["warnings"]:
        print("::warning::" + warning)
    if errors:
        raise SystemExit(2)


if __name__ == "__main__":
    main()
