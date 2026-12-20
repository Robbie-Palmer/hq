import csv
import hashlib
import io
import json
import math
import os
import re
import sys
from concurrent.futures import ThreadPoolExecutor
from datetime import date, timedelta
from pathlib import Path
from tempfile import TemporaryDirectory
from time import gmtime
from urllib.request import Request, urlopen
from xml.etree import ElementTree
from zipfile import ZipFile

SNAPSHOT = (
    Path(__file__).resolve().parents[1]
    / "app/_projects/personal-finance-app/domain/ukMarketExtension.json"
)
SOURCES = {
    "equity": "https://data.jkpfactors.com/public/%5Bgbr%5D_%5Bmkt%5D_%5Bmonthly%5D_%5Bvw%5D.zip",
    "bills": "https://mba.tuck.dartmouth.edu/pages/faculty/ken.french/ftp/F-F_Research_Data_Factors_CSV.zip",
    "fx": "https://www.federalreserve.gov/releases/h10/hist/dat00_uk.htm",
    "gilts": "https://www.bankofengland.co.uk/-/media/boe/files/statistics/yield-curves/glcnominalmonthedata.zip",
    "cpi": "https://www.ons.gov.uk/generator?format=csv&uri=%2Feconomy%2Finflationandpriceindices%2Ftimeseries%2Fd7bt%2Fmm23",
}


# Cap both network transfers and individual decompressed workbook parts.
MAX_BYTES = 16 * 1024 * 1024
FIRST_YEAR = 2021
MATURITIES = "CEGIKMOQSU"


def read_bounded(stream):
    content = stream.read(MAX_BYTES + 1)
    if len(content) > MAX_BYTES:
        raise ValueError("Market data exceeds size limit")
    return content


def member(archive, name):
    with archive.open(name) as stream:
        return read_bounded(stream)


def download(url):
    with urlopen(
        Request(url, headers={"User-Agent": "AssetTracker-UK-Markets/1.0"}), timeout=20
    ) as response:
        return read_bounded(response)


def rows(content):
    with ZipFile(io.BytesIO(content)) as archive:
        [file] = [name for name in archive.namelist() if name.lower().endswith(".csv")]
        return csv.reader(member(archive, file).decode("utf-8-sig").splitlines())


def put(series, key, value):
    if key in series:
        raise ValueError(f"Duplicate observation at {key}")
    series[key] = value


def equities(content):
    market = {}
    records = rows(content)
    header = next(records)
    if len(set(header)) != len(header):
        raise ValueError("Duplicate equity column")
    for row in records:
        record = dict(zip(header, row, strict=True))
        if row[:4] != ["gbr", "mkt", "monthly", "vw"]:
            raise ValueError("Expected monthly UK value-weighted market excess returns")
        month = date.fromisoformat(record["date"]).strftime("%Y%m")
        put(market, month, float(record["ret"]))
    return market


def treasury_bills(content):
    rates = {}
    records = rows(content)
    header = next(row for row in records if row and row[0] == "" and "RF" in row)
    for row in records:
        if row and re.fullmatch(r"\d{6}", row[0]):
            percent = float(row[header.index("RF")])
            if percent in (-99.99, -999):
                raise ValueError(f"Missing Treasury bill rate at {row[0]}")
            put(rates, row[0], percent / 100)
    return rates


def december_fx(content):
    # Federal Reserve H.10 quotes USD per GBP at noon in New York.
    page = content.decode("utf-8")
    if "U.S. dollars per Great British Pound" not in page:
        raise ValueError("Unexpected exchange-rate convention")
    quotes = re.findall(
        r">(\d\d)-DEC-(\d\d)\s*</th>\s*<td[^>]*>\s*([0-9.]+)\s*</td>", page
    )
    daily = {}
    for day, year, value in quotes:
        if int(day) >= 27 and 20 <= int(year) < 70:
            rate = float(value)
            if rate <= 0:
                raise ValueError("Expected positive exchange rate")
            put(daily, date(2000 + int(year), 12, int(day)), rate)
    last = {}
    for quoted in sorted(daily):
        last[quoted.year] = daily[quoted]
    return last


