/// <reference types="bun" />
/// <reference lib="esnext" />
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  type IndexRow,
  CLOSED_FUNDS,
  worksheetsProblem,
  CONTROL_NAMES,
  RETURNS_BASIS,
  buildCatalogRow,
  buildMetrics,
  buildStandardFund,
  catalogFilterReasons,
  catalogFundFromRow,
  closedFund,
  computedTrailingYield,
  trailingYieldOf,
  withoutSplitDuplicates,
  withYieldBasis,
  createRequestGate,
  cusipFromIsin,
  deriveAssetClass,
  deriveDistributionFrequency,
  deriveReturnMetrics,
  displayDate,
  feedCounts,
  frequencyInfo,
  holdingsGuard,
  installSystemCa,
  isCertError,
  isoDate,
  main,
  normalizeAssetClass,
  paginationPaths,
  parseAumRange,
  parseFundHeader,
  parseRange,
  parseSecYield,
  parseWorkbook,
  readConfig,
  resolveControls,
  returnFilterReasons,
  runtimeControls,
  selectUpdateBatch,
  setRootForTests,
  setSoftDeadlineForTests,
  HOLDINGS_GUARD_RELAX,
  holdingsWeightCount,
  withUsListingTickers,
  withoutYoungMetrics,
  cliFlags, CLI_FLAGS_HELP,
} from "./update-data";

// --- shared setup: pinned zone, no ambient fetch/exitCode/env leaks between tests ---

const realFetch = globalThis.fetch;
// A minimal mock is a valid fetch for the code under test, but not structurally a `typeof fetch` (it has no `preconnect`).
const asFetch = (mock: () => Promise<Response>) => mock as unknown as typeof fetch;
const realTZ = process.env.TZ;
const realSummary = process.env.GITHUB_STEP_SUMMARY;
const realLog = console.log;
const realWarn = console.warn;
beforeEach(() => {
  process.env.TZ = "UTC";
  delete process.env.GITHUB_STEP_SUMMARY;
  console.log = () => {};
  console.warn = () => {};
});
afterEach(() => {
  globalThis.fetch = realFetch;
  process.exitCode = 0;
  console.log = realLog;
  console.warn = realWarn;
  if (realTZ === undefined) delete process.env.TZ;
  else process.env.TZ = realTZ;
  if (realSummary !== undefined) process.env.GITHUB_STEP_SUMMARY = realSummary;
});

const configFile = JSON.parse(readFileSync(new URL("./update-data.config.json", pathToFileURL(__filename).href), "utf8"));
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const pct = (months: number) => (1.01 ** months - 1) * 100;
// 10 years of monthly +1% returns ending Dec 28 2024
const monthly = (from: number, to: number) => {
  const rows: Array<Record<string, string>> = [];
  for (let year = from; year <= to; year++) for (const month of MONTHS) rows.push({ Date: `${month} 28, ${year}`, Return: "1" });
  return { headers: ["Date", "Return"], rows };
};
const tenYears = monthly(2015, 2024);
const oneYear = { headers: tenYears.headers, rows: tenYears.rows.slice(-12) };
const returns = deriveReturnMetrics(tenYears);

const fund = {
  ticker: "IVV",
  portfolioId: "239726",
  name: "iShares Core S&P 500 ETF",
  fundPage: "https://www.ishares.com/us/products/239726/ishares-core-sp-500-etf",
  trailingYield: "1.25",
  yieldAsOf: "Jun 30, 2026",
  ytdReturn: "10.00",
  returnAsOf: "Jun 30, 2026",
  inceptionDate: "May 15, 2000",
  grossExpenseRatio: "0.03",
  netExpenseRatio: "0.03",
  netAssets: "700,000,000,000",
  type: "iShares ETF",
};

const manifest = (totalRows: number) => ({ totalRows, pageSize: 250, pageCount: 1, pages: ["./holdings/001.json"] });
const facts = {
  fund,
  category: "Equity",
  categorySource: "test",
  isin: "US4642872000",
  navValue: 767.129781,
  navAsOf: "Oct 01, 2026",
  holdingsAsOf: "",
  returns,
  secYield: { value: "0.94", asOf: "Aug 31, 2026" },
  frequencyCode: "04 - Quarterly",
  distributionSheet: {
    headers: ["Record Date", "Ex-Date", "Payable Date", "Total Distribution"],
    rows: [
      { "Record Date": "Mar 17, 2026", "Ex-Date": "Mar 17, 2026", "Payable Date": "Mar 20, 2026", "Total Distribution": "1.78" },
      { "Record Date": "Jun 15, 2026", "Ex-Date": "Jun 15, 2026", "Payable Date": "Jun 18, 2026", "Total Distribution": "2.00" },
    ],
  },
  holdings: manifest(508),
  history: manifest(6637),
  download: "https://example.test/download",
  fundHeader: "https://example.test/header",
};

// --- controls: resolver, strict validation, aliases, config file ---

describe("controls", () => {
  test("precedence: file < advanced < nonblank inputs < env, env alias beats plain name, blank input is ignored", () => {
    const c = resolveControls({ CONCURRENCY: 2, TICKERS: "IVV" }, { CONCURRENCY: 3, TICKERS: "AGG" }, { CONCURRENCY: "4", TICKERS: "" }, { ISHARES_CONCURRENCY: "5", CONCURRENCY: "6" });
    expect(c.CONCURRENCY).toBe("5");
    expect(c.TICKERS).toBe("AGG");
    expect(resolveControls({ CONCURRENCY: 2 }, { CONCURRENCY: 3 }, { CONCURRENCY: "4" }).CONCURRENCY).toBe("4");
    expect(resolveControls({ CONCURRENCY: 2 }, { CONCURRENCY: 3 }, { CONCURRENCY: "4" }, { CONCURRENCY: "7" }).CONCURRENCY).toBe("7");
    expect(resolveControls({ CONCURRENCY: 2 }, {}, { CONCURRENCY: "" }).CONCURRENCY).toBe("2");
    expect(resolveControls({ TICKERS: "IVV" }, {}, {}, { TICKERS: "" }).TICKERS).toBe("");
    expect(resolveControls({ STORE_RAW_DOWNLOADS: true }, {}, {}, { STORE_RAW_DOWNLOADS: "false" }).STORE_RAW_DOWNLOADS).toBe("false");
  });

  test("brand env aliases keep working", () => {
    const read = (env: Record<string, string>) => readConfig(resolveControls(configFile, {}, {}, env));
    expect(read({ ISHARES_LIMIT: "3" }).maxFetches).toBe(3);
    expect(read({ HISTORICAL_PAGE_SIZE: "37" }).historyPageSize).toBe(37);
    expect(read({ ISHARES_STORE_RAW_DOWNLOADS: "yes" }).storeRawDownloads).toBe(true);
  });

  test("strict validation: unknown names, bad values, ranges and CR/LF/NUL are errors, never fallbacks", () => {
    const bad: unknown[] = [
      { UNKNOWN: 1 }, { OUTPUT_DIR: "/tmp/x" }, { TICKERS: ["IVV"] }, { TICKERS: "IVV\nEVIL=yes" },
      { CONCURRENCY: 0 }, { MAX_RETRIES: 0 }, { MAX_RETRIES: -1 }, { MAX_FETCHES: 1.5 }, { REQUEST_SLEEP: "-1" },
      { VERBOSE: "maybe" }, { STORE_RAW_DOWNLOADS: "maybe" }, { USE_SYSTEM_CA: "maybe" },
      { TER: "1" }, { SEC_YIELD: "1:2:3" }, { AUM: "1:2:3" }, { PERFORMANCE_1Y: "5" }, { TOTAL_RETURN_5Y: "20:5" },
      null, [],
    ];
    for (const value of bad) expect(() => resolveControls(value), JSON.stringify(value)).toThrow();
    expect(() => resolveControls({}, { TICKERS: "x\rfoo" })).toThrow();
    expect(() => resolveControls({}, {}, {}, { ISHARES_TICKERS: "x\0bad" })).toThrow();
    expect(() => resolveControls({}, {}, {}, { USE_SYSTEM_CA: "maybe" })).toThrow();
    expect(() => resolveControls({}, [])).toThrow();
    for (const value of ["1e1", "0x10", "2.5", "-1", "abc"]) expect(() => readConfig({ MAX_RETRIES: value })).toThrow("integer");
    for (const mode of ["auto", "true", "false", "TRUE", "Auto"]) expect(resolveControls({ USE_SYSTEM_CA: mode }).USE_SYSTEM_CA).toBe(mode.toLowerCase());
  });

  test("ranges are inclusive and strict, AUM accepts size names", () => {
    expect(parseRange("5:20")).toEqual({ min: 5, max: 20 });
    expect(parseRange("5:")).toEqual({ min: 5, max: undefined });
    expect(parseRange(":20")).toEqual({ min: undefined, max: 20 });
    expect(parseRange("-10%:12.5%")).toEqual({ min: -10, max: 12.5 });
    expect(parseRange(":")).toBeUndefined();
    expect(() => parseRange("5")).toThrow("exactly one colon");
    expect(() => parseRange("20:5")).toThrow("minimum cannot exceed");
    expect(parseAumRange("micro:small")).toEqual({ min: 10_000_000, max: 2_000_000_000, maxExclusive: true, source: "micro:small" });
    expect(parseAumRange(":")).toBeUndefined();
  });
  test("cli flags set their env vars", () => { expect(cliFlags(["-l", "3", "-p", "2"]).env).toEqual({ MAX_FETCHES: "3", CONCURRENCY: "2" }); expect(CLI_FLAGS_HELP).toContain("--limit"); expect(CLI_FLAGS_HELP).toContain("for tests"); });
});

