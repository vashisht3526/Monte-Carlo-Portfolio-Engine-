/**
 * Portfolio Simulator — MC Signal-Based Trading
 * Trades are driven ONLY by Monte Carlo simulation signals.
 * Strategies serve as confirmations, not signal generators.
 */

class PortfolioSimulator {
  constructor(config = {}) {
    this.initialCapital = config.initialCapital || 10000;
    this.balance = this.initialCapital;
    this.positions = [];
    this.closedTrades = [];
    this.equityCurve = [{ time: Date.now(), equity: this.initialCapital, balance: this.initialCapital }];

    this.risk = {
      maxPositionPct: 0.15,
      maxExposurePct: 0.50,
      maxConcurrentPositions: 3,
      stopLossPct: 0.015,
      takeProfitPct: 0.025,
      trailingStopPct: 0.01,
      maxDrawdownPct: 0.20,
      tradingFeePct: 0.001,
      slippageBps: 5,
      maxHoldTimeMs: 2 * 3600e3,
      signalCooldownMs: 30e3,
      minConfirmations: 2,
    };

    this.signalThresholds = {
      minProbability: 0.55,
      strongProbability: 0.62,
    };

    this.strategies = {
      mcTrend:       { enabled: true, name: 'MC Trend',       confirms: 0, checks: 0 },
      probEdge:      { enabled: true, name: 'Prob Edge',      confirms: 0, checks: 0 },
      volBreakout:   { enabled: true, name: 'Vol Breakout',   confirms: 0, checks: 0 },
      meanReversion: { enabled: true, name: 'Mean Reversion', confirms: 0, checks: 0 },
    };

    this.peakEquity = this.initialCapital;
    this.maxDrawdown = 0;
    this.maxDrawdownPct = 0;
    this.totalFees = 0;
    this.grossProfit = 0;
    this.grossLoss = 0;
    this.winCount = 0;
    this.lossCount = 0;
    this.totalTrades = 0;
    this.startTime = Date.now();

    this.lastSignal = null;
    this.lastTradeTime = 0;
    this.signalHistory = [];

    this._listeners = {};
    this.isPaused = false;
    this.isHalted = false;
  }

  on(event, fn) { (this._listeners[event] = this._listeners[event] || []).push(fn); }
  emit(event, data) { (this._listeners[event] || []).forEach(fn => fn(data)); }

  // ───────────────────────────────────────
  // PRIMARY: Generate MC Signal from simulation
  // ───────────────────────────────────────
  generateMCSignal(simResult, currentPrice) {
    const { statistics: s, riskMetrics: r } = simResult;
    const medianRet = (s.median - currentPrice) / currentPrice;
    let direction = 'NEUTRAL', confidence = 0, riskReward = 0;

    if (s.probUp > this.signalThresholds.minProbability && s.median > currentPrice) {
      direction = 'LONG';
      confidence = s.probUp;
      riskReward = Math.abs(r.var95) > 0 ? Math.abs(medianRet) / Math.abs(r.var95) : 0;
    } else if (s.probDown > this.signalThresholds.minProbability && s.median < currentPrice) {
      direction = 'SHORT';
      confidence = s.probDown;
      riskReward = Math.abs(r.maxGain) > 0 ? Math.abs(medianRet) / Math.abs(r.maxGain) : 0;
    }

    return {
      direction, confidence, riskReward, medianReturn: medianRet,
      probUp: s.probUp, probDown: s.probDown,
      median: s.median, mean: s.mean, p5: s.p5, p95: s.p95,
      volatility: r.annualizedVol, var95: r.var95,
      timestamp: Date.now(),
    };
  }

