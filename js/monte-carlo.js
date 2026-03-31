/**
 * Monte Carlo Simulation Engine
 * Uses Geometric Brownian Motion (GBM) to simulate future price paths
 * based on historical price data.
 */

class MonteCarloEngine {
  constructor() {
    this.lastResult = null;
  }

  /**
   * Calculate logarithmic returns from price series.
   * @param {number[]} prices - Array of close prices
   * @returns {number[]} Array of log returns
   */
  calculateLogReturns(prices) {
    const returns = [];
    for (let i = 1; i < prices.length; i++) {
      if (prices[i] > 0 && prices[i - 1] > 0) {
        returns.push(Math.log(prices[i] / prices[i - 1]));
      }
    }
    return returns;
  }

  /**
   * Estimate drift and volatility parameters from historical returns.
   * @param {number[]} returns - Array of log returns
   * @returns {{ drift: number, volatility: number, mean: number, variance: number }}
   */
  estimateParameters(returns) {
    const n = returns.length;
    if (n < 2) {
      return { drift: 0, volatility: 0.001, mean: 0, variance: 0 };
    }

    // Mean return
    const mean = returns.reduce((sum, r) => sum + r, 0) / n;

    // Variance (using Bessel's correction)
    const variance = returns.reduce((sum, r) => sum + (r - mean) ** 2, 0) / (n - 1);
    const volatility = Math.sqrt(variance);

    // Drift adjusted for GBM (risk-neutral would be r - 0.5*σ², but here we use historical drift)
    const drift = mean;

    return { drift, volatility, mean, variance };
  }

  /**
   * Generate a standard normal random number using Box-Muller transform.
   * @returns {number}
   */
  generateNormal() {
    let u1, u2;
    do {
      u1 = Math.random();
    } while (u1 === 0); // Avoid log(0)
    u2 = Math.random();
    return Math.sqrt(-2.0 * Math.log(u1)) * Math.cos(2.0 * Math.PI * u2);
  }

  /**
   * Generate correlated normal samples using antithetic variates for variance reduction.
   * @param {number} n - Number of pairs
   * @returns {number[]} Array of 2n normal samples
   */
  generateAntitheticNormals(n) {
    const normals = [];
    for (let i = 0; i < n; i++) {
      const z = this.generateNormal();
      normals.push(z, -z); // Antithetic pair
    }
    return normals;
  }

  /**
   * Run the Monte Carlo simulation.
   * @param {Object} params
   * @param {number[]} params.prices - Historical close prices
   * @param {number} params.numSimulations - Number of simulation paths
   * @param {number} params.forecastSteps - Number of steps to forecast
   * @param {number} params.timeStep - Time step in same units as data (1 = 1 candle interval)
   * @param {boolean} params.useAntitheticVariates - Use antithetic variates for variance reduction
   * @returns {Object} Simulation results
   */
  simulate({ prices, numSimulations = 500, forecastSteps = 60, timeStep = 1, useAntitheticVariates = true }) {
    const startTime = performance.now();

    // Calculate returns and parameters
    const logReturns = this.calculateLogReturns(prices);
    const params = this.estimateParameters(logReturns);
    const currentPrice = prices[prices.length - 1];

    if (!currentPrice || currentPrice <= 0) {
      throw new Error('Invalid current price');
    }

    const { drift, volatility } = params;

    // Pre-calculate constants
    const driftTerm = (drift - 0.5 * volatility * volatility) * timeStep;
    const volTerm = volatility * Math.sqrt(timeStep);

    // Generate all paths
    const paths = [];
    const numPairs = useAntitheticVariates ? Math.ceil(numSimulations / 2) : numSimulations;

    for (let i = 0; i < numPairs; i++) {
      // Generate path and (optionally) its antithetic path
      const pathCount = useAntitheticVariates ? 2 : 1;

      for (let p = 0; p < pathCount; p++) {
        if (paths.length >= numSimulations) break;

        const path = new Float64Array(forecastSteps + 1);
        path[0] = currentPrice;

        for (let t = 1; t <= forecastSteps; t++) {
          const z = this.generateNormal();
          const shock = p === 1 ? -z : z; // Antithetic
          path[t] = path[t - 1] * Math.exp(driftTerm + volTerm * shock);
        }

        paths.push(path);
      }
    }

    // Calculate statistics at each time step
    const percentiles = this.calculatePercentileTimeSeries(paths, forecastSteps);

    // Calculate final price statistics
    const finalPrices = paths.map(p => p[forecastSteps]);
    const statistics = this.calculateStatistics(finalPrices, currentPrice);

    // Calculate risk metrics
    const riskMetrics = this.calculateRiskMetrics(finalPrices, currentPrice, logReturns);

    const duration = performance.now() - startTime;

    this.lastResult = {
      paths,
      percentiles,
      statistics,
      riskMetrics,
      params: {
        drift,
        volatility,
        currentPrice,
        numSimulations: paths.length,
        forecastSteps,
        historicalDataPoints: prices.length,
        returnDataPoints: logReturns.length,
      },
      meta: {
        duration,
        timestamp: Date.now(),
      }
    };

    return this.lastResult;
  }

