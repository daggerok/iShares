#!/usr/bin/env bun
/// <reference types="node" />
/// <reference types="bun" />
/// <reference lib="esnext" />
import { readFile as outputReadFile, readdir as outputReadDir } from 'node:fs/promises';
import { createHash as outputCreateHash } from 'node:crypto';
import { join as outputJoin } from 'node:path';
import { fileURLToPath as outputFileURLToPath, pathToFileURL } from 'node:url';

// Console presentation; no changes to provider requests or persisted data.
/** Presentation only: no requests, writes, filtering, or changes to updater state. */

const outputClean = (value: unknown): string => String(value ?? 'null').replace(/[\r\n\t]+/g, ' ');
/** Presentation only: per-fund retry and fallback notices are printed when VERBOSE is enabled. */
const outputVerbose = (): boolean => /^(1|true|yes|on)$/i.test((globalThis as any).process?.env?.VERBOSE ?? '');
function outputNote(message: string): void { if (outputVerbose()) console.warn(message); }
/** Presentation only: run as the main script (not for --help), every console line starts with the repo column, the name padded
 *  to OUTPUT_REPO_WIDTH and one space, no brackets (owner 2026-12-15, one space between columns 2026-12-16), so a repo run alone prints the same columns as the
 *  workspace runs, where only the aggregator columns come in front (owner 2026-12-14).
 *  OUTPUT_REPO_WIDTH is the longest repo name of the hub updaters (Northern-Trust), etf-std blocks.test.ts keeps it so. */
const OUTPUT_REPO_WIDTH = 14;
/** Every line has the same columns after the repo column (owner 2026-12-14), printed without brackets (owner 2026-12-15): the
 *  progress `n/N` (n right-aligned to 4, N left-aligned to 4, so the slash keeps its column; blank when the line has none) and one
 *  space, TICKER (7), status (10), then the text. The updater itself keeps its 13-wide tags (`[   25/51   ]`, `[ done      ]`,
 *  check-log-tags.ts); only here the brackets go: a word tag is a status and moves into the status column, a line without a tag
 *  gets blank columns. The hub and workspace scripts do the same for the lines a repo did not put in columns (repo_column). */
function outputColumns(line: string): string {
  const tag = /^\[[^\]]*\]/.exec(line);
  if (tag && tag[0].length === 13) {
    const inner = tag[0].slice(1, -1).trim(), rest = line.slice(13).replace(/^ /, '');
    const count = /^(\d+)\/(\d+)$/.exec(inner);
    if (count) return `${count[1].padStart(4)}/${count[2].padEnd(4)} ${rest}`;
    return `${' '.repeat(10)}${inner ? `${' '.repeat(7)}${inner.padEnd(10)}` : ''}${rest}`;
  }
  return `${' '.repeat(27)}${line}`;
}
function outputPrefixConsole(repo: string): void {
  const column = `${repo.padEnd(OUTPUT_REPO_WIDTH)} `;
  const format: (...args: any[]) => string = require('node:util').format;
  (['log', 'info', 'warn', 'error'] as const).forEach((level) => {
    const write = console[level].bind(console);
    console[level] = (...args: any[]) => write(format(...args).split('\n').map((line) => (line ? column + outputColumns(line) : column.trimEnd())).join('\n'));
  });
}
if (typeof require !== 'undefined' && require.main === module && !process.argv.slice(2).some((arg) => ['-h', '--help', 'help'].includes(arg))) outputPrefixConsole(String(__dirname).split(/[\\/]/).slice(-2, -1)[0] ?? '');
// <cli-flags> shared block of .claude/tools/etfs/etf-std/cli-flags.block.ts, applied by apply-block.ts: never edit it in one repo
/** Flags of every updater (owner 2026-12-15): each flag is a short way to its env var and beats it */
export const CLI_FLAGS_HELP = [
  'Flags (each one sets its env var, a flag beats the env var):',
  '  -h, --help            this help',
  '  -l N, --limit N       for tests: at most N funds or stocks per run (MAX_FETCHES=N)',
  '  -p N, --parallel N    N funds or stocks at the same time (CONCURRENCY=N)',
].join('\n');
/** Pure: -l N, --limit N, --limit=N, -lN -> MAX_FETCHES; -p N, --parallel N, --parallel=N, -pN -> CONCURRENCY; -h, --help,
 *  help -> help. Every other argument is left to the updater. A missing or non-positive value is an error */
export function cliFlags(argv: readonly string[]): { env: Record<string, string>; help: boolean; error: string | null } {
  const env: Record<string, string> = {};
  const names: Record<string, [string, string]> = { l: ['-l', 'MAX_FETCHES'], limit: ['-l', 'MAX_FETCHES'], p: ['-p', 'CONCURRENCY'], parallel: ['-p', 'CONCURRENCY'] };
  let help = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help' || arg === 'help') { help = true; continue; }
    const m = /^(?:-(l|p)(.*)|--(limit|parallel)(?:=(.*))?)$/.exec(arg);
    if (!m) continue;
    const name = names[m[1] ?? m[3] ?? ''];
    const inline = m[1] ? m[2] : m[4];
    const value = inline !== undefined && inline !== '' ? inline : m[3] !== undefined && m[4] !== undefined ? '' : argv[++i] ?? '';
    if (!/^[1-9][0-9]*$/.test(value)) return { env, help, error: `${name[0]} needs a positive number, got '${value}'` };
    env[name[1]] = value;
  }
  return { env, help, error: null };
}
if (typeof require !== 'undefined' && require.main === module) {
  const cliFlagsRun = cliFlags(process.argv.slice(2));
  if (cliFlagsRun.error) { console.error(`update-data: ${cliFlagsRun.error}`); process.exit(2); }
  Object.assign(process.env, cliFlagsRun.env);
  if (cliFlagsRun.help) console.log(CLI_FLAGS_HELP);
}
// </cli-flags>
/** Names are the canonical environment knobs, not internal parser properties. */
function outputConfigEntries(config: Record<string, any>): [string, string][] {
  const values = new Map<string, string>();
  const aliases: Record<string, string> = {
    requestSleepSeconds: 'REQUEST_SLEEP', categories: 'CATEGORY',
    aumRange: 'AUM', terRange: 'TER', dividendYieldRange: 'DIVIDEND_YIELD', secYieldRange: 'SEC_YIELD',
    performanceRanges: 'PERFORMANCE', totalReturnRanges: 'TOTAL_RETURN',
    skipVanEck: 'SKIP_VANECK', skipProShares: 'SKIP_PROSHARES',
    skipWisdomTree: 'SKIP_WISDOMTREE', skipGoldmanSachs: 'SKIP_GOLDMANSACHS',
    skipGlobalX: 'SKIP_GLOBALX', skipNorthernTrust: 'SKIP_NORTHERNTRUST',
  };
  const range = (v: any): string => typeof v === 'string' ? v : v?.source ?? `${Number.isFinite(v?.min) ? v.min : ''}:${Number.isFinite(v?.max) ? v.max : ''}`;
  for (const [key, value] of Object.entries(config)) {
    if (['proxyGapMs', 'fetchTimeoutMs', 'retryDelayMs'].includes(key)) continue;
    const name = aliases[key] ?? (/^[A-Z0-9_]+$/.test(key) ? key : key.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toUpperCase());
    if (name === 'PERFORMANCE' || name === 'TOTAL_RETURN') {
      for (const period of ['YTD', '1Y', '3Y', '5Y', '10Y']) values.set(`${name}_${period}`, range(value?.[period]));
    } else if (['AUM', 'TER', 'DIVIDEND_YIELD', 'SEC_YIELD'].includes(name)) {
      values.set(name, range(value));
    } else {
      values.set(name, value instanceof Set ? Array.from(value).join(',') || 'all' : Array.isArray(value) ? value.join(',') || 'all' : outputClean(value));
    }
  }
  const first = ['MAX_FETCHES', 'REQUEST_SLEEP', 'CONCURRENCY'];
  return Array.from(values).sort(([a], [b]) => {
    const ai = first.indexOf(a), bi = first.indexOf(b);
    return (ai < 0 ? first.length : ai) - (bi < 0 ? first.length : bi) || a.localeCompare(b);
  });
}
function outputConfigValue(key: string, value: string): string {
  if (/TOKEN|PASSWORD|SECRET|COOKIE|SEC_UA/i.test(key)) return '<redacted>';
  if (key === 'TICKERS' && ['', 'null', 'undefined'].includes(value)) return 'all';
  return outputClean(value);
}
function outputPrintConfig(brand: string, config: Record<string, any>): void {
  const entries: [string, string][] = [...outputConfigEntries(config), ['VERBOSE', String(outputVerbose())]];
  console.log(`[ config    ] ${brand} updater:\n${entries.map(([key, value]) => `               ${key}=${outputConfigValue(key, value)}`).join('\n')}`);
}
function outputHasOutputFilters(config: Record<string, any>): boolean {
  return outputConfigEntries(config).some(([name, value]) =>
    /^(CATEGORY|AUM|TER|DIVIDEND_YIELD|SEC_YIELD|PERFORMANCE_|TOTAL_RETURN_)/.test(name) &&
    !['', ':', 'null', 'all'].includes(value));
}
function outputPrintFilter(selected: number, total: number, deferred = false): void {
  console.log(`[ filter    ] ${selected} of ${total} funds ${deferred ? 'selected for evaluation (data-dependent filters applied per fund)' : 'pass filters'}`);
}
function outputStable(value: any): any {
  if (Array.isArray(value)) return value.map(outputStable);
  if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().filter(key => !['generatedAt', 'catalogReadAt'].includes(key)).map(key => [key, outputStable(value[key])]));
  return value;
}
function outputContentKey(value: unknown): string { return JSON.stringify(outputStable(value)) ?? 'null'; }
/** One fund as published: the digest, the parsed meta.json and the content of every other json file by its path */
type OutputFund = { digest: string; meta?: any; files?: Record<string, string> };
async function outputInspectFund(root: URL | string, ticker: string): Promise<OutputFund> {
  const dir = outputJoin(root instanceof URL ? outputFileURLToPath(root) : root, 'funds', ticker);
  const hash = outputCreateHash('sha256');
  const files: Record<string, string> = {};
  async function visit(path: string): Promise<void> {
    const entries = await outputReadDir(path, { withFileTypes: true }).catch(() => []);
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (entry.isDirectory()) await visit(outputJoin(path, entry.name));
      else if (entry.name.endsWith('.json')) {
        const text = await outputReadFile(outputJoin(path, entry.name), 'utf8').catch(() => '');
        const name = outputJoin(path.slice(dir.length), entry.name);
        let content = text;
        try { content = outputContentKey(JSON.parse(text)); } catch { /* not json: compared as text */ }
        hash.update(name);
        hash.update(content);
        if (name !== 'meta.json') files[name] = content;
      }
    }
  }
  await visit(dir);
  const meta = await outputReadFile(outputJoin(dir, 'meta.json'), 'utf8').then(JSON.parse).catch(() => ({}));
  return { digest: hash.digest('hex'), meta, files };
}
/** The groups of `changed=` in print order, and the group of every meta.json key, worksheet and data folder (not listed: other) */
const OUTPUT_GROUPS = ['price', 'nav', 'dividends', 'holdings', 'history', 'returns', 'other'];
const OUTPUT_GROUP_KEYS: Record<string, string> = Object.fromEntries(Object.entries({
  price: 'marketPrice closePrice closePriceValue closePriceAsOfDate pricing bidAskSpread bidAskSpreadValue midpoint',
  nav: 'nav navValue aum aumValue netAssets totalNetAssets netAssetsAsOf premiumDiscount premiumDiscountValue premiumDiscountAsOfDate premiumDiscountDerivedValue premiumDiscountHistory premium-discount sharesOutstanding shares',
  dividends: 'distributions Distributions distributionEvents distributionCount distributionFrequency yields dividendYield secYield secYieldText secYieldValue secYieldAsOf',
  holdings: 'holdings Holdings holdingsCount topHoldings',
  history: 'history Historical historyCount',
  returns: 'returns officialReturns officialMarketPriceReturns performance Performance metrics',
}).flatMap(([group, keys]) => keys.split(' ').map((key) => [key, group])));
/** The yield figures the dividend pass writes into meta.json after the fund line is printed (dividends block,
 *  dividendSetIndicated): until then the file holds the fund loop's own interim figure, so they are not compared. The plain
 *  dividendYield family only when the published one is the updater's indicated yield, an official yield counts */
const OUTPUT_DIVIDEND_FIGURE = /^indicated(Dividend)?Yield(Text)?$/;
const OUTPUT_DIVIDEND_FIGURE_ALL = /^(indicatedYield|indicatedDividendYield|dividendYield|effectiveYield)(Text|Basis|BasisText|Kind)?$|^(distributionRate|dividendYieldSource|effectiveYieldBasisCode|dividendYieldComputed|effectiveYieldComputed)$/;
/** Which field groups of one fund differ, as `price,holdings(3)`: the number counts the holdings or history rows that are new
 *  or changed (or gone, when more). Empty for a fund that was not published before. Clock stamps never count */
function outputChanged(before: OutputFund, after: OutputFund): string {
  if (!before.meta || !Object.keys(before.meta).length || !before.files) return '';
  const rows: Record<string, number> = {};
  const mark = (key: string): string => {
    const group = OUTPUT_GROUP_KEYS[key] ?? 'other';
    rows[group] = rows[group] ?? 0;
    return group;
  };
  const compare = (a: any, b: any, found: (key: string) => void): void => {
    Object.keys({ ...a, ...b }).forEach((key) => { if (outputContentKey(a?.[key]) !== outputContentKey(b?.[key])) found(key); });
  };
  const computed = [before.meta, before.meta.yields, before.meta.metrics].some((part) => part?.dividendYieldBasis === 'indicated');
  const skip = computed ? OUTPUT_DIVIDEND_FIGURE_ALL : OUTPUT_DIVIDEND_FIGURE;
  const clean = (meta: any): any => JSON.parse(JSON.stringify(meta ?? {}, (key, value) => (skip.test(key) ? undefined : value)));
  const published = clean(before.meta), fresh = clean(after.meta);
  compare(published, fresh, (key) => {
    if (key === 'worksheets') compare(published.worksheets, fresh.worksheets, mark);
    else if (key !== 'generatedAt' && key !== 'catalogReadAt') mark(key);
  });
  const old: Record<string, string[]> = {};
  const now: Record<string, string[]> = {};
  const collect = (into: Record<string, string[]>, group: string, content: string | undefined): void => {
    let page: any;
    try { page = JSON.parse(content ?? 'null'); } catch { return; }
    if (Array.isArray(page?.rows)) into[group] = (into[group] ?? []).concat(page.rows.map(outputContentKey));
  };
  const files = { ...before.files, ...after.files };
  Object.keys(files).forEach((name) => {
    const folder = name.split(/[\\/]/).filter(Boolean);
    const group = OUTPUT_GROUP_KEYS[folder.length > 1 ? folder[0] : ''] ?? 'other';
    collect(old, group, before.files?.[name]);
    collect(now, group, after.files?.[name]);
    if (before.files?.[name] !== after.files?.[name]) rows[group] = rows[group] ?? 0;
  });
  const missing = (from: string[], other: string[]): number => {
    const left: Record<string, number> = {};
    other.forEach((row) => { left[row] = (left[row] ?? 0) + 1; });
    return from.filter((row) => (left[row] ? (left[row]--, false) : true)).length;
  };
  ['holdings', 'history'].forEach((group) => {
    if (rows[group] === undefined) return;
    const a = old[group] ?? [], b = now[group] ?? [];
    rows[group] = Math.max(missing(b, a), missing(a, b));
  });
  return OUTPUT_GROUPS.filter((group) => rows[group] !== undefined).map((group) => (rows[group] ? `${group}(${rows[group]})` : group)).join(',');
}
const outputCount = (value: any): unknown => typeof value === 'number' ? value : Array.isArray(value) ? value.length : value?.totalRows ?? value?.rows?.length ?? null;
const outputScalar = (value: any): any => value && typeof value === 'object' ? value.display ?? value.value ?? null : value;
const outputUnits: Record<string, number> = { K: 1e3, M: 1e6, B: 1e9, T: 1e12, THOUSAND: 1e3, MILLION: 1e6, BILLION: 1e9, TRILLION: 1e12 };
function outputMoney(value: any): string {
  const raw = value && typeof value === 'object' && typeof value.value === 'number' && Number.isFinite(value.value) ? value.value : outputScalar(value);
  if (raw === null || raw === undefined || raw === '—' || raw === '--') return 'null';
  const text = String(raw).replace(/[$,\s]/g, '');
  const match = text.match(/^([+-]?[\d.]+)(K|M|B|T|Thousand|Million|Billion|Trillion)?$/i);
  if (!match) return outputClean(raw);
  const number = Number(match[1]) * (outputUnits[match[2]?.toUpperCase() ?? ''] ?? 1);
  if (!Number.isFinite(number)) return 'null';
  for (const [unit, scale] of [['T', 1e12], ['B', 1e9], ['M', 1e6], ['K', 1e3]] as const) {
    if (Math.abs(number) >= scale) return `$${(number / scale).toFixed(1)}${unit}`;
  }
  return `$${number.toFixed(2)}`;
}
/** Yields: rounded to 2 decimals without trailing zeros; placeholders are omitted like null. */
function outputPercent(value: any): unknown {
  const raw = outputScalar(value);
  if (raw === null || raw === undefined) return null;
  if (typeof raw === 'number') return Number.isFinite(raw) ? Number(raw.toFixed(2)) : null;
  const text = String(raw).trim().replace(/%$/, '').trim();
  if (['', '-', '—', '--', 'n/a'].includes(text.toLowerCase())) return null;
  const number = Number(text.replace(/,/g, ''));
  return Number.isFinite(number) ? Number(number.toFixed(2)) : outputClean(raw);
}
function outputFundLine(index: number, total: number, ticker: string, status: string, data: any = {}, reason?: unknown): string {
  const metrics = data.metrics ?? {};
  // Presentation only. Keep valid zero/false values; omit unavailable fields.
  // outputMoney returns the string 'null' for an unavailable monetary value.
  const field = (key: string, value: unknown): string =>
    value === null || value === undefined || value === 'null' ? '' : `${key}=${outputClean(value)}`;
  const sources = [
    field('official', data.officialHistoryCount),
    field('yahoo', data.yahooHistoryCount),
  ].filter(part => part !== '').join(' ');
  const detail = [
    field('port', data.portId ?? data.portfolioId),
    field('history', outputCount(data.history ?? data.historyCount)),
    sources ? `(${sources})` : '',
    field('holdings', outputCount(data.holdings ?? data.holdingsCount)),
    field('divs', outputCount(data.worksheets?.Distributions ?? data.distributions)),
    field('netAssets', outputMoney(data.netAssets ?? data.aum)),
    field('total', outputMoney(data.totalFundNetAssets ?? data.totalNetAssets)),
    field('div', outputPercent(data.trailingYield ?? data.yields?.effectiveYield ?? data.yields?.dividendYield ?? data.dividendYield ?? metrics.dividendYield)),
    field('sec', outputPercent(data.secYield ?? data.yields?.secYield ?? metrics.secYield)),
    field('wp', data.workplaceRaw),
    field('changed', data.changed || null),
  ].filter(part => part !== '').join(' ');
  // The slash always sits in the same column: n right-aligned to 4, N left-aligned to 4 (Stocks counts up to 7670/7670).
  return `[ ${String(index).padStart(4)}/${String(total).padEnd(4)} ] ${outputClean(ticker).padEnd(6)} ${status.padEnd(9)}${detail ? ` ${detail}` : ''}${reason ? ` reason=${outputClean(reason)}` : ''}`;
}
function outputCreateReporter(root: URL | string, total: number) {
  let completed = 0;
  const tally = new Map<string, number>();
  return {
    before: (ticker: string) => outputInspectFund(root, ticker),
    async result(ticker: string, before: OutputFund, status?: string, reason?: unknown, extra: any = {}) {
      const after = await outputInspectFund(root, ticker);
      const final = status ?? (before.digest === after.digest ? 'unchanged' : 'updated');
      tally.set(final, (tally.get(final) ?? 0) + 1);
      const changed = final === 'updated' ? outputChanged(before, after) : '';
      console.log(outputFundLine(++completed, total, ticker, final, { ...after.meta, ...extra, changed }, reason));
    },
    /** First [ done ] line: the statuses of every fund line this reporter printed. */
    summary(startedAt: number): string {
      const order = ['updated', 'unchanged', 'kept', 'skipped', 'failed'];
      const statuses = [...order, ...Array.from(tally.keys()).filter(status => !order.includes(status))];
      return `[ done      ] ${completed} fund${completed === 1 ? '' : 's'}: ${statuses.map(status => `${tally.get(status) ?? 0} ${status}`).join(', ')} in ${((Date.now() - startedAt) / 1000).toFixed(1)}s`;
    },
  };
}
/** Second [ done ] line: published totals. */
function outputCounts(funds: number, holdings: number, history: number): string {
  return `[ done      ] counts: ${funds.toLocaleString('en-US')} funds / ${holdings.toLocaleString('en-US')} holdings rows / ${history.toLocaleString('en-US')} history rows`;
}

import {
  appendFile,
  mkdir,
  readFile,
  readdir,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";

// --- TLS trust store (identical in every ETF repo) ---
const SYSTEM_CA_MARKER = 'ETF_UPDATER_SYSTEM_CA';
const CERT_ERROR = /UNABLE_TO_GET_ISSUER_CERT|UNABLE_TO_VERIFY_LEAF_SIGNATURE|SELF_SIGNED_CERT|CERT_HAS_EXPIRED|unable to get (?:local )?issuer certificate|self[- ]signed certificate|certificate has expired/i;

export function isCertError(error: unknown): boolean {
  const e = error as { code?: unknown; message?: unknown; cause?: unknown } | null;
  return CERT_ERROR.test(`${String(e?.code ?? '')} ${String(e?.message ?? '')}`) || (e?.cause ? isCertError(e.cause) : false);
}

export function systemCaActive(env: Record<string, string | undefined> = process.env, execArgv: string[] = process.execArgv): boolean {
  return execArgv.includes('--use-system-ca') || env.NODE_USE_SYSTEM_CA === '1' || env[SYSTEM_CA_MARKER] === '1';
}

export function reexecWithSystemCa(): never {
  const child = Bun.spawnSync([process.execPath, '--use-system-ca', ...process.argv.slice(1)], {
    env: { ...process.env, [SYSTEM_CA_MARKER]: '1' },
    stdio: ['inherit', 'inherit', 'inherit'],
  });
  process.exit(child.exitCode ?? 1);
}

/** mode: auto (restart once on an untrusted-certificate error), true (restart now), false (never). */
export function installSystemCa(mode: string, reexec: () => never = reexecWithSystemCa, active: boolean = systemCaActive()): void {
  if (mode === 'false' || active) return;
  if (mode === 'true') reexec();
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (...args: Parameters<typeof fetch>) => {
    try { return await realFetch(...args); }
    catch (error) {
      if (!isCertError(error)) throw error;
      console.error('[ notice    ] TLS certificate not trusted; restarting once with --use-system-ca');
      return reexec();
    }
  }) as typeof fetch;
}

let ROOT = new URL("../api/ishares/", pathToFileURL(__filename).href);
let RAW = new URL("../api/ishares/raw/", pathToFileURL(__filename).href);
let UPDATE_STATE = new URL("update-state.json", ROOT);
/** Tests point the updater at a temporary feed directory instead of api/ishares. */
export function setRootForTests(root: URL): void {
  ROOT = root;
  RAW = new URL("raw/", root);
  UPDATE_STATE = new URL("update-state.json", root);
}
/** A run stops taking new funds after this long and still writes the index (the workflow limit is 30 minutes). */
let softDeadlineMs = 25 * 60 * 1000;
export function setSoftDeadlineForTests(milliseconds: number): void {
  softDeadlineMs = milliseconds;
}
const TRUTHY = new Set(["1", "true", "yes", "y", "on"]);
const AUM_PRESET_BOUNDS = {
  nano: { min: 0, max: 10_000_000 },
  micro: { min: 10_000_000, max: 300_000_000 },
  small: { min: 300_000_000, max: 2_000_000_000 },
  mid: { min: 2_000_000_000, max: 10_000_000_000 },
  large: { min: 10_000_000_000, max: undefined },
} as const;
type AumPreset = keyof typeof AUM_PRESET_BOUNDS;
export const RETURN_PERIODS = ["YTD", "1Y", "3Y", "5Y", "10Y"] as const;
type ReturnPeriod = (typeof RETURN_PERIODS)[number];

type Range = { min?: number; max?: number };
type AumRange = Range & {
  maxExclusive?: boolean;
  source: string;
};
type RangeMap = Partial<Record<ReturnPeriod, Range>>;
type MetricMap = Record<ReturnPeriod, number | null>;

type Fund = {
  ticker: string;
  portfolioId: string;
  name: string;
  fundPage: string;
  trailingYield: string;
  yieldAsOf: string;
  ytdReturn: string;
  returnAsOf: string;
  inceptionDate: string;
  grossExpenseRatio: string;
  netExpenseRatio: string;
  netAssets: string;
  type: string;
  [key: string]: unknown;
};

type Sheet = {
  headers: string[];
  rows: Array<Record<string, string>>;
};

type ReturnFigures = {
  asOfDate: string;
  performance: MetricMap;
  totalReturn: MetricMap;
  siAnn: number | null;
  siCum: number | null;
};

/** The figures at the latest month end of the series, plus the same figures at its latest quarter end. */
type ReturnMetrics = ReturnFigures & { quarterEnd?: ReturnFigures };

type PageManifest = {
  totalRows: number;
  pageSize: number;
  pageCount: number;
  pages: string[];
};

type UpdateScope = {
  tickers: string[];
  aumRange: AumRange | null;
  terRange: Range | null;
  dividendYieldRange: Range | null;
  secYieldRange: Range | null;
  performanceRanges: RangeMap;
  totalReturnRanges: RangeMap;
};

type UpdateProgress = {
  version: 1;
  scope: UpdateScope;
  lastProcessedTicker: string;
};

export type UpdaterConfig = {
  maxFetches: number;
  requestSleepSeconds: number;
  aumRange?: AumRange;
  concurrency: number;
  holdingsPageSize: number;
  historyPageSize: number;
  storeRawDownloads: boolean;
  maxRetries: number;
  tickers: string[];
  terRange?: Range;
  dividendYieldRange?: Range;
  secYieldRange?: Range;
  performanceRanges: RangeMap;
  totalReturnRanges: RangeMap;
};

type UpdateResult = {
  ticker: string;
  status: "updated" | "unchanged" | "filtered" | "failed";
  changed?: boolean;
  reason?: string;
  indexRow?: IndexRow;
};

const esc = (s: string) => s.replace(/&quot;/g, '"').replace(/&amp;/g, "&");
const sleep = (milliseconds: number) =>
  new Promise((resolve) => setTimeout(resolve, milliseconds));

// Aligned console logging: every tag pads to the same width, tickers pad to
// the longest discovered ticker, and batch counters pad to the width of the
// total, so `ticker=`, progress, and status columns line up, e.g.
//   [ fund    ] ticker=IAT   167/480 status=unchanged
//   [ fetch   ] ticker=IAUM  attempt=2/3
const LOG_TAG_WIDTH = 9; // "[ progress  ]" is the longest tag in use
let logTickerWidth = 4;

function logTag(
  tag: string,
  message: string,
  logger: (line: string) => void = console.log,
): void {
  logger(`[ ${tag.padEnd(LOG_TAG_WIDTH)} ] ${message}`);
}

function logTicker(ticker: string): string {
  return ticker.padEnd(logTickerWidth);
}

function logProgress(index: number, total: number): string {
  return `${String(index).padStart(String(total).length)}/${total}`;
}

function envValue(
  env: Record<string, string | undefined>,
  name: string,
  aliases: string[] = [],
) {
  for (const key of [name, `ISHARES_${name}`, ...aliases]) {
    const value = env[key];
    if (value !== undefined && value.trim() !== "") return value.trim();
  }
  return "";
}

function parseDataNumber(value: unknown) {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value !== "string") return null;
  const normalized = value.replace(/[$,%\s,]/g, "");
  if (!normalized || !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(normalized)) {
    return null;
  }
  const parsed = Number(normalized);
  return Number.isFinite(parsed) ? parsed : null;
}

function parseConfigNumber(value: string, name: string) {
  const parsed = parseDataNumber(value);
  if (parsed === null) throw Error(`${name} must be a number; received ${JSON.stringify(value)}`);
  return parsed;
}

function parseAum(value: string, name: string) {
  const normalized = value.replace(/[$,\s]/g, "").toUpperCase();
  const match = normalized.match(/^([+-]?(?:\d+(?:\.\d*)?|\.\d+))([KMBT])?$/);
  if (!match) {
    throw Error(`${name} must be a USD amount such as 300M or 2000000000; received ${JSON.stringify(value)}`);
  }
  const multipliers: Record<string, number> = {
    "": 1,
    K: 1_000,
    M: 1_000_000,
    B: 1_000_000_000,
    T: 1_000_000_000_000,
  };
  return Number(match[1]) * multipliers[match[2] || ""];
}

function parseInteger(value: string, name: string, fallback: number, minimum: number) {
  if (!value) return fallback;
  const parsed = Number(value);
  if (!/^\d+$/.test(value.trim()) || !Number.isSafeInteger(parsed) || parsed < minimum) {
    throw Error(`${name} must be an integer >= ${minimum}; received ${JSON.stringify(value)}`);
  }
  return parsed;
}

/**
 * Parse an inclusive numeric range. Every non-empty value must contain exactly
 * one colon. Empty input and ":" both mean no restriction.
 */
export function parseRange(value: string, name = "range"): Range | undefined {
  const input = value.trim();
  if (!input) return undefined;
  const parts = input.split(":");
  if (parts.length !== 2) {
    throw Error(
      `${name} must contain exactly one colon using min:max syntax; received ${JSON.stringify(value)}`,
    );
  }
  const min = parts[0].trim() ? parseConfigNumber(parts[0], name) : undefined;
  const max = parts[1].trim() ? parseConfigNumber(parts[1], name) : undefined;
  if (min === undefined && max === undefined) return undefined;
  if (min !== undefined && max !== undefined && min > max) {
    throw Error(`${name} minimum cannot exceed its maximum`);
  }
  return { min, max };
}

function isAumPreset(value: string): value is AumPreset {
  return Object.hasOwn(AUM_PRESET_BOUNDS, value);
}

/**
 * Parse an AUM range. A bound can be a USD amount or an AUM preset. Presets on
 * the left contribute their lower boundary; presets on the right contribute
 * their exclusive upper boundary.
 */
export function parseAumRange(value: string, name = "AUM"): AumRange | undefined {
  const input = value.trim();
  if (!input) return undefined;
  const parts = input.split(":");
  if (parts.length !== 2) {
    throw Error(
      `${name} must contain exactly one colon using min:max syntax; received ${JSON.stringify(value)}`,
    );
  }
  const [rawMin, rawMax] = parts.map((part) => part.trim());
  if (!rawMin && !rawMax) return undefined;

  const parseBound = (bound: string, side: "min" | "max") => {
    if (!bound) return { value: undefined, preset: false };
    const preset = bound.toLowerCase();
    if (isAumPreset(preset)) {
      return {
        value: AUM_PRESET_BOUNDS[preset][side],
        preset: true,
      };
    }
    return { value: parseAum(bound, name), preset: false };
  };

  const minBound = parseBound(rawMin, "min");
  const maxBound = parseBound(rawMax, "max");
  const min = minBound.value;
  const max = maxBound.value;
  const maxExclusive = maxBound.preset && max !== undefined;
  if (
    min !== undefined &&
    max !== undefined &&
    (min > max || (maxExclusive && min >= max))
  ) {
    throw Error(`${name} minimum cannot reach or exceed its maximum`);
  }
  return { min, max, maxExclusive, source: input };
}

function parseRanges(
  env: Record<string, string | undefined>,
  prefix: "PERFORMANCE" | "TOTAL_RETURN",
) {
  const ranges: RangeMap = {};
  for (const period of RETURN_PERIODS) {
    const range = parseRange(envValue(env, `${prefix}_${period}`), `${prefix}_${period}`);
    if (range) ranges[period] = range;
  }
  return ranges;
}