describe("controls 2", () => {
  test("config file: keys equal CONTROL_NAMES, all strings, defaults mean no filter, runtime path reads the same file", async () => {
    expect(Object.keys(configFile).sort()).toEqual([...CONTROL_NAMES].sort());
    for (const value of Object.values(configFile)) expect(typeof value).toBe("string");
    const config = readConfig(resolveControls(configFile));
    expect(config).toMatchObject({ tickers: [], maxFetches: 0, requestSleepSeconds: 0, concurrency: 4, holdingsPageSize: 250, historyPageSize: 1000, maxRetries: 2, storeRawDownloads: false });
    for (const range of [config.aumRange, config.terRange, config.secYieldRange, config.dividendYieldRange]) expect(range).toBeUndefined();
    expect(config.performanceRanges).toEqual({});
    expect(config.totalReturnRanges).toEqual({});
    expect(resolveControls(configFile, {}, {}, {})).toEqual(resolveControls(configFile));
    expect(await runtimeControls({})).toEqual(resolveControls(configFile));
    expect((await runtimeControls({ TICKERS: "IVV" })).TICKERS).toBe("IVV");
  });

  test("settings parse into the config: tickers, ranges, page sizes", () => {
    const config = readConfig({
      TICKERS: "ivv, DGRO;DVY IVV", AUM: "micro:small", DIVIDEND_YIELD: "1%:4.5%",
      PERFORMANCE_3Y: "5:20", TOTAL_RETURN_10Y: ":300", HISTORY_PAGE_SIZE: "777",
    });
    expect(config.tickers).toEqual(["IVV", "DGRO", "DVY"]);
    expect(config.dividendYieldRange).toEqual({ min: 1, max: 4.5 });
    expect(config.performanceRanges["3Y"]).toEqual({ min: 5, max: 20 });
    expect(config.totalReturnRanges["10Y"]).toEqual({ min: undefined, max: 300 });
    expect(config.historyPageSize).toBe(777);
  });

  test("catalog filters: AND logic, unavailable metrics are rejected, TER uses net then gross", () => {
    const filters = readConfig({ TICKERS: "IVV DGRO", AUM: "1B:2B", DIVIDEND_YIELD: "1:2" });
    expect(catalogFilterReasons({ ...fund, netAssets: "1,500,000,000" }, filters)).toEqual([]);
    const missing = catalogFilterReasons({ ...fund, netAssets: "—", trailingYield: "—" }, readConfig({ AUM: "1:", DIVIDEND_YIELD: "1:" }));
    expect(missing).toEqual(expect.arrayContaining(["AUM unavailable", "dividend yield unavailable"]));
    const ter = readConfig({ TER: ":0.1" });
    expect(catalogFilterReasons(fund, ter)).toEqual([]);
    expect(catalogFilterReasons({ ...fund, netExpenseRatio: "0.50" }, ter)).toEqual(["expense ratio range"]);
    expect(catalogFilterReasons({ ...fund, netExpenseRatio: "—", grossExpenseRatio: "0.05" }, ter)).toEqual([]);
    expect(catalogFilterReasons({ ...fund, netExpenseRatio: "—", grossExpenseRatio: "—" }, ter)).toEqual(["expense ratio unavailable"]);
  });

  test("return filters: inclusive ranges, a fund too young for a bounded horizon is excluded", () => {
    const metrics = returns;
    expect(returnFilterReasons(metrics, readConfig({ PERFORMANCE_3Y: "12:13", TOTAL_RETURN_3Y: "40:50" }))).toEqual([]);
    expect(returnFilterReasons(metrics, readConfig({ PERFORMANCE_3Y: "13:", TOTAL_RETURN_3Y: ":40" }))).toHaveLength(2);
    const young = deriveReturnMetrics(oneYear);
    expect(returnFilterReasons(young, readConfig({ PERFORMANCE_10Y: "10:", TOTAL_RETURN_10Y: "100:" }))).toEqual(["PERFORMANCE_10Y unavailable", "TOTAL_RETURN_10Y unavailable"]);
    expect(returnFilterReasons(young, readConfig({}))).toEqual([]);
  });
});

// --- parsing: one tiny inline sample per provider payload ---

describe("parsing", () => {
  test("workbook: a tickerless bond sheet skips fund metadata rows and keeps identifiers", () => {
    const rows = [
      ["Inception Date", "Sep 22, 2003"],
      ["Number of Securities", "2"],
      ["Name", "CUSIP", "Asset Class", "Market Value"],
      ["Published bond", "123456789", "Fixed Income", "100"],
      ["Cash", "--", "Cash", "20"],
    ];
    const cells = (row: string[]) => row.map((value) => `<ss:Cell><ss:Data ss:Type="String">${value}</ss:Data></ss:Cell>`).join("");
    const xml = `<ss:Worksheet ss:Name="Holdings"><ss:Table>${rows.map((row) => `<ss:Row>${cells(row)}</ss:Row>`).join("")}</ss:Table></ss:Worksheet>`;
    const sheet = parseWorkbook(xml).Holdings;
    expect(sheet.headers).toEqual(rows[2]);
    expect(sheet.rows).toHaveLength(2);
    expect(sheet.rows[0].CUSIP).toBe("123456789");
  });

  test('holdings guard: header-only, renamed weight column, broken weights, a bad weight sum and a halved sheet are rejected', () => {
    const headers = ['Name', 'Ticker', 'Weight'];
    const rows = [{ Name: 'A', Ticker: 'A', Weight: '60%' }, { Name: 'B', Ticker: 'B', Weight: '40%' }];
    expect(holdingsGuard(headers, rows, 2)).toBeNull();
    expect(holdingsGuard(headers, [['A', 'A', '60'], ['B', 'B', '40']], null)).toBeNull();
    expect(holdingsGuard([], [], 0)).toBeNull(); // nothing published before: an empty sheet is honest
    expect(holdingsGuard(headers, [], 505)).toContain('no holdings rows');
    expect(holdingsGuard(['Name', 'Ticker', 'Wt'], rows, 2)).toContain('no weight column');
    expect(holdingsGuard(headers, rows.map((row) => ({ ...row, Weight: '6\u200B0' })), 2)).toContain('numeric weight');
    const allocation = [{ Name: 'Cash&Collateral', Ticker: '-', Weight: '100' }, { Name: 'Equities', Ticker: '-', Weight: '476' }];
    expect(holdingsGuard(headers, allocation, 2)).toContain('outside 50..150');
    expect(holdingsGuard(headers, allocation, 2, ['sum'])).toBeNull();
    expect(holdingsGuard(headers, rows, 5)).toContain('less than half');
  });

  test("fund header: SEC yield without the percent sign, asset class, ISIN; blanks become null", () => {
    const header = (value?: string) => ({ componentsByNameMap: { fundHeader: { containersByNameMap: { yieldsAndRates: { dataPointsByNameMap: {
      thirtyDaySecYield: value === undefined ? {} : { formattedValue: value, formattedAsOfDate: "Aug 20, 2026" },
    } } } } } });
    expect(parseSecYield(header("4.68%"))).toEqual({ value: "4.68", asOf: "Aug 20, 2026" });
    for (const empty of [header(), header("—"), { componentsByNameMap: {} }, null]) expect(parseSecYield(empty)).toBeNull();
    const names = (points: object) => ({ componentsByNameMap: { fundHeader: { containersByNameMap: { fundName: { dataPointsByNameMap: points } } } } });
    expect(parseFundHeader(names({ assetClass: { value: "Multi Asset" }, productIsin: { value: "US4642898674" } }))).toEqual({ secYield: null, assetClass: "Multi-asset", isin: "US4642898674" });
    expect(parseFundHeader({})).toEqual({ secYield: null, assetClass: null, isin: null });
    expect(parseFundHeader(names({ productIsin: { value: "-" } })).isin).toBeNull();
    expect(cusipFromIsin("US4642898674")).toBe("464289867");
    expect(cusipFromIsin("IE00B4L5Y983")).toBeNull();
    expect(cusipFromIsin(null)).toBeNull();
  });
});

