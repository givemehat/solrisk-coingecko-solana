"""Quantitative risk, tail-loss, and concentrated-liquidity (CLMM) math utilities."""

from __future__ import annotations

import math
from typing import Sequence

import numpy as np


def compute_log_returns(prices: Sequence[float]) -> np.ndarray:
    """Compute log returns ln(P_t / P_{t-1}) from a chronological price series."""
    arr = np.asarray(prices, dtype=float)
    if arr.size < 2:
        raise ValueError("At least 2 prices are required to compute returns.")
    if np.any(arr <= 0):
        raise ValueError("All prices must be strictly positive.")
    return np.diff(np.log(arr))


def compute_ewma_volatility(
    returns: Sequence[float], lam: float = 0.94, periods_per_year: int = 365
) -> float:
    """Compute annualized RiskMetrics EWMA volatility."""
    r = np.asarray(returns, dtype=float)
    if r.size == 0:
        raise ValueError("Returns cannot be empty.")
    if not (0.0 < lam < 1.0):
        raise ValueError("Decay factor lambda must be in (0, 1).")

    var = float(np.var(r, ddof=0))
    for ret in r:
        var = lam * var + (1.0 - lam) * float(ret * ret)
    return math.sqrt(max(var, 0.0) * periods_per_year)


def compute_var_cvar(
    returns: Sequence[float], confidence: float = 0.95
) -> dict[str, float]:
    """Compute Historical & Cornish-Fisher VaR and Historical CVaR (positive loss fractions)."""
    r = np.asarray(returns, dtype=float)
    if r.size < 5:
        raise ValueError("At least 5 return observations are required for tail risk.")
    if not (0.5 < confidence < 1.0):
        raise ValueError("Confidence level must be in (0.5, 1.0).")

    alpha = 1.0 - confidence
    hist_var = max(0.0, float(-np.quantile(r, alpha)))

    losses = -r
    tail_losses = losses[losses >= hist_var]
    hist_cvar = max(hist_var, float(np.mean(tail_losses)) if tail_losses.size else hist_var)

    mu = float(np.mean(r))
    sigma = float(np.std(r, ddof=1)) if r.size > 1 else 0.0
    if sigma > 0:
        z = -1.6448536269514722 if abs(confidence - 0.95) < 1e-4 else -2.3263478740408408
        centered = (r - mu) / sigma
        skew = float(np.mean(centered**3))
        kurt_excess = float(np.mean(centered**4)) - 3.0
        z_cf = (
            z
            + (z**2 - 1.0) * skew / 6.0
            + (z**3 - 3.0 * z) * kurt_excess / 24.0
            - (2.0 * z**3 - 5.0 * z) * (skew**2) / 36.0
        )
        cf_var = max(0.0, -(mu + z_cf * sigma))
    else:
        cf_var = hist_var

    return {
        "historical_var_pct": round(hist_var * 100.0, 4),
        "cornish_fisher_var_pct": round(cf_var * 100.0, 4),
        "historical_cvar_pct": round(hist_cvar * 100.0, 4),
    }


def compute_clmm_impermanent_loss(
    p_entry: float, p_min: float, p_max: float, p_future: float
) -> float:
    """Exact Concentrated Liquidity (CLMM) impermanent loss fraction relative to HODL.

    Returns a non-positive float (e.g., -0.052 means -5.2% IL vs holding entry tokens).
    """
    if min(p_entry, p_min, p_max, p_future) <= 0:
        raise ValueError("All prices must be strictly positive.")
    if not (p_min < p_entry < p_max):
        raise ValueError("Entry price must satisfy p_min < p_entry < p_max.")

    sa = math.sqrt(p_min)
    sb = math.sqrt(p_max)
    sp0 = math.sqrt(p_entry)

    # Unit liquidity L = 1 at entry
    x0 = (sb - sp0) / (sp0 * sb)
    y0 = sp0 - sa
    v_hold = x0 * p_future + y0

    if p_future <= p_min:
        x_t = (sb - sa) / (sa * sb)
        v_lp = x_t * p_future
    elif p_future >= p_max:
        y_t = sb - sa
        v_lp = y_t
    else:
        sp = math.sqrt(p_future)
        x_t = (sb - sp) / (sp * sb)
        y_t = sp - sa
        v_lp = x_t * p_future + y_t

    return (v_lp / v_hold) - 1.0


def compute_safe_position_size(
    capital_usd: float,
    max_daily_var_usd: float,
    daily_var_pct: float,
    pool_tvl_usd: float,
    max_pool_impact_pct: float = 0.01,
) -> dict[str, float | str]:
    """Compute maximum position size bounded by tail-risk budget and pool liquidity."""
    if capital_usd <= 0 or max_daily_var_usd <= 0:
        raise ValueError("Capital and max daily VaR budget must be positive.")

    var_frac = max(daily_var_pct / 100.0, 1e-4)
    risk_bound_usd = max_daily_var_usd / var_frac
    liquidity_bound_usd = max(pool_tvl_usd, 0.0) * max_pool_impact_pct

    recommended_usd = min(capital_usd, risk_bound_usd, liquidity_bound_usd)
    if recommended_usd == capital_usd:
        binding = "capital"
    elif recommended_usd == risk_bound_usd:
        binding = "tail_var_budget"
    else:
        binding = "pool_liquidity_depth"

    return {
        "recommended_position_usd": round(recommended_usd, 2),
        "risk_budget_cap_usd": round(risk_bound_usd, 2),
        "liquidity_depth_cap_usd": round(liquidity_bound_usd, 2),
        "binding_constraint": binding,
    }


def compute_portfolio_concentration(values_usd: Sequence[float]) -> float:
    """Compute Herfindahl-Hirschman Index (HHI) in [0, 1] for portfolio concentration."""
    vals = np.asarray([v for v in values_usd if v > 0], dtype=float)
    if vals.size == 0:
        return 0.0
    weights = vals / np.sum(vals)
    return round(float(np.sum(weights**2)), 4)
