import hashlib
import io
import json
import math
import os
import runpy
import unittest
from datetime import date
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch
from zipfile import ZipFile

import refresh_uk_markets as markets


class UKMarketsTest(unittest.TestCase):
    def test_script_checks_pinned_archive_offline_by_default(self):
        with (
            patch.dict(os.environ, {}, clear=True),
            patch("urllib.request.urlopen") as request,
        ):
            runpy.run_path(markets.__file__, run_name="__main__")
            request.assert_not_called()

    def test_gilt_at_constant_spot_rate_includes_coupon(self):
        for annual_rate in [0, 0.01, 0.05]:
            with self.subTest(annual_rate=annual_rate):
                curve = [(1 + annual_rate) ** -year for year in range(1, 11)]
                self.assertAlmostEqual(markets.gilt_return(curve, curve), annual_rate)

    def test_falling_bond_price_can_exceed_coupon(self):
        opening = [1] * 10
        closing = [math.exp(-0.05 * year) for year in range(1, 11)]
        self.assertAlmostEqual(
            markets.gilt_return(opening, closing), math.exp(-0.45) - 1
        )

    def test_monthly_excess_is_restored_before_compounding_and_converting(self):
        market = {f"2022{m:02}": 0.01 for m in range(1, 13)}
        bills = {key: 0.001 for key in market}
        fx = {2021: 1.4, 2022: 1.2}
        self.assertAlmostEqual(
            markets.equity_return(2022, market, bills, fx),
            1.011**12 * 1.4 / 1.2 - 1,
        )
        for dataset in [market, bills, fx]:
            key, value = dataset.popitem()
            with self.subTest(missing=key), self.assertRaises(KeyError):
                markets.equity_return(2022, market, bills, fx)
            dataset[key] = value

    def test_fx_uses_last_quoted_december_business_day(self):
        quotes = b"""U.S. dollars per Great British Pound
            <th>31-DEC-22 </th><td>ND</td>
            <th>30-DEC-22 </th><td>1.2</td>
            <th>29-DEC-22 </th><td>1.1</td>
            <th>23-DEC-23 </th><td>1.5</td>
            <th>31-DEC-21 </th><td>1.4</td>"""
        self.assertEqual(markets.december_fx(quotes), {2021: 1.4, 2022: 1.2})
        with self.assertRaises(ValueError):
            markets.december_fx(b"different currency")

    def test_fx_rejects_duplicate_or_zero_quotes(self):
        header = b"U.S. dollars per Great British Pound"
        quote = b"<th>31-DEC-21 </th><td>1.4</td>"
        with self.assertRaisesRegex(ValueError, "Duplicate"):
            markets.december_fx(header + quote + quote)
        zero_quote = header + quote.replace(b"1.4", b"0")
        with self.assertRaisesRegex(ValueError, "positive"):
            markets.december_fx(zero_quote)

    def test_reject_invalid_month_even_when_two_negatives_cancel(self):
        monthly = {f"2022{m:02}": 0 for m in range(1, 13)}
        invalid = {**monthly, "202201": -2, "202202": -2}
        with self.assertRaisesRegex(ValueError, "monthly equity"):
            markets.equity_return(2022, invalid, monthly, {2021: 1, 2022: 1})

    def test_download_limits(self):
        with patch.object(markets, "urlopen", return_value=io.BytesIO(b"ok")):
            self.assertEqual(markets.download(markets.SOURCES["cpi"]), b"ok")
        oversized = zipped({"large.csv": b"too big"})
        with (
            patch.object(markets, "MAX_BYTES", 2),
            self.assertRaisesRegex(ValueError, "size limit"),
        ):
            markets.rows(oversized)

    def test_curves_skip_observations_before_the_opening_year(self):
        archive = zipped({"current.xlsx": workbook()})
        self.assertEqual(set(markets.discount_curves(archive)), {2020, 2021, 2022})


def zipped(entries):
    buffer = io.BytesIO()
    with ZipFile(buffer, "w") as archive:
        for name, data in entries.items():
            archive.writestr(name, data)
    return buffer.getvalue()


def curve_row(number, year):
    day = (date(year, 12, 31) - date(1899, 12, 30)).days if year else ""
    cells = "".join(
        f'<c r="{col}{number}"><v>{0 if year else maturity}</v></c>'
        for maturity, col in enumerate("CEGIKMOQSU", 1)
    )
    return f'<row r="{number}"><c r="A{number}"><v>{day}</v></c>{cells}</row>'