export function readConfig(
  env: Record<string, string | undefined> = process.env,
): UpdaterConfig {
  const config: UpdaterConfig = {
    maxFetches: parseInteger(
      envValue(env, "MAX_FETCHES", ["ISHARES_LIMIT"]),
      "MAX_FETCHES",
      0,
      0,
    ),
    requestSleepSeconds: envValue(env, "REQUEST_SLEEP")
      ? parseConfigNumber(envValue(env, "REQUEST_SLEEP"), "REQUEST_SLEEP")
      : 0,
    aumRange: parseAumRange(envValue(env, "AUM"), "AUM"),
    concurrency: parseInteger(envValue(env, "CONCURRENCY"), "CONCURRENCY", 4, 1),
    holdingsPageSize: parseInteger(
      envValue(env, "HOLDINGS_PAGE_SIZE"),
      "HOLDINGS_PAGE_SIZE",
      250,
      1,
    ),
    historyPageSize: parseInteger(
      envValue(env, "HISTORY_PAGE_SIZE", ["HISTORICAL_PAGE_SIZE"]),
      "HISTORY_PAGE_SIZE",
      1_000,
      1,
    ),
    storeRawDownloads: TRUTHY.has(
      envValue(env, "STORE_RAW_DOWNLOADS", ["ISHARES_STORE_RAW_DOWNLOADS"]).toLowerCase(),
    ),
    maxRetries: parseInteger(envValue(env, "MAX_RETRIES"), "MAX_RETRIES", 2, 1),
    tickers: [
      ...Array.from(new Set(
        envValue(env, "TICKERS")
          .toUpperCase()
          .split(/[\s,;]+/)
          .map((ticker) => ticker.trim())
          .filter(Boolean),
      )),
    ],
    terRange: parseRange(envValue(env, "TER"), "TER"),
    dividendYieldRange: parseRange(
      envValue(env, "DIVIDEND_YIELD"),
      "DIVIDEND_YIELD",
    ),
    secYieldRange: parseRange(envValue(env, "SEC_YIELD"), "SEC_YIELD"),
    performanceRanges: parseRanges(env, "PERFORMANCE"),
    totalReturnRanges: parseRanges(env, "TOTAL_RETURN"),
  };

  if (config.requestSleepSeconds < 0) throw Error("REQUEST_SLEEP must be >= 0");
  return config;
}

function inRange(value: number, range: Range) {
  return !(
    (range.min !== undefined && value < range.min) ||
    (range.max !== undefined && value > range.max)
  );
}

/** Return all catalog-only reasons why a fund is not eligible. */
export function catalogFilterReasons(fund: Fund, config: UpdaterConfig, published?: IndexRow) {
  const reasons: string[] = [];
  if (config.tickers.length && !config.tickers.includes(fund.ticker.toUpperCase())) {
    reasons.push("ticker");
  }

  if (config.aumRange) {
    const aum = parseDataNumber(fund.netAssets);
    if (aum === null) reasons.push("AUM unavailable");
    else {
      if (config.aumRange.min !== undefined && aum < config.aumRange.min) {
        reasons.push("minimum AUM");
      }
      if (
        config.aumRange.max !== undefined &&
        (config.aumRange.maxExclusive
          ? aum >= config.aumRange.max
          : aum > config.aumRange.max)
      ) {
        reasons.push("maximum AUM");
      }
    }
  }

  if (config.terRange) {
    const ter = parseDataNumber(fund.netExpenseRatio) ?? parseDataNumber(fund.grossExpenseRatio);
    if (ter === null) reasons.push("expense ratio unavailable");
    else if (!inRange(ter, config.terRange)) reasons.push("expense ratio range");
  }

  if (config.dividendYieldRange) {
    // where the published yield is the updater's own (the product table says 0.00%, or counts a payment twice), that one is filtered
    const dividendYield = published?.metrics?.dividendYieldBasis === "computed-trailing-12m"
      ? published.metrics.dividendYield
      : parseDataNumber(fund.trailingYield);
    if (dividendYield === null) reasons.push("dividend yield unavailable");
    else if (!inRange(dividendYield, config.dividendYieldRange)) {
      reasons.push("dividend yield range");
    }
  }
  return reasons;
}

/**
 * Return all post-download return-filter failures. A bounded range excludes a
 * fund whose value for that period is unavailable (a young fund has nothing to
 * compare), like the catalog filters do for AUM, TER and yield.
 */
export function returnFilterReasons(metrics: ReturnMetrics, config: UpdaterConfig) {
  const reasons: string[] = [];
  for (const period of RETURN_PERIODS) {
    const performanceRange = config.performanceRanges[period];
    const performance = metrics.performance[period];
    if (performanceRange) {
      if (performance === null) reasons.push(`PERFORMANCE_${period} unavailable`);
      else if (!inRange(performance, performanceRange)) reasons.push(`PERFORMANCE_${period}=${performance}`);
    }
    const totalReturnRange = config.totalReturnRanges[period];
    const totalReturn = metrics.totalReturn[period];
    if (totalReturnRange) {
      if (totalReturn === null) reasons.push(`TOTAL_RETURN_${period} unavailable`);
      else if (!inRange(totalReturn, totalReturnRange)) reasons.push(`TOTAL_RETURN_${period}=${totalReturn}`);
    }
  }
  return reasons;
}

class HttpError extends Error {
  constructor(
    public status: number,
    public retryAfterMilliseconds: number | null,
    url: string,
  ) {
    super(`${status} ${url}`);
  }
}

function retryAfterMilliseconds(value: string | null) {
  if (!value) return null;
  const seconds = Number(value);
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1_000);
  const date = Date.parse(value);
  return Number.isFinite(date) ? Math.max(0, date - Date.now()) : null;
}

function retryable(error: unknown) {
  if (!(error instanceof HttpError)) return true;
  return error.status === 408 || error.status === 425 || error.status === 429 || error.status >= 500;
}

// One pacing lane per concurrent worker. A single shared tail-chain
// serialized every request through one FIFO regardless of concurrency;
// CONCURRENCY workers now each get their own paced lane, so concurrency
// actually multiplies throughput as documented instead of only overlapping
// wait time.
export function createRequestGate(seconds: number, laneCount = 1): () => Promise<void> {
  const interval = seconds * 1_000;
  const count = Math.max(1, laneCount);
  const nextStart: number[] = new Array(count).fill(0);
  return () => {
    // The slot is reserved synchronously, before anything is awaited, so
    // callers that arrive in the same tick spread over the lanes.
    let lane = 0;
    for (let i = 1; i < count; i++) if (nextStart[i] < nextStart[lane]) lane = i;
    const start = Math.max(Date.now(), nextStart[lane]);
    nextStart[lane] = start + interval;
    const wait = start - Date.now();
    return wait > 0 ? sleep(wait).then(() => undefined) : Promise.resolve();
  };
}

// Yahoo answers a browser User-Agent; the swing chart request (shared swing block) sends this one, as the other brands do
const YAHOO_CHART_HEADERS: Record<string, string> = {
  "user-agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0 Safari/537.36",
  accept: "application/json",
};

async function requestText(
  url: string,
  label: string,
  config: UpdaterConfig,
  waitForRequest: () => Promise<void>,
  headers: Record<string, string> = { accept: "text/html,application/xml,*/*" },
) {
  const attempts = config.maxRetries + 1;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    await waitForRequest();
    try {
      // First attempts stay silent: one status line per fund is enough.
      // Only retries are worth a line, next to the matching [retry] warning.
      if (attempt > 1 && outputVerbose()) {
        logTag("fetch", `ticker=${logTicker(label)} attempt=${attempt}/${attempts}`);
      }
      const response = await fetch(url, {
        headers,
        signal: AbortSignal.timeout(120_000),
      });
      if (!response.ok) {
        throw new HttpError(
          response.status,
          retryAfterMilliseconds(response.headers.get("retry-after")),
          url,
        );
      }
      return await response.text();
    } catch (error) {
      if (attempt === attempts || !retryable(error)) throw error;
      const retryAfter = error instanceof HttpError ? error.retryAfterMilliseconds : null;
      const backoff = Math.min(30_000, 1_000 * 2 ** (attempt - 1));
      const delay = Math.min(60_000, Math.max(backoff, retryAfter || 0));
      if (outputVerbose()) logTag(
        "retry",
        `ticker=${logTicker(label)} in=${Math.round(delay / 1_000)}s reason=${String(error)}`,
        console.warn,
      );
      await sleep(delay);
    }
  }
  throw Error(`unreachable fetch state for ${label}`);
}

async function old(url: URL) {
  try {
    return await readFile(url, "utf8");
  } catch {
    return "";
  }
}

/**
 * Every feed file is compact JSON (no indentation) plus a trailing newline: the feed is close to the
 * 1 GB GitHub Pages site limit and the indentation alone was 28% of it.
 */
export function feedJson(value: unknown): string {
  return JSON.stringify(value) + "\n";
}

/** Rows of a holdings or history page as arrays in header order (an object per row repeated every header text: 68% of the feed). */
export function pageRows(headers: ReadonlyArray<string>, rows: ReadonlyArray<Record<string, string>>): string[][] {
  return rows.map((row) => headers.map((header) => row[header] ?? ""));
}

let temporaryCounter = 0;
async function put(url: URL, contents: string) {
  if ((await old(url)) === contents) return false;
  await mkdir(new URL("./", url), { recursive: true });
  // tmp file + rename: an interrupted run never leaves a half-written JSON file.
  const temporary = new URL(`${url.href}.tmp-${process.pid}-${temporaryCounter++}`);
  await writeFile(temporary, contents);
  await rename(temporary, url);
  return true;
}

function updateScope(config: UpdaterConfig): UpdateScope {
  return {
    tickers: [...config.tickers],
    aumRange: config.aumRange ?? null,
    terRange: config.terRange ?? null,
    dividendYieldRange: config.dividendYieldRange ?? null,
    secYieldRange: config.secYieldRange ?? null,
    performanceRanges: config.performanceRanges,
    totalReturnRanges: config.totalReturnRanges,
  };
}

async function readUpdateProgress() {
  const contents = await old(UPDATE_STATE);
  if (!contents) return null;
  try {
    const parsed = JSON.parse(contents) as Partial<UpdateProgress>;
    if (
      parsed.version === 1 &&
      typeof parsed.lastProcessedTicker === "string" &&
      parsed.scope &&
      typeof parsed.scope === "object"
    ) {
      return parsed as UpdateProgress;
    }
  } catch {
    // Treat a malformed local state file as an uninitialized cursor.
  }
  logTag("progress", `ignoring invalid ${UPDATE_STATE.pathname}`, console.warn);
  return null;
}

/**
 * Select a bounded round-robin batch after the previous ticker. The input is
 * already ordered by the caller; this function never mutates it and never
 * duplicates a fund within one batch.
 */
export function selectUpdateBatch<T extends { ticker: string }>(
  values: T[],
  maxFetches: number,
  lastProcessedTicker = "",
) {
  if (!Number.isInteger(maxFetches) || maxFetches < 0) {
    throw Error(`maxFetches must be an integer >= 0; received ${maxFetches}`);
  }
  if (!maxFetches || maxFetches >= values.length) return values.slice();

  const previousIndex = values.findIndex(
    (value) => value.ticker.toUpperCase() === lastProcessedTicker.toUpperCase(),
  );
  const start = previousIndex < 0 ? 0 : (previousIndex + 1) % values.length;
  return Array.from(
    { length: Math.min(maxFetches, values.length) },
    (_, offset) => values[(start + offset) % values.length],
  );
}

export type SecYield = { value: string; asOf: string };

/**
 * Extracts the 30-Day SEC Yield from a `component=fundHeader` product-data
 * response (see https://www.ishares.com product pages). Returns null when the
 * fund does not publish the datapoint.
 */
export function parseSecYield(json: unknown): SecYield | null {
  const point = (
    json as {
      componentsByNameMap?: {
        fundHeader?: {
          containersByNameMap?: {
            yieldsAndRates?: {
              dataPointsByNameMap?: {
                thirtyDaySecYield?: {
                  formattedValue?: unknown;
                  formattedAsOfDate?: unknown;
                };
              };
            };
          };
        };
      };
    }
  )?.componentsByNameMap?.fundHeader?.containersByNameMap?.yieldsAndRates
    ?.dataPointsByNameMap?.thirtyDaySecYield;
  const raw =
    typeof point?.formattedValue === "string" ? point.formattedValue.trim() : "";
  if (!raw || raw === "—") return null;
  return {
    value: raw.replace(/%$/, ""),
    asOf:
      typeof point?.formattedAsOfDate === "string"
        ? point.formattedAsOfDate.trim()
        : "",
  };
}

export function parseCatalog(html: string) {
  const output: Fund[] = [];
  const rows = html.match(/<tr>[\s\S]*?<\/tr>/g) || [];
  for (const row of rows) {
    const match = row.match(
      /href="(\/us\/products\/(\d+)\/[^"?]+)"[^>]*>([A-Z0-9]{1,10})<\/a>/,
    );
    if (!match || !/\b(ETF|Trust)\b/i.test(row)) continue;
    const cells = Array.from(row.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)).map((cell) =>
      esc(
        cell[1]
          .replace(/<[^>]+>/g, " ")
          .replace(/\s+/g, " ")
          .trim(),
      ),
    );
    output.push({
      ticker: match[3],
      portfolioId: match[2],
      name: cells[1] || match[3],
      fundPage: `https://www.ishares.com${match[1]}`,
      trailingYield: cells[2] || "—",
      yieldAsOf: cells[3] || "—",
      ytdReturn: cells[4] || "—",
      returnAsOf: cells[5] || "—",
      inceptionDate: cells[6] || "—",
      grossExpenseRatio: cells[7] || "—",
      netExpenseRatio: cells[8] || "—",
      netAssets: cells[9] || "—",
      type: "iShares ETF",
    });
  }
  return output;
}

export function parseWorkbook(xml: string) {
  const sheets: Record<string, Sheet> = {};
  for (const match of Array.from(xml.matchAll(
    /<ss:Worksheet[^>]*ss:Name="([^"]+)"[\s\S]*?>([\s\S]*?)<\/ss:Worksheet>/gi,
  ))) {
    const rows = Array.from(match[2].matchAll(/<ss:Row[\s\S]*?<\/ss:Row>/gi))
      .map((row) =>
        Array.from(row[0].matchAll(/<ss:Data[^>]*>([\s\S]*?)<\/ss:Data>/gi)).map((data) =>
          esc(data[1].replace(/<[^>]+>/g, "").trim()),
        ),
      )
      .filter((row) => row.some(Boolean));
    if (!rows.length) continue;
    let headerIndex = rows.findIndex((row) => row.some((value) => /^ticker$/i.test(value)));
    // Bond exports may omit Ticker; do not mistake the introductory fund metadata
    // for the holdings header and silently discard all security identifiers.
    if (headerIndex < 0) headerIndex = rows.findIndex((row) =>
      row.some((value) => /^(name|security name|cusip|isin|identifier|security[- ]id|sedol|figi)$/i.test(value))
      && row.some((value) => /^(asset class|market value|weight \(%\))$/i.test(value)),
    );
    if (headerIndex < 0) headerIndex = rows.findIndex((row) => row.length > 1);
    if (headerIndex < 0) continue;
    const headers = rows[headerIndex].map((value, index) => value || `Column ${index + 1}`);
    sheets[match[1]] = {
      headers,
      rows: rows
        .slice(headerIndex + 1)
        .filter((row) => row.some(Boolean))
        .map((row) =>
          Object.fromEntries(headers.map((header, index) => [header, row[index] || ""])),
        ),
    };
  }
  return sheets;
}

function emptyMetrics(): MetricMap {
  return { YTD: null, "1Y": null, "3Y": null, "5Y": null, "10Y": null };
}

function rounded(value: number) {
  return Math.round(value * 1_000_000) / 1_000_000;
}

/** A calendar date as UTC midnight in milliseconds (NaN when unreadable): plain calendar text, never the local time zone. */
function calendarMs(value: unknown): number {
  const iso = calendarIso(value);
  return iso ? Date.UTC(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)) - 1, Number(iso.slice(8, 10))) : NaN;
}

/** Infer cadence conservatively from distinct payment events, never from payout amounts.
 * Prefer Ex-Date for a consistent series; use Payable Date only if Ex-Date lacks
 * three observations. Require two intervals and 80% agreement in the most recent
 * 13 events. Broad day windows allow month lengths/holidays, not mixed cadences.
 */
export function deriveDistributionFrequency(distributions?: Sheet): string {
  const unknown = "00 - None";
  if (!distributions) return unknown;
  let dates: number[] = [];
  for (const label of ["ex-date", "payable date"]) {
    const header = distributions.headers.find((h) => h.trim().toLowerCase() === label);
    if (!header) continue;
    dates = Array.from(new Set(distributions.rows.map((row) => {
      const value = String(row[header] || "").trim();
      return calendarMs(value);
    }).filter(Number.isFinite))).sort((a, b) => b - a).slice(0, 13);
    if (dates.length >= 3) break;
  }
  if (dates.length < 3) return unknown;
  const gaps = dates.slice(1).map((date, i) => (dates[i] - date) / 86_400_000);
  const ordered = [...gaps].sort((a, b) => a - b);
  const middle = Math.floor(ordered.length / 2);
  const median = ordered.length % 2 ? ordered[middle] : (ordered[middle - 1] + ordered[middle]) / 2;
  const cadences: Array<[number, number, string]> = [
    [20, 40, "01 - Monthly"],
    [70, 110, "04 - Quarterly"],
    [150, 215, "06 - Semi-annually"],
    [330, 400, "12 - Annually"],
  ];
  const cadence = cadences.find(([min, max]) => median >= min && median <= max
    && gaps.filter((gap) => gap >= min && gap <= max).length / gaps.length >= 0.8);
  return cadence?.[2] || "99 - Irregular";
}

/** Derive month-end official-style NAV CAGR and cumulative total return metrics, and the same at the latest quarter end (`quarterEnd`). */
export function deriveReturnMetrics(performance?: Sheet): ReturnMetrics {
  const missing: ReturnMetrics = {
    asOfDate: "",
    performance: emptyMetrics(),
    totalReturn: emptyMetrics(),
    siAnn: null,
    siCum: null,
  };
  if (!performance || performance.headers.length < 2) return missing;
  const dateHeader = performance.headers[0];
  const valueHeader = performance.headers[1];
  const monthly = new Map<
    number,
    { month: number; year: number; value: number; sourceDate: string }
  >();

  for (const row of performance.rows) {
    const timestamp = calendarMs(row[dateHeader]);
    const value = parseDataNumber(row[valueHeader]);
    if (!Number.isFinite(timestamp) || value === null) continue;
    const date = new Date(timestamp);
    const year = date.getUTCFullYear();
    const month = date.getUTCMonth();
    monthly.set(year * 12 + month, {
      month,
      year,
      value,
      sourceDate: row[dateHeader],
    });
  }

  const points = Array.from(monthly.entries())
    .sort(([left], [right]) => left - right)
    .map(([index, point]) => ({ index, ...point }));
  const latest = points[points.length - 1];
  if (!latest) return missing;
  const quarter = [...points].reverse().find((point) => [2, 5, 8, 11].includes(point.month));
  return { ...returnsAt(points, latest), ...(quarter ? { quarterEnd: returnsAt(points, quarter) } : {}) };
}

/** The returns compounded from the monthly points up to `asOf`. */
function returnsAt(
  points: Array<{ index: number; month: number; year: number; value: number; sourceDate: string }>,
  asOf: { index: number; month: number; year: number; sourceDate: string },
): ReturnFigures {
  const available = points.filter((point) => point.index <= asOf.index);

  const compound = (selected: typeof available) => {
    const factor = selected.reduce((product, point) => product * (1 + point.value / 100), 1);
    return { factor, cumulative: (factor - 1) * 100 };
  };
  const trailing = (months: number) => {
    const selected = available.slice(-months);
    if (
      selected.length !== months ||
      selected[0].index !== asOf.index - months + 1 ||
      selected[selected.length - 1].index !== asOf.index
    ) {
      return null;
    }
    return compound(selected);
  };

  const ytdPoints = available.filter((point) => point.year === asOf.year);
  const ytd =
    ytdPoints.length === asOf.month + 1 &&
    ytdPoints[0]?.month === 0 &&
    ytdPoints[ytdPoints.length - 1]?.month === asOf.month
      ? compound(ytdPoints).cumulative
      : null;

  const performanceMetrics = emptyMetrics();
  const totalReturnMetrics = emptyMetrics();
  performanceMetrics.YTD = ytd === null ? null : rounded(ytd);
  totalReturnMetrics.YTD = ytd === null ? null : rounded(ytd);

  for (const [period, years] of [
    ["1Y", 1],
    ["3Y", 3],
    ["5Y", 5],
    ["10Y", 10],
  ] as const) {
    const result = trailing(years * 12);
    if (!result) continue;
    totalReturnMetrics[period] = rounded(result.cumulative);
    performanceMetrics[period] =
      result.factor > 0 ? rounded((result.factor ** (1 / years) - 1) * 100) : null;
  }

  // Since inception needs a contiguous monthly series: a missing month would
  // drop its return from the product while still counting toward the years.
  const spanMonths = asOf.index - available[0].index + 1;
  const contiguous = available.length === spanMonths;
  const sinceInception = compound(available);
  const siCum = contiguous ? rounded(sinceInception.cumulative) : null;
  // Annualizing a history shorter than one year extrapolates a few months into
  // a yearly rate: siAnn is published from 12 elapsed months on, null before.
  const siAnn =
    contiguous && spanMonths >= 12 && sinceInception.factor > 0
      ? rounded((sinceInception.factor ** (12 / spanMonths) - 1) * 100)
      : null;

  return {
    asOfDate: asOf.sourceDate,
    performance: performanceMetrics,
    totalReturn: totalReturnMetrics,
    siAnn,
    siCum,
  };
}

/**
 * The shared "younger than one year" rule (calendar anniversary of the inception, inclusive): no 1, 3, 5 or 10-year return
 * and no annualized since-inception return before the fund is that old; an unknown date keeps the figures.
 */
export function withoutYoungMetrics(returns: ReturnMetrics, inception: unknown): ReturnMetrics {
  const horizons = { "1Y": 1, "3Y": 3, "5Y": 5, "10Y": 10 };
  const period = (value: ReturnFigures): ReturnFigures => ({
    ...withoutYoungReturns(value, inception, value.asOfDate, { siAnn: 1 }),
    performance: withoutYoungReturns(value.performance, inception, value.asOfDate, horizons),
    totalReturn: withoutYoungReturns(value.totalReturn, inception, value.asOfDate, horizons),
  });
  return { ...period(returns), ...(returns.quarterEnd ? { quarterEnd: period(returns.quarterEnd) } : {}) };
}

/**
 * Holdings tickers (PS-1 rule): a bare ticker only for a security listed on a U.S. exchange; a local code of a foreign
 * listing (`2330` is TSMC in Taiwan and another company in Saudi Arabia) and the codes of futures, options, swaps, FX and
 * cash lines become `-`, so the Watchlist never merges two companies by ticker and Copy Tickers copies only U.S. symbols.
 * A sheet without a Ticker or an Exchange column is returned unchanged.
 */
export function withUsListingTickers(sheet: Sheet): Sheet {
  const tickerAt = sheet.headers.find((h) => h.trim().toLowerCase() === "ticker");
  const exchangeAt = sheet.headers.find((h) => h.trim().toLowerCase() === "exchange");
  const classAt = sheet.headers.find((h) => h.trim().toLowerCase() === "asset class");
  if (!tickerAt || !exchangeAt) return sheet;
  const usExchange = /^(nyse|nyse arca|nyse mkt llc|nyse american|nasdaq|cboe bzx|cboe edgx|iex|non-nms quotation service \(nnqs\))$/i;
  const nonSecurity = /futures|derivative|swap|^fx$|cash|money market|collateral/i;
  return {
    ...sheet,
    rows: sheet.rows.map((row) => {
      const ticker = String(row[tickerAt] ?? "").trim();
      if (!ticker || /^-+$/.test(ticker)) return row;
      const listed = usExchange.test(String(row[exchangeAt] ?? "").trim()) && !nonSecurity.test(String((classAt && row[classAt]) ?? ""));
      return listed ? row : { ...row, [tickerAt]: "-" };
    }),
  };
}

// --- Standard feed shapes (the same rows and per-fund meta in every ETF repo) ---
export const SITE = "https://www.ishares.com";
export const CATALOG_URL = `${SITE}/us/products/etf-investments`;
export const RETURNS_BASIS =
  "official iShares NAV total returns (compounded from the published monthly NAV return series, latest month-end; the quarter-end block is the latest quarter end of the same series)";
const HOLDINGS_SOURCE = "iShares full holdings workbook (product-data fund download)";
/** Funds whose holdings legitimately fail a holdingsGuard check (geared, futures, look-through, top-N lists): ticker, or '*' for every fund -> relaxed checks. */
export const HOLDINGS_GUARD_RELAX: Record<string, string[]> = {};
/** Funds the issuer closed, each confirmed from an SEC filing or the issuer notice (`source`): never fetched or guarded, last published data kept, index row marked closed. */
export const CLOSED_FUNDS: ClosedFund[] = [];
const HISTORY_SOURCE = "iShares daily NAV per share history (same workbook; official NAV, not market price)";
const PROVIDER_SOURCE =
  "ishares.com official product table, product-data fund header and fund download workbook (SpreadsheetML)";
export const FEED_SOURCE = {
  provider: "iShares",
  market: "us",
  site: SITE,
  catalog: CATALOG_URL,
  holdings: HOLDINGS_SOURCE,
  history: HISTORY_SOURCE,
};
const MONTH_NAMES = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "Jun 30, 2026" -> "2026-06-30" as plain calendar text (shared calendar-dates block); null when the text is not a date. */
export function isoDate(text: unknown): string | null {
  return calendarIso(text);
}

/** "Jun 30, 2026" -> "Jun 30 2026" (the display form used by the sibling feeds). */
export function displayDate(text: unknown): string | null {
  const iso = isoDate(text);
  if (!iso) return null;
  const [year, month, day] = iso.split("-");
  return `${MONTH_NAMES[Number(month) - 1]} ${day} ${year}`;
}

export function formatAum(value: number | null): string {
  if (value === null) return "—";
  for (const [unit, scale] of [["T", 1e12], ["B", 1e9], ["M", 1e6]] as const) {
    if (Math.abs(value) >= scale) return `$${(value / scale).toFixed(2)} ${unit}`;
  }
  return `$${Math.round(value).toLocaleString("en-US")}`;
}

const percentText = (value: number | null): string => (value === null ? "—" : `${value.toFixed(2)}%`);

/** The iShares product header calls multi-asset funds "Multi Asset"; the feeds say "Multi-asset". */
export function normalizeAssetClass(raw: unknown): string | null {
  const text = String(raw ?? "").trim().replace(/\s+/g, " ");
  if (!text || text === "-" || text === "—") return null;
  return /^multi[- ]?asset$/i.test(text) ? "Multi-asset" : text;
}

/**
 * Fallback category from the holdings sheet when the product header does not
 * publish an asset class: market-value mix of Equity, Fixed Income and
 * Alternative positions. Cash, derivatives and money-market sweeps are ignored
 * unless the fund is almost entirely money market.
 */
export function deriveAssetClass(rows: Array<Record<string, string>>): string {
  const sums: Record<string, number> = {};
  for (const row of rows) {
    const assetClass = String(row["Asset Class"] ?? "").trim();
    const value = parseDataNumber(row["Market Value"]);
    if (assetClass && value !== null && value > 0) sums[assetClass] = (sums[assetClass] ?? 0) + value;
  }
  const mix: Array<[string, number]> = [
    ["Equity", sums["Equity"] ?? 0],
    ["Fixed Income", sums["Fixed Income"] ?? 0],
    ["Alternative", sums["Alternative"] ?? 0],
  ];
  const invested = mix.reduce((total, [, value]) => total + value, 0);
  const money = sums["Money Market"] ?? 0;
  if (money > 0 && money >= 0.8 * (invested + money)) return "Money Market";
  if (invested <= 0) return "ETF";
  mix.sort((left, right) => right[1] - left[1]);
  if (mix[0][1] / invested < 0.8 && mix[1][1] / invested >= 0.15) return "Multi-asset";
  return mix[0][0];
}

export function cusipFromIsin(isin: string | null): string | null {
  return /^US([0-9A-Z]{9})\d$/.exec(isin ?? "")?.[1] ?? null;
}

/** Everything the `component=fundHeader` product-data response gives the feed. */
export function parseFundHeader(json: unknown): { secYield: SecYield | null; assetClass: string | null; isin: string | null } {
  const points = (json as {
    componentsByNameMap?: {
      fundHeader?: {
        containersByNameMap?: {
          fundName?: { dataPointsByNameMap?: Record<string, { value?: unknown } | undefined> };
        };
      };
    };
  })?.componentsByNameMap?.fundHeader?.containersByNameMap?.fundName?.dataPointsByNameMap;
  const isin = typeof points?.productIsin?.value === "string" ? points.productIsin.value.trim().toUpperCase() : "";
  return {
    secYield: parseSecYield(json),
    assetClass: normalizeAssetClass(points?.assetClass?.value),
    isin: /^[A-Z]{2}[A-Z0-9]{9}\d$/.test(isin) ? isin : null,
  };
}

/** "04 - Quarterly" -> label "Quarterly" with its payments per year. */
export function frequencyInfo(code: string): { label: string; paymentsPerYear: number | null } {
  const label = code.replace(/^\d+\s*-\s*/, "").trim() || "None";
  const perYear: Record<string, number> = { Monthly: 12, Quarterly: 4, "Semi-annually": 2, Annually: 1 };
  return { label, paymentsPerYear: perYear[label] ?? null };
}

export type IndexRow = Record<string, any> & { ticker: string; asOfDate?: unknown };

export const CATEGORY_HEADER = "iShares product header asset class";
export const CATEGORY_DERIVED = "derived from the holdings market-value mix";

export type FundFacts = {
  fund: Fund;
  category: string;
  categorySource: string;
  isin: string | null;
  navValue: number | null;
  navAsOf: string;
  holdingsAsOf: string;
  returns: ReturnMetrics;
  secYield: SecYield | null;
  frequencyCode: string;
  distributionSheet?: Sheet;
  historySheet?: Sheet;
  holdings: PageManifest;
  history: PageManifest;
  download: string;
  fundHeader: string;
  performanceSheet?: Sheet;
};

function expenseFields(fund: Fund) {
  const gross = parseDataNumber(fund.grossExpenseRatio);
  const net = parseDataNumber(fund.netExpenseRatio);
  const value = net ?? gross;
  return { gross, net, value };
}

function returnsBlock(returns: ReturnMetrics) {
  const period = (value: ReturnFigures) => ({
    asOfDate: displayDate(value.asOfDate),
    ytd: value.performance.YTD,
    yr1: value.performance["1Y"],
    yr3: value.performance["3Y"],
    yr5: value.performance["5Y"],
    yr10: value.performance["10Y"],
    sinceInception: value.siAnn,
  });
  // monthEnd is the latest month of the series, quarterEnd its latest quarter end (empty when the series has none)
  return { derivedFrom: RETURNS_BASIS, monthEnd: period(returns), quarterEnd: period(returns.quarterEnd ?? emptyReturns()) };
}

export type DividendYieldBasis =
  | "official-trailing-12m"
  | "official-distribution-rate"
  | "official-other"
  | "computed-trailing-12m"
  | "indicated";

/**
 * Which definition stands behind dividendYield: the 12-month trailing yield published in the product table, or the
 * updater's own sum of a year (`computed`, see trailingYieldOf). A missing yield has no basis.
 */
export function yieldBasisFor(dividendYield: number | null | undefined, computed = false): DividendYieldBasis | null {
  if (typeof dividendYield !== "number" || !Number.isFinite(dividendYield)) return null;
  return computed ? "computed-trailing-12m" : "official-trailing-12m";
}

const sheetColumn = (sheet: Sheet | undefined, name: string): string | undefined =>
  sheet?.headers.find((header) => header.trim().toLowerCase() === name);

/**
 * After a split the source can list one payment twice: as paid and on the new share scale (EFG, 2025-12-16: 1.805775 and
 * 0.601925, split 3 for 1). Two payments of one ex-date are such a pair when their ratio is a split of the fund:
 * - the history of that day shows it (`Non-FV NAV` still on the old scale, `NAV per Share` on the new one), or
 * - the same whole ratio repeats on another ex-date and the history names one of the two amounts in `Ex-Dividends`.
 * The payment on the scale of the history (the last split) stays: the smaller one of a forward split. Any other pair of one date
 * (income and capital gains) stays as it is. `pairs` are the ex-dates (ISO) that lost a row.
 */
export function withoutSplitDuplicates(sheet: Sheet, history?: Sheet): { sheet: Sheet; pairs: string[] } {
  const ex = sheetColumn(sheet, "ex-date"), total = sheetColumn(sheet, "total distribution");
  const day = sheetColumn(history, "as of"), nav = sheetColumn(history, "nav per share");
  const raw = sheetColumn(history, "non-fv nav"), paid = sheetColumn(history, "ex-dividends");
  if (!ex || !total || !day || !nav) return { sheet, pairs: [] };
  const byDate = new Map<string, number[]>();
  sheet.rows.forEach((row, index) => {
    const iso = isoDate(row[ex]);
    if (iso && (parseDataNumber(row[total]) ?? 0) > 0) byDate.set(iso, [...(byDate.get(iso) ?? []), index]);
  });
  const amount = (index: number) => parseDataNumber(sheet.rows[index][total]) as number;
  const near = (a: number, b: number, tolerance: number) => Math.abs(a / b - 1) <= tolerance;
  const pairs = Array.from(byDate).filter(([, rows]) => rows.length === 2).map(([iso, rows]) => {
    const [small, large] = amount(rows[0]) <= amount(rows[1]) ? rows : [rows[1], rows[0]];
    const ratio = amount(large) / amount(small);
    // amounts carry six decimals, so a small one gives an inexact ratio
    const rounding = 0.000001 / amount(small) + 0.000001;
    return { iso, small, large, ratio, whole: Math.round(ratio) >= 2 && near(ratio, Math.round(ratio), rounding) ? Math.round(ratio) : 0 };
  });
  if (!pairs.length) return { sheet, pairs: [] };
  const historyOf = new Map((history?.rows ?? []).map((row) => [isoDate(row[day]), row]));
  const drop = new Set<number>(), found: string[] = [];
  for (const pair of pairs) {
    const row = historyOf.get(pair.iso);
    const scale = row && raw ? (parseDataNumber(row[raw]) ?? 0) / (parseDataNumber(row[nav]) || NaN) : NaN;
    if (pair.ratio > 1.2 && near(scale, pair.ratio, 0.05)) drop.add(pair.large);
    else if (pair.ratio > 1.2 && near(1 / scale, pair.ratio, 0.05)) drop.add(pair.small);
    else {
      const named = row && paid ? parseDataNumber(row[paid]) : null;
      if (!pair.whole || !pairs.some((other) => other !== pair && other.whole === pair.whole)) continue;
      if (named === amount(pair.small)) drop.add(pair.large);
      else if (named === amount(pair.large)) drop.add(pair.small);
      else continue;
    }
    found.push(pair.iso);
  }
  return found.length ? { sheet: { ...sheet, rows: sheet.rows.filter((_, index) => !drop.has(index)) }, pairs: found } : { sheet, pairs: [] };
}

