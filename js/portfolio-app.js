/**
 * Portfolio Page Controller
 * Self-contained: runs its own MC simulation, connects to Binance,
 * and manages the portfolio trading UI.
 * State persists via localStorage — survives page navigations.
 */
(function () {
  'use strict';

  const SIM_COUNT = 10000;
  const LOOKBACK_MINS = 1440;
  const INTERVAL = '1m';
  const SYMBOL = 'BTCUSDT';
  const AUTO_SIM_MS = 60000;
  const SAVE_INTERVAL_MS = 5000;

  const binance = new BinanceAPI();
  const mc = new MonteCarloEngine();
  const pf = new PortfolioSimulator({ initialCapital: 10000 });

  let equityChart = null;
  let historicalKlines = [];
  let currentPrice = null;
  let isRunning = false;
  let trading = false;
  let autoTimer = null;
  let uiTimer = null;
  let saveTimer = null;
  let lastSimResult = null;

  // DOM
  const $ = id => document.getElementById(id);

  function init() {
    initEquityChart();
    bindEvents();
    setupBinance();
    setupPortfolioEvents();

    // Try to restore previous state
    const restored = pf.loadState();
    if (restored) {
      trading = pf._tradingActive || false;
      if (trading) {
        $('pf-toggle-btn').textContent = '⏸ Pause Trading';
        $('pf-toggle-btn').style.background = 'linear-gradient(135deg, #ffab00, #ff6d00)';
        uiTimer = setInterval(updateUI, 2000);
        addLog('info', 'Session restored — resuming trading from saved state');
      } else {
        addLog('info', 'Session restored from saved state');
      }
      updateUI();
      updateHistoryTable();
    }

    // Start auto-save
    saveTimer = setInterval(() => {
      if (trading) pf.saveState();
    }, SAVE_INTERVAL_MS);

    loadData();
  }

  // ── Binance ──
  function setupBinance() {
    binance.on('status', ({ state: s, message }) => {
      $('status-text').textContent = message;
      $('status-dot').className = 'status-dot';
      if (s === 'connected') $('status-dot').classList.add('connected');
      else if (s === 'connecting') $('status-dot').classList.add('connecting');
      else $('status-dot').classList.add('error');
    });

    binance.on('kline', k => {
      currentPrice = k.close;
      $('ticker-price').textContent = '$' + BinanceAPI.formatPrice(k.close);
      if (trading && !pf.isPaused) pf.updatePositions(k.close, SYMBOL);
      $('status-time').textContent = new Date().toLocaleTimeString();
    });

    binance.on('klineClosed', k => {
      if (historicalKlines.length > 0) {
        historicalKlines.push(k);
        if (historicalKlines.length > 1500) historicalKlines = historicalKlines.slice(-1440);
      }
    });
  }

  async function loadData() {
    status('Fetching 24h historical data...');
    try {
      const limit = Math.min(Math.ceil(LOOKBACK_MINS), 1000);
      historicalKlines = await binance.fetchKlines(SYMBOL, INTERVAL, limit);
      if (historicalKlines.length > 0) {
        currentPrice = historicalKlines[historicalKlines.length - 1].close;
        $('ticker-price').textContent = '$' + BinanceAPI.formatPrice(currentPrice);
      }
      binance.connectWebSocket(SYMBOL, INTERVAL);
      status(`Loaded ${historicalKlines.length} candles — running initial simulation...`);
      await runSim();
      startAutoSim();
      status(`Ready — auto-simulating every 60s with ${SIM_COUNT.toLocaleString()} paths`);
    } catch (e) {
      status('Error: ' + e.message, true);
    }
  }

  // ── Simulation ──
  async function runSim() {
    if (isRunning || historicalKlines.length < 10) return;
    isRunning = true;
    await new Promise(r => setTimeout(r, 30));

    try {
      const prices = historicalKlines.map(k => k.close);
      const result = mc.simulate({
        prices, numSimulations: SIM_COUNT, forecastSteps: 60,
        timeStep: 1, useAntitheticVariates: true,
      });
      lastSimResult = result;
      updateSignalBanner(result);

      if (trading && !pf.isPaused && currentPrice) {
        pf.processSignal(result, currentPrice, SYMBOL);
        pf.saveState(); // Save after each signal processing
        updateUI();
      }

      $('pf-sim-count').textContent = SIM_COUNT.toLocaleString();
      status(`Sim done: ${SIM_COUNT.toLocaleString()} paths, ${result.meta.duration.toFixed(0)}ms, P(↑)=${(result.statistics.probUp*100).toFixed(1)}%`);
    } catch (e) {
      status('Sim error: ' + e.message, true);
    }
    isRunning = false;
  }

  function startAutoSim() {
    if (autoTimer) clearInterval(autoTimer);
    autoTimer = setInterval(() => { if (!isRunning) runSim(); }, AUTO_SIM_MS);
  }

  // ── Signal Banner ──
  function updateSignalBanner(result) {
    if (!currentPrice) return;
    const sig = pf.generateMCSignal(result, currentPrice);
    const { results, confirmed, total } = pf.getConfirmations(sig, result, currentPrice);

    const iconBox = $('signal-icon-box');
    const sigVal = $('signal-value');

    if (sig.direction === 'LONG') {
      iconBox.style.background = 'linear-gradient(135deg, #00e676, #00bfa5)';
      $('signal-icon').textContent = '📈';
      sigVal.textContent = 'LONG';
      sigVal.style.color = '#00e676';
    } else if (sig.direction === 'SHORT') {
      iconBox.style.background = 'linear-gradient(135deg, #ff1744, #d50000)';
      $('signal-icon').textContent = '📉';
      sigVal.textContent = 'SHORT';
      sigVal.style.color = '#ff1744';
    } else {
      iconBox.style.background = 'linear-gradient(135deg, #ffab00, #ff6d00)';
      $('signal-icon').textContent = '⏸';
      sigVal.textContent = 'NEUTRAL';
      sigVal.style.color = '#ffab00';
    }

    $('signal-confidence').textContent = (sig.confidence * 100).toFixed(1) + '%';
    $('signal-rr').textContent = sig.riskReward.toFixed(2) + ':1';
    $('signal-pup').textContent = (sig.probUp * 100).toFixed(1) + '%';
    $('signal-pdown').textContent = (sig.probDown * 100).toFixed(1) + '%';
    $('signal-target').textContent = '$' + BinanceAPI.formatPrice(sig.median);
    $('signal-confirms').textContent = `${confirmed}/${total}`;

    // Update confirmation badges
    ['mcTrend', 'probEdge', 'volBreakout', 'meanReversion'].forEach(k => {
      const el = $('conf-' + k);
      if (el) {
        if (results[k] === true) { el.textContent = '✓'; el.style.color = '#00e676'; }
        else if (results[k] === false) { el.textContent = '✗'; el.style.color = '#ff1744'; }
        else { el.textContent = '—'; el.style.color = ''; }
      }
    });
  }

  // ── Events ──
  function bindEvents() {
    $('pf-toggle-btn').addEventListener('click', () => {
      trading = !trading;
      pf.isPaused = false;
      pf._tradingActive = trading;
      $('pf-toggle-btn').textContent = trading ? '⏸ Pause Trading' : '▶ Start Trading';
      $('pf-toggle-btn').style.background = trading ? 'linear-gradient(135deg, #ffab00, #ff6d00)' : '';
      addLog('info', trading ? 'Trading started — monitoring MC signals' : 'Trading paused');

      if (trading) {
        uiTimer = setInterval(updateUI, 2000);
        if (lastSimResult && currentPrice) pf.processSignal(lastSimResult, currentPrice, SYMBOL);
        updateUI();
      } else {
        pf.isPaused = true;
        clearInterval(uiTimer);
      }
      pf.saveState(); // Save trading state change
    });

    $('pf-close-all-btn').addEventListener('click', () => {
      if (currentPrice && pf.positions.length > 0) {
        pf.closeAllPositions(currentPrice);
        pf.saveState();
        updateUI();
      }
    });

    $('pf-reset-btn').addEventListener('click', () => {
      trading = false;
      clearInterval(uiTimer);
      pf.reset(); // Also clears localStorage
      $('pf-toggle-btn').textContent = '▶ Start Trading';
      $('pf-toggle-btn').style.background = '';
      resetUI();
      addLog('info', 'Portfolio reset to $10,000');
    });
  }

  function setupPortfolioEvents() {
    pf.on('tradeOpened', () => { pf.saveState(); updateUI(); });
    pf.on('tradeClosed', () => { pf.saveState(); updateUI(); updateHistoryTable(); });
    pf.on('log', d => addLog(d.type, d.message));
    pf.on('alert', d => addLog('warning', d.message));
  }

  // ── UI Updates ──
  function updateUI() {
    const s = pf.getSnapshot(currentPrice);

    $('pf-equity').textContent = '$' + s.equity.toFixed(2);
    const ret = (s.totalReturn >= 0 ? '+' : '') + (s.totalReturn * 100).toFixed(2) + '%';
    $('pf-total-return').textContent = ret;
    $('pf-total-return').className = 'pf-kpi-change ' + (s.totalReturn >= 0 ? 'positive' : 'negative');

    $('pf-realized-pnl').textContent = (s.realizedPnL >= 0 ? '+$' : '-$') + Math.abs(s.realizedPnL).toFixed(2);
    $('pf-realized-pnl').style.color = s.realizedPnL >= 0 ? 'var(--color-bullish)' : 'var(--color-bearish)';
    $('pf-unrealized-pnl').textContent = `Unrealized: ${s.unrealizedPnL >= 0 ? '+' : ''}$${s.unrealizedPnL.toFixed(2)}`;

    $('pf-win-rate').textContent = s.totalTrades > 0 ? (s.winRate * 100).toFixed(1) + '%' : '—';
    $('pf-trades-count').textContent = `${s.totalTrades} trades (${s.winCount}W / ${s.lossCount}L)`;

    $('pf-profit-factor').textContent = s.profitFactor === Infinity ? '∞' : s.profitFactor > 0 ? s.profitFactor.toFixed(2) : '—';
    $('pf-sharpe').textContent = 'Sharpe: ' + (s.sharpeRatio !== 0 ? s.sharpeRatio.toFixed(2) : '—');

    $('pf-max-dd').textContent = (s.maxDrawdownPercent * 100).toFixed(2) + '%';
    $('pf-dd-dollar').textContent = '$' + s.maxDrawdown.toFixed(2);

    $('pf-active-pos').textContent = s.activePositions;
    $('pf-run-time').textContent = 'Running: ' + s.runTime;

    $('pf-balance-tag').textContent = 'Equity: $' + s.equity.toFixed(2);
    $('pf-pos-badge').textContent = s.activePositions + ' open';

    // Performance summary
    $('pf-expectancy').textContent = (s.expectancy >= 0 ? '+' : '') + '$' + s.expectancy.toFixed(2) + '/trade';
    $('pf-avg-win').textContent = '+$' + s.avgWin.toFixed(2);
    $('pf-avg-loss').textContent = '-$' + s.avgLoss.toFixed(2);
    $('pf-best-trade').textContent = (s.bestTrade >= 0 ? '+' : '') + '$' + s.bestTrade.toFixed(2);
    $('pf-best-trade').style.color = 'var(--color-bullish)';
    $('pf-worst-trade').textContent = (s.worstTrade >= 0 ? '+' : '') + '$' + s.worstTrade.toFixed(2);
    $('pf-worst-trade').style.color = 'var(--color-bearish)';
    $('pf-total-fees').textContent = '$' + s.totalFees.toFixed(2);

    // Strategy confirmation stats
    Object.keys(s.strategies).forEach(k => {
      const st = s.strategies[k];
      const confEl = $('strat-confirms-' + k);
      const rateEl = $('strat-rate-' + k);
      if (confEl) confEl.textContent = `${st.confirms}/${st.checks}`;
      if (rateEl) rateEl.textContent = st.checks > 0 ? (st.confirms / st.checks * 100).toFixed(0) + '%' : '—';
    });

    updatePositionsTable(s.positions);
    updateEquityChart();
  }

  function updatePositionsTable(positions) {
    const tbody = $('pf-positions-tbody');
    if (positions.length === 0) {
      tbody.innerHTML = '<tr class="pf-empty-row"><td colspan="8">No active positions</td></tr>';
      return;
    }
    const now = Date.now();
    tbody.innerHTML = positions.map(p => {
      const cls = p.unrealizedPnL >= 0 ? 'pf-pnl-positive' : 'pf-pnl-negative';
      const dir = p.direction === 'LONG' ? 'pf-dir-long' : 'pf-dir-short';
      const dur = fmtDur(now - p.entryTime);
      const pct = ((p.unrealizedPnL / p.notional) * 100).toFixed(2);
      return `<tr>
        <td class="${dir}">${p.direction}</td>
        <td>$${BinanceAPI.formatPrice(p.entryPrice)}</td>
        <td class="${cls}">${p.unrealizedPnL >= 0 ? '+' : ''}$${p.unrealizedPnL.toFixed(2)} (${pct}%)</td>
        <td>$${p.notional.toFixed(2)}</td>
        <td>$${BinanceAPI.formatPrice(p.stopLoss)}</td>
        <td>$${BinanceAPI.formatPrice(p.takeProfit)}</td>
        <td>${p.confirmCount}/4</td>
        <td>${dur}</td></tr>`;
    }).join('');
  }

  function updateHistoryTable() {
    const trades = pf.getRecentTrades(50);
    $('pf-history-badge').textContent = pf.totalTrades + ' trades';
    const tbody = $('pf-history-tbody');
    if (trades.length === 0) {
      tbody.innerHTML = '<tr class="pf-empty-row"><td colspan="8">No trades yet</td></tr>';
      return;
    }
    tbody.innerHTML = trades.map(t => {
      const cls = t.pnl >= 0 ? 'pf-pnl-positive' : 'pf-pnl-negative';
      const dir = t.direction === 'LONG' ? 'pf-dir-long' : 'pf-dir-short';
      const tm = new Date(t.exitTime).toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
      return `<tr>
        <td>${tm}</td><td class="${dir}">${t.direction}</td>
        <td>$${BinanceAPI.formatPrice(t.entryPrice)}</td>
        <td>$${BinanceAPI.formatPrice(t.exitPrice)}</td>
        <td class="${cls}">${t.pnl >= 0 ? '+' : ''}$${t.pnl.toFixed(2)}</td>
        <td class="${cls}">${t.pnlPercent >= 0 ? '+' : ''}${t.pnlPercent.toFixed(2)}%</td>
        <td>${t.confirmCount}/4</td>
        <td>${t.exitReason}</td></tr>`;
    }).join('');
  }

  // ── Equity Chart ──
  function initEquityChart() {
    const ctx = $('equity-chart');
    if (!ctx) return;
    equityChart = new Chart(ctx, {
      type: 'line',
      data: {
        labels: [],
        datasets: [{
          label: 'Portfolio Equity', data: [],
          borderColor: '#00d4ff', backgroundColor: 'rgba(0, 212, 255, 0.08)',
          borderWidth: 2.5, fill: true, pointRadius: 0, tension: 0.3,
        }, {
          label: 'Initial ($10K)', data: [],
          borderColor: 'rgba(255,255,255,0.15)', borderWidth: 1, borderDash: [2, 4],
          fill: false, pointRadius: 0,
        }],
      },
      options: {
        responsive: true, maintainAspectRatio: false,
        interaction: { mode: 'index', intersect: false },
        plugins: {
          legend: { display: true, position: 'top', align: 'end',
            labels: { color: 'rgba(255,255,255,0.4)', font: { size: 10 }, boxWidth: 10, boxHeight: 2, padding: 12 } },
          tooltip: {
            backgroundColor: 'rgba(20,30,43,0.95)', borderColor: 'rgba(255,255,255,0.1)', borderWidth: 1,
            bodyFont: { family: "'JetBrains Mono', monospace", size: 11 },
            callbacks: { label: c => ` ${c.dataset.label}: $${c.parsed.y.toFixed(2)}` },
          },
        },
        scales: {
          x: { grid: { color: 'rgba(255,255,255,0.03)' }, ticks: { color: 'rgba(255,255,255,0.3)', font: { size: 9 }, maxTicksLimit: 8, maxRotation: 0 } },
          y: { position: 'right', grid: { color: 'rgba(255,255,255,0.03)' },
            ticks: { color: 'rgba(255,255,255,0.3)', font: { size: 10 }, callback: v => '$' + v.toLocaleString() },
            suggestedMin: 9000, suggestedMax: 11000 },
        },
        animation: { duration: 300 },
      },
    });
  }

  function updateEquityChart() {
    if (!equityChart) return;
    const curve = pf.equityCurve;
    equityChart.data.labels = curve.map(p => new Date(p.time).toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }));
    equityChart.data.datasets[0].data = curve.map(p => p.equity);
    equityChart.data.datasets[1].data = curve.map(() => 10000);
    equityChart.update('none');
  }

  // ── Helpers ──
  function addLog(type, msg) {
    const el = document.createElement('div');
    el.className = `pf-log-entry pf-log-${type}`;
    const t = new Date().toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
    el.textContent = `[${t}] ${msg}`;
    const c = $('pf-log-container');
    c.insertBefore(el, c.firstChild);
    while (c.children.length > 100) c.removeChild(c.lastChild);
  }

  function status(msg, err) {
    $('status-message').textContent = msg;
    $('status-message').style.color = err ? 'var(--color-bearish)' : '';
    $('status-time').textContent = new Date().toLocaleTimeString();
  }

  function fmtDur(ms) {
    const s = Math.floor(ms/1000), m = Math.floor(s/60), h = Math.floor(m/60);
    if (h > 0) return `${h}h ${m%60}m`;
    if (m > 0) return `${m}m ${s%60}s`;
    return `${s}s`;
  }

  function resetUI() {
    $('pf-equity').textContent = '$10,000.00';
    $('pf-total-return').textContent = '+0.00%';
    $('pf-total-return').className = 'pf-kpi-change positive';
    $('pf-realized-pnl').textContent = '$0.00'; $('pf-realized-pnl').style.color = '';
    $('pf-unrealized-pnl').textContent = 'Unrealized: $0.00';
    $('pf-win-rate').textContent = '—'; $('pf-trades-count').textContent = '0 trades';
    $('pf-profit-factor').textContent = '—'; $('pf-sharpe').textContent = 'Sharpe: —';
    $('pf-max-dd').textContent = '0.00%'; $('pf-dd-dollar').textContent = '$0.00';
    $('pf-active-pos').textContent = '0'; $('pf-run-time').textContent = 'Running: 0s';
    $('pf-balance-tag').textContent = 'Equity: $10,000';
    $('pf-pos-badge').textContent = '0 open'; $('pf-history-badge').textContent = '0 trades';
    $('pf-positions-tbody').innerHTML = '<tr class="pf-empty-row"><td colspan="8">No active positions</td></tr>';
    $('pf-history-tbody').innerHTML = '<tr class="pf-empty-row"><td colspan="8">No trades yet</td></tr>';
    $('pf-expectancy').textContent = '$0.00/trade'; $('pf-avg-win').textContent = '+$0.00';
    $('pf-avg-loss').textContent = '-$0.00'; $('pf-best-trade').textContent = '$0.00';
    $('pf-worst-trade').textContent = '$0.00'; $('pf-total-fees').textContent = '$0.00';
    if (equityChart) { equityChart.data.labels = []; equityChart.data.datasets.forEach(d => d.data = []); equityChart.update('none'); }
  }

  // Save state before the user leaves the page
  window.addEventListener('beforeunload', () => {
    if (trading) pf.saveState();
  });

  document.readyState === 'loading' ? document.addEventListener('DOMContentLoaded', init) : init();
})();