  // ───────────────────────────────────────
  // CONFIRMATIONS ONLY (not signal generators)
  // ───────────────────────────────────────
  getConfirmations(mcSignal, simResult, currentPrice) {
    const s = simResult.statistics;
    const results = {};
    let confirmed = 0, total = 0;

    if (this.strategies.mcTrend.enabled) {
      total++;
      const ok = (mcSignal.direction === 'LONG' && s.median > currentPrice) ||
                 (mcSignal.direction === 'SHORT' && s.median < currentPrice);
      results.mcTrend = ok;
      if (ok) { confirmed++; this.strategies.mcTrend.confirms++; }
      this.strategies.mcTrend.checks++;
    }

    if (this.strategies.probEdge.enabled) {
      total++;
      const ok = mcSignal.confidence >= this.signalThresholds.strongProbability;
      results.probEdge = ok;
      if (ok) { confirmed++; this.strategies.probEdge.confirms++; }
      this.strategies.probEdge.checks++;
    }

    if (this.strategies.volBreakout.enabled) {
      total++;
      const ok = mcSignal.volatility > 0.40 && Math.abs(mcSignal.medianReturn) > 0.001;
      results.volBreakout = ok;
      if (ok) { confirmed++; this.strategies.volBreakout.confirms++; }
      this.strategies.volBreakout.checks++;
    }

    if (this.strategies.meanReversion.enabled) {
      total++;
      let ok = false;
      if (mcSignal.direction === 'LONG') ok = currentPrice <= s.median;
      else if (mcSignal.direction === 'SHORT') ok = currentPrice >= s.median;
      results.meanReversion = ok;
      if (ok) { confirmed++; this.strategies.meanReversion.confirms++; }
      this.strategies.meanReversion.checks++;
    }

    return { results, confirmed, total };
  }

  // ───────────────────────────────────────
  // PROCESS: MC Simulation → Signal → Confirm → Trade
  // ───────────────────────────────────────
  processSignal(simResult, currentPrice, symbol) {
    if (this.isPaused || this.isHalted) return null;
    if (Date.now() - this.lastTradeTime < this.risk.signalCooldownMs) return null;

    const mcSignal = this.generateMCSignal(simResult, currentPrice);
    this.lastSignal = mcSignal;
    this.signalHistory.push(mcSignal);
    if (this.signalHistory.length > 200) this.signalHistory.shift();

    if (mcSignal.direction === 'NEUTRAL') {
      this.emit('log', { type: 'info', message: `MC Signal: NEUTRAL — P(↑)${(mcSignal.probUp*100).toFixed(1)}% P(↓)${(mcSignal.probDown*100).toFixed(1)}%` });
      return null;
    }

    const { results, confirmed, total } = this.getConfirmations(mcSignal, simResult, currentPrice);
    const confStr = Object.entries(results).map(([k,v]) => `${v?'✓':'✗'}`).join('');

    if (confirmed < this.risk.minConfirmations) {
      this.emit('log', { type: 'info', message: `MC ${mcSignal.direction} (${(mcSignal.confidence*100).toFixed(1)}%) — ${confirmed}/${total} confirms [${confStr}] — need ${this.risk.minConfirmations}` });
      return null;
    }

    if (this.positions.length >= this.risk.maxConcurrentPositions) {
      this.emit('log', { type: 'warning', message: `MC ${mcSignal.direction} — max positions (${this.positions.length})` });
      return null;
    }

    if (this.positions.find(p => p.direction === mcSignal.direction)) {
      return null;
    }

    const equity = this.getEquity(currentPrice);
    const dd = (this.peakEquity - equity) / this.peakEquity;
    if (dd >= this.risk.maxDrawdownPct) {
      this.isHalted = true;
      this.emit('alert', { message: `HALTED — drawdown ${(dd*100).toFixed(2)}%` });
      return null;
    }

    const currentExposure = this.positions.reduce((s, p) => s + p.notional, 0);
    const maxNew = Math.min(equity * this.risk.maxPositionPct, equity * this.risk.maxExposurePct - currentExposure);
    if (maxNew < 10) return null;

    const slip = currentPrice * (this.risk.slippageBps / 10000);
    const entry = mcSignal.direction === 'LONG' ? currentPrice + slip : currentPrice - slip;
    const fee = maxNew * this.risk.tradingFeePct;
    this.totalFees += fee;
    this.balance -= (maxNew + fee);

    const sl = mcSignal.direction === 'LONG' ? entry * (1 - this.risk.stopLossPct) : entry * (1 + this.risk.stopLossPct);
    const tp = mcSignal.direction === 'LONG' ? entry * (1 + this.risk.takeProfitPct) : entry * (1 - this.risk.takeProfitPct);

    const pos = {
      id: `P${Date.now()}`, symbol, direction: mcSignal.direction,
      entryPrice: entry, currentPrice: entry, stopLoss: sl, takeProfit: tp,
      trailingStop: null, trailingHighLow: entry,
      notional: maxNew, quantity: maxNew / entry,
      entryTime: Date.now(), unrealizedPnL: -fee,
      mcSignal: { ...mcSignal }, confirmations: { ...results }, confirmCount: confirmed,
    };

    this.positions.push(pos);
    this.lastTradeTime = Date.now();
    this.emit('tradeOpened', pos);
    this.emit('log', { type: 'trade', message: `OPENED ${mcSignal.direction} $${maxNew.toFixed(0)} @ $${entry.toFixed(2)} — SL: $${sl.toFixed(2)} TP: $${tp.toFixed(2)} — ${confirmed}/${total} confirmed [${confStr}]` });
    this.recordEquity(currentPrice);
    return pos;
  }

