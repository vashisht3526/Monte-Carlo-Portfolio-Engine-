/**
 * Chart Manager
 * Handles creation and updating of Chart.js charts for the dashboard.
 */

class ChartManager {
  constructor() {
    this.mainChart = null;
    this.distributionChart = null;
    this.chartColors = {
      historical: '#ffab00',
      historicalFill: 'rgba(255, 171, 0, 0.05)',
      median: '#00d4ff',
      mean: '#7c3aed',
      band95: 'rgba(0, 212, 255, 0.04)',
      band75: 'rgba(0, 212, 255, 0.08)',
      band50: 'rgba(0, 212, 255, 0.14)',
      pathStroke: 'rgba(0, 212, 255, 0.06)',
      currentPriceLine: 'rgba(255, 255, 255, 0.3)',
      gridColor: 'rgba(255, 255, 255, 0.04)',
      textColor: 'rgba(255, 255, 255, 0.5)',
    };
  }

  /**
   * Initialize the main price + forecast chart.
   * @param {string} canvasId
   */
  initMainChart(canvasId) {
    const ctx = document.getElementById(canvasId);
    if (!ctx) return;

    // Destroy existing chart
    if (this.mainChart) {
      this.mainChart.destroy();
    }

    this.mainChart = new Chart(ctx, {
      type: 'line',
      data: {
        labels: [],
        datasets: [],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        interaction: {
          mode: 'index',
          intersect: false,
        },
        plugins: {
          legend: {
            display: true,
            position: 'top',
            align: 'end',
            labels: {
              color: this.chartColors.textColor,
              font: { family: "'Inter', sans-serif", size: 11 },
              boxWidth: 12,
              boxHeight: 2,
              padding: 16,
              usePointStyle: false,
              filter: (item) => {
                // Only show important legend items
                return !item.text.startsWith('Path') && !item.text.startsWith('Band');
              }
            },
          },
          tooltip: {
            enabled: true,
            backgroundColor: 'rgba(20, 30, 43, 0.95)',
            titleColor: 'rgba(255, 255, 255, 0.7)',
            bodyColor: 'rgba(255, 255, 255, 0.9)',
            borderColor: 'rgba(255, 255, 255, 0.1)',
            borderWidth: 1,
            cornerRadius: 8,
            padding: 12,
            titleFont: { family: "'Inter', sans-serif", size: 11 },
            bodyFont: { family: "'JetBrains Mono', monospace", size: 12 },
            displayColors: true,
            filter: (tooltipItem) => {
              // Don't show tooltips for individual paths or bands
              const label = tooltipItem.dataset.label || '';
              return !label.startsWith('Path') && !label.startsWith('Band');
            },
            callbacks: {
              label: (ctx) => {
                const val = ctx.parsed.y;
                if (val !== null && val !== undefined) {
                  return ` ${ctx.dataset.label}: $${BinanceAPI.formatPrice(val)}`;
                }
                return '';
              }
            }
          },
          annotation: {
            annotations: {}
          }
        },
        scales: {
          x: {
            display: true,
            grid: {
              color: this.chartColors.gridColor,
              drawBorder: false,
            },
            ticks: {
              color: this.chartColors.textColor,
              font: { family: "'JetBrains Mono', monospace", size: 10 },
              maxTicksLimit: 12,
              maxRotation: 0,
            },
          },
          y: {
            display: true,
            position: 'right',
            grid: {
              color: this.chartColors.gridColor,
              drawBorder: false,
            },
            ticks: {
              color: this.chartColors.textColor,
              font: { family: "'JetBrains Mono', monospace", size: 10 },
              callback: (val) => '$' + BinanceAPI.formatPrice(val),
            },
          },
        },
        elements: {
          point: { radius: 0, hoverRadius: 0 },
          line: { tension: 0.1 },
        },
        animation: {
          duration: 600,
          easing: 'easeOutQuart',
        },
      },
    });
  }

