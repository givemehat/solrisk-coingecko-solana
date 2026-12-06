import { useEffect, useMemo, useState } from "react";
import {
  buildClmmCurve,
  fetchPoolAnalysis,
  fetchTrendingPools,
  fetchWalletRisk,
  type PoolAnalysis,
  type SolanaPool,
  type WalletRiskResponse,
} from "./lib/api";
import { computeSafePositionSize } from "./lib/riskMath";

const DEFAULT_SOLANA_WALLET = "vines1vzrYbzLMRdu58ou5XTby4qAqVRLmqo36NKPTg";

function fmtUsd(val: number): string {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: 2,
  }).format(val);
}

export default function App() {
  const [pools, setPools] = useState<SolanaPool[]>([]);
  const [selectedPoolAddr, setSelectedPoolAddr] = useState("");
  const [capitalUsd, setCapitalUsd] = useState(10000);
  const [maxDailyVarUsd, setMaxDailyVarUsd] = useState(500);
  const [proposedOrderUsd, setProposedOrderUsd] = useState(1000);
  const [rangePct, setRangePct] = useState(20);

  const [analysis, setAnalysis] = useState<PoolAnalysis | null>(null);
  const [loadingPools, setLoadingPools] = useState(true);
  const [loadingAnalysis, setLoadingAnalysis] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [walletAddr, setWalletAddr] = useState(DEFAULT_SOLANA_WALLET);
  const [network, setNetwork] = useState<"mainnet" | "devnet">("mainnet");
  const [walletRisk, setWalletRisk] = useState<WalletRiskResponse | null>(null);
  const [loadingWallet, setLoadingWallet] = useState(false);

  useEffect(() => {
    fetchTrendingPools()
      .then((list) => {
        setPools(list);
        if (list.length > 0) setSelectedPoolAddr(list[0].address);
      })
      .catch((err) => setError(String(err)))
      .finally(() => setLoadingPools(false));
  }, []);

  const selectedPool = useMemo(
    () => pools.find((p) => p.address === selectedPoolAddr) || null,
    [pools, selectedPoolAddr]
  );

  useEffect(() => {
    if (!selectedPoolAddr) return;
    setLoadingAnalysis(true);
    setError(null);
    fetchPoolAnalysis(
      selectedPoolAddr,
      capitalUsd,
      maxDailyVarUsd,
      selectedPool?.reserve_in_usd ?? 100000
    )
      .then((res) => setAnalysis(res))
      .catch((err) => setError(String(err)))
      .finally(() => setLoadingAnalysis(false));
  }, [selectedPoolAddr, capitalUsd, maxDailyVarUsd, selectedPool?.reserve_in_usd]);

  const clmmCurve = useMemo(() => {
    if (!analysis) return [];
    return buildClmmCurve(analysis.current_price, rangePct);
  }, [analysis, rangePct]);

  const guardrailCheck = useMemo(() => {
    if (!analysis || !selectedPool) return null;
    const sizing = computeSafePositionSize(
      capitalUsd,
      maxDailyVarUsd,
      analysis.daily_var_95_pct,
      selectedPool.reserve_in_usd
    );
    const approved = proposedOrderUsd <= sizing.recommended_position_usd;
    return { approved, sizing };
  }, [analysis, selectedPool, capitalUsd, maxDailyVarUsd, proposedOrderUsd]);

  async function handleInspectWallet() {
    if (!walletAddr.trim()) return;
    setLoadingWallet(true);
    try {
      const res = await fetchWalletRisk(walletAddr.trim(), network);
      setWalletRisk(res);
    } catch (err) {
      setError(String(err));
    } finally {
      setLoadingWallet(false);
    }
  }

  return (
    <div className="wrap">
      <header className="topbar">
        <div>
          <h1>SolRisk — Solana Liquidity &amp; Tail-Risk Position Sizer</h1>
          <p>
            Cornish-Fisher VaR/CVaR, CLMM Impermanent Loss &amp; Liquidity-Bounded Sizing for
            Solana DEX Pools
          </p>
        </div>
        <a
          className="cg-badge"
          href="https://www.coingecko.com/"
          target="_blank"
          rel="noopener noreferrer"
        >
          Data Powered by CoinGecko
        </a>
      </header>

      <section className="card" style={{ marginBottom: 20 }}>
        <h2>1. Pool Selection &amp; Risk Budget</h2>
        <div className="controls">
          <label>
            Trending Solana Pool (CoinGecko Onchain)
            <select
              value={selectedPoolAddr}
              onChange={(e) => setSelectedPoolAddr(e.target.value)}
              disabled={loadingPools}
            >
              {pools.map((p) => (
                <option key={p.address} value={p.address}>
                  {p.name} ({p.dex}) — TVL {fmtUsd(p.reserve_in_usd)}
                </option>
              ))}
            </select>
          </label>
          <label>
            Portfolio Capital (USD)
            <input
              type="number"
              min={100}
              step={500}
              value={capitalUsd}
              onChange={(e) => setCapitalUsd(Math.max(100, Number(e.target.value)))}
            />
          </label>
          <label>
            Max Daily VaR Budget (USD)
            <input
              type="number"
              min={10}
              step={50}
              value={maxDailyVarUsd}
              onChange={(e) => setMaxDailyVarUsd(Math.max(10, Number(e.target.value)))}
            />
          </label>
        </div>

        {loadingAnalysis && <p>Computing tail-risk &amp; liquidity depth...</p>}
        {error && <p className="error">{error}</p>}

        {analysis && selectedPool && (
          <>
            <div className="metrics">
              <div className="metric">
                <div className="k">Recommended Max Size</div>
                <div className="v">
                  {fmtUsd(analysis.position_sizing.recommended_position_usd)}
                </div>
              </div>
              <div className="metric">
                <div className="k">Binding Constraint</div>
                <div className="v">{analysis.position_sizing.binding_constraint}</div>
              </div>
              <div className="metric">
                <div className="k">95% Cornish-Fisher Daily VaR</div>
                <div className="v">{analysis.daily_var_95_pct.toFixed(2)}%</div>
              </div>
              <div className="metric">
                <div className="k">Annualized EWMA Vol</div>
                <div className="v">{analysis.annualized_ewma_vol_pct.toFixed(1)}%</div>
              </div>
            </div>
            <p style={{ margin: 0, fontSize: "0.84rem", color: "#475569" }}>
              Pool TVL: <strong>{fmtUsd(selectedPool.reserve_in_usd)}</strong> · 24h Vol:{" "}
              <strong>{fmtUsd(selectedPool.volume_24h_usd)}</strong> · Tail Cap:{" "}
              <strong>{fmtUsd(analysis.position_sizing.risk_budget_cap_usd)}</strong> · 1%
              Depth Cap:{" "}
              <strong>{fmtUsd(analysis.position_sizing.liquidity_depth_cap_usd)}</strong> (
              {analysis.observations} {analysis.timeframe} candles)
            </p>
          </>
        )}
      </section>

      <div className="grid-2">
        <section className="card">
          <h2>2. Concentrated Liquidity (CLMM) IL Simulator</h2>
          <label style={{ marginBottom: 12 }}>
            Position Range Width: ±{rangePct}% around entry price
            <input
              type="range"
              min={5}
              max={80}
              step={5}
              value={rangePct}
              onChange={(e) => setRangePct(Number(e.target.value))}
            />
          </label>
          <table>
            <thead>
              <tr>
                <th>Price Move</th>
                <th>Future Price</th>
                <th>Impermanent Loss vs HODL</th>
              </tr>
            </thead>
            <tbody>
              {clmmCurve
                .filter((pt) => [-40, -20, -10, 0, 10, 20, 40].includes(pt.price_move_pct))
                .map((pt) => (
                  <tr key={pt.price_move_pct}>
                    <td>
                      {pt.price_move_pct > 0 ? `+${pt.price_move_pct}%` : `${pt.price_move_pct}%`}
                    </td>
                    <td>${pt.price}</td>
                    <td>{pt.impermanent_loss_pct.toFixed(2)}%</td>
                  </tr>
                ))}
            </tbody>
          </table>
        </section>

        <section className="card">
          <h2>3. Pre-Trade Guardrail &amp; Paper Execution</h2>
          <div className="controls" style={{ gridTemplateColumns: "1fr" }}>
            <label>
              Proposed Order Size (USD)
              <input
                type="number"
                min={10}
                step={100}
                value={proposedOrderUsd}
                onChange={(e) => setProposedOrderUsd(Math.max(10, Number(e.target.value)))}
              />
            </label>
          </div>
          {guardrailCheck && (
            <div className="metric">
              <div className="k">Guardrail Verdict</div>
              <div style={{ marginTop: 6 }}>
                <span className={`pill ${guardrailCheck.approved ? "ok" : "bad"}`}>
                  {guardrailCheck.approved ? "APPROVED FOR PAPER/DEVNET" : "BLOCKED BY RISK ENGINE"}
                </span>
              </div>
              <p style={{ margin: "8px 0 0", fontSize: "0.84rem", color: "#475569" }}>
                {guardrailCheck.approved
                  ? `Order (${fmtUsd(proposedOrderUsd)}) is within max safe allocation (${fmtUsd(
                      guardrailCheck.sizing.recommended_position_usd
                    )}).`
                  : `Proposed ${fmtUsd(proposedOrderUsd)} exceeds safe limit ${fmtUsd(
                      guardrailCheck.sizing.recommended_position_usd
                    )} (bound by ${guardrailCheck.sizing.binding_constraint}).`}
              </p>
            </div>
          )}
        </section>
      </div>

      <section className="card">
        <h2>4. Solana Wallet Concentration &amp; Valuation Audit</h2>
        <div className="controls" style={{ gridTemplateColumns: "2fr 1fr auto", alignItems: "end" }}>
          <label>
            Solana Wallet Address
            <input
              type="text"
              value={walletAddr}
              onChange={(e) => setWalletAddr(e.target.value)}
              placeholder="Enter Solana address"
            />
          </label>
          <label>
            Solana RPC Network
            <select
              value={network}
              onChange={(e) => setNetwork(e.target.value as "mainnet" | "devnet")}
            >
              <option value="mainnet">Mainnet-Beta (Read-Only)</option>
              <option value="devnet">Devnet</option>
            </select>
          </label>
          <button onClick={handleInspectWallet} disabled={loadingWallet}>
            {loadingWallet ? "Scanning..." : "Audit Wallet"}
          </button>
        </div>

        {walletRisk && (
          <>
            <div className="metrics" style={{ gridTemplateColumns: "repeat(3, 1fr)" }}>
              <div className="metric">
                <div className="k">Total Priced Value</div>
                <div className="v">{fmtUsd(walletRisk.total_value_usd)}</div>
              </div>
              <div className="metric">
                <div className="k">HHI Concentration (0–1)</div>
                <div className="v">{walletRisk.hhi_concentration}</div>
              </div>
              <div className="metric">
                <div className="k">Non-Zero Tokens</div>
                <div className="v">{walletRisk.holdings.length}</div>
              </div>
            </div>
            <table>
              <thead>
                <tr>
                  <th>Asset</th>
                  <th>Balance</th>
                  <th>CoinGecko Price</th>
                  <th>Value (USD)</th>
                </tr>
              </thead>
              <tbody>
                {walletRisk.holdings.slice(0, 10).map((h) => (
                  <tr key={h.mint}>
                    <td>{h.symbol}</td>
                    <td>{h.amount.toFixed(4)}</td>
                    <td>{h.price_usd > 0 ? `$${h.price_usd.toFixed(4)}` : "Unpriced"}</td>
                    <td>{fmtUsd(h.value_usd)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </>
        )}
      </section>

      <footer className="footer">
        <span>
          SolRisk · Built for Solana Traders &amp; LPs ·{" "}
          <a href="https://www.coingecko.com/" target="_blank" rel="noopener noreferrer">
            Powered by CoinGecko
          </a>
        </span>
        <span>Paper/Devnet risk simulation only — not financial advice.</span>
      </footer>
    </div>
  );
}
