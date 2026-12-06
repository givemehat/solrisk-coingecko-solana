"""Unit tests for SolRisk quantitative risk & CLMM math."""

import math
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from risk_math import (  # noqa: E402
    compute_clmm_impermanent_loss,
    compute_ewma_volatility,
    compute_log_returns,
    compute_portfolio_concentration,
    compute_safe_position_size,
    compute_var_cvar,
)


def test_log_returns_and_ewma() -> None:
    prices = [100.0, 102.0, 101.0, 104.0, 103.0, 106.0, 105.0, 108.0]
    rets = compute_log_returns(prices)
    assert len(rets) == len(prices) - 1
    vol = compute_ewma_volatility(rets)
    assert 0.0 < vol < 2.0


def test_var_le_cvar() -> None:
    rets = [-0.08, -0.05, -0.02, -0.01, 0.01, 0.02, 0.03, -0.04, 0.015, -0.005]
    res = compute_var_cvar(rets, confidence=0.95)
    assert res["historical_var_pct"] > 0
    assert res["historical_cvar_pct"] >= res["historical_var_pct"]


def test_clmm_il_zero_at_entry_and_negative_on_move() -> None:
    il_entry = compute_clmm_impermanent_loss(100.0, 80.0, 120.0, 100.0)
    assert math.isclose(il_entry, 0.0, abs_tol=1e-9)

    il_up = compute_clmm_impermanent_loss(100.0, 80.0, 120.0, 125.0)
    il_down = compute_clmm_impermanent_loss(100.0, 80.0, 120.0, 75.0)
    assert il_up < 0.0
    assert il_down < 0.0


def test_safe_position_sizing_constraints() -> None:
    # Bounded by tail VaR budget: 500 / 0.05 = 10,000, but pool depth 1% of 200,000 = 2,000
    res = compute_safe_position_size(
        capital_usd=50_000.0,
        max_daily_var_usd=500.0,
        daily_var_pct=5.0,
        pool_tvl_usd=200_000.0,
        max_pool_impact_pct=0.01,
    )
    assert res["recommended_position_usd"] == 2000.0
    assert res["binding_constraint"] == "pool_liquidity_depth"


def test_hhi_concentration() -> None:
    assert compute_portfolio_concentration([100.0]) == 1.0
    assert math.isclose(compute_portfolio_concentration([50.0, 50.0]), 0.5, abs_tol=1e-4)
