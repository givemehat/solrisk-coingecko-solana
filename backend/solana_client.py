"""Lightweight Solana JSON-RPC client for wallet balances and paper/devnet checks."""

from __future__ import annotations

import os
from typing import Any

import httpx

DEFAULT_MAINNET_RPC = "https://api.mainnet-beta.solana.com"
DEFAULT_DEVNET_RPC = "https://api.devnet.solana.com"
TOKEN_PROGRAM_ID = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"
SOL_MINT = "So11111111111111111111111111111111111111112"


async def fetch_solana_wallet_holdings(
    wallet_address: str, network: str = "mainnet"
) -> dict[str, Any]:
    """Read native SOL and SPL token balances from Solana JSON-RPC."""
    rpc_url = os.getenv(
        "SOLANA_RPC_URL",
        DEFAULT_DEVNET_RPC if network == "devnet" else DEFAULT_MAINNET_RPC,
    )
    async with httpx.AsyncClient(timeout=15.0) as client:
        bal_resp = await client.post(
            rpc_url,
            json={
                "jsonrpc": "2.0",
                "id": 1,
                "method": "getBalance",
                "params": [wallet_address],
            },
        )
        bal_resp.raise_for_status()
        lamports = (bal_resp.json().get("result") or {}).get("value", 0)
        sol_amount = lamports / 1_000_000_000.0

        tok_resp = await client.post(
            rpc_url,
            json={
                "jsonrpc": "2.0",
                "id": 2,
                "method": "getTokenAccountsByOwner",
                "params": [
                    wallet_address,
                    {"programId": TOKEN_PROGRAM_ID},
                    {"encoding": "jsonParsed"},
                ],
            },
        )
        tok_resp.raise_for_status()
        accounts = (tok_resp.json().get("result") or {}).get("value", [])

    tokens: list[dict[str, Any]] = []
    if sol_amount > 0:
        tokens.append({"mint": SOL_MINT, "symbol": "SOL", "amount": sol_amount})

    for acc in accounts:
        info = (
            acc.get("account", {})
            .get("data", {})
            .get("parsed", {})
            .get("info", {})
        )
        ui_amount = float((info.get("tokenAmount") or {}).get("uiAmount") or 0)
        mint = info.get("mint", "")
        if ui_amount > 0 and mint:
            tokens.append({"mint": mint, "symbol": mint[:6] + "...", "amount": ui_amount})

    return {"wallet": wallet_address, "network": network, "tokens": tokens}