  /**
   * Update the main chart with historical and simulation data.
   * @param {Object} params
   */
  updateMainChart({ historicalPrices, historicalLabels, simulationResult, forecastLabels }) {
    if (!this.mainChart) return;

    const datasets = [];
    const allLabels = [...historicalLabels, ...forecastLabels];

    // === HISTORICAL PRICE LINE ===
    const historicalData = historicalPrices.map((p, i) => ({ x: i, y: p }));
    // Pad with nulls for forecast period
    const historicalPadded = [...historicalPrices, ...new Array(forecastLabels.length).fill(null)];

    datasets.push({
      label: 'Historical Price',
      data: historicalPadded,
      borderColor: this.chartColors.historical,
      backgroundColor: this.chartColors.historicalFill,
      borderWidth: 2,
      fill: true,
      pointRadius: 0,
      pointHoverRadius: 3,
      order: 2,
    });

    if (simulationResult) {
      const { percentiles, paths, params } = simulationResult;
      const forecastLen = params.forecastSteps + 1;
      const histLen = historicalPrices.length;

      // Helper: create forecast array with historical nulls prepended
      const makeForecastData = (arr) => {
        const data = new Array(histLen - 1).fill(null);
        data.push(historicalPrices[histLen - 1]); // Connect to last historical point
        for (let i = 1; i < forecastLen; i++) {
          data.push(arr[i]);
        }
        return data;
      };

      // === CONFIDENCE BANDS ===

      // 95% band (p5 to p95)
      datasets.push({
        label: 'Band 95% Upper',
        data: makeForecastData(percentiles.p95),
        borderColor: 'transparent',
        backgroundColor: 'transparent',
        fill: false,
        pointRadius: 0,
        order: 8,
      });

      datasets.push({
        label: 'Band 95% Lower',
        data: makeForecastData(percentiles.p5),
        borderColor: 'transparent',
        backgroundColor: this.chartColors.band95,
        fill: '-1', // Fill between this and previous
        pointRadius: 0,
        order: 8,
      });

      // 75% band (p25 to p75)
      datasets.push({
        label: 'Band 75% Upper',
        data: makeForecastData(percentiles.p75),
        borderColor: 'transparent',
        backgroundColor: 'transparent',
        fill: false,
        pointRadius: 0,
        order: 7,
      });

      datasets.push({
        label: 'Band 75% Lower',
        data: makeForecastData(percentiles.p25),
        borderColor: 'transparent',
        backgroundColor: this.chartColors.band75,
        fill: '-1',
        pointRadius: 0,
        order: 7,
      });

      // 50% band (p25 to p75 - tighter)
      // Actually let's use a tighter band around median
      datasets.push({
        label: 'Band IQR Upper',
        data: makeForecastData(percentiles.p75),
        borderColor: 'transparent',
        backgroundColor: 'transparent',
        fill: false,
        pointRadius: 0,
        order: 6,
        hidden: true,
      });

      // === SAMPLE PATHS ===
      const engine = new MonteCarloEngine();
      const displayPaths = engine.getDisplayPaths(paths, 40);

      displayPaths.forEach((path, idx) => {
        datasets.push({
          label: `Path ${idx}`,
          data: makeForecastData(path),
          borderColor: this.chartColors.pathStroke,
          borderWidth: 0.8,
          fill: false,
          pointRadius: 0,
          order: 9,
        });
      });

      // === PERCENTILE LINES ===
      datasets.push({
        label: 'Median Forecast',
        data: makeForecastData(percentiles.p50),
        borderColor: this.chartColors.median,
        borderWidth: 2.5,
        borderDash: [],
        fill: false,
        pointRadius: 0,
        pointHoverRadius: 4,
        order: 1,
      });

      datasets.push({
        label: 'Mean Forecast',
        data: makeForecastData(percentiles.mean),
        borderColor: this.chartColors.mean,
        borderWidth: 1.5,
        borderDash: [6, 3],
        fill: false,
        pointRadius: 0,
        pointHoverRadius: 4,
        order: 1,
      });

      // === CURRENT PRICE LINE (annotation) ===
      if (this.mainChart.options.plugins.annotation) {
        this.mainChart.options.plugins.annotation.annotations = {
          currentPriceLine: {
            type: 'line',
            yMin: params.currentPrice,
            yMax: params.currentPrice,
            borderColor: this.chartColors.currentPriceLine,
            borderWidth: 1,
            borderDash: [4, 4],
            label: {
              display: true,
              content: `Current: $${BinanceAPI.formatPrice(params.currentPrice)}`,
              position: 'start',
              backgroundColor: 'rgba(255, 255, 255, 0.1)',
              color: 'rgba(255, 255, 255, 0.5)',
              font: { size: 10, family: "'JetBrains Mono', monospace" },
              padding: 4,
            }
          },
          forecastDivider: {
            type: 'line',
            xMin: histLen - 1,
            xMax: histLen - 1,
            borderColor: 'rgba(255, 255, 255, 0.1)',
            borderWidth: 1,
            borderDash: [4, 4],
            label: {
              display: true,
              content: '◀ History | Forecast ▶',
              position: 'start',
              backgroundColor: 'rgba(255, 255, 255, 0.05)',
              color: 'rgba(255, 255, 255, 0.3)',
              font: { size: 9, family: "'Inter', sans-serif" },
              padding: 4,
              yAdjust: -20,
            }
          }
        };
      }
    }

    this.mainChart.data.labels = allLabels;
    this.mainChart.data.datasets = datasets;
    this.mainChart.update('none'); // Skip animation for performance
  }