/** ISO day one year earlier (Feb 29 -> Feb 28). */
function yearBefore(iso: string): string {
  const [year, month, day] = iso.split("-");
  return `${Number(year) - 1}-${month}-${month === "02" && day === "29" ? "28" : day}`;
}

/** The payments of the 12 months up to the NAV date / the NAV, in %; 0 when nothing was paid, null without a NAV or its date. */
export function computedTrailingYield(sheet: Sheet | undefined, navValue: number | null, navAsOf: string): number | null {
  const ex = sheetColumn(sheet, "ex-date"), total = sheetColumn(sheet, "total distribution");
  const end = isoDate(navAsOf);
  if (!sheet || !ex || !total || !end || !navValue || navValue <= 0) return null;
  const from = yearBefore(end);
  let sum = 0;
  for (const row of sheet.rows) {
    const iso = isoDate(row[ex]);
    if (iso && iso > from && iso <= end) sum += parseDataNumber(row[total]) ?? 0;
  }
  return Math.round((sum / navValue) * 10_000) / 100;
}

/**
 * The dividend yield of a fund. The product table's figure stands, except when it is
 * - 0.00% although the fund paid something in the last 12 months (SECU, MBBA), or
 * - a sum that counts one payment twice after a split (`pairs` of withoutSplitDuplicates inside its 12 months; EFG, EFV):
 * then the updater computes it (computedTrailingYield). A zero of a fund that paid nothing stays 0. `again`: the figure
 * comes from the published feed (catalog fallback) and was computed there.
 */
export function trailingYieldOf(official: number | null, yieldAsOf: string, pairs: string[], own: number | null, again = false): { value: number | null; computed: boolean } {
  const end = isoDate(yieldAsOf);
  const doubled = official !== null && end !== null && pairs.some((iso) => iso > yearBefore(end) && iso <= end);
  if (!again && !doubled && !(official === 0 && own !== null && own > 0)) return { value: official, computed: false };
  return { value: own, computed: own !== null };
}

/** A kept (not refreshed) index row gets the standard key, in place, derived from the yield it carries. */
export function withYieldBasis<T extends Record<string, any>>(row: T): T {
  if (!row.metrics) return row;
  const computed = row.metrics.dividendYieldBasis === "computed-trailing-12m";
  const metrics: Record<string, any> = {};
  for (const [key, value] of Object.entries(row.metrics)) {
    if (key === "dividendYieldBasis") continue;
    metrics[key] = value;
    if (key === "dividendYieldText") metrics.dividendYieldBasis = yieldBasisFor(row.metrics.dividendYield, computed);
  }
  if (!("dividendYieldBasis" in metrics)) metrics.dividendYieldBasis = yieldBasisFor(row.metrics.dividendYield, computed);
  return { ...row, metrics };
}

/** Standard metrics: cumulative total returns (tr*), annualized (cagr*), null when unavailable. */
export function buildMetrics(returns: ReturnMetrics, dividendYield: number | null, secYield: number | null, computedYield = false) {
  return {
    ytd: returns.performance.YTD,
    tr1y: returns.totalReturn["1Y"],
    tr3y: returns.totalReturn["3Y"],
    tr5y: returns.totalReturn["5Y"],
    tr10y: returns.totalReturn["10Y"],
    cagr3y: returns.performance["3Y"],
    cagr5y: returns.performance["5Y"],
    cagr10y: returns.performance["10Y"],
    siAnn: returns.siAnn,
    dividendYield,
    dividendYieldText: percentText(dividendYield),
    dividendYieldBasis: yieldBasisFor(dividendYield, computedYield),
    secYield,
    secYieldText: percentText(secYield),
    returnsBasis: RETURNS_BASIS,
    performanceAsOf: isoDate(returns.asOfDate),
  };
}

const emptyReturns = (): ReturnMetrics => ({
  asOfDate: "",
  performance: emptyMetrics(),
  totalReturn: emptyMetrics(),
  siAnn: null,
  siCum: null,
});

function distributionSummary(frequencyCode: string, sheet?: Sheet) {
  const { label, paymentsPerYear } = frequencyInfo(frequencyCode);
  const headers = sheet?.headers ?? [];
  const rows = (sheet?.rows ?? []).map((row) => headers.map((header) => row[header] ?? ""));
  const exHeader = headers.find((header) => header.trim().toLowerCase() === "ex-date");
  const amountHeader = headers.find((header) => header.trim().toLowerCase() === "total distribution");
  let latest: Record<string, string> | undefined;
  let latestIso = "";
  for (const row of sheet?.rows ?? []) {
    const iso = exHeader ? isoDate(row[exHeader]) : null;
    if (iso && iso > latestIso) { latestIso = iso; latest = row; }
  }
  const [year, month, day] = latestIso.split("-");
  return {
    label,
    paymentsPerYear,
    headers,
    rows,
    exDate: latest ? `${month}/${day}/${year}` : null,
    dividend: latest && amountHeader ? latest[amountHeader] || null : null,
  };
}

/** Index row for a fund that is only known from the product table (no workbook downloaded yet). */
export function buildCatalogRow(fund: Fund): IndexRow {
  const facts: FundFacts = {
    fund,
    category: "ETF",
    categorySource: "not downloaded yet",
    isin: null,
    navValue: null,
    navAsOf: "",
    holdingsAsOf: "",
    returns: emptyReturns(),
    secYield: null,
    frequencyCode: "",
    holdings: { totalRows: 0, pageSize: 0, pageCount: 0, pages: [] },
    history: { totalRows: 0, pageSize: 0, pageCount: 0, pages: [] },
    download: "",
    fundHeader: "",
  };
  const row = buildStandardFund(facts).row;
  row.dataFile = null;
  row.distributions = { frequency: null, exDate: null, dividend: null };
  return row;
}

/** One fund as the standard index row plus the standard per-fund meta.json document. */
export function buildStandardFund(facts: FundFacts): { row: IndexRow; meta: Record<string, any> } {
  const { fund, returns } = facts;
  const expense = expenseFields(fund);
  const aumValue = parseDataNumber(fund.netAssets);
  const payments = facts.distributionSheet ? withoutSplitDuplicates(facts.distributionSheet, facts.historySheet) : { sheet: undefined, pairs: [] };
  const ownYield = computedTrailingYield(payments.sheet, facts.navValue, facts.navAsOf);
  const { value: dividendYield, computed: computedYield } = trailingYieldOf(
    parseDataNumber(fund.trailingYield), fund.yieldAsOf, payments.pairs, ownYield, fund.yieldComputed === true);
  const secYield = parseDataNumber(facts.secYield?.value);
  const cusip = cusipFromIsin(facts.isin);
  const nav = facts.navValue === null ? "—" : `$${facts.navValue.toFixed(2)}`;
  const navAsOf = displayDate(facts.navAsOf);
  const holdingsAsOf = displayDate(facts.holdingsAsOf);
  const inceptionDate = displayDate(fund.inceptionDate) ?? (fund.inceptionDate && fund.inceptionDate !== "—" ? fund.inceptionDate : null);
  const terText = percentText(expense.value);
  const grossText = percentText(expense.gross);
  const dist = distributionSummary(facts.frequencyCode, payments.sheet);
  const metrics = buildMetrics(returns, dividendYield, secYield, computedYield);
  const block = returnsBlock(returns);
  const dataFile = `./funds/${fund.ticker}/meta.json`;

  const row: IndexRow = {
    ticker: fund.ticker,
    name: fund.name,
    category: facts.category,
    fundPage: fund.fundPage,
    dataFile,
    cusip,
    isin: facts.isin,
    ter: terText,
    terValue: expense.value,
    terGross: grossText,
    terGrossValue: expense.gross,
    nav,
    navValue: facts.navValue,
    aum: formatAum(aumValue),
    aumValue,
    asOfDate: navAsOf ?? holdingsAsOf,
    inceptionDate,
    exchange: null,
    closePrice: "—",
    closePriceValue: null,
    premiumDiscount: "—",
    premiumDiscountValue: null,
    distributions: { frequency: dist.label, exDate: dist.exDate, dividend: dist.dividend },
    returns: block,
    metrics,
    holdings: facts.holdings.totalRows,
    history: facts.history.totalRows,
  };

  const yieldAsOf = fund.yieldAsOf && fund.yieldAsOf !== "—" ? `, as of ${fund.yieldAsOf}` : "";
  const meta = {
    ticker: fund.ticker,
    name: fund.name,
    category: facts.category,
    categoryPath: facts.category,
    providerIds: { ticker: fund.ticker, portfolioId: fund.portfolioId, name: fund.name, fundPage: fund.fundPage },
    source: {
      fundPage: fund.fundPage,
      catalog: CATALOG_URL,
      holdingsDownload: facts.download,
      fundHeader: facts.fundHeader,
      categorySource: facts.categorySource,
      holdingsSource: HOLDINGS_SOURCE,
      historySource: HISTORY_SOURCE,
      provider: PROVIDER_SOURCE,
    },
    identifiers: { cusip, isin: facts.isin, indexTicker: null },
    inception: { fundInceptionDate: isoDate(fund.inceptionDate), shareClassInceptionDate: null, exchange: null },
    expenseRatio: { display: terText, value: expense.value, gross: expense.gross, net: expense.net },
    nav: { display: nav, value: facts.navValue, asOfDate: navAsOf },
    marketPrice: { display: "—", value: null, asOfDate: null },
    premiumDiscount: { display: "—", value: null },
    aum: { display: row.aum, value: aumValue, asOfDate: null, source: "ishares.com product table Net Assets (USD)" },
    yields: {
      dividendYield,
      dividendYieldText: metrics.dividendYieldText,
      dividendYieldBasis: metrics.dividendYieldBasis,
      dividendYieldKind: computedYield
        ? `computed by the updater: distributions of the last 12 months / NAV, as of ${navAsOf}`
        : `12-month trailing yield published in the iShares product table${yieldAsOf}`,
      secYield,
      secYieldText: metrics.secYieldText,
      secYieldKind: facts.secYield
        ? `official 30-day SEC yield${facts.secYield.asOf ? `, as of ${facts.secYield.asOf}` : ""}`
        : "not published for this fund",
    },
    returns: block,
    officialReturns: {
      asOfDate: isoDate(returns.asOfDate),
      performance: returns.performance,
      totalReturn: returns.totalReturn,
      siAnn: returns.siAnn,
      siCum: returns.siCum,
    },
    distributions: {
      frequency: dist.label,
      frequencyCode: facts.frequencyCode,
      paymentsPerYear: dist.paymentsPerYear,
      headers: dist.headers,
      rows: dist.rows,
    },
    holdings: {
      ...facts.holdings,
      asOfDate: isoDate(facts.holdingsAsOf),
      asOf: holdingsAsOf,
      source: HOLDINGS_SOURCE,
      status: facts.holdings.totalRows ? "available" : "empty",
    },
    history: {
      ...facts.history,
      asOf: navAsOf,
      source: HISTORY_SOURCE,
    },
    worksheets: facts.performanceSheet ? { Performance: facts.performanceSheet } : {},
  };
  return { row, meta };
}

export function feedCounts(rows: IndexRow[]) {
  const sum = (key: "holdings" | "history") => rows.reduce((total, row) => total + (Number(row[key]) || 0), 0);
  return { funds: rows.length, holdings: sum("holdings"), history: sum("history") };
}

/** A previously published row rebuilt as the catalog entry the filters and the fetch loop expect. */
export function catalogFundFromRow(row: IndexRow): Fund {
  if (!row.metrics && row.portfolioId) return row as Fund; // pre-standard row: already catalog shaped
  const number = (value: unknown): string => (typeof value === "number" && Number.isFinite(value) ? String(value) : "—");
  return {
    ticker: row.ticker,
    portfolioId: /\/products\/(\d+)\//.exec(String(row.fundPage))?.[1] ?? "",
    name: row.name,
    fundPage: row.fundPage,
    trailingYield: number(row.metrics?.dividendYield),
    yieldAsOf: "—",
    ytdReturn: "—",
    returnAsOf: "—",
    inceptionDate: row.inceptionDate || "—",
    grossExpenseRatio: number(row.terGrossValue),
    netExpenseRatio: number(row.terValue),
    netAssets: number(row.aumValue),
    type: "iShares ETF",
    ...(row.metrics?.dividendYieldBasis === "computed-trailing-12m" ? { yieldComputed: true } : {}),
  };
}

/**
 * Return deterministic page paths for a row count. Page names are deliberately
 * based on position rather than a fetch timestamp, so a repeat run rewrites
 * existing pages (only when their content differs) instead of appending files.
 */
export function paginationPaths(folder: "holdings" | "history", rowCount: number, pageSize: number) {
  if (!Number.isInteger(rowCount) || rowCount < 0) {
    throw Error(`rowCount must be an integer >= 0; received ${rowCount}`);
  }
  if (!Number.isInteger(pageSize) || pageSize < 1) {
    throw Error(`pageSize must be an integer >= 1; received ${pageSize}`);
  }
  return Array.from({ length: Math.ceil(rowCount / pageSize) }, (_, index) => {
    const name = `${String(index + 1).padStart(3, "0")}.json`;
    return `./${folder}/${name}`;
  });
}

