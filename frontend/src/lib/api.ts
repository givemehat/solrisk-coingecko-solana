import {
  computeClmmImpermanentLoss,
  computeEwmaVolatility,
  computeLogReturns,
  computeSafePositionSize,
  computeVarCvar,
  type SizingResult,
  type VarResult,
} from "./riskMath";

export interface SolanaPool {
  id: string;
  address: string;
  name: string;
  base_token_price_usd: number;
  reserve_in_usd: number;
  volume_24h_usd: number;
  price_change_24h_pct: number;
  dex: string;
}

export interface PoolAnalysis {
  pool_address: string;
  timeframe: "day" | "hour";
  observations: number;
  current_price: number;
  annualized_ewma_vol_pct: number;
  var_95: VarResult;
  var_99: VarResult;
  daily_var_95_pct: number;
  position_sizing: SizingResult;
  price_series: { timestamp: number; close: number }[];
  data_source: "backend" | "coingecko_direct";
}

export interface ClmmPoint {
  price_move_pct: number;
  price: number;
  impermanent_loss_pct: number;
}

export interface WalletRiskResponse {
  wallet: string;
  network: "mainnet" | "devnet";
  total_value_usd: number;
  hhi_concentration: number;
  holdings: {
    mint: string;
    symbol: string;
    amount: number;
    price_usd: number;
    value_usd: number;
  }[];
}

const API_BASE = (import.meta as unknown as { env?: Record<string, string> }).env
  ?.VITE_API_BASE;
const GT_BASE = "https://api.geckoterminal.com/api/v2";
const CG_PUBLIC = "https://api.coingecko.com/api/v3";