describe("parsing 2", () => {
  test("distribution frequency: cadence from intervals in any row order, never guessed from bad history", () => {
    const sheet = (dates: string[], header = "Ex-Date") => ({ headers: [header], rows: dates.map((date) => ({ [header]: date })) });
    const cases: Array<[string[], string, string?]> = [
      [["2026-01-02", "2026-02-02", "2026-03-02"], "01 - Monthly"],
      [["2025-12-20", "2025-06-20", "2025-09-20"], "04 - Quarterly"],
      [["2025-01-02", "2025-07-02", "2026-01-02"], "06 - Semi-annually"],
      [["2024-12-20", "2025-12-20", "2026-12-20"], "12 - Annually", "Payable Date"],
      [[], "00 - None"],
      [["", "--", "bad date"], "00 - None"],
      [["2026-01-02", "2026-01-02", "2026-02-02"], "00 - None"],
      [["2026-01-02", "2026-02-02", "2026-05-02"], "99 - Irregular"],
      [["2026-01-01", "2026-01-08", "2026-01-15"], "99 - Irregular"],
    ];
    for (const [dates, expected, header] of cases) expect(deriveDistributionFrequency(sheet(dates, header))).toBe(expected);
    expect(deriveDistributionFrequency()).toBe("00 - None");
    const rows = ["2026-01-02", "2026-02-02", "2026-03-02", "2026-03-02"].map((d) => ({ "Ex-Date": d, "Payable Date": "2026-04-01" }));
    expect(deriveDistributionFrequency({ headers: ["Payable Date", "Ex-Date"], rows })).toBe("01 - Monthly");
    expect(deriveDistributionFrequency({ headers: ["Ex-Date", "Payable Date"], rows: rows.map((r) => ({ "Ex-Date": "--", "Payable Date": r["Ex-Date"] })) })).toBe("01 - Monthly");
    expect(frequencyInfo("01 - Monthly")).toEqual({ label: "Monthly", paymentsPerYear: 12 });
    expect(frequencyInfo("99 - Irregular")).toEqual({ label: "Irregular", paymentsPerYear: null });
    expect(frequencyInfo("00 - None")).toEqual({ label: "None", paymentsPerYear: null });
  });

  test("asset class: product header first, holdings market-value mix as the fallback", () => {
    const holding = (assetClass: string, value: number) => ({ "Asset Class": assetClass, "Market Value": String(value) });
    expect(normalizeAssetClass(" Fixed  Income ")).toBe("Fixed Income");
    expect(normalizeAssetClass("-")).toBeNull();
    expect(deriveAssetClass([holding("Equity", 98), holding("Cash", 50), holding("Futures", 5)])).toBe("Equity");
    expect(deriveAssetClass([holding("Equity", 60), holding("Fixed Income", 40)])).toBe("Multi-asset");
    expect(deriveAssetClass([holding("Fixed Income", 90), holding("Money Market", 40), holding("Equity", 1)])).toBe("Fixed Income");
    expect(deriveAssetClass([holding("Money Market", 95), holding("Fixed Income", 5)])).toBe("Money Market");
    expect(deriveAssetClass([holding("Cash", 100)])).toBe("ETF");
    expect(deriveAssetClass([])).toBe("ETF");
  });

  test("dates and page paths: stable ISO and display forms, numbered pages", () => {
    expect(isoDate("Jun 30, 2026")).toBe("2026-06-30");
    expect(isoDate("Jun 3 2026")).toBe("2026-06-03");
    expect(displayDate("Jun 30, 2026")).toBe("Jun 30 2026");
    for (const empty of ["—", ""]) expect(isoDate(empty)).toBeNull();
    expect(displayDate(undefined)).toBeNull();
    expect(paginationPaths("holdings", 501, 250)).toEqual(["./holdings/001.json", "./holdings/002.json", "./holdings/003.json"]);
    expect(paginationPaths("history", 0, 1000)).toEqual([]);
    expect(() => paginationPaths("history", 1, 0)).toThrow("pageSize");
  });
});

// --- metrics: horizons, null never 0, one key set, row and meta layout ---