def spot_sheet(book):
    workbook = ElementTree.fromstring(member(book, "xl/workbook.xml"))
    sheet = workbook.find(".//{*}sheet[@name='4. spot curve']")
    if sheet is None:
        raise ValueError("Unexpected Bank of England spot-curve workbook")
    relation = "{http://schemas.openxmlformats.org/officeDocument/2006/relationships}id"
    links = ElementTree.fromstring(member(book, "xl/_rels/workbook.xml.rels"))
    for link in links:
        target = link.get("Target", "")
        if link.get("Id") == sheet.get(relation) and re.fullmatch(
            r"worksheets/sheet\d+\.xml", target, re.ASCII
        ):
            return ElementTree.fromstring(member(book, "xl/" + target))
    raise ValueError("Missing Bank of England spot-curve sheet")


def read_spots(book, curves):
    data = spot_sheet(book)
    header = data.find(".//{*}row[@r='4']")
    if header is None or spots(header) != list(range(1, 11)):
        raise ValueError("Expected spot rates for maturities 1 to 10 years")
    for row in data.findall(".//{*}sheetData/{*}row"):
        number = row.get("r")
        if int(number) <= 4:
            continue
        serial = row.findtext(f"{{*}}c[@r='A{number}']/{{*}}v")
        if not serial:
            continue
        day = date(1899, 12, 30) + timedelta(days=int(serial))
        if day.year >= FIRST_YEAR - 1 and day.month == 12 and day.day >= 27:
            factors = [
                math.exp(-t * rate / 100) for t, rate in enumerate(spots(row), 1)
            ]
            put(curves, day.year, factors)


def spots(row):
    values = {c.get("r").rstrip("0123456789"): c.findtext("{*}v") for c in row}
    return [float(values[col]) for col in MATURITIES]


def discount_curves(content):
    curves = {}
    with ZipFile(io.BytesIO(content)) as archive:
        for name in archive.namelist():
            if name.endswith(".xlsx") and "1970 to 2015" not in name:
                with ZipFile(io.BytesIO(member(archive, name))) as book:
                    read_spots(book, curves)
    return curves


def gilt_return(opening, closing):
    # Buy at par with ten annual coupons. After a year collect the first coupon,
    # then sell the nine remaining coupons and principal on the new spot curve.
    coupon = (1 - opening[9]) / sum(opening)
    return coupon * (1 + sum(closing[:9])) + closing[8] - 1


def equity_return(year, market, bills, fx):
    months = [f"{year}{month:02}" for month in range(1, 13)]
    factors = [1 + market[key] + bills[key] for key in months]
    if any(factor <= 0 for factor in factors):
        raise ValueError(f"Invalid monthly equity return in {year}")
    usd = math.prod(factors)
    return usd * fx[year - 1] / fx[year] - 1


def annual_cpi(content):
    data = list(csv.reader(content.decode("utf-8-sig").splitlines()))
    if ["CDID", "D7BT"] not in data:
        raise ValueError("Expected ONS D7BT annual CPI")
    prices = {}
    for row in data:
        if row and re.fullmatch(r"\d{4}", row[0]):
            price = float(row[1])
            if price <= 0 or not math.isfinite(price):
                raise ValueError(f"Invalid CPI at {row[0]}")
            put(prices, int(row[0]), price)
    return prices