async function removeStalePages(
  ticker: string,
  folder: "holdings" | "history",
  keep: Set<string>,
) {
  const directory = new URL(`funds/${ticker}/${folder}/`, ROOT);
  let changed = false;
  try {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      // Every JSON file in a generated page directory is owned by the
      // updater. Remove old page names, including pages from a prior format.
      if (entry.isFile() && entry.name.endsWith(".json") && !keep.has(entry.name)) {
        await rm(new URL(entry.name, directory), { force: true });
        changed = true;
      }
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  return changed;
}

/** The published holdings pages of a fund (array rows in header order), empty when nothing is published. */
async function readPublishedHoldings(ticker: string, prior: Record<string, any>): Promise<{ headers: string[]; rows: unknown[][] }> {
  const out: { headers: string[]; rows: unknown[][] } = { headers: [], rows: [] };
  const pages: unknown[] = Array.isArray(prior?.holdings?.pages) ? prior.holdings.pages : [];
  for (let i = 0; i < pages.length; i++) {
    const name = String(pages[i]).slice(String(pages[i]).lastIndexOf("/") + 1);
    const page = JSON.parse((await old(new URL(`funds/${ticker}/holdings/${name}`, ROOT))) || "{}");
    if (!out.headers.length && Array.isArray(page.headers)) out.headers = page.headers.map(String);
    if (Array.isArray(page.rows)) for (const row of page.rows) if (Array.isArray(row)) out.rows.push(row);
  }
  return out;
}

async function writePagedRows(
  ticker: string,
  folder: "holdings" | "history",
  headers: string[],
  rows: Array<Record<string, string>>,
  pageSize: number,
): Promise<{ manifest: PageManifest; changed: boolean; keep: Set<string> }> {
  const pages = paginationPaths(folder, rows.length, pageSize);
  const keep = new Set(pages.map((path) => path.slice(path.lastIndexOf("/") + 1)));
  let changed = false;

  for (let index = 0; index < pages.length; index++) {
    const page = index + 1;
    const pageName = pages[index].slice(pages[index].lastIndexOf("/") + 1);
    changed =
      (await put(
        new URL(`funds/${ticker}/${folder}/${pageName}`, ROOT),
        feedJson({
          ticker,
          page,
          pageSize,
          totalRows: rows.length,
          headers,
          rows: pageRows(headers, rows.slice(index * pageSize, (index + 1) * pageSize)),
        }),
      )) || changed;
  }

  return {
    keep,
    manifest: {
      totalRows: rows.length,
      pageSize,
      pageCount: pages.length,
      pages,
    },
    changed,
  };
}

async function removeLegacyFundFiles() {
  const directory = new URL("funds/", ROOT);
  let changed = false;
  try {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      if (!entry.isFile() || !/^[A-Z0-9]+\.json$/.test(entry.name)) continue;
      // Keep a legacy file when it is the only copy. This preserves the last
      // good dataset during a partial migration or catalog fallback.
      const ticker = entry.name.slice(0, -5);
      if (!(await old(new URL(`${ticker}/meta.json`, directory)))) continue;
      await rm(new URL(entry.name, directory), { force: true });
      changed = true;
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  return changed;
}

async function removeOrphanFundDirectories(keep: Set<string>, enabled: boolean) {
  if (!enabled) return false;
  const directory = new URL("funds/", ROOT);
  let changed = false;
  try {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      if (entry.isDirectory() && /^[A-Z0-9]+$/.test(entry.name) && !keep.has(entry.name)) {
        await rm(new URL(`${entry.name}/`, directory), { recursive: true, force: true });
        changed = true;
      }
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  return changed;
}

async function updateFund(
  fund: Fund,
  config: UpdaterConfig,
  waitForRequest: () => Promise<void>,
): Promise<UpdateResult> {
  const download = `https://www.blackrock.com/varnish-api/blk-one01-product-data/product-data/api/v1/get-fund-document?appType=PRODUCT_PAGE&appSubType=ISHARES&targetSite=us-ishares&locale=en_US&portfolioId=${fund.portfolioId}&component=fundDownload&userType=individual`;
  const fundHeader = `https://www.blackrock.com/varnish-api/blk-one01-product-data/product-data/api/v2/get-product-data?appType=PRODUCT_PAGE&appSubType=ISHARES&targetSite=us-ishares&locale=en_US&portfolioId=${fund.portfolioId}&userType=individual&component=fundHeader`;
  const body = await requestText(download, fund.ticker, config, waitForRequest);
  const worksheets = parseWorkbook(body);
  if (!Object.keys(worksheets).length) throw Error("no worksheets");

  let secYield: SecYield | null = null;
  let headerAssetClass: string | null = null;
  let isin: string | null = null;
  let headerFailed = false;
  try {
    const header = parseFundHeader(
      JSON.parse(await requestText(fundHeader, fund.ticker, config, waitForRequest)),
    );
    ({ secYield, assetClass: headerAssetClass, isin } = header);
  } catch (error) {
    headerFailed = true;
    if (outputVerbose()) logTag(
      "yield",
      `ticker=${logTicker(fund.ticker)} fund header unavailable: ${String(error)}`,
      console.warn,
    );
  }

  const holdingsName = Object.keys(worksheets).find(
    (name) => name.trim().toLowerCase() === "holdings",
  );
  const historyName = Object.keys(worksheets).find((name) =>
    ["historical", "history"].includes(name.trim().toLowerCase()),
  );
  const holdingsSheet = holdingsName ? worksheets[holdingsName] : undefined;
  const history = historyName ? worksheets[historyName] : undefined;
  // The previous meta tells a fund that never had holdings from a broken download.
  const prior = JSON.parse((await old(new URL(`funds/${fund.ticker}/meta.json`, ROOT))) || "{}");
  if (!holdingsSheet?.rows.length) {
    // Physical metal trusts (IAU, IAUM, SLV) publish no securities list: an
    // empty holdings sheet is valid for them, as long as the workbook carries a
    // NAV history and the fund never published holdings before. Anything else
    // is a broken download and keeps the previous complete fund state.
    const published = Number(prior?.holdings?.totalRows) || 0;
    if (published > 0) {
      throw Error(`Holdings worksheet is empty but ${published} rows are published; keeping the previous state`);
    }
    if (!history?.rows.length) throw Error("Holdings and history worksheets are both missing or empty");
  }
  const holdings: Sheet = holdingsSheet ? withUsListingTickers(holdingsSheet) : { headers: [], rows: [] };

  const distributionsName = Object.keys(worksheets).find(
    (name) => name.trim().toLowerCase() === "distributions",
  );
  const distributions = { frequencyCode: deriveDistributionFrequency(
    distributionsName ? worksheets[distributionsName] : undefined,
  ) };
  const returns = withoutYoungMetrics(deriveReturnMetrics(worksheets.Performance), fund.inceptionDate);
  const returnFailures = returnFilterReasons(returns, config);
  if (config.secYieldRange) {
    const value = parseDataNumber(secYield?.value);
    if (value === null) returnFailures.push("SEC yield unavailable");
    else if (!inRange(value, config.secYieldRange)) returnFailures.push(`SEC_YIELD=${value}`);
  }
  if (returnFailures.length) {
    return {
      ticker: fund.ticker,
      status: "filtered",
      reason: returnFailures.join(", "),
    };
  }

  // Fresh holdings that look broken (no weight column, non-numeric weights, a bad weight sum, half the rows gone)
  // never replace the published ones: the fund fails and keeps its previous complete state.
  const published = await readPublishedHoldings(fund.ticker, prior);
  const holdingsProblem = holdingsGuard(
    holdings.headers,
    holdings.rows,
    Number(prior?.holdings?.totalRows) || 0,
    HOLDINGS_GUARD_RELAX[fund.ticker] ?? HOLDINGS_GUARD_RELAX["*"] ?? [],
    published.rows.length ? holdingsWeightCount(published.headers, published.rows) : null,
  );
  if (holdingsProblem) {
    throw Error(`holdings guard: ${holdingsProblem}; ${prior?.ticker ? "keeping the previous state" : "no data published for this fund yet"}`);
  }
  const worksheetProblem = worksheetsProblem(prior, {
    historyRows: history?.rows.length ?? 0,
    returnsAsOf: returns.asOfDate,
    distributionRows: distributionsName ? worksheets[distributionsName].rows.length : 0,
  });
  if (worksheetProblem) throw Error(`${worksheetProblem}; keeping the previous state`);

  const holdingsPages = await writePagedRows(
    fund.ticker,
    "holdings",
    holdings.headers,
    holdings.rows,
    config.holdingsPageSize,
  );
  const historyPages = await writePagedRows(
    fund.ticker,
    "history",
    history?.headers || [],
    history?.rows || [],
    config.historyPageSize,
  );
  let changed = holdingsPages.changed || historyPages.changed;

  const asOfDate =
    holdings.rows.find((row) => row["As Of Date"])?.["As Of Date"] || "";
  const latestNavRow = history?.rows?.[0] || {};
  // A failed header request must not erase what an earlier run learned from it.
  if (headerFailed && !secYield && typeof prior?.yields?.secYield === "number") {
    secYield = { value: String(prior.yields.secYield), asOf: "" };
  }
  let category = headerAssetClass;
  if (!category && prior?.source?.categorySource === CATEGORY_HEADER && prior.category) category = prior.category;
  const categorySource = category ? CATEGORY_HEADER : CATEGORY_DERIVED;
  const { row, meta } = buildStandardFund({
    fund,
    category: category ?? deriveAssetClass(holdings.rows),
    categorySource,
    isin: isin ?? prior?.identifiers?.isin ?? null,
    navValue: parseDataNumber(latestNavRow["NAV per Share"]),
    navAsOf: latestNavRow["As Of"] || "",
    holdingsAsOf: asOfDate,
    returns,
    secYield,
    frequencyCode: distributions.frequencyCode,
    distributionSheet: distributionsName ? worksheets[distributionsName] : undefined,
    historySheet: history,
    holdings: holdingsPages.manifest,
    history: historyPages.manifest,
    download,
    fundHeader,
    performanceSheet: worksheets.Performance,
  });
  changed =
    (await put(
      new URL(`funds/${fund.ticker}/meta.json`, ROOT),
      feedJson(meta),
    )) || changed;

  // Stale pages go only after the new meta.json (which lists the live pages) is in place.
  const prunedHoldings = await removeStalePages(fund.ticker, "holdings", holdingsPages.keep);
  const prunedHistory = await removeStalePages(fund.ticker, "history", historyPages.keep);
  changed = prunedHoldings || prunedHistory || changed;

  const legacy = new URL(`funds/${fund.ticker}.json`, ROOT);
  if (await old(legacy)) {
    await rm(legacy, { force: true });
    changed = true;
  }

  if (config.storeRawDownloads) {
    const rawUrl = new URL(`raw/${fund.ticker}.xls`, ROOT);
    if (await put(rawUrl, body)) changed = true;
  }

  return {
    ticker: fund.ticker,
    status: changed ? "updated" : "unchanged",
    changed,
    indexRow: row,
  };
}

async function mapWithConcurrency<T, R>(
  values: T[],
  concurrency: number,
  worker: (value: T, index: number) => Promise<R>,
  shouldStop: () => boolean = () => false,
) {
  const output = new Array<R | undefined>(values.length);
  let cursor = 0;
  const runners = Array.from({ length: Math.min(concurrency, values.length) }, async () => {
    while (true) {
      if (shouldStop()) return;
      const index = cursor++;
      if (index >= values.length) return;
      output[index] = await worker(values[index], index);
    }
  });
  await Promise.all(runners);
  return output;
}

function rangeLabel(range?: Range) {
  if (!range) return ":";
  return `${range.min ?? ""}:${range.max ?? ""}`;
}

const HELP_FLAGS = new Set(["-h", "--help", "help"]);

function wantsHelp(args: string[]): boolean {
  return args.some((arg) => HELP_FLAGS.has(arg.toLowerCase()));
}

function printHelp(): void {
  console.log(`Update iShares ETF static data (api/ishares/**).

Usage:
  bun scripts/update-data.ts [-h|--help]

Defaults live in scripts/update-data.config.json; environment variables
(ISHARES_-prefixed aliases work too) override the file. All filters combine
with AND logic; filters limit which funds get updated, while the published
catalog keeps every fund and its previously stored data. A configured filter
also skips funds that do not publish the metric.

  MAX_FETCHES=0           Maximum fund update attempts this run; continue after
                          the saved cursor in api/ishares/update-state.json
                          (alias: ISHARES_LIMIT; 0 or empty = all)
  REQUEST_SLEEP=0         Minimum seconds between outgoing request starts
  AUM=":"                 Net-assets range min:max; bounds are USD amounts
                          (300M, 2B) or nano/micro/small/mid/large presets
  CONCURRENCY=4           Parallel fund update workers
  HOLDINGS_PAGE_SIZE=250  Rows per generated holdings JSON page
  HISTORY_PAGE_SIZE=1000  Rows per generated historical NAV JSON page
  STORE_RAW_DOWNLOADS=    Keep source XLS files (true/yes/on/1)
  MAX_RETRIES=2           Retries after the initial request (integer >= 1)
  TICKERS=                Only update these tickers (spaces or commas)
  TER=":"                 Net expense ratio range in % (gross when net is missing)
  DIVIDEND_YIELD=":"      12m trailing dividend yield range in %
  SEC_YIELD=":"           30-day SEC yield range in % (checked after download)
  PERFORMANCE_YTD=":"     YTD average-annual NAV performance range in %
  PERFORMANCE_1Y=":"      1Y average-annual NAV performance range in %
  PERFORMANCE_3Y=":"      3Y average-annual NAV performance (CAGR) range in %
  PERFORMANCE_5Y=":"      5Y average-annual NAV performance (CAGR) range in %
  PERFORMANCE_10Y=":"     10Y average-annual NAV performance (CAGR) range in %
  TOTAL_RETURN_YTD=":"    YTD cumulative NAV total-return range in %
  TOTAL_RETURN_1Y=":"     1Y cumulative NAV total-return (TR 1Y) range in %
  TOTAL_RETURN_3Y=":"     3Y cumulative NAV total-return (TR 3Y) range in %
  TOTAL_RETURN_5Y=":"     5Y cumulative NAV total-return (TR 5Y) range in %
  TOTAL_RETURN_10Y=":"    10Y cumulative NAV total-return (TR 10Y) range in %
  VERBOSE=false           Print per-fund retry and fallback notices
  USE_SYSTEM_CA=auto      TLS trust store: auto (restart once with --use-system-ca on an
                          untrusted-certificate error), true (always), false (never)

Ranges use strict inclusive min:max syntax ("15:", ":20", "5:20", "-5%:7.5",
":"); the colon is required.

Examples:
  TOTAL_RETURN_1Y="15:" ./scripts/update-data.ts
      Update only funds whose 1-year Total Return (TR 1Y) is at least 15%;
      funds with less than 15% are filtered out and keep their existing
      stored data.
  AUM="mid:" TICKERS="IVV AGG" ./scripts/update-data.ts
      Update only IVV and AGG when they have >= $2B net assets.
  MAX_FETCHES=20 ./scripts/update-data.ts
      Refresh the next batch of 20 funds, resuming after the saved cursor.`);
}

function configLines(config: UpdaterConfig) {
  const lines = [
    `MAX_FETCHES=${config.maxFetches || "all"}`,
    `REQUEST_SLEEP=${config.requestSleepSeconds}`,
    `AUM=${config.aumRange?.source ?? ":"}`,
    `CONCURRENCY=${config.concurrency}`,
    `HOLDINGS_PAGE_SIZE=${config.holdingsPageSize}`,
    `HISTORY_PAGE_SIZE=${config.historyPageSize}`,
    `STORE_RAW_DOWNLOADS=${config.storeRawDownloads}`,
    `MAX_RETRIES=${config.maxRetries}`,
    `TICKERS=${config.tickers.join(" ") || "all"}`,
    `TER=${rangeLabel(config.terRange)}`,
    `DIVIDEND_YIELD=${rangeLabel(config.dividendYieldRange)}`,
    `SEC_YIELD=${rangeLabel(config.secYieldRange)}`,
  ];
  for (const period of RETURN_PERIODS) {
    lines.push(`PERFORMANCE_${period}=${rangeLabel(config.performanceRanges[period])}`);
  }
  for (const period of RETURN_PERIODS) {
    lines.push(`TOTAL_RETURN_${period}=${rangeLabel(config.totalReturnRanges[period])}`);
  }
  return lines;
}

async function writeSummary(
  config: UpdaterConfig,
  discovered: number,
  candidates: number,
  results: UpdateResult[],
  manifestChanged: boolean,
  progressChanged: boolean,
  processedThrough: string,
) {
  const summaryPath = process.env.GITHUB_STEP_SUMMARY;
  if (!summaryPath) return;
  const counts = (status: UpdateResult["status"]) =>
    results.filter((result) => result.status === status).length;
  const failures = results.filter((result) => result.status === "failed");
  const filtered = results.filter((result) => result.status === "filtered");
  const markdown = [
    "## iShares updater",
    "",
    "| Result | Count |",
    "|---|---:|",
    `| Catalog funds | ${discovered} |`,
    `| Fund update attempts | ${candidates} |`,
    `| Updated | ${counts("updated")} |`,
    `| Unchanged | ${counts("unchanged")} |`,
    `| Return-filtered | ${counts("filtered")} |`,
    `| Failed | ${counts("failed")} |`,
    `| Manifest changed | ${manifestChanged ? "yes" : "no"} |`,
    `| Progress state changed | ${progressChanged ? "yes" : "no"} |`,
    `| Processed through | ${processedThrough || "—"} |`,
    "",
    "<details><summary>Configuration</summary>",
    "",
    "```text",
    ...configLines(config),
    "```",
    "</details>",
    "",
  ];
  if (filtered.length) {
    markdown.push(
      "### Return-filtered funds",
      "",
      ...filtered.map((result) => `- **${result.ticker}**: ${result.reason}`),
      "",
    );
  }
  if (failures.length) {
    markdown.push(
      "### Failures",
      "",
      ...failures.map((result) => `- **${result.ticker}**: ${result.reason}`),
      "",
    );
  }
  await appendFile(summaryPath, `${markdown.join("\n")}\n`);
}

// File defaults and explicit overrides, same mechanism as the sibling updaters:
// allowlisted scalar controls only, so GitHub Actions can resolve them without
// interpolating user input into bash. Precedence: config file < advanced JSON <
// nonblank inputs < environment (`ISHARES_<KEY>` wins over `<KEY>`; the legacy
// aliases ISHARES_LIMIT and HISTORICAL_PAGE_SIZE still work).
export const CONTROL_NAMES = [
  "MAX_FETCHES", "REQUEST_SLEEP", "AUM", "CONCURRENCY", "HOLDINGS_PAGE_SIZE", "HISTORY_PAGE_SIZE",
  "STORE_RAW_DOWNLOADS", "MAX_RETRIES", "TICKERS", "TER", "DIVIDEND_YIELD", "SEC_YIELD",
  ...["PERFORMANCE", "TOTAL_RETURN"].flatMap((prefix) =>
    RETURN_PERIODS.map((period) => `${prefix}_${period}`)),
  "VERBOSE", "USE_SYSTEM_CA",
] as const;
export type ControlName = (typeof CONTROL_NAMES)[number];
export const CONFIG_FILE_URL = new URL("./update-data.config.json", pathToFileURL(__filename).href);
const LEGACY_ALIASES: Record<string, string[]> = {
  MAX_FETCHES: ["ISHARES_LIMIT"],
  HISTORY_PAGE_SIZE: ["HISTORICAL_PAGE_SIZE"],
};

export function resolveControls(
  file: unknown = {},
  advanced: unknown = {},
  inputs: unknown = {},
  env: Record<string, string | undefined> = {},
): Record<string, string> {
  const result: Record<string, string> = {};
  const known = new Set<string>(CONTROL_NAMES);
  const apply = (value: unknown, skipEmpty = false): void => {
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      throw new Error("Configuration must be a JSON object");
    }
    for (const [key, raw] of Object.entries(value)) {
      if (!known.has(key)) throw new Error(`Unknown updater control: ${key}`);
      if (skipEmpty && (raw === "" || raw === undefined || raw === null)) continue;
      if (!["string", "number", "boolean"].includes(typeof raw)) {
        throw new Error(`${key}: expected string, number or boolean`);
      }
      const text = String(raw);
      if (/[\r\n\0]/.test(text)) throw new Error(`${key}: multiline/control characters are not allowed`);
      result[key] = text;
    }
  };
  apply(file);
  apply(advanced);
  apply(inputs, true);
  for (const key of CONTROL_NAMES) {
    const value = [`ISHARES_${key}`, key, ...(LEGACY_ALIASES[key] ?? [])]
      .map((name) => env[name])
      .find((candidate) => candidate !== undefined);
    if (value !== undefined) apply({ [key]: value });
  }
  for (const key of ["STORE_RAW_DOWNLOADS", "VERBOSE"]) {
    if (result[key] && !/^(0|1|true|false|yes|no|y|n|on|off)$/i.test(result[key])) {
      throw new Error(`${key}: expected boolean`);
    }
  }
  if (result.USE_SYSTEM_CA !== undefined) {
    const mode = result.USE_SYSTEM_CA.toLowerCase();
    if (!["auto", "true", "false"].includes(mode)) {
      throw new Error("USE_SYSTEM_CA: expected auto, true or false");
    }
    result.USE_SYSTEM_CA = mode;
  }
  readConfig(result); // validate integers, sleep and every min:max filter before any request or write
  return result;
}

export async function runtimeControls(
  env: Record<string, string | undefined> = process.env,
): Promise<Record<string, string>> {
  let file: unknown = {};
  try {
    file = JSON.parse(await readFile(CONFIG_FILE_URL, "utf8"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  return resolveControls(file, {}, {}, env);
}

export type RunSummary = { attempted: number; updated: number; unchanged: number; filtered: number; failed: number; newFunds: string[] };

export async function main(
  args: string[] = process.argv.slice(2),
  env: Record<string, string | undefined> = process.env,
): Promise<RunSummary | undefined> {
  if (wantsHelp(args)) {
    printHelp();
    return;
  }
  const startedAt = Date.now();
  const controls = await runtimeControls(env);
  if (controls.VERBOSE !== undefined && env === process.env) process.env.VERBOSE = controls.VERBOSE;
  installSystemCa(controls.USE_SYSTEM_CA ?? "auto");
  const config = readConfig(controls);
  outputPrintConfig("iShares", config);
  const waitForRequest = createRequestGate(config.requestSleepSeconds, config.concurrency);
  const previous = JSON.parse(
    (await old(new URL("index.json", ROOT))) || '{"funds":[]}',
  );
  const previousRows: IndexRow[] = Array.isArray(previous.funds) ? previous.funds : [];
  const previousFunds: Fund[] = previousRows.map(catalogFundFromRow);
  const previousByTicker = new Map(previousRows.map((row) => [row.ticker, row]));

  let discovered: Fund[] = [];
  let usedCatalogFallback = false;
  try {
    discovered = parseCatalog(
      await requestText(
        CATALOG_URL,
        "catalog",
        config,
        waitForRequest,
      ),
    );
  } catch (error) {
    usedCatalogFallback = true;
    logTag("catalog", `live discovery failed; using previous manifest: ${String(error)}`, console.warn);
    discovered = previousFunds;
  }
  if (!discovered.length) throw Error("catalog unavailable and no fallback");
  logTickerWidth = Math.max(4, ...discovered.map((fund) => fund.ticker.length));
  logTag("catalog", `${discovered.length} iShares ETFs (${usedCatalogFallback ? "previous api/ishares/index.json" : "iShares ETF product list"})`);

  const discoveredTickers = new Set(discovered.map((fund) => fund.ticker.toUpperCase()));
  // The live catalog (null when only the published feed is known): a catalog-only row it no longer lists is dropped, never retried.
  const live = usedCatalogFallback ? null : discovered.map((fund) => fund.ticker.toUpperCase());
  // Q27: a TICKERS entry outside the live catalog and the published funds (closed ones included) stops the run before any fund request
  assertKnownTickers(config.tickers.length ? config.tickers : null, knownTickers(live, previousRows), "the iShares catalog or published feed");

  const tickerOrder = new Map(config.tickers.map((ticker, index) => [ticker, index]));
  // Closed funds leave the queue before any request and before the MAX_FETCHES budget is spent.
  const catalogEligible = withoutClosedFunds(discovered
    .filter((fund) => catalogFilterReasons(fund, config, previousByTicker.get(fund.ticker)).length === 0)
    .sort((left, right) => {
      if (config.tickers.length) {
        return (tickerOrder.get(left.ticker) ?? Infinity) - (tickerOrder.get(right.ticker) ?? Infinity);
      }
      return left.ticker.localeCompare(right.ticker);
    }), (fund) => fund.ticker, CLOSED_FUNDS);
  const scope = updateScope(config);
  const progress = config.maxFetches ? await readUpdateProgress() : null;
  const lastProcessedTicker =
    progress && JSON.stringify(progress.scope) === JSON.stringify(scope)
      ? progress.lastProcessedTicker
      : "";
  const candidates = config.maxFetches
    ? selectUpdateBatch(catalogEligible, config.maxFetches, lastProcessedTicker)
    : catalogEligible;
  outputPrintFilter(catalogEligible.length, discovered.length, outputHasOutputFilters(config));
  const output = outputCreateReporter(ROOT, candidates.length);

  let deadlineHit = false;
  const outcomes = await mapWithConcurrency(
    candidates,
    config.concurrency,
    async (fund, index): Promise<UpdateResult> => {
      // No "start" line: a fund is visible exactly once, with its final status.
      const before = await output.before(fund.ticker);
      try {
        const result = await updateFund(fund, config, waitForRequest);
        await output.result(fund.ticker, before, result.status === "failed" ? "failed" : result.status === "filtered" ? "skipped" : undefined, result.reason, { portfolioId: fund.portfolioId, netAssets: fund.netAssets, trailingYield: fund.trailingYield });
        return result;
      } catch (error) {
        const result: UpdateResult = {
          ticker: fund.ticker,
          status: "failed",
          reason: String(error),
        };
        await output.result(fund.ticker, before, "failed", result.reason);
        return result;
      }
    },
    () => {
      if (Date.now() - startedAt < softDeadlineMs) return false;
      // reported once after the pool drains, so it never lands between fund lines
      deadlineHit = true;
      return true;
    },
  );
  const results = outcomes.filter((result): result is UpdateResult => result !== undefined);

  const resultByTicker = new Map(results.map((result) => [result.ticker, result]));
  const index: IndexRow[] = discovered.map((freshFund) => {
    const prior = previousByTicker.get(freshFund.ticker);
    const result = resultByTicker.get(freshFund.ticker);
    if (result?.indexRow) return result.indexRow;
    // Filters, MAX_FETCHES, a soft deadline and failures limit updates, not the
    // published catalog: a fund not refreshed keeps its complete previous row.
    if (prior?.metrics) return withYieldBasis(prior);
    // A newly discovered fund remains discoverable even when this run did not
    // fetch it (dataFile null, full metrics shape with null values).
    return buildCatalogRow(freshFund);
  });

  // A fund that vanished from the live catalog is removed (index row and
  // directory) only when a handful vanished: a partly parsed or truncated
  // catalog page must never delete funds, so then every previous row stays.
  // A closed fund is never pruned: its row and directory stay as published when the catalog drops it.
  const vanished = withoutStalePlaceholders(previousRows, live).filter((row) => !discoveredTickers.has(String(row.ticker).toUpperCase()));
  const missing = vanished.filter((row) => !closedFund(CLOSED_FUNDS, row.ticker));
  index.push(...vanished.filter((row) => closedFund(CLOSED_FUNDS, row.ticker)).map(withYieldBasis));
  const cleanupSafe =
    !usedCatalogFallback && missing.length <= Math.max(3, Math.floor(previousRows.length * 0.02));
  if (missing.length && !cleanupSafe) {
    logTag(
      "cleanup",
      `${missing.length} funds are missing from the catalog (${usedCatalogFallback ? "fallback" : "live"}): keeping their rows and directories`,
      console.warn,
    );
    index.push(...missing.map(withYieldBasis));
  }
  index.sort((left, right) => left.ticker.localeCompare(right.ticker));


  const legacyFilesChanged = await removeLegacyFundFiles();
  const orphanDirectoriesChanged = await removeOrphanFundDirectories(
    new Set(index.map((fund) => fund.ticker)),
    cleanupSafe,
  );
  const cleanupChanged = legacyFilesChanged || orphanDirectoriesChanged;

  // the 52-week range of every row from its published history pages (shared range-52w block); the swing, dividend and
  // benchmark metrics from the Yahoo daily chart of the funds this run refreshed, the others keep their published ones
  // (shared swing, dividends and benchmark blocks, one request: the dividend and benchmark metrics, the price ranges of
  // ranges.json (price-ranges block) and the candles of candles.json (candles block) read the swing chart, the SPY and QQQ charts are read once per run before any fund chart).
  // iShares has no Yahoo helper: the chart goes through requestText (request gate, retries, timeout) with a browser
  // User-Agent. After the soft deadline no chart is read, so the run stays inside the 30-minute job timeout
  const refreshed = results.filter((result) => result.indexRow && (result.status === "updated" || result.status === "unchanged")).map((result) => result.ticker);
  const chartFetch = (url: string, ticker: string) => requestText(url, ticker, config, waitForRequest, YAHOO_CHART_HEADERS);
  const benchmarks = deadlineHit ? {} : await benchmarkLoad(chartFetch, (ticker, error) => outputNote(`[ bench     ] ${ticker}: ${String(error)}; published ${ticker} benchmark metrics kept`));
  const candleRows = candlesTap(chartFetch);
  const rangeRows = priceRangesTap(candleRows.fetchChart);
  const dividendCharts = dividendsTap(rangeRows.fetchChart);
  const benchRows = benchmarkTap(dividendCharts.fetchChart, benchmarks);
  const funds = await withBenchmark(ROOT, await withDividends(ROOT, await withSwing(ROOT, await withRange52w(ROOT, markClosedFunds(index, CLOSED_FUNDS)), {
    fetchChart: benchRows.fetchChart,
    tickers: deadlineHit ? [] : refreshed, previous: previousRows, concurrency: config.concurrency,
    onError: (ticker, error) => outputNote(`[ swing     ] ${ticker}: ${String(error)}; published swing metrics kept`),
  }), {
    charts: dividendCharts.seen, previous: previousRows,
    onError: (ticker, error) => outputNote(`[ dividend  ] ${ticker}: ${String(error)}; published dividend metrics kept`),
  }), {
    rows: deadlineHit ? {} : benchRows.seen, previous: previousRows,
    onError: (ticker, error) => outputNote(`[ bench     ] ${ticker}: ${String(error)}; published benchmark metrics kept`),
  });
  await reportStaleNav(funds); // stale-nav block: a brand whose newest NAV date stands still is a warning in the run
  // Q28: a fund is announced on its first successful publish (a catalog-only row is not published), new catalog-only rows as pending
  const newFunds = newFundsLines(newFundsReport(previousRows, funds));
  for (const line of newFunds) console.log(line);
  if (newFunds.length && env.GITHUB_STEP_SUMMARY) await appendFile(env.GITHUB_STEP_SUMMARY, `### NEW FUNDS\n\n${newFunds.join("\n")}\n`);
  const stable = {
    source: FEED_SOURCE,
    counts: feedCounts(funds),
    funds,
  };
  const priorStable = { ...previous };
  delete priorStable.generatedAt;
  const dataChanged = results.some((result) => result.changed) || cleanupChanged;
  const manifestChanged = JSON.stringify(priorStable) !== JSON.stringify(stable);
  const next = {
    generatedAt:
      dataChanged || manifestChanged || !previous.generatedAt
        ? new Date().toISOString().replace(/\.\d{3}Z$/, "Z")
        : previous.generatedAt,
    ...stable,
  };
  const indexChanged = await put(
    new URL("index.json", ROOT),
    feedJson(next),
  );
  await writePriceRanges(ROOT, funds, { rows: deadlineHit ? {} : rangeRows.seen, onError: (ticker, error) => outputNote(`[ ranges    ] ${ticker}: ${String(error)}; published price ranges kept`) });
  await writeCandles(ROOT, funds, { rows: deadlineHit ? {} : candleRows.seen, onError: (ticker, error) => outputNote(`[ candles   ] ${ticker}: ${String(error)}; published candles kept`) });

  let progressChanged = false;
  let processedThrough = "";
  const lastDone = outcomes.reduce((found, result, position) => (result ? position : found), -1);
  processedThrough = lastDone >= 0 ? candidates[lastDone].ticker : "";
  if (config.maxFetches && processedThrough) {
    progressChanged = await put(
      UPDATE_STATE,
      feedJson({
        version: 1,
        scope,
        lastProcessedTicker: processedThrough,
      } satisfies UpdateProgress),
    );
    logTag(
      "progress",
      `lastProcessed=${processedThrough} stateChanged=${progressChanged}`,
    );
  }

  const count = (status: UpdateResult["status"]) =>
    results.filter((result) => result.status === status).length;
  if (deadlineHit) logTag("deadline", `soft deadline of ${Math.round(softDeadlineMs / 60_000)} min reached: no new funds, writing the index`);
  console.log(output.summary(startedAt));
  console.log(outputCounts(stable.counts.funds, stable.counts.holdings, stable.counts.history));
  await writeSummary(
    config,
    discovered.length,
    candidates.length,
    results,
    indexChanged,
    progressChanged,
    processedThrough,
  );
  return {
    attempted: results.length,
    updated: count("updated"),
    unchanged: count("unchanged"),
    filtered: count("filtered"),
    failed: count("failed"),
    newFunds,
  };
}

if (require.main === module) {
  main().then((summary) => {
    // Every attempted fund failed: the run produced nothing, so it must not look green.
    if (summary && summary.failed > 0 && summary.updated + summary.unchanged === 0) process.exitCode = 1;
  }).catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}

/**
 * The holdings sheet has its own guard; the other worksheets of the same download must not wipe published data either.
 * A Historical sheet without rows, a Performance sheet without one monthly return or a Distributions sheet without rows,
 * where the published meta.json has them, is a renamed or broken worksheet: the fund keeps its previous complete state
 * (history pages, official returns, distribution rows) and is reported failed. A fund that never published them passes.
 */
export function worksheetsProblem(
  prior: { history?: { totalRows?: unknown }; officialReturns?: { asOfDate?: unknown }; distributions?: { rows?: unknown } } | null | undefined,
  fresh: { historyRows: number; returnsAsOf: string; distributionRows: number },
): string | null {
  const publishedHistory = Number(prior?.history?.totalRows) || 0;
  if (publishedHistory > 0 && fresh.historyRows === 0) return `Historical worksheet is missing or empty but ${publishedHistory} rows are published`;
  const publishedReturns = prior?.officialReturns?.asOfDate;
  if (typeof publishedReturns === "string" && publishedReturns && !fresh.returnsAsOf) return `Performance worksheet has no monthly returns but returns as of ${publishedReturns} are published`;
  const publishedDistributions = Array.isArray(prior?.distributions?.rows) ? (prior?.distributions?.rows as unknown[]).length : 0;
  if (publishedDistributions > 0 && fresh.distributionRows === 0) return `Distributions worksheet is missing or empty but ${publishedDistributions} rows are published`;
  return null;
}

// <holdings-guard> shared block of .claude/tools/etfs/etf-std/holdings-guard.block.ts, applied by apply-holdings-guard.ts: never edit it in one repo
/**
 * Sanity check of a fund's new holdings before they replace the published ones. Returns why they must be rejected
 * (the caller then keeps the fund's previous state and reports it as failed), or null when they may be written.
 * An empty sheet passes only when nothing was published before. Otherwise a Name and a weight column (Weight,
 * Weight (%) or Market Weight) are required, >= 80% of the rows carry a numeric weight, the weights add up to
 * 50..150 and the sheet keeps >= 50% of the previously published rows. `relax` switches off the checks a fund
 * legitimately fails: 'numeric' and 'sum' (geared, inverse, futures, look-through, top-N lists) and 'count'. No relax lets
 * a sheet without a single numeric weight replace a published sheet that had numeric weights (`previousWeights`: how many
 * rows of the published sheet carry a numeric weight, see holdingsWeightCount, which counts them only when they are at least
 * half of its rows; open-items etfs Q24, review B6).
 * Rows are arrays in header order or objects keyed by the header text. A fund in the brand's CLOSED_FUNDS never reaches the guard.
 */
export function holdingsGuard(headers: ReadonlyArray<string>, rows: ReadonlyArray<unknown>, previousRows: number | null | undefined, relax: ReadonlyArray<string> = [], previousWeights: number | null = null): string | null {
  const previous = Number(previousRows) > 0 ? Number(previousRows) : 0;
  if (!rows.length) return previous ? `no holdings rows (${previous} published)` : null;
  const names = headers.map((header) => String(header).trim().toLowerCase());
  const nameAt = names.indexOf('name');
  let weightAt = names.indexOf('weight');
  if (weightAt < 0) weightAt = names.indexOf('weight (%)');
  if (weightAt < 0) weightAt = names.indexOf('market weight');
  if (nameAt < 0 || weightAt < 0) return `no ${nameAt < 0 ? 'Name' : 'weight'} column (headers: ${headers.join(', ') || 'none'})`;
  const weights = holdingsGuardWeights(headers, rows, weightAt);
  const numeric = weights.count;
  const sum = weights.sum;
  if (numeric === 0 && Number(previousWeights) > 0) return `no row has a numeric weight, the published sheet had ${Number(previousWeights)}`;
  if (relax.indexOf('numeric') < 0 && numeric < rows.length * 0.8) return `only ${numeric} of ${rows.length} rows have a numeric weight`;
  if (relax.indexOf('sum') < 0 && (sum < 50 || sum > 150)) return `weights add up to ${sum.toFixed(2)}, outside 50..150`;
  if (relax.indexOf('count') < 0 && previous && rows.length < previous * 0.5) return `${rows.length} rows, less than half of the ${previous} published`;
  return null;
}

/**
 * How many rows carry a numeric weight (Weight, Weight (%) or Market Weight column): pass it for the published sheet as
 * holdingsGuard's previousWeights. 0 without such a column and when fewer than half of the rows carry one: a stray weight in a
 * sheet that has none by design (ProShares IQMM, a money market fund: 1 of 13 rows, failed every run from 2026-10-28; review
 * B6) is no weighted sheet the next one must match.
 */
export function holdingsWeightCount(headers: ReadonlyArray<string>, rows: ReadonlyArray<unknown>): number {
  const names = headers.map((header) => String(header).trim().toLowerCase());
  let weightAt = names.indexOf('weight');
  if (weightAt < 0) weightAt = names.indexOf('weight (%)');
  if (weightAt < 0) weightAt = names.indexOf('market weight');
  const count = weightAt < 0 ? 0 : holdingsGuardWeights(headers, rows, weightAt).count;
  return count * 2 >= rows.length ? count : 0;
}

/** Count and sum of the numeric weights in column weightAt; rows are arrays in header order or objects keyed by the header text. */
function holdingsGuardWeights(headers: ReadonlyArray<string>, rows: ReadonlyArray<unknown>, weightAt: number): { count: number; sum: number } {
  let count = 0;
  let sum = 0;
  for (let i = 0; i < rows.length; i++) {
    const row: any = rows[i];
    const weight = holdingsGuardNumber(Array.isArray(row) ? row[weightAt] : row && typeof row === 'object' ? row[headers[weightAt]] : undefined);
    if (weight !== null) {
      count++;
      sum += weight;
    }
  }
  return { count, sum };
}

/** A weight cell as a number: %, $, commas and spaces are ignored, (x) is negative; null when it is no plain number (a zero-width character inside counts as broken). */
function holdingsGuardNumber(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  let text = String(value === null || value === undefined ? '' : value).replace(/[ \t ,%$]/g, '').replace(/−/g, '-');
  const negative = /^\(.*\)$/.test(text);
  if (negative) text = text.slice(1, -1);
  if (!/^[-+]?(\d+\.?\d*|\.\d+)(e[-+]?\d+)?$/i.test(text)) return null;
  return negative ? -Number(text) : Number(text);
}

/** A fund its issuer closed (liquidated, delisted or merged away), confirmed from an official source: an SEC filing or the issuer's notice. */
export type ClosedFund = { ticker: string; closed: string; source: string };

/**
 * The brand's CLOSED_FUNDS entry for a ticker, or null. A closed fund is never fetched, never guarded and never reported failed: it keeps
 * its last published data and its index row carries `status: 'closed'`, `closedDate` and `closedSource`. A malformed entry throws, so a
 * typo (no ISO date, no https source) never ships.
 */
export function closedFund(list: ReadonlyArray<ClosedFund>, ticker: unknown): ClosedFund | null {
  const wanted = String(ticker === null || ticker === undefined ? '' : ticker).trim().toUpperCase();
  let found: ClosedFund | null = null;
  for (let i = 0; i < list.length; i++) {
    const fund = list[i];
    if (!/^[A-Z0-9][A-Z0-9.-]{0,9}$/.test(fund.ticker) || !/^\d{4}-\d{2}-\d{2}$/.test(fund.closed) || !/^https:\/\/\S+$/.test(fund.source)) throw new Error(`CLOSED_FUNDS: ${fund.ticker} needs an upper-case ticker, an ISO closing date and an https source`);
    if (fund.ticker === wanted) found = fund;
  }
  return found;
}

/** The index rows with every closed fund marked (`status: 'closed'`, `closedDate`, `closedSource`); other rows are returned as they are. */
export function markClosedFunds<T extends object>(rows: ReadonlyArray<T>, list: ReadonlyArray<ClosedFund>): T[] {
  return rows.map((row) => {
    const fund = closedFund(list, (row as { ticker?: unknown }).ticker);
    return fund ? ({ ...row, status: 'closed', closedDate: fund.closed, closedSource: fund.source } as T) : row;
  });
}

/** A run's queue without the closed funds, which are named once in the log: they are neither fetched nor counted as failed. */
export function withoutClosedFunds<T>(queue: ReadonlyArray<T>, tickerOf: (item: T) => string, list: ReadonlyArray<ClosedFund>): T[] {
  const closed: string[] = [];
  const open: T[] = [];
  for (let i = 0; i < queue.length; i++) {
    if (closedFund(list, tickerOf(queue[i]))) closed.push(tickerOf(queue[i]));
    else open.push(queue[i]);
  }
  if (closed.length) console.log(`[ closed    ] ${closed.join(', ')}: closed by the issuer, published data kept`);
  return open;
}
// </holdings-guard>

// <calendar-dates> shared block of .claude/tools/etfs/etf-std/calendar-dates.block.ts, applied by apply-block.ts: never edit it in one repo
/**
 * A calendar date as ISO `YYYY-MM-DD`, or null. Pure text work, never `Date.parse` or local getters, so a run in Tokyo
 * publishes the same day as CI (open-items etfs ETF-H4). Accepts ISO (`2026-10-24`, with a time the date part is kept as
 * written), `2026/10/24`, U.S. `10/24/2026` and `10-24-26` (two-digit years up to 69 are 20xx), month names in either order
 * (`Oct 24, 2026`, `October 24 2026`, `Sept. 30, 2026`, `24 Oct 2026`, `24-Oct-26`), an optional weekday or `as of` in front.
 * A day that does not exist (`02/30/2026`) is null.
 */
export function calendarIso(value: unknown): string | null {
  const text = String(value === null || value === undefined ? '' : value).replace(/[\s ]+/g, ' ').trim()
    .replace(/^as of:? /i, '').replace(/^(mon|tue|wed|thu|fri|sat|sun)[a-z]*\.?,? /i, '');
  const year = (raw: string): number => (raw.length === 2 ? (Number(raw) <= 69 ? 2000 : 1900) + Number(raw) : Number(raw));
  const month = (raw: string): number => {
    const word = raw.toLowerCase();
    const names = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
    for (let i = 0; i < names.length; i++) if (word.length >= 3 && names[i].indexOf(word) === 0) return i + 1;
    return 0;
  };
  let y = 0, m = 0, d = 0, match: RegExpExecArray | null;
  if ((match = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T ].*)?$/.exec(text)) || (match = /^(\d{4})\/(\d{1,2})\/(\d{1,2})$/.exec(text))) {
    y = Number(match[1]); m = Number(match[2]); d = Number(match[3]);
  } else if ((match = /^(\d{1,2})[/-](\d{1,2})[/-](\d{4}|\d{2})$/.exec(text))) {
    y = year(match[3]); m = Number(match[1]); d = Number(match[2]);
  } else if ((match = /^([A-Za-z]{3,9})\.? (\d{1,2})(?:st|nd|rd|th)?,? (\d{4})$/.exec(text))) {
    y = Number(match[3]); m = month(match[1]); d = Number(match[2]);
  } else if ((match = /^(\d{1,2})(?:st|nd|rd|th)?[ -]([A-Za-z]{3,9})\.?,?[ -](\d{4}|\d{2})$/.exec(text))) {
    y = year(match[3]); m = month(match[2]); d = Number(match[1]);
  } else {
    return null;
  }
  const days = [31, y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  if (y < 1900 || y > 2999 || m < 1 || m > 12 || d < 1 || d > days[m - 1]) return null;
  return `${y}-${m < 10 ? '0' : ''}${m}-${d < 10 ? '0' : ''}${d}`;
}

/**
 * Is the fund at least `years` old on `asOf`? Calendar anniversary, inclusive: a fund started 2025-10-24 is one year old on
 * 2026-10-24 (a 29 February start on 1 March). Unknown or unreadable dates answer true, so a value is never dropped for want
 * of a date. The shared "younger than one year" rule: since-inception returns are annualized only from one year on.
 */
export function fundAgeAtLeast(inception: unknown, asOf: unknown, years: number): boolean {
  const start = calendarIso(inception), end = calendarIso(asOf);
  if (!start || !end) return true;
  return end >= `${Number(start.slice(0, 4)) + years}${start.slice(4)}`;
}

/**
 * The returns with every horizon the fund is too young for set to null: `horizons` maps a key of `returns` to the years it
 * needs (`{ yr1: 1, cagr3y: 3, siAnn: 1 }`). Keys that are absent or already null stay as they are; the object is copied.
 */
export function withoutYoungReturns<T extends object>(returns: T, inception: unknown, asOf: unknown, horizons: Record<string, number>): T {
  const out: Record<string, unknown> = { ...(returns as Record<string, unknown>) };
  const keys = Object.keys(horizons);
  for (let i = 0; i < keys.length; i++) {
    if (out[keys[i]] !== undefined && out[keys[i]] !== null && !fundAgeAtLeast(inception, asOf, horizons[keys[i]])) out[keys[i]] = null;
  }
  return out as T;
}
// </calendar-dates>

// <fund-selection> shared block of .claude/tools/etfs/etf-std/fund-selection.block.ts, applied by apply-block.ts: never edit it in one repo
/** An index row as far as these helpers read it: the ticker and whether it has published data (`dataFile`, null for a catalog-only row). */
export type FundSelectionRow = { ticker?: unknown; dataFile?: unknown };

function fundSelectionTicker(row: FundSelectionRow): string {
  return String(row.ticker === null || row.ticker === undefined ? '' : row.ticker).trim().toUpperCase();
}

/**
 * The tickers a TICKERS entry may name: the live catalog plus every fund with published data (closed funds included). When
 * the live catalog could not be read (`live` null) every previous index row counts, since nothing tells a real catalog-only
 * row from a stale one. A catalog-only row from an earlier mistyped TICKERS run is therefore not "known" (open-items etfs Q27).
 */
export function knownTickers(live: ReadonlyArray<string> | null, previous: ReadonlyArray<FundSelectionRow>): string[] {
  const out: string[] = [];
  const add = (ticker: string): void => { if (ticker && out.indexOf(ticker) < 0) out.push(ticker); };
  if (live) for (let i = 0; i < live.length; i++) add(String(live[i]).trim().toUpperCase());
  for (let i = 0; i < previous.length; i++) if (!live || previous[i].dataFile) add(fundSelectionTicker(previous[i]));
  return out;
}

/** Throws before any fund request when TICKERS names a fund outside `known` (see knownTickers): a clear error, nothing fetched or written. */
export function assertKnownTickers(selected: ReadonlyArray<string> | null, known: ReadonlyArray<string>, where: string): void {
  const unknown = (selected || []).map((ticker) => String(ticker).trim().toUpperCase()).filter((ticker) => ticker && known.indexOf(ticker) < 0);
  if (unknown.length) throw new Error(`TICKERS: ${unknown.join(', ')} not in ${where}; nothing was fetched or written`);
}

/**
 * The index rows without stale catalog-only rows: a row with no published data whose ticker the live catalog no longer lists
 * (an earlier mistyped TICKERS entry, a fund withdrawn before launch). Rows with data always stay; nothing is dropped when the
 * live catalog could not be read (`live` null).
 */
export function withoutStalePlaceholders<T extends FundSelectionRow>(rows: ReadonlyArray<T>, live: ReadonlyArray<string> | null): T[] {
  if (!live) return rows.slice();
  const listed = live.map((ticker) => String(ticker).trim().toUpperCase());
  return rows.filter((row) => Boolean(row.dataFile) || listed.indexOf(fundSelectionTicker(row)) >= 0);
}

/**
 * New funds of a run (open-items etfs Q28): `published` - first published in this run (the previous index had no row for it,
 * or only a catalog-only one), so a fund whose first read failed is announced when it finally succeeds; `pending` - new in the
 * catalog this run but not published yet. Nothing is reported on a first run (empty previous index).
 */
export function newFundsReport(previous: ReadonlyArray<FundSelectionRow>, next: ReadonlyArray<FundSelectionRow>): { published: string[]; pending: string[] } {
  const report = { published: [] as string[], pending: [] as string[] };
  if (!previous.length) return report;
  const before = new Map<string, boolean>();
  for (let i = 0; i < previous.length; i++) before.set(fundSelectionTicker(previous[i]), Boolean(previous[i].dataFile));
  for (let i = 0; i < next.length; i++) {
    const ticker = fundSelectionTicker(next[i]);
    if (!ticker || before.get(ticker)) continue;
    if (next[i].dataFile) report.published.push(ticker);
    else if (!before.has(ticker)) report.pending.push(ticker);
  }
  report.published.sort();
  report.pending.sort();
  return report;
}

/** The log and step-summary lines of a newFundsReport: `NEW FUNDS: A, B` and `NEW FUNDS (not published yet): C`; none when empty. */
export function newFundsLines(report: { published: ReadonlyArray<string>; pending: ReadonlyArray<string> }): string[] {
  const lines: string[] = [];
  if (report.published.length) lines.push(`NEW FUNDS: ${report.published.join(', ')}`);
  if (report.pending.length) lines.push(`NEW FUNDS (not published yet): ${report.pending.join(', ')}`);
  return lines;
}
// </fund-selection>

// <range-52w> shared block of .claude/tools/etfs/etf-std/range-52w.block.ts, applied by apply-block.ts: never edit it in one repo
export type Range52w = {
  week52Low: number | null; week52High: number | null; range52w: number | null; range52wClose: number | null; range52wAsOf: string | null;
  range52wSince: string | null; range52wBasis: string | null;
};

/**
 * The price columns of a history sheet, tried in this order: the market close first, NAV only when no market price is
 * published. A function, not a const: the block sits at the end of update-data.ts, after the top-level `await main()`.
 */
export function range52wColumns(): string[] {
  return ['Close', 'Market Price', 'NAV', 'NAV per Share'];
}

/** The split-adjusted 1Y range of one fund in ranges.json (price-ranges block) */
export type Range52wAdjusted = { asOf: string; close: number; low: number; high: number };

/** The 1Y window of `ticker` in a parsed ranges.json; null without the file, the entry or a full year of bars */
export function range52wAdjusted(doc: unknown, ticker: unknown): Range52wAdjusted | null {
  const file = doc && typeof doc === 'object' ? (doc as { windows?: unknown; ranges?: unknown }) : {};
  const at = Array.isArray(file.windows) ? file.windows.indexOf('1Y') : -1;
  const ranges = file.ranges && typeof file.ranges === 'object' ? (file.ranges as Record<string, unknown>) : {};
  const entry = typeof ticker === 'string' && Object.prototype.hasOwnProperty.call(ranges, ticker) ? (ranges[ticker] as Record<string, unknown> | null) : null;
  if (at < 0 || !entry || !Array.isArray(entry.low) || !Array.isArray(entry.high)) return null;
  const asOf = calendarIso(entry.asOf), close = entry.close, low: unknown = entry.low[at], high: unknown = entry.high[at];
  if (!asOf || typeof close !== 'number' || typeof low !== 'number' || typeof high !== 'number' || !(close > 0 && low > 0 && high >= low)) return null;
  return { asOf, close, low, high };
}

/** The seven `metrics` keys of the 52-week range, all null: a catalog-only row and a fund without history carry this. */
export function range52wEmpty(): Range52w {
  return { week52Low: null, week52High: null, range52w: null, range52wClose: null, range52wAsOf: null, range52wSince: null, range52wBasis: null };
}

/**
 * The 52-week range from the closes of a fund's published history sheet (owner, 2026-10-29: closes, not intraday highs and
 * lows; no extra requests). `headers` are the sheet headers, `rows` objects keyed by header or arrays in header order.
 * - Price column: the first of range52wColumns() with at least two numeric values (`$1,234.50` reads as 1234.5); the date
 *   column is `Date`, else `As Of`, else the first header. Dates go through calendarIso, so every published format works
 * - Window: the last dated close and every close up to 52 weeks (364 days) before it. `week52Low` and `week52High` are the
 *   lowest and highest close of the window, `range52w` the position of the last close between them in percent
 *   (0 = at the low, 100 = at the high, 2 decimals). The last close is part of the window, so it never falls outside;
 *   `range52wClose` and `range52wAsOf` are that close and its date (it can differ from the row's closePrice source)
 * - A fund with less than 52 weeks of history gets the range since its first published close, and `range52wSince` names
 *   that date (owner: "alternative" - the range since launch with a note); a full window has `range52wSince: null`
 * - `range52wBasis` names the column used. Fewer than two closes give range52wEmpty(); a flat window (high = low) keeps
 *   low and high but `range52w: null`, never a made-up 0 or 50
 * - Splits (review B-7, IWF 4 for 1 in October 2025): a provider history keeps the prices before a split as they were, so
 *   the window mixes two scales. `adjusted` is the split-adjusted 1Y range of ranges.json (range52wAdjusted); it is asked
 *   only when two neighbour closes of the window differ 1.4 times or more. The same low and high there (within 1.2 times):
 *   a real price move, the history stays. Else its close is on the scale of the last close and at most 14 days away: the
 *   whole range, close and date come from it (basis `Close`). Else (no entry, a fund under a year old, or on the split day
 *   an entry from before the split): a jump of more than 3 times leaves the days on the scale of the last close
 *   (onOneScale, review B-21) and `range52wSince` names the first of them; a jump of 1.8 times or more that is still there
 *   (a split of 2 for 1 and up) makes low, high and position null, never a mix, and the close and its date stay; a
 *   smaller one is left as a real move (young leveraged funds)
 */
export function range52wMetrics(headers: string[], rows: unknown[], adjusted?: Range52wAdjusted | null): Range52w {
  const list = Array.isArray(headers) ? headers.map((h) => String(h)) : [];
  const dateHeader = list.indexOf('Date') >= 0 ? 'Date' : list.indexOf('As Of') >= 0 ? 'As Of' : list[0];
  const cell = (row: unknown, header: string): unknown => {
    if (Array.isArray(row)) return row[list.indexOf(header)];
    return row && typeof row === 'object' ? (row as Record<string, unknown>)[header] : undefined;
  };
  const price = (value: unknown): number | null => {
    if (typeof value === 'number') return Number.isFinite(value) && value > 0 ? value : null;
    const text = String(value === null || value === undefined ? '' : value).replace(/[$,\s]/g, '');
    if (!/^\d+(\.\d+)?$/.test(text)) return null;
    const number = Number(text);
    return number > 0 ? number : null;
  };
  const all = Array.isArray(rows) ? rows : [], columns = range52wColumns();
  for (let c = 0; c < columns.length; c++) {
    const column = columns[c];
    if (list.indexOf(column) < 0 || !dateHeader) continue;
    const points: Array<{ date: string; close: number }> = [];
    for (let i = 0; i < all.length; i++) {
      const date = calendarIso(cell(all[i], dateHeader)), close = price(cell(all[i], column));
      if (date && close !== null) points.push({ date, close });
    }
    if (points.length < 2) continue;
    points.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
    const last = points[points.length - 1];
    const end = Date.UTC(Number(last.date.slice(0, 4)), Number(last.date.slice(5, 7)) - 1, Number(last.date.slice(8, 10)));
    const start = new Date(end - 364 * 86400000).toISOString().slice(0, 10);
    let window = points.filter((p) => p.date >= start);
    if (window.length < 2) continue;
    let low = 0, high = 0, jump = 1, since = points[0].date > start ? points[0].date : null;
    const round = (value: number, digits: number): number => Number(value.toFixed(digits));
    const apart = (a: number, b: number): number => Math.max(a, b) / Math.min(a, b);
    const measure = (): void => {
      low = high = window[0].close;
      jump = 1;
      for (let i = 1; i < window.length; i++) {
        low = Math.min(low, window[i].close); high = Math.max(high, window[i].close);
        jump = Math.max(jump, apart(window[i].close, window[i - 1].close));
      }
    };
    measure();
    if (jump >= 1.4 && !(adjusted && apart(low, adjusted.low) < 1.2 && apart(high, adjusted.high) < 1.2)) {
      const usable = adjusted && apart(last.close, adjusted.close) < 1.2 && Math.abs(Date.parse(`${adjusted.asOf}T00:00:00Z`) - end) <= 14 * 86400000 ? adjusted : null;
      const kept = !usable && jump > 3 ? onOneScale(points) : [];
      if (kept.length > 1) {
        window = kept.filter((p) => p.date >= start);
        since = kept[0].date > start ? kept[0].date : null;
        measure();
      }
      if (!usable && jump >= 1.8) return { ...range52wEmpty(), range52wClose: round(last.close, 4), range52wAsOf: last.date, range52wBasis: column };
      if (usable) return {
        week52Low: usable.low, week52High: usable.high,
        range52w: usable.high > usable.low ? round(((usable.close - usable.low) / (usable.high - usable.low)) * 100, 2) : null,
        range52wClose: usable.close, range52wAsOf: usable.asOf, range52wSince: null, range52wBasis: 'Close',
      };
    }
    return {
      week52Low: round(low, 4), week52High: round(high, 4),
      range52w: high > low ? round(((last.close - low) / (high - low)) * 100, 2) : null, range52wClose: round(last.close, 4), range52wAsOf: last.date,
      range52wSince: since,
      range52wBasis: column,
    };
  }
  return range52wEmpty();
}
/**
 * The index rows with the five 52-week keys in every `metrics`, computed from each fund's published history pages
 * (`funds/<T>/history/*.json` under `feedRoot`, the folder of index.json). Call it on the final rows right before
 * index.json is written: updated, unchanged and kept funds all get the range of the history they publish, a row without
 * `dataFile` or without history pages gets range52wEmpty(). A row without a `metrics` object is left as it is. The seven
 * keys go in front of `returnsBasis` and `performanceAsOf`, so those two stay the last keys of `metrics`. The published
 * ranges.json of `feedRoot` (written by the run before, writePriceRanges comes later) settles a split inside the window.
 */
export async function withRange52w<T>(feedRoot: URL | string, funds: T[]): Promise<T[]> {
  const fs = await import('node:fs/promises');
  const { pathToFileURL } = await import('node:url');
  const root = feedRoot instanceof URL ? new URL(feedRoot.href.replace(/\/?$/, '/')) : new URL(pathToFileURL(String(feedRoot).replace(/\/?$/, '/')).href); // global URL, also with older @types/node (Amplify)
  const adjusted: unknown = await fs.readFile(new URL('ranges.json', root), 'utf8').then((text) => JSON.parse(text)).catch(() => null);
  const out: T[] = [];
  for (const fund of Array.isArray(funds) ? funds : []) {
    const row = fund as unknown as Record<string, unknown>;
    if (!row || typeof row !== 'object' || !row.metrics || typeof row.metrics !== 'object') { out.push(fund); continue; }
    let range = range52wEmpty();
    const dataFile = typeof row.dataFile === 'string' ? row.dataFile : '';
    if (dataFile) {
      const dir = new URL(`${dataFile.replace(/^\.\//, '').replace(/[^/]*$/, '')}history/`, root);
      const names = (await fs.readdir(dir).catch(() => [] as string[])).filter((name) => /\.json$/.test(name)).sort();
      let headers: string[] = [];
      const rows: unknown[] = [];
      for (const name of names) {
        const page = await fs.readFile(new URL(name, dir), 'utf8').then((text) => JSON.parse(text)).catch(() => null);
        if (!page || !Array.isArray(page.rows)) continue;
        if (!headers.length && Array.isArray(page.headers)) headers = page.headers;
        for (const item of page.rows) rows.push(item);
      }
      range = range52wMetrics(headers, rows, range52wAdjusted(adjusted, row.ticker));
    }
    // the range keys go in front of returnsBasis and performanceAsOf, which stay the last two keys (metrics contract)
    const metrics: Record<string, unknown> = {}, old = row.metrics as Record<string, unknown>, tail = ['returnsBasis', 'performanceAsOf'];
    for (const key of Object.keys(old)) if (tail.indexOf(key) < 0 && !(key in range)) metrics[key] = old[key];
    Object.assign(metrics, range);
    for (const key of tail) if (key in old) metrics[key] = old[key];
    out.push({ ...row, metrics } as unknown as T);
  }
  return out;
}
// </range-52w>

// <swing> shared block of .claude/tools/etfs/etf-std/swing.block.ts, applied by apply-block.ts: never edit it in one repo
// The formulas are those of investments/Stocks/scripts/metrics/swing.ts (screener plan 1.5 and 1.6), rewritten without
// top-level consts: the block sits after the top-level `await main()` of update-data.ts, so a const would not exist yet
// while main() runs. etf-std/blocks.test.ts runs both on one price set and expects identical output.
export type SwingDay = { date: string; close: number };

export type SwingMetrics = {
  athPrice: number | null; // highest close of the series
  athDate: string | null; // date of that close (the earliest one on a tie)
  athBasis: string | null; // which history the ATH covers: `daily closes since <first date>`
  pctFromAth: number | null; // (price / athPrice - 1) × 100
  volatility1y: number | null; // sample stdev of the last 252 daily log returns × √252 × 100
  sigmaFromMean60d: number | null; // (price - mean of the last 60 closes) / sample stdev of those closes
  high60d: number | null; // highest of the last 60 closes
  low60d: number | null; // lowest of the last 60 closes
};

/** The nine swing keys of an index row's `metrics`: pctFrom52wHigh plus SwingMetrics */
export type SwingRow = { pctFrom52wHigh: number | null } & SwingMetrics;

/** Sessions in a trading year: volatility1y uses this many daily returns (one more close) */
export function swingYearSessions(): number {
  return 252;
}

/** Closes behind sigmaFromMean60d, high60d and low60d */
export function swingWindow(): number {
  return 60;
}

function swingRoundTo(value: number, digits: number): number | null {
  if (!Number.isFinite(value)) return null;
  const f = Math.pow(10, digits);
  return Math.round(value * f) / f;
}

function swingIsPositive(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

/** Sample standard deviation (n - 1); null below 2 values or when every value is equal */
export function sampleStdev(values: number[]): number | null {
  if (values.length < 2) return null;
  let sum = 0;
  for (let i = 0; i < values.length; i += 1) sum += values[i];
  const mean = sum / values.length;
  let squares = 0;
  for (let i = 0; i < values.length; i += 1) squares += (values[i] - mean) * (values[i] - mean);
  const sd = Math.sqrt(squares / (values.length - 1));
  return sd > 0 && Number.isFinite(sd) ? sd : null;
}

/** (price / reference - 1) × 100, 2 decimals; null when a value is missing or not positive */
export function pctFrom(price: unknown, reference: unknown): number | null {
  return swingIsPositive(price) && swingIsPositive(reference) ? swingRoundTo((price / reference - 1) * 100, 2) : null;
}

/** pctFrom52wHigh = (price / week52High - 1) × 100 */
export function pctFrom52wHigh(price: unknown, week52High: unknown): number | null {
  return pctFrom(price, week52High);
}

/** Highest close and its first date; null for an empty series */
export function allTimeHigh(days: SwingDay[]): { price: number; date: string } | null {
  let best: SwingDay | null = null;
  for (let i = 0; i < days.length; i += 1) if (swingIsPositive(days[i].close) && (!best || days[i].close > best.close)) best = days[i];
  return best ? { price: best.close, date: best.date } : null;
}

/** Annualized volatility in percent from the last 252 daily log returns (253 closes); null with fewer closes */
export function volatility1y(closes: number[]): number | null {
  const sessions = swingYearSessions();
  if (closes.length < sessions + 1) return null;
  const tail = closes.slice(closes.length - sessions - 1);
  const returns: number[] = [];
  for (let i = 1; i < tail.length; i += 1) {
    if (!swingIsPositive(tail[i]) || !swingIsPositive(tail[i - 1])) return null;
    returns.push(Math.log(tail[i] / tail[i - 1]));
  }
  const sd = sampleStdev(returns);
  return sd === null ? null : swingRoundTo(sd * Math.sqrt(sessions) * 100, 2);
}

/** Distance of the price from the mean of the last 60 closes in sample standard deviations; null with fewer closes or no spread */
export function sigmaFromMean(price: unknown, closes: number[], window?: number): number | null {
  const size = window === undefined ? swingWindow() : window;
  if (!swingIsPositive(price) || closes.length < size) return null;
  const tail = closes.slice(closes.length - size);
  const sd = sampleStdev(tail);
  if (sd === null) return null;
  let sum = 0;
  for (let i = 0; i < tail.length; i += 1) sum += tail[i];
  return swingRoundTo((price - sum / tail.length) / sd, 2);
}

/** Every swing metric of one security. `price` is the last price (the last close when the quote has none) */
export function swingMetrics(days: SwingDay[], price: unknown): SwingMetrics {
  const closes = days.map((d) => d.close);
  const ath = allTimeHigh(days);
  const size = swingWindow();
  const tail = closes.length >= size ? closes.slice(closes.length - size) : [];
  return {
    athPrice: ath ? swingRoundTo(ath.price, 4) : null,
    athDate: ath ? ath.date : null,
    athBasis: ath ? `daily closes since ${days[0].date}` : null,
    pctFromAth: ath ? pctFrom(price, ath.price) : null,
    volatility1y: volatility1y(closes),
    sigmaFromMean60d: sigmaFromMean(price, closes),
    high60d: tail.length ? swingRoundTo(Math.max.apply(null, tail), 4) : null,
    low60d: tail.length ? swingRoundTo(Math.min.apply(null, tail), 4) : null,
  };
}

/** The nine swing keys, all null: a catalog-only row, a fund without a close series and a too short series carry this. */
export function swingEmpty(): SwingRow {
  return { pctFrom52wHigh: null, athPrice: null, athDate: null, athBasis: null, pctFromAth: null, volatility1y: null, sigmaFromMean60d: null, high60d: null, low60d: null };
}

/**
 * The days on the price scale of the last one, in date order (review B-21): Yahoo leaves some old prices unadjusted for a
 * split (Amplify TACK: 308.46 on 2026-04-17, 30.77 on 2026-04-20) and serves bad days (Tema CANC: 3.64 and 3.04, then
 * 24.71). Two neighbour closes more than 3 times apart are a change of scale, read from the last day back:
 * - prices that are back within 31 days are bad days: only those days go (VanEck HAP: 31.77, 7.73, 31.71)
 * - prices that do not come back are another scale: every day before the jump goes
 * - February 5 and 6 2018 stay: the inverse volatility funds really lost over 80% (ProShares SVXY)
 * - a gap of more than 31 days without prices is no jump, whatever the two closes are
 * Checked on 2026-12-24 on the Yahoo chart of all 2,733 funds: it changes XDEF, TACK, IBCA and CANC, each on a wrong price
 */
export function onOneScale<T extends { date: string; close: number }>(days: T[]): T[] {
  const list = (Array.isArray(days) ? days : []).filter((d) => d && typeof d.date === 'string' && swingIsPositive(d.close));
  list.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  const kept: T[] = [];
  let next: T | null = null, away = false;
  for (let i = list.length - 1; i >= 0; i -= 1) {
    const day = list[i];
    if (next) {
      const real = next.date === '2018-02-05' || next.date === '2018-02-06';
      const late = Date.parse(`${next.date}T00:00:00Z`) - Date.parse(`${day.date}T00:00:00Z`) > 31 * 86400000;
      if (away && late) break;
      const far = !real && !late && Math.max(day.close, next.close) / Math.min(day.close, next.close) > 3;
      away = far;
      if (far) continue;
    }
    kept.push(day);
    next = day;
  }
  return kept.reverse();
}

/** False when onOneScale cut more than 31 days off the start: a return since the first kept day is not one since inception */
export function scaleReachesStart(days: Array<{ date: string }>, kept: Array<{ date: string }>): boolean {
  return days.length > 0 && kept.length > 0 && Date.parse(`${kept[0].date}T00:00:00Z`) - Date.parse(`${days[0].date}T00:00:00Z`) <= 31 * 86400000;
}

/** Sorted by date, one close per date (the last one read wins), positive closes only. */
function swingSorted(days: SwingDay[]): SwingDay[] {
  const byDate: Record<string, number> = {};
  const dates: string[] = [];
  for (let i = 0; i < days.length; i += 1) {
    const day = days[i];
    if (!day || typeof day.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(day.date) || !swingIsPositive(day.close)) continue;
    if (!(day.date in byDate)) dates.push(day.date);
    byDate[day.date] = day.close;
  }
  dates.sort();
  return dates.map((date) => ({ date, close: byDate[date] }));
}

/**
 * The swing keys of one fund from its daily closes (any order). The price is the last close: every brand reads the same
 * kind of series, so a rerun on the same closes publishes the same values. pctFrom52wHigh compares it with the highest
 * close of the last 52 weeks (364 days up to the last close, the window of the range-52w block) of the same series.
 * Only the days on the price scale of the last close count (onOneScale), `athBasis` names the first of them.
 */
export function swingRow(days: SwingDay[]): SwingRow {
  const sorted = onOneScale(swingSorted(days));
  if (!sorted.length) return swingEmpty();
  const last = sorted[sorted.length - 1];
  const end = Date.UTC(Number(last.date.slice(0, 4)), Number(last.date.slice(5, 7)) - 1, Number(last.date.slice(8, 10)));
  const start = new Date(end - 364 * 86400000).toISOString().slice(0, 10);
  let high = 0;
  for (let i = 0; i < sorted.length; i += 1) if (sorted[i].date >= start && sorted[i].close > high) high = sorted[i].close;
  const metrics = swingMetrics(sorted, last.close);
  return {
    pctFrom52wHigh: pctFrom52wHigh(last.close, high), athPrice: metrics.athPrice, athDate: metrics.athDate, athBasis: metrics.athBasis, pctFromAth: metrics.pctFromAth,
    volatility1y: metrics.volatility1y, sigmaFromMean60d: metrics.sigmaFromMean60d, high60d: metrics.high60d, low60d: metrics.low60d,
  };
}

/**
 * The daily closes of a published history sheet: the `Close` column only (the split-adjusted, not dividend-adjusted Yahoo
 * close the history brands publish), the date column `Date`, else `As Of`, else the first header, read with calendarIso.
 * `rows` are objects keyed by header or arrays in header order. No `Close` column gives an empty list: NAV and issuer
 * market prices are not split-adjusted, those brands read the Yahoo chart instead (swingDaysFromChart).
 */
export function swingDaysFromHistory(headers: string[], rows: unknown[]): SwingDay[] {
  const list = Array.isArray(headers) ? headers.map((h) => String(h)) : [];
  if (list.indexOf('Close') < 0) return [];
  const dateHeader = list.indexOf('Date') >= 0 ? 'Date' : list.indexOf('As Of') >= 0 ? 'As Of' : list[0];
  const cell = (row: unknown, header: string): unknown => {
    if (Array.isArray(row)) return row[list.indexOf(header)];
    return row && typeof row === 'object' ? (row as Record<string, unknown>)[header] : undefined;
  };
  const out: SwingDay[] = [];
  const all = Array.isArray(rows) ? rows : [];
  for (let i = 0; i < all.length; i += 1) {
    const raw = cell(all[i], 'Close');
    const text = typeof raw === 'number' ? String(raw) : String(raw === null || raw === undefined ? '' : raw).replace(/[$,\s]/g, '');
    const date = calendarIso(cell(all[i], dateHeader));
    if (!date || !/^\d+(\.\d+)?(e[-+]?\d+)?$/i.test(text)) continue;
    const close = Number(text);
    if (close > 0) out.push({ date, close });
  }
  return out;
}

/**
 * The daily closes of a Yahoo chart answer (swingChartUrl): `indicators.quote[0].close`, which Yahoo adjusts for splits
 * and not for dividends, dated by the UTC day of the timestamp (as in Stocks). Null when the answer has no result (unknown
 * ticker, error payload, not JSON) or bars other than daily (`meta.dataGranularity` not `1d`); missing closes are skipped.
 */
export function swingDaysFromChart(payload: unknown): SwingDay[] | null {
  let json: unknown = payload;
  if (typeof payload === 'string') {
    try { json = JSON.parse(payload); } catch (_) { return null; }
  }
  const chart = json && typeof json === 'object' ? (json as { chart?: { result?: unknown } }).chart : undefined;
  const results = chart && Array.isArray(chart.result) ? chart.result : null;
  const result = results && results[0] && typeof results[0] === 'object' ? (results[0] as Record<string, unknown>) : null;
  if (!result) return null;
  const meta = result.meta && typeof result.meta === 'object' ? (result.meta as Record<string, unknown>) : {};
  if (typeof meta.dataGranularity === 'string' && meta.dataGranularity !== '1d') return null;
  const stamps = Array.isArray(result.timestamp) ? (result.timestamp as unknown[]) : [];
  const indicators = result.indicators as { quote?: Array<{ close?: unknown[] }> } | undefined;
  const quote = indicators && Array.isArray(indicators.quote) && indicators.quote[0] ? indicators.quote[0] : {};
  const closes = Array.isArray(quote.close) ? quote.close : [];
  const out: SwingDay[] = [];
  for (let i = 0; i < stamps.length; i += 1) {
    const stamp = stamps[i], close = closes[i];
    if (typeof stamp !== 'number' || !Number.isFinite(stamp) || !swingIsPositive(close)) continue;
    out.push({ date: new Date(stamp * 1000).toISOString().slice(0, 10), close });
  }
  return out;
}

/**
 * The Yahoo chart request of one fund: the whole daily history since listing. Explicit period1=0 and period2 (tomorrow), never
 * `range=max`: Yahoo answers `range=max&interval=1d` with weekly bars for a long history. The answer also carries the dividend
 * events (`events=div%7Csplit`) for the dividends block, so a tap on the same request serves both blocks.
 */
export function swingChartUrl(ticker: string, nowMs?: number): string {
  const period2 = Math.floor((nowMs === undefined ? Date.now() : nowMs) / 1000) + 86400;
  return `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(ticker)}?period1=0&period2=${period2}&interval=1d&includePrePost=false&events=div%7Csplit`;
}

export type SwingOptions = {
  /**
   * Yahoo mode (brands whose history has no `Close` column): GETs swingChartUrl(ticker) through the brand's own fetch helper
   * (its timeouts, retries and headers) and returns the body text or parsed JSON. Without it the block reads the `Close`
   * column of the published history pages (history mode, no requests).
   */
  fetchChart?: (url: string, ticker: string) => Promise<unknown>;
  /** Yahoo mode: the tickers this run updated. Other rows keep their published swing keys. Default: every row with `dataFile` */
  tickers?: string[] | null;
  /** Yahoo mode: the previously published index rows; a fund whose chart failed or was not requested keeps their swing keys */
  previous?: unknown[] | null;
  /** Yahoo mode: parallel chart requests (the brand's CONCURRENCY), default 4 */
  concurrency?: number;
  /** Yahoo mode: one call per failed chart, for the brand's log */
  onError?: (ticker: string, error: unknown) => void;
};

/**
 * The index rows with the nine swing keys in every `metrics`. Call it on the final rows right after withRange52w, right
 * before index.json is written. The keys go in front of `returnsBasis` and `performanceAsOf`, which stay the last two keys.
 * - History mode (no `fetchChart`): from the `Close` column of each fund's published history pages
 *   (`funds/<T>/history/*.json` under `feedRoot`, the folder of index.json), so kept funds get the same values again
 * - Yahoo mode: from swingChartUrl for the funds of `tickers`; a failed or empty chart, a chart that starts more than 31
 *   days after the published `athBasis` date (a truncated `max` answer) and a fund not requested keep the swing keys
 *   published before (`previous`, else the row's own), so a failed source never changes a published fund
 * - A row without `dataFile` gets swingEmpty(); a row without a `metrics` object is left as it is
 */
export async function withSwing<T>(feedRoot: URL | string, funds: T[], options?: SwingOptions): Promise<T[]> {
  const opts: SwingOptions = options || {};
  const list = Array.isArray(funds) ? funds : [];
  const rows = list.map((fund) => fund as unknown as Record<string, unknown>);
  const keys = Object.keys(swingEmpty());
  const tickerOf = (row: unknown): string => (row && typeof row === 'object' && typeof (row as Record<string, unknown>).ticker === 'string' ? String((row as Record<string, unknown>).ticker) : '');
  const hasData = (row: Record<string, unknown>): boolean => !!row && typeof row === 'object' && !!row.metrics && typeof row.metrics === 'object' && typeof row.dataFile === 'string' && row.dataFile !== '';
  const published = (row: unknown): SwingRow | null => {
    const metrics = row && typeof row === 'object' ? (row as Record<string, unknown>).metrics : null;
    if (!metrics || typeof metrics !== 'object') return null;
    const out = swingEmpty() as unknown as Record<string, unknown>;
    for (let k = 0; k < keys.length; k += 1) {
      if (!(keys[k] in (metrics as Record<string, unknown>))) return null;
      out[keys[k]] = (metrics as Record<string, unknown>)[keys[k]];
    }
    return out as unknown as SwingRow;
  };
  const computed: Array<SwingRow | null> = rows.map(() => null);
  if (opts.fetchChart) {
    const fetchChart = opts.fetchChart;
    const before: Record<string, unknown> = {};
    const previous = Array.isArray(opts.previous) ? opts.previous : [];
    for (let i = 0; i < previous.length; i += 1) if (tickerOf(previous[i])) before[tickerOf(previous[i])] = previous[i];
    const wanted = Array.isArray(opts.tickers) ? opts.tickers.map((t) => String(t)) : null;
    const queue: number[] = [];
    for (let i = 0; i < rows.length; i += 1) if (hasData(rows[i]) && (!wanted || wanted.indexOf(tickerOf(rows[i])) >= 0)) queue.push(i);
    let next = 0;
    const worker = async (): Promise<void> => {
      while (next < queue.length) {
        const index = queue[next];
        next += 1;
        const ticker = tickerOf(rows[index]);
        try {
          const days = swingDaysFromChart(await fetchChart(swingChartUrl(ticker), ticker));
          if (!days || !days.length) throw new Error('Yahoo chart returned no daily closes');
          if (days.length > 1 && onOneScale(days).length < 2) throw new Error('Yahoo chart has one close on the current price scale');
          const row = swingRow(days);
          // a truncated `max` answer (Yahoo served 2 bars on 2026-10-29) never shrinks the ATH history: a series that starts
          // more than 31 days after the published one is a failed source
          const old = published(before[ticker]) || published(rows[index]);
          const since = old && typeof old.athBasis === 'string' ? /(\d{4}-\d{2}-\d{2})$/.exec(old.athBasis) : null;
          const first = days[0].date;
          if (since && first && Date.parse(`${first}T00:00:00Z`) - Date.parse(`${since[1]}T00:00:00Z`) > 31 * 86400000) throw new Error(`Yahoo chart starts ${first}, after the published history since ${since[1]}`);
          computed[index] = row;
        } catch (error) {
          if (opts.onError) opts.onError(ticker, error);
        }
      }
    };
    const lanes = Math.max(1, Math.min(queue.length || 1, Math.floor(Number(opts.concurrency) || 4)));
    const workers: Array<Promise<void>> = [];
    for (let i = 0; i < lanes; i += 1) workers.push(worker());
    await Promise.all(workers);
    for (let i = 0; i < rows.length; i += 1) {
      if (computed[i] || !hasData(rows[i])) continue;
      computed[i] = published(before[tickerOf(rows[i])]) || published(rows[i]);
    }
  } else {
    const fs = await import('node:fs/promises');
    const { pathToFileURL } = await import('node:url');
    const root = feedRoot instanceof URL ? new URL(feedRoot.href.replace(/\/?$/, '/')) : new URL(pathToFileURL(String(feedRoot).replace(/\/?$/, '/')).href);
    for (let i = 0; i < rows.length; i += 1) {
      if (!hasData(rows[i])) continue;
      const dir = new URL(`${String(rows[i].dataFile).replace(/^\.\//, '').replace(/[^/]*$/, '')}history/`, root);
      const names = (await fs.readdir(dir).catch(() => [] as string[])).filter((name) => /\.json$/.test(name)).sort();
      let headers: string[] = [];
      const sheet: unknown[] = [];
      for (const name of names) {
        const page = await fs.readFile(new URL(name, dir), 'utf8').then((text) => JSON.parse(text)).catch(() => null);
        if (!page || !Array.isArray(page.rows)) continue;
        if (!headers.length && Array.isArray(page.headers)) headers = page.headers;
        for (const item of page.rows) sheet.push(item);
      }
      const days = swingDaysFromHistory(headers, sheet);
      // one close on the current price scale (a bad last day): the row keeps its published keys
      computed[i] = days.length > 1 && onOneScale(days).length < 2 ? published(rows[i]) : swingRow(days);
    }
  }
  const out: T[] = [];
  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i];
    if (!row || typeof row !== 'object' || !row.metrics || typeof row.metrics !== 'object') { out.push(list[i]); continue; }
    const swing = (computed[i] || swingEmpty()) as unknown as Record<string, unknown>;
    // the swing keys go in front of returnsBasis and performanceAsOf, which stay the last two keys (metrics contract)
    const metrics: Record<string, unknown> = {}, old = row.metrics as Record<string, unknown>, tail = ['returnsBasis', 'performanceAsOf'];
    for (const key of Object.keys(old)) if (tail.indexOf(key) < 0 && keys.indexOf(key) < 0) metrics[key] = old[key];
    for (let k = 0; k < keys.length; k += 1) metrics[keys[k]] = swing[keys[k]];
    for (const key of tail) if (key in old) metrics[key] = old[key];
    out.push({ ...row, metrics } as unknown as T);
  }
  return out;
}
// </swing>

// <dividends> shared block of .claude/tools/etfs/etf-std/dividends.block.ts, applied by apply-block.ts: never edit it in one repo
// The formulas are those of investments/Stocks/scripts/update-data.ts `dividendMetrics` and scripts/metrics/dividends.ts
// `dividendHistory` and `forwardDividend` (since 2026-12-09: dividendRate = the last N regular payments, specials out, a cut at
// its new level; since 2026-12-24 a large payment of every year is in, review B-26), rewritten without top-level consts (the block sits after `await main()`). Two ETF differences: the listing
// year (year of `meta.firstTradeDate`) is dropped from the yearly sums, and the cut tolerance is 20% instead of 10% (also in the
// cut test of dividendForward).
// Source: the dividend events of the Yahoo daily chart (swingChartUrl, split adjusted), never the brand distributions.
// etf-std/blocks.test.ts runs this block and the Stocks functions on the same data and expects identical output.
export type DividendEvent = { date: string; amount: number };

/** A payment far above the `usual` one; yearly: as large about a year earlier too */
export type DividendSpecial = { date: string; amount: number; usual: number; yearly: boolean };

/** asOf: last daily bar; firstDay: first daily bar; listed: meta.firstTradeDate (null only in tests, then no year is dropped) */
export type DividendsChart = { asOf: string; firstDay: string; listed: string | null; events: DividendEvent[] };

/** The eight dividend keys of an index row's `metrics`, in key order */
export type DividendRow = {
  dividendRate: number | null; // the last N regular payments, specials out, a cut at its new level (dividendForward), 4 decimals
  dividendGrowth: number | null; // last complete calendar year against the year before, percent
  dividendGrowth3y: number | null; // yearly rate over 3 years, percent
  dividendGrowth5y: number | null; // yearly rate over 5 years, percent
  dividendStreak: number | null; // complete calendar years in a row with a higher sum than the base year
  dividendCut10y: boolean | null; // a confirmed cut in the last 10 complete calendar years
  paymentsPerYear: number | null; // the regular payments summed in dividendRate
  payFrequency: string | null; // weekly, monthly, quarterly, semiannual, annual or irregular (dividendPayFrequency)
};

/** A drop smaller than this share of the base year is ordinary fluctuation, not a cut (Stocks: 0.1) */
export function dividendCutTolerance(): number {
  return 0.2;
}

/** A year more than this factor above both neighbours is a special dividend or a shifted payment */
export function dividendSpikeFactor(): number {
  return 1.2;
}

/** Window of the cut flag in complete calendar years */
export function dividendCutWindowYears(): number {
  return 10;
}

/** Complete calendar years kept for the streak (plus the current partial year) */
export function dividendAnnualYears(): number {
  return 30;
}

/** The eight dividend keys, all null: a catalog-only row and a fund that never paid carry this */
export function dividendsEmpty(): DividendRow {
  return { dividendRate: null, dividendGrowth: null, dividendGrowth3y: null, dividendGrowth5y: null, dividendStreak: null, dividendCut10y: null, paymentsPerYear: null, payFrequency: null };
}

/** The first six keys: a row published before 2026-11-15 has only these, and still counts as published */
function dividendCoreKeys(): string[] {
  return ['dividendRate', 'dividendGrowth', 'dividendGrowth3y', 'dividendGrowth5y', 'dividendStreak', 'dividendCut10y'];
}

/** Calendar month index (year × 12 + month - 1) of an ISO date */
function dividendMonthIndex(date: string): number {
  return Number(date.slice(0, 4)) * 12 + Number(date.slice(5, 7)) - 1;
}

/**
 * Payments in the 365.25 days up to asOf and the payment frequency, first rule that matches:
 * no event in the window -> null; 40 events or more -> weekly; 11 calendar months or more, or the last 4 events of the whole
 * history in 4 consecutive calendar months with the newest in the window -> monthly; first bar less than 365 days before asOf
 * -> null (too young to tell); 3 to 5 months and 6 events or fewer -> quarterly; 2 months -> semiannual; 1 month -> annual;
 * else irregular. Months, not events, are counted: supplemental payments keep a monthly payer monthly, a December special
 * keeps a quarterly payer quarterly. `events` sorted by date (dividendsFromChart order)
 */
export function dividendPayFrequency(events: DividendEvent[], asOf: string, firstDay: string): { paymentsPerYear: number | null; payFrequency: string | null } {
  const list: DividendEvent[] = [];
  const all = Array.isArray(events) ? events : [];
  for (let i = 0; i < all.length; i += 1) {
    const event = all[i];
    if (event && typeof event.date === 'string' && typeof event.amount === 'number' && Number.isFinite(event.amount) && event.amount > 0) list.push(event);
  }
  const asOfMs = Date.parse(`${asOf}T00:00:00Z`);
  const cutoff = new Date(asOfMs - 365.25 * 86400000).toISOString().slice(0, 10);
  const seen: Record<string, boolean> = {};
  let count = 0, months = 0;
  for (let i = 0; i < list.length; i += 1) {
    if (!(list[i].date > cutoff)) continue;
    count += 1;
    const month = list[i].date.slice(0, 7);
    if (!seen[month]) { seen[month] = true; months += 1; }
  }
  if (!count) return { paymentsPerYear: null, payFrequency: null };
  let frequency: string | null;
  let lastFour = false;
  if (list.length >= 4 && list[list.length - 1].date > cutoff) {
    lastFour = true;
    for (let i = list.length - 3; i < list.length; i += 1) if (dividendMonthIndex(list[i].date) - dividendMonthIndex(list[i - 1].date) !== 1) lastFour = false;
  }
  const firstMs = Date.parse(`${firstDay}T00:00:00Z`);
  if (count >= 40) frequency = 'weekly';
  else if (months >= 11 || lastFour) frequency = 'monthly';
  else if (!Number.isFinite(firstMs) || asOfMs - firstMs < 365 * 86400000) frequency = null;
  else if (months >= 3 && months <= 5 && count <= 6) frequency = 'quarterly';
  else if (months === 2) frequency = 'semiannual';
  else if (months === 1) frequency = 'annual';
  else frequency = 'irregular';
  return { paymentsPerYear: count, payFrequency: frequency };
}

/** A payment above this factor times the median of the regular payments before it is a special dividend */
export function dividendSpecialFactor(): number {
  return 3;
}

/** The special test looks at up to this many regular payments before the event */
export function dividendSpecialLookback(): number {
  return 8;
}

/** Under this many regular payments before an event nothing is special */
export function dividendSpecialMinBase(): number {
  return 3;
}

/** Regular payments a year of a frequency (0 for irregular or unknown): the forward rate sums the payments of this many periods */
export function dividendPaymentsByFrequency(frequency: string | null): number {
  if (frequency === 'weekly') return 52;
  if (frequency === 'monthly') return 12;
  if (frequency === 'quarterly') return 4;
  if (frequency === 'semiannual') return 2;
  if (frequency === 'annual') return 1;
  return 0;
}

/** ISO date n calendar months before `iso`, the day clamped to the month's last day (Stocks scripts/metrics/ranges.ts minusMonths) */
export function dividendMinusMonths(iso: string, n: number): string {
  const parts = iso.split('-');
  const y = Number(parts[0]), m = Number(parts[1]), d = Number(parts[2]);
  const target = new Date(Date.UTC(y, m - 1 - n, 1));
  const lastDay = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  target.setUTCDate(Math.min(d, lastDay));
  return target.toISOString().slice(0, 10);
}

function dividendDayMs(date: string): number {
  return Date.parse(`${date}T00:00:00Z`);
}

function dividendByDate(a: DividendEvent, b: DividendEvent): number {
  return a.date < b.date ? -1 : a.date > b.date ? 1 : 0;
}

/**
 * The payments split into regular ones and specials, both sorted by date (Stocks scripts/metrics/dividends.ts splitDividends).
 * A special is above dividendSpecialFactor() times `usual`, the median of the up to dividendSpecialLookback() regular payments
 * before it, and above that factor times the last regular payment, while neither neighbour event is above the first line too
 * (two in a row are a new level). Under dividendSpecialMinBase() regular payments before it nothing is special.
 * `yearly` (review B-26, 2026-12-24): a payment about a year earlier (within 31 days) was above that line too and at least the
 * special / the factor: a large payment of every December (VEA, VWO), counted in full by dividendForward, never a one-off
 */
export function dividendSplit(events: DividendEvent[]): { regular: DividendEvent[]; specials: DividendSpecial[] } {
  const list: DividendEvent[] = [];
  const all = Array.isArray(events) ? events : [];
  for (let i = 0; i < all.length; i += 1) {
    const event = all[i];
    if (event && typeof event.date === 'string' && typeof event.amount === 'number' && Number.isFinite(event.amount) && event.amount > 0) list.push(event);
  }
  list.sort(dividendByDate);
  const factor = dividendSpecialFactor();
  const regular: DividendEvent[] = [];
  const specials: DividendSpecial[] = [];
  for (let i = 0; i < list.length; i += 1) {
    const event = list[i];
    const base = regular.slice(-dividendSpecialLookback()).map((e) => e.amount).sort((a, b) => a - b);
    if (base.length >= dividendSpecialMinBase()) {
      const mid = Math.floor(base.length / 2);
      const usual = base.length % 2 ? base[mid] : (base[mid - 1] + base[mid]) / 2;
      const above = (e: DividendEvent | undefined): boolean => !!e && e.amount > factor * usual;
      if (above(event) && event.amount > factor * regular[regular.length - 1].amount && !above(list[i - 1]) && !above(list[i + 1])) {
        const yearly = list.some((e) => Math.abs(dividendDayMs(event.date) - dividendDayMs(e.date) - 365.25 * 86400000) <= 31 * 86400000 && above(e) && event.amount <= factor * e.amount);
        specials.push({ date: event.date, amount: event.amount, usual, yearly });
        continue;
      }
    }
    regular.push(event);
  }
  return { regular, specials };
}

/**
 * The date the forward rate is counted at: asOf, or the last day a payment up to 31 days past the 12 calendar months was still
 * inside them while its successor (a payment about a year later, within 31 days) is not in the data yet (review B-26,
 * 2026-12-24: VEA pays most of the year on 2025-12-19 and the chart of 2026-12-24 has no December 2026). Without it the rate
 * falls for the days between the anniversary and the new payment. An irregular payer has no season to wait for, and
 * a payer silent for over 31 days more than its longest gap of the last year has stopped or skipped (ALIT, CVR): asOf
 */
export function dividendHeldAsOf(events: DividendEvent[], asOf: string, firstDay: string): string {
  const list = (Array.isArray(events) ? events : []).filter((e) => e && typeof e.date === 'string' && typeof e.amount === 'number' && Number.isFinite(e.amount) && e.amount > 0).sort(dividendByDate);
  const day = 86400000;
  const from = dividendMinusMonths(asOf, 12);
  const held = list.filter((e) => e.date <= from && dividendDayMs(from) - dividendDayMs(e.date) < 31 * day)[0];
  if (!held || dividendDayMs(list[list.length - 1].date) - dividendDayMs(held.date) >= (365.25 - 31) * day) return asOf;
  if (dividendPayFrequency(list, asOf, firstDay).payFrequency === 'irregular') return asOf;
  const last = dividendDayMs(list[list.length - 1].date);
  let gap = 0;
  for (let i = 1; i < list.length; i += 1) if (last - dividendDayMs(list[i].date) < (365.25 + 31) * day) gap = Math.max(gap, dividendDayMs(list[i].date) - dividendDayMs(list[i - 1].date));
  if (dividendDayMs(asOf) - last > gap + 31 * day) return asOf;
  return new Date(dividendDayMs(dividendMinusMonths(held.date, -12)) - day).toISOString().slice(0, 10);
}

/**
 * The yearly dividend per share behind dividendRate (Stocks scripts/metrics/dividends.ts forwardDividend, line by line; Q34 a,
 * 2026-12-09), from the regular payments: frequency from dividendPayFrequency of all payments, N by dividendPaymentsByFrequency;
 * a special with no regular payment within half a period counts as one of `usual`; while the newest regular payment is within
 * 1.5 periods of asOf the payments of the last N periods counted back from it (dates after newest - (N - 0.5) periods, never
 * before the 12 calendar months), and for quarterly and slower payers a cut (more than `tolerance` below the payment before it
 * and the same-season one a year earlier, every later payment still below its year-ago one) caps the older payments of the
 * window at the cut amount, except one above dividendSpecialFactor() times the payment before it whose year-ago payment was that
 * large too (VEA 2024-12 0.713 after 0.144, 2025-12 1.04 after 0.287: its December is large every year). A quarterly or
 * semiannual payer has such a cut only when it was steady: none of the last 3 years dipped (lower than both neighbours: more than
 * `tolerance` below the smaller one for a quarterly payer, below the larger one for a semiannual payer), and for a semiannual one
 * the payment before has a year-ago one: the small December of EZU (0.035
 * after 1.231, 0.326 after 1.043 two years earlier) says nothing about its June, the April of IBIE (0.062, then 0.670, 0.100)
 * nothing about its July (2026-12-25). An uneven payer has a cut only at a new level: its last two or more payments are all more
 * than `tolerance` below every payment of the 3 years before them (TACK 0.131, 0.096 after 0.68 to 1.61), the first of them is
 * the cut. Else (irregular, young, stopped) the regular payments in the exclusive 12 calendar months. The yearly
 * specials of the exclusive 12 calendar months come on top in full (less the `usual` already counted for one in place of a
 * regular payment), only the newer of two a year apart; the cut test never sees them. All of it is counted at dividendHeldAsOf
 */
export function dividendForward(events: DividendEvent[], lastDay: string, firstDay: string, tolerance?: number): { rate: number; paymentsPerYear: number | null; payFrequency: string | null } {
  const cutTolerance = tolerance === undefined ? dividendCutTolerance() : tolerance;
  const asOf = dividendHeldAsOf(events, lastDay, firstDay);
  const day = 86400000;
  const split = dividendSplit(events);
  const frequency = dividendPayFrequency(Array.isArray(events) ? events.slice().sort(dividendByDate) : [], asOf, firstDay).payFrequency;
  const n = dividendPaymentsByFrequency(frequency);
  const period = n ? (365.25 / n) * day : 0;
  const regular = split.regular.slice();
  const filled: Record<string, boolean> = {};
  if (n) {
    for (let s = 0; s < split.specials.length; s += 1) {
      const special = split.specials[s];
      let near = false;
      for (let i = 0; i < split.regular.length; i += 1) if (Math.abs(dividendDayMs(split.regular[i].date) - dividendDayMs(special.date)) <= period / 2) near = true;
      if (!near) { regular.push({ date: special.date, amount: special.usual }); filled[special.date] = true; }
    }
    regular.sort(dividendByDate);
  }
  const from = dividendMinusMonths(asOf, 12);
  const withYearly = (sum: number, counted: DividendEvent[]): { rate: number; paymentsPerYear: number | null; payFrequency: string | null } => {
    let rate = sum, count = counted.length;
    const yearly = split.specials.filter((e) => e.yearly && e.date > from && (!filled[e.date] || counted.some((c) => c.date === e.date)));
    for (let i = 0; i < yearly.length; i += 1) {
      if (yearly.some((e) => dividendDayMs(e.date) - dividendDayMs(yearly[i].date) > 300 * day)) continue;
      rate += yearly[i].amount - (filled[yearly[i].date] ? yearly[i].usual : 0);
      if (!filled[yearly[i].date]) count += 1;
    }
    return { rate, paymentsPerYear: count || null, payFrequency: frequency };
  };
  const newest = regular[regular.length - 1];
  if (n && newest && dividendDayMs(asOf) - dividendDayMs(newest.date) <= 1.5 * period) {
    const start = Math.max(dividendDayMs(newest.date) - (n - 0.5) * period, dividendDayMs(from));
    let first = regular.length - 1;
    while (first > 0 && dividendDayMs(regular[first - 1].date) > start) first -= 1;
    let cut = -1;
    if (n <= 4) {
      const below = (amount: number, base: number): boolean => amount < (1 - cutTolerance) * base - 1e-9;
      const paired = (i: number): boolean => i - n >= 0 && Math.abs(dividendDayMs(regular[i].date) - dividendDayMs(regular[i - n].date) - 365.25 * day) <= period / 2;
      const lower = (i: number): boolean => paired(i) && below(regular[i].amount, regular[i - n].amount);
      const dip = (i: number): boolean => regular[i].amount < Math.min(regular[i - 1].amount, regular[i + 1].amount) && below(regular[i].amount, (n === 4 ? Math.min : Math.max)(regular[i - 1].amount, regular[i + 1].amount));
      const steady = (i: number): boolean => {
        if (n === 1) return true;
        for (let j = Math.max(1, i - 3 * n + 1); j < i - 1; j += 1) if (dip(j)) return false;
        return n === 4 || paired(i - 1);
      };
      const level = (): number => {
        for (let j = regular.length - 2; j >= first && paired(j); j -= 1) {
          let low = Infinity, high = 0;
          for (let k = Math.max(0, j - 3 * n); k < j; k += 1) low = Math.min(low, regular[k].amount);
          for (let k = j; k < regular.length; k += 1) high = Math.max(high, regular[k].amount);
          if (below(high, low)) return j;
        }
        return -1;
      };
      for (let i = regular.length - 1; i >= first && i >= 1; i -= 1) {
        if (filled[regular[i].date]) continue;
        if (!lower(i)) break;
        if (below(regular[i].amount, regular[i - 1].amount)) { cut = steady(i) ? i : level(); break; }
      }
    }
    let rate = 0;
    const jump = (i: number): boolean => i >= 1 && regular[i].amount > dividendSpecialFactor() * regular[i - 1].amount;
    const seasonal = (i: number): boolean => jump(i) && jump(i - n) && Math.abs(dividendDayMs(regular[i].date) - dividendDayMs(regular[i - n].date) - 365.25 * day) <= period / 2;
    for (let i = first; i < regular.length; i += 1) rate += i < cut && !seasonal(i) ? Math.min(regular[i].amount, regular[cut].amount) : regular[i].amount;
    return withYearly(rate, regular.slice(first));
  }
  const recent = regular.filter((e) => e.date > from);
  return withYearly(recent.reduce((sum, e) => sum + e.amount, 0), recent);
}

function dividendRoundTo(value: number, digits: number): number | null {
  if (!Number.isFinite(value)) return null;
  const f = Math.pow(10, digits);
  return Math.round(value * f) / f;
}

function dividendIsoDay(seconds: number): string {
  return new Date(seconds * 1000).toISOString().slice(0, 10);
}

/** Unrounded sums by calendar year, years after `listedYear` only; `years` newest first */
function dividendYearSums(events: DividendEvent[], listedYear?: number | null): { years: number[]; sums: Record<number, number> } {
  const sums: Record<number, number> = {};
  const years: number[] = [];
  const list = Array.isArray(events) ? events : [];
  for (let i = 0; i < list.length; i += 1) {
    const event = list[i];
    if (!event || typeof event.date !== 'string' || typeof event.amount !== 'number' || !Number.isFinite(event.amount) || event.amount <= 0) continue;
    const year = Number(event.date.slice(0, 4));
    if (!Number.isFinite(year)) continue;
    if (typeof listedYear === 'number' && Number.isFinite(listedYear) && year <= listedYear) continue;
    if (!(year in sums)) { sums[year] = 0; years.push(year); }
    sums[year] += event.amount;
  }
  years.sort((a, b) => b - a);
  return { years, sums };
}

/**
 * The Yahoo daily chart answer (text or parsed JSON) as dividend events. Null (a failed source) when there is no result, the
 * bars are not daily, there is no finite timestamp, `meta.firstTradeDate` is missing (completeness unproven) or the first bar
 * is more than 31 days after it (a truncated answer). Missing `events.dividends` is an honest empty list
 */
export function dividendsFromChart(payload: unknown): DividendsChart | null {
  let json: unknown = payload;
  if (typeof payload === 'string') {
    try { json = JSON.parse(payload); } catch (_) { return null; }
  }
  const chart = json && typeof json === 'object' ? (json as { chart?: { result?: unknown } }).chart : undefined;
  const results = chart && Array.isArray(chart.result) ? chart.result : null;
  const result = results && results[0] && typeof results[0] === 'object' ? (results[0] as Record<string, unknown>) : null;
  if (!result) return null;
  const meta = result.meta && typeof result.meta === 'object' ? (result.meta as Record<string, unknown>) : {};
  if (typeof meta.dataGranularity === 'string' && meta.dataGranularity !== '1d') return null;
  const stamps = Array.isArray(result.timestamp) ? (result.timestamp as unknown[]) : [];
  let first = Infinity, last = -Infinity;
  for (let i = 0; i < stamps.length; i += 1) {
    const stamp = stamps[i];
    if (typeof stamp !== 'number' || !Number.isFinite(stamp)) continue;
    if (stamp < first) first = stamp;
    if (stamp > last) last = stamp;
  }
  if (first === Infinity) return null;
  const listed = meta.firstTradeDate;
  if (typeof listed !== 'number' || !Number.isFinite(listed)) return null;
  if (first - listed > 31 * 86400) return null;
  const events: DividendEvent[] = [];
  const raw = result.events && typeof result.events === 'object' ? (result.events as Record<string, unknown>).dividends : null;
  if (raw && typeof raw === 'object') {
    const keys = Object.keys(raw);
    for (let i = 0; i < keys.length; i += 1) {
      const item = (raw as Record<string, unknown>)[keys[i]];
      if (!item || typeof item !== 'object') continue;
      const amount = (item as Record<string, unknown>).amount, when = (item as Record<string, unknown>).date;
      if (typeof amount !== 'number' || !Number.isFinite(amount) || amount <= 0) continue;
      const seconds = typeof when === 'number' && Number.isFinite(when) ? when : Number(keys[i]);
      if (!Number.isFinite(seconds)) continue;
      events.push({ date: dividendIsoDay(seconds), amount });
    }
  }
  events.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  return { asOf: dividendIsoDay(last), firstDay: dividendIsoDay(first), listed: dividendIsoDay(listed), events };
}

/** Calendar-year sums newest first, years after the listing year and within the last 30 complete years, 4 decimals (the current partial year included) */
export function dividendAnnual(events: DividendEvent[], asOf: string, listedYear?: number | null): Array<{ year: number; dps: number }> {
  const complete = Number(String(asOf).slice(0, 4)) - 1;
  const totals = dividendYearSums(events, listedYear);
  const out: Array<{ year: number; dps: number }> = [];
  for (let i = 0; i < totals.years.length; i += 1) {
    const year = totals.years[i];
    if (year > complete - dividendAnnualYears()) out.push({ year, dps: dividendRoundTo(totals.sums[year], 4) || 0 });
  }
  return out;
}

/**
 * Streak of yearly increases and the 10-year cut flag (Stocks scripts/metrics/dividends.ts, line by line): a year is compared
 * with its base (the year before, or the year before a spike), a cut is a drop of more than `tolerance` that the next complete
 * year does not recover, a year without payment after a paying year is a cut, years before the first payment are unknown
 */
export function dividendHistory(annual: Array<{ year: number; dps: number }>, asOf: string, tolerance?: number): { dividendStreak: number | null; dividendCut10y: boolean | null } {
  const cutTolerance = tolerance === undefined ? dividendCutTolerance() : tolerance;
  const spike = dividendSpikeFactor();
  const none = { dividendStreak: null, dividendCut10y: null };
  const lastYear = Number(String(asOf).slice(0, 4));
  if (!Number.isFinite(lastYear) || !annual.length) return none;
  const complete = lastYear - 1; // the current calendar year is partial
  const byYear: Record<number, number> = {};
  let first = Infinity;
  annual.forEach((a) => {
    if (!Number.isFinite(a.year) || !Number.isFinite(a.dps) || a.dps <= 0 || a.year > complete) return;
    byYear[a.year] = (byYear[a.year] === undefined ? 0 : byYear[a.year]) + a.dps;
    first = Math.min(first, a.year);
  });
  if (first === Infinity) return none;
  /** dps of a year, 0 for a year without payments after the first one, null before it */
  const dps = (y: number): number | null => (y < first ? null : byYear[y] === undefined ? 0 : byYear[y]);
  const base = (y: number): number | null => {
    const prev = dps(y - 1), before = dps(y - 2), cur = dps(y);
    if (prev === null) return null;
    if (before !== null && before > 0 && cur !== null && prev > spike * before && prev > spike * cur) return before;
    return prev;
  };
  const isCut = (y: number): boolean => {
    const b = base(y), cur = dps(y);
    if (b === null || cur === null || b <= 0 || cur >= (1 - cutTolerance) * b) return false;
    const next = y < complete ? dps(y + 1) : null;
    return next === null || next < (1 - cutTolerance) * b;
  };
  let paidInWindow = false;
  let cut = false;
  for (let y = complete - dividendCutWindowYears() + 1; y <= complete; y += 1) {
    const now = dps(y), prev = dps(y - 1);
    if ((now === null ? 0 : now) > 0 || (prev === null ? 0 : prev) > 0) paidInWindow = true;
    if (isCut(y)) cut = true;
  }
  let streak: number | null = null;
  const last = dps(complete);
  if ((last === null ? 0 : last) > 0) {
    streak = 0;
    for (let y = complete; ; y -= 1) {
      const b = base(y), cur = dps(y);
      if (b === null || cur === null || !(b > 0) || !(cur > b)) break;
      streak += 1;
    }
  }
  return { dividendStreak: streak, dividendCut10y: paidInWindow ? cut : null };
}

/**
 * The chart of one fund with `listed` set to the day the listing year rule works from: the earlier of meta.firstTradeDate and
 * the first bar. When that day is in the first five days of January and a date the provider knows (`inceptionDate`,
 * `inceptionDateFundPage`) is in an earlier calendar year, the fund traded before and the year is complete, so it is kept.
 * A fund converted or moved mid-year still loses that year: the chart has only a part of it
 */
export function dividendListedChart(chart: DividendsChart, row: unknown): DividendsChart {
  if (!chart.listed) return chart;
  const day = chart.firstDay && chart.firstDay < chart.listed ? chart.firstDay : chart.listed;
  const year = Number(day.slice(0, 4));
  const source = row && typeof row === 'object' ? (row as Record<string, unknown>) : {};
  // the date is ISO in two brands and text such as `Dec 31 2018` in the others: only its year is read
  const older = [source.inceptionDate, source.inceptionDateFundPage].some((known) => {
    const match = typeof known === 'string' ? /\b(?:19|20)\d{2}\b/.exec(known) : null;
    return match !== null && Number(match[0]) < year;
  });
  return { ...chart, listed: older && day.slice(5) <= '01-05' ? `${year - 1}-12-31` : day };
}

/** The eight keys of one fund from its chart: no wall clock, so a rerun on the same answer gives the same values */
export function dividendRow(chart: DividendsChart, tolerance?: number): DividendRow {
  const listedYear = chart.listed ? Number(chart.listed.slice(0, 4)) : null;
  const events = Array.isArray(chart.events) ? chart.events : [];
  const complete = Number(String(chart.asOf).slice(0, 4)) - 1; // the current calendar year is partial
  const totals = dividendYearSums(events, listedYear);
  const dps = (y: number): number | null => (y in totals.sums ? totals.sums[y] : null);
  const growth = (back: number): number | null => {
    const a = dps(complete), b = dps(complete - back);
    if (a === null || b === null || b <= 0) return null;
    return dividendRoundTo((back === 1 ? a / b - 1 : Math.pow(a / b, 1 / back) - 1) * 100, 2);
  };
  const history = dividendHistory(dividendAnnual(events, chart.asOf, listedYear), chart.asOf, tolerance);
  const payments = dividendForward(events, chart.asOf, chart.firstDay, tolerance);
  return {
    dividendRate: payments.rate > 0 ? dividendRoundTo(payments.rate, 4) : null,
    dividendGrowth: growth(1), dividendGrowth3y: growth(3), dividendGrowth5y: growth(5),
    dividendStreak: history.dividendStreak, dividendCut10y: history.dividendCut10y,
    paymentsPerYear: payments.paymentsPerYear, payFrequency: payments.payFrequency,
  };
}

/**
 * Wraps the brand fetch that withSwing uses (Yahoo-mode brands): every answer also fills `seen[ticker]` with its parsed
 * dividend events (null for an incomplete chart), the payload goes back untouched; a rejected fetch stores nothing
 */
export function dividendsTap(fetchChart: (url: string, ticker: string) => Promise<unknown>): { fetchChart: (url: string, ticker: string) => Promise<unknown>; seen: Record<string, DividendsChart | null> } {
  const seen: Record<string, DividendsChart | null> = {};
  return {
    seen,
    fetchChart: async (url: string, ticker: string): Promise<unknown> => {
      const payload = await fetchChart(url, ticker);
      seen[ticker] = dividendsFromChart(payload);
      return payload;
    },
  };
}

/** Own-request mode: the run stops taking new funds this long after it started (the soft deadline of every brand, etf-updater-contract) */
export function dividendSoftDeadlineMs(): number {
  return 25 * 60000;
}

/** Own-request mode: the requests get at least this long, also when the fund loop already reached the soft deadline (old fixed budget: 150 s) */
export function dividendMinBudgetMs(): number {
  return 60000;
}

/**
 * The published refresh date of each fund's Yahoo chart: `asOf` of its ranges.json entry, else of its candles.json entry (both
 * are written from the same request as the dividends in own-request mode); a fund in neither file is absent. A missing or
 * broken file counts as empty
 */
export async function dividendRefreshDates(feedRoot: URL | string): Promise<Record<string, string>> {
  const fs = await import('node:fs/promises');
  const { pathToFileURL } = await import('node:url');
  const root = feedRoot instanceof URL ? new URL(feedRoot.href.replace(/\/?$/, '/')) : new URL(pathToFileURL(String(feedRoot).replace(/\/?$/, '/')).href);
  const out: Record<string, string> = {};
  const files = [['ranges.json', 'ranges'], ['candles.json', 'candles']];
  for (let f = 0; f < files.length; f += 1) {
    const text = await fs.readFile(new URL(files[f][0], root), 'utf8').catch(() => '');
    let doc: unknown = null;
    try { doc = text ? JSON.parse(text) : null; } catch (_) { doc = null; }
    const entries = doc && typeof doc === 'object' ? (doc as Record<string, unknown>)[files[f][1]] : null;
    if (!entries || typeof entries !== 'object' || Array.isArray(entries)) continue;
    const tickers = Object.keys(entries);
    for (let i = 0; i < tickers.length; i += 1) {
      const entry = (entries as Record<string, unknown>)[tickers[i]];
      const asOf = entry && typeof entry === 'object' ? (entry as Record<string, unknown>).asOf : null;
      if (!(tickers[i] in out) && typeof asOf === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(asOf)) out[tickers[i]] = asOf;
    }
  }
  return out;
}

/**
 * Own-request mode: the order of the requests, oldest refresh first (dividendRefreshDates; a fund without a date before every
 * dated one), equal dates in row order. A budget cut then leaves the most recently refreshed funds for the next run, so every
 * fund is reached within a few runs (review EB3: "dividend keys null first" put the non-paying funds in front of every run
 * and Goldman-Sachs read the same 77 of 200 funds run after run)
 */
export function dividendQueueOrder(tickers: string[], refreshed: Record<string, string>): number[] {
  const order: number[] = [];
  for (let i = 0; i < tickers.length; i += 1) order.push(i);
  const dateOf = (i: number): string => (Object.prototype.hasOwnProperty.call(refreshed, tickers[i]) ? refreshed[tickers[i]] : '');
  order.sort((a, b) => {
    const da = dateOf(a), db = dateOf(b);
    return da < db ? -1 : da > db ? 1 : a - b;
  });
  return order;
}

/**
 * The indicated yield in % (review B-20, 2026-12-24): the yearly regular payments per share (`dividendRate`) / the last close, both
 * from the same split adjusted Yahoo history, so one special or old payment is never multiplied by a frequency. A yearly payer
 * whose newest payment is not in that history yet (no rate, or a `held` one of dividendHeldAsOf): the brand's own latest payment,
 * as paid. Null without a close, without a payment in the 12 months before `feedDay` (the newest bar of the feed) or when the
 * fund's own last bar is older than that
 */
export function dividendIndicatedYield(row: Record<string, unknown>, feedDay: string, held?: boolean): number | null {
  const metrics = (row.metrics && typeof row.metrics === 'object' ? row.metrics : {}) as Record<string, unknown>;
  const close = metrics.range52wClose, asOf = calendarIso(metrics.range52wAsOf);
  if (typeof close !== 'number' || !Number.isFinite(close) || close <= 0 || !calendarIso(feedDay)) return null;
  const from = dividendMinusMonths(feedDay, 12);
  if (asOf && asOf <= from) return null;
  let rate = typeof metrics.dividendRate === 'number' && metrics.dividendRate > 0 ? metrics.dividendRate : null;
  const own = row.distributions && typeof row.distributions === 'object' ? row.distributions as Record<string, unknown> : null;
  if ((rate === null || held) && own &&/^(annual|yearly)/i.test(String(own.frequency || ''))) {
    const date = calendarIso(own.exDate), amount = Number(String(own.dividend === null || own.dividend === undefined ? '' : own.dividend).replace(/[$,\s]/g, ''));
    if (date && date > from && Number.isFinite(amount) && amount > 0) rate = amount;
  }
  return rate === null ? null : dividendRoundTo((rate / close) * 100, 2);
}

/** What stands behind an indicated yield; it starts with "indicated", which the brands map to the code of the basis */
export function dividendIndicatedKind(value: number | null): string {
  return value === null ? 'indicated yield not computable: no regular distribution in the last 12 months of the price history'
    : 'indicated yield computed by the updater: regular distributions of a year / last close (special and old distributions left out)';
}

/**
 * Puts the indicated yield into one published object (an index row, its `metrics`, a meta.json or its `yields`): the figure under
 * each name the brands use, its text, code and kind. Only a number is replaced. `official`: the fund has an official yield, so
 * only the separate indicated figure (ProShares, VanEck, SPDR) changes
 */
export function dividendSetIndicated(target: unknown, value: number | null, official: boolean): void {
  if (!target || typeof target !== 'object') return;
  const item = target as Record<string, unknown>;
  const before = item.dividendYield, effective = item.effectiveYield;
  const names = official ? ['indicatedYield', 'indicatedDividendYield'] : ['indicatedYield', 'indicatedDividendYield', 'dividendYield', 'effectiveYield'];
  // SP-Funds and WisdomTree publish the same figure as distributionRate
  if (!official && typeof before === 'number' && item.distributionRate === before) item.distributionRate = value;
  for (let i = 0; i < names.length; i += 1) {
    if (typeof item[names[i]] !== 'number') continue;
    item[names[i]] = value;
    if (`${names[i]}Text` in item) item[`${names[i]}Text`] = value === null ? '—' : `${value.toFixed(2)}%`;
  }
  if (official) return;
  if (typeof before === 'number') {
    if (typeof item.dividendYieldKind === 'string') item.dividendYieldKind = dividendIndicatedKind(value);
    if (typeof item.dividendYieldBasisText === 'string') item.dividendYieldBasisText = dividendIndicatedKind(value);
  }
  if (typeof effective === 'number' && typeof item.effectiveYieldBasis === 'string') item.effectiveYieldBasis = dividendIndicatedKind(value);
  if (value !== null) return;
  const codes = ['dividendYieldBasis', 'dividendYieldSource', 'effectiveYieldBasisCode'];
  for (let i = 0; i < codes.length; i += 1) if (item[codes[i]] === 'indicated') item[codes[i]] = null;
  const flags = ['dividendYieldComputed', 'effectiveYieldComputed'];
  for (let i = 0; i < flags.length; i += 1) if (item[flags[i]] === true) item[flags[i]] = false;
}

/**
 * Fresh meta.json objects that dividendHeldMeta kept back from the fund loop's write, by file URL; dividendWriteIndicated uses them
 * up. Kept on the function itself: a top-level const would not exist yet while the `await main()` above this block runs
 */
function dividendHeld(): Record<string, Record<string, unknown>> {
  const store = dividendHeld as unknown as { files?: Record<string, Record<string, unknown>> };
  if (!store.files) store.files = {};
  return store.files;
}

/** Sorted JSON of a meta.json without its time stamps: equal texts mean the same published content */
function dividendMetaText(value: unknown): string {
  return JSON.stringify(value, (key, item) => {
    if (key === 'generatedAt' || key === 'catalogReadAt' || key === 'savedAt') return undefined;
    if (!item || typeof item !== 'object' || Array.isArray(item)) return item;
    const sorted: Record<string, unknown> = {}, names = Object.keys(item).sort();
    for (let i = 0; i < names.length; i += 1) sorted[names[i]] = (item as Record<string, unknown>)[names[i]];
    return sorted;
  });
}

/** The indicated figure in every part of a meta.json that can carry it */
function dividendSetMeta(meta: Record<string, unknown>, value: number | null, official: boolean): void {
  dividendSetIndicated(meta, value, official);
  dividendSetIndicated(meta.yields, value, official);
  dividendSetIndicated(meta.metrics, value, official);
}

/**
 * Wraps the meta in the fund loop's write: `writeIfChanged(file, await dividendHeldMeta(file, meta))`. The loop knows only its own
 * indicated figure, withDividends puts the final one in later; without this every run would write the file twice and give an
 * unchanged fund a new time stamp. When the published file differs from `meta` in that figure alone, the published content is
 * returned (nothing to write) and `meta` waits for dividendWriteIndicated, which writes it if the final figure moved
 */
export async function dividendHeldMeta<T>(file: URL | string, meta: T): Promise<T> {
  const fs = await import('node:fs/promises');
  const { pathToFileURL } = await import('node:url');
  const url = file instanceof URL ? file : pathToFileURL(file);
  delete dividendHeld()[url.href];
  let published: Record<string, unknown> | null = null;
  try { published = JSON.parse(await fs.readFile(url, 'utf8')); } catch (_) { published = null; }
  if (!published || typeof published !== 'object' || Array.isArray(published)) return meta;
  const text = dividendMetaText(published);
  if (dividendMetaText(meta) === text) return meta;
  const parts = [published.yields, published.metrics, published];
  const names = ['indicatedYield', 'indicatedDividendYield', 'dividendYield', 'effectiveYield'];
  for (let n = 0; n < names.length; n += 1) {
    for (let i = 0; i < parts.length; i += 1) {
      const part = parts[i] as Record<string, unknown> | null | undefined;
      if (!part || typeof part !== 'object' || !(names[n] in part)) continue;
      const value = part[names[n]];
      if (value !== null && typeof value !== 'number') continue;
      for (let k = 0; k < 2; k += 1) {
        const settled = JSON.parse(JSON.stringify(meta)) as Record<string, unknown>;
        dividendSetMeta(settled, value, k === 1);
        if (dividendMetaText(settled) !== text) continue;
        dividendHeld()[url.href] = JSON.parse(JSON.stringify(meta)) as Record<string, unknown>;
        return published as unknown as T;
      }
    }
  }
  return meta;
}

/**
 * The same figure in the fund's published meta.json (`dataFile` under `feedRoot`), which the fund loop wrote before the rate was
 * known, or the meta that dividendHeldMeta kept back. The file keeps its indent and is written only when its content changes; a
 * missing or broken file is left alone
 */
export async function dividendWriteIndicated(feedRoot: URL | string, dataFile: string, value: number | null, official: boolean): Promise<boolean> {
  const fs = await import('node:fs/promises');
  const { pathToFileURL } = await import('node:url');
  const root = feedRoot instanceof URL ? new URL(feedRoot.href.replace(/\/?$/, '/')) : new URL(pathToFileURL(String(feedRoot).replace(/\/?$/, '/')).href);
  const file = new URL(dataFile, root);
  const text = await fs.readFile(file, 'utf8').catch(() => '');
  let meta: Record<string, unknown> | null = null;
  try { meta = text ? JSON.parse(text) : null; } catch (_) { meta = null; }
  if (!meta || typeof meta !== 'object' || Array.isArray(meta)) return false;
  const held = dividendHeld()[file.href];
  delete dividendHeld()[file.href];
  const published = held ? dividendMetaText(meta) : '';
  if (held) meta = held;
  dividendSetMeta(meta, value, official);
  if (held && dividendMetaText(meta) === published) return false;
  const indent = /^\{\r?\n( +)/.exec(text);
  const next = JSON.stringify(meta, null, indent ? indent[1].length : 0) + (text.slice(-1) === '\n' ? '\n' : '');
  if (next === text) return false;
  const temporary = new URL(`${file.href}.tmp-${process.pid}`);
  await fs.writeFile(temporary, next);
  await fs.rename(temporary, file);
  return true;
}

export type DividendsOptions = {
  /** Tap mode: `dividendsTap(...).seen` of the swing request */
  charts?: Record<string, DividendsChart | null>;
  /** Own-request mode: GETs swingChartUrl(ticker) through the brand's own Yahoo fetch, returns the body text or parsed JSON */
  fetchChart?: (url: string, ticker: string) => Promise<unknown>;
  /** Own-request mode: the funds this run updated; always pass it (`[]` under SKIP_YAHOO) */
  tickers?: string[] | null;
  /** The previously published index rows: a fund that is not recomputed keeps their dividend keys */
  previous?: unknown[] | null;
  /** Own-request mode: parallel chart requests, default 4 */
  concurrency?: number;
  /** Own-request mode: time for all requests (tests); default the time left to `deadlineAt`, at least dividendMinBudgetMs() */
  budgetMs?: number;
  /** Own-request mode: epoch ms of the run's soft deadline; default process start + dividendSoftDeadlineMs() */
  deadlineAt?: number;
  /** One call per failed chart, for the brand's log */
  onError?: (ticker: string, error: unknown) => void;
  /** The budget line, printed whenever the budget leaves funds unread (default console.warn: visible without VERBOSE) */
  log?: (line: string) => void;
};

/**
 * The index rows with the eight dividend keys in every `metrics`, after the swing keys and before `returnsBasis` and
 * `performanceAsOf`. Wired once: `withDividends(feedRoot, await withSwing(...), options)`.
 * - Tap mode (`charts`): a fund with a complete chart gets fresh keys, an incomplete chart is reported and keeps the published keys
 * - Own-request mode (`fetchChart`): one swingChartUrl request per fund of `tickers`, oldest refresh first (dividendQueueOrder over
 *   the published ranges.json and candles.json of `feedRoot`), until the soft deadline (`deadlineAt`, at least dividendMinBudgetMs());
 *   funds left unread keep their published keys and are named in one `[ dividend  ]` budget line through `log`
 * - A fund whose dividendYieldBasis is `indicated` gets dividendIndicatedYield in the row and in its meta.json
 * - A failed source never changes a published fund (`previous`, else the row's own keys); a row without `dataFile` gets
 *   dividendsEmpty(); a row without a `metrics` object is left as it is
 */
export async function withDividends<T>(feedRoot: URL | string, funds: T[], options?: DividendsOptions): Promise<T[]> {
  const opts: DividendsOptions = options || {};
  const list = Array.isArray(funds) ? funds : [];
  const rows = list.map((fund) => fund as unknown as Record<string, unknown>);
  const keys = Object.keys(dividendsEmpty());
  const tickerOf = (row: unknown): string => (row && typeof row === 'object' && typeof (row as Record<string, unknown>).ticker === 'string' ? String((row as Record<string, unknown>).ticker) : '');
  const hasData = (row: Record<string, unknown>): boolean => !!row && typeof row === 'object' && !!row.metrics && typeof row.metrics === 'object' && typeof row.dataFile === 'string' && row.dataFile !== '';
  const core = dividendCoreKeys();
  // published = the six keys of 2026-11-14 present; paymentsPerYear and payFrequency are null until a fresh chart fills them
  const own = (row: unknown): DividendRow | null => {
    const metrics = row && typeof row === 'object' ? (row as Record<string, unknown>).metrics : null;
    if (!metrics || typeof metrics !== 'object') return null;
    for (let k = 0; k < core.length; k += 1) if (!(core[k] in (metrics as Record<string, unknown>))) return null;
    const out = dividendsEmpty() as unknown as Record<string, unknown>;
    for (let k = 0; k < keys.length; k += 1) {
      if (keys[k] in (metrics as Record<string, unknown>)) out[keys[k]] = (metrics as Record<string, unknown>)[keys[k]];
    }
    return out as unknown as DividendRow;
  };
  const before: Record<string, unknown> = {};
  const previous = Array.isArray(opts.previous) ? opts.previous : [];
  for (let i = 0; i < previous.length; i += 1) if (tickerOf(previous[i])) before[tickerOf(previous[i])] = previous[i];
  const published = (row: Record<string, unknown>): DividendRow => own(before[tickerOf(row)]) || own(row) || dividendsEmpty();
  const computed: Array<DividendRow | null> = rows.map(() => null);
  const held: boolean[] = [];
  const isHeld = (chart: DividendsChart): boolean => dividendHeldAsOf(chart.events, chart.asOf, chart.firstDay) !== chart.asOf;
  const report = (ticker: string, error: unknown): void => { if (opts.onError) opts.onError(ticker, error); };
  if (opts.charts && typeof opts.charts === 'object') {
    const charts = opts.charts;
    for (let i = 0; i < rows.length; i += 1) {
      if (!hasData(rows[i])) continue;
      const ticker = tickerOf(rows[i]);
      if (!Object.prototype.hasOwnProperty.call(charts, ticker)) continue;
      const chart = charts[ticker];
      if (chart) { computed[i] = dividendRow(dividendListedChart(chart, rows[i])); held[i] = isHeld(chart); }
      else report(ticker, new Error('Yahoo chart is not a complete daily history'));
    }
  } else if (opts.fetchChart) {
    const fetchChart = opts.fetchChart;
    const wanted = Array.isArray(opts.tickers) ? opts.tickers.map((t) => String(t)) : null;
    const picked: number[] = [];
    for (let i = 0; i < rows.length; i += 1) if (hasData(rows[i]) && !(wanted && wanted.indexOf(tickerOf(rows[i])) < 0)) picked.push(i);
    const refreshed = await dividendRefreshDates(feedRoot);
    const queue = dividendQueueOrder(picked.map((i) => tickerOf(rows[i])), refreshed).map((k) => picked[k]);
    const started = Date.now();
    const deadlineAt = opts.deadlineAt !== undefined && Number.isFinite(Number(opts.deadlineAt)) ? Number(opts.deadlineAt) : started - process.uptime() * 1000 + dividendSoftDeadlineMs();
    const budget = opts.budgetMs !== undefined && Number.isFinite(Number(opts.budgetMs)) ? Math.max(0, Number(opts.budgetMs)) : Math.max(dividendMinBudgetMs(), deadlineAt - started);
    let next = 0, spent = false;
    const worker = async (): Promise<void> => {
      while (next < queue.length) {
        if (Date.now() - started >= budget) { spent = true; return; }
        const index = queue[next];
        next += 1;
        const ticker = tickerOf(rows[index]);
        try {
          const chart = dividendsFromChart(await fetchChart(swingChartUrl(ticker), ticker));
          if (!chart) throw new Error('Yahoo chart is not a complete daily history');
          computed[index] = dividendRow(dividendListedChart(chart, rows[index]));
          held[index] = isHeld(chart);
        } catch (error) {
          report(ticker, error);
        }
      }
    };
    const lanes = Math.max(1, Math.min(queue.length || 1, Math.floor(Number(opts.concurrency) || 4)));
    const workers: Array<Promise<void>> = [];
    for (let i = 0; i < lanes; i += 1) workers.push(worker());
    await Promise.all(workers);
    if (spent) {
      const left = queue.slice(next).map((i) => tickerOf(rows[i]));
      const line = `[ ${'dividend'.padEnd(9)} ] budget of ${Math.round(budget / 1000)} s reached: ${left.length} of ${queue.length} funds not read this run (oldest refresh first next run), their published dividend metrics and chart data kept: ${left.slice(0, 10).join(', ')}${left.length > 10 ? ` and ${left.length - 10} more` : ''}`;
      (opts.log || ((text: string) => console.warn(text)))(line);
    }
  }
  const out: T[] = [];
  let feedDay = '';
  for (let i = 0; i < rows.length; i += 1) {
    const bars = rows[i] && typeof rows[i] === 'object' ? rows[i].metrics as Record<string, unknown> | null : null;
    const day = bars && typeof bars === 'object' ? calendarIso(bars.range52wAsOf) : null;
    if (day && day > feedDay) feedDay = day;
  }
  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i];
    if (!row || typeof row !== 'object' || !row.metrics || typeof row.metrics !== 'object') { out.push(list[i]); continue; }
    const values = (hasData(row) ? computed[i] || published(row) : dividendsEmpty()) as unknown as Record<string, unknown>;
    // the dividend keys go in front of returnsBasis and performanceAsOf, which stay the last two keys (metrics contract)
    const metrics: Record<string, unknown> = {}, old = row.metrics as Record<string, unknown>, tail = ['returnsBasis', 'performanceAsOf'];
    const oldKeys = Object.keys(old);
    for (let k = 0; k < oldKeys.length; k += 1) if (tail.indexOf(oldKeys[k]) < 0 && keys.indexOf(oldKeys[k]) < 0) metrics[oldKeys[k]] = old[oldKeys[k]];
    for (let k = 0; k < keys.length; k += 1) metrics[keys[k]] = values[keys[k]];
    for (let k = 0; k < tail.length; k += 1) if (tail[k] in old) metrics[tail[k]] = old[tail[k]];
    const done: Record<string, unknown> = { ...row, metrics };
    if (hasData(row)) {
      const official = metrics.dividendYieldBasis !== 'indicated';
      const indicated = dividendIndicatedYield(done, feedDay, held[i]);
      dividendSetIndicated(metrics, indicated, official);
      dividendSetIndicated(done, indicated, official);
      await dividendWriteIndicated(feedRoot, String(row.dataFile), indicated, official);
    }
    out.push(done as unknown as T);
  }
  return out;
}
// </dividends>

// <benchmark> shared block of .claude/tools/etfs/etf-std/benchmark.block.ts, applied by apply-block.ts: never edit it in one repo
// Fund against SPY and QQQ from the Yahoo daily chart the swing and dividends blocks already request (plan
// .claude/docs/open-items/etf-benchmark-screeners-plan.md, section 3.1): `close` (split adjusted) for price metrics,
// `adjclose` (dividend and split adjusted) for total-return metrics. Two benchmark requests per run, kept in memory.
// No top-level consts (the block sits after `await main()`), no wall clock in any formula: a rerun on the same answers
// gives the same values. Horizons start on the calendar date H years before the last bar (Feb 29 -> Feb 28); Stocks
// `priceReturns` steps back H × 365.25 days, so the two pick the same bar unless a bar sits on the day in between.
// `fromStart: false`: days on another price scale were cut off the start (onOneScale), so there is no return since inception.
export type BenchSeries = { dates: string[]; close: number[]; adj: number[]; fromStart?: boolean };

/** The 32 benchmark keys of an index row's `metrics`, in key order; a key left out means "keep the published value" */
export type BenchmarkRow = Record<string, number | string | null>;

/** { SPY, QQQ }: null for a benchmark whose chart failed this run */
export type Benchmarks = Record<string, BenchSeries | null>;

export function benchmarkTickers(): string[] {
  return ['SPY', 'QQQ'];
}

/** 'SPY' -> 'Spy', 'QQQ' -> 'Qqq': the key suffix of a benchmark */
export function benchmarkSuffix(ticker: string): string {
  const t = String(ticker).toUpperCase();
  return t.charAt(0) + t.slice(1).toLowerCase();
}

/** Horizons in years of perf, maxDrawdown and vs */
function benchHorizons(): number[] {
  return [1, 3, 5, 10];
}

/** The eleven keys of one benchmark, in key order */
function benchKeysOf(ticker: string): string[] {
  const b = benchmarkSuffix(ticker);
  return [`vs${b}1y`, `vs${b}3y`, `vs${b}5y`, `vs${b}10y`, `beta1y${b}`, `corr1y${b}`, `upCapture3y${b}`, `downCapture3y${b}`, `relStrength3m${b}`, `stressReturn${b}`, `stressBasis${b}`];
}

/** The 32 keys in key order: perf, perfSi, maxDrawdown, the eleven of SPY, the eleven of QQQ, benchmarkAsOf */
export function benchmarkKeys(): string[] {
  const out: string[] = [];
  const horizons = benchHorizons();
  for (let i = 0; i < horizons.length; i += 1) out.push(`perf${horizons[i]}y`);
  out.push('perfSi');
  for (let i = 0; i < horizons.length; i += 1) out.push(`maxDrawdown${horizons[i]}y`);
  const tickers = benchmarkTickers();
  for (let i = 0; i < tickers.length; i += 1) {
    const keys = benchKeysOf(tickers[i]);
    for (let k = 0; k < keys.length; k += 1) out.push(keys[k]);
  }
  out.push('benchmarkAsOf');
  return out;
}

/** 32 nulls: a catalog-only row and a fund without a chart carry this */
export function benchmarkEmpty(): BenchmarkRow {
  const out: BenchmarkRow = {};
  const keys = benchmarkKeys();
  for (let k = 0; k < keys.length; k += 1) out[keys[k]] = null;
  return out;
}

/** 2 decimals, null for a non-finite value, never -0 */
function benchRound(value: number): number | null {
  if (!Number.isFinite(value)) return null;
  const r = Math.round(value * 100) / 100;
  return r === 0 ? 0 : r;
}

function benchPositive(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

function benchDayMs(iso: string): number {
  return Date.parse(`${iso}T00:00:00Z`);
}

/** The calendar date `years` before an ISO date, Feb 29 -> Feb 28 */
function benchYearsBack(iso: string, years: number): string {
  const year = String(Number(iso.slice(0, 4)) - years);
  const rest = iso.slice(4);
  return `${'0000'.slice(year.length)}${year}${rest === '-02-29' ? '-02-28' : rest}`;
}

/** Index of the last date on or before `iso`, -1 when every date is after it */
function benchOnOrBefore(dates: string[], iso: string): number {
  let lo = 0, hi = dates.length - 1, found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (dates[mid] <= iso) { found = mid; lo = mid + 1; } else hi = mid - 1;
  }
  return found;
}

/** start(H) on `dates` up to its last date: null when the series starts after the anchor or the bar is more than 7 days before it */
function benchStart(dates: string[], years: number): number | null {
  if (!dates.length) return null;
  const anchor = benchYearsBack(dates[dates.length - 1], years);
  if (dates[0] > anchor) return null;
  const i = benchOnOrBefore(dates, anchor);
  if (i < 0 || benchDayMs(anchor) - benchDayMs(dates[i]) > 7 * 86400000) return null;
  return i;
}

/**
 * The Yahoo daily chart answer (text or parsed JSON, swingChartUrl) as a close and adjusted-close series. Null (a failed
 * source) under the rules of dividendsFromChart: no result, bars other than daily, no finite `meta.firstTradeDate`, first bar
 * more than 31 days after it; and when `indicators.adjclose[0].adjclose` is missing or fewer than 2 bars have both closes
 * finite and positive. The date of a bar is the UTC day of its timestamp; a repeated day keeps the later bar. Only the days
 * on the price scale of the last close are kept (onOneScale), fewer than 2 of them are a failed source too
 */
export function benchSeriesFromChart(payload: unknown): BenchSeries | null {
  let json: unknown = payload;
  if (typeof payload === 'string') {
    try { json = JSON.parse(payload); } catch (_) { return null; }
  }
  const chart = json && typeof json === 'object' ? (json as { chart?: { result?: unknown } }).chart : undefined;
  const results = chart && Array.isArray(chart.result) ? chart.result : null;
  const result = results && results[0] && typeof results[0] === 'object' ? (results[0] as Record<string, unknown>) : null;
  if (!result) return null;
  const meta = result.meta && typeof result.meta === 'object' ? (result.meta as Record<string, unknown>) : {};
  if (typeof meta.dataGranularity === 'string' && meta.dataGranularity !== '1d') return null;
  const stamps = Array.isArray(result.timestamp) ? (result.timestamp as unknown[]) : [];
  let first = Infinity;
  for (let i = 0; i < stamps.length; i += 1) {
    const stamp = stamps[i];
    if (typeof stamp === 'number' && Number.isFinite(stamp) && stamp < first) first = stamp;
  }
  if (first === Infinity) return null;
  const listed = meta.firstTradeDate;
  if (typeof listed !== 'number' || !Number.isFinite(listed)) return null;
  if (first - listed > 31 * 86400) return null;
  const indicators = result.indicators && typeof result.indicators === 'object' ? (result.indicators as Record<string, unknown>) : {};
  const quotes = Array.isArray(indicators.quote) ? (indicators.quote as unknown[]) : [];
  const quote = quotes[0] && typeof quotes[0] === 'object' ? (quotes[0] as Record<string, unknown>) : {};
  const adjusted = Array.isArray(indicators.adjclose) ? (indicators.adjclose as unknown[]) : [];
  const adjBlock = adjusted[0] && typeof adjusted[0] === 'object' ? (adjusted[0] as Record<string, unknown>) : {};
  if (!Array.isArray(adjBlock.adjclose)) return null;
  const adjs = adjBlock.adjclose as unknown[];
  const closes = Array.isArray(quote.close) ? (quote.close as unknown[]) : [];
  const out: BenchSeries = { dates: [], close: [], adj: [] };
  for (let i = 0; i < stamps.length; i += 1) {
    const stamp = stamps[i], close = closes[i], adj = adjs[i];
    if (typeof stamp !== 'number' || !Number.isFinite(stamp) || !benchPositive(close) || !benchPositive(adj)) continue;
    const date = new Date(stamp * 1000).toISOString().slice(0, 10);
    const n = out.dates.length;
    if (n && out.dates[n - 1] === date) { out.close[n - 1] = close; out.adj[n - 1] = adj; continue; }
    if (n && out.dates[n - 1] > date) continue; // out of order: never rewrite the past
    out.dates.push(date); out.close.push(close); out.adj.push(adj);
  }
  const days = out.dates.map((date, i) => ({ date, close: out.close[i], adj: out.adj[i] }));
  const kept = onOneScale(days);
  if (kept.length < 2) return null;
  if (kept.length === days.length) return out;
  const cut: BenchSeries = { dates: kept.map((day) => day.date), close: kept.map((day) => day.close), adj: kept.map((day) => day.adj) };
  if (!scaleReachesStart(days, kept)) cut.fromStart = false;
  return cut;
}

/** The dates present in both series, with both closes of each */
function benchCommon(fund: BenchSeries, bench: BenchSeries): { dates: string[]; fc: number[]; fa: number[]; bc: number[]; ba: number[] } {
  const at: Record<string, number> = {};
  for (let i = 0; i < bench.dates.length; i += 1) at[bench.dates[i]] = i;
  const out = { dates: [] as string[], fc: [] as number[], fa: [] as number[], bc: [] as number[], ba: [] as number[] };
  for (let i = 0; i < fund.dates.length; i += 1) {
    const k = at[fund.dates[i]];
    if (k === undefined) continue;
    out.dates.push(fund.dates[i]); out.fc.push(fund.close[i]); out.fa.push(fund.adj[i]); out.bc.push(bench.close[k]); out.ba.push(bench.adj[k]);
  }
  return out;
}

/**
 * The benchmark's latest fall of 10% or more on its closes inside the last 5 years up to its last bar: the running peak
 * starts as the highest close of the whole series up to the window start, an episode runs from a peak to the lowest close
 * before the close gets back to that peak (or the series ends); the one with the latest trough wins. Null when none
 */
export function benchmarkStress(bench: BenchSeries): { peak: string; trough: string; fall: number } | null {
  const c = bench.close, d = bench.dates;
  if (d.length < 2) return null;
  let from = benchOnOrBefore(d, benchYearsBack(d[d.length - 1], 5));
  if (from < 0) from = 0;
  let peak = 0;
  for (let i = 0; i <= from; i += 1) if (c[i] >= c[peak]) peak = i;
  let best: { p: number; t: number } | null = null, cur: { p: number; t: number } | null = null;
  for (let i = from; i < d.length; i += 1) {
    if (c[i] >= c[peak]) {
      if (cur && c[cur.t] / c[cur.p] - 1 <= -0.1) best = cur;
      peak = i; cur = null;
      continue;
    }
    if (!cur || c[i] < c[cur.t]) cur = { p: peak, t: i };
  }
  if (cur && c[cur.t] / c[cur.p] - 1 <= -0.1) best = cur;
  return best ? { peak: d[best.p], trough: d[best.t], fall: (c[best.t] / c[best.p] - 1) * 100 } : null;
}

/** pow(product of (1 + r), 1 / n) - 1 of the fund over the benchmark's, × 100; null below 6 months or a flat benchmark */
function benchCapture(fund: number, bench: number, months: number): number | null {
  if (months < 6) return null;
  const b = Math.pow(bench, 1 / months) - 1;
  return b === 0 ? null : benchRound(((Math.pow(fund, 1 / months) - 1) / b) * 100);
}

/** The eleven keys of one benchmark plus the asOf of the common series (empty object for a stale fund chart) */
function benchAgainst(fund: BenchSeries, bench: BenchSeries, ticker: string): { values: BenchmarkRow; asOf: string | null } {
  const keys = benchKeysOf(ticker);
  const values: BenchmarkRow = {};
  const fundEnd = fund.dates[fund.dates.length - 1], benchEnd = bench.dates[bench.dates.length - 1];
  // a fund chart more than 7 days older than the benchmark's: stale, its keys keep the published values
  if (benchDayMs(benchEnd) - benchDayMs(fundEnd) > 7 * 86400000) return { values, asOf: null };
  for (let k = 0; k < keys.length; k += 1) values[keys[k]] = null;
  const m = benchCommon(fund, bench);
  const n = m.dates.length;
  if (n < 2) return { values, asOf: n ? m.dates[n - 1] : null };
  const e = n - 1;
  const horizons = benchHorizons();
  for (let h = 0; h < horizons.length; h += 1) {
    const years = horizons[h];
    const s = fund.dates[0] > benchYearsBack(m.dates[e], years) ? null : benchStart(m.dates, years);
    if (s === null) continue;
    const growth = (x: number[]): number => (Math.pow(x[e] / x[s], 1 / years) - 1) * 100;
    values[keys[h]] = benchRound(growth(m.fa) - growth(m.ba));
  }
  // beta and correlation of daily log returns of adjclose over the last 252 returns
  if (n >= 253) {
    const x: number[] = [], y: number[] = [];
    for (let i = n - 252; i < n; i += 1) { x.push(Math.log(m.ba[i] / m.ba[i - 1])); y.push(Math.log(m.fa[i] / m.fa[i - 1])); }
    let mx = 0, my = 0;
    for (let i = 0; i < x.length; i += 1) { mx += x[i]; my += y[i]; }
    mx /= x.length; my /= y.length;
    let sxy = 0, sxx = 0, syy = 0;
    for (let i = 0; i < x.length; i += 1) { sxy += (x[i] - mx) * (y[i] - my); sxx += (x[i] - mx) * (x[i] - mx); syy += (y[i] - my) * (y[i] - my); }
    if (sxx > 0) {
      values[keys[4]] = benchRound(sxy / sxx);
      if (syy > 0) values[keys[5]] = benchRound(sxy / Math.sqrt(sxx * syy));
    }
  }
  // up and down capture over the last 36 complete calendar months (month ends = last common bar of each month)
  const lastMonth = m.dates[e].slice(0, 7);
  const ends: number[] = [];
  for (let i = 0; i < e; i += 1) {
    if (m.dates[i].slice(0, 7) === lastMonth) break;
    if (m.dates[i + 1].slice(0, 7) !== m.dates[i].slice(0, 7)) ends.push(i);
  }
  if (ends.length >= 37) {
    const used = ends.slice(ends.length - 37);
    let fu = 1, bu = 1, nu = 0, fd = 1, bd = 1, nd = 0;
    for (let k = 1; k < used.length; k += 1) {
      const fr = m.fa[used[k]] / m.fa[used[k - 1]], br = m.ba[used[k]] / m.ba[used[k - 1]];
      if (br > 1) { fu *= fr; bu *= br; nu += 1; } else if (br < 1) { fd *= fr; bd *= br; nd += 1; }
    }
    values[keys[6]] = benchCapture(fu, bu, nu);
    values[keys[7]] = benchCapture(fd, bd, nd);
  }
  // relative strength: 63-bar price change of the fund minus the benchmark's, on the common series
  if (n >= 64) values[keys[8]] = benchRound((m.fc[e] / m.fc[e - 63] - m.bc[e] / m.bc[e - 63]) * 100);
  // the fund in the benchmark's latest 10% fall: total return from the peak date to the trough date
  const stress = benchmarkStress(bench);
  if (stress) {
    const p = benchOnOrBefore(fund.dates, stress.peak), t = benchOnOrBefore(fund.dates, stress.trough);
    if (p >= 0 && t >= 0 && fund.dates[p] === stress.peak && fund.dates[t] === stress.trough) {
      values[keys[9]] = benchRound((fund.adj[t] / fund.adj[p] - 1) * 100);
      values[keys[10]] = `${String(ticker).toUpperCase()} ${Math.round(stress.fall)}% ${stress.peak} to ${stress.trough}`;
    }
  }
  return { values, asOf: m.dates[e] };
}

/**
 * The 32 keys of one fund: perf (price, `close`), perfSi, maxDrawdown (total return, `adj`), then per benchmark vs, beta,
 * correlation, captures, relative strength and the stress pair, then benchmarkAsOf. `null`, never 0, where a rule says so;
 * the keys of a benchmark that is null in `benchmarks` (failed chart) or of a stale fund chart are left out (keep published)
 */
export function benchmarkRow(fund: BenchSeries, benchmarks: Benchmarks): BenchmarkRow {
  const all: BenchmarkRow = {};
  const d = fund.dates, end = d.length - 1;
  const horizons = benchHorizons();
  for (let h = 0; h < horizons.length; h += 1) {
    const s = end >= 0 ? benchStart(d, horizons[h]) : null;
    all[`perf${horizons[h]}y`] = s === null ? null : benchRound((fund.close[end] / fund.close[s] - 1) * 100);
    let dd: number | null = null;
    if (s !== null) {
      let peak = 0, low = 0;
      for (let i = s; i <= end; i += 1) {
        if (fund.adj[i] > peak) peak = fund.adj[i];
        const fall = fund.adj[i] / peak - 1;
        if (fall < low) low = fall;
      }
      dd = benchRound(low * 100);
    }
    all[`maxDrawdown${horizons[h]}y`] = dd;
  }
  all.perfSi = d.length >= 253 && fund.fromStart !== false ? benchRound((fund.close[end] / fund.close[0] - 1) * 100) : null;
  let asOf: string | null = null;
  const tickers = benchmarkTickers();
  for (let i = 0; i < tickers.length; i += 1) {
    const bench = benchmarks ? benchmarks[tickers[i]] : null;
    if (!bench || !bench.dates || bench.dates.length < 2 || end < 0) continue;
    const against = benchAgainst(fund, bench, tickers[i]);
    const keys = benchKeysOf(tickers[i]);
    for (let k = 0; k < keys.length; k += 1) if (keys[k] in against.values) all[keys[k]] = against.values[keys[k]];
    if (asOf === null && against.asOf) asOf = against.asOf;
  }
  all.benchmarkAsOf = asOf || (end >= 0 ? d[end] : null);
  const out: BenchmarkRow = {};
  const keys = benchmarkKeys();
  for (let k = 0; k < keys.length; k += 1) if (keys[k] in all) out[keys[k]] = all[keys[k]];
  return out;
}

/**
 * The SPY and QQQ daily charts through the brand's own Yahoo fetch, once per run and before any fund chart. A failed or
 * incomplete chart is null (its eleven keys keep the published values for every fund) and is reported once
 */
export async function benchmarkLoad(fetchChart: (url: string, ticker: string) => Promise<unknown>, onError?: (ticker: string, error: unknown) => void): Promise<Benchmarks> {
  const out: Benchmarks = {};
  const tickers = benchmarkTickers();
  for (let i = 0; i < tickers.length; i += 1) {
    const ticker = tickers[i];
    try {
      const series = benchSeriesFromChart(await fetchChart(swingChartUrl(ticker), ticker));
      if (!series) throw new Error('Yahoo chart is not a complete daily history with adjusted closes');
      out[ticker] = series;
    } catch (error) {
      out[ticker] = null;
      if (onError) onError(ticker, error);
    }
  }
  return out;
}

/**
 * Wraps the fetch of the swing request (Yahoo-mode brands) or of the dividends request (history-mode brands): every answer
 * also fills `seen[ticker]` with the fund's 32 values (null for an incomplete chart), the payload goes back untouched; only
 * the values are kept, never the series; a rejected fetch stores nothing and rethrows
 */
export function benchmarkTap(fetchChart: (url: string, ticker: string) => Promise<unknown>, benchmarks: Benchmarks): { fetchChart: (url: string, ticker: string) => Promise<unknown>; seen: Record<string, BenchmarkRow | null> } {
  const seen: Record<string, BenchmarkRow | null> = {};
  return {
    seen,
    fetchChart: async (url: string, ticker: string): Promise<unknown> => {
      const payload = await fetchChart(url, ticker);
      const series = benchSeriesFromChart(payload);
      seen[ticker] = series ? benchmarkRow(series, benchmarks) : null;
      return payload;
    },
  };
}

export type BenchmarkOptions = {
  /** `benchmarkTap(...).seen`; `{}` under SKIP_YAHOO */
  rows?: Record<string, BenchmarkRow | null>;
  /** The previously published index rows: a fund without fresh values keeps their benchmark keys */
  previous?: unknown[] | null;
  /** One call per fund whose chart was incomplete, for the brand's log */
  onError?: (ticker: string, error: unknown) => void;
};

/**
 * The index rows with the 32 benchmark keys in every `metrics`, after the dividend keys and before `returnsBasis` and
 * `performanceAsOf`. Wired once: `withBenchmark(feedRoot, await withDividends(...), options)`.
 * - A fund in `rows` with values gets them key by key (a key left out keeps the published value); in `rows` with null is
 *   reported and keeps the published keys; absent keeps the published keys silently
 * - Published keys: `previous` (by ticker) first, else the row's own, else null; a row without `dataFile` gets
 *   benchmarkEmpty(); a row without a `metrics` object is left as it is
 */
export async function withBenchmark<T>(feedRoot: URL | string, funds: T[], options?: BenchmarkOptions): Promise<T[]> {
  const opts: BenchmarkOptions = options || {};
  const list = Array.isArray(funds) ? funds : [];
  const keys = benchmarkKeys();
  const tail = ['returnsBasis', 'performanceAsOf'];
  const tickerOf = (row: unknown): string => (row && typeof row === 'object' && typeof (row as Record<string, unknown>).ticker === 'string' ? String((row as Record<string, unknown>).ticker) : '');
  const metricsOf = (row: unknown): Record<string, unknown> | null => {
    const metrics = row && typeof row === 'object' ? (row as Record<string, unknown>).metrics : null;
    return metrics && typeof metrics === 'object' ? (metrics as Record<string, unknown>) : null;
  };
  const before: Record<string, unknown> = {};
  const previous = Array.isArray(opts.previous) ? opts.previous : [];
  for (let i = 0; i < previous.length; i += 1) if (tickerOf(previous[i])) before[tickerOf(previous[i])] = previous[i];
  const rows = opts.rows && typeof opts.rows === 'object' ? opts.rows : {};
  const out: T[] = [];
  for (let i = 0; i < list.length; i += 1) {
    const row = list[i] as unknown as Record<string, unknown>;
    const old = metricsOf(row);
    if (!old) { out.push(list[i]); continue; }
    const values: Record<string, unknown> = benchmarkEmpty();
    if (typeof row.dataFile === 'string' && row.dataFile !== '') {
      const ticker = tickerOf(row);
      const earlier = metricsOf(before[ticker]);
      const published = earlier && keys.some((key) => key in earlier) ? earlier : old;
      for (let k = 0; k < keys.length; k += 1) if (keys[k] in published) values[keys[k]] = published[keys[k]];
      if (Object.prototype.hasOwnProperty.call(rows, ticker)) {
        const fresh = rows[ticker];
        if (fresh) {
          for (let k = 0; k < keys.length; k += 1) if (fresh[keys[k]] !== undefined) values[keys[k]] = fresh[keys[k]];
        } else if (opts.onError) {
          opts.onError(ticker, new Error('Yahoo chart is not a complete daily history with adjusted closes'));
        }
      }
    }
    // the benchmark keys go in front of returnsBasis and performanceAsOf, which stay the last two keys (metrics contract)
    const metrics: Record<string, unknown> = {};
    const oldKeys = Object.keys(old);
    for (let k = 0; k < oldKeys.length; k += 1) if (tail.indexOf(oldKeys[k]) < 0 && keys.indexOf(oldKeys[k]) < 0) metrics[oldKeys[k]] = old[oldKeys[k]];
    for (let k = 0; k < keys.length; k += 1) metrics[keys[k]] = values[keys[k]];
    for (let k = 0; k < tail.length; k += 1) if (tail[k] in old) metrics[tail[k]] = old[tail[k]];
    out.push({ ...row, metrics } as unknown as T);
  }
  return out;
}
// </benchmark>

// <price-ranges> shared block of .claude/tools/etfs/etf-std/price-ranges.block.ts, applied by apply-block.ts: never edit it in one repo
// `api/<feed>/ranges.json`: the lowest and highest daily close of nine windows (1W to 10Y) per fund, read by the accounts
// app (workspace pattern .claude/docs/patterns/price-ranges-feed, plan .claude/docs/plans/price-ranges.md section 7). The
// rules and the file text are those of Stocks scripts/metrics/ranges.ts; etf-std/blocks.test.ts runs both on the shared
// test vector and on one price set and expects identical output. Source: the split-adjusted `close` of the Yahoo daily
// chart the brand already requests (swing request in Yahoo-mode brands, dividends request in history-mode brands), read by
// a tap: no extra request. No top-level consts (the block sits after `await main()`), no wall clock in any range.

/** One symbol of ranges.json: the last bar, the first bar and low and high per window (null = history too short) */
export type PriceRangesEntry = { asOf: string; close: number; since: string; low: Array<number | null>; high: Array<number | null> };

/** Window names in file order; a reader finds a window by its name, never by its index */
export function priceRangeWindows(): string[] {
  return ['1W', '1M', '1Q', '6M', '1Y', '2Y', '3Y', '5Y', '10Y'];
}

/** First day of a window ending on `lastDate` (the day is inside): 1W = 7 days back, the others calendar months back, the day clipped to a shorter month */
export function priceRangeStart(lastDate: string, window: string): string {
  if (window === '1W') return new Date(Date.parse(`${lastDate}T00:00:00Z`) - 7 * 86400000).toISOString().slice(0, 10);
  const months: Record<string, number> = { '1M': 1, '1Q': 3, '6M': 6, '1Y': 12, '2Y': 24, '3Y': 36, '5Y': 60, '10Y': 120 };
  if (!(window in months)) throw new Error(`unknown price range window ${window}`);
  const y = Number(lastDate.slice(0, 4)), m = Number(lastDate.slice(5, 7)), d = Number(lastDate.slice(8, 10));
  const target = new Date(Date.UTC(y, m - 1 - months[window], 1));
  const lastDay = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  target.setUTCDate(Math.min(d, lastDay));
  return target.toISOString().slice(0, 10);
}

function priceRangesRound(value: number): number {
  return Math.round(value * 10000) / 10000;
}

/**
 * The nine windows of one daily close series (any order; a repeated date keeps the last bar read, bars without an ISO date
 * or a finite positive close are dropped). A window is every bar on or after its start; it is covered only when the
 * history has a bar on or before the start, else null in low and high. Null under 2 bars
 */
export function priceRangesOf(days: Array<{ date: string; close: number }>): PriceRangesEntry | null {
  const byDate: Record<string, number> = {};
  const list = Array.isArray(days) ? days : [];
  for (let i = 0; i < list.length; i += 1) {
    const day = list[i];
    if (!day || typeof day.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(day.date)) continue;
    if (typeof day.close !== 'number' || !Number.isFinite(day.close) || day.close <= 0) continue;
    byDate[day.date] = day.close;
  }
  const dates = Object.keys(byDate).sort();
  if (dates.length < 2) return null;
  const first = dates[0], last = dates[dates.length - 1];
  const low: Array<number | null> = [], high: Array<number | null> = [];
  const windows = priceRangeWindows();
  for (let w = 0; w < windows.length; w += 1) {
    const start = priceRangeStart(last, windows[w]);
    if (first > start) { low.push(null); high.push(null); continue; }
    let min = Infinity, max = -Infinity;
    for (let i = dates.length - 1; i >= 0 && dates[i] >= start; i -= 1) {
      const close = byDate[dates[i]];
      if (close < min) min = close;
      if (close > max) max = close;
    }
    low.push(priceRangesRound(min));
    high.push(priceRangesRound(max));
  }
  return { asOf: last, close: priceRangesRound(byDate[last]), since: first, low, high };
}

/**
 * Wraps the brand's Yahoo daily chart fetch (the swing request in Yahoo mode, the dividends request in history mode):
 * every answer also fills `seen[ticker]` with the fund's entry, null for an answer that is no daily series (weekly bars, no
 * result, not JSON, under 2 closes) or a truncated one (first bar more than 31 days after `meta.firstTradeDate` when the
 * answer has it). The payload goes back untouched; only the entry is kept, never the series; a rejected fetch stores
 * nothing and rethrows. Days on another price scale than the last close (onOneScale) are left out with one `[ scale     ]`
 * line (console.warn, visible without VERBOSE); `since` stays the first bar of the chart, a window before the change is null
 */
export function priceRangesTap(fetchChart: (url: string, ticker: string) => Promise<unknown>): { fetchChart: (url: string, ticker: string) => Promise<unknown>; seen: Record<string, PriceRangesEntry | null> } {
  const seen: Record<string, PriceRangesEntry | null> = {};
  return {
    seen,
    fetchChart: async (url: string, ticker: string): Promise<unknown> => {
      const payload = await fetchChart(url, ticker);
      const days = swingDaysFromChart(payload);
      const kept = days ? onOneScale(days) : [];
      let entry = days ? priceRangesOf(kept) : null;
      if (days && kept.length < days.length) {
        const gone = days.filter((day) => kept.indexOf(day) < 0);
        const bad = gone[gone.length - 1], after = kept.filter((day) => day.date > bad.date)[0];
        console.warn(`[ ${'scale'.padEnd(9)} ] ${ticker}: ${gone.length} days from ${gone[0].date} to ${bad.date} are on another price scale (${bad.close.toFixed(2)}, then ${after.close.toFixed(2)} on ${after.date}): left out of the metrics`);
        if (entry) entry.since = days[0].date;
      }
      if (entry) {
        let json: unknown = payload;
        if (typeof payload === 'string') {
          try { json = JSON.parse(payload); } catch (_) { json = null; }
        }
        const chart = json && typeof json === 'object' ? (json as { chart?: { result?: unknown } }).chart : undefined;
        const result = chart && Array.isArray(chart.result) && chart.result[0] && typeof chart.result[0] === 'object' ? (chart.result[0] as Record<string, unknown>) : {};
        const meta = result.meta && typeof result.meta === 'object' ? (result.meta as Record<string, unknown>) : {};
        const listed = meta.firstTradeDate;
        if (typeof listed === 'number' && Number.isFinite(listed) && Date.parse(`${entry.since}T00:00:00Z`) - listed * 1000 > 31 * 86400000) entry = null;
      }
      seen[ticker] = entry;
      return payload;
    },
  };
}

/** The file text of ranges.json: one top-level key per line, `ranges` with one symbol per line, a newline at the end */
export function priceRangesText(doc: Record<string, unknown>): string {
  const keys = Object.keys(doc);
  const lines: string[] = [];
  for (let k = 0; k < keys.length; k += 1) {
    const key = keys[k];
    if (key !== 'ranges') { lines.push(`${JSON.stringify(key)}: ${JSON.stringify(doc[key])}`); continue; }
    const ranges = doc.ranges && typeof doc.ranges === 'object' ? (doc.ranges as Record<string, unknown>) : {};
    const symbols = Object.keys(ranges).map((symbol) => `${JSON.stringify(symbol)}: ${JSON.stringify(ranges[symbol])}`);
    lines.push(symbols.length ? `"ranges": {\n${symbols.join(',\n')}\n}` : '"ranges": {}');
  }
  return `{\n${lines.join(',\n')}\n}\n`;
}

export type PriceRangesOptions = {
  /** `priceRangesTap(...).seen`; `{}` when no chart was read this run (SKIP_YAHOO, deadline) */
  rows?: Record<string, PriceRangesEntry | null>;
  /** One call per fund whose chart gave no usable series (or a truncated one), for the brand's log */
  onError?: (ticker: string, error: unknown) => void;
  /** Clock of `generatedAt` (tests) */
  now?: () => Date;
};

/**
 * Writes `<feedRoot>/ranges.json` (feedRoot = the folder of index.json) after the index rows are final. Entries: every
 * fund of `funds` with a `dataFile`, sorted by ticker; a fund with a fresh entry in `rows` gets it, a fund with null in
 * `rows`, with a fresh entry that starts more than 31 days after its published `since` (a truncated answer) or not in
 * `rows` keeps its published entry (the first two are reported); a fund that left the index or has no `dataFile` loses
 * it. The file is written atomically (tmp file plus rename) and only when its text changed with `generatedAt` left out;
 * no file is created while there is no entry. Returns true when it wrote
 */
export async function writePriceRanges(feedRoot: URL | string, funds: unknown[], options?: PriceRangesOptions): Promise<boolean> {
  const opts: PriceRangesOptions = options || {};
  const fs = await import('node:fs/promises');
  const { pathToFileURL } = await import('node:url');
  const root = feedRoot instanceof URL ? new URL(feedRoot.href.replace(/\/?$/, '/')) : new URL(pathToFileURL(String(feedRoot).replace(/\/?$/, '/')).href);
  const file = new URL('ranges.json', root);
  const text = await fs.readFile(file, 'utf8').catch(() => '');
  let published: Record<string, unknown> | null = null;
  try {
    const parsed: unknown = text ? JSON.parse(text) : null;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) published = parsed as Record<string, unknown>;
  } catch (_) { published = null; }
  const old = published && published.ranges && typeof published.ranges === 'object' && !Array.isArray(published.ranges) ? (published.ranges as Record<string, unknown>) : {};
  const rows = opts.rows && typeof opts.rows === 'object' ? opts.rows : {};
  const tickers: string[] = [];
  const list = Array.isArray(funds) ? funds : [];
  for (let i = 0; i < list.length; i += 1) {
    const row = list[i] as Record<string, unknown> | null;
    if (!row || typeof row !== 'object' || typeof row.ticker !== 'string' || !row.ticker || typeof row.dataFile !== 'string' || row.dataFile === '') continue;
    if (tickers.indexOf(row.ticker) < 0) tickers.push(row.ticker);
  }
  tickers.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const ranges: Record<string, unknown> = {};
  for (let i = 0; i < tickers.length; i += 1) {
    const ticker = tickers[i];
    const before = old[ticker] && typeof old[ticker] === 'object' ? (old[ticker] as Record<string, unknown>) : null;
    let entry: unknown = before;
    if (Object.prototype.hasOwnProperty.call(rows, ticker)) {
      const fresh = rows[ticker];
      const since = before && typeof before.since === 'string' ? Date.parse(`${before.since}T00:00:00Z`) : NaN;
      if (!fresh) {
        if (opts.onError) opts.onError(ticker, new Error('Yahoo chart is not a complete daily close series'));
      } else if (Number.isFinite(since) && Date.parse(`${fresh.since}T00:00:00Z`) - since > 31 * 86400000) {
        if (opts.onError) opts.onError(ticker, new Error(`Yahoo chart starts ${fresh.since}, after the published price ranges since ${String(before ? before.since : '')}`));
      } else {
        entry = fresh;
      }
    }
    if (entry) ranges[ticker] = entry;
  }
  const count = Object.keys(ranges).length;
  if (!published && !count) return false;
  const stamp = (opts.now ? opts.now() : new Date()).toISOString().replace(/\.\d{3}Z$/, 'Z');
  const doc: Record<string, unknown> = {
    schemaVersion: 1, generatedAt: stamp, basis: 'Close', source: 'Yahoo Finance public chart API (split-adjusted daily close)',
    windows: priceRangeWindows(), counts: { symbols: count }, ranges,
  };
  const withoutStamp = (value: Record<string, unknown>): string => {
    const copy: Record<string, unknown> = {};
    for (const key of Object.keys(value)) if (key !== 'generatedAt') copy[key] = value[key];
    return JSON.stringify(copy);
  };
  if (published && typeof published.generatedAt === 'string' && withoutStamp(published) === withoutStamp(doc)) doc.generatedAt = published.generatedAt;
  const next = priceRangesText(doc);
  if (next === text) return false;
  await fs.mkdir(root, { recursive: true });
  const tmp = new URL(`ranges.json.${process.pid}.tmp`, root);
  await fs.writeFile(tmp, next, 'utf8');
  await fs.rename(tmp, file);
  return true;
}
// </price-ranges>

// <candles> shared block of .claude/tools/etfs/etf-std/candles.block.ts, applied by apply-block.ts: never edit it in one repo
// `api/<feed>/candles.json`: the last three candles of D W M Q Y by daily closes and the highest close before the previous
// and before the current month per fund, read by the accounts app (workspace pattern .claude/docs/patterns/candles-feed,
// plan .claude/docs/plans/swing-low-screener-84a94096.md section 0). The rules and the file text are those of the pattern;
// etf-std/blocks.test.ts runs this block on the shared test vector of the pattern. Source: the split-adjusted `close` of
// the Yahoo daily chart the brand already requests (swing request in Yahoo-mode brands, dividends request in history-mode
// brands), read by a tap in front of the price ranges tap: no extra request. No top-level consts (the block sits after
// `await main()`), no wall clock in any candle: everything is counted from the date of the last bar.

/** One candle: [period start, lowest daily close, highest daily close, close of its last bar] */
export type CandlesCandle = [string, number, number, number];

/** One symbol of candles.json: the last bar, the first bar, three candles per timeframe (oldest first, null = no bars) and the ATH before the previous and the current month; `chartSince` is never published */
export type CandlesEntry = { asOf: string; close: number; since: string; D: Array<CandlesCandle | null>; W: Array<CandlesCandle | null>; M: Array<CandlesCandle | null>; Q: Array<CandlesCandle | null>; Y: Array<CandlesCandle | null>; ath: Array<[number, string] | null>; chartSince?: string };

/** Timeframe names in file order */
export function candleTimeframes(): string[] {
  return ['D', 'W', 'M', 'Q', 'Y'];
}

/** Start of the period that holds `date`: D the date, W its Monday, M the first of its month, Q of its quarter, Y January 1 */
export function candlePeriodStart(timeframe: string, date: string): string {
  if (timeframe === 'D') return date;
  const y = Number(date.slice(0, 4)), m = Number(date.slice(5, 7)), d = Number(date.slice(8, 10));
  if (timeframe === 'W') {
    const at = Date.UTC(y, m - 1, d);
    return new Date(at - ((new Date(at).getUTCDay() + 6) % 7) * 86400000).toISOString().slice(0, 10);
  }
  if (timeframe === 'M') return new Date(Date.UTC(y, m - 1, 1)).toISOString().slice(0, 10);
  if (timeframe === 'Q') return new Date(Date.UTC(y, Math.floor((m - 1) / 3) * 3, 1)).toISOString().slice(0, 10);
  if (timeframe === 'Y') return new Date(Date.UTC(y, 0, 1)).toISOString().slice(0, 10);
  throw new Error(`unknown candle timeframe ${timeframe}`);
}

/** The period start `periods` periods after (negative: before) a period start: W 7 days a period, M Q Y 1, 3, 12 calendar months */
export function candlePeriodShift(timeframe: string, start: string, periods: number): string {
  const y = Number(start.slice(0, 4)), m = Number(start.slice(5, 7)), d = Number(start.slice(8, 10));
  if (timeframe === 'W') return new Date(Date.UTC(y, m - 1, d) + periods * 7 * 86400000).toISOString().slice(0, 10);
  const months: Record<string, number> = { M: 1, Q: 3, Y: 12 };
  if (!(timeframe in months)) throw new Error(`no period shift for candle timeframe ${timeframe}`);
  return new Date(Date.UTC(y, m - 1 + months[timeframe] * periods, 1)).toISOString().slice(0, 10);
}

function candlesRound(value: number): number {
  return Math.round(value * 10000) / 10000;
}

/**
 * The candles of one daily close series (any order; a repeated date keeps the last bar read, bars without an ISO date or
 * a finite positive close are dropped). D: the last three bars; W M Q Y: the period of the last bar, the one before it and
 * one more back, each holding every bar with start <= date < the next period start (null when it has none). ath: the
 * highest close before the previous and before the current month (the earliest date of equal closes; null when no bar is
 * that old). Null under 2 bars
 */
export function candlesOf(days: Array<{ date: string; close: number }>): CandlesEntry | null {
  const byDate: Record<string, number> = {};
  const list = Array.isArray(days) ? days : [];
  for (let i = 0; i < list.length; i += 1) {
    const day = list[i];
    if (!day || typeof day.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(day.date)) continue;
    if (typeof day.close !== 'number' || !Number.isFinite(day.close) || day.close <= 0) continue;
    byDate[day.date] = day.close;
  }
  const dates = Object.keys(byDate).sort();
  if (dates.length < 2) return null;
  const first = dates[0], last = dates[dates.length - 1];
  const daily: Array<CandlesCandle | null> = [];
  for (let k = 3; k >= 1; k -= 1) {
    const i = dates.length - k;
    if (i < 0) { daily.push(null); continue; }
    const close = candlesRound(byDate[dates[i]]);
    daily.push([dates[i], close, close, close]);
  }
  const periods: Record<string, Array<CandlesCandle | null>> = {};
  const timeframes = ['W', 'M', 'Q', 'Y'];
  for (let t = 0; t < timeframes.length; t += 1) {
    const timeframe = timeframes[t];
    const current = candlePeriodStart(timeframe, last);
    const candles: Array<CandlesCandle | null> = [];
    for (let back = 2; back >= 0; back -= 1) {
      const start = candlePeriodShift(timeframe, current, -back);
      const next = candlePeriodShift(timeframe, current, 1 - back);
      let min = Infinity, max = -Infinity, close = 0, found = false;
      for (let i = 0; i < dates.length; i += 1) {
        if (dates[i] < start) continue;
        if (dates[i] >= next) break;
        const value = byDate[dates[i]];
        if (value < min) min = value;
        if (value > max) max = value;
        close = value;
        found = true;
      }
      candles.push(found ? [start, candlesRound(min), candlesRound(max), candlesRound(close)] : null);
    }
    periods[timeframe] = candles;
  }
  const month = candlePeriodStart('M', last);
  const ath: Array<[number, string] | null> = [];
  const limits = [candlePeriodShift('M', month, -1), month];
  for (let a = 0; a < limits.length; a += 1) {
    let best: [number, string] | null = null;
    for (let i = 0; i < dates.length && dates[i] < limits[a]; i += 1) {
      if (!best || byDate[dates[i]] > best[0]) best = [byDate[dates[i]], dates[i]];
    }
    ath.push(best ? [candlesRound(best[0]), best[1]] : null);
  }
  return { asOf: last, close: candlesRound(byDate[last]), since: first, D: daily, W: periods.W, M: periods.M, Q: periods.Q, Y: periods.Y, ath };
}

/**
 * Wraps the brand's Yahoo daily chart fetch (the swing request in Yahoo mode, the dividends request in history mode):
 * every answer also fills `seen[ticker]` with the fund's entry, null for an answer that is no daily series (weekly bars, no
 * result, not JSON, under 2 closes) or a truncated one (first bar more than 31 days after `meta.firstTradeDate` when the
 * answer has it). The payload goes back untouched; only the entry is kept, never the series; a rejected fetch stores
 * nothing and rethrows. Days on another price scale than the last close are left out (onOneScale), `chartSince`
 * then holds the first bar of the chart
 */
export function candlesTap(fetchChart: (url: string, ticker: string) => Promise<unknown>): { fetchChart: (url: string, ticker: string) => Promise<unknown>; seen: Record<string, CandlesEntry | null> } {
  const seen: Record<string, CandlesEntry | null> = {};
  return {
    seen,
    fetchChart: async (url: string, ticker: string): Promise<unknown> => {
      const payload = await fetchChart(url, ticker);
      const days = swingDaysFromChart(payload);
      let entry = days ? candlesOf(onOneScale(days)) : null;
      if (entry && days && entry.since > days[0].date) entry.chartSince = days[0].date;
      if (entry) {
        let json: unknown = payload;
        if (typeof payload === 'string') {
          try { json = JSON.parse(payload); } catch (_) { json = null; }
        }
        const chart = json && typeof json === 'object' ? (json as { chart?: { result?: unknown } }).chart : undefined;
        const result = chart && Array.isArray(chart.result) && chart.result[0] && typeof chart.result[0] === 'object' ? (chart.result[0] as Record<string, unknown>) : {};
        const meta = result.meta && typeof result.meta === 'object' ? (result.meta as Record<string, unknown>) : {};
        const listed = meta.firstTradeDate;
        if (typeof listed === 'number' && Number.isFinite(listed) && Date.parse(`${entry.chartSince || entry.since}T00:00:00Z`) - listed * 1000 > 31 * 86400000) entry = null;
      }
      seen[ticker] = entry;
      return payload;
    },
  };
}

/** The file text of candles.json: one top-level key per line, `candles` with one symbol per line, a newline at the end */
export function candlesText(doc: Record<string, unknown>): string {
  const keys = Object.keys(doc);
  const lines: string[] = [];
  for (let k = 0; k < keys.length; k += 1) {
    const key = keys[k];
    if (key !== 'candles') { lines.push(`${JSON.stringify(key)}: ${JSON.stringify(doc[key])}`); continue; }
    const candles = doc.candles && typeof doc.candles === 'object' ? (doc.candles as Record<string, unknown>) : {};
    const symbols = Object.keys(candles).map((symbol) => `${JSON.stringify(symbol)}: ${JSON.stringify(candles[symbol])}`);
    lines.push(symbols.length ? `"candles": {\n${symbols.join(',\n')}\n}` : '"candles": {}');
  }
  return `{\n${lines.join(',\n')}\n}\n`;
}

export type CandlesOptions = {
  /** `candlesTap(...).seen`; `{}` when no chart was read this run (SKIP_YAHOO, deadline) */
  rows?: Record<string, CandlesEntry | null>;
  /** One call per fund whose chart gave no usable series (or a truncated one), for the brand's log */
  onError?: (ticker: string, error: unknown) => void;
  /** Clock of `generatedAt` (tests) */
  now?: () => Date;
};

/**
 * Writes `<feedRoot>/candles.json` (feedRoot = the folder of index.json) after the index rows are final. Entries: every
 * fund of `funds` with a `dataFile`, sorted by ticker; a fund with a fresh entry in `rows` gets it, a fund with null in
 * `rows`, with a fresh entry that starts more than 31 days after its published `since` (a truncated answer) or not in
 * `rows` keeps its published entry (the first two are reported); a fund that left the index or has no `dataFile` loses
 * it. The file is written atomically (tmp file plus rename) and only when its text changed with `generatedAt` left out;
 * no file is created while there is no entry. Returns true when it wrote
 */
export async function writeCandles(feedRoot: URL | string, funds: unknown[], options?: CandlesOptions): Promise<boolean> {
  const opts: CandlesOptions = options || {};
  const fs = await import('node:fs/promises');
  const { pathToFileURL } = await import('node:url');
  const root = feedRoot instanceof URL ? new URL(feedRoot.href.replace(/\/?$/, '/')) : new URL(pathToFileURL(String(feedRoot).replace(/\/?$/, '/')).href);
  const file = new URL('candles.json', root);
  const text = await fs.readFile(file, 'utf8').catch(() => '');
  let published: Record<string, unknown> | null = null;
  try {
    const parsed: unknown = text ? JSON.parse(text) : null;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) published = parsed as Record<string, unknown>;
  } catch (_) { published = null; }
  const old = published && published.candles && typeof published.candles === 'object' && !Array.isArray(published.candles) ? (published.candles as Record<string, unknown>) : {};
  const rows = opts.rows && typeof opts.rows === 'object' ? opts.rows : {};
  const tickers: string[] = [];
  const list = Array.isArray(funds) ? funds : [];
  for (let i = 0; i < list.length; i += 1) {
    const row = list[i] as Record<string, unknown> | null;
    if (!row || typeof row !== 'object' || typeof row.ticker !== 'string' || !row.ticker || typeof row.dataFile !== 'string' || row.dataFile === '') continue;
    if (tickers.indexOf(row.ticker) < 0) tickers.push(row.ticker);
  }
  tickers.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const candles: Record<string, unknown> = {};
  for (let i = 0; i < tickers.length; i += 1) {
    const ticker = tickers[i];
    const before = old[ticker] && typeof old[ticker] === 'object' ? (old[ticker] as Record<string, unknown>) : null;
    let entry: unknown = before;
    if (Object.prototype.hasOwnProperty.call(rows, ticker)) {
      const fresh = rows[ticker];
      const since = before && typeof before.since === 'string' ? Date.parse(`${before.since}T00:00:00Z`) : NaN;
      if (!fresh) {
        if (opts.onError) opts.onError(ticker, new Error('Yahoo chart is not a complete daily close series'));
      } else if (Number.isFinite(since) && Date.parse(`${fresh.chartSince || fresh.since}T00:00:00Z`) - since > 31 * 86400000) {
        if (opts.onError) opts.onError(ticker, new Error(`Yahoo chart starts ${fresh.since}, after the published candles since ${String(before ? before.since : '')}`));
      } else {
        const { chartSince: _chart, ...rest } = fresh; // the start of the chart only settles the check above
        entry = rest;
      }
    }
    if (entry) candles[ticker] = entry;
  }
  const count = Object.keys(candles).length;
  if (!published && !count) return false;
  const stamp = (opts.now ? opts.now() : new Date()).toISOString().replace(/\.\d{3}Z$/, 'Z');
  const doc: Record<string, unknown> = {
    schemaVersion: 1, generatedAt: stamp, basis: 'Close', source: 'Yahoo Finance public chart API (split-adjusted daily close)',
    timeframes: candleTimeframes(), counts: { symbols: count }, candles,
  };
  const withoutStamp = (value: Record<string, unknown>): string => {
    const copy: Record<string, unknown> = {};
    for (const key of Object.keys(value)) if (key !== 'generatedAt') copy[key] = value[key];
    return JSON.stringify(copy);
  };
  if (published && typeof published.generatedAt === 'string' && withoutStamp(published) === withoutStamp(doc)) doc.generatedAt = published.generatedAt;
  const next = candlesText(doc);
  if (next === text) return false;
  await fs.mkdir(root, { recursive: true });
  const tmp = new URL(`candles.json.${process.pid}.tmp`, root);
  await fs.writeFile(tmp, next, 'utf8');
  await fs.rename(tmp, file);
  return true;
}
// </candles>

