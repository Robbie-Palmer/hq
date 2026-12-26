import { marketThrough, returnSource } from "../domain/ukMarketHistory";

export function UKMarketSources() {
  return (
    <details className="text-xs text-muted-foreground">
      <summary className="cursor-pointer">
        UK market data through {marketThrough} · estimates from 2021
      </summary>
      <div className="mt-2 space-y-2">
        <p>
          <a className="underline" href={returnSource.url}>
            JST Macrohistory 6
          </a>{" "}
          covers 1870–2020. UK equity and gilt total returns with a prior CPI
          observation start in 1871. The UK extract is rounded to eight decimals
          and shared under{" "}
          <a className="underline" href={returnSource.licence}>
            CC BY-NC-SA 4.0
          </a>
          .
        </p>
        <MarketProxies />
        <p>
          The market archive links annual average{" "}
          <a
            className="underline"
            href="https://www.ons.gov.uk/economy/inflationandpriceindices/timeseries/d7bt/mm23"
          >
            ONS CPI (D7BT)
          </a>{" "}
          changes from 2021 to the 2020 price level. The portfolio’s real return
          uses monthly CPIH. Contains public sector information licensed under
          the{" "}
          <a
            className="underline"
            href="https://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/"
          >
            Open Government Licence v3.0
          </a>
          . © Crown copyright.
        </p>
        {returnSource.citations.map((text) => (
          <p key={text}>{text}</p>
        ))}
      </div>
    </details>
  );
}

function MarketProxies() {
  return (
    <>
      <p>
        From 2021 the series uses two proxies. UK equities use the{" "}
        <a className="underline" href="https://jkpfactors.com/data">
          Jensen, Kelly and Pedersen
        </a>{" "}
        value-weighted UK market (
        <a
          className="underline"
          href="https://creativecommons.org/licenses/by-nc/4.0/"
        >
          CC BY-NC 4.0
        </a>
        ). We add a monthly{" "}
        <a
          className="underline"
          href="https://mba.tuck.dartmouth.edu/pages/faculty/ken.french/Data_Library/f-f_factors.html"
        >
          US Treasury bill return
        </a>{" "}
        to USD excess returns, compound and convert to sterling using{" "}
        <a
          className="underline"
          href="https://www.federalreserve.gov/releases/h10/hist/dat00_uk.htm"
        >
          Federal Reserve year-end rates
        </a>
        . The share universe and valuation times differ from JST.
      </p>
      <p>
        We estimate a 10-year gilt bought at par each December, collecting one
        annual coupon and selling with nine years remaining. Both prices use{" "}
        <a
          className="underline"
          href="https://www.bankofengland.co.uk/statistics/yield-curves"
        >
          Bank of England nominal spot curves
        </a>
        . These are modelled returns. An individual gilt may differ.
      </p>
    </>
  );
}