def observations(files, through):
    market = equities(files["equity"])
    bills = treasury_bills(files["bills"])
    fx = december_fx(files["fx"])
    curves = discount_curves(files["gilts"])
    prices = annual_cpi(files["cpi"])
    result = []
    last = min(
        through,
        int(max(month for month in market if month.endswith("12"))[:4]),
        int(max(month for month in bills if month.endswith("12"))[:4]),
        max(fx),
        max(curves),
        max(prices),
    )
    for year in range(FIRST_YEAR, last + 1):
        equity = equity_return(year, market, bills, fx)
        gilt = gilt_return(curves[year - 1], curves[year])
        inflation = prices[year] / prices[year - 1] - 1
        if not all(-1 < value < 2 for value in (equity, gilt, inflation)):
            raise ValueError(f"Invalid annual return at {year}")
        result.append(
            {
                "year": year,
                "equity": round(equity, 8),
                "gilt": round(gilt, 8),
                "inflation": round(inflation, 8),
            }
        )
    return result


def validate_releases(releases, through):
    next_year = FIRST_YEAR
    for release in releases:
        end = release["throughYear"]
        if release["fromYear"] != next_year or not next_year <= end <= through:
            raise ValueError("Unexpected UK market release range")
        hashes = release["sha256"]
        if hashes.keys() != SOURCES.keys() or not all(
            re.fullmatch(r"[0-9a-f]{64}", digest) for digest in hashes.values()
        ):
            raise ValueError("Incomplete UK market source checksums")
        next_year = end + 1
    return next_year - 1


def validate(snapshot, through):
    last_year = validate_releases(snapshot["releases"], through)
    years = snapshot["years"]
    if not years or [row["year"] for row in years] != list(
        range(FIRST_YEAR, last_year + 1)
    ):
        raise ValueError("UK market years do not match release ranges")
    for row in years:
        for field in ("equity", "gilt", "inflation"):
            value = row[field]
            if isinstance(value, bool) or not -1 < value < 2:
                raise ValueError(f"Invalid {field} at {row['year']}")
    return last_year


def publish(temporary, current):
    # The snapshot itself is replaced, so lock a stable sibling path.
    lock = SNAPSHOT.with_suffix(".json.lock")
    try:
        lock.mkdir()
    except FileExistsError as error:
        raise FileExistsError(
            f"Another market refresh holds {lock}. Retry when it finishes. "
            "Remove the empty lock directory only if the writer was interrupted."
        ) from error
    try:
        if json.loads(SNAPSHOT.read_text()) != current:
            raise ValueError("Market archive changed during download")
        temporary.replace(SNAPSHOT)
    finally:
        lock.rmdir()


def refresh(current, through):
    with ThreadPoolExecutor(max_workers=len(SOURCES)) as pool:
        files = dict(zip(SOURCES, pool.map(download, SOURCES.values()), strict=True))
    history = observations(files, through)
    old = current["years"]
    if len(history) < len(old):
        raise ValueError("Shorter history received")
    for existing, revised in zip(old, history):
        if existing != revised:
            print(
                f"Retained pinned observation {existing}. Publisher revision {revised}."
            )
    additions = history[len(old) :]
    if not additions:
        print("No additional complete UK market year available.")
        return
    digest = {key: hashlib.sha256(value).hexdigest() for key, value in files.items()}
    release = {
        "fromYear": additions[0]["year"],
        "throughYear": additions[-1]["year"],
        "sha256": digest,
    }
    updated = {"releases": [*current["releases"], release], "years": old + additions}
    validate(updated, through)
    with TemporaryDirectory(dir=SNAPSHOT.parent) as directory:
        temporary = Path(directory) / SNAPSHOT.name
        temporary.write_text(json.dumps(updated, indent=2, allow_nan=False) + "\n")
        publish(temporary, current)
    print(f"Added complete annual observations {additions}")


def run(through, *, update):
    current = json.loads(SNAPSHOT.read_text())
    last = validate(current, through)
    if update:
        refresh(current, through)
    elif last < through:
        print(
            f"UK market data ends in {last}. Run mise //ui:markets:refresh "
            "and review the archive for new complete years.",
            file=sys.stderr,
        )


if __name__ == "__main__":
    run(
        gmtime().tm_year - 1,
        update=os.getenv("REFRESH_UK_MARKETS") == "1",
    )
