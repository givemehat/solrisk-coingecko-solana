"""FastAPI server for SolRisk — Solana Liquidity, CLMM & Tail-Risk Engine."""

from __future__ import annotations

import hashlib
import time
from typing import Any

from dotenv import load_dotenv
from fastapi import FastAPI, HTTPException, Query
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field

from coingecko_client import CoinGeckoClient
from risk_math import (
    compute_clmm_impermanent_loss,
    compute_ewma_volatility,
    compute_log_returns,
    compute_portfolio_concentration,
    compute_safe_position_size,
    compute_var_cvar,
)
from solana_client import fetch_solana_wallet_holdings

load_dotenv()

app = FastAPI(
    title="SolRisk API",
    description="Solana Liquidity, CLMM Impermanent Loss & Tail-Risk Position Sizer powered by CoinGecko",
    version="1.0.0",
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)

cg = CoinGeckoClient()


class PaperTradeRequest(BaseModel):
    pool_address: str = Field(..., min_length=10)
    pool_name: str
    capital_usd: float = Field(..., gt=0)
    max_daily_var_usd: float = Field(..., gt=0)
    proposed_size_usd: float = Field(..., gt=0)
    daily_var_pct: float = Field(..., gt=0)
    pool_tvl_usd: float = Field(..., ge=0)
    wallet_address: str | None = None


@app.get("/api/health")
def health() -> dict[str, Any]:
    return {
        "status": "ok",
        "coingecko_tier": "analyst_or_pro" if cg.api_key else "public",
        "attribution": "Powered by CoinGecko",
    }


@app.get("/api/solana/pools")
async def list_solana_pools() -> dict[str, Any]:
    try:
        pools = await cg.get_trending_solana_pools()
        return {"pools": pools, "attribution": "Data by CoinGecko"}
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"CoinGecko API error: {exc}") from exc


@app.get("/api/risk/pool-analysis")
async def analyze_pool(
    pool_address: str = Query(..., min_length=10),
    capital_usd: float = Query(10000.0, gt=0),
    max_daily_var_usd: float = Query(500.0, gt=0),
    pool_tvl_usd: float = Query(1_000_000.0, ge=0),
) -> dict[str, Any]:
    try:
        timeframe = "day"
        candles = await cg.get_pool_ohlcv(pool_address, timeframe="day", limit=90)
        if len(candles) < 10:
            timeframe = "hour"
            candles = await cg.get_pool_ohlcv(pool_address, timeframe="hour", limit=168)

        # CoinGecko OHLCV returns newest-first; sort ascending by timestamp
        candles_sorted = sorted(candles, key=lambda c: c[0])
        closes = [float(c[4]) for c in candles_sorted if len(c) >= 5 and float(c[4]) > 0]
        if len(closes) < 6:
            raise HTTPException(
                status_code=422, detail="Insufficient OHLCV history for tail-risk metrics."
            )

        periods_per_year = 365 if timeframe == "day" else 365 * 24
        returns = compute_log_returns(closes)
        ewma_vol = compute_ewma_volatility(returns, periods_per_year=periods_per_year)
        tail_95 = compute_var_cvar(returns, confidence=0.95)
        tail_99 = compute_var_cvar(returns, confidence=0.99)

        # Scale hourly VaR to 1-day VaR via sqrt(24) when using hourly fallback
        daily_var_pct = (
            tail_95["cornish_fisher_var_pct"]
            if timeframe == "day"
            else tail_95["cornish_fisher_var_pct"] * (24.0**0.5)
        )
        sizing = compute_safe_position_size(
            capital_usd=capital_usd,
            max_daily_var_usd=max_daily_var_usd,
            daily_var_pct=daily_var_pct,
            pool_tvl_usd=pool_tvl_usd,
        )

        series = [
            {"timestamp": int(c[0]), "close": float(c[4])}
            for c in candles_sorted
            if len(c) >= 5 and float(c[4]) > 0
        ]

        return {
            "pool_address": pool_address,
            "timeframe": timeframe,
            "observations": len(closes),
            "current_price": closes[-1],
            "annualized_ewma_vol_pct": round(ewma_vol * 100.0, 2),
            "var_95": tail_95,
            "var_99": tail_99,
            "daily_var_95_pct": round(daily_var_pct, 4),
            "position_sizing": sizing,
            "price_series": series,
            "attribution": "Powered by CoinGecko",
        }
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"Analysis failed: {exc}") from exc