def workbook(name="4. spot curve", target="worksheets/sheet7.xml", header=None):
    table = (header or curve_row(4, None)) + "".join(
        curve_row(index, year) for index, year in enumerate(range(2019, 2023), 5)
    )
    return zipped(
        {
            "xl/workbook.xml": (
                '<workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">'
                f'<sheets><sheet name="{name}" r:id="rId3"/></sheets></workbook>'
            ),
            "xl/_rels/workbook.xml.rels": (
                f'<Relationships><Relationship Id="rId3" Target="{target}"/></Relationships>'
            ),
            "xl/worksheets/sheet7.xml": (
                f'<worksheet><sheetData>{table}<row r="9"/></sheetData></worksheet>'
            ),
        }
    )


def sources():
    months = [(y, m) for y in (2021, 2022) for m in range(1, 13)]
    equity = "location,name,freq,weighting,date,ret\n" + "".join(
        f"gbr,mkt,monthly,vw,{y}-{m:02}-01,0.01\n" for y, m in months
    )
    bills = "metadata\n,Mkt-RF,RF\n" + "".join(f"{y}{m:02},0,0.1\n" for y, m in months)
    return {
        "equity": zipped({"market.csv": equity}),
        "bills": zipped({"bills.csv": bills + "\n2022,0,1.5\n"}),
        "fx": b"""U.S. dollars per Great British Pound
            <th>31-DEC-20 </th><td>1.4</td>
            <th>31-DEC-21 </th><td>1.4</td>
            <th>30-DEC-22 </th><td>1.2</td>""",
        "gilts": zipped({"old_1970 to 2015.xlsx": b"unused", "new.xlsx": workbook()}),
        "cpi": b"CDID,D7BT\n2020,100\n2021,105\n2022,115.5\n2022 DEC,116",
    }


