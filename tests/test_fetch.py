"""Offline fixtures only. Test values are never written to data/latest.json."""
import datetime as dt
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch, MagicMock
from urllib.error import HTTPError
from urllib.parse import unquote

import fetch as f

TIME = dt.datetime.fromisoformat("2027-01-06T01:00:00+00:00")
JP = "国債金利,単位 : %\n基準日,2年,10年\nR9.1.4,1.123,2.345\n※注意\n"
US = b"Date,2 Yr,5 Yr,10 Yr\n01/05/2027,4.5,4.55,4.6\n01/04/2027,4,4.2,4.3\n"
REAL = b"Date,10 YR\n01/05/2027,2\n"


def market(symbol, stamp=True):
    data = {"meta": {"symbol": symbol, "currency": "USD", "dataGranularity": "15m"},
            "indicators": {"quote": [{"close": [70.52, 70.51]}]}}
    if stamp:
        data["timestamp"] = [int(TIME.timestamp())-900, int(TIME.timestamp())]
    return json.dumps({"chart": {"result": [data]}}).encode()


def mock_read(url):
    if url.endswith("all.csv"):
        return JP.replace("R9.1.4", "R8.12.30").encode("cp932")
    if url.endswith("jgbcm.csv"):
        return JP.encode("cp932")
    if "treasury.gov" in url:
        raw = REAL if "_real_" in url else US
        if "/2026/" in url:
            return raw.replace(b"01/05/2027", b"12/31/2026").replace(b"01/04/2027", b"12/30/2026")
        return raw
    raise AssertionError("unexpected network request")


def run(before=None, read=mock_read, licensed=False):
    return f.update(before or {"items": {}}, read, lambda: TIME, licensed)