@app.get("/api/risk/clmm-curve")
def clmm_curve(
    p_entry: float = Query(..., gt=0),
    range_pct: float = Query(20.0, gt=1.0, le=90.0),
) -> dict[str, Any]:
    p_min = p_entry * (1.0 - range_pct / 100.0)
    p_max = p_entry * (1.0 + range_pct / 100.0)
    points = []
    for pct in range(-50, 55, 5):
        p_fut = p_entry * (1.0 + pct / 100.0)
        il = compute_clmm_impermanent_loss(p_entry, p_min, p_max, p_fut)
        points.append(
            {
                "price_move_pct": pct,
                "price": round(p_fut, 6),
                "impermanent_loss_pct": round(il * 100.0, 3),
            }
        )
    return {
        "p_entry": p_entry,
        "p_min": round(p_min, 6),
        "p_max": round(p_max, 6),
        "curve": points,
    }


@app.get("/api/solana/wallet-risk")
async def wallet_risk(
    address: str = Query(..., min_length=32, max_length=48),
    network: str = Query("mainnet", pattern="^(mainnet|devnet)$"),
) -> dict[str, Any]:
    try:
        holdings = await fetch_solana_wallet_holdings(address, network=network)
        mints = [t["mint"] for t in holdings["tokens"]]
        prices = await cg.get_token_prices_by_mint(mints)
        enriched = []
        total_usd = 0.0
        for tok in holdings["tokens"]:
            price = prices.get(tok["mint"], 0.0)
            val = tok["amount"] * price
            total_usd += val
            enriched.append(
                {
                    **tok,
                    "price_usd": price,
                    "value_usd": round(val, 2),
                }
            )
        hhi = compute_portfolio_concentration([t["value_usd"] for t in enriched])
        return {
            "wallet": address,
            "network": network,
            "total_value_usd": round(total_usd, 2),
            "hhi_concentration": hhi,
            "holdings": enriched,
            "attribution": "Powered by CoinGecko",
        }
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"Wallet lookup failed: {exc}") from exc


@app.post("/api/trade/paper-execute")
def paper_execute(req: PaperTradeRequest) -> dict[str, Any]:
    """Validate risk guardrails before approving a paper/devnet execution."""
    sizing = compute_safe_position_size(
        capital_usd=req.capital_usd,
        max_daily_var_usd=req.max_daily_var_usd,
        daily_var_pct=req.daily_var_pct,
        pool_tvl_usd=req.pool_tvl_usd,
    )
    approved = req.proposed_size_usd <= float(sizing["recommended_position_usd"])
    receipt_seed = f"{req.pool_address}:{req.proposed_size_usd}:{int(time.time())}"
    sim_id = hashlib.sha256(receipt_seed.encode()).hexdigest()[:16]
    return {
        "approved": approved,
        "mode": "paper_guardrail_check",
        "proposed_size_usd": req.proposed_size_usd,
        "max_safe_size_usd": sizing["recommended_position_usd"],
        "binding_constraint": sizing["binding_constraint"],
        "simulation_id": sim_id,
        "reason": (
            "Order passed VaR budget and pool liquidity depth checks."
            if approved
            else f"Blocked: proposed ${req.proposed_size_usd:.2f} exceeds safe limit ${sizing['recommended_position_usd']:.2f} ({sizing['binding_constraint']})."
        ),
    }