  /**
   * Initialize and populate the distribution chart.
   * @param {string} canvasId
   */
  initDistributionChart(canvasId) {
    const ctx = document.getElementById(canvasId);
    if (!ctx) return;

    if (this.distributionChart) {
      this.distributionChart.destroy();
    }

    this.distributionChart = new Chart(ctx, {
      type: 'bar',
      data: {
        labels: [],
        datasets: [],
      },
      options: {
        responsive: true,
        maintainAspectRatio: true,
        aspectRatio: 3.5,
        plugins: {
          legend: { display: false },
          tooltip: {
            backgroundColor: 'rgba(20, 30, 43, 0.95)',
            titleColor: 'rgba(255, 255, 255, 0.7)',
            bodyColor: 'rgba(255, 255, 255, 0.9)',
            borderColor: 'rgba(255, 255, 255, 0.1)',
            borderWidth: 1,
            cornerRadius: 8,
            padding: 10,
            bodyFont: { family: "'JetBrains Mono', monospace", size: 11 },
            callbacks: {
              title: (items) => `Price: ${items[0].label}`,
              label: (ctx) => ` Count: ${ctx.parsed.y} simulations`,
            }
          },
          annotation: {
            annotations: {}
          }
        },
        scales: {
          x: {
            display: true,
            grid: { display: false },
            ticks: {
              color: 'rgba(255, 255, 255, 0.3)',
              font: { family: "'JetBrains Mono', monospace", size: 8 },
              maxTicksLimit: 8,
              maxRotation: 0,
            },
          },
          y: {
            display: true,
            grid: {
              color: 'rgba(255, 255, 255, 0.04)',
              drawBorder: false,
            },
            ticks: {
              color: 'rgba(255, 255, 255, 0.3)',
              font: { family: "'JetBrains Mono', monospace", size: 10 },
            },
          },
        },
        animation: {
          duration: 400,
        },
      },
    });
  }

  /**
   * Update the distribution chart with histogram data.
   * @param {Object} histogramData
   * @param {number} currentPrice
   */
  updateDistributionChart(histogramData, currentPrice) {
    if (!this.distributionChart) return;

    this.distributionChart.data.labels = histogramData.labels;
    this.distributionChart.data.datasets = [{
      data: histogramData.data,
      backgroundColor: histogramData.colors,
      borderColor: histogramData.colors.map(c => c.replace('0.6', '0.9')),
      borderWidth: 1,
      borderRadius: 2,
      barPercentage: 1.0,
      categoryPercentage: 1.0,
    }];

    // Add current price annotation
    // Find the closest bin to current price
    const closestIdx = histogramData.labels.reduce((best, label, idx) => {
      const price = parseFloat(label.replace(/,/g, ''));
      const currentBest = parseFloat(histogramData.labels[best].replace(/,/g, ''));
      return Math.abs(price - currentPrice) < Math.abs(currentBest - currentPrice) ? idx : best;
    }, 0);

    if (this.distributionChart.options.plugins.annotation) {
      this.distributionChart.options.plugins.annotation.annotations = {
        currentPriceLine: {
          type: 'line',
          xMin: closestIdx,
          xMax: closestIdx,
          borderColor: 'rgba(255, 255, 255, 0.5)',
          borderWidth: 2,
          borderDash: [4, 4],
          label: {
            display: true,
            content: 'Current',
            position: 'start',
            backgroundColor: 'rgba(255, 255, 255, 0.1)',
            color: 'rgba(255, 255, 255, 0.6)',
            font: { size: 9 },
            padding: 3,
          }
        }
      };
    }

    this.distributionChart.update();
  }

  /**
   * Destroy all charts.
   */
  destroy() {
    if (this.mainChart) {
      this.mainChart.destroy();
      this.mainChart = null;
    }
    if (this.distributionChart) {
      this.distributionChart.destroy();
      this.distributionChart = null;
    }
  }
}

window.ChartManager = ChartManager;