  // ───────────────────────────────────────
  // POSITION MANAGEMENT
  // ───────────────────────────────────────
  updatePositions(currentPrice, symbol) {
    const toClose = [];
    const now = Date.now();

    this.positions.forEach(pos => {
      if (pos.symbol !== symbol) return;
      pos.currentPrice = currentPrice;
      pos.unrealizedPnL = pos.direction === 'LONG'
        ? (currentPrice - pos.entryPrice) * pos.quantity
        : (pos.entryPrice - currentPrice) * pos.quantity;

      if (pos.unrealizedPnL > 0) {
        if (pos.direction === 'LONG' && currentPrice > pos.trailingHighLow) {
          pos.trailingHighLow = currentPrice;
          pos.trailingStop = currentPrice * (1 - this.risk.trailingStopPct);
        } else if (pos.direction === 'SHORT' && currentPrice < pos.trailingHighLow) {
          pos.trailingHighLow = currentPrice;
          pos.trailingStop = currentPrice * (1 + this.risk.trailingStopPct);
        }
      }

      let reason = null;
      if (pos.direction === 'LONG' && currentPrice <= pos.stopLoss) reason = 'Stop Loss';
      if (pos.direction === 'SHORT' && currentPrice >= pos.stopLoss) reason = 'Stop Loss';
      if (pos.direction === 'LONG' && currentPrice >= pos.takeProfit) reason = 'Take Profit';
      if (pos.direction === 'SHORT' && currentPrice <= pos.takeProfit) reason = 'Take Profit';
      if (pos.trailingStop) {
        if (pos.direction === 'LONG' && currentPrice <= pos.trailingStop) reason = 'Trailing Stop';
        if (pos.direction === 'SHORT' && currentPrice >= pos.trailingStop) reason = 'Trailing Stop';
      }
      if (now - pos.entryTime > this.risk.maxHoldTimeMs) reason = 'Time Limit';
      if (reason) toClose.push({ pos, reason, price: currentPrice });
    });

    toClose.forEach(({ pos, reason, price }) => this.closePosition(pos, price, reason));
    this.recordEquity(currentPrice);
  }

  closePosition(pos, exitPrice, reason) {
    const slip = exitPrice * (this.risk.slippageBps / 10000);
    const actual = pos.direction === 'LONG' ? exitPrice - slip : exitPrice + slip;
    const pnl = pos.direction === 'LONG'
      ? (actual - pos.entryPrice) * pos.quantity
      : (pos.entryPrice - actual) * pos.quantity;
    const exitFee = pos.notional * this.risk.tradingFeePct;
    const net = pnl - exitFee;
    this.totalFees += exitFee;
    this.balance += pos.notional + net;
    this.totalTrades++;
    if (net >= 0) { this.winCount++; this.grossProfit += net; }
    else { this.lossCount++; this.grossLoss += Math.abs(net); }

    const trade = {
      id: pos.id, symbol: pos.symbol, direction: pos.direction,
      entryPrice: pos.entryPrice, exitPrice: actual,
      notional: pos.notional, pnl: net,
      pnlPercent: (net / pos.notional) * 100,
      entryTime: pos.entryTime, exitTime: Date.now(),
      exitReason: reason, mcSignal: pos.mcSignal,
      confirmations: pos.confirmations, confirmCount: pos.confirmCount,
    };
    this.closedTrades.push(trade);
    this.positions = this.positions.filter(p => p.id !== pos.id);

    const t = net >= 0 ? 'profit' : 'loss';
    this.emit('tradeClosed', trade);
    this.emit('log', { type: t, message: `CLOSED ${pos.direction} @ $${actual.toFixed(2)} — ${reason} — P&L: ${net >= 0 ? '+' : ''}$${net.toFixed(2)} (${trade.pnlPercent >= 0 ? '+' : ''}${trade.pnlPercent.toFixed(2)}%)` });
  }