describe("metrics", () => {
  test("cumulative and annualized returns per horizon, month-end basis", () => {
    expect(returns.asOfDate).toBe("Dec 28, 2024");
    expect(returns.totalReturn.YTD).toBeCloseTo(pct(12), 6);
    expect(returns.totalReturn["3Y"]).toBeCloseTo(pct(36), 6);
    expect(returns.performance["3Y"]).toBeCloseTo(pct(12), 6);
    expect(returns.performance["10Y"]).toBeCloseTo(pct(12), 6);
    expect(returns.siCum).toBeCloseTo(pct(120), 6);
    expect(returns.siAnn).toBeCloseTo(pct(12), 6);
    expect(returns.quarterEnd?.asOfDate).toBe("Dec 28, 2024");
  });

  test("a sheet ending in a non-quarter month: month end is the last point, quarter end the last quarter month", () => {
    const sheet = { headers: tenYears.headers, rows: [...tenYears.rows.slice(0, -1).map((r) => ({ ...r })), { Date: "Nov 30, 2024", Return: "1" }].filter((r) => r.Date !== "Dec 28, 2024") };
    const ended = deriveReturnMetrics(sheet);
    expect(ended.asOfDate).toBe("Nov 30, 2024");
    expect(ended.quarterEnd?.asOfDate).toBe("Sep 28, 2024");
    expect(ended.performance.YTD).toBeCloseTo(pct(11), 6);
    expect(ended.quarterEnd?.performance.YTD).toBeCloseTo(pct(9), 6);
    expect(buildMetrics(ended, null, null).performanceAsOf).toBe("2024-11-30");
    const { meta } = buildStandardFund({ ...facts, returns: ended });
    expect([meta.returns.monthEnd.asOfDate, meta.returns.quarterEnd.asOfDate]).toEqual(["Nov 30 2024", "Sep 28 2024"]);
    expect(meta.returns.derivedFrom).toBe(RETURNS_BASIS);
  });

  test("since-inception annualized needs 12 contiguous months, a gap publishes neither number", () => {
    const series = (count: number, skip = -1) => ({
      headers: ["Date", "Return"],
      rows: Array.from({ length: count }, (_, i) => i).filter((i) => i !== skip)
        .map((i) => ({ Date: `${MONTHS[i % 12]} 28, ${2023 + Math.floor(i / 12)}`, Return: "1" })),
    });
    expect(deriveReturnMetrics(series(7)).siAnn).toBeNull();
    expect(deriveReturnMetrics(series(7)).siCum).toBeCloseTo(pct(7), 6);
    expect(deriveReturnMetrics(series(3)).siAnn).toBeNull();
    expect(deriveReturnMetrics(series(12)).siAnn).toBeCloseTo(pct(12), 6);
    expect(deriveReturnMetrics(series(30)).siAnn).toBeCloseTo(pct(12), 6);
    const gap = deriveReturnMetrics(series(30, 10));
    expect([gap.siAnn, gap.siCum]).toEqual([null, null]);
  });

  test("buildMetrics: fixed key set, tr*/cagr* mapping, null (never 0) for young funds and missing data", () => {
    const keys = ["ytd", "tr1y", "tr3y", "tr5y", "tr10y", "cagr3y", "cagr5y", "cagr10y", "siAnn", "dividendYield", "dividendYieldText", "dividendYieldBasis", "secYield", "secYieldText", "returnsBasis", "performanceAsOf"];
    const full = buildMetrics(returns, 1.06, 0.94);
    expect(Object.keys(full)).toEqual(keys);
    expect(full.tr3y).toBeCloseTo(pct(36), 6);
    expect(full.cagr3y).toBeCloseTo(pct(12), 6);
    expect(full.dividendYieldText).toBe("1.06%");
    expect(full.dividendYieldBasis).toBe("official-trailing-12m");
    expect(buildMetrics(returns, 0, null).dividendYieldBasis).toBe("official-trailing-12m");
    expect(buildMetrics(returns, null, null).dividendYieldBasis).toBeNull();
    expect(full.returnsBasis).toBe(RETURNS_BASIS);
    expect(full.returnsBasis).toBeTruthy();
    expect(full.performanceAsOf).toBe("2024-12-28");
    const young = buildMetrics(deriveReturnMetrics(oneYear), null, null);
    expect(Object.keys(young)).toEqual(keys);
    expect([young.tr3y, young.tr5y, young.tr10y, young.cagr3y, young.cagr10y, young.dividendYield, young.secYield]).toEqual([null, null, null, null, null, null, null]);
    expect(young.secYieldText).toBe("—");
    const none = buildMetrics(deriveReturnMetrics(undefined), null, null);
    expect(Object.keys(none)).toEqual(keys);
    expect([none.ytd, none.performanceAsOf]).toEqual([null, null]);
  });

  test("index row and meta use the standard layout", () => {
    const { row, meta } = buildStandardFund(facts);
    expect(Object.keys(row).slice(0, 9)).toEqual(["ticker", "name", "category", "fundPage", "dataFile", "cusip", "isin", "ter", "terValue"]);
    expect(row).toMatchObject({
      ticker: "IVV", category: "Equity", dataFile: "./funds/IVV/meta.json", cusip: "464287200", isin: "US4642872000",
      ter: "0.03%", terValue: 0.03, nav: "$767.13", aum: "$700.00 B", aumValue: 700_000_000_000,
      asOfDate: "Oct 01 2026", inceptionDate: "May 15 2000", holdings: 508, history: 6637,
    });
    expect(row.distributions).toEqual({ frequency: "Quarterly", exDate: "06/15/2026", dividend: "2.00" });
    expect(row.metrics.tr1y).toBe(returns.totalReturn["1Y"]);
    expect(row.metrics.secYield).toBe(0.94);
    expect(Object.keys(meta)).toEqual([
      "ticker", "name", "category", "categoryPath", "providerIds", "source", "identifiers", "inception",
      "expenseRatio", "nav", "marketPrice", "premiumDiscount", "aum", "yields", "returns", "officialReturns",
      "distributions", "holdings", "history", "worksheets",
    ]);
    expect(meta.identifiers).toEqual({ cusip: "464287200", isin: "US4642872000", indexTicker: null });
    expect(meta.inception.fundInceptionDate).toBe("2000-05-15");
    expect(meta.distributions.paymentsPerYear).toBe(4);
    expect(meta.yields.secYieldKind).toContain("Aug 31, 2026");
  });

  // review B-17 and B-27: a zero of a paying fund and a payment counted twice after a split
  const pay = (...rows: Array<[string, string]>) => ({ headers: ["Ex-Date", "Total Distribution"], rows: rows.map(([date, amount]) => ({ "Ex-Date": date, "Total Distribution": amount })) });
  const navs = (...rows: Array<[string, string, string, string]>) => ({ headers: ["As Of", "NAV per Share", "Ex-Dividends", "Non-FV NAV"], rows: rows.map(([date, nav, paid, raw]) => ({ "As Of": date, "NAV per Share": nav, "Ex-Dividends": paid, "Non-FV NAV": raw })) });

  test("a 0.00% product yield of a fund that paid in the last 12 months is computed, a true zero stays 0", () => {
    const zero = { ...facts, fund: { ...fund, trailingYield: "0.00" }, navValue: 48, navAsOf: "Dec 24, 2026" };
    const secu = buildStandardFund({ ...zero, distributionSheet: pay(["Dec 18, 2026", "0.24"], ["Jan 20, 2026", "0.24"], ["Dec 24, 2025", "9"]) });
    expect(secu.row.metrics).toMatchObject({ dividendYield: 1, dividendYieldText: "1.00%", dividendYieldBasis: "computed-trailing-12m" });
    expect(secu.meta.yields.dividendYieldKind).toBe("computed by the updater: distributions of the last 12 months / NAV, as of Dec 24 2026");
    expect(withYieldBasis(secu.row).metrics).toEqual(secu.row.metrics);
    // DIVIDEND_YIELD compares the published computed yield, not the table's 0.00%
    expect(catalogFilterReasons(zero.fund, readConfig({ DIVIDEND_YIELD: "0.5:2" }), secu.row)).toEqual([]);
    expect(catalogFilterReasons(zero.fund, readConfig({ DIVIDEND_YIELD: "0.5:2" }))).toEqual(["dividend yield range"]);
    // the published row as the catalog fallback is computed again, never relabeled as official
    expect(buildStandardFund({ ...zero, fund: catalogFundFromRow(secu.row) as typeof fund, distributionSheet: pay(["Dec 18, 2026", "0.96"]) }).row.metrics).toMatchObject({ dividendYield: 2, dividendYieldBasis: "computed-trailing-12m" });
    for (const sheet of [pay(["Dec 15, 2026", "0"]), pay(["Dec 15, 2024", "1"]), undefined]) {
      expect(buildStandardFund({ ...zero, distributionSheet: sheet as never }).row.metrics).toMatchObject({ dividendYield: 0, dividendYieldBasis: "official-trailing-12m" });
    }
    expect(computedTrailingYield(pay(["Dec 18, 2026", "1"]), null, "Dec 24, 2026")).toBeNull();
  });

  test("of a payment listed before and after a split the one on the new share scale stays, and the yield is computed", () => {
    const history = navs(["Dec 16, 2025", "37.654182", "1.805775", "112.899971"], ["Jun 22, 2011", "20.39", "0.267263", "--"], ["Dec 21, 2010", "20.09", "0.139888", "--"]);
    const efg = pay(["Dec 15, 2026", "0.190524"], ["Jun 15, 2026", "0.327081"], ["Dec 16, 2025", "0.601925"], ["Dec 16, 2025", "1.805775"], ["Jun 22, 2011", "0.801788"], ["Jun 22, 2011", "0.267263"], ["Dec 21, 2010", "0.419664"], ["Dec 21, 2010", "0.139888"]);
    const clean = withoutSplitDuplicates(efg, history);
    expect(clean.pairs).toEqual(["2025-12-16", "2011-06-22", "2010-12-21"]);
    expect(clean.sheet.rows.map((row) => row["Total Distribution"])).toEqual(["0.190524", "0.327081", "0.601925", "0.267263", "0.139888"]);
    const { row, meta } = buildStandardFund({ ...facts, fund: { ...fund, trailingYield: "7.06", yieldAsOf: "Nov 30, 2026" }, navValue: 38.279862, navAsOf: "Dec 24, 2026", distributionSheet: efg as never, historySheet: history });
    expect(row.metrics).toMatchObject({ dividendYield: 1.35, dividendYieldBasis: "computed-trailing-12m" });
    expect(meta.distributions.rows).toHaveLength(5);
    // the pair left the 12 months of the product table: its figure stands again
    expect(trailingYieldOf(1.4, "Dec 31, 2026", clean.pairs, 1.35)).toEqual({ value: 1.4, computed: false });
    // a reverse split keeps the larger one; two payments of one date without a split both stay
    expect(withoutSplitDuplicates(pay(["Dec 16, 2025", "0.1"], ["Dec 16, 2025", "0.4"]), navs(["Dec 16, 2025", "80", "0.4", "20"])).sheet.rows[0]["Total Distribution"]).toBe("0.4");
    expect(withoutSplitDuplicates(pay(["Dec 16, 2025", "0.1"], ["Dec 16, 2025", "0.2"]), navs(["Dec 16, 2025", "80", "0.3", "80.1"]))).toMatchObject({ pairs: [] });
  });

  test("a fund without a download is a catalog row with null metrics and dataFile null, and survives a round trip", () => {
    const full = buildStandardFund(facts).row;
    const row = buildCatalogRow(fund);
    expect(row).toMatchObject({ dataFile: null, holdings: 0, history: 0, category: "ETF", aumValue: 700_000_000_000 });
    expect(row.metrics.tr1y).toBeNull();
    expect(row.metrics.dividendYield).toBe(1.25);
    expect(Object.keys(row.metrics)).toEqual(Object.keys(full.metrics));
    expect(row.metrics.dividendYieldBasis).toBe("official-trailing-12m");
    const noYield = buildCatalogRow({ ...fund, trailingYield: "—" });
    expect([noYield.metrics.dividendYield, noYield.metrics.dividendYieldBasis]).toEqual([null, null]);
    const old = { ...full, metrics: Object.fromEntries(Object.entries(full.metrics).filter(([key]) => key !== "dividendYieldBasis")) };
    const kept = withYieldBasis(old);
    expect(Object.keys(kept.metrics)).toEqual(Object.keys(full.metrics));
    expect(kept.metrics.dividendYieldBasis).toBe("official-trailing-12m");
    expect(withYieldBasis<IndexRow>({ ...old, metrics: { ...old.metrics, dividendYield: null } }).metrics.dividendYieldBasis).toBeNull();
    expect(Object.keys(buildStandardFund(facts).meta.yields)).toContain("dividendYieldBasis");
    expect(feedCounts([row, full])).toEqual({ funds: 2, holdings: 508, history: 6637 });
    const back = catalogFundFromRow(full);
    expect(back).toMatchObject({ ticker: "IVV", portfolioId: "239726", netExpenseRatio: "0.03", grossExpenseRatio: "0.03", netAssets: "700000000000" });
    expect(catalogFilterReasons(back, readConfig({ AUM: "large:", TER: ":0.05", DIVIDEND_YIELD: "1:2" }))).toEqual([]);
    const legacy = { ...fund, dataFile: "./funds/IVV/meta.json" };
    expect(catalogFundFromRow(legacy)).toBe(legacy);
  });
});

// --- pipeline: main() against a temporary feed directory and a fake ishares.com ---

type World = {
  all: string[]; // every fund the fake provider knows (portfolio id = 100 + position)
  catalog: string[]; // funds listed on the catalog page
  metal: Set<string>; // physical metal trusts: the workbook has no securities list
  failDownload: Set<string>; // answers HTTP 404 for the workbook
  failHeader: boolean; // answers HTTP 404 for the fund header JSON
  weightHeader: string; // the weight column of the holdings sheet (a renamed one breaks every fund page)
  distributions: boolean; // the workbook carries a Distributions sheet
  dropSheets: Set<string>; // worksheets left out of the workbook (renamed or broken by the provider)
  secYield: string;
  delayMs: number;
  inception?: string; // catalog inception date, May 15, 2000 by default
  weight?: string; // the weight cell of every holdings row, 100 by default
};

