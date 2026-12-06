"""CoinGecko REST & Onchain Solana API client (supports public and Analyst/Pro keys)."""

from __future__ import annotations

import os
from typing import Any

import httpx

PUBLIC_BASE = "https://api.coingecko.com/api/v3"
PRO_BASE = "https://pro-api.coingecko.com/api/v3"
GECKOTERMINAL_PUBLIC_BASE = "https://api.geckoterminal.com/api/v2"


class CoinGeckoClient:
    """Async client for CoinGecko spot and Solana onchain endpoints."""

    def __init__(self, api_key: str | None = None) -> None:
        self.api_key = (api_key or os.getenv("COINGECKO_API_KEY", "")).strip()
        self.base_url = PRO_BASE if self.api_key else PUBLIC_BASE
        self.onchain_base_url = (
            f"{PRO_BASE}/onchain" if self.api_key else GECKOTERMINAL_PUBLIC_BASE
        )
        self.headers: dict[str, str] = {"Accept": "application/json"}
        if self.api_key:
            self.headers["x-cg-pro-api-key"] = self.api_key

    async def _get(
        self, path: str, params: dict[str, Any] | None = None, onchain: bool = False
    ) -> Any:
        root = self.onchain_base_url if onchain else self.base_url
        async with httpx.AsyncClient(timeout=15.0) as client:
            resp = await client.get(f"{root}{path}", params=params, headers=self.headers)
            resp.raise_for_status()
            return resp.json()

    async def get_trending_solana_pools(self, page: int = 1) -> list[dict[str, Any]]:
        """Fetch trending Solana DEX pools from CoinGecko Onchain / GeckoTerminal API."""
        data = await self._get(
            "/networks/solana/trending_pools", params={"page": page}, onchain=True
        )
        pools = []
        for item in data.get("data", []):
            attr = item.get("attributes", {})
            pools.append(
                {
                    "id": item.get("id", ""),
                    "address": attr.get("address", ""),
                    "name": attr.get("name", ""),
                    "base_token_price_usd": float(attr.get("base_token_price_usd") or 0),
                    "reserve_in_usd": float(attr.get("reserve_in_usd") or 0),
                    "volume_24h_usd": float(
                        (attr.get("volume_usd") or {}).get("h24") or 0
                    ),
                    "price_change_24h_pct": float(
                        (attr.get("price_change_percentage") or {}).get("h24") or 0
                    ),
                    "dex": (
                        item.get("relationships", {})
                        .get("dex", {})
                        .get("data", {})
                        .get("id", "solana-dex")
                    ),
                }
            )
        return pools

    async def get_pool_ohlcv(
        self, pool_address: str, timeframe: str = "day", limit: int = 60
    ) -> list[list[float]]:
        """Fetch OHLCV candles [timestamp, open, high, low, close, volume] for a Solana pool."""
        data = await self._get(
            f"/networks/solana/pools/{pool_address}/ohlcv/{timeframe}",
            params={"limit": limit},
            onchain=True,
        )
        return (
            data.get("data", {})
            .get("attributes", {})
            .get("ohlcv_list", [])
        )

    async def get_token_prices_by_mint(
        self, mint_addresses: list[str]
    ) -> dict[str, float]:
        """Fetch USD prices for Solana SPL token mint addresses via CoinGecko."""
        if not mint_addresses:
            return {}
        joined = ",".join(mint_addresses[:50])
        data = await self._get(
            "/simple/token_price/solana",
            params={"contract_addresses": joined, "vs_currencies": "usd"},
        )
        return {
            mint: float(info["usd"])
            for mint, info in data.items()
            if isinstance(info, dict) and "usd" in info
        }

    async def get_sol_market_chart(self, days: int = 90) -> list[list[float]]:
        """Fetch historical SOL/USD daily prices from CoinGecko."""
        data = await self._get(
            "/coins/solana/market_chart",
            params={"vs_currency": "usd", "days": days, "interval": "daily"},
        )
        return data.get("prices", [])