// <stale-nav> shared block of .claude/tools/etfs/etf-std/stale-nav.block.ts, applied by apply-block.ts: never edit it in one repo
/** An index row as far as this block reads it: the date of its NAV. */
export type StaleNavRow = { asOfDate?: unknown };

/** The weekdays after `from` and before `today` (both ISO, `today` itself is not over yet). An exchange holiday counts as a weekday. */
export function weekdaysBetween(from: string, today: string): number {
  let count = 0;
  for (let at = Date.parse(`${from}T00:00:00Z`) + 86400000; at < Date.parse(`${today}T00:00:00Z`); at += 86400000) {
    const day = new Date(at).getUTCDay();
    if (day !== 0 && day !== 6) count += 1;
  }
  return count;
}

/**
 * The newest NAV date of the whole brand and whether the brand stands still: more than 3 weekdays without a newer NAV of any
 * fund (review B-22: Global-X stood still from 2026-12-15 and Sprott from 2026-12-17 while every run was green). One newest
 * date for all funds on purpose: closed and thinly updated funds are old in a healthy feed. An issuer that is one day late
 * around an exchange holiday stays under the limit. A date more than 7 days ahead is a typo of the site and is not read
 * (Themes dates its files a day or two ahead).
 */
export function staleNav(rows: ReadonlyArray<StaleNavRow>, now: Date): { newest: string | null; weekdays: number; stale: boolean } {
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
  const limit = new Date(Date.parse(`${today}T00:00:00Z`) + 7 * 86400000).toISOString().slice(0, 10);
  let newest: string | null = null;
  for (let i = 0; i < rows.length; i++) {
    const day = calendarIso(rows[i].asOfDate);
    if (day && day <= limit && (!newest || day > newest)) newest = day;
  }
  const weekdays = newest ? weekdaysBetween(newest, today) : 0;
  return { newest, weekdays, stale: rows.length > 0 && (!newest || weekdays > 3) };
}