const cell = (value: string) => `<ss:Cell><ss:Data ss:Type="String">${value}</ss:Data></ss:Cell>`;
const sheetXml = (name: string, rows: string[][]) =>
  `<ss:Worksheet ss:Name="${name}"><ss:Table>${rows.map((row) => `<ss:Row>${row.map(cell).join("")}</ss:Row>`).join("")}</ss:Table></ss:Worksheet>`;

function workbook(ticker: string, metal: boolean, weightHeader = "Weight (%)", distributions = false, dropSheets: Set<string> = new Set(), weight = "100"): string {
  const performance = [["Date", "Return"], ...monthly(2023, 2024).rows.map((r) => [r.Date, r.Return])];
  const head = ["Ticker", "Name", "Asset Class", "Market Value", weightHeader, "As Of Date"];
  const holdings = metal ? [head] : [head, [ticker, `${ticker} Corp`, "Equity", "100", weight, "Sep 25, 2026"]];
  const sheets: Array<[string, string[][]]> = [
    ["Holdings", holdings],
    ["Historical", [["As Of", "NAV per Share"], ["Sep 25, 2026", "50.25"], ["Sep 24, 2026", "50.00"]]],
    ["Performance", performance],
  ];
  if (distributions) sheets.push(["Distributions", [["Record Date", "Ex-Date", "Payable Date", "Total Distribution"], ["Sep 15, 2026", "Sep 15, 2026", "Sep 18, 2026", "0.25"]]]);
  return `<ss:Workbook>${sheets.filter(([name]) => !dropSheets.has(name)).map(([name, rows]) => sheetXml(name, rows)).join("")}</ss:Workbook>`;
}

// the swing block's daily chart (period1=0): 300 closes rising 0.1 a day from 2025-01-02
const SWING_CHART_URL = /query1\.finance\.yahoo\.com\/v8\/finance\/chart\/[^?]+\?period1=0&period2=\d+&interval=1d&includePrePost=false/;
const swingChart = () => ({ chart: { result: [{ meta: { dataGranularity: "1d", firstTradeDate: Date.UTC(2025, 0, 2) / 1000 }, events: { dividends: { [Date.UTC(2025, 9, 20) / 1000]: { amount: 0.25, date: Date.UTC(2025, 9, 20) / 1000 } } }, timestamp: Array.from({ length: 300 }, (_, i) => Date.UTC(2025, 0, 2) / 1000 + i * 86_400), indicators: { quote: [{ close: Array.from({ length: 300 }, (_, i) => Math.round((40 + i / 10) * 100) / 100) }], adjclose: [{ adjclose: Array.from({ length: 300 }, (_, i) => Math.round((40 + i / 10) * 100) / 100) }] } }] } });

function installIsharesMock(world: World) {
  const requests: string[] = [];
  let inFlight = 0;
  let peak = 0;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    requests.push(url);
    inFlight += 1;
    peak = Math.max(peak, inFlight);
    try {
      if (world.delayMs) await new Promise((resolve) => setTimeout(resolve, world.delayMs));
      if (SWING_CHART_URL.test(url)) return new Response(JSON.stringify(swingChart()));
      if (url.includes("etf-investments")) {
        const rows = world.catalog.map((ticker) => {
          const id = 100 + world.all.indexOf(ticker);
          return `<tr><td><a href="/us/products/${id}/${ticker.toLowerCase()}-fund">${ticker}</a></td><td>iShares ${ticker} ETF</td><td>1.25</td><td>Jun 30, 2026</td><td>10.00</td><td>Jun 30, 2026</td><td>${world.inception ?? "May 15, 2000"}</td><td>0.03</td><td>0.03</td><td>700,000,000</td></tr>`;
        });
        return new Response(`<table>${rows.join("")}</table>`);
      }
      const id = Number(/portfolioId=(\d+)/.exec(url)?.[1]);
      const ticker = world.all[id - 100];
      if (url.includes("component=fundHeader")) {
        if (world.failHeader) return new Response("nope", { status: 404 });
        return new Response(JSON.stringify({ componentsByNameMap: { fundHeader: { containersByNameMap: {
          yieldsAndRates: { dataPointsByNameMap: { thirtyDaySecYield: { formattedValue: world.secYield, formattedAsOfDate: "Sep 24, 2026" } } },
          fundName: { dataPointsByNameMap: { assetClass: { value: "Equity" }, productIsin: { value: "US4642898674" } } },
        } } } }));
      }
      if (url.includes("component=fundDownload")) {
        if (world.failDownload.has(ticker)) return new Response("nope", { status: 404 });
        return new Response(workbook(ticker, world.metal.has(ticker), world.weightHeader, world.distributions, world.dropSheets, world.weight));
      }
      return new Response("unexpected", { status: 500 });
    } finally {
      inFlight -= 1;
    }
  }) as typeof fetch;
  return { requests, peak: () => peak };
}

const newWorld = (all: string[], extra: Partial<World> = {}): World => ({
  all, catalog: all, metal: new Set(), failDownload: new Set(), failHeader: false, weightHeader: "Weight (%)", distributions: false, dropSheets: new Set(), secYield: "4.20%", delayMs: 0, ...extra,
});

