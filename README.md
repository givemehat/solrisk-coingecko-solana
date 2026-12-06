# SolRisk — Solana Liquidity, CLMM & Tail-Risk Position Sizer

**Live Demo:** https://givemehat.github.io/solrisk-coingecko-solana/

SolRisk is a quantitative risk and position-sizing workbench for **Solana traders, LPs, and treasuries**. Instead of showing naive APYs or unadjusted prices, SolRisk computes **Cornish-Fisher VaR/CVaR**, **annualized EWMA volatility**, **exact Concentrated Liquidity (CLMM) Impermanent Loss curves**, and **liquidity-bounded position sizes** before an order is approved for paper/devnet execution.

## Screenshots

![SolRisk Tail-Risk, CLMM IL Simulator & Pre-Trade Guardrail](docs/screenshots/solrisk-dashboard.png)

![SolRisk Solana Wallet Concentration & CoinGecko Valuation Audit](docs/screenshots/solrisk-wallet.png)

---

## How CoinGecko API is used

SolRisk relies on CoinGecko data across every core module (`backend/coingecko_client.py` and `frontend/src/lib/api.ts`):

1. **Trending Solana DEX Pools (`/onchain/networks/solana/trending_pools`):** Discovers active Solana pools with live reserve TVL (`reserve_in_usd`), 24h volume, DEX identifier, and base token USD pricing.
2. **Pool OHLCV History (`/onchain/networks/solana/pools/{address}/ohlcv/{day|hour}`):** Fetches up to 90 daily candles (with automatic 168-hour fallback for newly launched pools) to compute log returns, EWMA volatility, and 95%/99% Historical + Cornish-Fisher VaR/CVaR.
3. **SPL Token Pricing (`/simple/token_price/solana`):** Prices live SOL and SPL token balances discovered from any Solana wallet address.

> **Attribution:** Data Powered by [CoinGecko](https://www.coingecko.com/). Supports both public endpoints out-of-the-box and CoinGecko Analyst/Pro keys via `COINGECKO_API_KEY`.

---

## How Solana is used

1. **Solana Onchain Pool Risk & CLMM Modeling:** Evaluates real Solana DEX pools (Orca, Raydium, Meteora, PumpSwap) and models exact concentrated-liquidity impermanent loss across user-defined price bounds `[P_min, P_max]`.
2. **Solana JSON-RPC Wallet Risk Audit (`getBalance` & `getTokenAccountsByOwner`):** Scans any Solana Mainnet-Beta (read-only) or Devnet address for native SOL and SPL token holdings, prices them via CoinGecko, and computes portfolio **Herfindahl-Hirschman Index (HHI)** concentration.
3. **Pre-Trade Risk Guardrail:** Blocks proposed trade sizes that exceed either the user's daily tail-VaR budget or `1%` of pool liquidity depth (`pool_tvl_usd * 0.01`).

---

## Local Setup

### 1. Environment Variables
```bash
cp .env.example .env
# Optionally set COINGECKO_API_KEY for CoinGecko Analyst/Pro endpoints
```

### 2. Backend (FastAPI + PyTest)
```bash
cd backend
python -m venv .venv && source .venv/bin/activate
pip install -r requirements.txt
pytest -v
uvicorn main:app --reload --port 8000
```

### 3. Frontend (React 19 + TypeScript + Vite)
```bash
cd frontend
npm install
npm run build
npm run dev
```

*Note: Built during the Long Tail Hackathon (Dec 2026) — all code, math utilities, and UI written fresh for this submission.*