  closeAllPositions(price) {
    [...this.positions].forEach(p => this.closePosition(p, price, 'Manual Close'));
  }

  getEquity(price) {
    const posVal = this.positions.reduce((s, p) => {
      const pnl = p.direction === 'LONG'
        ? (price - p.entryPrice) * p.quantity
        : (p.entryPrice - price) * p.quantity;
      return s + p.notional + pnl;
    }, 0);
    return this.balance + posVal;
  }

  recordEquity(price) {
    const eq = this.getEquity(price);
    if (eq > this.peakEquity) this.peakEquity = eq;
    const dd = this.peakEquity - eq;
    const ddPct = dd / this.peakEquity;
    if (dd > this.maxDrawdown) this.maxDrawdown = dd;
    if (ddPct > this.maxDrawdownPct) this.maxDrawdownPct = ddPct;
    this.equityCurve.push({ time: Date.now(), equity: eq, balance: this.balance });
    if (this.equityCurve.length > 1000) this.equityCurve.shift();
  }

  getSnapshot(price) {
    const eq = price ? this.getEquity(price) : (this.equityCurve.length > 0 ? this.equityCurve[this.equityCurve.length-1].equity : this.initialCapital);
    const unPnL = this.positions.reduce((s, p) => s + (p.unrealizedPnL || 0), 0);
    const realPnL = this.grossProfit - this.grossLoss;
    const wr = this.totalTrades > 0 ? this.winCount / this.totalTrades : 0;
    const pf = this.grossLoss > 0 ? this.grossProfit / this.grossLoss : (this.grossProfit > 0 ? Infinity : 0);
    const exp = this.totalTrades > 0 ? realPnL / this.totalTrades : 0;
    const avgW = this.winCount > 0 ? this.grossProfit / this.winCount : 0;
    const avgL = this.lossCount > 0 ? this.grossLoss / this.lossCount : 0;

    let sharpe = 0;
    if (this.closedTrades.length > 1) {
      const rets = this.closedTrades.map(t => t.pnlPercent / 100);
      const mu = rets.reduce((a,b) => a+b, 0) / rets.length;
      const std = Math.sqrt(rets.reduce((a,r) => a + (r-mu)**2, 0) / rets.length);
      sharpe = std > 0 ? (mu / std) * Math.sqrt(252) : 0;
    }

    const rt = Date.now() - this.startTime;
    const rm = Math.floor(rt/60000); const rs = Math.floor((rt%60000)/1000);

    return {
      equity: eq, balance: this.balance,
      totalReturn: (eq - this.initialCapital) / this.initialCapital,
      realizedPnL: realPnL, unrealizedPnL: unPnL,
      totalTrades: this.totalTrades, winCount: this.winCount, lossCount: this.lossCount,
      winRate: wr, profitFactor: pf, expectancy: exp,
      avgWin: avgW, avgLoss: avgL, sharpeRatio: sharpe,
      maxDrawdown: this.maxDrawdown, maxDrawdownPercent: this.maxDrawdownPct,
      totalFees: this.totalFees,
      activePositions: this.positions.length, positions: this.positions,
      lastSignal: this.lastSignal, strategies: this.strategies,
      bestTrade: this.closedTrades.length > 0 ? Math.max(...this.closedTrades.map(t=>t.pnl)) : 0,
      worstTrade: this.closedTrades.length > 0 ? Math.min(...this.closedTrades.map(t=>t.pnl)) : 0,
      runTime: rm > 0 ? `${rm}m ${rs}s` : `${rs}s`,
    };
  }