// Fresh feed directory per call; main gets an explicit env, so exported workflow variables never leak in
async function withFeed(body: (feed: {
  dir: string;
  run: (world: World, env?: Record<string, string>) => ReturnType<typeof main>;
  files: () => Record<string, string>;
  index: () => { funds: Array<Record<string, any>>; generatedAt: string };
  meta: (ticker: string) => Record<string, any>;
  peak: () => number;
  requests: () => string[];
}) => Promise<void>) {
  const dir = mkdtempSync(join(tmpdir(), "ishares-test-"));
  setRootForTests(pathToFileURL(`${dir}/`));
  let mock: ReturnType<typeof installIsharesMock> | null = null;
  const walk = (root: string, out: Record<string, string> = {}) => {
    for (const name of readdirSync(root).sort()) {
      const full = join(root, name);
      if (statSync(full).isDirectory()) walk(full, out);
      else out[full.slice(dir.length)] = readFileSync(full, "utf8");
    }
    return out;
  };
  try {
    await body({
      dir,
      run: (world, env = {}) => {
        mock = installIsharesMock(world);
        return main([], { REQUEST_SLEEP: "0", MAX_RETRIES: "1", USE_SYSTEM_CA: "false", ...env });
      },
      files: () => walk(dir),
      index: () => JSON.parse(readFileSync(join(dir, "index.json"), "utf8")),
      meta: (ticker) => JSON.parse(readFileSync(join(dir, "funds", ticker, "meta.json"), "utf8")),
      peak: () => mock?.peak() ?? 0,
      requests: () => mock?.requests ?? [],
    });
  } finally {
    setSoftDeadlineForTests(25 * 60 * 1000);
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("pipeline", () => {
  test("a one-ticker run keeps every other fund's row and files", async () => {
    await withFeed(async ({ run, files, index, requests }) => {
      const world = newWorld(["AAA", "BBB", "CCC"]);
      await run(world);
      const before = files();
      expect(index().funds).toHaveLength(3);
      // every row carries the 52-week keys from its history pages (range-52w block)
      const RANGE_KEYS = ["week52Low", "week52High", "range52w", "range52wClose", "range52wAsOf", "range52wSince", "range52wBasis"];
      for (const fund of index().funds) expect(Object.keys(fund.metrics)).toEqual(expect.arrayContaining(RANGE_KEYS));
      // the swing keys from the Yahoo daily closes (period1=0) of the funds the run refreshed (swing block)
      const SWING_KEYS = ["pctFrom52wHigh", "athPrice", "athDate", "athBasis", "pctFromAth", "volatility1y", "sigmaFromMean60d", "high60d", "low60d"];
      for (const fund of index().funds) expect(Object.keys(fund.metrics).slice(-51, -42)).toEqual(SWING_KEYS);
      // the dividend keys from the same Yahoo request (dividends block, no extra request)
      const DIVIDEND_KEYS = ["dividendRate", "dividendGrowth", "dividendGrowth3y", "dividendGrowth5y", "dividendStreak", "dividendCut10y", "paymentsPerYear", "payFrequency"];
      for (const fund of index().funds) expect(Object.keys(fund.metrics).slice(-42, -34)).toEqual(DIVIDEND_KEYS);
      // the 32 keys of the benchmark block (SPY and QQQ), read from the same chart request, in front of returnsBasis and performanceAsOf
      const BENCHMARK_KEYS = ["perf1y", "perf3y", "perf5y", "perf10y", "perfSi", "maxDrawdown1y", "maxDrawdown3y", "maxDrawdown5y", "maxDrawdown10y",
        "vsSpy1y", "vsSpy3y", "vsSpy5y", "vsSpy10y", "beta1ySpy", "corr1ySpy", "upCapture3ySpy", "downCapture3ySpy", "relStrength3mSpy", "stressReturnSpy", "stressBasisSpy",
        "vsQqq1y", "vsQqq3y", "vsQqq5y", "vsQqq10y", "beta1yQqq", "corr1yQqq", "upCapture3yQqq", "downCapture3yQqq", "relStrength3mQqq", "stressReturnQqq", "stressBasisQqq", "benchmarkAsOf"];
      for (const fund of index().funds) expect(Object.keys(fund.metrics).slice(-34, -2)).toEqual(BENCHMARK_KEYS);
      // exactly two more chart requests than funds (SPY and QQQ), no request per fund beyond the one chart
      expect(requests().filter((url) => SWING_CHART_URL.test(url)).map((url) => /chart\/([^?]+)/.exec(url)?.[1]).sort()).toEqual(["AAA", "BBB", "CCC", "QQQ", "SPY"]);
      const bbb = index().funds[1].metrics;
      expect([bbb.athBasis, bbb.athPrice, bbb.high60d, bbb.volatility1y]).toEqual(["daily closes since 2025-01-02", 69.9, 69.9, expect.any(Number)]);
      // 300 mocked daily bars (under a year) and one event: payFrequency is null (rule 4), paymentsPerYear 1
      expect(DIVIDEND_KEYS.map((key) => (bbb as Record<string, unknown>)[key])).toEqual([0.25, null, null, null, null, null, 1, null]);
      // the benchmarks answer the same 300 bars as the fund: beta and correlation 1, relStrength3m 0, the horizons (a year and more) null
      expect([bbb.beta1ySpy, bbb.corr1yQqq, bbb.relStrength3mSpy, bbb.vsSpy1y, bbb.perf1y, bbb.benchmarkAsOf]).toEqual([1, 1, 0, null, null, "2025-10-28"]);
      // ranges.json (price-ranges block, tap mode) from the same chart, no extra request: the 300 mocked daily closes cover 1W to 6M, 1Y and longer are null
      const ranges = JSON.parse(before["/ranges.json"]);
      expect([ranges.windows, ranges.counts, Object.keys(ranges.ranges)]).toEqual([["1W", "1M", "1Q", "6M", "1Y", "2Y", "3Y", "5Y", "10Y"], { symbols: 3 }, ["AAA", "BBB", "CCC"]]);
      expect(ranges.ranges.BBB).toEqual({ asOf: "2025-10-28", close: 69.9, since: "2025-01-02", low: [69.2, 66.9, 60.7, 51.6, null, null, null, null, null], high: [69.9, 69.9, 69.9, 69.9, null, null, null, null, null] });
      // candles.json (candles block, tap mode) from the same chart: the 300 mocked daily closes rise 0.1 a calendar day from 40 on 2025-01-02 to 69.9 on 2025-10-28 (a Tuesday)
      const candles = JSON.parse(before["/candles.json"]);
      expect([candles.timeframes, candles.counts, Object.keys(candles.candles)]).toEqual([["D", "W", "M", "Q", "Y"], { symbols: 3 }, ["AAA", "BBB", "CCC"]]);
      expect(candles.candles.BBB).toEqual({ asOf: "2025-10-28", close: 69.9, since: "2025-01-02", D: [["2025-10-26", 69.7, 69.7, 69.7], ["2025-10-27", 69.8, 69.8, 69.8], ["2025-10-28", 69.9, 69.9, 69.9]], W: [["2025-10-13", 68.4, 69, 69], ["2025-10-20", 69.1, 69.7, 69.7], ["2025-10-27", 69.8, 69.9, 69.9]], M: [["2025-08-01", 61.1, 64.1, 64.1], ["2025-09-01", 64.2, 67.1, 67.1], ["2025-10-01", 67.2, 69.9, 69.9]], Q: [["2025-04-01", 48.9, 57.9, 57.9], ["2025-07-01", 58, 67.1, 67.1], ["2025-10-01", 67.2, 69.9, 69.9]], Y: [null, null, ["2025-01-01", 40, 69.9, 69.9]], ath: [[64.1, "2025-08-31"], [67.1, "2025-09-30"]] });
      await run(world, { TICKERS: "BBB" });
      expect(index().funds.map((f) => f.ticker)).toEqual(["AAA", "BBB", "CCC"]);
      expect(files()).toEqual(before);
    });
  });

  test("a second identical run writes nothing, stamps included, and leaves no temp files; pages are compact with array rows", async () => {
    await withFeed(async ({ run, files, index }) => {
      const world = newWorld(["AAA", "BBB", "GAU"], { metal: new Set(["GAU"]) });
      await run(world);
      const before = files();
      // The feed is near the 1 GB Pages limit: one line per file, rows as arrays in header order
      // (ranges.json and candles.json are the deliberate exceptions: one fund per line, the block file texts)
      for (const [name, text] of Object.entries(before)) if (name !== "/ranges.json" && name !== "/candles.json") expect(text.indexOf("\n")).toBe(text.length - 1);
      expect(JSON.parse(before["/funds/AAA/holdings/001.json"])).toMatchObject({
        headers: ["Ticker", "Name", "Asset Class", "Market Value", "Weight (%)", "As Of Date"],
        rows: [["AAA", "AAA Corp", "Equity", "100", "100", "Sep 25, 2026"]],
      });
      expect(JSON.parse(before["/funds/AAA/history/001.json"]).rows).toEqual([["Sep 25, 2026", "50.25"], ["Sep 24, 2026", "50.00"]]);
      const summary = await run(world);
      expect(summary).toMatchObject({ updated: 0, unchanged: 3, failed: 0 });
      expect(files()).toEqual(before);
      expect(Object.keys(before).filter((name) => name.includes(".tmp-"))).toEqual([]);
      expect(index().generatedAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
    });
  });

  test("a failed source keeps the fund exactly as published, also when every fund fails or the workbook loses its holdings", async () => {
    await withFeed(async ({ run, files }) => {
      const world = newWorld(["AAA", "BBB"]);
      await run(world);
      const before = files();
      world.failDownload = new Set(["AAA", "BBB"]);
      expect(await run(world)).toMatchObject({ failed: 2, updated: 0, unchanged: 0 });
      expect(files()).toEqual(before);
      world.failDownload = new Set();
      world.metal = new Set(["AAA"]); // holdings vanish for a fund that had them
      expect(await run(world)).toMatchObject({ failed: 1, updated: 0 });
      expect(files()).toEqual(before);
    });
  });

  test("holdings that fail the guard keep the fund exactly as published and report it failed", async () => {
    const summaryDir = mkdtempSync(join(tmpdir(), "ishares-summary-"));
    try {
      await withFeed(async ({ run, files }) => {
        const world = newWorld(["AAA", "BBB"]);
        await run(world);
        const before = files();
        world.weightHeader = "Weight %"; // the workbook renames its weight column: no fund page would carry a weight
        const summary = join(summaryDir, "summary.md");
        process.env.GITHUB_STEP_SUMMARY = summary;
        expect(await run(world, { TICKERS: "AAA" })).toMatchObject({ failed: 1, updated: 0, unchanged: 0 });
        expect(files()).toEqual(before);
        expect(readFileSync(summary, "utf8")).toContain("holdings guard: no weight column");
      });
    } finally {
      rmSync(summaryDir, { recursive: true, force: true });
    }
  });

  test("a fund never fetched successfully is a catalog row with dataFile null and the same metrics keys", async () => {
    await withFeed(async ({ run, index, dir }) => {
      const world = newWorld(["AAA", "BBB", "CCC"], { catalog: ["AAA", "BBB"], failDownload: new Set(["BBB"]) });
      expect(await run(world)).toMatchObject({ failed: 1, updated: 1 });
      const rows = index().funds;
      const [ok, bare] = [rows.find((f) => f.ticker === "AAA")!, rows.find((f) => f.ticker === "BBB")!];
      expect(ok.dataFile).toBe("./funds/AAA/meta.json");
      expect(bare.dataFile).toBeNull();
      expect(bare.metrics.tr1y).toBeNull();
      expect(Object.keys(bare.metrics)).toEqual(Object.keys(ok.metrics));
      expect(ok.metrics.dividendYieldBasis).toBe("official-trailing-12m");
      expect(existsSync(join(dir, "funds", "BBB", "meta.json"))).toBe(false);
      // a new fund whose holdings the guard rejects is failed too and gets the same catalog-only row
      world.catalog = ["AAA", "BBB", "CCC"];
      world.weightHeader = "Weight %";
      expect(await run(world, { TICKERS: "CCC" })).toMatchObject({ failed: 1, updated: 0, newFunds: ["NEW FUNDS (not published yet): CCC"] });
      const guarded = index().funds.find((f) => f.ticker === "CCC")!;
      expect(guarded).toMatchObject({ dataFile: null, holdings: 0 });
      expect(Object.keys(guarded.metrics)).toEqual(Object.keys(ok.metrics));
      expect(guarded.metrics.returnsBasis).toBeTruthy();
      expect(existsSync(join(dir, "funds", "CCC"))).toBe(false);
      // a catalog-only row is never the published state: the next good run publishes both funds in full
      world.weightHeader = "Weight (%)";
      world.failDownload = new Set();
      expect(await run(world, { TICKERS: "BBB,CCC" })).toMatchObject({ failed: 0, updated: 2, newFunds: ["NEW FUNDS: BBB, CCC"] });
      expect(index().funds.map((f) => f.dataFile)).toEqual(["./funds/AAA/meta.json", "./funds/BBB/meta.json", "./funds/CCC/meta.json"]);
    });
  });
});

describe("pipeline 2", () => {
  test("a closed fund is never fetched or reported failed: its files stay as published, its index row says closed, a rerun writes nothing", async () => {
    const entry = { ticker: "BBB", closed: "2026-10-01", source: "https://www.sec.gov/Archives/edgar/data/1/notice.htm" };
    expect(() => closedFund([{ ...entry, closed: "soon" }], "BBB")).toThrow("CLOSED_FUNDS");
    expect(closedFund([entry], "bbb")).toEqual(entry);
    await withFeed(async ({ run, files, index, requests }) => {
      const world = newWorld(["AAA", "BBB", "CCC"]);
      await run(world);
      const first = files();
      CLOSED_FUNDS.push(entry);
      try {
        world.weightHeader = "Weight %"; // the guard would reject these holdings
        const summary = await run(world, { TICKERS: "BBB" });
        expect(requests().filter((url) => url.includes("portfolioId=101"))).toEqual([]);
        expect(summary).toMatchObject({ attempted: 0, failed: 0 });
        expect(process.exitCode).not.toBe(1);
        const closed = files();
        for (const path of Object.keys(first)) if (path !== "/index.json") expect([path, closed[path]]).toEqual([path, first[path]]);
        const rows = index().funds;
        expect(rows.map((row) => row.ticker)).toEqual(["AAA", "BBB", "CCC"]);
        expect(rows.find((row) => row.ticker === "BBB")).toMatchObject({ status: "closed", closedDate: "2026-10-01", closedSource: entry.source, dataFile: "./funds/BBB/meta.json" });
        expect(rows.filter((row) => row.status === "closed")).toHaveLength(1);
        world.weightHeader = "Weight (%)";
        await run(world);
        expect(files()).toEqual(closed);
        // the live catalog drops the closed fund: TICKERS still accepts it, its row and files are never pruned
        world.catalog = ["AAA", "CCC"];
        await run(world, { TICKERS: "BBB" });
        await run(world);
        expect(files()).toEqual(closed);
      } finally {
        CLOSED_FUNDS.splice(CLOSED_FUNDS.indexOf(entry), 1);
      }
    });
  });

  test("a physical metal trust without a securities list still publishes NAV, returns and history", async () => {
    await withFeed(async ({ run, meta, index }) => {
      expect(await run(newWorld(["AAA", "GAU"], { metal: new Set(["GAU"]) }))).toMatchObject({ failed: 0, updated: 2 });
      const gold = meta("GAU");
      expect(gold.holdings).toMatchObject({ totalRows: 0, status: "empty" });
      expect(gold.history.totalRows).toBe(2);
      expect(gold.nav.value).toBe(50.25);
      expect(gold.officialReturns.performance["1Y"]).not.toBeNull();
      const row = index().funds.find((f) => f.ticker === "GAU")!;
      expect(row).toMatchObject({ navValue: 50.25, holdings: 0, history: 2, dataFile: "./funds/GAU/meta.json" });
      expect(row.metrics.performanceAsOf).toBe("2024-12-28");
    });
  });

  test("a truncated catalog never deletes funds, a single vanished fund is removed", async () => {
    await withFeed(async ({ run, index, dir }) => {
      const all = Array.from({ length: 10 }, (_, i) => `F${String(i).padStart(2, "0")}`);
      const world = newWorld(all);
      await run(world);
      world.catalog = all.slice(0, 3);
      await run(world);
      expect(index().funds).toHaveLength(10);
      expect(readdirSync(join(dir, "funds"))).toHaveLength(10);
      world.catalog = all.slice(0, 9);
      await run(world);
      expect(index().funds).toHaveLength(9);
      expect(existsSync(join(dir, "funds", "F09"))).toBe(false);
    });
  });

  test("a transient header failure keeps the published SEC yield, an honest blank replaces it with null", async () => {
    await withFeed(async ({ run, index }) => {
      const world = newWorld(["AAA"]);
      await run(world);
      expect(index().funds[0].metrics.secYield).toBe(4.2);
      world.failHeader = true;
      await run(world);
      expect(index().funds[0].metrics.secYield).toBe(4.2);
      world.failHeader = false;
      world.secYield = "-";
      await run(world);
      expect(index().funds[0].metrics.secYield).toBeNull();
    });
  });
});

describe("pipeline 3", () => {
  test("a missing Historical, Performance or Distributions worksheet keeps the published fund and reports it failed", async () => {
    await withFeed(async ({ run, files, meta }) => {
      const world = newWorld(["AAA", "BBB"], { distributions: true });
      await run(world);
      const before = files();
      expect([meta("AAA").history.totalRows, meta("AAA").distributions.rows.length, meta("AAA").officialReturns.asOfDate]).toEqual([2, 1, "2024-12-28"]);
      for (const sheet of ["Historical", "Performance", "Distributions"]) {
        world.dropSheets = new Set([sheet]);
        expect(await run(world, { TICKERS: "AAA" })).toMatchObject({ updated: 0, unchanged: 0, failed: 1 });
        expect(files()).toEqual(before);
      }
      // a fund that never published them passes
      expect(worksheetsProblem({ history: { totalRows: 0 }, officialReturns: { asOfDate: null }, distributions: { rows: [] } }, { historyRows: 0, returnsAsOf: "", distributionRows: 0 })).toBeNull();
      expect(worksheetsProblem(undefined, { historyRows: 0, returnsAsOf: "", distributionRows: 0 })).toBeNull();
    });
  });

  test("new funds are reported, an unknown TICKERS entry is an error", async () => {
    await withFeed(async ({ run }) => {
      const world = newWorld(["AAA", "BBB", "CCC"], { catalog: ["AAA", "BBB"] });
      await run(world);
      world.catalog = ["AAA", "BBB", "CCC"];
      expect((await run(world))?.newFunds).toEqual(["NEW FUNDS: CCC"]);
      await expect(run(world, { TICKERS: "ZZZ" })).rejects.toThrow("TICKERS: ZZZ not in the iShares catalog or published feed; nothing was fetched or written");
    });
  });

  test("the soft deadline stops new funds and still writes the index with the previous rows", async () => {
    await withFeed(async ({ run, files, index }) => {
      const world = newWorld(["AAA", "BBB"]);
      await run(world);
      const before = files();
      setSoftDeadlineForTests(0);
      expect((await run(world))?.attempted).toBe(0);
      expect(index().funds).toHaveLength(2);
      expect(files()).toEqual(before);
    });
  });

  test("the deadline line is printed once after the worker pool drains, right before the two done lines", async () => {
    await withFeed(async ({ run }) => {
      const lines: string[] = [];
      const realNow = Date.now;
      let late = false;
      // the clock jumps past the deadline as soon as the first fund line is printed, while other funds are in flight
      Date.now = () => (late ? realNow() + 86_400_000 : realNow());
      const capture = (...values: unknown[]) => {
        const line = values.map(String).join(" ");
        lines.push(line);
        if (/^\[\s*\d+\/\d+\s*\]/.test(line)) late = true;
      };
      console.log = capture;
      console.warn = capture;
      try {
        await run(newWorld(["A01", "A02", "A03", "A04", "A05", "A06"], { delayMs: 15 }), { CONCURRENCY: "3" });
      } finally {
        Date.now = realNow;
      }
      const deadline = lines.findIndex((line) => line.startsWith("[ deadline  ]"));
      expect(lines.filter((line) => line.startsWith("[ deadline  ]"))).toHaveLength(1);
      expect(lines.findLastIndex((line) => /^\[\s*\d+\/\d+\s*\]/.test(line))).toBeLessThan(deadline);
      expect(lines[deadline + 1]).toStartWith("[ done      ] ");
      expect(lines[deadline + 2]).toStartWith("[ done      ] counts:");
    });
  });

  test("batches continue after the saved ticker and wrap at the end", () => {
    const funds = ["AAXJ", "ACWI", "ACWV", "ACWX", "AGG"].map((ticker) => ({ ticker }));
    const pick = (size: number, last?: string) => selectUpdateBatch(funds, size, last).map((f) => f.ticker);
    expect(pick(2)).toEqual(["AAXJ", "ACWI"]);
    expect(pick(2, "ACWI")).toEqual(["ACWV", "ACWX"]);
    expect(pick(2, "AGG")).toEqual(["AAXJ", "ACWI"]);
    expect(pick(2, "MISSING")).toEqual(["AAXJ", "ACWI"]);
    expect(selectUpdateBatch(funds, 0, "AGG")).toEqual(funds);
  });
});

// --- network: concurrency, request pacing, timeout, retries, certificates ---

describe("pipeline 4", () => {
  test("a fund younger than one year publishes no 1y or since-inception return (shared calendar-anniversary rule)", async () => {
    await withFeed(async ({ run, index }) => {
      // the monthly series runs through 2024, the fund started in March 2024: no full year on its Dec 2024 as-of date
      expect(await run(newWorld(["AAA"], { inception: "Mar 15, 2024" }))).toMatchObject({ failed: 0, updated: 1 });
      const metrics = index().funds[0].metrics;
      expect([metrics.ytd, metrics.tr1y, metrics.cagr3y, metrics.siAnn]).toEqual([expect.any(Number), null, null, null]);
      const old = withoutYoungMetrics(returns, "May 15, 2000");
      expect([old.totalReturn["1Y"], old.performance["10Y"], old.siAnn]).toEqual([returns.totalReturn["1Y"], returns.performance["10Y"], returns.siAnn]);
    });
  });

  test("dates: month-name and U.S. dates are the same calendar day in every time zone", () => {
    for (const tz of ["Asia/Tokyo", "America/Los_Angeles", "UTC"]) {
      process.env.TZ = tz;
      expect(["Oct 24, 2026", "October 24 2026", "24 Oct 2026", "10/24/2026", "10/24/26", "2026-10-24"].map((raw) => isoDate(raw))).toEqual(Array(6).fill("2026-10-24"));
      expect(isoDate("not a date")).toBeNull();
      expect(deriveDistributionFrequency({ headers: ["Ex-Date"], rows: ["Mar 2, 2026", "Jun 1, 2026", "Sep 1, 2026", "Dec 1, 2026"].map((date) => ({ "Ex-Date": date })) })).toBe("04 - Quarterly");
    }
  });

  test("holdings tickers: a bare ticker only on a U.S. exchange, local codes and derivative or cash lines become - (PS-1)", () => {
    const sheet = { headers: ["Ticker", "Name", "Asset Class", "Exchange"], rows: [
      ["NVDA", "NVIDIA", "Equity", "NASDAQ"], ["2330", "TAIWAN SEMICONDUCTOR MANUFACTURING", "Equity", "Taiwan Stock Exchange"],
      ["2330", "SAUDI COMPANY", "Equity", "Saudi Stock Exchange"], ["ESZ6", "S&P500 EMINI DEC 26", "Futures", "Chicago Mercantile Exchange"],
      ["SRLN", "SPDR BLACKSTONE SENIOR LOAN", "Fixed Income", "NYSE Arca"], ["USD", "USD CASH", "Cash", "--"], ["--", "UNLISTED", "Equity", "NO MARKET (E.G. UNLISTED)"],
    ].map(([Ticker, Name, cls, Exchange]) => ({ Ticker, Name, "Asset Class": cls, Exchange })) };
    expect(withUsListingTickers(sheet).rows.map((row) => row.Ticker)).toEqual(["NVDA", "-", "-", "-", "SRLN", "-", "--"]);
    const bonds = { headers: ["Name", "Exchange"], rows: [{ Name: "T 4 08/15/2034", Exchange: "--" }] };
    expect(withUsListingTickers(bonds)).toBe(bonds);
  });
});

describe("pipeline 5", () => {
  test("a relaxed guard still keeps numeric published weights from an all-dash sheet (Q24)", async () => {
    await withFeed(async ({ run, files }) => {
      const world = newWorld(["AAA", "BBB"]);
      await run(world);
      const before = files();
      HOLDINGS_GUARD_RELAX["*"] = ["numeric", "sum"];
      try {
        world.weight = "-";
        expect(await run(world, { TICKERS: "AAA" })).toMatchObject({ failed: 1, updated: 0 });
      } finally {
        delete HOLDINGS_GUARD_RELAX["*"];
      }
      expect(files()).toEqual(before);
      expect(holdingsWeightCount(["Name", "Weight"], [["A", "-"], ["B", "2"]])).toBe(1);
    });
  });

  test("TICKERS outside the live catalog stops the run before any fund request; a stale catalog-only row is dropped (Q27)", async () => {
    await withFeed(async ({ run, files, index, dir, requests }) => {
      const world = newWorld(["AAA", "BBB"]);
      await run(world);
      const published = index();
      published.funds.push({ ...published.funds[0], ticker: "NOPE", name: "NOPE", dataFile: null });
      writeFileSync(join(dir, "index.json"), JSON.stringify(published));
      const before = files();
      await expect(run(world, { TICKERS: "NOPE" })).rejects.toThrow("TICKERS: NOPE not in the iShares catalog or published feed; nothing was fetched or written");
      expect(requests().filter((url) => !url.includes("etf-investments"))).toEqual([]);
      expect(files()).toEqual(before);
      await run(world);
      expect(index().funds.map((row) => row.ticker)).toEqual(["AAA", "BBB"]);
    });
  });
});

describe("network", () => {
  test("CONCURRENCY really runs funds in parallel: peak in-flight 1 at c=1, N at c=N", async () => {
    const all = ["A01", "A02", "A03", "A04", "A05", "A06"];
    for (const c of [1, 3]) {
      await withFeed(async ({ run, peak }) => {
        await run(newWorld(all, { delayMs: 15 }), { CONCURRENCY: String(c) });
        expect(peak()).toBe(c);
      });
    }
  });

  test("the request gate spreads callers that arrive in one tick over its lanes", async () => {
    const realNow = Date.now;
    Date.now = () => 1_000_000; // frozen clock: only the slot bookkeeping decides who waits
    try {
      const gate = createRequestGate(0.05, 2);
      const done: number[] = [];
      const calls = [0, 1, 2, 3].map((n) => gate().then(() => { done.push(n); }));
      for (let i = 0; i < 5; i++) await Promise.resolve();
      expect(done.sort()).toEqual([0, 1]); // one call per lane starts at once, the rest wait an interval
      Date.now = realNow;
      await Promise.all(calls);
      expect(done.sort()).toEqual([0, 1, 2, 3]);
    } finally {
      Date.now = realNow;
    }
  });

  test("the timeout covers the body and retries are bounded: a stalled body fails after MAX_RETRIES+1 attempts", async () => {
    const realTimeout = AbortSignal.timeout;
    AbortSignal.timeout = () => realTimeout.call(AbortSignal, 30);
    let calls = 0;
    let aborted = 0;
    globalThis.fetch = (async (_url: RequestInfo | URL, init?: RequestInit) => {
      calls++;
      const body = new ReadableStream({
        start(controller) {
          init?.signal?.addEventListener("abort", () => { aborted++; controller.error(init.signal!.reason); });
          setTimeout(() => { try { controller.error(new Error("never aborted")); } catch {} }, 500); // keeps a missing signal from hanging
        },
      });
      return new Response(body); // headers arrive at once, the body never does
    }) as typeof fetch;
    const dir = mkdtempSync(join(tmpdir(), "ishares-test-"));
    setRootForTests(pathToFileURL(`${dir}/`));
    try {
      await expect(main([], { REQUEST_SLEEP: "0", MAX_RETRIES: "1", USE_SYSTEM_CA: "false" })).rejects.toThrow("catalog unavailable");
      expect([calls, aborted]).toEqual([2, 2]);
    } finally {
      AbortSignal.timeout = realTimeout;
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("system CA: certificate errors are detected, auto restarts once on a cert error only, true restarts at once", async () => {
    expect(isCertError({ code: "UNABLE_TO_GET_ISSUER_CERT_LOCALLY" })).toBe(true);
    expect(isCertError(new Error("unable to get local issuer certificate"))).toBe(true);
    expect(isCertError(Object.assign(new Error("fetch failed"), { cause: { code: "SELF_SIGNED_CERT_IN_CHAIN" } }))).toBe(true);
    expect(isCertError({ code: "ECONNRESET" })).toBe(false);
    expect(isCertError(new Error("HTTP 403"))).toBe(false);

    const noReexec = (() => { throw new Error("reexec"); }) as () => never;
    installSystemCa("false", noReexec, false);
    installSystemCa("auto", noReexec, true);
    expect(globalThis.fetch).toBe(realFetch);

    let calls = 0;
    const reexec = (() => { calls++; return undefined as never; }) as () => never;
    installSystemCa("true", reexec, false);
    expect(calls).toBe(1);
    let failure: unknown = Object.assign(new Error("fetch failed"), { code: "UNABLE_TO_GET_ISSUER_CERT_LOCALLY" });
    globalThis.fetch = asFetch(async () => { if (failure) throw failure; return new Response("ok"); });
    installSystemCa("auto", reexec, false);
    await globalThis.fetch("https://example.test");
    expect(calls).toBe(2);
    failure = new Error("ECONNRESET");
    await expect(globalThis.fetch("https://example.test")).rejects.toThrow("ECONNRESET");
    expect(calls).toBe(2);
    failure = null;
    expect(await (await globalThis.fetch("https://example.test")).text()).toBe("ok");
  });
});
