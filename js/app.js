/**
 * Monte Carlo Forecast Engine — Main Application
 * Orchestrates Binance API, Monte Carlo simulation, and chart rendering.
 */

(function() {
  'use strict';

  // ============================================
  // State
  // ============================================
  const state = {
    symbol: 'BTCUSDT',
    interval: '1m',
    lookbackMinutes: 1440,
    forecastSteps: 60,
    numSimulations: 10000,
    historicalKlines: [],
    currentPrice: null,
    lastSimulationResult: null,
    isRunning: false,
    autoRunEnabled: true,
    autoRunTimer: null,
  };

  // ============================================
  // Instances
  // ============================================
  const binance = new BinanceAPI();
  const monteCarlo = new MonteCarloEngine();
  const chartManager = new ChartManager();

  // ============================================
  // DOM References
  // ============================================
  const DOM = {
    // Header
    tickerSymbol: document.getElementById('ticker-symbol'),
    tickerPrice: document.getElementById('ticker-price'),
    tickerChange: document.getElementById('ticker-change'),
    tickerVolume: document.getElementById('ticker-volume'),
    statusDot: document.getElementById('status-dot'),
    statusText: document.getElementById('status-text'),

    // Controls
    symbolSelect: document.getElementById('symbol-select'),
    lookbackSelect: document.getElementById('lookback-select'),
    intervalSelect: document.getElementById('interval-select'),
    forecastRange: document.getElementById('forecast-range'),
    forecastValue: document.getElementById('forecast-value'),
    simulationsRange: document.getElementById('simulations-range'),
    simulationsValue: document.getElementById('simulations-value'),
    runBtn: document.getElementById('run-btn'),
    autoRunBtn: document.getElementById('auto-run-btn'),
    exportBtn: document.getElementById('export-btn'),

    // Chart
    chartOverlayPrice: document.getElementById('chart-overlay-price'),
    chartLoading: document.getElementById('chart-loading'),
    loadingDetail: document.getElementById('loading-detail'),

    // Stats
    forecastPrice: document.getElementById('forecast-price'),
    forecastChange: document.getElementById('forecast-change'),
    forecastHorizonLabel: document.getElementById('forecast-horizon-label'),
    simBadge: document.getElementById('sim-badge'),
    probBarFill: document.getElementById('prob-bar-fill'),
    probDown: document.getElementById('prob-down'),
    probUp: document.getElementById('prob-up'),
    ci95: document.getElementById('ci-95'),
    ci75: document.getElementById('ci-75'),
    ci50: document.getElementById('ci-50'),
    expectedValue: document.getElementById('expected-value'),
    var95: document.getElementById('var-95'),
    cvar95: document.getElementById('cvar-95'),
    maxGain: document.getElementById('max-gain'),
    maxLoss: document.getElementById('max-loss'),
    annualVol: document.getElementById('annual-vol'),
    sharpeRatio: document.getElementById('sharpe-ratio'),
    modelDrift: document.getElementById('model-drift'),
    modelVol: document.getElementById('model-vol'),
    modelDatapoints: document.getElementById('model-datapoints'),
    modelUpdated: document.getElementById('model-updated'),

    // Status bar
    statusMessage: document.getElementById('status-message'),
    statusTime: document.getElementById('status-time'),
  };

  // Quick pair buttons
  const quickPairBtns = document.querySelectorAll('.quick-pair-btn');

  // ============================================
  // Initialization
  // ============================================
  function init() {
    chartManager.initMainChart('main-chart');
    chartManager.initDistributionChart('distribution-chart');

    bindEvents();
    setupBinanceListeners();

    // Start with initial load
    loadSymbol(state.symbol);

    // Enable auto-run by default
    state.autoRunEnabled = true;
    DOM.autoRunBtn.textContent = '🔄 Auto (On)';
    DOM.autoRunBtn.style.borderColor = 'var(--accent-cyan)';
    DOM.autoRunBtn.style.color = 'var(--accent-cyan)';
  }

  // ============================================
  // Event Bindings
  // ============================================
  function bindEvents() {
    // Symbol selection
    DOM.symbolSelect.addEventListener('change', (e) => {
      switchSymbol(e.target.value);
    });

    // Quick pair buttons
    quickPairBtns.forEach(btn => {
      btn.addEventListener('click', () => {
        const sym = btn.dataset.symbol;
        switchSymbol(sym);
        DOM.symbolSelect.value = sym;

        quickPairBtns.forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
      });
    });

    // Lookback
    DOM.lookbackSelect.addEventListener('change', (e) => {
      state.lookbackMinutes = parseInt(e.target.value);
    });

    // Interval
    DOM.intervalSelect.addEventListener('change', (e) => {
      state.interval = e.target.value;
    });

    // Forecast range slider
    DOM.forecastRange.addEventListener('input', (e) => {
      state.forecastSteps = parseInt(e.target.value);
      const hours = Math.floor(state.forecastSteps / 60);
      const mins = state.forecastSteps % 60;
      if (hours > 0 && mins > 0) {
        DOM.forecastValue.textContent = `${hours}h ${mins}m`;
      } else if (hours > 0) {
        DOM.forecastValue.textContent = `${hours} hour${hours > 1 ? 's' : ''}`;
      } else {
        DOM.forecastValue.textContent = `${mins} min`;
      }
    });

    // Simulations range slider
    DOM.simulationsRange.addEventListener('input', (e) => {
      state.numSimulations = parseInt(e.target.value);
      DOM.simulationsValue.textContent = state.numSimulations.toLocaleString();
    });

    // Run button
    DOM.runBtn.addEventListener('click', () => {
      runSimulation();
    });

    // Auto-run toggle
    DOM.autoRunBtn.addEventListener('click', () => {
      state.autoRunEnabled = !state.autoRunEnabled;
      DOM.autoRunBtn.textContent = state.autoRunEnabled ? '🔄 Auto (On)' : '🔄 Auto (Off)';
      DOM.autoRunBtn.style.borderColor = state.autoRunEnabled ? 'var(--accent-cyan)' : '';
      DOM.autoRunBtn.style.color = state.autoRunEnabled ? 'var(--accent-cyan)' : '';

      if (state.autoRunEnabled) {
        startAutoRun();
      } else {
        stopAutoRun();
      }
    });

    // Export button
    DOM.exportBtn.addEventListener('click', () => {
      exportResults();
    });
  }

  // ============================================
  // Binance Event Listeners
  // ============================================
  function setupBinanceListeners() {
    binance.on('status', ({ state: connState, message }) => {
      DOM.statusText.textContent = message;
      DOM.statusDot.className = 'status-dot';

      switch (connState) {
        case 'connected':
          DOM.statusDot.classList.add('connected');
          break;
        case 'connecting':
          DOM.statusDot.classList.add('connecting');
          break;
        case 'error':
        case 'disconnected':
          DOM.statusDot.classList.add('error');
          break;
      }
    });

    binance.on('kline', (kline) => {
      const prevPrice = state.currentPrice;
      state.currentPrice = kline.close;

      DOM.tickerPrice.textContent = '$' + BinanceAPI.formatPrice(kline.close);
      DOM.chartOverlayPrice.textContent = '$' + BinanceAPI.formatPrice(kline.close);

      if (prevPrice !== null) {
        const priceEl = DOM.tickerPrice;
        priceEl.classList.remove('price-flash-up', 'price-flash-down');
        void priceEl.offsetWidth;
        if (kline.close > prevPrice) {
          priceEl.classList.add('price-flash-up');
          priceEl.style.color = 'var(--color-bullish)';
        } else if (kline.close < prevPrice) {
          priceEl.classList.add('price-flash-down');
          priceEl.style.color = 'var(--color-bearish)';
        }
        setTimeout(() => { priceEl.style.color = ''; }, 600);
      }

      DOM.statusTime.textContent = new Date().toLocaleTimeString();
    });

    binance.on('klineClosed', (kline) => {
      if (state.historicalKlines.length > 0) {
        state.historicalKlines.push(kline);
        const maxKlines = Math.ceil(state.lookbackMinutes) + 100;
        if (state.historicalKlines.length > maxKlines) {
          state.historicalKlines = state.historicalKlines.slice(-maxKlines);
        }
      }
      updateStatus(`New candle closed: $${BinanceAPI.formatPrice(kline.close)}`);
    });
  }

  // ============================================
  // Symbol Switching
  // ============================================
  function switchSymbol(symbol) {
    if (symbol === state.symbol && state.historicalKlines.length > 0) return;
    state.symbol = symbol;
    DOM.tickerSymbol.textContent = symbol;

    quickPairBtns.forEach(btn => {
      btn.classList.toggle('active', btn.dataset.symbol === symbol);
    });

    loadSymbol(symbol);
  }

  // ============================================
  // Load Symbol Data
  // ============================================
  async function loadSymbol(symbol) {
    showLoading(true, 'Fetching historical data...');
    updateStatus(`Loading ${symbol} data from Binance...`);

    try {
      const intervalMinutes = getIntervalMinutes(state.interval);
      const limit = Math.min(Math.ceil(state.lookbackMinutes / intervalMinutes), 1000);

      DOM.loadingDetail.textContent = `Fetching ${limit} candles (${state.interval})`;

      const klines = await binance.fetchKlines(symbol, state.interval, limit);
      state.historicalKlines = klines;

      if (klines.length > 0) {
        state.currentPrice = klines[klines.length - 1].close;
        DOM.tickerPrice.textContent = '$' + BinanceAPI.formatPrice(state.currentPrice);
        DOM.chartOverlayPrice.textContent = '$' + BinanceAPI.formatPrice(state.currentPrice);
      }

      DOM.loadingDetail.textContent = 'Fetching 24h stats...';
      try {
        const ticker = await binance.fetch24hTicker(symbol);
        updateTickerDisplay(ticker);
      } catch (e) {
        console.warn('Could not fetch 24h ticker:', e);
      }

      binance.connectWebSocket(symbol, state.interval);

      DOM.loadingDetail.textContent = 'Running simulation...';
      await runSimulation();

      // Start auto-run after first load
      if (state.autoRunEnabled) startAutoRun();

      showLoading(false);
      updateStatus(`${symbol} loaded — ${klines.length} candles, simulation complete`);

    } catch (error) {
      showLoading(false);
      updateStatus(`Error: ${error.message}`, true);
      console.error('Failed to load symbol:', error);
      DOM.loadingDetail.textContent = `Error: ${error.message}. Check your internet connection.`;
    }
  }

  // ============================================
  // Run Monte Carlo Simulation
  // ============================================
  async function runSimulation() {
    if (state.isRunning) return;
    if (state.historicalKlines.length < 10) {
      updateStatus('Not enough data to run simulation', true);
      return;
    }

    state.isRunning = true;
    DOM.runBtn.classList.add('running');
    DOM.runBtn.disabled = true;
    DOM.runBtn.innerHTML = '<span>⏳</span> Simulating...';

    updateStatus(`Running ${state.numSimulations.toLocaleString()} simulations over ${state.forecastSteps} steps...`);

    await new Promise(resolve => requestAnimationFrame(resolve));
    await new Promise(resolve => setTimeout(resolve, 50));

    try {
      const prices = state.historicalKlines.map(k => k.close);

      const result = monteCarlo.simulate({
        prices,
        numSimulations: state.numSimulations,
        forecastSteps: state.forecastSteps,
        timeStep: 1,
        useAntitheticVariates: true,
      });

      state.lastSimulationResult = result;

      // Generate labels
      const historicalLabels = generateHistoricalLabels(state.historicalKlines);
      const forecastLabels = generateForecastLabels(state.forecastSteps, state.interval, state.historicalKlines);

      // Update main chart
      chartManager.updateMainChart({
        historicalPrices: prices,
        historicalLabels,
        simulationResult: result,
        forecastLabels,
      });

      // Update distribution chart
      const finalPrices = result.paths.map(p => p[result.params.forecastSteps]);
      const histogram = monteCarlo.buildHistogram(finalPrices, result.params.currentPrice, 25);
      chartManager.updateDistributionChart(histogram, result.params.currentPrice);

      // Update statistics panel
      updateStatsPanel(result);

      updateStatus(
        `Simulation complete: ${result.params.numSimulations.toLocaleString()} paths, ` +
        `${result.meta.duration.toFixed(0)}ms, ` +
        `P(up)=${(result.statistics.probUp * 100).toFixed(1)}%`
      );

    } catch (error) {
      console.error('Simulation error:', error);
      updateStatus(`Simulation error: ${error.message}`, true);
    } finally {
      state.isRunning = false;
      DOM.runBtn.classList.remove('running');
      DOM.runBtn.disabled = false;
      DOM.runBtn.innerHTML = '<span>▶</span> Run Simulation';
    }
  }

  // ============================================
  // Update Stats Panel
  // ============================================
  function updateStatsPanel(result) {
    const { statistics, riskMetrics, params } = result;
    const cp = statistics.currentPrice;
    const fp = BinanceAPI.formatPrice;

    DOM.forecastPrice.textContent = '$' + fp(statistics.median);
    const changePercent = ((statistics.median - cp) / cp * 100);
    const changeStr = (changePercent >= 0 ? '+' : '') + changePercent.toFixed(2) + '%';
    DOM.forecastChange.textContent = changeStr;
    DOM.forecastChange.className = 'forecast-change ' + (changePercent >= 0 ? 'positive' : 'negative');

    const hours = Math.floor(state.forecastSteps / 60);
    const mins = state.forecastSteps % 60;
    let horizonStr = '';
    if (hours > 0 && mins > 0) horizonStr = `${hours}h ${mins}m`;
    else if (hours > 0) horizonStr = `${hours}-hour`;
    else horizonStr = `${mins}-minute`;
    DOM.forecastHorizonLabel.textContent = `${horizonStr} forecast (median)`;

    DOM.simBadge.textContent = `${params.numSimulations.toLocaleString()} sims`;

    const probUp = (statistics.probUp * 100).toFixed(1);
    const probDown = (statistics.probDown * 100).toFixed(1);
    DOM.probBarFill.style.width = probUp + '%';

    if (statistics.probUp >= 0.5) {
      DOM.probBarFill.style.background = 'linear-gradient(90deg, var(--color-bullish), rgba(0, 230, 118, 0.6))';
    } else {
      DOM.probBarFill.style.background = 'linear-gradient(90deg, var(--color-bearish), rgba(255, 23, 68, 0.6))';
    }

    DOM.probUp.textContent = `↑ ${probUp}%`;
    DOM.probDown.textContent = `↓ ${probDown}%`;

    DOM.ci95.textContent = `$${fp(statistics.p5)} — $${fp(statistics.p95)}`;
    DOM.ci75.textContent = `$${fp(statistics.p25)} — $${fp(statistics.p75)}`;
    DOM.ci50.textContent = `$${fp(statistics.median)}`;
    DOM.expectedValue.textContent = `$${fp(statistics.mean)}`;

    DOM.var95.textContent = (riskMetrics.var95 * 100).toFixed(2) + '%';
    DOM.cvar95.textContent = (riskMetrics.cvar95 * 100).toFixed(2) + '%';
    DOM.maxGain.textContent = '+' + (riskMetrics.maxGain * 100).toFixed(2) + '%';
    DOM.maxLoss.textContent = (riskMetrics.maxLoss * 100).toFixed(2) + '%';
    DOM.annualVol.textContent = (riskMetrics.annualizedVol * 100).toFixed(1) + '%';
    DOM.sharpeRatio.textContent = riskMetrics.sharpeRatio.toFixed(3);

    DOM.modelDrift.textContent = (params.drift * 100).toFixed(6) + '%';
    DOM.modelVol.textContent = (params.volatility * 100).toFixed(4) + '%';
    DOM.modelDatapoints.textContent = params.historicalDataPoints.toLocaleString();
    DOM.modelUpdated.textContent = new Date().toLocaleTimeString();
  }

  // ============================================
  // Label Generators
  // ============================================
  function generateHistoricalLabels(klines) {
    return klines.map(k => {
      const d = new Date(k.openTime);
      return d.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: false });
    });
  }

  function generateForecastLabels(steps, interval, historicalKlines) {
    const intervalMs = getIntervalMinutes(interval) * 60 * 1000;
    const lastTime = historicalKlines[historicalKlines.length - 1].closeTime;
    const labels = [];
    for (let i = 1; i <= steps; i++) {
      const t = new Date(lastTime + i * intervalMs);
      labels.push(t.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: false }));
    }
    return labels;
  }

  // ============================================
  // Utilities
  // ============================================
  function getIntervalMinutes(interval) {
    const map = { '1m': 1, '3m': 3, '5m': 5, '15m': 15, '30m': 30, '1h': 60, '4h': 240, '1d': 1440 };
    return map[interval] || 1;
  }

  function showLoading(show, message) {
    DOM.chartLoading.style.display = show ? 'flex' : 'none';
    if (message) {
      DOM.chartLoading.querySelector('.loading-text').textContent = message;
    }
  }

  function updateStatus(message, isError = false) {
    DOM.statusMessage.textContent = message;
    DOM.statusMessage.style.color = isError ? 'var(--color-bearish)' : '';
    DOM.statusTime.textContent = new Date().toLocaleTimeString();
  }

  function updateTickerDisplay(ticker) {
    const changeStr = (ticker.priceChangePercent >= 0 ? '+' : '') + ticker.priceChangePercent.toFixed(2) + '%';
    DOM.tickerChange.textContent = changeStr;
    DOM.tickerChange.className = 'ticker-value ' + (ticker.priceChangePercent >= 0 ? 'positive' : 'negative');
    DOM.tickerVolume.textContent = '$' + BinanceAPI.formatVolume(ticker.quoteVolume);
  }

  // ============================================
  // Auto-Run
  // ============================================
  function startAutoRun() {
    stopAutoRun();
    state.autoRunTimer = setInterval(() => {
      if (!state.isRunning) {
        runSimulation();
      }
    }, 60000);
    updateStatus('Auto-run enabled (every 60s)');
  }

  function stopAutoRun() {
    if (state.autoRunTimer) {
      clearInterval(state.autoRunTimer);
      state.autoRunTimer = null;
    }
  }

  // ============================================
  // Export
  // ============================================
  function exportResults() {
    if (!state.lastSimulationResult) {
      updateStatus('No simulation results to export');
      return;
    }

    const result = state.lastSimulationResult;
    const stats = result.statistics;
    const risk = result.riskMetrics;
    const params = result.params;

    const report = [
      `Monte Carlo Simulation Report`,
      `${'='.repeat(50)}`,
      `Generated: ${new Date().toISOString()}`,
      `Symbol: ${state.symbol}`,
      ``,
      `Parameters:`,
      `  Historical Data Points: ${params.historicalDataPoints}`,
      `  Simulations: ${params.numSimulations.toLocaleString()}`,
      `  Forecast Steps: ${params.forecastSteps}`,
      `  Drift (μ): ${(params.drift * 100).toFixed(6)}%`,
      `  Volatility (σ): ${(params.volatility * 100).toFixed(4)}%`,
      ``,
      `Current Price: $${BinanceAPI.formatPrice(stats.currentPrice)}`,
      ``,
      `Forecast Statistics:`,
      `  Mean: $${BinanceAPI.formatPrice(stats.mean)}`,
      `  Median: $${BinanceAPI.formatPrice(stats.median)}`,
      `  Std Dev: $${BinanceAPI.formatPrice(stats.stdDev)}`,
      ``,
      `Confidence Intervals:`,
      `  95% CI: $${BinanceAPI.formatPrice(stats.p5)} — $${BinanceAPI.formatPrice(stats.p95)}`,
      `  75% CI: $${BinanceAPI.formatPrice(stats.p25)} — $${BinanceAPI.formatPrice(stats.p75)}`,
      ``,
      `Risk Metrics:`,
      `  VaR (95%): ${(risk.var95 * 100).toFixed(2)}%`,
      `  CVaR (95%): ${(risk.cvar95 * 100).toFixed(2)}%`,
      `  Annualized Volatility: ${(risk.annualizedVol * 100).toFixed(1)}%`,
      `  Sharpe Ratio: ${risk.sharpeRatio.toFixed(3)}`,
      ``,
      `Computation Time: ${result.meta.duration.toFixed(0)}ms`,
    ].join('\n');

    navigator.clipboard.writeText(report).then(() => {
      updateStatus('Report copied to clipboard!');
      DOM.exportBtn.textContent = '✅ Copied!';
      setTimeout(() => { DOM.exportBtn.textContent = '📋 Export'; }, 2000);
    }).catch(() => {
      const blob = new Blob([report], { type: 'text/plain' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `mc_${state.symbol}_${new Date().toISOString().slice(0, 10)}.txt`;
      a.click();
      URL.revokeObjectURL(url);
      updateStatus('Report downloaded!');
    });
  }

  // ============================================
  // Boot
  // ============================================
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }

})();