async function tryBackend<T>(path: string, init?: RequestInit): Promise<T | null> {
  if (!API_BASE) return null;
  try {
    const res = await fetch(`${API_BASE}${path}`, init);
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch {
    return null;
  }
}

export async function fetchTrendingPools(): Promise<SolanaPool[]> {
  const fromBackend = await tryBackend<{ pools: SolanaPool[] }>("/api/solana/pools");
  if (fromBackend) return fromBackend.pools;

  const res = await fetch(`${GT_BASE}/networks/solana/trending_pools?page=1`);
  if (!res.ok) throw new Error(`CoinGecko Onchain API HTTP ${res.status}`);
  const json = await res.json();
  return (json.data || []).map((item: Record<string, unknown>) => {
    const attr = (item.attributes || {}) as Record<string, unknown>;
    const vol = (attr.volume_usd || {}) as Record<string, string>;
    const pct = (attr.price_change_percentage || {}) as Record<string, string>;
    const rel = (item.relationships || {}) as Record<
      string,
      { data?: { id?: string } }
    >;
    return {
      id: String(item.id || ""),
      address: String(attr.address || ""),
      name: String(attr.name || "Unknown Pool"),
      base_token_price_usd: Number(attr.base_token_price_usd || 0),
      reserve_in_usd: Number(attr.reserve_in_usd || 0),
      volume_24h_usd: Number(vol.h24 || 0),
      price_change_24h_pct: Number(pct.h24 || 0),
      dex: rel.dex?.data?.id || "solana-dex",
    };
  });
}

export async function fetchPoolAnalysis(
  poolAddress: string,
  capitalUsd: number,
  maxDailyVarUsd: number,
  poolTvlUsd: number
): Promise<PoolAnalysis> {
  const qs = new URLSearchParams({
    pool_address: poolAddress,
    capital_usd: String(capitalUsd),
    max_daily_var_usd: String(maxDailyVarUsd),
    pool_tvl_usd: String(poolTvlUsd),
  });
  const fromBackend = await tryBackend<PoolAnalysis>(
    `/api/risk/pool-analysis?${qs.toString()}`
  );
  if (fromBackend) return { ...fromBackend, data_source: "backend" };

  let timeframe: "day" | "hour" = "day";
  let res = await fetch(
    `${GT_BASE}/networks/solana/pools/${poolAddress}/ohlcv/day?limit=90`
  );
  let json = res.ok ? await res.json() : null;
  let rawList: number[][] = json?.data?.attributes?.ohlcv_list || [];
  if (rawList.length < 10) {
    timeframe = "hour";
    res = await fetch(
      `${GT_BASE}/networks/solana/pools/${poolAddress}/ohlcv/hour?limit=168`
    );
    if (!res.ok) throw new Error(`OHLCV fetch failed (${res.status})`);
    json = await res.json();
    rawList = json?.data?.attributes?.ohlcv_list || [];
  }

  const sorted = [...rawList]
    .sort((a, b) => a[0] - b[0])
    .filter((c) => c.length >= 5 && Number(c[4]) > 0);
  const closes = sorted.map((c) => Number(c[4]));
  if (closes.length < 6) {
    throw new Error("Insufficient OHLCV history for tail-risk metrics.");
  }

  const periodsPerYear = timeframe === "day" ? 365 : 365 * 24;
  const returns = computeLogReturns(closes);
  const ewmaVol = computeEwmaVolatility(returns, 0.94, periodsPerYear);
  const var95 = computeVarCvar(returns, 0.95);
  const var99 = computeVarCvar(returns, 0.99);
  const dailyVar95 =
    timeframe === "day"
      ? var95.cornish_fisher_var_pct
      : var95.cornish_fisher_var_pct * Math.sqrt(24);

  const sizing = computeSafePositionSize(
    capitalUsd,
    maxDailyVarUsd,
    dailyVar95,
    poolTvlUsd
  );

  return {
    pool_address: poolAddress,
    timeframe,
    observations: closes.length,
    current_price: closes[closes.length - 1],
    annualized_ewma_vol_pct: Number((ewmaVol * 100).toFixed(2)),
    var_95: var95,
    var_99: var99,
    daily_var_95_pct: Number(dailyVar95.toFixed(4)),
    position_sizing: sizing,
    price_series: sorted.map((c) => ({ timestamp: c[0], close: Number(c[4]) })),
    data_source: "coingecko_direct",
  };
}

export function buildClmmCurve(pEntry: number, rangePct: number): ClmmPoint[] {
  const pMin = pEntry * (1 - rangePct / 100);
  const pMax = pEntry * (1 + rangePct / 100);
  const pts: ClmmPoint[] = [];
  for (let pct = -50; pct <= 50; pct += 5) {
    const pFut = pEntry * (1 + pct / 100);
    const il = computeClmmImpermanentLoss(pEntry, pMin, pMax, pFut);
    pts.push({
      price_move_pct: pct,
      price: Number(pFut.toFixed(6)),
      impermanent_loss_pct: Number((il * 100).toFixed(3)),
    });
  }
  return pts;
}

export async function fetchWalletRisk(
  address: string,
  network: "mainnet" | "devnet"
): Promise<WalletRiskResponse> {
  const qs = new URLSearchParams({ address, network });
  const fromBackend = await tryBackend<WalletRiskResponse>(
    `/api/solana/wallet-risk?${qs.toString()}`
  );
  if (fromBackend) return fromBackend;

  const rpcUrl =
    network === "devnet"
      ? "https://api.devnet.solana.com"
      : "https://solana-rpc.publicnode.com";
  const SOL_MINT = "So11111111111111111111111111111111111111112";
  const TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";

  const [balRes, tokRes] = await Promise.all([
    fetch(rpcUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "getBalance",
        params: [address],
      }),
    }),
    fetch(rpcUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 2,
        method: "getTokenAccountsByOwner",
        params: [address, { programId: TOKEN_PROGRAM }, { encoding: "jsonParsed" }],
      }),
    }),
  ]);

  if (!balRes.ok) {
    throw new Error(`Solana RPC error (${balRes.status})`);
  }
  const balJson = await balRes.json();
  const tokJson = tokRes.ok ? await tokRes.json() : { result: { value: [] } };
  const solAmt = ((balJson?.result?.value as number) || 0) / 1e9;
  const rawAccounts = (tokJson?.result?.value || []) as Array<{
    account?: {
      data?: {
        parsed?: { info?: { mint?: string; tokenAmount?: { uiAmount?: number } } };
      };
    };
  }>;

  const tokens: { mint: string; symbol: string; amount: number }[] = [];
  if (solAmt > 0) tokens.push({ mint: SOL_MINT, symbol: "SOL", amount: solAmt });
  for (const acc of rawAccounts) {
    const info = acc?.account?.data?.parsed?.info;
    const amt = Number(info?.tokenAmount?.uiAmount || 0);
    const mint = info?.mint || "";
    if (amt > 0 && mint) {
      tokens.push({ mint, symbol: `${mint.slice(0, 6)}...`, amount: amt });
    }
  }

  let prices: Record<string, { usd?: number }> = {};
  if (tokens.length > 0) {
    const pRes = await fetch(
      `${CG_PUBLIC}/simple/token_price/solana?contract_addresses=${tokens
        .slice(0, 30)
        .map((t) => t.mint)
        .join(",")}&vs_currencies=usd`
    );
    if (pRes.ok) prices = await pRes.json();
  }

  let totalUsd = 0;
  const holdings = tokens.map((t) => {
    const price = Number(prices[t.mint]?.usd || 0);
    const val = Number((t.amount * price).toFixed(2));
    totalUsd += val;
    return { ...t, price_usd: price, value_usd: val };
  });

  const nonZero = holdings.filter((h) => h.value_usd > 0);
  const hhi =
    nonZero.length > 0 && totalUsd > 0
      ? Number(
          nonZero
            .reduce((acc, h) => acc + (h.value_usd / totalUsd) ** 2, 0)
            .toFixed(4)
        )
      : 0;

  return {
    wallet: address,
    network,
    total_value_usd: Number(totalUsd.toFixed(2)),
    hhi_concentration: hhi,
    holdings,
  };
}
