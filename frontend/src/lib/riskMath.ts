export interface VarResult {
  historical_var_pct: number;
  cornish_fisher_var_pct: number;
  historical_cvar_pct: number;
}

export interface SizingResult {
  recommended_position_usd: number;
  risk_budget_cap_usd: number;
  liquidity_depth_cap_usd: number;
  binding_constraint: "capital" | "tail_var_budget" | "pool_liquidity_depth";
}

export function computeLogReturns(prices: number[]): number[] {
  const out: number[] = [];
  for (let i = 1; i < prices.length; i++) {
    if (prices[i - 1] > 0 && prices[i] > 0) {
      out.push(Math.log(prices[i] / prices[i - 1]));
    }
  }
  return out;
}

export function computeEwmaVolatility(
  returns: number[],
  lam = 0.94,
  periodsPerYear = 365
): number {
  if (returns.length === 0) return 0;
  const mean = returns.reduce((a, b) => a + b, 0) / returns.length;
  let variance =
    returns.reduce((acc, r) => acc + (r - mean) ** 2, 0) / returns.length;
  for (const r of returns) {
    variance = lam * variance + (1 - lam) * r * r;
  }
  return Math.sqrt(Math.max(variance, 0) * periodsPerYear);
}

function quantileSorted(sorted: number[], q: number): number {
  const pos = (sorted.length - 1) * q;
  const base = Math.floor(pos);
  const rest = pos - base;
  if (sorted[base + 1] !== undefined) {
    return sorted[base] + rest * (sorted[base + 1] - sorted[base]);
  }
  return sorted[base];
}

export function computeVarCvar(returns: number[], confidence = 0.95): VarResult {
  const sorted = [...returns].sort((a, b) => a - b);
  const alpha = 1 - confidence;
  const histVar = Math.max(0, -quantileSorted(sorted, alpha));
  const losses = returns.map((r) => -r);
  const tail = losses.filter((l) => l >= histVar);
  const histCvar = Math.max(
    histVar,
    tail.length > 0 ? tail.reduce((a, b) => a + b, 0) / tail.length : histVar
  );

  const n = returns.length;
  const mu = returns.reduce((a, b) => a + b, 0) / n;
  const sigma =
    n > 1
      ? Math.sqrt(returns.reduce((acc, r) => acc + (r - mu) ** 2, 0) / (n - 1))
      : 0;

  let cfVar = histVar;
  if (sigma > 0) {
    const z = Math.abs(confidence - 0.95) < 1e-4 ? -1.6448536 : -2.3263479;
    const centered = returns.map((r) => (r - mu) / sigma);
    const skew = centered.reduce((a, c) => a + c ** 3, 0) / n;
    const kurtExcess = centered.reduce((a, c) => a + c ** 4, 0) / n - 3;
    const zCf =
      z +
      ((z ** 2 - 1) * skew) / 6 +
      ((z ** 3 - 3 * z) * kurtExcess) / 24 -
      ((2 * z ** 3 - 5 * z) * skew ** 2) / 36;
    cfVar = Math.max(0, -(mu + zCf * sigma));
  }

  return {
    historical_var_pct: Number((histVar * 100).toFixed(4)),
    cornish_fisher_var_pct: Number((cfVar * 100).toFixed(4)),
    historical_cvar_pct: Number((histCvar * 100).toFixed(4)),
  };
}

export function computeClmmImpermanentLoss(
  pEntry: number,
  pMin: number,
  pMax: number,
  pFuture: number
): number {
  const sa = Math.sqrt(pMin);
  const sb = Math.sqrt(pMax);
  const sp0 = Math.sqrt(pEntry);
  const x0 = (sb - sp0) / (sp0 * sb);
  const y0 = sp0 - sa;
  const vHold = x0 * pFuture + y0;

  let vLp = 0;
  if (pFuture <= pMin) {
    vLp = ((sb - sa) / (sa * sb)) * pFuture;
  } else if (pFuture >= pMax) {
    vLp = sb - sa;
  } else {
    const sp = Math.sqrt(pFuture);
    vLp = ((sb - sp) / (sp * sb)) * pFuture + (sp - sa);
  }
  return vLp / vHold - 1;
}

export function computeSafePositionSize(
  capitalUsd: number,
  maxDailyVarUsd: number,
  dailyVarPct: number,
  poolTvlUsd: number,
  maxPoolImpactPct = 0.01
): SizingResult {
  const varFrac = Math.max(dailyVarPct / 100, 1e-4);
  const riskCap = maxDailyVarUsd / varFrac;
  const liqCap = Math.max(poolTvlUsd, 0) * maxPoolImpactPct;
  const rec = Math.min(capitalUsd, riskCap, liqCap);
  let binding: SizingResult["binding_constraint"] = "pool_liquidity_depth";
  if (rec === capitalUsd) binding = "capital";
  else if (rec === riskCap) binding = "tail_var_budget";

  return {
    recommended_position_usd: Number(rec.toFixed(2)),
    risk_budget_cap_usd: Number(riskCap.toFixed(2)),
    liquidity_depth_cap_usd: Number(liqCap.toFixed(2)),
    binding_constraint: binding,
  };
}