  /**
   * Calculate percentile bands across all time steps.
   * @param {Float64Array[]} paths
   * @param {number} steps
   * @returns {Object} Percentile time series
   */
  calculatePercentileTimeSeries(paths, steps) {
    const n = paths.length;
    const percentileKeys = [5, 10, 25, 50, 75, 90, 95];
    const result = {};

    percentileKeys.forEach(p => {
      result[`p${p}`] = new Float64Array(steps + 1);
    });
    result.mean = new Float64Array(steps + 1);

    // For each time step, sort prices and extract percentiles
    const temp = new Float64Array(n);

    for (let t = 0; t <= steps; t++) {
      // Collect prices at this time step
      for (let i = 0; i < n; i++) {
        temp[i] = paths[i][t];
      }

      // Sort
      temp.sort();

      // Extract percentiles
      percentileKeys.forEach(p => {
        const idx = Math.floor(n * p / 100);
        result[`p${p}`][t] = temp[Math.min(idx, n - 1)];
      });

      // Mean
      let sum = 0;
      for (let i = 0; i < n; i++) sum += temp[i];
      result.mean[t] = sum / n;
    }

    return result;
  }

  /**
   * Calculate comprehensive statistics for final prices.
   * @param {number[]} finalPrices
   * @param {number} currentPrice
   * @returns {Object}
   */
  calculateStatistics(finalPrices, currentPrice) {
    const sorted = [...finalPrices].sort((a, b) => a - b);
    const n = sorted.length;

    const sum = sorted.reduce((a, b) => a + b, 0);
    const mean = sum / n;
    const median = sorted[Math.floor(n / 2)];

    const variance = sorted.reduce((acc, val) => acc + (val - mean) ** 2, 0) / (n - 1);
    const stdDev = Math.sqrt(variance);

    const probUp = sorted.filter(p => p > currentPrice).length / n;

    return {
      mean,
      median,
      stdDev,
      min: sorted[0],
      max: sorted[n - 1],
      p5: sorted[Math.floor(n * 0.05)],
      p10: sorted[Math.floor(n * 0.10)],
      p25: sorted[Math.floor(n * 0.25)],
      p75: sorted[Math.floor(n * 0.75)],
      p90: sorted[Math.floor(n * 0.90)],
      p95: sorted[Math.floor(n * 0.95)],
      probUp,
      probDown: 1 - probUp,
      expectedReturn: (mean - currentPrice) / currentPrice,
      currentPrice,
    };
  }

  /**
   * Calculate risk metrics.
   * @param {number[]} finalPrices
   * @param {number} currentPrice
   * @param {number[]} historicalReturns
   * @returns {Object}
   */
  calculateRiskMetrics(finalPrices, currentPrice, historicalReturns) {
    const returns = finalPrices.map(p => (p - currentPrice) / currentPrice);
    const sorted = [...returns].sort((a, b) => a - b);
    const n = sorted.length;

    // Value at Risk (95% confidence - worst 5% of outcomes)
    const var95Idx = Math.floor(n * 0.05);
    const var95 = sorted[var95Idx];

    // Conditional VaR (Expected Shortfall) - average of worst 5%
    let cvarSum = 0;
    for (let i = 0; i <= var95Idx; i++) {
      cvarSum += sorted[i];
    }
    const cvar95 = cvarSum / (var95Idx + 1);

    const maxGain = sorted[n - 1];
    const maxLoss = sorted[0];

    // Annualized volatility from historical returns
    // Assuming returns are per-minute candles, ~525600 minutes/year
    const historicalVol = this.estimateParameters(historicalReturns).volatility;
    const annualizedVol = historicalVol * Math.sqrt(525600);

    // Sharpe ratio (annualized, assuming 0% risk-free rate for crypto)
    const meanReturn = historicalReturns.reduce((a, b) => a + b, 0) / historicalReturns.length;
    const annualizedReturn = meanReturn * 525600;
    const sharpeRatio = annualizedVol > 0 ? annualizedReturn / annualizedVol : 0;

    return {
      var95,
      cvar95,
      maxGain,
      maxLoss,
      annualizedVol,
      sharpeRatio,
    };
  }

  /**
   * Get a subset of paths for chart rendering (to avoid rendering all 1000+ paths).
   * @param {Float64Array[]} paths
   * @param {number} maxPaths - Maximum number of paths to return
   * @returns {Float64Array[]}
   */
  getDisplayPaths(paths, maxPaths = 50) {
    if (paths.length <= maxPaths) return paths;

    const step = Math.floor(paths.length / maxPaths);
    const selected = [];
    for (let i = 0; i < paths.length && selected.length < maxPaths; i += step) {
      selected.push(paths[i]);
    }
    return selected;
  }

  /**
   * Build histogram data for the distribution chart.
   * @param {number[]} finalPrices
   * @param {number} bins - Number of bins
   * @returns {{ labels: string[], data: number[], colors: string[] }}
   */
  buildHistogram(finalPrices, currentPrice, bins = 40) {
    const min = Math.min(...finalPrices);
    const max = Math.max(...finalPrices);
    const range = max - min;
    const binWidth = range / bins;

    const histogram = new Array(bins).fill(0);
    const labels = [];
    const colors = [];

    for (let i = 0; i < bins; i++) {
      const binStart = min + i * binWidth;
      const binEnd = binStart + binWidth;
      const binMid = (binStart + binEnd) / 2;
      labels.push(BinanceAPI.formatPrice(binMid));

      // Color based on whether above or below current price
      if (binMid >= currentPrice) {
        colors.push('rgba(0, 230, 118, 0.6)');
      } else {
        colors.push('rgba(255, 23, 68, 0.6)');
      }
    }

    finalPrices.forEach(price => {
      let binIdx = Math.floor((price - min) / binWidth);
      if (binIdx >= bins) binIdx = bins - 1;
      if (binIdx < 0) binIdx = 0;
      histogram[binIdx]++;
    });

    return { labels, data: histogram, colors };
  }
}

window.MonteCarloEngine = MonteCarloEngine;