class FetchTests(unittest.TestCase):
    def test_eras(self):
        for code, date in [("R9.1.4","2027-01-04"), ("H31/4/30","2019-04-30"),
                           ("S49.9.24","1974-09-24"), ("2026-12-31","2026-12-31")]:
            self.assertEqual(f.japanese_date(code), date)
        for bad in ("R0.1.1","R9.2.29","H31/5/1","2027-13-01"):
            with self.assertRaises(ValueError):
                f.japanese_date(bad)

    def test_year_and_month_rollover(self):
        snapshot = run()
        items = snapshot["items"]
        self.assertEqual(len(items["us2"]["history"]), 4)
        self.assertEqual(items["jp10"]["history"][0]["t"], "2026-12-30")
        self.assertEqual(items["curve"]["value"], 0.1)
        self.assertEqual(items["curve"]["previous"], 0.3)
        self.assertEqual(snapshot["warnings"], [])
        self.assertEqual(snapshot["statuses"]["wti"]["state"], "paused")
        self.assertEqual(run(snapshot), snapshot)

    def test_permission_default(self):
        urls = []
        def read(url):
            urls.append(url)
            return mock_read(url)
        run(read=read)
        self.assertTrue(all(url.startswith((f.US, f.JP)) for url in urls))

    def test_market_fixture(self):
        def read(url):
            if "yahoo" in url:
                symbol = unquote(url.split("?")[0].split("/")[-1])
                return market(symbol, symbol != "BZ=F")
            return mock_read(url)
        snapshot = run(read=read, licensed=True)
        self.assertEqual(snapshot["statuses"]["brent"]["reason"], "missing timestamps")
        self.assertEqual(snapshot["items"]["wti"]["value"], 70.51)
        self.assertEqual(snapshot["items"]["wti"]["unit"], "USD/bbl")

    def test_market_invalid(self):
        for raw in (market("BZ=F"), market("CL=F").replace(b"USD",b"JPY"),
                    market("CL=F").replace(b"15m",b"1d"), market("CL=F").replace(b"70.51",b"null"),
                    market("CL=F").replace(b", 70.51",b"")):
            with self.assertRaises(ValueError):
                f.market_points(raw,"wti")

    def test_one_missing_column_preserves_last_good_and_curve(self):
        before = run()
        before["items"]["us2"]["fetched_at"] = "2027-01-05T22:00:00+00:00"
        for malformed in (US.replace(b"2 Yr",b"5 Yr"), US.replace(b"4.5",b"N/A"),
                          US.replace(b"4.5",b"NaN"), US.replace(b"4.5",b"450")):
            after = run(before, lambda url: malformed if mock_read(url)==US else mock_read(url))
            for k in ("us2","curve"):
                self.assertEqual(after["items"][k], before["items"][k])
                self.assertEqual(after["statuses"][k]["state"], "error")
            self.assertEqual(after["statuses"]["us10"]["state"], "ok")

    def test_complete_failure(self):
        def down(url):
            raise TimeoutError()
        before = run()
        after = run(before, down, True)
        self.assertEqual(before["items"], after["items"])
        self.assertEqual(sum(s["state"]=="error" for s in after["statuses"].values()), 12)

    def test_five_year_and_same_day_bei(self):
        before = run()
        self.assertEqual(before["items"]["us5"]["value"],4.55)
        self.assertEqual(before["items"]["bei10"]["value"],2.6)
        self.assertEqual(before["items"]["bei10"]["unit"],"%")
        def read(url):
            raw = mock_read(url)
            return raw.replace(b"01/05",b"01/04") if raw == REAL else raw
        after = run(read=read)
        item = after["items"]["bei10"]
        self.assertEqual(item["observed_at"],"2027-01-04")
        self.assertEqual(item["input_dates"]["us10"],"2027-01-05")
        self.assertEqual(item["value"],2.3)
        self.assertEqual(run(before,read)["items"]["bei10"],before["items"]["bei10"])

    def test_derived_failure_isolation(self):
        before = run()
        def no_five(url):
            return mock_read(url).replace(b"5 Yr",b"9 Yr")
        after = run(before,no_five)
        self.assertEqual(after["statuses"]["us5"]["state"],"error")
        self.assertEqual(after["statuses"]["curve"]["state"],"ok")
        self.assertEqual(after["statuses"]["bei10"]["state"],"ok")
        def no_real(url):
            if "_real_" in url:
                raise TimeoutError()
            return mock_read(url)
        after = run(before,no_real)
        self.assertEqual(after["statuses"]["bei10"]["reason"],"input")
        self.assertEqual(after["items"]["bei10"],before["items"]["bei10"])
        self.assertEqual(after["statuses"]["curve"]["state"],"ok")

    def test_archive_optional(self):
        def read(url):
            if "2026" in url or "all.csv" in url:
                raise TimeoutError()
            return mock_read(url)
        snapshot = run(read=read)
        self.assertEqual(len(snapshot["warnings"]),3)
        self.assertEqual(snapshot["items"]["jp2"]["value"],1.123)
        self.assertEqual(run(run(),read)["items"]["jp2"]["history"][0]["t"],"2026-12-30")

    def test_corrupt_saved_data(self):
        a = run()
        a["items"]["jp2"]["unit"]="bp"
        with self.assertRaises(ValueError):
            run(a)
        with self.assertRaises(ValueError):
            f.daily_rows(JP.replace("%","bp").encode(), True)

    def test_temporal_validation(self):
        point=("2027-01-05", 2.0)
        self.assertEqual(len(f.checked("jp2",[point,point],TIME)),1)
        for bad in [("2027-01-05",3), ("2027-01-07",3), ("2027-02-30",4),
                    ("2027-01-04",float("inf")), ("2027-01-04",True)]:
            with self.assertRaises(ValueError):
                f.checked("jp2",[point,bad],TIME)
        with self.assertRaises(ValueError):
            f.build("jp2",run()["items"]["jp2"],[("2026-12-30",2)],"","",TIME)
        with self.assertRaises(ValueError):
            f.checked("wti",[("2027-01-06T02:00:00Z",75)], TIME)

    @patch("fetch.time.sleep")
    @patch("fetch.urllib.request.urlopen")
    def test_retry(self,request,sleep):
        response=MagicMock()
        response.__enter__.return_value.read.return_value=b"ok"
        request.side_effect=[HTTPError("x",429,"",{"Retry-After":"4"},None),TimeoutError(),response]
        self.assertEqual(f.get(f.US),b"ok")
        self.assertEqual(request.call_count,3)
        self.assertEqual(sleep.call_args_list[0].args,(4,))
        self.assertEqual(request.call_args.kwargs["timeout"],12)

    @patch("fetch.time.sleep")
    @patch("fetch.urllib.request.urlopen")
    def test_bounded_retry(self,request,sleep):
        for code,count in [(403,1),(404,1),(500,3),(503,3),(429,1)]:
            request.reset_mock()
            request.side_effect=HTTPError("x",code,"",{"Retry-After":"120"} if code==429 else {},None)
            with self.assertRaises(HTTPError):
                f.get(f.US)
            self.assertEqual(request.call_count,count)

    def test_atomic_write(self):
        with tempfile.TemporaryDirectory() as folder:
            path=Path(folder)/"test.json"
            f.write_atomic(path,run())
            original=path.read_bytes()
            with self.assertRaises(ValueError):
                f.write_atomic(path,{"invalid":float("nan")})
            self.assertEqual(path.read_bytes(),original)

    def test_rollover_with_full_history(self):
        before=run()
        for key in ("jp2","jp10"):
            before["items"][key]["archive_period"]="2026-12"
        requested=[]
        def read(url):
            requested.append(url)
            return mock_read(url)
        after=run(before,read)
        self.assertEqual(sum("all.csv" in url for url in requested),1)
        requested.clear()
        run(after,read)
        self.assertEqual(len(requested),3)

    def test_us_year_uses_ny_time(self):
        # 00:30 UTC on Jan 1 is Dec 31 in New York.
        requested=[]
        def read(url):
            requested.append(url)
            return mock_read(url)
        f.update({"items":{}}, read, lambda: dt.datetime.fromisoformat("2027-01-01T00:30:00Z"))
        self.assertFalse(any("/2027/" in u for u in requested))
        self.assertTrue(any("/2026/" in u for u in requested))

    def test_new_year_closure_and_first_release(self):
        for when,year in [("2027-01-01T10:00:00-05:00",2026),
                          ("2027-01-03T22:00:00-05:00",2026),
                          ("2027-01-04T15:29:00-05:00",2026),
                          ("2027-01-04T15:30:00-05:00",2027),
                          ("2023-01-02T16:30:00-05:00",2022),
                          ("2023-01-03T16:30:00-05:00",2023)]:
            self.assertEqual(f.treasury_year(dt.datetime.fromisoformat(when)),year)

    def test_mof_month_follows_publication(self):
        # Japanese month has changed, while the official current file still
        # carries the final December observations and the archive ends in November.
        requested=[]
        def read(url):
            requested.append(url)
            if url.endswith("jgbcm.csv"):
                return JP.replace("R9.1.4","R8.12.25").encode("cp932")
            if url.endswith("all.csv"):
                return JP.replace("R9.1.4","R8.11.30").encode("cp932")
            return mock_read(url)
        before=run(read=read)
        self.assertEqual(before["warnings"],[])
        self.assertEqual(before["items"]["jp2"]["archive_period"],"2026-12")
        requested.clear()
        run(before,read)
        self.assertFalse(any("all.csv" in u for u in requested))
        after=run(before)
        self.assertEqual(after["items"]["jp2"]["archive_period"],"2027-01")
        self.assertEqual([p["t"] for p in after["items"]["jp2"]["history"]],
                         ["2026-11-30","2026-12-25","2026-12-30","2027-01-04"])

    def test_unpublished_year_and_anomalies(self):
        before=run()
        for raw in (b"Date,2 Yr,10 Yr\n",US.replace(b"4.5",b"14.5")):
            after=run(before,lambda url:raw if mock_read(url)==US else mock_read(url))
            self.assertEqual(after["statuses"]["us2"]["state"],"error")
            self.assertEqual(after["items"]["us2"],before["items"]["us2"])

    def test_exit_after_persisting_failure(self):
        with tempfile.TemporaryDirectory() as folder:
            path=Path(folder)/"latest.json"
            snapshot=run()
            snapshot["statuses"]["us2"]={"state":"error","reason":"network"}
            with patch.object(f,"FILE",path),patch.object(f,"update",return_value=snapshot),patch("builtins.print"):
                with self.assertRaises(SystemExit) as exit_code:
                    f.main()
                self.assertEqual(exit_code.exception.code,2)
                self.assertEqual(json.loads(path.read_bytes()), snapshot)