/**
 * Prints the newest NAV date of the run; when the brand stands still, a warning in the log, in the step summary and as an
 * annotation of the GitHub run. The run stays green: the published data is old, not wrong. Under bun test only with an
 * explicit `now`, since the mocked feeds carry fixed old dates.
 */
export async function reportStaleNav(rows: ReadonlyArray<StaleNavRow>, now?: Date, env: Record<string, string | undefined> = process.env): Promise<void> {
  if (!now && process.env.NODE_ENV === 'test') return;
  const found = staleNav(rows, now ?? new Date());
  if (!found.stale) {
    if (found.newest) console.log(`[ source    ] newest NAV date ${found.newest}`);
    return;
  }
  const text = found.newest
    ? `STALE NAV: the newest NAV date of all ${rows.length} funds is ${found.newest}, ${found.weekdays} weekdays without a newer one: the source is blocked, stopped or changed its layout`
    : `STALE NAV: none of the ${rows.length} funds has a readable NAV date: the source changed its layout`;
  console.warn(`[ stale     ] WARNING ${text}`);
  if (env.GITHUB_ACTIONS === 'true') console.log(`::warning title=Stale NAV::${text}`);
  if (env.GITHUB_STEP_SUMMARY) {
    const fs = await import('node:fs/promises');
    await fs.appendFile(env.GITHUB_STEP_SUMMARY, `### STALE NAV\n\n${text}\n\n`, 'utf8').catch(() => undefined);
  }
}
// </stale-nav>