class MarketArchiveTest(unittest.TestCase):
    def setUp(self):
        directory = TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.path = Path(directory.name) / "markets.json"
        self.initial = {
            "years": [{"year": 2021, "equity": 0.15, "gilt": 0, "inflation": 0.05}],
            "releases": [
                {
                    "fromYear": 2021,
                    "throughYear": 2021,
                    "sha256": {key: "0" * 64 for key in markets.SOURCES},
                }
            ],
        }
        self.path.write_text(json.dumps(self.initial))
        self.files = sources()
        snapshot = patch.object(markets, "SNAPSHOT", self.path)
        snapshot.start()
        self.addCleanup(snapshot.stop)
        output = patch("sys.stdout", new_callable=io.StringIO)
        self.log = output.start()
        self.addCleanup(output.stop)

    def fetch(self, url):
        key = next(name for name, source in markets.SOURCES.items() if source == url)
        return self.files[key]

    def test_append_complete_year_and_keep_publisher_revisions_out(self):
        with patch.object(markets, "download", self.fetch):
            markets.run(2022, update=True)
            original = self.path.read_bytes()
            markets.run(2022, update=True)
            self.assertEqual(self.path.read_bytes(), original)
        self.assertIn("Retained pinned observation", self.log.getvalue())
        archive = json.loads(original)
        self.assertEqual(archive["years"][0], self.initial["years"][0])
        self.assertEqual(
            archive["years"][1],
            {
                "year": 2022,
                "equity": round(1.011**12 * 1.4 / 1.2 - 1, 8),
                "gilt": 0,
                "inflation": 0.1,
            },
        )
        self.assertEqual(archive["releases"][0], self.initial["releases"][0])
        self.assertEqual(
            archive["releases"][1],
            {
                "fromYear": 2022,
                "throughYear": 2022,
                "sha256": {
                    k: hashlib.sha256(v).hexdigest() for k, v in self.files.items()
                },
            },
        )

    def test_respect_cutoff_and_slowest_publisher(self):
        self.assertEqual(len(markets.observations(self.files, 2021)), 1)
        self.files["cpi"] = b"CDID,D7BT\n2020,100\n2021,105\n2022 DEC,116"
        self.assertEqual(len(markets.observations(self.files, 2023)), 1)

    def test_unusable_sources_leave_file_intact(self):
        original = self.path.read_bytes()
        header = "location,name,freq,weighting,date,ret\n"
        row = "gbr,mkt,monthly,vw,2021-12-01,0.01\n"
        for key, invalid, error in [
            ("cpi", b"CDID,other", ValueError),
            ("cpi", b"CDID,D7BT\n2020,100\n2021,500", ValueError),
            ("bills", zipped({"a.csv": ",RF\n202112,-99.99"}), ValueError),
            ("equity", zipped({"a.csv": "date,ret,ret"}), ValueError),
            ("cpi", b"CDID,D7BT\n2020,100", ValueError),
            ("cpi", b"CDID,D7BT\n2020,100\n2021,nan", ValueError),
            ("equity", zipped({"a.csv": header + row + row}), ValueError),
            (
                "equity",
                zipped({"a.csv": header + row.replace("gbr", "usa")}),
                ValueError,
            ),
            ("equity", zipped({"a.csv": header + row}), KeyError),
            ("gilts", zipped({"x.xlsx": workbook(name="wrong")}), ValueError),
            ("gilts", zipped({"x.xlsx": workbook(target="missing")}), ValueError),
            ("gilts", zipped({"x.xlsx": workbook(header='<row r="3"/>')}), ValueError),
        ]:
            with self.subTest(key=key), patch.dict(self.files, {key: invalid}):
                with (
                    patch.object(markets, "download", self.fetch),
                    self.assertRaises(error),
                ):
                    markets.run(2022, update=True)
                self.assertEqual(original, self.path.read_bytes())
        with (
            patch.object(markets, "download", side_effect=OSError("offline")),
            self.assertRaises(OSError),
        ):
            markets.run(2022, update=True)
        self.assertEqual(original, self.path.read_bytes())

    def test_reject_stale_local_snapshot(self):
        self.path.write_text("{}")
        with (
            patch.object(markets, "download", self.fetch),
            self.assertRaisesRegex(ValueError, "changed"),
        ):
            markets.refresh(self.initial, 2022)
        self.assertEqual(self.path.read_text(), "{}")
        self.assertEqual(list(self.path.parent.iterdir()), [self.path])

    def test_overlapping_refresh_cannot_replace_the_winning_release(self):
        # Start a competing refresh after the first writer has checked the file
        # but before its rename. Both writers see the same original snapshot.
        replace = Path.replace
        revised = self.files["cpi"].replace(b"115.5", b"110.0")

        def compete(temporary, destination):
            with (
                patch.object(Path, "replace", replace),
                patch.dict(self.files, {"cpi": revised}),
                self.assertRaisesRegex(FileExistsError, "refresh"),
            ):
                markets.run(2022, update=True)
            return replace(temporary, destination)

        with (
            patch.object(markets, "download", self.fetch),
            patch.object(Path, "replace", compete),
        ):
            markets.run(2022, update=True)
        saved = json.loads(self.path.read_bytes())
        self.assertEqual(saved["years"][-1]["inflation"], 0.1)
        self.assertEqual(
            saved["releases"][-1]["sha256"]["cpi"],
            hashlib.sha256(self.files["cpi"]).hexdigest(),
        )
        self.assertEqual(list(self.path.parent.iterdir()), [self.path])

    def test_build_checks_are_offline_and_read_only(self):
        original = self.path.read_bytes()
        with (
            patch.object(markets, "download") as download,
            patch("sys.stderr", new_callable=io.StringIO) as errors,
        ):
            markets.run(2021, update=False)
            self.assertEqual(errors.getvalue(), "")
            markets.run(2022, update=False)
            self.assertIn("mise //ui:markets:refresh", errors.getvalue())
            download.assert_not_called()
            self.assertEqual(original, self.path.read_bytes())

    def test_malformed_pinned_archive_is_rejected(self):
        for target, fields in [
            (self.initial["years"][0], {"year": 2022}),
            (self.initial["years"][0], {"equity": True}),
            (self.initial["releases"][0], {"fromYear": 2020}),
            (self.initial["releases"][0], {"throughYear": 2023}),
            (self.initial["releases"][0], {"sha256": {}}),
            (self.initial["releases"][0]["sha256"], {"fx": "invalid"}),
        ]:
            with (
                self.subTest(fields=fields),
                patch.dict(target, fields),
                self.assertRaises(ValueError),
            ):
                markets.validate(self.initial, 2022)