  getRecentTrades(n = 50) { return this.closedTrades.slice(-n).reverse(); }
  toggleStrategy(k) { if (this.strategies[k]) this.strategies[k].enabled = !this.strategies[k].enabled; }

  // ───────────────────────────────────────
  // STATE PERSISTENCE (localStorage)
  // ───────────────────────────────────────
  saveState() {
    try {
      const data = {
        balance: this.balance,
        positions: this.positions,
        closedTrades: this.closedTrades,
        equityCurve: this.equityCurve.slice(-500), // keep last 500 points
        peakEquity: this.peakEquity,
        maxDrawdown: this.maxDrawdown,
        maxDrawdownPct: this.maxDrawdownPct,
        totalFees: this.totalFees,
        grossProfit: this.grossProfit,
        grossLoss: this.grossLoss,
        winCount: this.winCount,
        lossCount: this.lossCount,
        totalTrades: this.totalTrades,
        startTime: this.startTime,
        lastSignal: this.lastSignal,
        lastTradeTime: this.lastTradeTime,
        signalHistory: this.signalHistory.slice(-50),
        strategies: this.strategies,
        isPaused: this.isPaused,
        isHalted: this.isHalted,
        trading: this._tradingActive || false,
        savedAt: Date.now(),
      };
      localStorage.setItem('mc_portfolio_state', JSON.stringify(data));
    } catch (e) {
      console.warn('Failed to save portfolio state:', e);
    }
  }

  loadState() {
    try {
      const raw = localStorage.getItem('mc_portfolio_state');
      if (!raw) return false;

      const d = JSON.parse(raw);
      // Don't restore state older than 24 hours
      if (Date.now() - d.savedAt > 24 * 3600e3) {
        localStorage.removeItem('mc_portfolio_state');
        return false;
      }

      this.balance = d.balance;
      this.positions = d.positions || [];
      this.closedTrades = d.closedTrades || [];
      this.equityCurve = d.equityCurve || [{ time: Date.now(), equity: this.initialCapital, balance: this.initialCapital }];
      this.peakEquity = d.peakEquity || this.initialCapital;
      this.maxDrawdown = d.maxDrawdown || 0;
      this.maxDrawdownPct = d.maxDrawdownPct || 0;
      this.totalFees = d.totalFees || 0;
      this.grossProfit = d.grossProfit || 0;
      this.grossLoss = d.grossLoss || 0;
      this.winCount = d.winCount || 0;
      this.lossCount = d.lossCount || 0;
      this.totalTrades = d.totalTrades || 0;
      this.startTime = d.startTime || Date.now();
      this.lastSignal = d.lastSignal || null;
      this.lastTradeTime = d.lastTradeTime || 0;
      this.signalHistory = d.signalHistory || [];
      this.isPaused = d.isPaused || false;
      this.isHalted = d.isHalted || false;
      this._tradingActive = d.trading || false;

      if (d.strategies) {
        Object.keys(d.strategies).forEach(k => {
          if (this.strategies[k]) {
            this.strategies[k].confirms = d.strategies[k].confirms || 0;
            this.strategies[k].checks = d.strategies[k].checks || 0;
            this.strategies[k].enabled = d.strategies[k].enabled !== false;
          }
        });
      }

      return true;
    } catch (e) {
      console.warn('Failed to load portfolio state:', e);
      return false;
    }
  }

  reset() {
    this.balance = this.initialCapital;
    this.positions = []; this.closedTrades = [];
    this.equityCurve = [{ time: Date.now(), equity: this.initialCapital, balance: this.initialCapital }];
    this.peakEquity = this.initialCapital;
    this.maxDrawdown = 0; this.maxDrawdownPct = 0;
    this.totalFees = 0; this.grossProfit = 0; this.grossLoss = 0;
    this.winCount = 0; this.lossCount = 0; this.totalTrades = 0;
    this.startTime = Date.now();
    this.lastSignal = null; this.lastTradeTime = 0; this.signalHistory = [];
    this.isPaused = false; this.isHalted = false;
    this._tradingActive = false;
    Object.values(this.strategies).forEach(s => { s.confirms = 0; s.checks = 0; });
    localStorage.removeItem('mc_portfolio_state');
    this.emit('reset');
  }
}

window.PortfolioSimulator = PortfolioSimulator;
